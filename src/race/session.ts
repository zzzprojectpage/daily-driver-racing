// Police chase race mode (docs/superpowers/specs/2026-11-28-police-chase-design.md).
//
// Racer side: you + 7 AI racers on the grid, 3 laps of the Bucharest loop. Police: Easy 2,
// Medium 4, Hard 8, all out from the start (one behind the grid, the rest waiting along the loop).
// Finish without being caught to win.
// Police side (you picked the police Logan): 8 AI racers, police in total Easy 6, Medium 4,
// Hard 2 (you included). Catch every racer before one of them finishes lap 3.
// Caught = held under 8 km/h with a police car touching it for 2 s, or wrecked.
import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { CarDef } from "../cars";
import type { LoadedCar } from "../showroom";
import type { DriveWorld } from "../world/types";
import type { Drive, RaceHooks } from "../drive";
import type { Minimap, MapMarker } from "../hud/minimap";
import type { DriverManager } from "../drivers/driver";
import { VEHICLE_GROUP } from "../vehicle/vehicle";
import { Route } from "./route";
import { audio, type AiFrame } from "../audio/audio";
import { AiCar, LightBar, loadLodTemplate, newParticipant, roofTop, type DriveContext, type Participant } from "./aicar";

export type Difficulty = "easy" | "medium" | "hard";
export const DIFFICULTIES: readonly Difficulty[] = ["easy", "medium", "hard"];
export const POLICE_CAR = "logan_police";

const LAPS = 3;
/** cars in the race, you included as a racer (all AI when you are the police) */
export const RACERS = 8;
const COUNTDOWN = 3.5;
const PIN_TIME = 2.0;
const PIN_SPEED = 8 / 3.6;
const PIN_DIST = 5.2;
const GRACE = 4; // s after GO before anyone can be caught

const RACER_NAMES = [
  "Andrei Popa", "Ioana Dima", "Mihai Stan", "Vlad Nistor", "Elena Matei", "Sorin Lupu",
  "Bogdan Ene", "Larisa Toma", "Dan Rusu", "Cristi Voicu", "Alina Barbu", "Radu Ilie",
];
const COP_NAMES = [
  "Agent Marin", "Agent Neagu", "Agent Dobre", "Agent Sava", "Agent Preda", "Agent Oprea",
  "Agent Florea", "Agent Zamfir", "Agent Tudor", "Agent Lazar",
];

function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export interface RaceSetup {
  playerCar: CarDef;
  playerLoaded: LoadedCar;
  cars: CarDef[];
  difficulty: Difficulty;
  driverManager?: DriverManager | null;
}

export class RaceSession implements RaceHooks {
  readonly spawn: { x: number; y: number; z: number; yawDeg: number };
  readonly side: "racer" | "cop";
  private readonly ai: AiCar[] = [];
  private readonly reserve: { def: CarDef; name: string }[] = [];
  private readonly all: Participant[] = [];
  private player: Participant | null = null;
  private drive: Drive | null = null;
  private playerBar: LightBar | null = null;
  private t = -COUNTDOWN;
  private ended = false;
  private result: { win: boolean; title: string; why: string } | null = null;
  private reinforced = false;
  private targets = new Map<AiCar, Participant | null>();
  private retargetT = 0;
  wantsRestart = false;

  private readonly hud: HTMLElement;
  private readonly hudMain: HTMLElement;
  private readonly hudSub: HTMLElement;
  private readonly pinBar: HTMLElement;
  private readonly banner: HTMLElement;
  private readonly countEl: HTMLElement;
  private readonly resultEl: HTMLElement;
  private bannerT = 0;
  private readonly camPos = new THREE.Vector3();
  private readonly markers: MapMarker[] = [];

