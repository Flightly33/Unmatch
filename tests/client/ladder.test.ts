import { describe, expect, it } from 'vitest';
import {
  FORFEIT_EXTRA,
  LADDER_DIV,
  LADDER_STEPS,
  LEGEND_POINTS,
  LOSS_BY_TIER,
  LadderStore,
  WIN_BASE,
  applyPoints,
  freshLadder,
  ladderDelta,
  ladderRank,
  ladderSkill,
  recordResult,
  sanitizeLadder,
  startMatch,
  type LadderState,
} from '../../src/client/game/ladder';
import { GameSession } from '../../src/client/game/session';
import { DIFFICULTY, skillParams } from '../../src/sim/ai/difficulty';

const at = (points: number, extra: Partial<LadderState> = {}): LadderState => ({ ...freshLadder(), points, best: points, ...extra });

describe('Bot Ladder ranks', () => {
  it('starts at Bronze III and climbs 100 RP per division up to Legend', () => {
    expect(ladderRank(0).label).toBe('Bronze III');
    expect(ladderRank(99).label).toBe('Bronze III');
    expect(ladderRank(100).label).toBe('Bronze II');
    expect(ladderRank(250).label).toBe('Bronze I');
    expect(ladderRank(300).label).toBe('Silver III');
    expect(ladderRank(645).label).toBe('Gold III');
    expect(ladderRank(645).rp).toBe(45);
    expect(ladderRank(LEGEND_POINTS - 1).label).toBe('Champion I');
    const legend = ladderRank(LEGEND_POINTS + 230);
    expect(legend.label).toBe('Legend');
    expect(legend.legend).toBe(true);
    expect(legend.rp).toBe(230);
    expect(LADDER_STEPS).toBe(18);
  });

  it('bot skill rises with every division, from 0 at Bronze III to 1 at Legend', () => {
    expect(ladderSkill(0)).toBe(0);
    expect(ladderSkill(LEGEND_POINTS)).toBe(1);
    expect(ladderSkill(LEGEND_POINTS + 5000)).toBe(1);
    let prev = -1;
    for (let p = 0; p <= LEGEND_POINTS; p += LADDER_DIV) {
      const s = ladderSkill(p);
      expect(s).toBeGreaterThan(prev);
      prev = s;
    }
  });
});

describe('Bot Ladder points', () => {
  it('a win earns the base, plus margin and streak bonuses', () => {
    expect(ladderDelta(at(0), 'win', 1, 0).delta).toBe(WIN_BASE);
    expect(ladderDelta(at(0), 'win', 3, 1).delta).toBe(WIN_BASE + 5);
    expect(ladderDelta(at(0), 'win', 7, 0).delta).toBe(WIN_BASE + 10); // margin bonus capped
    expect(ladderDelta(at(0, { streak: 2 }), 'win', 1, 0).delta).toBe(WIN_BASE + 5); // third in a row
    expect(ladderDelta(at(0, { streak: 1 }), 'win', 1, 0).delta).toBe(WIN_BASE);
  });

  it('losses cost more in higher tiers; a forfeit costs extra', () => {
    expect(ladderDelta(at(0), 'loss', 0, 1).delta).toBe(-LOSS_BY_TIER[0]!);
    expect(ladderDelta(at(650), 'loss', 0, 1).delta).toBe(-LOSS_BY_TIER[2]!);
    expect(ladderDelta(at(LEGEND_POINTS), 'loss', 0, 1).delta).toBe(-LOSS_BY_TIER[6]!);
    expect(ladderDelta(at(650), 'forfeit', 0, 0).delta).toBe(-LOSS_BY_TIER[2]! - FORFEIT_EXTRA);
    expect(ladderDelta(at(650), 'draw', 2, 2).delta).toBeGreaterThan(0);
  });

  it('a loss empties the division first and only demotes from 0 RP', () => {
    // Gold III with 10 RP: the loss stops at 0 instead of dropping to Silver.
    expect(applyPoints(610, -18)).toBe(600);
    // Gold III at 0 RP: now it drops into Silver I.
    expect(applyPoints(600, -18)).toBe(582);
    expect(ladderRank(582).label).toBe('Silver I');
    // Never below zero.
    expect(applyPoints(0, -12)).toBe(0);
    // Legend points work the same way.
    expect(applyPoints(LEGEND_POINTS + 10, -25)).toBe(LEGEND_POINTS);
    expect(applyPoints(LEGEND_POINTS, -25)).toBe(LEGEND_POINTS - 25);
  });

  it('records promotions, streaks, best rank and history', () => {
    let s = at(80);
    let r = recordResult(s, 'win', 2, 0, 3, 1);
    expect(r.result.promoted).toBe(true);
    expect(r.result.after.label).toBe('Bronze II');
    expect(r.state.wins).toBe(1);
    expect(r.state.streak).toBe(1);
    expect(r.state.best).toBe(r.state.points);
    s = r.state;
    r = recordResult(s, 'loss', 0, 2, 3, 2);
    expect(r.state.streak).toBe(-1);
    expect(r.state.losses).toBe(1);
    expect(r.state.history[0]!.outcome).toBe('loss');
    expect(r.state.history[1]!.outcome).toBe('win');
    expect(r.state.best).toBeGreaterThanOrEqual(r.state.points);
    r = recordResult(r.state, 'draw', 1, 1, 2, 3);
    expect(r.state.streak).toBe(0);
    expect(r.state.teamSize).toBe(2);
    // Recording never mutates the input state.
    expect(s.points).toBe(115);
  });

  it('an unfinished match is charged as a forfeit from where it started', () => {
    const s = startMatch(at(320), 2, 100);
    expect(s.pending).toEqual({ points: 320, teamSize: 2, startedAt: 100 });
    const r = recordResult(s, 'forfeit', 0, 0, 2, 200);
    expect(r.state.pending).toBeNull();
    expect(r.state.points).toBe(320 - LOSS_BY_TIER[1]! - FORFEIT_EXTRA);
    expect(r.state.losses).toBe(1);
  });
});

