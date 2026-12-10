// Sample-bank helpers: encoder-silence trimming and the seamless crowd loop. Runs in Node
// with a tiny AudioBuffer stand-in (only the members samples.ts uses).
import { describe, expect, it } from 'vitest';
import { makeLoop, SAMPLE_FILES, trimLeading } from '../../src/client/audio/samples';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

class FakeBuffer {
  readonly duration: number;
  private readonly data: Float32Array[];
  constructor(readonly numberOfChannels: number, readonly length: number, readonly sampleRate: number) {
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    this.duration = length / sampleRate;
  }
  getChannelData(c: number): Float32Array {
    return this.data[c]!;
  }
  copyToChannel(src: Float32Array, c: number): void {
    this.data[c]!.set(src.subarray(0, this.length));
  }
}
const ctx = {
  createBuffer: (ch: number, len: number, sr: number) => new FakeBuffer(ch, len, sr),
} as unknown as BaseAudioContext;
const SR = 8000;

function buffer(samples: Float32Array): AudioBuffer {
  const b = new FakeBuffer(1, samples.length, SR);
  b.copyToChannel(samples, 0);
  return b as unknown as AudioBuffer;
}

/** Deterministic noise in [-a, a]. */
function noise(n: number, a: number, seed = 1): Float32Array {
  const out = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = ((s / 2 ** 32) * 2 - 1) * a;
  }
  return out;
}

describe('sample bank helpers', () => {
  it('trimLeading drops encoder silence and keeps 1 ms before the transient', () => {
    const x = new Float32Array(SR);
    const onset = 400; // 50 ms of silence, like an MP3 decoder's priming samples
    for (let i = onset; i < x.length; i++) x[i] = 0.8 * Math.exp(-(i - onset) / 200) * Math.sin(i * 0.3);
    const t = trimLeading(ctx, buffer(x));
    const d = t.getChannelData(0);
    let first = 0;
    while (Math.abs(d[first]!) < 0.8 * 10 ** (-30 / 20)) first++;
    expect(first).toBeLessThanOrEqual(Math.round(SR * 0.001) + 2);
    // Cut 1 ms (8 samples) before the first loud sample, which is within 3 samples of the onset.
    expect(t.length).toBeGreaterThanOrEqual(x.length - onset + 5);
    expect(t.length).toBeLessThanOrEqual(x.length - onset + 8);
    // A buffer that already starts loud is returned untouched.
    const loud = buffer(Float32Array.from({ length: 100 }, (_, i) => Math.sin(i)));
    expect(trimLeading(ctx, loud)).toBe(loud);
  });

  it('makeLoop trims silent edges and joins end to start without a jump', () => {
    const body = noise(SR * 6, 0.5);
    const x = new Float32Array(SR * 7);
    x.set(body, SR / 2); // half a second of silence each side (encoder padding)
    const loop = makeLoop(ctx, buffer(x), 1);
    const d = loop.getChannelData(0);
    // 6 s of sound minus the 1 s crossfade.
    expect(Math.abs(loop.duration - 5)).toBeLessThan(0.02);
    // Wrapping from the last sample to the first continues the recording: d[0] is the
    // sample that followed d[len-1] in the source.
    const a = SR / 2;
    expect(d[d.length - 1]).toBeCloseTo(x[a + d.length - 1]!, 6);
    expect(d[0]).toBeCloseTo(x[a + d.length]!, 6);
    // Equal-power crossfade keeps the level steady through the blended second.
    const rms = (from: number, to: number): number => {
      let s = 0;
      for (let i = from; i < to; i++) s += d[i]! * d[i]!;
      return Math.sqrt(s / (to - from));
    };
    const all = rms(0, d.length);
    expect(rms(SR * 0.4, SR * 0.6) / all).toBeGreaterThan(0.85);
    expect(rms(SR * 0.4, SR * 0.6) / all).toBeLessThan(1.15);
  });

  it('makeLoop leaves clips too short to crossfade alone', () => {
    const short = buffer(noise(SR, 0.5));
    expect(makeLoop(ctx, short, 1)).toBe(short);
  });

  it('every sample file the game asks for is in public/sfx with credits', () => {
    const dir = fileURLToPath(new URL('../../public/sfx/', import.meta.url));
    for (const files of Object.values(SAMPLE_FILES)) {
      for (const f of files) expect(existsSync(join(dir, f)), f).toBe(true);
    }
    expect(existsSync(join(dir, 'CREDITS.md'))).toBe(true);
  });
});
