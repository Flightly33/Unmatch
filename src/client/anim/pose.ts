// Pose representation for the procedural animation system.
//
// A pose is a flat Float32Array: 15 joints x 3 anatomical angles + 6 root values.
// Angles are anatomical and left/right symmetric, so mirroring a pose is just swapping
// limbs and negating lateral terms:
//   torso joints (pelvis..head): [bend forward, twist left, lean right]
//   limb joints:                 [flex, abduct (outward), twist (outward)]
// flex sign per joint: thigh/upperArm forward swing, knee/elbow bend, foot toe-up.
// Root: [height offset, forward offset, side offset (right), pitch fwd, roll right, yaw left].

export const J = {
  pelvis: 0,
  spine: 1,
  chest: 2,
  neck: 3,
  head: 4,
  upperArmL: 5,
  foreArmL: 6,
  upperArmR: 7,
  foreArmR: 8,
  thighL: 9,
  shinL: 10,
  footL: 11,
  thighR: 12,
  shinR: 13,
  footR: 14,
} as const;

export type JointName = keyof typeof J;
export const JOINT_COUNT = 15;
export const ROOT = JOINT_COUNT * 3; // index of root block
export const POSE_SIZE = ROOT + 6;
export const R_HEIGHT = ROOT;
export const R_FWD = ROOT + 1;
export const R_SIDE = ROOT + 2;
export const R_PITCH = ROOT + 3;
export const R_ROLL = ROOT + 4;
export const R_YAW = ROOT + 5;

export type Pose = Float32Array;

export const newPose = (): Pose => new Float32Array(POSE_SIZE);

export function copyPose(dst: Pose, src: Pose): Pose {
  dst.set(src);
  return dst;
}

/** dst = lerp(a, b, t) (component-wise). */
export function blendPose(dst: Pose, a: Pose, b: Pose, t: number): Pose {
  if (t <= 0) return dst === a ? dst : copyPose(dst, a);
  if (t >= 1) return dst === b ? dst : copyPose(dst, b);
  for (let i = 0; i < POSE_SIZE; i++) dst[i] = a[i]! + (b[i]! - a[i]!) * t;
  return dst;
}

/** Blend only a subset of joints (by mask weights per joint, 0..1). Root uses rootW. */
export function blendMasked(dst: Pose, b: Pose, t: number, mask: Float32Array, rootW: number): void {
  if (t <= 0) return;
  for (let j = 0; j < JOINT_COUNT; j++) {
    const w = t * mask[j]!;
    if (w <= 0) continue;
    const k = j * 3;
    dst[k] = dst[k]! + (b[k]! - dst[k]!) * w;
    dst[k + 1] = dst[k + 1]! + (b[k + 1]! - dst[k + 1]!) * w;
    dst[k + 2] = dst[k + 2]! + (b[k + 2]! - dst[k + 2]!) * w;
  }
  const rw = t * rootW;
  if (rw > 0) for (let i = ROOT; i < POSE_SIZE; i++) dst[i] = dst[i]! + (b[i]! - dst[i]!) * rw;
}

const LIMB_PAIRS: [number, number][] = [
  [J.upperArmL, J.upperArmR],
  [J.foreArmL, J.foreArmR],
  [J.thighL, J.thighR],
  [J.shinL, J.shinR],
  [J.footL, J.footR],
];

/** In-place left/right mirror. */
export function mirrorPose(p: Pose): Pose {
  for (const [l, r] of LIMB_PAIRS) {
    for (let c = 0; c < 3; c++) {
      const a = p[l * 3 + c]!;
      p[l * 3 + c] = p[r * 3 + c]!;
      p[r * 3 + c] = a;
    }
  }
  for (const j of [J.pelvis, J.spine, J.chest, J.neck, J.head]) {
    p[j * 3 + 1] = -p[j * 3 + 1]!;
    p[j * 3 + 2] = -p[j * 3 + 2]!;
  }
  p[R_SIDE] = -p[R_SIDE]!;
  p[R_ROLL] = -p[R_ROLL]!;
  p[R_YAW] = -p[R_YAW]!;
  return p;
}

/** Sparse pose description used to author keyframes. Missing joints = 0. */
export type PoseSpec = Partial<Record<JointName, [number, number?, number?]>> & {
  root?: { h?: number; fwd?: number; side?: number; pitch?: number; roll?: number; yaw?: number };
};

export function poseFrom(spec: PoseSpec, base?: Pose): Pose {
  const p = base ? copyPose(newPose(), base) : newPose();
  for (const key of Object.keys(spec) as (keyof PoseSpec)[]) {
    if (key === 'root') continue;
    const v = spec[key] as [number, number?, number?];
    const j = J[key as JointName] * 3;
    p[j] = v[0];
    p[j + 1] = v[1] ?? 0;
    p[j + 2] = v[2] ?? 0;
  }
  const r = spec.root;
  if (r) {
    if (r.h !== undefined) p[R_HEIGHT] = r.h;
    if (r.fwd !== undefined) p[R_FWD] = r.fwd;
    if (r.side !== undefined) p[R_SIDE] = r.side;
    if (r.pitch !== undefined) p[R_PITCH] = r.pitch;
    if (r.roll !== undefined) p[R_ROLL] = r.roll;
    if (r.yaw !== undefined) p[R_YAW] = r.yaw;
  }
  return p;
}

/** Joint masks for layered blending. */
function mask(names: JointName[], w = 1): Float32Array {
  const m = new Float32Array(JOINT_COUNT);
  for (const n of names) m[J[n]] = w;
  return m;
}

export const MASK_ALL = mask(Object.keys(J) as JointName[]);
export const MASK_UPPER = mask(['spine', 'chest', 'neck', 'head', 'upperArmL', 'foreArmL', 'upperArmR', 'foreArmR']);
export const MASK_ARMS = mask(['upperArmL', 'foreArmL', 'upperArmR', 'foreArmR']);
export const MASK_HEAD = mask(['neck', 'head']);
