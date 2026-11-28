// Runtime dashboard cluster animation: extracts existing 3D speedometer &
// tachometer needles per car at load time (without editing GLBs) and rotates
// them around their calibrated dial pivots & normals; builds a procedural dual-dial
// cluster inside the Ford Focus's blank binnacle so all 6 cars have live clocks.
import * as THREE from "three";

export interface GaugePoint {
  val: number;
  deg: number;
}

interface ExtractSpec {
  kind: "extract";
  material: string;
  seedCenter: [number, number, number];
  boxMin: [number, number, number];
  boxMax: [number, number, number];
  minTris: number;
  maxTris: number;
  pivot: [number, number, number];
  normal: [number, number, number];
  restDeg: number;
  curve: readonly GaugePoint[];
}

interface ProceduralClusterSpec {
  kind: "procedural_focus";
  center: [number, number, number];
  normal: [number, number, number];
  glassMaterial: string;
  dialRadius: number;
  dialSpacingX: number;
  rpmCurve: readonly GaugePoint[];
  speedCurve: readonly GaugePoint[];
}

type CarGaugeSpec =
  | { kind: "extracted"; rpm: ExtractSpec; speed: ExtractSpec }
  | ProceduralClusterSpec;

const DEG2RAD = Math.PI / 180;
const WORLD_UP = new THREE.Vector3(0, 1, 0);

