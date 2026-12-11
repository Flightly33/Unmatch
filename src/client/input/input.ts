// Keyboard / mouse (pointer lock) / gamepad input. Produces the sim's PlayerInput each tick:
// camera-relative movement, the camera aim ray, and a held-button mask. Presses shorter
// than a sim tick are latched so quick taps are never lost between fixed steps.

import { BTN, type PlayerInput } from '../../sim';
import { ACTIONS, ACTION_ORDER, GAMEPAD, type ActionName, type Bindings, type ControlScheme } from './bindings';
import { CurveGate, SimpleMapper, type InputContext } from './simple';

export interface LookDelta {
  yaw: number;
  pitch: number;
}

export type { InputContext };

export class InputManager {
  private readonly held = new Set<string>();
  private codeToActions = new Map<string, ActionName[]>();
  private latched = 0;
  private padHeldBits = 0;
  private padPrev: boolean[] = [];
  private mouseDX = 0;
  private mouseDY = 0;
  private padMoveX = 0;
  private padMoveY = 0;
  /** One-shot client actions (ball cam toggle, pause), consumed by the app. */
  private readonly oneShots = new Set<string>();
  enabled = false;
  mouseSensitivity = 1;
  /** Send the shift-lock bit: the body faces the camera. */
  shiftLock = true;
  padSensitivity = 1;
  invertY = false;
  /** Set while a rebinding prompt is open so keys are captured there instead. */
  captureHandler: ((code: string) => void) | null = null;
  gamepadConnected = false;
  scheme: ControlScheme = 'simple';
  private readonly simple = new SimpleMapper();
  private readonly curve = new CurveGate();
  private prevRaw = 0;

