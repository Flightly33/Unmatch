import { describe, expect, it } from 'vitest';
import { STICK_DEAD, TOUCH_BUTTONS, stickVector, touchLabel, type TouchContext } from '../../src/client/input/touch';
import {
  ACTION_ORDER,
  DEFAULT_BINDINGS,
  DEFAULT_TOUCHPAD_BINDINGS,
  RESERVED_CODES,
  TOUCHPAD_ACTIONS,
  isContextScheme,
  schemeActions,
} from '../../src/client/input/bindings';
import { activeControls, effectiveControlStyle, sanitizeSettings } from '../../src/client/settings';
import { BTN } from '../../src/sim/types';

const ctx = (o: Partial<TouchContext> = {}): TouchContext => ({ hasBall: false, holding: false, isGK: false, opponentHasBall: false, charging: false, ...o });

describe('touch joystick', () => {
  it('has a dead zone, then ramps from zero to full at the rim', () => {
    expect(stickVector(0, 0, 60)).toEqual({ f: 0, r: 0, mag: 0 });
    const tiny = stickVector(60 * STICK_DEAD * 0.9, 0, 60);
    expect(tiny.f).toBe(0);
    expect(tiny.r).toBe(0);
    const justOut = stickVector(60 * (STICK_DEAD + 0.02), 0, 60);
    expect(justOut.r).toBeGreaterThan(0);
    expect(justOut.r).toBeLessThan(0.05);
    const full = stickVector(0, -60, 60);
    expect(full.f).toBeCloseTo(1);
    expect(full.r).toBeCloseTo(0);
    expect(full.mag).toBe(1);
    // Past the rim it stays at full strength.
    expect(stickVector(200, 0, 60).r).toBeCloseTo(1);
  });

  it('screen up is forward and screen right is right', () => {
    const v = stickVector(30, 30, 60);
    expect(v.f).toBeLessThan(0); // dragging down = backward
    expect(v.r).toBeGreaterThan(0);
    expect(Math.hypot(v.f, v.r)).toBeLessThanOrEqual(1 + 1e-9);
  });
});

describe('touch buttons', () => {
  it('labels follow the situation', () => {
    expect(touchLabel('shoot', ctx({ hasBall: true }))[0]).toBe('SHOOT');
    expect(touchLabel('shoot', ctx({ opponentHasBall: true }))[0]).toBe('TACKLE');
    expect(touchLabel('shoot', ctx({ hasBall: true, holding: true, isGK: true }))[0]).toBe('PUNT');
    expect(touchLabel('pass', ctx({ hasBall: true, charging: true }))[0]).toBe('CURVE');
    expect(touchLabel('pass', ctx({ hasBall: true, holding: true }))[0]).toBe('THROW');
    expect(touchLabel('slide', ctx({ isGK: true }))[0]).toBe('DIVE');
    expect(touchLabel('slide', ctx({ hasBall: true }))[0]).toBe('RAINBOW');
    expect(touchLabel('slide', ctx())[0]).toBe('SLIDE');
    expect(touchLabel('push', ctx({ hasBall: true }))[0]).toBe('PUSH');
    expect(touchLabel('stance', ctx({ hasBall: true }))[0]).toBe('CLOSE');
    expect(touchLabel('jump', ctx({ hasBall: true }))[0]).toBe('FLICK');
  });

  it('every button sends a distinct sim button and none overlap on screen', () => {
    const bits = TOUCH_BUTTONS.map((b) => b.bit);
    expect(new Set(bits).size).toBe(bits.length);
    expect(bits).toContain(BTN.SHOOT);
    expect(bits).toContain(BTN.PASS);
    for (let i = 0; i < TOUCH_BUTTONS.length; i++) {
      for (let j = i + 1; j < TOUCH_BUTTONS.length; j++) {
        const a = TOUCH_BUTTONS[i]!;
        const b = TOUCH_BUTTONS[j]!;
        const d = Math.hypot(a.right - b.right, a.bottom - b.bottom);
        expect(d, `${a.id} vs ${b.id}`).toBeGreaterThan((a.size + b.size) / 2 + 4);
      }
    }
  });
});