const CAR_GAUGE_SPECS: Record<string, CarGaugeSpec> = {
  logan: {
    kind: "extracted",
    rpm: {
      kind: "extract",
      material: "interior",
      seedCenter: [-0.4553, 0.9824, -0.7407],
      boxMin: [-0.486, 0.964, -0.752],
      boxMax: [-0.428, 1.0, -0.731],
      minTris: 140,
      maxTris: 220,
      pivot: [-0.44238, 0.98809, -0.74419],
      normal: [0.0005, 0.41845, 0.90824],
      restDeg: -117.1,
      curve: [
        { val: 0, deg: -131 },
        { val: 1000, deg: -114 },
        { val: 2000, deg: -91 },
        { val: 3000, deg: -68 },
        { val: 4000, deg: -43 },
        { val: 5000, deg: -14 },
        { val: 6000, deg: 19 },
        { val: 7000, deg: 54 },
      ],
    },
    speed: {
      kind: "extract",
      material: "interior",
      seedCenter: [-0.3529, 0.9915, -0.7338],
      boxMin: [-0.386, 0.97, -0.746],
      boxMax: [-0.322, 1.012, -0.723],
      minTris: 140,
      maxTris: 220,
      pivot: [-0.33769, 0.99824, -0.73784],
      normal: [-0.00043, 0.41502, 0.90981],
      restDeg: -118.2,
      curve: [
        { val: 0, deg: -136 },
        { val: 10, deg: -124 },
        { val: 30, deg: -96 },
        { val: 50, deg: -70 },
        { val: 70, deg: -46 },
        { val: 90, deg: -22 },
        { val: 110, deg: 1 },
        { val: 130, deg: 23 },
        { val: 150, deg: 46 },
        { val: 170, deg: 73 },
        { val: 190, deg: 105 },
        { val: 210, deg: 136 },
      ],
    },
  },
  logan_police: {
    kind: "extracted",
    rpm: {
      kind: "extract",
      material: "interior",
      seedCenter: [-0.4255, 0.9524, -0.798],
      boxMin: [-0.455, 0.934, -0.81],
      boxMax: [-0.398, 0.971, -0.788],
      minTris: 140,
      maxTris: 220,
      pivot: [-0.41344, 0.95809, -0.80151],
      normal: [-0.00043, 0.41545, 0.90962],
      restDeg: -118.8,
      curve: [
        { val: 0, deg: -131 },
        { val: 1000, deg: -114 },
        { val: 2000, deg: -91 },
        { val: 3000, deg: -68 },
        { val: 4000, deg: -43 },
        { val: 5000, deg: -14 },
        { val: 6000, deg: 19 },
        { val: 7000, deg: 54 },
      ],
    },
    speed: {
      kind: "extract",
      material: "interior",
      seedCenter: [-0.3298, 0.9615, -0.791],
      boxMin: [-0.362, 0.94, -0.803],
      boxMax: [-0.3, 0.982, -0.78],
      minTris: 140,
      maxTris: 220,
      pivot: [-0.31563, 0.96825, -0.79503],
      normal: [0.00063, 0.41566, 0.90952],
      restDeg: -119.8,
      curve: [
        { val: 0, deg: -136 },
        { val: 10, deg: -124 },
        { val: 30, deg: -96 },
        { val: 50, deg: -70 },
        { val: 70, deg: -46 },
        { val: 90, deg: -22 },
        { val: 110, deg: 1 },
        { val: 130, deg: 23 },
        { val: 150, deg: 46 },
        { val: 170, deg: 73 },
        { val: 190, deg: 105 },
        { val: 210, deg: 136 },
      ],
    },
  },
  megane: {
    kind: "extracted",
    rpm: {
      kind: "extract",
      material: "tableau_de_bord__spec_",
      seedCenter: [-0.4331, 0.8063, -0.7931],
      boxMin: [-0.47, 0.789, -0.81],
      boxMax: [-0.412, 0.834, -0.775],
      minTris: 25,
      maxTris: 80,
      pivot: [-0.42686, 0.80275, -0.79604],
      normal: [0.0, 0.45077, 0.89264],
      restDeg: -67.8,
      curve: [
        { val: 0, deg: -122 },
        { val: 1000, deg: -90 },
        { val: 2000, deg: -57 },
        { val: 3000, deg: -22 },
        { val: 4000, deg: 16 },
        { val: 5000, deg: 54 },
        { val: 6000, deg: 91 },
        { val: 7000, deg: 126 },
      ],
    },
    speed: {
      kind: "extract",
      material: "tableau_de_bord__spec_",
      seedCenter: [-0.2452, 0.8057, -0.7919],
      boxMin: [-0.262, 0.788, -0.808],
      boxMax: [-0.228, 0.848, -0.778],
      minTris: 25,
      maxTris: 80,
      pivot: [-0.24432, 0.79768, -0.79438],
      normal: [0.0, 0.45078, 0.89264],
      restDeg: -13.0,
      curve: [
        { val: 0, deg: -122 },
        { val: 10, deg: -112 },
        { val: 30, deg: -92 },
        { val: 50, deg: -71 },
        { val: 70, deg: -50 },
        { val: 90, deg: -27 },
        { val: 110, deg: -7 },
        { val: 130, deg: 11 },
        { val: 150, deg: 30 },
        { val: 170, deg: 48 },
        { val: 190, deg: 69 },
        { val: 210, deg: 90 },
        { val: 230, deg: 107 },
        { val: 250, deg: 124 },
      ],
    },
  },
  mazda3: {
    kind: "extracted",
    rpm: {
      kind: "extract",
      material: "czerwony",
      seedCenter: [-0.5196, 0.9227, -0.7794],
      boxMin: [-0.535, 0.89, -0.798],
      boxMax: [-0.504, 0.955, -0.76],
      minTris: 10,
      maxTris: 40,
      pivot: [-0.51107, 0.95092, -0.79578],
      normal: [0.02149, 0.42377, 0.90552],
      restDeg: -164.5,
      curve: [
        { val: 0, deg: -176 },
        { val: 1000, deg: -162 },
        { val: 2000, deg: -127 },
        { val: 3000, deg: -98 },
        { val: 4000, deg: -73 },
        { val: 5000, deg: -49 },
        { val: 6000, deg: -24 },
        { val: 7000, deg: 2 },
        { val: 8000, deg: 27 },
      ],
    },
    speed: {
      kind: "extract",
      material: "czerwony",
      seedCenter: [-0.3785, 0.9245, -0.7833],
      boxMin: [-0.388, 0.89, -0.802],
      boxMax: [-0.37, 0.958, -0.764],
      minTris: 10,
      maxTris: 40,
      pivot: [-0.3785, 0.95526, -0.80049],
      normal: [0.00004, 0.42196, 0.90661],
      restDeg: 180.0,
      curve: [
        { val: 0, deg: -180 },
        { val: 20, deg: -160 },
        { val: 40, deg: -140 },
        { val: 60, deg: -120 },
        { val: 80, deg: -101 },
        { val: 100, deg: -82 },
        { val: 120, deg: -63 },
        { val: 140, deg: -42 },
        { val: 160, deg: -22 },
        { val: 180, deg: 0 },
        { val: 200, deg: 18 },
        { val: 220, deg: 38 },
      ],
    },
  },
  logan_race: {
    kind: "extracted",
    rpm: {
      kind: "extract",
      material: "borna_km.001",
      seedCenter: [-0.4526, 0.9429, -0.6604],
      boxMin: [-0.488, 0.912, -0.674],
      boxMax: [-0.433, 0.96, -0.644],
      minTris: 200,
      maxTris: 310,
      pivot: [-0.44644, 0.94845, -0.66206],
      normal: [0.00018, 0.48136, 0.87652],
      restDeg: -135.7,
      curve: [
        { val: 0, deg: -136 },
        { val: 1000, deg: -103 },
        { val: 2000, deg: -69 },
        { val: 3000, deg: -34 },
        { val: 4000, deg: 9 },
        { val: 5000, deg: 51 },
        { val: 6000, deg: 91 },
        { val: 7000, deg: 123 },
        { val: 7500, deg: 138 },
      ],
    },
    speed: {
      kind: "extract",
      material: "borna_km.001",
      seedCenter: [-0.2403, 0.9429, -0.6604],
      boxMin: [-0.275, 0.912, -0.674],
      boxMax: [-0.221, 0.96, -0.644],
      minTris: 200,
      maxTris: 310,
      pivot: [-0.23417, 0.94845, -0.66206],
      normal: [0.00017, 0.48135, 0.87652],
      restDeg: -135.7,
      curve: [
        { val: 0, deg: -136 },
        { val: 20, deg: -121 },
        { val: 40, deg: -94 },
        { val: 60, deg: -66 },
        { val: 80, deg: -38 },
        { val: 100, deg: -13 },
        { val: 120, deg: 11 },
        { val: 140, deg: 35 },
        { val: 160, deg: 60 },
        { val: 180, deg: 91 },
        { val: 200, deg: 120 },
      ],
    },
  },
  focus: {
    kind: "procedural_focus",
    center: [-0.4055, 0.904, -0.811],
    normal: [0.0088, 0.2283, 0.9735],
    glassMaterial: "Matte__66000000",
    dialRadius: 0.04,
    dialSpacingX: 0.092,
    rpmCurve: [
      { val: 0, deg: -135 },
      { val: 7000, deg: 135 },
    ],
    speedCurve: [
      { val: 0, deg: -135 },
      { val: 220, deg: 135 },
    ],
  },
};

