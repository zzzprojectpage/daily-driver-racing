// One engine's sound: a bank of real recordings of that engine, each a seamless loop at a known
// rpm (tools/audio/grains.mjs), played at playbackRate = rpm / grainRpm and cross-faded between
// the two nearest grains. Two layers: "on" (rpm rising under throttle) and "off" (overrun), mixed
// by engine load; the idle grain sits at the bottom of both.
// On top, what a recording alone cannot follow, modelled from each engine's real hardware:
//  - K9K 1.5 dCi: combustion knock (band-passed noise gated at the firing rate) and the
//    variable-geometry turbo: whistle + intake rush rising with boost, which lags the throttle.
//  - Logan Cup race tune: unburnt-fuel crackle on the overrun at high rpm.
//  - every engine: fuel cut at the rev limiter, cockpit vs outside tone.
import type { EngineBankDef } from "./types";

export interface EngineProfile {
  idle: number;
  redline: number;
  diesel: boolean;
  race: boolean;
}

export interface EngineInput {
  rpm: number;
  throttle: number; // 0..1 pedal
  revCut: boolean; // fuel cut at the limiter
  interior: boolean; // cockpit camera
}

interface Grain {
  rpm: number;
  src: AudioBufferSourceNode;
  gain: GainNode;
  wOn: number; // this frame's weight in the on-load layer
  wOff: number; // ... and in the overrun layer
}

/** Equal-power weights over a sorted rpm list for value x (log-rpm interpolation). */
function bracket(points: Grain[], x: number, key: "wOn" | "wOff"): void {
  for (const p of points) p[key] = 0;
  if (points.length === 0) return;
  if (x <= points[0].rpm) { points[0][key] = 1; return; }
  const last = points[points.length - 1];
  if (x >= last.rpm) { last[key] = 1; return; }
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    if (x >= a.rpm && x < b.rpm) {
      const t = Math.log(x / a.rpm) / Math.log(b.rpm / a.rpm);
      a[key] = Math.cos((t * Math.PI) / 2);
      b[key] = Math.sin((t * Math.PI) / 2);
      return;
    }
  }
}

let noiseBuf: AudioBuffer | null = null;
function noise(ctx: BaseAudioContext): AudioBuffer {
  if (noiseBuf && noiseBuf.sampleRate === ctx.sampleRate) return noiseBuf;
  const b = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  noiseBuf = b;
  return b;
}

export class EngineVoice {
  readonly out: GainNode;
  private readonly tone: BiquadFilterNode;
  private readonly body: BiquadFilterNode;
  private readonly on: Grain[] = [];
  private readonly off: Grain[] = [];
  private readonly all: Grain[] = [];
  private rpmS: number;
  private loadS = 0;
  private boost = 0;
  private lastRpm: number;
  private limiterPhase = 0;
  private crackleT = 0;
  private level = 1;
  private disposed = false;
  pitchScale = 1;
  muffle = 1;
  // modelled layers (player engine only)
  private knock: { gain: GainNode; mod: OscillatorNode; depth: GainNode; src: AudioBufferSourceNode } | null = null;
  private turbo: { whistle: OscillatorNode; wGain: GainNode; rush: BiquadFilterNode; rGain: GainNode; src: AudioBufferSourceNode } | null = null;

