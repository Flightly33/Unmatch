// Procedural animation, driven entirely by the simulation (animation follows movement):
//
//  - A gait blend space over real speed: walk -> jog -> sprint -> surge, each with its own
//    cadence, stride, knee lift, arm pump, lean and pelvis height. The gait phase advances by
//    distance actually travelled and the legs are IK-solved, so stance feet stay planted.
//  - Dynamic posture from the sim's real acceleration: lean into acceleration, weight back
//    when braking, roll into turns (centripetal), torso and head leading the turn.
//  - Locomotion states from the sim: sharp cuts plant the outside foot (pinned in world
//    space, the body turns over it), full reversals brace side-on and shuffle, released-stick
//    braking takes short stopping steps, push-offs drive forward, the Surge burst goes low
//    and aggressive, the close-control stance is low and wide with quick steps, low stamina
//    runs heavier, body contact flinches, landings absorb.
//  - Keyframed action clips synced to sim contact times, crossfades, head look-at.

import { freshness, MOVE, surgeLevel, type ActionKind, type PlayerState } from '../../sim';
import { CLIPS, sampleClip, type Clip } from './clips';
import {
  blendMasked,
  blendPose,
  copyPose,
  J,
  MASK_UPPER,
  mirrorPose,
  newPose,
  R_FWD,
  R_HEIGHT,
  R_PITCH,
  R_ROLL,
  R_SIDE,
  type Pose,
} from './pose';
import { RIG } from './rig';

export interface AnimContext {
  ballX: number;
  ballY: number;
  ballZ: number;
  hasBall: boolean;
  holding: boolean;
  /** Frame delta (s). */
  dt: number;
  /** Interpolation offset added to sim action timers (alpha * DT). */
  tOffset: number;
  time: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const sstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const approach = (cur: number, target: number, rate: number, dt: number): number =>
  cur + (target - cur) * Math.min(1, rate * dt);
const TAU = Math.PI * 2;

/** Actions that end lying down and hand over to `getup` without blending back to locomotion. */
const ENDS_ON_GROUND = new Set<ActionKind>(['slide', 'dive', 'gkDive', 'knockdown']);

// ---- Gait blend space: rows are lerped by speed through these reference points.
//                 still  walk  jog   run   sprint surge
const GAIT_S = [0, 1.6, 4.6, 6.6, 8.3, 10.1];
/** Stride cycles (two steps) per second. */
const CADENCE = [0.85, 0.95, 1.45, 1.66, 1.98, 2.2];
/** Share of the cycle a foot is on the ground. */
const DUTY = [0.64, 0.6, 0.36, 0.3, 0.26, 0.24];
/** Swing-foot height (knee lift). */
const LIFT = [0.04, 0.07, 0.2, 0.29, 0.36, 0.4];
/** Pelvis drop: runners sit lower. */
const DROP = [0.012, 0.004, -0.03, -0.045, -0.065, -0.075];
/** Base forward lean (rad). */
const LEAN = [0.02, 0.04, 0.1, 0.135, 0.175, 0.23];
/** Arm swing amplitude and elbow bend (rad). */
const ARM = [0, 0.28, 0.62, 0.82, 1.02, 1.15];
const ELBOW = [0.3, 0.42, 1.15, 1.35, 1.5, 1.55];
/** Vertical bob per step (m). */
const BOB = [0, 0.016, 0.032, 0.036, 0.036, 0.034];

function gait(row: readonly number[], s: number): number {
  if (s <= GAIT_S[0]!) return row[0]!;
  for (let i = 1; i < GAIT_S.length; i++) {
    const s1 = GAIT_S[i]!;
    if (s <= s1) {
      const s0 = GAIT_S[i - 1]!;
      return row[i - 1]! + (row[i]! - row[i - 1]!) * ((s - s0) / (s1 - s0));
    }
  }
  return row[row.length - 1]!;
}

interface IkOut {
  flex: number;
  abd: number;
  knee: number;
}

/** Two-bone leg IK in the model frame (+Z forward, +X left, +Y up). `side` +1 = left. */
function solveLeg(
  side: number,
  hipX: number,
  hipY: number,
  hipZ: number,
  fx: number,
  fy: number,
  fz: number,
  out: IkOut,
): void {
  const L1 = RIG.thigh;
  const L2 = RIG.shin;
  let dx = fx - hipX;
  const dy = fy - hipY;
  const dz = fz - hipZ;
  // Keep feet from crossing under the body.
  if (dx * side < -0.03) dx = -0.03 * side;
  const outward = dx * side;
  out.abd = Math.atan2(outward, -dy);
  const vert = Math.sqrt(dy * dy + dx * dx);
  let d = Math.sqrt(vert * vert + dz * dz);
  d = clamp(d, 0.2, L1 + L2 - 0.002);
  const cosK = clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1);
  out.knee = Math.PI - Math.acos(cosK);
  const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
  out.flex = Math.atan2(dz, vert) + Math.acos(cosA);
}

