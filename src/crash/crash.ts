// Crashes: impact detection, damage (dents), airbags and Game Over.
//
// After each frame's physics the car's body box is checked for contacts with wall-group colliders
// (buildings, barriers, tree trunks, poles). The impact speed is the speed the car lost in the last
// 0.25 s while touching. What was hit decides the outcome:
//   tree      >= 30 km/h: the tree falls, Game Over.      >= 22 km/h: the tree falls, the car drives on.
//   building  >= 35 km/h: Game Over.
//   lamp/sign >= 15 km/h: the pole falls; >= 60 km/h: Game Over.
// Every hit above 8 km/h dents the body where it touched. Game Over fires the airbags and stops the
// car; Enter restarts at the start point, Esc goes back to car select.
import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { CarDef } from "../cars";
import type { LoadedCar } from "../showroom";
import type { DriveWorld, HitKind } from "../world/types";
import { VEHICLE_GROUP } from "../vehicle/vehicle";

export interface CrashEvent {
  kind: HitKind;
  impactKmh: number;
  fatal: boolean;
}

const MIN_IMPACT = 8;
const RULES: Record<HitKind, { fall?: number; fatal: number }> = {
  tree: { fall: 22, fatal: 30 },
  lamp: { fall: 15, fatal: 60 },
  signal: { fall: 15, fatal: 60 },
  building: { fatal: 35 },
  barrier: { fatal: 45 },
};
const LABEL: Record<HitKind, string> = {
  tree: "a tree",
  lamp: "a lamp post",
  signal: "a traffic light",
  building: "a building",
  barrier: "a barrier",
};

export class CrashSystem {
  gameOver = false;
  /** Show the GAME OVER box (race mode shows its own result screen instead). */
  showOverlay = true;
  last: CrashEvent | null = null;
  private history: { t: number; v: number }[] = [];
  private t = 0;
  private cooldown = 0;
  private readonly dented = new Map<THREE.BufferGeometry, { pos: Float32Array; nor: Float32Array | null }>();
  private readonly airbags: THREE.Mesh[] = [];
  private airbagT = -1;
  private shake = 0;
  private readonly overlay: HTMLElement;
  private readonly tmp = new THREE.Vector3();

  constructor(
    private readonly world: RAPIER.World,
    private readonly pad: DriveWorld,
    private readonly bodyCollider: RAPIER.Collider,
    private readonly car: LoadedCar,
    private readonly def: CarDef,
    parent: HTMLElement,
  ) {
    this.overlay = document.createElement("div");
    this.overlay.id = "crash-overlay";
    this.overlay.innerHTML = `<div class="crash-box"><h2>GAME OVER</h2><p id="crash-why"></p>
      <p class="crash-keys">Enter — try again · Esc — car select</p></div>`;
    this.overlay.style.display = "none";
    parent.appendChild(this.overlay);
  }

  /** Camera shake amount (metres) for the drive camera, decays quickly. */
  get shakeAmount(): number {
    return this.shake;
  }

  /** Call once per frame after the physics steps. */
  update(dt: number, speedKmh: number, carVel: THREE.Vector3): CrashEvent | null {
    this.t += dt;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.shake = Math.max(0, this.shake - dt * 1.5);
    this.animateAirbags(dt);
    this.history.push({ t: this.t, v: speedKmh });
    while (this.history.length && this.history[0].t < this.t - 0.25) this.history.shift();
    if (this.gameOver || this.cooldown > 0) return null;

    // Contacts of the car body with anything in the wall group.
    let best: { col: RAPIER.Collider; point: THREE.Vector3; normal: THREE.Vector3 } | null = null;
    this.world.contactPairsWith(this.bodyCollider, (other) => {
      if (best) return;
      // other cars (race mode) are not crashes; the race rules handle them
      if ((other.collisionGroups() >>> 16) & VEHICLE_GROUP) return;
      this.world.contactPair(this.bodyCollider, other, (manifold, flipped) => {
        if (best || manifold.numSolverContacts() === 0) return;
        const p = manifold.solverContactPoint(0);
        const n = manifold.normal();
        const s = flipped ? -1 : 1;
        best = { col: other, point: new THREE.Vector3(p.x, p.y, p.z), normal: new THREE.Vector3(n.x * s, n.y * s, n.z * s) };
      });
    });
    if (!best) return null;
    const hit = best as { col: RAPIER.Collider; point: THREE.Vector3; normal: THREE.Vector3 };
    const vMax = this.history.reduce((m, h) => Math.max(m, h.v), 0);
    const impact = vMax - speedKmh;
    if (impact < MIN_IMPACT) return null;
    this.cooldown = 0.4;

    const dir = carVel.lengthSq() > 0.01 ? carVel.clone().setY(0).normalize() : hit.normal.clone().setY(0).normalize();
    const kind: HitKind = this.pad.classifyHit?.(hit.col, hit.point, dir, impact) ?? "building";
    const rule = RULES[kind];
    const fatal = impact >= rule.fatal;
    this.dent(hit.point, impact);
    this.shake = Math.min(0.25, 0.04 + impact / 300);
    const ev: CrashEvent = { kind, impactKmh: Math.round(impact), fatal };
    this.last = ev;
    if (fatal) this.triggerGameOver(ev);
    return ev;
  }

