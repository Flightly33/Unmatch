// Kicks: turning a crosshair target into ball velocity + spin.
//  - Shots go where you aim (drag/lift compensated); power costs precision; momentum adds pace.
//  - Movement input at release adds curve (left/right), dip (forward) or float (back).
//  - Passes snap to a teammate inside an assist cone and lead them; otherwise go to the point.

import { attackSign, ownGoalZ, raycastArena, type RayHit } from './arena';
import { BALL, CHEAT, CONTROL, GK, PASS, SHOT } from './config';
import { BallPath, predictBall } from './predict';
import { registerTouch, releaseBall } from './possession';
import { rngGauss } from './rng';
import { compensateCurl, groundPassSpeed, lobSpeed, solveLaunch } from './solve';
import type { KickKind, PlayerInput, PlayerState, World } from './types';
import { clamp, lerp, type Vec3 } from './vec';

const DEG = Math.PI / 180;
const R = BALL.radius;

export function aimTarget(w: World, inp: PlayerInput): RayHit {
  let dx = inp.aimDX;
  let dy = inp.aimDY;
  let dz = inp.aimDZ;
  const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (l < 1e-6) {
    dx = 0;
    dy = 0;
    dz = 1;
  } else {
    dx /= l;
    dy /= l;
    dz /= l;
  }
  return raycastArena(w.arena, inp.aimOX, inp.aimOY, inp.aimOZ, dx, dy, dz);
}

const SHOT_KINDS: ReadonlySet<KickKind> = new Set(['shot', 'volley', 'header', 'bicycle']);
const PASS_KINDS: ReadonlySet<KickKind> = new Set(['pass', 'lob', 'throw']);
const shotPath = new BallPath(100);

/** Release the ball with a velocity and spin; bookkeeping for stats and events. */
export function kickBall(
  w: World,
  p: PlayerState,
  vel: Vec3,
  spin: Vec3,
  kind: KickKind,
  power: number,
  noTouch: number = CONTROL.kickNoTouch,
): void {
  const b = w.ball;
  releaseBall(w);
  if (p.cheatGoal && SHOT_KINDS.has(kind)) {
    autoGoalVelocity(w, p, vel, spin);
    b.ghostT = CHEAT.ghostTime;
  }
  b.vel.x = vel.x;
  b.vel.y = vel.y;
  b.vel.z = vel.z;
  b.spin.x = spin.x;
  b.spin.y = spin.y;
  b.spin.z = spin.z;
  // A kick from the ground must leave the ground cleanly.
  if (b.pos.y < R + 0.01 && vel.y > 0.05) b.pos.y = R + 0.011;
  registerTouch(w, p, kind);
  p.noTouch = noTouch;
  p.stats.touches++;
  w.events.push({ type: 'kick', player: p.id, kind, power, x: b.pos.x, y: b.pos.y, z: b.pos.z });

  if (PASS_KINDS.has(kind)) p.stats.passes++;
  if (SHOT_KINDS.has(kind)) {
    // Count as a shot if it's heading toward the attacked goal.
    const sgn = attackSign(p.team);
    const goalZ = ownGoalZ(w.arena, p.team === 0 ? 1 : 0);
    const toGoalZ = goalZ - b.pos.z;
    const toGoalX = -b.pos.x;
    const dl = Math.hypot(toGoalX, toGoalZ) || 1;
    const vl = Math.hypot(b.vel.x, b.vel.z) || 1;
    const cos = (toGoalX * b.vel.x + toGoalZ * b.vel.z) / (dl * vl);
    if (b.vel.z * sgn > 0 && cos > 0.75) {
      p.stats.shots++;
      predictBall(shotPath, b, w.arena, 3, 1 / 30, 3);
      const defended = p.team === 0 ? 1 : 0;
      if (shotPath.goalTeam === defended) {
        p.stats.shotsOnTarget++;
        b.shotBy = p.id;
        b.shotOnTarget = true;
      }
    }
  }
}

const goalTarget = { x: 0, y: 0, z: 0 };

/**
 * Admin auto goal: a hard, straight strike into the far side of the opponent's net from the
 * keeper, solved for gravity and drag. The ball then passes through players (ghostT).
 */