export class Animator {
  readonly out = newPose();
  private readonly base = newPose();
  private readonly act = newPose();
  private readonly tmpA = newPose();
  private readonly tmpB = newPose();
  private readonly fadeFrom = newPose();
  private readonly ik: IkOut = { flex: 0, abd: 0, knee: 0 };

  private phase = Math.random();
  private lastX = NaN;
  private lastZ = NaN;
  private lastVX = 0;
  private lastVZ = 0;
  private velAge = 0;
  private speed = 0;
  private moveW = 0;
  private fwdV = 0;
  private accF = 0;
  private accR = 0;
  /** Smoothed turn rate of the velocity heading (rad/s, + = left). */
  private turnW = 0;
  private lastHeading = NaN;
  private stanceW = 0;
  private dribW = 0;
  private gkW = 0;
  private holdW = 0;
  private airW = 0;
  private chargeW = 0;
  private brakeW = 0;
  private pivotW = 0;
  private plantW = 0;
  private pushW = 0;
  private surgeW = 0;
  private tiredW = 0;
  private flinchW = 0;
  private landW = 0;
  /** How much of the motion is sideways / backwards in the body frame (0..1). */
  private latK = 0;
  private backK = 0;
  private lookYaw = 0;
  private lookPitch = 0;
  private curKey = '';
  private fadeT = 1;
  private fadeDur = 0.12;
  private celebT = 0;
  // Planted foot of a sharp cut, pinned in world space while the body turns over it.
  private pinLeg = -1;
  private pinX = 0;
  private pinZ = 0;
  private pinW = 0;
  private pinMX = 0;
  private pinMZ = 0;
  private cutWas = false;

