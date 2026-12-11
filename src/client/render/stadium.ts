// Procedural arena: shader-drawn pitch, ad boards + glass, goals with reactive nets, tiered
// stands with an animated instanced crowd, canopy light ring, sky and lighting. Built from
// the sim's ArenaDims so visuals always match collision geometry exactly.

import * as THREE from 'three';
import type { ArenaDims } from '../../sim';
import { BRAND } from '../branding';
import type { QualityConfig } from './renderer';
import { makeAdTexture, makeBannerTexture, makeNetTexture, makeSoftDot } from './textures';

/** Ad-board height (m); the glass above it is see-through. */
export const BOARD_H = 1.0;
const BOARD_T = 0.14;
/** Gap between the wall line and the front of the stands (m). */
export const STAND_GAP = 2.2;
const ROWS = 12;
const ROW_DEPTH = 0.82;
const ROW_RISE = 0.46;
const STAND_BASE = 1.3;

/**
 * Screen-door fade for solid structure close to the camera (glass frame and rail, board backs,
 * goal frame). Near a wall or behind a goal line the follow camera sits behind these, so
 * whatever is within a couple of metres of the lens dissolves instead of slicing across the
 * view. Dithered rather than blended, so the material stays opaque and needs no sorting.
 */
function smooth01(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

function fadeNearCamera(mat: THREE.Material): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vNearFadeW;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
vec4 nearFadeP = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  nearFadeP = instanceMatrix * nearFadeP;
#endif
vNearFadeW = ( modelMatrix * nearFadeP ).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vNearFadeW;')
      .replace(
        'void main() {',
        `void main() {
  float nearFadeK = smoothstep( 1.8, 3.4, distance( vNearFadeW, cameraPosition ) );
  float nearFadeN = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
  if ( nearFadeK < nearFadeN ) discard;`,
      );
  };
  mat.customProgramCacheKey = () => 'near-fade-v2';
}

interface PathPoint {
  x: number;
  z: number;
  /** Outward unit normal. */
  nx: number;
  nz: number;
  /** Arc length from the start. */
  s: number;
  /** Segment from this point to the next lies in a goal mouth. */
  mouth: boolean;
}

/** Closed perimeter of the rounded-rect arena, counter-clockwise from (+halfW, 0). */
function perimeter(a: ArenaDims, arcSegs = 14): PathPoint[] {
  const pts: PathPoint[] = [];
  const r = a.cornerR;
  const W = a.halfW;
  const L = a.halfL;
  const push = (x: number, z: number, nx: number, nz: number): void => {
    const prev = pts[pts.length - 1];
    const s = prev ? prev.s + Math.hypot(x - prev.x, z - prev.z) : 0;
    pts.push({ x, z, nx, nz, s, mouth: false });
  };
  // Right side (x = +W), z ascending.
  push(W, -(L - r), 1, 0);
  push(W, L - r, 1, 0);
  const arc = (cx: number, cz: number, a0: number): void => {
    for (let i = 1; i <= arcSegs; i++) {
      const t = a0 + (i / arcSegs) * (Math.PI / 2);
      push(cx + Math.cos(t) * r, cz + Math.sin(t) * r, Math.cos(t), Math.sin(t));
    }
  };
  // Note: angle measured from +X toward +Z.
  arc(W - r, L - r, 0);
  // Top end (z = +L), x descending, split around the goal mouth.
  push(a.goalHalfW, L, 0, 1);
  pts[pts.length - 1]!.mouth = true;
  push(-a.goalHalfW, L, 0, 1);
  push(-(W - r), L, 0, 1);
  arc(-(W - r), L - r, Math.PI / 2);
  push(-W, -(L - r), -1, 0);
  arc(-(W - r), -(L - r), Math.PI);
  push(-a.goalHalfW, -L, 0, -1);
  pts[pts.length - 1]!.mouth = true;
  push(a.goalHalfW, -L, 0, -1);
  push(W - r, -L, 0, -1);
  arc(W - r, -(L - r), (3 * Math.PI) / 2);
  return pts;
}

/** Accumulates quads into a non-indexed BufferGeometry with flat normals. */
class QuadBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  col: number[] = [];

  quad(
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    d: THREE.Vector3,
    uvs: [number, number, number, number, number, number, number, number] = [0, 0, 1, 0, 1, 1, 0, 1],
    color?: THREE.Color,
  ): void {
    // a-b-c-d counter-clockwise when seen from the front.
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(d, a)).normalize();
    const v = [a, b, c, a, c, d];
    const t = [0, 1, 2, 0, 2, 3];
    for (let i = 0; i < 6; i++) {
      const p = v[i]!;
      this.pos.push(p.x, p.y, p.z);
      this.nrm.push(n.x, n.y, n.z);
      const k = t[i]!;
      this.uv.push(uvs[k * 2]!, uvs[k * 2 + 1]!);
      if (color) this.col.push(color.r, color.g, color.b);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.col.length) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }
}

const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

/**
 * Flat ground ring around the pitch rectangle [-hx,hx]×[-hz,hz], `margin` wide, cut into
 * cells no larger than `cell`. Two deliberate choices, both from a real bug: a single
 * 400 m quad under the pitch got wrong depth from SwiftShader at some buffer sizes (huge
 * clipped triangles lose depth precision) and won the depth test over the pitch. A ring
 * never overlaps the pitch, so there is no depth contest at all (also safe on 16-bit depth
 * mobile GPUs), and small cells keep every triangle well conditioned.
 */
