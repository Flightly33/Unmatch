// Per-player action state machine: input edges -> charges / actions, action timing,
// contact moments, scripted movement and recovery windows (so nothing can be spammed).

import { ownGoalZ } from './arena';
import { setRollingSpin } from './ball';
import { ACTION, BALL, GK, MOVE, PASS, SHOT, SLIDE, TACKLE } from './config';
import { BallPath, predictBall } from './predict';
import {
  aimTarget,
  flickVelocity,
  kickBall,
  lobVelocity,
  passVelocity,
  puntVelocity,
  pushVelocity,
  shotVelocity,
  throwVelocity,
} from './kick';
import { beginSurge, speedXZ } from './player';
import { registerTouch, releaseBall } from './possession';
import { resolveStrike, startStrike } from './strike';
import { BTN, type ActionKind, type PlayerInput, type PlayerState, type World } from './types';
import { turnToward, v3, yawOf, type Vec3 } from './vec';

const R = BALL.radius;
const vel = v3();
const spin = v3();
const gkPath = new BallPath(60);

export function startAction(p: PlayerState, kind: ActionKind, dur: number, contact = 0): void {
  p.action = kind;
  p.actionT = 0;
  p.actionDur = dur;
  p.contactT = contact;
  p.actionDone = false;
  p.actionFlag = false;
  p.warpX = p.warpZ = 0;
}

export function cancelCharge(p: PlayerState): void {
  p.chargeKind = 'none';
  p.charge = 0;
  p.curl = 0;
}

export function stumble(w: World, p: PlayerState, dur: number = ACTION.stumble.dur): void {
  if (p.action === 'knockdown' || p.action === 'getup' || p.action === 'slide') return;
  if (w.ball.owner === p.id && w.ball.held) return;
  cancelCharge(p);
  startAction(p, 'stumble', dur);
}

export function knockDown(w: World, p: PlayerState, by: number): void {
  const b = w.ball;
  if (b.owner === p.id) {
    if (b.held) return; // keepers holding the ball can't be taken out
    releaseBall(w);
    b.vel.x = p.vel.x * 0.7;
    b.vel.z = p.vel.z * 0.7;
    b.vel.y = 0.5;
  }
  cancelCharge(p);
  startAction(p, 'knockdown', ACTION.knockdown.dur);
  p.noTouch = 0.6;
  w.events.push({ type: 'knockdown', player: p.id, by });
}

const isDown = (p: PlayerState): boolean =>
  p.action === 'knockdown' || p.action === 'getup' || p.action === 'slide' || p.action === 'dive' || p.action === 'gkDive';

function moveDir(p: PlayerState, inp: PlayerInput): { x: number; z: number } {
  const l = Math.hypot(inp.moveX, inp.moveZ);
  if (l > 0.2) return { x: inp.moveX / l, z: inp.moveZ / l };
  const s = speedXZ(p);
  if (s > 0.5) return { x: p.vel.x / s, z: p.vel.z / s };
  return { x: Math.sin(p.yaw), z: Math.cos(p.yaw) };
}

// ---------------------------------------------------------------------------------------
// Starting actions

function startTackle(w: World, p: PlayerState): void {
  if (p.cdTackle > 0) return;
  const b = w.ball;
  let dx = b.pos.x - p.pos.x;
  let dz = b.pos.z - p.pos.z;
  const l = Math.hypot(dx, dz);
  if (l > 0.01 && l < TACKLE.range + 1) {
    dx /= l;
    dz /= l;
  } else {
    dx = Math.sin(p.yaw);
    dz = Math.cos(p.yaw);
  }
  startAction(p, 'tackle', ACTION.tackle.dur);
  p.actionDirX = dx;
  p.actionDirZ = dz;
  p.actionFlag = p.stance; // stance tackles reach further
  const lunge = TACKLE.lunge * (p.stance ? 1.2 : 1);
  p.vel.x += dx * lunge;
  p.vel.z += dz * lunge;
  const s = speedXZ(p);
  if (s > 8.5) {
    p.vel.x *= 8.5 / s;
    p.vel.z *= 8.5 / s;
  }
  p.stance = false;
  p.cdTackle = TACKLE.cooldown;
}

