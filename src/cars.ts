// cars.json loader (AGENTS.md: source of truth for paths, nodes, sizes, engines).

export interface WheelDef {
  node: string;
  center: [number, number, number];
  caliper_node: string | null;
}

export interface SteeringWheelDef {
  node: string | null;
  pivot: [number, number, number];
  axis: [number, number, number];
  driver_side: string;
}

/** Mirror glass, measured by tools/bl_mirrors.py (car coordinates, m). */
export interface MirrorDef {
  id: string; // "L", "R" or "C" (interior)
  center: [number, number, number];
  normal: [number, number, number]; // points out of the glass, towards the viewer
  outline: [number, number, number][]; // convex, on the glass plane
}

export interface CarDef {
  id: string;
  file: string;
  triangles: number;
  size_m: { length: number; width_incl_mirrors: number; height_incl_antenna: number };
  wheelbase_m: number;
  track_front_m: number;
  track_rear_m: number;
  wheel_radius_m: number;
  wheels: Record<"FL" | "FR" | "RL" | "RR", WheelDef>;
  steering_wheel: SteeringWheelDef;
  driver_eye: [number, number, number];
  mirrors?: MirrorDef[];
  name: string;
  body: string;
  color: string;
  mass_kg: number;
  engine: string;
  power_kw: number;
  power_rpm: number;
  torque_nm: number;
  torque_rpm: number;
  redline_rpm: number;
  torque_curve_nm: [number, number][];
  gears: number[];
  reverse: number;
  final_drive: number;
  drive: string;
  tyres: string;
  steering_ratio: number;
  max_wheel_angle_deg: number;
  credit: { title: string; author: string; url: string; license: string };
  notes?: string;
}

export interface CarsFile {
  units: string;
  axes: string;
  note: string;
  cars: CarDef[];
}

export async function loadCarsFile(): Promise<CarsFile> {
  const url = `${import.meta.env.BASE_URL}assets/cars/cars.json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`cars.json: HTTP ${res.status} at ${url}`);
  const data = (await res.json()) as CarsFile;
  if (!Array.isArray(data.cars) || data.cars.length === 0) throw new Error("cars.json: no cars");
  return data;
}

export function assetUrl(file: string): string {
  // cars.json stores "assets/cars/x/x.glb"; public/ serves it under the base URL.
  return `${import.meta.env.BASE_URL}${file}`;
}
