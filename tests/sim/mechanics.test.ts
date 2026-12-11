import { describe, expect, it } from 'vitest';
import { MOVE } from '../../src/sim/config';
import { angleDiff } from '../../src/sim/vec';
import { BTN, type PlayerInput } from '../../src/sim/types';
import { makeInput, stepWorld } from '../../src/sim/world';
import { aimAt, giveBall, makeWorld, placePlayer, run, startPlay } from './helpers';

const speed = (v: { x: number; z: number }): number => Math.hypot(v.x, v.z);

describe('player locomotion', () => {
  it('accelerates to jog and sprint speeds with momentum', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, -10);
    w.ball.pos.x = 12; // keep the ball out of the way (dribbling caps speed)
    w.ball.pos.z = 20;
    const jog = makeInput();
    jog.moveZ = 1;
    run(w, 36, () => [jog]); // 0.6 s
    expect(speed(p.vel)).toBeGreaterThan(MOVE.jogSpeed * 0.95);
    const sprint = { ...jog, buttons: BTN.SPRINT };
    run(w, 90, () => [sprint]); // +1.5 s
    expect(speed(p.vel)).toBeGreaterThan(MOVE.sprintSpeed * 0.95);
    expect(p.stamina).toBeLessThan(1);
  });

  it('a 90-degree cut takes longer and sheds more speed at sprint than at jog', () => {
    const cut = (sprinting: boolean): { ticks: number; keep: number } => {
      const w = makeWorld(1, 0, { mode: 'freeplay' });
      const p = w.players[0]!;
      placePlayer(p, -8, -12);
      w.ball.pos.x = 12;
      const fwd = makeInput();
      fwd.moveZ = 1;
      fwd.buttons = sprinting ? BTN.SPRINT : 0;
      run(w, 120, () => [fwd]);
      const entry = speed(p.vel);
      const right = { ...fwd, moveZ: 0, moveX: 1 };
      let t = 0;
      let low = entry;
      while (Math.atan2(p.vel.x, p.vel.z) < Math.PI / 2 - 0.05 && t < 200) {
        stepWorld(w, [right]);
        if (t === 0) expect(p.cutT).toBeGreaterThan(0); // a planted cut, not an arc
        low = Math.min(low, speed(p.vel));
        t++;
      }
      return { ticks: t, keep: low / entry };
    };
    const jog = cut(false);
    const sprint = cut(true);
    expect(sprint.ticks).toBeGreaterThan(jog.ticks * 1.3);
    expect(sprint.keep).toBeLessThan(0.85); // brief momentum loss in the plant
    expect(sprint.keep).toBeGreaterThan(0.5);
  });

  it('a 45-degree change at sprint is a smooth arc that keeps most of the speed', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, -8, -12);
    w.ball.pos.x = 12;
    const fwd = { ...makeInput(), moveZ: 1, buttons: BTN.SPRINT };
    run(w, 120, () => [fwd]);
    const entry = speed(p.vel);
    const diag = { ...fwd, moveX: Math.SQRT1_2, moveZ: Math.SQRT1_2 };
    let low = entry;
    for (let i = 0; i < 30; i++) {
      stepWorld(w, [diag]);
      expect(p.cutT).toBe(0);
      low = Math.min(low, speed(p.vel));
    }
    expect(low / entry).toBeGreaterThan(0.9);
    expect(Math.atan2(p.vel.x, p.vel.z)).toBeCloseTo(Math.PI / 4, 1);
  });

  it('releasing the stick brakes over a few steps instead of stopping dead', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, -14);
    w.ball.pos.x = 12;
    const fwd = { ...makeInput(), moveZ: 1, buttons: BTN.SPRINT };
    run(w, 120, () => [fwd]);
    const z0 = p.pos.z;
    let ticks = 0;
    while (speed(p.vel) > 0.05 && ticks < 120) {
      stepWorld(w, [makeInput()]);
      if (ticks === 2) expect(p.loco).toBe('brake');
      ticks++;
    }
    const stopTime = ticks / 60;
    expect(stopTime).toBeGreaterThan(0.35);
    expect(stopTime).toBeLessThan(0.7);
    expect(p.pos.z - z0).toBeGreaterThan(1.2);
    expect(p.pos.z - z0).toBeLessThan(3);
  });

  it('a full reversal at sprint brakes along the line with the body side-on, then pushes off', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, -14);
    w.ball.pos.x = 12;
    const fwd = { ...makeInput(), moveZ: 1, buttons: BTN.SPRINT };
    run(w, 120, () => [fwd]);
    const back = { ...fwd, moveZ: -1 };
    stepWorld(w, [back]);
    expect(p.loco).toBe('pivot');
    let sawSideOn = false;
    let ticks = 1;
    while (p.vel.z > 0 && ticks < 60) {
      stepWorld(w, [back]);
      expect(Math.abs(p.vel.x)).toBeLessThan(0.01); // braking along the old line, no swerve
      const facing = Math.abs(angleDiff(0, p.yaw));
      if (facing > 1.2 && facing < 2.0) sawSideOn = true;
      ticks++;
    }
    expect(sawSideOn).toBe(true);
    expect(ticks / 60).toBeGreaterThan(0.2); // not instant
    expect(ticks / 60).toBeLessThan(0.45);
    expect(p.pushT).toBeGreaterThan(0); // push-off into the new direction
    run(w, 30, () => [back]);
    expect(p.vel.z).toBeLessThan(-4);
  });

  it('has no diagonal speed bonus', () => {
    const top = (mx: number, mz: number): number => {
      const w = makeWorld(1, 0, { mode: 'freeplay' });
      const p = w.players[0]!;
      placePlayer(p, 0, 0);
      w.ball.pos.x = 12;
      run(w, 90, () => [{ ...makeInput(), moveX: mx, moveZ: mz }]);
      return speed(p.vel);
    };
    expect(top(1, 1)).toBeCloseTo(top(0, 1), 3);
  });

  it('surge bursts above sprint speed smoothly, then settles back', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, -18);
    w.ball.pos.x = 12;
    const fwd = { ...makeInput(), moveZ: 1, buttons: BTN.SPRINT };
    run(w, 100, () => [fwd]);
    const before = speed(p.vel);
    stepWorld(w, [{ ...fwd, buttons: BTN.SPRINT | BTN.DASH }]);
    expect(p.surgeT).toBeGreaterThan(0);
    let peak = 0;
    let prev = speed(p.vel);
    for (let i = 0; i < 50; i++) {
      stepWorld(w, [fwd]);
      const s = speed(p.vel);
      expect(s - prev).toBeLessThan(0.5); // no teleport: at most ~30 m/s² in a tick
      prev = s;
      peak = Math.max(peak, s);
    }
    expect(peak).toBeGreaterThan(before + 1.2);
    run(w, 60, () => [fwd]);
    expect(speed(p.vel)).toBeLessThan(MOVE.sprintSpeed + 0.05);
    // Cooldown: an immediate second press does nothing.
    const stamina = p.stamina;
    stepWorld(w, [{ ...fwd, buttons: BTN.SPRINT | BTN.DASH }]);
    expect(p.surgeT).toBe(0);
    expect(p.stamina).toBeLessThanOrEqual(stamina);
  });

  it('low stamina weakens sprint and surge but never disables them', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, -18);
    w.ball.pos.x = 12;
    p.stamina = 0;
    p.exhausted = true;
    const fwd = { ...makeInput(), moveZ: 1, buttons: BTN.SPRINT };
    run(w, 120, () => [fwd]);
    const tired = speed(p.vel);
    expect(tired).toBeGreaterThan(MOVE.jogSpeed + 0.5);
    expect(tired).toBeLessThan(MOVE.sprintSpeed - 1);
    stepWorld(w, [{ ...fwd, buttons: BTN.SPRINT | BTN.DASH }]);
    expect(p.surgeT).toBeGreaterThan(0);
    expect(p.surgePow).toBeGreaterThanOrEqual(MOVE.surgeMinStrength - 1e-6);
    expect(p.surgePow).toBeLessThan(0.6);
  });

  it('sprinting drains stamina until exhausted, then recovers', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    const inp = makeInput();
    inp.moveX = 1;
    inp.buttons = BTN.SPRINT;
    // Run in circles to stay inside the arena.
    for (let t = 0; t < 60 * 8; t++) {
      const a = t / 60;
      inp.moveX = Math.cos(a);
      inp.moveZ = Math.sin(a);
      stepWorld(w, [inp]);
    }
    expect(p.exhausted).toBe(true);
    run(w, 60 * 4, () => [makeInput()]);
    expect(p.exhausted).toBe(false);
    expect(p.stamina).toBeGreaterThan(0.3);
  });

  it('jumps and lands', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    w.ball.pos.x = 10; // keep ball away so space isn't a flick
    const j = { ...makeInput(), buttons: BTN.JUMP };
    stepWorld(w, [j]);
    let maxY = 0;
    run(w, 90, () => [makeInput()]);
    // re-run tracking height
    const w2 = makeWorld(1, 0, { mode: 'freeplay' });
    w2.ball.pos.x = 10;
    stepWorld(w2, [j]);
    for (let i = 0; i < 90; i++) {
      stepWorld(w2, [makeInput()]);
      maxY = Math.max(maxY, w2.players[0]!.pos.y);
    }
    expect(maxY).toBeGreaterThan(0.9);
    expect(w2.players[0]!.onGround).toBe(true);
    expect(p.onGround).toBe(true);
  });
});

