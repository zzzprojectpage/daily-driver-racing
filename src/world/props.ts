// Instanced street props for OSM maps: trees (near/far detail levels), street lamps, traffic
// lights and fountain jets. Prototype meshes come from <map>_props.glb, instances from
// <map>_props.json (made by tools/maps/bl_build_osm.py). Instances are grouped in 200 m tiles so
// three.js can cull whole tiles; trees switch to a cheap mesh beyond NEAR_TREES metres.
import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { HitKind } from "./types";

/** [x, z, rotY, scaleXZ, scaleY, variant?] in metres / radians. */
type Inst = [number, number, number, number, number, number?];
export interface PropsFile {
  tree?: Inst[];
  lamp?: Inst[];
  lamp_ornate?: Inst[];
  signal?: Inst[];
  jet?: Inst[];
}

const TILE = 400;
const NEAR_TREES = 200;
const PROP_RANGE = 450;
const FAR_TREES = 900;
const SHADOW_R = 70;
const SHADOW_MAX = 500;

interface TileSet {
  cx: number;
  cz: number;
  near: THREE.Object3D[];
  far: THREE.Object3D[];
  props: THREE.Object3D[];
}

export class PropField {
  readonly group = new THREE.Group();
  private readonly tiles: TileSet[] = [];
  private lastUpdate = new THREE.Vector3(1e9, 0, 1e9);
  readonly count: Record<string, number> = {};
  private readonly treeGrid = new Map<string, Inst[]>();
  private readonly shadowMeshes: THREE.InstancedMesh[] = [];
  private readonly lastShadow = new THREE.Vector3(1e9, 0, 1e9);
  /** Every instanced copy (near/far/variant) of each prop, for knocking it over. */
  private readonly refs = new Map<Inst, { im: THREE.InstancedMesh; i: number }[]>();
  private readonly kindOf = new Map<Inst, HitKind>();
  private readonly poleGrid = new Map<string, Inst[]>();
  private readonly fallen = new Set<Inst>();
  private falling: { e: Inst; axis: THREE.Vector3; t: number; accel: number }[] = [];
  /** The one trimesh collider holding every trunk and pole. */
  collider: RAPIER.Collider | null = null;
  private readonly R: typeof RAPIER;
  private readonly world: RAPIER.World;
  private readonly data: PropsFile;

