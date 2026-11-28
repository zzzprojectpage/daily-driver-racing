// Headless check for the vehicle model — the M2 acceptance numbers from docs/PROMPTS.md.
// Runs the real src/vehicle code against @dimforge/rapier3d-compat; only the
// suspension ray cast is stubbed (infinite flat ground at y = 0), so the body,
// forces and the fixed step are exactly what the game runs.
//
//   npx vite-node tools/vehicle-harness.ts [carId]
import RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { readFileSync } from "node:fs";
import { CG_HEIGHT, Vehicle, type StepControls } from "../src/vehicle/vehicle";
import type { CarDef, CarsFile } from "../src/cars.ts";

const STEP = 1 / 240;

interface World {
  world: RAPIER.World;
  ground: RAPIER.Collider;
}

/** A real Rapier world whose castRay answers with an infinite flat pad (a plain
 * cuboid collider would end at its edge and the suspension would lose ground). */
function makeWorld(): World {
  const real = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  real.timestep = STEP;
  const ground = real.createCollider(
    RAPIER.ColliderDesc.cuboid(200, 1, 200)
      .setTranslation(0, -1, 0)
      .setFriction(1.1)
      .setCollisionGroups((0x0001 << 16) | 0x0001),
  );
  const world = new Proxy(real, {
    get(target, prop, recv) {
      if (prop === "castRay") {
        return (ray: { origin: unknown; dir: unknown }, maxToi: number) => {
          const o = ray.origin as { x: number; y: number; z: number };
          const d = ray.dir as { x: number; y: number; z: number };
          if (d.y >= 0) return null;
          const toi = -o.y / d.y;
          if (toi < 0 || toi > maxToi) return null;
          return { collider: ground, timeOfImpact: toi };
        };
      }
      const v = Reflect.get(target, prop, recv);
      return typeof v === "function" ? v.bind(target) : v;
    },
  }) as unknown as RAPIER.World;
  return { world, ground };
}

function controls(over: Partial<StepControls> = {}): StepControls {
  return {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
    brakeBias: 0.7,
    abs: true,
    grip: 1,
    tcLevel: 2,
    escLevel: 2,
    dampScale: 1,
    arbScale: 1,
    stopScale: 1,
    countersteer: 0.3,
    steerSpeed: 3,
    highSpeedLockDeg: 7,
    fullLockDeg: 36,
    ...over,
  };
}

/** Seconds of full-throttle from rest to targetKmh (null if never). */
function timeTo(w: World, car: CarDef, targetKmh: number, capS = 60) {
  const v = new Vehicle(RAPIER, w.world, car, w.ground);
  w.world.step();
  const c = controls({ throttle: 1, fullLockDeg: car.max_wheel_angle_deg });
  let t = 0;
  let hit: number | null = null;
  let maxY = 0;
  let maxGear = 0;
  while (t < capS) {
    v.step(STEP, c);
    t += STEP;
    maxY = Math.max(maxY, v.pos.y);
    if (v.gear > maxGear) maxGear = v.gear;
    if (hit === null && v.state().speedKmh >= targetKmh) {
      hit = t;
      break;
    }
  }
  return { t: hit, end: v.state().speedKmh, maxY, maxGear };
}

/** Bring the car up to speed coasting-free, then hold a fixed steer input. */
function turnTest(w: World, car: CarDef, targetKmh: number, steer: number, seconds = 6) {
  const v = new Vehicle(RAPIER, w.world, car, w.ground);
  w.world.step();
  let t = 0;
  while (t < 90 && v.state().speedKmh < targetKmh) {
    v.step(STEP, controls({ throttle: 1, fullLockDeg: car.max_wheel_angle_deg }));
    t += STEP;
  }
  const reached = v.state().speedKmh >= targetKmh ? t : null;
  let maxYaw = 0;
  let maxSlipDeg = 0;
  let headingRad = 0;
  let maxRollDeg = 0;
  const euler = new THREE.Euler();
  for (let i = 0; i < seconds / STEP; i++) {
    v.step(STEP, controls({ steer, fullLockDeg: car.max_wheel_angle_deg }));
    const av = v.body.angvel();
    maxYaw = Math.max(maxYaw, Math.abs(av.y));
    headingRad += -av.y * STEP; // + = turned right
    maxSlipDeg = Math.max(maxSlipDeg, (Math.abs(v.state().rearSlip) * 180) / Math.PI);
    euler.setFromQuaternion(v.quat, "YXZ");
    maxRollDeg = Math.max(maxRollDeg, (Math.abs(euler.z) * 180) / Math.PI);
  }
  return {
    reached,
    maxYaw,
    headingDeg: (headingRad * 180) / Math.PI,
    endKmh: v.state().speedKmh,
    maxSlipDeg,
    maxRollDeg,
  };
}

