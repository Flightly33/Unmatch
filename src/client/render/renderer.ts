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
    this.resize();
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
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.5, 0.86);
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
