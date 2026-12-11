// Ball physics: gravity, quadratic drag, Magnus force from spin, bounce with
// friction/spin coupling (backspin checks up, topspin skips on), and rolling resistance.
// The ball is modelled as a thin spherical shell (I = 2/3 m R^2).

import { BALL, GRAVITY } from './config';
import type { BallState, SimEvent } from './types';
import { v3 } from './vec';

const R = BALL.radius;

export function createBall(): BallState {
  return {
    pos: v3(0, R, 0),
    vel: v3(),
    spin: v3(),
    owner: -1,
    ownerT: 0,
    held: false,
    lastTouch: -1,
    lastTouchTeam: -1,
    prevTouch: -1,
    prevTouchTeam: -1,
    lastKick: 'none',
    kicker: -1,
    lastKickTime: -10,
    shotBy: -1,
    shotOnTarget: false,
    onGround: true,
    stuckT: 0,
    ghostT: 0,
  };
}

export function placeBall(b: BallState, x: number, y: number, z: number): void {
  b.pos.x = x;
  b.pos.y = Math.max(R, y);
  b.pos.z = z;
  b.vel.x = b.vel.y = b.vel.z = 0;
  b.spin.x = b.spin.y = b.spin.z = 0;
  b.owner = -1;
  b.held = false;
  b.shotBy = -1;
  b.shotOnTarget = false;
  b.ghostT = 0;
}

/** Integrate one (sub)step of free ball motion including ground contact. No walls. */
export function integrateBall(b: BallState, dt: number, ev: SimEvent[] | null): void {
  const p = b.pos;
  const v = b.vel;
  const w = b.spin;

  const grounded = p.y <= R + 1e-3 && Math.abs(v.y) < BALL.settleSpeed;
  b.onGround = grounded;

  if (grounded) {
    // Rolling: constant resistance + speed-proportional damping, spin locked to rolling.
    p.y = R;
    v.y = 0;
    const s = Math.sqrt(v.x * v.x + v.z * v.z);
    if (s > 1e-6) {
      const ns = Math.max(0, s - (BALL.rollDecel + BALL.rollDamp * s) * dt);
      const k = ns / s;
      v.x *= k;
      v.z *= k;
    }
    const tx = v.z / R;
    const tz = -v.x / R;
    const blend = Math.min(1, 14 * dt);
    w.x += (tx - w.x) * blend;
    w.z += (tz - w.z) * blend;
    w.y *= Math.exp(-3 * dt);
    p.x += v.x * dt;
    p.z += v.z * dt;
    return;
  }

  // Airborne: gravity + drag + Magnus.
  const speed = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
  const kd = BALL.dragK * speed;
  const km = BALL.magnusK;
  const ax = -kd * v.x + km * (w.y * v.z - w.z * v.y);
  const ay = -kd * v.y + km * (w.z * v.x - w.x * v.z) - GRAVITY;
  const az = -kd * v.z + km * (w.x * v.y - w.y * v.x);
  v.x += ax * dt;
  v.y += ay * dt;
  v.z += az * dt;
  p.x += v.x * dt;
  p.y += v.y * dt;
  p.z += v.z * dt;
  const sd = Math.exp(-BALL.spinDampAir * dt);
  w.x *= sd;
  w.y *= sd;
  w.z *= sd;

  if (p.y < R) {
    p.y = R;
    const vn = -v.y;
    if (vn > 0) {
      const e = BALL.restitutionGround;
      v.y = vn * e;
      if (v.y < BALL.settleSpeed) v.y = 0;
      // Tangential friction impulse at the contact point couples linear and angular motion.
      const cvx = v.x + R * w.z;
      const cvz = v.z - R * w.x;
      const slip = Math.sqrt(cvx * cvx + cvz * cvz);
      if (slip > 1e-5) {
        const maxJ = BALL.frictionGround * (1 + e) * vn;
        const j = Math.min(maxJ, slip / 2.5);
        const jx = (-cvx / slip) * j;
        const jz = (-cvz / slip) * j;
        v.x += jx;
        v.z += jz;
        w.x += (1.5 / R) * -jz;
        w.z += (1.5 / R) * jx;
      }
      w.y *= 0.7;
      if (ev && vn > 1.2) ev.push({ type: 'bounce', surface: 'ground', speed: vn, x: p.x, y: p.y, z: p.z });
    }
  }

  // Safety clamp.
  const s2 = v.x * v.x + v.y * v.y + v.z * v.z;
  if (s2 > BALL.maxSpeed * BALL.maxSpeed) {
    const k = BALL.maxSpeed / Math.sqrt(s2);
    v.x *= k;
    v.y *= k;
    v.z *= k;
  }
}

/** Set spin to the natural rolling spin for the current horizontal velocity. */
export function setRollingSpin(b: BallState): void {
  b.spin.x = b.vel.z / R;
  b.spin.z = -b.vel.x / R;
}

export function ballSpeed(b: BallState): number {
  const v = b.vel;
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}