function evalCurveDeg(curve: readonly GaugePoint[], value: number): number {
  if (curve.length === 0) return 0;
  if (value <= curve[0].val) return curve[0].deg;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1];
    const b = curve[i];
    if (value <= b.val) {
      const t = (value - a.val) / Math.max(1e-6, b.val - a.val);
      return a.deg + (b.deg - a.deg) * t;
    }
  }
  const last = curve[curve.length - 1];
  const prev = curve[Math.max(0, curve.length - 2)];
  const slope = curve.length >= 2 ? (last.deg - prev.deg) / Math.max(1e-6, last.val - prev.val) : 0;
  const maxOvershoot = last.deg + Math.min(18, (value - last.val) * slope);
  return maxOvershoot;
}

interface GaugeNeedleHandle {
  group: THREE.Group;
  baseQuat: THREE.Quaternion;
  restDeg: number;
  curve: readonly GaugePoint[];
  lastDeg: number;
}

function buildBasisFromNormal(normalArr: [number, number, number]): {
  right: THREE.Vector3;
  up: THREE.Vector3;
  normal: THREE.Vector3;
} {
  const normal = new THREE.Vector3(...normalArr).normalize();
  const up = WORLD_UP.clone().addScaledVector(normal, -WORLD_UP.dot(normal)).normalize();
  const right = new THREE.Vector3().crossVectors(up, normal).normalize();
  return { right, up, normal };
}

function findMatchingMeshes(root: THREE.Object3D, materialName: string): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh) return;
    const mat = Array.isArray(m.material) ? m.material[0] : m.material;
    if (mat && mat.name === materialName) out.push(m);
  });
  return out;
}

