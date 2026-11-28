// Car-select showroom: turntable, HDRI lighting, soft shadow, node lookup.
import * as THREE from "three";
import { CarMirrors } from "./vehicle/mirrors";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RGBELoader } from "three/addons/loaders/RGBELoader.js";
import { assetUrl, type CarDef } from "./cars";
import { setupCarGauges, type DashboardGauges } from "./gauges";

export interface LoadedCar {
  def: CarDef;
  root: THREE.Group; // whole imported scene
  turntablePivot: THREE.Group; // rotates with the turntable
  gauges: DashboardGauges | null;
  mirrors: CarMirrors;
  nodes: {
    body: THREE.Object3D | null;
    wheels: Record<string, THREE.Object3D | null>;
    steeringWheel: THREE.Object3D | null;
  };
}

const HDRI_URL = `${import.meta.env.BASE_URL}assets/hdri/kloofendal_48d_partly_cloudy_puresky_2k.hdr`;
const TURNTABLE_TOP_Y = 0.1;

export class Showroom {
  readonly scene = new THREE.Scene();
  private readonly pivot = new THREE.Group(); // rotating turntable
  private readonly cars = new Map<string, LoadedCar>();
  private readonly loading = new Map<string, Promise<LoadedCar>>();
  private readonly loader = new GLTFLoader();
  private raceDonorPromise: Promise<THREE.Group> | null = null;
  private currentId: string | null = null;
  private spin = 0.09; // rad/s

  constructor() {
    this.scene.add(this.pivot);
  }

  /** Must be called before loadCar: gives the PMREM generator the renderer. */
  init(renderer: THREE.WebGLRenderer): Promise<void> {
    this.rendererRef = renderer;
    return this.buildEnvironment();
  }

  /** HDRI environment for reflections/ambient + a studio-style backdrop. */
  private async buildEnvironment(): Promise<void> {
    if (!this.rendererRef) throw new Error("Showroom.init(renderer) not called");
    const pmrem = new THREE.PMREMGenerator(this.rendererRef);
    const hdr = await new RGBELoader().loadAsync(HDRI_URL);
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    const env = pmrem.fromEquirectangular(hdr).texture;
    this.scene.environment = env;
    this.scene.environmentIntensity = 0.9;
    hdr.dispose();
    pmrem.dispose();
    this.env = env;

    // Dark studio backdrop so reflections keep the paint readable (pure sky
    // behind a showroom car looks flat); the HDRI stays as the light source.
    this.scene.background = new THREE.Color(0x0b0e12);
    this.scene.fog = new THREE.Fog(0x0b0e12, 26, 70);

    // Floor
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(34, 48),
      new THREE.MeshStandardMaterial({ color: 0x14181e, roughness: 0.55, metalness: 0.25 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    // Turntable platform
    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(3.1, 3.15, TURNTABLE_TOP_Y, 64),
      new THREE.MeshStandardMaterial({ color: 0x232a33, roughness: 0.35, metalness: 0.6 }),
    );
    disc.position.y = TURNTABLE_TOP_Y / 2;
    disc.receiveShadow = true;
    disc.castShadow = true;
    this.pivot.add(disc);
    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(3.12, 0.035, 12, 96),
      new THREE.MeshStandardMaterial({ color: 0xffb547, roughness: 0.3, metalness: 0.8, emissive: 0x40270a }),
    );
    rim.rotation.x = Math.PI / 2;
    rim.position.y = TURNTABLE_TOP_Y;
    this.pivot.add(rim);

    // Key light (single shadow-caster, per AGENTS.md GPU budget)
    const sun = new THREE.DirectionalLight(0xfff2e0, 2.2);
    sun.position.set(6, 9, -4);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -5;
    sun.shadow.camera.right = 5;
    sun.shadow.camera.top = 5;
    sun.shadow.camera.bottom = -5;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 30;
    sun.shadow.radius = 7; // soft with PCF
    sun.shadow.bias = -0.0004;
    this.scene.add(sun, sun.target);

    // Cool rim from behind, no shadow
    const rimLight = new THREE.DirectionalLight(0x88aaff, 1.1);
    rimLight.position.set(-7, 5, 6);
    this.scene.add(rimLight);
  }

