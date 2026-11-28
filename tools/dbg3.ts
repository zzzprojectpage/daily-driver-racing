import RAPIER from "@dimforge/rapier3d-compat";
import { readFileSync } from "node:fs";
import { Vehicle, type StepControls } from "../src/vehicle/vehicle";
import type { CarsFile } from "../src/cars.ts";
const STEP = 1/240;
function makeWorld() {
  const real = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  real.timestep = STEP;
  const ground = real.createCollider(RAPIER.ColliderDesc.cuboid(200,1,200).setTranslation(0,-1,0).setFriction(1.1));
  let casts=0, hits=0, toiSum=0;
  const world = new Proxy(real, { get(t,p,r){ if(p==="castRay") return (ray:any,maxToi:number)=>{ casts++; const o=ray.origin,d=ray.dir; if(d.y>=0) return null; const toi=-o.y/d.y; if(toi>maxToi) return null; hits++; toiSum+=toi; return {collider:ground,timeOfImpact:toi}; }; const v=Reflect.get(t,p,r); return typeof v==="function"?v.bind(t):v; }}) as unknown as RAPIER.World;
  return { world, ground, stats:()=>({casts,hits,avg:hits?toiSum/hits:0}) };
}
const c = (over:Partial<StepControls>={}):StepControls => ({throttle:0,brake:0,steer:0,handbrake:false,brakeBias:.7,abs:true,grip:1,tcLevel:2,escLevel:2,dampScale:1,arbScale:1,stopScale:1,countersteer:.3,steerSpeed:3,highSpeedLockDeg:7,fullLockDeg:36,...over});
await RAPIER.init();
const file = JSON.parse(readFileSync("assets/cars/cars.json","utf8")) as CarsFile;
const car = file.cars.find(x=>x.id==="logan")!;
for (const mode of ["straight-coast","throttle-straight"]) {
  const w = makeWorld();
  const v = new Vehicle(RAPIER, w.world, car, w.ground);
  w.world.step();
  let t=0;
  while (t<10 && v.state().speedKmh < 20) { v.step(STEP, c({throttle:1})); t+=STEP; }
  console.log(`\n[${mode}] reached 20 km/h at ${t.toFixed(2)}s`);
  for (let i=0;i<240*5;i++){
    v.step(STEP, c(mode==="straight-coast"?{}:{throttle:1}));
    if (i%120===0){
      const s=w.stats();
      const fl=v.wheels.get("FL")!;
      console.log(` t=${(i/240).toFixed(1)} spd=${v.state().speedKmh.toFixed(1)} y=${v.pos.y.toFixed(3)} yaw=${v.body.angvel().y.toFixed(2)} casts=${s.casts} hits=${s.hits} avgToi=${s.avg.toFixed(3)} FL: w=${fl.omega.toFixed(1)} vf=${fl.vf.toFixed(2)} Fz=${fl.Fz.toFixed(0)} C=${fl.compression.toFixed(3)}`);
    }
  }
}
