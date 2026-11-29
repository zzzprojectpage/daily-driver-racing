// Build the game's audio from the Freesound source cache (assets/downloads/audio/, see fetch.mjs).
//  - Engines: per-car rpm banks (tools/audio/engines.json) cut by grains.mjs from recordings of each
//    car's own engine (or the closest engine family), pitch-flattened to exact rpm, seamless.
//  - Effects: loops (tyres, road wind, sirens) cut at a period found by cross-correlation, and
//    one-shots (shifts, crashes, starts, race and UI cues) trimmed and normalised.
// Writes public/assets/audio/{engines,fx}/*.ogg, public/assets/audio/manifest.json and
// public/assets/audio/CREDITS.audio.md. Re-runnable: everything shipped is reproducible.
// Usage: node tools/audio/build.mjs [--only engines|fx] [--car <id>]
import { readFileSync, writeFileSync, mkdirSync, rmSync, statSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { fineTrack, findPasses, flattenLoop, seamScore, rmsOf, decodeOut, OUT_SR } from "./grains.mjs";
import { yin } from "./analyze.mjs";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const SRC = path.join(ROOT, "assets", "downloads", "audio");
const OUT = path.join(ROOT, "public", "assets", "audio");
const sources = JSON.parse(readFileSync(path.join(ROOT, "tools", "audio", "manifest.json"), "utf8")).entries;
const engines = JSON.parse(readFileSync(path.join(ROOT, "tools", "audio", "engines.json"), "utf8")).cars;
const byId = new Map(sources.map((e) => [e.id, e]));
const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;
const onlyCar = args.includes("--car") ? args[args.indexOf("--car") + 1] : null;

const srcFile = (id) => path.join(SRC, `${id}.mp3`);
const used = new Map(); // source id -> Set(output names)
function credit(id, name) {
  if (!used.has(id)) used.set(id, new Set());
  used.get(id).add(name);
}

function encode(pcm, outFile, { filters = null, channels = 1, q = 5 } = {}) {
  mkdirSync(path.dirname(outFile), { recursive: true });
  const a = ["-hide_banner", "-loglevel", "error", "-y", "-f", "f32le", "-ar", String(OUT_SR), "-ac", "1", "-i", "-"];
  if (filters) a.push("-af", filters);
  a.push("-ac", String(channels), "-c:a", "libvorbis", "-q:a", String(q), outFile);
  execFileSync(ffmpegPath, a, { input: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength) });
}

function gainTo(pcm, dbfsRms) {
  const g = 10 ** (dbfsRms / 20) / (rmsOf(pcm) + 1e-9);
  let peak = 0;
  for (const v of pcm) peak = Math.max(peak, Math.abs(v * g));
  const lim = peak > 0.95 ? 0.95 / peak : 1;
  for (let i = 0; i < pcm.length; i++) pcm[i] *= g * lim;
  return pcm;
}

function peakTo(pcm, dbfsPeak) {
  let peak = 0;
  for (const v of pcm) peak = Math.max(peak, Math.abs(v));
  const g = 10 ** (dbfsPeak / 20) / (peak + 1e-9);
  for (let i = 0; i < pcm.length; i++) pcm[i] *= g;
  return pcm;
}

/** Apply an ffmpeg filter chain to mono PCM (used so loops are filtered *before* the seam is made). */
function filterPcm(pcm, filters) {
  if (!filters) return pcm;
  const buf = execFileSync(
    ffmpegPath,
    ["-hide_banner", "-loglevel", "error", "-f", "f32le", "-ar", String(OUT_SR), "-ac", "1", "-i", "-", "-af", filters, "-f", "f32le", "-"],
    { input: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), maxBuffer: 2 ** 31 },
  );
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

/** Measured firing rpm of a finished grain (independent YIN on 0.3 s at 8 kHz). */
function measureRpm(pcm) {
  const step = OUT_SR / 8000;
  const n = Math.min(Math.floor(pcm.length / step), 2400);
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = pcm[Math.floor(i * step)];
  return yin(d, 0, n, 8000, 15, 300, 0.2).f0 * 30;
}