  private constructor(
    private readonly R: typeof RAPIER,
    private readonly pad: DriveWorld,
    readonly route: Route,
    private readonly setup: RaceSetup,
    private readonly templates: Map<string, THREE.Group>,
    private readonly minimap: Minimap | null,
    parent: HTMLElement,
  ) {
    this.side = setup.playerCar.id === POLICE_CAR ? "cop" : "racer";
    pad.world.step(); // scene queries know the map colliders before the first ground ray
    const racerDefs = setup.cars.filter((c) => c.id !== POLICE_CAR);
    const copDef = setup.cars.find((c) => c.id === POLICE_CAR) ?? setup.playerCar;
    const names = shuffle([...RACER_NAMES]);
    const copNames = shuffle([...COP_NAMES]);
    const models = shuffle([...racerDefs]);
    const L = route.length;
    const d = setup.difficulty;

    // grid: 2 columns behind the line
    const slot = (k: number) => ({ s: L - (12 + Math.floor(k / 2) * 9), lat: k % 2 === 0 ? -2.3 : 2.3 });
    let playerSpawn: { s: number; lat: number };
    const racerSlots: { s: number; lat: number }[] = [];
    if (this.side === "racer") {
      const ps = 5;
      playerSpawn = slot(ps);
      for (let k = 0; k < RACERS; k++) if (k !== ps) racerSlots.push(slot(k));
    } else {
      playerSpawn = { s: L - 12 - (RACERS / 2) * 9 - 40, lat: -1.5 };
      for (let k = 0; k < RACERS; k++) racerSlots.push(slot(k));
    }
    this.spawn = this.spawnAt(playerSpawn.s, playerSpawn.lat);

    racerSlots.forEach((sl, i) => {
      const def = models[i % models.length];
      this.addAi(def, sl.s, sl.lat, names[i], "racer");
    });

    // police
    const total = this.side === "racer" ? { easy: 2, medium: 4, hard: 8 }[d] : { easy: 5, medium: 3, hard: 1 }[d];
    let now = total;
    let ci = 0;
    // one starts behind the grid (beside you when you are the police), the rest wait along the loop
    this.addAi(copDef, playerSpawn.s - (this.side === "racer" ? 40 : 0), 2.2, copNames[ci++], "cop");
    now--;
    for (let k = 0; k < now; k++) {
      const s = 450 + ((L - 900) * k) / Math.max(1, now);
      this.addAi(copDef, s, k % 2 ? 2.5 : -2.5, copNames[ci++], "cop");
    }
    for (let k = now + 1; k < total; k++) this.reserve.push({ def: copDef, name: copNames[ci++] });

    // ---- DOM ----
    this.hud = document.createElement("div");
    this.hud.id = "race-hud";
    this.hud.innerHTML = `<div class="race-main"></div><div class="race-sub"></div><div class="race-pin"><div></div></div>`;
    this.hudMain = this.hud.querySelector(".race-main")!;
    this.hudSub = this.hud.querySelector(".race-sub")!;
    this.pinBar = this.hud.querySelector(".race-pin")!;
    this.banner = document.createElement("div");
    this.banner.id = "race-banner";
    this.countEl = document.createElement("div");
    this.countEl.id = "race-count";
    this.resultEl = document.createElement("div");
    this.resultEl.id = "race-result";
    this.resultEl.style.display = "none";
    parent.append(this.hud, this.banner, this.countEl, this.resultEl);
    minimap?.setRoute(route);
  }

  /** Load the loop and the low-poly cars, then set up the grid. */
  static async create(
    R: typeof RAPIER,
    pad: DriveWorld,
    base: string,
    mapId: string,
    setup: RaceSetup,
    minimap: Minimap | null,
    parent: HTMLElement,
  ): Promise<RaceSession> {
    const route = await Route.load(`${base}assets/maps/${mapId}/${mapId}_race_route.json`);
    const tpl = new Map<string, THREE.Group>();
    await Promise.all([
      ...setup.cars.map(async (c) => tpl.set(c.id, await loadLodTemplate(c))),
      ...(setup.driverManager ? [setup.driverManager.preloadAll()] : []),
    ]);
    return new RaceSession(R, pad, route, setup, tpl, minimap, parent);
  }

