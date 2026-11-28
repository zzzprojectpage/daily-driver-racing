// Live rear-view mirrors.
//
// cars.json "mirrors" holds each mirror's glass (centre, normal, outline in car
// coordinates; measured by tools/bl_mirrors.py). For every mirror we lay a flat
// mesh 2 mm in front of the modelled glass. Whenever that mesh is drawn, its
// onBeforeRender renders the scene into a small render target from the viewer's
// eye reflected in the mirror plane, and the mesh looks the texture up
// projectively (like three's Reflector), so the reflection is exact for any
// viewer: cockpit, chase or showroom. The camera uses an off-axis frustum fitted
// to the glass outline, so every texel lands on the glass. A mirror that is off
// screen costs nothing.
//
// "Adjusted" like a driver would: the reflecting plane is turned (a few degrees
// at most) so that, seen from driver_eye, a side mirror looks back along the
// car's flank with the horizon a little above centre, and the interior mirror
// looks straight out of the rear window. The visible glass stays where the
// model has it.
import * as THREE from "three";
import type { CarDef, MirrorDef } from "../cars";
import { tuning } from "../tuning";

const UP = new THREE.Vector3(0, 1, 0);
const OFFSET = 0.002; // m in front of the modelled glass
const TINT = new THREE.Color(0.82, 0.84, 0.85); // a real mirror returns ~80-85 %
const DEG = Math.PI / 180;

interface Mirror {
  id: string;
  slot: number;
  slotCount: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  rt: THREE.WebGLRenderTarget | null;
  rtW: number;
  rtH: number;
  renderedOnce: boolean;
  cam: THREE.PerspectiveCamera;
  // car-local reflecting plane (adjusted) and glass outline (on the overlay mesh)
  center: THREE.Vector3;
  normal: THREE.Vector3;
  outline: THREE.Vector3[];
}

const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _u = new THREE.Vector3();
const _v = new THREE.Vector3();
const _e = new THREE.Vector3();
const _c = new THREE.Vector3();
const _m = new THREE.Matrix4();
const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

let rendering = false; // no mirror inside a mirror pass
let frameTick = 0;

/** Call once per main animation frame so cockpit mirrors stagger across frames (1 pass/frame). */
export function beginMirrorFrame(): void {
  frameTick++;
}

// Dev-only handle for checking the mirror images from the console / playtests.
const debug: { mirrors: Mirror[]; renderer: THREE.WebGLRenderer | null } = { mirrors: [], renderer: null };
if (import.meta.env.DEV) (window as unknown as { __DDR_MIRRORS__: typeof debug }).__DDR_MIRRORS__ = debug;

export class CarMirrors {
  readonly mirrors: Mirror[] = [];
  private active = false;

  constructor(def: CarDef, root: THREE.Object3D) {
    const defs = def.mirrors ?? [];
    defs.forEach((md, idx) => this.mirrors.push(build(def, md, root, idx, defs.length)));
    this.setActive(false);
  }

  /** Enable live mirror passes (cockpit view); outside cockpit, hide overlay so the modelled glass shows at zero cost. */
  setActive(on: boolean): void {
    this.active = on;
    for (const m of this.mirrors) {
      m.mesh.visible = on;
      if (on) m.renderedOnce = false;
    }
  }

  get isActive(): boolean {
    return this.active;
  }

  dispose(): void {
    for (const m of this.mirrors) {
      m.mesh.removeFromParent();
      m.mesh.geometry.dispose();
      m.mat.dispose();
      m.rt?.dispose();
    }
    this.mirrors.length = 0;
  }
}

/** Plane normal that sends the ray eye -> centre out along `out` (all car-local). */
function adjustedNormal(eye: THREE.Vector3, center: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const din = center.clone().sub(eye).normalize();
  return out.clone().normalize().sub(din).normalize();
}

