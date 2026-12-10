import { describe, expect, it } from 'vitest';
import { arenaForTeamSize, collideBallArena, goalCheck } from '../../src/sim/arena';
import { createBall, integrateBall } from '../../src/sim/ball';
import { BALL, DT } from '../../src/sim/config';
import { createRng, rngRange } from '../../src/sim/rng';
import { rollDistance, solveLaunch } from '../../src/sim/solve';
import type { BallState } from '../../src/sim/types';

const R = BALL.radius;
const H = DT / 4;

function sim(b: BallState, seconds: number, arena = arenaForTeamSize(3), each?: (b: BallState) => void): void {
  const steps = Math.round(seconds / H);
  for (let i = 0; i < steps; i++) {
    integrateBall(b, H, null);
    collideBallArena(b, arena, null);
    each?.(b);
  }
}

describe('ball physics', () => {
  it('a dropped ball bounces lower each time and comes to rest', () => {
    const b = createBall();
    b.pos.y = 3;
    const apexes: number[] = [];
    let prevVy = 0;
    sim(b, 6, undefined, (bb) => {
      if (prevVy > 0 && bb.vel.y <= 0) apexes.push(bb.pos.y);
      prevVy = bb.vel.y;
    });
    expect(apexes.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < apexes.length; i++) expect(apexes[i]!).toBeLessThan(apexes[i - 1]!);
    expect(b.pos.y).toBeCloseTo(R, 3);
    expect(Math.hypot(b.vel.x, b.vel.y, b.vel.z)).toBeLessThan(0.01);
  });

  it('a rolling ball decelerates and stops near the analytic roll distance', () => {
    const arena = arenaForTeamSize(5);
    const b = createBall();
    b.pos.z = -28;
    b.vel.z = 14;
    sim(b, 12, arena);
    const traveled = b.pos.z + 28;
    const expected = rollDistance(14, 0);
    expect(Math.abs(b.vel.z)).toBeLessThan(0.01);
    expect(Math.abs(traveled - expected) / expected).toBeLessThan(0.08);
    // Sanity on feel: a 14 m/s pass rolls roughly 20-35 m.
    expect(traveled).toBeGreaterThan(20);
    expect(traveled).toBeLessThan(35);
  });

  it('bounces off a side wall back into play', () => {
    const arena = arenaForTeamSize(3);
    const b = createBall();
    b.pos.y = 1;
    b.vel.x = 20;
    b.vel.y = 2;
    sim(b, 1.2, arena);
    expect(b.vel.x).toBeLessThan(0);
    expect(b.pos.x).toBeLessThan(arena.halfW);
  });

  it('never escapes the arena (fuzz)', () => {
    const arena = arenaForTeamSize(3);
    const rng = createRng(1234);
    const maxZ = arena.halfL + arena.goalDepth + 1e-6;
    for (let k = 0; k < 250; k++) {
      const b = createBall();
      b.pos.x = rngRange(rng, -arena.halfW + 1, arena.halfW - 1);
      b.pos.y = rngRange(rng, R, 3);
      b.pos.z = rngRange(rng, -arena.halfL + 1, arena.halfL - 1);
      const speed = rngRange(rng, 5, 42);
      const yaw = rngRange(rng, -Math.PI, Math.PI);
      const pitch = rngRange(rng, -0.3, 1.2);
      b.vel.x = Math.sin(yaw) * Math.cos(pitch) * speed;
      b.vel.y = Math.sin(pitch) * speed;
      b.vel.z = Math.cos(yaw) * Math.cos(pitch) * speed;
      b.spin.x = rngRange(rng, -30, 30);
      b.spin.y = rngRange(rng, -30, 30);
      b.spin.z = rngRange(rng, -30, 30);
      sim(b, 5, arena, (bb) => {
        expect(Math.abs(bb.pos.x)).toBeLessThanOrEqual(arena.halfW + 1e-6);
        expect(Math.abs(bb.pos.z)).toBeLessThanOrEqual(maxZ);
        expect(bb.pos.y).toBeGreaterThanOrEqual(R - 1e-6);
        expect(bb.pos.y).toBeLessThanOrEqual(arena.ceiling);
        expect(Number.isFinite(bb.pos.x + bb.pos.y + bb.pos.z)).toBe(true);
      });
    }
  });

  it('a shot into the mouth is a goal; one at the post rebounds', () => {
    const arena = arenaForTeamSize(3);
    const b = createBall();
    b.pos.x = 0;
    b.pos.y = 1;
    b.pos.z = arena.halfL - 8;
    b.vel.z = 22;
    let scored: number = -1;
    sim(b, 1.5, arena, (bb) => {
      const g = goalCheck(bb, arena);
      if (g !== -1 && scored === -1) scored = g;
    });
    expect(scored).toBe(1);

    const p = createBall();
    p.pos.x = arena.goalHalfW;
    p.pos.y = 1;
    p.pos.z = arena.halfL - 8;
    p.vel.z = 22;
    let postGoal = false;
    sim(p, 1.0, arena, (bb) => {
      if (goalCheck(bb, arena) !== -1) postGoal = true;
    });
    expect(postGoal).toBe(false);
    expect(p.vel.z).toBeLessThan(0);
  });

  it('over the bar is not a goal and stays in the arena', () => {
    const arena = arenaForTeamSize(3);
    const b = createBall();
    b.pos.y = arena.goalH + 0.6;
    b.pos.z = arena.halfL - 6;
    b.vel.z = 20;
    b.vel.y = 3;
    let goal = false;
    sim(b, 1.5, arena, (bb) => {
      if (goalCheck(bb, arena) !== -1) goal = true;
    });
    expect(goal).toBe(false);
    expect(b.pos.z).toBeLessThan(arena.halfL);
  });

  it('side spin curves the ball and topspin makes it dip', () => {
    const arena = arenaForTeamSize(5);
    const straight = createBall();
    straight.pos.y = 1;
    straight.pos.z = -20;
    straight.vel.z = 25;
    straight.vel.y = 3;
    const curved = createBall();
    Object.assign(curved.pos, straight.pos);
    Object.assign(curved.vel, straight.vel);
    curved.spin.y = -26; // "curve right" for a ball travelling +Z (right = -X)
    const dipped = createBall();
    Object.assign(dipped.pos, straight.pos);
    Object.assign(dipped.vel, straight.vel);
    dipped.spin.x = 22; // topspin for +Z travel
    sim(straight, 0.45, arena);
    sim(curved, 0.45, arena);
    sim(dipped, 0.45, arena);
    expect(straight.pos.y).toBeGreaterThan(0.8); // still in flight
    expect(curved.pos.x).toBeLessThan(straight.pos.x - 0.35);
    expect(dipped.pos.y).toBeLessThan(straight.pos.y - 0.25);
  });

  it('the launch solver hits a target with drag compensation', () => {
    const arena = arenaForTeamSize(5);
    const from = { x: 0, y: R, z: -10 };
    const target = { x: 3, y: 1.5, z: 12 };
    const out = { x: 0, y: 0, z: 0 };
    solveLaunch(from, target, 26, { x: 0, y: 0, z: 0 }, -0.1, 0.9, out);
    const b = createBall();
    Object.assign(b.pos, from);
    b.pos.y = R + 0.01;
    Object.assign(b.vel, out);
    let bestErr = Infinity;
    sim(b, 2, arena, (bb) => {
      const err = Math.hypot(bb.pos.x - target.x, bb.pos.y - target.y, bb.pos.z - target.z);
      bestErr = Math.min(bestErr, err);
    });
    expect(bestErr).toBeLessThan(0.25);
  });
});
