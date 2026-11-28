// GTA-style round radar on the right: a top-down picture of the map (rendered once per map),
// rotated so the car always points up, zooming out with speed. North is marked on the rim.
import * as THREE from "three";

export interface MinimapImage {
  canvas: HTMLCanvasElement;
  /** world bounds of the picture: x0..x1 (east), z0..z1 (south); z0 is the top row */
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/**
 * Render a scene straight down into a canvas (props hidden so roads stay visible, no fog).
 * `hide` objects are hidden during the capture.
 */
/** Radar colour for a material, by name (null = leave the object out of the picture). */
function radarColour(name: string): number | null {
  const n = name.toLowerCase();
  if (/jet|tree|leaves|fence|railing|beams|lamp|signal|glass/.test(n)) return null;
  if (/water/.test(n)) return 0x3d6f9e;
  if (/grass|park|rubble|rock|vegetation/.test(n)) return 0x4f7a43;
  if (/marking|paint|zebra|crossing/.test(n)) return 0x6c7177;
  if (/road|asphalt|intersection|highway |lane|laner|rail|groove|hw/.test(n)) return 0x55595e;
  if (/sidewalk|pavement|plaza|curb|kerb|ground|concrete|trim/.test(n)) return 0x9aa0a6;
  if (/facade|photo|shop|roof|block|tower|garage|brick|wall|building|stone|metal|bridge|tunnel/.test(n)) return 0xd9d4c7;
  return 0x8a8f95;
}

export function captureTopDown(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  bounds: THREE.Box3,
  hide: THREE.Object3D[] = [],
  size = 4096,
): MinimapImage {
  const x0 = bounds.min.x;
  const x1 = bounds.max.x;
  const z0 = bounds.min.z;
  const z1 = bounds.max.z;
  const w = x1 - x0;
  const h = z1 - z0;
  const W = w >= h ? size : Math.max(64, Math.round((size * w) / h));
  const H = h >= w ? size : Math.max(64, Math.round((size * h) / w));
  const cam = new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 1, 4000);
  cam.position.set((x0 + x1) / 2, bounds.max.y + 500, (z0 + z1) / 2);
  cam.up.set(0, 0, -1);
  cam.lookAt((x0 + x1) / 2, 0, (z0 + z1) / 2);
  const rt = new THREE.WebGLRenderTarget(W, H, { colorSpace: THREE.SRGBColorSpace });
  const prevTone = renderer.toneMapping;
  renderer.toneMapping = THREE.NoToneMapping;
  const fog = scene.fog;
  const bg = scene.background;
  const vis = hide.map((o) => o.visible);
  scene.fog = null;
  scene.background = new THREE.Color(0x2b2f33);

