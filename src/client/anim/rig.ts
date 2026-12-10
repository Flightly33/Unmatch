// Procedural articulated athlete: a joint hierarchy of Object3Ds carrying sculpted loft
// meshes (anim/bodyParts.ts) with painted kit and face textures (render/kitTextures.ts).
// Geometries are shared between rigs; materials and textures are per player. The animator
// writes anatomical angles which `applyPose` maps to Euler angles.

import * as THREE from 'three';
import { bodyGeometries, hairGeometry, RIG, type HairStyle } from './bodyParts';
import { J, JOINT_COUNT, R_FWD, R_HEIGHT, R_PITCH, R_ROLL, R_SIDE, R_YAW, type Pose } from './pose';

export { RIG };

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

export interface Looks {
  /** Painted shirt (pattern, crest, name and number). */
  shirt: THREE.Texture;
  /** Painted face on the head's skin tone. */
  face: THREE.Texture;
  hair: HairStyle;
  /** Boot sole/stripe accent colour. */
  bootAccent: string;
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
  private readonly sleeveMat: THREE.MeshStandardMaterial;
  private readonly gloveMat: THREE.MeshStandardMaterial;
  private readonly skinHandMat: THREE.MeshStandardMaterial;
  private readonly hands: THREE.Mesh[] = [];
  private readonly textures = new Set<THREE.Texture>();
  /** World-space helpers for effects (ball-holding, foot contact). */
  readonly handR: THREE.Object3D;
  readonly footL: THREE.Object3D;
  readonly footR: THREE.Object3D;
  readonly headNode: THREE.Object3D;

  constructor(kit: Kit, looks: Looks, scale = 1) {
    const g = bodyGeometries();
    const mat = (params: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial => {
      const m = new THREE.MeshStandardMaterial({ metalness: 0, ...params });
      this.materials.push(m);
      return m;
    };
    this.textures.add(looks.shirt);
    this.textures.add(looks.face);
    this.shirtMat = mat({ map: looks.shirt, roughness: 0.68 });
    this.sleeveMat = mat({ color: kit.shirt, roughness: 0.68 });
    const trim = mat({ color: kit.trim, roughness: 0.6 });
    const shorts = mat({ color: kit.shorts, roughness: 0.66 });
    const socks = mat({ color: kit.socks, roughness: 0.78 });
    const skin = mat({ color: kit.skin, roughness: 0.52 });
    const face = mat({ map: looks.face, roughness: 0.52 });
    const hair = mat({ color: kit.hair, roughness: 0.82 });
    const boots = mat({ color: kit.boots, roughness: 0.35, metalness: 0.05 });
    const accent = mat({ color: looks.bootAccent, roughness: 0.45 });
    this.skinHandMat = skin;
    this.gloveMat = mat({ color: kit.gloves ?? '#d8ff3a', roughness: 0.6 });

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
    mk(g.shorts, shorts, pelvis);
    const spine = node(pelvis, 0, 0.06, 0);
    mk(g.belly, this.shirtMat, spine);
    const chest = node(spine, 0, RIG.spine, 0);
    mk(g.chest, this.shirtMat, chest);
    mk(g.collar, trim, chest, false);
    const neck = node(chest, 0, RIG.chest, 0);
    mk(g.neck, skin, neck);
    const head = node(neck, 0, RIG.neck, 0);
    mk(g.head, face, head);
    mk(g.headSkin, skin, head, false);
    const hairGeo = hairGeometry(looks.hair);
    if (hairGeo) mk(hairGeo, hair, head);

    const arm = (side: number): [THREE.Object3D, THREE.Object3D, THREE.Object3D] => {
      // side: +1 = left (+X), -1 = right (-X).
      const sh = node(chest, side * RIG.shoulderHalfWidth, RIG.chest - RIG.shoulderDrop, 0);
      mk(g.sleeve, this.sleeveMat, sh);
      mk(g.sleeveHem, trim, sh, false);
      mk(g.upperArm, skin, sh);
      const el = node(sh, 0, -RIG.upperArm, 0);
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
      mk(g.shortsHem, trim, hip, false);
      const knee = node(hip, 0, -RIG.thigh, 0);
      mk(g.shin, skin, knee);
      mk(g.sock, socks, knee);
      mk(g.sockBand, trim, knee, false);
      const ankle = node(knee, 0, -RIG.shin, 0);
      mk(g.boot, boots, ankle);
      mk(g.sole, accent, ankle, false);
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
    this.footL = ankleL;
    this.footR = ankleR;
    this.headNode = head;
  }

  /** Goalkeeper gloves: bulkier, coloured hands. */
  setGloves(on: boolean): void {
    for (const h of this.hands) {
      h.material = on ? this.gloveMat : this.skinHandMat;
      h.scale.setScalar(on ? 1.28 : 1);
    }
  }

  /** Swaps the painted shirt (e.g. outfield ↔ keeper kit) and the plain sleeve colour. */
  setShirt(texture: THREE.Texture, sleeveColor: string): void {
    this.textures.add(texture);
    this.shirtMat.map = texture;
    this.shirtMat.needsUpdate = true;
    this.sleeveMat.color.set(sleeveColor);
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
        // Limbs hang along -Y: twist about the limb's own axis first, then flex, then
        // abduct about the parent's forward axis. This is the decomposition the leg IK solves.
        const s = LIMB_SIGN[j]!;
        const right = RIGHT_SIDE.has(j);
        o.rotation.set(s * a, right ? -c : c, right ? -b : b, 'ZXY');
      }
    }
    this.body.position.set(-p[R_SIDE]!, p[R_HEIGHT]!, p[R_FWD]!);
    this.body.rotation.set(p[R_PITCH]!, p[R_YAW]!, p[R_ROLL]!, 'YXZ');
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.root.removeFromParent();
  }
}
