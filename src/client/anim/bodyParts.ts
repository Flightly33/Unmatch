// Sculpted body-part geometry for the procedural athlete, built from loft sections and
// shared by every rig. Each part is modelled in its joint's local space (limbs hang along
// -Y from the joint), so it fits the existing skeleton and animation unchanged.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loft, sectionAt, sectionPoint, type Ring } from './loft';

/** Segment lengths (m). Standing hip-joint height ~0.95. */
export const RIG = {
  thigh: 0.45,
  shin: 0.43,
  ankle: 0.075,
  hipHalfWidth: 0.1,
  hipDrop: 0.05,
  pelvisHeight: 0.98,
  spine: 0.2,
  chest: 0.26,
  neck: 0.1,
  shoulderHalfWidth: 0.2,
  shoulderDrop: 0.05,
  upperArm: 0.29,
  foreArm: 0.27,
};

export type HairStyle = 'crop' | 'buzz' | 'curly' | 'bun' | 'spiky' | 'mohawk' | 'ponytail' | 'bald';
export const HAIR_STYLES: readonly HairStyle[] = ['crop', 'buzz', 'curly', 'bun', 'spiky', 'mohawk', 'ponytail', 'bald'];

/**
 * Shirt texture layout: the torso's v coordinate spans from the hem (spine - 0.06) to the
 * collar (chest + 0.28), and the canvas aspect matches the chest's girth, so painted
 * numbers and stripes are not stretched.
 */
export const SHIRT_V = { bottom: -0.06, height: RIG.spine + 0.28 + 0.06 };
const shirtV = (yFromSpine: number): number => (yFromSpine - SHIRT_V.bottom) / SHIRT_V.height;

/** Head section profile (head joint space): y, half-width, half-depth, forward offset. */
export const HEAD_RINGS: readonly Ring[] = [
  { t: -0.004, a: 0, b: 0, cb: 0.034 },
  { t: 0.003, a: 0.026, b: 0.024, cb: 0.042 },
  { t: 0.015, a: 0.05, b: 0.047, cb: 0.035 },
  { t: 0.033, a: 0.067, b: 0.071, cb: 0.023 },
  { t: 0.056, a: 0.08, b: 0.089, cb: 0.014 },
  { t: 0.085, a: 0.089, b: 0.099, cb: 0.008 },
  { t: 0.115, a: 0.094, b: 0.105, cb: 0.004 },
  { t: 0.145, a: 0.097, b: 0.108, cb: 0.001 },
  { t: 0.175, a: 0.095, b: 0.106, cb: -0.003 },
  { t: 0.2, a: 0.087, b: 0.098, cb: -0.005 },
  { t: 0.22, a: 0.072, b: 0.082, cb: -0.006 },
  { t: 0.234, a: 0.048, b: 0.056, cb: -0.006 },
  { t: 0.241, a: 0.02, b: 0.024, cb: -0.006 },
  { t: 0.243, a: 0, b: 0, cb: -0.006 },
];
export const HEAD_TOP = 0.243;

/**
 * Parts that share a joint and a material are pre-merged (sleeve with its deltoid cap,
 * elbow with forearm, hand with thumb, knee with shin, nose with ears, sole with stripes)
 * to keep each athlete to about 34 draw calls.
 */
export interface BodyGeos {
  shorts: THREE.BufferGeometry;
  belly: THREE.BufferGeometry;
  chest: THREE.BufferGeometry;
  collar: THREE.BufferGeometry;
  neck: THREE.BufferGeometry;
  head: THREE.BufferGeometry;
  /** Nose and both ears. */
  headSkin: THREE.BufferGeometry;
  /** Deltoid cap and sleeve. */
  sleeve: THREE.BufferGeometry;
  sleeveHem: THREE.BufferGeometry;
  upperArm: THREE.BufferGeometry;
  /** Elbow and forearm. */
  foreArm: THREE.BufferGeometry;
  /** Palm and thumb. */
  hand: THREE.BufferGeometry;
  thigh: THREE.BufferGeometry;
  shortsLeg: THREE.BufferGeometry;
  shortsHem: THREE.BufferGeometry;
  /** Knee and shin. */
  shin: THREE.BufferGeometry;
  sock: THREE.BufferGeometry;
  sockBand: THREE.BufferGeometry;
  boot: THREE.BufferGeometry;
  /** Sole and the stripes on both sides of the boot. */
  sole: THREE.BufferGeometry;
}

