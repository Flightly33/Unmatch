// Keyframed action clips, authored for the right foot / right side (mirrored at runtime).
//
// "Phased" clips are keyed against the sim's own timing: phase 0..1 maps to [0, contactT]
// (wind-up) and 1..2 to [contactT, actionDur] (follow-through), so the foot meets the ball
// exactly on the tick the sim applies the kick, whatever the action's duration.
// Other clips use normalized time 0..1 over actionDur.

import { blendPose, newPose, poseFrom, type Pose, type PoseSpec } from './pose';

export interface Clip {
  phased: boolean;
  keys: { t: number; pose: Pose }[];
}

function clip(phased: boolean, keys: [number, PoseSpec][]): Clip {
  return { phased, keys: keys.map(([t, spec]) => ({ t, pose: poseFrom(spec) })) };
}

const ease = (t: number): number => t * t * (3 - 2 * t);

/** Sample a clip at time t (phase or normalized units). */
export function sampleClip(c: Clip, t: number, out: Pose): Pose {
  const k = c.keys;
  if (t <= k[0]!.t) return blendPose(out, k[0]!.pose, k[0]!.pose, 0);
  for (let i = 0; i < k.length - 1; i++) {
    const a = k[i]!;
    const b = k[i + 1]!;
    if (t <= b.t) return blendPose(out, a.pose, b.pose, ease((t - a.t) / Math.max(1e-6, b.t - a.t)));
  }
  return blendPose(out, k[k.length - 1]!.pose, k[k.length - 1]!.pose, 0);
}

// Shared fragments ---------------------------------------------------------------------
const ARMS_BAL = { upperArmL: [0.35, 0.95] as [number, number], foreArmL: [0.5] as [number], upperArmR: [-0.25, 0.65] as [number, number], foreArmR: [0.45] as [number] };
const SUPPORT = { thighL: [0.25] as [number], shinL: [0.45] as [number], footL: [-0.2] as [number] };
const NEUTRAL: PoseSpec = {
  thighL: [0.08], shinL: [0.16], footL: [0.08], thighR: [0.08], shinR: [0.16], footR: [0.08],
  upperArmL: [0.05, 0.12], foreArmL: [0.3], upperArmR: [0.05, 0.12], foreArmR: [0.3],
};

