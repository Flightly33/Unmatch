// Procedural articulated athlete: a joint hierarchy of Object3Ds with sculpted primitive
// meshes (tapered limbs, shaped torso, head with hair, boots). Shared geometries; per-kit
// materials. The animator writes anatomical angles which `applyPose` maps to Euler angles.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { J, JOINT_COUNT, R_FWD, R_HEIGHT, R_PITCH, R_ROLL, R_SIDE, R_YAW, type Pose } from './pose';

/** Segment lengths (m). Standing hip-joint height ~0.95. */
export const RIG = {
  thigh: 0.45,
  shin: 0.43,
  ankle: 0.075,
  hipHalfWidth: 0.1,
  hipDrop: 0.05,
  pelvisHeight: 0.98,
  spine: 0.2,
  chest: 0.26,
  neck: 0.1,
  shoulderHalfWidth: 0.2,
  shoulderDrop: 0.05,
  upperArm: 0.29,
  foreArm: 0.27,
};

export interface Kit {
  shirt: string;
  trim: string;
  shorts: string;
  socks: string;
  skin: string;
  hair: string;
  boots: string;
  gloves?: string;
}

interface Geos {
  pelvis: THREE.BufferGeometry;
  belly: THREE.BufferGeometry;
  chest: THREE.BufferGeometry;
  neck: THREE.BufferGeometry;
  head: THREE.BufferGeometry;
  hair: THREE.BufferGeometry;
  nose: THREE.BufferGeometry;
  ear: THREE.BufferGeometry;
  sleeve: THREE.BufferGeometry;
  upperArm: THREE.BufferGeometry;
  foreArm: THREE.BufferGeometry;
  hand: THREE.BufferGeometry;
  thigh: THREE.BufferGeometry;
  shortsLeg: THREE.BufferGeometry;
  shin: THREE.BufferGeometry;
  sock: THREE.BufferGeometry;
  boot: THREE.BufferGeometry;
  joint: THREE.BufferGeometry;
  number: THREE.BufferGeometry;
}

let geos: Geos | null = null;

/** Tapered limb along -Y from the joint (radius r0 at top, r1 at bottom). */
function limb(len: number, r0: number, r1: number, seg = 10): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r0, r1, len, seg, 1);
  g.translate(0, -len / 2, 0);
  return g;
}

function sharedGeos(): Geos {
  if (geos) return geos;
  const pelvis = new RoundedBoxGeometry(0.3, 0.2, 0.2, 3, 0.07);
  pelvis.translate(0, -0.02, 0);
  const belly = new THREE.CylinderGeometry(0.15, 0.14, RIG.spine + 0.04, 12);
  belly.scale(1.05, 1, 0.75);
  belly.translate(0, RIG.spine / 2, 0);
  const chest = new THREE.CylinderGeometry(0.2, 0.15, RIG.chest + 0.04, 14);
  chest.scale(1, 1, 0.62);
  chest.translate(0, RIG.chest / 2, 0);
  const neck = new THREE.CylinderGeometry(0.052, 0.06, RIG.neck + 0.04, 10);
  neck.translate(0, RIG.neck / 2, 0);
  const head = new THREE.SphereGeometry(0.108, 20, 16);
  head.scale(0.92, 1.12, 1);
  head.translate(0, 0.115, 0.005);
  const hair = new THREE.SphereGeometry(0.114, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.52);
  hair.scale(0.95, 1.12, 1.04);
  hair.rotateX(-0.25);
  hair.translate(0, 0.13, -0.008);
  const nose = new THREE.ConeGeometry(0.018, 0.04, 6);
  nose.rotateX(Math.PI / 2);
  nose.translate(0, 0.1, 0.108);
  const ear = new THREE.SphereGeometry(0.025, 8, 6);
  ear.scale(0.5, 1, 0.8);
  const sleeve = limb(0.13, 0.066, 0.06, 10);
  const upperArm = limb(RIG.upperArm, 0.05, 0.042);
  const foreArm = limb(RIG.foreArm, 0.042, 0.032);
  const hand = new RoundedBoxGeometry(0.06, 0.1, 0.035, 2, 0.015);
  hand.translate(0, -0.05, 0);
  const thigh = limb(RIG.thigh, 0.085, 0.058, 12);
  const shortsLeg = limb(0.24, 0.1, 0.092, 12);
  const shin = limb(RIG.shin, 0.056, 0.038, 10);
  const sock = limb(0.27, 0.06, 0.043, 10);
  sock.translate(0, -0.15, 0);
  const boot = new RoundedBoxGeometry(0.095, 0.075, 0.25, 3, 0.03);
  boot.translate(0, -0.04, 0.055);
  const joint = new THREE.SphereGeometry(1, 10, 8);
  const number = new THREE.PlaneGeometry(0.2, 0.2);
  geos = { pelvis, belly, chest, neck, head, hair, nose, ear, sleeve, upperArm, foreArm, hand, thigh, shortsLeg, shin, sock, boot, joint, number };
  return geos;
}