  update(p: PlayerState, ctx: AnimContext, x: number, z: number, yaw: number): Pose {
    const dt = Math.max(1e-4, ctx.dt);
    // ---- motion bookkeeping
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = -fz;
    const rz = fx;
    const vx = p.vel.x;
    const vz = p.vel.z;
    const sRaw = Math.hypot(vx, vz);
    this.speed = approach(this.speed, sRaw, 14, dt);
    const dist = Number.isNaN(this.lastX) ? 0 : Math.min(1.5, Math.hypot(x - this.lastX, z - this.lastZ));
    this.lastX = x;
    this.lastZ = z;
    // Acceleration from sim velocity changes. The sim ticks at 60 Hz and frames can be faster,
    // so measure over the time since the velocity last changed instead of per frame.
    this.velAge += dt;
    if (vx !== this.lastVX || vz !== this.lastVZ) {
      const span = Math.min(0.1, Math.max(1 / 120, this.velAge));
      const ax = (vx - this.lastVX) / span;
      const az = (vz - this.lastVZ) / span;
      this.accF = approach(this.accF, clamp(ax * fx + az * fz, -40, 40), 0.55, 1);
      this.accR = approach(this.accR, clamp(ax * rx + az * rz, -45, 45), 0.55, 1);
      this.lastVX = vx;
      this.lastVZ = vz;
      this.velAge = 0;
      const heading = Math.atan2(vx, vz);
      if (sRaw > 1 && !Number.isNaN(this.lastHeading)) {
        let dh = heading - this.lastHeading;
        dh = Math.atan2(Math.sin(dh), Math.cos(dh));
        this.turnW = approach(this.turnW, clamp(dh / span, -12, 12), 0.35, 1);
      }
      this.lastHeading = sRaw > 1 ? heading : NaN;
    } else if (this.velAge > 0.05) {
      // No new tick for a while (paused, frozen): let the dynamics settle.
      this.accF = approach(this.accF, 0, 8, dt);
      this.accR = approach(this.accR, 0, 8, dt);
    }
    if (sRaw <= 1) this.turnW = approach(this.turnW, 0, 10, dt);
    this.fwdV = approach(this.fwdV, vx * fx + vz * fz, 8, dt);
    const sideways = sRaw > 0.4 ? Math.abs(vx * rx + vz * rz) / sRaw : 0;
    const backwards = sRaw > 0.4 ? Math.max(0, -(vx * fx + vz * fz)) / sRaw : 0;
    this.latK = approach(this.latK, sstep(0.35, 0.85, sideways), 10, dt);
    this.backK = approach(this.backK, sstep(0.3, 0.8, backwards), 10, dt);

    const grounded = p.onGround;
    this.landW = approach(this.landW, p.landT > 0 ? clamp(p.landT / MOVE.landRecover, 0, 1) : 0, 25, dt);

    const idle = p.action === 'none' || p.action === 'celebrate';
    const locoFree = idle && grounded;
    this.stanceW = approach(this.stanceW, p.stance ? 1 : 0, 10, dt);
    this.dribW = approach(this.dribW, p.dribbling ? 1 : 0, 10, dt);
    const ballDist = Math.hypot(ctx.ballX - x, ctx.ballZ - z);
    const gkReady = p.isGK && !ctx.holding && ballDist < 26;
    this.gkW = approach(this.gkW, gkReady ? 1 : 0, 6, dt);
    this.holdW = approach(this.holdW, ctx.holding && p.action === 'none' ? 1 : 0, 12, dt);
    this.airW = approach(this.airW, !grounded && idle && p.pos.y > 0.12 ? 1 : 0, 12, dt);
    const charging = p.chargeKind !== 'none';
    this.chargeW = approach(this.chargeW, charging ? Math.max(0.35, p.charge) : 0, charging ? 10 : 14, dt);
    this.brakeW = approach(this.brakeW, locoFree && p.loco === 'brake' && sRaw > 0.8 ? clamp(sRaw / 5, 0.4, 1) : 0, 12, dt);
    this.pivotW = approach(this.pivotW, locoFree && p.loco === 'pivot' ? 1 : 0, p.loco === 'pivot' ? 22 : 8, dt);
    this.plantW = approach(this.plantW, locoFree && p.cutT > 0 ? 0.6 + 0.4 * p.cutK : 0, p.cutT > 0 ? 30 : 9, dt);
    this.pushW = approach(this.pushW, p.pushT > 0 ? p.pushT / MOVE.pushOffTime : 0, 16, dt);
    this.surgeW = approach(this.surgeW, surgeLevel(p), 14, dt);
    this.tiredW = approach(this.tiredW, p.exhausted ? 1 : 1 - freshness(p), 2, dt);
    this.flinchW = approach(this.flinchW, p.flinchT > 0 ? p.flinchT / MOVE.flinchTime : 0, 25, dt);

    // ---- plant foot pinning for sharp cuts
    const cutting = p.cutT > 0 && locoFree;
    if (cutting && !this.cutWas) {
      // Outside foot: turning left (cutSide +1) plants the right foot, wide and ahead.
      const plantSide = -p.cutSide;
      this.pinLeg = plantSide > 0 ? 0 : 1;
      const lx = fz;
      const lz = -fx;
      const ox = plantSide * 0.3;
      const oz = 0.32;
      this.pinX = x + lx * ox + fx * oz;
      this.pinZ = z + lz * ox + fz * oz;
    }
    this.cutWas = cutting;
    if (this.pinLeg >= 0) {
      const dxw = this.pinX - x;
      const dzw = this.pinZ - z;
      // Model frame: +X left, +Z forward.
      this.pinMX = dxw * fz - dzw * fx;
      this.pinMZ = dxw * fx + dzw * fz;
      const reach = Math.hypot(this.pinMX - (this.pinLeg === 0 ? 1 : -1) * RIG.hipHalfWidth, this.pinMZ);
      const hold = cutting && reach < 0.62;
      this.pinW = approach(this.pinW, hold ? 1 : 0, hold ? 40 : 12, dt);
      if (!hold && this.pinW < 0.02) {
        this.pinLeg = -1;
        this.pinW = 0;
      }
    }

    // ---- gait phase: advance by distance travelled so stance feet stay planted
    const s = this.speed;
    const cadence = this.cadence(s, ctx);
    const strideLen = Math.max(0.5, s / cadence);
    this.moveW = approach(this.moveW, sstep(0.15, 0.9, sRaw), 8, dt);
    if (this.moveW > 0.01) this.phase = (this.phase + dist / strideLen) % 1;

    this.locomotion(p, ctx, s, strideLen, yaw, this.base);

    // ---- action layer
    const key = this.actionKey(p);
    if (key !== this.curKey) {
      copyPose(this.fadeFrom, this.out);
      this.fadeT = 0;
      this.fadeDur = key.startsWith('getup') ? 0.3 : key === 'none' ? 0.16 : key.startsWith('shoot') || key.startsWith('pass') ? 0.06 : 0.1;
      this.curKey = key;
    }
    const w = this.actionPose(p, ctx, this.act);
    const pose = this.out;
    if (w > 0) blendPose(pose, this.base, this.act, w);
    else copyPose(pose, this.base);

    // Upper-body overlays that play on top of locomotion.
    if (p.action === 'celebrate') this.celebrate(p, dt, pose);
    else this.celebT = 0;

    // Crossfade from whatever was showing when the state changed.
    if (this.fadeT < this.fadeDur) {
      this.fadeT += dt;
      const t = sstep(0, 1, this.fadeT / this.fadeDur);
      blendPose(pose, this.fadeFrom, pose, t);
    }

    this.headLook(p, ctx, x, z, yaw, pose, dt);
    return pose;
  }

