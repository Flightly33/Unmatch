// Bot Ladder: an offline ranked climb against bots, saved in this browser.
//
// Same tiers as online ranked (Bronze III up to Legend), but its own points, so it never
// touches the online rating. Every division is 100 RP. Wins earn RP (more for a big margin
// and on a winning streak), draws a little, losses cost RP by tier. A loss only drops a
// division when it comes at 0 RP, so a single bad game never demotes straight after a
// promotion. Bots get gradually smarter with every division (see `skillParams`).
//
// Pure logic plus a small storage wrapper, so it runs in tests without a browser.

import { TIERS, type Tier } from '../../net/ranks';

export const LADDER_DIV = 100;
/** Divisions below Legend: 6 tiers x 3. Legend starts at this step. */
export const LADDER_STEPS = (TIERS.length - 1) * 3;
export const LEGEND_POINTS = LADDER_STEPS * LADDER_DIV;
export const LADDER_TEAM_SIZES = [1, 2, 3] as const;
/** Regulation time and the golden-goal cap (then it's a draw), as in online ranked. */
export const LADDER_DURATION = 180;
export const LADDER_OVERTIME_LIMIT = 120;
export const LADDER_HISTORY = 10;

export const WIN_BASE = 30;
export const MARGIN_BONUS = 5;
export const MARGIN_BONUS_MAX = 10;
export const STREAK_BONUS = 5;
export const DRAW_POINTS = 5;
/** Extra cost for leaving a ladder match unfinished. */
export const FORFEIT_EXTRA = 5;
/** RP a loss costs, by tier index (Bronze .. Legend). */
export const LOSS_BY_TIER: readonly number[] = [12, 15, 18, 20, 22, 25, 25];

export type LadderOutcome = 'win' | 'loss' | 'draw' | 'forfeit';

export interface LadderEntry {
  outcome: LadderOutcome;
  delta: number;
  /** Goals for / against (the human's team first); [0, 0] for a forfeit. */
  score: [number, number];
  teamSize: number;
  pointsAfter: number;
  at: number;
}

export interface LadderState {
  version: 1;
  points: number;
  wins: number;
  losses: number;
  draws: number;
  /** > 0: wins in a row; < 0: losses (forfeits included) in a row; a draw resets it. */
  streak: number;
  /** Highest points ever reached. */
  best: number;
  teamSize: number;
  /** A ladder match in progress; if the page closes before it ends it counts as a forfeit. */
  pending: { points: number; teamSize: number; startedAt: number } | null;
  history: LadderEntry[];
}

export interface LadderRank {
  /** "Gold II", "Legend". */
  label: string;
  tier: Tier;
  tierIndex: number;
  /** 3 (lowest) .. 1; 0 for Legend. */
  division: number;
  /** 0 (Bronze III) .. LADDER_STEPS (Legend). */
  step: number;
  /** Points inside the division (Legend: Legend points, unbounded). */
  rp: number;
  /** 0..1 through the division (1 at Legend). */
  progress: number;
  legend: boolean;
}

export interface DeltaPart {
  label: string;
  value: number;
}

export interface LadderResult {
  outcome: LadderOutcome;
  delta: number;
  parts: DeltaPart[];
  before: LadderRank;
  after: LadderRank;
  promoted: boolean;
  demoted: boolean;
  /** Reached Legend for the first time, or a new best rank. */
  newBest: boolean;
}

const ROMAN = ['', 'I', 'II', 'III'];

export function freshLadder(): LadderState {
  return { version: 1, points: 0, wins: 0, losses: 0, draws: 0, streak: 0, best: 0, teamSize: 3, pending: null, history: [] };
}

export function ladderRank(points: number): LadderRank {
  const p = Math.max(0, Math.floor(points));
  const step = Math.min(LADDER_STEPS, Math.floor(p / LADDER_DIV));
  if (step >= LADDER_STEPS) {
    const tierIndex = TIERS.length - 1;
    return { label: TIERS[tierIndex]!.name, tier: TIERS[tierIndex]!, tierIndex, division: 0, step, rp: p - LEGEND_POINTS, progress: 1, legend: true };
  }
  const tierIndex = Math.floor(step / 3);
  const division = 3 - (step % 3);
  const rp = p - step * LADDER_DIV;
  const tier = TIERS[tierIndex]!;
  return { label: `${tier.name} ${ROMAN[division]}`, tier, tierIndex, division, step, rp, progress: rp / LADDER_DIV, legend: false };
}

/** Bot strength for a ladder position: 0 at Bronze III, 1 at Legend. */
export function ladderSkill(points: number): number {
  return ladderRank(points).step / LADDER_STEPS;
}

/** "Gold-level bots" style description of the opponents at a ladder position. */
export function opponentLabel(points: number): string {
  const r = ladderRank(points);
  return `${r.tier.name}-level bots`;
}

/** RP for a result, with its breakdown. Losses are returned as negative numbers. */
export function ladderDelta(state: LadderState, outcome: LadderOutcome, goalsFor: number, goalsAgainst: number): { delta: number; parts: DeltaPart[] } {
  const r = ladderRank(state.points);
  const parts: DeltaPart[] = [];
  if (outcome === 'win') {
    parts.push({ label: 'Win', value: WIN_BASE });
    const margin = Math.min(MARGIN_BONUS_MAX, Math.max(0, goalsFor - goalsAgainst - 1) * MARGIN_BONUS);
    if (margin > 0) parts.push({ label: 'Margin', value: margin });
    // This win makes it three or more in a row.
    if (state.streak >= 2) parts.push({ label: 'Streak', value: STREAK_BONUS });
  } else if (outcome === 'draw') {
    parts.push({ label: 'Draw', value: DRAW_POINTS });
  } else {
    const loss = LOSS_BY_TIER[Math.min(LOSS_BY_TIER.length - 1, r.tierIndex)]!;
    parts.push({ label: outcome === 'forfeit' ? 'Left early' : 'Loss', value: -loss });
    if (outcome === 'forfeit') parts.push({ label: 'Forfeit', value: -FORFEIT_EXTRA });
  }
  return { delta: parts.reduce((a, b) => a + b.value, 0), parts };
}