  private rendererRef: THREE.WebGLRenderer | null = null;
  private env: THREE.Texture | null = null;

  /** PMREM'd HDRI environment (for driving scenes). */
  get envTexture(): THREE.Texture | null {
    return this.env;
  }

  /** Put a car back onto its turntable slot after drive mode. */
  dockCar(def: CarDef): void {
    const car = this.cars.get(def.id);
    if (!car) return;
    car.turntablePivot.add(car.root);
    car.root.position.set(0, TURNTABLE_TOP_Y, 0);
    car.root.quaternion.identity();
    car.root.scale.set(1, 1, 1);
  }

  /** Loads (and caches) a car, adds it to the turntable, returns it. */
  async loadCar(def: CarDef): Promise<LoadedCar> {
    const cached = this.cars.get(def.id);
    if (cached) return cached;
    const inflight = this.loading.get(def.id);
    if (inflight) return inflight;

    const promise = this.loadCarUncached(def).finally(() => {
      this.loading.delete(def.id);
    });
    this.loading.set(def.id, promise);
    return promise;
  }

  private getRaceDonorRoot(): Promise<THREE.Group> {
    if (!this.raceDonorPromise) {
      this.raceDonorPromise = this.loader
        .loadAsync(assetUrl("assets/cars/logan_race/logan_race.glb"))
        .then((gltf) => gltf.scene);
    }
    return this.raceDonorPromise;
  }