function startSlide(w: World, p: PlayerState, inp: PlayerInput): void {
  const s = speedXZ(p);
  if (s < SLIDE.minSpeed) {
    startTackle(w, p);
    return;
  }
  if (p.cdSlide > 0 || !p.onGround) return;
  const d = moveDir(p, inp);
  // Slides follow momentum; input can only bend it slightly.
  const vx = p.vel.x / s;
  const vz = p.vel.z / s;
  let dx = vx * 0.8 + d.x * 0.2;
  let dz = vz * 0.8 + d.z * 0.2;
  const l = Math.hypot(dx, dz) || 1;
  dx /= l;
  dz /= l;
  startAction(p, 'slide', ACTION.slide.dur);
  p.actionDirX = dx;
  p.actionDirZ = dz;
  p.actionPower = Math.min(SLIDE.maxSpeed, s * 1.15 + 1.5);
  p.yaw = yawOf(dx, dz);
  p.stance = false;
  w.events.push({ type: 'slide', player: p.id });
}

/** Surge: a short burst above sprint speed. Smooth acceleration, no teleport. */
function startSurge(w: World, p: PlayerState): void {
  if (p.cdSurge > 0 || !p.onGround) return;
  beginSurge(w, p, MOVE.surgeDur, 1, MOVE.surgeCost);
  p.cdSurge = MOVE.surgeCooldown;
  p.stance = false;
  p.dribbling = false;
}

function startFieldDive(w: World, p: PlayerState, inp: PlayerInput): void {
  if (p.cdDive > 0 || !p.onGround) return;
  // A dive at a ball in reach becomes a diving header.
  if (startStrike(w, p, inp, 'shot', 0.6, true)) {
    p.cdDive = 1.0;
    return;
  }
  const d = moveDir(p, inp);
  startAction(p, 'dive', ACTION.dive.dur);
  p.actionDirX = d.x;
  p.actionDirZ = d.z;
  p.vel.x = d.x * 6 + p.vel.x * 0.3;
  p.vel.z = d.z * 6 + p.vel.z * 0.3;
  p.vel.y = 2.4;
  p.onGround = false;
  p.yaw = yawOf(d.x, d.z);
  p.cdDive = 1.6;
  w.events.push({ type: 'dive', player: p.id });
}

/** Keeper dive. Direction from the stick; height read from the incoming ball (assisted). */
function startGkDive(w: World, p: PlayerState, inp: PlayerInput): void {
  if (p.cdDive > 0 || !p.onGround) return;
  const b = w.ball;
  const l = Math.hypot(inp.moveX, inp.moveZ);
  startAction(p, 'gkDive', ACTION.gkDive.dur);
  p.cdDive = GK.diveCooldown;
  // Predict ball height when it reaches the keeper's depth.
  let ballH = 1.0;
  if (b.owner < 0) {
    predictBall(gkPath, b, w.arena, 1.2, 1 / 30, 2);
    let bestD = Infinity;
    for (let i = 0; i < gkPath.n; i++) {
      const dz = Math.abs(gkPath.z[i]! - p.pos.z);
      if (dz < bestD) {
        bestD = dz;
        ballH = gkPath.y[i]!;
      }
    }
  }
  if (l < 0.2) {
    // Straight up: a set jump with arms raised.
    p.actionDirX = Math.sin(p.yaw) * 0.01;
    p.actionDirZ = Math.cos(p.yaw) * 0.01;
    p.vel.x *= 0.3;
    p.vel.z *= 0.3;
    p.vel.y = 5.2;
    p.actionVariant = 2;
  } else {
    const dx = inp.moveX / l;
    const dz = inp.moveZ / l;
    p.actionDirX = dx;
    p.actionDirZ = dz;
    p.vel.x = dx * GK.diveSpeed;
    p.vel.z = dz * GK.diveSpeed;
    if (ballH < 0.6) {
      p.vel.y = 1.6;
      p.actionVariant = 0;
    } else if (ballH < 1.6) {
      p.vel.y = 3.0;
      p.actionVariant = 1;
    } else {
      p.vel.y = 4.6;
      p.actionVariant = 2;
    }
    // Side relative to facing, for animation mirroring.
    const rx = -Math.cos(p.yaw);
    const rz = Math.sin(p.yaw);
    p.actionSide = dx * rx + dz * rz >= 0 ? 1 : -1;
  }
  p.onGround = false;
  w.events.push({ type: 'dive', player: p.id });
}

/** Rainbow flick: roll the ball up the back of the leg and over your own head. */
function startRainbow(p: PlayerState): void {
  if (p.cdPush > 0 || !p.onGround) return;
  startAction(p, 'rainbow', ACTION.rainbow.dur, ACTION.rainbow.contact);
  p.cdPush = 1.1;
}

