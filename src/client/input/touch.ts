// On-screen touch controls (touch & touchpad control style): a floating joystick on the left
// half, drag anywhere else on the right to turn the camera, and a thumb cluster of buttons
// whose labels follow the situation (SHOOT / TACKLE / PUNT ...). Dragging a finger that
// holds Shoot or Pass also turns the camera, so one thumb can charge and aim together.
// Pushing the stick to its edge sprints.
//
// The DOM part feeds InputManager the same raw button bits a keyboard would, so the Simple
// mapping (tap/hold pass, keeper dives, surge/push) applies unchanged.

import { BTN } from '../../sim';

export type TouchAction = 'shoot' | 'pass' | 'jump' | 'slide' | 'push' | 'stance';

/** What the labels depend on. */
export interface TouchContext {
  hasBall: boolean;
  /** Keeper holding the ball in their hands. */
  holding: boolean;
  isGK: boolean;
  opponentHasBall: boolean;
  /** Charging a shot (Pass then curls it). */
  charging: boolean;
}

interface ButtonDef {
  id: TouchAction;
  bit: number;
  /** Diameter, CSS px at scale 1. */
  size: number;
  /** Centre, measured from the bottom-right corner (CSS px at scale 1). */
  right: number;
  bottom: number;
  /** Dragging this button also turns the camera. */
  aim: boolean;
}

export const TOUCH_BUTTONS: readonly ButtonDef[] = [
  { id: 'shoot', bit: BTN.SHOOT, size: 100, right: 82, bottom: 92, aim: true },
  { id: 'pass', bit: BTN.PASS, size: 76, right: 200, bottom: 66, aim: true },
  { id: 'jump', bit: BTN.JUMP, size: 64, right: 172, bottom: 176, aim: false },
  { id: 'slide', bit: BTN.SLIDE, size: 64, right: 78, bottom: 214, aim: false },
  { id: 'push', bit: BTN.PUSH, size: 58, right: 300, bottom: 58, aim: false },
  { id: 'stance', bit: BTN.STANCE, size: 56, right: 274, bottom: 154, aim: false },
];

/** Joystick radius (CSS px at scale 1), dead zone and the push that sprints. */
export const STICK_RADIUS = 62;
export const STICK_DEAD = 0.12;
export const STICK_SPRINT = 0.92;
/** Fraction of the screen width, from the left, where a touch grabs the joystick. */
export const STICK_ZONE = 0.42;
/** Camera radians per CSS px of drag at look speed 1 (pitch is a little slower). */
export const TOUCH_LOOK_K = 0.0058;
export const TOUCH_PITCH_MUL = 0.7;

/** Button text for the situation: [main label, small hint]. */
export function touchLabel(id: TouchAction, c: TouchContext): [string, string] {
  switch (id) {
    case 'shoot':
      if (c.holding) return ['PUNT', ''];
      if (c.hasBall) return ['SHOOT', 'hold'];
      if (c.opponentHasBall) return ['TACKLE', ''];
      return ['SHOOT', 'volley'];
    case 'pass':
      if (c.holding) return ['THROW', ''];
      if (c.charging) return ['CURVE', ''];
      if (c.hasBall) return ['PASS', 'hold: lob'];
      return ['PASS', ''];
    case 'jump':
      return c.hasBall ? ['FLICK', ''] : ['JUMP', ''];
    case 'slide':
      if (c.isGK && !c.hasBall) return ['DIVE', '+stick'];
      return c.hasBall ? ['RAINBOW', ''] : ['SLIDE', ''];
    case 'push':
      return c.hasBall ? ['PUSH', 'surge'] : ['SURGE', ''];
    case 'stance':
      return c.hasBall ? ['CLOSE', 'control'] : ['STANCE', 'hold'];
  }
}

/**
 * Joystick output for a finger offset (screen px; +y is down): forward/right in -1..1 with a
 * dead zone, rescaled so the edge of the dead zone starts from zero. `mag` is the raw push.
 */
