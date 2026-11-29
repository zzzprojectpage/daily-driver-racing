// Drive mode on the test pad: fixed-step physics, interpolated visuals,
// chase camera, HUD, playtest snapshot.
import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { Vehicle, CG_HEIGHT, type StepControls, type VehicleState } from "./vehicle/vehicle";
import type { CarDef } from "./cars";
import type { LoadedCar } from "./showroom";
import type { DriveWorld } from "./world/types";
import { CrashSystem } from "./crash/crash";

/** Mouse look range while driving (radians). */
const MOUSE_YAW_MAX = 15 * (Math.PI / 180);
const MOUSE_PITCH_MAX = 8 * (Math.PI / 180);
import type { Hud } from "./hud";
import type { Controls, Input } from "./inputs";
import type { DriverRig } from "./drivers/driver";
import type { DashboardGauges } from "./gauges";
import { tuning } from "./tuning";
import { audio, type AiFrame } from "./audio/audio";

const STEP = 1 / 240;
const NO_CARS: readonly AiFrame[] = [];
const DEG = Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0);

/** What a race session plugs into the player's drive (src/race/session.ts). */
export interface RaceHooks {
  /** Open world: keep free-roam keys (T next start, Enter after a crash) and the crash screen. */
  readonly freeRoam?: boolean;
  /** Player start (grid slot) instead of the map's spawn. */
  readonly spawn: { x: number; y: number; z: number; yawDeg: number };
  /** Change the player's controls this frame (countdown hold, busted). */
  controls(c: { throttle: number; brake: number; steer: number; handbrake: boolean }): void;
  /** Every substep, after the player's forces and before the shared world step. */
  beforeWorldStep(dt: number): void;
  /** Every substep, after the shared world step. */
  afterWorldStep(dt: number): void;
  /** Once per frame after physics (rules, AI visuals, HUD). */
  frame(dt: number, alpha: number): void;
  /** Enter pressed: return true when the race used it. */
  enter(): boolean;
  /** AI cars for engine/siren sound (positions, rpm, siren). */
  audioCars?(): readonly AiFrame[];
}

export type CameraMode = "cockpit" | "chase-near" | "chase-far" | "bumper";
export const CAMERA_MODES: readonly CameraMode[] = ["cockpit", "chase-near", "chase-far", "bumper"];

interface WheelRig {
  steerGroup: THREE.Group;
  spinGroup: THREE.Group;
  caliperGroup: THREE.Group | null;
  saved: { parent: THREE.Object3D; pos: THREE.Vector3; quat: THREE.Quaternion; scale: THREE.Vector3 };
  caliperSaved: { parent: THREE.Object3D; pos: THREE.Vector3; quat: THREE.Quaternion; scale: THREE.Vector3 } | null;
}

export class Drive {
  readonly camera = new THREE.PerspectiveCamera(60, 1, 0.05, 600);
  readonly vehicle: Vehicle;

  private readonly chassisRig = new THREE.Group();
  private readonly wheelRigs = new Map<string, WheelRig>();
  private accumulator = 0;
  private cameraMode: CameraMode = "cockpit";
  private readonly camPos = new THREE.Vector3();
  private readonly camLook = new THREE.Vector3();
  private readonly camLocal = new THREE.Vector3();
  private readonly camOffset = new THREE.Vector3();
  private readonly camLookTarget = new THREE.Vector3();
  private readonly camEuler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly camQuat = new THREE.Quaternion();
  private headRoll = 0;
  private headPitch = 0;
  private headYaw = 0;
  private lookYaw = 0;
  private swRestQuat: THREE.Quaternion | null = null;
  private readonly swAxis = new THREE.Vector3();
  private readonly swQuat = new THREE.Quaternion();
  private readonly fwdScratch = new THREE.Vector3();
  private driverRig: DriverRig | null = null;
  private readonly gauges: DashboardGauges | null;

  private spawnIndex = 0;
  private readonly crash: CrashSystem;

