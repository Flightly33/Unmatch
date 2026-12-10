// Ball visuals: procedural panel pattern (Voronoi of the 32 truncated-icosahedron panel
// centres, computed in the fragment shader), spin-driven rotation, a speed trail, and a
// ground ring that grows with height so aerial balls are easy to read for volleys.

import * as THREE from 'three';
import { BALL } from '../../sim';
import { makeSoftDot } from './textures';

const PHI = (1 + Math.sqrt(5)) / 2;

function panelCentres(): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  // 12 pentagon centres (icosahedron vertices).
  for (const a of [-1, 1])
    for (const b of [-1, 1]) {
      out.push(new THREE.Vector3(0, a, b * PHI), new THREE.Vector3(a, b * PHI, 0), new THREE.Vector3(b * PHI, 0, a));
    }
  // 20 hexagon centres: face centres of that icosahedron (its dual dodecahedron).
  for (const a of [-1, 1])
    for (const b of [-1, 1])
      for (const c of [-1, 1]) out.push(new THREE.Vector3(a, b, c));
  for (const a of [-1, 1])
    for (const b of [-1, 1]) {
      out.push(
        new THREE.Vector3(0, a * PHI, b / PHI),
        new THREE.Vector3(a / PHI, 0, b * PHI),
        new THREE.Vector3(a * PHI, b / PHI, 0),
      );
    }
  return out.map((v) => v.normalize());
}

const BALL_DECL = /* glsl */ `
uniform vec3 uPanels[32];
varying vec3 vObjN;
`;

const BALL_FRAG = /* glsl */ `
{
  vec3 n = normalize(vObjN);
  float d1 = -2.0; float d2 = -2.0; int i1 = 0;
  for (int i = 0; i < 32; i++) {
    float d = dot(n, uPanels[i]);
    if (d > d1) { d2 = d1; d1 = d; i1 = i; } else if (d > d2) { d2 = d; }
  }
  float seam = 1.0 - smoothstep(0.0, 0.012 + fwidth(d1 - d2), d1 - d2);
  vec3 base = i1 < 12 ? vec3(0.05, 0.08, 0.16) : vec3(0.93, 0.94, 0.96);
  // Accent stripe inside pentagons for an original look.
  if (i1 < 12 && d1 > 0.985) base = vec3(0.1, 0.85, 1.0);
  diffuseColor.rgb = mix(base, vec3(0.25), seam * 0.85);
}
`;

const TRAIL_N = 26;

export class BallView {
  readonly group = new THREE.Group();
  readonly mesh: THREE.Mesh;
  private readonly trail: THREE.Mesh;
  private readonly trailPos: Float32Array;
  private readonly trailAlpha: Float32Array;
  private readonly history: THREE.Vector3[] = [];
  private readonly ring: THREE.Mesh;
  private readonly blob: THREE.Mesh;
  private readonly q = new THREE.Quaternion();
  private readonly dq = new THREE.Quaternion();
  private readonly axis = new THREE.Vector3();
  private trailFade = 0;

  constructor() {
    const R = BALL.radius;
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0 });
    const panels = panelCentres();
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPanels = { value: panels };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vObjN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjN = normal;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + BALL_DECL)
        .replace('#include <color_fragment>', '#include <color_fragment>\n' + BALL_FRAG);
    };
    mat.customProgramCacheKey = () => 'ball-v1';
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(R, 40, 24), mat);
    this.mesh.castShadow = true;
    this.group.add(this.mesh);

    // Trail: a camera-agnostic ribbon (vertical + horizontal width blend), additive.
    this.trailPos = new Float32Array(TRAIL_N * 2 * 3);
    this.trailAlpha = new Float32Array(TRAIL_N * 2);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('alpha', new THREE.BufferAttribute(this.trailAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let i = 0; i < TRAIL_N - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    geo.setIndex(idx);
    this.trail = new THREE.Mesh(
      geo,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: { uColor: { value: new THREE.Color('#9fe8ff') } },
        vertexShader:
          'attribute float alpha; varying float vA; void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: 'uniform vec3 uColor; varying float vA; void main(){ gl_FragColor = vec4(uColor * vA, vA); }',
      }),
    );
    this.trail.frustumCulled = false;
    this.group.add(this.trail);

    const dot = makeSoftDot();
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.34, 0.42, 40),
      new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0, depthWrite: false }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.renderOrder = 1;
    this.group.add(this.ring);
    this.blob = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: dot, color: '#000000', transparent: true, opacity: 0.5, depthWrite: false }),
    );
    this.blob.rotation.x = -Math.PI / 2;
    this.group.add(this.blob);
  }

  /** Blob shadow only when real shadows are off. */
  setShadowMode(realShadows: boolean): void {
    this.blob.visible = !realShadows;
  }

  update(
    x: number,
    y: number,
    z: number,
    spinX: number,
    spinY: number,
    spinZ: number,
    speed: number,
    dt: number,
    held: boolean,
  ): void {
    this.mesh.position.set(x, y, z);
    // Integrate visual rotation from angular velocity (rad/s, world frame).
    const w = Math.hypot(spinX, spinY, spinZ);
    if (w > 1e-3 && dt > 0) {
      this.axis.set(spinX / w, spinY / w, spinZ / w);
      this.dq.setFromAxisAngle(this.axis, w * dt);
      this.q.premultiply(this.dq);
      this.mesh.quaternion.copy(this.q);
    }

    // Trail history (render-rate).
    const h = this.history;
    const fast = speed > 15 && !held;
    this.trailFade += ((fast ? 1 : 0) - this.trailFade) * Math.min(1, dt * (fast ? 10 : 3));
    const last = h[0];
    if (!last || last.distanceToSquared(this.mesh.position) > 0.0004) {
      h.unshift(last && h.length >= TRAIL_N ? h.pop()!.copy(this.mesh.position) : this.mesh.position.clone());
      if (h.length > TRAIL_N) h.length = TRAIL_N;
    }
    for (let i = 0; i < TRAIL_N; i++) {
      const p = h[Math.min(i, h.length - 1)] ?? this.mesh.position;
      const t = i / (TRAIL_N - 1);
      const width = BALL.radius * 0.8 * (1 - t);
      this.trailPos.set([p.x, p.y + width, p.z], i * 6);
      this.trailPos.set([p.x, p.y - width, p.z], i * 6 + 3);
      const a = (1 - t) * (1 - t) * 0.55 * this.trailFade;
      this.trailAlpha[i * 2] = a;
      this.trailAlpha[i * 2 + 1] = a;
    }
    const g = this.trail.geometry;
    g.attributes.position!.needsUpdate = true;
    g.attributes.alpha!.needsUpdate = true;
    this.trail.visible = this.trailFade > 0.02;

    // Ground ring for aerial balls.
    const air = Math.max(0, y - 0.6);
    const ringMat = this.ring.material as THREE.MeshBasicMaterial;
    ringMat.opacity = held ? 0 : Math.min(0.55, air * 0.35);
    this.ring.visible = ringMat.opacity > 0.01;
    this.ring.position.set(x, 0.03, z);
    const rs = 1 + Math.min(2.2, air * 0.25);
    this.ring.scale.set(rs, rs, rs);

    this.blob.position.set(x, 0.02, z);
    const bs = 0.5 + y * 0.12;
    this.blob.scale.set(bs, bs, bs);
    (this.blob.material as THREE.MeshBasicMaterial).opacity = Math.max(0.08, 0.5 - y * 0.06);
  }

  /** Clear the trail (teleports: kickoff resets, respawns). */
  resetTrail(): void {
    this.history.length = 0;
    this.trailFade = 0;
  }
}