/** Merges part geometries (positions, normals, uvs) into one non-indexed geometry. */
function combine(...parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const clean = parts.map((g) => {
    const n = g.index ? g.toNonIndexed() : g.clone();
    for (const name of Object.keys(n.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') n.deleteAttribute(name);
    if (!n.getAttribute('uv')) n.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n.getAttribute('position').count * 2), 2));
    return n;
  });
  const out = mergeGeometries(clean);
  for (const g of [...parts, ...clean]) g.dispose();
  if (!out) throw new Error('body part merge failed');
  return out;
}

let cached: BodyGeos | null = null;

/** A round limb section list hanging along -Y: [y, radius, forward offset]. */
function limbRings(spec: readonly [number, number, number?][]): Ring[] {
  return spec.map(([t, r, f]) => ({ t, a: r, b: r, cb: f ?? 0 }));
}

/** Thin band around a limb at height t (a short open loft). */
function band(t: number, r: number, h: number, f = 0): THREE.BufferGeometry {
  return loft(
    [
      { t: t - h / 2, a: r, b: r, cb: f },
      { t: t + h / 2, a: r, b: r, cb: f },
    ],
    { segments: 14 },
  );
}

/** Rings sorted ascending by t (lofts need ascending order; limbs are specified top-down). */
const asc = (r: Ring[]): Ring[] => [...r].sort((p, q) => p.t - q.t);

