// Volley / first-time strike system. When a strike is released without possession, we search
// the predicted ball path for the moment it passes through one of the body's strike zones.
// The technique (kick, volley, side volley, header, diving header, bicycle) follows from where
// the ball is relative to the body and where the player is aiming. Nothing magnetizes the
// ball: if the timing is off, the player whiffs. Good timing = power and accuracy.

import { BALL, GRAVITY, STRIKE } from './config';
import { aimTarget, kickBall, lobVelocity, passVelocity, shotVelocity } from './kick';
import { BallPath, predictBall } from './predict';
import type { KickKind, PlayerInput, PlayerState, StrikeIntent, StrikeType, World } from './types';
import { clamp, v3 } from './vec';

const path = new BallPath(40);
const R = BALL.radius;

/** Ideal contact point in body frame (forward, right, height) per technique. */
const IDEAL: Record<Exclude<StrikeType, 'whiff'>, [number, number, number]> = {
  kick: [0.55, 0.12, 0.2],
  volley: [0.6, 0.12, 0.85],
  sideVolley: [0.2, 0.8, 1.0],
  // Laid out sideways in the air: the kicking foot sweeps across at hip height.
  jumpKick: [0.15, 0.85, 1.05],
  header: [0.25, 0, 1.78],
  divingHeader: [0.55, 0, 0.6],
  bicycle: [0.15, 0, 1.75],
};

interface ZoneHit {
  type: Exclude<StrikeType, 'whiff'>;
  side: number;
}

/** Classify a ball position (body frame) into a strike technique. */
function classify(
  f: number,
  r: number,
  h: number,
  aimBehind: boolean,
  runSpeed: number,
  airborne: boolean,
  diveIntent: boolean,
): ZoneHit | null {
  const ar = Math.abs(r);
  const side = r >= 0 ? 1 : -1;
  // Signature move: in the air with the ball beside you, a sideways jump kick.
  if (airborne && !diveIntent && h > 0.45 && h <= 1.9 && (ar > 0.62 || (ar > 0.3 && h <= 1.3)) && ar <= 1.35 && f >= -0.5 && f <= 1.0)
    return { type: 'jumpKick', side };
  if (diveIntent) {
    if (h >= 0.25 && h <= 1.3 && f >= 0.6 && f <= 2.8 && ar <= 1.0) return { type: 'divingHeader', side };
    return null;
  }
  if (h >= 1.3 && h <= 2.35 && f >= -0.55 && f <= 0.85 && ar <= 0.62) {
    if (aimBehind && h <= 2.3) return { type: 'bicycle', side };
    if (h >= 1.38) return { type: 'header', side };
  }
  if (h > 0.5 && h <= 1.35 && f >= 0 && f <= 1.2 && ar <= 0.62) return { type: 'volley', side };
  if (h > 0.5 && h <= 1.65 && ar > 0.35 && ar <= 1.25 && f >= -0.4 && f <= 0.95) return { type: 'sideVolley', side };
  if (h <= 0.55 && f >= -0.15 && f <= 1.3 && ar <= 0.8 && !airborne) return { type: 'kick', side };
  if (h > 0.3 && h <= 1.25 && f > 1.2 && f <= 2.6 && ar <= 0.9 && runSpeed > 4.5 && !airborne)
    return { type: 'divingHeader', side };
  return null;
}

