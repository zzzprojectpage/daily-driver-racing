// Engine rpm-bank builder: real recordings -> seamless loops at exact, known rpm.
//
// 1. Track the firing frequency f(t) of a recording (inline-4, 4-stroke: f = rpm / 30) with YIN,
//    then clean it: octave correction against the previous frame + a hint rpm, median filter.
// 2. For each target rpm R and load (on = rpm rising under throttle, off = falling/overrun,
//    idle = steady), find where the recording passes through R.
// 3. "Flatten" that stretch: resample with a time-varying rate so every firing cycle lasts exactly
//    30/R seconds (phase-integration resampling). The grain is now a constant-pitch engine at R rpm
//    with the real timbre of that moment.
// 4. Cut an integer number of firing cycles and cross-fade a cycle-aligned tail into the head,
//    so the loop is seamless by construction (phase continuous at the seam).
// The game then plays grain i at playbackRate = rpm / R_i and cross-fades neighbouring grains.
import { execFileSync } from "node:child_process";
import ffmpegPath from "ffmpeg-static";
import { yin } from "./analyze.mjs";

export const OUT_SR = 44100;
const TRACK_SR = 8000;

function decode(file, sr, filters) {
  const args = ["-hide_banner", "-loglevel", "error", "-i", file, "-ac", "1", "-ar", String(sr)];
  if (filters) args.push("-af", filters);
  args.push("-f", "f32le", "-");
  const buf = execFileSync(ffmpegPath, args, { maxBuffer: 2 ** 31 });
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
}

/**
 * Fine firing-frequency track. Returns { hop, f: Float64Array (Hz), conf, db } at `hop` seconds.
 * `hintRpm` anchors the octave at the first confident frame.
 */
export function fineTrack(file, { hop = 0.02, win = 0.12, hintRpm = 800, from = 0, to = Infinity, cyl = 4 } = {}) {
  const x = decode(file, TRACK_SR, "highpass=f=18,lowpass=f=700");
  const W = Math.round(win * TRACK_SR), H = Math.round(hop * TRACK_SR);
  const perRev = cyl / 2;
  const s0 = Math.max(0, Math.round(from * TRACK_SR));
  const s1 = Math.min(x.length - W, Math.round(to * TRACK_SR));
  const raw = [], conf = [], db = [];
  for (let s = s0; s < s1; s += H) {
    const r = yin(x, s, W, TRACK_SR, 15, 300, 0.2);
    raw.push(r.f0);
    conf.push(r.conf);
    let e = 0;
    for (let i = 0; i < W; i++) e += x[s + i] * x[s + i];
    db.push(10 * Math.log10(e / W + 1e-12));
  }
  // Octave errors (YIN locking on half or double the firing frequency) are fixed with a Viterbi
  // search over the candidates {f, 2f, f/2} per frame: emission cost prefers the raw estimate
  // (more so when YIN is confident), transition cost penalises rpm jumps between 20 ms frames
  // (an engine cannot jump an octave instantly). The hint rpm biases the first frame.
  const fMin = (450 * perRev) / 60, fMax = (8500 * perRev) / 60;
  const K = [1, 2, 0.5];
  const n = raw.length;
  const cost = new Float64Array(n * 3), back = new Int8Array(n * 3);
  const cand = (i, k) => raw[i] * K[k];
  const emit = (i, k) => {
    const v = cand(i, k);
    if (v < fMin || v > fMax) return 1e6;
    return k === 0 ? 0 : 0.6 + 2 * Math.max(0, conf[i] - 0.5);
  };
  const hintF = (hintRpm * perRev) / 60;
  for (let k = 0; k < 3; k++) cost[k] = emit(0, k) + 4 * Math.abs(Math.log(cand(0, k) / hintF));
  for (let i = 1; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      let best = Infinity, bk = 0;
      for (let j = 0; j < 3; j++) {
        const d = Math.abs(Math.log(cand(i, k) / cand(i - 1, j)));
        // low-confidence frames carry little information: cheap transitions around them
        const w = Math.min(conf[i], conf[i - 1]) < 0.4 ? 0.3 : 1;
        const c = cost[(i - 1) * 3 + j] + w * (d < 0.08 ? d * 2 : 0.16 + (d - 0.08) * 12);
        if (c < best) { best = c; bk = j; }
      }
      cost[i * 3 + k] = best + emit(i, k);
      back[i * 3 + k] = bk;
    }
  }
  const f = new Float64Array(n);
  let k = 0;
  for (let j = 1; j < 3; j++) if (cost[(n - 1) * 3 + j] < cost[(n - 1) * 3 + k]) k = j;
  for (let i = n - 1; i >= 0; i--) {
    f[i] = cand(i, k);
    k = back[i * 3 + k];
  }
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = median(f.slice(Math.max(0, i - 2), i + 3));
  // trustworthy frames: YIN confident and its raw estimate is the chosen octave
  const agree = new Uint8Array(n);
  for (let i = 0; i < n; i++) agree[i] = conf[i] > 0.6 && Math.abs(raw[i] / g[i] - 1) < 0.1 ? 1 : 0;
  return { hop, t0: s0 / TRACK_SR, f: g, agree, conf: Float64Array.from(conf), db: Float64Array.from(db), perRev };
}

