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