  private readonly groundY = (x: number, z: number): number => {
    const ray = new this.R.Ray({ x, y: 80, z }, { x: 0, y: -1, z: 0 });
    const hit = this.pad.world.castRay(ray, 200, true, this.R.QueryFilterFlags.EXCLUDE_DYNAMIC, 0xffff0001);
    return hit ? 80 - hit.timeOfImpact : 0;
  };

  private spawnAt(s: number, lat: number): { x: number; y: number; z: number; yawDeg: number } {
    const smp = this.route.at(s, { x: 0, z: 0, dx: 0, dz: 0, v: 0, w: 0 });
    const x = smp.x - smp.dz * lat;
    const z = smp.z + smp.dx * lat;
    return { x, y: this.groundY(x, z), z, yawDeg: (Math.atan2(-smp.dx, -smp.dz) * 180) / Math.PI };
  }

  private addAi(def: CarDef, s: number, lat: number, name: string, role: "racer" | "cop"): AiCar {
    const car = new AiCar(
      this.R,
      this.pad.world,
      this.pad.scene,
      this.pad.groundCollider,
      this.templates.get(def.id)!,
      def,
      this.spawnAt(s, lat),
      name,
      role,
      Math.random,
      this.setup.driverManager ?? null,
    );
    const p = car.p;
    p.proj = this.route.project(p.vehicle.pos.x, p.vehicle.pos.z, -1, p.proj);
    p.hint = p.proj.i;
    p.prog = this.route.delta(0, p.proj.s);
    this.ai.push(car);
    this.all.push(p);
    return car;
  }

  /** Called once the player's Drive exists. */
  attach(drive: Drive): void {
    this.drive = drive;
    const p = newParticipant("You", this.side, true, this.setup.playerCar, drive.vehicle);
    p.proj = this.route.project(p.vehicle.pos.x, p.vehicle.pos.z, -1, p.proj);
    p.hint = p.proj.i;
    p.prog = this.route.delta(0, p.proj.s);
    this.player = p;
    this.all.push(p);
    if (this.side === "cop") {
      this.playerBar = new LightBar(this.setup.playerLoaded.root, roofTop(this.setup.playerLoaded.root));
    }
    this.retarget(true);
  }

  // ---- RaceHooks ----
  controls(c: { throttle: number; brake: number; steer: number; handbrake: boolean }): void {
    const p = this.player;
    if (this.t < 0 || !p || p.caught || p.wrecked || p.finished || this.ended) {
      c.throttle = 0;
      c.brake = 1;
      if (this.t < 0 || p?.caught) c.handbrake = true;
    }
  }

  private readonly perf = { ai: 0, world: 0, frame: 0 };
  private tw = 0;

  beforeWorldStep(dt: number): void {
    const t0 = performance.now();
    for (const a of this.ai) if (!a.p.out) a.p.vehicle.applyStep(dt, a.ctrl);
    this.tw = performance.now();
    this.perf.ai += this.tw - t0;
  }

  afterWorldStep(dt: number): void {
    const t0 = performance.now();
    this.perf.world += t0 - this.tw;
    for (const a of this.ai) if (!a.p.out) a.p.vehicle.postStep(dt);
    this.perf.ai += performance.now() - t0;
  }

  enter(): boolean {
    if (!this.ended) return false;
    this.wantsRestart = true;
    return true;
  }

  private readonly perfOut = { aiMs: 0, worldMs: 0, frameMs: 0 };
  private lastCount = 0;
  private readonly audioOut: AiFrame[] = [];

