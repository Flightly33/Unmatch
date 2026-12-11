import { describe, expect, it } from 'vitest';
import { GK, MOVE } from '../../src/sim/config';
import { BTN, type PlayerInput, type World } from '../../src/sim/types';
import { makeInput, stepWorld } from '../../src/sim/world';
import { aimAt, giveBall, makeWorld, placePlayer, run, startPlay } from './helpers';

/** A shooter on team 0 and a keeper on team 1 on their line, facing out. */
function shootout(): { w: World; gkId: number } {
  const w = makeWorld(1, 1, { mode: 'match' });
  startPlay(w);
  const shooter = w.players[0]!;
  const gk = w.players[1]!;
  placePlayer(gk, 0, w.arena.halfL - 1.0, Math.PI);
  placePlayer(shooter, 0, w.arena.halfL - 13, 0);
  run(w, 2, () => []);
  giveBall(w, shooter);
  return { w, gkId: gk.id };
}

/** Shoot at (x, y) on the goal line; `keeper` gives the keeper's input each tick. */
function shoot(w: World, x: number, y: number, keeper: (t: number) => PlayerInput | undefined): void {
  const shooter = w.players[0]!;
  const target = { x, y, z: w.arena.halfL };
  const hold = aimAt(shooter, target.x, target.y, target.z, { buttons: BTN.SHOOT });
  const rel = aimAt(shooter, target.x, target.y, target.z);
  run(w, 10, (t) => [hold, keeper(t)]);
  run(w, 100, (t) => [rel, keeper(t + 10)]);
}

describe('goalkeeper', () => {
  it('a timed side dive saves a low shot toward the corner that would otherwise go in', () => {
    const a = shootout();
    const cx = a.w.arena.goalHalfW - 0.7;
    shoot(a.w, cx, 0.35, () => undefined);
    expect(a.w.match.score[0]).toBe(1);

    const b = shootout();
    const w = b.w;
    const gk = w.players[b.gkId]!;
    let dived = false;
    shoot(w, cx, 0.35, () => {
      const ball = w.ball;
      if (dived || ball.owner >= 0 || ball.vel.z < 5) return undefined;
      if (w.arena.halfL - ball.pos.z > 7) return undefined;
      dived = true;
      const inp = makeInput();
      inp.moveX = Math.sign(cx);
      inp.buttons = BTN.DIVE;
      return inp;
    });
    expect(dived).toBe(true);
    expect(w.match.score[0]).toBe(0);
    expect(gk.stats.saves).toBe(1);
  });

  it('a set jump with no direction lands on the feet without a get-up', () => {
    const w = makeWorld(0, 1, { mode: 'match' });
    startPlay(w);
    const gk = w.players[0]!;
    placePlayer(gk, 0, w.arena.halfL - 1.0, Math.PI);
    run(w, 2, () => []);
    expect(gk.isGK).toBe(true);
    const jump = makeInput();
    jump.buttons = BTN.DIVE;
    stepWorld(w, [jump]);
    expect(gk.action).toBe('gkDive');
    expect(gk.actionVariant).toBe(4);
    let peak = 0;
    let gotUp = false;
    for (let i = 0; i < Math.ceil(GK.jumpDur * 60) + 4; i++) {
      stepWorld(w, [makeInput()]);
      peak = Math.max(peak, gk.pos.y);
      if (gk.action === 'getup') gotUp = true;
    }
    expect(peak).toBeGreaterThan(0.55);
    expect(peak).toBeLessThan(0.9);
    expect(gotUp).toBe(false);
    expect(gk.action).toBe('none');
    expect(gk.onGround).toBe(true);
  });

  it('a forward smother claims a loose ball at the feet', () => {
    const w = makeWorld(0, 1, { mode: 'match' });
    startPlay(w);
    const gk = w.players[0]!;
    const z0 = w.arena.halfL - 2;
    placePlayer(gk, 0, z0, Math.PI);
    run(w, 2, () => []);
    const b = w.ball;
    b.owner = -1;
    b.pos.x = 0.3;
    b.pos.y = 0.17;
    b.pos.z = z0 - 2.4;
    b.vel.x = 0;
    b.vel.y = 0;
    b.vel.z = 1.5; // rolling slowly in
    const go = makeInput();
    go.moveZ = -1; // toward the field = the keeper's forward
    go.buttons = BTN.DIVE;
    stepWorld(w, [go]);
    expect(gk.actionVariant).toBe(3);
    run(w, 40, () => [makeInput()]);
    expect(b.owner).toBe(gk.id);
    expect(b.held).toBe(true);
  });

  it('dives scale to the distance: a near ball gets a short dive, a far one a long dive', () => {
    const dist = (target: number): number => {
      const w = makeWorld(1, 1, { mode: 'match' });
      startPlay(w);
      const gk = w.players[1]!;
      placePlayer(gk, 0, w.arena.halfL - 1.0, Math.PI);
      run(w, 2, () => []);
      const b = w.ball;
      b.owner = -1;
      b.pos.x = target * 0.4;
      b.pos.y = 0.6;
      b.pos.z = w.arena.halfL - 8;
      b.vel.x = (target - b.pos.x) / 0.35;
      b.vel.y = 0.5;
      b.vel.z = 7 / 0.35;
      const inp = makeInput();
      inp.moveX = Math.sign(target);
      inp.buttons = BTN.DIVE;
      run(w, 4, () => []);
      stepWorld(w, [undefined, inp]);
      expect(gk.action).toBe('gkDive');
      return Math.hypot(gk.vel.x, gk.vel.z);
    };
    const near = dist(1.6);
    const far = dist(3.6);
    expect(near).toBeLessThan(far);
    expect(near).toBeGreaterThanOrEqual(GK.diveMinSpeed - 1e-6);
    expect(far).toBeLessThanOrEqual(GK.diveMaxSpeed + 1e-6);
  });

  it('a keeper shuffles sideways at full speed while staying square to the ball', () => {
    const w = makeWorld(0, 1, { mode: 'match' });
    startPlay(w);
    const gk = w.players[0]!;
    placePlayer(gk, 0, w.arena.halfL - 1.0, Math.PI);
    run(w, 2, () => []);
    w.ball.pos.x = 0;
    w.ball.pos.z = 0;
    const side = aimAt(gk, 0, 1, 0, { moveX: 1, buttons: BTN.LOCK });
    run(w, 50, () => [side]);
    expect(Math.abs(gk.vel.x)).toBeGreaterThan(MOVE.jogSpeed * 0.95);
    // Still facing out of the goal (toward -Z), not turned to run along the line.
    expect(Math.cos(gk.yaw)).toBeLessThan(-0.9);
  });
});
