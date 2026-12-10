// Simple control scheme: maps the few keys a player uses onto the sim's full button set,
// using context. Pure logic (no DOM) so it can be unit-tested; InputManager runs it once per
// sim tick.

import { BTN } from '../../sim';

/** What the Simple scheme needs to know about the local player to pick a key's meaning. */
export interface InputContext {
  hasBall: boolean;
  /** Keeper holding the ball in their hands (Pass throws, so no tap/hold split). */
  holding: boolean;
  isGK: boolean;
}

/**
 * Curve: pressing Pass (right mouse / RB) while Shoot is held curls the shot instead of
 * passing. Pass stays swallowed until it is let go, so releasing the shot first never fires
 * a stray pass. Used by both control schemes, before the Simple mapping.
 */
export class CurveGate {
  private active = false;

  reset(): void {
    this.active = false;
  }

  map(raw: number, prevRaw: number): number {
    const passHeld = (raw & BTN.PASS) !== 0;
    const passPressed = passHeld && (prevRaw & BTN.PASS) === 0;
    if (!this.active && passPressed && raw & BTN.SHOOT) this.active = true;
    if (this.active && !passHeld) this.active = false;
    if (!this.active) return raw;
    return (raw & ~BTN.PASS) | BTN.CURVE;
  }
}

/** Ticks Pass must be held, with the ball at your feet, before it turns into a lob (~170 ms). */
export const LOB_HOLD_TICKS = 10;
type PassMode = 'idle' | 'wait' | 'lob' | 'tapRelease' | 'raw';

export class SimpleMapper {
  private passMode: PassMode = 'idle';
  private passTicks = 0;

  reset(): void {
    this.passMode = 'idle';
    this.passTicks = 0;
  }

  /**
   * Simple scheme: turn the few keys a player uses into the sim's full button set, by
   * context. Runs once per tick, so the hold timer counts ticks.
   */
  map(raw: number, ctx: InputContext): number {
    let b = raw;
    // C dives as the keeper; with the ball at your feet it is the rainbow flick for everyone.
    if (b & BTN.SLIDE && ctx.isGK && !ctx.hasBall) b = (b & ~BTN.SLIDE) | BTN.DIVE;
    // E surges; with the ball it pushes the ball ahead first (the sim adds the chase surge).
    if (b & BTN.PUSH && !ctx.hasBall) b = (b & ~BTN.PUSH) | BTN.DASH;
    // Pass: tap passes, holding with the ball at your feet lobs. Without the ball it goes
    // straight through so first-time passes keep their timing.
    const passHeld = (b & BTN.PASS) !== 0;
    b &= ~BTN.PASS;
    switch (this.passMode) {
      case 'idle':
        if (!passHeld) break;
        if (ctx.hasBall && !ctx.holding) {
          this.passMode = 'wait';
          this.passTicks = 1;
        } else {
          this.passMode = 'raw';
          b |= BTN.PASS;
        }
        break;
      case 'wait':
        if (!passHeld) {
          // Released early: a one-tick press is the sim's quick pass.
          this.passMode = 'tapRelease';
          b |= BTN.PASS;
        } else if (++this.passTicks >= LOB_HOLD_TICKS) {
          this.passMode = 'lob';
          b |= BTN.LOB;
        }
        break;
      case 'lob':
        if (passHeld) b |= BTN.LOB;
        else this.passMode = 'idle';
        break;
      case 'tapRelease':
        this.passMode = 'idle';
        break;
      case 'raw':
        if (passHeld) b |= BTN.PASS;
        else this.passMode = 'idle';
        break;
    }
    return b;
  }
}