/** Released over the head: a high, soft arc that drops ~3 m ahead of the runner. */
function rainbowVelocity(p: PlayerState, outVel: Vec3, outSpin: Vec3): void {
  const fx = Math.sin(p.yaw);
  const fz = Math.cos(p.yaw);
  const along = Math.max(0, p.vel.x * fx + p.vel.z * fz);
  const fwd = along * 0.95 + 3.3;
  outVel.x = fx * fwd;
  outVel.y = 3.4;
  outVel.z = fz * fwd;
  // A little topspin so it dips down onto the runner's path.
  outSpin.x = fz * 7;
  outSpin.y = 0;
  outSpin.z = -fx * 7;
}

function startKick(p: PlayerState, kind: 'shoot' | 'pass' | 'lob' | 'gkThrow' | 'gkPunt', charge: number): void {
  const t = ACTION[kind];
  startAction(p, kind, t.dur, t.contact);
  p.actionPower = charge;
  p.actionSide = 1;
  cancelCharge(p);
}

function fireCharge(w: World, p: PlayerState, inp: PlayerInput): void {
  const b = w.ball;
  const hasBall = b.owner === p.id;
  const holding = hasBall && b.held;
  const kind = p.chargeKind;
  const charge = p.charge;
  const curl = p.curl;
  if (kind === 'shoot') {
    if (holding) startKick(p, 'gkPunt', charge);
    else if (hasBall) startKick(p, 'shoot', charge);
    else startStrike(w, p, inp, 'shot', charge);
  } else if (kind === 'pass') {
    if (holding) startKick(p, 'gkThrow', charge);
    else if (hasBall) startKick(p, 'pass', charge);
    else startStrike(w, p, inp, 'pass', charge);
  } else if (kind === 'lob') {
    if (holding) startKick(p, 'gkThrow', 0.9);
    else if (hasBall) startKick(p, 'lob', charge);
    else cancelCharge(p);
  }
  cancelCharge(p);
  // A curled shot keeps its curl until the foot meets the ball.
  if (kind === 'shoot') p.curl = curl;
}

// ---------------------------------------------------------------------------------------
// Contacts

function performKick(w: World, p: PlayerState, inp: PlayerInput, target: Vec3 | null): void {
  const b = w.ball;
  if (b.owner !== p.id) {
    // Lost it during the wind-up.
    p.actionFlag = true;
    w.events.push({ type: 'whiff', player: p.id });
    return;
  }
  const tgt = target ?? aimTarget(w, inp);
  switch (p.action) {
    case 'shoot': {
      const speed = shotVelocity(w, p, inp, tgt, p.actionPower, vel, spin);
      kickBall(w, p, vel, spin, 'shot', speed / SHOT.maxTotal);
      p.curl = 0;
      break;
    }
    case 'pass':
      passVelocity(w, p, tgt, p.actionPower, vel, spin);
      kickBall(w, p, vel, spin, 'pass', 0.3 + p.actionPower * 0.4);
      break;
    case 'lob':
      lobVelocity(w, p, tgt, p.actionPower, vel, spin);
      kickBall(w, p, vel, spin, 'lob', 0.45);
      break;
    case 'push':
      pushVelocity(p, inp, vel, spin);
      kickBall(w, p, vel, spin, 'push', 0.25, 0.24);
      // Knock it ahead and chase: a short surge to catch up with the ball.
      beginSurge(w, p, MOVE.pushSurgeDur, MOVE.pushSurgeStrength, MOVE.pushSurgeCost);
      break;
    case 'flick':
      flickVelocity(p, inp, vel, spin);
      kickBall(w, p, vel, spin, 'flick', 0.3, 0.36);
      break;
    case 'rainbow':
      rainbowVelocity(p, vel, spin);
      kickBall(w, p, vel, spin, 'rainbow', 0.3, 0.5);
      break;
    case 'gkPunt':
      b.held = false;
      puntVelocity(w, tgt, p.actionPower, vel, spin);
      kickBall(w, p, vel, spin, 'punt', 0.8, 0.4);
      break;
    case 'gkThrow':
      b.held = false;
      throwVelocity(w, p, tgt, p.actionPower, vel, spin);
      kickBall(w, p, vel, spin, 'throw', 0.4, 0.4);
      break;
    default:
      break;
  }
}