  /** Stride cycles per second for the current state (higher = shorter, quicker steps). */
  private cadence(s: number, ctx: AnimContext): number {
    let c = gait(CADENCE, s);
    c *= 1 + 0.35 * this.stanceW + 0.55 * this.dribW;
    c *= 1 + 1.1 * this.brakeW + 0.9 * this.pivotW;
    c *= 1 + 0.07 * this.surgeW - 0.08 * this.tiredW;
    // Side-steps and backpedals are short and quick.
    c *= 1 + 0.5 * this.latK + 0.35 * this.backK;
    // Running with the ball: shorter, busier steps.
    if (ctx.hasBall) c *= 1.1;
    return c;
  }

  private actionKey(p: PlayerState): string {
    if (p.action === 'none' || p.action === 'celebrate') return 'none';
    if (p.action === 'strike') return 'strike:' + p.strikeType;
    if (p.action === 'gkDive') return 'gkDive:' + p.actionVariant + ':' + p.actionSide;
    return p.action;
  }

  // -------------------------------------------------------------------------------------

  private locomotion(p: PlayerState, ctx: AnimContext, s: number, strideLen: number, yaw: number, out: Pose): void {
    out.fill(0);
    const mw = this.moveW;
    const st = this.stanceW;
    const dr = this.dribW;
    const gk = this.gkW;
    const pv = this.pivotW;
    const pl = this.plantW;
    const br = this.brakeW;
    const sg = this.surgeW;
    const td = this.tiredW;
    const crouch = Math.max(st, gk * 0.8, dr * 0.85);
    const runK = sstep(2.2, 7.5, s);
    const phase = this.phase;

    // Move direction in the model frame (+Z fwd, +X left).
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const vf = p.vel.x * fx + p.vel.z * fz;
    const vr = p.vel.x * -fz + p.vel.z * fx;
    const sr = Math.hypot(vf, vr);
    const dX = sr > 0.05 ? -vr / sr : 0;
    const dZ = sr > 0.05 ? vf / sr : 1;

    // ---- gait parameters from the blend space, shaped by state
    const lk = this.latK * mw;
    const f = clamp(gait(DUTY, s) + 0.06 * br + 0.12 * pv - 0.1 * lk, 0.22, 0.66);
    const S = f * strideLen;
    // Runners land close under the hips and push off far behind; walkers are symmetric.
    const land = 0.5 - 0.14 * runK * (1 - lk) * (1 - this.backK);
    const lift = gait(LIFT, s) * (1 - 0.5 * crouch) * (1 - 0.25 * td) * (1 - 0.5 * (br + pv)) * (1 + 0.15 * sg);
    // Wider base for stances, pivots and side-steps (so the feet never cross).
    const lateral = 0.11 + 0.07 * st + 0.08 * dr + 0.06 * pv + 0.07 * lk;

    // Pelvis height: slight knee bend at rest, lower when running / crouched / braking, bob.
    const bob = gait(BOB, s) * mw * (1 - 0.6 * (br + pv)) * (0.5 + 0.5 * Math.cos(2 * TAU * (phase - f / 2)));
    const surgeStart = p.surgeT > 0 ? sstep(0, 0.12, p.surgeDur - p.surgeT) * (1 - sstep(0.12, 0.32, p.surgeDur - p.surgeT)) : 0;
    let hOff = gait(DROP, s) * mw - bob;
    hOff -= 0.13 * st + 0.11 * dr + 0.11 * pv + 0.075 * pl + 0.06 * br + 0.12 * this.landW;
    hOff -= 0.02 * td * runK + 0.05 * surgeStart * sg + 0.03 * this.chargeW;

    // Lean: base posture for the gait, then the real acceleration (forward when driving,
    // back when braking), sideways into turns. Bracing against a pivot leans away from the
    // motion; a flinch staggers in the shove direction.
    const accLean = clamp(this.accF * 0.026, -0.22, 0.34);
    let pitch =
      (gait(LEAN, s) + 0.05 * td * runK + 0.07 * sg + 0.06 * this.pushW) * (1 - crouch * 0.4) * (1 - 0.7 * pv) +
      accLean * (1 - 0.6 * pv) +
      crouch * 0.12 -
      0.05 * br;
    // A pivot's braking is sideways in the body frame: its brace lean replaces the turn lean.
    let roll = clamp(this.accR * 0.009, -0.3, 0.3) * sstep(1.0, 4.0, s) * (1 - pv);
    pitch -= dZ * 0.2 * pv;
    roll += dX * 0.2 * pv;
    // Cut: drop into the turn over the planted foot.
    roll += -p.cutSide * 0.1 * pl;
    // Flinch, in the model frame.
    let flX = 0;
    let flZ = 0;
    if (this.flinchW > 0.01) {
      flX = (p.flinchX * fz - p.flinchZ * fx) * this.flinchW;
      flZ = (p.flinchX * fx + p.flinchZ * fz) * this.flinchW;
      roll -= flX * 0.24;
      pitch += flZ * 0.16;
    }
    pitch = clamp(pitch, -0.3, 0.42);
    roll = clamp(roll, -0.36, 0.36);
    out[R_PITCH] = pitch * 0.55;
    out[R_ROLL] = roll;
    out[R_HEIGHT] = hOff;
    out[R_SIDE] = -flX * 0.05;
    out[R_FWD] = flZ * 0.04;

    const pelvisPitch = pitch * 0.55;
    const rollC = Math.cos(roll);
    const rollS = Math.sin(roll);
    const hipY = RIG.pelvisHeight + hOff - RIG.hipDrop;
    const ankleH = RIG.ankle;
    // Ball-carry touches: the foot on the ball's side reaches toward it late in its swing.
    let ballSide = 0;
    let ballMX = 0;
    if (ctx.hasBall && !ctx.holding && dr < 0.5 && mw > 0.3) {
      const bdx = ctx.ballX - p.pos.x;
      const bdz = ctx.ballZ - p.pos.z;
      ballMX = bdx * fz - bdz * fx;
      ballSide = ballMX >= 0 ? 1 : -1;
    }
    for (let leg = 0; leg < 2; leg++) {
      const side = leg === 0 ? 1 : -1;
      const psi = (phase + leg * 0.5) % 1;
      let u: number;
      let h: number;
      let toe = 0;
      let reachIn = 0;
      if (psi < f) {
        const k = psi / f;
        u = S * (land - k);
        h = 0;
        toe = -0.38 * sstep(0.65, 1, k) * runK; // push-off
        toe += 0.14 * (1 - sstep(0, 0.2, k)) * runK; // heel strike
      } else {
        const q = (psi - f) / (1 - f);
        u = S * (land - 1 + q * q * (3 - 2 * q));
        h = lift * Math.pow(Math.sin(Math.PI * Math.pow(q, 0.75)), 1.2);
        toe = 0.22 * Math.sin(Math.PI * q);
        if (side === ballSide) reachIn = sstep(0.45, 0.85, q) * (1 - sstep(0.9, 1, q));
      }
      // Idle stance: feet slightly staggered.
      const restZ = side * 0.02 + (st > 0 ? -side * 0.06 * st : 0) + (dr > 0 ? -side * 0.05 * dr : 0);
      let footX = side * lateral + dX * u * mw;
      // Braking steps land ahead of the hips.
      let footZ = dZ * u * mw + restZ * (1 - mw) + 0.12 * br * dZ;
      let footY = ankleH + h * mw;
      if (reachIn > 0) {
        // Inside-of-the-foot touch toward the ball line.
        footX += (clamp(ballMX, -0.25, 0.25) - footX) * 0.35 * reachIn;
        footZ += 0.06 * reachIn;
      }
      // Planted foot of a sharp cut.
      if (leg === this.pinLeg && this.pinW > 0) {
        const wgt = this.pinW;
        footX += (this.pinMX - footX) * wgt;
        footZ += (this.pinMZ - footZ) * wgt;
        footY += (ankleH - footY) * wgt;
        toe *= 1 - wgt;
      }
      const hipX = side * RIG.hipHalfWidth;
      // Foot targets are where the feet go on the ground; the root roll tilts the body about
      // the feet, so express them in the rolled frame (the legs lean, the feet stay planted).
      const bx = footX * rollC + footY * rollS;
      const by = footY * rollC - footX * rollS;
      solveLeg(side, hipX, hipY, 0, bx, by, footZ, this.ik);
      const thigh = leg === 0 ? J.thighL : J.thighR;
      const shin = leg === 0 ? J.shinL : J.shinR;
      const foot = leg === 0 ? J.footL : J.footR;
      out[thigh * 3] = this.ik.flex + pelvisPitch;
      // The root roll pivots the whole body about the feet, so the legs lean with it.
      out[thigh * 3 + 1] = this.ik.abd;
      // No hip twist here: with a bent knee it swings the foot off the IK target.
      out[thigh * 3 + 2] = 0.03;
      out[shin * 3] = this.ik.knee;
      out[foot * 3] = -(this.ik.flex - this.ik.knee) + toe * mw;
    }

    // Torso: pelvis twists with the legs, chest counter-rotates; the shoulders lead turns.
    const swing = Math.cos(TAU * phase);
    const twist = (0.06 + 0.07 * runK + 0.03 * sg) * mw * (1 - 0.6 * (br + pv));
    const lead = clamp(this.turnW * 0.035, -0.22, 0.22) + p.cutSide * 0.2 * pl;
    out[J.pelvis * 3 + 1] = -twist * swing - lead * 0.3;
    out[J.spine * 3] = pitch * 0.3 + (ctx.hasBall ? 0.05 : 0) + 0.12 * td * (1 - mw * 0.5) + 0.06 * dr;
    out[J.spine * 3 + 1] = twist * swing * 0.8 + lead * 0.6;
    out[J.spine * 3 + 2] = -roll * 0.15;
    const breathe = (1 - mw * 0.7) * (0.015 + 0.03 * td) * Math.sin(ctx.time * (1.7 + 1.6 * td) + this.phase);
    out[J.chest * 3] = pitch * 0.15 + breathe;
    out[J.chest * 3 + 1] = twist * swing * 0.9 + lead * 0.5;
    // Head steady: counter the body lean so the eyes stay level.
    out[J.neck * 3] = -pitch * 0.62 - crouch * 0.12 + 0.08 * td;
    out[J.neck * 3 + 2] = roll * 0.45;

    // Arms: opposite to the legs, pumping harder with speed (sprinters drive with ~90-degree
    // elbows), wider for balance when crouched, bracing, planting or tired.
    const A = gait(ARM, s) * mw * (1 - crouch * 0.7) * (1 - 0.25 * td) * (1 + 0.15 * sg) * (1 - 0.6 * (br + pv));
    const elbow = gait(ELBOW, s) * mw + (1 - mw) * 0.3 + crouch * 0.35;
    const abd = 0.12 + 0.05 * runK + crouch * 0.3 + 0.12 * dr + 0.35 * pv + (ctx.hasBall ? 0.06 : 0);
    const brace = 0.35 * br + 0.25 * pv;
    out[J.upperArmL * 3] = -A * swing + crouch * 0.3 + gk * 0.2 + brace;
    out[J.upperArmL * 3 + 1] = abd + gk * 0.42 + (p.cutSide < 0 ? 0.5 * pl : 0.1 * pl);
    out[J.foreArmL * 3] = elbow + 0.25 * Math.max(0, -swing) * runK;
    out[J.upperArmR * 3] = A * swing + crouch * 0.3 + gk * 0.2 + brace;
    out[J.upperArmR * 3 + 1] = abd + gk * 0.42 + (p.cutSide > 0 ? 0.5 * pl : 0.1 * pl);
    out[J.foreArmR * 3] = elbow + 0.25 * Math.max(0, swing) * runK;
    if (this.flinchW > 0.01) {
      // Arms come up and out to catch the balance.
      out[J.upperArmL * 3 + 1] = out[J.upperArmL * 3 + 1]! + 0.45 * this.flinchW;
      out[J.upperArmR * 3 + 1] = out[J.upperArmR * 3 + 1]! + 0.45 * this.flinchW;
    }

    // Posture layers.
    if (this.holdW > 0) {
      const h = this.holdW;
      out[J.upperArmL * 3] += (0.95 - out[J.upperArmL * 3]!) * h;
      out[J.upperArmR * 3] += (0.95 - out[J.upperArmR * 3]!) * h;
      out[J.upperArmL * 3 + 1] += (0.12 - out[J.upperArmL * 3 + 1]!) * h;
      out[J.upperArmR * 3 + 1] += (0.12 - out[J.upperArmR * 3 + 1]!) * h;
      out[J.foreArmL * 3] += (1.35 - out[J.foreArmL * 3]!) * h;
      out[J.foreArmR * 3] += (1.35 - out[J.foreArmR * 3]!) * h;
    }
    if (this.chargeW > 0) {
      const c = this.chargeW;
      const kind = p.chargeKind;
      const big = kind === 'pass' ? 0.5 : 1;
      out[J.upperArmL * 3 + 1] += (0.35 + 0.45 * c) * big;
      out[J.upperArmL * 3] += 0.25 * c * big;
      out[J.upperArmR * 3 + 1] += 0.25 * c * big;
      out[J.spine * 3 + 1] += 0.22 * c * big;
      out[J.spine * 3] -= 0.04 * c;
      // Cock the kicking leg as charge builds (keeps stepping underneath).
      const kick = 0.55 * c * big;
      out[J.thighR * 3] += (-0.3 - out[J.thighR * 3]!) * kick;
      out[J.shinR * 3] += (1.3 - out[J.shinR * 3]!) * kick;
    }
    if (this.airW > 0) {
      const a = this.airW;
      const rising = p.vel.y > 1.5 ? 1 : 0;
      for (const [th, sh] of [
        [J.thighL, J.shinL],
        [J.thighR, J.shinR],
      ] as const) {
        out[th * 3] += (0.45 - out[th * 3]!) * a;
        out[sh * 3] += (0.85 - out[sh * 3]!) * a;
      }
      out[J.footL * 3] += (-0.35 - out[J.footL * 3]!) * a;
      out[J.footR * 3] += (-0.35 - out[J.footR * 3]!) * a;
      out[J.upperArmL * 3 + 1] += (0.7 + rising * 0.6 - out[J.upperArmL * 3 + 1]!) * a;
      out[J.upperArmR * 3 + 1] += (0.7 + rising * 0.6 - out[J.upperArmR * 3 + 1]!) * a;
      out[R_HEIGHT] = out[R_HEIGHT]! * (1 - a);
    }
    // Idle weight shift from foot to foot (none while moving).
    out[R_SIDE] = out[R_SIDE]! + 0.012 * Math.sin(ctx.time * 0.9 + this.phase * 5) * (1 - mw);
  }

