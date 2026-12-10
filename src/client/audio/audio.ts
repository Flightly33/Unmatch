// Web Audio engine. Kicks, touches, ground and wall bounces and the crowd bed use recorded
// CC0 samples (found through Openverse, see public/sfx/CREDITS.md) once they have loaded;
// everything else (post pings, net swishes, whistles, countdown beeps, goal roars, UI clicks)
// is synthesized, and so is every sampled sound until its file arrives or if it fails to.
// Simple stereo panning and distance attenuation relative to the camera.

import { loadSampleBank, type SampleBank, type SampleName } from './samples';

export interface Listener {
  x: number;
  z: number;
  /** Camera heading (yaw 0 = +Z). */
  yaw: number;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private crowdGain!: GainNode;
  private crowdFilter!: BiquadFilterNode;
  private noise!: AudioBuffer;
  private crowdLevel = 0;
  private listener: Listener = { x: 0, z: 0, yaw: 0 };
  private volumes = { master: 0.8, sfx: 0.9, crowd: 0.6 };
  private crowdRunning = false;
  private bank: SampleBank = {};
  private bankRequested = false;
  private lastVariant: Partial<Record<SampleName, number>> = {};
  private crowdBedGain!: GainNode;
  private crowdBed: AudioBufferSourceNode | null = null;
  /** Extra crowd-bed level after a goal; decays back to zero. */
  private swell = 0;
  /** Base URL of the sample files (Vite's base, so it works from any folder). */
  sampleBase = `${import.meta.env.BASE_URL}sfx/`;

  /** Must be called from a user gesture (browsers block autoplay). */
  unlock(): void {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      this.ctx = ctx;
      this.master = ctx.createGain();
      this.master.connect(ctx.destination);
      this.sfx = ctx.createGain();
      this.sfx.connect(this.master);
      this.crowdGain = ctx.createGain();
      this.crowdGain.gain.value = 0;
      this.crowdFilter = ctx.createBiquadFilter();
      this.crowdFilter.type = 'bandpass';
      this.crowdFilter.frequency.value = 700;
      this.crowdFilter.Q.value = 0.5;
      this.crowdFilter.connect(this.crowdGain);
      this.crowdGain.connect(this.master);
      this.crowdBedGain = ctx.createGain();
      this.crowdBedGain.gain.value = 0;
      this.crowdBedGain.connect(this.master);
      this.noise = this.makeNoise(2.5);
      this.applyVolumes();
      this.loadSamples();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  /** Which sample groups have loaded (for the debug hook and tests). */
  loadedSamples(): SampleName[] {
    return (Object.keys(this.bank) as SampleName[]).filter((k) => (this.bank[k]?.length ?? 0) > 0);
  }

  private loadSamples(): void {
    if (this.bankRequested || !this.ctx) return;
    this.bankRequested = true;
    loadSampleBank(this.ctx, this.sampleBase)
      .then((bank) => {
        this.bank = bank;
        if (this.crowdRunning) this.startCrowdBed();
      })
      .catch(() => {
        // Keep the synthesized sounds.
      });
  }

  /** Plays a random variant of a sample group; false if it isn't loaded (use the fallback). */
  private sample(name: SampleName, dest: AudioNode, gain: number, rate = 1): boolean {
    const list = this.bank[name];
    if (!this.ctx || !list || list.length === 0) return false;
    let i = Math.floor(Math.random() * list.length);
    if (list.length > 1 && i === this.lastVariant[name]) i = (i + 1) % list.length;
    this.lastVariant[name] = i;
    const src = this.ctx.createBufferSource();
    src.buffer = list[i]!;
    src.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = Math.max(0, gain);
    src.connect(g).connect(dest);
    src.start();
    return true;
  }

  setVolumes(master: number, sfx: number, crowd: number): void {
    this.volumes = { master, sfx, crowd };
    this.applyVolumes();
  }

  private applyVolumes(): void {
    if (!this.ctx) return;
    this.master.gain.value = this.volumes.master;
    this.sfx.gain.value = this.volumes.sfx;
  }

  setListener(l: Listener): void {
    this.listener = l;
  }

  private makeNoise(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const buf = ctx.createBuffer(2, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let b = 0;
      for (let i = 0; i < d.length; i++) {
        // Pinkish noise via a leaky integrator.
        b = 0.97 * b + 0.03 * (Math.random() * 2 - 1);
        d[i] = (Math.random() * 2 - 1) * 0.5 + b * 4;
      }
    }
    return buf;
  }

  /** Pan/attenuation for a world position. */
  private spatial(x: number, z: number, ref = 8): { pan: number; gain: number } {
    const l = this.listener;
    const dx = x - l.x;
    const dz = z - l.z;
    const d = Math.hypot(dx, dz);
    // Right of heading is (-cos yaw, sin yaw).
    const rx = -Math.cos(l.yaw);
    const rz = Math.sin(l.yaw);
    const pan = d > 0.5 ? Math.max(-0.85, Math.min(0.85, (dx * rx + dz * rz) / d)) : 0;
    const gain = ref / (ref + Math.max(0, d - 2));
    return { pan, gain };
  }

  private out(pan: number): AudioNode {
    const ctx = this.ctx!;
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    p.connect(this.sfx);
    return p;
  }

  private env(g: GainNode, t: number, peak: number, attack: number, decay: number): void {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  private tone(freq: number, freqEnd: number, dur: number, peak: number, type: OscillatorType, dest: AudioNode, delay = 0): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t + dur);
    const g = ctx.createGain();
    this.env(g, t, peak, 0.004, dur);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private burst(dur: number, peak: number, filter: BiquadFilterType, freq: number, q: number, dest: AudioNode, attack = 0.003): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = filter;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    this.env(g, t, peak, attack, dur);
    src.connect(f).connect(g).connect(dest);
    src.start(t, Math.random() * 1.5);
    src.stop(t + attack + dur + 0.05);
  }

