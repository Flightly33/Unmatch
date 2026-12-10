// One rendered athlete: rig + animator + team ring, keeper kit swap and local-player marker.

import * as THREE from 'three';
import type { PlayerState } from '../../sim';
import { Animator, type AnimContext } from '../anim/animator';
import { Rig, type Kit } from '../anim/rig';
import type { TeamBrand } from '../branding';
import { makeNumberTex } from './playerAssets';

const SKINS = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac', '#a0673c', '#d9a066', '#5c3a21'];
const HAIR = ['#1b1b1b', '#3b2416', '#6b4423', '#c8a165', '#2c2c2c', '#8a3b12', '#0e0e0e', '#d9c7a0'];
const KEEPER_SHIRT = ['#c6ff2e', '#ff2fa8'];

export class PlayerView {
  readonly rig: Rig;
  readonly anim = new Animator();
  private readonly ring: THREE.Mesh;
  private readonly marker: THREE.Mesh | null = null;
  private keeperKit = false;
  private readonly shirt: string;
  private readonly team: number;
  /** World position of the head (for name tags), updated each frame. */
  readonly headPos = new THREE.Vector3();

  constructor(p: PlayerState, brand: TeamBrand, isLocal: boolean) {
    const h = (p.id * 2654435761) >>> 0;
    const kit: Kit = {
      shirt: brand.primary,
      trim: brand.secondary,
      shorts: brand.shorts,
      socks: brand.socks,
      skin: SKINS[h % SKINS.length]!,
      hair: HAIR[(h >>> 8) % HAIR.length]!,
      boots: ['#111111', '#f5f5f5', '#ff4d2e', '#1e90ff'][(h >>> 16) % 4]!,
      gloves: KEEPER_SHIRT[p.team === 0 ? 1 : 0],
    };
    this.shirt = brand.primary;
    this.team = p.team;
    const scale = 0.97 + ((h >>> 20) % 7) * 0.01;
    this.rig = new Rig(kit, makeNumberTex(p.number, brand.secondary, brand.shorts), scale);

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

  update(p: PlayerState, ctx: AnimContext, x: number, y: number, z: number, yaw: number, hasBall: boolean): void {
    if (p.isGK !== this.keeperKit) {
      this.keeperKit = p.isGK;
      this.rig.setShirtColor(p.isGK ? KEEPER_SHIRT[this.team]! : this.shirt);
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