export function stickVector(dx: number, dy: number, radius: number, dead = STICK_DEAD): { f: number; r: number; mag: number } {
  const d = Math.hypot(dx, dy);
  if (radius <= 0 || d < 1e-6) return { f: 0, r: 0, mag: 0 };
  const mag = Math.min(1, d / radius);
  if (mag <= dead) return { f: 0, r: 0, mag };
  const out = (mag - dead) / (1 - dead);
  return { f: (-dy / d) * out, r: (dx / d) * out, mag };
}

type Role =
  | { kind: 'stick' }
  | { kind: 'look'; x: number; y: number }
  | { kind: 'button'; def: ButtonDef; x: number; y: number }
  | { kind: 'none' };

export interface TouchCallbacks {
  pause(): void;
  ballCam(): void;
  /** Free Play tools (B / N on a keyboard). */
  practiceBall(): void;
  practiceCross(): void;
}

export class TouchControls {
  readonly root: HTMLElement;
  private readonly base: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly ghost: HTMLElement;
  private readonly buttons = new Map<TouchAction, { el: HTMLElement; label: HTMLElement; sub: HTMLElement; def: ButtonDef; text: string }>();
  private readonly roles = new Map<number, Role>();
  private readonly holders = new Map<TouchAction, number>();
  private stickId = -1;
  private cx = 0;
  private cy = 0;
  private stick = { f: 0, r: 0, mag: 0 };
  private latched = 0;
  private lookDX = 0;
  private lookDY = 0;
  private shown = false;
  private readonly practiceEls: HTMLElement[];
  private practice = false;
  /** Camera turn speed multiplier (settings). */
  lookSpeed = 1;
  private scale = 1;

  constructor(
    parent: HTMLElement,
    private readonly cb: TouchCallbacks,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'touch-ui';
    this.root.style.display = 'none';
    this.ghost = div('t-ghost');
    this.base = div('t-base');
    this.knob = div('t-knob');
    this.base.append(this.knob);
    this.base.style.display = 'none';
    this.root.append(this.ghost, this.base);
    for (const def of TOUCH_BUTTONS) {
      const el = div('t-btn');
      el.dataset.act = def.id;
      const label = div('t-label');
      const sub = div('t-sub');
      el.append(label, sub);
      this.root.append(el);
      this.buttons.set(def.id, { el, label, sub, def, text: '' });
    }
    const pause = div('t-top t-pause');
    pause.dataset.top = 'pause';
    pause.setAttribute('aria-label', 'Pause');
    pause.textContent = 'II';
    const cam = div('t-top t-cam');
    cam.dataset.top = 'cam';
    cam.textContent = 'CAM';
    cam.setAttribute('aria-label', 'Ball camera');
    this.practiceEls = [topButton('t-top t-tool t-ball', 'ball', 'BALL', 'Ball to your feet'), topButton('t-top t-tool t-cross', 'cross', 'CROSS', 'Cross to volley')];
    for (const el of this.practiceEls) el.style.display = 'none';
    this.root.append(pause, cam, ...this.practiceEls);
    this.setScale(1);
    this.root.addEventListener('pointerdown', this.onDown);
    this.root.addEventListener('pointermove', this.onMove);
    this.root.addEventListener('pointerup', this.onUp);
    this.root.addEventListener('pointercancel', this.onUp);
    this.root.addEventListener('lostpointercapture', this.onUp);
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
    parent.append(this.root);
    this.update({ hasBall: false, holding: false, isGK: false, opponentHasBall: false, charging: false });
  }

  get visible(): boolean {
    return this.shown;
  }

  setVisible(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    this.root.style.display = on ? 'block' : 'none';
    if (!on) this.releaseAll();
  }

  /** Free Play: show the BALL / CROSS tool buttons. */
  setPractice(on: boolean): void {
    if (on === this.practice) return;
    this.practice = on;
    for (const el of this.practiceEls) el.style.display = on ? '' : 'none';
  }

