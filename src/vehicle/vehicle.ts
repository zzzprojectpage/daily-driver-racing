// Vehicle model (GAME_SPEC §3): Rapier rigid body + 4 ray-cast suspensions +
// simplified Pacejka tyres + drivetrain/gearbox + brakes/ABS + assists.
// Body origin = (0, CG_HEIGHT, 0) in car ground-frame (midway between axles);
// centre of mass is shifted forward in Z to give 61% static weight on the front axle.
// Fixed 1/240 s substeps are driven by the caller.
import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import type { CarDef } from "../cars";
import type { Spawn } from "../world/types";
import { Tyre, TYRE_C0, type TyreForces } from "./tyres";
import { SteeringModel } from "./steering";

/** Ray interaction groups: member of all groups, hits only colliders that are members of 0x0001 (ground). */
const GROUND_RAY_GROUPS = 0xffff0001;
/** Collision-group bit of car bodies in race mode (see the constructor). */
export const VEHICLE_GROUP = 0x0008;

const G = 9.81;
const AIR_RHO = 1.2;
const CDA = 0.7; // m^2 (GAME_SPEC §3)
const ROLL_RES = 0.013;
const FRONT_SHARE = 0.61; // front weight share (FWD)
const DRIVETRAIN_EFF = 0.85; // flywheel -> wheel mechanical efficiency
const SHIFT_TIME = 0.25;
const HAND_SHIFT_TIME = 0.55; // visual hand-to-shifter animation envelope (s)
const SHIFT_COOLDOWN = 0.35;
const IDLE_RPM = 800;
const WHEEL_INERTIA = 1.1; // kg·m² per corner
const MOUNT_ABOVE_HUB = 0.25; // strut top mount height above rest wheel hub (m)
const DROOP = 0.09; // extra travel beyond static, wheel hangs down
const SUSP_MAX = 0.2; // compression at which the progressive bump stop starts
/** Centre of gravity above the ground at rest — the one source of truth for
 * the body origin. `drive.ts` mounts the car mesh with this same constant. */
export const CG_HEIGHT = 0.46;
const STAT_DEF = 0.125; // static spring deflection, m

export type WheelKey = "FL" | "FR" | "RL" | "RR";
const WHEEL_KEYS: WheelKey[] = ["FL", "FR", "RL", "RR"];

const OTHER_SIDE: Record<WheelKey, WheelKey> = { FL: "FR", FR: "FL", RL: "RR", RR: "RL" };

export interface WheelSim {
  key: WheelKey;
  front: boolean;
  rightSide: boolean;
  mount: THREE.Vector3; // chassis (body origin) space strut top mount
  center: THREE.Vector3; // chassis space rest wheel centre
  radius: number;
  tyre: Tyre;
  // suspension
  k: number;
  cBump: number;
  cReb: number;
  arb: number;
  restLen: number; // unloaded distance from top mount to wheel centre (MOUNT_ABOVE_HUB + STAT_DEF)
  wheelY: number; // world y of the wheel centre (rides ground + radius)
  onGround: boolean;
  eq: number; // static compression (STAT_DEF)
  loadRef: number;
  compression: number;
  prevCompression: number;
  Fz: number;
  // dynamics
  omega: number; // + = rolling forward
  spinAngle: number; // visual, integrated
  steerAngle: number; // rad, + = steered right
  vf: number; // longitudinal speed at contact (m/s, + = forward)
  fzS: number; // live Fz smoothed over 150 ms (drivetrain traction cap)
  brakeTorque: number; // N·m
  driveTorque: number; // N·m
  absRelease: boolean;
  fx: number; // tyre force, wheel frame (N)
  fy: number;
  peak: number;
}

export interface VehicleState {
  speedKmh: number;
  rpm: number;
  gear: string;
  shifting: boolean;
  shiftProgress: number; // 0..1 during HAND_SHIFT_TIME, 0 when not shifting
  fromGear: string;
  toGear: string;
  roadAngle: number;
  steeringWheelAngle: number;
  rearSlip: number;
  braking: boolean;
  reverse: boolean;
  gLat: number;
  gLong: number;
  yawRate: number;
}

export interface StepControls {
  throttle: number;
  brake: number;
  steer: number; // -1..1
  handbrake: boolean;
  brakeBias: number;
  abs: boolean;
  grip: number;
  tcLevel: number; // 0..5
  escLevel: number; // 0..5
  dampScale: number; // tuning kill-switches
  arbScale: number;
  stopScale: number;
  countersteer: number;
  steerSpeed: number;
  highSpeedLockDeg: number;
  fullLockDeg: number;
}

export class Vehicle {
  readonly body: RAPIER.RigidBody;
  /** The body box that hits walls (membership 0x0002). */
  readonly bodyCollider: RAPIER.Collider;
  readonly steering: SteeringModel;
  readonly wheels = new Map<WheelKey, WheelSim>();
  readonly groundCollider: RAPIER.Collider;
  private spawnPos: { x: number; y: number; z: number };
  private spawnRot: { x: number; y: number; z: number; w: number };

  // interpolation state
  readonly prevPos = new THREE.Vector3();
  readonly prevQuat = new THREE.Quaternion();
  readonly pos = new THREE.Vector3();
  readonly quat = new THREE.Quaternion();

  gear = 0; // 0 = N, 1..5, -1 = R
  rpm = IDLE_RPM;
  /** Yaw inertia about the centre of mass (kg·m²). */
  readonly yawInertia: number;
  /** Smoothed traction-control torque factor (1 = no cut) */
  tcFactor = 1;
  /** Filtered wheel speed, rad/s (engine rpm input) */
  drvOmega = 0;