  private freeMouse = false;
  private freeActive = false;
  private everLocked = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    bindings: Bindings,
  ) {
    this.setBindings(bindings);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('mousedown', this.onMouseDown);
    document.addEventListener('mouseup', this.onMouseUp);
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('pointerlockchange', () => {
      if (this.pointerLocked) this.everLocked = true;
    });
    document.addEventListener('pointerlockerror', () => this.lockFailed());
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('gamepadconnected', () => (this.gamepadConnected = true));
    window.addEventListener('gamepaddisconnected', () => (this.gamepadConnected = this.findPad() !== null));
  }

  setBindings(b: Bindings): void {
    const m = new Map<string, ActionName[]>();
    for (const a of ACTION_ORDER) {
      for (const code of b[a]) {
        const list = m.get(code) ?? [];
        list.push(a);
        m.set(code, list);
      }
    }
    this.codeToActions = m;
  }

  get pointerLocked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  /**
   * True while the mouse steers the camera: pointer lock, or the free-mouse fallback used when
   * the game is embedded in a page (e.g. a Google Sites iframe) that does not allow pointer lock.
   */
  get mouseActive(): boolean {
    return this.pointerLocked || (this.freeMouse && this.freeActive);
  }

  /** Pointer lock is unavailable here, so the camera follows ordinary mouse movement. */
  get freeMouseMode(): boolean {
    return this.freeMouse;
  }

  requestPointerLock(): void {
    if (this.freeMouse) {
      this.freeActive = true;
      return;
    }
    if (this.pointerLocked) return;
    try {
      const r = this.canvas.requestPointerLock() as unknown;
      if (r instanceof Promise) r.catch(() => this.lockFailed());
    } catch {
      this.lockFailed();
    }
  }

  exitPointerLock(): void {
    this.freeActive = false;
    if (this.pointerLocked) document.exitPointerLock();
  }

  /**
   * A refused lock right after Esc is a normal browser cooldown (the app shows click-to-play).
   * Refused inside an embed before it ever worked means the frame forbids it: fall back.
   */
  private lockFailed(): void {
    if (this.everLocked || window.self === window.top || this.freeMouse) return;
    this.freeMouse = true;
    this.freeActive = true;
  }

  private isTyping(e: Event): boolean {
    const t = e.target as HTMLElement | null;
    return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  }

  private press(code: string): void {
    if (this.held.has(code)) return;
    this.held.add(code);
    for (const a of this.codeToActions.get(code) ?? []) {
      this.latched |= ACTIONS[a].bit;
      if (a === 'ballCam') this.oneShots.add('ballCam');
    }
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.captureHandler) {
      e.preventDefault();
      this.captureHandler(e.code);
      return;
    }
    if (this.isTyping(e)) return;
    if (e.code === 'Escape') {
      this.oneShots.add('pause');
      return;
    }
    if (!this.enabled) return;
    if (this.codeToActions.has(e.code) || e.code === 'Tab') e.preventDefault();
    if (e.repeat) return;
    if (e.code === 'KeyB') this.oneShots.add('practiceBall');
    if (e.code === 'KeyN') this.oneShots.add('practiceCross');
    if (e.code === 'KeyH') this.oneShots.add('toggleHelp');
    this.press(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.held.delete(e.code);
  };

  private onBlur = (): void => {
    this.held.clear();
    this.freeActive = false;
  };

  private onMouseDown = (e: MouseEvent): void => {
    const code = `Mouse${e.button}`;
    if (this.captureHandler) {
      e.preventDefault();
      this.captureHandler(code);
      return;
    }
    if (!this.enabled || !this.mouseActive) return;
    e.preventDefault();
    this.press(code);
  };

  private onMouseUp = (e: MouseEvent): void => {
    this.held.delete(`Mouse${e.button}`);
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.enabled || !this.mouseActive) return;
    // Ignore absurd spikes some browsers emit when locking.
    if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
    this.mouseDX += e.movementX;
    this.mouseDY += e.movementY;
  };

  consume(name: string): boolean {
    return this.oneShots.delete(name);
  }

  private findPad(): Gamepad | null {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }

  /** Call once per rendered frame: polls the gamepad and returns camera look deltas. */
  poll(dt: number): LookDelta {
    const k = 0.0022 * this.mouseSensitivity;
    let yaw = -this.mouseDX * k;
    let pitch = -this.mouseDY * k * (this.invertY ? -1 : 1);
    this.mouseDX = 0;
    this.mouseDY = 0;

    const pad = this.findPad();
    this.gamepadConnected = pad !== null;
    this.padHeldBits = 0;
    this.padMoveX = this.padMoveY = 0;
    if (pad && this.enabled) {
      const dz = (x: number, y: number): [number, number] => {
        const m = Math.hypot(x, y);
        if (m < 0.16) return [0, 0];
        const s = Math.min(1, (m - 0.16) / 0.84) / m;
        return [x * s, y * s];
      };
      const [mx, my] = dz(pad.axes[0] ?? 0, pad.axes[1] ?? 0);
      const [lx, ly] = dz(pad.axes[2] ?? 0, pad.axes[3] ?? 0);
      this.padMoveX = mx;
      this.padMoveY = my;
      // Response curve: precise near centre, fast at the edge.
      const curve = (v: number): number => Math.sign(v) * v * v;
      yaw -= curve(lx) * 3.0 * this.padSensitivity * dt;
      pitch -= curve(ly) * 2.0 * this.padSensitivity * dt * (this.invertY ? -1 : 1);
      const btn = (i: number): boolean => {
        const b = pad.buttons[i];
        return !!b && (b.pressed || b.value > 0.4);
      };
      const map: [number, number][] = [
        [GAMEPAD.shoot, BTN.SHOOT],
        [GAMEPAD.pass, BTN.PASS],
        // Simple lobs with a held RB, so LB is just stance / close control there.
        [GAMEPAD.lobOrStance, this.scheme === 'simple' ? BTN.STANCE : BTN.LOB | BTN.STANCE],
        [GAMEPAD.stance, BTN.STANCE],
        [GAMEPAD.sprint, BTN.SPRINT],
        [GAMEPAD.jump, BTN.JUMP],
        [GAMEPAD.slide, BTN.SLIDE],
        [GAMEPAD.push, BTN.PUSH],
        [GAMEPAD.dive, BTN.DIVE],
        [GAMEPAD.dash, BTN.DASH],
        [GAMEPAD.tackle, BTN.TACKLE],
      ];
      for (const [i, bit] of map) {
        const on = btn(i);
        if (on) this.padHeldBits |= bit;
        if (on && !this.padPrev[i]) this.latched |= bit;
      }
      for (const i of [GAMEPAD.ballCam, GAMEPAD.pause]) {
        const on = btn(i);
        if (on && !this.padPrev[i]) this.oneShots.add(i === GAMEPAD.pause ? 'pause' : 'ballCam');
      }
      this.padPrev = pad.buttons.map((b) => b.pressed || b.value > 0.4);
    }
    return { yaw, pitch };
  }

  private heldBits(): number {
    let bits = 0;
    for (const code of this.held) {
      for (const a of this.codeToActions.get(code) ?? []) bits |= ACTIONS[a].bit;
    }
    return bits | this.padHeldBits;
  }

  private axis(pos: ActionName, neg: ActionName): number {
    let v = 0;
    for (const code of this.held) {
      const acts = this.codeToActions.get(code);
      if (!acts) continue;
      if (acts.includes(pos)) v += 1;
      if (acts.includes(neg)) v -= 1;
    }
    return Math.max(-1, Math.min(1, v));
  }

  /**
   * Fill the sim input for one tick. camYaw: camera heading; aim: camera ray.
   * Clears latched presses (so a tap shows up for exactly one tick at minimum).
   */
  fill(
    inp: PlayerInput,
    camYaw: number,
    aimO: { x: number; y: number; z: number },
    aimD: { x: number; y: number; z: number },
    ctx?: InputContext,
  ): void {
    if (!this.enabled) {
      inp.moveX = inp.moveZ = 0;
      inp.buttons = 0;
      this.latched = 0;
      this.simple.reset();
      this.curve.reset();
      this.prevRaw = 0;
      return;
    }
    let f = this.axis('forward', 'back');
    let r = this.axis('right', 'left');
    if (this.padMoveX !== 0 || this.padMoveY !== 0) {
      f = -this.padMoveY;
      r = this.padMoveX;
    }
    const m = Math.hypot(f, r);
    if (m > 1) {
      f /= m;
      r /= m;
    }
    const fx = Math.sin(camYaw);
    const fz = Math.cos(camYaw);
    // Right of heading (yaw 0 = +Z) is -X.
    const rx = -fz;
    const rz = fx;
    inp.moveX = fx * f + rx * r;
    inp.moveZ = fz * f + rz * r;
    inp.aimOX = aimO.x;
    inp.aimOY = aimO.y;
    inp.aimOZ = aimO.z;
    inp.aimDX = aimD.x;
    inp.aimDY = aimD.y;
    inp.aimDZ = aimD.z;
    const held = this.heldBits() | this.latched;
    const raw = this.curve.map(held, this.prevRaw);
    this.prevRaw = held;
    inp.buttons = this.scheme === 'simple' && ctx ? this.simple.map(raw, ctx) : raw;
    if (this.shiftLock) inp.buttons |= BTN.LOCK;
    this.latched = 0;
  }


  /** Is a button for this action currently held (for HUD hints). */
  isHeld(a: ActionName): boolean {
    return (this.heldBits() & ACTIONS[a].bit) !== 0;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('mousedown', this.onMouseDown);
    document.removeEventListener('mouseup', this.onMouseUp);
    document.removeEventListener('mousemove', this.onMouseMove);
  }
}
