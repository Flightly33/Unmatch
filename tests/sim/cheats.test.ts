import { describe, expect, it } from 'vitest';
import { BTN, type World } from '../../src/sim/types';
import { makeInput } from '../../src/sim/world';
import { aimAt, giveBall, makeWorld, placePlayer, run, startPlay } from './helpers';

/** Shooter (team 0) with the ball, a keeper on the opposing line and a defender in between. */
function setup(x: number, z: number): World {
  const w = makeWorld(1, 2, { mode: 'match' });
  startPlay(w);
  const [shooter, gk, def] = [w.players[0]!, w.players[1]!, w.players[2]!];
  placePlayer(gk, 0, w.arena.halfL - 1.0, Math.PI);
  placePlayer(def, x * 0.5, (z + w.arena.halfL) / 2, Math.PI);
  placePlayer(shooter, x, z, 0);
  run(w, 2, () => []);
  giveBall(w, shooter);
  return w;
}

/** Charge and release a shot aimed AWAY from goal (at the shooter's own end). */
function shootBackwards(w: World): void {
  const s = w.players[0]!;
  const hold = aimAt(s, s.pos.x, 0.5, -w.arena.halfL, { buttons: BTN.SHOOT });
  const rel = aimAt(s, s.pos.x, 0.5, -w.arena.halfL);
  run(w, 12, () => [hold]);
  run(w, 150, () => [rel]);
}

describe('admin cheats', () => {
  it('auto goal scores from anywhere, even aimed the wrong way, through a keeper and a defender', () => {
    for (const [x, z] of [[0, 0], [-8, -10], [9, 5], [3, -16]] as const) {
      const w = setup(x, z);
      w.players[0]!.cheatGoal = true;
      shootBackwards(w);
      expect(w.match.score[0], `from (${x}, ${z})`).toBe(1);
      expect(w.match.score[1]).toBe(0);
    }
  });

  it('without the cheat the same backwards shot does not score', () => {
    const w = setup(0, 0);
    shootBackwards(w);
    expect(w.match.score[0]).toBe(0);
  });

  it('fly: Jump rises, letting go hovers, Stance sinks back to the ground', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    startPlay(w);
    const p = w.players[0]!;
    p.cheatFly = true;
    const up = makeInput();
    up.buttons = BTN.JUMP;
    run(w, 60, () => [up]);
    expect(p.onGround).toBe(false);
    expect(p.pos.y).toBeGreaterThan(4);
    const y = p.pos.y;
    run(w, 60, () => [makeInput()]);
    expect(Math.abs(p.pos.y - y)).toBeLessThan(1);
    const fwd = makeInput();
    fwd.moveZ = 1;
    const z0 = p.pos.z;
    run(w, 60, () => [fwd]);
    expect(p.pos.z - z0).toBeGreaterThan(5);
    expect(p.pos.y).toBeGreaterThan(3);
    const down = makeInput();
    down.buttons = BTN.STANCE;
    run(w, 180, () => [down]);
    expect(p.onGround).toBe(true);
    expect(p.pos.y).toBe(0);
  });

  it('without fly, Jump is a normal hop', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    startPlay(w);
    const p = w.players[0]!;
    const up = makeInput();
    up.buttons = BTN.JUMP;
    let peak = 0;
    for (let i = 0; i < 90; i++) {
      run(w, 1, () => [up]);
      peak = Math.max(peak, p.pos.y);
    }
    expect(peak).toBeLessThan(2);
  });
});