  hide.forEach((o) => (o.visible = false));
  // flat radar colours instead of the textures
  const swapped: { m: THREE.Mesh; mat: THREE.Material | THREE.Material[]; vis: boolean }[] = [];
  const flat = new Map<number, THREE.MeshBasicMaterial>();
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const mat0 = Array.isArray(m.material) ? m.material[0] : m.material;
    const c = radarColour(mat0?.name ?? "");
    swapped.push({ m, mat: m.material, vis: m.visible });
    if (c === null) {
      m.visible = false;
      return;
    }
    if (!flat.has(c)) flat.set(c, new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide }));
    m.material = flat.get(c)!;
  });
  const prevTarget = renderer.getRenderTarget();
  const prevShadow = renderer.shadowMap.autoUpdate;
  renderer.shadowMap.autoUpdate = false;
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam);
  const px = new Uint8Array(W * H * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, W, H, px);
  renderer.setRenderTarget(prevTarget);
  renderer.shadowMap.autoUpdate = prevShadow;
  renderer.toneMapping = prevTone;

  scene.fog = fog;
  scene.background = bg;
  hide.forEach((o, i) => (o.visible = vis[i]));
  for (const sw of swapped) {
    sw.m.material = sw.mat;
    sw.m.visible = sw.vis;
  }
  flat.forEach((m) => m.dispose());
  rt.dispose();
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(W, H);
  // render targets are bottom-up; flip rows
  for (let y = 0; y < H; y++) {
    const src = (H - 1 - y) * W * 4;
    const dst = y * W * 4;
    for (let x = 0; x < W * 4; x += 4) {
      const r = px[src + x];
      const g = px[src + x + 1];
      const b = px[src + x + 2];
      img.data[dst + x] = r;
      img.data[dst + x + 1] = g;
      img.data[dst + x + 2] = b;
      img.data[dst + x + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return { canvas, x0, z0, x1, z1 };
}

/** Vector radar data from the map builder (<map>_radar.json), x/z in metres. */
export interface RadarData {
  bounds: [number, number, number, number];
  /** [width m, class 0 = main .. 3 = service, flat x,z list] */
  roads: [number, number, number[]][];
  buildings: number[][];
  water: number[][];
  parks: number[][];
}

/** A car on the radar (race mode). */
export interface MapMarker {
  x: number;
  z: number;
  kind: "racer" | "cop" | "caught" | "traffic";
}

const CELL = 100;
interface Indexed {
  data: RadarData;
  cells: Map<string, { r: number[]; b: number[]; w: number[]; p: number[] }>;
}
function indexRadar(data: RadarData): Indexed {
  const cells: Indexed["cells"] = new Map();
  const add = (kind: "r" | "b" | "w" | "p", i: number, pts: number[]) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let k = 0; k < pts.length; k += 2) {
      x0 = Math.min(x0, pts[k]); x1 = Math.max(x1, pts[k]);
      z0 = Math.min(z0, pts[k + 1]); z1 = Math.max(z1, pts[k + 1]);
    }
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++)
      for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
        const key = `${cx},${cz}`;
        let c = cells.get(key);
        if (!c) cells.set(key, (c = { r: [], b: [], w: [], p: [] }));
        c[kind].push(i);
      }
  };
  data.roads.forEach((r, i) => add("r", i, r[2]));
  data.buildings.forEach((b, i) => add("b", i, b));
  data.water.forEach((w, i) => add("w", i, w));
  data.parks.forEach((p, i) => add("p", i, p));
  return { data, cells };
}

export class Minimap {
  private readonly root: HTMLElement;
  private readonly cv: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private image: MinimapImage | null = null;
  private radar: Indexed | null = null;
  private zoom = 1.2; // px per metre
  visible = true;
  private route: { x: ArrayLike<number>; z: ArrayLike<number>; n: number } | null = null;
  private markers: MapMarker[] = [];
  private blink = 0;
  private redrawAccum = 1;
  private readonly tmpR = new Set<number>();
  private readonly tmpB = new Set<number>();
  private readonly tmpW = new Set<number>();
  private readonly tmpP = new Set<number>();

  /** Race loop to draw over the map (null = none). */
  setRoute(route: { x: ArrayLike<number>; z: ArrayLike<number>; n: number } | null): void {
    this.route = route;
  }

  setMarkers(m: MapMarker[]): void {
    this.markers = m;
  }

  constructor(parent: HTMLElement) {
    this.root = document.createElement("div");
    this.root.id = "minimap";
    this.cv = document.createElement("canvas");
    this.cv.width = 240;
    this.cv.height = 240;
    this.root.appendChild(this.cv);
    parent.appendChild(this.root);
    this.ctx = this.cv.getContext("2d")!;
    this.root.style.display = "none";
  }

  setImage(img: MinimapImage | null): void {
    this.image = img;
    this.radar = null;
  }

  /** Vector radar (crisp at any zoom); used instead of the top-down picture when a map has it. */
  setRadar(data: RadarData): void {
    this.radar = indexRadar(data);
    this.image = null;
  }

  show(on: boolean): void {
    this.root.style.display = on && this.visible && (this.image || this.radar) ? "" : "none";
    if (on) this.redrawAccum = 1;
  }

  toggle(): void {
    this.visible = !this.visible;
    this.show(true);
  }

