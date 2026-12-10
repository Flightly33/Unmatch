// Third-person camera. The view ray passes ~0.75 m above the player's head, so the screen
// centre (crosshair) is the aim point and the athlete sits below it. A spring arm keeps the
// camera inside the arena; optional ball-cam tracks the ball. Also provides broadcast-style
// shots for goal celebrations, kickoffs and the menu attract mode.

import * as THREE from 'three';
import { wallDistance, type ArenaDims } from '../../sim';

const PITCH_MIN = -0.6;
const PITCH_MAX = 0.62;
const RAISE = 0.75;
const PIVOT_H = 1.45;
const WALL_MARGIN = 0.4;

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
  private fovBoost = 0;
  private pivotY = PIVOT_H;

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
    opts: { hasBall: boolean; sprinting: boolean; shakeEnabled: boolean; orbitTarget?: Vec3Like },
  ): void {
    const cam = this.camera;
    if (this.mode === 'follow') this.updateFollow(dt, arena, target, ball, opts.hasBall);
    else if (this.mode === 'orbit') this.updateOrbit(dt, opts.orbitTarget ?? target);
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
    // Subtle FOV kick when sprinting sells speed.
    this.fovBoost += ((opts.sprinting && this.mode === 'follow' ? 5 : 0) - this.fovBoost) * Math.min(1, dt * 3);
    const fov = this.baseFov + this.fovBoost;
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }

  private updateFollow(dt: number, arena: ArenaDims, t: Vec3Like, ball: Vec3Like, hasBall: boolean): void {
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
    this.pivot.set(t.x, this.pivotY, t.z);
    const cp = Math.cos(this.pitch);
    this.fwd.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);

    // Spring arm: longest distance <= desired that keeps the camera inside walls & above ground.
    const want = this.distance;
    let lo = 0.6;
    let hi = want;
    const ox = this.pivot.x;
    const oy = this.pivot.y + RAISE;
    const oz = this.pivot.z;
    const ok = (d: number): boolean => {
      const x = ox - this.fwd.x * d;
      const y = oy - this.fwd.y * d;
      const z = oz - this.fwd.z * d;
      if (y < 0.3) return false;
      return wallDistance(arena, x, z, sdf) > WALL_MARGIN || y > arena.wallH + 1.2;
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

  private updateOrbit(dt: number, t: Vec3Like): void {
    this.orbitAngle += dt * 0.35;
    const r = 6.5;
    this.camPos.set(t.x + Math.sin(this.orbitAngle) * r, t.y + 2.4, t.z + Math.cos(this.orbitAngle) * r);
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
      (this.pivot.x - this.camPos.x) * this.fwd.x + (this.pivot.y + RAISE - this.camPos.y) * this.fwd.y + (this.pivot.z - this.camPos.z) * this.fwd.z,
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