function groundRing(hx: number, hz: number, margin: number, cell: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const idx: number[] = [];
  const xs = [-hx - margin, -hx, hx, hx + margin];
  const zs = [-hz - margin, -hz, hz, hz + margin];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (i === 1 && j === 1) continue; // the pitch itself
      const x0 = xs[i], x1 = xs[i + 1], z0 = zs[j], z1 = zs[j + 1];
      const nx = Math.max(1, Math.ceil((x1 - x0) / cell));
      const nz = Math.max(1, Math.ceil((z1 - z0) / cell));
      const base = pos.length / 3;
      for (let b = 0; b <= nz; b++) {
        for (let a = 0; a <= nx; a++) {
          pos.push(x0 + ((x1 - x0) * a) / nx, 0, z0 + ((z1 - z0) * b) / nz);
          nrm.push(0, 1, 0);
        }
      }
      for (let b = 0; b < nz; b++) {
        for (let a = 0; a < nx; a++) {
          const v00 = base + b * (nx + 1) + a;
          const v10 = v00 + 1;
          const v01 = v00 + nx + 1;
          const v11 = v01 + 1;
          // CCW seen from above (+Y): (x0,z0) → (x0,z1) → (x1,z0).
          idx.push(v00, v01, v10, v10, v01, v11);
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setIndex(idx);
  return g;
}

// ---------------------------------------------------------------------------------------
// Pitch shader (injected into MeshStandardMaterial so it keeps lighting + shadows)

const PITCH_DECL = /* glsl */ `
uniform vec2 uHalf;
uniform float uCornerR;
uniform vec4 uGoal;   // goalHalfW, goalDepth, boxHalfW, boxDepth
uniform vec4 uBox2;   // smallBoxHalfW, smallBoxDepth, centerR, penaltyDist
uniform vec3 uGrassA;
uniform vec3 uGrassB;
uniform vec3 uLine;
uniform vec3 uOuter;
varying vec3 vPitchPos;

float pHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float pNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(pHash(i), pHash(i + vec2(1.0, 0.0)), f.x), mix(pHash(i + vec2(0.0, 1.0)), pHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float sdRoundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
float lineMask(float d, float w) {
  float aa = max(fwidth(d), 1e-4);
  return 1.0 - smoothstep(w * 0.5 - aa, w * 0.5 + aa, abs(d));
}
vec3 pitchColor(vec2 p) {
  float sd = sdRoundRect(p, uHalf, uCornerR);
  bool inGoal = abs(p.x) < uGoal.x && abs(p.y) > uHalf.y - 0.05 && abs(p.y) < uHalf.y + uGoal.y;
  float stripe = step(0.5, fract(p.y / 5.0));
  float crossS = step(0.5, fract(p.x / 6.0));
  vec3 g = mix(uGrassA, uGrassB, stripe) * (0.95 + 0.05 * crossS);
  float n = pNoise(p * 0.35) * 0.55 + pNoise(p * 1.9) * 0.3 + pNoise(p * 11.0) * 0.15;
  g *= 0.84 + 0.26 * n;
  vec2 q = vec2(abs(p.x), uHalf.y - abs(p.y));
  // Worn turf in front of goals.
  float wear = exp(-(q.x * q.x) / 10.0 - (q.y - 1.2) * (q.y - 1.2) / 5.0);
  g = mix(g, vec3(0.16, 0.13, 0.07), wear * 0.35 * (0.6 + 0.4 * n));
  float lw = 0.1;
  float L = 0.0;
  L = max(L, lineMask(sd + 0.22, lw));
  L = max(L, lineMask(p.y, lw) * step(sd, -0.15));
  float lc = length(p);
  L = max(L, lineMask(lc - uBox2.z, lw));
  L = max(L, 1.0 - smoothstep(0.14, 0.14 + fwidth(lc) + 1e-4, lc));
  float inField = step(0.0, q.y);
  L = max(L, lineMask(q.x - uGoal.z, lw) * step(q.y, uGoal.w) * inField);
  L = max(L, lineMask(q.y - uGoal.w, lw) * step(q.x, uGoal.z));
  L = max(L, lineMask(q.x - uBox2.x, lw) * step(q.y, uBox2.y) * inField);
  L = max(L, lineMask(q.y - uBox2.y, lw) * step(q.x, uBox2.x));
  L = max(L, lineMask(q.y, lw) * step(q.x, uGoal.x + 0.12));
  float ds = length(vec2(q.x, q.y - uBox2.w));
  L = max(L, 1.0 - smoothstep(0.11, 0.11 + fwidth(ds) + 1e-4, ds));
  float arcR = uGoal.w - uBox2.w + 1.2;
  L = max(L, lineMask(ds - arcR, lw) * step(uGoal.w, q.y));
  vec3 col = mix(g, uLine, L * 0.9);
  bool inside = sd < 0.0 || inGoal;
  return inside ? col : uOuter * (0.75 + 0.3 * n);
}
`;

function makePitchMaterial(a: ArenaDims): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0 });
  const uniforms = {
    uHalf: { value: new THREE.Vector2(a.halfW, a.halfL) },
    uCornerR: { value: a.cornerR },
    uGoal: { value: new THREE.Vector4(a.goalHalfW, a.goalDepth, a.boxHalfW, a.boxDepth) },
    uBox2: { value: new THREE.Vector4(a.smallBoxHalfW, a.smallBoxDepth, a.centerR, a.penaltyDist) },
    uGrassA: { value: new THREE.Color('#3f9440') },
    uGrassB: { value: new THREE.Color('#347f36') },
    uLine: { value: new THREE.Color('#f4f4f0') },
    uOuter: { value: new THREE.Color('#1f222a') }, // ≈ ring ground #1c1f26 after the ×(0.75+0.3n) noise
  };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPitchPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPitchPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + PITCH_DECL)
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = pitchColor(vPitchPos.xz);');
  };
  mat.customProgramCacheKey = () => 'pitch-v1';
  return mat;
}

