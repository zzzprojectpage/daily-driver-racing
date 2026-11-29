// Mobile controls: an analog virtual joystick (smooth gas / brake / steering), handbrake,
// camera and look-back buttons, and a top row for the map, reverse, next start, restart,
// fullscreen and the menu.

export type Device = "pc" | "mobile";
const STORAGE_KEY = "ddr.device";

function key(code: string, down: boolean): void {
  window.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", { code, key: code, bubbles: true }));
}

function tap(code: string): void {
  key(code, true);
  // release on the next frame so the game sees one press
  requestAnimationFrame(() => key(code, false));
}

function mapAxis(v: number, dz = 0.1, full = 0.72): number {
  const a = Math.abs(v);
  if (a <= dz) return 0;
  return Math.sign(v) * Math.min(1, (a - dz) / (full - dz));
}

export class TouchControls {
  private device: Device;
  private readonly root: HTMLElement;
  private readonly joy: HTMLElement;
  private readonly knob: HTMLElement;
  private joyPointer: number | null = null;
  private readonly heldButtons = new Set<string>();

  constructor(
    private readonly app: HTMLElement,
    private readonly onChange: (d: Device) => void = () => {},
    private readonly onStick: (steer: number, throttle: number, brake: number) => void = () => {},
  ) {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(STORAGE_KEY);
    } catch {
      saved = null;
    }
    const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    this.device = saved === "pc" || saved === "mobile" ? saved : coarse ? "mobile" : "pc";

    this.root = document.createElement("div");
    this.root.id = "touch";
    this.root.innerHTML = `
      <div class="t-top">
        <button data-tap="Escape" title="Car select">✕</button>
        <button data-tap="Enter" title="Restart">↻</button>
        <button data-tap="KeyT" title="Next start">⇥</button>
        <button data-tap="KeyR" title="Reverse gear">R</button>
        <button data-tap="KeyN" title="Map on/off">Map</button>
        <button data-tap="KeyB" title="Sound on/off">♪</button>
        <button data-tap="KeyV" title="Siren (police car)">SIREN</button>
        <button data-full title="Fullscreen">⛶</button>
      </div>
      <div class="t-joy" aria-label="Joystick">
        <div class="t-joy-ring"></div>
        <span class="t-joy-mark up">▲</span>
        <span class="t-joy-mark down">▼</span>
        <span class="t-joy-mark left">◀</span>
        <span class="t-joy-mark right">▶</span>
        <div class="t-joy-knob"></div>
      </div>
      <div class="t-right">
        <button class="t-small" data-tap="KeyC">CAM</button>
        <button class="t-small" data-hold="KeyX">LOOK<br>BACK</button>
        <button class="t-big" data-hold="Space">HAND<br>BRAKE</button>
      </div>`;
    app.appendChild(this.root);

    // hold buttons: key down while touched
    this.root.querySelectorAll<HTMLElement>("[data-hold]").forEach((b) => {
      const code = b.dataset.hold!;
      const down = (e: PointerEvent) => {
        e.preventDefault();
        b.setPointerCapture(e.pointerId);
        b.classList.add("on");
        this.heldButtons.add(code);
        key(code, true);
      };
      const up = () => {
        if (!b.classList.contains("on")) return;
        b.classList.remove("on");
        this.heldButtons.delete(code);
        key(code, false);
      };
      b.addEventListener("pointerdown", down);
      b.addEventListener("pointerup", up);
      b.addEventListener("pointercancel", up);
      b.addEventListener("lostpointercapture", up);
    });
    // tap buttons: one key press
    this.root.querySelectorAll<HTMLElement>("[data-tap]").forEach((b) => {
      b.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        tap(b.dataset.tap!);
      });
    });
    this.root.querySelector<HTMLElement>("[data-full]")!.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      if (document.fullscreenElement) void document.exitFullscreen?.();
      else void document.documentElement.requestFullscreen?.().catch(() => {});
    });

    // Virtual analog joystick: smooth throttle/brake on Y, steering on X
    this.joy = this.root.querySelector<HTMLElement>(".t-joy")!;
    this.knob = this.joy.querySelector<HTMLElement>(".t-joy-knob")!;

    const updateStick = (clientX: number, clientY: number) => {
      const r = this.joy.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const maxR = Math.max(1, (r.width - this.knob.offsetWidth) / 2);
      const dx = clientX - cx;
      const dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      const scale = dist > maxR ? maxR / dist : 1;
      const kx = dx * scale;
      const ky = dy * scale;

      this.knob.style.transform = `translate3d(${kx.toFixed(1)}px, ${ky.toFixed(1)}px, 0)`;

      const nx = kx / maxR;
      const ny = ky / maxR;
      const rawSteer = mapAxis(nx);
      const steer = Math.sign(rawSteer) * Math.pow(Math.abs(rawSteer), 1.35);
      const yAxis = mapAxis(-ny);
      const throttle = yAxis > 0 ? yAxis : 0;
      const brake = yAxis < 0 ? -yAxis : 0;

      this.joy.querySelector(".up")!.classList.toggle("on", throttle > 0.05);
      this.joy.querySelector(".down")!.classList.toggle("on", brake > 0.05);
      this.joy.querySelector(".left")!.classList.toggle("on", steer < -0.05);
      this.joy.querySelector(".right")!.classList.toggle("on", steer > 0.05);

      this.onStick(steer, throttle, brake);
    };

    this.joy.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      if (this.joyPointer !== null) return;
      this.joyPointer = e.pointerId;
      this.joy.setPointerCapture(e.pointerId);
      this.joy.classList.add("active");
      updateStick(e.clientX, e.clientY);
    });
    this.joy.addEventListener("pointermove", (e) => {
      if (e.pointerId !== this.joyPointer) return;
      updateStick(e.clientX, e.clientY);
    });
    const endStick = (e: PointerEvent) => {
      if (e.pointerId !== this.joyPointer) return;
      this.resetStick();
    };
    this.joy.addEventListener("pointerup", endStick);
    this.joy.addEventListener("pointercancel", endStick);
    this.joy.addEventListener("lostpointercapture", endStick);

    // no page scroll, zoom or long-press menu while playing
    this.root.addEventListener("contextmenu", (e) => e.preventDefault());

    this.apply();
  }

  get current(): Device {
    return this.device;
  }

  set(d: Device): void {
    this.device = d;
    try {
      localStorage.setItem(STORAGE_KEY, d);
    } catch {
      // ignore storage errors in restricted contexts
    }
    this.apply();
  }

  private resetStick(): void {
    this.joyPointer = null;
    this.joy.classList.remove("active");
    this.knob.style.transform = "translate3d(0, 0, 0)";
    this.joy.querySelectorAll(".t-joy-mark.on").forEach((m) => m.classList.remove("on"));
    this.onStick(0, 0, 0);
  }

  /** Let go of everything (leaving drive mode). */
  releaseAll(): void {
    this.resetStick();
    for (const code of this.heldButtons) key(code, false);
    this.heldButtons.clear();
    this.root.querySelectorAll(".on").forEach((b) => b.classList.remove("on"));
  }

  private apply(): void {
    this.app.classList.toggle("mobile", this.device === "mobile");
    this.releaseAll();
    this.onChange(this.device);
  }
}
