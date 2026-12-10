// Cached per-kit textures for player rigs.

import type * as THREE from 'three';
import { makeNumberTexture } from './textures';

const cache = new Map<string, THREE.CanvasTexture>();

/** Shirt-number decal; each rig owns (and disposes) its own clone of the cached canvas. */
export function makeNumberTex(num: number, fg: string, outline: string): THREE.Texture {
  const key = `${num}|${fg}|${outline}`;
  let t = cache.get(key);
  if (!t) {
    t = makeNumberTexture(num, fg, outline);
    cache.set(key, t);
  }
  const c = t.clone();
  c.needsUpdate = true;
  return c;
}