// ---------------------------------------------------------------------------------------
// Goals with reactive nets

class GoalView {
  readonly group = new THREE.Group();
  /** Frame and net materials of this goal (faded by the stadium when the camera is behind it). */
  readonly fadeMats: THREE.Material[] = [];
  private readonly backGeo: THREE.PlaneGeometry;
  private readonly roofGeo: THREE.PlaneGeometry;
  private readonly backBase: Float32Array;
  private readonly roofBase: Float32Array;
  private hitX = 0;
  private hitY = 0;
  private amp = 0;
  private t = 10;

  constructor(
    a: ArenaDims,
    private readonly side: number,
    frameMat: THREE.Material,
    backMat: THREE.Material,
    netMat: THREE.MeshStandardMaterial,
  ) {
    const gw = a.goalHalfW;
    const gh = a.goalH;
    const gd = a.goalDepth;
    const z0 = side * a.halfL;
    const pr = a.postR;
    // Per-goal frame material: dissolves near the camera and fades with the nets.
    const frame = frameMat.clone();
    frame.transparent = true;
    fadeNearCamera(frame);
    this.fadeMats.push(frame);
    const postGeo = new THREE.CylinderGeometry(pr, pr, gh + pr, 14);
    for (const sx of [-1, 1]) {
      const post = new THREE.Mesh(postGeo, frame);
      post.position.set(sx * gw, (gh + pr) / 2, z0);
      post.castShadow = true;
      this.group.add(post);
    }
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(pr, pr, gw * 2 + pr * 2, 14), frame);
    bar.rotation.z = Math.PI / 2;
    bar.position.set(0, gh, z0);
    bar.castShadow = true;
    this.group.add(bar);
    // Rear support frame (thin, dark); fades with the nets.
    const rearMat = backMat.clone();
    rearMat.transparent = true;
    this.fadeMats.push(rearMat);
    const r2 = 0.03;
    const zb = side * (a.halfL + gd);
    const rear = (x0: number, y0: number, za: number, x1: number, y1: number, zc: number): void => {
      const from = V(x0, y0, za);
      const to = V(x1, y1, zc);
      const len = from.distanceTo(to);
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r2, r2, len, 6), rearMat);
      m.position.copy(from).add(to).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(V(0, 1, 0), to.clone().sub(from).normalize());
      this.group.add(m);
    };
    for (const sx of [-1, 1]) {
      rear(sx * gw, 0, zb, sx * gw, gh, zb);
      rear(sx * gw, gh, z0, sx * gw, gh, zb);
      rear(sx * gw, 0, z0, sx * gw, 0, zb);
    }
    rear(-gw, gh, zb, gw, gh, zb);
    rear(-gw, 0.02, zb, gw, 0.02, zb);

    const rep = 1 / 0.16;
    // Back net (bulges on impact).
    this.backGeo = new THREE.PlaneGeometry(gw * 2, gh, 22, 12);
    this.backBase = new Float32Array(this.backGeo.attributes.position!.array as Float32Array);
    const back = new THREE.Mesh(this.backGeo, netMat.clone());
    (back.material as THREE.MeshStandardMaterial).map = netMat.map!.clone();
    (back.material as THREE.MeshStandardMaterial).map!.repeat.set(gw * 2 * rep, gh * rep);
    back.position.set(0, gh / 2, zb);
    if (side < 0) back.rotation.y = Math.PI;
    this.group.add(back);
    this.fadeMats.push(back.material as THREE.MeshStandardMaterial);
    // Side nets.
    for (const sx of [-1, 1]) {
      const g = new THREE.PlaneGeometry(gd, gh);
      const m = new THREE.Mesh(g, netMat.clone());
      (m.material as THREE.MeshStandardMaterial).map = netMat.map!.clone();
      (m.material as THREE.MeshStandardMaterial).map!.repeat.set(gd * rep, gh * rep);
      m.position.set(sx * gw, gh / 2, side * (a.halfL + gd / 2));
      m.rotation.y = Math.PI / 2;
      this.group.add(m);
      this.fadeMats.push(m.material as THREE.MeshStandardMaterial);
    }
    // Roof net.
    this.roofGeo = new THREE.PlaneGeometry(gw * 2, gd, 22, 6);
    this.roofBase = new Float32Array(this.roofGeo.attributes.position!.array as Float32Array);
    const roof = new THREE.Mesh(this.roofGeo, netMat.clone());
    (roof.material as THREE.MeshStandardMaterial).map = netMat.map!.clone();
    (roof.material as THREE.MeshStandardMaterial).map!.repeat.set(gw * 2 * rep, gd * rep);
    roof.position.set(0, gh, side * (a.halfL + gd / 2));
    roof.rotation.x = -Math.PI / 2;
    this.group.add(roof);
    this.fadeMats.push(roof.material as THREE.MeshStandardMaterial);
  }

  hit(x: number, y: number, speed: number): void {
    this.hitX = x;
    this.hitY = y;
    this.amp = Math.min(0.45, 0.025 * speed);
    this.t = 0;
  }

  update(dt: number): void {
    if (this.t > 2) return;
    this.t += dt;
    const k = this.amp * Math.exp(-4.5 * this.t) * Math.cos(13 * this.t);
    const done = this.t > 2;
    const apply = (geo: THREE.PlaneGeometry, base: Float32Array, mapXY: (i: number) => [number, number], outward: number): void => {
      const pos = geo.attributes.position!;
      const arr = pos.array as Float32Array;
      for (let i = 0; i < pos.count; i++) {
        const [px, py] = mapXY(i);
        const d2 = (px - this.hitX) ** 2 + (py - this.hitY) ** 2;
        const disp = done ? 0 : k * Math.exp(-d2 / 0.9);
        arr[i * 3] = base[i * 3]!;
        arr[i * 3 + 1] = base[i * 3 + 1]!;
        arr[i * 3 + 2] = base[i * 3 + 2]! + disp * outward;
      }
      pos.needsUpdate = true;
    };
    // Back net local: x along width (mirrored for the -Z goal), y up from center.
    const flip = this.side < 0 ? -1 : 1;
    const gh2 = this.backBase[1]!; // top-left y = +gh/2
    apply(this.backGeo, this.backBase, (i) => [this.backBase[i * 3]! * flip, this.backBase[i * 3 + 1]! + gh2], 1);
    apply(this.roofGeo, this.roofBase, (i) => [this.roofBase[i * 3]!, gh2 * 2], 0.4);
  }
}