function extractNeedleFromMesh(
  carRoot: THREE.Object3D,
  body: THREE.Object3D,
  spec: ExtractSpec,
): GaugeNeedleHandle | null {
  carRoot.updateMatrixWorld(true);
  const invCar = carRoot.matrixWorld.clone().invert();
  const invBody = body.matrixWorld.clone().invert();
  const meshes = findMatchingMeshes(body, spec.material);
  if (meshes.length === 0) return null;

  const seed = new THREE.Vector3(...spec.seedCenter);
  const bMin = new THREE.Vector3(...spec.boxMin);
  const bMax = new THREE.Vector3(...spec.boxMax);

  let bestMesh: THREE.Mesh | null = null;
  let bestTris: number[] | null = null;
  let bestDist = Infinity;

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const triCen = new THREE.Vector3();

  for (const mesh of meshes) {
    const geo = mesh.geometry as THREE.BufferGeometry;
    const pos = geo.attributes.position;
    if (!pos) continue;
    const toCar = invCar.clone().multiply(mesh.matrixWorld);
    const idx = geo.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    const getIdx = (k: number) => (idx ? idx.getX(k) : k);

    const vKey = new Map<string, number>();
    const vertToTris: number[][] = [];
    const candidates: { ti: number; cx: number; cy: number; cz: number; keys: [number, number, number] }[] = [];

    for (let ti = 0; ti < triCount; ti++) {
      const ia = getIdx(ti * 3);
      const ib = getIdx(ti * 3 + 1);
      const ic = getIdx(ti * 3 + 2);
      vA.fromBufferAttribute(pos, ia).applyMatrix4(toCar);
      vB.fromBufferAttribute(pos, ib).applyMatrix4(toCar);
      vC.fromBufferAttribute(pos, ic).applyMatrix4(toCar);
      triCen.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3);
      if (
        triCen.x < bMin.x ||
        triCen.x > bMax.x ||
        triCen.y < bMin.y ||
        triCen.y > bMax.y ||
        triCen.z < bMin.z ||
        triCen.z > bMax.z
      ) {
        continue;
      }

      const keys: [number, number, number] = [0, 0, 0];
      const verts = [vA, vB, vC];
      const candIdx = candidates.length;
      for (let vi = 0; vi < 3; vi++) {
        const v = verts[vi];
        const kStr = `${Math.round(v.x * 20000)},${Math.round(v.y * 20000)},${Math.round(v.z * 20000)}`;
        let id = vKey.get(kStr);
        if (id === undefined) {
          id = vKey.size;
          vKey.set(kStr, id);
          vertToTris.push([]);
        }
        vertToTris[id].push(candIdx);
        keys[vi] = id;
      }
      candidates.push({ ti, cx: triCen.x, cy: triCen.y, cz: triCen.z, keys });
    }

    if (candidates.length === 0) continue;

    const visited = new Uint8Array(candidates.length);
    for (let i = 0; i < candidates.length; i++) {
      if (visited[i]) continue;
      visited[i] = 1;
      const stack = [i];
      const compTris: number[] = [];
      let sx = 0;
      let sy = 0;
      let sz = 0;
      while (stack.length > 0) {
        const ci = stack.pop()!;
        const c = candidates[ci];
        compTris.push(c.ti);
        sx += c.cx;
        sy += c.cy;
        sz += c.cz;
        for (let k = 0; k < 3; k++) {
          const neighbors = vertToTris[c.keys[k]];
          for (let j = 0; j < neighbors.length; j++) {
            const ni = neighbors[j];
            if (!visited[ni]) {
              visited[ni] = 1;
              stack.push(ni);
            }
          }
        }
      }
      if (compTris.length < spec.minTris || compTris.length > spec.maxTris) continue;
      const dx = sx / compTris.length - seed.x;
      const dy = sy / compTris.length - seed.y;
      const dz = sz / compTris.length - seed.z;
      const d = Math.hypot(dx, dy, dz);
      if (d < bestDist) {
        bestDist = d;
        bestMesh = mesh;
        bestTris = compTris;
      }
    }
  }

  if (!bestMesh || !bestTris || bestTris.length === 0) {
    console.warn(`[gauges] needle not found for material=${spec.material} near (${spec.seedCenter.join(",")})`);
    return null;
  }

  const srcGeo = bestMesh.geometry as THREE.BufferGeometry;
  const toCar = invCar.clone().multiply(bestMesh.matrixWorld);
  const normalToCar = new THREE.Matrix3().getNormalMatrix(toCar);
  const srcPos = srcGeo.attributes.position;
  const srcIdx = srcGeo.index;
  const triCount = srcIdx ? Math.floor(srcIdx.count / 3) : Math.floor(srcPos.count / 3);
  const getIdx = (k: number) => (srcIdx ? srcIdx.getX(k) : k);

  const extractedSet = new Set<number>(bestTris);
  const keepIndices = new Uint32Array((triCount - extractedSet.size) * 3);
  const needleSrcIndices: number[] = [];
  let keepPtr = 0;

  for (let ti = 0; ti < triCount; ti++) {
    const i0 = getIdx(ti * 3);
    const i1 = getIdx(ti * 3 + 1);
    const i2 = getIdx(ti * 3 + 2);
    if (extractedSet.has(ti)) {
      needleSrcIndices.push(i0, i1, i2);
    } else {
      keepIndices[keepPtr++] = i0;
      keepIndices[keepPtr++] = i1;
      keepIndices[keepPtr++] = i2;
    }
  }

  // Strip the static needle triangles from the source car mesh cleanly
  srcGeo.setIndex(new THREE.BufferAttribute(keepIndices, 1));

  // Build compacted needle geometry centered at (0,0,0) = dial pivot in local (right, up, normal) basis
  const remap = new Map<number, number>();
  const uniqueSrc: number[] = [];
  const compactIndices = new Uint16Array(needleSrcIndices.length);
  for (let i = 0; i < needleSrcIndices.length; i++) {
    const oldIdx = needleSrcIndices[i];
    let ni = remap.get(oldIdx);
    if (ni === undefined) {
      ni = uniqueSrc.length;
      remap.set(oldIdx, ni);
      uniqueSrc.push(oldIdx);
    }
    compactIndices[i] = ni;
  }

  const pivotCar = new THREE.Vector3(...spec.pivot);
  const { right, up, normal } = buildBasisFromNormal(spec.normal);

  const needleGeo = new THREE.BufferGeometry();
  const tmpV = new THREE.Vector3();
  for (const attrName of Object.keys(srcGeo.attributes)) {
    const srcAttr = srcGeo.attributes[attrName];
    const TypedArr = srcAttr.array.constructor as new (len: number) => THREE.TypedArray;
    const dstArr = new TypedArr(uniqueSrc.length * srcAttr.itemSize);
    if (attrName === "position") {
      for (let i = 0; i < uniqueSrc.length; i++) {
        tmpV.fromBufferAttribute(srcAttr, uniqueSrc[i]).applyMatrix4(toCar).sub(pivotCar);
        const o = i * 3;
        dstArr[o] = tmpV.dot(right);
        dstArr[o + 1] = tmpV.dot(up);
        dstArr[o + 2] = tmpV.dot(normal);
      }
    } else if (attrName === "normal") {
      for (let i = 0; i < uniqueSrc.length; i++) {
        tmpV.fromBufferAttribute(srcAttr, uniqueSrc[i]).applyMatrix3(normalToCar).normalize();
        const o = i * 3;
        dstArr[o] = tmpV.dot(right);
        dstArr[o + 1] = tmpV.dot(up);
        dstArr[o + 2] = tmpV.dot(normal);
      }
    } else {
      const sz = srcAttr.itemSize;
      for (let i = 0; i < uniqueSrc.length; i++) {
        const srcBase = uniqueSrc[i] * sz;
        const dstBase = i * sz;
        for (let k = 0; k < sz; k++) dstArr[dstBase + k] = srcAttr.array[srcBase + k];
      }
    }
    needleGeo.setAttribute(attrName, new THREE.BufferAttribute(dstArr, srcAttr.itemSize, srcAttr.normalized));
  }
  needleGeo.setIndex(new THREE.BufferAttribute(compactIndices, 1));
  needleGeo.computeBoundingBox();
  needleGeo.computeBoundingSphere();

  const needleMesh = new THREE.Mesh(needleGeo, bestMesh.material);
  needleMesh.name = `gauge_needle_${spec.seedCenter[0].toFixed(2)}`;
  needleMesh.castShadow = false;
  needleMesh.receiveShadow = false;

  // Express pivot & basis in `body` local space (so it stays attached to chassis body)
  const carToBody = invBody.clone().multiply(carRoot.matrixWorld);
  const basisMatCar = new THREE.Matrix4().makeBasis(right, up, normal);
  basisMatCar.setPosition(pivotCar);
  const basisMatBody = carToBody.multiply(basisMatCar);

  const pivotGroup = new THREE.Group();
  pivotGroup.matrixAutoUpdate = true;
  basisMatBody.decompose(pivotGroup.position, pivotGroup.quaternion, pivotGroup.scale);
  const baseQuat = pivotGroup.quaternion.clone();
  pivotGroup.add(needleMesh);
  body.add(pivotGroup);

  return {
    group: pivotGroup,
    baseQuat,
    restDeg: spec.restDeg,
    curve: spec.curve,
    lastDeg: spec.restDeg,
  };
}