/** Find candidate stretches where the track passes through rpm R with the wanted load. */
export function findPasses(tr, R, load, { tol = 0.1, minConf = 0.7 } = {}) {
  const { f, conf, hop, t0, perRev } = tr;
  const rpm = (i) => (f[i] * 60) / perRev;
  const out = [];
  const slopeWin = Math.max(2, Math.round(0.1 / hop));
  for (let i = slopeWin; i < f.length - slopeWin; i++) {
    const r = rpm(i);
    if (Math.abs(r / R - 1) > tol || conf[i] < minConf || !tr.agree[i]) continue;
    const slope = (rpm(i + slopeWin) - rpm(i - slopeWin)) / (2 * slopeWin * hop); // rpm/s
    let ok;
    if (load === "idle") ok = Math.abs(slope) < 250;
    else if (load === "on") ok = slope > 400;
    else ok = slope < -400;
    if (!ok) continue;
    // stretch: extend while rpm stays within +-30 % of R and confidence holds
    let a = i, b = i;
    const lim = load === "idle" ? 0.06 : 0.3;
    while (a > 0 && Math.abs(rpm(a - 1) / R - 1) < lim && conf[a - 1] > 0.45) a--;
    while (b < f.length - 1 && Math.abs(rpm(b + 1) / R - 1) < lim && conf[b + 1] > 0.45) b++;
    let cs = 0;
    for (let k = a; k <= b; k++) cs += conf[k];
    out.push({ center: t0 + i * hop, a: t0 + a * hop, b: t0 + b * hop, rpmAt: r, slope, score: (cs / (b - a + 1)) * Math.min(1, (b - a) * hop / 0.5), dbAt: tr.db[i] });
  }
  // keep best per ~0.5 s neighbourhood
  out.sort((p, q) => q.score - p.score);
  const kept = [];
  for (const p of out) if (!kept.some((k) => Math.abs(k.center - p.center) < 0.6)) kept.push(p);
  return kept;
}

/**
 * Flatten pitch around `center` to exactly R rpm and return a seamless mono loop (Float32Array @ OUT_SR).
 * `pcm` is the full source at OUT_SR, `tr` its fine track.
 */
