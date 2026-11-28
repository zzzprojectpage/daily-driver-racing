// AI cars for race mode: a real Vehicle (same physics as the player) in the shared world,
// a low-poly visual (assets/cars/<id>/<id>_lod.glb from tools/bl_lod.py) and a driver brain.
// Racers follow the loop with their own pace and line, overtake, and get themselves unstuck.
// Police chase the racer the session gives them: they run the loop at speed when the racer is
// ahead, wait across the road when the racer is still coming, and close in, cut in front and
// stop dead on a slow racer to box it in.
import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { assetUrl, type CarDef } from "../cars";
import { Vehicle, CG_HEIGHT, type StepControls, type WheelKey } from "../vehicle/vehicle";
import type { Spawn } from "../world/types";
import { tuning } from "../tuning";
import type { DriverManager, DriverRig } from "../drivers/driver";
import type { Route, Projection, RouteSample } from "./route";

export type Role = "racer" | "cop" | "traffic";

/** Everything the rules need about one car, the player's or an AI's. */
export interface Participant {
  name: string;
  role: Role;
  isPlayer: boolean;
  def: CarDef;
  vehicle: Vehicle;
  /** distance raced: lap × length + arc length (negative on the grid behind the line) */
  prog: number;
  hint: number;
  proj: Projection;
  caught: boolean;
  wrecked: boolean;
  finished: boolean;
  finishTime: number;
  /** seconds held slow with a police car on it */
  pinT: number;
  /** removed from the world (caught or finished AI cars, after a while) */
  out: boolean;
  outT: number;
  /** recent speeds for impact detection */
  speedHist: { t: number; v: number }[];
}

export function newParticipant(name: string, role: Role, isPlayer: boolean, def: CarDef, vehicle: Vehicle): Participant {
  return {
    name,
    role,
    isPlayer,
    def,
    vehicle,
    prog: 0,
    hint: -1,
    proj: { i: 0, s: 0, lat: 0, dist: 0 },
    caught: false,
    wrecked: false,
    finished: false,
    finishTime: 0,
    pinT: 0,
    out: false,
    outT: 0,
    speedHist: [],
  };
}

// ---- low-poly templates ----
const loader = new GLTFLoader();
const templates = new Map<string, Promise<THREE.Group>>();

export function loadLodTemplate(def: CarDef): Promise<THREE.Group> {
  let p = templates.get(def.id);
  if (!p) {
    const file = def.file.replace(/\.glb$/, "_lod.glb");
    p = loader.loadAsync(assetUrl(file)).then((g) => {
      const names = ["body", ...Object.values(def.wheels).map((w) => w.node)];
      for (const n of names) {
        const node = g.scene.getObjectByName(n);
        if (node) simplifyNode(node);
      }
      g.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.castShadow = false;
          m.receiveShadow = false;
        }
      });
      return g.scene;
    });
    templates.set(def.id, p);
  }
  return p;
}

/**
 * Cheap materials for AI cars: plain MeshStandardMaterial (no clearcoat, specular or transmission —
 * transmission alone makes three.js draw the whole city a second time), and one mesh per look
 * instead of one per glTF primitive. The named node stays (wheels are found by name).
 */
