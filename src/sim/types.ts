import type { Vec3 } from './vec';
import type { RngState } from './rng';

export type TeamId = 0 | 1;

/** Held-button bitmask sent every tick. The sim derives press/release edges itself. */
export const BTN = {
  SPRINT: 1 << 0,
  SHOOT: 1 << 1,
  PASS: 1 << 2,
  LOB: 1 << 3,
  PUSH: 1 << 4,
  JUMP: 1 << 5,
  SLIDE: 1 << 6,
  STANCE: 1 << 7,
  DIVE: 1 << 8,
  DASH: 1 << 9,
  ABILITY: 1 << 10,
  TACKLE: 1 << 11,
  /** Held while charging a shot: curl it (right mouse while left is held). */
  CURVE: 1 << 12,
  /** Shift lock: the player steers with a camera; the body faces the aim heading. */
  LOCK: 1 << 13,
} as const;

/**
 * One tick of intent for one player — identical for humans, bots and network clients.
 * Movement is world-space (the client resolves camera-relative input before sending).
 * Aim is a ray (camera crosshair for humans); the sim raycasts the arena to find the target.
 */
export interface PlayerInput {
  moveX: number;
  moveZ: number;
  aimOX: number;
  aimOY: number;
  aimOZ: number;
  aimDX: number;
  aimDY: number;
  aimDZ: number;
  buttons: number;
}

export type ActionKind =
  | 'none'
  | 'shoot'
  | 'pass'
  | 'lob'
  | 'push'
  | 'flick'
  | 'rainbow'
  | 'strike'
  | 'tackle'
  | 'slide'
  | 'getup'
  | 'dive'
  | 'gkDive'
  | 'gkThrow'
  | 'gkPunt'
  | 'stumble'
  | 'knockdown'
  | 'celebrate';

/**
 * Locomotion phase, for animation and debugging: `brake` = stick released while moving,
 * `pivot` = braking along the old line before a full reversal. Cuts show as `cutT > 0`.
 */
export type LocoPhase = 'idle' | 'move' | 'brake' | 'pivot';

export type StrikeType = 'kick' | 'volley' | 'sideVolley' | 'jumpKick' | 'header' | 'divingHeader' | 'bicycle' | 'whiff';
export type StrikeIntent = 'shot' | 'pass';
export type ChargeKind = 'none' | 'shoot' | 'pass' | 'lob';

export type KickKind =
  | 'shot'
  | 'pass'
  | 'lob'
  | 'push'
  | 'flick'
  | 'rainbow'
  | 'volley'
  | 'header'
  | 'bicycle'
  | 'tackle'
  | 'slide'
  | 'punt'
  | 'throw';

export type Surface = 'ground' | 'wall' | 'post' | 'net' | 'body' | 'ceiling';

export interface PlayerStats {
  goals: number;
  assists: number;
  shots: number;
  shotsOnTarget: number;
  saves: number;
  passes: number;
  passesCompleted: number;
  tackles: number;
  interceptions: number;
  touches: number;
}

export interface PlayerState {
  id: number;
  team: TeamId;
  slot: number;
  name: string;
  number: number;
  isBot: boolean;

  pos: Vec3;
  vel: Vec3;
  yaw: number;
  onGround: boolean;

  stamina: number;
  exhausted: boolean;
  sprintIdle: number;
  sprinting: boolean;
  /** Defensive stance (Stance held without the ball). */
  stance: boolean;
  /** Close-control dribble stance (Stance held with the ball at your feet). */
  dribbling: boolean;
  isGK: boolean;

  loco: LocoPhase;
  /** Sharp cut: seconds of foot plant left, its side (+1 = turning left) and severity 0..1. */
  cutT: number;
  cutSide: number;
  cutK: number;
  /** Seconds of extra push-off acceleration left after a cut or pivot. */
  pushT: number;
  /** Surge burst: seconds left, its total length, strength 0..1, and cooldown. */
  surgeT: number;
  surgeDur: number;
  surgePow: number;
  cdSurge: number;
  /** Body-contact flinch: seconds left and the shove direction (unit, world XZ). */
  flinchT: number;
  flinchX: number;
  flinchZ: number;
  /** Landing recovery seconds left. */
  landT: number;