  /** AI cars for engine and siren sound: police run the siren while they chase someone. */
  audioCars(): readonly AiFrame[] {
    const out = this.audioOut;
    out.length = 0;
    const live = this.t >= 0 && !this.ended;
    for (const a of this.ai) {
      if (a.p.out) continue;
      const v = a.p.vehicle;
      const tg = this.targets.get(a);
      const chasing = a.p.role === "cop" && live && !!tg && !tg.out && !tg.caught && tg.vehicle.pos.distanceTo(v.pos) < 220;
      out.push({ key: a, carId: a.def.id, pos: v.pos, rpm: v.rpm, throttle: a.ctrl.throttle, siren: chasing });
    }
    return out;
  }

  frame(dt: number, alpha: number): void {
    const tf = performance.now();
    this.frameInner(dt, alpha);
    const k = 0.1;
    this.perfOut.aiMs += (this.perf.ai - this.perfOut.aiMs) * k;
    this.perfOut.worldMs += (this.perf.world - this.perfOut.worldMs) * k;
    this.perfOut.frameMs += (performance.now() - tf - this.perfOut.frameMs) * k;
    this.perf.ai = this.perf.world = 0;
  }

  private frameInner(dt: number, alpha: number): void {
    const player = this.player;
    if (!player || !this.drive) return;
    const wasCounting = this.t < 0;
    this.t += dt;
    const live = this.t >= 0 && !this.ended;
    const route = this.route;
    const L = route.length;

    // progress along the loop
    for (const p of this.all) {
      if (p.out) continue;
      const prevS = p.proj.s;
      const prevHint = p.hint;
      route.project(p.vehicle.pos.x, p.vehicle.pos.z, p.hint, p.proj);
      const ds = route.delta(prevS, p.proj.s);
      if (prevHint >= 0 && Math.abs(ds) < 80) p.prog += ds;
      p.hint = p.proj.i;
    }

    // police targets
    this.retargetT -= dt;
    if (this.retargetT <= 0) this.retarget(false);

    // AI decisions
    const ctx: DriveContext = { route, all: this.all, target: null, player, live };
    for (const a of this.ai) {
      if (a.p.out) continue;
      ctx.target = this.targets.get(a) ?? null;
      a.think(dt, ctx, this.groundY);
    }

    if (live) this.rules(dt);

    // reinforcements when the leader starts lap 2
    if (live && !this.reinforced && this.reserve.length) {
      const lead = Math.max(...this.all.filter((p) => p.role === "racer").map((p) => p.prog));
      if (lead >= L) {
        this.reinforced = true;
        const n = this.reserve.length;
        const leadP = this.all.filter((p) => p.role === "racer" && !p.out).sort((a, b) => b.prog - a.prog)[0];
        const base = leadP ? leadP.proj.s : 0;
        this.reserve.splice(0).forEach((r, k) => {
          let s = base + 380 + k * 160;
          // never appear right next to the player
          for (let tries = 0; tries < 8; tries++) {
            const sp = this.spawnAt(s, 0);
            if (Math.hypot(sp.x - player.vehicle.pos.x, sp.z - player.vehicle.pos.z) > 140) break;
            s += 150;
          }
          this.addAi(r.def, s, k % 2 ? 2.5 : -2.5, r.name, "cop");
        });
        this.retarget(true);
        this.say(`${n} more police car${n > 1 ? "s" : ""} joined the chase!`);
        audio.race("reinforce");
      }
    }

    // visuals
    this.drive.camera.getWorldPosition(this.camPos);
    for (const a of this.ai) {
      if (a.p.out) continue;
      a.sync(alpha, this.camPos, dt);
      if (a.lightBar) a.lightBar.update(dt);
    }
    this.playerBar?.update(dt);
    // caught / finished AI cars leave the road after a while
    for (const a of this.ai) {
      const p = a.p;
      if (p.out || !(p.caught || p.wrecked || p.finished)) continue;
      p.outT += dt;
      if (p.outT > (p.finished ? 4 : 10)) a.remove(this.pad.world);
    }

    this.updateHud(dt, wasCounting);
    this.updateMarkers();
  }

