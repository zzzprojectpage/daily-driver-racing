// What the drive mode needs from any world it drives in (the test pad or a map).
import type * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";

/** Where the car starts: ground point in metres, heading in degrees (0 = facing -Z, positive = turning left). */
export interface Spawn {
  x: number;
  y: number;
  z: number;
  yawDeg: number;
}

/** What the car body hit (see src/crash/crash.ts for the rules). */
export type HitKind = "tree" | "lamp" | "signal" | "building" | "barrier";

export interface DriveWorld {
  readonly scene: THREE.Scene;
  readonly world: RAPIER.World;
  /** The one collider the suspension rays may hit (membership 0x0001). */
  readonly groundCollider: RAPIER.Collider;
  readonly spawn: Spawn;
  /** All start points of the map (T in drive mode jumps to the next one). */
  readonly spawns: Spawn[];
  /** Below this height the car is put back at the spawn. */
  readonly killY: number;
  /** Camera far plane for this world, metres. */
  readonly viewFar: number;
  /** Renderer tone-mapping exposure while driving here. */
  readonly exposure: number;
  /** Called every frame with the car position (shadow volume follows the car). */
  update(carPos: THREE.Vector3): void;
  /**
   * Say what a wall-group collider is; props hit hard enough fall over (dir = car travel
   * direction, impact in km/h). Worlds without props may leave this out ("building").
   */
  /** Vector radar data (roads, buildings, water, parks) when the map has it. */
  readonly radar?: import("../hud/minimap").RadarData | null;
  /** For the minimap: area to picture from above and objects to hide while doing it. */
  readonly minimapSource?: { bounds: THREE.Box3; hide: THREE.Object3D[] };
  classifyHit?(collider: RAPIER.Collider, point: THREE.Vector3, dir: THREE.Vector3, impactKmh: number): HitKind;
}

export interface MapDef {
  id: string;
  name: string;
  /** "testpad" = the built-in flat pad; "glb" = visual + collision GLB files. */
  kind: "testpad" | "glb";
  /** Short line for the menu, e.g. "New York · I-95 interchange". */
  place?: string;
  visual?: string;
  collision?: string;
  /** Optional JSON of invisible walls along drops to nothing (tools/maps/edge_walls.py). */
  edges?: string;
  /** Optional instanced props: prototype GLB + instance JSON (tools/maps/bl_build_osm.py). */
  propsModel?: string;
  props?: string;
  /** Optional vector data for the radar (<map>_radar.json). */
  radar?: string;
  spawns?: Spawn[];
  killY?: number;
  viewFar?: number;
  fog?: [number, number];
  /** Lighting: tone-mapping exposure, sun, sky (hemisphere) and sky-reflection strength. */
  light?: { exposure?: number; sun?: number; hemi?: number; env?: number };
}

export interface MapsFile {
  maps: MapDef[];
}

export async function loadMapsFile(base: string): Promise<MapsFile> {
  const res = await fetch(`${base}assets/maps/maps.json`);
  if (!res.ok) throw new Error(`maps.json: HTTP ${res.status}`);
  return (await res.json()) as MapsFile;
}