  /** x, z in metres; heading = direction of travel in radians (0 = north/-Z, positive = turning left). */
  update(x: number, z: number, heading: number, speedKmh: number, dt: number): void {
    if ((!this.image && !this.radar) || this.root.style.display === "none") return;
    this.blink += dt;
    this.redrawAccum += dt;
    // 30 Hz radar redraws stay visually smooth while saving 2-4x 2D canvas work on 60-120 Hz screens.
    if (this.redrawAccum < 1 / 30) return;
    const stepDt = this.redrawAccum;
    this.redrawAccum = 0;
    const want = THREE.MathUtils.clamp(1.6 - speedKmh / 120, 0.7, 1.6);
    this.zoom += (want - this.zoom) * Math.min(1, stepDt * 2);
    const { ctx, cv } = this;
    const S = cv.width;
    ctx.save();
    ctx.clearRect(0, 0, S, S);
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S / 2 - 3, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = "#3b4a43";
    ctx.fillRect(0, 0, S, S);
    // map: car at the centre, travel direction up
    ctx.translate(S / 2, S / 2 + S * 0.12);
    ctx.rotate(heading);
    if (this.radar) {
      this.drawRadar(x, z, S / this.zoom);
    } else if (this.image) {
      const im = this.image;
      const ppmX = im.canvas.width / (im.x1 - im.x0);
      const ppmZ = im.canvas.height / (im.z1 - im.z0);
      ctx.scale(this.zoom / ppmX, this.zoom / ppmZ);
      ctx.drawImage(im.canvas, -(x - im.x0) * ppmX, -(z - im.z0) * ppmZ);
    }
    ctx.restore();
    this.drawRace(x, z, heading);
    // car arrow
    ctx.save();
    ctx.translate(S / 2, S / 2 + S * 0.12);
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#0b0d10";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(8, 9);
    ctx.lineTo(0, 4);
    ctx.lineTo(-8, 9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    // north marker on the rim
    const a = heading - Math.PI / 2;
    const r = S / 2 - 14;
    const nx = S / 2 + Math.cos(a) * r;
    const ny = S / 2 + S * 0.12 + Math.sin(a) * r;
    const cx = THREE.MathUtils.clamp(nx, 12, S - 12);
    const cy = THREE.MathUtils.clamp(ny, 12, S - 12);
    ctx.fillStyle = "#1b1f24";
    ctx.beginPath();
    ctx.arc(cx, cy, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("N", cx, cy + 0.5);
    // rim
    ctx.strokeStyle = "rgba(10,12,14,0.9)";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S / 2 - 3, 0, Math.PI * 2);
    ctx.stroke();
  }

  /** Race loop and car blips, in the same frame as the map; blips off the radar sit on the rim. */
  private drawRace(x: number, z: number, heading: number): void {
    const { ctx, cv } = this;
    const S = cv.width;
    const k = this.zoom;
    const cx = S / 2;
    const cy = S / 2 + S * 0.12;
    const cos = Math.cos(heading);
    const sin = Math.sin(heading);
    if (this.route) {
      const r = this.route;
      ctx.save();
      ctx.beginPath();
      ctx.arc(S / 2, S / 2, S / 2 - 3, 0, Math.PI * 2);
      ctx.clip();
      ctx.translate(cx, cy);
      ctx.rotate(heading);
      ctx.beginPath();
      for (let i = 0; i <= r.n; i++) {
        const j = i % r.n;
        const px = (r.x[j] - x) * k;
        const pz = (r.z[j] - z) * k;
        if (i === 0) ctx.moveTo(px, pz);
        else ctx.lineTo(px, pz);
      }
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(20,12,0,0.75)";
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.strokeStyle = "#ffb12e";
      ctx.lineWidth = 3.5;
      ctx.stroke();
      // start / finish line
      const dx = r.x[1] - r.x[0];
      const dz = r.z[1] - r.z[0];
      const L = Math.hypot(dx, dz) || 1;
      const sx = (r.x[0] - x) * k;
      const sz = (r.z[0] - z) * k;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(sx - (dz / L) * 9, sz + (dx / L) * 9);
      ctx.lineTo(sx + (dz / L) * 9, sz - (dx / L) * 9);
      ctx.stroke();
      ctx.restore();
    }
    if (!this.markers.length) return;
    const flash = Math.floor(this.blink * 4) % 2 === 0;
    const rim = S / 2 - 9;
    for (const m of this.markers) {
      const px = (m.x - x) * k;
      const pz = (m.z - z) * k;
      let sx = cx + px * cos - pz * sin;
      let sy = cy + px * sin + pz * cos;
      const ox = sx - S / 2;
      const oy = sy - S / 2;
      const d = Math.hypot(ox, oy);
      const edge = d > rim;
      if (edge) {
        sx = S / 2 + (ox / d) * rim;
        sy = S / 2 + (oy / d) * rim;
      }
      if (m.kind === "traffic" && edge) continue;
      const rad = m.kind === "traffic" ? 3.5 : edge ? 4 : 5.5;
      ctx.beginPath();
      ctx.arc(sx, sy, rad, 0, Math.PI * 2);
      ctx.fillStyle =
        m.kind === "cop" ? (flash ? "#3d7bff" : "#ff3b3b") : m.kind === "racer" ? "#ffcc33" : m.kind === "traffic" ? "#e8ecef" : "#8a8f95";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#0b0d10";
      ctx.stroke();
      if (m.kind === "caught" && !edge) {
        ctx.strokeStyle = "#1b1f24";
        ctx.beginPath();
        ctx.moveTo(sx - 3, sy - 3);
        ctx.lineTo(sx + 3, sy + 3);
        ctx.moveTo(sx + 3, sy - 3);
        ctx.lineTo(sx - 3, sy + 3);
        ctx.stroke();
      }
    }
  }

  /** Draw the vector radar around (x, z); the context is already centred on the car and rotated. */
  private drawRadar(x: number, z: number, viewM: number): void {
    const R = this.radar!;
    const ctx = this.ctx;
    const k = this.zoom;
    const reach = viewM * 0.85;
    const rR = this.tmpR;
    const rB = this.tmpB;
    const rW = this.tmpW;
    const rP = this.tmpP;
    rR.clear();
    rB.clear();
    rW.clear();
    rP.clear();
    for (let cx = Math.floor((x - reach) / CELL); cx <= Math.floor((x + reach) / CELL); cx++)
      for (let cz = Math.floor((z - reach) / CELL); cz <= Math.floor((z + reach) / CELL); cz++) {
        const c = R.cells.get(`${cx},${cz}`);
        if (!c) continue;
        for (let i = 0; i < c.r.length; i++) rR.add(c.r[i]);
        for (let i = 0; i < c.b.length; i++) rB.add(c.b[i]);
        for (let i = 0; i < c.w.length; i++) rW.add(c.w[i]);
        for (let i = 0; i < c.p.length; i++) rP.add(c.p[i]);
      }
    const addPoly = (pts: number[]) => {
      ctx.moveTo((pts[0] - x) * k, (pts[1] - z) * k);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo((pts[i] - x) * k, (pts[i + 1] - z) * k);
      ctx.closePath();
    };
    const path = (pts: number[]) => {
      ctx.beginPath();
      ctx.moveTo((pts[0] - x) * k, (pts[1] - z) * k);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo((pts[i] - x) * k, (pts[i + 1] - z) * k);
    };
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    if (rP.size) {
      ctx.fillStyle = "#4f7a45";
      ctx.beginPath();
      rP.forEach((i) => addPoly(R.data.parks[i]));
      ctx.fill();
    }
    if (rW.size) {
      ctx.fillStyle = "#3f86c4";
      ctx.beginPath();
      rW.forEach((i) => addPoly(R.data.water[i]));
      ctx.fill();
    }
    if (rB.size) {
      ctx.fillStyle = "#56605a";
      ctx.beginPath();
      rB.forEach((i) => addPoly(R.data.buildings[i]));
      ctx.fill();
    }
    // roads: dark casing first, then the light surface; main roads on top
    const roads = [...rR].map((i) => R.data.roads[i]).sort((a, b) => b[1] - a[1]);
    ctx.strokeStyle = "#1e2326";
    for (const [w, cls, pts] of roads) {
      path(pts);
      ctx.lineWidth = Math.max(2, w * k + 2.5);
      ctx.stroke();
      void cls;
    }
    for (const [w, cls, pts] of roads) {
      path(pts);
      ctx.strokeStyle = cls === 0 ? "#f1f3f4" : cls === 1 ? "#d9dcde" : cls === 2 ? "#b9bec2" : "#9aa0a4";
      ctx.lineWidth = Math.max(1.2, w * k);
      ctx.stroke();
    }
  }
}
