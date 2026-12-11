// Goalkeeper: the role belongs to whoever is inside their own box (one per team). A keeper
// can use their hands: catching slower shots, parrying hard ones away from goal, diving.

import { attackSign, inBox, ownGoalZ } from './arena';
import { BALL, GK } from './config';
import { gainPossession, registerTouch } from './possession';
import type { PlayerState, TeamId, World } from './types';
import { clamp } from './vec';

const R = BALL.radius;

const lyingDown = (p: PlayerState): boolean =>
  p.action === 'knockdown' || p.action === 'getup' || p.action === 'slide';

export function updateGoalkeeperRoles(w: World): void {
  for (const team of [0, 1] as TeamId[]) {
    let cur = w.gk[team];
    if (cur >= 0) {
      const p = w.players[cur]!;
      const holding = w.ball.owner === cur && w.ball.held;
      if (!holding && !inBox(w.arena, team, p.pos.x, p.pos.z)) {
        p.isGK = false;
        w.events.push({ type: 'gkRole', player: p.id, on: false });
        cur = -1;
      }
    }
    if (cur < 0) {
      let best = -1;
      let bestD = Infinity;
      const gz = ownGoalZ(w.arena, team);
      for (const p of w.players) {
        if (p.team !== team || lyingDown(p)) continue;
        if (!inBox(w.arena, team, p.pos.x, p.pos.z)) continue;
        const d = Math.abs(p.pos.z - gz) + Math.abs(p.pos.x) * 0.3;
        if (d < bestD) {
          bestD = d;
          best = p.id;
        }
      }
      if (best >= 0) {
        w.players[best]!.isGK = true;
        w.events.push({ type: 'gkRole', player: best, on: true });
      }
      cur = best;
    }
    w.gk[team] = cur;
  }
}

/**
 * Keeper hands vs ball during a ball substep. Returns true if the hands touched the ball
 * (caught or parried) so body collision is skipped this substep.
 */
export function keeperHands(w: World, p: PlayerState): boolean {
  const b = w.ball;
  if (!p.isGK || b.owner >= 0 || p.noTouch > 0 || lyingDown(p)) return false;
  const fx = Math.sin(p.yaw);
  const fz = Math.cos(p.yaw);
  let ax: number, ay: number, az: number, bx: number, by: number, bz: number, rad: number;
  const diving = p.action === 'gkDive';
  if (diving && p.actionVariant === 4) {
    // Set jump: both hands above the head, a touch in front.
    ax = p.pos.x + fx * 0.2;
    ay = p.pos.y + 1.55;
    az = p.pos.z + fz * 0.2;
    bx = p.pos.x + fx * 0.3;
    by = p.pos.y + GK.reachHeight + 0.25;
    bz = p.pos.z + fz * 0.3;
    rad = GK.handRadius;
  } else if (diving && p.actionVariant === 3) {
    // Smother: body and arms flat along the ground toward the ball.
    ax = p.pos.x - p.actionDirX * 0.2;
    ay = R + 0.12;
    az = p.pos.z - p.actionDirZ * 0.2;
    bx = p.pos.x + p.actionDirX * 1.15;
    by = R + 0.15;
    bz = p.pos.z + p.actionDirZ * 1.15;
    rad = 0.48;
  } else if (diving) {
    ax = p.pos.x;
    ay = p.pos.y + 0.55;
    az = p.pos.z;
    bx = ax + p.actionDirX * GK.diveArm * 1.2;
    by = ay + 0.2 + (p.actionVariant === 2 ? 0.45 : 0);
    bz = az + p.actionDirZ * GK.diveArm * 1.2;
    rad = 0.46;
  } else {
    ax = p.pos.x + fx * 0.28;
    ay = p.pos.y + 0.5;
    az = p.pos.z + fz * 0.28;
    bx = p.pos.x + fx * 0.22;
    by = p.pos.y + GK.reachHeight - 0.15;
    bz = p.pos.z + fz * 0.22;
    rad = GK.handRadius;
  }
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const t = clamp(((b.pos.x - ax) * abx + (b.pos.y - ay) * aby + (b.pos.z - az) * abz) / (abx * abx + aby * aby + abz * abz), 0, 1);
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  const cz = az + abz * t;
  const dx = b.pos.x - cx;
  const dy = b.pos.y - cy;
  const dz = b.pos.z - cz;
  const d2 = dx * dx + dy * dy + dz * dz;
  const minD = R + rad;
  if (d2 > minD * minD) return false;
  // Ground balls at the feet are played with the feet (normal control), not picked up.
  if (!diving && b.pos.y < 0.45 && b.onGround) return false;

  const rvx = b.vel.x - p.vel.x;
  const rvy = b.vel.y - p.vel.y;
  const rvz = b.vel.z - p.vel.z;
  const rel = Math.sqrt(rvx * rvx + rvy * rvy + rvz * rvz);
  const d = Math.sqrt(d2) || 1e-6;
  const nx = dx / d;
  const ny = dy / d;
  const nz = dz / d;
  const approach = rvx * nx + rvy * ny + rvz * nz;
  if (approach > 0.5 && rel > 3) return false; // moving away already

  const onTarget = b.shotOnTarget && b.shotBy >= 0 && w.players[b.shotBy]!.team !== p.team;
  const limit = diving ? GK.diveCatchSpeed : GK.catchSpeed;
  if (rel < limit) {
    gainPossession(w, p);
    b.held = true;
    p.holdTime = 0;
    b.vel.x = p.vel.x;
    b.vel.y = p.vel.y;
    b.vel.z = p.vel.z;
    b.spin.x = b.spin.y = b.spin.z = 0;
    if (onTarget) p.stats.saves++;
    b.shotBy = -1;
    b.shotOnTarget = false;
    w.events.push({ type: 'save', player: p.id, kind: 'catch' });
    return true;
  }

  // Parry: reflect relative velocity, then push it away from goal and up.
  const e = 0.35;
  let vx = rvx;
  let vy = rvy;
  let vz = rvz;
  if (approach < 0) {
    vx -= (1 + e) * approach * nx;
    vy -= (1 + e) * approach * ny;
    vz -= (1 + e) * approach * nz;
  }
  vx *= 0.55;
  vy *= 0.55;
  vz *= 0.55;
  const away = attackSign(p.team);
  const sx = b.pos.x >= 0 ? 1 : -1;
  b.vel.x = vx + p.vel.x * 0.3 + sx * 3.5;
  b.vel.y = Math.max(vy, 0) + 2.5;
  b.vel.z = vz + p.vel.z * 0.3 + away * 3.5;
  b.pos.x = cx + nx * (minD + 0.01);
  b.pos.y = Math.max(R, cy + ny * (minD + 0.01));
  b.pos.z = cz + nz * (minD + 0.01);
  b.spin.x *= 0.3;
  b.spin.y *= 0.3;
  b.spin.z *= 0.3;
  registerTouch(w, p, 'none');
  if (onTarget) p.stats.saves++;
  b.shotBy = -1;
  b.shotOnTarget = false;
  p.noTouch = 0.25;
  w.events.push({ type: 'save', player: p.id, kind: 'parry' });
  return true;
}