  kick(x: number, z: number, power: number, kind: string): void {
    if (!this.ctx) return;
    if (kind === 'throw') {
      // A keeper's throw leaves the hands: no foot-on-ball sound.
      this.whoosh(x, z);
      return;
    }
    const { pan, gain } = this.spatial(x, z);
    const d = this.out(pan);
    const p = Math.min(1, Math.max(0.15, power));
    const jitter = 0.94 + Math.random() * 0.12;
    const light = kind === 'push' || kind === 'flick' || kind === 'rainbow' || kind === 'header' || (kind === 'pass' && p < 0.55);
    if (light) {
      if (this.sample('touch', d, gain * (0.4 + 0.5 * p), (kind === 'header' ? 1.25 : 1) * jitter)) {
        if (kind === 'header') this.tone(260, 200, 0.06, gain * 0.15, 'triangle', d);
        return;
      }
    } else if (this.sample('kick', d, gain * (0.5 + 0.5 * p), jitter * (1.06 - 0.12 * p))) {
      // A little synthetic low end gives the hardest strikes extra weight.
      if (p > 0.6) this.tone(110, 45, 0.12 + 0.08 * p, gain * 0.3 * (p - 0.4), 'sine', d);
      return;
    }
    const soft = kind === 'push' || kind === 'pass' || kind === 'header';
    this.tone(soft ? 160 : 120, 45, 0.12 + 0.08 * p, gain * (0.35 + 0.55 * p), 'sine', d);
    this.burst(0.05 + 0.04 * p, gain * (0.25 + 0.5 * p), 'bandpass', soft ? 1400 : 900, 1.2, d);
    if (kind === 'header') this.tone(260, 200, 0.06, gain * 0.2, 'triangle', d);
  }

  bounce(x: number, z: number, speed: number, surface: string): void {
    if (!this.ctx) return;
    const { pan, gain } = this.spatial(x, z);
    const d = this.out(pan);
    const v = Math.min(1, speed / 25);
    switch (surface) {
      case 'post':
        // Inharmonic metallic ring.
        for (const [f, a] of [[523, 1], [1312, 0.6], [2160, 0.35], [3011, 0.2]] as const) {
          this.tone(f, f * 0.995, 0.9 + v * 0.6, gain * a * (0.15 + 0.35 * v), 'sine', d);
        }
        if (!this.sample('wall', d, gain * 0.45 * v, 1.6)) this.burst(0.03, gain * 0.4 * v, 'highpass', 2500, 0.7, d);
        break;
      case 'wall':
        if (this.sample('wall', d, gain * (0.2 + 0.8 * v), 0.95 + Math.random() * 0.1)) break;
        this.tone(95, 55, 0.18, gain * 0.5 * v, 'sine', d);
        this.burst(0.16, gain * 0.35 * v, 'bandpass', 520, 2.5, d);
        this.burst(0.25, gain * 0.12 * v, 'bandpass', 1800, 6, d);
        break;
      case 'net':
        this.burst(0.35, gain * 0.5 * Math.min(1, speed / 15), 'highpass', 1800, 0.5, d, 0.02);
        break;
      case 'body':
        if (this.sample('touch', d, gain * 0.45 * v, 0.8)) break;
        this.tone(130, 60, 0.08, gain * 0.35 * v, 'sine', d);
        break;
      case 'ceiling':
        break;
      default:
        if (this.sample('bounce', d, gain * (0.25 + 0.75 * v), 0.88 + 0.22 * v + Math.random() * 0.08)) break;
        this.tone(90, 50, 0.12, gain * 0.45 * v, 'sine', d);
        this.burst(0.04, gain * 0.15 * v, 'lowpass', 600, 0.7, d);
    }
  }

  thud(x: number, z: number, strength: number): void {
    if (!this.ctx) return;
    const { pan, gain } = this.spatial(x, z);
    const d = this.out(pan);
    this.tone(85, 40, 0.16, gain * 0.5 * strength, 'sine', d);
    this.burst(0.08, gain * 0.3 * strength, 'lowpass', 400, 0.8, d);
  }