describe('possession', () => {
  it('controls a slow ball and refuses a fast one', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, 0);
    const b = w.ball;
    b.pos.x = 0;
    b.pos.y = 0.17;
    b.pos.z = 3;
    b.vel.z = -4;
    b.vel.x = b.vel.y = 0;
    run(w, 60, () => [makeInput()]);
    expect(b.owner).toBe(p.id);

    const w2 = makeWorld(1, 0, { mode: 'freeplay' });
    const p2 = w2.players[0]!;
    placePlayer(p2, 0, 0);
    const b2 = w2.ball;
    b2.pos.x = 0;
    b2.pos.y = 0.17;
    b2.pos.z = 3;
    b2.vel.z = -25;
    // It reaches the body after ~5 ticks and must bounce off, not stick. (The soft pop-up
    // that follows may be chested down afterwards; that is a separate, later touch.)
    let owned = false;
    for (let i = 0; i < 18; i++) {
      stepWorld(w2, [makeInput()]);
      if (b2.owner === p2.id) owned = true;
    }
    expect(owned).toBe(false);
    expect(b2.vel.z).toBeGreaterThan(-5);
  });

  it('keeps the ball while dribbling at speed', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, -15);
    giveBall(w, p);
    const inp = makeInput();
    inp.moveZ = 1;
    inp.buttons = BTN.SPRINT;
    run(w, 150, () => [inp]);
    expect(w.ball.owner).toBe(p.id);
    expect(p.pos.z).toBeGreaterThan(-6);
  });
});

