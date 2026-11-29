// Open world: drive the city as you like, with AI traffic around you. Every traffic car has a
// random driver (name, pace, top speed) and its own random loop through the main roads; it keeps
// to the right, slows and passes around slower cars (and you), and gets itself unstuck. Cars that
// fall far behind you are moved to a new loop a few hundred metres away, out of sight.
import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { CarDef } from "../cars";
import type { DriveWorld } from "../world/types";
import type { Drive, RaceHooks } from "../drive";
import type { Minimap, MapMarker } from "../hud/minimap";
import type { DriverManager } from "../drivers/driver";
import { AiCar, loadLodTemplate, newParticipant, type DriveContext, type Participant } from "./aicar";
import { RoadNet } from "./roadnet";
import type { Route } from "./route";
import type { AiFrame } from "../audio/audio";

const COUNT = 14;
const FAR = 420; // m: further than this from you -> moved
const NEAR_MIN = 120; // m: new spots at least this far from you...
const NEAR_MAX = 320; // ...and at most this far

const DRIVER_NAMES = [
  "Gheorghe Ionescu", "Maria Pop", "Ion Radu", "Elena Stoica", "Vasile Munteanu", "Ana Constantin",
  "Florin Dinu", "Simona Iordache", "Costel Marin", "Daniela Nedelcu", "Petru Ciobanu", "Irina Moldovan",
  "Nicu Badea", "Raluca Pavel", "Marius Stoian", "Oana Grigore", "Tudor Enache", "Corina Vlad",
];

export class TrafficSession implements RaceHooks {
  readonly freeRoam = true;
  readonly spawn: { x: number; y: number; z: number; yawDeg: number };
  private readonly cars: AiCar[] = [];
  private readonly all: Participant[] = [];
  private player: Participant | null = null;
  private drive: Drive | null = null;
  private readonly camPos = new THREE.Vector3();
  private readonly markers: MapMarker[] = [];
  private checkT = 0;
  private swapT = 20;
  private names: string[] = [];

  private readonly targetCount: number;

  private constructor(
    private readonly R: typeof RAPIER,
    private readonly pad: DriveWorld,
    private readonly net: RoadNet,
    private readonly defs: CarDef[],
    private readonly templates: Map<string, THREE.Group>,
    private readonly minimap: Minimap | null,
    private readonly driverManager: DriverManager | null,
  ) {
    this.spawn = pad.spawn;
    this.targetCount = Math.min(COUNT, Math.max(8, Math.floor(net.size / 10)));
    pad.world.step(); // scene queries know the map colliders before the first ground ray
  }

  /** Null when the map has no road data (traffic needs the radar roads). */
  static async create(
    R: typeof RAPIER,
    pad: DriveWorld,
    cars: CarDef[],
    minimap: Minimap | null,
    driverManager: DriverManager | null = null,
  ): Promise<TrafficSession | null> {
    if (!pad.radar) return null;
    const net = new RoadNet(pad.radar);
    if (net.size < 50) return null;
    const defs = cars.filter((c) => c.id !== "logan_police");
    const tpl = new Map<string, THREE.Group>();
    await Promise.all([
      ...defs.map(async (c) => tpl.set(c.id, await loadLodTemplate(c))),
      ...(driverManager ? [driverManager.preloadAll()] : []),
    ]);
    return new TrafficSession(R, pad, net, defs, tpl, minimap, driverManager);
  }

  private readonly groundY = (x: number, z: number): number => {
    const ray = new this.R.Ray({ x, y: 80, z }, { x: 0, y: -1, z: 0 });
    const hit = this.pad.world.castRay(ray, 200, true, this.R.QueryFilterFlags.EXCLUDE_DYNAMIC, 0xffff0001);
    return hit ? 80 - hit.timeOfImpact : 0;
  };

  private nextName(): string {
    if (!this.names.length) this.names = [...DRIVER_NAMES].sort(() => Math.random() - 0.5);
    return this.names.pop()!;
  }

  attach(drive: Drive): void {
    this.drive = drive;
    this.player = newParticipant("You", "racer", true, drive.def, drive.vehicle);
    this.all.push(this.player);
    const p = drive.vehicle.pos;
    for (let i = 0; i < this.targetCount; i++) {
      const placed = this.findSpot(p.x, p.z, i < this.targetCount / 2 ? 40 : NEAR_MIN, NEAR_MAX);
      if (placed) this.spawnCar(placed);
    }
  }

  /** A brand-new car: random model, random driver, on its own random loop. */
  private spawnCar(spot: { route: Route; s: number }): AiCar {
    const def = this.defs[Math.floor(Math.random() * this.defs.length)];
    const car = new AiCar(
      this.R,
      this.pad.world,
      this.pad.scene,
      this.pad.groundCollider,
      this.templates.get(def.id)!,
      def,
      { x: 0, y: -50, z: 0, yawDeg: 0 },
      this.nextName(),
      "traffic",
      Math.random,
      this.driverManager,
    );
    this.setupDriver(car);
    this.place(car, spot.route, spot.s);
    this.cars.push(car);
    this.all.push(car.p);
    return car;
  }

  /** Take a car off the road for good. */
  private despawn(car: AiCar): void {
    car.dispose(this.pad.world);
    this.cars.splice(this.cars.indexOf(car), 1);
    this.all.splice(this.all.indexOf(car.p), 1);
  }

  /** A random driver: calm or in a hurry. */
  private setupDriver(car: AiCar): void {
    const hurry = Math.random();
    car.pace = 0.55 + hurry * 0.3;
    car.vMax = (45 + hurry * 30) / 3.6; // 45..75 km/h
    car.baseOffset = 1.6 + Math.random() * 0.8; // right-hand side of the road
  }

