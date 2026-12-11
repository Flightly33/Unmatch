// Ranked play rules shared by the browser client and the server: tiers, rating changes and
// account-field validation. Engine-agnostic (no DOM, no Node, no Colyseus).
//
// Rating is an Elo number every account starts at START_RATING. The first PLACEMENT_GAMES
// matches move it fast and the rank stays hidden ("Placement 2/5") until they are done.
// Team matches compare each team's average rating, so a strong player carrying a weak team
// gains more for a win and loses less for a loss.

export const RANKED_ROOM = 'ranked';
export const RANKED_TEAM_SIZES = [1, 2, 3] as const;
export const RANKED_DURATION = 180;
/** Golden goal in ranked lasts at most this long, then it's a draw (stalling can't hold a room forever). */
export const RANKED_OVERTIME_LIMIT = 120;
export const START_RATING = 1000;
export const PLACEMENT_GAMES = 5;
/** Leaving a ranked match early always costs at least this much. */
export const LEAVE_PENALTY = 20;

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 16;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 72;

export interface RankProfile {
  username: string;
  rating: number;
  games: number;
  wins: number;
  losses: number;
  /** 1-based leaderboard position once placed; 0 while in placements. */
  position?: number;
}

export interface LeaderboardEntry {
  position: number;
  username: string;
  rating: number;
  games: number;
  wins: number;
  losses: number;
}

/** Server -> client after a ranked match (or after leaving one). */
export interface RankResult {
  outcome: 'win' | 'loss' | 'draw' | 'left';
  before: number;
  after: number;
  delta: number;
  games: number;
}

export interface Tier {
  name: string;
  /** Lowest rating in the tier. */
  min: number;
  color: string;
}

export const TIERS: readonly Tier[] = [
  { name: 'Bronze', min: 0, color: '#c98a55' },
  { name: 'Silver', min: 800, color: '#c4cdd8' },
  { name: 'Gold', min: 1000, color: '#f2c14e' },
  { name: 'Platinum', min: 1200, color: '#5ee0c8' },
  { name: 'Diamond', min: 1400, color: '#7fb6ff' },
  { name: 'Champion', min: 1600, color: '#d58bff' },
  { name: 'Legend', min: 1800, color: '#ff6b7a' },
];

export interface Rank {
  /** "Gold II", "Legend", or "Placement 2/5". */
  label: string;
  tier: Tier | null;
  /** 3 (lowest) .. 1; 0 for the top tier, which has no divisions. */
  division: number;
  placement: boolean;
  /** 0..1 progress through the current division (for a bar). */
  progress: number;
}

const ROMAN = ['', 'I', 'II', 'III'];

export function rankFor(rating: number, games: number): Rank {
  if (games < PLACEMENT_GAMES) {
    return { label: `Placement ${games}/${PLACEMENT_GAMES}`, tier: null, division: 0, placement: true, progress: games / PLACEMENT_GAMES };
  }
  let i = TIERS.length - 1;
  while (i > 0 && rating < TIERS[i]!.min) i--;
  const tier = TIERS[i]!;
  const next = TIERS[i + 1];
  if (!next) return { label: tier.name, tier, division: 0, placement: false, progress: 1 };
  // Bronze spans 0..800 but divisions only split its top 300 so new low ratings read as Bronze III.
  const lo = i === 0 ? next.min - 300 : tier.min;
  const span = (next.min - lo) / 3;
  const step = Math.max(0, Math.min(2, Math.floor((rating - lo) / span)));
  const division = 3 - step;
  const start = lo + step * span;
  const progress = Math.max(0, Math.min(1, (rating - start) / span));
  return { label: `${tier.name} ${ROMAN[division]}`, tier, division, placement: false, progress };
}

/** K factor: big swings during placements, settling as an account plays more. */
export function kFactor(games: number): number {
  return games < PLACEMENT_GAMES ? 60 : games < 20 ? 36 : 24;
}

/**
 * Rating change for one player. `score` is 1 for a win, 0.5 for a draw, 0 for a loss.
 * A win is always worth at least +1 and a loss always costs at least 1.
 */
export function ratingChange(teamAvg: number, oppAvg: number, score: number, games: number): number {
  const expected = 1 / (1 + 10 ** ((oppAvg - teamAvg) / 400));
  let d = Math.round(kFactor(games) * (score - expected));
  if (score === 1) d = Math.max(1, d);
  if (score === 0) d = Math.min(-1, d);
  return d;
}

export function leaveChange(teamAvg: number, oppAvg: number, games: number): number {
  return Math.min(-LEAVE_PENALTY, ratingChange(teamAvg, oppAvg, 0, games));
}

/** Letters, digits and underscores; returns an error message or '' when valid. */
export function usernameProblem(u: unknown): string {
  if (typeof u !== 'string') return 'Pick a username.';
  if (u.length < USERNAME_MIN || u.length > USERNAME_MAX) return `Usernames are ${USERNAME_MIN}-${USERNAME_MAX} characters.`;
  if (!/^[A-Za-z0-9_]+$/.test(u)) return 'Use only letters, numbers and _ in your username.';
  return '';
}

export function passwordProblem(p: unknown): string {
  if (typeof p !== 'string') return 'Pick a password.';
  if (p.length < PASSWORD_MIN) return `Passwords need at least ${PASSWORD_MIN} characters.`;
  if (p.length > PASSWORD_MAX) return `Passwords are at most ${PASSWORD_MAX} characters.`;
  return '';
}

/**
 * Split players into two teams of similar total rating (best player to team 0, then a snake
 * draft: 0 1 1 0 0 1 ...). Returns the team for each input index.
 */
export function balanceTeams(ratings: readonly number[]): (0 | 1)[] {
  const order = ratings.map((r, i) => ({ r, i })).sort((a, b) => b.r - a.r);
  const teams: (0 | 1)[] = ratings.map(() => 0);
  order.forEach((o, k) => {
    teams[o.i] = (k % 4 === 0 || k % 4 === 3 ? 0 : 1) as 0 | 1;
  });
  return teams;
}