export function autoGoalVelocity(w: World, p: PlayerState, outVel: Vec3, outSpin: Vec3): void {
  const a = w.arena;
  const b = w.ball;
  const defended = p.team === 0 ? 1 : 0;
  const gz = ownGoalZ(a, defended);
  let keeperX = 0;
  for (const q of w.players) if (q.team === defended && q.isGK) keeperX = q.pos.x;
  const side = keeperX > 0 ? -1 : keeperX < 0 ? 1 : b.pos.x >= 0 ? -1 : 1;
  goalTarget.x = side * Math.max(0.3, a.goalHalfW - 0.6);
  goalTarget.y = Math.min(a.goalH * 0.45, 1.1);
  goalTarget.z = gz + Math.sign(gz) * Math.min(0.8, a.goalDepth * 0.5);
  outSpin.x = outSpin.y = outSpin.z = 0;
  solveLaunch(b.pos, goalTarget, CHEAT.autoGoalSpeed, outSpin, -20 * DEG, 30 * DEG, outVel);
}

/** Rotate a velocity by small yaw/pitch offsets (radians). */
function perturb(v: Vec3, dyaw: number, dpitch: number): void {
  const h = Math.sqrt(v.x * v.x + v.z * v.z);
  const s = Math.sqrt(h * h + v.y * v.y);
  if (s < 1e-6) return;
  const yaw = Math.atan2(v.x, v.z) + dyaw;
  const pitch = Math.atan2(v.y, h) + dpitch;
  const ch = Math.cos(pitch) * s;
  v.x = Math.sin(yaw) * ch;
  v.z = Math.cos(yaw) * ch;
  v.y = Math.sin(pitch) * s;
}

export interface ShotOptions {
  powerMul: number;
  extraSpreadDeg: number;
  bonusSpeed: number;
  minPitchDeg: number;
  maxPitchDeg: number;
  spinMul: number;
}

const DEFAULT_SHOT: ShotOptions = {
  powerMul: 1,
  extraSpreadDeg: 0,
  bonusSpeed: 0,
  minPitchDeg: SHOT.minPitchDeg,
  maxPitchDeg: SHOT.maxPitchDeg,
  spinMul: 1,
};

/** Compute shot velocity+spin toward `target`. Returns speed. */
export function shotVelocity(
  w: World,
  p: PlayerState,
  inp: PlayerInput,
  target: Vec3,
  charge: number,
  outVel: Vec3,
  outSpin: Vec3,
  opts: Partial<ShotOptions> = {},
): number {
  const o = { ...DEFAULT_SHOT, ...opts };
  const b = w.ball;
  let dx = target.x - b.pos.x;
  let dz = target.z - b.pos.z;
  const dl = Math.sqrt(dx * dx + dz * dz) || 1;
  dx /= dl;
  dz /= dl;
  const c = clamp(charge, 0, 1);
  let speed = lerp(SHOT.minSpeed, SHOT.maxSpeed, Math.pow(c, 0.85)) * o.powerMul;
  const along = p.vel.x * dx + p.vel.z * dz;
  speed += Math.max(0, along) * SHOT.momentumFactor + o.bonusSpeed;
  speed = Math.min(SHOT.maxTotal, speed);
  if (p.curl > 0) speed *= SHOT.curlPace;

  // Spin from movement input relative to the shot direction.
  const rx = -dz; // right vector
  const rz = dx;
  const lateral = clamp(inp.moveX * rx + inp.moveZ * rz, -1, 1);
  const forward = clamp(inp.moveX * dx + inp.moveZ * dz, -1, 1);
  // Curve held: a full curl. A/D pick the side; untouched it bends right to left, the way an
  // inside-of-the-right-foot shot does. Otherwise steering adds a lighter curve.
  const curled = p.curl > 0;
  const curve = curled ? (Math.abs(lateral) > 0.25 ? Math.sign(lateral) : -1) : Math.abs(lateral) > 0.25 ? lateral : 0;
  const top = Math.abs(forward) > 0.25 ? forward : 0;
  const curveSpin = (curled ? SHOT.curlSpin : SHOT.curveSpin) * o.spinMul;
  const liftSpin = SHOT.liftSpin * o.spinMul;
  outSpin.x = dz * top * liftSpin;
  outSpin.y = -curve * curveSpin;
  outSpin.z = -dx * top * liftSpin;

  solveLaunch(b.pos, target, speed, outSpin, o.minPitchDeg * DEG, o.maxPitchDeg * DEG, outVel);
  if (curled) compensateCurl(b.pos, target, outSpin, outVel);

  // Precision: power and off-balance strikes spread.
  const perp = Math.abs(p.vel.x * rx + p.vel.z * rz);
  const offBalance = clamp((perp - 3) / 5, 0, 1);
  const spread = (SHOT.powerSpreadDeg * c * c + SHOT.balanceSpreadDeg * offBalance + o.extraSpreadDeg) * DEG;
  if (spread > 0) perturb(outVel, rngGauss(w.rng) * spread * 0.5, rngGauss(w.rng) * spread * 0.3);
  return speed;
}

