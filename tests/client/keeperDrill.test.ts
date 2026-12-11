import { describe, expect, it } from 'vitest';
import { GameSession } from '../../src/client/game/session';
import { BTN } from '../../src/sim/types';

const drillSession = (seed: number): GameSession =>
  new GameSession({ mode: 'freeplay', teamSize: 3, difficulty: 'pro', duration: 0, freeplayKeeper: false, keeperDrill: true, playerName: 'me', seed });

describe('Keeper Practice drill', () => {
  it('keeps serving shots on target: a keeper who never moves concedes most of them', () => {
    const s = drillSession(5);
    for (let i = 0; i < 60 * 60; i++) s.update(1 / 60, null);
    const d = s.drill!;
    expect(d.round).toBeGreaterThanOrEqual(12);
    expect(d.goals).toBeGreaterThan(d.saves);
    expect(d.results.length).toBeGreaterThanOrEqual(d.round - 1);
  });

  it('a keeper who dives toward the ball saves more than one who stands still', () => {
    const play = (dive: boolean): number => {
      const s = drillSession(9);
      const w = s.world;
      let dived = false;
      for (let i = 0; i < 60 * 60; i++) {
        s.update(1 / 60, (inp) => {
          inp.moveX = inp.moveZ = 0;
          inp.buttons = 0;
          const b = w.ball;
          const k = w.players[0]!;
          if (b.owner >= 0) dived = false;
          if (!dive || dived || b.owner >= 0 || b.vel.z > -6) return;
          // Ball heading at our goal (team 0 defends -Z): dive when ~0.3 s out.
          const t = (b.pos.z - k.pos.z) / -b.vel.z;
          if (t > 0.32 || t < 0) return;
          const cross = b.pos.x + b.vel.x * t;
          if (Math.abs(cross - k.pos.x) < 0.6) return;
          dived = true;
          inp.moveX = Math.sign(cross - k.pos.x);
          inp.buttons = BTN.DIVE;
        });
      }
      return s.drill!.saves / Math.max(1, s.drill!.round);
    };
    expect(play(true)).toBeGreaterThan(play(false) + 0.15);
  });
});