describe('shooting and passing', () => {
  it('a charged shot at an empty goal scores', () => {
    const w = makeWorld(1, 1, { mode: 'match' });
    startPlay(w);
    const p = w.players[0]!;
    const opp = w.players[1]!;
    placePlayer(opp, 15, -20); // far away, not in goal
    placePlayer(p, 0, w.arena.halfL - 14);
    giveBall(w, p);
    const target = { x: 1, y: 1.0, z: w.arena.halfL };
    const hold = aimAt(p, target.x, target.y, target.z, { buttons: BTN.SHOOT });
    const release = aimAt(p, target.x, target.y, target.z, { buttons: 0 });
    run(w, 30, () => [hold, undefined]);
    run(w, 120, () => [release, undefined]);
    expect(w.match.score[0]).toBe(1);
    expect(p.stats.goals).toBe(1);
    expect(p.stats.shots).toBe(1);
    expect(p.stats.shotsOnTarget).toBe(1);
  });

  it('a pass reaches a teammate who controls it', () => {
    const w = makeWorld(2, 0, { mode: 'match' });
    startPlay(w);
    const a = w.players[0]!;
    const b = w.players[1]!;
    placePlayer(a, -6, -5, Math.PI / 2);
    placePlayer(b, 7, -3, -Math.PI / 2);
    giveBall(w, a);
    const tap = aimAt(a, b.pos.x, 0, b.pos.z, { buttons: BTN.PASS });
    const rel = aimAt(a, b.pos.x, 0, b.pos.z);
    stepWorld(w, [tap, undefined]);
    run(w, 200, () => [rel, undefined]);
    expect(w.ball.owner).toBe(b.id);
    expect(a.stats.passesCompleted).toBe(1);
  });

  it('curve input bends the shot', () => {
    const shotX = (lateral: number): number => {
      const w = makeWorld(1, 0, { mode: 'freeplay' });
      const p = w.players[0]!;
      placePlayer(p, 0, -10);
      giveBall(w, p);
      const target = { x: 0, y: 1.2, z: w.arena.halfL };
      const hold = aimAt(p, target.x, target.y, target.z, { buttons: BTN.SHOOT });
      const release = aimAt(p, target.x, target.y, target.z, { moveX: lateral });
      run(w, 25, () => [hold]);
      run(w, 70, () => [release]);
      return w.ball.pos.x;
    };
    const straight = shotX(0);
    // Right of +Z is -X; holding "right" (moveX = -1 in world X) curves right.
    const curved = shotX(-1);
    expect(curved).toBeLessThan(straight - 1.0);
  });

  it('push ball knocks it ahead and the carrier can re-collect it', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, -15);
    giveBall(w, p);
    const run1 = { ...makeInput(), moveZ: 1, buttons: BTN.SPRINT };
    run(w, 60, () => [run1]);
    const push = { ...run1, buttons: BTN.SPRINT | BTN.PUSH };
    stepWorld(w, [push]);
    let released = false;
    let recollected = false;
    for (let i = 0; i < 150; i++) {
      stepWorld(w, [run1]);
      if (w.ball.owner === -1) released = true;
      if (released && w.ball.owner === p.id) recollected = true;
    }
    expect(released).toBe(true);
    expect(recollected).toBe(true);
  });
});

