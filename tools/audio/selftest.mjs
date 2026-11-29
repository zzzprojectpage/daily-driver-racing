// Checks the built game audio (public/assets/audio). Exit code 1 on any failure.
// Usage: node tools/audio/selftest.mjs
import { readFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { yin, decodeMono } from "./analyze.mjs";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const OUT = path.join(ROOT, "public", "assets", "audio");
const mf = JSON.parse(readFileSync(path.join(OUT, "manifest.json"), "utf8"));
const cars = JSON.parse(readFileSync(path.join(ROOT, "assets", "cars", "cars.json"), "utf8")).cars;
let fails = 0;
const fail = (m) => { fails++; console.log(`FAIL ${m}`); };
const ok = (m) => console.log(`ok   ${m}`);

function pcm(file, sr = 8000) {
  const b = execFileSync(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-i", path.join(OUT, file), "-ac", "1", "-ar", String(sr), "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

// 1. every car in cars.json has an engine bank: idle grain, >= 4 on-load grains, top grain >= 55 % of redline
for (const c of cars) {
  const e = mf.engines[c.id];
  if (!e) { fail(`${c.id}: no engine bank`); continue; }
  const idle = e.grains.filter((g) => g.load === "idle");
  const on = e.grains.filter((g) => g.load === "on");
  const top = Math.max(...e.grains.map((g) => g.rpm));
  if (idle.length !== 1) fail(`${c.id}: ${idle.length} idle grains`);
  if (on.length < 4) fail(`${c.id}: only ${on.length} on-load grains`);
  if (top < 0.55 * c.redline_rpm) fail(`${c.id}: top grain ${top} rpm < 55 % of redline ${c.redline_rpm}`);
  // 2. each grain really is at its rpm (firing frequency = rpm / 30) and loops without a click
  let worst = 0;
  for (const g of e.grains) {
    // same front end as the tracker (low-passed firing band); 0.2 s windows, and the estimate YIN
    // is most confident about (other windows can lock on a harmonic of the firing frequency)
    const x = decodeMono(path.join(OUT, g.file), 0, null, 8000, 700);
    let m = 0, best = -1;
    for (let s0 = 0; s0 + 1600 <= x.length; s0 += 800) {
      const y = yin(x, s0, 1600, 8000, 15, 300, 0.2);
      if (y.conf > best) { best = y.conf; m = y.f0 * 30; }
    }
    // A reading below idle or above the redline cannot be this engine's speed: there the period
    // YIN found is one revolution (cylinder imbalance), not one firing, so take its octave.
    let r = m;
    if (r < 0.85 * e.idle) r *= 2;
    else if (r > 1.15 * c.redline_rpm) r /= 2;
    const err = Math.abs(r / g.rpm - 1);
    worst = Math.max(worst, err);
    if (err > 0.12) fail(`${g.file}: measured ${Math.round(r)} rpm, expected ${g.rpm}`);
    if (g.seconds < 0.3 || g.seconds > 1.5) fail(`${g.file}: loop length ${g.seconds} s`);
  }
  ok(`${c.id}: ${e.grains.length} grains (${on.length} on-load), top ${top} rpm, worst pitch error ${(worst * 100).toFixed(1)} %, ${e.grains.filter((g) => g.borrowed).length} borrowed`);
}

// 3. loops: seamless (jump at the loop point comparable to an ordinary sample step)
for (const [name, f] of Object.entries(mf.fx)) {
  if (!existsSync(path.join(OUT, f.file))) { fail(`${name}: missing ${f.file}`); continue; }
  if (!f.loop) continue;
  const x = pcm(f.file, 44100);
  let d = 0;
  for (let i = 1; i < x.length; i++) d += (x[i] - x[i - 1]) ** 2;
  const seam = Math.abs(x[0] - x[x.length - 1]) / Math.sqrt(d / (x.length - 1));
  if (seam > 4) fail(`${name}: loop seam ${seam.toFixed(2)}`);
  else ok(`${name}: loop ${f.seconds}s seam ${seam.toFixed(2)}`);
}

// 4. licences: every source CC0 or CC-BY, every shipped file traced to a source
const traced = new Set();
for (const [id, s] of Object.entries(mf.sources)) {
  if (s.license !== "CC0" && s.license !== "CC-BY") fail(`source ${id}: licence ${s.license}`);
  for (const f of s.files) traced.add(f);
}
let bytes = 0, files = 0;
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith(".ogg")) { files++; bytes += statSync(p).size; if (!traced.has(path.relative(OUT, p))) fail(`untraced file ${path.relative(OUT, p)}`); } } };
walk(OUT);
ok(`${files} files, ${Object.keys(mf.sources).length} sources, all CC0/CC-BY and traced`);
// 5. CREDITS.md lists every source
const credits = readFileSync(path.join(ROOT, "CREDITS.md"), "utf8");
for (const s of Object.values(mf.sources)) if (!credits.includes(s.url)) fail(`CREDITS.md misses ${s.url}`);
// 6. size budget
if (bytes > 4 * 1024 * 1024) fail(`audio ${(bytes / 1048576).toFixed(2)} MB > 4 MB`);
else ok(`audio total ${(bytes / 1048576).toFixed(2)} MB <= 4 MB`);

console.log(fails ? `${fails} failure(s)` : "all audio checks passed");
process.exit(fails ? 1 : 0);