export function bodyGeometries(): BodyGeos {
  if (cached) return cached;

  // Shorts body: waistband (under the shirt hem) down to the crotch, closed at the bottom.
  const shorts = loft(
    [
      { t: -0.13, a: 0, b: 0, cb: -0.005 },
      { t: -0.115, a: 0.1, b: 0.07, cb: -0.005 },
      { t: -0.08, a: 0.165, b: 0.112 },
      { t: 0.0, a: 0.172, b: 0.118 },
      { t: 0.07, a: 0.16, b: 0.112 },
      { t: 0.11, a: 0.152, b: 0.106 },
    ],
    { segments: 16, exponent: 2.3 },
  );

  // Shirt: abdomen on the spine joint, chest on the chest joint; they overlap so a bending
  // spine never opens a gap. v follows SHIRT_V so the painted kit is continuous.
  const bellyRings: Ring[] = [
    { t: -0.06, a: 0.158, b: 0.112 },
    { t: 0.0, a: 0.152, b: 0.106 },
    { t: 0.1, a: 0.147, b: 0.103 },
    { t: 0.2, a: 0.154, b: 0.107 },
    { t: 0.24, a: 0.158, b: 0.109 },
  ];
  const belly = loft(bellyRings, { segments: 20, exponent: 2.3, v0: shirtV(-0.06), v1: shirtV(0.24) });
  const chestRings: Ring[] = [
    { t: -0.04, a: 0.155, b: 0.107 },
    { t: 0.04, a: 0.163, b: 0.112, cb: 0.002 },
    { t: 0.12, a: 0.178, b: 0.121, cb: 0.005 },
    { t: 0.18, a: 0.184, b: 0.122, cb: 0.004 },
    { t: 0.215, a: 0.18, b: 0.115, cb: 0.0 },
    { t: 0.243, a: 0.165, b: 0.1, cb: -0.004 },
    { t: 0.264, a: 0.122, b: 0.082, cb: -0.006 },
    { t: 0.28, a: 0.074, b: 0.064, cb: -0.004 },
  ];
  const chest = loft(chestRings, {
    segments: 24,
    exponent: 2.4,
    v0: shirtV(RIG.spine - 0.04),
    v1: shirtV(RIG.spine + 0.28),
  });
  // Ribbed collar band where the neck leaves the shirt.
  const collar = loft(
    [
      { t: 0.272, a: 0.08, b: 0.069, cb: -0.004 },
      { t: 0.292, a: 0.066, b: 0.062, cb: -0.002 },
    ],
    { segments: 18 },
  );

  const neck = loft(limbRings([
    [-0.02, 0.062],
    [0.05, 0.056, 0.003],
    [0.14, 0.054, 0.006],
  ]), { segments: 12 });

  const head = loft(HEAD_RINGS, { segments: 24, v0: 0, v1: 1 });
  const nose = new THREE.SphereGeometry(0.017, 8, 6);
  nose.scale(0.85, 1.55, 1.05);
  nose.rotateX(0.32);
  nose.translate(0, 0.09, 0.106);
  const ears = [-1, 1].map((sx) => {
    const ear = new THREE.SphereGeometry(0.024, 8, 6);
    ear.scale(0.42, 1.08, 0.78);
    ear.rotateY(sx * 0.25);
    ear.translate(sx * 0.093, 0.105, -0.008);
    return ear;
  });
  const headSkin = combine(nose, ...ears);

  // Arms (shoulder joint space): sleeve over the deltoid, then skin down to the wrist.
  const shoulder = new THREE.SphereGeometry(0.053, 10, 7);
  shoulder.scale(0.92, 0.85, 0.95);
  const sleeveTube = loft(asc(limbRings([
    [0.02, 0.052],
    [-0.04, 0.058],
    [-0.1, 0.057],
    [-0.15, 0.056],
  ])), { segments: 14 });
  const sleeve = combine(shoulder, sleeveTube);
  const sleeveHem = band(-0.147, 0.0585, 0.018);
  const upperArm = loft(asc(limbRings([
    [0.0, 0.052],
    [-0.08, 0.054, 0.004],
    [-0.15, 0.049, 0.006],
    [-0.23, 0.043],
    [-RIG.upperArm, 0.04],
  ])), { segments: 12 });
  const foreArmTube = loft(asc(limbRings([
    [0.01, 0.041],
    [-0.06, 0.045, 0.004],
    [-0.14, 0.04],
    [-0.22, 0.033],
    [-RIG.foreArm + 0.005, 0.029],
  ])), { segments: 12 });
  const elbow = new THREE.SphereGeometry(0.041, 8, 6);
  const foreArm = combine(elbow, foreArmTube);
  const palm = new RoundedBoxGeometry(0.064, 0.1, 0.034, 1, 0.014);
  palm.translate(0, -0.05, 0.002);
  const thumb = new THREE.CapsuleGeometry(0.0125, 0.034, 3, 6);
  thumb.rotateX(-0.45);
  thumb.translate(0, -0.035, 0.02);
  const hand = combine(palm, thumb);

  // Legs (hip joint space).
  const thigh = loft(asc(limbRings([
    [0.02, 0.088],
    [-0.1, 0.09, 0.005],
    [-0.2, 0.083, 0.007],
    [-0.3, 0.072, 0.004],
    [-0.4, 0.06],
    [-RIG.thigh, 0.056],
  ])), { segments: 14 });
  const shortsLeg = loft(asc(limbRings([
    [0.03, 0.098],
    [-0.1, 0.103],
    [-0.2, 0.104],
    [-0.245, 0.105],
  ])), { segments: 16 });
  const shortsHem = band(-0.236, 0.108, 0.022);
  const knee = new THREE.SphereGeometry(0.057, 10, 6);
  knee.scale(1, 1, 1.05);
  // Shin (knee joint space) with the calf bulging behind.
  const shinSpec: [number, number, number?][] = [
    [0.01, 0.056],
    [-0.05, 0.058, -0.004],
    [-0.12, 0.062, -0.012],
    [-0.22, 0.055, -0.008],
    [-0.32, 0.044, -0.003],
    [-0.4, 0.036],
    [-RIG.shin, 0.034],
  ];
  const shin = combine(knee, loft(asc(limbRings(shinSpec)), { segments: 12 }));
  const sock = loft(asc(limbRings(shinSpec.filter(([t]) => t <= -0.05).map(([t, r, f]) => [t, r + 0.005, f] as [number, number, number?]))), { segments: 14 });
  const sockBand = band(-0.078, 0.068, 0.035, -0.006);

  // Boot (ankle joint space), lofted heel to toe along +Z. The sole's underside sits at
  // -RIG.ankle, where the animation plants the foot on the ground.
  const boot = loft(
    [
      { t: -0.075, a: 0, b: 0, cb: -0.03 },
      { t: -0.07, a: 0.03, b: 0.03, cb: -0.03 },
      { t: -0.05, a: 0.042, b: 0.04, cb: -0.03 },
      { t: 0.0, a: 0.047, b: 0.042, cb: -0.03 },
      { t: 0.06, a: 0.05, b: 0.032, cb: -0.04 },
      { t: 0.12, a: 0.048, b: 0.025, cb: -0.047 },
      { t: 0.16, a: 0.04, b: 0.021, cb: -0.051 },
      { t: 0.185, a: 0.026, b: 0.016, cb: -0.055 },
      { t: 0.195, a: 0, b: 0, cb: -0.057 },
    ],
    { axis: 'z', segments: 14, exponent: 2.4 },
  );
  const soleBody = loft(
    [
      { t: -0.08, a: 0, b: 0, cb: -0.068 },
      { t: -0.075, a: 0.033, b: 0.007, cb: -0.068 },
      { t: -0.05, a: 0.045, b: 0.007, cb: -0.068 },
      { t: 0.06, a: 0.053, b: 0.007, cb: -0.068 },
      { t: 0.15, a: 0.044, b: 0.007, cb: -0.068 },
      { t: 0.19, a: 0.028, b: 0.006, cb: -0.068 },
      { t: 0.2, a: 0, b: 0, cb: -0.068 },
    ],
    { axis: 'z', segments: 12, exponent: 3 },
  );
  // Accent stripes on both sides of the boot, merged with the sole.
  const stripes = [-1, 1].map((sx) => {
    const st = new THREE.BoxGeometry(0.006, 0.013, 0.095);
    st.rotateX(0.22);
    st.translate(sx * 0.0495, -0.045, 0.035);
    return st;
  });
  const sole = combine(soleBody, ...stripes);

  cached = {
    shorts, belly, chest, collar, neck, head, headSkin, sleeve, sleeveHem, upperArm, foreArm, hand,
    thigh, shortsLeg, shortsHem, shin, sock, sockBand, boot, sole,
  };
  return cached;
}