function build(def: CarDef, md: MirrorDef, root: THREE.Object3D, slot: number, slotCount: number): Mirror {
  const center = new THREE.Vector3(...md.center);
  const glassN = new THREE.Vector3(...md.normal).normalize();
  const v0 = UP.clone().addScaledVector(glassN, -UP.dot(glassN)).normalize();
  const u0 = new THREE.Vector3().crossVectors(glassN, v0);

  // Overlay mesh on the modelled glass: convex outline -> triangle fan.
  const outline = md.outline.map((p) => new THREE.Vector3(...p).addScaledVector(glassN, OFFSET));
  const pts = outline.map((p) => {
    _p.copy(p).sub(center);
    return [_p.dot(u0), _p.dot(v0)] as [number, number];
  });
  const ca = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cb = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const pos: number[] = [];
  for (const [a, b] of [[ca, cb] as [number, number], ...pts]) {
    _p.copy(center).addScaledVector(u0, a).addScaledVector(v0, b).addScaledVector(glassN, OFFSET);
    pos.push(_p.x, _p.y, _p.z);
  }
  const index: number[] = [];
  for (let i = 1; i <= pts.length; i++) index.push(0, i, (i % pts.length) + 1);
  const a0 = new THREE.Vector3().fromArray(pos, 3).sub(new THREE.Vector3().fromArray(pos, 0));
  const b0 = new THREE.Vector3().fromArray(pos, 6).sub(new THREE.Vector3().fromArray(pos, 0));
  if (a0.cross(b0).dot(glassN) < 0) {
    for (let i = 0; i < index.length; i += 3) [index[i + 1], index[i + 2]] = [index[i + 2], index[i + 1]];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(index);
  geo.computeBoundingSphere();

  // Adjust the reflecting plane for the default driver eye.
  const eye = new THREE.Vector3(...def.driver_eye);
  let out: THREE.Vector3;
  if (md.id === "C") {
    // straight back through the rear window, slightly down
    out = new THREE.Vector3(0, Math.sin(-2.5 * DEG), 1);
  } else {
    // back along the flank, turned out by a few degrees so the car's side
    // fills only the inner edge; horizon a little above centre
    const side = Math.sign(center.x) || 1;
    const yaw = tuning.num("mirrors.sideYawDeg", 5) * DEG;
    out = new THREE.Vector3(side * Math.sin(yaw), Math.sin(-1.5 * DEG), Math.cos(yaw));
  }
  let normal = adjustedNormal(eye, center, out);
  if (normal.dot(glassN) < Math.cos(20 * DEG)) normal = glassN.clone(); // never tilt absurdly

  const v1 = UP.clone().addScaledVector(normal, -UP.dot(normal)).normalize();
  const u1 = new THREE.Vector3().crossVectors(normal, v1);
  let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
  for (const p of outline) {
    _p.copy(p).sub(center);
    minA = Math.min(minA, _p.dot(u1)); maxA = Math.max(maxA, _p.dot(u1));
    minB = Math.min(minB, _p.dot(v1)); maxB = Math.max(maxB, _p.dot(v1));
  }
  const w = maxA - minA;
  const h = maxB - minB;
  const base = md.id === "C" ? 512 : 320;
  const res = base * THREE.MathUtils.clamp(tuning.num("mirrors.res", 1), 0.25, 2);
  const rtW = Math.max(16, Math.round(w >= h ? res : (res * w) / h));
  const rtH = Math.max(16, Math.round(w >= h ? (res * h) / w : res));

  const mat = new THREE.ShaderMaterial({
    name: `mirror_${md.id}`,
    uniforms: {
      tDiffuse: { value: null },
      textureMatrix: { value: new THREE.Matrix4() },
      tint: { value: TINT },
    },
    vertexShader: /* glsl */ `
      uniform mat4 textureMatrix;
      varying vec4 vUv;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vUv = textureMatrix * wp;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform vec3 tint;
      varying vec4 vUv;
      void main() {
        vec3 c = texture2DProj(tDiffuse, vUv).rgb;
        gl_FragColor = vec4(c * tint, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = `mirror_${md.id}`;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  root.add(mesh);

  const mirror: Mirror = {
    id: md.id,
    slot,
    slotCount: Math.max(1, slotCount),
    mesh,
    mat,
    rt: null,
    rtW,
    rtH,
    renderedOnce: false,
    cam: new THREE.PerspectiveCamera(),
    center,
    normal,
    outline,
  };
  if (import.meta.env.DEV) debug.mirrors.push(mirror);
  mesh.onBeforeRender = (renderer, scene, camera) => renderMirror(mirror, renderer, scene, camera);
  return mirror;
}

function renderMirror(m: Mirror, renderer: THREE.WebGLRenderer, scene: THREE.Scene, viewCam: THREE.Camera): void {
  if (rendering || !tuning.bool("mirrors.on", true)) return;
  debug.renderer = renderer;
  const mw = m.mesh.matrixWorld;
  _p.copy(m.center).applyMatrix4(mw);
  _n.copy(m.normal).transformDirection(mw);
  viewCam.getWorldPosition(_e);

  const dist = _c.subVectors(_e, _p).dot(_n); // eye distance in front of the plane
  if (dist < 0.02 || _e.distanceTo(_p) > tuning.num("mirrors.maxDist", 25)) return;

  // Reflected eye; camera basis (u, v, -n) looks along +n through the glass.
  const eyeR = _e.addScaledVector(_n, -2 * dist);
  _v.copy(UP).addScaledVector(_n, -UP.dot(_n)).normalize();
  _u.crossVectors(_n, _v);
  const cam = m.cam;
  cam.position.copy(eyeR);
  _m.makeBasis(_u, _v, _c.copy(_n).negate());
  cam.quaternion.setFromRotationMatrix(_m);
  cam.updateMatrixWorld(true);

  // Off-axis frustum through the glass outline; near plane just beyond the
  // overlay, so the glass, its housing and the body behind it are clipped.
  let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity, zMax = 0;
  for (const q of m.outline) {
    _c.copy(q).applyMatrix4(mw).sub(eyeR);
    const z = _c.dot(_n);
    const x = _c.dot(_u) / z;
    const y = _c.dot(_v) / z;
    l = Math.min(l, x); r = Math.max(r, x); b = Math.min(b, y); t = Math.max(t, y);
    zMax = Math.max(zMax, z);
  }
  const near = zMax + 0.002;
  cam.projectionMatrix.makePerspective(l * near, r * near, t * near, b * near, near, 400);
  cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
  (m.mat.uniforms.textureMatrix.value as THREE.Matrix4)
    .copy(BIAS)
    .multiply(cam.projectionMatrix)
    .multiply(cam.matrixWorldInverse);

  // Stagger mirror scene passes across frames (1 mirror renders per frame after initial warm-up).
  if (m.renderedOnce && frameTick % m.slotCount !== m.slot) return;

  if (!m.rt) {
    m.rt = new THREE.WebGLRenderTarget(m.rtW, m.rtH, { type: THREE.HalfFloatType });
    m.rt.texture.generateMipmaps = false;
    m.mat.uniforms.tDiffuse.value = m.rt.texture;
  }

  const prevTarget = renderer.getRenderTarget();
  const prevXr = renderer.xr.enabled;
  const prevShadow = renderer.shadowMap.autoUpdate;
  renderer.xr.enabled = false;
  renderer.shadowMap.autoUpdate = false;
  rendering = true;
  m.mesh.visible = false;
  try {
    renderer.setRenderTarget(m.rt);
    renderer.state.buffers.depth.setMask(true);
    if (renderer.autoClear === false) renderer.clear();
    renderer.render(scene, cam);
    m.renderedOnce = true;
  } finally {
    m.mesh.visible = true;
    rendering = false;
    renderer.xr.enabled = prevXr;
    renderer.shadowMap.autoUpdate = prevShadow;
    renderer.setRenderTarget(prevTarget);
    const vp = (viewCam as THREE.PerspectiveCamera & { viewport?: THREE.Vector4 }).viewport;
    if (vp !== undefined) renderer.state.viewport(vp);
  }
}
