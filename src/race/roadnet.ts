// Road graph from the map's radar data (same OSM roads as the 3D map), for open-world traffic.
// Each traffic car gets its own random loop: a random walk over main roads (no dead ends, no
// turning straight back) closed by the shortest way home, resampled into a Route with corner speeds.
import type { RadarData } from "../hud/minimap";
import { Route, type RouteFile } from "./route";

interface Edge {
  to: number;
  len: number;
  w: number;
}

const MERGE = 4; // m: road ends closer than this are one junction
const STEP = 25; // m between route points
const A_LAT = 6.5; // m/s² for the corner speed limit (traffic, not racing)
const A_BRAKE = 6;
const V_MAX = 22;
const V_MIN = 6;

export class RoadNet {
  readonly x: number[] = [];
  readonly z: number[] = [];
  readonly adj: Edge[][] = [];
  private readonly index = new Map<string, number>();

  constructor(radar: RadarData, maxClass = 1, minWidth = 5.5) {
    for (const [w, cls, pts] of radar.roads) {
      if (cls > maxClass || w < minWidth) continue;
      let prev = -1;
      for (let k = 0; k + 1 < pts.length; k += 2) {
        const n = this.node(pts[k], pts[k + 1]);
        if (prev >= 0 && n !== prev) {
          const len = Math.hypot(this.x[n] - this.x[prev], this.z[n] - this.z[prev]);
          this.adj[prev].push({ to: n, len, w });
          this.adj[n].push({ to: prev, len, w });
        }
        prev = n;
      }
    }
  }