// ---------------------------------------------------------------------------------------
// Hair

const hairCache = new Map<HairStyle, THREE.BufferGeometry | null>();

/** Height of the hairline around the head (u as in loft.ts: 0.25 = forehead). */
function hairline(u: number, style: HairStyle): number {
  const c = Math.cos(u * Math.PI * 2 - Math.PI / 2); // 1 at the forehead, -1 at the nape
  const front = style === 'buzz' || style === 'mohawk' ? 0.188 : 0.192;
  const side = 0.138;
  const back = style === 'ponytail' || style === 'bun' ? 0.06 : 0.072;
  return c >= 0 ? side + (front - side) * c ** 1.6 : side + (back - side) * (-c) ** 1.1;
}

/** Deterministic smooth 3D value noise in [-1, 1]. */
function noise3(x: number, y: number, z: number): number {
  const h = (i: number, j: number, k: number): number => {
    const s = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453;
    return (s - Math.floor(s)) * 2 - 1;
  };
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const f = (t: number): number => t * t * (3 - 2 * t);
  const xf = f(x - xi), yf = f(y - yi), zf = f(z - zi);
  const l = (a: number, b: number, t: number): number => a + (b - a) * t;
  return l(
    l(l(h(xi, yi, zi), h(xi + 1, yi, zi), xf), l(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), xf), yf),
    l(l(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), xf), l(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), xf), yf),
    zf,
  );
}

/**
 * A hair cap that follows the head's shape from the hairline to the crown, pushed out by a
 * thickness that thins toward the edge so it blends into the scalp.
 */