  constructor(
    R: typeof RAPIER,
    private pad: DriveWorld,
    readonly def: CarDef,
    private car: LoadedCar,
    private input: Input,
    private hud: Hud,
    private onExit: () => void,
    driverRig: DriverRig | null = null,
    readonly race: RaceHooks | null = null,
  ) {
    const world = pad.world;
    this.vehicle = new Vehicle(R, world, def, pad.groundCollider, race ? race.spawn : pad.spawn, {
      carCollisions: !!race,
    });
    this.camera.far = pad.viewFar;
    this.camera.updateProjectionMatrix();
    // One step up front: Rapier's query pipeline only knows the colliders
    // after a step, so the first suspension ray casts would all miss.
    world.step();
    pad.scene.add(this.chassisRig);
    this.crash = new CrashSystem(world, pad, this.vehicle.bodyCollider, car, def, document.getElementById("app") ?? document.body);
    this.crash.showOverlay = !race || !!race.freeRoam;
    this.attachVisuals();
    this.driverRig = driverRig;
    this.driverRig?.setCockpitMode(this.cameraMode === "cockpit");
    this.car.mirrors.setActive(this.cameraMode === "cockpit");
    this.gauges = car.gauges;
    this.syncVisuals(1);

    const start = this.chassisRig.position;
    this.camPos.copy(start).add(new THREE.Vector3(0, 1.9, 7.5));
    this.camLook.copy(start);
    const st = this.vehicle.state();
    const zeroCtrl: Controls = {
      throttle: 0,
      brake: 0,
      steer: 0,
      handbrake: false,
      lookX: 0,
      lookBack: false,
    };
    this.updateDriver(0, st, zeroCtrl);
    this.gauges?.update(0, st.speedKmh, st.rpm);
    this.updateCamera(0, st, zeroCtrl);
  }

  /** Car position, heading (yaw: 0 = facing -Z, positive = turned left) and speed, for the minimap. */
  pose(): { x: number; z: number; yaw: number; speedKmh: number } {
    const f = this.poseFwd.set(0, 0, -1).applyQuaternion(this.vehicle.quat);
    return { x: this.vehicle.pos.x, z: this.vehicle.pos.z, yaw: Math.atan2(-f.x, -f.z), speedKmh: this.vehicle.state().speedKmh };
  }
  private readonly poseFwd = new THREE.Vector3();

  /** The player's car is wrecked (crash rules). */
  get wrecked(): boolean {
    return this.crash.gameOver;
  }

  /** Put the car at a point (crash reset too); used by T and by dev tools. */
  teleport(sp: { x: number; y: number; z: number; yawDeg: number }): void {
    this.vehicle.setSpawn(sp);
    this.vehicle.respawn();
    this.crash.reset();
  }

  setDriver(rig: DriverRig | null): void {
    this.driverRig = rig;
    if (this.driverRig) {
      this.driverRig.setCockpitMode(this.cameraMode === "cockpit");
      this.updateDriver(0, this.vehicle.state(), this.input.controls());
    }
  }

  get currentCameraMode(): CameraMode {
    return this.cameraMode;
  }

  setCameraMode(mode: CameraMode): void {
    const prev = this.cameraMode;
    this.cameraMode = mode;
    this.driverRig?.setCockpitMode(mode === "cockpit");
    this.car.mirrors.setActive(mode === "cockpit");
    if ((mode === "chase-near" || mode === "chase-far") && prev !== "chase-near" && prev !== "chase-far") {
      this.snapChaseCamera();
    }
    this.updateCamera(0, this.vehicle.state(), this.input.controls());
  }