  private node(x: number, z: number): number {
    const kx = Math.round(x / MERGE);
    const kz = Math.round(z / MERGE);
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        const i = this.index.get(`${kx + dx},${kz + dz}`);
        if (i !== undefined && Math.hypot(this.x[i] - x, this.z[i] - z) <= MERGE) return i;
      }
    const i = this.x.length;
    this.x.push(x);
    this.z.push(z);
    this.adj.push([]);
    this.index.set(`${kx},${kz}`, i);
    return i;
  }

  get size(): number {
    return this.x.length;
  }

  /** A random junction-connected node between rMin and rMax metres from (x, z), or -1. */
  randomNodeNear(x: number, z: number, rMin: number, rMax: number, rng: () => number): number {
    const cand: number[] = [];
    for (let i = 0; i < this.x.length; i++) {
      if (this.adj[i].length < 2) continue;
      const d = Math.hypot(this.x[i] - x, this.z[i] - z);
      if (d >= rMin && d <= rMax) cand.push(i);
    }
    return cand.length ? cand[Math.floor(rng() * cand.length)] : -1;
  }

  private edgeKey(a: number, b: number): string {
    return a < b ? `${a}-${b}` : `${b}-${a}`;
  }

  /** Dijkstra a -> b; used edges cost more so the way home is a different street. */
  private path(a: number, b: number, used: Set<string>): number[] | null {
    const n = this.x.length;
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n);
    dist[a] = 0;
    // small graphs (a few thousand nodes): a plain array scan of the frontier is fast enough
    const open: number[] = [a];
    while (open.length) {
      let bi = 0;
      for (let k = 1; k < open.length; k++) if (dist[open[k]] < dist[open[bi]]) bi = k;
      const u = open[bi];
      open[bi] = open[open.length - 1];
      open.pop();
      if (done[u]) continue;
      done[u] = 1;
      if (u === b) break;
      for (const e of this.adj[u]) {
        const nd = dist[u] + e.len * (used.has(this.edgeKey(u, e.to)) ? 8 : 1);
        if (nd < dist[e.to]) {
          dist[e.to] = nd;
          prev[e.to] = u;
          open.push(e.to);
        }
      }
    }
    if (!Number.isFinite(dist[b])) return null;
    const out = [b];
    while (out[out.length - 1] !== a) out.push(prev[out[out.length - 1]]);
    return out.reverse();
  }

  /** A closed random loop starting at node `start`, about `length` metres of random walk. */
  randomLoop(start: number, length: number, rng: () => number): Route | null {
    const nodes = [start];
    const used = new Set<string>();
    let walked = 0;
    let prev = -1;
    let cur = start;
    for (let guard = 0; guard < 400 && walked < length; guard++) {
      const opts = this.adj[cur].filter((e) => e.to !== prev && this.adj[e.to].length >= 2 && !used.has(this.edgeKey(cur, e.to)));
      if (!opts.length) break;
      // prefer going roughly straight on: weight by how little the heading changes
      let pick = opts[0];
      if (prev >= 0 && opts.length > 1) {
        const hx = this.x[cur] - this.x[prev];
        const hz = this.z[cur] - this.z[prev];
        const hl = Math.hypot(hx, hz) || 1;
        const wts = opts.map((e) => {
          const dx = this.x[e.to] - this.x[cur];
          const dz = this.z[e.to] - this.z[cur];
          const c = (hx * dx + hz * dz) / (hl * (Math.hypot(dx, dz) || 1));
          return c < -0.3 ? 0.05 : 0.4 + c;
        });
        let r = rng() * wts.reduce((a, b) => a + b, 0);
        for (let k = 0; k < opts.length; k++) {
          r -= wts[k];
          if (r <= 0) {
            pick = opts[k];
            break;
          }
        }
      } else {
        pick = opts[Math.floor(rng() * opts.length)];
      }
      used.add(this.edgeKey(cur, pick.to));
      walked += pick.len;
      prev = cur;
      cur = pick.to;
      nodes.push(cur);
    }
    if (walked < 300) return null;
    const home = this.path(cur, start, used);
    if (!home) return null;
    nodes.push(...home.slice(1, -1));
    return this.toRoute(nodes);
  }

  private widthBetween(a: number, b: number): number {
    for (const e of this.adj[a]) if (e.to === b) return e.w;
    return 7;
  }

  private toRoute(nodes: number[]): Route | null {
    // drop repeats
    const px: number[] = [];
    const pz: number[] = [];
    const pw: number[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const j = px.length - 1;
      if (j >= 0 && Math.hypot(this.x[n] - px[j], this.z[n] - pz[j]) < 0.8) continue;
      px.push(this.x[n]);
      pz.push(this.z[n]);
      pw.push(this.widthBetween(n, nodes[(i + 1) % nodes.length]));
    }
    const n = px.length;
    if (n < 3) return null;
    // resample every STEP metres
    const seg: number[] = [];
    let total = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const d = Math.hypot(px[j] - px[i], pz[j] - pz[i]);
      seg.push(d);
      total += d;
    }
    const pts: [number, number, number, number][] = [];
    let si = 0;
    let acc = 0;
    for (let s = 0; s < total; s += STEP) {
      while (si < n - 1 && acc + seg[si] < s) acc += seg[si++];
      const t = seg[si] > 1e-6 ? (s - acc) / seg[si] : 0;
      const j = (si + 1) % n;
      pts.push([px[si] + (px[j] - px[si]) * t, pz[si] + (pz[j] - pz[si]) * t, 0, pw[si]]);
    }
    const m = pts.length;
    if (m < 4) return null;
    // corner speed from the turn angle, then braking limits backwards
    for (let i = 0; i < m; i++) {
      const a = pts[(i - 1 + m) % m];
      const b = pts[i];
      const c = pts[(i + 1) % m];
      const a1 = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const a2 = Math.atan2(c[1] - a[1], c[0] - a[0]);
      const da = Math.abs(((a2 - a1 + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      const chord = Math.max(1, Math.hypot(c[0] - a[0], c[1] - a[1]));
      const kappa = ((2 * Math.sin(da / 2)) / chord) * 2;
      b[2] = Math.max(V_MIN, Math.min(V_MAX, Math.sqrt(A_LAT / Math.max(kappa, 1e-4))));
    }
    for (let pass = 0; pass < 2; pass++)
      for (let i = m - 1; i >= 0; i--) {
        const j = (i - 1 + m) % m;
        const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
        pts[j][2] = Math.min(pts[j][2], Math.sqrt(pts[i][2] ** 2 + 2 * A_BRAKE * d));
      }
    const file: RouteFile = { map: "traffic", laps: 1, length: Math.round(total), points: pts };
    return new Route(file);
  }
}
