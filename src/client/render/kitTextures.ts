// Painted textures for the procedural athletes: team kits (pattern, sponsor, crest, name and
// number on the back, baked shading) and faces (eyes, brows, mouth, optional stubble). All
// drawn on canvases at load time, so there are no image files to license.
//
// Layout follows the loft UV convention (see anim/loft.ts): u = 0.25 is the front centre,
// u = 0.75 the back centre and the seam sits under the right arm; v runs up the body.

import * as THREE from 'three';

export type KitPattern = 'pinstripe' | 'sash' | 'hoops' | 'zigzag';

export interface ShirtSpec {
  base: string;
  trim: string;
  /** Colour for side panels and number outlines. */
  dark: string;
  pattern: KitPattern;
  number: number;
  name: string;
  /** Team initial for the crest. */
  crest: string;
  sponsor: string;
}

export interface FaceSpec {
  skin: string;
  hair: string;
  eyes: string;
  /** 0 = clean shaven, 1 = stubble, 2 = beard. */
  beard: 0 | 1 | 2;
}

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';

/** Shirt canvas: its aspect matches the chest's girth/height so 1 px is square on the body. */
export const SHIRT_W = 512;
export const SHIRT_H = 288;
export const FACE_W = 512;
export const FACE_H = 202;

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return [c, ctx];
}

function texture(c: HTMLCanvasElement): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.wrapS = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

/** Mixes two CSS hex colours (t = 0 → a). */
export function mixHex(a: string, b: string, t: number): string {
  const ca = new THREE.Color(a);
  const cb = new THREE.Color(b);
  return `#${ca.lerp(cb, t).getHexString()}`;
}

/** Draws something at x and again one canvas width to either side, so it wraps across the seam. */
function wrapped(w: number, draw: (dx: number) => void): void {
  for (const dx of [-w, 0, w]) draw(dx);
}

