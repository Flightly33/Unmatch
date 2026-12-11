// Third-person camera. The view ray passes ~0.75 m above the player's head, so the screen
// centre (crosshair) is the aim point and the athlete sits below it. Look input is applied
// directly (no smoothing, no input delay); only the follow point is dynamic: it trails a
// little with forward speed (the runner pulls away as they accelerate and comes back when
// they brake) and leads sideways motion so there is more space where the player is going.
// Speed widens the FOV slightly (more for a Surge). A spring arm keeps the camera clear of the
// stands: near a wall it may sit behind the see-through glass rather than collapse into the
// player (the stadium fades a goal's nets while the camera is behind that goal line).
// Optional ball-cam tracks the ball. Also provides broadcast-style shots for goal
// celebrations, kickoffs and the menu attract mode.

import * as THREE from 'three';
import { wallDistance, type ArenaDims } from '../../sim';
import { BOARD_H, STAND_GAP } from './stadium';

const PITCH_MIN = -0.6;
const PITCH_MAX = 0.62;
const RAISE = 0.75;
const PIVOT_H = 1.45;
const WALL_MARGIN = 0.4;
/**
 * Behind the glass: how far past the wall line the follow camera may go (short of the first
 * row of the stands) and how high it must be there to look over the boards.
 */
const BEHIND_GLASS_MAX = STAND_GAP - 0.55;
const BEHIND_GLASS_MIN_Y = BOARD_H + 0.55;
/** Follow-point dynamics (s and m): trail per m/s of forward speed, lead per m/s of sideways speed. */
const TRAIL_PER_SPEED = 0.042;
const LEAD_PER_SPEED = 0.055;
const LEAD_MAX = 0.42;
/** Spring stiffness of the follow offset (rad/s); critically damped. */
const FOLLOW_OMEGA = 6.5;
/** Extra FOV (degrees) at full sprint and at a full-strength Surge. */
const FOV_SPRINT = 4;
const FOV_SURGE = 4.5;

/** Shift-lock shoulder offset (m, to the right). */
const SHOULDER = 0.32;
/**
 * Keeper view: a shorter arm (behind the goal there is only ~3.7 m before the stands, and a
 * collapsing arm would jump the view around), the view line nearer the head so the whole
 * keeper stays in frame through dives, and a wider lens to see both posts' angles.
 */
const KEEPER_DIST = -0.8;
const KEEPER_RAISE = -0.05;
const KEEPER_FOV = 8;

/** Goal-celebration orbit radius (m). */
const ORBIT_R = 6.5;

export type CameraMode = 'follow' | 'orbit' | 'broadcast' | 'manual';

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

const sdf = { nx: 0, nz: 0 };

export class CameraRig {
  yaw = 0;
  pitch = -0.08;
  ballCam = false;
  mode: CameraMode = 'follow';
  distance = 4.6;
  baseFov = 72;

