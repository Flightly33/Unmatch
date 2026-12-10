import { describe, expect, it } from 'vitest';
import { runHeadless } from '../../scripts/headless-match';
import type { Difficulty } from '../../src/sim/types';

// Full AI-vs-AI matches, headless. These guard against the classic failure modes:
// stuck balls, players escaping the arena, NaNs, bots that never shoot or never pass.
describe('AI plays complete matches', () => {
  const cases: [number, Difficulty][] = [
    [3, 'rookie'],
    [3, 'pro'],
    [3, 'elite'],
    [1, 'pro'],
    [2, 'pro'],
    [5, 'pro'],
  ];
  for (const [n, d] of cases) {
    it(`${n}v${n} ${d}`, () => {
      let shots = 0;
      let completed = 0;
      let passes = 0;
      let goals = 0;
      // 5v5 is crowded and low-scoring (well under a goal per 3-minute game), so "someone
      // scores" needs more games to be a fair check rather than a coin flip.
      const seeds = n >= 5 ? [11, 12, 13, 14, 15, 16] : [11, 12];
      for (const seed of seeds) {
        const r = runHeadless(n, d, 3, seed);
        expect(r.nan).toBe(false);
        expect(r.maxOutside).toBeLessThanOrEqual(0.01);
        expect(r.longestStill).toBeLessThan(8);
        shots += r.shots;
        completed += r.passesCompleted;
        passes += r.passes;
        goals += r.score[0] + r.score[1];
      }
      expect(shots).toBeGreaterThan(4);
      expect(goals).toBeGreaterThan(0);
      if (n > 1) expect(completed / Math.max(1, passes)).toBeGreaterThan(0.35);
    });
  }
});