  constructor(
    private readonly ctx: AudioContext,
    dest: AudioNode,
    bank: EngineBankDef,
    buffers: Map<string, AudioBuffer>,
    readonly profile: EngineProfile,
    opts: { full: boolean },
  ) {
    this.rpmS = this.lastRpm = profile.idle;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.body = ctx.createBiquadFilter(); // body-conducted low end in the cockpit
    this.body.type = "lowshelf";
    this.body.frequency.value = 180;
    this.body.gain.value = 0;
    this.tone = ctx.createBiquadFilter();
    this.tone.type = "lowpass";
    this.tone.frequency.value = 16000;
    this.tone.Q.value = 0.5;
    const mix = ctx.createGain();
    mix.connect(this.body).connect(this.tone).connect(this.out).connect(dest);

    const t0 = ctx.currentTime;
    let grains = bank.grains;
    if (!opts.full) {
      // AI cars: idle + up to 3 on-load grains spread over the range (4 looping sources per car)
      const idle = grains.filter((g) => g.load === "idle");
      const on = grains.filter((g) => g.load === "on").sort((a, b) => a.rpm - b.rpm);
      const pick = on.length <= 3 ? on : [on[0], on[Math.floor(on.length / 2)], on[on.length - 1]];
      grains = [...idle, ...pick];
    }
    for (const g of grains) {
      const buf = buffers.get(g.file);
      if (!buf) continue;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(mix);
      // random start offset: AI cars of the same model must not phase-lock
      src.start(t0, Math.random() * buf.duration);
      const gr: Grain = { rpm: g.rpm, src, gain, wOn: 0, wOff: 0 };
      this.all.push(gr);
      if (g.load === "idle") {
        this.on.push(gr);
        this.off.push(gr);
      } else if (g.load === "on") this.on.push(gr);
      else this.off.push(gr);
    }
    this.on.sort((a, b) => a.rpm - b.rpm);
    this.off.sort((a, b) => a.rpm - b.rpm);
    if (this.off.length <= 1) this.off.splice(0, this.off.length, ...this.on); // no overrun grains: reuse on-load
    // where one layer's recordings stop lower than the other's, continue it with the other layer's
    // higher grains: a real recording a little off-load beats pitching one grain far up
    const topOn = this.on[this.on.length - 1]?.rpm ?? 0;
    const topOff = this.off[this.off.length - 1]?.rpm ?? 0;
    for (const g of [...this.off]) if (g.rpm > topOn && !this.on.includes(g)) this.on.push(g);
    for (const g of [...this.on]) if (g.rpm > topOff && !this.off.includes(g)) this.off.push(g);

    if (opts.full && profile.diesel) this.buildDiesel(mix);
  }

  private buildDiesel(mix: AudioNode): void {
    const ctx = this.ctx;
    // combustion knock: 1.5-4.5 kHz noise, amplitude-modulated by a narrow pulse at the firing rate
    const src = ctx.createBufferSource();
    src.buffer = noise(ctx);
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 2800;
    bp.Q.value = 0.9;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const mod = ctx.createOscillator();
    // narrow positive pulse train (a sharp pressure rise each combustion)
    const n = 24, re = new Float32Array(n), im = new Float32Array(n);
    for (let k = 1; k < n; k++) re[k] = Math.exp(-k / 9);
    mod.setPeriodicWave(ctx.createPeriodicWave(re, im, { disableNormalization: false }));
    const depth = ctx.createGain();
    depth.gain.value = 0;
    mod.connect(depth).connect(gain.gain);
    src.connect(bp).connect(gain).connect(mix);
    src.start();
    mod.start();
    this.knock = { gain, mod, depth, src };
    // VGT turbo: compressor whistle (thin sine) + intake rush (band noise), both follow boost
    const whistle = ctx.createOscillator();
    whistle.type = "sine";
    const wGain = ctx.createGain();
    wGain.gain.value = 0;
    whistle.connect(wGain).connect(mix);
    whistle.start();
    const rsrc = ctx.createBufferSource();
    rsrc.buffer = noise(ctx);
    rsrc.loop = true;
    const rush = ctx.createBiquadFilter();
    rush.type = "bandpass";
    rush.Q.value = 1.4;
    const rGain = ctx.createGain();
    rGain.gain.value = 0;
    rsrc.connect(rush).connect(rGain).connect(mix);
    rsrc.start(0, Math.random());
    this.turbo = { whistle, wGain, rush, rGain, src: rsrc };
  }

  /** Overall loudness of this voice (AI distance fade, engine start fade-in). */
  setLevel(v: number): void {
    this.level = v;
  }