// ---------------------------------------------------------------- engines
const trackCache = new Map();
function trackOf(id, hint) {
  const key = `${id}@${hint}`;
  if (!trackCache.has(key)) trackCache.set(key, fineTrack(srcFile(id), { hintRpm: hint }));
  return trackCache.get(key);
}
const pcmCache = new Map();
function pcmOf(id) {
  if (!pcmCache.has(id)) pcmCache.set(id, decodeOut(srcFile(id)));
  return pcmCache.get(id);
}

function bestGrain(car, spec, R, load) {
  const tryList = [...spec.sources.map((s) => ({ ...s, borrowed: false })), ...spec.borrow.map((s) => ({ ...s, borrowed: true }))];
  let best = null;
  for (const [rank, s] of tryList.entries()) {
    const pref = s.borrowed ? 0.5 : 1 - 0.2 * Math.min(rank, 3); // listed order = preferred perspective
    if (best && !best.borrowed && s.borrowed) break; // own engine family wins over borrowed
    const tr = trackOf(s.id, s.hint);
    const passes = findPasses(tr, R, load).filter((p) => Math.abs(p.slope) < 20000).slice(0, 6);
    for (const p of passes) {
      const g = flattenLoop(pcmOf(s.id), tr, p, R);
      if (!g || g.seconds < 0.35) continue;
      const m = measureRpm(g.pcm);
      const pitchErr = Math.abs(m / R - 1);
      const seam = seamScore(g.pcm);
      if (pitchErr > 0.1 || seam > 3) continue;
      const score = pref * p.score * Math.min(1, g.seconds / 0.8) * (1 - pitchErr) / (1 + seam * 0.2);
      if (!best || (best.borrowed && !s.borrowed) || score > best.score) {
        best = { ...g, score, src: s.id, borrowed: s.borrowed, at: +p.center.toFixed(2), measured: Math.round(m), pitchErr, seam };
      }
    }
  }
  return best;
}

function buildEngines() {
  const out = {};
  for (const [car, spec] of Object.entries(engines)) {
    if (onlyCar && car !== onlyCar) continue;
    const dir = path.join(OUT, "engines", car);
    rmSync(dir, { recursive: true, force: true });
    const grains = [];
    const want = [{ R: spec.rpms[0], load: "idle" }];
    for (const R of spec.rpms.slice(1)) for (const load of ["on", "off"]) want.push({ R, load });
    for (const { R, load } of want) {
      const g = bestGrain(car, spec, R, load);
      if (!g) {
        console.log(`  ${car} ${load} ${R}: no verified grain`);
        continue;
      }
      // shape the engine's character, then make the seam again on the filtered signal
      let pcm = filterPcm(g.pcm, spec.eq);
      pcm = gainTo(pcm, -18);
      // short equal-power blend across the loop point after filtering (filter tails)
      const X = Math.min(Math.round(0.004 * OUT_SR), pcm.length >> 3);
      for (let k = 0; k < X; k++) {
        const t = k / X;
        const a = pcm[k], b = pcm[pcm.length - X + k];
        pcm[k] = a * Math.sin((t * Math.PI) / 2) + b * Math.cos((t * Math.PI) / 2);
      }
      const rel = `engines/${car}/${load}_${R}.ogg`;
      encode(pcm.slice(0, pcm.length - X), path.join(OUT, rel));
      credit(g.src, rel);
      grains.push({ file: rel, rpm: R, load, src: g.src, borrowed: g.borrowed, seconds: +((pcm.length - X) / OUT_SR).toFixed(3), cycles: g.cycles, measuredRpm: g.measured, seam: +g.seam.toFixed(2), at: g.at });
      console.log(`  ${car} ${load.padEnd(4)} ${String(R).padStart(4)}: src ${g.src}${g.borrowed ? " (borrowed)" : ""} @${g.at}s ${g.seconds.toFixed(2)}s ${g.cycles} cyc, measured ${g.measured} rpm, seam ${g.seam.toFixed(2)}`);
    }
    out[car] = { engine: spec.engine, idle: spec.idle, redline: spec.redline, diesel: !!spec.diesel, grains };
  }
  return out;
}

