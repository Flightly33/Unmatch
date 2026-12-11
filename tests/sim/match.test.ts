import { describe, expect, it } from 'vitest';
import { MATCH } from '../../src/sim/config';
import { makeInput } from '../../src/sim/world';
import { makeWorld, run } from './helpers';

describe('match flow', () => {
  it('counts down the kickoff, then plays', () => {
    const w = makeWorld(3, 3);
    expect(w.match.phase).toBe('kickoff');
    const counts: number[] = [];
    let whistle = false;
    for (let i = 0; i < 60 * 3.2; i++) {
      run(w, 1);
      for (const e of w.events) {
        if (e.type === 'countdown') counts.push(e.n);
        if (e.type === 'whistle' && e.kind === 'kickoff') whistle = true;
      }
    }
    expect(counts).toEqual([3, 2, 1]);
    expect(whistle).toBe(true);
    expect(w.match.phase).toBe('playing');
  });

  it('players cannot move during the countdown', () => {
    const w = makeWorld(1, 1);
    const p = w.players[0]!;
    const z0 = p.pos.z;
    const inp = makeInput();
    inp.moveZ = 1;
    run(w, 60, () => [inp]);
    expect(p.pos.z).toBeCloseTo(z0, 5);
  });

  it('a goal celebrates, then resets to a kickoff for the conceding team', () => {
    const w = makeWorld(3, 3);
    w.match.phase = 'playing';
    const b = w.ball;
    b.pos.x = 0;
    b.pos.y = 1;
    b.pos.z = w.arena.halfL - 1;
    b.vel.z = 15;
    b.lastTouch = 0;
    b.lastTouchTeam = 0;
    let goal = false;
    for (let i = 0; i < 30; i++) {
      run(w, 1);
      if (w.events.some((e) => e.type === 'goal')) goal = true;
    }
    expect(goal).toBe(true);
    expect(w.match.score).toEqual([1, 0]);
    expect(w.match.phase).toBe('goal');
    run(w, Math.ceil(MATCH.goalCelebration * 60) + 2);
    expect(w.match.phase).toBe('kickoff');
    expect(w.match.kickoffTeam).toBe(1);
    expect(w.ball.pos.x).toBeCloseTo(0);
    expect(w.ball.pos.z).toBeCloseTo(0);
  });

  it('a tied match goes to golden-goal overtime; otherwise it ends', () => {
    const w = makeWorld(1, 1, { duration: 2 });
    w.match.phase = 'playing';
    run(w, 60 * 2 + 5);
    expect(w.match.overtime).toBe(true);
    expect(w.match.phase).toBe('kickoff');

    const w2 = makeWorld(1, 1, { duration: 2 });
    w2.match.phase = 'playing';
    w2.match.score[1] = 1;
    run(w2, 60 * 2 + 5);
    expect(w2.match.phase).toBe('ended');
    expect(w2.match.winner).toBe(1);
  });

  it('an overtime limit ends a still-tied match as a draw', () => {
    const w = makeWorld(1, 1, { duration: 1, overtimeLimit: 2 });
    w.match.phase = 'playing';
    run(w, 60 * 1 + 5);
    expect(w.match.overtime).toBe(true);
    w.match.phase = 'playing';
    run(w, 60 * 2 + 5);
    expect(w.match.phase).toBe('ended');
    expect(w.match.winner).toBe(-1);
  });
});
