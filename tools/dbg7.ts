// Phase-1 instrumentation: wrap the rigid body, log EVERY per-substep interaction
// (forces, direct velocity writes, contacts) to find the vertical momentum source.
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
const w = makeWorld();
const v = new Vehicle(RAPIER, w.world, car, w.ground);
w.world.step();

// ---- wrap the body to record every momentum write per step ----
const body: any = v.body;
let rec = { suspY: 0, tyreY: 0, otherY: 0, setLin: 0 as number | null, setLinY: 0 as number | null, suspTorqueNote: "", n: 0 };
function resetRec() { rec = { suspY: 0, tyreY: 0, otherY: 0, setLin: null, setLinY: null, suspTorqueNote: "", n: 0 }; }
const rawAFP = body.addForceAtPoint.bind(body);
body.addForceAtPoint = (f: any, p: any, wake: boolean) => {
  // suspension goes in as (…, +Fz, …) with the tyre in-plane part y=0 in car space,
  // so classify by magnitude pattern instead: log the raw y and let totals do the work.
  rec.n++;
  const fy = f.y;
  if (Math.abs(f.x) < 1e-9 && Math.abs(f.z) < 1e-9) rec.suspY += fy; // pure-vertical add = suspension
  else rec.tyreY += fy; // tyre + suspension combined application
  rawAFP(f, p, wake);
};
const rawAF = body.addForce.bind(body);
body.addForce = (f: any, wake: boolean) => { rec.otherY += f.y; rawAF(f, wake); };
const rawSL = body.setLinvel.bind(body);
body.setLinvel = (vl: any, wake: boolean) => { rec.setLin = vl.y; rawSL(vl, wake); };

for (let i = 0; i < 240 * 1.2; i++) {
  resetRec();
  const vy0 = body.linvel().y;
  const y0 = v.pos.y;
  v.step(STEP, c({ throttle: 1 }));
  const vy1 = body.linvel().y;
  const netFy = ((vy1 - vy0) / STEP) * car.mass_kg;
  // expected: netFy == suspY+tyreY+otherY - m*g  (no contacts, no impulses)
  const sumF = rec.suspY + rec.tyreY + rec.otherY;
  const ghost = netFy - (sumF - car.mass_kg * 9.81);
  if (i % 12 === 0 || Math.abs(ghost) > 5000) {
    console.log(
      `t=${(i / 240).toFixed(3)} y=${v.pos.y.toFixed(3)} vy0=${vy0.toFixed(2)} vy1=${vy1.toFixed(2)} ` +
      `netFy=${netFy.toFixed(0)} suspY=${rec.suspY.toFixed(0)} tyreY=${rec.tyreY.toFixed(0)} ` +
      `otherY=${rec.otherY.toFixed(0)} grav=-10300 GHOST=${ghost.toFixed(0)} setLinY=${rec.setLin === null ? "-" : rec.setLin.toFixed(2)}`
    );
  }
}