function stepTackle(w: World, p: PlayerState, dt: number): void {
  p.yaw = turnToward(p.yaw, yawOf(p.actionDirX, p.actionDirZ), 20 * dt);
  if (p.actionDone || p.actionT < ACTION.tackle.activeStart || p.actionT > ACTION.tackle.activeEnd) return;
  const b = w.ball;
  if (b.held || b.pos.y > 0.95) return;
  const fx = p.pos.x + p.actionDirX * TACKLE.footOffset;
  const fz = p.pos.z + p.actionDirZ * TACKLE.footOffset;
  const dx = b.pos.x - fx;
  const dz = b.pos.z - fz;
  const reach = TACKLE.hitRadius + (p.actionFlag ? TACKLE.stanceReachBonus : 0);
  if (dx * dx + dz * dz > reach * reach) return;
  p.actionDone = true;
  const victimId = b.owner;
  releaseBall(w);
  b.vel.x = p.actionDirX * TACKLE.pokeSpeed + p.vel.x * 0.35;
  b.vel.z = p.actionDirZ * TACKLE.pokeSpeed + p.vel.z * 0.35;
  b.vel.y = 0.8;
  if (b.pos.y < R + 0.02) b.pos.y = R + 0.02;
  setRollingSpin(b);
  registerTouch(w, p, 'tackle');
  let target = -1;
  if (victimId >= 0 && victimId !== p.id) {
    const v = w.players[victimId]!;
    if (v.team !== p.team) {
      target = v.id;
      v.noTouch = TACKLE.victimNoTouch;
      stumble(w, v);
      p.stats.tackles++;
    }
  }
  w.events.push({ type: 'tackle', player: p.id, target, success: true });
  // A clean tackle recovers quickly so the tackler can collect.
  p.actionDur = Math.min(p.actionDur, p.actionT + 0.12);
}

function stepSlide(w: World, p: PlayerState): void {
  const k = 1 - 0.72 * Math.min(1, p.actionT / p.actionDur);
  const sp = p.actionPower * k;
  p.vel.x = p.actionDirX * sp;
  p.vel.z = p.actionDirZ * sp;
  p.yaw = yawOf(p.actionDirX, p.actionDirZ);
  if (p.actionT < ACTION.slide.activeStart || p.actionT > ACTION.slide.activeEnd) return;
  const fx = p.pos.x + p.actionDirX * SLIDE.footOffset;
  const fz = p.pos.z + p.actionDirZ * SLIDE.footOffset;
  const b = w.ball;
  if (!p.actionDone && !b.held && b.owner !== p.id) {
    const dx = b.pos.x - fx;
    const dy = b.pos.y - 0.2;
    const dz = b.pos.z - fz;
    const reach = R + SLIDE.ballRadius;
    if (dx * dx + dy * dy + dz * dz < reach * reach) {
      p.actionDone = true;
      const victimId = b.owner;
      releaseBall(w);
      b.vel.x = p.actionDirX * (6.5 + sp * 0.55);
      b.vel.z = p.actionDirZ * (6.5 + sp * 0.55);
      b.vel.y = 1.4;
      if (b.pos.y < R + 0.02) b.pos.y = R + 0.02;
      setRollingSpin(b);
      registerTouch(w, p, 'slide');
      p.noTouch = 0.3;
      let target = -1;
      if (victimId >= 0) {
        const v = w.players[victimId]!;
        if (v.team !== p.team) {
          target = v.id;
          v.noTouch = TACKLE.victimNoTouch;
          p.stats.tackles++;
        }
      }
      w.events.push({ type: 'tackle', player: p.id, target, success: true });
    }
  }
  if (!p.actionFlag) {
    for (const q of w.players) {
      if (q.team === p.team || isDown(q) || q.pos.y > 0.5) continue;
      if (w.ball.owner === q.id && w.ball.held) continue;
      const dx = q.pos.x - fx;
      const dz = q.pos.z - fz;
      if (dx * dx + dz * dz < SLIDE.playerRadius * SLIDE.playerRadius) {
        p.actionFlag = true;
        knockDown(w, q, p.id);
        break;
      }
    }
  }
}

