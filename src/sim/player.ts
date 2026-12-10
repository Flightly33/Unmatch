// Player locomotion: analog speed, acceleration that tapers near top speed, turn rate that
// shrinks with speed (momentum), plant-and-reverse braking, stamina-limited sprint, jumping.

import { constrainPlayer, inBox, ownGoalZ } from './arena';
import { GRAVITY, PLAYER } from './config';
import { BTN, type PlayerInput, type PlayerState, type RosterEntry, type World } from './types';
import { angleDiff, clamp, lerp, turnToward, v3, yawOf } from './vec';

export function createPlayer(id: number, entry: RosterEntry, slot: number): PlayerState {
  return {
    id,
    team: entry.team,
    slot,
    name: entry.name,
    number: entry.number,
    isBot: entry.isBot,
    pos: v3(),
    vel: v3(),
    yaw: entry.team === 0 ? 0 : Math.PI,
    onGround: true,
    stamina: 1,
    exhausted: false,
    sprintIdle: 10,
    sprinting: false,
    stance: false,
    isGK: false,
    action: 'none',
    actionT: 0,
    actionDur: 0,
    contactT: 0,
    actionDone: false,
    actionDirX: 0,
    actionDirZ: 1,
    actionSide: 1,
    actionPower: 0,
    actionVariant: 0,
    strikeType: 'kick',
    strikeIntent: 'shot',
    warpX: 0,
    warpZ: 0,
    actionFlag: false,
    charge: 0,
    chargeKind: 'none',
    curl: 0,
    cdSlide: 0,
    cdDash: 0,
    cdTackle: 0,
    cdDive: 0,
    cdPush: 0,
    cdJump: 0,
    noTouch: 0,
    boost: 0,
    holdTime: 0,
    prevButtons: 0,
    stats: {
      goals: 0,
      assists: 0,
      shots: 0,
      shotsOnTarget: 0,
      saves: 0,
      passes: 0,
      passesCompleted: 0,
      tackles: 0,
      interceptions: 0,
      touches: 0,
    },
  };
}

export const fwdX = (p: PlayerState): number => Math.sin(p.yaw);
export const fwdZ = (p: PlayerState): number => Math.cos(p.yaw);
export const speedXZ = (p: PlayerState): number => Math.sqrt(p.vel.x * p.vel.x + p.vel.z * p.vel.z);

/** Actions whose velocity is fully scripted by the action system. */
export function isScripted(p: PlayerState): boolean {
  const a = p.action;
  return a === 'slide' || a === 'dash' || a === 'dive' || a === 'gkDive' || a === 'knockdown' || a === 'getup';
}

/** Actions that prevent controlling the ball. */
export function cannotControl(p: PlayerState): boolean {
  const a = p.action;
  return (
    a === 'slide' ||
    a === 'getup' ||
    a === 'knockdown' ||
    a === 'dive' ||
    a === 'gkDive' ||
    a === 'stumble' ||
    a === 'strike' ||
    a === 'tackle' ||
    p.noTouch > 0 ||
    p.chargeKind !== 'none' ||
    p.pos.y > 0.6
  );
}

const isKickAction = (a: string): boolean =>
  a === 'shoot' || a === 'pass' || a === 'lob' || a === 'flick' || a === 'gkThrow' || a === 'gkPunt';

