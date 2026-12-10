import { describe, expect, it } from 'vitest';
import { ACTION } from '../../src/sim/config';
import { BTN } from '../../src/sim/types';
import { makeInput, stepWorld } from '../../src/sim/world';
import { aimAt, giveBall, makeWorld, placePlayer, run } from './helpers';

describe('curled shots', () => {
  /** Shoot from 22 m at the middle of the goal; returns the widest swing and where it crossed the goal line. */
  const curledShot = (curl: boolean, lateral = 0): { swing: number; atGoal: number } => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, w.arena.halfL - 22);
    giveBall(w, p);
    const tz = w.arena.halfL;
    const extra = curl ? BTN.CURVE : 0;
    const hold = aimAt(p, 0, 1.2, tz, { buttons: BTN.SHOOT | extra });
    const release = aimAt(p, 0, 1.2, tz, { buttons: extra, moveX: lateral });
    run(w, 30, () => [hold]);
    let swing = 0;
    let atGoal = NaN;
    for (let i = 0; i < 120; i++) {
      stepWorld(w, [release]);
      const b = w.ball;
      if (!Number.isNaN(atGoal)) continue;
      if (Math.abs(b.pos.x) > Math.abs(swing)) swing = b.pos.x;
      if (b.pos.z > tz - 0.5) atGoal = b.pos.x;
    }
    return { swing, atGoal };
  };

  it('holding Curve bends the shot out and back onto the target', () => {
    const straight = curledShot(false);
    const curled = curledShot(true);
    expect(Math.abs(straight.swing)).toBeLessThan(0.8);
    // It bows well out from the straight line...
    expect(Math.abs(curled.swing)).toBeGreaterThan(1.1);
    expect(Math.abs(curled.swing)).toBeGreaterThan(Math.abs(straight.swing) + 0.8);
    // ...and still arrives where you aimed (within normal shot spread).
    expect(Math.abs(curled.atGoal)).toBeLessThan(1.0);
  });

  it('steering picks which way it curls', () => {
    // Right of +Z is -X: steering right (moveX -1) curls to the right.
    const right = curledShot(true, -1);
    const left = curledShot(true, 1);
    expect(Math.sign(right.swing)).not.toBe(Math.sign(left.swing));
  });
});

describe('keeping the ball while turning', () => {
  it('an about-face while charging a shot does not drop the ball', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, -10);
    giveBall(w, p);
    const fwd = aimAt(p, 0, 1, 30, { moveZ: 1 });
    run(w, 40, () => [fwd]);
    // Swing the aim straight behind while charging, then back, several times.
    for (let k = 0; k < 4; k++) {
      const z = k % 2 === 0 ? -60 : 60;
      const swing = aimAt(p, 0, 1, z, { buttons: BTN.SHOOT });
      run(w, 20, () => [swing]);
      expect(w.ball.owner).toBe(p.id);
    }
  });

  it('sharp direction changes at full sprint keep possession', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, -8);
    giveBall(w, p);
    const inp = makeInput();
    for (let t = 0; t < 60 * 6; t++) {
      // Reverse direction every 0.75 s, sprinting.
      const dir = Math.floor(t / 45) % 2 === 0 ? 1 : -1;
      inp.moveX = 0.3 * dir;
      inp.moveZ = dir;
      inp.buttons = BTN.SPRINT;
      stepWorld(w, [inp]);
    }
    expect(w.ball.owner).toBe(p.id);
  });
});

describe('rainbow flick', () => {
  it('rolls the ball up the back, over the head, and drops it ahead of the runner', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, -15);
    giveBall(w, p);
    const run1 = aimAt(p, 0, 1, 30, { moveZ: 1 });
    run(w, 40, () => [run1]);
    expect(w.ball.owner).toBe(p.id);
    const z0 = p.pos.z;
    stepWorld(w, [{ ...run1, buttons: BTN.SLIDE }]);
    expect(p.action).toBe('rainbow');
    let topAtRelease = 0;
    let maxY = 0;
    let landedZ = NaN;
    let kicked = false;
    for (let i = 0; i < 150; i++) {
      stepWorld(w, [run1]);
      const b = w.ball;
      if (!kicked && p.actionT < ACTION.rainbow.contact) expect(b.owner).toBe(p.id);
      if (!kicked && w.events.some((e) => e.type === 'kick' && e.kind === 'rainbow')) {
        kicked = true;
        topAtRelease = b.pos.y;
      }
      maxY = Math.max(maxY, b.pos.y);
      if (kicked && Number.isNaN(landedZ) && b.pos.y < 0.3 && b.vel.y < 0) landedZ = b.pos.z;
    }
    expect(kicked).toBe(true);
    expect(topAtRelease).toBeGreaterThan(1.9); // above the head when it leaves the heel
    expect(maxY).toBeGreaterThan(2.2);
    expect(landedZ - z0).toBeGreaterThan(2.5); // ahead of where the move started
  });

  it('is on Slide only with the ball; without it Slide still slides', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, -15);
    w.ball.pos.x = 15;
    const sprint = { ...makeInput(), moveZ: 1, buttons: BTN.SPRINT };
    run(w, 60, () => [sprint]);
    stepWorld(w, [{ ...sprint, buttons: BTN.SPRINT | BTN.SLIDE }]);
    expect(p.action).toBe('slide');
  });
});

describe('sideways jump kick', () => {
  it('a ball dropping beside you at hip-to-head height becomes a leaping sideways kick', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, 8, 0);
    const b = w.ball;
    b.owner = -1;
    // Coming in from ahead, on the player's right (-X), around 1.6 m high when it arrives.
    b.pos.x = -0.95;
    b.pos.y = 2.4;
    b.pos.z = 12;
    b.vel.x = 0;
    b.vel.y = 2;
    b.vel.z = -6;
    const target = { x: 0, y: 1, z: w.arena.halfL };
    const hold = aimAt(p, target.x, target.y, target.z, { buttons: BTN.SHOOT });
    const rel = aimAt(p, target.x, target.y, target.z);
    let started = false;
    let kicked = false;
    for (let i = 0; i < 120 && !kicked; i++) {
      const timeTo = (b.pos.z - p.pos.z) / Math.max(0.1, -b.vel.z);
      if (!started && timeTo < 0.3) started = true;
      stepWorld(w, [started ? rel : hold]);
      if (w.events.some((e) => e.type === 'kick')) kicked = true;
    }
    expect(p.strikeType).toBe('jumpKick');
    expect(kicked).toBe(true);
    expect(b.vel.z).toBeGreaterThan(10);
    run(w, 90, () => [rel]);
    // It ends on the ground and gets up, like a bicycle kick.
    expect(['getup', 'none']).toContain(p.action);
  });
});
