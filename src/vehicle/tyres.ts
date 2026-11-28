// Simplified Pacejka tyres (GAME_SPEC §3):
// F = D·sin(C·atan(B·x − E·(B·x − atan(B·x)))) for lateral (slip angle) and
// longitudinal (slip ratio), combined with a friction ellipse, relaxation
// length per axis, and mild load sensitivity.

export function pacejka(x: number, B: number, C: number, D: number, E: number): number {
  const Bx = B * x;
  return D * Math.sin(C * Math.atan(Bx - E * (Bx - Math.atan(Bx))));
}

export interface TyreInput {
  slipAngle: number; // rad, lateral velocity angle in wheel frame
  slipRatio: number; // -1..1
  Fz: number; // N vertical load
  speed: number; // m/s longitudinal speed (magnitude)
  dt: number; // s
}

export interface TyreForces {
  fx: number; // N, along wheel rolling direction (drive +)
  fy: number; // N, along wheel right (right turn reaction -, restoring)
  peak: number; // current friction peak (for counter-steer assist saturation)
}

export const TYRE_C0 = 1.55; // Pacejka shape factor

/** One corner tyre with relaxation state. */
export class Tyre {
  /** Relaxation lengths (m): σ/|v| = time constant. */
  private sigmaLat = 0.6;
  private sigmaLong = 0.35;

  private fxState = 0;
  private fyState = 0;

  reset(): void {
    this.fxState = 0;
    this.fyState = 0;
  }

  /**
   * @param mu base friction coefficient for this corner
   * @param grip tuning multiplier (tyre.grip)
   * @param loadRef static load used for load sensitivity
   */
  compute(inp: TyreInput, mu: number, grip: number, loadRef: number, out: TyreForces): void {
    if (inp.Fz <= 0) {
      this.fxState = 0;
      this.fyState = 0;
      out.fx = 0;
      out.fy = 0;
      out.peak = 0;
      return;
    }

    // Mild load sensitivity: peak mu falls slightly with load above the reference.
    const loadRatio = inp.Fz / Math.max(1, loadRef);
    const muEff = Math.max(0.4, mu * grip * (1 - 0.12 * (loadRatio - 1)));
    const peak = muEff * inp.Fz;

    // Speed-scaled stiffness: gentler at walking pace for low-speed stability,
    // full Pacejka stiffness above 1.5 m/s, continuous across the transition.
    const spd = Math.min(1, inp.speed / 1.5);
    const bLat = 1.0 + 10.0 * spd;
    const bLong = 1.5 + 7.5 * spd;

    let fyTarget = -peak * pacejka(inp.slipAngle, bLat, TYRE_C0, 1, 1.0);
    let fxTarget = peak * pacejka(inp.slipRatio, bLong, TYRE_C0, 1, 1.05);

    // Friction ellipse: scale the pair into the combined limit.
    if (peak > 1e-6) {
      const nx = fxTarget / peak;
      const ny = fyTarget / peak;
      const e = nx * nx + ny * ny;
      if (e > 1) {
        const k = 1 / Math.sqrt(e);
        fxTarget *= k;
        fyTarget *= k;
      }
    }

    // Relaxation (first-order lag) with short crawl time constant below 0.7 m/s
    // and speed-dependent σ/|v| relaxation above 0.7 m/s.
    const isCreep = inp.speed < 0.7;
    const v = Math.max(1.5, inp.speed);
    const tauLat = isCreep ? 0.02 : Math.min(0.1, this.sigmaLat / v);
    const tauLong = isCreep ? 0.015 : Math.min(0.08, this.sigmaLong / v);
    const aLat = Math.min(1, inp.dt / tauLat);
    const aLong = Math.min(1, inp.dt / tauLong);

    this.fyState += (fyTarget - this.fyState) * aLat;
    this.fxState += (fxTarget - this.fxState) * aLong;

    out.fx = this.fxState;
    out.fy = this.fyState;
    out.peak = peak;
  }
}