/** Hold full throttle from rest and report how much the nose swings. */
function launchTest(w: World, car: CarDef, seconds = 5) {
  const v = new Vehicle(RAPIER, w.world, car, w.ground);
  w.world.step();
  const samples: number[] = [];
  let maxY = 0;
  let minY = Infinity;
  const c = controls({ throttle: 1, fullLockDeg: car.max_wheel_angle_deg });
  for (let i = 0; i < seconds / STEP; i++) {
    v.step(STEP, c);
    if (i % 4 === 0) samples.push(v.body.angvel().y);
    maxY = Math.max(maxY, v.pos.y);
    minY = Math.min(minY, v.pos.y);
  }
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const rough = samples.reduce((a, b) => a + Math.abs(b - mean), 0) / samples.length;
  return {
    speed: v.state().speedKmh,
    maxY,
    minY,
    yawMean: mean,
    yawRough: rough,
    yawPeak: Math.max(...samples.map(Math.abs)),
  };
}

/** Parked car: must sit still at CG_HEIGHT with zero pitch/roll/yaw drift. */
function parkTest(w: World, car: CarDef, seconds = 10) {
  const v = new Vehicle(RAPIER, w.world, car, w.ground);
  w.world.step();
  const y0 = v.pos.y;
  let maxYaw = 0;
  const euler = new THREE.Euler();
  for (let i = 0; i < seconds / STEP; i++) {
    v.step(STEP, controls({ fullLockDeg: car.max_wheel_angle_deg }));
    maxYaw = Math.max(maxYaw, Math.abs(v.body.angvel().y));
  }
  euler.setFromQuaternion(v.quat, "YXZ");
  return {
    y: v.pos.y,
    sink: y0 - v.pos.y,
    speed: v.state().speedKmh,
    maxYaw,
    pitchDeg: (euler.x * 180) / Math.PI,
    rollDeg: (euler.z * 180) / Math.PI,
  };
}

/** Accelerate to 80 km/h, then hold full brake for 6 s and verify clean stop at 0 km/h. */
function brakeTest(w: World, car: CarDef) {
  const v = new Vehicle(RAPIER, w.world, car, w.ground);
  w.world.step();
  let t = 0;
  while (t < 40 && v.state().speedKmh < 80) {
    v.step(STEP, controls({ throttle: 1, fullLockDeg: car.max_wheel_angle_deg }));
    t += STEP;
  }
  const startSpeed = v.state().speedKmh;
  let stopTime: number | null = null;
  let maxYaw = 0;
  for (let i = 0; i < 6 / STEP; i++) {
    v.step(STEP, controls({ brake: 1, fullLockDeg: car.max_wheel_angle_deg }));
    maxYaw = Math.max(maxYaw, Math.abs(v.body.angvel().y));
    if (stopTime === null && v.state().speedKmh < 0.2) stopTime = i * STEP;
  }
  return { startSpeed, stopTime, endKmh: v.state().speedKmh, maxYaw };
}

/** Toggle reverse and hold throttle for 6 s: verify backward travel capped ~30 km/h. */
function reverseTest(w: World, car: CarDef) {
  const v = new Vehicle(RAPIER, w.world, car, w.ground);
  w.world.step();
  v.toggleReverse();
  let maxKmh = 0;
  for (let i = 0; i < 6 / STEP; i++) {
    v.step(STEP, controls({ throttle: 1, fullLockDeg: car.max_wheel_angle_deg }));
    maxKmh = Math.max(maxKmh, v.state().speedKmh);
  }
  // Car faces -Z, so moving backward increases +Z.
  return { dz: v.pos.z, endKmh: v.state().speedKmh, maxKmh, gear: v.state().gear };
}

/** Steer full lock at standstill, then release and verify return to centre. */
function standstillSteerTest(w: World, car: CarDef) {
  const v = new Vehicle(RAPIER, w.world, car, w.ground);
  w.world.step();
  for (let i = 0; i < 1 / STEP; i++) {
    v.step(STEP, controls({ steer: 1, fullLockDeg: car.max_wheel_angle_deg }));
  }
  const peakDeg = (v.state().roadAngle * 180) / Math.PI;
  for (let i = 0; i < 1 / STEP; i++) {
    v.step(STEP, controls({ steer: 0, fullLockDeg: car.max_wheel_angle_deg }));
  }
  const endDeg = (v.state().roadAngle * 180) / Math.PI;
  return { peakDeg, endDeg };
}