const LIMB_SIGN: Record<number, number> = {
  [J.thighL]: -1,
  [J.thighR]: -1,
  [J.shinL]: 1,
  [J.shinR]: 1,
  [J.footL]: -1,
  [J.footR]: -1,
  [J.upperArmL]: -1,
  [J.upperArmR]: -1,
  [J.foreArmL]: -1,
  [J.foreArmR]: -1,
};

const RIGHT_SIDE = new Set<number>([J.upperArmR, J.foreArmR, J.thighR, J.shinR, J.footR]);

export class Rig {
  readonly root = new THREE.Group();
  /** Offset node carrying root translation/rotation from the pose. */
  readonly body = new THREE.Group();
  readonly joints: THREE.Object3D[] = [];
  readonly materials: THREE.MeshStandardMaterial[] = [];
  private readonly shirtMat: THREE.MeshStandardMaterial;
  private readonly gloveMat: THREE.MeshStandardMaterial;
  private readonly skinHandMat: THREE.MeshStandardMaterial;
  private readonly hands: THREE.Mesh[] = [];
  /** World-space helpers for effects (ball-holding, foot contact). */
  readonly handR: THREE.Object3D;
  readonly footR: THREE.Object3D;
  readonly headNode: THREE.Object3D;

  constructor(kit: Kit, numberTex: THREE.Texture | null, scale = 1) {
    const g = sharedGeos();
    const mat = (color: string, rough = 0.7): THREE.MeshStandardMaterial => {
      const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0 });
      this.materials.push(m);
      return m;
    };
    this.shirtMat = mat(kit.shirt, 0.62);
    const trim = mat(kit.trim, 0.6);
    const shorts = mat(kit.shorts, 0.65);
    const socks = mat(kit.socks, 0.7);
    const skin = mat(kit.skin, 0.55);
    const hair = mat(kit.hair, 0.85);
    const boots = mat(kit.boots, 0.4);
    this.skinHandMat = skin;
    this.gloveMat = mat(kit.gloves ?? '#d8ff3a', 0.6);

    const mk = (geo: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, cast = true): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo, m);
      mesh.castShadow = cast;
      parent.add(mesh);
      return mesh;
    };
    const node = (parent: THREE.Object3D, x: number, y: number, z: number): THREE.Object3D => {
      const o = new THREE.Object3D();
      o.position.set(x, y, z);
      parent.add(o);
      return o;
    };

    this.root.add(this.body);
    this.root.scale.setScalar(scale);
    const pelvis = node(this.body, 0, RIG.pelvisHeight, 0);
    mk(g.pelvis, shorts, pelvis);
    const spine = node(pelvis, 0, 0.06, 0);
    mk(g.belly, this.shirtMat, spine);
    const chest = node(spine, 0, RIG.spine, 0);
    mk(g.chest, this.shirtMat, chest);
    // Collar trim.
    const collar = mk(new THREE.TorusGeometry(0.065, 0.014, 6, 16), trim, chest, false);
    collar.rotation.x = Math.PI / 2;
    collar.position.set(0, RIG.chest + 0.02, 0);
    if (numberTex) {
      const numMat = new THREE.MeshStandardMaterial({ map: numberTex, transparent: true, roughness: 0.6, depthWrite: false });
      this.materials.push(numMat);
      const num = new THREE.Mesh(g.number, numMat);
      num.position.set(0, RIG.chest * 0.55, -0.098);
      num.rotation.y = Math.PI;
      chest.add(num);
    }
    const neck = node(chest, 0, RIG.chest, 0);
    mk(g.neck, skin, neck);
    const head = node(neck, 0, RIG.neck, 0);
    mk(g.head, skin, head);
    mk(g.hair, hair, head);
    mk(g.nose, skin, head, false);
    for (const sx of [-1, 1]) {
      const e = mk(g.ear, skin, head, false);
      e.position.set(sx * 0.1, 0.11, 0);
    }

    const arm = (side: number): [THREE.Object3D, THREE.Object3D, THREE.Object3D] => {
      // side: +1 = left (+X), -1 = right (-X).
      const sh = node(chest, side * RIG.shoulderHalfWidth, RIG.chest - RIG.shoulderDrop, 0);
      const shoulderBall = mk(g.joint, this.shirtMat, sh);
      shoulderBall.scale.setScalar(0.068);
      mk(g.sleeve, this.shirtMat, sh);
      mk(g.upperArm, skin, sh);
      const el = node(sh, 0, -RIG.upperArm, 0);
      const elb = mk(g.joint, skin, el, false);
      elb.scale.setScalar(0.042);
      mk(g.foreArm, skin, el);
      const hand = mk(g.hand, skin, el);
      hand.position.y = -RIG.foreArm;
      this.hands.push(hand);
      return [sh, el, hand];
    };
    const leg = (side: number): [THREE.Object3D, THREE.Object3D, THREE.Object3D] => {
      const hip = node(pelvis, side * RIG.hipHalfWidth, -RIG.hipDrop, 0);
      mk(g.thigh, skin, hip);
      mk(g.shortsLeg, shorts, hip);
      const knee = node(hip, 0, -RIG.thigh, 0);
      const kb = mk(g.joint, skin, knee, false);
      kb.scale.setScalar(0.058);
      mk(g.shin, skin, knee);
      mk(g.sock, socks, knee);
      const ankle = node(knee, 0, -RIG.shin, 0);
      mk(g.boot, boots, ankle);
      return [hip, knee, ankle];
    };
    const [shL, elL] = arm(1);
    const [shR, elR, handR] = arm(-1);
    const [hipL, kneeL, ankleL] = leg(1);
    const [hipR, kneeR, ankleR] = leg(-1);

    const order: THREE.Object3D[] = [];
    order[J.pelvis] = pelvis;
    order[J.spine] = spine;
    order[J.chest] = chest;
    order[J.neck] = neck;
    order[J.head] = head;
    order[J.upperArmL] = shL;
    order[J.foreArmL] = elL;
    order[J.upperArmR] = shR;
    order[J.foreArmR] = elR;
    order[J.thighL] = hipL;
    order[J.shinL] = kneeL;
    order[J.footL] = ankleL;
    order[J.thighR] = hipR;
    order[J.shinR] = kneeR;
    order[J.footR] = ankleR;
    this.joints = order;
    this.handR = handR;
    this.footR = ankleR;
    this.headNode = head;
  }

  setGloves(on: boolean): void {
    for (const h of this.hands) h.material = on ? this.gloveMat : this.skinHandMat;
  }

  setShirtColor(color: string): void {
    this.shirtMat.color.set(color);
  }

  applyPose(p: Pose): void {
    for (let j = 0; j < JOINT_COUNT; j++) {
      const o = this.joints[j]!;
      const a = p[j * 3]!;
      const b = p[j * 3 + 1]!;
      const c = p[j * 3 + 2]!;
      if (j <= J.head) {
        // Torso: +x bends forward, +y twists left, +z leans right.
        o.rotation.set(a, b, c);
      } else {
        const s = LIMB_SIGN[j]!;
        const right = RIGHT_SIDE.has(j);
        o.rotation.set(s * a, right ? -b : b, right ? -c : c);
      }
    }
    this.body.position.set(-p[R_SIDE]!, p[R_HEIGHT]!, p[R_FWD]!);
    this.body.rotation.set(p[R_PITCH]!, p[R_YAW]!, p[R_ROLL]!, 'YXZ');
  }

  dispose(): void {
    for (const m of this.materials) {
      m.map?.dispose();
      m.dispose();
    }
    this.root.removeFromParent();
  }
}