// ---------------------------------------------------------------------------------------
// Crowd: instanced low-poly spectators. Per-vertex aPart picks the colour source
// (0 shirt, 1 skin, 2 arms in shirt colour, 3 hair); arms swing up to cheer as the
// excitement rises, everyone bobs, all in the vertex shader.

const CROWD_DECL = /* glsl */ `
uniform float uTime;
uniform float uExcite;
attribute float aSeed;
attribute float aPart;
attribute vec3 aSkin;
const vec2 SHOULDER = vec2(0.55, 0.0);
float crowdCheer() {
  float th = fract(aSeed * 7.0);
  return smoothstep(th - 0.1, th + 0.02, uExcite * 0.95);
}
float crowdArmAngle(float cheer) {
  float wave = sin(uTime * (3.0 + fract(aSeed * 11.0) * 3.0) + aSeed * 6.2831) * 0.35;
  float idle = 0.08 + 0.06 * sin(uTime * 0.7 + aSeed * 40.0);
  return -mix(idle, 2.55 + wave, cheer);
}
vec2 crowdRot(vec2 v, float a) {
  float c = cos(a), s = sin(a);
  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
}
`;
const CROWD_NORMAL = /* glsl */ `
if (aPart > 1.5 && aPart < 2.5) {
  float cheerN = crowdCheer();
  objectNormal.yz = crowdRot(objectNormal.yz, crowdArmAngle(cheerN));
  objectNormal.xy = crowdRot(objectNormal.xy, sign(position.x) * 0.35 * cheerN);
}
`;
const CROWD_VERT = /* glsl */ `
if (aPart > 1.5 && aPart < 2.5) {
  float cheer = crowdCheer();
  vec2 q = crowdRot(transformed.yz - SHOULDER, crowdArmAngle(cheer));
  transformed.yz = q + SHOULDER;
  vec2 piv = vec2(sign(position.x) * 0.2, 0.55);
  transformed.xy = crowdRot(transformed.xy - piv, sign(position.x) * 0.35 * cheer) + piv;
}
float cPhase = aSeed * 6.2831;
float cRate = 5.0 + fract(aSeed * 17.0) * 5.0;
float cAmp = 0.012 + uExcite * (0.16 + 0.12 * fract(aSeed * 31.0));
transformed.y += max(0.0, sin(uTime * cRate + cPhase)) * cAmp;
`;
const CROWD_COLOR = /* glsl */ `
vec3 crowdHair = mix(vec3(0.03, 0.025, 0.02), vec3(0.32, 0.2, 0.1), fract(aSeed * 13.0));
vColor.xyz = mix(vColor.xyz, aSkin, step(0.5, aPart) * step(aPart, 1.5));
vColor.xyz = mix(vColor.xyz, crowdHair, step(2.5, aPart));
`;

/** Indexed merge of part geometries, tagging each vertex with its part id. */
function mergeParts(parts: [THREE.BufferGeometry, number][]): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const part: number[] = [];
  const index: number[] = [];
  for (const [g, id] of parts) {
    const base = pos.length / 3;
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nrm.push(n.getX(i), n.getY(i), n.getZ(i));
      part.push(id);
    }
    const idx = g.index;
    if (idx) for (let i = 0; i < idx.count; i++) index.push(base + idx.getX(i));
    else for (let i = 0; i < p.count; i++) index.push(base + i);
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  out.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1));
  out.setIndex(index);
  return out;
}

export class Stadium {
  readonly group = new THREE.Group();
  private readonly goals: GoalView[] = [];
  /**
   * Per goal end: the pieces between a camera behind that goal line and the pitch (nets and
   * the header board). The follow camera goes there when a player defends in front of their
   * goal facing up the pitch; they fade so the view stays clear.
   */
  private readonly goalShade: { side: number; mats: THREE.Material[]; k: number }[] = [];
  private readonly crowdUniforms = { uTime: { value: 0 }, uExcite: { value: 0 } };
  private readonly disposables: { dispose(): void }[] = [];
  private excite = 0;
  readonly sun: THREE.DirectionalLight;