  // -------------------------------------------------------------------------------------

  /** Writes the action pose; returns its blend weight (0 = pure locomotion). */
  private actionPose(p: PlayerState, ctx: AnimContext, out: Pose): number {
    const a = p.action;
    if (a === 'none' || a === 'celebrate') return 0;
    const t = Math.min(p.actionT + ctx.tOffset, p.actionDur);
    const dur = Math.max(0.05, p.actionDur);
    const phased = (c: number): number => (t < c ? t / Math.max(1e-3, c) : 1 + (t - c) / Math.max(1e-3, dur - c));
    const norm = t / dur;
    let clip: Clip | null = null;
    let tt = norm;
    let mirror = false;
    let wIn = 0.05;
    const power = p.actionPower;
    switch (a) {
      case 'shoot':
        tt = phased(p.contactT);
        sampleClip(CLIPS.shootSoft, tt, this.tmpA);
        sampleClip(CLIPS.shootPower, tt, this.tmpB);
        blendPose(out, this.tmpA, this.tmpB, clamp(power, 0, 1));
        break;
      case 'pass':
        clip = CLIPS.pass;
        tt = phased(p.contactT);
        break;
      case 'lob':
        clip = CLIPS.lob;
        tt = phased(p.contactT);
        break;
      case 'push':
        clip = CLIPS.push;
        tt = phased(p.contactT);
        break;
      case 'flick':
        clip = CLIPS.flick;
        tt = phased(p.contactT);
        break;
      case 'rainbow':
        clip = CLIPS.rainbow;
        tt = phased(p.contactT);
        break;
      case 'gkThrow':
        clip = CLIPS.gkThrow;
        tt = phased(p.contactT);
        break;
      case 'gkPunt':
        clip = CLIPS.gkPunt;
        tt = phased(p.contactT);
        break;
      case 'strike': {
        tt = phased(p.contactT);
        mirror = p.actionSide < 0;
        switch (p.strikeType) {
          case 'volley':
            clip = CLIPS.volley;
            break;
          case 'sideVolley':
            clip = CLIPS.sideVolley;
            break;
          case 'jumpKick':
            clip = CLIPS.jumpKick;
            break;
          case 'header':
            clip = CLIPS.header;
            mirror = false;
            break;
          case 'divingHeader':
            clip = CLIPS.divingHeader;
            mirror = false;
            break;
          case 'bicycle':
            clip = CLIPS.bicycle;
            break;
          case 'whiff':
            clip = CLIPS.shootSoft;
            break;
          default:
            sampleClip(CLIPS.shootSoft, tt, this.tmpA);
            sampleClip(CLIPS.shootPower, tt, this.tmpB);
            blendPose(out, this.tmpA, this.tmpB, clamp(power, 0, 1));
        }
        break;
      }
      case 'tackle':
        clip = CLIPS.tackle;
        break;
      case 'slide':
        clip = CLIPS.slide;
        wIn = 0.04;
        break;
      case 'getup':
        clip = CLIPS.getup;
        wIn = 0;
        break;
      case 'dive':
        clip = CLIPS.divingHeader;
        tt = phased(0.12);
        break;
      case 'gkDive':
        clip =
          p.actionVariant === 4
            ? CLIPS.gkJump
            : p.actionVariant === 3
              ? CLIPS.gkSmother
              : p.actionVariant === 2
                ? CLIPS.gkDiveHigh
                : p.actionVariant === 1
                  ? CLIPS.gkDiveMid
                  : CLIPS.gkDiveLow;
        mirror = p.actionSide < 0;
        wIn = 0.03;
        break;
      case 'stumble':
        clip = CLIPS.stumble;
        break;
      case 'knockdown':
        clip = CLIPS.knockdown;
        break;
      default:
        return 0;
    }
    if (clip) sampleClip(clip, tt, out);
    if (mirror) mirrorPose(out);
    let w = wIn > 0 ? sstep(0, wIn, t) : 1;
    const endsDown = (ENDS_ON_GROUND.has(a) && !(a === 'gkDive' && p.actionVariant === 4)) || (a === 'strike' && (p.strikeType === 'bicycle' || p.strikeType === 'divingHeader' || p.strikeType === 'jumpKick'));
    if (!endsDown) w *= 1 - sstep(dur - 0.12, dur, t);
    return w;
  }