describe('touchpad key layout', () => {
  it('binds every listed action, uses no key twice and avoids reserved keys', () => {
    const seen = new Map<string, string>();
    for (const a of ACTION_ORDER) {
      for (const code of DEFAULT_TOUCHPAD_BINDINGS[a]) {
        expect(RESERVED_CODES.has(code)).toBe(false);
        expect(seen.has(code), `${code} bound to ${seen.get(code)} and ${a}`).toBe(false);
        seen.set(code, a);
      }
    }
    for (const a of TOUCHPAD_ACTIONS) expect(DEFAULT_TOUCHPAD_BINDINGS[a].length, a).toBeGreaterThan(0);
    // Shooting and passing work from the keyboard, so the trackpad never has to click.
    expect(DEFAULT_TOUCHPAD_BINDINGS.shoot[0]).toBe('Space');
    expect(DEFAULT_TOUCHPAD_BINDINGS.pass[0]).toBe('KeyE');
    // No Ctrl: Ctrl+W would close the tab mid-match.
    expect([...seen.keys()].some((c) => c.startsWith('Control'))).toBe(false);
  });

  it('arrows turn the camera in the touchpad layout and move in the legacy one', () => {
    expect(DEFAULT_TOUCHPAD_BINDINGS.lookLeft).toContain('ArrowLeft');
    expect(DEFAULT_BINDINGS.left).toContain('ArrowLeft');
    expect(DEFAULT_BINDINGS.lookLeft).toEqual([]);
    expect(schemeActions('advanced')).not.toContain('lookLeft');
    expect(schemeActions('touchpad')).toContain('lookLeft');
    expect(isContextScheme('touchpad')).toBe(true);
    expect(isContextScheme('simple')).toBe(true);
    expect(isContextScheme('advanced')).toBe(false);
  });
});

describe('control style setting', () => {
  it('defaults to auto: touch on touch screens, legacy otherwise', () => {
    const s = sanitizeSettings(null);
    expect(s.controlStyle).toBe('auto');
    expect(effectiveControlStyle(s, true)).toBe('touch');
    expect(effectiveControlStyle(s, false)).toBe('legacy');
    expect(effectiveControlStyle({ controlStyle: 'legacy' }, true)).toBe('legacy');
    expect(effectiveControlStyle({ controlStyle: 'touch' }, false)).toBe('touch');
  });

  it('keeps legacy and touchpad key bindings separate', () => {
    const s = sanitizeSettings({ controlStyle: 'touch', touchBindings: { shoot: ['KeyJ'] }, bindings: { shoot: ['Mouse0'] }, touchLookSpeed: 99, touchButtonScale: 0.1 });
    expect(s.touchBindings.shoot).toEqual(['KeyJ']);
    expect(s.bindings.shoot).toEqual(['Mouse0']);
    expect(s.touchLookSpeed).toBe(3);
    expect(s.touchButtonScale).toBe(0.75);
    expect(activeControls(s, 'touch')).toEqual({ scheme: 'touchpad', bindings: s.touchBindings });
    expect(activeControls(s, 'legacy')).toEqual({ scheme: 'simple', bindings: s.bindings });
    expect(sanitizeSettings({ controlStyle: 'weird' }).controlStyle).toBe('auto');
  });

  it('swipe direction defaults to following the fingers and only takes a real boolean', () => {
    expect(sanitizeSettings(null).reverseSwipe).toBe(false);
    expect(sanitizeSettings({ reverseSwipe: true }).reverseSwipe).toBe(true);
    expect(sanitizeSettings({ reverseSwipe: 'yes' }).reverseSwipe).toBe(false);
  });
});