/** Start a strike attempt. Always starts an action (a whiff if no contact is possible). */
export function startStrike(
  w: World,
  p: PlayerState,
  inp: PlayerInput,
  intent: StrikeIntent,
  charge: number,
  diveIntent = false,
): boolean {
  const b = w.ball;
  const ownedByOther = b.owner >= 0 && b.owner !== p.id;
  const target = aimTarget(w, inp);
  const fx = Math.sin(p.yaw);
  const fz = Math.cos(p.yaw);
  const rx = -fz;
  const rz = fx;
  const aimX = target.x - p.pos.x;
  const aimZ = target.z - p.pos.z;
  const aimL = Math.hypot(aimX, aimZ) || 1;
  const aimBehind = (aimX * fx + aimZ * fz) / aimL < -0.2;
  const runSpeed = Math.hypot(p.vel.x, p.vel.z);

  let hit: ZoneHit | null = null;
  let hitT = 0;
  let bx = 0;
  let by = 0;
  let bz = 0;
  let ppx = p.pos.x;
  let ppz = p.pos.z;
  let jumpVy = 0;

  if (!ownedByOther && !b.held) {
    predictBall(path, b, w.arena, STRIKE.window, 1 / 60, 3);
    for (let i = 1; i < path.n; i++) {
      const tau = path.t[i]!;
      const px = p.pos.x + p.vel.x * tau * 0.6;
      const pz = p.pos.z + p.vel.z * tau * 0.6;
      const py = p.onGround ? 0 : Math.max(0, p.pos.y + p.vel.y * tau - 0.5 * GRAVITY * tau * tau);
      const dx = path.x[i]! - px;
      const dz = path.z[i]! - pz;
      const f = dx * fx + dz * fz;
      const r = dx * rx + dz * rz;
      let h = path.y[i]! - py;
      let jv = 0;
      let leap = false;
      // Grounded player + ball beside them above side-volley height: leap into a jump kick.
      const ar = Math.abs(r);
      if (p.onGround && !diveIntent && h > 1.15 && h < 2.4 && ar > 0.35 && ar < 1.35 && f > -0.5 && f < 1.0) {
        const need = h - 1.05;
        const v = (need + 0.5 * GRAVITY * tau * tau) / tau;
        if (v >= 1 && v <= 6.5) {
          jv = v;
          h = 1.05;
          leap = true;
        }
      }
      // Grounded player + ball above head height: auto-jump into a header/bicycle.
      if (!leap && p.onGround && h > 2.0 && h < 3.1 && Math.abs(r) < 0.62 && f > -0.5 && f < 0.85) {
        const need = h - 1.78;
        jv = (need + 0.5 * GRAVITY * tau * tau) / tau;
        if (jv <= 6.8) h = 1.78;
        else jv = 0;
      }
      const z = classify(f, r, h, aimBehind, runSpeed, !p.onGround || leap, diveIntent);
      if (z && tau >= STRIKE.windup[z.type]) {
        hit = z;
        hitT = tau;
        bx = path.x[i]!;
        by = path.y[i]!;
        bz = path.z[i]!;
        ppx = px;
        ppz = pz;
        jumpVy = jv;
        break;
      }
    }
  }

  p.action = 'strike';
  p.actionT = 0;
  p.actionDone = false;
  p.actionFlag = false;
  p.strikeIntent = intent;
  p.actionPower = charge;
  p.chargeKind = 'none';
  p.charge = 0;

  if (!hit) {
    if (diveIntent) {
      p.action = 'none';
      return false;
    }
    p.strikeType = 'whiff';
    p.contactT = 0.12;
    p.actionDur = STRIKE.follow.whiff;
    p.actionSide = 1;
    p.actionDirX = fx;
    p.actionDirZ = fz;
    p.warpX = p.warpZ = 0;
    p.actionDone = true;
    w.events.push({ type: 'whiff', player: p.id });
    return true;
  }

  p.strikeType = hit.type;
  p.actionSide = hit.side;
  p.contactT = hitT;
  p.actionDur = hitT + STRIKE.follow[hit.type];

  // Face: toward the aim for most techniques, away from it for a bicycle,
  // sideways-on for a side volley.
  let faceX = aimX / aimL;
  let faceZ = aimZ / aimL;
  if (hit.type === 'bicycle') {
    faceX = -faceX;
    faceZ = -faceZ;
  } else if (hit.type === 'sideVolley' || hit.type === 'jumpKick') {
    // Body turns so the ball is on the striking side.
    const tx = bx - ppx;
    const tz = bz - ppz;
    const tl = Math.hypot(tx, tz) || 1;
    faceX = (faceX + (tx / tl) * 0.3) * 0.5;
    faceZ = (faceZ + (tz / tl) * 0.3) * 0.5;
    const fl = Math.hypot(faceX, faceZ) || 1;
    faceX /= fl;
    faceZ /= fl;
  } else if (hit.type === 'divingHeader') {
    const tx = bx - p.pos.x;
    const tz = bz - p.pos.z;
    const tl = Math.hypot(tx, tz) || 1;
    faceX = tx / tl;
    faceZ = tz / tl;
  }
  p.actionDirX = faceX;
  p.actionDirZ = faceZ;

  // Motion warp: nudge the body so the ball meets the ideal contact point (bounded).
  const ideal = IDEAL[hit.type];
  const ffx = faceX;
  const ffz = faceZ;
  const frx = -ffz;
  const frz = ffx;
  const side = hit.type === 'sideVolley' || hit.type === 'jumpKick' ? hit.side : hit.side * 0.5;
  const wantX = bx - (ffx * ideal[0] + frx * ideal[1] * side);
  const wantZ = bz - (ffz * ideal[0] + frz * ideal[1] * side);
  let wx = wantX - ppx;
  let wz = wantZ - ppz;
  const wl = Math.hypot(wx, wz);
  const maxWarp = hit.type === 'divingHeader' ? 2.4 : STRIKE.maxWarp;
  if (wl > maxWarp) {
    wx *= maxWarp / wl;
    wz *= maxWarp / wl;
  }
  p.warpX = wx / Math.max(hitT, 0.05);
  p.warpZ = wz / Math.max(hitT, 0.05);

  if (hit.type === 'divingHeader') {
    // Launch the body toward the ball.
    p.vel.x = p.warpX + p.vel.x * 0.3;
    p.vel.z = p.warpZ + p.vel.z * 0.3;
    p.warpX = p.warpZ = 0;
    p.vel.y = clamp((by - 0.55) * 3 + 1.5, 1.2, 4);
    p.onGround = false;
  } else if (jumpVy > 0) {
    p.vel.y = jumpVy;
    p.onGround = false;
    w.events.push({ type: 'jump', player: p.id });
  } else if (hit.type === 'bicycle' && p.onGround) {
    p.vel.y = 3.2;
    p.onGround = false;
  }
  return true;
}