function finishAction(p: PlayerState): void {
  switch (p.action) {
    case 'slide':
      startAction(p, 'getup', ACTION.getup.dur);
      p.cdSlide = SLIDE.cooldown;
      return;
    case 'dive':
    case 'gkDive':
    case 'knockdown':
      startAction(p, 'getup', ACTION.getup.dur);
      return;
    case 'strike':
      if (p.strikeType === 'bicycle' || p.strikeType === 'divingHeader' || p.strikeType === 'jumpKick') {
        startAction(p, 'getup', ACTION.getup.dur);
        return;
      }
      break;
    case 'tackle':
      if (!p.actionDone && p.actionDur < ACTION.tackle.dur + 0.01) {
        // Missed: brief vulnerable recovery.
        p.actionDur += ACTION.tackle.missRecover;
        return;
      }
      break;
    default:
      break;
  }
  p.action = 'none';
  p.actionT = 0;
}

function stepAction(w: World, p: PlayerState, inp: PlayerInput, dt: number): void {
  switch (p.action) {
    case 'shoot':
    case 'pass':
    case 'lob':
    case 'push':
    case 'flick':
    case 'rainbow':
    case 'gkThrow':
    case 'gkPunt':
      if (!p.actionDone && p.actionT >= p.contactT) {
        p.actionDone = true;
        performKick(w, p, inp, null);
      }
      break;
    case 'strike':
      if (!p.actionDone) {
        p.pos.x += p.warpX * dt;
        p.pos.z += p.warpZ * dt;
        p.yaw = turnToward(p.yaw, yawOf(p.actionDirX, p.actionDirZ), 16 * dt);
        if (p.actionT >= p.contactT) {
          p.actionDone = true;
          resolveStrike(w, p, inp);
        }
      }
      break;
    case 'tackle':
      stepTackle(w, p, dt);
      break;
    case 'slide':
      stepSlide(w, p);
      break;
    case 'dive':
    case 'gkDive':
      if (p.onGround && p.actionT > 0.1) {
        p.vel.x *= Math.max(0, 1 - 6 * dt);
        p.vel.z *= Math.max(0, 1 - 6 * dt);
      }
      break;
    case 'getup':
    case 'knockdown':
      p.vel.x *= Math.max(0, 1 - 7 * dt);
      p.vel.z *= Math.max(0, 1 - 7 * dt);
      break;
    case 'celebrate':
      if (Math.hypot(inp.moveX, inp.moveZ) > 0.3 || (inp.buttons & ~BTN.SPRINT) !== 0) {
        p.actionT = p.actionDur;
      }
      break;
    default:
      break;
  }
  if (p.action !== 'none' && p.actionT >= p.actionDur) finishAction(p);
}

const BUSY: ReadonlySet<ActionKind> = new Set([
  'shoot',
  'pass',
  'lob',
  'push',
  'flick',
  'rainbow',
  'strike',
  'tackle',
  'slide',
  'getup',
  'dive',
  'gkDive',
  'gkThrow',
  'gkPunt',
  'stumble',
  'knockdown',
]);