export function paintShirt(spec: ShirtSpec): THREE.CanvasTexture {
  const W = SHIRT_W;
  const H = SHIRT_H;
  const [c, ctx] = canvas(W, H);
  const vy = (v: number): number => (1 - v) * H;
  const ux = (u: number): number => u * W;

  ctx.fillStyle = spec.base;
  ctx.fillRect(0, 0, W, H);

  // Pattern.
  ctx.save();
  switch (spec.pattern) {
    case 'pinstripe': {
      ctx.fillStyle = spec.trim;
      ctx.globalAlpha = 0.2;
      for (let x = 4; x < W; x += 19) ctx.fillRect(x, 0, 2.5, H);
      break;
    }
    case 'sash': {
      // Right shoulder to left hip on the front, mirrored on the back.
      ctx.strokeStyle = mixHex(spec.base, spec.dark, 0.55);
      ctx.lineWidth = 46;
      ctx.lineCap = 'butt';
      for (const [u0, u1] of [[0.1, 0.42], [0.9, 0.58]] as const) {
        wrapped(W, (dx) => {
          ctx.beginPath();
          ctx.moveTo(ux(u0) + dx, vy(1.08));
          ctx.lineTo(ux(u1) + dx, vy(-0.08));
          ctx.stroke();
        });
      }
      ctx.strokeStyle = spec.trim;
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 3;
      for (const [u0, u1] of [[0.1, 0.42], [0.9, 0.58]] as const) {
        for (const off of [-24, 24]) {
          ctx.beginPath();
          ctx.moveTo(ux(u0) + off, vy(1.08));
          ctx.lineTo(ux(u1) + off, vy(-0.08));
          ctx.stroke();
        }
      }
      break;
    }
    case 'hoops': {
      ctx.fillStyle = mixHex(spec.base, spec.dark, 0.45);
      for (let v = 0.06; v < 0.8; v += 0.16) ctx.fillRect(0, vy(v + 0.08), W, 0.08 * H);
      break;
    }
    case 'zigzag': {
      ctx.strokeStyle = mixHex(spec.base, spec.dark, 0.5);
      ctx.lineWidth = 16;
      ctx.lineJoin = 'miter';
      for (const v of [0.34, 0.62]) {
        ctx.beginPath();
        for (let x = 0, i = 0; x <= W + 32; x += 32, i++) ctx.lineTo(x, vy(v + (i % 2 ? 0.05 : -0.05)));
        ctx.stroke();
      }
      break;
    }
  }
  ctx.restore();

  // Side panels under the arms (u = 0 and 0.5) in the darker colour, edged with trim.
  ctx.save();
  for (const u of [0, 0.5]) {
    wrapped(W, (dx) => {
      const x = ux(u) + dx;
      const g = ctx.createLinearGradient(x - 34, 0, x + 34, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.18, spec.dark);
      g.addColorStop(0.82, spec.dark);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(x - 34, vy(0.86), 68, vy(0) - vy(0.86));
      ctx.globalAlpha = 1;
      ctx.fillStyle = spec.trim;
      ctx.fillRect(x - 25, vy(0.86), 2, vy(0) - vy(0.86));
      ctx.fillRect(x + 23, vy(0.86), 2, vy(0) - vy(0.86));
    });
  }
  ctx.restore();

  // Collar V on the front, hem band.
  ctx.fillStyle = spec.trim;
  ctx.beginPath();
  ctx.moveTo(ux(0.25) - 26, vy(1));
  ctx.lineTo(ux(0.25), vy(0.86));
  ctx.lineTo(ux(0.25) + 26, vy(1));
  ctx.lineTo(ux(0.25) + 18, vy(1));
  ctx.lineTo(ux(0.25), vy(0.9));
  ctx.lineTo(ux(0.25) - 18, vy(1));
  ctx.closePath();
  ctx.fill();
  ctx.fillRect(0, vy(0.035), W, 0.035 * H);

  // Sponsor across the chest.
  ctx.save();
  ctx.font = `800 26px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = spec.trim;
  ctx.globalAlpha = 0.92;
  ctx.fillText(spec.sponsor, ux(0.25), vy(0.53), 120);
  ctx.restore();

  // Crest on the left chest (the player's left is toward +u from the front).
  {
    const cx = ux(0.312);
    const cy = vy(0.72);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx - 13, cy - 15);
    ctx.lineTo(cx + 13, cy - 15);
    ctx.lineTo(cx + 13, cy + 2);
    ctx.quadraticCurveTo(cx + 12, cy + 12, cx, cy + 17);
    ctx.quadraticCurveTo(cx - 12, cy + 12, cx - 13, cy + 2);
    ctx.closePath();
    ctx.fillStyle = spec.trim;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = spec.dark;
    ctx.stroke();
    ctx.fillStyle = spec.dark;
    ctx.font = `900 19px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(spec.crest, cx, cy + 1);
    ctx.restore();
  }

  // Name and number on the back.
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.font = `800 22px ${FONT}`;
  ctx.fillStyle = spec.trim;
  ctx.fillText(spec.name.toUpperCase(), ux(0.75), vy(0.79), 150);
  ctx.font = `900 92px ${FONT}`;
  ctx.lineWidth = 7;
  ctx.strokeStyle = spec.dark;
  ctx.strokeText(String(spec.number), ux(0.75), vy(0.57), 130);
  ctx.fillText(String(spec.number), ux(0.75), vy(0.57), 130);
  ctx.restore();

  // Baked shading: folds darken toward the hem and under the arms, a soft highlight on the
  // upper chest and back. Cheap stand-ins for ambient occlusion on a low-poly body.
  ctx.save();
  const hem = ctx.createLinearGradient(0, vy(0.3), 0, vy(0));
  hem.addColorStop(0, 'rgba(0,0,0,0)');
  hem.addColorStop(1, 'rgba(0,0,0,0.22)');
  ctx.fillStyle = hem;
  ctx.fillRect(0, vy(0.3), W, vy(0) - vy(0.3));
  for (const u of [0, 0.5]) {
    wrapped(W, (dx) => {
      const g = ctx.createRadialGradient(ux(u) + dx, vy(0.9), 4, ux(u) + dx, vy(0.9), 70);
      g.addColorStop(0, 'rgba(0,0,0,0.35)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(ux(u) + dx - 70, vy(0.9) - 70, 140, 140);
    });
  }
  for (const u of [0.25, 0.75]) {
    const g = ctx.createRadialGradient(ux(u), vy(0.72), 6, ux(u), vy(0.72), 110);
    g.addColorStop(0, 'rgba(255,255,255,0.10)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(ux(u) - 110, vy(0.72) - 110, 220, 220);
  }
  // Fine fabric mesh.
  ctx.globalAlpha = 0.05;
  ctx.fillStyle = '#000';
  for (let y = 0; y < H; y += 3) ctx.fillRect(0, y, W, 1);
  ctx.restore();
  return texture(c);
}

export function paintFace(spec: FaceSpec): THREE.CanvasTexture {
  const W = FACE_W;
  const H = FACE_H;
  const [c, ctx] = canvas(W, H);
  // Head v spans y = -0.004 .. 0.243 in head space.
  const yOf = (headY: number): number => (1 - (headY + 0.004) / 0.247) * H;
  const cx = W * 0.25;

  ctx.fillStyle = spec.skin;
  ctx.fillRect(0, 0, W, H);

  // Soft modelling: darker under the jaw, warmer cheeks, shadowed eye sockets.
  const jaw = ctx.createLinearGradient(0, yOf(0.05), 0, yOf(-0.004));
  jaw.addColorStop(0, 'rgba(60,30,20,0)');
  jaw.addColorStop(1, 'rgba(60,30,20,0.28)');
  ctx.fillStyle = jaw;
  ctx.fillRect(0, yOf(0.05), W, H - yOf(0.05));
  for (const s of [-1, 1]) {
    const g = ctx.createRadialGradient(cx + s * 40, yOf(0.085), 2, cx + s * 40, yOf(0.085), 26);
    g.addColorStop(0, 'rgba(200,70,60,0.16)');
    g.addColorStop(1, 'rgba(200,70,60,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx + s * 40 - 26, yOf(0.085) - 26, 52, 52);
    const sock = ctx.createRadialGradient(cx + s * 29, yOf(0.122), 3, cx + s * 29, yOf(0.122), 17);
    sock.addColorStop(0, 'rgba(70,35,25,0.22)');
    sock.addColorStop(1, 'rgba(70,35,25,0)');
    ctx.fillStyle = sock;
    ctx.fillRect(cx + s * 29 - 17, yOf(0.122) - 17, 34, 34);
  }

  // Stubble / beard (drawn before the features so lips stay visible).
  if (spec.beard > 0) {
    ctx.save();
    ctx.globalAlpha = spec.beard === 2 ? 0.78 : 0.3;
    ctx.fillStyle = spec.hair;
    ctx.beginPath();
    ctx.moveTo(cx - 58, yOf(0.1));
    ctx.quadraticCurveTo(cx - 60, yOf(0.02), cx, yOf(-0.004));
    ctx.quadraticCurveTo(cx + 60, yOf(0.02), cx + 58, yOf(0.1));
    ctx.lineTo(cx + 44, yOf(0.1));
    ctx.quadraticCurveTo(cx + 34, yOf(0.06), cx + 18, yOf(0.07));
    ctx.lineTo(cx - 18, yOf(0.07));
    ctx.quadraticCurveTo(cx - 34, yOf(0.06), cx - 44, yOf(0.1));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Eyes.
  for (const s of [-1, 1]) {
    const ex = cx + s * 29;
    const ey = yOf(0.118);
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(ex, ey, 9.5, 4.6, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#f2efe9';
    ctx.fill();
    ctx.clip();
    ctx.beginPath();
    ctx.arc(ex + s * -1, ey + 0.3, 4.4, 0, Math.PI * 2);
    ctx.fillStyle = spec.eyes;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ex + s * -1, ey + 0.3, 2, 0, Math.PI * 2);
    ctx.fillStyle = '#0b0b0b';
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillRect(ex + s * -1 + 1, ey - 2, 1.6, 1.6);
    // Upper lid shadow.
    ctx.fillStyle = 'rgba(40,20,15,0.35)';
    ctx.fillRect(ex - 10, ey - 6, 20, 3);
    ctx.restore();
    ctx.strokeStyle = 'rgba(35,20,15,0.85)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(ex, ey, 9.5, 4.6, 0, Math.PI * 1.05, Math.PI * 1.95);
    ctx.stroke();
    // Brow.
    ctx.strokeStyle = mixHex(spec.hair, '#000000', 0.2);
    ctx.lineWidth = 3.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(ex - s * 9, yOf(0.141));
    ctx.quadraticCurveTo(ex + s * 1, yOf(0.147), ex + s * 11, yOf(0.139));
    ctx.stroke();
  }

  // Nostrils and mouth.
  ctx.fillStyle = 'rgba(60,30,25,0.45)';
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(cx + s * 5, yOf(0.081), 2.4, 1.4, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(90,35,30,0.85)';
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 15, yOf(0.053));
  ctx.quadraticCurveTo(cx, yOf(0.049), cx + 15, yOf(0.053));
  ctx.stroke();
  ctx.fillStyle = 'rgba(150,60,55,0.35)';
  ctx.beginPath();
  ctx.ellipse(cx, yOf(0.045), 10, 3, 0, 0, Math.PI * 2);
  ctx.fill();
  return texture(c);
}