function simplifyNode(node: THREE.Object3D): void {
  node.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
  const buckets = new Map<string, { mat: THREE.MeshStandardMaterial; geos: THREE.BufferGeometry[] }>();
  const meshes: THREE.Mesh[] = [];
  node.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) meshes.push(m);
  });
  for (const m of meshes) {
    const src = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
    const trans = (src as unknown as { transmission?: number }).transmission ?? 0;
    const op = trans > 0 ? Math.min(src.opacity, 0.35) : src.opacity;
    const transparent = src.transparent || op < 0.99;
    // colour goes into the vertices, so only texture, transparency and glow split meshes
    const glow = src.emissive && src.emissive.getHex() !== 0 ? src.emissive.getHexString() : "";
    const key = [
      src.map?.uuid ?? "",
      transparent ? (op < 0.5 ? "t" : "T") : "o",
      glow,
      src.emissiveMap?.uuid ?? "",
      src.alphaTest > 0 ? "a" : "",
    ].join("|");
    let b = buckets.get(key);
    if (!b) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: src.map ?? null,
        metalness: src.metalness ?? 0,
        roughness: src.roughness ?? 1,
        emissive: src.emissive ?? new THREE.Color(0),
        emissiveMap: src.emissiveMap ?? null,
        emissiveIntensity: src.emissiveIntensity ?? 1,
        transparent,
        opacity: op,
        alphaTest: src.alphaTest,
        side: src.side,
        depthWrite: !transparent,
      });
      mat.name = src.name;
      buckets.set(key, (b = { mat, geos: [] }));
    }
    let geo = m.geometry.clone();
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    for (const a of Object.keys(geo.attributes)) if (a !== "position" && a !== "normal" && a !== "uv") geo.deleteAttribute(a);
    if (geo.index) geo = geo.toNonIndexed();
    if (!geo.getAttribute("normal")) geo.computeVertexNormals();
    const nv = geo.getAttribute("position").count;
    if (!geo.getAttribute("uv")) geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(nv * 2), 2));
    const col = new Float32Array(nv * 3);
    const cc = src.color ?? new THREE.Color(1, 1, 1);
    for (let i = 0; i < nv; i++) {
      col[i * 3] = cc.r;
      col[i * 3 + 1] = cc.g;
      col[i * 3 + 2] = cc.b;
    }
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    b.geos.push(geo);
  }
  for (const m of meshes) {
    if (m === node) continue;
    m.removeFromParent();
  }
  let target = node;
  if ((node as THREE.Mesh).isMesh && node.parent) {
    // a mesh node: put a plain group with the same name and transform in its place
    const g = new THREE.Group();
    g.name = node.name;
    g.position.copy(node.position);
    g.quaternion.copy(node.quaternion);
    g.scale.copy(node.scale);
    const parent = node.parent;
    parent.add(g);
    node.removeFromParent();
    target = g;
  }
  for (const { mat, geos } of buckets.values()) {
    const merged = mergeGeometries(geos, false);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = `${node.name}_${mat.name || "mat"}`;
    target.add(mesh);
    geos.forEach((g) => g.dispose());
  }
}

/** Roof light bar: two flashing boxes on top of a police car (car-space, ground origin). */
export class LightBar {
  private readonly blue = new THREE.MeshBasicMaterial({ color: 0x2a6bff });
  private readonly red = new THREE.MeshBasicMaterial({ color: 0xff2a2a });
  private t = Math.random();
  readonly group = new THREE.Group();
  steady = false;

  constructor(parent: THREE.Object3D, top: THREE.Vector3) {
    const g = new THREE.BoxGeometry(0.3, 0.06, 0.14);
    const a = new THREE.Mesh(g, this.blue);
    const b = new THREE.Mesh(g, this.red);
    a.position.set(-0.18, 0, 0);
    b.position.set(0.18, 0, 0);
    this.group.add(a, b);
    this.group.position.copy(top).add(new THREE.Vector3(0, 0.02, 0));
    this.group.name = "race_lightbar";
    parent.add(this.group);
  }

  update(dt: number): void {
    this.t += dt;
    if (this.steady) {
      this.blue.color.setHex(0x2a6bff);
      this.red.color.setHex(0x2a6bff);
      return;
    }
    const ph = (this.t * 3) % 1;
    const blueOn = ph < 0.5 ? ph % 0.25 < 0.12 : false;
    const redOn = ph >= 0.5 ? ph % 0.25 < 0.12 : false;
    this.blue.color.setHex(blueOn ? 0x6fa0ff : 0x0a1a40);
    this.red.color.setHex(redOn ? 0xff6060 : 0x400a0a);
  }

  dispose(): void {
    this.group.removeFromParent();
    (this.group.children[0] as THREE.Mesh).geometry.dispose();
    this.blue.dispose();
    this.red.dispose();
  }
}

/** Middle of the highest part of a car (the light bar on a police car), car-space. */
export function roofTop(root: THREE.Object3D): THREE.Vector3 {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const v = new THREE.Vector3();
  let maxY = -Infinity;
  const pts: THREE.Vector3[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || /wheel/i.test(m.name)) return;
    const pos = m.geometry.getAttribute("position");
    if (!pos) return;
    const mw = new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld);
    const stride = Math.max(1, Math.floor(pos.count / 60000));
    for (let i = 0; i < pos.count; i += stride) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mw);
      if (v.y > maxY - 0.15) {
        maxY = Math.max(maxY, v.y);
        pts.push(v.clone());
      }
    }
  });
  const top = pts.filter((p) => p.y > maxY - 0.1);
  const c = new THREE.Vector3();
  for (const p of top) c.add(p);
  if (top.length) c.divideScalar(top.length);
  c.y = Math.min(maxY, 1.75);
  return c;
}