function drawFocusDialTexture(
  kind: "rpm" | "speed",
): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 512;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  if (!ctx) return null;

  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.47;

  // Deep charcoal-black Ford Mk1 Zetec face
  ctx.clearRect(0, 0, size, size);
  const grad = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
  grad.addColorStop(0, "#1c2026");
  grad.addColorStop(0.88, "#101318");
  grad.addColorStop(1, "#090b0e");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();

  // Subtle satin silver bezel ring
  ctx.strokeStyle = "#5b626c";
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(cx, cy, r - 5, 0, Math.PI * 2);
  ctx.stroke();

  const maxVal = kind === "rpm" ? 7 : 220;
  const majorStep = kind === "rpm" ? 1 : 20;
  const minorDivs = kind === "rpm" ? 4 : 2;
  const totalSteps = (maxVal / majorStep) * minorDivs;

  // Sweep -135 deg .. +135 deg clockwise from 12 o'clock (-PI/2 in canvas coordinates)
  for (let i = 0; i <= totalSteps; i++) {
    const frac = i / totalSteps;
    const thetaRad = (-135 + 270 * frac) * DEG2RAD;
    const canvasAngle = thetaRad - Math.PI / 2;
    const isMajor = i % minorDivs === 0;
    const val = (i / totalSteps) * maxVal;
    const isRed = kind === "rpm" && val >= 6;

    const rOuter = r * 0.87;
    const rInner = isMajor ? r * 0.72 : r * 0.79;
    ctx.strokeStyle = isRed ? "#ef4444" : "#eef2f6";
    ctx.lineWidth = isMajor ? 6 : 3;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(canvasAngle) * rInner, cy + Math.sin(canvasAngle) * rInner);
    ctx.lineTo(cx + Math.cos(canvasAngle) * rOuter, cy + Math.sin(canvasAngle) * rOuter);
    ctx.stroke();

    if (isMajor) {
      const lr = r * 0.56;
      ctx.fillStyle = isRed ? "#f87171" : "#f1f5f9";
      ctx.font = kind === "rpm" ? "bold 32px system-ui, -apple-system, sans-serif" : "bold 25px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(Math.round(val)), cx + Math.cos(canvasAngle) * lr, cy + Math.sin(canvasAngle) * lr);
    }
  }

  ctx.fillStyle = "#94a3b8";
  ctx.font = "600 22px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(kind === "rpm" ? "x1000 RPM" : "km/h", cx, cy + r * 0.44);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function buildFocusProceduralGauges(
  carRoot: THREE.Object3D,
  body: THREE.Object3D,
  spec: ProceduralClusterSpec,
): { rpm: GaugeNeedleHandle; speed: GaugeNeedleHandle } {
  carRoot.updateMatrixWorld(true);
  const carToBody = body.matrixWorld.clone().invert().multiply(carRoot.matrixWorld);
  const { right, up, normal } = buildBasisFromNormal(spec.normal);

  // Tone down Focus cluster glass opacity slightly so dials read clearly in cockpit view
  for (const glassMesh of findMatchingMeshes(body, spec.glassMaterial)) {
    const mats = Array.isArray(glassMesh.material) ? glassMesh.material : [glassMesh.material];
    for (const m of mats) {
      if (m && "opacity" in m) {
        m.transparent = true;
        m.opacity = 0.14;
        m.needsUpdate = true;
      }
    }
  }

  const centerCar = new THREE.Vector3(...spec.center);
  const makeDial = (kind: "rpm" | "speed", offsetX: number, curve: readonly GaugePoint[]): GaugeNeedleHandle => {
    const pivCar = centerCar.clone().addScaledVector(right, offsetX);
    const basisCar = new THREE.Matrix4().makeBasis(right, up, normal).setPosition(pivCar);
    const basisBody = carToBody.clone().multiply(basisCar);

    const holder = new THREE.Group();
    basisBody.decompose(holder.position, holder.quaternion, holder.scale);
    body.add(holder);

    const dialGeo = new THREE.CircleGeometry(spec.dialRadius, 40);
    const tex = drawFocusDialTexture(kind);
    const dialMat = new THREE.MeshStandardMaterial({
      color: tex ? 0xffffff : 0x181c22,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: tex ? 0.35 : 0.0,
      roughness: 0.65,
      metalness: 0.05,
      transparent: true,
      ...(tex ? { map: tex, emissiveMap: tex } : {}),
    });
    const dialMesh = new THREE.Mesh(dialGeo, dialMat);
    dialMesh.castShadow = false;
    dialMesh.receiveShadow = false;
    holder.add(dialMesh);

    // Center hub cap
    const capGeo = new THREE.CylinderGeometry(0.0052, 0.0056, 0.003, 18);
    capGeo.rotateX(Math.PI / 2);
    const capMesh = new THREE.Mesh(
      capGeo,
      new THREE.MeshStandardMaterial({ color: 0x16181d, roughness: 0.45, metalness: 0.2 }),
    );
    capMesh.position.z = 0.0025;
    holder.add(capMesh);

    // Sleek tapered orange-red needle pointing along +Y when z-rotation = 0
    const needleGroup = new THREE.Group();
    needleGroup.position.z = 0.0032;
    const len = spec.dialRadius * 0.78;
    const tail = 0.009;
    const shape = new THREE.Shape();
    shape.moveTo(-0.002, -tail);
    shape.lineTo(0.002, -tail);
    shape.lineTo(0.0007, len);
    shape.lineTo(-0.0007, len);
    shape.closePath();
    const bladeGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.0014, bevelEnabled: false });
    const bladeMat = new THREE.MeshStandardMaterial({
      color: 0xff4b1f,
      emissive: 0xff3b10,
      emissiveIntensity: 0.45,
      roughness: 0.35,
    });
    const bladeMesh = new THREE.Mesh(bladeGeo, bladeMat);
    bladeMesh.castShadow = false;
    bladeMesh.receiveShadow = false;
    needleGroup.add(bladeMesh);
    holder.add(needleGroup);

    return {
      group: needleGroup,
      baseQuat: new THREE.Quaternion(),
      restDeg: 0,
      curve,
      lastDeg: 0,
    };
  };

  return {
    rpm: makeDial("rpm", -spec.dialSpacingX * 0.5, spec.rpmCurve),
    speed: makeDial("speed", spec.dialSpacingX * 0.5, spec.speedCurve),
  };
}