  private celebrate(p: PlayerState, dt: number, pose: Pose): void {
    this.celebT += dt;
    const v = p.actionVariant % 4;
    const c = v === 0 ? CLIPS.celebrateUp : v === 1 ? CLIPS.celebratePlane : v === 2 ? CLIPS.celebrateFist : CLIPS.celebratePoint;
    sampleClip(c, (this.celebT * 2.2) % 1, this.tmpA);
    const w = sstep(0, 0.25, this.celebT) * (1 - sstep(p.actionDur - 0.3, p.actionDur, p.actionT));
    blendMasked(pose, this.tmpA, w, MASK_UPPER, 0);
    if (v === 1) pose[R_ROLL] = pose[R_ROLL]! + Math.sin(this.celebT * 3) * 0.25 * w;
  }

  private headLook(p: PlayerState, ctx: AnimContext, x: number, z: number, yaw: number, pose: Pose, dt: number): void {
    const free = p.action === 'none' || p.action === 'celebrate' || p.action === 'tackle';
    let ty = 0;
    let tp = 0;
    if (free) {
      const dx = ctx.ballX - x;
      const dz = ctx.ballZ - z;
      const dy = ctx.ballY - (p.pos.y + 1.6);
      let rel = Math.atan2(dx, dz) - yaw;
      rel = Math.atan2(Math.sin(rel), Math.cos(rel));
      if (Math.abs(rel) < 2.3) {
        ty = clamp(rel, -1.25, 1.25);
        tp = clamp(-Math.atan2(dy, Math.hypot(dx, dz)), -0.6, 0.8);
      }
    }
    this.lookYaw = approach(this.lookYaw, ty, 7, dt);
    this.lookPitch = approach(this.lookPitch, tp, 7, dt);
    pose[J.chest * 3 + 1] = pose[J.chest * 3 + 1]! + this.lookYaw * 0.18;
    pose[J.neck * 3 + 1] = pose[J.neck * 3 + 1]! + this.lookYaw * 0.35;
    pose[J.head * 3 + 1] = pose[J.head * 3 + 1]! + this.lookYaw * 0.45;
    pose[J.neck * 3] = pose[J.neck * 3]! + this.lookPitch * 0.4;
    pose[J.head * 3] = pose[J.head * 3]! + this.lookPitch * 0.6;
  }
}
