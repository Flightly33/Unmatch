// Recorded sound samples (CC0 clips found through Openverse; see public/sfx/CREDITS.md).
// Loaded after the first user gesture; every sound has a procedural fallback in audio.ts,
// so a missing file, a failed decode or a slow network never silences the game.

export type SampleName = 'kick' | 'touch' | 'bounce' | 'wall' | 'crowd';

/** Files under public/sfx/, grouped into variants that are picked at random. */
export const SAMPLE_FILES: Readonly<Record<SampleName, readonly string[]>> = {
  kick: ['kick-1.mp3', 'kick-2.mp3'],
  touch: ['touch-1.mp3', 'touch-2.mp3', 'touch-3.mp3'],
  bounce: ['bounce-1.mp3'],
  wall: ['wall-1.mp3', 'wall-2.mp3', 'wall-3.mp3'],
  crowd: ['crowd-loop.mp3'],
};

/** Seconds of the crowd recording that are crossfaded to make it loop without a seam. */
export const CROWD_CROSSFADE = 1;

export type SampleBank = Partial<Record<SampleName, AudioBuffer[]>>;

/** Promise wrapper that also works with the older callback-only decodeAudioData. */
function decode(ctx: BaseAudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    const p = ctx.decodeAudioData(data, resolve, reject) as Promise<AudioBuffer> | undefined;
    if (p && typeof p.then === 'function') p.then(resolve, reject);
  });
}

function peakOf(d: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < d.length; i++) {
    const a = Math.abs(d[i]!);
    if (a > peak) peak = a;
  }
  return peak;
}

function slice(ctx: BaseAudioContext, buf: AudioBuffer, start: number, length: number): AudioBuffer {
  const out = ctx.createBuffer(buf.numberOfChannels, Math.max(1, length), buf.sampleRate);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    out.copyToChannel(buf.getChannelData(c).subarray(start, start + length), c);
  }
  return out;
}

/**
 * Drops the silence MP3 encoders put before the audio (it differs between browsers'
 * decoders), so a kick sounds the instant the foot meets the ball.
 */
export function trimLeading(ctx: BaseAudioContext, buf: AudioBuffer, relDb = -30): AudioBuffer {
  const d = buf.getChannelData(0);
  const threshold = peakOf(d) * 10 ** (relDb / 20);
  let i = 0;
  while (i < d.length && Math.abs(d[i]!) < threshold) i++;
  const start = Math.max(0, i - Math.round(buf.sampleRate * 0.001));
  if (start <= 0 || start >= d.length) return buf;
  return slice(ctx, buf, start, d.length - start);
}

/**
 * Turns a recording into a seamless loop: trims the encoder's silent edges, then
 * crossfades (equal power) the last `xfade` seconds into the first.
 */
export function makeLoop(ctx: BaseAudioContext, buf: AudioBuffer, xfade: number): AudioBuffer {
  const d0 = buf.getChannelData(0);
  const win = Math.max(1, Math.round(buf.sampleRate * 0.005));
  let sum = 0;
  for (let i = 0; i < d0.length; i++) sum += d0[i]! * d0[i]!;
  const rms = Math.sqrt(sum / Math.max(1, d0.length));
  const loud = (at: number): boolean => {
    let s = 0;
    for (let i = at; i < at + win && i < d0.length; i++) s += d0[i]! * d0[i]!;
    return Math.sqrt(s / win) > rms * 0.1;
  };
  let a = 0;
  while (a < d0.length - win && !loud(a)) a += win;
  let b = d0.length - win;
  while (b > a && !loud(b)) b -= win;
  b += win;
  const x = Math.round(buf.sampleRate * xfade);
  const len = b - a - x;
  if (len < x * 2) return buf;
  const out = ctx.createBuffer(buf.numberOfChannels, len, buf.sampleRate);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const src = buf.getChannelData(c);
    const dst = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      if (i < x) {
        const t = i / x;
        dst[i] = src[a + i]! * Math.sqrt(t) + src[a + len + i]! * Math.sqrt(1 - t);
      } else {
        dst[i] = src[a + i]!;
      }
    }
    out.copyToChannel(dst, c);
  }
  return out;
}

async function loadOne(ctx: BaseAudioContext, url: string): Promise<AudioBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return decode(ctx, await res.arrayBuffer());
}

/**
 * Fetches and decodes every sample. Groups that fail to load are left out; the engine then
 * keeps synthesizing those sounds.
 */
export async function loadSampleBank(ctx: BaseAudioContext, baseUrl: string): Promise<SampleBank> {
  const bank: SampleBank = {};
  const names = Object.keys(SAMPLE_FILES) as SampleName[];
  await Promise.all(
    names.map(async (name) => {
      const loaded = await Promise.all(SAMPLE_FILES[name].map((f) => loadOne(ctx, baseUrl + f).catch(() => null)));
      const ok = loaded.filter((b): b is AudioBuffer => b !== null);
      if (ok.length === 0) return;
      bank[name] = ok.map((b) => (name === 'crowd' ? makeLoop(ctx, b, CROWD_CROSSFADE) : trimLeading(ctx, b)));
    }),
  );
  return bank;
}
