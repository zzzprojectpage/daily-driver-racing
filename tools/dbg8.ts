// dbg8: hypothesis tests for the +17 kN ghost vertical force in "free flight".
// H1: stale user_torque accumulator (resetTorques never called in step()).
// H2: Rapier contacts between the body collider and the ground slab.
import RAPIER from "@dimforge/rapier3d-compat";
import { readFileSync } from "node:fs";
import { Vehicle, type StepControls } from "../src/vehicle/vehicle";
import type { CarsFile } from "../src/cars.ts";
const STEP = 1 / 240;
const MODE = process.argv[2] ?? "base"; // base | resetTorques
function makeWorld() {
  const real = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  real.timestep = STEP;
  const ground = real.createCollider(RAPIER.ColliderDesc.cuboid(200, 1, 200).setTranslation(0, -1, 0).setFriction(1.1));
  const world = new Proxy(real, {
    get(t, p, r) {
      if (p === "castRay")
        return (ray: any, maxToi: number) => {
          const o = ray.origin, d = ray.dir;
          if (d.y >= 0) return null;
          const toi = -o.y / d.y;
          if (toi > maxToi) return null;
          return { collider: ground, timeOfImpact: toi };
        };
      const v = Reflect.get(t, p, r);
      return typeof v === "function" ? v.bind(t) : v;
    },
  }) as unknown as RAPIER.World;
  return { world, ground, real };
}
const c = (over: Partial<StepControls> = {}): StepControls => ({ throttle: 0, brake: 0, steer: 0, handbrake: false, brakeBias: .7, abs: true, grip: 1, tcLevel: 2, escLevel: 2, dampScale: 1, arbScale: 1, stopScale: 1, countersteer: .3, steerSpeed: 3, highSpeedLockDeg: 7, fullLockDeg: 36, ...over });
await RAPIER.init();
const file = JSON.parse(readFileSync("assets/cars/cars.json", "utf8")) as CarsFile;
const car = file.cars.find((x) => x.id === "logan")!;
const w = makeWorld();
const v = new Vehicle(RAPIER, w.world, car, w.ground);
w.world.step();
console.log(`mode=${MODE} colliderBottomLocalY=${(0.85 - 0.46 - 0.4).toFixed(3)}`);
for (let i = 0; i < 240 * 1.2; i++) {
  const vy0 = v.body.linvel().y;
  const fzSum = ["FL", "FR", "RL", "RR"].reduce((s, k) => s + v.wheels.get(k)!.Fz, 0);
  v.step(STEP, c({ throttle: 1 }));
  if (MODE === "resetTorques") v.body.resetTorques(true);
  const vy1 = v.body.linvel().y;
  const ghost = ((vy1 - vy0) / STEP) * car.mass_kg + car.mass_kg * 9.81 - fzSum;
  // contact check (cheap, only sometimes)
  let contacts = "?";
  if (i % 60 === 0) {
    let n = 0;
    try {
      w.real.contactsWith(w.ground, (_c1: unknown, _c2: unknown, pair: { numContactManifolds(): number }) => { n += pair.numContactManifolds(); });
    } catch (e) { contacts = "ERR"; }
    contacts = String(n);
  }
  if (i % 24 === 0) {
    const av = v.body.angvel();
    console.log(
      `t=${(i / 240).toFixed(2)} y=${v.pos.y.toFixed(3)} vy0=${vy0.toFixed(2)} vy1=${vy1.toFixed(2)} ` +
      `Fzsum=${fzSum.toFixed(0)} ghost=${ghost.toFixed(0)} contacts=${contacts} ` +
      `av=[${av.x.toFixed(2)},${av.y.toFixed(2)},${av.z.toFixed(2)}]`
    );
  }
}
