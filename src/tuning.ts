// Tune panel (GAME_SPEC §10): fetch public/tuning.json, apply values live.
export type TuningValue = number | boolean;

type Listener = (id: string, value: TuningValue) => void;

class Tuning {
  private values = new Map<string, TuningValue>();
  private listeners: Listener[] = [];

  async load(): Promise<void> {
    const res = await fetch(`${import.meta.env.BASE_URL}tuning.json`);
    if (!res.ok) throw new Error(`tuning.json: HTTP ${res.status}`);
    const doc = (await res.json()) as { schemaVersion: number; values: { id: string; value: TuningValue }[] };
    for (const v of doc.values) this.values.set(v.id, v.value);
    console.log(`[tuning] loaded ${this.values.size} values`);
  }

  get(id: string): TuningValue | undefined {
    return this.values.get(id);
  }

  num(id: string, fallback: number): number {
    const v = this.values.get(id);
    return typeof v === "number" ? v : fallback;
  }

  bool(id: string, fallback: boolean): boolean {
    const v = this.values.get(id);
    return typeof v === "boolean" ? v : fallback;
  }

  set(id: string, value: TuningValue): void {
    this.values.set(id, value);
    for (const l of this.listeners) l(id, value);
  }

  onChange(listener: Listener): void {
    this.listeners.push(listener);
  }
}

export const tuning = new Tuning();

declare global {
  interface Window {
    __OHMYGAME_TUNING__?: { set(id: string, value: TuningValue): void };
  }
}
window.__OHMYGAME_TUNING__ = {
  set: (id, value) => tuning.set(id, value),
};
