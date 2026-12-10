// One rendered athlete: rig + animator + team ring, keeper kit swap and local-player marker.
// Each player's look (skin, hair style and colour, eyes, facial hair, boots) is derived from
// their id, so it is stable across matches and identical for every client online.

import * as THREE from 'three';
import type { PlayerState } from '../../sim';
import { Animator, type AnimContext } from '../anim/animator';
import { HAIR_STYLES, type HairStyle } from '../anim/bodyParts';
import { Rig, type Kit } from '../anim/rig';
import type { TeamBrand } from '../branding';
import { paintFace, paintShirt } from './kitTextures';

const SKINS = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac', '#a0673c', '#d9a066', '#5c3a21'];
const HAIR = ['#1b1b1b', '#3b2416', '#6b4423', '#c8a165', '#2c2c2c', '#8a3b12', '#0e0e0e', '#d9c7a0'];
const EYES = ['#5b3a1e', '#3d2614', '#6b4f2a', '#2f6d8c', '#4f7a3a', '#7a5c3a'];
const BOOTS = ['#111111', '#f5f5f5', '#ff4d2e', '#1e90ff', '#141414', '#ffd400'];
const ACCENTS = ['#f5f5f5', '#ff4d2e', '#ffd400', '#1e90ff', '#00e0a0', '#111111'];
/** Hair style weights, in HAIR_STYLES order: crop, buzz, curly, bun, spiky, mohawk, ponytail, bald. */
const STYLE_WEIGHTS = [28, 20, 14, 8, 9, 5, 8, 8];
const KEEPER_SHIRT = ['#c6ff2e', '#ff2fa8'];

function pickStyle(h: number): HairStyle {
  const total = STYLE_WEIGHTS.reduce((a, b) => a + b, 0);
  let r = h % total;
  for (let i = 0; i < HAIR_STYLES.length; i++) {
    r -= STYLE_WEIGHTS[i]!;
    if (r < 0) return HAIR_STYLES[i]!;
  }
  return 'crop';
}

export class PlayerView {
  readonly rig: Rig;
  /** Surge streak emission: fractional motes owed, and which boot sheds the next one. */
  surgeEmit = 0;
  surgeFoot = 0;
  readonly anim = new Animator();
  private readonly ring: THREE.Mesh;
  private readonly marker: THREE.Mesh | null = null;
  private keeperKit = false;
  private keeperTex: THREE.Texture | null = null;
  private readonly outfieldTex: THREE.Texture;
  private readonly brand: TeamBrand;
  private readonly player: { number: number; name: string };
  private readonly team: number;
  /** World position of the head (for name tags), updated each frame. */
  readonly headPos = new THREE.Vector3();

  constructor(p: PlayerState, brand: TeamBrand, isLocal: boolean) {
    const h = (p.id * 2654435761) >>> 0;
    const h2 = ((p.id + 17) * 2246822519) >>> 0;
    const bootIdx = (h >>> 16) % BOOTS.length;
    let accentIdx = (h2 >>> 4) % ACCENTS.length;
    if (ACCENTS[accentIdx] === BOOTS[bootIdx]) accentIdx = (accentIdx + 1) % ACCENTS.length;
    const kit: Kit = {
      shirt: brand.primary,
      trim: brand.secondary,
      shorts: brand.shorts,
      socks: brand.socks,
      skin: SKINS[h % SKINS.length]!,
      hair: HAIR[(h >>> 8) % HAIR.length]!,
      boots: BOOTS[bootIdx]!,
      gloves: KEEPER_SHIRT[p.team === 0 ? 1 : 0],
    };
    const style = pickStyle(h2 >>> 9);
    const beardRoll = (h2 >>> 20) % 20;
    const beard: 0 | 1 | 2 = style === 'bun' || style === 'ponytail' ? 0 : beardRoll < 5 ? 1 : beardRoll < 8 ? 2 : 0;
    this.brand = brand;
    this.team = p.team;
    this.player = { number: p.number, name: p.name };
    this.outfieldTex = paintShirt({
      base: brand.primary,
      trim: brand.secondary,
      dark: brand.shorts,
      pattern: brand.pattern,
      number: p.number,
      name: p.name,
      crest: brand.name.charAt(0),
      sponsor: brand.sponsor,
    });
    const face = paintFace({ skin: kit.skin, hair: kit.hair, eyes: EYES[(h2 >>> 13) % EYES.length]!, beard });
    const scale = 0.97 + ((h >>> 20) % 7) * 0.01;
    this.rig = new Rig(kit, { shirt: this.outfieldTex, face, hair: style, bootAccent: ACCENTS[accentIdx]! }, scale);

    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(isLocal ? 0.44 : 0.4, isLocal ? 0.54 : 0.46, 32),
      new THREE.MeshBasicMaterial({ color: brand.ui, transparent: true, opacity: isLocal ? 0.85 : 0.35, depthWrite: false }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.025;
    this.ring.renderOrder = 1;
    this.rig.root.add(this.ring);

    if (isLocal) {
      const cone = new THREE.ConeGeometry(0.11, 0.2, 4);
      cone.rotateX(Math.PI);
      this.marker = new THREE.Mesh(cone, new THREE.MeshBasicMaterial({ color: '#ffffff' }));
      this.marker.position.y = 2.25;
      this.rig.root.add(this.marker);
    }
  }

  get object(): THREE.Object3D {
    return this.rig.root;
  }

  private keeperShirt(): THREE.Texture {
    if (!this.keeperTex) {
      this.keeperTex = paintShirt({
        base: KEEPER_SHIRT[this.team]!,
        trim: '#151515',
        dark: '#2a2a2a',
        pattern: 'zigzag',
        number: this.player.number,
        name: this.player.name,
        crest: this.brand.name.charAt(0),
        sponsor: this.brand.sponsor,
      });
    }
    return this.keeperTex;
  }

  update(p: PlayerState, ctx: AnimContext, x: number, y: number, z: number, yaw: number, hasBall: boolean): void {
    if (p.isGK !== this.keeperKit) {
      this.keeperKit = p.isGK;
      if (p.isGK) this.rig.setShirt(this.keeperShirt(), KEEPER_SHIRT[this.team]!);
      else this.rig.setShirt(this.outfieldTex, this.brand.primary);
      this.rig.setGloves(p.isGK);
    }
    const pose = this.anim.update(p, ctx, x, z, yaw);
    this.rig.applyPose(pose);
    const root = this.rig.root;
    root.position.set(x, y, z);
    root.rotation.y = yaw;
    // Ring stays on the ground even while jumping.
    this.ring.position.y = 0.025 - y;
    const mat = this.ring.material as THREE.MeshBasicMaterial;
    mat.opacity = hasBall ? 0.95 : this.marker ? 0.8 : 0.32;
    if (this.marker) {
      this.marker.rotation.y += ctx.dt * 2.5;
      this.marker.position.y = 2.2 + Math.sin(ctx.time * 3) * 0.04;
    }
    this.headPos.set(x, y + 2.05, z);
  }

  dispose(): void {
    this.ring.geometry.dispose();
    (this.ring.material as THREE.Material).dispose();
    if (this.marker) {
      this.marker.geometry.dispose();
      (this.marker.material as THREE.Material).dispose();
    }
    this.rig.dispose();
  }
}
