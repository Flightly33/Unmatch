// Ball trajectory prediction (no players). Used by AI interception, goalkeeper reads,
// shot-on-target checks and the volley timing window.

import { collideBallArena, goalCheck, type ArenaDims } from './arena';
import { integrateBall } from './ball';
import { BALL } from './config';
import type { BallState, TeamId } from './types';

export class BallPath {
  n = 0;
  dt = 1 / 30;
  readonly t: Float64Array;
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  readonly vx: Float64Array;
  readonly vy: Float64Array;
  readonly vz: Float64Array;
  /** Team whose goal the ball enters within the horizon, or -1. */
  goalTeam: -1 | TeamId = -1;
  goalT = Infinity;
  /** Point where the ball crosses the goal line (if it enters a goal). */
  goalX = 0;
  goalY = 0;

  constructor(readonly capacity: number) {
    this.t = new Float64Array(capacity);
    this.x = new Float64Array(capacity);
    this.y = new Float64Array(capacity);
    this.z = new Float64Array(capacity);
    this.vx = new Float64Array(capacity);
    this.vy = new Float64Array(capacity);
    this.vz = new Float64Array(capacity);
  }

  /** Index of the sample closest to time t (clamped). */
  indexAt(time: number): number {
    const i = Math.round(time / this.dt);
    return i < 0 ? 0 : i >= this.n ? this.n - 1 : i;
  }
}

const scratch: BallState = {
  pos: { x: 0, y: 0, z: 0 },
  vel: { x: 0, y: 0, z: 0 },
  spin: { x: 0, y: 0, z: 0 },
  owner: -1,
  ownerT: 0,
  held: false,
  lastTouch: -1,
  lastTouchTeam: -1,
  prevTouch: -1,
  prevTouchTeam: -1,
  lastKick: 'none',
  kicker: -1,
  lastKickTime: 0,
  shotBy: -1,
  shotOnTarget: false,
  onGround: false,
  stuckT: 0,
  ghostT: 0,
};

export function loadScratch(src: BallState): BallState {
  const s = scratch;
  s.pos.x = src.pos.x;
  s.pos.y = src.pos.y;
  s.pos.z = src.pos.z;
  s.vel.x = src.vel.x;
  s.vel.y = src.vel.y;
  s.vel.z = src.vel.z;
  s.spin.x = src.spin.x;
  s.spin.y = src.spin.y;
  s.spin.z = src.spin.z;
  return s;
}

/**
 * Fill `path` with samples every `sampleDt` seconds for `duration` seconds.
 * Sample 0 is the current state.
 */
export function predictBall(
  path: BallPath,
  ball: BallState,
  arena: ArenaDims,
  duration: number,
  sampleDt = 1 / 30,
  substeps = 4,
): BallPath {
  const s = loadScratch(ball);
  const count = Math.min(path.capacity, Math.floor(duration / sampleDt) + 1);
  const h = sampleDt / substeps;
  path.dt = sampleDt;
  path.goalTeam = -1;
  path.goalT = Infinity;
  let prevZ = s.pos.z;
  for (let i = 0; i < count; i++) {
    path.t[i] = i * sampleDt;
    path.x[i] = s.pos.x;
    path.y[i] = s.pos.y;
    path.z[i] = s.pos.z;
    path.vx[i] = s.vel.x;
    path.vy[i] = s.vel.y;
    path.vz[i] = s.vel.z;
    if (i === count - 1) break;
    for (let k = 0; k < substeps; k++) {
      integrateBall(s, h, null);
      collideBallArena(s, arena, null);
      if (path.goalTeam === -1) {
        // Goal-line crossing point (ball center crossing |z| = halfL inside the mouth).
        const crossed = Math.abs(prevZ) <= arena.halfL && Math.abs(s.pos.z) > arena.halfL;
        if (crossed && Math.abs(s.pos.x) < arena.goalHalfW && s.pos.y < arena.goalH) {
          path.goalX = s.pos.x;
          path.goalY = s.pos.y;
        }
        const g = goalCheck(s, arena);
        if (g !== -1) {
          path.goalTeam = g;
          path.goalT = i * sampleDt + (k + 1) * h;
        }
      }
      prevZ = s.pos.z;
    }
  }
  path.n = count;
  return path;
}

/** True if the ball is airborne enough that it can't be controlled at feet. */
export const isAerial = (y: number): boolean => y > BALL.radius + 0.55;