  cycleCamera(): void {
    const idx = CAMERA_MODES.indexOf(this.cameraMode);
    const next = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length];
    this.setCameraMode(next);
  }

  private snapChaseCamera(): void {
    const isNear = this.cameraMode === "chase-near";
    const baseDist = tuning.num("cam.chaseDistance", 7.5);
    const dist = isNear ? Math.max(3.8, baseDist * 0.68) : baseDist;
    const height = isNear ? 1.6 : 1.9;
    const q = this.chassisRig.quaternion;
    this.camPos.set(0, height, dist).applyQuaternion(q).add(this.chassisRig.position);
    this.camPos.y = Math.max(this.camPos.y, 0.55);
    this.camLook.set(0, isNear ? 0.65 : 0.55, -3).applyQuaternion(q).add(this.chassisRig.position);
  }

  /** Reparent car + wheels + steering wheel into the chassis rig (AGENTS.md rig rule). */
  private attachVisuals(): void {
    const root = this.car.root;
    this.chassisRig.add(root);
    // The GLB origin is on the ground, the body origin is the CG: every mesh
    // hangs CG_HEIGHT below it. Same constant as the physics (vehicle.ts).
    root.position.set(0, -CG_HEIGHT, 0);

    for (const key of ["FL", "FR", "RL", "RR"] as const) {
      const node = this.car.nodes.wheels[key];
      if (!node) continue;
      const def = this.def.wheels[key];
      const saved = {
        parent: node.parent!,
        pos: node.position.clone(),
        quat: node.quaternion.clone(),
        scale: node.scale.clone(),
      };
      const center = def.center;
      const steerGroup = new THREE.Group();
      steerGroup.position.set(center[0], center[1] - CG_HEIGHT, center[2]);
      const spinGroup = new THREE.Group();
      steerGroup.add(spinGroup);
      this.chassisRig.add(steerGroup);
      spinGroup.add(node);
      node.position.set(0, 0, 0);
      node.quaternion.identity();
      node.scale.set(1, 1, 1);

      // Brake calipers: steer and travel vertically with the hub, never spin
      let caliperGroup: THREE.Group | null = null;
      let caliperSaved: WheelRig["caliperSaved"] = null;
      if (def.caliper_node) {
        const cal = this.car.root.getObjectByName(def.caliper_node);
        if (cal && cal.parent) {
          caliperSaved = {
            parent: cal.parent,
            pos: cal.position.clone(),
            quat: cal.quaternion.clone(),
            scale: cal.scale.clone(),
          };
          caliperGroup = new THREE.Group();
          caliperGroup.position.set(center[0], center[1] - CG_HEIGHT, center[2]);
          this.chassisRig.add(caliperGroup);
          caliperGroup.add(cal);
          cal.position.set(0, 0, 0);
          cal.quaternion.identity();
        }
      }

      this.wheelRigs.set(key, { steerGroup, spinGroup, caliperGroup, saved, caliperSaved });
    }

    const sw = this.car.nodes.steeringWheel;
    if (sw) {
      this.swRestQuat = sw.quaternion.clone();
    }
  }

  /** Restore the GLB hierarchy (used when leaving drive mode). */
  detachVisuals(): void {
    for (const rig of this.wheelRigs.values()) {
      const node = rig.spinGroup.children[0] as THREE.Object3D;
      rig.spinGroup.remove(node);
      node.position.copy(rig.saved.pos);
      node.quaternion.copy(rig.saved.quat);
      node.scale.copy(rig.saved.scale);
      rig.saved.parent.add(node);
      if (rig.caliperGroup && rig.caliperSaved) {
        const cal = rig.caliperGroup.children[0] as THREE.Object3D;
        rig.caliperGroup.remove(cal);
        cal.position.copy(rig.caliperSaved.pos);
        cal.quaternion.copy(rig.caliperSaved.quat);
        cal.scale.copy(rig.caliperSaved.scale);
        rig.caliperSaved.parent.add(cal);
      }
      this.chassisRig.remove(rig.steerGroup);
      if (rig.caliperGroup) this.chassisRig.remove(rig.caliperGroup);
    }
    this.wheelRigs.clear();

    const sw = this.car.nodes.steeringWheel;
    if (sw && this.swRestQuat) {
      sw.quaternion.copy(this.swRestQuat);
    }

    if (this.driverRig) {
      this.driverRig.setCockpitMode(false);
      this.driverRig.update(0, {
        seatForward: tuning.num("seat.forward", 0),
        seatHeight: tuning.num("seat.height", 0),
        handGripAngleDeg: tuning.num("driver.handGripAngle", 90),
      });
    }
    this.gauges?.reset();
    this.car.mirrors.setActive(false);

    this.crash.dispose();
    this.bindMouse(false);
    this.chassisRig.remove(this.car.root);
    this.vehicle.dispose();
  }

  private lastDt = 0;
  /** smoothed physics ms and substeps per frame (playtest bridge) */
  readonly perf = { phys: 0, steps: 0 };

  update(dt: number): void {
    this.lastDt = dt;
    if (this.input.pressed("Escape")) {
      this.onExit();
      return;
    }
    if (this.input.pressed("KeyR")) this.vehicle.toggleReverse();
    if (this.race && !this.race.freeRoam) {
      if (this.input.pressed("Enter") || this.input.pressed("NumpadEnter")) this.race.enter();
    } else if (this.input.pressed("KeyT") && this.pad.spawns.length) {
      // Next start point of the map (or back to the start on a one-point map).
      this.spawnIndex = (this.spawnIndex + 1) % this.pad.spawns.length;
      this.vehicle.setSpawn(this.pad.spawns[this.spawnIndex]);
      this.vehicle.respawn();
      this.crash.reset();
    }
    if ((!this.race || this.race.freeRoam) && this.crash.gameOver && (this.input.pressed("Enter") || this.input.pressed("NumpadEnter"))) {
      this.crash.reset();
      this.vehicle.respawn();
    }
    if (this.input.cameraCyclePressed()) this.cycleCamera();

    const c = this.input.controls();
    this.autoReverse(dt, c);
    if (this.crash.gameOver) {
      // wrecked: no drive, brakes on
      c.throttle = 0;
      c.brake = 1;
      c.handbrake = true;
    }
    this.race?.controls(c);
    this.accumulator += Math.min(dt, 0.1);
    const stepCtrl: StepControls = {
      throttle: c.throttle,
      brake: c.brake,
      steer: c.steer,
      handbrake: c.handbrake,
      brakeBias: tuning.num("brake.bias", 0.7),
      abs: tuning.bool("assist.abs", true),
      grip: tuning.num("tyre.grip", 1),
      tcLevel: tuning.bool("assist.tc", true) ? 2 : 0,
      escLevel: tuning.bool("assist.esc", true) ? 2 : 0,
      dampScale: tuning.num("susp.damp", 1),
      arbScale: tuning.num("susp.arb", 1),
      stopScale: tuning.num("susp.stop", 1),
      countersteer: tuning.num("steer.countersteer", 0.3),
      steerSpeed: tuning.num("steer.speed", 3),
      highSpeedLockDeg: tuning.num("steer.highSpeedLockDeg", 7),
      fullLockDeg: tuning.num("steer.fullLockDeg", this.def.max_wheel_angle_deg),
    };
    let steps = 0;
    const tPhys = performance.now();
    // Cap at 24 sub-steps (0.1 s) to prevent mobile physics spiral-of-death after a frame hitch.
    while (this.accumulator >= STEP && steps < 24) {
      if (this.race) {
        this.vehicle.applyStep(STEP, stepCtrl);
        this.race.beforeWorldStep(STEP);
        this.pad.world.step();
        this.vehicle.postStep(STEP);
        this.race.afterWorldStep(STEP);
      } else {
        this.vehicle.step(STEP, stepCtrl);
      }
      this.accumulator -= STEP;
      steps++;
    }
    if (steps === 24) this.accumulator = 0;
    this.perf.phys += (performance.now() - tPhys - this.perf.phys) * 0.1;
    this.perf.steps += (steps - this.perf.steps) * 0.1;

    // safety net: anything that leaves the world comes back to spawn
    if (this.vehicle.pos.y < this.pad.killY || !Number.isFinite(this.vehicle.pos.y)) {
      this.vehicle.respawn();
    }
    this.race?.frame(dt, this.accumulator / STEP);

    this.syncVisuals(this.accumulator / STEP);

    const st = this.vehicle.state();
    const lv = this.vehicle.body.linvel();
    this.crash.update(dt, st.speedKmh, this.crashVel.set(lv.x, lv.y, lv.z));
    this.updateDriver(dt, st, c);
    this.gauges?.update(dt, st.speedKmh, st.rpm);
    this.hud.update(st.speedKmh, st.gear, st.rpm, this.def.redline_rpm);
    this.pad.update(this.vehicle.pos);
    this.updateCamera(dt, st, c);
    const sh = this.crash.shakeAmount;
    if (sh > 0) this.camera.position.add(this.crashVel.set((Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh));
    // sound: never affects the drive (no-op while audio is locked, loading or missing)
    audio.driveFrame(
      dt,
      {
        rpm: st.rpm,
        throttle: this.crash.gameOver ? 0 : c.throttle,
        speedKmh: st.speedKmh,
        revCut: this.vehicle.limiter,
        shifting: st.shifting,
        squeal: this.vehicle.tyreSlip(),
        interior: this.cameraMode === "cockpit",
        camera: this.camera,
        crash: this.crash.last,
      },
      this.race?.audioCars?.() ?? NO_CARS,
    );
  }

  private readonly crashVel = new THREE.Vector3();
  private reverseHold = 0;

  /**
   * Arcade reverse: hold S / ↓ when (almost) stopped and the car backs up; W / ↑ when stopped in
   * reverse goes forward again. In reverse, S / ↓ is the gas and W / ↑ the brake. R still works.
   */
  private autoReverse(dt: number, c: { throttle: number; brake: number }): void {
    const speed = this.vehicle.state().speedKmh;
    const rev = this.vehicle.isReverse;
    const wantsSwitch = rev ? c.throttle > 0.5 && c.brake < 0.1 : c.brake > 0.5 && c.throttle < 0.1;
    if (wantsSwitch && speed < 2) {
      this.reverseHold += dt;
      if (this.reverseHold > 0.25) {
        this.vehicle.toggleReverse();
        this.reverseHold = 0;
      }
    } else {
      this.reverseHold = 0;
    }
    if (this.vehicle.isReverse) {
      const gas = c.brake;
      c.brake = c.throttle;
      c.throttle = gas;
    }
  }

  private updateDriver(dt: number, st: VehicleState, c: Controls): void {
    if (!this.driverRig) return;
    this.driverRig.update(dt, {
      steeringWheelAngle: st.steeringWheelAngle,
      shifting: st.shifting,
      shiftProgress: st.shiftProgress,
      fromGear: st.fromGear,
      toGear: st.toGear,
      gear: st.gear,
      throttle: c.throttle,
      brake: c.brake,
      gLat: st.gLat,
      yawRate: st.yawRate,
      seatForward: tuning.num("seat.forward", 0),
      seatHeight: tuning.num("seat.height", 0),
      handGripAngleDeg: tuning.num("driver.handGripAngle", 90),
    });
  }

  private syncVisuals(alpha: number): void {
    const v = this.vehicle;
    // chassis (interpolated)
    this.chassisRig.position.lerpVectors(v.prevPos, v.pos, alpha);
    this.chassisRig.quaternion.slerpQuaternions(v.prevQuat, v.quat, alpha);

    for (const [key, rig] of this.wheelRigs) {
      const w = v.wheels.get(key as import("./vehicle/vehicle").WheelKey)!;
      rig.steerGroup.rotation.y = -w.steerAngle; // + angle = steered right
      rig.spinGroup.rotation.x = -w.spinAngle; // + omega rolls the car forward
      // Chassis-local hub travel along the suspension strut
      const hubY = w.center.y + (w.compression - w.eq);
      rig.steerGroup.position.y = hubY;
      if (rig.caliperGroup) {
        rig.caliperGroup.position.y = hubY;
        rig.caliperGroup.rotation.y = -w.steerAngle;
      }
    }

    const sw = this.car.nodes.steeringWheel;
    if (sw && this.swRestQuat) {
      this.swAxis.set(...this.def.steering_wheel.axis).normalize();
      this.swQuat.setFromAxisAngle(this.swAxis, -v.steering.steeringWheelAngle);
      sw.quaternion.copy(this.swQuat).multiply(this.swRestQuat);
    }
  }

  // ---- mouse & touch look: drag on canvas to look around (free 360° when stopped or touch-dragging) ----
  private mouseYaw = 0;
  private mousePitch = 0;
  private mouseIdle = 0;
  private dragging = false;
  private touchLookId: number | null = null;
  private touchLastX = 0;
  private touchLastY = 0;
  private freeLook = false;
  private readonly onPointerDown = (e: PointerEvent) => {
    if ((e.target as HTMLElement)?.tagName !== "CANVAS") return;
    if (e.pointerType === "mouse") {
      if (e.button === 0) this.dragging = true;
    } else if (this.touchLookId === null) {
      this.touchLookId = e.pointerId;
      this.touchLastX = e.clientX;
      this.touchLastY = e.clientY;
      this.mouseIdle = 0;
    }
  };
  private readonly onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === "mouse") {
      const dx = e.movementX || 0;
      const dy = e.movementY || 0;
      if (!dx && !dy) return;
      this.mouseIdle = 0;
      if (this.freeLook && this.dragging) {
        this.mouseYaw -= dx * 0.005;
        this.mousePitch = THREE.MathUtils.clamp(this.mousePitch - dy * 0.004, -60 * DEG, 45 * DEG);
      } else if (!this.freeLook) {
        this.mouseYaw = THREE.MathUtils.clamp(this.mouseYaw - dx * 0.0016, -MOUSE_YAW_MAX, MOUSE_YAW_MAX);
        this.mousePitch = THREE.MathUtils.clamp(this.mousePitch - dy * 0.0012, -MOUSE_PITCH_MAX, MOUSE_PITCH_MAX);
      }
      return;
    }
    if (e.pointerId !== this.touchLookId) return;
    const dx = e.clientX - this.touchLastX;
    const dy = e.clientY - this.touchLastY;
    this.touchLastX = e.clientX;
    this.touchLastY = e.clientY;
    if (!dx && !dy) return;
    this.mouseIdle = 0;
    this.mouseYaw -= dx * 0.006;
    this.mousePitch = THREE.MathUtils.clamp(this.mousePitch - dy * 0.0045, -60 * DEG, 45 * DEG);
  };
  private readonly onPointerUp = (e: PointerEvent) => {
    if (e.pointerType === "mouse") this.dragging = false;
    else if (e.pointerId === this.touchLookId) this.touchLookId = null;
  };
  private mouseBound = false;

  private bindMouse(on: boolean): void {
    if (on === this.mouseBound) return;
    this.mouseBound = on;
    if (!on) {
      this.dragging = false;
      this.touchLookId = null;
    }
    const f = on ? window.addEventListener : window.removeEventListener;
    f.call(window, "pointermove", this.onPointerMove as EventListener);
    f.call(window, "pointerdown", this.onPointerDown as EventListener);
    f.call(window, "pointerup", this.onPointerUp as EventListener);
    f.call(window, "pointercancel", this.onPointerUp as EventListener);
  }

  /** Free look while stopped or touch-dragging; driving off eases the view back ahead once released. */
  private updateMouseLook(dt: number, speedKmh: number): void {
    this.bindMouse(true);
    if (this.touchLookId !== null) {
      this.mouseIdle = 0;
      return;
    }
    this.mouseIdle += dt;
    if (speedKmh < 3) {
      this.freeLook = true;
    } else if (speedKmh > 8) {
      this.freeLook = false;
    }
    if (!this.freeLook) {
      // unwrap any full turns made while stopped, then ease into the small driving range
      this.mouseYaw = Math.atan2(Math.sin(this.mouseYaw), Math.cos(this.mouseYaw));
      const back = Math.min(1, dt * (this.mouseIdle > 0.6 ? 2.5 : 0.8));
      const yawT = THREE.MathUtils.clamp(this.mouseYaw, -MOUSE_YAW_MAX, MOUSE_YAW_MAX);
      const pitchT = THREE.MathUtils.clamp(this.mousePitch, -MOUSE_PITCH_MAX, MOUSE_PITCH_MAX);
      const rest = this.mouseIdle > 0.6 ? 0 : 1;
      this.mouseYaw += (yawT * rest - this.mouseYaw) * back;
      this.mousePitch += (pitchT * rest - this.mousePitch) * back;
    }
  }

  private updateCamera(dt: number, st: VehicleState, c: Controls): void {
    this.updateMouseLook(dt, st.speedKmh);
    const targetLookYaw = (c.lookBack ? Math.PI : -c.lookX * (55 * DEG)) + this.mouseYaw;
    const lookAlpha = dt > 0 ? Math.min(1, dt * 12) : 1;
    // shortest way round, so a 360 drag never spins back the long way
    const diff = Math.atan2(Math.sin(targetLookYaw - this.lookYaw), Math.cos(targetLookYaw - this.lookYaw));
    this.lookYaw += diff * lookAlpha;

    const q = this.chassisRig.quaternion;
    let fov = 60;

    if (this.cameraMode === "cockpit") {
      const seatFwd = tuning.num("seat.forward", 0);
      const seatH = tuning.num("seat.height", 0);
      const eye = this.driverRig?.driverEye ?? this.def.driver_eye;
      this.camLocal.set(
        eye[0],
        eye[1] - CG_HEIGHT + seatH,
        eye[2] - seatFwd,
      );
      this.camera.position.copy(this.camLocal).applyQuaternion(q).add(this.chassisRig.position);

      const hm = tuning.num("cam.headMotion", 1.0);
      const shiftGlance = st.shifting ? Math.sin(Math.PI * THREE.MathUtils.clamp(st.shiftProgress, 0, 1)) : 0;
      const targetRoll = THREE.MathUtils.clamp(-st.gLat * 1.6, -2, 2) * DEG * hm;
      const targetPitch = (THREE.MathUtils.clamp(st.gLong * 1.5, -1.5, 1.5) * hm - 5.5 * shiftGlance) * DEG;
      const targetYaw = THREE.MathUtils.clamp(st.yawRate * 0.12, -0.14, 0.14) * hm - 6.0 * DEG * shiftGlance;
      const hmAlpha = dt > 0 ? Math.min(1, dt * 8) : 1;
      this.headRoll = THREE.MathUtils.lerp(this.headRoll, targetRoll, hmAlpha);
      this.headPitch = THREE.MathUtils.lerp(this.headPitch, targetPitch, hmAlpha);
      this.headYaw = THREE.MathUtils.lerp(this.headYaw, targetYaw, hmAlpha);

      const basePitch = -11 * DEG * Math.max(0, Math.cos(this.lookYaw));
      this.camEuler.set(basePitch + this.headPitch + this.mousePitch, this.headYaw + this.lookYaw, this.headRoll, "YXZ");
      this.camQuat.setFromEuler(this.camEuler);
      this.camera.quaternion.copy(q).multiply(this.camQuat);
      fov = THREE.MathUtils.clamp(tuning.num("cam.fov", 60), 45, 75);
    } else if (this.cameraMode === "bumper") {
      this.camLocal.set(
        0,
        Math.max(0.75, this.def.size_m.height_incl_antenna * 0.58) - CG_HEIGHT,
        -this.def.size_m.length * 0.42,
      );
      this.camera.position.copy(this.camLocal).applyQuaternion(q).add(this.chassisRig.position);
      this.camEuler.set(this.mousePitch, this.lookYaw, 0, "YXZ");
      this.camQuat.setFromEuler(this.camEuler);
      this.camera.quaternion.copy(q).multiply(this.camQuat);
      fov = 62;
    } else {
      const isNear = this.cameraMode === "chase-near";
      const baseDist = tuning.num("cam.chaseDistance", 7.5);
      const dist = isNear ? Math.max(3.8, baseDist * 0.68) : baseDist;
      const height = isNear ? 1.6 : 1.9;
      // orbit: mouse pitch raises/lowers the camera around the car (drag down = look from above)
      const elev = Math.atan2(height - 0.6, dist) - this.mousePitch;
      const r = Math.hypot(height - 0.6, dist);
      this.camOffset
        .set(0, 0.6 + Math.sin(THREE.MathUtils.clamp(elev, -0.05, 1.3)) * r, Math.cos(THREE.MathUtils.clamp(elev, -0.05, 1.3)) * r)
        .applyAxisAngle(UP, this.lookYaw)
        .applyQuaternion(q)
        .add(this.chassisRig.position);
      this.camOffset.y = Math.max(this.camOffset.y, 0.55);
      const posAlpha = dt > 0 ? Math.min(1, dt * (isNear ? 6 : 4)) : 1;
      this.camPos.lerp(this.camOffset, posAlpha);
      // looking round the car: aim at the car itself instead of ahead of it
      const ahead = c.lookBack ? 3 : Math.abs(this.mouseYaw) > 0.5 ? 0 : -3;
      this.camLookTarget
        .set(0, isNear ? 0.65 : 0.55, ahead)
        .applyQuaternion(q)
        .add(this.chassisRig.position);
      const lookLerp = dt > 0 ? Math.min(1, dt * (isNear ? 7 : 5)) : 1;
      this.camLook.lerp(this.camLookTarget, lookLerp);
      this.camera.position.copy(this.camPos);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.camLook);
      fov = isNear
        ? 55 + Math.min(13, (st.speedKmh / 60) * 6)
        : 55 + Math.min(17, (st.speedKmh / 60) * 8);
    }

    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  snapshot(): Record<string, unknown> {
    const st = this.vehicle.state();
    const pos = this.vehicle.pos;
    // World-space height probe of the body and front-left wheel mesh.
    this.chassisRig.updateMatrixWorld(true);
    const probe: Record<string, number> = {};
    {
      const bb = new THREE.Box3();
      const body = this.car.nodes.body;
      if (body) {
        bb.makeEmpty();
        bb.expandByObject(body);
        probe.bodyMinY = +bb.min.y.toFixed(3);
        probe.bodyMaxY = +bb.max.y.toFixed(3);
      }
      const fl = this.wheelRigs.get("FL")?.spinGroup.children[0];
      if (fl) {
        bb.makeEmpty();
        bb.expandByObject(fl);
        probe.wheelMinY = +bb.min.y.toFixed(3);
        probe.wheelMaxY = +bb.max.y.toFixed(3);
      }
    }
    const dbg: Record<string, unknown> = {};
    for (const [k, w] of this.vehicle.wheels) {
      dbg[k] = {
        w: +w.omega.toFixed(1),
        Fz: Math.round(w.Fz),
        fx: Math.round(w.fx),
        C: +w.compression.toFixed(3),
        Td: Math.round(w.driveTorque),
        y: +(pos.y + w.center.y).toFixed(2),
      };
    }
    const fwd = this.fwdScratch.set(0, 0, -1).applyQuaternion(this.vehicle.quat);
    const rawHeading = ((Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI + 360) % 360;
    const headingDeg = +rawHeading.toFixed(1) % 360;
    return {
      crash: { gameOver: this.crash.gameOver, last: this.crash.last },
      mode: "drive",
      car: this.def.id,
      cameraMode: this.cameraMode,
      driver: this.driverRig?.def.id ?? "none",
      driverJoints: this.driverRig?.debugJoints() ?? null,
      gauges: this.gauges?.snapshot() ?? null,
      rig: probe,
      wheelDbg: dbg,
      trace: this.vehicle.trace.slice(),
      dbgFrame: this.vehicle.dbgFrame,
      acc: +this.accumulator.toFixed(4),
      physMs: +this.perf.phys.toFixed(1),
      stepsPerFrame: +this.perf.steps.toFixed(1),
      dt: +this.lastDt.toFixed(4),
      speedKmh: +st.speedKmh.toFixed(1),
      rpm: st.rpm,
      gear: st.gear,
      shifting: st.shifting,
      shiftProgress: +st.shiftProgress.toFixed(3),
      fromGear: st.fromGear,
      toGear: st.toGear,
      lap: 0,
      lapTimeMs: 0,
      carPosition: [+pos.x.toFixed(2), +pos.y.toFixed(2), +pos.z.toFixed(2)],
      headingDeg,
      reverse: st.reverse,
      gLat: +st.gLat.toFixed(2),
      gLong: +st.gLong.toFixed(2),
    };
  }
}
