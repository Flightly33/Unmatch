// Enclosed arena: rounded-rectangle walls (no throw-ins, no offsides), goals embedded in
// the end walls. Team 0 defends the -Z goal and attacks +Z; team 1 the opposite.

import { BALL, PLAYER } from './config';
import type { BallState, SimEvent, Surface, TeamId } from './types';
import { clamp } from './vec';

export interface ArenaDims {
  halfW: number;
  halfL: number;
  cornerR: number;
  /** Visual height of the boards + glass. Collision walls extend to the ceiling. */
  wallH: number;
  ceiling: number;
  goalHalfW: number;
  goalH: number;
  goalDepth: number;
  postR: number;
  boxHalfW: number;
  boxDepth: number;
  smallBoxHalfW: number;
  smallBoxDepth: number;
  centerR: number;
  penaltyDist: number;
}

export function arenaForTeamSize(n: number): ArenaDims {
  const sizes: Record<number, [number, number, number, number]> = {
    // halfW, halfL, goalHalfW, goalH
    1: [13, 20, 2.6, 2.2],
    2: [15, 23, 2.8, 2.3],
    3: [17, 26, 3.1, 2.4],
    4: [19, 29, 3.25, 2.44],
    5: [21, 32, 3.4, 2.44],
  };
  const [halfW, halfL, goalHalfW, goalH] = sizes[clamp(Math.round(n), 1, 5)]!;
  const boxDepth = n >= 4 ? 8 : n >= 3 ? 7 : 6;
  return {
    halfW,
    halfL,
    cornerR: 5,
    wallH: 4.2,
    ceiling: 28,
    goalHalfW,
    goalH,
    goalDepth: 1.9,
    postR: 0.07,
    boxHalfW: goalHalfW + 4.6,
    boxDepth,
    smallBoxHalfW: goalHalfW + 1.4,
    smallBoxDepth: 2.4,
    centerR: n <= 2 ? 4.5 : 5.5,
    penaltyDist: boxDepth - 1.6,
  };
}

/** Z of the goal line that `team` defends. */
export const ownGoalZ = (a: ArenaDims, team: TeamId): number => (team === 0 ? -a.halfL : a.halfL);
/** +1 if `team` attacks +Z. */
export const attackSign = (team: TeamId): number => (team === 0 ? 1 : -1);

export interface SdfOut {
  nx: number;
  nz: number;
}

/**
 * Inside distance from (x,z) to the rounded-rect boundary (positive = inside) and the
 * outward wall normal of the nearest wall feature.
 */
export function wallDistance(a: ArenaDims, x: number, z: number, out: SdfOut): number {
  const r = a.cornerR;
  const ax = Math.abs(x);
  const az = Math.abs(z);
  const qx = ax - (a.halfW - r);
  const qz = az - (a.halfL - r);
  if (qx > 0 && qz > 0) {
    const l = Math.sqrt(qx * qx + qz * qz) || 1e-9;
    out.nx = (qx / l) * (x < 0 ? -1 : 1);
    out.nz = (qz / l) * (z < 0 ? -1 : 1);
    return r - l;
  }
  if (qx > qz) {
    out.nx = x < 0 ? -1 : 1;
    out.nz = 0;
    return a.halfW - ax;
  }
  out.nx = 0;
  out.nz = z < 0 ? -1 : 1;
  return a.halfL - az;
}

const sdf: SdfOut = { nx: 0, nz: 0 };

type Sink = SimEvent[] | null;

function emitBounce(ev: Sink, surface: Surface, speed: number, b: BallState): void {
  if (ev && speed > 1.2) ev.push({ type: 'bounce', surface, speed, x: b.pos.x, y: b.pos.y, z: b.pos.z });
}

/** Reflect the ball off a plane/feature with outward normal n (pointing into the ball's free space). */
function reflect(
  b: BallState,
  nx: number,
  ny: number,
  nz: number,
  restitution: number,
  tangentKeep: number,
): number {
  const v = b.vel;
  const vn = v.x * nx + v.y * ny + v.z * nz;
  if (vn >= 0) return 0;
  // Split into normal and tangential components.
  const tx = v.x - vn * nx;
  const ty = v.y - vn * ny;
  const tz = v.z - vn * nz;
  v.x = tx * tangentKeep - vn * restitution * nx;
  v.y = ty * tangentKeep - vn * restitution * ny;
  v.z = tz * tangentKeep - vn * restitution * nz;
  return -vn;
}

