import { describe, expect, it } from 'vitest';
import { BTN } from '../../src/sim';
import { CurveGate, LOB_HOLD_TICKS, SimpleMapper, type InputContext } from '../../src/client/input/simple';

const withBall: InputContext = { hasBall: true, holding: false, isGK: false };
const noBall: InputContext = { hasBall: false, holding: false, isGK: false };
const keeper: InputContext = { hasBall: false, holding: false, isGK: true };
const keeperHolding: InputContext = { hasBall: true, holding: true, isGK: true };

/** Feed one raw mask per tick; return the mapped masks. */
function run(m: SimpleMapper, raws: number[], ctx: InputContext): number[] {
  return raws.map((r) => m.map(r, ctx));
}

describe('Simple control scheme', () => {
  it('a quick tap of Pass with the ball becomes a one-tick pass press', () => {
    const out = run(new SimpleMapper(), [BTN.PASS, BTN.PASS, 0, 0, 0], withBall);
    const presses = out.filter((b) => b & BTN.PASS).length;
    expect(presses).toBe(1);
    expect(out.some((b) => b & BTN.LOB)).toBe(false);
    // The pass press is followed by a release on the next tick.
    const i = out.findIndex((b) => b & BTN.PASS);
    expect(out[i + 1]! & BTN.PASS).toBe(0);
  });

  it('holding Pass with the ball turns into a lob held until release', () => {
    const held = new Array(LOB_HOLD_TICKS + 20).fill(BTN.PASS);
    const out = run(new SimpleMapper(), [...held, 0, 0], withBall);
    expect(out.some((b) => b & BTN.PASS)).toBe(false);
    const first = out.findIndex((b) => b & BTN.LOB);
    expect(first).toBe(LOB_HOLD_TICKS - 1);
    expect(out.slice(first, held.length).every((b) => b & BTN.LOB)).toBe(true);
    expect(out[held.length]! & BTN.LOB).toBe(0); // released -> the sim fires the lob
  });

  it('without the ball Pass goes straight through (first-time timing kept)', () => {
    const out = run(new SimpleMapper(), [BTN.PASS, BTN.PASS, BTN.PASS, 0], noBall);
    expect(out.map((b) => (b & BTN.PASS ? 1 : 0))).toEqual([1, 1, 1, 0]);
  });

  it('a keeper holding the ball throws with a plain Pass, no lob split', () => {
    const out = run(new SimpleMapper(), [BTN.PASS, BTN.PASS, 0], keeperHolding);
    expect(out.map((b) => (b & BTN.PASS ? 1 : 0))).toEqual([1, 1, 0]);
  });

  it('Slide dives for the keeper and slides for everyone else', () => {
    const m = new SimpleMapper();
    expect(m.map(BTN.SLIDE, keeper)).toBe(BTN.DIVE);
    expect(m.map(BTN.SLIDE, noBall)).toBe(BTN.SLIDE);
  });

  it('Surge key pushes the ball when you have it and surges when you do not', () => {
    const m = new SimpleMapper();
    expect(m.map(BTN.PUSH, withBall)).toBe(BTN.PUSH);
    expect(m.map(BTN.PUSH, noBall)).toBe(BTN.DASH);
  });

  it('other buttons pass through untouched', () => {
    const m = new SimpleMapper();
    const other = BTN.SHOOT | BTN.SPRINT | BTN.JUMP;
    expect(m.map(other, withBall)).toBe(other);
  });
});

describe('Simple scheme drives the real sim', () => {
  it('hold Pass with the ball lofts it; tap Pass keeps it on the ground', async () => {
    const { makeWorld, startPlay, placePlayer, giveBall, aimAt } = await import('../sim/helpers');
    const { stepWorld } = await import('../../src/sim/world');
    const peak = (holdTicks: number): number => {
      const w = makeWorld(2, 1, { mode: 'match' });
      startPlay(w);
      const p = w.players[0]!;
      const mate = w.players[1]!;
      placePlayer(w.players[2]!, 15, -20);
      placePlayer(p, 0, -10);
      placePlayer(mate, 0, 8);
      giveBall(w, p);
      const m = new SimpleMapper();
      let maxY = 0;
      for (let t = 0; t < 150; t++) {
        const raw = t < holdTicks ? BTN.PASS : 0;
        const own = w.ball.owner === p.id;
        const inp = aimAt(p, mate.pos.x, 1, mate.pos.z);
        inp.buttons = m.map(raw, { hasBall: own, holding: own && w.ball.held, isGK: p.isGK });
        stepWorld(w, [inp, undefined, undefined]);
        maxY = Math.max(maxY, w.ball.pos.y);
      }
      return maxY;
    };
    expect(peak(LOB_HOLD_TICKS + 15)).toBeGreaterThan(1.5);
    expect(peak(2)).toBeLessThan(0.6);
  });
});

describe('CurveGate (right mouse while charging a shot)', () => {
  const S = BTN.SHOOT;
  const P = BTN.PASS;
  const C = BTN.CURVE;
  it('turns Pass into Curve while Shoot is held, and swallows Pass until it is let go', () => {
    const g = new CurveGate();
    let prev = 0;
    const step = (raw: number): number => {
      const out = g.map(raw, prev);
      prev = raw;
      return out;
    };
    expect(step(S)).toBe(S);
    expect(step(S | P)).toBe(S | C);
    expect(step(S | P)).toBe(S | C);
    // Shot released first: still curling, no stray pass.
    expect(step(P)).toBe(C);
    expect(step(0)).toBe(0);
    // A normal pass afterwards works.
    expect(step(P)).toBe(P);
  });

  it('leaves Pass alone when Shoot is not held', () => {
    const g = new CurveGate();
    expect(g.map(P, 0)).toBe(P);
    // Pressing Shoot while already holding Pass does not start curving.
    expect(g.map(P | S, P)).toBe(P | S);
  });
});