export function updateLocomotion(w: World, p: PlayerState, inp: PlayerInput, dt: number, frozen: boolean): void {
  const ball = w.ball;
  const hasBall = ball.owner === p.id;
  const holding = hasBall && ball.held;
  const a = p.action;
  const scripted = isScripted(p);

  let mx = frozen ? 0 : inp.moveX;
  let mz = frozen ? 0 : inp.moveZ;
  let mag = Math.sqrt(mx * mx + mz * mz);
  if (mag > 1) {
    mx /= mag;
    mz /= mag;
    mag = 1;
  }

  // How much the stick matters during actions.
  let control = 1;
  let speedCap = Infinity;
  if (isKickAction(a)) {
    const before = p.actionT < p.contactT;
    control = before ? 0.35 : 0.6;
    speedCap = before ? 3.4 : 7;
  } else if (a === 'push') {
    control = 0.8;
  } else if (a === 'rainbow') {
    // Keep the run going: the ball drops ahead of you.
    control = 0.5;
  } else if (a === 'strike') {
    control = p.actionT < p.contactT ? 0.15 : 0.45;
    speedCap = p.actionT < p.contactT ? Infinity : 6;
  } else if (a === 'tackle') {
    control = 0.25;
  } else if (a === 'stumble') {
    control = 0.3;
    speedCap = 4;
  }

  let s = Math.sqrt(p.vel.x * p.vel.x + p.vel.z * p.vel.z);
  p.sprinting = false;

  if (!scripted && p.onGround) {
    const sprintHeld = (inp.buttons & BTN.SPRINT) !== 0;
    const canSprint =
      sprintHeld && mag > 0.3 && !p.exhausted && !p.stance && p.chargeKind === 'none' && !holding && control >= 0.8;
    let maxSpd: number;
    if (p.stance) maxSpd = PLAYER.stanceSpeed;
    else if (holding) maxSpd = PLAYER.holdSpeed;
    else if (canSprint) maxSpd = hasBall ? PLAYER.ballSprintSpeed : PLAYER.sprintSpeed;
    else maxSpd = hasBall ? PLAYER.ballJogSpeed : PLAYER.jogSpeed;
    if (p.chargeKind !== 'none') maxSpd *= PLAYER.chargeSpeedMul;
    maxSpd += p.boost;
    const target = Math.min(maxSpd * mag, speedCap);

    let dx = s > 1e-4 ? p.vel.x / s : Math.sin(p.yaw);
    let dz = s > 1e-4 ? p.vel.z / s : Math.cos(p.yaw);

    if (mag < 0.05) {
      s = Math.max(0, s - PLAYER.decel * dt * (0.5 + 0.5 * control));
    } else {
      const wx = mx / mag;
      const wz = mz / mag;
      if (s < 0.4) {
        dx = wx;
        dz = wz;
        s = Math.min(target, s + PLAYER.accel * control * dt);
      } else {
        const cur = Math.atan2(dx, dz);
        const want = Math.atan2(wx, wz);
        const diff = angleDiff(cur, want);
        const sn = clamp(s / PLAYER.sprintSpeed, 0, 1);
        let turnRate = lerp(PLAYER.turnRateLow, PLAYER.turnRateHigh, sn * sn) * (0.3 + 0.7 * control);
        if (p.stance) turnRate = PLAYER.turnRateLow;
        let ny: number;
        if (Math.abs(diff) > 2.2 && s > 3.2 && !p.stance) {
          // Plant and reverse: brake hard, rotate slowly.
          s = Math.max(0, s - PLAYER.decel * 1.15 * dt);
          ny = cur + Math.sign(diff) * Math.min(Math.abs(diff), turnRate * 0.35 * dt);
        } else {
          const step = Math.min(Math.abs(diff), turnRate * dt);
          ny = cur + Math.sign(diff) * step;
          s -= s * step * 0.1; // cornering costs a little speed
          if (s < target) {
            const acc = lerp(PLAYER.accel, PLAYER.accelAtTop, sn) * control;
            s = Math.min(target, s + acc * dt);
          } else {
            s = Math.max(target, s - PLAYER.decel * dt * (0.4 + 0.6 * control));
          }
        }
        dx = Math.sin(ny);
        dz = Math.cos(ny);
      }
    }
    p.vel.x = dx * s;
    p.vel.z = dz * s;
    p.sprinting = canSprint && s > PLAYER.jogSpeed * 0.85;
  } else if (!scripted && !p.onGround && mag > 0.05) {
    // Limited air control.
    const tx = (mx / mag) * Math.max(s, PLAYER.jogSpeed * mag);
    const tz = (mz / mag) * Math.max(s, PLAYER.jogSpeed * mag);
    const k = PLAYER.airAccel * dt;
    p.vel.x += clamp(tx - p.vel.x, -k, k);
    p.vel.z += clamp(tz - p.vel.z, -k, k);
  }

  // Facing.
  if (!scripted && a !== 'strike' && a !== 'tackle' && a !== 'celebrate') {
    let want = p.yaw;
    const aiming = p.chargeKind !== 'none' || (isKickAction(a) && p.actionT < p.contactT);
    const sp = Math.sqrt(p.vel.x * p.vel.x + p.vel.z * p.vel.z);
    if (aiming && Math.abs(inp.aimDX) + Math.abs(inp.aimDZ) > 0.05) {
      want = yawOf(inp.aimDX, inp.aimDZ);
    } else if (p.stance) {
      want = yawOf(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);
    } else if (sp > 0.6) {
      want = yawOf(p.vel.x, p.vel.z);
    } else if (mag > 0.1) {
      want = yawOf(mx, mz);
    } else if (frozen || p.isGK) {
      want = yawOf(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);
    }
    p.yaw = turnToward(p.yaw, want, PLAYER.facingTurnRate * dt);
  }

  // Vertical motion.
  if (!p.onGround) p.vel.y -= GRAVITY * dt;
  p.pos.x += p.vel.x * dt;
  p.pos.y += p.vel.y * dt;
  p.pos.z += p.vel.z * dt;
  if (p.pos.y <= 0) {
    if (!p.onGround) {
      if (p.vel.y < -2) w.events.push({ type: 'land', player: p.id, speed: -p.vel.y });
      p.onGround = true;
      if (!scripted) {
        p.vel.x *= 0.88;
        p.vel.z *= 0.88;
      }
    }
    p.pos.y = 0;
    p.vel.y = 0;
  }

  constrainPlayer(p.pos, p.vel, w.arena);
  if (holding) keepInBox(w, p);

  // Stamina.
  if (p.sprinting) {
    p.stamina -= PLAYER.staminaDrain * dt;
    p.sprintIdle = 0;
  } else {
    p.sprintIdle += dt;
    if (p.sprintIdle > PLAYER.staminaRegenDelay) p.stamina += PLAYER.staminaRegen * dt;
  }
  if (p.stamina <= 0) {
    p.stamina = 0;
    p.exhausted = true;
  } else if (p.exhausted && p.stamina > PLAYER.staminaRecover) {
    p.exhausted = false;
  }
  if (p.stamina > 1) p.stamina = 1;
  p.boost = Math.max(0, p.boost - 3 * dt);
}

/** A goalkeeper holding the ball can't leave the box. */
export function keepInBox(w: World, p: PlayerState): void {
  const a = w.arena;
  if (inBox(a, p.team, p.pos.x, p.pos.z)) return;
  p.pos.x = clamp(p.pos.x, -a.boxHalfW + 0.05, a.boxHalfW - 0.05);
  const gz = ownGoalZ(a, p.team);
  const sgn = -Math.sign(gz);
  const depth = (p.pos.z - gz) * sgn;
  if (depth > a.boxDepth - 0.05) p.pos.z = gz + sgn * (a.boxDepth - 0.05);
}