  update(dt: number, s: EngineInput): void {
    if (this.disposed) return;
    const t = this.ctx.currentTime;
    const p = this.profile;
    const k = 1 - Math.exp(-dt / 0.03);
    this.rpmS += (s.rpm - this.rpmS) * k;
    const rpm = Math.max(300, this.rpmS);
    // engine load: the pedal, plus a little while rpm climbs (the engine is working), less on the limiter
    const rising = Math.max(0, (rpm - this.lastRpm) / Math.max(dt, 1e-3)); // rpm/s
    this.lastRpm = rpm;
    const target = Math.min(1, s.throttle + Math.min(0.3, rising / 8000)) * (s.revCut ? 0.35 : 1);
    this.loadS += (target - this.loadS) * (1 - Math.exp(-dt / 0.07));
    const load = this.loadS;

    for (const g of this.all) g.wOn = g.wOff = 0;
    bracket(this.on, rpm, "wOn");
    bracket(this.off, rpm, "wOff");
    const wOn = Math.pow(load, 0.6);
    const wOff = 1 - wOn;
    const x = Math.min(1, rpm / p.redline);
    // louder with load and rpm; a race exhaust is louder still on the overrun
    let lvl = (0.42 + 0.58 * load) * (0.55 + 0.5 * x) * this.level;
    // fuel cut at the limiter: the engine drops out for ~25 ms at ~18 Hz
    if (s.revCut) {
      this.limiterPhase += dt * 18;
      if (this.limiterPhase % 1 < 0.45) lvl *= 0.35;
    }
    for (const g of this.all) {
      const w = g.wOn * wOn + g.wOff * wOff;
      g.gain.gain.setTargetAtTime(w, t, 0.025);
      const rate = Math.min(2.2, Math.max(0.35, (rpm / g.rpm) * this.pitchScale));
      g.src.playbackRate.setTargetAtTime(rate, t, 0.02);
    }
    this.out.gain.setTargetAtTime(lvl, t, 0.02);
    // cockpit: firewall + glass cut the highs, the body passes the low end; outside: full exhaust
    const muffleHz = s.interior ? Math.max(900, 5200 / Math.max(0.2, this.muffle)) : 16000;
    this.tone.frequency.setTargetAtTime(muffleHz, t, 0.05);
    this.body.gain.setTargetAtTime(s.interior ? 4 : 0, t, 0.05);

    if (this.knock) {
      const fire = rpm / 30; // inline-4 firing frequency
      this.knock.mod.frequency.setTargetAtTime(fire, t, 0.02);
      // diesel knock is loudest at low rpm under load (cold, high pressure rise), quieter when revving
      const kAmt = (0.05 + 0.13 * load) * (1.1 - 0.6 * x) * this.level;
      this.knock.depth.gain.setTargetAtTime(kAmt, t, 0.03);
    }
    if (this.turbo) {
      // VGT boost builds from ~1300 rpm under load, full by ~2000 (K9K peak torque at 1750)
      const want = load * Math.min(1, Math.max(0, (rpm - 1300) / 700));
      const tau = want > this.boost ? 0.55 : 0.3; // spool-up lag, faster spool-down
      this.boost += (want - this.boost) * (1 - Math.exp(-dt / tau));
      const b = this.boost;
      this.turbo.whistle.frequency.setTargetAtTime(2400 + 5200 * b * (0.6 + 0.4 * x), t, 0.05);
      this.turbo.wGain.gain.setTargetAtTime(0.006 * b * this.level, t, 0.05);
      this.turbo.rush.frequency.setTargetAtTime(900 + 1800 * b, t, 0.05);
      this.turbo.rGain.gain.setTargetAtTime(0.05 * b * b * this.level, t, 0.05);
    }
    if (p.race && load < 0.12 && rpm > 3200) {
      // overrun crackle: unburnt fuel igniting in the hot free-flow exhaust
      this.crackleT -= dt;
      if (this.crackleT <= 0) {
        this.crackle(0.5 + Math.random() * 0.5);
        this.crackleT = 0.04 + Math.random() * 0.16;
      }
    }
  }

  private crackle(amp: number): void {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noise(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 700 + Math.random() * 1400;
    bp.Q.value = 1.2;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.5 * amp * this.level, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.03 + Math.random() * 0.03);
    src.connect(bp).connect(g).connect(this.tone);
    src.start(t, Math.random() * 0.9, 0.08);
  }

  get debug(): { rpm: number; load: number; boost: number; grains: { rpm: number; w: number }[] } {
    return {
      rpm: Math.round(this.rpmS),
      load: +this.loadS.toFixed(2),
      boost: +this.boost.toFixed(2),
      grains: this.all.filter((g) => g.gain.gain.value > 0.02).map((g) => ({ rpm: g.rpm, w: +g.gain.gain.value.toFixed(2) })),
    };
  }

  /** Fade out over `fade` s, then stop and disconnect everything. */
  dispose(fade = 0.15): void {
    if (this.disposed) return;
    this.disposed = true;
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(0, t, fade / 3);
    const stopAt = t + fade + 0.05;
    for (const g of this.all) g.src.stop(stopAt);
    this.knock?.src.stop(stopAt);
    this.knock?.mod.stop(stopAt);
    this.turbo?.whistle.stop(stopAt);
    this.turbo?.src.stop(stopAt);
    setTimeout(() => this.out.disconnect(), (fade + 0.2) * 1000);
  }
}