// ---------------------------------------------------------------- effects
// loop: cut [from, from + period) where period maximises the cross-correlation between the start
// and the material one period later (minS..maxS), then blend `xfade` s across the seam.
const FX = [
  { name: "tyre_squeal", id: 850041, from: 9, to: 16, loop: { minS: 1.5, maxS: 4 }, filters: "highpass=f=250,lowpass=f=9000", rms: -18 },
  { name: "road", id: 795866, from: 70, to: 82, loop: { minS: 3, maxS: 7 }, filters: "highpass=f=60,lowpass=f=5000", rms: -20 },
  { name: "siren_wail", id: 882915, from: 1.2, to: 11, loop: { minS: 2, maxS: 6 }, filters: "highpass=f=250", rms: -16 },
  { name: "siren_yelp", id: 882916, from: 1.2, to: 6.2, loop: { minS: 0.2, maxS: 1.2 }, filters: "highpass=f=250", rms: -16 },
  { name: "siren_hilo", id: 882917, from: 1.2, to: 8.2, loop: { minS: 0.8, maxS: 3 }, filters: "highpass=f=250", rms: -16 },
  { name: "crash_light", id: 332058, filters: "highpass=f=60", peak: -3 },
  { name: "crash_med", id: 332056, filters: "highpass=f=50", peak: -2 },
  { name: "crash_heavy", id: 592388, filters: "highpass=f=40", peak: -1 },
  { name: "prop_fall", id: 515313, maxDur: 5, filters: "highpass=f=50", peak: -3 },
  { name: "start_renault", id: 380716, maxDur: 4, filters: "highpass=f=40", peak: -3 },
  { name: "start_ford", id: 575266, maxDur: 4, filters: "highpass=f=40", peak: -3 },
  { name: "start_generic", id: 362943, maxDur: 4, filters: "highpass=f=40", peak: -3 },
  { name: "beep", id: 388046, peak: -4 },
  { name: "horn", id: 553150, maxDur: 1.4, filters: "highpass=f=150", peak: -3 },
  { name: "win", id: 438935, maxDur: 4.5, peak: -4 },
  { name: "lose", id: 751863, peak: -4 },
  { name: "ui_move", id: 200469, peak: -8 },
  { name: "ui_select", id: 736912, peak: -6 },
  { name: "ui_back", id: 587834, peak: -8 },
];

