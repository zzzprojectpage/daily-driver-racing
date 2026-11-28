// Copies the game-ready car and driver files from assets/ into public/assets/ so
// Vite serves them at /assets/... (AGENTS.md). The source GLBs are never edited.
import { cpSync, mkdirSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function syncDir(subDir, needed, label) {
  const src = path.join(root, "assets", subDir);
  const dst = path.join(root, "public", "assets", subDir);
  for (const rel of needed) {
    const from = path.join(src, rel);
    const to = path.join(dst, rel);
    if (!existsSync(from)) {
      console.error(`missing asset: ${from}`);
      process.exit(1);
    }
    mkdirSync(path.dirname(to), { recursive: true });
    if (existsSync(to)) {
      const fsStat = statSync(from);
      const toStat = statSync(to);
      if (toStat.size === fsStat.size && toStat.mtimeMs >= fsStat.mtimeMs) continue;
    }
    cpSync(from, to);
    console.log(`copied ${subDir}/${rel}`);
  }
  console.log(`${label} assets up to date in public/assets/${subDir}`);
}

syncDir(
  "cars",
  [
    "cars.json",
    "logan/logan.glb",
    "logan/logan_lod.glb",
    "megane/megane.glb",
    "megane/megane_lod.glb",
    "focus/focus.glb",
    "focus/focus_lod.glb",
    "mazda3/mazda3.glb",
    "mazda3/mazda3_lod.glb",
    "logan_police/logan_police.glb",
    "logan_police/logan_police_lod.glb",
    "logan_race/logan_race.glb",
    "logan_race/logan_race_lod.glb",
  ],
  "car",
);

syncDir(
  "drivers",
  [
    "drivers.json",
    "claude/claude.glb",
    "cj/cj.glb",
    "tommy_vercetti/tommy_vercetti.glb",
  ],
  "driver",
);

syncDir(
  "maps",
  [
    "maps.json",
    "nyc_i95/i95.glb",
    "nyc_i95/i95_collision.glb",
    "nyc_i95/i95_edges.json",
    "nyc_i95/i95_radar.json",
    "nyc_i95/nyc_i95_race_route.json",
    "bucharest/bucharest.glb",
    "bucharest/bucharest_collision.glb",
    "bucharest/bucharest_props.glb",
    "bucharest/bucharest_props.json",
    "bucharest/bucharest_radar.json",
    "bucharest/bucharest_race_route.json",
  ],
  "map",
);

// Draco decoder for compressed map meshes (three's DRACOLoader loads it from /draco/).
{
  const dracoSrc = path.join(root, "node_modules", "three", "examples", "jsm", "libs", "draco", "gltf");
  const dracoDst = path.join(root, "public", "draco");
  mkdirSync(dracoDst, { recursive: true });
  for (const f of ["draco_decoder.js", "draco_decoder.wasm", "draco_wasm_wrapper.js"]) {
    const from = path.join(dracoSrc, f);
    const to = path.join(dracoDst, f);
    // rewriting unchanged files under a running Vite server can make it stop serving them
    if (existsSync(to) && statSync(to).size === statSync(from).size) continue;
    cpSync(from, to);
  }
  console.log("draco decoder copied to public/draco");
}
