import { describe, expect, it } from 'vitest';
import { MOVE } from '../../src/sim/config';
import { BTN, type PlayerInput } from '../../src/sim/types';
import { stepWorld } from '../../src/sim/world';
import { aimAt, giveBall, makeWorld, placePlayer, run } from './helpers';

const speed = (v: { x: number; z: number }): number => Math.hypot(v.x, v.z);

/** Camera looking down +Z (yaw 0); stick in world space; shift lock on. */
function locked(p: Parameters<typeof aimAt>[0], moveX: number, moveZ: number, buttons = 0): PlayerInput {
  return aimAt(p, p.pos.x, 1, p.pos.z + 20, { moveX, moveZ, buttons: buttons | BTN.LOCK });
}

describe('shift lock', () => {
  it('faces the camera while backpedalling, at the backpedal speed, and never sprints backwards', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, 10, 0);
    w.ball.pos.x = 12;
    run(w, 90, () => [locked(p, 0, -1, BTN.SPRINT)]);
    expect(Math.abs(Math.sin(p.yaw))).toBeLessThan(0.05);
    expect(Math.cos(p.yaw)).toBeGreaterThan(0.99);
    expect(p.vel.z).toBeLessThan(0);
    expect(speed(p.vel)).toBeCloseTo(MOVE.jogSpeed * MOVE.lockBackMul, 1);
    expect(p.sprinting).toBe(false);
  });

  it('side-steps facing forward, and turns to follow the camera', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, 0, 0);
    run(w, 60, () => [locked(p, 1, 0)]);
    expect(Math.cos(p.yaw)).toBeGreaterThan(0.99);
    expect(speed(p.vel)).toBeCloseTo(MOVE.jogSpeed * MOVE.lockStrafeMul, 1);
    // Camera swings to look along +X: the body follows within a few frames.
    const look = aimAt(p, p.pos.x + 20, 1, p.pos.z, { buttons: BTN.LOCK });
    run(w, 8, () => [look]);
    expect(Math.sin(p.yaw)).toBeGreaterThan(0.95);
  });

  it('sprints forward and stops firmly when the stick is released', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, -18, 0);
    w.ball.pos.x = 12; // out of the way (carrying the ball caps speed)
    run(w, 120, () => [locked(p, 0, 1, BTN.SPRINT)]);
    expect(p.sprinting).toBe(true);
    expect(speed(p.vel)).toBeGreaterThan(MOVE.sprintSpeed - 0.3);
    let t = 0;
    while (speed(p.vel) > 0.1 && t < 120) {
      stepWorld(w, [locked(p, 0, 0)]);
      t++;
    }
    // Momentum at a sprint, but no ice: stopped in well under a second.
    expect(t / 60).toBeLessThan(0.75);
    expect(t / 60).toBeGreaterThan(0.3);
  });

  it('changes side-step direction quickly at jog speed', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, 0, 0);
    run(w, 60, () => [locked(p, 1, 0)]);
    let t = 0;
    while (p.vel.x > -MOVE.jogSpeed * 0.8 && t < 120) {
      stepWorld(w, [locked(p, -1, 0)]);
      t++;
    }
    expect(t / 60).toBeLessThan(0.65);
  });

  it('keeps the ball at the feet while side-stepping with it', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, 0, 0);
    giveBall(w, p);
    run(w, 90, () => [locked(p, 1, 0)]);
    expect(w.ball.owner).toBe(p.id);
    const bx = w.ball.pos.x - p.pos.x;
    const bz = w.ball.pos.z - p.pos.z;
    expect(Math.hypot(bx, bz)).toBeLessThan(1.0);
    expect(bz).toBeGreaterThan(0.2); // still in front
  });

  it('is off without the lock bit: the body turns to the run as before', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, 0, 0);
    const inp = aimAt(p, p.pos.x, 1, p.pos.z + 20, { moveX: 1 });
    run(w, 60, () => [inp]);
    expect(Math.sin(p.yaw)).toBeGreaterThan(0.95);
  });
});