  /** Push the body in around the contact point (car-local), deeper for harder hits. */
  private dent(worldPoint: THREE.Vector3, impact: number): void {
    const body = this.car.nodes.body ?? this.car.root;
    const depth = THREE.MathUtils.clamp(impact / 160, 0.02, 0.32);
    const radius = THREE.MathUtils.clamp(0.35 + impact / 120, 0.4, 1.1);
    body.updateWorldMatrix(true, true);
    body.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || /wheel|tyre|tire|rim|caliper|steering|glass_int|mirror/i.test(m.name)) return;
      const g = m.geometry;
      const pos = g.getAttribute("position") as THREE.BufferAttribute;
      if (!pos || pos.itemSize !== 3) return;
      if (!this.dented.has(g)) {
        const nor = g.getAttribute("normal") as THREE.BufferAttribute | undefined;
        this.dented.set(g, { pos: new Float32Array(pos.array as ArrayLike<number>), nor: nor ? new Float32Array(nor.array as ArrayLike<number>) : null });
      }
      const inv = m.matrixWorld.clone().invert();
      const local = this.tmp.copy(worldPoint).applyMatrix4(inv);
      // dent direction: from the contact point toward the mesh centre, in mesh space
      g.computeBoundingBox();
      const centre = g.boundingBox!.getCenter(new THREE.Vector3());
      const push = centre.clone().sub(local).setY(0);
      if (push.lengthSq() < 1e-6) return;
      push.normalize();
      const sx = new THREE.Vector3().setFromMatrixScale(m.matrixWorld).x || 1;
      const r = radius / sx;
      const d = depth / sx;
      const arr = pos.array as Float32Array;
      let changed = false;
      for (let i = 0; i < pos.count; i++) {
        const dx = arr[i * 3] - local.x;
        const dy = arr[i * 3 + 1] - local.y;
        const dz = arr[i * 3 + 2] - local.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist >= r) continue;
        const k = (1 - dist / r) ** 2 * d;
        arr[i * 3] += push.x * k + (Math.random() - 0.5) * k * 0.15;
        arr[i * 3 + 1] += (Math.random() - 0.5) * k * 0.2;
        arr[i * 3 + 2] += push.z * k + (Math.random() - 0.5) * k * 0.15;
        changed = true;
      }
      if (changed) {
        pos.needsUpdate = true;
        g.computeVertexNormals();
      }
    });
  }

  private triggerGameOver(ev: CrashEvent): void {
    this.gameOver = true;
    this.deployAirbags();
    const why = this.overlay.querySelector("#crash-why")!;
    why.textContent = `You hit ${LABEL[ev.kind]} at ${ev.impactKmh} km/h. The airbags went off.`;
    if (this.showOverlay) this.overlay.style.display = "";
  }

  private deployAirbags(): void {
    const sw = this.def.steering_wheel.pivot;
    const mat = new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.85, metalness: 0 });
    const geo = new THREE.SphereGeometry(0.3, 20, 14);
    // driver: in front of the hub, towards the driver (+Z is rearward in car space)
    const driver = new THREE.Mesh(geo, mat);
    driver.position.set(sw[0], sw[1] + 0.04, sw[2] + 0.2);
    driver.scale.set(0.001, 0.001, 0.001);
    driver.userData.full = new THREE.Vector3(1.0, 0.9, 0.62);
    // passenger: mirrored across the car, out of the dashboard top
    const pass = new THREE.Mesh(geo, mat);
    pass.position.set(-sw[0], sw[1] + 0.12, sw[2] + 0.05);
    pass.scale.set(0.001, 0.001, 0.001);
    pass.userData.full = new THREE.Vector3(1.25, 1.0, 0.85);
    for (const a of [driver, pass]) {
      a.castShadow = false;
      a.name = "airbag";
      this.car.root.add(a);
      this.airbags.push(a);
    }
    this.airbagT = 0;
  }

  private animateAirbags(dt: number): void {
    if (this.airbagT < 0) return;
    this.airbagT += dt;
    // full in 50 ms, then sag slowly to 70 % as the gas vents
    const k = this.airbagT < 0.05 ? this.airbagT / 0.05 : Math.max(0.7, 1 - (this.airbagT - 0.4) * 0.15);
    for (const a of this.airbags) {
      const f = a.userData.full as THREE.Vector3;
      a.scale.set(f.x * k, f.y * k, f.z * k);
    }
  }

  /** Undo dents and airbags, hide the overlay (restart or leaving drive mode). */
  reset(): void {
    for (const [g, orig] of this.dented) {
      const pos = g.getAttribute("position") as THREE.BufferAttribute;
      (pos.array as Float32Array).set(orig.pos);
      pos.needsUpdate = true;
      const nor = g.getAttribute("normal") as THREE.BufferAttribute | undefined;
      if (nor && orig.nor) {
        (nor.array as Float32Array).set(orig.nor);
        nor.needsUpdate = true;
      }
    }
    this.dented.clear();
    for (const a of this.airbags) a.removeFromParent();
    this.airbags.length = 0;
    this.airbagT = -1;
    this.gameOver = false;
    this.last = null;
    this.shake = 0;
    this.history.length = 0;
    this.overlay.style.display = "none";
  }

  dispose(): void {
    this.reset();
    this.overlay.remove();
  }
}
