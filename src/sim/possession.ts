// Possession and dribbling. A controlled ball is steered by a critically-damped spring toward
// a point in front of the carrier's feet — it stays a physical object (it can be blocked by
// bodies, pinned against walls, knocked loose) rather than being glued to the player.

import { wallDistance, type SdfOut } from './arena';
import { ACTION, BALL, CONTROL } from './config';
import { cannotControl } from './player';
import type { BallState, KickKind, PlayerState, World } from './types';
import { angleDiff, clamp } from './vec';

const R = BALL.radius;
const sdf: SdfOut = { nx: 0, nz: 0 };

export function registerTouch(w: World, p: PlayerState, kind: KickKind | 'none'): void {
  const b = w.ball;
  if (b.lastTouch !== p.id) {
    b.prevTouch = b.lastTouch;
    b.prevTouchTeam = b.lastTouchTeam;
    b.lastTouch = p.id;
    b.lastTouchTeam = p.team;
  }
  if (kind !== 'none') {
    b.lastKick = kind;
    b.kicker = p.id;
    b.lastKickTime = w.time;
  }
  if (b.shotBy !== -1 && b.shotBy !== p.id) {
    b.shotBy = -1;
    b.shotOnTarget = false;
  }
}

export function releaseBall(w: World): void {
  w.ball.owner = -1;
  w.ball.held = false;
  w.ball.ownerT = 0;
}

const isPassKind = (k: string): boolean => k === 'pass' || k === 'lob' || k === 'throw';

export function gainPossession(w: World, p: PlayerState): void {
  const b = w.ball;
  // Pass completion / interception bookkeeping (incidental body touches don't count).
  if (b.kicker >= 0 && b.kicker !== p.id && isPassKind(b.lastKick) && w.time - b.lastKickTime < 6) {
    const passer = w.players[b.kicker];
    if (passer) {
      if (passer.team === p.team) passer.stats.passesCompleted++;
      else p.stats.interceptions++;
    }
    b.lastKick = 'none';
  }
  b.owner = p.id;
  b.ownerT = 0;
  b.held = false;
  p.stats.touches++;
  registerTouch(w, p, 'none');
  w.events.push({ type: 'control', player: p.id });
}

const isKickAction = (a: string): boolean =>
  a === 'shoot' || a === 'pass' || a === 'lob' || a === 'flick' || a === 'push' || a === 'rainbow';

/** Rainbow flick in its lift phase: the ball is carried up the back of the leg, over the head. */
export const rainbowLifting = (p: PlayerState): boolean =>
  p.action === 'rainbow' && !p.actionDone && p.actionT >= ACTION.rainbow.lift;

/** Where the dribbled ball wants to be. */
export function dribbleTarget(w: World, p: PlayerState, out: { x: number; z: number }): void {
  const fx = Math.sin(p.yaw);
  const fz = Math.cos(p.yaw);
  const rx = -fz;
  const rz = fx;
  // Only running the way you face pushes the ball further ahead; side-steps and backpedals
  // keep it at the feet, leading a little into the step.
  const vf = Math.max(0, p.vel.x * fx + p.vel.z * fz);
  const vr = p.vel.x * rx + p.vel.z * rz;
  const lead =
    p.chargeKind !== 'none' || isKickAction(p.action)
      ? CONTROL.dribbleLeadCharging
      : p.dribbling
        ? CONTROL.dribbleLeadClose
        : CONTROL.dribbleLeadBase + CONTROL.dribbleLeadPerSpeed * vf;
  // Slightly toward the right foot so the ball doesn't sit dead-center under the body.
  const side = 0.06 + clamp(vr * 0.045, -0.24, 0.24);
  let tx = p.pos.x + fx * lead + rx * side;
  let tz = p.pos.z + fz * lead + rz * side;
  // When the carrier turns sharply, the ball swings around the body rather than through it
  // or out of reach: the target turns at most `orbitStep` per tick from where the ball is.
  const b = w.ball;
  const bx = b.pos.x - p.pos.x;
  const bz = b.pos.z - p.pos.z;
  if (b.owner === p.id && bx * bx + bz * bz > 0.04) {
    const ab = Math.atan2(bx, bz);
    const at = Math.atan2(tx - p.pos.x, tz - p.pos.z);
    const d = angleDiff(ab, at);
    if (Math.abs(d) > CONTROL.orbitStep) {
      const a = ab + Math.sign(d) * CONTROL.orbitStep;
      const rad = Math.max(lead, 0.55);
      tx = p.pos.x + Math.sin(a) * rad;
      tz = p.pos.z + Math.cos(a) * rad;
    }
  }
  // Never ask the ball to go through a wall.
  const d = wallDistance(w.arena, tx, tz, sdf);
  if (d < R + 0.04) {
    const push = R + 0.04 - d;
    tx -= sdf.nx * push;
    tz -= sdf.nz * push;
  }
  out.x = tx;
  out.z = tz;
}

const tgt = { x: 0, z: 0 };