/** Ball vs capsule (segment A-B with radius). Used for posts and crossbars. */
function collideSegment(
  b: BallState,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number,
  restitution: number,
  ev: Sink,
): void {
  const p = b.pos;
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  let t = ((p.x - ax) * abx + (p.y - ay) * aby + (p.z - az) * abz) / abLenSq;
  t = clamp(t, 0, 1);
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  const cz = az + abz * t;
  const dx = p.x - cx;
  const dy = p.y - cy;
  const dz = p.z - cz;
  const d2 = dx * dx + dy * dy + dz * dz;
  const minD = BALL.radius + radius;
  if (d2 >= minD * minD || d2 < 1e-12) return;
  const d = Math.sqrt(d2);
  const nx = dx / d;
  const ny = dy / d;
  const nz = dz / d;
  p.x = cx + nx * minD;
  p.y = cy + ny * minD;
  p.z = cz + nz * minD;
  const impact = reflect(b, nx, ny, nz, restitution, 0.9);
  if (impact > 0) {
    b.spin.x *= 0.6;
    b.spin.y *= 0.6;
    b.spin.z *= 0.6;
    emitBounce(ev, 'post', impact, b);
  }
}

/**
 * Keep the ball inside the arena: walls (except goal mouths), goal nets, posts, crossbars
 * and an invisible ceiling. Returns nothing; mutates the ball. Events optional.
 */
export function collideBallArena(b: BallState, a: ArenaDims, ev: Sink): void {
  const R = BALL.radius;
  const p = b.pos;
  const side = p.z < 0 ? -1 : 1;
  const az = Math.abs(p.z);

  if (az > a.halfL) {
    // Inside a goal (behind the goal line): soft nets on sides, top and back.
    let netImpact = 0;
    const back = a.halfL + a.goalDepth - R;
    if (az > back) {
      p.z = side * back;
      netImpact = Math.max(netImpact, reflect(b, 0, 0, -side, BALL.restitutionNet, BALL.netTangentKeep));
    }
    const sideLim = a.goalHalfW - R;
    if (Math.abs(p.x) > sideLim) {
      const sx = p.x < 0 ? -1 : 1;
      p.x = sx * sideLim;
      netImpact = Math.max(netImpact, reflect(b, -sx, 0, 0, BALL.restitutionNet, BALL.netTangentKeep));
    }
    const top = a.goalH - R;
    if (p.y > top) {
      p.y = top;
      netImpact = Math.max(netImpact, reflect(b, 0, -1, 0, BALL.restitutionNet, BALL.netTangentKeep));
    }
    if (netImpact > 0.5) {
      b.spin.x *= 0.5;
      b.spin.y *= 0.5;
      b.spin.z *= 0.5;
      if (ev) {
        ev.push({ type: 'netHit', goal: side < 0 ? 0 : 1, x: p.x, y: p.y, z: p.z, speed: netImpact });
        emitBounce(ev, 'net', netImpact, b);
      }
    }
  } else {
    const d = wallDistance(a, p.x, p.z, sdf);
    if (d < R) {
      const isEnd = sdf.nx === 0;
      const inMouth = isEnd && Math.abs(p.x) < a.goalHalfW && p.y < a.goalH;
      if (!inMouth) {
        const push = R - d;
        p.x -= sdf.nx * push;
        p.z -= sdf.nz * push;
        const impact = reflect(b, -sdf.nx, 0, -sdf.nz, BALL.restitutionWall, 1 - BALL.frictionWall);
        if (impact > 0) {
          b.spin.x *= 0.7;
          b.spin.y *= 0.55;
          b.spin.z *= 0.7;
          emitBounce(ev, 'wall', impact, b);
        }
      }
    }
  }

  if (p.y > a.ceiling - R) {
    p.y = a.ceiling - R;
    const impact = reflect(b, 0, -1, 0, 0.5, 0.9);
    emitBounce(ev, 'ceiling', impact, b);
  }

  // Goal frame on the near end only.
  const gz = side * a.halfL;
  const gw = a.goalHalfW;
  const gh = a.goalH;
  const pr = a.postR;
  if (Math.abs(az - a.halfL) < 1.0) {
    collideSegment(b, gw, 0, gz, gw, gh, gz, pr, BALL.restitutionPost, ev);
    collideSegment(b, -gw, 0, gz, -gw, gh, gz, pr, BALL.restitutionPost, ev);
    collideSegment(b, -gw, gh, gz, gw, gh, gz, pr, BALL.restitutionPost, ev);
  }
}