  private readonly pivot = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3(0, 0, 1);
  private readonly camPos = new THREE.Vector3();
  private readonly lookAt = new THREE.Vector3();
  private readonly blendFromPos = new THREE.Vector3();
  private readonly blendFromLook = new THREE.Vector3();
  private blend = 1;
  private armLen = 4.6;
  private shakeAmp = 0;
  private shakeT = 0;
  private orbitAngle = 0;
  private orbitR = ORBIT_R;
  private fovBoost = 0;
  private pivotY = PIVOT_H;
  // Follow offset from the player (world XZ) and its spring velocity.
  private offX = 0;
  private offZ = 0;
  private offVX = 0;
  private offVZ = 0;
  private lastTX = NaN;
  private lastTZ = NaN;
  /** 0..1 blend toward the keeper view and the shoulder offset. */
  private keeperW = 0;
  private shoulderW = 0;

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  /** Mouse / stick look (radians). */
  look(dYaw: number, dPitch: number): void {
    this.yaw += dYaw;
    this.pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, this.pitch + dPitch));
  }

  setMode(mode: CameraMode): void {
    if (mode === this.mode) return;
    this.blendFromPos.copy(this.camera.position);
    this.blendFromLook.copy(this.lookAt);
    this.blend = 0;
    this.mode = mode;
    if (mode === 'orbit') this.orbitAngle = this.yaw + Math.PI;
  }

  shake(amount: number): void {
    this.shakeAmp = Math.min(0.25, Math.max(this.shakeAmp, amount));
  }

  /** Face the attacking direction (used at kickoffs). */
  faceYaw(yaw: number): void {
    this.yaw = yaw;
    this.pitch = -0.08;
  }

  update(
    dt: number,
    arena: ArenaDims,
    target: Vec3Like,
    ball: Vec3Like,
    opts: {
      hasBall: boolean;
      /** 0..1: how far into the sprint range the player is. */
      sprint: number;
      /** 0..1 Surge strength right now. */
      surge: number;
      shakeEnabled: boolean;
      /** The followed player's velocity (m/s), for trail and lead. */
      vel?: { x: number; z: number };
      orbitTarget?: Vec3Like;
      /** Playing in goal: a higher, wider view to read shots. */
      keeper?: boolean;
      /** Shift lock: sit slightly over the right shoulder. */
      shoulder?: boolean;
    },
  ): void {
    const cam = this.camera;
    const kTarget = opts.keeper ? 1 : 0;
    this.keeperW += (kTarget - this.keeperW) * Math.min(1, dt * 2.5);
    const sTarget = opts.shoulder ? 1 : 0;
    this.shoulderW += (sTarget - this.shoulderW) * Math.min(1, dt * 4);
    if (this.mode === 'follow') this.updateFollow(dt, arena, target, ball, opts.hasBall, opts.vel);
    else if (this.mode === 'orbit') this.updateOrbit(dt, arena, opts.orbitTarget ?? target);
    else if (this.mode === 'broadcast') this.updateBroadcast(dt, arena, ball);

    // Blend from the previous shot after a mode change.
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + dt / 0.7);
      const t = this.blend * this.blend * (3 - 2 * this.blend);
      this.camPos.lerpVectors(this.blendFromPos, this.camPos, t);
      this.lookAt.lerpVectors(this.blendFromLook, this.lookAt, t);
    }
    cam.position.copy(this.camPos);
    if (opts.shakeEnabled && this.shakeAmp > 0.001) {
      this.shakeT += dt * 38;
      const a = this.shakeAmp;
      cam.position.x += (Math.sin(this.shakeT * 1.3) + Math.sin(this.shakeT * 2.9)) * 0.5 * a;
      cam.position.y += (Math.sin(this.shakeT * 1.7 + 1) + Math.sin(this.shakeT * 3.1)) * 0.5 * a;
    }
    this.shakeAmp *= Math.exp(-dt * 7);
    cam.lookAt(this.lookAt);
    // Subtle FOV widening with speed sells it; a Surge kicks in fast and eases out.
    const wantFov = this.mode === 'follow' ? FOV_SPRINT * opts.sprint + FOV_SURGE * opts.surge + KEEPER_FOV * this.keeperW : 0;
    this.fovBoost += (wantFov - this.fovBoost) * Math.min(1, dt * (wantFov > this.fovBoost ? 6 : 2.5));
    const fov = this.baseFov + this.fovBoost;
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }

  private updateFollow(dt: number, arena: ArenaDims, t: Vec3Like, ball: Vec3Like, hasBall: boolean, vel?: { x: number; z: number }): void {
    if (this.ballCam && !hasBall) {
      const dx = ball.x - t.x;
      const dz = ball.z - t.z;
      const d = Math.hypot(dx, dz);
      if (d > 1.2) {
        const want = Math.atan2(dx, dz);
        let diff = want - this.yaw;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        this.yaw += diff * Math.min(1, dt * 5);
        const wantPitch = Math.atan2(ball.y - (t.y + PIVOT_H + RAISE), d) * 0.7 - 0.04;
        this.pitch += (Math.min(0.45, Math.max(-0.35, wantPitch)) - this.pitch) * Math.min(1, dt * 3);
      }
    }
    // Smooth vertical follow so jumps don't bounce the view.
    this.pivotY += (t.y * 0.6 + PIVOT_H - this.pivotY) * Math.min(1, dt * 10);
    this.followOffset(dt, t, vel);
    // Shift lock: over the right shoulder, so the ball and the crosshair stay clear of the body.
    const sh = SHOULDER * this.shoulderW * (1 - 0.6 * this.keeperW);
    let px = t.x + this.offX - Math.cos(this.yaw) * sh;
    let pz = t.z + this.offZ + Math.sin(this.yaw) * sh;
    // Keep the follow point inside the arena.
    const wd = wallDistance(arena, px, pz, sdf);
    if (wd < WALL_MARGIN) {
      px -= sdf.nx * (WALL_MARGIN - wd);
      pz -= sdf.nz * (WALL_MARGIN - wd);
    }
    this.pivot.set(px, this.pivotY, pz);
    const cp = Math.cos(this.pitch);
    this.fwd.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);

    // Spring arm: longest distance <= desired that keeps the camera above the ground and out of
    // the stands. Inside the arena anywhere; behind the glass if above the boards and short of
    // the stands; or high above the glass. Against a wall the camera backs out through the
    // glass instead of ending up inside the player's head.
    const want = this.distance + KEEPER_DIST * this.keeperW;
    let lo = 0.6;
    let hi = want;
    const ox = this.pivot.x;
    const oy = this.pivot.y + RAISE + KEEPER_RAISE * this.keeperW;
    const oz = this.pivot.z;
    const ok = (d: number): boolean => {
      const x = ox - this.fwd.x * d;
      const y = oy - this.fwd.y * d;
      const z = oz - this.fwd.z * d;
      if (y < 0.3) return false;
      if (y > arena.wallH + 1.2) return true;
      const wd = wallDistance(arena, x, z, sdf);
      return wd > WALL_MARGIN || (wd > -BEHIND_GLASS_MAX && y > BEHIND_GLASS_MIN_Y);
    };
    if (!ok(want)) {
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        if (ok(mid)) lo = mid;
        else hi = mid;
      }
      hi = lo;
    }
    const target = hi;
    // Pull in fast, ease back out slowly.
    this.armLen += (target - this.armLen) * Math.min(1, dt * (target < this.armLen ? 20 : 4));
    this.camPos.set(ox - this.fwd.x * this.armLen, oy - this.fwd.y * this.armLen, oz - this.fwd.z * this.armLen);
    this.lookAt.copy(this.camPos).addScaledVector(this.fwd, 10);
  }

  /**
   * Critically damped spring of the follow point toward: behind the player by an amount that
   * grows with forward speed, and ahead of sideways motion. Look input never goes through it.
   */
  private followOffset(dt: number, t: Vec3Like, vel?: { x: number; z: number }): void {
    // A teleport (kickoff reset, respawn) snaps instead of swinging across the pitch.
    if (Number.isNaN(this.lastTX) || Math.hypot(t.x - this.lastTX, t.z - this.lastTZ) > 3) {
      this.offX = this.offZ = this.offVX = this.offVZ = 0;
    }
    this.lastTX = t.x;
    this.lastTZ = t.z;
    let wantX = 0;
    let wantZ = 0;
    if (vel) {
      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      // Camera right on the ground (+X is screen-left when looking along +Z).
      const rx = -fz;
      const rz = fx;
      const vf = vel.x * fx + vel.z * fz;
      const vr = vel.x * rx + vel.z * rz;
      const trail = -TRAIL_PER_SPEED * Math.max(0, vf);
      const lead = Math.max(-LEAD_MAX, Math.min(LEAD_MAX, LEAD_PER_SPEED * vr));
      wantX = fx * trail + rx * lead;
      wantZ = fz * trail + rz * lead;
    }
    const w = FOLLOW_OMEGA;
    const h = Math.min(dt, 1 / 30);
    this.offVX += (w * w * (wantX - this.offX) - 2 * w * this.offVX) * h;
    this.offVZ += (w * w * (wantZ - this.offZ) - 2 * w * this.offVZ) * h;
    this.offX += this.offVX * h;
    this.offZ += this.offVZ * h;
  }

  private updateOrbit(dt: number, arena: ArenaDims, t: Vec3Like): void {
    this.orbitAngle += dt * 0.35;
    const sx = Math.sin(this.orbitAngle);
    const sz = Math.cos(this.orbitAngle);
    // Scorers are often near a goal: where the circle would run into the stands, tighten it
    // to stay behind the glass at most (follows the limit inward, eases back out).
    const outside = (r: number): boolean => wallDistance(arena, t.x + sx * r, t.z + sz * r, sdf) < -BEHIND_GLASS_MAX;
    let want = ORBIT_R;
    if (outside(want)) {
      let lo = 0;
      let hi = want;
      for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) / 2;
        if (outside(mid)) hi = mid;
        else lo = mid;
      }
      want = Math.max(2.5, lo);
    }
    if (this.blend === 0 || want < this.orbitR) this.orbitR = want;
    else this.orbitR += (want - this.orbitR) * Math.min(1, dt * 3);
    this.camPos.set(t.x + sx * this.orbitR, t.y + 2.4, t.z + sz * this.orbitR);
    this.lookAt.set(t.x, t.y + 1.1, t.z);
  }

  /** Elevated sideline camera following the ball (menu attract mode). */
  private updateBroadcast(dt: number, arena: ArenaDims, ball: Vec3Like): void {
    const k = Math.min(1, dt * 1.5);
    const tx = ball.x * 0.35;
    const tz = Math.max(-arena.halfL + 6, Math.min(arena.halfL - 6, ball.z));
    this.lookAt.x += (tx - this.lookAt.x) * k;
    this.lookAt.y += (1 - this.lookAt.y) * k;
    this.lookAt.z += (tz - this.lookAt.z) * k;
    // Just behind the glass, above the front rows and below the canopy.
    this.camPos.set(arena.halfW + 2.6, 8.2, this.lookAt.z * 0.8);
  }

  /** Aim ray for the sim: starts near the player (inside the arena) along the view direction. */
  aimRay(origin: THREE.Vector3, dir: THREE.Vector3): void {
    dir.copy(this.fwd);
    const along = Math.max(
      0,
      (this.pivot.x - this.camPos.x) * this.fwd.x + (this.pivot.y + RAISE + KEEPER_RAISE * this.keeperW - this.camPos.y) * this.fwd.y + (this.pivot.z - this.camPos.z) * this.fwd.z,
    );
    origin.copy(this.camPos).addScaledVector(this.fwd, along);
  }

  /** Debug/photo mode: place the camera explicitly. */
  setManual(pos: Vec3Like, look: Vec3Like): void {
    this.camPos.set(pos.x, pos.y, pos.z);
    this.lookAt.set(look.x, look.y, look.z);
    this.blend = 1;
  }

  get forwardYaw(): number {
    return this.yaw;
  }
}