export function aiControls(def: CarDef): StepControls {
  return {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
    brakeBias: tuning.num("brake.bias", 0.7),
    abs: true,
    grip: tuning.num("tyre.grip", 1),
    tcLevel: 2,
    escLevel: 2,
    dampScale: tuning.num("susp.damp", 1),
    arbScale: tuning.num("susp.arb", 1),
    stopScale: tuning.num("susp.stop", 1),
    countersteer: tuning.num("steer.countersteer", 0.3),
    steerSpeed: tuning.num("steer.speed", 3),
    highSpeedLockDeg: tuning.num("steer.highSpeedLockDeg", 7),
    fullLockDeg: def.max_wheel_angle_deg,
  };
}

interface WheelRig {
  steer: THREE.Group;
  spin: THREE.Group;
}

const KEYS: WheelKey[] = ["FL", "FR", "RL", "RR"];
const smp: RouteSample = { x: 0, z: 0, dx: 0, dz: 0, v: 0, w: 0 };

/** What an AI driver sees each frame. */
export interface DriveContext {
  route: Route;
  all: Participant[];
  /** the racer a police car is after (null = none left) */
  target: Participant | null;
  player: Participant;
  /** race is live (false during the countdown and after the end) */
  live: boolean;
}

export class AiCar {
  readonly p: Participant;
  readonly rig = new THREE.Group();
  readonly ctrl: StepControls;
  readonly lightBar: LightBar | null;
  private readonly driverRig: DriverRig | null = null;
  private readonly wheels = new Map<WheelKey, WheelRig>();
  private readonly meshes: THREE.Mesh[] = [];
  private shadows = false;

  /** personal racing line (m right of centre) and pace */
  baseOffset: number;
  /** open-world traffic: own loop, share of the corner speed, top speed m/s */
  route: Route | null = null;
  pace = 0.93;
  vMax = Infinity;
  private lineTarget: number;
  private lineOffset: number;
  readonly skill: number;

  private mode: "drive" | "reverse" | "unreverse" = "drive";
  private modeT = 0;
  private stuckT = 0;
  private offT = 0;
  private flipT = 0;
  private stuckCount = 0;
  private stuckWindow = 0;
  /** route progress check: where the car was on its loop at the last check */
  private progS = -1;
  private progT = 0;
  /** what the driver is doing (playtest bridge) */
  dbg = "";

  private readonly fwd = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();

