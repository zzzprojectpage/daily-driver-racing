// public/assets/audio/manifest.json (written by tools/audio/build.mjs)
export interface GrainDef {
  file: string;
  rpm: number;
  load: "idle" | "on" | "off";
  src: number;
  borrowed: boolean;
  seconds: number;
}

export interface EngineBankDef {
  engine: string;
  idle: number;
  redline: number;
  diesel: boolean;
  grains: GrainDef[];
}

export interface FxDef {
  file: string;
  loop: boolean;
  src: number;
  seconds: number;
}

export interface AudioManifest {
  engines: Record<string, EngineBankDef>;
  fx: Record<string, FxDef>;
  sources: Record<string, { title: string; author: string; license: string; url: string; files: string[] }>;
}