/** Process one tick of input edges and advance the current action. */
export function updatePlayerActions(w: World, p: PlayerState, inp: PlayerInput, dt: number, frozen: boolean): void {
  p.cdSlide = Math.max(0, p.cdSlide - dt);
  p.cdSurge = Math.max(0, p.cdSurge - dt);
  p.cdTackle = Math.max(0, p.cdTackle - dt);
  p.cdDive = Math.max(0, p.cdDive - dt);
  p.cdPush = Math.max(0, p.cdPush - dt);
  p.cdJump = Math.max(0, p.cdJump - dt);
  p.noTouch = Math.max(0, p.noTouch - dt);

  const btn = frozen ? 0 : inp.buttons;
  const pressed = btn & ~p.prevButtons;
  const released = ~btn & p.prevButtons;
  p.prevButtons = btn;

  if (frozen) {
    cancelCharge(p);
    p.stance = false;
    p.dribbling = false;
    return;
  }

  if (p.action !== 'none') {
    p.actionT += dt;
    stepAction(w, p, inp, dt);
  }

  const b = w.ball;
  const hasBall = b.owner === p.id;
  const holding = hasBall && b.held;
  if (holding) {
    p.holdTime += dt;
    if (p.holdTime > GK.maxHold && p.action === 'none') {
      // Forced release: throw to the nearest teammate (or upfield).
      autoThrow(w, p);
      return;
    }
  }

  if (BUSY.has(p.action)) {
    if (p.chargeKind !== 'none' && p.action !== 'push') cancelCharge(p);
    p.stance = false;
    p.dribbling = false;
    return;
  }

  if (p.chargeKind !== 'none') {
    const ct = p.chargeKind === 'shoot' ? SHOT.chargeTime : p.chargeKind === 'pass' ? PASS.chargeTime : PASS.lobChargeTime;
    p.charge = Math.min(1, p.charge + dt / ct);
    const bit = p.chargeKind === 'shoot' ? BTN.SHOOT : p.chargeKind === 'pass' ? BTN.PASS : BTN.LOB;
    if (p.chargeKind === 'shoot') p.curl = btn & BTN.CURVE ? 1 : 0;
    if (released & bit) fireCharge(w, p, inp);
    p.stance = false;
    p.dribbling = false;
    return;
  }

  const stanceHeld = (btn & BTN.STANCE) !== 0 && p.onGround && p.surgeT <= 0;
  p.stance = stanceHeld && !hasBall;
  // With the ball at your feet the same button is close control: lower, slower, precise.
  p.dribbling = stanceHeld && hasBall && !holding;

  if (pressed === 0) return;
  if (p.action === 'celebrate') p.action = 'none';

  const opponentOwner = b.owner >= 0 && !b.held && w.players[b.owner]!.team !== p.team;
  const distToBall = Math.hypot(b.pos.x - p.pos.x, b.pos.z - p.pos.z);

  if (pressed & BTN.SHOOT) {
    if (opponentOwner && distToBall < TACKLE.range) startTackle(w, p);
    else {
      p.chargeKind = 'shoot';
      p.charge = 0;
    }
    return;
  }
  if (pressed & BTN.PASS) {
    p.chargeKind = 'pass';
    p.charge = 0;
    return;
  }
  if (pressed & BTN.LOB) {
    if (hasBall) {
      p.chargeKind = 'lob';
      p.charge = 0;
    }
    return;
  }
  if (pressed & BTN.PUSH) {
    if (hasBall && !holding && p.cdPush <= 0) {
      startAction(p, 'push', ACTION.push.dur, ACTION.push.contact);
      p.cdPush = 0.5;
    }
    return;
  }
  if (pressed & BTN.TACKLE) {
    if (!hasBall) startTackle(w, p);
    return;
  }
  if (pressed & (BTN.SLIDE | BTN.DIVE) && hasBall && !holding && !(p.isGK && pressed & BTN.DIVE)) {
    startRainbow(p);
    return;
  }
  if (pressed & BTN.SLIDE) {
    if (!hasBall) startSlide(w, p, inp);
    return;
  }
  if (pressed & BTN.DASH) {
    if (!holding) startSurge(w, p);
    return;
  }
  if (pressed & BTN.DIVE) {
    if (p.isGK && !holding) startGkDive(w, p, inp);
    else if (!hasBall) startFieldDive(w, p, inp);
    return;
  }
  if (pressed & BTN.JUMP) {
    if (hasBall && !holding) {
      if (p.cdPush <= 0) {
        startAction(p, 'flick', ACTION.flick.dur, ACTION.flick.contact);
        p.cdPush = 0.9;
      }
    } else if (p.onGround && p.cdJump <= 0) {
      p.vel.y = 5.0;
      p.onGround = false;
      p.cdJump = 0.35;
      w.events.push({ type: 'jump', player: p.id });
    }
  }
}

const autoTarget = v3();

function autoThrow(w: World, p: PlayerState): void {
  let best: PlayerState | null = null;
  let bestD = Infinity;
  for (const q of w.players) {
    if (q.team !== p.team || q.id === p.id) continue;
    const d = Math.hypot(q.pos.x - p.pos.x, q.pos.z - p.pos.z);
    if (d < bestD) {
      bestD = d;
      best = q;
    }
  }
  if (best) {
    autoTarget.x = best.pos.x;
    autoTarget.y = R;
    autoTarget.z = best.pos.z;
  } else {
    autoTarget.x = 0;
    autoTarget.y = R;
    autoTarget.z = -ownGoalZ(w.arena, p.team) * 0.2;
  }
  startKick(p, 'gkThrow', 0.4);
  // Perform immediately with the computed target.
  p.actionDone = true;
  w.ball.held = false;
  throwVelocity(w, p, autoTarget, 0.4, vel, spin);
  kickBall(w, p, vel, spin, 'throw', 0.4, 0.4);
}

/** Exposed for tests / AI: is this player currently able to start a new action? */
export const isBusy = (p: PlayerState): boolean => BUSY.has(p.action);