  private async loadCarUncached(def: CarDef): Promise<LoadedCar> {
    const [gltf, raceDonor] = await Promise.all([
      this.loader.loadAsync(assetUrl(def.file)),
      def.id === "logan" ? this.getRaceDonorRoot() : Promise.resolve(null),
    ]);
    const root = gltf.scene;

    // Prove the named nodes exist (AGENTS.md): log wheel + steering positions once.
    const find = (name: string): THREE.Object3D | null => {
      const obj = root.getObjectByName(name);
      return obj ?? null;
    };
    const body = find("body");
    const wheels: Record<string, THREE.Object3D | null> = {};
    const wheelNames: string[] = [];
    for (const key of ["FL", "FR", "RL", "RR"] as const) {
      const node = find(def.wheels[key].node);
      wheels[key] = node;
      if (node) {
        const p = node.getWorldPosition(new THREE.Vector3());
        wheelNames.push(`${def.wheels[key].node} @ (${p.x.toFixed(3)}, ${p.y.toFixed(3)}, ${p.z.toFixed(3)})`);
      } else {
        console.warn(`car ${def.id}: wheel node '${def.wheels[key].node}' not found`);
      }
    }
    let steeringWheel = def.steering_wheel.node ? find(def.steering_wheel.node) : null;
    console.log(
      `[showroom] ${def.id}: wheels ${wheelNames.join(", ")}` +
        (def.steering_wheel.node
          ? `, steering_wheel ${steeringWheel ? "found" : "MISSING"}`
          : ", steering_wheel: extracting runtime node (Focus)"),
    );
    if (def.id === "focus" && !steeringWheel && body) {
      steeringWheel = extractFocusSteeringWheel(
        root,
        body,
        def.steering_wheel.pivot,
        def.steering_wheel.axis,
      );
    }

    // Keep GLB PBR/clearcoat materials as shipped; toggle shadows and replace costly
    // transmission passes (which force a full second opaque scene render) with glossy transparent glass.
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = true;
      m.receiveShadow = true;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        const phys = mat as THREE.MeshPhysicalMaterial;
        if (phys && typeof phys.transmission === "number" && phys.transmission > 0) {
          phys.transmission = 0;
          phys.transparent = true;
          phys.opacity = Math.min(phys.opacity ?? 1, 0.3);
          phys.roughness = Math.min(phys.roughness ?? 0.1, 0.08);
          phys.depthWrite = false;
          phys.needsUpdate = true;
        }
      }
    });

    // Live rear-view mirrors (cars.json "mirrors"); added after the shadow pass above.
    const mirrors = new CarMirrors(def, root);

    // Soft non-shadow-casting cabin fill light so dashboard, steering wheel, shifter
    // and driver arms stay readable in showroom and cockpit view (single-shadow-light budget).
    const cabinLight = new THREE.PointLight(0xfff4e4, 1.4, 2.8, 1.5);
    cabinLight.position.set(0, def.driver_eye[1] + 0.08, def.driver_eye[2] - 0.16);
    root.add(cabinLight);

    const turntablePivot = new THREE.Group();
    root.position.set(0, TURNTABLE_TOP_Y, 0);
    turntablePivot.add(root);

    // Soft contact shadow blob (cheap, always under the car).
    // PlaneGeometry(w, h) rotated -PI/2 around X maps w -> world X (width) and h -> world Z (length).
    const blob = new THREE.Mesh(
      new THREE.PlaneGeometry(def.size_m.width_incl_mirrors * 1.45, def.size_m.length * 1.25),
      new THREE.MeshBasicMaterial({
        map: contactShadowTexture(),
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
      }),
    );
    blob.rotation.x = -Math.PI / 2;
    blob.position.y = TURNTABLE_TOP_Y + 0.002;
    turntablePivot.add(blob);

    turntablePivot.visible = false;
    this.pivot.add(turntablePivot);

    const gauges = setupCarGauges(def.id, root, body, raceDonor);
    gauges?.reset();
    if (def.id === "focus" && body) {
      fixFocusInteriorWindows(body);
    }

    const loaded: LoadedCar = { def, root, turntablePivot, gauges, mirrors, nodes: { body, wheels, steeringWheel } };
    this.cars.set(def.id, loaded);
    return loaded;
  }

  /** Cached loaded car, if any. */
  getCached(carId: string): LoadedCar | null {
    return this.cars.get(carId) ?? null;
  }

  /** Show only this car. Returns null for an unknown id. */
  select(carId: string): LoadedCar | null {
    const car = this.cars.get(carId) ?? null;
    for (const c of this.cars.values()) c.turntablePivot.visible = c.def.id === carId;
    this.currentId = car ? carId : this.currentId;
    return car;
  }

  get current(): string | null {
    return this.currentId;
  }

  get loadedCount(): number {
    return this.cars.size;
  }

  update(dt: number): void {
    this.pivot.rotation.y += this.spin * dt;
  }
}