describe('Bot Ladder saving', () => {
  it('repairs malformed saves instead of breaking', () => {
    expect(sanitizeLadder(null)).toEqual(freshLadder());
    expect(sanitizeLadder('nope')).toEqual(freshLadder());
    const s = sanitizeLadder({ points: -50, wins: 'x', teamSize: 9, best: 10, history: [{ outcome: 'hack' }, { outcome: 'win', score: [3, 'a'], delta: 40 }], pending: { points: 'bad' } });
    expect(s.points).toBe(0);
    expect(s.wins).toBe(0);
    expect(s.teamSize).toBe(3);
    expect(s.history).toHaveLength(1);
    expect(s.history[0]!.score).toEqual([3, 0]);
    expect(s.pending).toEqual({ points: 0, teamSize: 3, startedAt: 0 });
    // Best is never below the current points.
    expect(sanitizeLadder({ points: 700, best: 100 }).best).toBe(700);
  });

  it('round-trips through storage and survives a broken store', () => {
    const mem = new Map<string, string>();
    const store = new LadderStore('k', { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) });
    const s = recordResult(at(250), 'win', 4, 1, 1, 5).state;
    store.save(s);
    expect(store.load()).toEqual(s);
    const broken = new LadderStore('k', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    });
    expect(broken.load()).toEqual(freshLadder());
    expect(() => broken.save(s)).not.toThrow();
    expect(new LadderStore('k', null).load()).toEqual(freshLadder());
  });
});

describe('Ladder bot strength', () => {
  it('interpolates between the named difficulties and goes beyond them at the ends', () => {
    const b = skillParams(0);
    const l = skillParams(1);
    expect(b.aimErr).toBeGreaterThan(DIFFICULTY.rookie.aimErr);
    expect(b.react).toBeGreaterThan(DIFFICULTY.rookie.react);
    expect(skillParams(1 / 6)).toEqual(DIFFICULTY.rookie);
    expect(skillParams(0.5)).toEqual(DIFFICULTY.pro);
    expect(skillParams(5 / 6)).toEqual(DIFFICULTY.elite);
    expect(l.aimErr).toBeLessThan(DIFFICULTY.elite.aimErr);
    expect(l.react).toBeLessThan(DIFFICULTY.elite.react);
    // Monotonic in between.
    let prev = skillParams(0);
    for (let i = 1; i <= 36; i++) {
      const p = skillParams(i / 36);
      expect(p.react).toBeLessThanOrEqual(prev.react);
      expect(p.aimErr).toBeLessThanOrEqual(prev.aimErr);
      expect(p.tackleSkill).toBeGreaterThanOrEqual(prev.tackleSkill);
      prev = p;
    }
    expect(skillParams(Number.NaN)).toEqual(skillParams(0));
  });

  it('ladder matches run cleanly at the lowest and highest bot levels', () => {
    for (const skill of [0, 1]) {
      const s = new GameSession({ mode: 'match', teamSize: 3, difficulty: 'pro', duration: 60, freeplayKeeper: false, spectate: true, playerName: '', seed: 11, ladder: { skill, overtimeLimit: 30 } });
      expect(s.world.config.overtimeLimit).toBe(30);
      let moved = 0;
      let lastX = s.world.ball.pos.x;
      for (let i = 0; i < 60 * 40; i++) {
        s.update(1 / 60, null);
        const b = s.world.ball.pos;
        expect(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z)).toBe(true);
        moved += Math.abs(b.x - lastX);
        lastX = b.x;
      }
      expect(moved).toBeGreaterThan(20);
    }
  });
});