const vel = v3();
const spin = v3();

const STRIKE_KIND: Record<Exclude<StrikeType, 'whiff'>, KickKind> = {
  kick: 'shot',
  volley: 'volley',
  sideVolley: 'volley',
  jumpKick: 'volley',
  header: 'header',
  divingHeader: 'header',
  bicycle: 'bicycle',
};

/** Resolve a strike at its contact moment. */
export function resolveStrike(w: World, p: PlayerState, inp: PlayerInput): void {
  const b = w.ball;
  const type = p.strikeType;
  if (type === 'whiff') return;
  if (b.held || (b.owner >= 0 && b.owner !== p.id)) {
    p.actionFlag = true; // missed
    w.events.push({ type: 'whiff', player: p.id });
    return;
  }
  const ideal = IDEAL[type];
  const fx = Math.sin(p.yaw);
  const fz = Math.cos(p.yaw);
  const rx = -fz;
  const rz = fx;
  const side = type === 'sideVolley' || type === 'jumpKick' ? p.actionSide : p.actionSide * 0.5;
  const ix = p.pos.x + fx * ideal[0] + rx * ideal[1] * side;
  const iz = p.pos.z + fz * ideal[0] + rz * ideal[1] * side;
  const iy = p.pos.y + ideal[2];
  const dx = b.pos.x - ix;
  const dy = b.pos.y - iy;
  const dz = b.pos.z - iz;
  const err = Math.sqrt(dx * dx + dy * dy * 0.7 + dz * dz);
  const tol = type === 'divingHeader' ? 1.25 : 1.0;
  if (err > tol) {
    p.actionFlag = true;
    w.events.push({ type: 'whiff', player: p.id });
    return;
  }
  const q = 1 - clamp(err / tol, 0, 1) * 0.7;
  const target = aimTarget(w, inp);
  const incoming = Math.sqrt(b.vel.x * b.vel.x + b.vel.y * b.vel.y + b.vel.z * b.vel.z);
  const isHead = type === 'header' || type === 'divingHeader';

  if (p.strikeIntent === 'pass') {
    if (isHead || b.pos.y > R + 0.5) {
      lobVelocity(w, p, target, 0, vel, spin, isHead ? 22 : 28, 22);
      kickBall(w, p, vel, spin, isHead ? 'header' : 'pass', 0.4);
    } else {
      passVelocity(w, p, target, p.actionPower, vel, spin);
      kickBall(w, p, vel, spin, 'pass', 0.4);
    }
    return;
  }

  const powerMul = STRIKE.powerMul[type] * (0.8 + 0.2 * q);
  const speed = shotVelocity(w, p, inp, target, p.actionPower, vel, spin, {
    powerMul,
    extraSpreadDeg: STRIKE.spreadDeg[type] * (1 - q) + 0.5,
    bonusSpeed: incoming * STRIKE.incomingBonus,
    minPitchDeg: isHead ? -25 : type === 'kick' ? -3 : -12,
    maxPitchDeg: isHead ? 32 : 45,
    spinMul: isHead ? 0.25 : type === 'bicycle' ? 0.5 : 1,
  });
  if (type === 'bicycle' || type === 'volley' || type === 'jumpKick') {
    // Strikes through the ball add topspin.
    const hl = Math.hypot(vel.x, vel.z) || 1;
    spin.x += (vel.z / hl) * 8;
    spin.z += (-vel.x / hl) * 8;
  }
  kickBall(w, p, vel, spin, STRIKE_KIND[type], speed / 40);
  p.curl = 0;
}
