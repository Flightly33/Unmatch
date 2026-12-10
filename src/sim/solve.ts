// Launch solvers: given where the crosshair points, compute the ball velocity that gets
// there, compensating for drag and top/back-spin lift by simulating the real flight model.
// Side spin (curve) is intentionally NOT compensated — bending it in is the player's skill.

import { BALL, GRAVITY } from './config';
import type { Vec3 } from './vec';
import { clamp } from './vec';

const H = 1 / 120;

/**
 * Height of the ball when its horizontal progress along (hx,hz) reaches `d`, launched at
 * `speed` with `pitch`. Pure flight (no ground) so ground targets are reachable.
 * Returns -Infinity if it never gets that far within 4 s.
 */
function heightAtDistance(
  from: Vec3,
  hx: number,
  hz: number,
  d: number,
  speed: number,
  pitch: number,
  spin: Vec3,
): number {
  const cp = Math.cos(pitch);
  let vx = hx * speed * cp;
  let vy = speed * Math.sin(pitch);
  let vz = hz * speed * cp;
  let x = 0;
  let y = from.y;
  let z = 0;
  let wx = spin.x;
  let wy = spin.y;
  let wz = spin.z;
  const km = BALL.magnusK;
  const sd = Math.exp(-BALL.spinDampAir * H);
  let prog = 0;
  for (let t = 0; t < 4; t += H) {
    const s = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const kd = BALL.dragK * s;
    const ax = -kd * vx + km * (wy * vz - wz * vy);
    const ay = -kd * vy + km * (wz * vx - wx * vz) - GRAVITY;
    const az = -kd * vz + km * (wx * vy - wy * vx);
    vx += ax * H;
    vy += ay * H;
    vz += az * H;
    const py = y;
    x += vx * H;
    y += vy * H;
    z += vz * H;
    wx *= sd;
    wy *= sd;
    wz *= sd;
    const prevProg = prog;
    prog = x * hx + z * hz;
    if (prog >= d) {
      const f = (d - prevProg) / Math.max(1e-6, prog - prevProg);
      return py + (y - py) * f;
    }
    if (y < -30) break;
  }
  return -Infinity;
}

/**
 * Velocity that sends a ball from `from` through `target` at roughly `speed`, using the low
 * trajectory. Pitch is clamped to [minPitch, maxPitch] (radians).
 */
export function solveLaunch(
  from: Vec3,
  target: Vec3,
  speed: number,
  spin: Vec3,
  minPitch: number,
  maxPitch: number,
  out: Vec3,
): Vec3 {
  let hx = target.x - from.x;
  let hz = target.z - from.z;
  const d = Math.sqrt(hx * hx + hz * hz);
  if (d < 0.05) {
    out.x = 0;
    out.y = speed;
    out.z = 0;
    return out;
  }
  hx /= d;
  hz /= d;
  const ty = Math.max(target.y, BALL.radius);
  const dy = ty - from.y;

  // Vacuum initial guess.
  const g = GRAVITY;
  const s2 = speed * speed;
  const disc = s2 * s2 - g * (g * d * d + 2 * dy * s2);
  let p0 = disc >= 0 ? Math.atan((s2 - Math.sqrt(disc)) / (g * d)) : Math.PI / 4;
  p0 = clamp(p0, minPitch, maxPitch);

  // Secant refinement against the real flight model.
  const f = (p: number): number => {
    const h = heightAtDistance(from, hx, hz, d, speed, p, spin);
    return h === -Infinity ? -50 : h - ty;
  };
  let pa = p0;
  let fa = f(pa);
  let pb = clamp(p0 + 0.04, minPitch, maxPitch);
  if (pb === pa) pb = clamp(p0 - 0.04, minPitch, maxPitch);
  let fb = f(pb);
  for (let i = 0; i < 6; i++) {
    if (Math.abs(fb) < 0.03) break;
    const denom = fb - fa;
    if (Math.abs(denom) < 1e-6) break;
    const pn = clamp(pb - (fb * (pb - pa)) / denom, minPitch, maxPitch);
    pa = pb;
    fa = fb;
    pb = pn;
    fb = f(pb);
  }
  const pitch = Math.abs(fb) <= Math.abs(fa) ? pb : pa;
  const cp = Math.cos(pitch);
  out.x = hx * speed * cp;
  out.y = speed * Math.sin(pitch);
  out.z = hz * speed * cp;
  return out;
}