async function main(): Promise<void> {
  await RAPIER.init();
  const file = JSON.parse(readFileSync("assets/cars/cars.json", "utf8")) as CarsFile;
  const wanted = process.argv[2];
  const cars = wanted ? file.cars.filter((c) => c.id === wanted) : file.cars;

  let failures = 0;
  for (const car of cars) {
    console.log(`\n=== ${car.id} — ${car.name} (${car.mass_kg} kg, ${car.power_kw} kW)`);
    const p = parkTest(makeWorld(), car);
    const parkFail = Math.abs(p.sink) > 0.015 || p.speed > 0.05 || p.maxYaw > 0.05 || Math.abs(p.pitchDeg) > 1.5;
    if (parkFail) failures++;
    console.log(
      `  parked 10 s: y=${p.y.toFixed(4)} (CG=${CG_HEIGHT}), sink ${p.sink.toFixed(4)} m, ` +
        `pitch ${p.pitchDeg.toFixed(2)}°, roll ${p.rollDeg.toFixed(2)}°, drift ${p.speed.toFixed(3)} km/h, ` +
        `yaw peak ${p.maxYaw.toFixed(3)} rad/s${parkFail ? " — FAIL" : ""}`,
    );

    const l = launchTest(makeWorld(), car);
    const launchFail = l.maxY > 0.62 || l.yawPeak > 0.2;
    if (launchFail) failures++;
    console.log(
      `  launch 5 s: ${l.speed.toFixed(0)} km/h, yaw mean ${l.yawMean.toFixed(3)}, rough ${l.yawRough.toFixed(3)}, ` +
        `peak ${l.yawPeak.toFixed(3)} rad/s, y=[${l.minY.toFixed(2)}..${l.maxY.toFixed(2)}] m${launchFail ? " — FAIL" : ""}`,
    );

    const a = timeTo(makeWorld(), car, 100);
    const accelFail = a.t === null || a.maxY > 0.62;
    if (accelFail) failures++;
    console.log(
      `  0-100 km/h: ${a.t === null ? `not reached (${a.end.toFixed(0)} km/h in 60 s)` : `${a.t.toFixed(2)} s`} ` +
        `(max gear ${a.maxGear}, max y ${a.maxY.toFixed(2)} m)${accelFail ? " — FAIL" : ""}`,
    );

    const t20 = turnTest(makeWorld(), car, 20, 1);
    const t20Fail = t20.maxYaw > 2.5 || t20.maxSlipDeg > 25;
    if (t20Fail) failures++;
    console.log(
      `  full lock @20 km/h (coast): yaw peak ${t20.maxYaw.toFixed(2)} rad/s, ` +
        `heading +${t20.headingDeg.toFixed(0)}°/6 s, slip ${t20.maxSlipDeg.toFixed(1)}°, ` +
        `roll ${t20.maxRollDeg.toFixed(1)}°, ends ${t20.endKmh.toFixed(1)} km/h${t20Fail ? " — FAIL" : ""}`,
    );

    const t120 = turnTest(makeWorld(), car, 120, 1);
    const t120Fail = t120.reached === null || t120.maxYaw > 1.5 || t120.maxSlipDeg > 25;
    if (t120Fail) failures++;
    if (t120.reached === null) {
      console.log(`  full lock @120 km/h: could not reach 120 (${t120.endKmh.toFixed(0)} km/h) — FAIL`);
    } else {
      console.log(
        `  full lock @120 km/h (coast): yaw peak ${t120.maxYaw.toFixed(2)} rad/s, ` +
          `heading +${t120.headingDeg.toFixed(0)}°/6 s, slip ${t120.maxSlipDeg.toFixed(1)}°, ` +
          `roll ${t120.maxRollDeg.toFixed(1)}°, ends ${t120.endKmh.toFixed(1)} km/h${t120Fail ? " — FAIL" : ""}`,
      );
    }

    const b = brakeTest(makeWorld(), car);
    const brakeFail = b.stopTime === null || b.endKmh > 0.05 || b.maxYaw > 0.2;
    if (brakeFail) failures++;
    console.log(
      `  brake 80->0: ${b.stopTime === null ? "did not stop" : `${b.stopTime.toFixed(2)} s`}, ` +
        `end ${b.endKmh.toFixed(3)} km/h, yaw peak ${b.maxYaw.toFixed(3)} rad/s${brakeFail ? " — FAIL" : ""}`,
    );

    const r = reverseTest(makeWorld(), car);
    const revFail = r.dz < 15 || r.maxKmh > 33 || r.endKmh < 20;
    if (revFail) failures++;
    console.log(
      `  reverse 6 s: gear=${r.gear}, dZ=+${r.dz.toFixed(1)} m (backward), ` +
        `max ${r.maxKmh.toFixed(1)} km/h, end ${r.endKmh.toFixed(1)} km/h${revFail ? " — FAIL" : ""}`,
    );

    const st = standstillSteerTest(makeWorld(), car);
    const steerFail = Math.abs(st.peakDeg) < 25 || Math.abs(st.endDeg) > 0.1;
    if (steerFail) failures++;
    console.log(
      `  standstill steer: peak ${st.peakDeg.toFixed(1)}° -> released ${st.endDeg.toFixed(2)}°${steerFail ? " — FAIL" : ""}`,
    );
  }

  if (failures > 0) {
    console.error(`\nFAILED: ${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nALL CHECKS PASSED.");
}

void main();