  // ---- rules ----
  private rules(dt: number): void {
    const player = this.player!;
    const L = this.route.length;
    const cops = this.all.filter((p) => p.role === "cop" && !p.out);
    for (const p of this.all) {
      if (p.role !== "racer" || p.out || p.caught || p.wrecked || p.finished) continue;
      const v = p.vehicle;
      const lin = v.body.linvel();
      const speed = Math.hypot(lin.x, lin.z);
      // finish
      if (p.prog >= LAPS * L) {
        p.finished = true;
        p.finishTime = this.t;
        if (p.isPlayer) this.end(true, "YOU WIN", `You finished ${LAPS} laps without being caught — ${ordinal(this.position(p))} place.`);
        else if (this.side === "cop") this.end(false, "RACER ESCAPED", `${p.name} finished ${LAPS} laps before you caught them.`);
        else this.say(`${p.name} finished`);
        continue;
      }
      // impacts: speed lost in the last 0.25 s while touching something
      p.speedHist.push({ t: this.t, v: speed * 3.6 });
      while (p.speedHist.length && p.speedHist[0].t < this.t - 0.25) p.speedHist.shift();
      const lost = p.speedHist.reduce((m, h) => Math.max(m, h.v), 0) - speed * 3.6;
      if (lost > 30) {
        const touch = this.touching(v.bodyCollider);
        if ((touch.wall && lost >= 40 && !p.isPlayer) || (touch.car && lost >= 55)) {
          this.wreck(p);
          continue;
        }
      }
      if (p.isPlayer && this.drive!.wrecked) {
        this.wreck(p);
        continue;
      }
      // pinned by police
      if (this.t > GRACE && speed < PIN_SPEED && cops.some((c) => c.vehicle.pos.distanceTo(v.pos) < PIN_DIST)) {
        p.pinT += dt;
        if (p.pinT >= PIN_TIME) this.catch(p);
      } else {
        p.pinT = Math.max(0, p.pinT - dt * 1.5);
      }
    }
    if (this.side === "cop" && !this.ended) {
      if (this.drive!.wrecked) this.end(false, "WRECKED", "Your police car is wrecked. The racers got away.");
      else if (this.all.every((p) => p.role !== "racer" || p.caught || p.wrecked)) {
        this.end(true, "ALL RACERS CAUGHT", `Every racer stopped in ${fmtTime(this.t)}.`);
      }
    }
    void player;
  }

  private touching(col: RAPIER.Collider): { wall: boolean; car: boolean } {
    const out = { wall: false, car: false };
    const world = this.pad.world;
    world.contactPairsWith(col, (other) => {
      world.contactPair(col, other, (m) => {
        if (m.numSolverContacts() === 0) return;
        if ((other.collisionGroups() >>> 16) & VEHICLE_GROUP) out.car = true;
        else out.wall = true;
      });
    });
    return out;
  }

  private catch(p: Participant): void {
    p.caught = true;
    if (p.isPlayer) this.end(false, "BUSTED", "The police boxed you in.");
    else this.say(`BUSTED: ${p.name}!`);
    this.retarget(true);
  }

  private wreck(p: Participant): void {
    p.wrecked = true;
    if (p.isPlayer) this.end(false, "BUSTED", "You wrecked your car — the police picked you up.");
    else this.say(`${p.name} crashed out!`);
    this.retarget(true);
  }

  private end(win: boolean, title: string, why: string): void {
    if (this.ended) return;
    this.ended = true;
    this.result = { win, title, why };
    audio.race(win ? "win" : "lose");
    const racers = this.standings();
    const rows = racers
      .map((p, i) => {
        const st = p.finished ? fmtTime(p.finishTime) : p.caught ? "busted" : p.wrecked ? "wrecked" : `lap ${this.lapOf(p)}`;
        return `<tr class="${p.isPlayer ? "me" : ""}"><td>${i + 1}</td><td>${p.name}</td><td>${p.def.name.replace(/\s*\(.*\)/, "")}</td><td>${st}</td></tr>`;
      })
      .join("");
    this.resultEl.innerHTML = `<div class="race-box ${win ? "win" : "lose"}"><h2>${title}</h2><p>${why}</p>
      <table>${rows}</table><p class="race-keys">Enter — race again · Esc — car select</p></div>`;
    this.resultEl.style.display = "";
  }

