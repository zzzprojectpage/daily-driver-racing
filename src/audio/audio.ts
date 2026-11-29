// Game audio: context + buses, unlock on the first gesture, tab-hide suspend, mute/volume
// (persisted), the player's engine (EngineVoice), tyres, road/wind, gear shifts, crashes, AI
// engines (nearest 4) and sirens (nearest 2), race and UI cues.
// Audio is optional: if the context or the files are missing every call is a no-op and the game
// plays exactly the same (AGENTS.md: the playtest bridge keeps working).
import * as THREE from "three";
import { EngineVoice, type EngineProfile } from "./engineVoice";
import type { AudioManifest, EngineBankDef } from "./types";
import { tuning } from "../tuning";

const STORE = "ddr.audio";
const MAX_AI_ENGINES = 4;
const MAX_AI_SIRENS = 2;
const START_SOUND: Record<string, string> = {
  logan: "start_renault",
  megane: "start_renault",
  logan_race: "start_renault",
  logan_police: "start_renault",
  focus: "start_ford",
  mazda3: "start_generic",
};

export type RaceCue = "count" | "go" | "win" | "lose" | "reinforce";
export type UiCue = "move" | "select" | "back";

export interface PlayerFrame {
  rpm: number;
  throttle: number;
  speedKmh: number;
  revCut: boolean;
  shifting: boolean;
  squeal: number; // 0..1 tyre slip beyond the grip limit
  interior: boolean;
  camera: THREE.Camera;
  crash: { kind: string; impactKmh: number } | null;
}

export interface AiFrame {
  key: object; // stable identity of the car (its AiCar)
  carId: string;
  pos: THREE.Vector3;
  rpm: number;
  throttle: number;
  siren: boolean;
}

interface AiEngineSlot {
  voice: EngineVoice;
  panner: PannerNode;
  carId: string;
  fade: number;
  wanted: boolean;
}
interface LoopSlot {
  src: AudioBufferSourceNode;
  gain: GainNode;
  panner: PannerNode | null;
}

function profileOf(carId: string, bank: EngineBankDef): EngineProfile {
  return { idle: bank.idle, redline: bank.redline, diesel: bank.diesel, race: carId === "logan_race" };
}

class GameAudio {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private engineBus!: GainNode;
  private worldBus!: GainNode;
  private uiBus!: GainNode;
  private manifest: AudioManifest | null = null;
  private manifestErr: string | null = null;
  private readonly buffers = new Map<string, AudioBuffer>();
  loading: Promise<void> | null = null;
  private ready = false;

  volume = 0.8;
  muted = false;

  // drive state
  private playerCar: string | null = null;
  private driveT = 0;
  private player: EngineVoice | null = null;
  private startPlayed = false;
  private squeal: LoopSlot | null = null;
  private road: LoopSlot | null = null;
  private siren: LoopSlot | null = null;
  sirenOn = false;
  private wasShifting = false;
  private lastCrash: object | null = null;
  private readonly aiEngines = new Map<object, AiEngineSlot>();
  private readonly aiSirens = new Map<object, LoopSlot>();
  private readonly events: string[] = [];
  private readonly camPos = new THREE.Vector3();
  private readonly camFwd = new THREE.Vector3();
  private readonly camUp = new THREE.Vector3();

