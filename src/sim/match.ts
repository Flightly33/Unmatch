// Match flow: kickoff countdown -> playing -> goal celebration -> kickoff ... -> full time,
// with optional golden-goal overtime. Free play has no clock and respawns the ball.

import { placeBall } from './ball';
import { cancelCharge, startAction } from './actions';
import { ACTION, BALL, MATCH } from './config';
import { rngNext } from './rng';
import type { GoalInfo, MatchConfig, MatchState, TeamId, World } from './types';

export function createMatchState(config: MatchConfig): MatchState {
  return {
    phase: config.mode === 'freeplay' ? 'freeplay' : 'kickoff',
    phaseT: 0,
    clock: config.duration,
    overtime: false,
    score: [0, 0],
    kickoffTeam: 0,
    lastGoal: null,
    possession: [0, 0],
    winner: -1,
    countdown: 0,
    resetTimer: 0,
  };
}

type Spot = [number, number];

/** Kickoff spots in team frame: x in halfW units, z in meters from center (negative = own half). */
function formation(n: number, kicking: boolean, W: number, L: number, centerR: number): Spot[] {
  const gk: Spot = [0, -L + 1.3];
  const near = kicking ? -0.9 : -(centerR + 1);
  switch (n) {
    case 1:
      return [[0, near]];
    case 2:
      return kicking ? [[0, near], [0.35 * W, -0.45 * L]] : [[0, near], [-0.3 * W, -0.5 * L]];
    case 3:
      return kicking ? [[0, near], [-0.45 * W, -0.3 * L], gk] : [[0, near], [0.4 * W, -0.45 * L], gk];
    case 4:
      return kicking
        ? [[0, near], [-0.5 * W, -0.22 * L], [0.45 * W, -0.45 * L], gk]
        : [[0, near], [-0.45 * W, -0.35 * L], [0.45 * W, -0.5 * L], gk];
    default: {
      const base: Spot[] = kicking
        ? [[0, near], [-0.55 * W, -0.18 * L], [0.55 * W, -0.18 * L], [0, -0.5 * L], gk]
        : [[0, near], [-0.5 * W, -0.3 * L], [0.5 * W, -0.3 * L], [0, -0.55 * L], gk];
      // Extra players (n > 5) spread along the defensive line.
      for (let i = 5; i < n; i++) base.splice(i - 1, 0, [((i % 2) * 2 - 1) * 0.3 * W, -0.65 * L]);
      return base;
    }
  }
}

export function resetForKickoff(w: World, kickoffTeam: TeamId): void {
  const m = w.match;
  const a = w.arena;
  m.phase = 'kickoff';
  m.phaseT = 0;
  m.kickoffTeam = kickoffTeam;
  m.countdown = 0;
  placeBall(w.ball, 0, BALL.radius, 0);
  w.ball.lastTouch = -1;
  w.ball.prevTouch = -1;
  w.ball.lastTouchTeam = -1;
  w.ball.prevTouchTeam = -1;
  w.ball.lastKick = 'none';
  w.ball.kicker = -1;
  const n = w.config.teamSize;
  for (const team of [0, 1] as TeamId[]) {
    const spots = formation(n, team === kickoffTeam, a.halfW, a.halfL, a.centerR);
    const sgn = team === 0 ? 1 : -1;
    for (const p of w.players) {
      if (p.team !== team) continue;
      const s = spots[Math.min(p.slot, spots.length - 1)]!;
      p.pos.x = s[0] * sgn;
      p.pos.y = 0;
      p.pos.z = s[1] * sgn;
      p.vel.x = p.vel.y = p.vel.z = 0;
      p.yaw = team === 0 ? 0 : Math.PI;
      p.onGround = true;
      p.action = 'none';
      p.actionT = 0;
      p.stance = false;
      p.dribbling = false;
      p.isGK = false;
      p.noTouch = 0;
      p.surgeT = 0;
      p.cutT = 0;
      p.pushT = 0;
      p.flinchT = 0;
      p.landT = 0;
      p.loco = 'idle';
      p.holdTime = 0;
      p.stamina = Math.max(p.stamina, 0.6);
      p.exhausted = false;
      cancelCharge(p);
    }
  }
  w.gk[0] = -1;
  w.gk[1] = -1;
}

export const isFrozen = (w: World): boolean => w.match.phase === 'kickoff';

function endMatch(w: World): void {
  const m = w.match;
  m.phase = 'ended';
  m.phaseT = 0;
  m.winner = m.score[0] > m.score[1] ? 0 : m.score[1] > m.score[0] ? 1 : -1;
  w.events.push({ type: 'whistle', kind: 'end' });
}

