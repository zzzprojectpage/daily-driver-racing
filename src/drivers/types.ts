// Driver definitions, interior targets, runtime input types, and drivers.json loader.

export type Vec3 = [number, number, number];

export interface DriverBoneMap {
  hips: string | null;
  pelvis?: string | null;
  spine: string | null;
  spine1?: string | null;
  spine2?: string | null;
  chest?: string | null;
  neck: string | null;
  head: string | null;
  leftShoulder?: string | null;
  leftUpperArm: string | null;
  leftForearm: string | null;
  leftHand: string | null;
  rightShoulder?: string | null;
  rightUpperArm: string | null;
  rightForearm: string | null;
  rightHand: string | null;
  leftThigh: string | null;
  leftCalf: string | null;
  leftFoot: string | null;
  leftToe?: string | null;
  rightThigh: string | null;
  rightCalf: string | null;
  rightFoot: string | null;
  rightToe?: string | null;
  leftFingers?: string[];
  rightFingers?: string[];
  [key: string]: string | string[] | null | undefined;
}

export interface DriverBoneAxes {
  leftHandForward?: Vec3;
  leftHandPalm?: Vec3;
  rightHandForward?: Vec3;
  rightHandPalm?: Vec3;
  [key: string]: unknown;
}

export interface DriverDef {
  id: string;
  name: string;
  file: string;
  source_file?: string;
  height_m: number;
  eye_height_m: number;
  hips_height_m: number;
  shoulder_height_m?: number;
  head_meshes: string[];
  arm_lengths_m?: { upper: number; forearm: number };
  leg_lengths_m?: { thigh: number; calf: number };
  bone_axes?: DriverBoneAxes;
  bones: DriverBoneMap;
}

export interface CarInteriorTargets {
  steering_wheel_radius_m: number;
  /** Rim plane offset along steering_wheel.axis relative to cars.json pivot (metres). */
  steering_wheel_axis_offset_m?: number;
  /** Natural backrest recline angle in degrees for this car's seat (default 17). */
  backrest_recline_deg?: number;
  /** Uniform seated driver scale for cabin headroom/seat fit (default 0.92). */
  driver_scale?: number;
  /** Seated cockpit eye position in car space aligned with this seat_hips (metres). */
  driver_eye?: Vec3;
  shifter_knob: Vec3;
  seat_hips: Vec3;
  pedal_left: Vec3;
  pedal_right: Vec3;
}

export interface DriversFile {
  units?: string;
  axes?: string;
  note?: string;
  drivers: DriverDef[];
  cars: Record<string, CarInteriorTargets>;
}

export interface DriverUpdateInput {
  /** Steering wheel rotation in radians (+ = turning right, matches VehicleState.steeringWheelAngle). */
  steeringWheelAngle: number;
  /** True while the visual gear-shift hand animation is active. */
  shifting: boolean;
  /** Normalized progress 0..1 through the current shift animation. */
  shiftProgress: number;
  /** Gear shifted from ("N" | "R" | "1".."5"). */
  fromGear: string;
  /** Gear shifted into ("N" | "R" | "1".."5"). */
  toGear: string;
  /** Current active gear string. */
  gear: string;
  /** Throttle input 0..1. */
  throttle: number;
  /** Brake input 0..1. */
  brake: number;
  /** Lateral acceleration in g (positive/negative per VehicleState.gLat). */
  gLat: number;
  /** Chassis yaw rate in rad/s (positive = turning left, matches VehicleState.yawRate). */
  yawRate: number;
  /** Seat forward offset in metres (+ moves driver forward along -Z). */
  seatForward: number;
  /** Seat height offset in metres (+ moves driver upward along +Y). */
  seatHeight: number;
  /** Base hand grip angle from 12 o'clock in degrees (default 90 => 9 & 3 o'clock). */
  handGripAngleDeg: number;
}

export const DEFAULT_DRIVER_INPUT: Readonly<DriverUpdateInput> = {
  steeringWheelAngle: 0,
  shifting: false,
  shiftProgress: 0,
  fromGear: "N",
  toGear: "N",
  gear: "N",
  throttle: 0,
  brake: 0,
  gLat: 0,
  yawRate: 0,
  seatForward: 0,
  seatHeight: 0,
  handGripAngleDeg: 90,
};

export async function loadDriversFile(): Promise<DriversFile> {
  const url = `${import.meta.env.BASE_URL}assets/drivers/drivers.json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`drivers.json: HTTP ${res.status} at ${url}`);
  const data = (await res.json()) as DriversFile;
  if (!Array.isArray(data.drivers)) throw new Error("drivers.json: missing drivers array");
  if (!data.cars || typeof data.cars !== "object") data.cars = {};
  return data;
}

export function driverAssetUrl(file: string): string {
  return `${import.meta.env.BASE_URL}${file}`;
}