/**
 * Points after a change. Gains add up freely. A loss empties the current division first:
 * with RP left it can't go below the division's start; only a loss at 0 RP drops a division.
 */
export function applyPoints(points: number, delta: number): number {
  if (delta >= 0) return points + delta;
  const r = ladderRank(points);
  const floor = r.step * LADDER_DIV;
  if (r.rp > 0) return Math.max(floor, points + delta);
  return Math.max(0, points + delta);
}

/** Record a finished (or abandoned) ladder match. Returns the new state; never mutates. */
export function recordResult(state: LadderState, outcome: LadderOutcome, goalsFor: number, goalsAgainst: number, teamSize: number, now: number): { state: LadderState; result: LadderResult } {
  // A forfeit is charged at the position the match started from.
  const base = outcome === 'forfeit' && state.pending ? { ...state, points: state.pending.points } : state;
  const { delta, parts } = ladderDelta(base, outcome, goalsFor, goalsAgainst);
  const before = ladderRank(base.points);
  const points = applyPoints(base.points, delta);
  const after = ladderRank(points);
  const entry: LadderEntry = {
    outcome,
    delta: points - base.points,
    score: outcome === 'forfeit' ? [0, 0] : [goalsFor, goalsAgainst],
    teamSize,
    pointsAfter: points,
    at: now,
  };
  const next: LadderState = {
    ...base,
    points,
    wins: base.wins + (outcome === 'win' ? 1 : 0),
    losses: base.losses + (outcome === 'loss' || outcome === 'forfeit' ? 1 : 0),
    draws: base.draws + (outcome === 'draw' ? 1 : 0),
    streak: outcome === 'win' ? Math.max(0, base.streak) + 1 : outcome === 'draw' ? 0 : Math.min(0, base.streak) - 1,
    best: Math.max(base.best, points),
    teamSize,
    pending: null,
    history: [entry, ...base.history].slice(0, LADDER_HISTORY),
  };
  return {
    state: next,
    result: {
      outcome,
      delta: points - base.points,
      parts,
      before,
      after,
      promoted: after.step > before.step,
      demoted: after.step < before.step,
      newBest: points > base.best && after.step > ladderRank(base.best).step,
    },
  };
}

export function startMatch(state: LadderState, teamSize: number, now: number): LadderState {
  return { ...state, teamSize, pending: { points: state.points, teamSize, startedAt: now } };
}

// ---------------------------------------------------------------------------------------
// Saving

const int = (v: unknown, lo: number, hi: number, def = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : def;

const OUTCOMES: readonly LadderOutcome[] = ['win', 'loss', 'draw', 'forfeit'];

/** Defensive load: anything malformed falls back to safe values. */
export function sanitizeLadder(raw: unknown): LadderState {
  const d = freshLadder();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Record<string, unknown>;
  const MAX = 1e7;
  const points = int(r.points, 0, MAX);
  const teamSize = (LADDER_TEAM_SIZES as readonly number[]).includes(r.teamSize as number) ? (r.teamSize as number) : d.teamSize;
  let pending: LadderState['pending'] = null;
  if (r.pending && typeof r.pending === 'object') {
    const pr = r.pending as Record<string, unknown>;
    pending = {
      points: int(pr.points, 0, MAX, points),
      teamSize: (LADDER_TEAM_SIZES as readonly number[]).includes(pr.teamSize as number) ? (pr.teamSize as number) : teamSize,
      startedAt: int(pr.startedAt, 0, 1e15),
    };
  }
  const history: LadderEntry[] = [];
  if (Array.isArray(r.history)) {
    for (const e of r.history.slice(0, LADDER_HISTORY)) {
      if (!e || typeof e !== 'object') continue;
      const x = e as Record<string, unknown>;
      if (!OUTCOMES.includes(x.outcome as LadderOutcome)) continue;
      const sc = Array.isArray(x.score) ? x.score : [];
      history.push({
        outcome: x.outcome as LadderOutcome,
        delta: int(x.delta, -1000, 1000),
        score: [int(sc[0], 0, 99), int(sc[1], 0, 99)],
        teamSize: int(x.teamSize, 1, 3, 3),
        pointsAfter: int(x.pointsAfter, 0, MAX),
        at: int(x.at, 0, 1e15),
      });
    }
  }
  return {
    version: 1,
    points,
    wins: int(r.wins, 0, MAX),
    losses: int(r.losses, 0, MAX),
    draws: int(r.draws, 0, MAX),
    streak: int(r.streak, -MAX, MAX),
    best: Math.max(points, int(r.best, 0, MAX)),
    teamSize,
    pending,
    history,
  };
}

/** Minimal storage interface (localStorage in the browser, a stub in tests). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export class LadderStore {
  constructor(
    private readonly key: string,
    private readonly store: KeyValueStore | null,
  ) {}

  load(): LadderState {
    try {
      const s = this.store?.getItem(this.key);
      return sanitizeLadder(s ? JSON.parse(s) : null);
    } catch {
      return freshLadder();
    }
  }

  save(state: LadderState): void {
    try {
      this.store?.setItem(this.key, JSON.stringify(state));
    } catch {
      // Private mode / quota: the ladder just won't persist.
    }
  }
}