  action: ActionKind;
  actionT: number;
  actionDur: number;
  contactT: number;
  actionDone: boolean;
  actionDirX: number;
  actionDirZ: number;
  /** +1 right foot / side, -1 left. */
  actionSide: number;
  actionPower: number;
  actionVariant: number;
  strikeType: StrikeType;
  strikeIntent: StrikeIntent;
  warpX: number;
  warpZ: number;
  /** Second-phase flag used by multi-phase actions (e.g. slide hit a player). */
  actionFlag: boolean;

  charge: number;
  chargeKind: ChargeKind;
  /** 1 while a shot is being curled (Curve held), latched when the shot is released. */
  curl: number;

  cdSlide: number;
  cdTackle: number;
  cdDive: number;
  cdPush: number;
  cdJump: number;
  noTouch: number;
  holdTime: number;

  prevButtons: number;
  stats: PlayerStats;
  /** Admin panel: fly (no gravity; Jump rises, Stance sinks). */
  cheatFly: boolean;
  /** Admin panel: every shot is steered into the opponent's net and passes through players. */
  cheatGoal: boolean;
}

export interface BallState {
  pos: Vec3;
  vel: Vec3;
  spin: Vec3;
  owner: number;
  ownerT: number;
  held: boolean;
  lastTouch: number;
  lastTouchTeam: number;
  prevTouch: number;
  prevTouchTeam: number;
  /** Kind of the last deliberate kick and who made it (for pass completion / assists). */
  lastKick: KickKind | 'none';
  kicker: number;
  lastKickTime: number;
  /** Set when a shot is on target; cleared when anyone else touches it. */
  shotBy: number;
  shotOnTarget: boolean;
  onGround: boolean;
  /** Seconds a loose ball has sat motionless off the ground (lodged on bodies). */
  stuckT: number;
  /** Seconds an auto-goal shot still passes through every player and keeper. */
  ghostT: number;
}

export type MatchPhase = 'kickoff' | 'playing' | 'goal' | 'ended' | 'freeplay';
export type GameMode = 'match' | 'freeplay';
export type Difficulty = 'rookie' | 'pro' | 'elite';

export interface MatchConfig {
  mode: GameMode;
  teamSize: number;
  /** Regulation time in seconds. */
  duration: number;
  difficulty: Difficulty;
  seed: number;
  goldenGoal: boolean;
  /** Seconds of golden-goal overtime before the match ends as a draw (unset or 0 = no limit). */
  overtimeLimit?: number;
}

export interface GoalInfo {
  team: TeamId;
  scorer: number;
  assist: number;
  ownGoal: boolean;
  speed: number;
  time: number;
}

export interface MatchState {
  phase: MatchPhase;
  phaseT: number;
  /** Seconds remaining in regulation, or elapsed overtime when `overtime`. */
  clock: number;
  overtime: boolean;
  score: [number, number];
  kickoffTeam: TeamId;
  lastGoal: GoalInfo | null;
  possession: [number, number];
  winner: -1 | 0 | 1;
  countdown: number;
  /** Free play: seconds until the ball respawns after a goal (0 = none pending). */
  resetTimer: number;
}

export interface RosterEntry {
  team: TeamId;
  name: string;
  number: number;
  isBot: boolean;
}

export type SimEvent =
  | { type: 'kick'; player: number; kind: KickKind; power: number; x: number; y: number; z: number }
  | { type: 'bounce'; surface: Surface; speed: number; x: number; y: number; z: number }
  | { type: 'control'; player: number }
  | { type: 'tackle'; player: number; target: number; success: boolean }
  | { type: 'slide'; player: number }
  | { type: 'knockdown'; player: number; by: number }
  | { type: 'goal'; info: GoalInfo }
  | { type: 'save'; player: number; kind: 'catch' | 'parry' }
  | { type: 'whistle'; kind: 'kickoff' | 'goal' | 'end' | 'overtime' }
  | { type: 'countdown'; n: number }
  | { type: 'jump'; player: number }
  | { type: 'land'; player: number; speed: number }
  | { type: 'bump'; a: number; b: number; speed: number }
  | { type: 'gkRole'; player: number; on: boolean }
  | { type: 'surge'; player: number; power: number }
  | { type: 'dive'; player: number }
  | { type: 'whiff'; player: number }
  | { type: 'netHit'; goal: TeamId; x: number; y: number; z: number; speed: number };

export interface World {
  tick: number;
  time: number;
  config: MatchConfig;
  arena: import('./arena').ArenaDims;
  players: PlayerState[];
  ball: BallState;
  match: MatchState;
  rng: RngState;
  events: SimEvent[];
  /** Current goalkeeper player id per team (-1 = none). */
  gk: [number, number];
}