export const CLIPS = {
  shootSoft: clip(true, [
    [0, { ...ARMS_BAL, ...SUPPORT, thighR: [-0.45], shinR: [1.3], footR: [-0.5], spine: [-0.03, 0.2], root: { h: -0.04 } }],
    [0.6, { ...ARMS_BAL, ...SUPPORT, thighR: [-0.6], shinR: [1.6], footR: [-0.6], spine: [-0.06, 0.28], root: { h: -0.05 } }],
    [1, { upperArmL: [0.2, 0.9], foreArmL: [0.5], upperArmR: [-0.4, 0.5], foreArmR: [0.4], ...SUPPORT, thighR: [0.35], shinR: [0.35], footR: [-0.85], spine: [0.12, -0.1], chest: [0.08, -0.12], root: { h: -0.06, fwd: 0.08 } }],
    [1.4, { upperArmL: [-0.1, 0.8], foreArmL: [0.5], upperArmR: [0.25, 0.45], foreArmR: [0.4], thighL: [0.1], shinL: [0.25], thighR: [0.75], shinR: [0.3], footR: [-0.6], spine: [0.18, -0.2], root: { h: -0.03, fwd: 0.15, pitch: 0.06 } }],
    [2, { ...NEUTRAL, thighR: [0.25], shinR: [0.45], spine: [0.08], root: { fwd: 0.1 } }],
  ]),
  shootPower: clip(true, [
    [0, { ...ARMS_BAL, ...SUPPORT, thighR: [-0.6], shinR: [1.55], footR: [-0.6], spine: [-0.06, 0.3], chest: [0, 0.12], root: { h: -0.05, pitch: -0.04 } }],
    [0.6, { ...ARMS_BAL, upperArmL: [0.45, 1.25], ...SUPPORT, thighR: [-0.8], shinR: [1.8], footR: [-0.7], spine: [-0.1, 0.38], chest: [0, 0.15], root: { h: -0.06, pitch: -0.06 } }],
    [1, { upperArmL: [0.2, 1.05], foreArmL: [0.5], upperArmR: [-0.55, 0.5], foreArmR: [0.4], ...SUPPORT, thighR: [0.4], shinR: [0.3], footR: [-0.95], spine: [0.15, -0.12], chest: [0.1, -0.18], root: { h: -0.07, fwd: 0.1, pitch: 0.04 } }],
    [1.35, { upperArmL: [-0.35, 0.85], foreArmL: [0.6], upperArmR: [0.55, 0.4], foreArmR: [0.5], thighL: [0.0], shinL: [0.2], footL: [-0.5], thighR: [1.3], shinR: [0.25], footR: [-0.7], spine: [0.28, -0.35], chest: [0.12, -0.25], root: { h: 0.02, fwd: 0.28, pitch: 0.12 } }],
    [2, { ...NEUTRAL, thighR: [0.3], shinR: [0.5], spine: [0.12], root: { fwd: 0.2 } }],
  ]),
  pass: clip(true, [
    [0, { upperArmL: [0.25, 0.6], foreArmL: [0.45], upperArmR: [-0.1, 0.45], foreArmR: [0.4], ...SUPPORT, thighR: [-0.3, 0.6, 0.7], shinR: [0.75], footR: [0.1], spine: [0.08, 0.12], root: { h: -0.04 } }],
    [1, { upperArmL: [0.2, 0.6], foreArmL: [0.45], upperArmR: [-0.2, 0.45], foreArmR: [0.4], ...SUPPORT, thighR: [0.38, 0.66, 0.9], shinR: [0.3], footR: [0.15], spine: [0.12, -0.06], root: { h: -0.05 } }],
    [1.5, { ...ARMS_BAL, ...SUPPORT, thighR: [0.55, 0.35, 0.6], shinR: [0.3], footR: [0.1], spine: [0.1, -0.1], root: { h: -0.03 } }],
    [2, { ...NEUTRAL, thighR: [0.2], shinR: [0.35] }],
  ]),
  lob: clip(true, [
    [0, { ...ARMS_BAL, ...SUPPORT, thighR: [-0.5], shinR: [1.35], footR: [-0.2], spine: [-0.1, 0.2], root: { h: -0.05, pitch: -0.06 } }],
    [1, { upperArmL: [0.3, 1.0], foreArmL: [0.5], upperArmR: [-0.3, 0.6], foreArmR: [0.4], ...SUPPORT, thighR: [0.45], shinR: [0.25], footR: [0.35], spine: [-0.18, -0.05], root: { h: -0.06, pitch: -0.12 } }],
    [1.4, { upperArmL: [0.0, 0.9], foreArmL: [0.5], upperArmR: [0.2, 0.5], foreArmR: [0.4], thighL: [0.15], shinL: [0.3], thighR: [1.25], shinR: [0.2], footR: [0.2], spine: [-0.12, -0.15], root: { h: -0.02, pitch: -0.1, fwd: 0.1 } }],
    [2, { ...NEUTRAL, thighR: [0.3], shinR: [0.45] }],
  ]),
  push: clip(true, [
    [0, { upperArmL: [0.3, 0.3], foreArmL: [0.9], upperArmR: [-0.3, 0.25], foreArmR: [0.9], thighL: [0.15], shinL: [0.35], thighR: [-0.2], shinR: [0.65], spine: [0.15], root: { h: -0.04 } }],
    [1, { upperArmL: [-0.3, 0.3], foreArmL: [1.0], upperArmR: [0.4, 0.25], foreArmR: [1.0], thighL: [0.1], shinL: [0.35], thighR: [0.5], shinR: [0.3], footR: [-0.3], spine: [0.2], root: { h: -0.05, fwd: 0.05 } }],
    [2, { upperArmL: [0.4, 0.25], foreArmL: [1.2], upperArmR: [-0.4, 0.25], foreArmR: [1.2], thighL: [-0.3], shinL: [0.6], thighR: [0.6], shinR: [0.5], spine: [0.22], root: { h: -0.04, pitch: 0.08 } }],
  ]),
  flick: clip(true, [
    [0, { ...ARMS_BAL, thighL: [0.2], shinL: [0.5], thighR: [0.15], shinR: [0.55], spine: [0.08], root: { h: -0.06 } }],
    [1, { upperArmL: [0.2, 0.9], foreArmL: [0.4], upperArmR: [0.1, 0.9], foreArmR: [0.4], thighL: [0.1], shinL: [0.3], footL: [-0.4], thighR: [-0.35], shinR: [1.95], footR: [-0.8], spine: [0.05], root: { h: 0.04 } }],
    [1.5, { upperArmL: [0.2, 0.8], foreArmL: [0.4], upperArmR: [0.1, 0.8], foreArmR: [0.4], thighL: [0.35], shinL: [0.7], thighR: [0.15], shinR: [1.1], spine: [0.05], root: { h: 0.08 } }],
    [2, { ...NEUTRAL }],
  ]),
  // Rainbow flick: step past the ball, roll it up the back of the right leg with the left
  // foot, heel it over the head while leaning forward, then hop after it.
  rainbow: clip(true, [
    [0, { ...ARMS_BAL, thighL: [0.3], shinL: [0.4], thighR: [-0.1], shinR: [0.5], spine: [0.1], root: { h: -0.03 } }],
    [0.45, { upperArmL: [0.2, 1.0], foreArmL: [0.4], upperArmR: [0.1, 0.95], foreArmR: [0.4], thighL: [0.05], shinL: [0.5], footL: [-0.3], thighR: [-0.45], shinR: [1.1], footR: [-0.3], spine: [0.22], root: { h: -0.05 } }],
    [1, { upperArmL: [0.4, 1.25], foreArmL: [0.4], upperArmR: [0.3, 1.2], foreArmR: [0.4], thighL: [0.15], shinL: [0.35], footL: [-0.55], thighR: [-0.6], shinR: [2.25], footR: [-0.9], spine: [0.45], chest: [0.15], root: { h: 0.06, pitch: 0.18 } }],
    [1.5, { upperArmL: [0.2, 0.9], foreArmL: [0.4], upperArmR: [0.1, 0.9], foreArmR: [0.4], thighL: [0.4], shinL: [0.7], thighR: [0.2], shinR: [0.9], spine: [0.2], root: { h: 0.07 } }],
    [2, { ...NEUTRAL }],
  ]),
  // Signature jump kick (ball on the right): leap, lay out sideways in the air and sweep the
  // right leg through the ball while the left tucks (scissor), landing on the left side.
  jumpKick: clip(true, [
    [0, { ...ARMS_BAL, thighL: [0.5], shinL: [1.0], thighR: [0.4], shinR: [0.9], spine: [0.2], root: { h: -0.12, roll: -0.2 } }],
    [0.5, { upperArmL: [0.3, 1.4], foreArmL: [0.3], upperArmR: [0.2, 1.1], foreArmR: [0.3], thighL: [1.2], shinL: [1.3], thighR: [0.4, 0.6], shinR: [1.0], footR: [-0.4], spine: [0, 0.2, -0.2], root: { h: 0.2, roll: -0.9 } }],
    [1, { upperArmL: [0.3, 1.7], foreArmL: [0.2], upperArmR: [0.1, 1.2], foreArmR: [0.3], thighL: [0.3], shinL: [1.2], thighR: [1.4, 1.2, 0.2], shinR: [0.12], footR: [-0.6], spine: [0, -0.2, -0.3], root: { h: 0.35, roll: -1.35, yaw: -0.3 } }],
    [1.5, { upperArmL: [0.4, 1.9], foreArmL: [0.3], upperArmR: [0.3, 1.1], foreArmR: [0.4], thighL: [0.4], shinL: [0.9], thighR: [0.8, 0.9], shinR: [0.5], spine: [0.05, -0.1, -0.2], root: { h: 0.25, roll: -1.45, yaw: -0.4 } }],
    [2, { upperArmL: [0.6, 2.2], foreArmL: [0.5], upperArmR: [0.5, 1.6], foreArmR: [0.5], thighL: [0.4, 0.15], shinL: [0.8], thighR: [0.4], shinR: [0.7], spine: [0.15], root: { h: 0.06, roll: -1.48, yaw: -0.4 } }],
  ]),
  volley: clip(true, [
    [0, { upperArmL: [0.3, 1.2], foreArmL: [0.4], upperArmR: [-0.1, 1.0], foreArmR: [0.4], thighL: [0.15], shinL: [0.35], thighR: [0.15], shinR: [1.45], footR: [-0.5], spine: [-0.15, 0.15], root: { h: -0.04, pitch: -0.08 } }],
    [1, { upperArmL: [0.2, 1.25], foreArmL: [0.4], upperArmR: [-0.3, 1.0], foreArmR: [0.4], thighL: [0.1], shinL: [0.3], thighR: [1.35], shinR: [0.18], footR: [-0.65], spine: [-0.25, -0.1], root: { h: -0.03, pitch: -0.14 } }],
    [1.45, { upperArmL: [0.0, 1.0], foreArmL: [0.5], upperArmR: [0.2, 0.9], foreArmR: [0.4], thighL: [0.05], shinL: [0.25], thighR: [1.55], shinR: [0.3], footR: [-0.5], spine: [-0.12, -0.2], root: { h: -0.02, pitch: -0.06 } }],
    [2, { ...NEUTRAL, thighR: [0.4], shinR: [0.5] }],
  ]),
  sideVolley: clip(true, [
    [0, { upperArmL: [0.2, 1.3], foreArmL: [0.3], upperArmR: [0.2, 1.1], foreArmR: [0.3], thighL: [0.2], shinL: [0.45], thighR: [0.35, 0.9, 0.3], shinR: [1.4], footR: [-0.4], spine: [0, 0.35, -0.25], root: { h: -0.02, roll: -0.35 } }],
    [1, { upperArmL: [0.1, 1.5], foreArmL: [0.3], upperArmR: [0.1, 0.9], foreArmR: [0.3], thighL: [0.15], shinL: [0.35], thighR: [0.75, 1.25, 0.2], shinR: [0.25], footR: [-0.6], spine: [0, -0.15, -0.35], root: { h: 0.0, roll: -0.65, yaw: -0.35 } }],
    [1.5, { upperArmL: [0.2, 1.3], foreArmL: [0.4], upperArmR: [0.3, 0.8], foreArmR: [0.4], thighL: [0.1], shinL: [0.4], thighR: [0.4, 1.0], shinR: [0.5], footR: [-0.4], spine: [0.05, -0.35, -0.2], root: { h: -0.02, roll: -0.4, yaw: -0.8 } }],
    [2, { ...NEUTRAL, root: { yaw: -0.5 } }],
  ]),
  header: clip(true, [
    [0, { upperArmL: [0.4, 0.9], foreArmL: [0.8], upperArmR: [0.4, 0.9], foreArmR: [0.8], thighL: [0.45], shinL: [0.9], thighR: [0.35], shinR: [0.8], spine: [-0.28], neck: [-0.3], head: [-0.15] }],
    [1, { upperArmL: [-0.2, 0.7], foreArmL: [0.6], upperArmR: [-0.2, 0.7], foreArmR: [0.6], thighL: [0.3], shinL: [0.7], thighR: [0.2], shinR: [0.6], spine: [0.35], neck: [0.32], head: [0.15] }],
    [1.6, { upperArmL: [0.1, 0.5], foreArmL: [0.5], upperArmR: [0.1, 0.5], foreArmR: [0.5], thighL: [0.25], shinL: [0.5], thighR: [0.2], shinR: [0.45], spine: [0.2], neck: [0.15] }],
    [2, { ...NEUTRAL }],
  ]),
  divingHeader: clip(true, [
    [0, { upperArmL: [0.6, 0.4], foreArmL: [0.6], upperArmR: [0.6, 0.4], foreArmR: [0.6], thighL: [0.3], shinL: [0.6], thighR: [-0.2], shinR: [0.6], spine: [0.1], root: { pitch: 0.35, h: -0.05 } }],
    [1, { upperArmL: [1.2, 0.6], foreArmL: [0.3], upperArmR: [1.2, 0.6], foreArmR: [0.3], thighL: [-0.25], shinL: [0.5], thighR: [-0.15], shinR: [0.4], spine: [-0.25], neck: [-0.55], head: [-0.2], root: { pitch: 1.3, h: 0.25, fwd: -0.3 } }],
    [1.5, { upperArmL: [1.7, 0.9], foreArmL: [0.5], upperArmR: [1.7, 0.9], foreArmR: [0.5], thighL: [-0.1], shinL: [0.6], thighR: [-0.1], shinR: [0.5], spine: [-0.2], neck: [-0.6], root: { pitch: 1.5, h: 0.12, fwd: -0.45 } }],
    [2, { upperArmL: [1.4, 1.0], foreArmL: [0.9], upperArmR: [1.4, 1.0], foreArmR: [0.9], thighL: [0.0], shinL: [0.4], thighR: [0.0], shinR: [0.4], spine: [-0.15], neck: [-0.5], root: { pitch: 1.52, h: 0.1, fwd: -0.5 } }],
  ]),
  bicycle: clip(true, [
    [0, { upperArmL: [0.3, 1.0], foreArmL: [0.4], upperArmR: [0.3, 1.0], foreArmR: [0.4], thighL: [1.1], shinL: [0.6], thighR: [0.1], shinR: [0.5], spine: [-0.2], root: { pitch: -0.5, h: 0.15, fwd: 0.2 } }],
    [1, { upperArmL: [0.2, 1.4], foreArmL: [0.3], upperArmR: [0.2, 1.4], foreArmR: [0.3], thighL: [0.5], shinL: [0.8], thighR: [2.0], shinR: [0.15], footR: [-0.6], spine: [0.1], neck: [0.3], root: { pitch: -1.85, h: 1.25, fwd: 0.9 } }],
    [1.5, { upperArmL: [0.4, 1.3], foreArmL: [0.5], upperArmR: [0.4, 1.3], foreArmR: [0.5], thighL: [0.7], shinL: [0.8], thighR: [1.3], shinR: [0.4], spine: [0.15], neck: [0.3], root: { pitch: -1.6, h: 0.65, fwd: 0.85 } }],
    [2, { upperArmL: [0.3, 1.2], foreArmL: [0.5], upperArmR: [0.3, 1.2], foreArmR: [0.5], thighL: [0.5], shinL: [0.7], thighR: [0.6], shinR: [0.6], spine: [0.1], neck: [0.3], root: { pitch: -1.52, h: 0.14, fwd: 0.75 } }],
  ]),
  tackle: clip(false, [
    [0, { ...ARMS_BAL, thighL: [0.3], shinL: [0.6], thighR: [0.1], shinR: [0.5], spine: [0.2], root: { h: -0.08 } }],
    [0.18, { upperArmL: [0.2, 1.0], foreArmL: [0.4], upperArmR: [-0.4, 0.7], foreArmR: [0.4], thighL: [0.45], shinL: [1.05], footL: [-0.3], thighR: [0.95, 0.25, 0.4], shinR: [0.15], footR: [0.35], spine: [0.25, -0.15], root: { h: -0.18, fwd: 0.2, pitch: 0.1 } }],
    [0.6, { upperArmL: [0.2, 0.9], foreArmL: [0.4], upperArmR: [-0.3, 0.7], foreArmR: [0.4], thighL: [0.4], shinL: [1.0], footL: [-0.3], thighR: [0.85, 0.2, 0.3], shinR: [0.25], footR: [0.25], spine: [0.25, -0.1], root: { h: -0.16, fwd: 0.18, pitch: 0.08 } }],
    [1, { ...NEUTRAL, thighL: [0.25], shinL: [0.5], spine: [0.15], root: { h: -0.05 } }],
  ]),
  slide: clip(false, [
    [0, { ...ARMS_BAL, thighL: [0.4], shinL: [0.8], thighR: [0.3], shinR: [0.6], spine: [0.2], root: { h: -0.1, pitch: -0.2, fwd: 0.1 } }],
    [0.15, { upperArmL: [-0.7, 0.55], foreArmL: [0.3], upperArmR: [0.5, 0.9], foreArmR: [0.5], thighL: [0.3], shinL: [1.9], footL: [-0.4], thighR: [1.3], shinR: [0.08], footR: [0.35], spine: [0.3], chest: [0.15], neck: [0.35], root: { h: -0.1, pitch: -1.15, fwd: 0.78 } }],
    [0.8, { upperArmL: [-0.8, 0.5], foreArmL: [0.25], upperArmR: [0.4, 0.8], foreArmR: [0.6], thighL: [0.3], shinL: [1.9], footL: [-0.4], thighR: [1.25], shinR: [0.12], footR: [0.3], spine: [0.32], chest: [0.15], neck: [0.35], root: { h: -0.1, pitch: -1.12, fwd: 0.78 } }],
    [1, { upperArmL: [-0.6, 0.5], foreArmL: [0.3], upperArmR: [0.3, 0.6], foreArmR: [0.6], thighL: [0.5], shinL: [1.9], footL: [-0.3], thighR: [1.2], shinR: [0.3], footR: [0.2], spine: [0.45], chest: [0.2], neck: [0.3], root: { h: -0.08, pitch: -0.95, fwd: 0.7 } }],
  ]),
  getup: clip(false, [
    [0, { upperArmL: [0.4, 0.4], foreArmL: [0.4], upperArmR: [0.4, 0.4], foreArmR: [0.4], thighL: [1.4], shinL: [2.2], footL: [-0.5], thighR: [1.2], shinR: [2.0], footR: [-0.5], spine: [0.45], neck: [-0.2], root: { h: -0.42, pitch: 0.35 } }],
    [0.55, { upperArmL: [0.2, 0.3], foreArmL: [0.4], upperArmR: [0.2, 0.3], foreArmR: [0.4], thighL: [0.7], shinL: [1.1], footL: [-0.3], thighR: [0.6], shinR: [1.0], footR: [-0.3], spine: [0.3], root: { h: -0.16, pitch: 0.2 } }],
    [1, { ...NEUTRAL }],
  ]),
  gkDiveLow: clip(false, [
    [0, { upperArmL: [0.6, 0.6], foreArmL: [0.5], upperArmR: [0.6, 0.6], foreArmR: [0.5], thighL: [0.5], shinL: [1.0], thighR: [0.4], shinR: [0.8], spine: [0.25], root: { h: -0.14, roll: 0.15 } }],
    [0.28, { upperArmL: [0.4, 2.6], foreArmL: [0.15], upperArmR: [0.3, 2.85], foreArmR: [0.1], thighL: [0.15, 0.35], shinL: [0.4], thighR: [0.25, -0.05], shinR: [0.3], spine: [0.05, 0, 0.1], neck: [0, 0, -0.2], root: { h: 0.0, roll: 1.25 } }],
    [0.6, { upperArmL: [0.5, 2.5], foreArmL: [0.3], upperArmR: [0.4, 2.7], foreArmR: [0.3], thighL: [0.3, 0.2], shinL: [0.6], thighR: [0.3], shinR: [0.5], spine: [0.1], root: { h: 0.06, roll: 1.45 } }],
    [1, { upperArmL: [0.6, 2.2], foreArmL: [0.5], upperArmR: [0.5, 2.4], foreArmR: [0.5], thighL: [0.4, 0.15], shinL: [0.8], thighR: [0.4], shinR: [0.7], spine: [0.15], root: { h: 0.06, roll: 1.48 } }],
  ]),
  gkDiveMid: clip(false, [
    [0, { upperArmL: [0.6, 0.7], foreArmL: [0.5], upperArmR: [0.6, 0.7], foreArmR: [0.5], thighL: [0.45], shinL: [0.9], thighR: [0.35], shinR: [0.7], spine: [0.2], root: { h: -0.12, roll: 0.15 } }],
    [0.3, { upperArmL: [0.2, 2.75], foreArmL: [0.1], upperArmR: [0.15, 2.95], foreArmR: [0.05], thighL: [0.1, 0.4], shinL: [0.35], thighR: [0.15, -0.05], shinR: [0.25], spine: [0, 0, 0.1], neck: [0, 0, -0.25], root: { h: 0.05, roll: 1.1 } }],
    [0.65, { upperArmL: [0.4, 2.6], foreArmL: [0.3], upperArmR: [0.3, 2.8], foreArmR: [0.3], thighL: [0.3, 0.25], shinL: [0.6], thighR: [0.3], shinR: [0.5], spine: [0.1], root: { h: 0.07, roll: 1.45 } }],
    [1, { upperArmL: [0.6, 2.2], foreArmL: [0.5], upperArmR: [0.5, 2.4], foreArmR: [0.5], thighL: [0.4, 0.15], shinL: [0.8], thighR: [0.4], shinR: [0.7], spine: [0.15], root: { h: 0.06, roll: 1.48 } }],
  ]),
  gkDiveHigh: clip(false, [
    [0, { upperArmL: [0.6, 0.8], foreArmL: [0.5], upperArmR: [0.6, 0.8], foreArmR: [0.5], thighL: [0.45], shinL: [0.9], thighR: [0.35], shinR: [0.7], spine: [0.15], root: { h: -0.12, roll: 0.1 } }],
    [0.32, { upperArmL: [0.1, 2.95], foreArmL: [0.05], upperArmR: [0.05, 3.05], foreArmR: [0.05], thighL: [0.05, 0.35], shinL: [0.3], thighR: [0.2, -0.05], shinR: [0.4], spine: [-0.05, 0, 0.12], neck: [-0.1, 0, -0.2], root: { h: 0.05, roll: 0.78 } }],
    [0.7, { upperArmL: [0.3, 2.7], foreArmL: [0.3], upperArmR: [0.2, 2.9], foreArmR: [0.3], thighL: [0.3, 0.25], shinL: [0.6], thighR: [0.3], shinR: [0.5], spine: [0.1], root: { h: 0.07, roll: 1.42 } }],
    [1, { upperArmL: [0.6, 2.2], foreArmL: [0.5], upperArmR: [0.5, 2.4], foreArmR: [0.5], thighL: [0.4, 0.15], shinL: [0.8], thighR: [0.4], shinR: [0.7], spine: [0.15], root: { h: 0.06, roll: 1.48 } }],
  ]),
  // Forward smother: drop low and spread flat onto the ball, arms gathering it in.
  gkSmother: clip(false, [
    [0, { upperArmL: [1.0, 0.35], foreArmL: [0.5], upperArmR: [1.0, 0.35], foreArmR: [0.5], thighL: [0.7], shinL: [1.1], footL: [-0.2], thighR: [0.55], shinR: [0.9], spine: [0.45], neck: [-0.3], root: { h: -0.2, pitch: 0.3 } }],
    [0.3, { upperArmL: [2.6, 0.3], foreArmL: [0.15], upperArmR: [2.6, 0.3], foreArmR: [0.15], thighL: [0.2], shinL: [0.5], footL: [0.3], thighR: [0.1], shinR: [0.3], footR: [0.3], spine: [0.1], neck: [-0.6], root: { h: -0.1, pitch: 1.15, fwd: 0.35 } }],
    [0.6, { upperArmL: [2.3, 0.45], foreArmL: [0.9], upperArmR: [2.3, 0.45], foreArmR: [0.9], thighL: [0.15], shinL: [0.35], footL: [0.4], thighR: [0.25], shinR: [0.6], footR: [0.3], spine: [0.15], neck: [-0.5], root: { h: -0.42, pitch: 1.35, fwd: 0.45 } }],
    [1, { upperArmL: [2.1, 0.5], foreArmL: [1.2], upperArmR: [2.1, 0.5], foreArmR: [1.2], thighL: [0.3], shinL: [0.7], footL: [0.3], thighR: [0.45], shinR: [1.0], footR: [0.2], spine: [0.25], neck: [-0.4], root: { h: -0.45, pitch: 1.38, fwd: 0.45 } }],
  ]),
  // Set jump: load, spring up with both hands high, pull the ball into the chest, land.
  gkJump: clip(false, [
    [0, { upperArmL: [0.6, 0.45], foreArmL: [0.6], upperArmR: [0.6, 0.45], foreArmR: [0.6], thighL: [0.75], shinL: [1.25], footL: [-0.35], thighR: [0.75], shinR: [1.25], footR: [-0.35], spine: [0.35], root: { h: -0.22 } }],
    [0.3, { upperArmL: [2.9, 0.22], foreArmL: [0.15], upperArmR: [2.9, 0.22], foreArmR: [0.15], thighL: [0.1], shinL: [0.25], footL: [0.45], thighR: [0.25], shinR: [0.5], footR: [0.4], spine: [-0.12], neck: [-0.35], root: { h: 0.02 } }],
    [0.65, { upperArmL: [1.5, 0.3], foreArmL: [1.6], upperArmR: [1.5, 0.3], foreArmR: [1.6], thighL: [0.35], shinL: [0.6], footL: [0.2], thighR: [0.45], shinR: [0.8], footR: [0.2], spine: [0.15], neck: [-0.1], root: { h: -0.02 } }],
    [0.85, { upperArmL: [1.0, 0.3], foreArmL: [1.7], upperArmR: [1.0, 0.3], foreArmR: [1.7], thighL: [0.65], shinL: [1.1], footL: [-0.3], thighR: [0.6], shinR: [1.05], footR: [-0.3], spine: [0.3], root: { h: -0.2 } }],
    [1, { upperArmL: [0.7, 0.35], foreArmL: [1.2], upperArmR: [0.7, 0.35], foreArmR: [1.2], thighL: [0.35], shinL: [0.6], thighR: [0.35], shinR: [0.6], spine: [0.2], root: { h: -0.1 } }],
  ]),
  gkThrow: clip(true, [
    [0, { upperArmL: [0.9, 0.35], foreArmL: [0.4], upperArmR: [-0.9, 1.5, 0.3], foreArmR: [1.3], thighL: [0.35], shinL: [0.45], thighR: [-0.25], shinR: [0.35], spine: [-0.12, 0.45], root: { h: -0.03 } }],
    [1, { upperArmL: [0.2, 0.5], foreArmL: [0.5], upperArmR: [1.5, 0.55], foreArmR: [0.2], thighL: [0.45], shinL: [0.5], thighR: [-0.35], shinR: [0.4], spine: [0.2, -0.3], root: { h: -0.05, fwd: 0.1 } }],
    [2, { ...NEUTRAL, upperArmR: [0.6, 0.3], foreArmR: [0.4], spine: [0.1] }],
  ]),
  gkPunt: clip(true, [
    [0, { upperArmL: [0.9, 0.15], foreArmL: [0.9], upperArmR: [0.9, 0.15], foreArmR: [0.9], thighL: [0.2], shinL: [0.4], thighR: [-0.45], shinR: [1.3], footR: [-0.6], spine: [0.05], root: { h: -0.04 } }],
    [1, { upperArmL: [0.3, 1.0], foreArmL: [0.4], upperArmR: [0.2, 0.9], foreArmR: [0.4], thighL: [0.15], shinL: [0.35], thighR: [1.0], shinR: [0.2], footR: [-0.7], spine: [-0.05], root: { h: -0.05 } }],
    [1.5, { upperArmL: [0.0, 0.9], foreArmL: [0.5], upperArmR: [0.4, 0.8], foreArmR: [0.4], thighL: [0.0], shinL: [0.2], footL: [-0.5], thighR: [1.65], shinR: [0.2], footR: [-0.6], spine: [-0.12], root: { h: 0.02, pitch: -0.15 } }],
    [2, { ...NEUTRAL, thighR: [0.3], shinR: [0.4] }],
  ]),
  stumble: clip(false, [
    [0, { ...NEUTRAL }],
    [0.25, { upperArmL: [0.9, 1.1], foreArmL: [0.6], upperArmR: [-0.4, 0.9], foreArmR: [0.5], thighL: [0.5], shinL: [0.8], thighR: [-0.2], shinR: [0.6], spine: [0.45, 0, 0.2], neck: [-0.2], root: { h: -0.1, pitch: 0.22 } }],
    [0.6, { upperArmL: [0.5, 0.8], foreArmL: [0.5], upperArmR: [0.2, 0.7], foreArmR: [0.5], thighL: [0.3], shinL: [0.6], thighR: [0.2], shinR: [0.5], spine: [0.25, 0, 0.1], root: { h: -0.05, pitch: 0.1 } }],
    [1, { ...NEUTRAL }],
  ]),
  knockdown: clip(false, [
    [0, { ...NEUTRAL, spine: [-0.2] }],
    [0.22, { upperArmL: [1.1, 0.9], foreArmL: [0.5], upperArmR: [1.1, 0.9], foreArmR: [0.5], thighL: [0.5], shinL: [0.7], thighR: [0.6], shinR: [0.9], spine: [-0.2], neck: [0.3], root: { h: -0.12, pitch: -0.75, fwd: 0.2 } }],
    [0.42, { upperArmL: [0.3, 1.3], foreArmL: [0.3], upperArmR: [0.3, 1.2], foreArmR: [0.4], thighL: [0.45], shinL: [0.6], thighR: [0.3], shinR: [0.4], spine: [0.05], neck: [0.25], root: { h: 0.12, pitch: -1.5, fwd: 0.55 } }],
    [1, { upperArmL: [0.2, 1.4], foreArmL: [0.4], upperArmR: [0.3, 1.3], foreArmR: [0.4], thighL: [0.55], shinL: [0.9], thighR: [0.3], shinR: [0.4], spine: [0.08], neck: [0.3], root: { h: 0.12, pitch: -1.5, fwd: 0.55 } }],
  ]),
  // Upper-body overlays (sampled with t in 0..1, looped where needed).
  celebrateUp: clip(false, [[0, { upperArmL: [0.3, 2.75], foreArmL: [0.35], upperArmR: [0.3, 2.75], foreArmR: [0.35], spine: [-0.15], chest: [-0.1], neck: [-0.3] }]]),
  celebratePlane: clip(false, [[0, { upperArmL: [0.0, 1.5], foreArmL: [0.05], upperArmR: [0.0, 1.5], foreArmR: [0.05], spine: [0.1], neck: [-0.1] }]]),
  celebrateFist: clip(false, [
    [0, { upperArmL: [0.1, 0.2], foreArmL: [0.4], upperArmR: [0.9, 0.5], foreArmR: [2.3], spine: [0.15, -0.2], neck: [0.1] }],
    [0.5, { upperArmL: [0.1, 0.2], foreArmL: [0.4], upperArmR: [0.4, 0.4], foreArmR: [1.6], spine: [0.25, -0.2], neck: [0.15] }],
    [1, { upperArmL: [0.1, 0.2], foreArmL: [0.4], upperArmR: [0.9, 0.5], foreArmR: [2.3], spine: [0.15, -0.2], neck: [0.1] }],
  ]),
  celebratePoint: clip(false, [[0, { upperArmL: [0.05, 0.15], foreArmL: [0.3], upperArmR: [2.9, 0.15], foreArmR: [0.05], spine: [-0.1], neck: [-0.45] }]]),
};

export const scratchPose = (): Pose => newPose();