  private gearTimer = 0;
  private shiftCooldown = 0;
  private shiftAnimTimer = 0;
  private shiftFromGear = 0;
  private shiftToGear = 0;
  private clutch = 1;
  private launchT = 1;
  private revCut = false;
  /** Fuel cut at the rev limiter (engine sound). */
  get limiter(): boolean {
    return this.revCut;
  }
  /** Tyre noise: how far past the grip limit the tyres are, 0..1 (wheel spin/lock, sliding). */
  tyreSlip(): number {
    let long = 0;
    for (const w of this.wheels.values()) {
      if (!w.onGround) continue;
      const u = w.omega * w.radius;
      long = Math.max(long, Math.abs((u - w.vf) / Math.max(Math.abs(w.vf), Math.abs(u), 2.0)));
    }
    const lat = Math.abs(this.gLat) / G;
    const sp = Math.hypot(this.body.linvel().x, this.body.linvel().z);
    const yawSlide = sp > 3 ? Math.abs(this.body.angvel().y) * 3 / sp : 0;
    const v = Math.max((long - 0.12) / 0.35, (lat - 0.78) / 0.35, (yawSlide - 0.22) / 0.3);
    return Math.min(1, Math.max(0, v));
  }
  private reverseMode = false;
  private prevSpeed = 0;
  private gLat = 0;
  private gLong = 0;
  dbgFrame = 0;
  simT = 0;
  traceT = -1;
  readonly trace: string[] = [];

  private readonly tf: TyreForces = { fx: 0, fy: 0, peak: 0 };

  // Distinct scratch vectors — never alias contact point, mount, velocity, or force!
  private readonly sFwd = new THREE.Vector3();
  private readonly sRight = new THREE.Vector3();
  private readonly sMountW: Record<WheelKey, THREE.Vector3> = {
    FL: new THREE.Vector3(),
    FR: new THREE.Vector3(),
    RL: new THREE.Vector3(),
    RR: new THREE.Vector3(),
  };
  private readonly sCraw: Record<WheelKey, number> = { FL: 0, FR: 0, RL: 0, RR: 0 };
  private readonly sPoint = new THREE.Vector3();
  private readonly sVelMount = new THREE.Vector3();
  private readonly sVelW = new THREE.Vector3();
  private readonly sForceW = new THREE.Vector3();
  private readonly sInv = new THREE.Quaternion();
  private readonly sRay: RAPIER.Ray;
  /** Cast ground raycasts every N substeps (1 = every 240 Hz step for player; >1 for AI). */
  rayInterval = 1;
  rayPhase = 0;
  private rayStep = 0;
  private readonly cachedGroundY: Record<WheelKey, number> = { FL: NaN, FR: NaN, RL: NaN, RR: NaN };