  private lapOf(p: Participant): number {
    return THREE.MathUtils.clamp(Math.floor(p.prog / this.route.length) + 1, 1, LAPS);
  }

  private standings(): Participant[] {
    const racers = this.all.filter((p) => p.role === "racer");
    const rank = (p: Participant) => (p.finished ? 0 : p.caught || p.wrecked ? 2 : 1);
    return racers.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? a.finishTime - b.finishTime : b.prog - a.prog));
  }

  private position(p: Participant): number {
    return this.standings().indexOf(p) + 1;
  }

  /** Spread the police over the racers still running; nearest first, two at most on one racer. */
  private retarget(force: boolean): void {
    this.retargetT = 1;
    const racers = this.all.filter((p) => p.role === "racer" && !p.out && !p.caught && !p.wrecked && !p.finished);
    const load = new Map<Participant, number>();
    for (const a of this.ai) {
      if (a.p.role !== "cop" || a.p.out) continue;
      const cur = this.targets.get(a) ?? null;
      const cost = (r: Participant) => {
        const d = a.p.vehicle.pos.distanceTo(r.vehicle.pos);
        // a racer still coming down the loop is worth waiting for: rank by distance along it
        const along = this.route.delta(a.p.proj.s, r.proj.s);
        return Math.min(d, Math.abs(along)) + 220 * (load.get(r) ?? 0) + (r.isPlayer ? -60 : 0);
      };
      let best: Participant | null = null;
      let bc = Infinity;
      for (const r of racers) {
        const c = cost(r);
        if (c < bc) {
          bc = c;
          best = r;
        }
      }
      if (!force && cur && racers.includes(cur) && cost(cur) < bc * 1.4) best = cur;
      this.targets.set(a, best);
      if (best) load.set(best, (load.get(best) ?? 0) + 1);
    }
  }

  // ---- HUD ----
  private say(text: string): void {
    this.banner.textContent = text;
    this.banner.classList.add("on");
    this.bannerT = 2.5;
  }

  private updateHud(dt: number, wasCounting: boolean): void {
    const p = this.player!;
    // countdown
    if (this.t < 0) {
      const n = Math.ceil(-this.t);
      this.countEl.textContent = n > 3 ? "" : String(n);
      this.countEl.className = "on";
      if (n <= 3 && n !== this.lastCount) audio.race("count");
      this.lastCount = n;
    } else if (wasCounting) {
      audio.race("go");
      this.countEl.textContent = "GO!";
      this.countEl.className = "on go";
    } else if (this.t > 1) {
      this.countEl.className = "";
    }
    if (this.bannerT > 0) {
      this.bannerT -= dt;
      if (this.bannerT <= 0) this.banner.classList.remove("on");
    }
    const racers = this.all.filter((r) => r.role === "racer");
    const left = racers.filter((r) => !r.caught && !r.wrecked && !r.finished).length;
    const cops = this.all.filter((r) => r.role === "cop" && !r.out).length;
    if (this.side === "racer") {
      this.hudMain.textContent = `LAP ${this.lapOf(p)}/${LAPS} · POS ${this.position(p)}/${racers.length}`;
      this.hudSub.textContent = `POLICE ${cops} · RACERS LEFT ${left}/${racers.length} · ${fmtTime(Math.max(0, this.t))}`;
    } else {
      const lead = Math.max(...racers.filter((r) => !r.caught && !r.wrecked).map((r) => r.prog), 0);
      const lap = THREE.MathUtils.clamp(Math.floor(lead / this.route.length) + 1, 1, LAPS);
      this.hudMain.textContent = `RACERS LEFT ${left}/${racers.length}`;
      this.hudSub.textContent = `LEADER LAP ${lap}/${LAPS} · POLICE ${cops} · ${fmtTime(Math.max(0, this.t))}`;
    }
    // busting meter: yours as a racer, the nearest pinned racer as police
    let pin = 0;
    if (this.side === "racer") pin = p.pinT;
    else for (const r of racers) if (!r.caught && r.vehicle.pos.distanceTo(p.vehicle.pos) < 30) pin = Math.max(pin, r.pinT);
    this.pinBar.style.display = pin > 0.05 && !this.ended ? "" : "none";
    (this.pinBar.firstElementChild as HTMLElement).style.width = `${Math.min(100, (pin / PIN_TIME) * 100).toFixed(0)}%`;
  }

  private updateMarkers(): void {
    if (!this.minimap) return;
    this.markers.length = 0;
    for (const p of this.all) {
      if (p.isPlayer || p.out) continue;
      this.markers.push({
        x: p.vehicle.pos.x,
        z: p.vehicle.pos.z,
        kind: p.role === "cop" ? "cop" : p.caught || p.wrecked ? "caught" : "racer",
      });
    }
    this.minimap.setMarkers(this.markers);
  }

  /** Dev: follow an AI car with the camera (index into racers then police; -1 = off). */
  spectate = -1;

  /** Dev: after the drive camera update, move the camera behind the spectated AI car. */
  spectateCam(cam: THREE.PerspectiveCamera): void {
    if (this.spectate < 0) return;
    const list = [...this.ai.filter((a) => a.p.role === "racer"), ...this.ai.filter((a) => a.p.role === "cop")];
    const a = list[this.spectate];
    if (!a || a.p.out) return;
    const q = a.rig.quaternion;
    const back = new THREE.Vector3(0, 2.6, 8).applyQuaternion(q).add(a.rig.position);
    cam.position.copy(back);
    cam.up.set(0, 1, 0);
    cam.lookAt(new THREE.Vector3(0, 0.8, -6).applyQuaternion(q).add(a.rig.position));
  }

  snapshot(): Record<string, unknown> {
    const p = this.player;
    const brief = (r: Participant) => ({
      name: r.name,
      car: r.def.id,
      lap: this.lapOf(r),
      prog: Math.round(r.prog),
      kmh: r.out ? 0 : Math.round(Math.hypot(r.vehicle.body.linvel().x, r.vehicle.body.linvel().z) * 3.6),
      offRoute: +r.proj.dist.toFixed(1),
      caught: r.caught,
      wrecked: r.wrecked,
      finished: r.finished,
      out: r.out,
      pinT: +r.pinT.toFixed(2),
      pos: [Math.round(r.vehicle.pos.x), Math.round(r.vehicle.pos.z)],
      dbg: this.ai.find((a) => a.p === r)?.dbg ?? "",
    });
    return {
      side: this.side,
      difficulty: this.setup.difficulty,
      t: +this.t.toFixed(1),
      routeLength: Math.round(this.route.length),
      ended: this.ended,
      result: this.result,
      player: p ? brief(p) : null,
      racers: this.all.filter((r) => r.role === "racer" && !r.isPlayer).map(brief),
      cops: this.all.filter((r) => r.role === "cop" && !r.isPlayer).map(brief),
      reserve: this.reserve.length,
      perf: { aiMs: +this.perfOut.aiMs.toFixed(1), worldMs: +this.perfOut.worldMs.toFixed(1), frameMs: +this.perfOut.frameMs.toFixed(1) },
    };
  }

  dispose(): void {
    for (const a of this.ai) a.dispose(this.pad.world);
    this.ai.length = 0;
    this.playerBar?.dispose();
    this.hud.remove();
    this.banner.remove();
    this.countEl.remove();
    this.resultEl.remove();
    this.minimap?.setRoute(null);
    this.minimap?.setMarkers([]);
  }
}

function fmtTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

function ordinal(n: number): string {
  return n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`;
}