function decodeSeg(id, from, to, filters) {
  const a = ["-hide_banner", "-loglevel", "error"];
  if (from != null) a.push("-ss", String(from));
  if (to != null) a.push("-to", String(to));
  a.push("-i", srcFile(id), "-ac", "1", "-ar", String(OUT_SR));
  if (filters) a.push("-af", filters);
  a.push("-f", "f32le", "-");
  const buf = execFileSync(ffmpegPath, a, { maxBuffer: 2 ** 31 });
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

function findPeriod(x, minS, maxS) {
  const D = 8; // correlate at OUT_SR / 8
  const d = new Float32Array(Math.floor(x.length / D));
  for (let i = 0; i < d.length; i++) d[i] = x[i * D];
  const sr = OUT_SR / D;
  const W = Math.min(Math.round(0.4 * sr), d.length >> 2);
  const lo = Math.round(minS * sr), hi = Math.min(Math.round(maxS * sr), d.length - W - 1);
  let best = lo, bestC = -2;
  let e0 = 0;
  for (let i = 0; i < W; i++) e0 += d[i] * d[i];
  for (let L = lo; L <= hi; L++) {
    let c = 0, e1 = 0;
    for (let i = 0; i < W; i++) { c += d[i] * d[i + L]; e1 += d[i + L] * d[i + L]; }
    const nc = c / Math.sqrt(e0 * e1 + 1e-12);
    if (nc > bestC) { bestC = nc; best = L; }
  }
  // refine at full rate around the best decimated lag
  let fine = best * D, fineC = -2;
  const Wf = W * D;
  for (let L = best * D - D; L <= best * D + D; L++) {
    if (L + Wf >= x.length) continue;
    let c = 0, a = 0, b = 0;
    for (let i = 0; i < Wf; i += 2) { c += x[i] * x[i + L]; a += x[i] * x[i]; b += x[i + L] * x[i + L]; }
    const nc = c / Math.sqrt(a * b + 1e-12);
    if (nc > fineC) { fineC = nc; fine = L; }
  }
  return { period: fine, corr: fineC };
}

function makeLoop(x, minS, maxS) {
  const { period, corr } = findPeriod(x, minS, maxS);
  const X = Math.min(Math.round(0.03 * OUT_SR), period >> 2);
  const loop = x.slice(0, period);
  for (let k = 0; k < X; k++) {
    // blend the material just after one period (continuation of the loop end) into the head
    const t = k / X;
    loop[k] = loop[k] * Math.sin((t * Math.PI) / 2) + x[period + k] * Math.cos((t * Math.PI) / 2);
  }
  return { loop, corr, seconds: period / OUT_SR };
}

function trimOneShot(x, maxDur) {
  // drop leading/trailing material 45 dB under the peak, cap length with a 0.25 s fade-out
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  const th = peak * 10 ** (-45 / 20);
  let a = 0, b = x.length - 1;
  while (a < b && Math.abs(x[a]) < th) a++;
  while (b > a && Math.abs(x[b]) < th) b--;
  a = Math.max(0, a - Math.round(0.005 * OUT_SR));
  let y = x.slice(a, b + 1);
  if (maxDur && y.length > maxDur * OUT_SR) y = y.slice(0, Math.round(maxDur * OUT_SR));
  const F = Math.min(Math.round(0.25 * OUT_SR), y.length >> 2);
  for (let k = 0; k < F; k++) y[y.length - F + k] *= Math.cos(((k / F) * Math.PI) / 2);
  const Fi = Math.min(Math.round(0.003 * OUT_SR), y.length >> 4);
  for (let k = 0; k < Fi; k++) y[k] *= k / Fi;
  return y;
}

/** Gear-shift clunks: the strongest onsets in the Duster gearbox recording, 0.4 s each. */
function buildShifts() {
  const x = decodeSeg(380723, null, null, "highpass=f=60");
  const H = Math.round(0.01 * OUT_SR);
  const env = [];
  for (let i = 0; i + H < x.length; i += H) { let s = 0; for (let j = 0; j < H; j++) s += x[i + j] * x[i + j]; env.push(10 * Math.log10(s / H + 1e-12)); }
  const med = [...env].sort((p, q) => p - q)[env.length >> 1];
  const onsets = [];
  for (let i = 2; i < env.length - 2; i++) {
    if (env[i] - env[i - 2] > 9 && env[i] > med + 12 && env[i] >= env[i + 1]) onsets.push({ i, lv: env[i] });
  }
  onsets.sort((p, q) => q.lv - p.lv);
  const picked = [];
  for (const o of onsets) if (!picked.some((p) => Math.abs(p.i - o.i) < 60) && picked.length < 3) picked.push(o);
  const files = {};
  picked.sort((p, q) => p.i - q.i).forEach((o, k) => {
    const a = Math.max(0, (o.i - 3) * H);
    const y = trimOneShot(x.slice(a, a + Math.round(0.45 * OUT_SR)), 0.45);
    peakTo(y, -4);
    const rel = `fx/shift_${k + 1}.ogg`;
    encode(y, path.join(OUT, rel));
    credit(380723, rel);
    files[`shift_${k + 1}`] = { file: rel, loop: false, src: 380723, seconds: +(y.length / OUT_SR).toFixed(2) };
    console.log(`  shift_${k + 1}: onset ${(o.i * 0.01).toFixed(2)}s`);
  });
  return files;
}

function buildFx() {
  rmSync(path.join(OUT, "fx"), { recursive: true, force: true });
  const files = {};
  for (const fx of FX) {
    let x = decodeSeg(fx.id, fx.from ?? null, fx.to ?? null, fx.filters ?? null);
    let info;
    if (fx.loop) {
      const { loop, corr, seconds } = makeLoop(x, fx.loop.minS, fx.loop.maxS);
      x = gainTo(loop, fx.rms ?? -18);
      info = { loop: true, seconds: +seconds.toFixed(3), corr: +corr.toFixed(2), seam: +seamScore(x).toFixed(2) };
    } else {
      x = trimOneShot(x, fx.maxDur);
      peakTo(x, fx.peak ?? -3);
      info = { loop: false, seconds: +(x.length / OUT_SR).toFixed(2) };
    }
    const rel = `fx/${fx.name}.ogg`;
    encode(x, path.join(OUT, rel));
    credit(fx.id, rel);
    files[fx.name] = { file: rel, src: fx.id, ...info };
    console.log(`  ${fx.name}: ${JSON.stringify(info)}`);
  }
  Object.assign(files, buildShifts());
  return files;
}

// ---------------------------------------------------------------- main
mkdirSync(OUT, { recursive: true });
const manifestPath = path.join(OUT, "manifest.json");
let prev = {};
try { prev = JSON.parse(readFileSync(manifestPath, "utf8")); } catch {}
const t0 = Date.now();
console.log("engines:");
const eng = only === "fx" ? prev.engines ?? {} : { ...(onlyCar ? prev.engines ?? {} : {}), ...buildEngines() };
console.log("fx:");
const fx = only === "engines" ? prev.fx ?? {} : buildFx();

// credits from what the manifest now references
const refs = new Map();
for (const c of Object.values(eng)) for (const g of c.grains) { if (!refs.has(g.src)) refs.set(g.src, new Set()); refs.get(g.src).add(g.file); }
for (const f of Object.values(fx)) { if (!refs.has(f.src)) refs.set(f.src, new Set()); refs.get(f.src).add(f.file); }
const sourcesOut = {};
for (const [id, set] of [...refs].sort((a, b) => a[0] - b[0])) {
  const e = byId.get(id);
  sourcesOut[id] = { title: e.title, author: e.author, license: e.license_verified ?? e.license, url: e.page, via: "Freesound HQ preview", files: [...set].sort() };
}
writeFileSync(manifestPath, JSON.stringify({ generated: new Date().toISOString(), engines: eng, fx, sources: sourcesOut }, null, 2) + "\n");
const rows = Object.entries(sourcesOut).map(([id, s]) => `| ${s.title.replace(/\|/g, "/")} | ${s.author} | ${s.license} | ${s.url} | ${s.files.length} file(s) |`);
writeFileSync(
  path.join(OUT, "CREDITS.audio.md"),
  `## Audio (Freesound)\n\nAll game sounds are edited from these Freesound recordings (HQ previews), by tools/audio/build.mjs.\n\n| Sound | Author | Licence | URL | Used in |\n|---|---|---|---|---|\n${rows.join("\n")}\n`,
);
// CREDITS.md: the audio section between markers is regenerated on every build
{
  const LIC = { CC0: "CC0 1.0 (public domain)", "CC-BY": "CC BY (attribution required)" };
  const lines = Object.values(sourcesOut).map((s) => `- "${s.title}" by ${s.author} — ${LIC[s.license] ?? s.license} — ${s.url}`);
  const section = `<!-- audio:start (generated by tools/audio/build.mjs) -->\n## Audio (Freesound)\n\nEvery sound in public/assets/audio/ is edited from these Freesound recordings (HQ previews): engines are\ncut into pitch-flattened rpm loops, effects are trimmed, filtered, looped and normalised. The full\nfile-by-file map is public/assets/audio/manifest.json.\n\n${lines.join("\n")}\n<!-- audio:end -->`;
  const cp = path.join(ROOT, "CREDITS.md");
  let c = readFileSync(cp, "utf8");
  const re = /<!-- audio:start[\s\S]*?<!-- audio:end -->/;
  c = re.test(c) ? c.replace(re, section) : `${c.trimEnd()}\n\n${section}\n`;
  writeFileSync(cp, c);
}
let bytes = 0;
const walk = (d) => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (p.endsWith(".ogg")) bytes += statSync(p).size; } };
walk(OUT);
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s, ${(bytes / 1024 / 1024).toFixed(2)} MB of .ogg`);
