// Canvas-generated textures: everything visual is procedural, so there are no third-party
// image assets to license.

import * as THREE from 'three';

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return [c, ctx];
}

function finish(c: HTMLCanvasElement, srgb = true, repeat = false): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
  }
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

const PANEL_COLORS: [string, string][] = [
  ['#0d1b3d', '#5ad1ff'],
  ['#f4f4f4', '#141414'],
  ['#ff3d6e', '#ffffff'],
  ['#111111', '#b6ff3b'],
  ['#ffd23f', '#1b1b1b'],
  ['#1d2b6b', '#ffb000'],
  ['#00a37a', '#ffffff'],
  ['#2b2b2b', '#ff7a45'],
];

/** One horizontal strip of sponsor panels; tile it along the boards (u repeats). */
export function makeAdTexture(names: readonly string[]): THREE.CanvasTexture {
  const panelW = 512;
  const h = 96;
  const [c, ctx] = canvas(panelW * names.length, h);
  names.forEach((name, i) => {
    const [bg, fg] = PANEL_COLORS[i % PANEL_COLORS.length]!;
    const x = i * panelW;
    ctx.fillStyle = bg;
    ctx.fillRect(x, 0, panelW, h);
    // Simple geometric mark + wordmark, all invented.
    ctx.fillStyle = fg;
    ctx.globalAlpha = 0.9;
    const mark = i % 3;
    ctx.beginPath();
    if (mark === 0) ctx.arc(x + 70, h / 2, 26, 0, Math.PI * 2);
    else if (mark === 1) {
      ctx.moveTo(x + 44, h / 2 + 26);
      ctx.lineTo(x + 70, h / 2 - 28);
      ctx.lineTo(x + 96, h / 2 + 26);
    } else ctx.rect(x + 46, h / 2 - 24, 48, 48);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.font = 'bold 54px system-ui, -apple-system, Segoe UI, Arial, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(name, x + 120, h / 2 + 3, panelW - 150);
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(x + panelW - 3, 0, 3, h);
  });
  return finish(c, true, true);
}

/** Net mesh: white strings on transparent (alpha-tested). */
export function makeNetTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  ctx.clearRect(0, 0, 128, 128);
  ctx.strokeStyle = 'rgba(255,255,255,1)';
  ctx.lineWidth = 9;
  ctx.beginPath();
  // Diamond pattern reads better than squares at grazing angles.
  ctx.moveTo(0, 64);
  ctx.lineTo(64, 0);
  ctx.lineTo(128, 64);
  ctx.lineTo(64, 128);
  ctx.closePath();
  ctx.stroke();
  const t = finish(c, true, false);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Shirt number / name decal. */
export function makeNumberTexture(num: number, fg: string, outline: string): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  ctx.clearRect(0, 0, 128, 128);
  ctx.font = 'bold 92px system-ui, -apple-system, Segoe UI, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 8;
  ctx.strokeStyle = outline;
  ctx.strokeText(String(num), 64, 70);
  ctx.fillStyle = fg;
  ctx.fillText(String(num), 64, 70);
  return finish(c);
}

/** LED header board text (above the goals). */
export function makeBannerTexture(text: string, sub: string): THREE.CanvasTexture {
  const [c, ctx] = canvas(1024, 128);
  const g = ctx.createLinearGradient(0, 0, 1024, 0);
  g.addColorStop(0, '#06122b');
  g.addColorStop(0.5, '#0b2a5a');
  g.addColorStop(1, '#06122b');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 1024, 128);
  ctx.font = 'bold 76px system-ui, -apple-system, Segoe UI, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#7fe3ff';
  ctx.shadowColor = '#3cc8ff';
  ctx.shadowBlur = 18;
  ctx.fillText(text, 512, 58);
  ctx.shadowBlur = 0;
  ctx.font = '600 22px system-ui, -apple-system, Segoe UI, Arial, sans-serif';
  ctx.fillStyle = '#b9c9e8';
  ctx.fillText(sub, 512, 108);
  return finish(c);
}

/** Soft round sprite for particles and blob shadows. */
export function makeSoftDot(): THREE.CanvasTexture {
  const [c, ctx] = canvas(64, 64);
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.45)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return finish(c, false);
}
