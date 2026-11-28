// Input: keyboard + gamepad -> Controls; also edge-triggered key presses (GAME_SPEC §2 stage 1).

export interface Controls {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1..1 (dead zone applied; pad curve applied)
  handbrake: boolean;
  lookX: number; // -1 (left) .. +1 (right)
  lookBack: boolean;
}

export class Input {
  private keys = new Set<string>();
  private justPressedKeys = new Set<string>();
  private released = new Set<string>();
  private gamepadIndex: number | null = null;
  private prevViewBtn = false;
  private touchAxes = { steer: 0, throttle: 0, brake: 0 };

  constructor() {
    window.addEventListener("keydown", (ev) => {
      if (ev.repeat) return;
      this.keys.add(ev.code);
      this.justPressedKeys.add(ev.code);
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(ev.code)) ev.preventDefault();
    });
    window.addEventListener("keyup", (ev) => {
      this.keys.delete(ev.code);
      this.released.add(ev.code);
    });
    window.addEventListener("blur", () => {
      this.keys.clear();
      this.setTouchAxes(0, 0, 0);
    });
    window.addEventListener("gamepadconnected", (ev) => {
      this.gamepadIndex = (ev as GamepadEvent).gamepad.index;
      console.log(`[input] gamepad connected: ${(ev as GamepadEvent).gamepad.id}`);
    });
    window.addEventListener("gamepaddisconnected", () => {
      this.gamepadIndex = null;
    });
  }

  private axisDead(x: number): number {
    const dz = 0.05;
    if (Math.abs(x) < dz) return 0;
    const y = (Math.abs(x) - dz) / (1 - dz);
    return Math.sign(x) * Math.pow(y, 1.6); // pad curve from GAME_SPEC §2
  }

  private getGamepad(): Gamepad | null {
    const pads = navigator.getGamepads?.() ?? [];
    return (this.gamepadIndex != null ? pads[this.gamepadIndex] : pads.find((p) => p != null)) ?? null;
  }

  setTouchAxes(steer: number, throttle: number, brake: number): void {
    this.touchAxes.steer = Math.max(-1, Math.min(1, steer));
    this.touchAxes.throttle = Math.max(0, Math.min(1, throttle));
    this.touchAxes.brake = Math.max(0, Math.min(1, brake));
  }

  controls(): Controls {
    let steer = 0;
    let throttle = 0;
    let brake = 0;
    let handbrake = false;
    let lookX = 0;
    let lookBack = false;

    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) steer -= 1;
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) steer += 1;
    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) throttle = 1;
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) brake = 1;
    if (this.keys.has("Space")) handbrake = true;
    if (this.keys.has("KeyQ")) lookX -= 1;
    if (this.keys.has("KeyE")) lookX += 1;
    if (this.keys.has("KeyX")) lookBack = true;

    if (Math.abs(this.touchAxes.steer) > Math.abs(steer)) steer = this.touchAxes.steer;
    if (this.touchAxes.throttle > throttle) throttle = this.touchAxes.throttle;
    if (this.touchAxes.brake > brake) brake = this.touchAxes.brake;

    const pad = this.getGamepad();
    if (pad) {
      const st = this.axisDead(pad.axes[0] ?? 0);
      if (Math.abs(st) > Math.abs(steer)) steer = st;
      const trig = pad.buttons[7]?.value ?? 0; // right trigger
      const brakeBtn = pad.buttons[6]?.value ?? 0; // left trigger
      if (trig > 0) throttle = Math.max(throttle, trig);
      if (brakeBtn > 0) brake = Math.max(brake, brakeBtn);
      if (pad.buttons[0]?.pressed) handbrake = true; // A
      const rx = pad.axes[2] ?? 0;
      if (Math.abs(rx) > 0.15 && Math.abs(rx) > Math.abs(lookX)) lookX = rx;
      if ((pad.axes[3] ?? 0) > 0.6 || pad.buttons[11]?.pressed) lookBack = true;
    }

    return { throttle, brake, steer, handbrake, lookX, lookBack };
  }

  /** Edge-triggered camera cycle (KeyC or gamepad Y/View button). */
  cameraCyclePressed(): boolean {
    let triggered = this.pressed("KeyC");
    const pad = this.getGamepad();
    const viewDown = !!(pad && (pad.buttons[3]?.pressed || pad.buttons[8]?.pressed));
    if (viewDown && !this.prevViewBtn) triggered = true;
    this.prevViewBtn = viewDown;
    return triggered;
  }

  /** True once per press; call from the code that consumes the key. */
  pressed(code: string): boolean {
    return this.justPressedKeys.delete(code);
  }

  /** Consume every key press of this frame (keeps pressed() frame-accurate). */
  endFrame(): void {
    this.justPressedKeys.clear();
    this.released.clear();
  }

  isDown(code: string): boolean {
    return this.keys.has(code);
  }
}
