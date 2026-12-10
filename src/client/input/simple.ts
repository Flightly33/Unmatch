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
    if (b & BTN.SLIDE && ctx.isGK) b = (b & ~BTN.SLIDE) | BTN.DIVE;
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