/**
 * Returns the team whose goal the ball is completely inside (whole ball over the line),
 * or -1. Team 0 defends -Z.
 */
export function goalCheck(b: BallState, a: ArenaDims): -1 | TeamId {
  const p = b.pos;
  if (Math.abs(p.x) >= a.goalHalfW || p.y >= a.goalH) return -1;
  if (p.z < -(a.halfL + BALL.radius)) return 0;
  if (p.z > a.halfL + BALL.radius) return 1;
  return -1;
}

/** Keep a player inside the arena; GKs may step slightly behind the line within the mouth. */
export function constrainPlayer(pos: { x: number; z: number }, vel: { x: number; z: number }, a: ArenaDims): void {
  const r = PLAYER.radius;
  const az = Math.abs(pos.z);
  const sz = pos.z < 0 ? -1 : 1;
  if (Math.abs(pos.x) < a.goalHalfW && az > a.halfL - r) {
    // In front of / inside the goal mouth.
    const maxZ = a.halfL + 0.55;
    if (az > maxZ) {
      pos.z = sz * maxZ;
      if (vel.z * sz > 0) vel.z = 0;
    }
    if (az > a.halfL) {
      const lim = a.goalHalfW - r;
      if (Math.abs(pos.x) > lim) {
        const sx = pos.x < 0 ? -1 : 1;
        pos.x = sx * lim;
        if (vel.x * sx > 0) vel.x = 0;
      }
    }
    return;
  }
  const d = wallDistance(a, pos.x, pos.z, sdf);
  if (d < r) {
    const push = r - d;
    pos.x -= sdf.nx * push;
    pos.z -= sdf.nz * push;
    const vn = vel.x * sdf.nx + vel.z * sdf.nz;
    if (vn > 0) {
      vel.x -= vn * sdf.nx;
      vel.z -= vn * sdf.nz;
    }
  }
}

/** Is (x,z) inside the goalkeeper area of `team`? */
export function inBox(a: ArenaDims, team: TeamId, x: number, z: number): boolean {
  if (Math.abs(x) > a.boxHalfW) return false;
  const gz = ownGoalZ(a, team);
  const depth = (z - gz) * -Math.sign(gz); // distance from the goal line into the field
  return depth >= -0.6 && depth <= a.boxDepth;
}

export interface RayHit {
  x: number;
  y: number;
  z: number;
  t: number;
}

/**
 * First intersection of a ray with the arena shell (ground, walls incl. goal-mouth plane,
 * ceiling). Used to turn a camera crosshair into a world target point.
 */
export function raycastArena(
  a: ArenaDims,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxT = 120,
): RayHit {
  let best = maxT;
  if (dy < -1e-6) best = Math.min(best, -oy / dy);
  if (dy > 1e-6) best = Math.min(best, (a.ceiling - oy) / dy);
  // Sphere-trace the 2D rounded rect (walls are vertical).
  const hl = Math.hypot(dx, dz);
  if (hl > 1e-6) {
    // Start inside: clamp origin a bit inside the walls if the camera sits on the boundary.
    let t = 0;
    for (let i = 0; i < 64 && t < best; i++) {
      const x = ox + dx * t;
      const z = oz + dz * t;
      const d = wallDistance(a, x, z, sdf);
      if (d < 0.02) {
        best = Math.min(best, t);
        break;
      }
      t += Math.max(d, 0.03) / hl;
    }
  }
  return { x: ox + dx * best, y: oy + dy * best, z: oz + dz * best, t: best };
}
