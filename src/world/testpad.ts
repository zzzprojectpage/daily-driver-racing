// Milestone 2 test world: 400 m asphalt pad + cones + sun/HDRI (GAME_SPEC §6).
import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { DriveWorld, Spawn } from "./types";

const BASE = import.meta.env.BASE_URL;

export class Testpad implements DriveWorld {
  readonly scene = new THREE.Scene();
  readonly world: RAPIER.World;
  readonly groundCollider: RAPIER.Collider;
  readonly spawn: Spawn = { x: 0, y: 0, z: 0, yawDeg: 0 };
  readonly spawns: Spawn[] = [this.spawn];
  readonly killY = -25;
  readonly viewFar = 600;
  readonly exposure = 1.05;
  private readonly sun: THREE.DirectionalLight;

  constructor(R: typeof RAPIER, world: RAPIER.World, env: THREE.Texture) {
    this.world = world;
    this.scene.environment = env;
    this.scene.background = env;
    this.scene.fog = new THREE.Fog(0x8fa8bd, 120, 420);

    // Ground: asphalt PBR, 2K, 3 m per tile (textures capped at 2K per AGENTS.md)
    const loader = new THREE.TextureLoader();
    const map = loader.load(`${BASE}assets/textures/asphalt_02_diff.jpg`);
    const normalMap = loader.load(`${BASE}assets/textures/asphalt_02_nor_gl.jpg`);
    const roughnessMap = loader.load(`${BASE}assets/textures/asphalt_02_rough.jpg`);
    for (const t of [map, normalMap, roughnessMap]) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(400 / 3, 400 / 3);
      t.anisotropy = 4;
    }
    map.colorSpace = THREE.SRGBColorSpace;
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(400, 400),
      new THREE.MeshStandardMaterial({ map, normalMap, roughnessMap, roughness: 1, metalness: 0, color: 0xb8b8b8 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    // Collision groups (16-bit membership | 16-bit filter): ground = 0x0001.
    // The car box is 0x0002 and filters against walls (0x0004) only — the car
    // is held by the suspension, never by a ground contact, so it can never
    // tunnel through the slab and get ejected downward.
    const g = R.ColliderDesc.cuboid(200, 1, 200)
      .setTranslation(0, -1, 0)
      .setFriction(1.1)
      .setCollisionGroups((0x0001 << 16) | 0x0001);
    this.groundCollider = world.createCollider(g);

    // Start line for orientation
    const line = new THREE.Mesh(
      new THREE.PlaneGeometry(12, 0.4),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    line.rotation.x = -Math.PI / 2;
    line.position.set(0, 0.005, 0);
    this.scene.add(line);

    // Cones (visual only this milestone)
    const coneGeo = new THREE.ConeGeometry(0.19, 0.5, 12);
    const coneMat = new THREE.MeshStandardMaterial({ color: 0xff5a1f, roughness: 0.55 });
    const placements: [number, number][] = [];
    for (let i = 0; i < 8; i++) placements.push([2.6 * (i % 2 === 0 ? 1 : -1), -20 - i * 10]); // slalom
    placements.push([-4, -4], [4, -4]); // start gate
    placements.push([-6, 4], [6, 4]);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      placements.push([10 + Math.cos(a) * 5, -100 + Math.sin(a) * 5]); // circle
    }
    const cones = new THREE.InstancedMesh(coneGeo, coneMat, placements.length);
    const mtx = new THREE.Matrix4();
    placements.forEach(([x, z], i) => {
      mtx.makeTranslation(x, 0.25, z);
      cones.setMatrixAt(i, mtx);
    });
    cones.castShadow = true;
    cones.instanceMatrix.needsUpdate = true;
    this.scene.add(cones);

    // Light: one shadow caster fitted around the car (AGENTS.md GPU budget)
    this.sun = new THREE.DirectionalLight(0xfff3e2, 2.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const s = 45;
    this.sun.shadow.camera.left = -s;
    this.sun.shadow.camera.right = s;
    this.sun.shadow.camera.top = s;
    this.sun.shadow.camera.bottom = -s;
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 180;
    this.sun.shadow.bias = -0.0006;
    this.scene.add(this.sun, this.sun.target);
    this.sun.target.position.set(30, 0, -20);

    const hemi = new THREE.HemisphereLight(0xbfd4e8, 0x40483f, 0.5);
    this.scene.add(hemi);
  }

  /** Keep the shadow volume centred on the car. */
  update(carPos: THREE.Vector3): void {
    this.sun.position.set(carPos.x + 30, 60, carPos.z - 20);
    this.sun.target.position.copy(carPos);
  }
}