  /** A new random loop starting rMin..rMax from (x, z), and a start point on it in that ring. */
  private findSpot(x: number, z: number, rMin: number, rMax: number, hidden = false): { route: Route; s: number } | null {
    for (let tries = 0; tries < 20; tries++) {
      let start = this.net.randomNodeNear(x, z, rMin, rMax, Math.random);
      if (start < 0) start = this.net.randomNodeNear(x, z, rMin, 900, Math.random);
      if (start < 0) return null;
      const route = this.net.randomLoop(start, 1500 + Math.random() * 2500, Math.random);
      if (!route) continue;
      // keep clear of the other cars
      const s0 = route.s[0];
      const sx = route.x[0];
      const sz = route.z[0];
      const busy = this.cars.some((c) => !c.p.out && Math.hypot(c.p.vehicle.pos.x - sx, c.p.vehicle.pos.z - sz) < 30);
      if (busy) continue;
      if (hidden && this.inView(sx, sz)) continue;
      return { route, s: s0 + 5 };
    }
    return null;
  }

  private readonly camFwd = new THREE.Vector3();

  /** Could you see a car appear here? (in front of the camera and not too far) */
  private inView(x: number, z: number): boolean {
    const cam = this.drive?.camera;
    if (!cam) return false;
    cam.getWorldPosition(this.camPos);
    const dx = x - this.camPos.x;
    const dz = z - this.camPos.z;
    const d = Math.hypot(dx, dz);
    if (d > 330) return false;
    cam.getWorldDirection(this.camFwd);
    const fl = Math.hypot(this.camFwd.x, this.camFwd.z) || 1;
    // ±70° covers the widest camera field of view plus a margin
    return (dx * this.camFwd.x + dz * this.camFwd.z) / (d * fl) > Math.cos((70 * Math.PI) / 180);
  }

  private place(car: AiCar, route: Route, s: number): void {
    car.route = route;
    car.placeOnRoute(route, s, car.baseOffset, this.groundY);
    const p = car.p;
    p.proj = route.project(p.vehicle.pos.x, p.vehicle.pos.z, -1, p.proj);
    p.hint = p.proj.i;
  }

  // ---- RaceHooks ----
  controls(): void {}

  beforeWorldStep(dt: number): void {
    for (const c of this.cars) c.p.vehicle.applyStep(dt, c.ctrl);
  }

  afterWorldStep(dt: number): void {
    for (const c of this.cars) c.p.vehicle.postStep(dt);
  }

  enter(): boolean {
    return false;
  }

  frame(dt: number, alpha: number): void {
    const player = this.player;
    if (!player || !this.drive) return;
    for (const c of this.cars) {
      const p = c.p;
      p.proj = c.route!.project(p.vehicle.pos.x, p.vehicle.pos.z, p.hint, p.proj);
      p.hint = p.proj.i;
    }
    const ctx: DriveContext = { route: this.cars[0]?.route as Route, all: this.all, target: null, player, live: true };
    for (const c of this.cars) {
      ctx.route = c.route!;
      c.think(dt, ctx, this.groundY);
    }
    // random spawning: cars left far behind leave, new random cars appear out of sight around you,
    // and every so often one more car is swapped so the traffic keeps changing
    const pp = player.vehicle.pos;
    this.checkT -= dt;
    this.swapT -= dt;
    if (this.checkT <= 0) {
      this.checkT = 0.5;
      let gone = this.cars.find((c) => c.p.vehicle.pos.distanceTo(pp) >= FAR);
      if (!gone && this.swapT <= 0) {
        this.swapT = 15 + Math.random() * 20;
        const hidden = this.cars.filter((c) => c.p.vehicle.pos.distanceTo(pp) > 150 && !this.inView(c.p.vehicle.pos.x, c.p.vehicle.pos.z));
        gone = hidden[Math.floor(Math.random() * hidden.length)];
      }
      if (gone) this.despawn(gone);
      if (this.cars.length < this.targetCount) {
        // one per check keeps the frame cheap
        const spot = this.findSpot(pp.x, pp.z, NEAR_MIN, NEAR_MAX, true);
        if (spot) this.spawnCar(spot);
      }
    }
    this.drive.camera.getWorldPosition(this.camPos);
    for (const c of this.cars) c.sync(alpha, this.camPos, dt);
    if (this.minimap) {
      this.markers.length = 0;
      for (const c of this.cars) this.markers.push({ x: c.p.vehicle.pos.x, z: c.p.vehicle.pos.z, kind: "traffic" });
      this.minimap.setMarkers(this.markers);
    }
  }

  private readonly audioOut: AiFrame[] = [];
  /** AI traffic for engine sound. */
  audioCars(): readonly AiFrame[] {
    const out = this.audioOut;
    out.length = 0;
    for (const c of this.cars) {
      if (c.p.out) continue;
      out.push({ key: c, carId: c.def.id, pos: c.p.vehicle.pos, rpm: c.p.vehicle.rpm, throttle: c.ctrl.throttle, siren: false });
    }
    return out;
  }

  snapshot(): Record<string, unknown> {
    return {
      mode: "open-world",
      cars: this.cars.map((c) => ({
        name: c.p.name,
        car: c.def.id,
        kmh: Math.round(Math.hypot(c.p.vehicle.body.linvel().x, c.p.vehicle.body.linvel().z) * 3.6),
        offRoute: +c.p.proj.dist.toFixed(1),
        fromYou: Math.round(c.p.vehicle.pos.distanceTo(this.player?.vehicle.pos ?? c.p.vehicle.pos)),
        dbg: c.dbg,
      })),
    };
  }

  dispose(): void {
    for (const c of this.cars) c.dispose(this.pad.world);
    this.cars.length = 0;
    this.minimap?.setMarkers([]);
  }
}
