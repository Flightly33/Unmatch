// Loft geometry: a surface swept through cross-sections (ellipses or superellipses) placed
// along an axis. Used to sculpt the athlete's torso, limbs, head, hair and boots from a few
// numbers per section, with texture coordinates suited to painted kits and faces.
//
// Cross-section parameter: u in [0, 1) runs around the section with u = 0.25 at the front
// (+Z for a Y loft, +Y for a Z loft), increasing toward +X there, so text painted left to
// right on a texture reads correctly from outside. The texture seam (u = 0/1) is on the -X
// side. v runs along the axis (v0 at the first ring, v1 at the last).

import * as THREE from 'three';

export interface Ring {
  /** Position along the loft axis. */
  t: number;
  /** Half-extent along X. */
  a: number;
  /** Half-extent along the other cross axis (Z for a Y loft, Y for a Z loft). */
  b: number;
  /** Section centre offset along X. */
  ca?: number;
  /** Section centre offset along the other cross axis. */
  cb?: number;
}

export interface LoftOptions {
  axis?: 'y' | 'z';
  segments?: number;
  /** Superellipse exponent: 2 = ellipse, larger = boxier. */
  exponent?: number;
  v0?: number;
  v1?: number;
}

const shape = (c: number, n: number): number => Math.sign(c) * Math.abs(c) ** (2 / n);

/** Interpolated section at axis position t (rings sorted by t). */
export function sectionAt(rings: readonly Ring[], t: number): Required<Ring> {
  let i = 0;
  while (i < rings.length - 2 && rings[i + 1]!.t < t) i++;
  const r0 = rings[i]!;
  const r1 = rings[i + 1] ?? r0;
  const span = r1.t - r0.t;
  const k = span > 1e-9 ? Math.min(1, Math.max(0, (t - r0.t) / span)) : 0;
  const s = k * k * (3 - 2 * k); // smooth between rings
  const lerp = (x: number, y: number): number => x + (y - x) * s;
  return { t, a: lerp(r0.a, r1.a), b: lerp(r0.b, r1.b), ca: lerp(r0.ca ?? 0, r1.ca ?? 0), cb: lerp(r0.cb ?? 0, r1.cb ?? 0) };
}

/** Point on a section at angle parameter u (see the header for the convention). */
export function sectionPoint(r: Required<Ring>, u: number, n = 2, axis: 'y' | 'z' = 'y', out = new THREE.Vector3()): THREE.Vector3 {
  const phi = u * Math.PI * 2 - Math.PI / 2;
  const x = r.ca + r.a * shape(Math.sin(phi), n);
  const w = r.cb + r.b * shape(Math.cos(phi), n);
  return axis === 'y' ? out.set(x, r.t, w) : out.set(x, w, r.t);
}

/**
 * Builds the swept surface. Rings with a = b = 0 close the surface to a point (pole); open
 * ends are left open (hidden inside a neighbouring part). Normals are smoothed across the
 * texture seam and at poles.
 */
export function loft(rings: readonly Ring[], opts: LoftOptions = {}): THREE.BufferGeometry {
  const axis = opts.axis ?? 'y';
  const seg = opts.segments ?? 12;
  const n = opts.exponent ?? 2;
  const v0 = opts.v0 ?? 0;
  const v1 = opts.v1 ?? 1;
  const t0 = rings[0]!.t;
  const t1 = rings[rings.length - 1]!.t;
  const cols = seg + 1;
  const pos: number[] = [];
  const uv: number[] = [];
  const p = new THREE.Vector3();
  for (const r of rings) {
    const full: Required<Ring> = { t: r.t, a: r.a, b: r.b, ca: r.ca ?? 0, cb: r.cb ?? 0 };
    for (let j = 0; j < cols; j++) {
      const u = j / seg;
      sectionPoint(full, u, n, axis, p);
      pos.push(p.x, p.y, p.z);
      uv.push(u, v0 + ((r.t - t0) / (t1 - t0 || 1)) * (v1 - v0));
    }
  }
  const index: number[] = [];
  // Rings ascending along +Y wind outward as (a, b, c); along +Z the handedness flips.
  const flip = axis === 'z';
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = a + cols + 1;
      const d = a + cols;
      if (flip) index.push(a, c, b, a, d, c);
      else index.push(a, b, c, a, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  const nrm = g.getAttribute('normal') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const w = new THREE.Vector3();
  rings.forEach((r, i) => {
    const base = i * cols;
    if (r.a === 0 && r.b === 0) {
      // Pole: every vertex shares the averaged normal.
      v.set(0, 0, 0);
      for (let j = 0; j < seg; j++) v.add(w.fromBufferAttribute(nrm, base + j));
      v.normalize();
      for (let j = 0; j < cols; j++) nrm.setXYZ(base + j, v.x, v.y, v.z);
    } else {
      v.fromBufferAttribute(nrm, base).add(w.fromBufferAttribute(nrm, base + seg)).normalize();
      nrm.setXYZ(base, v.x, v.y, v.z);
      nrm.setXYZ(base + seg, v.x, v.y, v.z);
    }
  });
  nrm.needsUpdate = true;
  return g;
}
