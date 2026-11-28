// The race loop (public/assets/maps/<map>/<map>_race_route.json, from tools/route/make_route.py):
// waypoints every ~25 m along real roads, each with a corner speed limit (m/s) and road width (m).
// Index 0 is the start/finish line; the loop runs in point order.

export interface RouteFile {
  map: string;
  laps: number;
  length: number;
  /** [x, z, speed limit m/s, road width m] */
  points: [number, number, number, number][];
}

export interface RouteSample {
  x: number;
  z: number;
  /** unit tangent (direction of the race) */
  dx: number;
  dz: number;
  /** corner speed limit, m/s */
  v: number;
  /** road width, m */
  w: number;
}

export interface Projection {
  /** segment index (point i to i + 1) */
  i: number;
  /** arc length of the projection, 0..length */
  s: number;
  /** signed distance from the centre line, + = right of the race direction */
  lat: number;
  /** absolute distance from the line */
  dist: number;
}

export class Route {
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly v: Float64Array;
  readonly w: Float64Array;
  /** arc length at each point */
  readonly s: Float64Array;
  readonly length: number;
  readonly n: number;

  constructor(readonly file: RouteFile) {
    const p = file.points;
    this.n = p.length;
    this.x = new Float64Array(p.map((q) => q[0]));
    this.z = new Float64Array(p.map((q) => q[1]));
    this.v = new Float64Array(p.map((q) => q[2]));
    this.w = new Float64Array(p.map((q) => q[3] ?? 8));
    this.s = new Float64Array(this.n);
    let acc = 0;
    for (let i = 0; i < this.n; i++) {
      this.s[i] = acc;
      const j = (i + 1) % this.n;
      acc += Math.hypot(this.x[j] - this.x[i], this.z[j] - this.z[i]);
    }
    this.length = acc;
  }

  static async load(url: string): Promise<Route> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`race route: HTTP ${res.status} at ${url}`);
    return new Route((await res.json()) as RouteFile);
  }

  get laps(): number {
    return this.file.laps || 3;
  }

  /** Wrap an arc length into 0..length. */
  wrap(s: number): number {
    const L = this.length;
    return ((s % L) + L) % L;
  }

  /** Signed shortest arc distance from a to b (-L/2..L/2). */
  delta(a: number, b: number): number {
    const L = this.length;
    let d = (b - a) % L;
    if (d > L / 2) d -= L;
    if (d < -L / 2) d += L;
    return d;
  }

  private segIndex(s: number): number {
    s = this.wrap(s);
    let lo = 0;
    let hi = this.n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.s[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Point on the loop at arc length s (with tangent, speed limit and width). */
  at(s: number, out: RouteSample): RouteSample {
    s = this.wrap(s);
    const i = this.segIndex(s);
    const j = (i + 1) % this.n;
    const segLen = (j === 0 ? this.length : this.s[j]) - this.s[i];
    const t = segLen > 1e-6 ? (s - this.s[i]) / segLen : 0;
    const dx = this.x[j] - this.x[i];
    const dz = this.z[j] - this.z[i];
    const L = Math.hypot(dx, dz) || 1;
    out.x = this.x[i] + dx * t;
    out.z = this.z[i] + dz * t;
    out.dx = dx / L;
    out.dz = dz / L;
    out.v = this.v[i] + (this.v[j] - this.v[i]) * t;
    out.w = Math.min(this.w[i], this.w[j]);
    return out;
  }

  /** Lowest speed limit over [s, s + ahead]. */
  minSpeed(s: number, ahead: number): number {
    let v = Infinity;
    const i0 = this.segIndex(s);
    const steps = Math.ceil(ahead / 25) + 1;
    for (let k = 0; k <= steps; k++) v = Math.min(v, this.v[(i0 + k) % this.n]);
    return v;
  }

  /**
   * Nearest point of the loop to (x, z). `hint` = last segment index (searches ±12 segments around
   * it), or -1 for a full search.
   */
  project(x: number, z: number, hint: number, out: Projection): Projection {
    const n = this.n;
    let best = Infinity;
    let bi = 0;
    let bt = 0;
    const span = hint < 0 ? n : 12;
    const start = hint < 0 ? 0 : hint - span;
    const end = hint < 0 ? n - 1 : hint + span;
    for (let k = start; k <= end; k++) {
      const i = ((k % n) + n) % n;
      const j = (i + 1) % n;
      const ax = this.x[i];
      const az = this.z[i];
      const dx = this.x[j] - ax;
      const dz = this.z[j] - az;
      const L2 = dx * dx + dz * dz;
      let t = L2 > 1e-9 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = ax + dx * t - x;
      const pz = az + dz * t - z;
      const d2 = px * px + pz * pz;
      if (d2 < best) {
        best = d2;
        bi = i;
        bt = t;
      }
    }
    // a far jump from the hint (respawn) -> search everywhere
    if (hint >= 0 && best > 60 * 60) return this.project(x, z, -1, out);
    const j = (bi + 1) % n;
    const dx = this.x[j] - this.x[bi];
    const dz = this.z[j] - this.z[bi];
    const L = Math.hypot(dx, dz) || 1;
    const segLen = (j === 0 ? this.length : this.s[j]) - this.s[bi];
    out.i = bi;
    out.s = this.wrap(this.s[bi] + segLen * bt);
    // right of the travel direction (dx, dz) is (-dz, dx)
    const rx = -dz / L;
    const rz = dx / L;
    const ox = x - (this.x[bi] + dx * bt);
    const oz = z - (this.z[bi] + dz * bt);
    out.lat = ox * rx + oz * rz;
    out.dist = Math.sqrt(best);
    return out;
  }
}