  setScale(s: number): void {
    this.scale = s;
    this.root.style.setProperty('--ts', String(s));
    for (const { el, def } of this.buttons.values()) {
      el.style.width = el.style.height = `${def.size * s}px`;
      el.style.right = `${(def.right - def.size / 2) * s}px`;
      el.style.bottom = `${(def.bottom - def.size / 2) * s}px`;
    }
    const r = STICK_RADIUS * s;
    for (const el of [this.base, this.ghost]) el.style.width = el.style.height = `${r * 2}px`;
    this.knob.style.width = this.knob.style.height = `${r * 0.9}px`;
    this.ghost.style.left = `${90 * s}px`;
    this.ghost.style.bottom = `${96 * s}px`;
  }

  /** Refresh the context labels (cheap: only touches the DOM when a label changes). */
  update(c: TouchContext): void {
    for (const [id, b] of this.buttons) {
      const [main, sub] = touchLabel(id, c);
      const text = `${main}|${sub}`;
      if (text === b.text) continue;
      b.text = text;
      b.label.textContent = main;
      b.label.classList.toggle('long', main.length > 6);
      b.sub.textContent = sub;
    }
  }

  // --- Input for InputManager -----------------------------------------------------------

  /** Raw sim bits held by fingers right now (Sprint while the stick is at its edge). */
  heldBits(): number {
    let bits = 0;
    for (const [id, n] of this.holders) if (n > 0) bits |= this.buttons.get(id)!.def.bit;
    if (this.stickId >= 0 && this.stick.mag >= STICK_SPRINT) bits |= BTN.SPRINT;
    return bits;
  }

  /** Presses since the last call (so a tap shorter than a sim tick still counts). */
  takeLatched(): number {
    const b = this.latched;
    this.latched = 0;
    return b;
  }

  /** Joystick: forward/right in -1..1, or null when no finger is on it. */
  move(): { f: number; r: number } | null {
    return this.stickId >= 0 ? { f: this.stick.f, r: this.stick.r } : null;
  }

  /** Camera turn since the last call, in radians (same signs as mouse look). */
  takeLook(): { yaw: number; pitch: number } {
    const k = TOUCH_LOOK_K * this.lookSpeed;
    const out = { yaw: -this.lookDX * k, pitch: -this.lookDY * k * TOUCH_PITCH_MUL };
    this.lookDX = this.lookDY = 0;
    return out;
  }

  // --- Pointer handling -------------------------------------------------------------------