  constructor(
    readonly arena: ArenaDims,
    quality: QualityConfig,
    scene: THREE.Scene,
  ) {
    const a = arena;
    const path = perimeter(a);

    // --- Sky, fog
    scene.background = new THREE.Color('#0b1430');
    scene.fog = new THREE.Fog('#0b1430', 90, 280);
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(300, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {},
        vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader:
          'varying vec3 vP; void main(){ float h = clamp(vP.y, -0.1, 1.0); vec3 top = vec3(0.02,0.04,0.12); vec3 hor = vec3(0.16,0.12,0.30); vec3 c = mix(hor, top, smoothstep(0.0, 0.55, h)); float s = step(0.9985, fract(sin(dot(floor(vP.xz*420.0), vec2(12.9898,78.233)))*43758.5453)) * smoothstep(0.15,0.5,h); gl_FragColor = vec4(c + s*0.8, 1.0); }',
      }),
    );
    sky.renderOrder = -10;
    this.add(sky);

    // --- Lights
    // The renderer's environment map adds image-based fill, so the hemisphere stays modest.
    const hemi = new THREE.HemisphereLight('#a9c1ff', '#24331f', 0.6);
    this.group.add(hemi);
    const sun = new THREE.DirectionalLight('#fff3e0', 2.4);
    sun.position.set(-14, 42, -10);
    sun.target.position.set(0, 0, 0);
    sun.castShadow = quality.shadows;
    if (quality.shadows) {
      sun.shadow.mapSize.set(quality.shadowSize, quality.shadowSize);
      const cam = sun.shadow.camera;
      const ext = Math.max(a.halfW, a.halfL) + 6;
      cam.left = -ext;
      cam.right = ext;
      cam.top = ext;
      cam.bottom = -ext;
      cam.near = 5;
      cam.far = 110;
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.03;
      sun.shadow.radius = 2;
    }
    this.sun = sun;
    this.group.add(sun, sun.target);
    const fill = new THREE.DirectionalLight('#9fb8ff', 0.7);
    fill.position.set(18, 25, 22);
    this.group.add(fill);

    // --- Pitch + outer ground
    const pitchW = a.halfW * 2 + 1;
    const pitchL = (a.halfL + a.goalDepth) * 2 + 1;
    // Subdivided (~2.5 m cells) so rings and decals 2 cm above it never lose a depth fight.
    const pitch = new THREE.Mesh(
      new THREE.PlaneGeometry(pitchW, pitchL, Math.ceil(pitchW / 2.5), Math.ceil(pitchL / 2.5)),
      makePitchMaterial(a),
    );
    pitch.rotation.x = -Math.PI / 2;
    pitch.receiveShadow = true;
    this.add(pitch);
    // Ground between the boards and the stands, out past the back wall (stands end ~12.5 m out).
    const outer = new THREE.Mesh(
      groundRing(pitchW / 2, pitchL / 2, 20, 4),
      new THREE.MeshStandardMaterial({ color: '#1c1f26', roughness: 1 }),
    );
    outer.position.y = -0.005;
    outer.receiveShadow = quality.shadows;
    this.add(outer);

    // --- Boards, glass, rail, frame posts
    const adTex = makeAdTexture(BRAND.sponsors);
    this.disposables.push(adTex);
    const panelLen = 7;
    const adsU = 1 / (panelLen * BRAND.sponsors.length);
    const boardsIn = new QuadBuilder();
    const boardsOut = new QuadBuilder();
    const glass = new QuadBuilder();
    const rail = new QuadBuilder();
    for (let i = 0; i < path.length; i++) {
      const p = path[i]!;
      const q = path[(i + 1) % path.length]!;
      const s0 = p.s;
      const s1 = i + 1 < path.length ? q.s : p.s + Math.hypot(q.x - p.x, q.z - p.z);
      const bottomGlass = p.mouth ? a.goalH + 0.9 : BOARD_H;
      if (!p.mouth) {
        // Inner face (faces the pitch: CCW seen from inside).
        // Winding (p, q, qTop, pTop) faces the pitch; u grows to the viewer's right.
        boardsIn.quad(V(p.x, 0, p.z), V(q.x, 0, q.z), V(q.x, BOARD_H, q.z), V(p.x, BOARD_H, p.z), [
          s0 * adsU, 0, s1 * adsU, 0, s1 * adsU, 1, s0 * adsU, 1,
        ]);
        const pox = p.x + p.nx * BOARD_T;
        const poz = p.z + p.nz * BOARD_T;
        const qox = q.x + q.nx * BOARD_T;
        const qoz = q.z + q.nz * BOARD_T;
        boardsOut.quad(V(p.x, BOARD_H, p.z), V(q.x, BOARD_H, q.z), V(qox, BOARD_H, qoz), V(pox, BOARD_H, poz));
        boardsOut.quad(V(qox, 0, qoz), V(pox, 0, poz), V(pox, BOARD_H, poz), V(qox, BOARD_H, qoz));
      }
      glass.quad(V(p.x, bottomGlass, p.z), V(q.x, bottomGlass, q.z), V(q.x, a.wallH, q.z), V(p.x, a.wallH, p.z));
      const ri = 0.05;
      rail.quad(
        V(p.x - p.nx * ri, a.wallH, p.z - p.nz * ri),
        V(q.x - q.nx * ri, a.wallH, q.z - q.nz * ri),
        V(q.x + q.nx * ri, a.wallH, q.z + q.nz * ri),
        V(p.x + p.nx * ri, a.wallH, p.z + p.nz * ri),
      );
    }
    const boardMat = new THREE.MeshStandardMaterial({ map: adTex, roughness: 0.55, metalness: 0.05, emissive: '#ffffff', emissiveMap: adTex, emissiveIntensity: 0.18 });
    const bIn = new THREE.Mesh(boardsIn.build(), boardMat);
    bIn.receiveShadow = quality.shadows;
    this.add(bIn);
    const darkMat = new THREE.MeshStandardMaterial({ color: '#15181f', roughness: 0.7 });
    fadeNearCamera(darkMat);
    this.add(new THREE.Mesh(boardsOut.build(), darkMat));
    const glassMat = new THREE.MeshStandardMaterial({
      color: '#cfe3ff',
      transparent: true,
      opacity: 0.09,
      roughness: 0.05,
      metalness: 0.1,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const glassMesh = new THREE.Mesh(glass.build(), glassMat);
    glassMesh.renderOrder = 2;
    this.add(glassMesh);
    const railMat = new THREE.MeshStandardMaterial({ color: '#c9ced8', roughness: 0.35, metalness: 0.6 });
    fadeNearCamera(railMat);
    this.add(new THREE.Mesh(rail.build(), railMat));
    // Glass frame posts every ~3.5 m (instanced).
    const postGeo = new THREE.BoxGeometry(0.06, a.wallH - BOARD_H, 0.06);
    postGeo.translate(0, BOARD_H + (a.wallH - BOARD_H) / 2, 0);
    const total = path[path.length - 1]!.s + Math.hypot(path[0]!.x - path[path.length - 1]!.x, path[0]!.z - path[path.length - 1]!.z);
    const nPosts = Math.floor(total / 3.5);
    const posts = new THREE.InstancedMesh(postGeo, railMat, nPosts);
    const m4 = new THREE.Matrix4();
    let placed = 0;
    for (let k = 0; k < nPosts; k++) {
      const pp = pointAt(path, (k / nPosts) * total);
      if (Math.abs(pp.z) > a.halfL - 0.01 && Math.abs(pp.x) < a.goalHalfW + 0.2) continue;
      m4.makeTranslation(pp.x, 0, pp.z);
      posts.setMatrixAt(placed++, m4);
    }
    posts.count = placed;
    this.add(posts);

    // --- LED header boards above each goal
    const bannerTex = makeBannerTexture(BRAND.arenaName, BRAND.name);
    this.disposables.push(bannerTex);
    for (const side of [-1, 1]) {
      const w = a.goalHalfW * 2 + 0.6;
      // Own materials (transparent at full opacity) so the board can fade when the camera is behind it.
      const shell = darkMat.clone();
      const face = new THREE.MeshStandardMaterial({ map: bannerTex, emissive: '#ffffff', emissiveMap: bannerTex, emissiveIntensity: 0.9, roughness: 0.4 });
      shell.transparent = face.transparent = true;
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.9, 0.15), [shell, shell, shell, shell, face, shell]);
      m.position.set(0, a.goalH + 0.45, side * (a.halfL + 0.08));
      if (side > 0) m.rotation.y = Math.PI;
      this.add(m);
      this.goalShade.push({ side, mats: [shell, face], k: 0 });
    }

    // --- Goals
    const frameMat = new THREE.MeshStandardMaterial({ color: '#f7f7f7', roughness: 0.3, metalness: 0.25 });
    const backMat = new THREE.MeshStandardMaterial({ color: '#7d8590', roughness: 0.6, metalness: 0.4 });
    fadeNearCamera(backMat);
    const netTex = makeNetTexture();
    this.disposables.push(netTex);
    const netMat = new THREE.MeshStandardMaterial({
      map: netTex,
      color: '#ffffff',
      transparent: true,
      alphaTest: 0.03,
      depthWrite: false,
      side: THREE.DoubleSide,
      roughness: 0.8,
    });
    for (const side of [-1, 1]) {
      const g = new GoalView(a, side, frameMat, backMat, netMat);
      this.goals.push(g);
      this.goalShade.find((sh) => sh.side === side)!.mats.push(...g.fadeMats);
      this.add(g.group);
    }

    // --- Stands (stepped profile swept along the perimeter)
    const stands = new QuadBuilder();
    const seatA = new THREE.Color('#26324d');
    const seatB = new THREE.Color('#1d2740');
    const homeC = new THREE.Color(BRAND.teams[0].primary).multiplyScalar(0.55);
    const awayC = new THREE.Color(BRAND.teams[1].primary).multiplyScalar(0.55);
    const riserC = new THREE.Color('#0f131c');
    const seatColor = (x: number, z: number, row: number): THREE.Color => {
      const end = Math.abs(z) > a.halfL - 1 && Math.abs(x) < a.halfW - 2;
      if (end) return z < 0 ? homeC : awayC;
      return row % 2 ? seatA : seatB;
    };
    for (let i = 0; i < path.length; i++) {
      const p = path[i]!;
      const q = path[(i + 1) % path.length]!;
      for (let k = 0; k < ROWS; k++) {
        const d0 = STAND_GAP + k * ROW_DEPTH;
        const d1 = d0 + ROW_DEPTH;
        const y0 = STAND_BASE + k * ROW_RISE;
        const y1 = y0 + ROW_RISE;
        const P = (pt: PathPoint, d: number, y: number): THREE.Vector3 => V(pt.x + pt.nx * d, y, pt.z + pt.nz * d);
        // Riser (vertical face toward the pitch), then tread.
        stands.quad(P(p, d0, y0), P(q, d0, y0), P(q, d0, y1), P(p, d0, y1), undefined, riserC);
        stands.quad(P(p, d0, y1), P(q, d0, y1), P(q, d1, y1), P(p, d1, y1), undefined, seatColor(p.x, p.z, k));
      }
      // Front wall of the stands (below the first row) and back wall.
      const P = (pt: PathPoint, d: number, y: number): THREE.Vector3 => V(pt.x + pt.nx * d, y, pt.z + pt.nz * d);
      stands.quad(P(p, STAND_GAP, 0), P(q, STAND_GAP, 0), P(q, STAND_GAP, STAND_BASE), P(p, STAND_GAP, STAND_BASE), undefined, riserC);
      const dBack = STAND_GAP + ROWS * ROW_DEPTH;
      const yTop = STAND_BASE + ROWS * ROW_RISE;
      stands.quad(P(p, dBack, yTop), P(q, dBack, yTop), P(q, dBack, yTop + 2.4), P(p, dBack, yTop + 2.4), undefined, riserC);
    }
    const standMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide });
    this.add(new THREE.Mesh(stands.build(), standMat));

    // --- Canopy roof + light ring
    const roof = new QuadBuilder();
    const ring = new QuadBuilder();
    const dIn = STAND_GAP + 1.5;
    const dOut = STAND_GAP + ROWS * ROW_DEPTH + 0.5;
    const yRoofIn = STAND_BASE + ROWS * ROW_RISE + 5.5;
    const yRoofOut = STAND_BASE + ROWS * ROW_RISE + 2.4;
    for (let i = 0; i < path.length; i++) {
      const p = path[i]!;
      const q = path[(i + 1) % path.length]!;
      const P = (pt: PathPoint, d: number, y: number): THREE.Vector3 => V(pt.x + pt.nx * d, y, pt.z + pt.nz * d);
      roof.quad(P(p, dIn, yRoofIn), P(q, dIn, yRoofIn), P(q, dOut, yRoofOut), P(p, dOut, yRoofOut));
      ring.quad(P(q, dIn, yRoofIn - 0.16), P(p, dIn, yRoofIn - 0.16), P(p, dIn, yRoofIn), P(q, dIn, yRoofIn));
    }
    this.add(new THREE.Mesh(roof.build(), new THREE.MeshStandardMaterial({ color: '#2a3550', roughness: 0.75, metalness: 0.2, side: THREE.DoubleSide })));
    this.add(
      new THREE.Mesh(
        ring.build(),
        new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#e8f1ff', emissiveIntensity: 1.6, side: THREE.DoubleSide }),
      ),
    );
    // Floodlight halos along the ring: additive soft sprites, so the lights glow even
    // without the bloom pass on lower quality settings.
    {
      const total = path[path.length - 1]!.s + Math.hypot(path[0]!.x - path[path.length - 1]!.x, path[0]!.z - path[path.length - 1]!.z);
      const n = Math.floor(total / 5.5);
      const glow: number[] = [];
      for (let k = 0; k < n; k++) {
        const pp = pointAt(path, (k + 0.5) * (total / n));
        glow.push(pp.x + pp.nx * (dIn + 0.05), yRoofIn - 0.12, pp.z + pp.nz * (dIn + 0.05));
      }
      const gg = new THREE.BufferGeometry();
      gg.setAttribute('position', new THREE.Float32BufferAttribute(glow, 3));
      const dot = makeSoftDot();
      this.disposables.push(dot);
      const halos = new THREE.Points(
        gg,
        new THREE.PointsMaterial({
          map: dot,
          color: '#dce8ff',
          size: 3.4,
          sizeAttenuation: true,
          transparent: true,
          opacity: 0.55,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          fog: false,
        }),
      );
      halos.renderOrder = 2;
      this.add(halos);
    }

    // --- Crowd (instanced voxel spectators, bob in the vertex shader)
    this.buildCrowd(path, quality.crowdDensity);
  }

  private add(o: THREE.Object3D): void {
    this.group.add(o);
  }

  private buildCrowd(path: PathPoint[], density: number): void {
    // ~90 triangles per spectator (thousands are drawn in one instanced call).
    const torso = new THREE.CylinderGeometry(0.17, 0.2, 0.52, 6, 1, false);
    torso.scale(1, 1, 0.8);
    torso.translate(0, 0.32, 0);
    const head = new THREE.SphereGeometry(0.105, 6, 4);
    head.translate(0, 0.73, 0.01);
    const hair = new THREE.SphereGeometry(0.112, 6, 2, 0, Math.PI * 2, 0, Math.PI * 0.42);
    hair.translate(0, 0.738, -0.006);
    const armL = new THREE.CylinderGeometry(0.045, 0.038, 0.42, 4, 1, true);
    armL.translate(0.205, 0.55 - 0.21, 0);
    const armR = armL.clone();
    armR.translate(-0.41, 0, 0);
    const geo = mergeParts([[torso, 0], [head, 1], [hair, 3], [armL, 2], [armR, 2]]);
    const total = path[path.length - 1]!.s + Math.hypot(path[0]!.x - path[path.length - 1]!.x, path[0]!.z - path[path.length - 1]!.z);
    const spacing = 0.62;
    const perRow = Math.floor(total / spacing);
    const spots: { x: number; y: number; z: number; yaw: number }[] = [];
    let seed = 1234567;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let k = 0; k < ROWS; k++) {
      const d = STAND_GAP + (k + 0.55) * ROW_DEPTH;
      const y = STAND_BASE + (k + 1) * ROW_RISE;
      for (let j = 0; j < perRow; j++) {
        if (rand() > density * (0.75 + 0.25 * (1 - k / ROWS))) continue;
        const pp = pointAt(path, (j + (k % 2) * 0.5) * spacing);
        spots.push({ x: pp.x + pp.nx * d, y, z: pp.z + pp.nz * d, yaw: Math.atan2(-pp.nx, -pp.nz) });
      }
    }
    const mat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.crowdUniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + CROWD_DECL)
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n' + CROWD_NORMAL)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + CROWD_VERT)
        .replace('#include <color_vertex>', '#include <color_vertex>\n' + CROWD_COLOR);
    };
    mat.customProgramCacheKey = () => 'crowd-v2';
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, spots.length));
    const seeds = new Float32Array(Math.max(1, spots.length));
    const skins = new Float32Array(Math.max(1, spots.length) * 3);
    const skinTones = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac', '#a0673c', '#5c3a21'].map((h) => new THREE.Color(h));
    const palette = ['#e8e8e8', '#202020', '#c0392b', '#2c3e50', '#f1c40f', '#8e44ad', '#16a085', '#d35400', '#7f8c8d', '#2980b9'];
    const c = new THREE.Color();
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3(1, 1, 1);
    const home = new THREE.Color(BRAND.teams[0].primary);
    const away = new THREE.Color(BRAND.teams[1].primary);
    spots.forEach((sp, i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), sp.yaw + (rand() - 0.5) * 0.4);
      const sc = 0.9 + rand() * 0.2;
      s.set(sc, sc, sc);
      m4.compose(new THREE.Vector3(sp.x, sp.y, sp.z), q, s);
      mesh.setMatrixAt(i, m4);
      const r = rand();
      if (r < 0.35) c.copy(sp.z < 0 ? home : away);
      else if (r < 0.45) c.copy(sp.z < 0 ? away : home);
      else c.set(palette[Math.floor(rand() * palette.length)]!);
      c.multiplyScalar(0.7 + rand() * 0.4);
      mesh.setColorAt(i, c);
      seeds[i] = rand();
      const sk = skinTones[Math.floor(rand() * skinTones.length)]!;
      skins[i * 3] = sk.r;
      skins[i * 3 + 1] = sk.g;
      skins[i * 3 + 2] = sk.b;
    });
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    geo.setAttribute('aSkin', new THREE.InstancedBufferAttribute(skins, 3));
    mesh.count = spots.length;
    mesh.frustumCulled = false;
    this.add(mesh);
  }

  netHit(goal: number, x: number, y: number, speed: number): void {
    this.goals[goal === 0 ? 0 : 1]?.hit(x, y, speed);
  }

  /** excitement 0..1 (ball near goals, shots, goals). `cam` is the camera position, for see-through goal ends. */
  update(dt: number, time: number, excitement: number, cam?: { x: number; z: number }): void {
    this.excite += (excitement - this.excite) * Math.min(1, dt * (excitement > this.excite ? 6 : 1.2));
    this.crowdUniforms.uTime.value = time;
    this.crowdUniforms.uExcite.value = this.excite;
    for (const g of this.goals) g.update(dt);
    const a = this.arena;
    for (const sh of this.goalShade) {
      // Fade by how close the camera is to this goal (the box from the posts back to the rear
      // net): fully see-through within 2.5 m, solid again from 4.5 m. A keeper's camera, or
      // any camera behind the line or beside a post, sits that close; a striker's never does.
      let want = 0;
      if (cam !== undefined) {
        const inFront = a.halfL - cam.z * sh.side; // > 0: on the pitch side of the goal line
        const wide = Math.max(0, Math.abs(cam.x) - a.goalHalfW);
        const d = Math.hypot(Math.max(0, inFront), wide);
        want = 1 - smooth01((d - 2.5) / 2);
      }
      if (Math.abs(sh.k - want) < 1e-3) {
        if (sh.k === want) continue;
        sh.k = want;
      } else sh.k = want > sh.k ? Math.min(want, sh.k + dt * 8) : Math.max(want, sh.k - dt * 4);
      for (const m of sh.mats) m.opacity = 1 - 0.94 * sh.k;
    }
  }

  dispose(): void {
    this.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const m = mesh.material as THREE.Material | THREE.Material[] | undefined;
      const mats = Array.isArray(m) ? m : m ? [m] : [];
      for (const x of mats) {
        const map = (x as THREE.MeshStandardMaterial).map;
        if (map && !this.disposables.includes(map)) map.dispose();
        x.dispose();
      }
    });
    for (const d of this.disposables) d.dispose();
    this.group.removeFromParent();
  }
}

function pointAt(path: PathPoint[], s: number): PathPoint {
  const last = path[path.length - 1]!;
  const total = last.s + Math.hypot(path[0]!.x - last.x, path[0]!.z - last.z);
  s = ((s % total) + total) % total;
  for (let i = 0; i < path.length; i++) {
    const p = path[i]!;
    const q = path[(i + 1) % path.length]!;
    const s1 = i + 1 < path.length ? q.s : total;
    if (s <= s1) {
      const t = (s - p.s) / Math.max(1e-6, s1 - p.s);
      const nx = p.nx + (q.nx - p.nx) * t;
      const nz = p.nz + (q.nz - p.nz) * t;
      const nl = Math.hypot(nx, nz) || 1;
      return { x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t, nx: nx / nl, nz: nz / nl, s, mouth: p.mouth };
    }
  }
  return path[0]!;
}
