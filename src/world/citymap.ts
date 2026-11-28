// A drivable map from two GLB files: the visual scene and a collision file with two meshes,
// `collider_ground` (what the tyres stand on) and `collider_walls` (what the car body bumps into).
// Both are made by the Blender scripts in tools/maps/. Lighting matches the test pad.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { PropField, type PropsFile } from "./props";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { DriveWorld, HitKind, MapDef, Spawn } from "./types";

const BASE = import.meta.env.BASE_URL;

// Materials that are cut-outs (leaves, fences, railings): alpha test instead of blending,
// so they sort correctly and write depth.
const CUTOUT = /tree|fence|railing|beams|leaf|leaves|foliage|bush|hedge/i;
// Flat painted layers lying just above the road (markings, graffiti): blend, no depth write.
const DECAL = /marking|graffiti|decal|zebra|crossing/i;
// Flat ground-like materials: they receive shadows but casting from them only adds acne.
const FLAT = /road|asphalt|intersection|sidewalk|grass|water|marking|zebra|bike|lane|ground|park|rubble|pavement|plaza/i;

function collectTrimesh(root: THREE.Object3D, name: string): { vertices: Float32Array; indices: Uint32Array } | null {
  const pos: number[] = [];
  const idx: number[] = [];
  const v = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !(o.name.startsWith(name) || o.parent?.name.startsWith(name))) return;
    const g = m.geometry;
    const p = g.getAttribute("position");
    const base = pos.length / 3;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
      pos.push(v.x, v.y, v.z);
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(base + g.index.getX(i));
    else for (let i = 0; i < p.count; i++) idx.push(base + i);
  });
  if (!idx.length) return null;
  return { vertices: new Float32Array(pos), indices: new Uint32Array(idx) };
}

export class CityMap implements DriveWorld {
  readonly scene = new THREE.Scene();
  readonly world: RAPIER.World;
  readonly groundCollider: RAPIER.Collider;
  readonly spawn: Spawn;
  readonly spawns: Spawn[];
  readonly killY: number;
  readonly viewFar: number;
  readonly exposure: number;
  private readonly sun: THREE.DirectionalLight;
  private readonly props: PropField | null;
  readonly minimapSource: { bounds: THREE.Box3; hide: THREE.Object3D[] };
  radar: import("../hud/minimap").RadarData | null = null;
  private edgeCollider: RAPIER.Collider | null = null;
  private lastT = performance.now();
  private readonly lastSunPos = new THREE.Vector3(1e9, 0, 1e9);