export class DashboardGauges {
  private readonly rpm: GaugeNeedleHandle | null;
  private readonly speed: GaugeNeedleHandle | null;
  private displayRpm = 0;
  private displaySpeedKmh = 0;
  private readonly qRot = new THREE.Quaternion();
  private readonly zAxis = new THREE.Vector3(0, 0, 1);

  constructor(rpm: GaugeNeedleHandle | null, speed: GaugeNeedleHandle | null) {
    this.rpm = rpm;
    this.speed = speed;
    this.reset();
  }

  /** Resets needles immediately to zero (for Showroom or exit from Drive). */
  reset(): void {
    this.displayRpm = 0;
    this.displaySpeedKmh = 0;
    this.applyNeedle(this.rpm, 0);
    this.applyNeedle(this.speed, 0);
  }

  /** Smoothly updates speedometer (km/h) and tachometer (RPM) needles. */
  update(dt: number, speedKmh: number, rpm: number): void {
    const targetSpeed = Math.max(0, Math.abs(speedKmh));
    const targetRpm = Math.max(0, rpm);
    if (dt <= 0) {
      this.displaySpeedKmh = targetSpeed;
      this.displayRpm = targetRpm;
    } else {
      const cdt = Math.min(dt, 0.1);
      this.displaySpeedKmh = THREE.MathUtils.lerp(
        this.displaySpeedKmh,
        targetSpeed,
        1 - Math.exp(-cdt * 14),
      );
      this.displayRpm = THREE.MathUtils.lerp(
        this.displayRpm,
        targetRpm,
        1 - Math.exp(-cdt * 20),
      );
    }
    this.applyNeedle(this.rpm, this.displayRpm);
    this.applyNeedle(this.speed, this.displaySpeedKmh);
  }

  private applyNeedle(handle: GaugeNeedleHandle | null, value: number): void {
    if (!handle) return;
    const deg = evalCurveDeg(handle.curve, value);
    handle.lastDeg = deg;
    const deltaRad = (deg - handle.restDeg) * DEG2RAD;
    // Basis (+X = right, +Y = up, +Z = out of dial toward driver): clockwise is negative Z rotation
    this.qRot.setFromAxisAngle(this.zAxis, -deltaRad);
    handle.group.quaternion.copy(handle.baseQuat).multiply(this.qRot);
  }

  snapshot(): Record<string, number | null> {
    return {
      displaySpeedKmh: +this.displaySpeedKmh.toFixed(1),
      displayRpm: Math.round(this.displayRpm),
      speedDeg: this.speed ? +this.speed.lastDeg.toFixed(1) : null,
      rpmDeg: this.rpm ? +this.rpm.lastDeg.toFixed(1) : null,
    };
  }
}

function removeLoganThreePodDials(carRoot: THREE.Object3D, body: THREE.Object3D): void {
  carRoot.updateMatrixWorld(true);
  const invCar = carRoot.matrixWorld.clone().invert();
  const bMin = new THREE.Vector3(-0.505, 0.935, -0.788);
  const bMax = new THREE.Vector3(-0.175, 1.06, -0.702);
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const triCen = new THREE.Vector3();

  for (const mesh of findMatchingMeshes(body, "interior")) {
    const geo = mesh.geometry as THREE.BufferGeometry;
    const pos = geo.attributes.position;
    if (!pos) continue;
    const toCar = invCar.clone().multiply(mesh.matrixWorld);
    const idx = geo.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    const getIdx = (k: number) => (idx ? idx.getX(k) : k);

    const vKey = new Map<string, number>();
    const vertToTris: number[][] = [];
    const cands: { ti: number; keys: [number, number, number] }[] = [];

    for (let ti = 0; ti < triCount; ti++) {
      vA.fromBufferAttribute(pos, getIdx(ti * 3)).applyMatrix4(toCar);
      vB.fromBufferAttribute(pos, getIdx(ti * 3 + 1)).applyMatrix4(toCar);
      vC.fromBufferAttribute(pos, getIdx(ti * 3 + 2)).applyMatrix4(toCar);
      triCen.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3);
      if (
        triCen.x < bMin.x ||
        triCen.x > bMax.x ||
        triCen.y < bMin.y ||
        triCen.y > bMax.y ||
        triCen.z < bMin.z ||
        triCen.z > bMax.z
      ) {
        continue;
      }
      const keys: [number, number, number] = [0, 0, 0];
      const verts = [vA, vB, vC];
      const ci = cands.length;
      for (let vi = 0; vi < 3; vi++) {
        const v = verts[vi];
        const kStr = `${Math.round(v.x * 20000)},${Math.round(v.y * 20000)},${Math.round(v.z * 20000)}`;
        let id = vKey.get(kStr);
        if (id === undefined) {
          id = vKey.size;
          vKey.set(kStr, id);
          vertToTris.push([]);
        }
        vertToTris[id].push(ci);
        keys[vi] = id;
      }
      cands.push({ ti, keys });
    }

    const removeSet = new Set<number>();
    const visited = new Uint8Array(cands.length);
    for (let i = 0; i < cands.length; i++) {
      if (visited[i]) continue;
      visited[i] = 1;
      const stack = [i];
      const comp: number[] = [];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        comp.push(cands[cur].ti);
        for (let k = 0; k < 3; k++) {
          for (const ni of vertToTris[cands[cur].keys[k]]) {
            if (!visited[ni]) {
              visited[ni] = 1;
              stack.push(ni);
            }
          }
        }
      }
      // Remove only the 3-pod rings/dials (922-992 tris) and needles/caps (112/176 tris), keep hood (1789+ tris)
      if (comp.length >= 80 && comp.length <= 1200) {
        for (const ti of comp) removeSet.add(ti);
      }
    }

    if (removeSet.size > 0) {
      const keep = new Uint32Array((triCount - removeSet.size) * 3);
      let ptr = 0;
      for (let ti = 0; ti < triCount; ti++) {
        if (removeSet.has(ti)) continue;
        keep[ptr++] = getIdx(ti * 3);
        keep[ptr++] = getIdx(ti * 3 + 1);
        keep[ptr++] = getIdx(ti * 3 + 2);
      }
      geo.setIndex(new THREE.BufferAttribute(keep, 1));
    }
  }
}