describe('defense', () => {
  it('a standing tackle in range dispossesses the dribbler', () => {
    const w = makeWorld(1, 1, { mode: 'match' });
    startPlay(w);
    const atk = w.players[0]!;
    const def = w.players[1]!;
    placePlayer(atk, 0, 0, 0);
    giveBall(w, atk);
    placePlayer(def, 0, 1.9, Math.PI);
    const press = { ...makeInput(), buttons: BTN.SHOOT };
    let success = false;
    stepWorld(w, [makeInput(), press]);
    for (let i = 0; i < 30; i++) {
      stepWorld(w, [makeInput(), makeInput()]);
      if (w.events.some((e) => e.type === 'tackle' && e.success)) success = true;
    }
    expect(success).toBe(true);
    expect(w.ball.owner).not.toBe(atk.id);
    expect(def.stats.tackles).toBe(1);
  });

  it('a slide tackle knocks the ball away and leaves the slider recovering', () => {
    const w = makeWorld(1, 1, { mode: 'match' });
    startPlay(w);
    const atk = w.players[0]!;
    const def = w.players[1]!;
    placePlayer(atk, 0, 5, Math.PI / 2);
    giveBall(w, atk);
    placePlayer(def, 0, -1, 0);
    const runIn = { ...makeInput(), moveZ: 1, buttons: BTN.SPRINT };
    run(w, 25, () => [makeInput(), runIn]);
    const slide = { ...runIn, buttons: BTN.SPRINT | BTN.SLIDE };
    stepWorld(w, [makeInput(), slide]);
    expect(def.action).toBe('slide');
    run(w, 40, () => [makeInput(), runIn]);
    expect(w.ball.owner).not.toBe(atk.id);
    expect(['getup', 'slide']).toContain(def.action);
  });
});