  private constructor(
    R: typeof RAPIER,
    world: RAPIER.World,
    env: THREE.Texture,
    def: MapDef,
    visual: THREE.Object3D,
    collision: THREE.Object3D,
    edges: number[][],
    anisotropy: number,
    props: { model: THREE.Object3D; data: PropsFile } | null,
  ) {
    this.world = world;
    this.spawns = def.spawns?.length ? def.spawns : [{ x: 0, y: 0, z: 0, yawDeg: 0 }];
    this.spawn = this.spawns[0];
    this.killY = def.killY ?? -50;
    this.viewFar = def.viewFar ?? 1200;
    this.exposure = def.light?.exposure ?? 0.85;
    const envI = def.light?.env ?? 0.35;
    const [fogNear, fogFar] = def.fog ?? [180, 900];

    this.scene.environment = env;
    this.scene.background = env;
    this.scene.fog = new THREE.Fog(0x9fb2c2, fogNear, fogFar);

    visual.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      let flat = false;
      let decal = false;
      for (const mat of mats as THREE.MeshStandardMaterial[]) {
        const n = mat.name || "";
        for (const t of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap]) if (t) t.anisotropy = anisotropy;
        if (DECAL.test(n)) {
          decal = true;
          mat.transparent = true;
          mat.depthWrite = false;
          mat.polygonOffset = true;
          mat.polygonOffsetFactor = -2;
          mat.polygonOffsetUnits = -2;
        } else if (CUTOUT.test(n) && (mat.transparent || mat.alphaTest > 0)) {
          mat.transparent = false;
          mat.alphaTest = 0.5;
          mat.depthWrite = true;
        }
        if (FLAT.test(n)) flat = true;
        mat.envMapIntensity = envI;
      }
      m.receiveShadow = true;
      m.castShadow = !flat && !decal;
      if (decal) m.renderOrder = 1;
    });
    visual.updateMatrixWorld(true);
    visual.traverse((o) => {
      o.matrixAutoUpdate = false;
    });
    this.scene.add(visual);

    // Colliders. Ground = 0x0001 (only the suspension rays use it), walls = 0x0004 (the car
    // body box, membership 0x0002, collides with walls only; see Vehicle).
    const g = collectTrimesh(collision, "collider_ground");
    if (!g) throw new Error(`${def.id}: collision file has no collider_ground`);
    this.groundCollider = world.createCollider(
      R.ColliderDesc.trimesh(g.vertices, g.indices).setFriction(1.1).setCollisionGroups((0x0001 << 16) | 0x0001),
    );
    const w = collectTrimesh(collision, "collider_walls");
    if (w) {
      world.createCollider(
        R.ColliderDesc.trimesh(w.vertices, w.indices).setFriction(0.4).setCollisionGroups((0x0004 << 16) | 0x0002),
      );
    }

    // Invisible walls along drops to nothing: one vertical quad per segment.
    if (edges.length) {
      const ev = new Float32Array(edges.length * 12);
      const ei = new Uint32Array(edges.length * 6);
      edges.forEach(([x1, z1, x2, z2, y0, y1], k) => {
        ev.set([x1, y0, z1, x2, y0, z2, x2, y1, z2, x1, y1, z1], k * 12);
        const b = k * 4;
        ei.set([b, b + 1, b + 2, b, b + 2, b + 3], k * 6);
      });
      // visible concrete barriers on the edges (0.5 m wide, 1.1 m tall above the ground there)
      const bv: number[] = [];
      const bi: number[] = [];
      const box = (x1: number, z1: number, x2: number, z2: number, y: number) => {
        const dx = x2 - x1;
        const dz = z2 - z1;
        const L = Math.hypot(dx, dz) || 1;
        const nx = (-dz / L) * 0.25;
        const nz = (dx / L) * 0.25;
        const b = bv.length / 3;
        const c = [
          [x1 - nx, z1 - nz], [x2 - nx, z2 - nz], [x2 + nx, z2 + nz], [x1 + nx, z1 + nz],
        ];
        for (const [x, z] of c) bv.push(x, y - 0.2, z);
        for (const [x, z] of c) bv.push(x, y + 1.1, z);
        for (let k = 0; k < 4; k++) {
          const k2 = (k + 1) % 4;
          bi.push(b + k, b + k2, b + 4 + k2, b + k, b + 4 + k2, b + 4 + k);
        }
        bi.push(b + 4, b + 5, b + 6, b + 4, b + 6, b + 7);
      };
      for (const [x1, z1, x2, z2, y0] of edges) box(x1, z1, x2, z2, y0 + 1.5);
      const bg = new THREE.BufferGeometry();
      bg.setAttribute("position", new THREE.Float32BufferAttribute(bv, 3));
      bg.setIndex(bi);
      bg.computeVertexNormals();
      const barrier = new THREE.Mesh(bg, new THREE.MeshStandardMaterial({ color: 0x9a9a94, roughness: 0.9, side: THREE.DoubleSide }));
      barrier.castShadow = true;
      barrier.receiveShadow = true;
      barrier.updateMatrixWorld(true);
      barrier.matrixAutoUpdate = false;
      this.scene.add(barrier);
      this.edgeCollider = world.createCollider(
        R.ColliderDesc.trimesh(ev, ei).setFriction(0.3).setCollisionGroups((0x0004 << 16) | 0x0002),
      );
    }

    this.props = props ? new PropField(props.model, props.data, R, world) : null;
    if (this.props) this.scene.add(this.props.group);
    const vb = new THREE.Box3().setFromObject(visual);
    this.minimapSource = { bounds: vb, hide: this.props ? [this.props.group] : [] };

    this.sun = new THREE.DirectionalLight(0xfff3e2, def.light?.sun ?? 2.4);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const s = 45;
    this.sun.shadow.camera.left = -s;
    this.sun.shadow.camera.right = s;
    this.sun.shadow.camera.top = s;
    this.sun.shadow.camera.bottom = -s;
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 260;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.03;
    this.scene.add(this.sun, this.sun.target);
    this.scene.add(new THREE.HemisphereLight(0xbfd4e8, 0x40483f, def.light?.hemi ?? 0.35));
    this.update(new THREE.Vector3(this.spawn.x, this.spawn.y, this.spawn.z));
  }

  static async load(
    R: typeof RAPIER,
    world: RAPIER.World,
    env: THREE.Texture,
    def: MapDef,
    anisotropy = 4,
    onProgress?: (frac: number) => void,
  ): Promise<CityMap> {
    if (!def.visual || !def.collision) throw new Error(`${def.id}: map needs visual and collision files`);
    const loader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath(`${BASE}draco/`);
    loader.setDRACOLoader(draco);
    const sizes = { v: 0, c: 0 };
    const report = () => onProgress?.(Math.min(1, sizes.v * 0.95 + sizes.c * 0.05));
    const [vis, col] = await Promise.all([
      loader.loadAsync(`${BASE}${def.visual}`, (e) => {
        if (e.total) sizes.v = e.loaded / e.total;
        report();
      }),
      loader.loadAsync(`${BASE}${def.collision}`, (e) => {
        if (e.total) sizes.c = e.loaded / e.total;
        report();
      }),
    ]);
    let edges: number[][] = [];
    if (def.edges) {
      const res = await fetch(`${BASE}${def.edges}`);
      if (res.ok) edges = ((await res.json()) as { segments: number[][] }).segments;
    }
    let props: { model: THREE.Object3D; data: PropsFile } | null = null;
    if (def.props && def.propsModel) {
      const [pm, pr] = await Promise.all([loader.loadAsync(`${BASE}${def.propsModel}`), fetch(`${BASE}${def.props}`)]);
      if (pr.ok) props = { model: pm.scene, data: (await pr.json()) as PropsFile };
    }
    draco.dispose();
    const map = new CityMap(R, world, env, def, vis.scene, col.scene, edges, anisotropy, props);
    if (def.radar) {
      const rr = await fetch(`${BASE}${def.radar}`);
      if (rr.ok) map.radar = await rr.json();
    }
    return map;
  }

  /** Keep the shadow volume centred on the car. */
  update(carPos: THREE.Vector3): void {
    if (carPos.distanceToSquared(this.lastSunPos) > 0.04) {
      this.lastSunPos.copy(carPos);
      this.sun.position.set(carPos.x + 40, carPos.y + 90, carPos.z - 30);
      this.sun.target.position.copy(carPos);
    }
    this.props?.update(carPos, this.viewFar);
    const now = performance.now();
    this.props?.animate(Math.min(0.1, (now - this.lastT) / 1000));
    this.lastT = now;
  }

  classifyHit(collider: RAPIER.Collider, point: THREE.Vector3, dir: THREE.Vector3, impactKmh: number): HitKind {
    if (this.props && collider === this.props.collider) return this.props.hit(point, dir, impactKmh) ?? "tree";
    if (collider === this.edgeCollider) return "barrier";
    return "building";
  }
}
