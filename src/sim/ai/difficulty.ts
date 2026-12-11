import type { Difficulty } from '../types';

export interface DifficultyParams {
  /** Reaction delay before responding to new ball events (s). */
  react: number;
  /** Carrier decision interval (s). */
  decide: number;
  /** Aim error standard deviation at the goal (m) for a 20 m shot. */
  aimErr: number;
  /** Probability-per-second scale for attempting a well-timed tackle. */
  tackleSkill: number;
  /** Keeper reaction delay (s). */
  gkReact: number;
  /** Keeper dives early/late jitter (s). */
  gkJitter: number;
  shootRange: number;
  /** Minimum shot quality to pull the trigger. */
  shootThreshold: number;
  /** How willing bots are to attempt volleys/headers (0..1). */
  volleyWill: number;
  /** Uses defensive stance and slide tackles. */
  usesStance: boolean;
  slideWill: number;
  /** Stamina level below which bots stop sprinting. */
  sprintReserve: number;
  pushWill: number;
}

export const DIFFICULTY: Record<Difficulty, DifficultyParams> = {
  rookie: {
    react: 0.36,
    decide: 0.34,
    aimErr: 2.0,
    tackleSkill: 0.9,
    gkReact: 0.34,
    gkJitter: 0.12,
    shootRange: 17,
    shootThreshold: 0.52,
    volleyWill: 0.25,
    usesStance: false,
    slideWill: 0.15,
    sprintReserve: 0.45,
    pushWill: 0.15,
  },
  pro: {
    react: 0.22,
    decide: 0.22,
    aimErr: 1.2,
    tackleSkill: 1.8,
    gkReact: 0.21,
    gkJitter: 0.07,
    shootRange: 21,
    shootThreshold: 0.46,
    volleyWill: 0.6,
    usesStance: true,
    slideWill: 0.35,
    sprintReserve: 0.3,
    pushWill: 0.35,
  },
  elite: {
    react: 0.12,
    decide: 0.14,
    aimErr: 0.65,
    tackleSkill: 3.0,
    gkReact: 0.13,
    gkJitter: 0.04,
    shootRange: 24,
    shootThreshold: 0.42,
    volleyWill: 0.9,
    usesStance: true,
    slideWill: 0.5,
    sprintReserve: 0.2,
    pushWill: 0.55,
  },
};

/**
 * Bot strength on a continuous scale, for the offline Bot Ladder. 0 is a beginner level
 * (gentler than Rookie), 1/6 is Rookie, 1/2 is Pro, 5/6 is Elite and 1 is a level past Elite.
 * Numbers are interpolated linearly between those anchors; stance switches on halfway between
 * Rookie and Pro.
 */
const BEGINNER: DifficultyParams = {
  react: 0.46,
  decide: 0.42,
  aimErr: 2.7,
  tackleSkill: 0.55,
  gkReact: 0.42,
  gkJitter: 0.16,
  shootRange: 15,
  shootThreshold: 0.56,
  volleyWill: 0.12,
  usesStance: false,
  slideWill: 0.06,
  sprintReserve: 0.55,
  pushWill: 0.06,
};

const BEYOND_ELITE: DifficultyParams = {
  react: 0.09,
  decide: 0.11,
  aimErr: 0.52,
  tackleSkill: 3.5,
  gkReact: 0.105,
  gkJitter: 0.03,
  shootRange: 25,
  shootThreshold: 0.4,
  volleyWill: 0.95,
  usesStance: true,
  slideWill: 0.56,
  sprintReserve: 0.15,
  pushWill: 0.62,
};

const SKILL_ANCHORS: readonly [number, DifficultyParams][] = [
  [0, BEGINNER],
  [1 / 6, DIFFICULTY.rookie],
  [1 / 2, DIFFICULTY.pro],
  [5 / 6, DIFFICULTY.elite],
  [1, BEYOND_ELITE],
];

export function skillParams(skill: number): DifficultyParams {
  const s = Number.isFinite(skill) ? Math.min(1, Math.max(0, skill)) : 0;
  let i = 0;
  while (i < SKILL_ANCHORS.length - 2 && s > SKILL_ANCHORS[i + 1]![0]) i++;
  const [s0, a] = SKILL_ANCHORS[i]!;
  const [s1, b] = SKILL_ANCHORS[i + 1]!;
  const t = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
  const mix = (x: number, y: number): number => x + (y - x) * t;
  const stance = mix(a.usesStance ? 1 : 0, b.usesStance ? 1 : 0);
  return {
    react: mix(a.react, b.react),
    decide: mix(a.decide, b.decide),
    aimErr: mix(a.aimErr, b.aimErr),
    tackleSkill: mix(a.tackleSkill, b.tackleSkill),
    gkReact: mix(a.gkReact, b.gkReact),
    gkJitter: mix(a.gkJitter, b.gkJitter),
    shootRange: mix(a.shootRange, b.shootRange),
    shootThreshold: mix(a.shootThreshold, b.shootThreshold),
    volleyWill: mix(a.volleyWill, b.volleyWill),
    usesStance: stance >= 0.5,
    slideWill: mix(a.slideWill, b.slideWill),
    sprintReserve: mix(a.sprintReserve, b.sprintReserve),
    pushWill: mix(a.pushWill, b.pushWill),
  };
}