describe('volleys and keepers', () => {
  it('a well-timed release volleys a lofted ball toward goal', () => {
    const w = makeWorld(1, 0, { mode: 'freeplay' });
    const p = w.players[0]!;
    placePlayer(p, 0, 8, 0);
    const b = w.ball;
    // Ball dropping in front of the player at around waist/head height.
    b.owner = -1;
    b.pos.x = 0.1;
    b.pos.y = 4;
    b.pos.z = 2;
    b.vel.x = 0;
    b.vel.y = 1.5;
    b.vel.z = 6;
    const target = { x: 0, y: 1, z: w.arena.halfL };
    const hold = aimAt(p, target.x, target.y, target.z, { buttons: BTN.SHOOT });
    const rel = aimAt(p, target.x, target.y, target.z);
    let started = false;
    let kicked = false;
    for (let i = 0; i < 120 && !kicked; i++) {
      // Release when the ball is about 0.25 s away from the player's position.
      const dz = p.pos.z - b.pos.z;
      const timeTo = dz / Math.max(0.1, b.vel.z);
      const releaseNow = !started && timeTo < 0.25;
      if (releaseNow) started = true;
      stepWorld(w, [started ? rel : hold]);
      if (w.events.some((e) => e.type === 'kick')) kicked = true;
    }
    expect(started).toBe(true);
    expect(['volley', 'header', 'kick', 'sideVolley']).toContain(p.strikeType);
    expect(kicked).toBe(true);
    expect(b.vel.z).toBeGreaterThan(8);
  });

  it('a keeper catches a moderate shot hit straight at them', () => {
    const w = makeWorld(1, 1, { mode: 'match' });
    startPlay(w);
    const shooter = w.players[0]!;
    const gk = w.players[1]!;
    placePlayer(gk, 0, w.arena.halfL - 1.0, Math.PI);
    placePlayer(shooter, 0, w.arena.halfL - 14, 0);
    run(w, 2, () => []);
    expect(gk.isGK).toBe(true);
    giveBall(w, shooter);
    const target = { x: 0, y: 1.3, z: w.arena.halfL };
    const hold = aimAt(shooter, target.x, target.y, target.z, { buttons: BTN.SHOOT });
    const rel = aimAt(shooter, target.x, target.y, target.z);
    run(w, 6, () => [hold, undefined]);
    run(w, 90, () => [rel, undefined]);
    expect(w.match.score[0]).toBe(0);
    expect(w.ball.owner).toBe(gk.id);
    expect(w.ball.held).toBe(true);
    expect(gk.stats.saves).toBe(1);
  });

  it('goalkeeper role follows whoever is in the box', () => {
    const w = makeWorld(2, 0, { mode: 'match' });
    startPlay(w);
    const a = w.players[0]!;
    const b = w.players[1]!;
    placePlayer(a, 0, -w.arena.halfL + 2);
    placePlayer(b, 5, -5);
    run(w, 2, () => []);
    expect(a.isGK).toBe(true);
    expect(b.isGK).toBe(false);
    placePlayer(a, 0, 0);
    placePlayer(b, 1, -w.arena.halfL + 2);
    run(w, 2, () => []);
    expect(a.isGK).toBe(false);
    expect(b.isGK).toBe(true);
  });
});

describe('inputs are plain data', () => {
  it('identical inputs produce identical worlds (determinism)', () => {
    const mk = () => makeWorld(3, 3, { seed: 42 });
    const w1 = mk();
    const w2 = mk();
    const inputs: PlayerInput[] = [];
    for (let t = 0; t < 600; t++) {
      const i = makeInput();
      i.moveX = Math.sin(t / 30);
      i.moveZ = Math.cos(t / 47);
      i.buttons = t % 90 < 20 ? BTN.SHOOT : t % 50 < 3 ? BTN.PASS : BTN.SPRINT;
      inputs.push(i);
    }
    for (let t = 0; t < 600; t++) {
      stepWorld(w1, [inputs[t]]);
      stepWorld(w2, [inputs[t]]);
    }
    expect(JSON.stringify(w1.players)).toBe(JSON.stringify(w2.players));
    expect(JSON.stringify(w1.ball)).toBe(JSON.stringify(w2.ball));
  });
});
