// Steering pipeline (GAME_SPEC §2), as separate testable stages:
// 1 input (see inputs.ts) -> steerInput [-1,1]
// 2 assist: rate limit, speed-sensitive lock, counter-steer assist
// 3 Ackermann front angles
// 4 cockpit steering-wheel angle = road angle × ratio
// 5 self-aligning pull toward centre

const DEG = Math.PI / 180;

export interface SteeringParams {
  fullLockDeg: number; // road lock at 0 km/h (cars.json max_wheel_angle_deg)
  highSpeedLockDeg: number; // road lock at 180 km/h (tuning)
  steerSpeed: number; // full locks per second at standstill (tuning)
  countersteer: number; // 0..1 assist strength (tuning)
  ratio: number; // steering_ratio from cars.json
  wheelbase: number; // m
  track: number; // m front track
}

export class SteeringModel {
  /** Virtual wheel position, -1 (full left) .. 1 (full right). */
  pos = 0;

  roadAngle = 0; // rad (centre-equivalent front road wheel angle, + = right)
  steeringWheelAngle = 0; // rad, cockpit
  angleLeft = 0; // rad front-left (+ = right, so left is negative)
  angleRight = 0;

  constructor(public params: SteeringParams) {}

  /** Road-wheel lock limit at the current speed (speed-sensitive lock). */
  lockAt(vKmh: number): number {
    const p = this.params;
    const t = Math.min(1, vKmh / 180);
    // Smooth convex roll-off: full lock at 0 km/h, ~10° at 120 km/h, highSpeedLockDeg at 180 km/h.
    const k = 1 - (1 - t) * (1 - t);
    return (p.fullLockDeg + (p.highSpeedLockDeg - p.fullLockDeg) * k) * DEG;
  }

  /**
   * @param steerInput -1..1 (already dead-zoned/curved)
   * @param vKmh speed
   * @param rearSlip rear body slip angle, rad (sign: + = rear sliding right)
   * @param frontSat 0..1 front tyre saturation (1 = sliding)
   */
  update(dt: number, steerInput: number, vKmh: number, rearSlip: number, frontSat: number): void {
    const p = this.params;

    // Counter-steer assist: when the rear steps out (>4°), pull the target
    // toward the direction of travel.
    let target = steerInput;
    const slipDeg = Math.abs(rearSlip) / DEG;
    if (p.countersteer > 0 && slipDeg > 4) {
      const blend = p.countersteer * Math.min(1, (slipDeg - 4) / 8);
      // steer into the slide: rear sliding left (-) => steer left (-)
      const toward = Math.max(-1, Math.min(1, rearSlip / (12 * DEG)));
      if (Math.sign(toward) !== Math.sign(target) || Math.abs(toward) > Math.abs(target)) {
        target = target + (toward - target) * blend;
      }
    }

    // Rate limit: steerSpeed at standstill, falling to 40% at 160 km/h
    // (3.0 -> 1.2 at default steerSpeed = 3.0, and stays monotonic for any steerSpeed).
    // Returning toward centre is 1.5× faster, boosted further at speed by
    // self-aligning torque (fading when the front tyres saturate).
    const t = Math.min(1, vKmh / 160);
    const rate = p.steerSpeed * (1 - 0.6 * t);
    const returning = Math.abs(target) < Math.abs(this.pos) || (target !== 0 && Math.sign(target) !== Math.sign(this.pos));
    const sat = Math.max(0, Math.min(1, frontSat));
    const alignBoost = Math.min(1, vKmh / 30) * 0.4 * (1 - sat);
    const speed = rate * (returning ? 1.5 + alignBoost : 1.0);

    const delta = target - this.pos;
    const step = Math.max(-speed * dt, Math.min(speed * dt, delta));
    this.pos = Math.max(-1, Math.min(1, this.pos + step));

    // Road wheel angle with speed-sensitive lock.
    this.roadAngle = this.lockAt(vKmh) * this.pos;
    this.steeringWheelAngle = this.roadAngle * p.ratio;

    // Ackermann geometry (stage 3): inner wheel turns more.
    const L = p.wheelbase;
    const T = p.track;
    const d = this.roadAngle;
    if (Math.abs(d) < 1e-4) {
      this.angleLeft = 0;
      this.angleRight = 0;
    } else {
      const R = L / Math.tan(Math.abs(d));
      const outer = Math.atan(L / (R + T / 2));
      const inner = Math.atan(L / (R - T / 2));
      if (d > 0) {
        // steering right: right wheel is inner
        this.angleRight = inner;
        this.angleLeft = outer;
      } else {
        this.angleLeft = -inner;
        this.angleRight = -outer;
      }
    }
  }
}