/** Distance a rolling ball travels while slowing from v0 to va (continuous model of integrateBall). */
export function rollDistance(v0: number, va: number): number {
  const a = BALL.rollDecel;
  const b = BALL.rollDamp;
  const c = a / b;
  if (v0 <= va) return 0;
  return (v0 - va) / b - (c * Math.log((v0 + c) / (va + c))) / b;
}

/** Initial speed so a ground pass covers `d` meters and arrives at `arriveSpeed`. */
export function groundPassSpeed(d: number, arriveSpeed: number): number {
  let lo = arriveSpeed;
  let hi = 45;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (rollDistance(mid, arriveSpeed) < d) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Speed for a lob at fixed `pitch` to land at horizontal distance d (target at ball height). */
export function lobSpeed(from: Vec3, target: Vec3, pitch: number, spin: Vec3, maxSpeed: number): number {
  let hx = target.x - from.x;
  let hz = target.z - from.z;
  const d = Math.sqrt(hx * hx + hz * hz);
  if (d < 0.1) return 4;
  hx /= d;
  hz /= d;
  const ty = Math.max(target.y, BALL.radius);
  let lo = 2;
  let hi = maxSpeed;
  if (heightAtDistance(from, hx, hz, d, hi, pitch, spin) < ty) return hi;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (heightAtDistance(from, hx, hz, d, mid, pitch, spin) < ty) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Sideways miss (metres, positive = to the right of the line from `from` to `target`) of a
 * ball launched with `vel` and `spin` when its progress along that line reaches the target.
 */
function lateralMiss(from: Vec3, target: Vec3, vel: Vec3, spin: Vec3): number {
  let hx = target.x - from.x;
  let hz = target.z - from.z;
  const d = Math.sqrt(hx * hx + hz * hz) || 1;
  hx /= d;
  hz /= d;
  // Right of heading (hx,hz) is (-hz, hx).
  const rx = -hz;
  const rz = hx;
  let { x: vx, y: vy, z: vz } = vel;
  let x = 0;
  let z = 0;
  let wx = spin.x;
  let wy = spin.y;
  let wz = spin.z;
  const km = BALL.magnusK;
  const sd = Math.exp(-BALL.spinDampAir * H);
  for (let t = 0; t < 4; t += H) {
    const s = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const kd = BALL.dragK * s;
    const ax = -kd * vx + km * (wy * vz - wz * vy);
    const ay = -kd * vy + km * (wz * vx - wx * vz) - GRAVITY;
    const az = -kd * vz + km * (wx * vy - wy * vx);
    vx += ax * H;
    vy += ay * H;
    vz += az * H;
    x += vx * H;
    z += vz * H;
    wx *= sd;
    wy *= sd;
    wz *= sd;
    if (x * hx + z * hz >= d) return x * rx + z * rz;
  }
  return 0;
}

/**
 * For a deliberately curled shot: turn the launch direction so the bend brings the ball back
 * onto the target (it starts out wide and swings in), as a real curler aimed at a post does.
 */
export function compensateCurl(from: Vec3, target: Vec3, spin: Vec3, vel: Vec3): void {
  const d = Math.hypot(target.x - from.x, target.z - from.z);
  if (d < 1) return;
  for (let i = 0; i < 3; i++) {
    const miss = lateralMiss(from, target, vel, spin);
    if (Math.abs(miss) < 0.05) return;
    // Rotate horizontally by the angle that cancels the miss (yaw rotates toward +X).
    // Right of heading is -X-ish in this yaw convention, so a miss to the right needs a turn left.
    const a = Math.atan2(miss, d);
    const c = Math.cos(a);
    const s = Math.sin(a);
    const x = vel.x * c + vel.z * s;
    const z = -vel.x * s + vel.z * c;
    vel.x = x;
    vel.z = z;
  }
}
