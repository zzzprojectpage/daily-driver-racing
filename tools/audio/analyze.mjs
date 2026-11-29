// Engine-order pitch tracker for source recordings.
// A 4-stroke inline-4 fires twice per crank revolution, so its firing frequency is
// f0 = rpm / 30 Hz. We track f0 over time with YIN on a low-passed mono signal and
// report the implied rpm, so build.mjs can cut loops at known rpm and the game can
// pitch them exactly: playbackRate = gameRpm / loopRpm.
// Usage: node tools/audio/analyze.mjs <file> [--from s] [--to s] [--hop s] [--json]
import { execFileSync } from "node:child_process";
import ffmpegPath from "ffmpeg-static";

export const SR = 8000;

export function decodeMono(file, from = 0, to = null, sr = SR, lowpass = 700) {
  const args = ["-hide_banner", "-loglevel", "error", "-ss", String(from)];
  if (to != null) args.push("-to", String(to));
  args.push("-i", file, "-ac", "1", "-ar", String(sr));
  if (lowpass) args.push("-af", `highpass=f=18,lowpass=f=${lowpass}`);
  args.push("-f", "f32le", "-");
  const buf = execFileSync(ffmpegPath, args, { maxBuffer: 1 << 30 });
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

/** YIN f0 estimate of x[start..start+win). Returns {f0, conf} (conf = 1 - dip). */
export function yin(x, start, win, sr, fmin = 18, fmax = 260, thresh = 0.15) {
  const tauMin = Math.floor(sr / fmax);
  const tauMax = Math.min(Math.ceil(sr / fmin), Math.floor(win / 2));
  const d = new Float64Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau++) {
    let s = 0;
    for (let i = 0; i < win - tauMax; i++) {
      const v = x[start + i] - x[start + i + tau];
      s += v * v;
    }
    d[tau] = s;
  }
  // cumulative mean normalised difference
  const cmnd = new Float64Array(tauMax + 1);
  cmnd[0] = 1;
  let run = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    run += d[tau];
    cmnd[tau] = run > 0 ? (d[tau] * tau) / run : 1;
  }
  let best = -1;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cmnd[tau] < thresh) {
      while (tau + 1 <= tauMax && cmnd[tau + 1] < cmnd[tau]) tau++;
      best = tau;
      break;
    }
  }
  if (best < 0) {
    let m = Infinity;
    for (let tau = tauMin; tau <= tauMax; tau++) if (cmnd[tau] < m) { m = cmnd[tau]; best = tau; }
  }
  // parabolic interpolation
  let t = best;
  if (best > tauMin && best < tauMax) {
    const a = cmnd[best - 1], b = cmnd[best], c = cmnd[best + 1];
    const den = a - 2 * b + c;
    if (den !== 0) t = best + (0.5 * (a - c)) / den;
  }
  return { f0: sr / t, conf: 1 - cmnd[best] };
}

export function rms(x, start, n) {
  let s = 0;
  for (let i = 0; i < n; i++) s += x[start + i] * x[start + i];
  return Math.sqrt(s / n);
}

/** Track f0 over a file; returns [{t, f0, rpm, conf, db}] */
export function track(file, { from = 0, to = null, hop = 0.1, win = 0.25, cylinders = 4 } = {}) {
  const x = decodeMono(file, from, to);
  const W = Math.round(win * SR), H = Math.round(hop * SR);
  const out = [];
  const firingPerRev = cylinders / 2; // 4-stroke
  for (let s = 0; s + W < x.length; s += H) {
    const { f0, conf } = yin(x, s, W, SR);
    const r = rms(x, s, W);
    out.push({ t: +(from + s / SR).toFixed(2), f0: +f0.toFixed(1), rpm: Math.round((f0 * 60) / firingPerRev), conf: +conf.toFixed(2), db: +(20 * Math.log10(r + 1e-9)).toFixed(1) });
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2);
  const file = a[0];
  const opt = (k, d) => { const i = a.indexOf(k); return i >= 0 ? Number(a[i + 1]) : d; };
  const tr = track(file, { from: opt("--from", 0), to: a.includes("--to") ? opt("--to") : null, hop: opt("--hop", 0.25) });
  if (a.includes("--json")) console.log(JSON.stringify(tr));
  else for (const r of tr) console.log(`${r.t.toFixed(2)}s  f0 ${String(r.f0).padStart(6)} Hz  rpm ${String(r.rpm).padStart(5)}  conf ${r.conf.toFixed(2)}  ${r.db} dB`);
}