  constructor(
    private R: typeof RAPIER,
    private world: RAPIER.World,
    readonly def: CarDef,
    ground: RAPIER.Collider,
    spawn: Spawn = { x: 0, y: 0, z: 0, yawDeg: 0 },
    opts: { carCollisions?: boolean } = {},
  ) {
    this.groundCollider = ground;
    this.sRay = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this.spawnPos = { x: spawn.x, y: spawn.y + CG_HEIGHT, z: spawn.z };
    const half = THREE.MathUtils.degToRad(spawn.yawDeg) / 2;
    this.spawnRot = { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
    const m = def.mass_kg;
    const wb = def.wheelbase_m;
    const len = def.size_m.length;
    const wid = def.size_m.width_incl_mirrors;
    const cg = CG_HEIGHT;

    // Principal inertias in Rapier Y-up coordinates (X = pitch, Y = yaw, Z = roll).
    const iPitch = m * (wb / 2) ** 2 * 0.9;
    const iYaw = m * (wb / 2) ** 2 * 0.9;
    const iRoll = m * (wid / 2) ** 2 * 0.55;

    // Place local COM forward (-Z) so the 61/39 front/rear static spring loads
    // balance with zero static pitch moment about the COM.
    const zFront = (def.wheels.FL.center[2] + def.wheels.FR.center[2]) / 2;
    const zRear = (def.wheels.RL.center[2] + def.wheels.RR.center[2]) / 2;
    const zCom = FRONT_SHARE * zFront + (1 - FRONT_SHARE) * zRear;

    // Spawn at static ride height y = CG_HEIGHT so car.root (at -CG_HEIGHT) sits flush on y = 0.
    const bodyDesc = R.RigidBodyDesc.dynamic()
      .setTranslation(this.spawnPos.x, this.spawnPos.y, this.spawnPos.z)
      .setRotation(this.spawnRot)
      .setCanSleep(false);
    this.body = world.createRigidBody(bodyDesc);
    this.body.setAdditionalMassProperties(
      m,
      { x: 0, y: 0, z: zCom },
      { x: iPitch, y: iYaw, z: iRoll },
      { x: 0, y: 0, z: 0, w: 1 },
      true,
    );
    this.yawInertia = iYaw;

    // Collision volume (density 0 -> massless) for barrier hits, safely above ground.
    const col = R.ColliderDesc.cuboid(wid * 0.42, 0.35, len * 0.47)
      .setTranslation(0, 0.9 - cg, 0)
      .setDensity(0)
      .setFriction(0.6)
      // membership 0x0002, collides with walls (0x0004) only, never ground (0x0001).
      // Race mode adds the vehicle bit 0x0008 so cars bump, box in and push each other.
      .setCollisionGroups(
        opts.carCollisions ? ((0x0002 | VEHICLE_GROUP) << 16) | 0x0004 | VEHICLE_GROUP : (0x0002 << 16) | 0x0004,
      );
    this.bodyCollider = world.createCollider(col, this.body);

    const radius = def.wheel_radius_m;
    for (const key of WHEEL_KEYS) {
      const w = def.wheels[key];
      const center = new THREE.Vector3(w.center[0], radius - cg, w.center[2]);
      const mount = new THREE.Vector3(w.center[0], center.y + MOUNT_ABOVE_HUB, w.center[2]);
      const front = key === "FL" || key === "FR";
      const share = front ? FRONT_SHARE / 2 : (1 - FRONT_SHARE) / 2;
      const loadRef = m * G * share;
      const k = loadRef / STAT_DEF;
      const mQ = m * share;
      this.wheels.set(key, {
        key,
        front,
        rightSide: center.x > 0,
        mount,
        center,
        radius,
        restLen: MOUNT_ABOVE_HUB + STAT_DEF,
        wheelY: radius,
        onGround: true,
        tyre: new Tyre(),
        k,
        cBump: 2 * 0.3 * Math.sqrt(k * mQ),
        cReb: 2 * 0.45 * Math.sqrt(k * mQ),
        arb: front ? k * 0.45 : k * 0.25,
        eq: STAT_DEF,
        loadRef,
        compression: STAT_DEF,
        prevCompression: STAT_DEF,
        Fz: loadRef,
        omega: 0,
        spinAngle: 0,
        steerAngle: 0,
        vf: 0,
        brakeTorque: 0,
        driveTorque: 0,
        fzS: loadRef,
        absRelease: false,
        fx: 0,
        fy: 0,
        peak: loadRef,
      });
    }

    this.steering = new SteeringModel({
      fullLockDeg: def.max_wheel_angle_deg,
      highSpeedLockDeg: 7,
      steerSpeed: 3,
      countersteer: 0.3,
      ratio: def.steering_ratio,
      wheelbase: wb,
      track: def.track_front_m,
    });

    this.readBodyState();
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
  }

  /** Change the start point used by respawn(). */
  setSpawn(spawn: Spawn): void {
    this.spawnPos = { x: spawn.x, y: spawn.y + CG_HEIGHT, z: spawn.z };
    const half = THREE.MathUtils.degToRad(spawn.yawDeg) / 2;
    this.spawnRot = { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
  }

  /** Game-logic safety net: back to the spawn point, standing still. */
  respawn(): void {
    this.body.setTranslation(this.spawnPos, true);
    this.body.setRotation(this.spawnRot, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.body.resetForces(true);
    this.body.resetTorques(true);
    this.readBodyState();
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
    this.gear = 0;
    this.rpm = IDLE_RPM;
    this.clutch = 1;
    this.launchT = 1;
    this.gearTimer = 0;
    this.shiftCooldown = 0;
    this.shiftAnimTimer = 0;
    this.shiftFromGear = 0;
    this.shiftToGear = 0;
    this.revCut = false;
    this.reverseMode = false;
    this.tcFactor = 1;
    this.drvOmega = 0;
    this.prevSpeed = 0;
    this.gLat = 0;
    this.gLong = 0;
    this.steering.pos = 0;
    this.rayStep = 0;
    for (const k of WHEEL_KEYS) this.cachedGroundY[k] = NaN;
    for (const w of this.wheels.values()) {
      w.omega = 0;
      w.tyre.reset();
      w.compression = w.eq;
      w.prevCompression = w.eq;
      w.wheelY = w.radius;
      w.onGround = true;
      w.Fz = w.loadRef;
      w.fzS = w.loadRef;
      w.fx = 0;
      w.fy = 0;
    }
  }

  dispose(): void {
    this.world.removeRigidBody(this.body);
  }

  toggleReverse(): void {
    const lin = this.body.linvel();
    if (Math.hypot(lin.x, lin.z) < 1.5) {
      const prev = this.gear;
      this.reverseMode = !this.reverseMode;
      this.gear = this.reverseMode ? -1 : 0;
      this.clutch = 1;
      this.launchT = 0;
      this.gearTimer = 0;
      this.shiftCooldown = 0;
      this.triggerShiftAnim(prev, this.gear);
    }
  }

  private triggerShiftAnim(from: number, to: number): void {
    if (from === to) return;
    this.shiftFromGear = from;
    this.shiftToGear = to;
    this.shiftAnimTimer = HAND_SHIFT_TIME;
  }

  get isReverse(): boolean {
    return this.reverseMode;
  }

  /** Record the bridge trace (off for AI cars). */
  traceOn = true;
  private stepSpeed = 0;
  private stepYaw = 0;
  private stepFwd = 0;

  /** One fixed physics substep (1/240 s) for a car alone in its world. */
  step(dt: number, c: StepControls): void {
    this.applyStep(dt, c);
    this.world.step();
    this.postStep(dt);
  }

  /**
   * First half of a substep: suspension, tyres, drivetrain forces on the body. Race mode calls this
   * for every car, then steps the shared world once, then postStep() for every car.
   */
  applyStep(dt: number, c: StepControls): void {
    this.simT += dt;
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
    this.readBodyState();

    const R = this.R;
    const rot = this.quat;
    const lin = this.body.linvel();
    const ang = this.body.angvel();
    const com = this.body.worldCom();
    const speed = Math.hypot(lin.x, lin.z);
    const m = this.def.mass_kg;
    const vKmh = speed * 3.6;

    // Horizontal chassis basis vectors (projected onto XZ ground plane).
    // Rotating tyre forces with this yaw-only frame ensures pitch/roll never tilts
    // horizontal traction into vertical lift.
    this.sFwd.set(0, 0, -1).applyQuaternion(rot);
    this.sFwd.y = 0;
    const fwdLen = this.sFwd.length();
    if (fwdLen > 1e-4) this.sFwd.divideScalar(fwdLen);
    else this.sFwd.set(0, 0, -1);
    this.sRight.set(-this.sFwd.z, 0, this.sFwd.x);

    const fwdSpeed = lin.x * this.sFwd.x + lin.z * this.sFwd.z;
    const latSpeed = lin.x * this.sRight.x + lin.z * this.sRight.z;

    // --- steering (GAME_SPEC §2 stage 2) ---
    const p = this.steering.params;
    p.steerSpeed = c.steerSpeed;
    p.highSpeedLockDeg = c.highSpeedLockDeg;
    p.fullLockDeg = c.fullLockDeg;
    p.countersteer = c.countersteer;
    const rearSlip = fwdSpeed > 1 ? Math.atan2(latSpeed, Math.abs(fwdSpeed)) : 0;
    this.steering.update(dt, c.steer, vKmh, rearSlip, this.frontSaturation());

    // --- gearbox + engine ---
    this.drivetrain(dt, c, fwdSpeed);

    // --- brakes + ABS + ESC (uses last-step wheel speeds) ---
    this.brakes(c, fwdSpeed, rearSlip);

    // Lowest ground point the rays found this step (for the floor guard below).
    let floorY = Number.POSITIVE_INFINITY;
    // --- Pass 1: suspension raycasts & compression for all 4 corners ---
    // Doing all 4 raycasts before computing ARB guarantees left/right symmetry.
    const doRay = this.rayInterval <= 1 || (this.rayStep + this.rayPhase) % this.rayInterval === 0;
    this.rayStep++;
    for (const key of WHEEL_KEYS) {
      const w = this.wheels.get(key)!;
      w.steerAngle = w.front ? (w.rightSide ? this.steering.angleRight : this.steering.angleLeft) : 0;

      const mount = this.sMountW[key].copy(w.mount).applyQuaternion(rot).add(this.pos);
      const maxToi = w.restLen + DROOP + w.radius;
      let groundY = this.cachedGroundY[key];
      let hasGround = false;
      if (doRay || Number.isNaN(groundY)) {
        this.sRay.origin.x = mount.x;
        this.sRay.origin.y = mount.y;
        this.sRay.origin.z = mount.z;
        // Ground only, by collision group (ground membership 0x0001): filtering by group happens
        // inside Rapier's tree walk; a JS predicate would be called for every candidate collider,
        // which is very slow on maps with thousands of tree and lamp colliders.
        const hit = this.world.castRay(
          this.sRay,
          maxToi,
          true,
          R.QueryFilterFlags.EXCLUDE_DYNAMIC,
          GROUND_RAY_GROUPS,
        );
        if (hit) {
          groundY = mount.y - hit.timeOfImpact;
          this.cachedGroundY[key] = groundY;
          hasGround = true;
        } else {
          this.cachedGroundY[key] = NaN;
        }
      } else {
        const toi = mount.y - groundY;
        hasGround = toi >= 0 && toi <= maxToi;
      }

      w.prevCompression = w.compression;
      if (hasGround) {
        floorY = Math.min(floorY, groundY);
        const mountToHub = mount.y - groundY - w.radius;
        const Craw = w.restLen - mountToHub;
        this.sCraw[key] = Craw;
        w.compression = THREE.MathUtils.clamp(Craw, -DROOP, SUSP_MAX);
        w.wheelY = groundY + w.radius;
        w.onGround = true;
      } else {
        this.sCraw[key] = -DROOP;
        w.compression = -DROOP;
        w.wheelY = mount.y - w.restLen - DROOP;
        w.onGround = false;
      }
    }

    // --- Pass 2: suspension forces, tyres, wheel dynamics, apply forces ---
    const Y = THREE.MathUtils.clamp(ang.y, -3.0, 3.0);
    for (const key of WHEEL_KEYS) {
      const w = this.wheels.get(key)!;
      const mount = this.sMountW[key];
      const Craw = this.sCraw[key];
      const C = w.compression;

      if (w.onGround) {
        // Vertical velocity at this corner's top mount relative to COM.
        const rxM = mount.x - com.x;
        const ryM = mount.y - com.y;
        const rzM = mount.z - com.z;
        this.sVelMount.set(
          lin.x + ang.y * rzM - ang.z * ryM,
          lin.y + ang.z * rxM - ang.x * rzM,
          lin.z + ang.x * ryM - ang.y * rxM,
        );
        // Moving down (-Y) compresses the strut (+cDot).
        const cDot = -this.sVelMount.y;
        let fz = w.k * C;
        const cDamp = THREE.MathUtils.clamp(
          cDot * (cDot >= 0 ? w.cBump : w.cReb) * c.dampScale,
          -0.6 * w.loadRef,
          1.2 * w.loadRef,
        );
        fz += cDamp;
        const mate = this.wheels.get(OTHER_SIDE[key])!;
        fz += w.arb * (C - mate.compression) * 0.5 * c.arbScale;
        if (Craw > SUSP_MAX) {
          fz += 120000 * (Craw - SUSP_MAX) * (Craw - SUSP_MAX) * c.stopScale;
        }
        const fCap = w.k * SUSP_MAX + 2.0 * w.loadRef;
        w.Fz = THREE.MathUtils.clamp(fz, 0, fCap);
      } else {
        w.Fz = 0;
      }

      w.fzS += (w.Fz - w.fzS) * Math.min(1, dt / 0.15);

      // Force application point at the wheel hub (world space, never aliased).
      const point = this.sPoint.set(mount.x, w.wheelY, mount.z);
      const rx = point.x - com.x;
      const ry = point.y - com.y;
      const rz = point.z - com.z;

      // Chassis velocity at wheel contact in world space using capped yaw rate Y.
      this.sVelW.set(
        lin.x + Y * rz - ang.z * ry,
        lin.y + ang.z * rx - ang.x * rz,
        lin.z + ang.x * ry - Y * rx,
      );

      // Project horizontal contact velocity into chassis yaw frame, then steered wheel frame.
      const vFwd = this.sVelW.x * this.sFwd.x + this.sVelW.z * this.sFwd.z;
      const vRight = this.sVelW.x * this.sRight.x + this.sVelW.z * this.sRight.z;
      const d = w.steerAngle;
      const cosD = Math.cos(d);
      const sinD = Math.sin(d);
      const vf = vFwd * cosD + vRight * sinD; // along wheel forward (+ = forward)
      const vr = vRight * cosD - vFwd * sinD; // along wheel right (+ = right)
      w.vf = vf;

      const u = w.omega * w.radius;
      const s = (u - vf) / Math.max(Math.abs(vf), Math.abs(u), 2.0);

      const loaded = w.onGround && w.Fz > 0.03 * w.loadRef;
      if (loaded) {
        w.tyre.compute(
          {
            slipAngle: Math.atan2(vr, Math.max(0.6, Math.abs(vf))),
            slipRatio: s,
            Fz: w.Fz,
            speed: Math.abs(vf),
            dt,
          },
          w.front ? 1.08 : 1.14,
          c.grip,
          w.loadRef,
          this.tf,
        );
        w.fx = this.tf.fx;
        w.fy = this.tf.fy;
        w.peak = this.tf.peak;
      } else {
        w.tyre.reset();
        w.fx = 0;
        w.fy = 0;
        w.peak = 0;
      }

      // Rolling resistance (opposes motion: negative when moving forward).
      const rr = loaded ? -ROLL_RES * w.Fz * Math.tanh(vf / 0.4) : 0;

      // Wheel rotation dynamics — implicit in the longitudinal tyre slope.
      const norm = Math.max(Math.abs(vf), Math.abs(u), 2.0);
      const bL = 1.5 + 7.5 * Math.min(1, Math.abs(vf) / 1.5);
      const slope = loaded ? (w.peak * bL * TYRE_C0) / (1 + 64 * s * s) : 0;
      const cEff = (slope * w.radius) / norm;

      const wPrev = w.omega;
      if (w.omega === 0 && w.brakeTorque > 0) {
        // Static brake hold: stays locked unless drive + tyre torque overcomes brake torque.
        const netT = w.driveTorque + rr * w.radius - w.fx * w.radius;
        if (Math.abs(netT) <= w.brakeTorque) {
          w.omega = 0;
        } else {
          const effT = netT - Math.sign(netT) * w.brakeTorque;
          w.omega += (dt * effT) / (WHEEL_INERTIA + dt * cEff * w.radius);
        }
      } else {
        const tb = w.brakeTorque * Math.sign(w.omega);
        const T = w.driveTorque - tb + rr * w.radius;
        w.omega += (dt * (T - w.fx * w.radius)) / (WHEEL_INERTIA + dt * cEff * w.radius);
        if (w.brakeTorque > 0 && wPrev * w.omega <= 0) {
          w.omega = 0;
        }
      }

      const fTot = loaded ? w.fx + cEff * (w.omega - wPrev) : 0;
      w.fx = fTot;

      // Wheel spin bound (prevents unbounded spin on unloaded wheels).
      const uMax = (1.6 * Math.max(Math.abs(vf), 6.0)) / w.radius;
      if (w.omega > uMax) w.omega = uMax;
      if (w.omega < -uMax) w.omega = -uMax;

      // Parked dead-quiet clamp when completely at rest.
      if (Math.abs(w.driveTorque) < 5 && Math.abs(vf) < 0.05 && Math.abs(w.omega) < 0.2) {
        w.omega = 0;
      }
      w.spinAngle += w.omega * dt;

      // Force at contact: horizontal tyre force in yaw-only world plane + world-up Fz.
      if (w.Fz > 0 || fTot !== 0 || w.fy !== 0) {
        const ffCar = fTot * cosD - w.fy * sinD; // along car forward
        const fxCar = fTot * sinD + w.fy * cosD; // along car right
        this.sForceW
          .set(0, w.Fz, 0)
          .addScaledVector(this.sFwd, ffCar)
          .addScaledVector(this.sRight, fxCar);
        this.body.addForceAtPoint(
          { x: this.sForceW.x, y: this.sForceW.y, z: this.sForceW.z },
          { x: point.x, y: point.y, z: point.z },
          true,
        );
      }
    }

    // Trace for the playtest bridge (~8 Hz of simulation time).
    this.dbgFrame++;
    if (this.traceOn && this.simT - this.traceT >= 0.125) {
      this.traceT = this.simT;
      const lv = this.body.linvel();
      const av = this.body.angvel();
      const e = new THREE.Euler().setFromQuaternion(this.quat, "YXZ");
      const fzSum = WHEEL_KEYS.reduce((acc, k) => acc + this.wheels.get(k)!.Fz, 0);
      this.trace.push(
        `t=${this.simT.toFixed(2)} y=${this.pos.y.toFixed(2)} vy=${lv.y.toFixed(2)} ` +
          `Fzsum=${fzSum.toFixed(0)} ` +
          `spd=${Math.hypot(lv.x, lv.z).toFixed(1)} yaw=${av.y.toFixed(2)} ` +
          `pitch=${(e.x * 57.3).toFixed(1)} roll=${(e.z * 57.3).toFixed(1)} ` +
          `Fz=[${WHEEL_KEYS.map((k) => this.wheels.get(k)!.Fz.toFixed(0)).join(",")}] ` +
          `C=[${WHEEL_KEYS.map((k) => this.wheels.get(k)!.compression.toFixed(2)).join(",")}] ` +
          `wR=[${WHEEL_KEYS.map((k) => this.wheels.get(k)!.omega.toFixed(0)).join(",")}]`,
      );
      if (this.trace.length > 40) this.trace.splice(0, this.trace.length - 40);
    }

    // --- aero drag at COM ---
    if (speed > 0.1) {
      const drag = 0.5 * AIR_RHO * CDA * speed * speed;
      this.body.addForce({ x: (-lin.x / speed) * drag, y: 0, z: (-lin.z / speed) * drag }, true);
    }

    // Emergency floor guard (only triggers if the chassis drops below 0.20 m above the ground
    // the suspension rays hit this step; on maps the ground is not at y = 0).
    const floorC = Number.isFinite(floorY) ? floorY + 0.2 - this.pos.y : 0;
    if (floorC > 0) {
      const fy = Math.min(
        1.8 * m * G,
        260000 * floorC * floorC - THREE.MathUtils.clamp(lin.y * 40000, -16000, 16000),
      );
      this.body.addForce({ x: 0, y: Math.max(0, fy), z: 0 }, true);
    }

    this.stepSpeed = speed;
    this.stepYaw = ang.y;
    this.stepFwd = fwdSpeed;
  }

  /** Second half of a substep, after the world step. */
  postStep(dt: number): void {
    const speed = this.stepSpeed;
    const fwdSpeed = this.stepFwd;
    // Extreme safety clamps only (unreachable during normal driving).
    const lv = this.body.linvel();
    const vlen = Math.hypot(lv.x, lv.y, lv.z);
    if (vlen > 80) {
      const sc = 80 / vlen;
      this.body.setLinvel({ x: lv.x * sc, y: lv.y * sc, z: lv.z * sc }, true);
    }
    const av = this.body.angvel();
    const alen = Math.hypot(av.x, av.y, av.z);
    if (alen > 20) {
      const sc = 20 / alen;
      this.body.setAngvel({ x: av.x * sc, y: av.y * sc, z: av.z * sc }, true);
    }

    // Reset both force and torque accumulators each substep (Rapier persists both).
    this.body.resetForces(true);
    this.body.resetTorques(true);
    this.readBodyState();

    this.gLong = THREE.MathUtils.lerp(this.gLong, (speed - this.prevSpeed) / dt, 0.15);
    this.gLat = THREE.MathUtils.lerp(this.gLat, this.stepYaw * Math.max(fwdSpeed, 0), 0.15);
    this.prevSpeed = speed;
  }

  private frontSaturation(): number {
    let sat = 0;
    for (const w of this.wheels.values()) {
      if (w.front && w.peak > 1) {
        sat = Math.max(sat, Math.min(1.4, Math.hypot(w.fx, w.fy) / w.peak));
      }
    }
    return sat;
  }

  private torqueAt(rpm: number): number {
    const curve = this.def.torque_curve_nm;
    if (rpm <= curve[0][0]) return curve[0][1];
    for (let i = 1; i < curve.length; i++) {
      if (rpm <= curve[i][0]) {
        const [r0, t0] = curve[i - 1];
        const [r1, t1] = curve[i];
        return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
      }
    }
    return curve[curve.length - 1][1];
  }

  private gearRatio(gear = this.gear): number {
    if (gear === -1) return this.def.reverse * this.def.final_drive;
    if (gear >= 1) return this.def.gears[gear - 1] * this.def.final_drive;
    return 0;
  }

  private drivetrain(dt: number, c: StepControls, fwdSpeed: number): void {
    const def = this.def;
    const redline = def.redline_rpm;
    const fl = this.wheels.get("FL")!;
    const fr = this.wheels.get("FR")!;
    const wheelOmega = (Math.abs(fl.omega) + Math.abs(fr.omega)) / 2;
    this.drvOmega += (wheelOmega - this.drvOmega) * Math.min(1, dt / 0.1);

    if (this.shiftAnimTimer > 0) {
      this.shiftAnimTimer = Math.max(0, this.shiftAnimTimer - dt);
    }

    // Engage 1st from neutral on throttle (when not in reverse).
    if (this.gear === 0 && c.throttle > 0.1 && !this.reverseMode) {
      const prev = this.gear;
      this.gear = 1;
      this.launchT = 0;
      this.triggerShiftAnim(prev, this.gear);
    }

    if (this.shiftCooldown > 0) this.shiftCooldown -= dt;

    // Auto gearbox: base shift decisions on rpmFromWheels (never flared RPM) with cooldown.
    if (this.gearTimer > 0) {
      this.gearTimer -= dt;
      this.clutch = 0;
      if (this.gearTimer <= 0) {
        this.gearTimer = 0;
        this.clutch = 1;
      }
    } else if (this.gear >= 1 && this.shiftCooldown <= 0) {
      const curGr = this.gearRatio();
      const rpmWheels = (this.drvOmega * 60 * curGr) / (2 * Math.PI);
      const loaded = c.throttle > 0.25;
      if (loaded && rpmWheels > redline * 0.92 && this.gear < def.gears.length) {
        const prev = this.gear;
        this.gear++;
        this.gearTimer = SHIFT_TIME;
        this.shiftCooldown = SHIFT_COOLDOWN;
        this.clutch = 0;
        this.triggerShiftAnim(prev, this.gear);
      } else if (this.gear > 1) {
        const lowerGr = this.gearRatio(this.gear - 1);
        const rpmInLower = (this.drvOmega * 60 * lowerGr) / (2 * Math.PI);
        const downThresh = c.throttle > 0.7 ? redline * 0.45 : Math.max(IDLE_RPM * 1.7, redline * 0.28);
        if (rpmWheels < downThresh && rpmInLower < redline * 0.85) {
          const prev = this.gear;
          this.gear--;
          this.gearTimer = SHIFT_TIME;
          this.shiftCooldown = SHIFT_COOLDOWN;
          this.clutch = 0;
          this.triggerShiftAnim(prev, this.gear);
        }
      }
    }

    const gr = this.gearRatio();
    const speed = Math.hypot(this.body.linvel().x, this.body.linvel().z);

    // Standing-start clutch ramp for 1st gear and Reverse.
    const launchGear = this.gear === 1 || this.gear === -1;
    if (launchGear && speed < 3 && c.throttle > 0.25 && this.gearTimer <= 0) {
      this.launchT = Math.min(1, this.launchT + dt / 0.45);
    } else if (!launchGear || speed >= 3 || c.throttle < 0.15 || this.gearTimer > 0) {
      this.launchT = 1;
      if (this.gearTimer <= 0) this.clutch = 1;
    }
    const clutch = this.gearTimer > 0 ? 0 : Math.min(this.clutch, this.launchT);

    // Engine RPM: track wheel speed through gearbox; zero slip flare during shifts.
    const rpmFromWheels = (this.drvOmega * 60 * gr) / (2 * Math.PI);
    const slipRpm =
      this.gearTimer > 0
        ? 0
        : c.throttle * (redline - IDLE_RPM) * 0.45 * (1 - clutch);
    const stallFloor = launchGear && c.throttle > 0.25 && this.gearTimer <= 0 ? 2200 : IDLE_RPM;
    const target = Math.max(stallFloor, rpmFromWheels + slipRpm);
    this.rpm = THREE.MathUtils.lerp(this.rpm, target, Math.min(1, dt * 14));

    // Rev limiter with hysteresis.
    if (this.rpm > redline) this.revCut = true;
    else if (this.rpm < redline - 120) this.revCut = false;

    const dir = this.gear === -1 ? -1 : 1;
    let torque = 0;
    if (this.gear !== 0 && !this.revCut && clutch > 0) {
      torque = this.torqueAt(Math.min(this.rpm, redline)) * DRIVETRAIN_EFF * c.throttle * clutch;
      if (launchGear && clutch < 0.95) torque *= 1 + 0.4 * (1 - clutch);

      // Traction control: proportional cut, smoothed with 300 ms lag.
      const sL = slipOf(fl) * dir;
      const sR = slipOf(fr) * dir;
      const sMax = 0.28 - 0.015 * c.tcLevel;
      const sAvg = (sL + sR) / 2;
      const tcTarget =
        c.tcLevel > 0 && sAvg > sMax ? Math.max(0.5, 1 - (sAvg - sMax) * 1.2) : 1;
      this.tcFactor += (tcTarget - this.tcFactor) * Math.min(1, dt / 0.3);
      torque *= this.tcFactor;
    }

    // Apply gear direction (+1 forward, -1 reverse).
    let wheelSignedTorque = torque * dir;

    // Engine braking on closed throttle when clutch is locked and car is moving.
    if (this.gear !== 0 && c.throttle < 0.03 && clutch > 0.95 && Math.abs(fwdSpeed) > 0.5) {
      const eb = (8 + this.rpm * 0.012) * clutch;
      wheelSignedTorque -= Math.sign(fwdSpeed) * eb;
    }

    // Open differential: equal torque to both front wheels, limited by lower-grip corner.
    const capL = 1.15 * fl.fzS * fl.radius + 30;
    const capR = 1.15 * fr.fzS * fr.radius + 30;
    const cap = Math.min(capL, capR);
    const perWheel = (wheelSignedTorque * gr) / 2;
    let wheelT = Math.sign(perWheel) * Math.min(Math.abs(perWheel), cap);

    // Reverse speed cap (~30 km/h = 8.33 m/s) with smooth taper from 7.5 m/s.
    if (this.gear === -1 && wheelT < 0 && fwdSpeed < -7.5) {
      const fade = THREE.MathUtils.clamp((-fwdSpeed - 7.5) / 0.83, 0, 1);
      wheelT *= 1 - fade;
    }

    for (const w of this.wheels.values()) {
      w.driveTorque = w.front ? wheelT : 0;
    }
  }

  private brakes(c: StepControls, fwdSpeed: number, rearSlip: number): void {
    const m = this.def.mass_kg;
    const total = 1.35 * m * G; // ~1.35 g at full pedal
    const frontShare = (total * c.brakeBias) / 2;
    const rearShare = (total * (1 - c.brakeBias)) / 2;

    const esc = this.escWheel(c.escLevel, fwdSpeed, rearSlip);
    const dragF = Math.abs(fwdSpeed) < 0.25 ? 0 : 15; // gentle driveline coast drag (N/wheel)

    for (const w of this.wheels.values()) {
      const share = w.front ? frontShare : rearShare;
      let f = share * c.brake + (c.throttle < 0.05 ? dragF : 0);

      // ABS operates above ~5.5 km/h (1.5 m/s) so the car stops cleanly to 0 km/h.
      if (c.abs && c.brake > 0.05 && Math.abs(fwdSpeed) > 1.5) {
        const s = slipOf(w) * Math.sign(fwdSpeed);
        if (s < -0.15) w.absRelease = true;
        else if (s > -0.07) w.absRelease = false;
        if (w.absRelease) f *= 0.05;
      } else {
        w.absRelease = false;
      }

      if (!w.front && c.handbrake) f += total * 0.3;
      if (esc.wheel === w.key) f += esc.add;

      // Cap brake torque generously above tyre peak so locked stops hold cleanly.
      const maxT = Math.max(w.Fz * w.radius * 2.0, c.brake > 0.05 ? 400 : 0);
      w.brakeTorque = Math.max(0, Math.min(f * w.radius, maxT));
    }
  }

  /** Basic stability control (damps excess yaw by braking one wheel). */
  private escWheel(level: number, fwdSpeed: number, rearSlip: number): { wheel: WheelKey | null; add: number } {
    if (level <= 0) return { wheel: null, add: 0 };
    const ang = this.body.angvel();
    const speed = Math.hypot(this.body.linvel().x, this.body.linvel().z);
    if (speed < 8 || fwdSpeed < 4) return { wheel: null, add: 0 };
    // Reference yaw rate from bicycle model, clamped to physically achievable lateral grip (~1.0 g).
    const rawDesired = (-fwdSpeed * Math.tan(this.steering.roadAngle)) / this.def.wheelbase_m;
    const maxPhysYaw = (1.0 * G) / Math.max(4, fwdSpeed);
    const desired = THREE.MathUtils.clamp(rawDesired, -maxPhysYaw, maxPhysYaw);
    const err = ang.y - desired;
    const oversteer =
      (Math.abs(err) > 0.08 && Math.sign(err) === Math.sign(desired || err)) ||
      Math.abs(rearSlip) > 0.14;
    // Never brake the inner rear for understeer while the tail is already sliding.
    const understeer =
      !oversteer &&
      Math.abs(rearSlip) < 0.06 &&
      Math.abs(desired) > 0.08 &&
      Math.abs(err) > 0.12 &&
      Math.abs(err) < Math.abs(desired) * 0.8;
    if (!oversteer && !understeer) return { wheel: null, add: 0 };
    const excess = oversteer ? Math.max(Math.abs(err) - 0.08, Math.abs(rearSlip) - 0.14) : Math.abs(err) - 0.12;
    const mag = Math.min(1, excess / 0.4) * level * 0.25 * (1.35 * this.def.mass_kg * G);
    const turningRight = desired < 0 || (desired === 0 && ang.y < 0);
    // Oversteer: brake OUTER front wheel to create counter-yaw torque.
    if (oversteer) return { wheel: turningRight ? "FL" : "FR", add: mag };
    // Understeer: lightly brake INNER rear wheel to help pull the nose in.
    return { wheel: turningRight ? "RR" : "RL", add: mag * 0.35 };
  }

  private readBodyState(): void {
    const t = this.body.translation();
    this.pos.set(t.x, t.y, t.z);
    const r = this.body.rotation();
    this.quat.set(r.x, r.y, r.z, r.w);
  }

  /** Snapshot for HUD / playtest bridge. */
  state(): VehicleState {
    const lin = this.body.linvel();
    const ang = this.body.angvel();
    const inv = this.sInv.copy(this.quat).invert();
    const local = new THREE.Vector3(lin.x, 0, lin.z).applyQuaternion(inv);
    const fwd = -local.z;
    const fl = this.wheels.get("FL")!;
    const gearStr = formatGear(this.gear);
    const shifting = this.shiftAnimTimer > 0;
    return {
      speedKmh: Math.hypot(lin.x, lin.z) * 3.6,
      rpm: Math.round(this.rpm),
      gear: gearStr,
      shifting,
      shiftProgress: shifting ? 1 - this.shiftAnimTimer / HAND_SHIFT_TIME : 0,
      fromGear: shifting ? formatGear(this.shiftFromGear) : gearStr,
      toGear: shifting ? formatGear(this.shiftToGear) : gearStr,
      roadAngle: this.steering.roadAngle,
      steeringWheelAngle: this.steering.steeringWheelAngle,
      rearSlip: fwd > 1 ? Math.atan2(local.x, Math.abs(fwd)) : 0,
      braking: fl.brakeTorque > 10,
      reverse: this.reverseMode,
      gLat: this.gLat / G,
      gLong: this.gLong / G,
      yawRate: ang.y,
    };
  }
}

function formatGear(gear: number): string {
  return gear === -1 ? "R" : gear === 0 ? "N" : String(gear);
}

function slipOf(w: WheelSim): number {
  const u = w.omega * w.radius;
  return (u - w.vf) / Math.max(Math.abs(w.vf), Math.abs(u), 1.0);
}