  constructor() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) ?? "{}");
      if (typeof s.volume === "number") this.volume = Math.min(1, Math.max(0, s.volume));
      if (typeof s.muted === "boolean") this.muted = s.muted;
    } catch {
      // storage blocked: defaults
    }
    // The first real gesture creates/resumes the context (autoplay policy). Capture phase, so it
    // runs before the game's own key/click handlers that may want to play a sound.
    const unlock = () => this.unlock();
    for (const ev of ["pointerdown", "keydown", "touchend"]) window.addEventListener(ev, unlock, { capture: true });
    document.addEventListener("visibilitychange", () => {
      if (!this.ctx) return;
      if (document.hidden) void this.ctx.suspend();
      else if (!this.muted) void this.ctx.resume();
    });
    tuning.onChange((id) => {
      if (id === "audio.engine.pitch" && this.player) this.player.pitchScale = tuning.num("audio.engine.pitch", 1);
      if (id === "audio.cockpit.muffle" && this.player) this.player.muffle = tuning.num("audio.cockpit.muffle", 1);
    });
  }

  private save(): void {
    try {
      localStorage.setItem(STORE, JSON.stringify({ volume: this.volume, muted: this.muted }));
    } catch {
      // ignore
    }
  }

  unlock(): void {
    try {
      if (!this.ctx) {
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx({ latencyHint: "interactive" });
        this.ctx = ctx;
        this.master = ctx.createGain();
        const comp = ctx.createDynamicsCompressor(); // keeps WOT + siren + squeal + crash from clipping
        comp.threshold.value = -10;
        comp.knee.value = 6;
        comp.ratio.value = 4;
        comp.attack.value = 0.004;
        comp.release.value = 0.15;
        this.master.connect(comp).connect(ctx.destination);
        this.engineBus = ctx.createGain();
        this.worldBus = ctx.createGain();
        this.uiBus = ctx.createGain();
        this.engineBus.connect(this.master);
        this.worldBus.connect(this.master);
        this.uiBus.connect(this.master);
        this.uiBus.gain.value = 0.6;
        this.applyVolume();
        this.loading = this.load();
      }
      if (this.ctx.state !== "running" && !this.muted && !document.hidden) void this.ctx.resume();
    } catch (e) {
      console.warn("[audio] unavailable:", e);
    }
  }

  private async load(): Promise<void> {
    const ctx = this.ctx!;
    const base = `${import.meta.env.BASE_URL}assets/audio/`;
    try {
      const res = await fetch(`${base}manifest.json`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.manifest = (await res.json()) as AudioManifest;
    } catch (e) {
      this.manifestErr = String(e);
      console.warn("[audio] no sound files, playing silent:", e);
      return;
    }
    const files = new Set<string>();
    for (const f of Object.values(this.manifest.fx)) files.add(f.file);
    // the player's car first, then the rest (AI cars)
    const order = Object.keys(this.manifest.engines).sort((a, b) => (a === this.playerCar ? -1 : b === this.playerCar ? 1 : 0));
    for (const id of order) for (const g of this.manifest.engines[id].grains) files.add(g.file);
    await Promise.all(
      [...files].map(async (f) => {
        try {
          const r = await fetch(base + f);
          if (!r.ok) return;
          this.buffers.set(f, await ctx.decodeAudioData(await r.arrayBuffer()));
        } catch {
          // a missing or broken file stays silent
        }
      }),
    );
    this.ready = true;
  }

  private applyVolume(): void {
    if (!this.ctx) return;
    const v = this.muted ? 0 : this.volume * this.volume; // perceptual curve
    this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03);
  }

  setVolume(v: number): void {
    this.volume = Math.round(Math.min(1, Math.max(0, v)) * 10) / 10;
    if (this.volume > 0 && this.muted) this.muted = false;
    this.applyVolume();
    this.save();
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    this.applyVolume();
    if (this.ctx && !this.muted && !document.hidden) void this.ctx.resume();
    this.save();
    return this.muted;
  }

  private get live(): boolean {
    return !!this.ctx && this.ready && this.ctx.state === "running";
  }

  private log(e: string): void {
    this.events.push(e);
    if (this.events.length > 12) this.events.shift();
  }

  private oneShot(name: string, opts: { gain?: number; rate?: number; bus?: GainNode; delay?: number; pos?: THREE.Vector3 } = {}): void {
    if (!this.live || !this.manifest) return;
    const fx = this.manifest.fx[name];
    const buf = fx && this.buffers.get(fx.file);
    if (!buf) return;
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = opts.rate ?? 1;
    const g = ctx.createGain();
    g.gain.value = opts.gain ?? 1;
    let node: AudioNode = src.connect(g);
    if (opts.pos) {
      const p = this.makePanner();
      p.positionX.value = opts.pos.x;
      p.positionY.value = opts.pos.y;
      p.positionZ.value = opts.pos.z;
      node = node.connect(p);
    }
    node.connect(opts.bus ?? this.worldBus);
    src.start(ctx.currentTime + (opts.delay ?? 0));
    this.log(name);
  }

  private makePanner(): PannerNode {
    const p = this.ctx!.createPanner();
    p.panningModel = "equalpower"; // cheap enough for mobile
    p.distanceModel = "inverse";
    p.refDistance = 6;
    p.rolloffFactor = 1.1;
    p.maxDistance = 400;
    return p;
  }

  private loop(name: string, bus: GainNode, positional: boolean): LoopSlot | null {
    if (!this.manifest) return null;
    const fx = this.manifest.fx[name];
    const buf = fx && this.buffers.get(fx.file);
    if (!buf) return null;
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const panner = positional ? this.makePanner() : null;
    src.connect(gain);
    (panner ? gain.connect(panner) : gain).connect(bus);
    src.start(ctx.currentTime, Math.random() * buf.duration);
    return { src, gain, panner };
  }

  private stopLoop(l: LoopSlot | null, fade = 0.1): void {
    if (!l || !this.ctx) return;
    const t = this.ctx.currentTime;
    l.gain.gain.cancelScheduledValues(t);
    l.gain.gain.setTargetAtTime(0, t, fade / 3);
    l.src.stop(t + fade + 0.05);
    setTimeout(() => (l.panner ?? l.gain).disconnect(), (fade + 0.2) * 1000);
  }

  // ------------------------------------------------------------------ menu / race cues
  ui(cue: UiCue): void {
    this.oneShot(`ui_${cue}`, { bus: this.uiBus, rate: 0.95 + Math.random() * 0.1 });
  }

  race(cue: RaceCue): void {
    switch (cue) {
      case "count":
        this.oneShot("beep", { bus: this.uiBus, gain: 0.8 });
        break;
      case "go":
        this.oneShot("beep", { bus: this.uiBus, rate: 1.5 });
        this.oneShot("horn", { bus: this.uiBus, gain: 0.7, delay: 0.05 });
        break;
      case "win":
        this.oneShot("win", { bus: this.uiBus, gain: 0.8 });
        break;
      case "lose":
        this.oneShot("lose", { bus: this.uiBus, gain: 0.8 });
        break;
      case "reinforce":
        // more police: a yelp burst from behind
        this.oneShot("horn", { bus: this.worldBus, gain: 0.3, rate: 0.8 });
        break;
    }
    this.log(`race:${cue}`);
  }

  toggleSiren(): boolean {
    this.sirenOn = !this.sirenOn;
    this.log(`siren:${this.sirenOn ? "on" : "off"}`);
    return this.sirenOn;
  }

  // ------------------------------------------------------------------ driving
  startDrive(carId: string): void {
    this.stopDrive();
    this.playerCar = carId;
    this.driveT = 0;
    this.startPlayed = false;
    this.sirenOn = false;
    this.wasShifting = false;
    this.lastCrash = null;
  }

  stopDrive(): void {
    this.player?.dispose(0.25);
    this.player = null;
    this.stopLoop(this.squeal);
    this.stopLoop(this.road);
    this.stopLoop(this.siren);
    this.squeal = this.road = this.siren = null;
    for (const s of this.aiEngines.values()) s.voice.dispose(0.2);
    this.aiEngines.clear();
    for (const s of this.aiSirens.values()) this.stopLoop(s, 0.3);
    this.aiSirens.clear();
    this.playerCar = null;
    this.sirenOn = false;
  }

  driveFrame(dt: number, f: PlayerFrame, ai: readonly AiFrame[]): void {
    this.driveT += dt;
    if (!this.live || !this.manifest || !this.playerCar) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;

    // listener on the drive camera
    f.camera.getWorldPosition(this.camPos);
    this.camFwd.set(0, 0, -1).applyQuaternion(f.camera.getWorldQuaternion(new THREE.Quaternion()));
    this.camUp.set(0, 1, 0).applyQuaternion(f.camera.quaternion);
    const L = ctx.listener;
    if (L.positionX) {
      L.positionX.setTargetAtTime(this.camPos.x, t, 0.02);
      L.positionY.setTargetAtTime(this.camPos.y, t, 0.02);
      L.positionZ.setTargetAtTime(this.camPos.z, t, 0.02);
      L.forwardX.setTargetAtTime(this.camFwd.x, t, 0.02);
      L.forwardY.setTargetAtTime(this.camFwd.y, t, 0.02);
      L.forwardZ.setTargetAtTime(this.camFwd.z, t, 0.02);
      L.upX.setTargetAtTime(this.camUp.x, t, 0.02);
      L.upY.setTargetAtTime(this.camUp.y, t, 0.02);
      L.upZ.setTargetAtTime(this.camUp.z, t, 0.02);
    } else {
      L.setPosition(this.camPos.x, this.camPos.y, this.camPos.z);
      L.setOrientation(this.camFwd.x, this.camFwd.y, this.camFwd.z, this.camUp.x, this.camUp.y, this.camUp.z);
    }

    // player engine: starter first (when the drive just began), then the engine fades in
    const bank = this.manifest.engines[this.playerCar];
    if (bank && !this.player) {
      const fresh = this.driveT < 2;
      if (fresh && !this.startPlayed) {
        this.startPlayed = true;
        this.oneShot(START_SOUND[this.playerCar] ?? "start_generic", { bus: this.engineBus, gain: 0.8, rate: this.playerCar === "logan_police" ? 0.9 : 1 });
      }
      this.player = new EngineVoice(ctx, this.engineBus, bank, this.buffers, profileOf(this.playerCar, bank), { full: true });
      this.player.pitchScale = tuning.num("audio.engine.pitch", 1);
      this.player.muffle = tuning.num("audio.cockpit.muffle", 1);
      this.engineFadeT = fresh ? -0.9 : 0; // let the starter crank before the engine catches
    }
    if (this.player) {
      this.engineFadeT += dt;
      this.player.setLevel(Math.min(1, Math.max(0, this.engineFadeT / 0.35)));
      this.player.update(dt, { rpm: f.rpm, throttle: f.throttle, revCut: f.revCut, interior: f.interior });
    }

    // tyres, road + wind
    if (!this.squeal) this.squeal = this.loop("tyre_squeal", this.worldBus, false);
    if (!this.road) this.road = this.loop("road", this.worldBus, false);
    const sp = f.speedKmh;
    if (this.squeal) {
      const g = f.squeal * Math.min(1, sp / 15) * 0.55 * (f.interior ? 0.6 : 1);
      this.squeal.gain.gain.setTargetAtTime(g, t, 0.04);
      this.squeal.src.playbackRate.setTargetAtTime(0.9 + 0.2 * f.squeal, t, 0.1);
    }
    if (this.road) {
      const g = Math.min(1, Math.pow(sp / 140, 1.5)) * (f.interior ? 0.55 : 0.4);
      this.road.gain.gain.setTargetAtTime(g, t, 0.1);
      this.road.src.playbackRate.setTargetAtTime(0.75 + Math.min(0.6, sp / 300), t, 0.2);
    }

    // gear change: the real gearbox clunk (Duster), louder from the cockpit
    if (f.shifting && !this.wasShifting) {
      const n = 1 + Math.floor(Math.random() * 3);
      this.oneShot(`shift_${n}`, { bus: this.engineBus, gain: f.interior ? 0.55 : 0.2, rate: 0.95 + Math.random() * 0.1 });
    }
    this.wasShifting = f.shifting;

    // crashes
    if (f.crash && f.crash !== this.lastCrash) {
      const v = f.crash.impactKmh;
      const name = v < 25 ? "crash_light" : v < 55 ? "crash_med" : "crash_heavy";
      this.oneShot(name, { gain: Math.min(1, 0.45 + v / 90), rate: 0.92 + Math.random() * 0.16 });
      if ((f.crash.kind === "tree" || f.crash.kind === "lamp" || f.crash.kind === "signal") && v >= 25) {
        this.oneShot("prop_fall", { gain: 0.6, delay: 0.25 });
      }
    }
    this.lastCrash = f.crash;

    // player siren (police Logan): European two-tone
    if (this.sirenOn && !this.siren) this.siren = this.loop("siren_hilo", this.worldBus, false);
    if (!this.sirenOn && this.siren) {
      this.stopLoop(this.siren, 0.4);
      this.siren = null;
    }
    if (this.siren) this.siren.gain.gain.setTargetAtTime(0.35 * tuning.num("audio.siren.gain", 1) * (f.interior ? 0.7 : 1), t, 0.05);

    this.updateAi(dt, ai);
  }
  private engineFadeT = 0;

  private updateAi(dt: number, ai: readonly AiFrame[]): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const cam = this.camPos;
    const byDist = [...ai].sort((a, b) => a.pos.distanceToSquared(cam) - b.pos.distanceToSquared(cam));
    // engines: nearest 4 within 160 m; 0.6 s fades when the set changes
    for (const s of this.aiEngines.values()) s.wanted = false;
    let n = 0;
    for (const a of byDist) {
      if (n >= MAX_AI_ENGINES || a.pos.distanceTo(cam) > 160) break;
      n++;
      let s = this.aiEngines.get(a.key);
      if (!s) {
        const bank = this.manifest!.engines[a.carId];
        if (!bank) continue;
        const panner = this.makePanner();
        panner.connect(this.worldBus);
        const voice = new EngineVoice(ctx, panner, bank, this.buffers, profileOf(a.carId, bank), { full: false });
        s = { voice, panner, carId: a.carId, fade: 0, wanted: true };
        this.aiEngines.set(a.key, s);
      }
      s.wanted = true;
      s.panner.positionX.setTargetAtTime(a.pos.x, t, 0.03);
      s.panner.positionY.setTargetAtTime(a.pos.y + 0.5, t, 0.03);
      s.panner.positionZ.setTargetAtTime(a.pos.z, t, 0.03);
      s.voice.update(dt, { rpm: a.rpm, throttle: a.throttle, revCut: false, interior: false });
    }
    for (const [key, s] of this.aiEngines) {
      s.fade = Math.min(1, Math.max(0, s.fade + (s.wanted ? dt : -dt) / 0.6));
      s.voice.setLevel(0.8 * s.fade);
      if (!s.wanted) {
        const a = ai.find((x) => x.key === key);
        if (a) s.voice.update(dt, { rpm: a.rpm, throttle: a.throttle, revCut: false, interior: false });
        if (s.fade <= 0 || !a) {
          s.voice.dispose(0.1);
          setTimeout(() => s.panner.disconnect(), 400);
          this.aiEngines.delete(key);
        }
      }
    }
    // sirens: the nearest 2 chasing cops within 250 m (a cop is heard before it is seen)
    const want = new Set<object>();
    for (const a of byDist) {
      if (want.size >= MAX_AI_SIRENS) break;
      if (a.siren && a.pos.distanceTo(cam) < 250) want.add(a.key);
    }
    for (const [key, l] of this.aiSirens) {
      if (!want.has(key)) {
        this.stopLoop(l, 0.6);
        this.aiSirens.delete(key);
      }
    }
    for (const a of byDist) {
      if (!want.has(a.key)) continue;
      let l = this.aiSirens.get(a.key);
      if (!l) {
        l = this.loop(this.aiSirens.size % 2 ? "siren_hilo" : "siren_wail", this.worldBus, true) ?? undefined;
        if (!l) continue;
        l.panner!.refDistance = 14; // sirens carry
        this.aiSirens.set(a.key, l);
      }
      l.gain.gain.setTargetAtTime(0.55 * tuning.num("audio.siren.gain", 1), t, 0.2);
      l.panner!.positionX.setTargetAtTime(a.pos.x, t, 0.03);
      l.panner!.positionY.setTargetAtTime(a.pos.y + 1.4, t, 0.03);
      l.panner!.positionZ.setTargetAtTime(a.pos.z, t, 0.03);
    }
  }

  snapshot(): Record<string, unknown> {
    const engineGrains = this.player ? this.player.debug.grains.length : 0;
    return {
      ctx: this.ctx?.state ?? "none",
      ready: this.ready,
      silent: !!this.manifestErr,
      muted: this.muted,
      volume: this.volume,
      buffers: this.buffers.size,
      engine: this.player ? { car: this.playerCar, ...this.player.debug } : null,
      aiEngines: this.aiEngines.size,
      sirens: this.aiSirens.size + (this.siren ? 1 : 0),
      sirenOn: this.sirenOn,
      // voices that are actually sounding (gain > 0): player grains + AI engines + sirens + loops
      voices: engineGrains + this.aiEngines.size * 2 + this.aiSirens.size + (this.siren ? 1 : 0) + (this.road ? 1 : 0) + (this.squeal ? 1 : 0),
      events: [...this.events],
      instances: (globalThis as { __DDR_AUDIO_N__?: number }).__DDR_AUDIO_N__ ?? 0,
    };
  }
}

// One instance per page, also across dev hot reloads (no doubled engine after HMR).
const g = globalThis as { __DDR_AUDIO__?: GameAudio; __DDR_AUDIO_N__?: number };
if (!g.__DDR_AUDIO__) {
  g.__DDR_AUDIO__ = new GameAudio();
  g.__DDR_AUDIO_N__ = (g.__DDR_AUDIO_N__ ?? 0) + 1;
}
export const audio: GameAudio = g.__DDR_AUDIO__;