function hairCap(style: HairStyle, maxT: number, edgeT: number, bump = 0): THREE.BufferGeometry {
  // Curly hair needs the extra resolution to show its bumps.
  const seg = bump > 0 ? 32 : 24;
  const rows = bump > 0 ? 12 : 9;
  const cols = seg + 1;
  const centre = new THREE.Vector3(0, 0.12, 0);
  const pos: number[] = [];
  const p = new THREE.Vector3();
  const d = new THREE.Vector3();
  for (let k = 0; k <= rows; k++) {
    for (let j = 0; j < cols; j++) {
      const u = j / seg;
      const y0 = hairline(u, style);
      const f = k / rows;
      const y = y0 + (HEAD_TOP - y0) * (1 - (1 - f) ** 1.25);
      sectionPoint(sectionAt(HEAD_RINGS, y), u, 2, 'y', p);
      d.copy(p).sub(centre).normalize();
      let t = edgeT + (maxT - edgeT) * Math.min(1, f / 0.3) ** 0.7;
      if (bump > 0) t += bump * (0.6 + 0.4 * noise3(p.x * 55, p.y * 55, p.z * 55)) * Math.min(1, f / 0.2);
      p.addScaledVector(d, t);
      pos.push(p.x, p.y, p.z);
    }
  }
  const index: number[] = [];
  for (let k = 0; k < rows; k++) {
    for (let j = 0; j < seg; j++) {
      const a = k * cols + j;
      index.push(a, a + 1, a + cols + 1, a, a + cols + 1, a + cols);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  // Smooth the seam and the crown (the top row converges on one point).
  const nrm = g.getAttribute('normal') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const w = new THREE.Vector3();
  for (let k = 0; k <= rows; k++) {
    const b = k * cols;
    v.fromBufferAttribute(nrm, b).add(w.fromBufferAttribute(nrm, b + seg)).normalize();
    nrm.setXYZ(b, v.x, v.y, v.z);
    nrm.setXYZ(b + seg, v.x, v.y, v.z);
  }
  v.set(0, 0, 0);
  for (let j = 0; j < seg; j++) v.add(w.fromBufferAttribute(nrm, rows * cols + j));
  v.normalize();
  for (let j = 0; j < cols; j++) nrm.setXYZ(rows * cols + j, v.x, v.y, v.z);
  return g;
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  // Hair parts carry only positions and normals; strip everything else so they merge.
  const clean = parts.map((g) => {
    const n = g.index ? g.toNonIndexed() : g.clone();
    for (const name of Object.keys(n.attributes)) if (name !== 'position' && name !== 'normal') n.deleteAttribute(name);
    return n;
  });
  let count = 0;
  for (const g of clean) count += g.getAttribute('position').count;
  const pos = new Float32Array(count * 3);
  const nrm = new Float32Array(count * 3);
  let o = 0;
  for (const g of clean) {
    pos.set(g.getAttribute('position').array as Float32Array, o * 3);
    nrm.set(g.getAttribute('normal').array as Float32Array, o * 3);
    o += g.getAttribute('position').count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  return out;
}

/** Shared hair geometry for a style (head joint space); null for bald. */
export function hairGeometry(style: HairStyle): THREE.BufferGeometry | null {
  if (hairCache.has(style)) return hairCache.get(style)!;
  let g: THREE.BufferGeometry | null = null;
  switch (style) {
    case 'crop':
      g = hairCap('crop', 0.014, 0.003);
      break;
    case 'buzz':
      g = hairCap('buzz', 0.005, 0.002);
      break;
    case 'curly':
      g = hairCap('curly', 0.03, 0.006, 0.018);
      break;
    case 'bun': {
      const bun = new THREE.SphereGeometry(0.042, 10, 8);
      bun.scale(1, 0.9, 0.95);
      bun.translate(0, 0.215, -0.085);
      g = merge([hairCap('bun', 0.012, 0.003), bun]);
      break;
    }
    case 'spiky': {
      const parts = [hairCap('spiky', 0.016, 0.003)];
      const spikes: [number, number, number, number][] = [
        [0, 0.255, 0.04, 0.35], [-0.045, 0.25, 0.02, 0.2], [0.045, 0.25, 0.02, -0.2],
        [0, 0.262, -0.01, 0.1], [-0.04, 0.252, -0.045, 0.05], [0.04, 0.252, -0.045, -0.05], [0, 0.248, -0.07, -0.3],
      ];
      for (const [x, y, z, lean] of spikes) {
        const c = new THREE.ConeGeometry(0.022, 0.05, 5);
        c.rotateX(-lean * 0.6 + (z > 0 ? 0.35 : -0.2));
        c.rotateZ(-x * 6);
        c.translate(x, y, z);
        parts.push(c);
      }
      g = merge(parts);
      break;
    }
    case 'mohawk': {
      const ridge = new THREE.SphereGeometry(1, 12, 8);
      ridge.scale(0.02, 0.04, 0.115);
      ridge.translate(0, 0.232, -0.012);
      g = merge([hairCap('mohawk', 0.004, 0.002), ridge]);
      break;
    }
    case 'ponytail': {
      const tail = loft(
        [
          { t: -0.12, a: 0, b: 0, cb: -0.14 },
          { t: -0.1, a: 0.016, b: 0.016, cb: -0.142 },
          { t: -0.02, a: 0.024, b: 0.022, cb: -0.135 },
          { t: 0.06, a: 0.026, b: 0.024, cb: -0.12 },
          { t: 0.11, a: 0.022, b: 0.02, cb: -0.108 },
        ],
        { segments: 10 },
      );
      tail.translate(0, 0.08, 0);
      const tie = band(0.19, 0.022, 0.012, -0.11);
      g = merge([hairCap('ponytail', 0.013, 0.003), tail, tie]);
      break;
    }
    case 'bald':
      g = null;
      break;
  }
  hairCache.set(style, g);
  return g;
}
