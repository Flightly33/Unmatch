// Procedural animation: a distance-driven, IK-solved gait (feet never slide during stance
// because stride length is derived from the distance actually travelled), posture layers
// (defensive stance, keeper ready, ball holding, charging, airborne, landing), keyframed
// action clips synced to sim contact times, crossfades between states, and head look-at.

import type { ActionKind, PlayerState } from '../../sim';
import { CLIPS, sampleClip, type Clip } from './clips';
import {
  blendMasked,
  blendPose,
  copyPose,
  J,
  MASK_UPPER,
  mirrorPose,
  newPose,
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
  private speed = 0;
  private moveW = 0;
  private fwdV = 0;
  private accF = 0;
  private accR = 0;
  private stanceW = 0;
  private gkW = 0;
  private holdW = 0;
  private airW = 0;
  private chargeW = 0;
  private land = 0;
  private wasGround = true;
  private prevVY = 0;
  private lookYaw = 0;
  private lookPitch = 0;
  private curKey = '';
  private fadeT = 1;
  private fadeDur = 0.12;
  private celebT = 0;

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
    const aF = ((vx - this.lastVX) * fx + (vz - this.lastVZ) * fz) / dt;
    const aR = ((vx - this.lastVX) * rx + (vz - this.lastVZ) * rz) / dt;
    this.lastVX = vx;
    this.lastVZ = vz;
    this.accF = approach(this.accF, clamp(aF, -40, 40), 6, dt);
    this.accR = approach(this.accR, clamp(aR, -40, 40), 6, dt);
    this.fwdV = approach(this.fwdV, vx * fx + vz * fz, 8, dt);

    const grounded = p.onGround;
    if (grounded && !this.wasGround && this.prevVY < -2.5) this.land = 0.22;
    this.wasGround = grounded;
    this.prevVY = p.vel.y;
    this.land = Math.max(0, this.land - dt);

    const idle = p.action === 'none' || p.action === 'celebrate' || p.action === 'dash';
    this.stanceW = approach(this.stanceW, p.stance ? 1 : 0, 10, dt);
    const ballDist = Math.hypot(ctx.ballX - x, ctx.ballZ - z);
    const gkReady = p.isGK && !ctx.holding && ballDist < 26;
    this.gkW = approach(this.gkW, gkReady ? 1 : 0, 6, dt);
    this.holdW = approach(this.holdW, ctx.holding && p.action === 'none' ? 1 : 0, 12, dt);
    this.airW = approach(this.airW, !grounded && idle && p.pos.y > 0.12 ? 1 : 0, 12, dt);
    const charging = p.chargeKind !== 'none';
    this.chargeW = approach(this.chargeW, charging ? Math.max(0.35, p.charge) : 0, charging ? 10 : 14, dt);

    // ---- gait phase: advance by distance travelled so stance feet stay planted
    const s = this.speed;
    const cadence = (1.0 + 0.1 * s) * (1 + 0.35 * this.stanceW);
    const strideLen = Math.max(0.6, s / cadence);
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
    if (p.action === 'dash') {
      const k = Math.sin(Math.min(1, p.actionT / Math.max(0.05, p.actionDur)) * Math.PI);
      pose[R_PITCH] = pose[R_PITCH]! + 0.22 * k;
      pose[J.spine * 3] = pose[J.spine * 3]! + 0.15 * k;
    }

    // Crossfade from whatever was showing when the state changed.
    if (this.fadeT < this.fadeDur) {
      this.fadeT += dt;
      const t = sstep(0, 1, this.fadeT / this.fadeDur);
      blendPose(pose, this.fadeFrom, pose, t);
    }

    this.headLook(p, ctx, x, z, yaw, pose, dt);
    return pose;
  }

  private actionKey(p: PlayerState): string {
    if (p.action === 'none' || p.action === 'celebrate' || p.action === 'dash') return 'none';
    if (p.action === 'strike') return 'strike:' + p.strikeType;
    if (p.action === 'gkDive') return 'gkDive:' + p.actionVariant + ':' + p.actionSide;
    return p.action;
  }

  // -------------------------------------------------------------------------------------

  private locomotion(p: PlayerState, ctx: AnimContext, s: number, strideLen: number, yaw: number, out: Pose): void {
    out.fill(0);
    const mw = this.moveW;
    const st = this.stanceW;
    const gk = this.gkW;
    const crouch = Math.max(st, gk * 0.8);
    const runK = sstep(2.2, 7.5, s);
    const sprintK = sstep(6.8, 8.4, s);
    const phase = this.phase;

    // Move direction in the model frame (+Z fwd, +X left).
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const vf = p.vel.x * fx + p.vel.z * fz;
    const vr = p.vel.x * -fz + p.vel.z * fx;
    const sr = Math.hypot(vf, vr);
    const dX = sr > 0.05 ? -vr / sr : 0;
    const dZ = sr > 0.05 ? vf / sr : 1;

    const f = clamp(0.62 - 0.38 * sstep(1.0, 5.5, s), 0.22, 0.65);
    const S = f * strideLen;
    const lift = (0.06 + 0.3 * sstep(2, 8, s)) * (1 - 0.5 * crouch);
    const lateral = 0.11 + 0.07 * crouch;

    // Pelvis height: slight knee bend at rest, lower when running / crouched, bob per step.
    const bobAmp = (0.018 + 0.03 * runK) * mw;
    const bob = bobAmp * (0.5 + 0.5 * Math.cos(2 * TAU * (phase - f / 2)));
    let hOff = 0.012 - 0.045 * runK * mw - 0.13 * crouch - bob - 0.1 * (this.land / 0.22) * (this.land > 0 ? 1 : 0);
    hOff -= this.chargeW * 0.03;
    // Lean from speed and acceleration (into turns, back when braking).
    const pitch =
      clamp(0.02 + 0.018 * this.fwdV + 0.04 * sprintK, -0.12, 0.2) * (1 - crouch * 0.4) +
      clamp(this.accF * 0.012, -0.22, 0.22) +
      crouch * 0.12;
    const roll = clamp(this.accR * 0.018, -0.3, 0.3) * sstep(1.5, 5, s);
    out[R_PITCH] = pitch * 0.55;
    out[R_ROLL] = roll;
    out[R_HEIGHT] = hOff;

    const pelvisPitch = pitch * 0.55;
    const hipY = RIG.pelvisHeight + hOff - RIG.hipDrop;
    const ankleH = RIG.ankle;
    for (let leg = 0; leg < 2; leg++) {
      const side = leg === 0 ? 1 : -1;
      const psi = (phase + leg * 0.5) % 1;
      let u: number;
      let h: number;
      let toe = 0;
      if (psi < f) {
        const k = psi / f;
        u = S * (0.5 - k);
        h = 0;
        toe = -0.35 * sstep(0.7, 1, k) * runK; // push-off
        toe += 0.12 * (1 - sstep(0, 0.2, k)); // heel strike
      } else {
        const q = (psi - f) / (1 - f);
        u = S * (-0.5 + q * q * (3 - 2 * q));
        h = lift * Math.pow(Math.sin(Math.PI * Math.pow(q, 0.75)), 1.2);
        toe = 0.2 * Math.sin(Math.PI * q);
      }
      // Idle stance: feet slightly staggered.
      const restZ = side * 0.02 + (st > 0 ? -side * 0.06 * st : 0);
      const footX = side * lateral + dX * u * mw;
      const footZ = dZ * u * mw + restZ * (1 - mw);
      const footY = ankleH + h * mw;
      const hipX = side * RIG.hipHalfWidth;
      solveLeg(side, hipX, hipY, 0, footX, footY, footZ, this.ik);
      const thigh = leg === 0 ? J.thighL : J.thighR;
      const shin = leg === 0 ? J.shinL : J.shinR;
      const foot = leg === 0 ? J.footL : J.footR;
      out[thigh * 3] = this.ik.flex + pelvisPitch;
      out[thigh * 3 + 1] = this.ik.abd - roll * side * 0.8;
      out[thigh * 3 + 2] = 0.04;
      out[shin * 3] = this.ik.knee;
      out[foot * 3] = -(this.ik.flex - this.ik.knee) + toe * mw;
    }

    // Torso: pelvis twists with the legs, chest counter-rotates; breathing at rest.
    const swing = Math.cos(TAU * phase);
    const twist = (0.06 + 0.06 * runK) * mw;
    out[J.pelvis * 3 + 1] = -twist * swing;
    out[J.spine * 3] = pitch * 0.3 + (ctx.hasBall ? 0.05 : 0) + (p.exhausted ? 0.12 : 0);
    out[J.spine * 3 + 1] = twist * swing * 0.8;
    out[J.chest * 3] = pitch * 0.15 + 0.015 * Math.sin(ctx.time * 1.7 + this.phase) * (1 - mw);
    out[J.chest * 3 + 1] = twist * swing * 0.9;
    out[J.neck * 3] = -pitch * 0.5 - crouch * 0.15;

    // Arms: opposite to legs; elbows bend more with speed.
    const A = (0.12 + 0.11 * s) * mw * (1 - crouch * 0.7);
    const elbow = 0.28 + Math.min(1.3, 0.16 * s) * mw + crouch * 0.35;
    const abd = 0.12 + 0.05 * runK + crouch * 0.45 + (ctx.hasBall ? 0.06 : 0);
    out[J.upperArmL * 3] = -A * swing + crouch * 0.3 + gk * 0.2;
    out[J.upperArmL * 3 + 1] = abd + gk * 0.2;
    out[J.foreArmL * 3] = elbow + 0.15 * Math.max(0, -swing) * runK;
    out[J.upperArmR * 3] = A * swing + crouch * 0.3 + gk * 0.2;
    out[J.upperArmR * 3 + 1] = abd + gk * 0.2;
    out[J.foreArmR * 3] = elbow + 0.15 * Math.max(0, swing) * runK;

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
    // Idle weight shift.
    out[R_SIDE] = 0.012 * Math.sin(ctx.time * 0.9 + this.phase * 5) * (1 - mw);
  }

  // -------------------------------------------------------------------------------------

  /** Writes the action pose; returns its blend weight (0 = pure locomotion). */
  private actionPose(p: PlayerState, ctx: AnimContext, out: Pose): number {
    const a = p.action;
    if (a === 'none' || a === 'celebrate' || a === 'dash') return 0;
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
        clip = p.actionVariant === 2 ? CLIPS.gkDiveHigh : p.actionVariant === 1 ? CLIPS.gkDiveMid : CLIPS.gkDiveLow;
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
    const endsDown = ENDS_ON_GROUND.has(a) || (a === 'strike' && (p.strikeType === 'bicycle' || p.strikeType === 'divingHeader' || p.strikeType === 'jumpKick'));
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
    const free = p.action === 'none' || p.action === 'celebrate' || p.action === 'dash' || p.action === 'tackle';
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