let contactTex: THREE.CanvasTexture | null = null;
function contactShadowTexture(): THREE.Texture {
  if (contactTex) return contactTex;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(128, 128, 20, 128, 128, 128);
  g.addColorStop(0, "rgba(0,0,0,0.9)");
  g.addColorStop(0.55, "rgba(0,0,0,0.45)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  contactTex = new THREE.CanvasTexture(c);
  contactTex.colorSpace = THREE.SRGBColorSpace;
  return contactTex;
}

/**
 * Focus ships with duplicate inward-facing `car_paint` triangles matching every `Matte__BE0C0C0C`
 * window pane (1:1 vertex match), blocking cockpit view from inside. Remove those duplicate
 * paint faces at runtime and make the window glass lightly tinted and double-sided.
 */
function fixFocusInteriorWindows(body: THREE.Object3D): void {
  let glassMesh: THREE.Mesh | null = null;
  let paintMesh: THREE.Mesh | null = null;
  body.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh) return;
    const mat = Array.isArray(m.material) ? m.material[0] : m.material;
    if (!mat) return;
    if (mat.name === "Matte__BE0C0C0C") glassMesh = m;
    else if (mat.name === "car_paint") paintMesh = m;
  });
  if (!glassMesh || !paintMesh) return;

  const gMesh = glassMesh as THREE.Mesh;
  const pMesh = paintMesh as THREE.Mesh;
  const gGeo = gMesh.geometry as THREE.BufferGeometry;
  const pGeo = pMesh.geometry as THREE.BufferGeometry;
  const gPos = gGeo.attributes.position;
  const pPos = pGeo.attributes.position;
  const gIdx = gGeo.index;
  const pIdx = pGeo.index;
  if (!gPos || !pPos || !gIdx || !pIdx) return;

  const vKey = (pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number) =>
    `${Math.round(pos.getX(i) * 10000)},${Math.round(pos.getY(i) * 10000)},${Math.round(pos.getZ(i) * 10000)}`;
  const triKey = (pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, a: number, b: number, c: number) => {
    const k0 = vKey(pos, a);
    const k1 = vKey(pos, b);
    const k2 = vKey(pos, c);
    return k0 <= k1
      ? k1 <= k2
        ? `${k0}|${k1}|${k2}`
        : k0 <= k2
          ? `${k0}|${k2}|${k1}`
          : `${k2}|${k0}|${k1}`
      : k0 <= k2
        ? `${k1}|${k0}|${k2}`
        : k1 <= k2
          ? `${k1}|${k2}|${k0}`
          : `${k2}|${k1}|${k0}`;
  };

  const glassSet = new Set<string>();
  const gTris = Math.floor(gIdx.count / 3);
  for (let t = 0; t < gTris; t++) {
    glassSet.add(triKey(gPos, gIdx.getX(t * 3), gIdx.getX(t * 3 + 1), gIdx.getX(t * 3 + 2)));
  }

  const pTris = Math.floor(pIdx.count / 3);
  const keep: number[] = [];
  for (let t = 0; t < pTris; t++) {
    const i0 = pIdx.getX(t * 3);
    const i1 = pIdx.getX(t * 3 + 1);
    const i2 = pIdx.getX(t * 3 + 2);
    if (!glassSet.has(triKey(pPos, i0, i1, i2))) {
      keep.push(i0, i1, i2);
    }
  }
  if (keep.length !== pIdx.count) {
    pGeo.setIndex(keep);
  }

  const gMats = Array.isArray(gMesh.material) ? gMesh.material : [gMesh.material];
  for (const m of gMats) {
    m.side = THREE.DoubleSide;
    m.transparent = true;
    m.opacity = 0.2;
    m.depthWrite = false;
    m.needsUpdate = true;
  }
}

/**
 * Focus bakes its steering wheel into `body` (`steering_wheel.node: null`).
 * Extract the wheel rim, spokes, airbag, and Ford emblem triangles cleanly into a
 * `steering_wheel` group centered at `pivot` so it rotates identically to the other cars.
 */