/** Teammate inside the assist cone around the aim direction, best first. */
export function findPassTarget(w: World, p: PlayerState, tx: number, tz: number): PlayerState | null {
  const ax = tx - p.pos.x;
  const az = tz - p.pos.z;
  const al = Math.sqrt(ax * ax + az * az);
  if (al < 0.5) return null;
  const cosCone = Math.cos(PASS.assistConeDeg * DEG);
  let best: PlayerState | null = null;
  let bestScore = Infinity;
  for (const q of w.players) {
    if (q.team !== p.team || q.id === p.id) continue;
    const qx = q.pos.x - p.pos.x;
    const qz = q.pos.z - p.pos.z;
    const ql = Math.sqrt(qx * qx + qz * qz);
    if (ql < 2 || ql > PASS.assistMaxDist) continue;
    const cos = (qx * ax + qz * az) / (ql * al);
    if (cos < cosCone) continue;
    const score = (1 - cos) * 8 + ql / PASS.assistMaxDist;
    if (score < bestScore) {
      bestScore = score;
      best = q;
    }
  }
  return best;
}

/** Predict where a moving teammate will be when a ball at average speed `avg` reaches them. */
export function leadPoint(from: Vec3, q: PlayerState, avg: number, out: Vec3): Vec3 {
  let tx = q.pos.x;
  let tz = q.pos.z;
  for (let i = 0; i < 3; i++) {
    const d = Math.hypot(tx - from.x, tz - from.z);
    const t = d / Math.max(4, avg);
    tx = q.pos.x + q.vel.x * t * 0.85;
    tz = q.pos.z + q.vel.z * t * 0.85;
  }
  out.x = tx;
  out.y = R;
  out.z = tz;
  return out;
}

const lead = { x: 0, y: 0, z: 0 };

/** Ground pass toward target (or assisted teammate). */
export function passVelocity(
  w: World,
  p: PlayerState,
  target: Vec3,
  charge: number,
  outVel: Vec3,
  outSpin: Vec3,
  assist = true,
): void {
  const b = w.ball;
  let t: Vec3 = target;
  const mate = assist ? findPassTarget(w, p, target.x, target.z) : null;
  if (mate) {
    const d0 = Math.hypot(mate.pos.x - b.pos.x, mate.pos.z - b.pos.z);
    const v0 = groundPassSpeed(d0, PASS.arriveSpeed);
    t = leadPoint(b.pos, mate, (v0 + PASS.arriveSpeed) / 2, lead);
  }
  let dx = t.x - b.pos.x;
  let dz = t.z - b.pos.z;
  const d = Math.sqrt(dx * dx + dz * dz) || 1;
  dx /= d;
  dz /= d;
  let speed = groundPassSpeed(d, PASS.arriveSpeed) + clamp(charge, 0, 1) * PASS.drivenBonus;
  speed = clamp(speed, PASS.minSpeed, PASS.maxSpeed);
  outVel.x = dx * speed;
  outVel.y = 0;
  outVel.z = dz * speed;
  outSpin.x = outVel.z / R;
  outSpin.y = 0;
  outSpin.z = -outVel.x / R;
}

