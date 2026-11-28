// Driving HUD in DOM: speed km/h, gear, rpm bar (GAME_SPEC §8).

export class Hud {
  private root: HTMLElement;
  private speedEl: HTMLElement;
  private gearEl: HTMLElement;
  private rpmFill: HTMLElement;
  private hintEl: HTMLElement;
  private lastShown = -1;

  constructor(parent: HTMLElement) {
    this.root = document.createElement("div");
    this.root.id = "hud";
    this.root.innerHTML = `
      <div class="hud-right">
        <div class="hud-gear" id="hud-gear">N</div>
        <div class="hud-speed"><span id="hud-speed">0</span><span class="hud-unit">km/h</span></div>
        <div class="hud-rpm"><div class="hud-rpm-fill" id="hud-rpm-fill"></div></div>
      </div>
      <div class="hud-hint" id="hud-hint">W/↑ gas · S/↓ brake, hold to reverse · A D steer · Space handbrake · T next start · N map · C camera · mouse / Q E X look (stopped: drag to look around) · Esc car select</div>
    `;
    parent.appendChild(this.root);
    this.speedEl = this.root.querySelector("#hud-speed")!;
    this.gearEl = this.root.querySelector("#hud-gear")!;
    this.rpmFill = this.root.querySelector("#hud-rpm-fill")!;
    this.hintEl = this.root.querySelector("#hud-hint")!;
  }

  set(visible: boolean): void {
    this.root.style.display = visible ? "" : "none";
  }

  showHint(text: string): void {
    this.hintEl.textContent = text;
  }

  update(speedKmh: number, gear: string, rpm: number, redline: number): void {
    const s = Math.round(speedKmh);
    if (s !== this.lastShown) {
      this.speedEl.textContent = String(s);
      this.lastShown = s;
    }
    this.gearEl.textContent = gear;
    const frac = Math.min(1, Math.max(0, rpm / redline));
    this.rpmFill.style.width = `${(frac * 100).toFixed(1)}%`;
    this.rpmFill.classList.toggle("red", frac > 0.9);
  }

  destroy(): void {
    this.root.remove();
  }
}