function extractFocusSteeringWheel(
  carRoot: THREE.Group,
  body: THREE.Object3D,
  pivotArr: [number, number, number],
  axisArr: [number, number, number],
): THREE.Object3D {
  carRoot.updateMatrixWorld(true);
  const invCar = carRoot.matrixWorld.clone().invert();
  const pivot = new THREE.Vector3(...pivotArr);
  const axis = new THREE.Vector3(...axisArr).normalize();
  const swGroup = new THREE.Group();
  swGroup.name = "steering_wheel";
  swGroup.position.copy(pivot);
  carRoot.add(swGroup);

  const wheelMats = new Set(["emzone_focus_sa", "Matte__FFCCCCCC", "Matte__FF0000CC", "car_paint"]);
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const triCen = new THREE.Vector3();
  const rel = new THREE.Vector3();

  body.traverse((obj) => {
    const srcMesh = obj as THREE.Mesh;
    if (!srcMesh.isMesh) return;
    const mat = Array.isArray(srcMesh.material) ? srcMesh.material[0] : srcMesh.material;
    if (!mat || !wheelMats.has(mat.name)) return;

    const srcGeo = srcMesh.geometry as THREE.BufferGeometry;
    const srcPos = srcGeo.attributes.position;
    const srcIdx = srcGeo.index;
    if (!srcPos || !srcIdx) return;

    const toCar = invCar.clone().multiply(srcMesh.matrixWorld);
    const nMat = new THREE.Matrix3().getNormalMatrix(toCar);
    const triCount = Math.floor(srcIdx.count / 3);

    const pickedSrcIndices: number[] = [];
    const keepIndices: number[] = [];
    for (let ti = 0; ti < triCount; ti++) {
      const i0 = srcIdx.getX(ti * 3);
      const i1 = srcIdx.getX(ti * 3 + 1);
      const i2 = srcIdx.getX(ti * 3 + 2);
      vA.fromBufferAttribute(srcPos, i0).applyMatrix4(toCar);
      vB.fromBufferAttribute(srcPos, i1).applyMatrix4(toCar);
      vC.fromBufferAttribute(srcPos, i2).applyMatrix4(toCar);
      triCen.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3);
      rel.copy(triCen).sub(pivot);
      const along = rel.dot(axis);
      const rad = rel.addScaledVector(axis, -along).length();
      // For car_paint keep strictly inside wheel thickness (along > -0.0478) so column stays behind
      const minAlong = mat.name === "car_paint" ? -0.0478 : -0.05;
      if (rad < 0.195 && along > minAlong && along < 0.05 && triCen.y > 0.68) {
        pickedSrcIndices.push(i0, i1, i2);
      } else {
        keepIndices.push(i0, i1, i2);
      }
    }

    if (pickedSrcIndices.length === 0) return;

    srcGeo.setIndex(keepIndices);

    const remap = new Map<number, number>();
    const uniqueSrc: number[] = [];
    const compactIndices = new Uint16Array(pickedSrcIndices.length);
    for (let i = 0; i < pickedSrcIndices.length; i++) {
      const oldIdx = pickedSrcIndices[i];
      let ni = remap.get(oldIdx);
      if (ni === undefined) {
        ni = uniqueSrc.length;
        remap.set(oldIdx, ni);
        uniqueSrc.push(oldIdx);
      }
      compactIndices[i] = ni;
    }

    const dstGeo = new THREE.BufferGeometry();
    const tmp = new THREE.Vector3();
    for (const attrName of Object.keys(srcGeo.attributes)) {
      const srcAttr = srcGeo.attributes[attrName];
      const TypedArr = srcAttr.array.constructor as new (len: number) => THREE.TypedArray;
      const dstArr = new TypedArr(uniqueSrc.length * srcAttr.itemSize);
      if (attrName === "position") {
        for (let i = 0; i < uniqueSrc.length; i++) {
          tmp.fromBufferAttribute(srcAttr, uniqueSrc[i]).applyMatrix4(toCar).sub(pivot);
          const o = i * 3;
          dstArr[o] = tmp.x;
          dstArr[o + 1] = tmp.y;
          dstArr[o + 2] = tmp.z;
        }
      } else if (attrName === "normal") {
        for (let i = 0; i < uniqueSrc.length; i++) {
          tmp.fromBufferAttribute(srcAttr, uniqueSrc[i]).applyMatrix3(nMat).normalize();
          const o = i * 3;
          dstArr[o] = tmp.x;
          dstArr[o + 1] = tmp.y;
          dstArr[o + 2] = tmp.z;
        }
      } else {
        const sz = srcAttr.itemSize;
        for (let i = 0; i < uniqueSrc.length; i++) {
          const sb = uniqueSrc[i] * sz;
          const db = i * sz;
          for (let k = 0; k < sz; k++) dstArr[db + k] = srcAttr.array[sb + k];
        }
      }
      dstGeo.setAttribute(attrName, new THREE.BufferAttribute(dstArr, srcAttr.itemSize, srcAttr.normalized));
    }
    dstGeo.setIndex(new THREE.BufferAttribute(compactIndices, 1));
    dstGeo.computeBoundingBox();
    dstGeo.computeBoundingSphere();

    const partMesh = new THREE.Mesh(dstGeo, srcMesh.material);
    partMesh.name = `focus_sw_${mat.name}`;
    partMesh.castShadow = true;
    partMesh.receiveShadow = true;
    swGroup.add(partMesh);
  });

  return swGroup;
}