/** Lofted pass that lands at the target (or assisted teammate). */
export function lobVelocity(
  w: World,
  p: PlayerState,
  target: Vec3,
  charge: number,
  outVel: Vec3,
  outSpin: Vec3,
  pitchDeg: number = PASS.lobAngleDeg,
  maxSpeed: number = PASS.lobMaxSpeed,
  assist = true,
): void {
  const b = w.ball;
  let t: Vec3 = target;
  const mate = assist ? findPassTarget(w, p, target.x, target.z) : null;
  if (mate) t = leadPoint(b.pos, mate, 12, lead);
  let dx = t.x - b.pos.x;
  let dz = t.z - b.pos.z;
  const d = Math.sqrt(dx * dx + dz * dz) || 1;
  dx /= d;
  dz /= d;
  // Backspin so it lands softly.
  const back = -9;
  outSpin.x = dz * back;
  outSpin.y = 0;
  outSpin.z = -dx * back;
  // Short lobs go higher, long lobs flatter.
  const pitch = clamp(pitchDeg + (d < 10 ? 10 : 0) - clamp(charge, 0, 1) * 8, 18, 60) * DEG;
  const tt = { x: t.x, y: R, z: t.z };
  const speed = lobSpeed(b.pos, tt, pitch, outSpin, maxSpeed);
  const ch = Math.cos(pitch) * speed;
  outVel.x = dx * ch;
  outVel.y = Math.sin(pitch) * speed;
  outVel.z = dz * ch;
}

/** Knock the ball ahead along the run to burst past a defender. */
export function pushVelocity(p: PlayerState, inp: PlayerInput, outVel: Vec3, outSpin: Vec3): void {
  let dx = inp.moveX;
  let dz = inp.moveZ;
  let l = Math.sqrt(dx * dx + dz * dz);
  if (l < 0.2) {
    dx = Math.sin(p.yaw);
    dz = Math.cos(p.yaw);
    l = 1;
  }
  dx /= l;
  dz /= l;
  const along = Math.max(0, p.vel.x * dx + p.vel.z * dz);
  const speed = along + 4.2;
  outVel.x = dx * speed;
  outVel.y = 0.5;
  outVel.z = dz * speed;
  outSpin.x = outVel.z / R;
  outSpin.y = 0;
  outSpin.z = -outVel.x / R;
}

/** Flick the ball up and over an opponent (lobbed push). */
export function flickVelocity(p: PlayerState, inp: PlayerInput, outVel: Vec3, outSpin: Vec3): void {
  let dx = inp.moveX;
  let dz = inp.moveZ;
  let l = Math.sqrt(dx * dx + dz * dz);
  if (l < 0.2) {
    dx = Math.sin(p.yaw);
    dz = Math.cos(p.yaw);
    l = 1;
  }
  dx /= l;
  dz /= l;
  const along = Math.max(0, p.vel.x * dx + p.vel.z * dz);
  const h = along * 0.75 + 1.8;
  outVel.x = dx * h;
  outVel.y = 6.4;
  outVel.z = dz * h;
  outSpin.x = -dz * 6;
  outSpin.y = 0;
  outSpin.z = dx * 6;
}

/** Goalkeeper punt (drop kick) toward the target. */
export function puntVelocity(w: World, target: Vec3, charge: number, outVel: Vec3, outSpin: Vec3): void {
  const speed = lerp(GK.puntMin, GK.puntMax, clamp(charge, 0, 1));
  outSpin.x = outSpin.y = outSpin.z = 0;
  solveLaunch(w.ball.pos, target, speed, outSpin, 10 * DEG, 50 * DEG, outVel);
}

/** Goalkeeper throw: low, quick arc toward the target (assisted). */
export function throwVelocity(
  w: World,
  p: PlayerState,
  target: Vec3,
  charge: number,
  outVel: Vec3,
  outSpin: Vec3,
): void {
  const maxS = lerp(GK.throwMin, GK.throwMax, clamp(charge, 0, 1)) + 4;
  lobVelocity(w, p, target, 0, outVel, outSpin, 16, maxS, true);
}
