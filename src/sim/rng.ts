// Seeded PRNG (mulberry32). State lives in the world so simulation randomness is
// reproducible for replays and identical on server/client.

export interface RngState {
  s: number;
}

export const createRng = (seed: number): RngState => ({ s: seed | 0 });

export function rngNext(r: RngState): number {
  let t = (r.s = (r.s + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export const rngRange = (r: RngState, a: number, b: number): number => a + (b - a) * rngNext(r);

/** Approximately normal(0,1) via sum of uniforms (cheap, bounded to +-3). */
export function rngGauss(r: RngState): number {
  return (rngNext(r) + rngNext(r) + rngNext(r) + rngNext(r) + rngNext(r) + rngNext(r) - 3) * 1.414;
}

export const rngPick = <T>(r: RngState, arr: readonly T[]): T => arr[Math.floor(rngNext(r) * arr.length) % arr.length]!;
