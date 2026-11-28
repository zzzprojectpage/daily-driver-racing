// dbg9: park + launch vertical bounce trace at 20 Hz (find the oscillation)
import RAPIER from "@dimforge/rapier3d-compat";
import { readFileSync } from "node:fs";
import { Vehicle, type StepControls } from "../src/vehicle/vehicle";
import type { CarsFile } from "../src/cars.ts";
const STEP = 1 / 240;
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
const throttle = process.argv[2] === "throttle";
const w = makeWorld();
const v = new Vehicle(RAPIER, w.world, car, w.ground);
w.world.step();
console.log("spawn y", v.pos.y.toFixed(3));
for (let i = 0; i < 240 * (throttle ? 8 : 5); i++) {
  v.step(STEP, c({ throttle: throttle ? 1 : 0 }));
  if (i % 12 === 0) {
    const wl = ["FL", "FR", "RL", "RR"].map((k) => v.wheels.get(k)!);
    const av = v.body.angvel();
    const e = { p: Math.atan2(2 * (v.quat.w * v.quat.x - v.quat.y * v.quat.z), 1 - 2 * (v.quat.x ** 2 + v.quat.y ** 2)) };
    console.log(
      `t=${(i / 240).toFixed(2)} y=${v.pos.y.toFixed(3)} vy=${v.body.linvel().y.toFixed(2)} ` +
      `Fz=[${wl.map((x) => x.Fz.toFixed(0)).join(",")}] sum=${wl.reduce((s, x) => s + x.Fz, 0).toFixed(0)} ` +
      `C=[${wl.map((x) => x.compression.toFixed(2)).join(",")}] pitch=${(e.p * 57.3).toFixed(1)} ` +
      `av=[${av.x.toFixed(2)},${av.y.toFixed(2)},${av.z.toFixed(2)}] spd=${v.state().speedKmh.toFixed(1)}`
    );
  }
}
