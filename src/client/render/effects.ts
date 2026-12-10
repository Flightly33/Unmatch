// Pooled GPU particles (one Points draw call): turf puffs on kicks and slides, sparks on
// post hits, confetti for goals, blue streaks at the legs during a Surge.

import * as THREE from 'three';
import { makeSoftDot } from './textures';

const MAX = 900;

export class Effects {
  readonly points: THREE.Points;
  private readonly pos = new Float32Array(MAX * 3);
  private readonly vel = new Float32Array(MAX * 3);
  private readonly col = new Float32Array(MAX * 3);
  private readonly size = new Float32Array(MAX);
  private readonly life = new Float32Array(MAX);
  private readonly maxLife = new Float32Array(MAX);
  private readonly drag = new Float32Array(MAX);
  private readonly grav = new Float32Array(MAX);
  private readonly alpha = new Float32Array(MAX);
  private next = 0;
  private readonly c = new THREE.Color();

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uMap: { value: makeSoftDot() }, uScale: { value: 600 } },
      vertexShader: /* glsl */ `
        attribute float size; attribute float alpha; attribute vec3 color;
        varying vec3 vC; varying float vA; uniform float uScale;
        void main() {
          vC = color; vA = alpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * uScale / max(0.1, -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap; varying vec3 vC; varying float vA;
        void main() {
          vec4 t = texture2D(uMap, gl_PointCoord);
          if (t.a * vA < 0.02) discard;
          gl_FragColor = vec4(vC, t.a * vA);
        }`,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
  }

  setViewportHeight(px: number): void {
    (this.points.material as THREE.ShaderMaterial).uniforms.uScale!.value = px * 0.9;
  }

  private spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    color: THREE.Color,
    size: number,
    life: number,
    drag: number,
    grav: number,
  ): void {
    const i = this.next;
    this.next = (this.next + 1) % MAX;
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.col[i * 3] = color.r;
    this.col[i * 3 + 1] = color.g;
    this.col[i * 3 + 2] = color.b;
    this.size[i] = size;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.drag[i] = drag;
    this.grav[i] = grav;
  }

  turf(x: number, z: number, strength: number): void {
    const n = Math.round(6 + strength * 10);
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2;
      const s = 0.6 + Math.random() * 2.2 * strength;
      this.c.setHSL(0.27 + Math.random() * 0.05, 0.5, 0.25 + Math.random() * 0.15);
      this.spawn(x, 0.06, z, Math.cos(a) * s, 1 + Math.random() * 2.5 * strength, Math.sin(a) * s, this.c, 0.05 + Math.random() * 0.04, 0.5 + Math.random() * 0.4, 1.5, 9);
    }
    for (let k = 0; k < 3; k++) {
      this.c.setRGB(0.55, 0.52, 0.45);
      this.spawn(x, 0.1, z, (Math.random() - 0.5) * 1.2, 0.4 + Math.random() * 0.4, (Math.random() - 0.5) * 1.2, this.c, 0.35 + Math.random() * 0.25, 0.7, 2.5, -0.2);
    }
  }

  sparks(x: number, y: number, z: number): void {
    for (let k = 0; k < 14; k++) {
      this.c.setRGB(1, 0.95, 0.75);
      this.spawn(x, y, z, (Math.random() - 0.5) * 7, Math.random() * 5, (Math.random() - 0.5) * 7, this.c, 0.06, 0.35 + Math.random() * 0.2, 2, 12);
    }
  }

  /**
   * Surge streak: electric-blue motes shed from a boot. They keep a little of the runner's
   * velocity and fall behind, drawing a short trail at the legs.
   */
  streak(x: number, y: number, z: number, vx: number, vz: number, strength: number): void {
    const hue = 0.53 + Math.random() * 0.06;
    this.c.setHSL(hue, 1, 0.55 + Math.random() * 0.25);
    const j = 0.35;
    this.spawn(
      x + (Math.random() - 0.5) * 0.08,
      y + Math.random() * 0.06,
      z + (Math.random() - 0.5) * 0.08,
      vx * 0.18 + (Math.random() - 0.5) * j,
      0.25 + Math.random() * 0.5,
      vz * 0.18 + (Math.random() - 0.5) * j,
      this.c,
      0.045 + 0.04 * strength * Math.random(),
      0.22 + Math.random() * 0.14,
      3.5,
      -0.4,
    );
  }

  /** Surge start: a flat ring of blue sparks bursting out along the turf. */
  surgeRing(x: number, z: number, strength: number): void {
    const n = Math.round(14 + 14 * strength);
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + Math.random() * 0.2;
      const sp = 2.2 + Math.random() * 1.6 * strength;
      this.c.setHSL(0.54 + Math.random() * 0.05, 1, 0.6 + Math.random() * 0.2);
      this.spawn(x, 0.05, z, Math.cos(a) * sp, 0.3 + Math.random() * 0.4, Math.sin(a) * sp, this.c, 0.05 + Math.random() * 0.03, 0.28 + Math.random() * 0.12, 5, 1);
    }
  }

  confetti(x: number, y: number, z: number, colors: string[]): void {
    for (let k = 0; k < 220; k++) {
      this.c.set(colors[k % colors.length]!);
      const a = Math.random() * Math.PI * 2;
      const s = 2 + Math.random() * 7;
      this.spawn(x + (Math.random() - 0.5) * 3, y, z + (Math.random() - 0.5) * 2, Math.cos(a) * s, 6 + Math.random() * 9, Math.sin(a) * s, this.c, 0.09 + Math.random() * 0.06, 2.5 + Math.random() * 1.5, 1.2, 4);
    }
  }

  update(dt: number): void {
    for (let i = 0; i < MAX; i++) {
      if (this.life[i]! <= 0) {
        this.alpha[i] = 0;
        continue;
      }
      this.life[i] = this.life[i]! - dt;
      const d = Math.exp(-this.drag[i]! * dt);
      this.vel[i * 3] = this.vel[i * 3]! * d;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1]! * d - this.grav[i]! * dt;
      this.vel[i * 3 + 2] = this.vel[i * 3 + 2]! * d;
      this.pos[i * 3] = this.pos[i * 3]! + this.vel[i * 3]! * dt;
      this.pos[i * 3 + 1] = Math.max(0.02, this.pos[i * 3 + 1]! + this.vel[i * 3 + 1]! * dt);
      this.pos[i * 3 + 2] = this.pos[i * 3 + 2]! + this.vel[i * 3 + 2]! * dt;
      const t = this.life[i]! / this.maxLife[i]!;
      this.alpha[i] = Math.min(1, t * 2.5);
    }
    const g = this.points.geometry;
    g.attributes.position!.needsUpdate = true;
    g.attributes.color!.needsUpdate = true;
    g.attributes.size!.needsUpdate = true;
    g.attributes.alpha!.needsUpdate = true;
  }
}