export function flattenLoop(pcm, tr, pass, R, { cycles = null, maxDur = 0.9, xfadeCycles = 2 } = {}) {
  const { f, hop, t0, perRev } = tr;
  const fT = (R * perRev) / 60; // target firing frequency
  const sr = OUT_SR;
  // f at an arbitrary time (linear interpolation)
  const fAt = (t) => {
    const u = (t - t0) / hop;
    const i = Math.max(0, Math.min(f.length - 2, Math.floor(u)));
    const w = Math.max(0, Math.min(1, u - i));
    return f[i] * (1 - w) + f[i + 1] * w;
  };
  // source phase (in firing cycles) over [a, b], sampled per output-rate sample
  const a = pass.a, b = pass.b;
  const n = Math.floor((b - a) * sr);
  if (n < sr * 0.15) return null;
  const phase = new Float64Array(n + 1);
  for (let i = 1; i <= n; i++) phase[i] = phase[i - 1] + fAt(a + i / sr) / sr;
  const totalCycles = phase[n];
  // choose cycles: as many as fit in maxDur at the target rate, within what the source holds
  const wantCycles = cycles ?? Math.floor(maxDur * fT);
  const N = Math.min(wantCycles, Math.floor(totalCycles) - xfadeCycles - 1);
  if (N < 6) return null;
  // centre the used cycles on the pass centre
  const cIdx = Math.round((pass.center - a) * sr);
  const cPh = phase[Math.max(0, Math.min(n, cIdx))];
  let ph0 = Math.max(0, cPh - (N + xfadeCycles) / 2);
  if (ph0 + N + xfadeCycles > totalCycles) ph0 = totalCycles - N - xfadeCycles - 0.01;
  ph0 = Math.floor(ph0) + 0; // start on a cycle boundary
  const L = Math.round((N / fT) * sr);
  const X = Math.round((xfadeCycles / fT) * sr);
  const outLen = L + X;
  const out = new Float32Array(outLen);
  // inverse phase map: for output sample k, target phase = ph0 + k * fT / sr -> source time
  let j = 0;
  const srcStart = Math.round(a * sr);
  for (let k = 0; k < outLen; k++) {
    const target = ph0 + (k * fT) / sr;
    while (j < n - 1 && phase[j + 1] < target) j++;
    const w = (target - phase[j]) / Math.max(1e-12, phase[j + 1] - phase[j]);
    const s = srcStart + j + w;
    const i0 = Math.floor(s), fr = s - i0;
    // 4-point cubic (Catmull-Rom) interpolation
    const p0 = pcm[i0 - 1] ?? 0, p1 = pcm[i0] ?? 0, p2 = pcm[i0 + 1] ?? 0, p3 = pcm[i0 + 2] ?? 0;
    out[k] = p1 + 0.5 * fr * (p2 - p0 + fr * (2 * p0 - 5 * p1 + 4 * p2 - p3 + fr * (3 * (p1 - p2) + p3 - p0)));
  }
  // seamless loop: equal-power cross-fade of the X tail samples (which continue phase from L)
  // into the head, then drop the tail.
  const loop = out.slice(0, L);
  for (let k = 0; k < X; k++) {
    const t = k / X;
    const gHead = Math.sin((t * Math.PI) / 2);
    const gTail = Math.cos((t * Math.PI) / 2);
    loop[k] = loop[k] * gHead + out[L + k] * gTail;
  }
  // remove DC
  let m = 0;
  for (const v of loop) m += v;
  m /= L;
  for (let k = 0; k < L; k++) loop[k] -= m;
  return { pcm: loop, cycles: N, seconds: L / sr, srcFrom: a + 0, srcTo: b };
}

/** Seam quality: RMS of the jump across the loop point relative to the loop's sample-to-sample RMS. */
export function seamScore(x) {
  let d = 0;
  for (let i = 1; i < x.length; i++) d += (x[i] - x[i - 1]) ** 2;
  const typical = Math.sqrt(d / (x.length - 1));
  const jump = Math.abs(x[0] - x[x.length - 1]);
  return jump / (typical + 1e-9);
}

export function rmsOf(x) {
  let s = 0;
  for (const v of x) s += v * v;
  return Math.sqrt(s / x.length);
}

export function decodeOut(file, filters = "highpass=f=22,afftdn=nf=-35") {
  return decode(file, OUT_SR, filters);
}