function buildLoganWithRaceClocks(
  loganRoot: THREE.Object3D,
  loganBody: THREE.Object3D,
  raceDonorRoot: THREE.Object3D,
): DashboardGauges | null {
  const raceBody = raceDonorRoot.getObjectByName("body") ?? raceDonorRoot;
  loganRoot.updateMatrixWorld(true);
  raceDonorRoot.updateMatrixWorld(true);

  removeLoganThreePodDials(loganRoot, loganBody);

  const srcCenter = new THREE.Vector3(-0.3406, 0.955, -0.668);
  const dstCenter = new THREE.Vector3(-0.339, 0.997, -0.718);
  const nSrc = new THREE.Vector3(0, 0.481, 0.877).normalize();
  const nDst = new THREE.Vector3(0, 0.415, 0.91).normalize();
  const scale = 0.86;
  const qTilt = new THREE.Quaternion().setFromUnitVectors(nSrc, nDst);

  // Car-space transform mapping logan_race cluster vertices -> logan dashboard hood
  const mFit = new THREE.Matrix4()
    .makeTranslation(dstCenter.x, dstCenter.y, dstCenter.z)
    .multiply(new THREE.Matrix4().makeRotationFromQuaternion(qTilt))
    .multiply(new THREE.Matrix4().makeScale(scale, scale, scale))
    .multiply(new THREE.Matrix4().makeTranslation(-srcCenter.x, -srcCenter.y, -srcCenter.z));

  const invRace = raceDonorRoot.matrixWorld.clone().invert();
  const invLoganBody = loganBody.matrixWorld.clone().invert();
  const carToLoganBody = invLoganBody.clone().multiply(loganRoot.matrixWorld);

  const clusterGroup = new THREE.Group();
  clusterGroup.name = "logan_race_clocks";
  loganBody.add(clusterGroup);

  // Dark matte cluster backing plate inside Logan's hood so no gap shows through
  const { right, up, normal } = buildBasisFromNormal([nDst.x, nDst.y, nDst.z]);
  const bkMatCar = new THREE.Matrix4()
    .makeBasis(right, up, normal)
    .setPosition(dstCenter.clone().addScaledVector(normal, -0.012));
  const bkMatBody = carToLoganBody.clone().multiply(bkMatCar);
  const bkGeo = new THREE.PlaneGeometry(0.37, 0.16);
  const bkMesh = new THREE.Mesh(
    bkGeo,
    new THREE.MeshStandardMaterial({ color: 0x121418, roughness: 0.92, metalness: 0.0 }),
  );
  bkMatBody.decompose(bkMesh.position, bkMesh.quaternion, bkMesh.scale);
  bkMesh.castShadow = false;
  bkMesh.receiveShadow = false;
  clusterGroup.add(bkMesh);

  // Extract the cluster polygons (x in [-0.51, -0.17], y in [0.89, 1.05]) from borna_km.001 & borna_km_2.001
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const triCen = new THREE.Vector3();

  for (const matName of ["borna_km.001", "borna_km_2.001"]) {
    for (const srcMesh of findMatchingMeshes(raceBody, matName)) {
      const srcGeo = srcMesh.geometry as THREE.BufferGeometry;
      const srcPos = srcGeo.attributes.position;
      if (!srcPos) continue;
      const toRaceCar = invRace.clone().multiply(srcMesh.matrixWorld);
      const srcIdx = srcGeo.index;
      const triCount = srcIdx ? Math.floor(srcIdx.count / 3) : Math.floor(srcPos.count / 3);
      const getIdx = (k: number) => (srcIdx ? srcIdx.getX(k) : k);

      const pickedVerts: number[] = [];
      const remap = new Map<number, number>();
      const indices: number[] = [];

      for (let ti = 0; ti < triCount; ti++) {
        const i0 = getIdx(ti * 3);
        const i1 = getIdx(ti * 3 + 1);
        const i2 = getIdx(ti * 3 + 2);
        vA.fromBufferAttribute(srcPos, i0).applyMatrix4(toRaceCar);
        vB.fromBufferAttribute(srcPos, i1).applyMatrix4(toRaceCar);
        vC.fromBufferAttribute(srcPos, i2).applyMatrix4(toRaceCar);
        triCen.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3);
        if (triCen.x < -0.515 || triCen.x > -0.165 || triCen.y < 0.89 || triCen.y > 1.05) {
          continue;
        }
        for (const old of [i0, i1, i2]) {
          let ni = remap.get(old);
          if (ni === undefined) {
            ni = pickedVerts.length;
            remap.set(old, ni);
            pickedVerts.push(old);
          }
          indices.push(ni);
        }
      }

      if (indices.length === 0) continue;

      const dstToBody = carToLoganBody.clone().multiply(mFit).multiply(toRaceCar);
      const nMat = new THREE.Matrix3().getNormalMatrix(dstToBody);
      const dstGeo = new THREE.BufferGeometry();
      const tmp = new THREE.Vector3();

      for (const attrName of Object.keys(srcGeo.attributes)) {
        const srcAttr = srcGeo.attributes[attrName];
        const TypedArr = srcAttr.array.constructor as new (len: number) => THREE.TypedArray;
        const dstArr = new TypedArr(pickedVerts.length * srcAttr.itemSize);
        if (attrName === "position") {
          for (let i = 0; i < pickedVerts.length; i++) {
            tmp.fromBufferAttribute(srcAttr, pickedVerts[i]).applyMatrix4(dstToBody);
            const o = i * 3;
            dstArr[o] = tmp.x;
            dstArr[o + 1] = tmp.y;
            dstArr[o + 2] = tmp.z;
          }
        } else if (attrName === "normal") {
          for (let i = 0; i < pickedVerts.length; i++) {
            tmp.fromBufferAttribute(srcAttr, pickedVerts[i]).applyMatrix3(nMat).normalize();
            const o = i * 3;
            dstArr[o] = tmp.x;
            dstArr[o + 1] = tmp.y;
            dstArr[o + 2] = tmp.z;
          }
        } else {
          const sz = srcAttr.itemSize;
          for (let i = 0; i < pickedVerts.length; i++) {
            const sb = pickedVerts[i] * sz;
            const db = i * sz;
            for (let k = 0; k < sz; k++) dstArr[db + k] = srcAttr.array[sb + k];
          }
        }
        dstGeo.setAttribute(attrName, new THREE.BufferAttribute(dstArr, srcAttr.itemSize, srcAttr.normalized));
      }
      dstGeo.setIndex(indices);
      dstGeo.computeBoundingBox();
      dstGeo.computeBoundingSphere();

      const mesh = new THREE.Mesh(dstGeo, srcMesh.material);
      mesh.name = `transplant_${matName}`;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      clusterGroup.add(mesh);
    }
  }

  // Transform logan_race's calibrated needle specs into logan's car space via mFit!
  const raceSpec = CAR_GAUGE_SPECS.logan_race;
  if (raceSpec.kind !== "extracted") return null;

  const xformSpec = (sp: ExtractSpec): ExtractSpec => {
    const pSeed = new THREE.Vector3(...sp.seedCenter).applyMatrix4(mFit);
    const pPivot = new THREE.Vector3(...sp.pivot).applyMatrix4(mFit);
    const pNorm = new THREE.Vector3(...sp.normal).applyQuaternion(qTilt).normalize();
    const pMin = new THREE.Vector3(...sp.boxMin).applyMatrix4(mFit);
    const pMax = new THREE.Vector3(...sp.boxMax).applyMatrix4(mFit);
    const minArr: [number, number, number] = [
      Math.min(pMin.x, pMax.x) - 0.015,
      Math.min(pMin.y, pMax.y) - 0.015,
      Math.min(pMin.z, pMax.z) - 0.015,
    ];
    const maxArr: [number, number, number] = [
      Math.max(pMin.x, pMax.x) + 0.015,
      Math.max(pMin.y, pMax.y) + 0.015,
      Math.max(pMin.z, pMax.z) + 0.015,
    ];
    return {
      ...sp,
      seedCenter: [pSeed.x, pSeed.y, pSeed.z],
      pivot: [pPivot.x, pPivot.y, pPivot.z],
      normal: [pNorm.x, pNorm.y, pNorm.z],
      boxMin: minArr,
      boxMax: maxArr,
    };
  };

  loganRoot.updateMatrixWorld(true);
  const rpmHandle = extractNeedleFromMesh(loganRoot, clusterGroup, xformSpec(raceSpec.rpm));
  const speedHandle = extractNeedleFromMesh(loganRoot, clusterGroup, xformSpec(raceSpec.speed));
  if (!rpmHandle && !speedHandle) return null;
  return new DashboardGauges(rpmHandle, speedHandle);
}

/** Sets up animated tachometer and speedometer needles for the given loaded car. */
export function setupCarGauges(
  carId: string,
  carRoot: THREE.Object3D,
  body: THREE.Object3D | null,
  raceDonorRoot: THREE.Object3D | null = null,
): DashboardGauges | null {
  if (!body) return null;
  if (carId === "logan" && raceDonorRoot) {
    return buildLoganWithRaceClocks(carRoot, body, raceDonorRoot);
  }
  const spec = CAR_GAUGE_SPECS[carId];
  if (!spec) return null;

  if (spec.kind === "procedural_focus") {
    const { rpm, speed } = buildFocusProceduralGauges(carRoot, body, spec);
    return new DashboardGauges(rpm, speed);
  }

  const rpmHandle = extractNeedleFromMesh(carRoot, body, spec.rpm);
  const speedHandle = extractNeedleFromMesh(carRoot, body, spec.speed);
  if (!rpmHandle && !speedHandle) return null;
  return new DashboardGauges(rpmHandle, speedHandle);
}