  scrape(x: number, z: number): void {
    if (!this.ctx) return;
    const { pan, gain } = this.spatial(x, z);
    this.burst(0.45, gain * 0.25, 'bandpass', 2200, 0.8, this.out(pan), 0.03);
  }

  whoosh(x: number, z: number): void {
    if (!this.ctx) return;
    const { pan, gain } = this.spatial(x, z);
    this.burst(0.25, gain * 0.18, 'bandpass', 900, 1.5, this.out(pan), 0.05);
  }

  /** Surge: a low push-off thump under a rising, breathy sweep. */
  surge(x: number, z: number, power: number): void {
    if (!this.ctx) return;
    const { pan, gain } = this.spatial(x, z);
    const d = this.out(pan);
    const ctx = this.ctx;
    const g = gain * (0.55 + 0.45 * power);
    this.tone(70, 38, 0.14, g * 0.45, 'sine', d);
    // Band-passed noise whose centre climbs: the rush of the burst.
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 2.2;
    const t0 = ctx.currentTime;
    bp.frequency.setValueAtTime(380, t0);
    bp.frequency.exponentialRampToValueAtTime(2600, t0 + 0.32);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(g * 0.32, t0 + 0.05);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.42);
    src.connect(bp).connect(env).connect(d);
    src.start(t0, Math.random() * 0.8);
    src.stop(t0 + 0.45);
  }

  whistle(kind: 'short' | 'long' | 'triple'): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const blasts = kind === 'triple' ? [0, 0.32, 0.64] : [0];
    const len = kind === 'long' ? 0.9 : kind === 'triple' ? 0.22 : 0.35;
    for (const delay of blasts) {
      const t = ctx.currentTime + delay;
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = 2850;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 38;
      const lfoG = ctx.createGain();
      lfoG.gain.value = 140;
      lfo.connect(lfoG).connect(o.frequency);
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 2900;
      f.Q.value = 3;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
      g.gain.setValueAtTime(0.16, t + len - 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      o.connect(f).connect(g).connect(this.sfx);
      o.start(t);
      lfo.start(t);
      o.stop(t + len + 0.05);
      lfo.stop(t + len + 0.05);
    }
  }

  beep(high: boolean): void {
    if (!this.ctx) return;
    this.tone(high ? 1320 : 880, high ? 1320 : 880, high ? 0.35 : 0.14, 0.18, 'triangle', this.sfx);
  }

  ui(kind: 'hover' | 'click' | 'back'): void {
    if (!this.ctx) return;
    if (kind === 'hover') this.tone(1500, 1700, 0.03, 0.04, 'sine', this.sfx);
    else if (kind === 'click') this.tone(700, 1100, 0.07, 0.1, 'triangle', this.sfx);
    else this.tone(900, 500, 0.08, 0.08, 'triangle', this.sfx);
  }

  /** Start the looping crowd bed. */
  startCrowd(): void {
    if (!this.ctx || this.crowdRunning) return;
    this.crowdRunning = true;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.connect(this.crowdFilter);
    src.start();
    this.startCrowdBed();
  }

  /** The recorded crowd loop, once loaded; the filtered noise then only adds the roar. */
  private startCrowdBed(): void {
    const buf = this.bank.crowd?.[0];
    if (!this.ctx || this.crowdBed || !buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.connect(this.crowdBedGain);
    src.start(0, Math.random() * buf.duration);
    this.crowdBed = src;
  }

  /** excitement 0..1, called every frame. */
  updateCrowd(excitement: number, dt: number, active: boolean): void {
    if (!this.ctx || !this.crowdRunning) return;
    const target = active ? 0.05 + excitement * 0.25 : 0.02;
    this.crowdLevel += (target - this.crowdLevel) * Math.min(1, dt * (target > this.crowdLevel ? 4 : 0.8));
    this.swell *= Math.exp(-dt / 1.4);
    const t = this.ctx.currentTime;
    const bed = this.crowdBed !== null;
    // With the recording playing, the noise layer drops back to an excitement-driven roar.
    const noise = bed ? this.crowdLevel * excitement * 0.8 : this.crowdLevel;
    this.crowdGain.gain.setTargetAtTime(noise * this.volumes.crowd, t, 0.1);
    this.crowdFilter.frequency.setTargetAtTime(500 + excitement * 900, t, 0.2);
    if (bed) {
      const level = (active ? 0.22 + 0.5 * excitement : 0.1) + this.swell;
      this.crowdBedGain.gain.setTargetAtTime(level * this.volumes.crowd, t, 0.15);
    }
  }

  roar(size: number): void {
    if (!this.ctx) return;
    this.swell = Math.max(this.swell, 0.7 * size);
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(600, t);
    f.frequency.linearRampToValueAtTime(1100, t + 0.6);
    f.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.55 * size * this.volumes.crowd + 0.001, t + 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.2);
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 3.3);
  }

  groan(): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(900, t);
    f.frequency.linearRampToValueAtTime(350, t + 1.2);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.3 * this.volumes.crowd + 0.001, t + 0.2);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random());
    src.stop(t + 1.5);
  }
}