  constructor(
    R: typeof RAPIER,
    world: RAPIER.World,
    scene: THREE.Scene,
    ground: RAPIER.Collider,
    template: THREE.Group,
    readonly def: CarDef,
    spawn: Spawn,
    name: string,
    role: Role,
    rng: () => number,
    driverManager: DriverManager | null = null,
  ) {
    const v = new Vehicle(R, world, def, ground, spawn, { carCollisions: true });
    v.traceOn = false;
    v.rayInterval = 3;
    v.rayPhase = Math.floor(rng() * 3);
    this.p = newParticipant(name, role, false, def, v);
    this.ctrl = aiControls(def);
    this.skill = role === "racer" ? 0.84 + rng() * 0.16 : 0.96 + rng() * 0.1;
    this.baseOffset = (rng() - 0.5) * 2.4;
    this.lineTarget = this.baseOffset;
    this.lineOffset = 0;

    const car = template.clone(true);
    car.position.set(0, -CG_HEIGHT, 0);
    this.rig.add(car);
    for (const key of KEYS) {
      const node = car.getObjectByName(def.wheels[key].node);
      if (!node) continue;
      const c = def.wheels[key].center;
      const steer = new THREE.Group();
      steer.position.set(c[0], c[1] - CG_HEIGHT, c[2]);
      const spin = new THREE.Group();
      steer.add(spin);
      this.rig.add(steer);
      spin.add(node);
      node.position.set(0, 0, 0);
      node.quaternion.identity();
      this.wheels.set(key, { steer, spin });
    }
    car.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) this.meshes.push(m);
    });
    if (driverManager) {
      const rig = driverManager.createRandomRigSync(rng);
      if (rig) {
        rig.root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh) {
            m.castShadow = false;
            m.receiveShadow = false;
          }
        });
        rig.setCockpitMode(false);
        rig.mount(car, def, driverManager.getInteriorTargets(def.id, def));
        this.driverRig = rig;
      }
    }
    this.lightBar = role === "cop" ? new LightBar(car, roofTop(car)) : null;
    scene.add(this.rig);
    this.sync(1);
  }

  /** Visual pose from the physics (alpha = interpolation between the last two substeps). */
  sync(alpha: number, camPos?: THREE.Vector3, dt = 0): void {
    const v = this.p.vehicle;
    this.rig.position.lerpVectors(v.prevPos, v.pos, alpha);
    this.rig.quaternion.slerpQuaternions(v.prevQuat, v.quat, alpha);
    for (const [key, rig] of this.wheels) {
      const w = v.wheels.get(key)!;
      rig.steer.rotation.y = -w.steerAngle;
      rig.spin.rotation.x = -w.spinAngle;
      rig.steer.position.y = w.center.y + (w.compression - w.eq);
    }
    let dist = 0;
    if (camPos) {
      dist = camPos.distanceTo(this.rig.position);
      this.rig.visible = dist < 350;
      const sh = dist < 45;
      if (sh !== this.shadows) {
        this.shadows = sh;
        for (const m of this.meshes) m.castShadow = sh;
      }
    }
    if (this.driverRig) {
      const showDriver = !camPos || dist < 100;
      this.driverRig.root.visible = showDriver;
      if (showDriver && dt > 0 && (!camPos || dist < 55)) {
        this.driverRig.update(dt, {
          steeringWheelAngle: v.steering.steeringWheelAngle,
          throttle: this.ctrl.throttle,
          brake: this.ctrl.brake,
        });
      }
    }
  }

  remove(world: RAPIER.World): void {
    if (this.p.out) return;
    this.p.out = true;
    this.rig.visible = false;
    world.removeRigidBody(this.p.vehicle.body);
  }

  dispose(world: RAPIER.World): void {
    this.driverRig?.dispose();
    this.lightBar?.dispose();
    this.rig.removeFromParent();
    if (!this.p.out) world.removeRigidBody(this.p.vehicle.body);
    this.p.out = true;
  }

  /** Put the car back on the loop at arc length s, facing the race direction. */
  placeOnRoute(route: Route, s: number, lat: number, groundY: (x: number, z: number) => number): void {
    route.at(s, smp);
    const x = smp.x - smp.dz * lat;
    const z = smp.z + smp.dx * lat;
    const v = this.p.vehicle;
    v.setSpawn({ x, y: groundY(x, z), z, yawDeg: (Math.atan2(-smp.dx, -smp.dz) * 180) / Math.PI });
    v.respawn();
    this.p.hint = -1;
    this.mode = "drive";
    this.stuckT = this.offT = this.flipT = 0;
  }

  /** Decide this frame's controls. */
  think(dt: number, ctx: DriveContext, groundY: (x: number, z: number) => number): void {
    const p = this.p;
    const c = this.ctrl;
    const v = p.vehicle;
    c.handbrake = false;
    if (!ctx.live || p.caught || p.wrecked || p.out) {
      c.throttle = 0;
      c.brake = 1;
      c.steer = 0;
      c.handbrake = p.caught || p.wrecked;
      return;
    }
    const route = this.route ?? ctx.route;
    const lin = v.body.linvel();
    const speed = Math.hypot(lin.x, lin.z);
    const f = this.fwd.set(0, 0, -1).applyQuaternion(v.quat);
    f.y = 0;
    f.normalize();
    const rx = -f.z;
    const rz = f.x;
    const fwdSpeed = lin.x * f.x + lin.z * f.z;
    const pr = p.proj;
    const w = route.at(pr.s, smp).w;
    const half = Math.max(1.2, w / 2 - 1.4);

    // ---- what to aim at, how fast ----
    let tx = 0;
    let tz = 0;
    let vt = 0;
    let aimDirect = false;
    const target = ctx.target;
    let pinning = false;

    // route following (racers always; police when the racer is not right there)
    const follow = (pace: number) => {
      const la = THREE.MathUtils.clamp(7 + 0.75 * speed, 9, 38);
      route.at(pr.s + la, smp);
      const off = THREE.MathUtils.clamp(this.lineOffset, -half, half);
      tx = smp.x - smp.dz * off;
      tz = smp.z + smp.dx * off;
      vt = route.minSpeed(pr.s, Math.max(12, speed * 1.3)) * pace;
    };

    if (p.role === "cop" && target && !target.out) {
      const tv = target.vehicle;
      const dx = tv.pos.x - v.pos.x;
      const dz = tv.pos.z - v.pos.z;
      const dist = Math.hypot(dx, dz);
      // + = the racer is ahead of this police car on the loop
      const along = route.delta(pr.s, target.proj.s);
      const tlin = tv.body.linvel();
      const tSpeed = Math.hypot(tlin.x, tlin.z);
      this.dbg = `t${Math.round(dist)}/${Math.round(along)}`;
      if (dist < 45 && along > -6 && along < 60) {
        // on its tail or alongside: aim a little ahead of the racer's nose to cut across it
        aimDirect = true;
        this.dbg += " attack";
        const tf = this.tmp.set(0, 0, -1).applyQuaternion(tv.quat);
        const lead = THREE.MathUtils.clamp(dist / Math.max(4, speed + 2), 0.15, 0.9);
        const nose = dist < 12 ? 3.5 : 1.0;
        tx = tv.pos.x + tlin.x * lead + tf.x * nose;
        tz = tv.pos.z + tlin.z * lead + tf.z * nose;
        if (tSpeed < 3.5 && dist < 7) {
          pinning = true;
          vt = 0;
        } else if (tSpeed < 3.5) {
          vt = Math.min(14, 3 + dist * 0.5);
        } else {
          vt = tSpeed + THREE.MathUtils.clamp(dist * 0.6, 4, 16);
        }
      } else if (along > 0) {
        // racer ahead on the loop: run it down
        this.lineTarget = 0;
        this.dbg += " hunt";
        follow(this.skill * 1.06);
      } else {
        // racer still coming: wait at the roadside, pull out once it has gone past
        this.dbg += " wait";
        this.lineTarget = this.baseOffset >= 0 ? half : -half;
        follow(1);
        vt = Math.min(vt, Math.abs(this.lineOffset - this.lineTarget) > 0.6 ? 4 : 0);
      }
    } else {
      this.dbg = p.role === "traffic" ? "drive" : "race";
      follow(p.role === "cop" ? 0.35 : p.role === "traffic" ? this.pace : this.skill * this.pace); // police with no one left: cruise
      vt = Math.min(vt, this.vMax);
    }
    // ---- traffic: keep off the car in front, pass where there is room ----
    if (!aimDirect) {
      let block: Participant | null = null;
      let blockZ = Infinity;
      for (const o of ctx.all) {
        if (o === p || o.out) continue;
        const ox = o.vehicle.pos.x - v.pos.x;
        const oz = o.vehicle.pos.z - v.pos.z;
        if (ox * ox + oz * oz > 90 * 90) continue;
        const lz = ox * f.x + oz * f.z;
        const lx = ox * rx + oz * rz;
        if (lz > 1 && lz < 12 + speed * 1.7 && Math.abs(lx) < 2.5 && lz < blockZ) {
          block = o;
          blockZ = lz;
        }
      }
      if (block) {
        const bl = block.proj.lat;
        const left = bl - 3.0;
        const right = bl + 3.0;
        const canL = left > -half;
        const canR = right < half;
        if (canL || canR) {
          this.lineTarget = canL && canR ? (Math.abs(left - pr.lat) < Math.abs(right - pr.lat) ? left : right) : canL ? left : right;
        }
        const bLin = block.vehicle.body.linvel();
        const bSpeed = Math.hypot(bLin.x, bLin.z);
        // still in its lane: be able to stop behind it
        if (Math.abs(pr.lat - bl) < 2.5) vt = Math.min(vt, Math.sqrt(bSpeed * bSpeed + 2 * 6 * Math.max(0, blockZ - 7)));
        this.dbg += ` blk:${block.name.split(" ")[1] ?? block.name}@${Math.round(blockZ)}`;
      } else {
        this.lineTarget += (this.baseOffset - this.lineTarget) * Math.min(1, dt * 0.3);
      }
      const dl = this.lineTarget - this.lineOffset;
      this.lineOffset += THREE.MathUtils.clamp(dl, -4 * dt, 4 * dt);
    }

    // way off the road (shortcut through a square, pushed onto the pavement): slow down
    if (!aimDirect && pr.dist > w / 2 + 3) vt = Math.min(vt, 11);

    // ---- pure pursuit steering ----
    const ox = tx - v.pos.x;
    const oz = tz - v.pos.z;
    const lz = ox * f.x + oz * f.z;
    const lx = ox * rx + oz * rz;
    const ld = Math.max(3, Math.hypot(lx, lz));
    const alpha = Math.atan2(lx, lz);
    const delta = Math.atan((2 * v.def.wheelbase_m * Math.sin(alpha)) / ld);
    const lock = v.steering.lockAt(speed * 3.6);
    let steer = THREE.MathUtils.clamp(delta / Math.max(0.02, lock), -1, 1);
    if (lz < 0) {
      steer = lx >= 0 ? 1 : -1;
      vt = Math.min(vt, 7);
    }

    this.dbg += ` vt${Math.round(vt * 3.6)}`;
    // ---- speed control ----
    const e = vt - fwdSpeed;
    let throttle = 0;
    let brake = 0;
    if (pinning) {
      brake = 1;
      c.handbrake = speed < 1.5;
    } else if (e > 0.3) {
      throttle = THREE.MathUtils.clamp(0.3 + e * 0.3, 0, 1);
    } else if (e < -1.2) {
      brake = THREE.MathUtils.clamp(-e * 0.16, 0, 1);
    } else {
      throttle = vt > 1 ? 0.18 : 0;
      brake = vt <= 0.5 ? 0.6 : 0;
    }

    // ---- getting unstuck ----
    this.stuckWindow = Math.max(0, this.stuckWindow - dt);
    if (this.stuckWindow === 0) this.stuckCount = 0;
    const up = this.tmp.set(0, 1, 0).applyQuaternion(v.quat).y;
    this.flipT = up < 0.35 ? this.flipT + dt : 0;
    this.offT = pr.dist > 30 ? this.offT + dt : 0;
    const playerD = v.pos.distanceTo(ctx.player.vehicle.pos);
    if (this.mode === "drive") {
      this.stuckT = throttle > 0.35 && speed < 1.0 ? this.stuckT + dt : Math.max(0, this.stuckT - dt * 2);
      if (this.stuckT > 1.8 && !pinning) {
        this.stuckT = 0;
        this.stuckCount++;
        this.stuckWindow = 20;
        if (!v.isReverse) v.toggleReverse();
        this.mode = "reverse";
        this.modeT = 1.4;
        this.dbg += " STUCK";
      }
    } else if (this.mode === "reverse") {
      this.modeT -= dt;
      throttle = 0.7;
      brake = 0;
      steer = -steer;
      if (this.modeT <= 0) this.mode = "unreverse";
    } else {
      throttle = 0;
      brake = 1;
      if (speed < 1.2) {
        if (v.isReverse) v.toggleReverse();
        this.mode = "drive";
      }
    }
    // no real progress along the loop for a while (dithering at a tight spot)
    this.progT += dt;
    let noProgress = false;
    if (this.progT > 12) {
      noProgress = this.progS >= 0 && Math.abs(route.delta(this.progS, pr.s)) < 25 && !pinning && p.role !== "cop";
      this.progS = pr.s;
      this.progT = 0;
    }
    // hopeless: back onto the loop, only out of the player's sight
    if ((this.flipT > 2 || this.offT > 6 || this.stuckCount >= 3 || noProgress) && playerD > 150) {
      this.stuckCount = 0;
      this.placeOnRoute(route, pr.s + (noProgress ? 40 : -10), p.role === "traffic" ? this.baseOffset : 0, groundY);
      this.progS = -1;
      throttle = 0;
      brake = 0;
    }

    c.throttle = throttle;
    c.brake = brake;
    c.steer = steer;
  }
}