export function updateMatch(w: World, dt: number): void {
  const m = w.match;
  m.phaseT += dt;
  switch (m.phase) {
    case 'kickoff': {
      const remaining = MATCH.kickoffCountdown - m.phaseT;
      const n = Math.ceil(remaining);
      if (remaining > 0 && n !== m.countdown) {
        m.countdown = n;
        w.events.push({ type: 'countdown', n });
      }
      if (remaining <= 0) {
        m.phase = 'playing';
        m.phaseT = 0;
        m.countdown = 0;
        w.events.push({ type: 'whistle', kind: 'kickoff' });
      }
      break;
    }
    case 'playing': {
      if (w.ball.owner >= 0) m.possession[w.players[w.ball.owner]!.team]! += dt;
      if (m.overtime) {
        m.clock += dt;
        const limit = w.config.overtimeLimit ?? 0;
        if (limit > 0 && m.clock >= limit) endMatch(w);
      } else {
        m.clock -= dt;
        if (m.clock <= 0) {
          m.clock = 0;
          if (m.score[0] === m.score[1] && w.config.goldenGoal) {
            m.overtime = true;
            w.events.push({ type: 'whistle', kind: 'overtime' });
            resetForKickoff(w, rngNext(w.rng) < 0.5 ? 0 : 1);
          } else {
            endMatch(w);
          }
        }
      }
      break;
    }
    case 'goal': {
      if (m.phaseT >= MATCH.goalCelebration) {
        if (m.overtime || m.clock <= 0) endMatch(w);
        else resetForKickoff(w, m.kickoffTeam);
      }
      break;
    }
    case 'freeplay': {
      if (w.ball.owner >= 0) m.possession[w.players[w.ball.owner]!.team]! += dt;
      if (m.resetTimer > 0) {
        m.resetTimer -= dt;
        if (m.resetTimer <= 0) {
          m.resetTimer = 0;
          respawnBallNearHuman(w);
        }
      }
      break;
    }
    case 'ended':
      break;
  }
}

/** Free play: put the ball in front of the first human (or center). */
export function respawnBallNearHuman(w: World): void {
  const h = w.players.find((p) => !p.isBot) ?? w.players[0];
  if (!h) {
    placeBall(w.ball, 0, BALL.radius, 0);
    return;
  }
  const x = h.pos.x + Math.sin(h.yaw) * 2;
  const z = h.pos.z + Math.cos(h.yaw) * 2;
  const lim = w.arena.halfL - 3;
  placeBall(w.ball, Math.max(-w.arena.halfW + 2, Math.min(w.arena.halfW - 2, x)), 0.6, Math.max(-lim, Math.min(lim, z)));
}

/** Called when the whole ball is inside `defending`'s goal. */
export function scoreGoal(w: World, defending: TeamId): void {
  const m = w.match;
  if (m.phase !== 'playing' && m.phase !== 'freeplay') return;
  if (m.phase === 'freeplay' && m.resetTimer > 0) return;
  const b = w.ball;
  const team: TeamId = defending === 0 ? 1 : 0;
  let scorer = b.lastTouch;
  let ownGoal = false;
  if (scorer >= 0 && w.players[scorer]!.team !== team) ownGoal = true;
  let assist = -1;
  if (!ownGoal && b.prevTouch >= 0 && b.prevTouchTeam === team && b.prevTouch !== scorer) assist = b.prevTouch;
  if (scorer < 0) scorer = -1;
  m.score[team]++;
  if (scorer >= 0 && !ownGoal) w.players[scorer]!.stats.goals++;
  if (assist >= 0) w.players[assist]!.stats.assists++;
  const elapsed = m.overtime ? w.config.duration + m.clock : w.config.duration - m.clock;
  const info: GoalInfo = {
    team,
    scorer,
    assist,
    ownGoal,
    speed: Math.sqrt(b.vel.x * b.vel.x + b.vel.y * b.vel.y + b.vel.z * b.vel.z),
    time: elapsed,
  };
  m.lastGoal = info;
  w.events.push({ type: 'goal', info });
  if (m.phase === 'freeplay') {
    m.resetTimer = MATCH.freeplayGoalReset;
    return;
  }
  m.phase = 'goal';
  m.phaseT = 0;
  m.kickoffTeam = defending;
  w.events.push({ type: 'whistle', kind: 'goal' });
  if (scorer >= 0 && !ownGoal) {
    const p = w.players[scorer]!;
    if (p.action === 'none' || p.action === 'stumble') {
      startAction(p, 'celebrate', ACTION.celebrate.dur);
      p.actionVariant = Math.floor(rngNext(w.rng) * 4);
    }
  }
}
