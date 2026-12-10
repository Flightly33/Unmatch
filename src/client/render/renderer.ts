// WebGL renderer, scene, camera and post-processing with quality presets and adaptive
// resolution (render scale drops when frames run long, recovers when there is headroom).

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { QualityPreset, Settings } from '../settings';

export interface QualityConfig {
  pixelRatioCap: number;
  shadows: boolean;
  shadowSize: number;
  bloom: boolean;
  /** Fraction of stand seats that get a spectator. */
  crowdDensity: number;
  msaa: number;
}

export const QUALITY: Record<QualityPreset, QualityConfig> = {
  low: { pixelRatioCap: 1, shadows: false, shadowSize: 512, bloom: false, crowdDensity: 0.35, msaa: 0 },
  medium: { pixelRatioCap: 1.5, shadows: true, shadowSize: 1024, bloom: false, crowdDensity: 0.7, msaa: 0 },
  high: { pixelRatioCap: 2, shadows: true, shadowSize: 2048, bloom: true, crowdDensity: 1, msaa: 4 },
};

export class Renderer {
  readonly gl: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  quality: QualityConfig = QUALITY.medium;
  preset: QualityPreset = 'medium';

  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private width = 1;
  private height = 1;
  /** Dynamic resolution multiplier (adaptive), applied on top of the preset's pixel ratio. */
  private scale = 1;
  private manualScale = 1;
  private autoRes = true;
  private frameAvg = 16.7;
  private sinceAdjust = 0;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.gl = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.gl.outputColorSpace = THREE.SRGBColorSpace;
    this.gl.toneMapping = THREE.ACESFilmicToneMapping;
    this.gl.toneMappingExposure = 1.05;
    this.gl.shadowMap.type = THREE.PCFShadowMap;
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.1, 400);
    this.scene.add(this.camera);
    this.scene.environment = this.makeEnvironment();
    this.scene.environmentIntensity = 0.55;
    this.resize();
  }

  /**
   * Image-based lighting for a floodlit night arena: a dark sky dome, a bright ring of
   * canopy lights and green bounce light from the pitch, prefiltered once with PMREM.
   * Gives boots, ball, skin and kit fabric believable highlights at no per-frame cost.
   */
  private makeEnvironment(): THREE.Texture {
    const env = new THREE.Scene();
    const dome = new THREE.SphereGeometry(10, 32, 16);
    const colors: number[] = [];
    const pos = dome.getAttribute('position');
    const top = new THREE.Color('#0d1838');
    const horizon = new THREE.Color('#36406e');
    const ground = new THREE.Color('#1d4a22');
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 10;
      if (y >= 0) c.copy(horizon).lerp(top, Math.min(1, y / 0.6));
      else c.copy(horizon).lerp(ground, Math.min(1, -y / 0.25));
      colors.push(c.r, c.g, c.b);
    }
    dome.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    env.add(new THREE.Mesh(dome, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
    // Canopy light ring (HDR white) and a few hot spots for sharper speculars.
    const ring = new THREE.Mesh(new THREE.TorusGeometry(8.6, 0.32, 8, 64), new THREE.MeshBasicMaterial({ color: new THREE.Color(7, 7.4, 8) }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 3.6;
    env.add(ring);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      const spot = new THREE.Mesh(new THREE.SphereGeometry(0.55, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 14, 15) }));
      spot.position.set(Math.cos(a) * 8.2, 4.4, Math.sin(a) * 8.2);
      env.add(spot);
    }
    const pmrem = new THREE.PMREMGenerator(this.gl);
    const tex = pmrem.fromScene(env, 0.02).texture;
    pmrem.dispose();
    env.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    });
    return tex;
  }

  applySettings(s: Settings): void {
    this.preset = s.quality;
    this.quality = QUALITY[s.quality];
    this.autoRes = s.autoResolution;
    this.manualScale = s.renderScale;
    if (!this.autoRes) this.scale = this.manualScale;
    this.gl.shadowMap.enabled = this.quality.shadows;
    this.gl.shadowMap.needsUpdate = true;
    this.camera.fov = s.fov;
    this.camera.updateProjectionMatrix();
    this.setupComposer();
    this.resize();
  }

  private setupComposer(): void {
    this.composer?.dispose();
    this.composer = null;
    this.bloomPass = null;
    if (!this.quality.bloom) return;
    const rt = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: this.quality.msaa,
    });
    const composer = new EffectComposer(this.gl, rt);
    composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.5, 0.93);
    composer.addPass(this.bloomPass);
    composer.addPass(new OutputPass());
    this.composer = composer;
  }

  resize(): void {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.width = w;
    this.height = h;
    const pr = Math.min(window.devicePixelRatio || 1, this.quality.pixelRatioCap) * this.scale;
    this.gl.setPixelRatio(pr);
    this.gl.setSize(w, h, false);
    if (this.composer) {
      this.composer.setPixelRatio(pr);
      this.composer.setSize(w, h);
    }
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  get size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  get renderScale(): number {
    return this.scale;
  }

  render(): void {
    if (this.composer) this.composer.render();
    else this.gl.render(this.scene, this.camera);
  }

  /** Feed real frame times; nudges the render scale toward a steady 60 fps. */
  adapt(frameMs: number): void {
    if (!this.autoRes) return;
    this.frameAvg += (Math.min(frameMs, 100) - this.frameAvg) * 0.05;
    this.sinceAdjust += frameMs;
    if (this.sinceAdjust < 1500) return;
    let next = this.scale;
    if (this.frameAvg > 19.5) next = Math.max(0.55, this.scale - 0.1);
    else if (this.frameAvg < 14.5) next = Math.min(1, this.scale + 0.05);
    if (next !== this.scale) {
      this.scale = next;
      this.sinceAdjust = 0;
      this.resize();
    } else {
      this.sinceAdjust = 1000;
    }
  }

  /** Compile every material in the scene up front to avoid first-use hitches. */
  warmup(): void {
    this.gl.compile(this.scene, this.camera);
  }
}

/** True when a WebGL2 context can be created (the game requires it). */
export function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!c.getContext('webgl2');
  } catch {
    return false;
  }
}