  private onDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse') return;
    e.preventDefault();
    try {
      this.root.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic or already-ended pointers can't be captured; tracking still works.
    }
    const t = e.target as HTMLElement;
    const top = t.closest<HTMLElement>('[data-top]');
    if (top) {
      this.roles.set(e.pointerId, { kind: 'none' });
      const what = top.dataset.top;
      if (what === 'pause') this.cb.pause();
      else if (what === 'ball') this.cb.practiceBall();
      else if (what === 'cross') this.cb.practiceCross();
      else this.cb.ballCam();
      buzz();
      return;
    }
    const btnEl = t.closest<HTMLElement>('[data-act]');
    if (btnEl) {
      const b = this.buttons.get(btnEl.dataset.act as TouchAction)!;
      this.roles.set(e.pointerId, { kind: 'button', def: b.def, x: e.clientX, y: e.clientY });
      this.holders.set(b.def.id, (this.holders.get(b.def.id) ?? 0) + 1);
      this.latched |= b.def.bit;
      b.el.classList.add('on');
      buzz();
      return;
    }
    const w = this.root.clientWidth || window.innerWidth;
    if (e.clientX < w * STICK_ZONE && this.stickId < 0) {
      this.stickId = e.pointerId;
      const r = STICK_RADIUS * this.scale;
      const h = this.root.clientHeight || window.innerHeight;
      this.cx = Math.min(w * STICK_ZONE, Math.max(r + 8, e.clientX));
      this.cy = Math.min(h - r - 8, Math.max(r + 8, e.clientY));
      this.stick = { f: 0, r: 0, mag: 0 };
      this.roles.set(e.pointerId, { kind: 'stick' });
      this.base.style.display = 'block';
      this.ghost.style.display = 'none';
      this.placeStick(e.clientX, e.clientY);
      return;
    }
    this.roles.set(e.pointerId, { kind: 'look', x: e.clientX, y: e.clientY });
  };

  private onMove = (e: PointerEvent): void => {
    const role = this.roles.get(e.pointerId);
    if (!role) return;
    e.preventDefault();
    if (role.kind === 'stick') {
      this.placeStick(e.clientX, e.clientY);
    } else if (role.kind === 'look' || (role.kind === 'button' && role.def.aim)) {
      // Ignore absurd jumps (a finger lifting and landing elsewhere within one event).
      const dx = e.clientX - role.x;
      const dy = e.clientY - role.y;
      if (Math.abs(dx) < 300 && Math.abs(dy) < 300) {
        this.lookDX += dx;
        this.lookDY += dy;
      }
      role.x = e.clientX;
      role.y = e.clientY;
    }
  };

  private onUp = (e: PointerEvent): void => {
    const role = this.roles.get(e.pointerId);
    if (!role) return;
    this.roles.delete(e.pointerId);
    if (role.kind === 'stick') this.resetStick();
    else if (role.kind === 'button') this.releaseButton(role.def.id);
  };

  private placeStick(x: number, y: number): void {
    const r = STICK_RADIUS * this.scale;
    let dx = x - this.cx;
    let dy = y - this.cy;
    const d = Math.hypot(dx, dy);
    // Past the rim the base follows the finger, so turning back never needs a long reach.
    const follow = r * 1.25;
    if (d > follow) {
      this.cx += (dx / d) * (d - follow);
      this.cy += (dy / d) * (d - follow);
      dx = x - this.cx;
      dy = y - this.cy;
    }
    this.stick = stickVector(dx, dy, r);
    const k = Math.min(1, r / Math.max(1e-6, Math.hypot(dx, dy)));
    this.base.style.transform = `translate(${(this.cx - r).toFixed(1)}px, ${(this.cy - r).toFixed(1)}px)`;
    this.knob.style.transform = `translate(-50%, -50%) translate(${(dx * k).toFixed(1)}px, ${(dy * k).toFixed(1)}px)`;
    this.base.classList.toggle('sprint', this.stick.mag >= STICK_SPRINT);
  }

  private resetStick(): void {
    this.stickId = -1;
    this.stick = { f: 0, r: 0, mag: 0 };
    this.base.style.display = 'none';
    this.ghost.style.display = '';
    this.base.classList.remove('sprint');
  }

  private releaseButton(id: TouchAction): void {
    const n = Math.max(0, (this.holders.get(id) ?? 0) - 1);
    this.holders.set(id, n);
    if (n === 0) this.buttons.get(id)!.el.classList.remove('on');
  }

  private releaseAll(): void {
    this.roles.clear();
    this.holders.clear();
    for (const b of this.buttons.values()) b.el.classList.remove('on');
    this.resetStick();
    this.latched = 0;
    this.lookDX = this.lookDY = 0;
  }
}

function topButton(cls: string, what: string, text: string, label: string): HTMLElement {
  const el = div(cls);
  el.dataset.top = what;
  el.textContent = text;
  el.setAttribute('aria-label', label);
  return el;
}

function div(cls: string): HTMLElement {
  const el = document.createElement('div');
  el.className = cls;
  return el;
}

/** A tiny vibration on press where the device supports it (Android); silent elsewhere. */
function buzz(): void {
  try {
    navigator.vibrate?.(8);
  } catch {
    // Not allowed here.
  }
}