/** Before the ball substeps: steer a dribbled ball, or pin a held ball to the keeper's hands. */
export function applyPossessionForces(w: World, dt: number): void {
  const b = w.ball;
  if (b.owner < 0) return;
  const p = w.players[b.owner]!;
  if (b.held) {
    const fx = Math.sin(p.yaw);
    const fz = Math.cos(p.yaw);
    b.pos.x = p.pos.x + fx * 0.34;
    b.pos.y = p.pos.y + 1.12;
    b.pos.z = p.pos.z + fz * 0.34;
    b.vel.x = p.vel.x;
    b.vel.y = p.vel.y;
    b.vel.z = p.vel.z;
    b.spin.x = b.spin.y = b.spin.z = 0;
    b.onGround = false;
    return;
  }
  if (rainbowLifting(p)) {
    carryRainbow(b, p);
    return;
  }
  dribbleTarget(w, p, tgt);
  const k = p.dribbling ? CONTROL.dribbleSpringClose : p.sprinting ? CONTROL.dribbleSpringSprint : CONTROL.dribbleSpring;
  const dvx0 = p.vel.x + (tgt.x - b.pos.x) * k - b.vel.x;
  const dvz0 = p.vel.z + (tgt.z - b.pos.z) * k - b.vel.z;
  const dv = Math.sqrt(dvx0 * dvx0 + dvz0 * dvz0);
  const maxDv = (p.dribbling ? CONTROL.dribbleMaxAccelClose : CONTROL.dribbleMaxAccel) * dt;
  const f = dv > maxDv ? maxDv / dv : 1;
  b.vel.x += dvx0 * f;
  b.vel.z += dvz0 * f;
  // Keep a dribbled ball low: kill upward bounce.
  if (b.pos.y > R + 0.02 && b.vel.y > 0) b.vel.y *= 0.5;
}

/**
 * Rainbow lift: the ball rides a scripted path from the heel, up the back and over the head.
 * It eases in from wherever the ball is, so the first frames don't jump.
 */
function carryRainbow(b: BallState, p: PlayerState): void {
  const L = ACTION.rainbow;
  const s = Math.min(1, (p.actionT - L.lift) / (L.contact - L.lift));
  const fx = Math.sin(p.yaw);
  const fz = Math.cos(p.yaw);
  const back = -0.32 + 0.3 * s * s; // behind the body, drifting forward at the top
  const tx = p.pos.x + fx * back;
  const tz = p.pos.z + fz * back;
  const ty = p.pos.y + R + 2.0 * Math.sin((s * Math.PI) / 2) ** 1.5;
  const k = Math.min(1, 0.3 + s * 1.4);
  b.pos.x += (tx - b.pos.x) * k;
  b.pos.y += (ty - b.pos.y) * k;
  b.pos.z += (tz - b.pos.z) * k;
  b.vel.x = p.vel.x;
  b.vel.y = 0;
  b.vel.z = p.vel.z;
  b.spin.x = b.spin.y = b.spin.z = 0;
  b.onGround = false;
}

/** Owner loses the ball when disabled or when it gets away from them. */
function ownerDisabled(p: PlayerState): boolean {
  const a = p.action;
  return a === 'slide' || a === 'getup' || a === 'knockdown' || a === 'dive' || a === 'gkDive' || a === 'strike';
}

/** After the ball substeps: possession loss and gain. */
export function updateControl(w: World, dt: number): void {
  const b = w.ball;
  if (b.owner >= 0) {
    const o = w.players[b.owner]!;
    b.ownerT += dt;
    if (b.held) {
      if (!o.isGK) releaseBall(w);
      return;
    }
    if (rainbowLifting(o)) return;
    // Measured from the body, not the dribble point: turning (even a full about-face)
    // swings the ball around the carrier and never drops it on its own.
    const dx = b.pos.x - o.pos.x;
    const dz = b.pos.z - o.pos.z;
    if (ownerDisabled(o) || dx * dx + dz * dz > CONTROL.loseDistance ** 2 || b.pos.y - o.pos.y > CONTROL.loseHeight) {
      releaseBall(w);
    }
    return;
  }

  let best: PlayerState | null = null;
  let bestD = Infinity;
  for (const p of w.players) {
    if (cannotControl(p)) continue;
    const cx = p.pos.x + Math.sin(p.yaw) * CONTROL.controlOffset;
    const cz = p.pos.z + Math.cos(p.yaw) * CONTROL.controlOffset;
    const dx = b.pos.x - cx;
    const dz = b.pos.z - cz;
    const dxz = Math.sqrt(dx * dx + dz * dz);
    const reach = CONTROL.reach + (p.stance ? CONTROL.stanceReachBonus : 0);
    const rvx = b.vel.x - p.vel.x;
    const rvy = b.vel.y - p.vel.y;
    const rvz = b.vel.z - p.vel.z;
    const rel = Math.sqrt(rvx * rvx + rvy * rvy + rvz * rvz);
    // Feet and thighs; a soft ball at chest height is chested down (also frees a ball wedged
    // between bodies and a wall).
    const maxH = rel < CONTROL.chestMaxRel ? CONTROL.chestHeight : CONTROL.maxHeight;
    if (b.pos.y - p.pos.y > maxH) continue;
    // A soft ball touching any part of the body can be cushioned, not just at the feet.
    const bx = b.pos.x - p.pos.x;
    const bz = b.pos.z - p.pos.z;
    const body = Math.sqrt(bx * bx + bz * bz);
    if (dxz > reach && body > CONTROL.bodyReach) continue;
    const lim = p.stance ? CONTROL.stanceMaxRelSpeed : p.isGK ? CONTROL.gkMaxRelSpeed : CONTROL.maxRelSpeed;
    if (rel > lim) continue;
    const score = Math.min(dxz, body + 0.15);
    if (score < bestD) {
      bestD = score;
      best = p;
    }
  }
  if (best) gainPossession(w, best);
}