  constructor(protoRoot: THREE.Object3D, data: PropsFile, R: typeof RAPIER, world: RAPIER.World) {
    this.group.name = "props";
    this.R = R;
    this.world = world;
    this.data = data;
    const protos = new Map<string, THREE.Mesh[]>();
    protoRoot.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      // A multi-material prototype is a Group of Meshes; a single one is the Mesh itself.
      const key = (m.parent && m.parent !== protoRoot && m.parent.name ? m.parent.name : m.name).replace(/\.\d+$/, "");
      if (!protos.has(key)) protos.set(key, []);
      protos.get(key)!.push(m);
    });
    // Props use Lambert shading: thousands of leaf pixels with full PBR (and again in each car
    // mirror) cost about a quarter of the frame on the GTX 750 Ti.
    for (const meshes of protos.values())
      for (const m of meshes) {
        const std = m.material as THREE.MeshStandardMaterial;
        const mat = new THREE.MeshLambertMaterial({
          name: std.name,
          color: std.color,
          map: std.map,
          emissive: std.emissive,
          emissiveIntensity: std.emissiveIntensity,
        });
        if (/jet/i.test(std.name)) {
          mat.transparent = true;
          mat.opacity = 0.55;
          mat.depthWrite = false;
        }
        if (/impostor/i.test(std.name)) {
          // tree rendered from a scanned model: cut-out leaves on crossed planes, lit from above
          mat.alphaTest = 0.5;
          mat.transparent = false;
          // Both sides as real faces with "up" normals: a DoubleSide material would flip the
          // normal on back faces and leave half of every crown unlit (black).
          mat.side = THREE.FrontSide;
          const g = m.geometry;
          const n = g.getAttribute("normal") as THREE.BufferAttribute | undefined;
          if (n) {
            for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
            n.needsUpdate = true;
          }
          if (g.index) {
            const a = Array.from(g.index.array as ArrayLike<number>);
            const back: number[] = [];
            for (let i = 0; i < a.length; i += 3) back.push(a[i], a[i + 2], a[i + 1]);
            g.setIndex([...a, ...back]);
          }
        }
        m.material = mat;
        std.dispose();
      }

    const tiles = new Map<string, TileSet>();
    const tileOf = (x: number, z: number): TileSet => {
      const tx = Math.floor(x / TILE);
      const tz = Math.floor(z / TILE);
      const k = `${tx},${tz}`;
      let t = tiles.get(k);
      if (!t) {
        t = { cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, near: [], far: [], props: [] };
        tiles.set(k, t);
      }
      return t;
    };

    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const col = new THREE.Color();

    /** Build instanced meshes per tile for one prototype and a list of instances. */
    const place = (proto: string, list: Inst[], bucket: "near" | "far" | "props", shadow: boolean, tint?: (i: number) => THREE.Color | null) => {
      const meshes = protos.get(proto);
      if (!meshes || !list.length) return;
      const byTile = new Map<TileSet, Inst[]>();
      for (const e of list) {
        const t = tileOf(e[0], e[1]);
        if (!byTile.has(t)) byTile.set(t, []);
        byTile.get(t)!.push(e);
      }
      for (const [t, items] of byTile) {
        for (const src of meshes) {
          const im = new THREE.InstancedMesh(src.geometry, src.material, items.length);
          items.forEach((e, i) => {
            q.setFromAxisAngle(up, e[2]);
            m4.compose(pos.set(e[0], 0, e[1]), q, scl.set(e[3], e[4], e[3]));
            im.setMatrixAt(i, m4);
            if (!this.refs.has(e)) this.refs.set(e, []);
            this.refs.get(e)!.push({ im, i });
            const c = tint && /leaves|impostor/i.test((src.material as THREE.Material).name) ? tint(i) : null;
            if (c) im.setColorAt(i, c);
          });
          im.instanceMatrix.needsUpdate = true;
          if (im.instanceColor) im.instanceColor.needsUpdate = true;
          im.computeBoundingSphere();
          im.updateMatrixWorld(true);
          im.matrixAutoUpdate = false;
          im.castShadow = shadow;
          // impostor trees would shadow their own crossed planes (black crowns): no shadows on them
          im.receiveShadow = !/impostor/i.test((src.material as THREE.Material).name);
          t[bucket].push(im);
          this.group.add(im);
        }
      }
    };

    const trees = data.tree ?? [];
    const leafTint = () => col.setRGB(0.82 + Math.random() * 0.22, 0.86 + Math.random() * 0.18, 0.8 + Math.random() * 0.2).clone();
    // No prop casts sun shadows from its tile (a whole 400 m tile would be drawn into the shadow
    // map); the shadow proxies below cast them for the trees around the car.
    place("tree_near_0", trees.filter((e) => (e[5] ?? 0) === 0), "near", false, leafTint);
    place("tree_near_1", trees.filter((e) => (e[5] ?? 0) === 1), "near", false, leafTint);
    place("tree_far_0", trees.filter((e) => (e[5] ?? 0) === 0), "far", false, leafTint);
    place("tree_far_1", trees.filter((e) => (e[5] ?? 0) === 1), "far", false, leafTint);
    place("lamp", data.lamp ?? [], "props", false);
    place("lamp_ornate", data.lamp_ornate ?? [], "props", false);
    place("signal", data.signal ?? [], "props", false);
    place("jet", data.jet ?? [], "props", false);

    // Shadow proxies: an invisible copy of the trees within SHADOW_R of the car that only
    // renders into the shadow map (the depth pass ignores colorWrite).
    for (const e of trees) {
      const k = `${Math.floor(e[0] / 50)},${Math.floor(e[1] / 50)}`;
      if (!this.treeGrid.has(k)) this.treeGrid.set(k, []);
      this.treeGrid.get(k)!.push(e);
    }
    const shadowSrc = protos.get("tree_near_0") ?? protos.get("tree_far_0");
    if (shadowSrc) {
      const srcMat = shadowSrc[0].material as THREE.MeshLambertMaterial;
      const hidden = new THREE.MeshBasicMaterial({
        colorWrite: false,
        depthWrite: false,
        map: srcMat.map,
        alphaTest: srcMat.alphaTest || 0,
        side: THREE.DoubleSide,
      });
      for (const src of shadowSrc) {
        const im = new THREE.InstancedMesh(src.geometry, hidden, SHADOW_MAX);
        im.count = 0;
        im.castShadow = true;
        im.receiveShadow = false;
        im.frustumCulled = false;
        this.shadowMeshes.push(im);
        this.group.add(im);
      }
    }
    for (const k of ["tree", "lamp", "lamp_ornate", "signal", "jet"] as const) this.count[k] = data[k]?.length ?? 0;
    this.tiles = [...tiles.values()];

    for (const [k, list] of [["tree", trees], ["lamp", data.lamp], ["lamp", data.lamp_ornate], ["signal", data.signal]] as [HitKind, Inst[] | undefined][])
      for (const e of list ?? []) {
        this.kindOf.set(e, k);
        const g = `${Math.floor(e[0] / 10)},${Math.floor(e[1] / 10)}`;
        if (!this.poleGrid.has(g)) this.poleGrid.set(g, []);
        this.poleGrid.get(g)!.push(e);
      }
    this.rebuildCollider();
  }

  /**
   * Trunks and poles stop the car (wall group: membership 0x0004, filter 0x0002). All of them
   * go into ONE trimesh collider (a hexagonal prism each): thousands of separate colliders make
   * every Rapier step (240 per second) slow. Fallen props are left out.
   */
  private rebuildCollider(): void {
    if (this.collider) this.world.removeCollider(this.collider, false);
    const verts: number[] = [];
    const idx: number[] = [];
    const SIDES = 6;
    const pole = (list: Inst[] | undefined, r: (e: Inst) => number, h: number) => {
      for (const e of list ?? []) {
        if (this.fallen.has(e)) continue;
        const base = verts.length / 3;
        const rad = r(e);
        for (let k = 0; k < SIDES; k++) {
          const a = (k / SIDES) * Math.PI * 2;
          const x = e[0] + Math.cos(a) * rad;
          const z = e[1] + Math.sin(a) * rad;
          verts.push(x, -0.5, z, x, h, z);
        }
        for (let k = 0; k < SIDES; k++) {
          const a0 = base + k * 2;
          const a1 = base + ((k + 1) % SIDES) * 2;
          idx.push(a0, a1, a1 + 1, a0, a1 + 1, a0 + 1);
        }
      }
    };
    pole(this.data.tree, (e) => 0.3 * e[3], 3);
    pole(this.data.lamp, () => 0.14, 3);
    pole(this.data.lamp_ornate, () => 0.2, 3);
    pole(this.data.signal, () => 0.1, 3);
    this.collider = idx.length
      ? this.world.createCollider(
          this.R.ColliderDesc.trimesh(new Float32Array(verts), new Uint32Array(idx))
            .setFriction(0.5)
            .setCollisionGroups((0x0004 << 16) | 0x0002),
        )
      : null;
  }

  /**
   * The car hit the prop collider at `p`: find the trunk or pole, knock it over if the hit was
   * hard enough (trees from 22 km/h, lamps and signals from 15), and say what it was.
   */
  hit(p: THREE.Vector3, dir: THREE.Vector3, impactKmh: number): HitKind | null {
    let best: Inst | null = null;
    let bd = 3.0;
    const gx = Math.floor(p.x / 10);
    const gz = Math.floor(p.z / 10);
    for (let x = gx - 1; x <= gx + 1; x++)
      for (let z = gz - 1; z <= gz + 1; z++)
        for (const e of this.poleGrid.get(`${x},${z}`) ?? []) {
          if (this.fallen.has(e)) continue;
          const d = Math.hypot(e[0] - p.x, e[1] - p.z);
          if (d < bd) {
            bd = d;
            best = e;
          }
        }
    if (!best) return null;
    const kind = this.kindOf.get(best) ?? "tree";
    if (impactKmh >= (kind === "tree" ? 22 : 15)) {
      this.fallen.add(best);
      // fall away from the car: rotate about the horizontal axis perpendicular to travel
      const axis = new THREE.Vector3(0, 1, 0).cross(dir.clone().setY(0).normalize()).normalize();
      if (axis.lengthSq() < 0.5) axis.set(1, 0, 0);
      this.falling.push({ e: best, axis, t: 0, accel: kind === "tree" ? 3.2 + impactKmh / 40 : 7 + impactKmh / 20 });
      this.rebuildCollider();
      this.lastShadow.set(1e9, 0, 1e9);
    }
    return kind;
  }

  /** Animate props that are falling over (rigid rotation about the base, with one small bounce). */
  animate(dt: number): void {
    if (!this.falling.length) return;
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const qy = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const MAX = Math.PI / 2 - 0.06;
    this.falling = this.falling.filter((f) => {
      f.t += dt;
      let a = 0.5 * f.accel * f.t * f.t;
      const tHit = Math.sqrt((2 * MAX) / f.accel);
      if (f.t > tHit) a = MAX - Math.abs(Math.sin((f.t - tHit) * 9)) * Math.max(0, 0.12 - (f.t - tHit) * 0.2);
      a = Math.min(a, MAX);
      const e = f.e;
      q.setFromAxisAngle(f.axis, a).multiply(qy.setFromAxisAngle(up, e[2]));
      m4.compose(pos.set(e[0], 0, e[1]), q, scl.set(e[3], e[4], e[3]));
      for (const r of this.refs.get(e) ?? []) {
        r.im.setMatrixAt(r.i, m4);
        r.im.instanceMatrix.needsUpdate = true;
      }
      return f.t < tHit + 0.8;
    });
  }

  /** Show near trees close to the car, far trees further out, props within range. */
  update(p: THREE.Vector3, viewFar: number): void {
    if (this.shadowMeshes.length && p.distanceToSquared(this.lastShadow) > 100) this.updateShadows(p);
    if (p.distanceToSquared(this.lastUpdate) < 25) return;
    this.lastUpdate.copy(p);
    for (const t of this.tiles) {
      const d = Math.hypot(t.cx - p.x, t.cz - p.z) - TILE * 0.5;
      const near = d < NEAR_TREES;
      for (const o of t.near) o.visible = near;
      for (const o of t.far) o.visible = !near && d < Math.min(viewFar, FAR_TREES);
      for (const o of t.props) o.visible = d < PROP_RANGE;
    }
  }

  /** Refill the shadow proxies with the trees nearest the car. */
  private updateShadows(p: THREE.Vector3): void {
    this.lastShadow.copy(p);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    let n = 0;
    const gx = Math.floor(p.x / 50);
    const gz = Math.floor(p.z / 50);
    const r = Math.ceil(SHADOW_R / 50);
    for (let x = gx - r; x <= gx + r && n < SHADOW_MAX; x++)
      for (let z = gz - r; z <= gz + r && n < SHADOW_MAX; z++)
        for (const e of this.treeGrid.get(`${x},${z}`) ?? []) {
          if (n >= SHADOW_MAX) break;
          if (this.fallen.has(e) || Math.hypot(e[0] - p.x, e[1] - p.z) > SHADOW_R) continue;
          q.setFromAxisAngle(up, e[2]);
          m4.compose(pos.set(e[0], 0, e[1]), q, scl.set(e[3], e[4], e[3]));
          for (const im of this.shadowMeshes) im.setMatrixAt(n, m4);
          n++;
        }
    for (const im of this.shadowMeshes) {
      im.count = n;
      im.instanceMatrix.needsUpdate = true;
    }
  }
}
