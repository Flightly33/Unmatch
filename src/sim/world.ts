// World creation and the fixed-timestep step. Order per tick:
//   match timers -> player actions + locomotion -> player collisions -> keeper roles ->
//   possession forces -> ball substeps (integrate, arena, keeper hands, bodies, goal) -> control.

import { arenaForTeamSize, collideBallArena, goalCheck } from './arena';
import { updatePlayerActions, stumble } from './actions';
import { createBall, placeBall } from './ball';
import { BALL, BALL_SUBSTEPS, CONTROL, DT, MOVE, PLAYER } from './config';
import { keeperHands, updateGoalkeeperRoles } from './goalkeeper';
import { integrateBall } from './ball';
import { createMatchState, isFrozen, resetForKickoff, respawnBallNearHuman, scoreGoal, updateMatch } from './match';
import { createPlayer, updateLocomotion } from './player';
import { applyPossessionForces, registerTouch, releaseBall, updateControl } from './possession';
import { createRng, rngNext } from './rng';
import type { MatchConfig, PlayerInput, PlayerState, RosterEntry, TeamId, World } from './types';
import { clamp } from './vec';

const R = BALL.radius;

export const NEUTRAL_INPUT: Readonly<PlayerInput> = Object.freeze({
  moveX: 0,
  moveZ: 0,
  aimOX: 0,
  aimOY: 1.7,
  aimOZ: 0,
  aimDX: 0,
  aimDY: 0,
  aimDZ: 1,
  buttons: 0,
});

export function makeInput(): PlayerInput {
  return { ...NEUTRAL_INPUT };
}

export const DEFAULT_CONFIG: MatchConfig = {
  mode: 'match',
  teamSize: 3,
  duration: 300,
  difficulty: 'pro',
  seed: 1,
  goldenGoal: true,
};

export function createWorld(config: MatchConfig, roster: RosterEntry[]): World {
  const arena = arenaForTeamSize(config.teamSize);
  const slots: [number, number] = [0, 0];
  const players = roster.map((e, i) => createPlayer(i, e, slots[e.team]++));
  const w: World = {
    tick: 0,
    time: 0,
    config,
    arena,
    players,
    ball: createBall(),
    match: createMatchState(config),
    rng: createRng(config.seed),
    events: [],
    gk: [-1, -1],
  };
  resetForKickoff(w, rngNext(w.rng) < 0.5 ? 0 : 1);
  if (config.mode === 'freeplay') {
    w.match.phase = 'freeplay';
    w.match.phaseT = 0;
    respawnBallNearHuman(w);
  }
  return w;
}

/** Deep copy (snapshots for rollback, replays, tests). */
export function cloneWorld(w: World): World {
  return structuredClone(w);
}

// ---------------------------------------------------------------------------------------
// Collisions

interface Capsule {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  r: number;
}
const cap: Capsule = { ax: 0, ay: 0, az: 0, bx: 0, by: 0, bz: 0, r: 0 };

/** Body collision shape for the current pose (upright, sliding/lying, or diving). */
function bodyCapsule(p: PlayerState, out: Capsule): void {
  const a = p.action;
  const lying =
    a === 'slide' || a === 'knockdown' || (a === 'getup' && p.actionT < 0.25);
  const flying =
    a === 'dive' ||
    a === 'gkDive' ||
    (a === 'strike' && (p.strikeType === 'divingHeader' || p.strikeType === 'bicycle') && p.actionT > p.contactT);
  if (lying || flying) {
    const dx = a === 'slide' || a === 'dive' || a === 'gkDive' ? p.actionDirX : Math.sin(p.yaw);
    const dz = a === 'slide' || a === 'dive' || a === 'gkDive' ? p.actionDirZ : Math.cos(p.yaw);
    const h = lying ? 0.22 : p.pos.y + 0.45;
    out.ax = p.pos.x;
    out.ay = h;
    out.az = p.pos.z;
    out.bx = p.pos.x + dx * 1.05;
    out.by = h;
    out.bz = p.pos.z + dz * 1.05;
    out.r = lying ? 0.25 : 0.28;
    return;
  }
  out.ax = p.pos.x;
  out.ay = p.pos.y + 0.3;
  out.az = p.pos.z;
  out.bx = p.pos.x;
  out.by = p.pos.y + 1.5;
  out.bz = p.pos.z;
  out.r = PLAYER.bodyRadius;
}

/**
 * A loose ball can come to rest balanced on top of two players pressed together, out of
 * everyone's reach. After a moment it drops off in a seeded-random direction.
 */
function dislodgeBall(w: World): void {
  const b = w.ball;
  const sp = Math.hypot(b.vel.x, b.vel.y, b.vel.z);
  if (b.owner >= 0 || b.held || b.pos.y < R + 0.3 || sp > 0.6) {
    b.stuckT = 0;
    return;
  }
  b.stuckT += DT;
  if (b.stuckT < 0.4) return;
  b.stuckT = 0;
  const a = rngNext(w.rng) * Math.PI * 2;
  b.vel.x += Math.sin(a) * 2.2;
  b.vel.z += Math.cos(a) * 2.2;
  b.vel.y = Math.max(b.vel.y, 1.2);
}

function collideBallBody(w: World, p: PlayerState): void {
  const b = w.ball;
  bodyCapsule(p, cap);
  const abx = cap.bx - cap.ax;
  const aby = cap.by - cap.ay;
  const abz = cap.bz - cap.az;
  const ll = abx * abx + aby * aby + abz * abz;
  const t = ll > 1e-9 ? clamp(((b.pos.x - cap.ax) * abx + (b.pos.y - cap.ay) * aby + (b.pos.z - cap.az) * abz) / ll, 0, 1) : 0;
  const cx = cap.ax + abx * t;
  const cy = cap.ay + aby * t;
  const cz = cap.az + abz * t;
  let dx = b.pos.x - cx;
  let dy = b.pos.y - cy;
  let dz = b.pos.z - cz;
  const d2 = dx * dx + dy * dy + dz * dz;
  const minD = R + cap.r;
  if (d2 >= minD * minD) return;
  let d = Math.sqrt(d2);
  if (d < 1e-6) {
    dx = 0;
    dy = 1;
    dz = 0;
    d = 1;
  }
  const nx = dx / d;
  const ny = dy / d;
  const nz = dz / d;
  b.pos.x = cx + nx * minD;
  b.pos.y = Math.max(R, cy + ny * minD);
  b.pos.z = cz + nz * minD;
  const rvx = b.vel.x - p.vel.x;
  const rvy = b.vel.y - p.vel.y;
  const rvz = b.vel.z - p.vel.z;
  const vn = rvx * nx + rvy * ny + rvz * nz;
  if (vn >= 0) return;
  // Defensive stance cushions blocks (better interceptions).
  const e = p.stance ? 0.12 : BALL.restitutionBody;
  const keep = p.stance ? 0.5 : BALL.bodyTangentKeep;
  const tx = rvx - vn * nx;
  const ty = rvy - vn * ny;
  const tz = rvz - vn * nz;
  b.vel.x = tx * keep - vn * e * nx + p.vel.x;
  b.vel.y = ty * keep - vn * e * ny + p.vel.y;
  b.vel.z = tz * keep - vn * e * nz + p.vel.z;
  b.spin.x *= 0.5;
  b.spin.y *= 0.5;
  b.spin.z *= 0.5;
  // A ball arriving faster than the player can cushion deflects off them (no instant control).
  const lim = p.stance ? CONTROL.stanceMaxRelSpeed : p.isGK ? CONTROL.gkMaxRelSpeed : CONTROL.maxRelSpeed;
  if (-vn > lim) p.noTouch = Math.max(p.noTouch, 0.25);
  if (-vn > 1.0) {
    registerTouch(w, p, 'none');
    w.events.push({ type: 'bounce', surface: 'body', speed: -vn, x: b.pos.x, y: b.pos.y, z: b.pos.z });
  }
}

const upright = (p: PlayerState): boolean => {
  const a = p.action;
  return !(a === 'slide' || a === 'knockdown' || a === 'getup' || a === 'dive' || a === 'gkDive');
};

function resolvePlayerCollisions(w: World): void {
  const ps = w.players;
  const minD = PLAYER.radius * 2;
  for (let i = 0; i < ps.length; i++) {
    const a = ps[i]!;
    if (!upright(a)) continue;
    for (let j = i + 1; j < ps.length; j++) {
      const b = ps[j]!;
      if (!upright(b) || Math.abs(a.pos.y - b.pos.y) > 1.4) continue;
      let dx = b.pos.x - a.pos.x;
      let dz = b.pos.z - a.pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 >= minD * minD) continue;
      let d = Math.sqrt(d2);
      if (d < 1e-6) {
        dx = 1;
        dz = 0;
        d = 1;
      }
      const nx = dx / d;
      const nz = dz / d;
      const overlap = minD - d;
      a.pos.x -= nx * overlap * 0.5;
      a.pos.z -= nz * overlap * 0.5;
      b.pos.x += nx * overlap * 0.5;
      b.pos.z += nz * overlap * 0.5;
      const rv = (b.vel.x - a.vel.x) * nx + (b.vel.z - a.vel.z) * nz;
      if (rv < 0) {
        // Perfectly inelastic along the normal.
        a.vel.x += nx * rv * 0.5;
        a.vel.z += nz * rv * 0.5;
        b.vel.x -= nx * rv * 0.5;
        b.vel.z -= nz * rv * 0.5;
        const closing = -rv;
        if (closing > MOVE.bumpFlinch) {
          // Whoever was moving less into the collision takes the worse of it.
          const aInto = a.vel.x * nx + a.vel.z * nz;
          const bInto = -(b.vel.x * nx + b.vel.z * nz);
          const victim = aInto < bInto ? a : b;
          const other = victim === a ? b : a;
          w.events.push({ type: 'bump', a: a.id, b: b.id, speed: closing });
          if (closing > MOVE.bumpStumble) {
            if (w.ball.owner === victim.id && !w.ball.held) releaseBall(w);
            stumble(w, victim);
          } else {
            // A shoulder knock: both shift their weight, the victim more, then recover.
            const k = clamp((closing - MOVE.bumpFlinch) / (MOVE.bumpStumble - MOVE.bumpFlinch), 0, 1);
            flinch(victim, victim === a ? -nx : nx, victim === a ? -nz : nz, 0.55 + 0.45 * k);
            flinch(other, other === a ? -nx : nx, other === a ? -nz : nz, 0.25 + 0.3 * k);
          }
        }
      }
    }
  }
}

/** Body-contact weight shift: a brief stagger away from the contact, then recovery. */
function flinch(p: PlayerState, dx: number, dz: number, strength: number): void {
  const t = MOVE.flinchTime * strength;
  if (t <= p.flinchT) return;
  p.flinchT = t;
  p.flinchX = dx;
  p.flinchZ = dz;
}

// ---------------------------------------------------------------------------------------
// Step

/** Advance the world one fixed tick. `inputs[i]` is the input for player id i. */
export function stepWorld(w: World, inputs: ReadonlyArray<PlayerInput | undefined>): void {
  w.events.length = 0;
  updateMatch(w, DT);
  const frozen = isFrozen(w);
  for (const p of w.players) {
    const inp = inputs[p.id] ?? NEUTRAL_INPUT;
    updatePlayerActions(w, p, inp, DT, frozen);
    updateLocomotion(w, p, inp, DT, frozen);
  }
  resolvePlayerCollisions(w);
  updateGoalkeeperRoles(w);

  const b = w.ball;
  if (frozen) {
    placeBall(b, 0, R, 0);
  } else {
    applyPossessionForces(w, DT);
    if (!b.held) {
      const h = DT / BALL_SUBSTEPS;
      for (let s = 0; s < BALL_SUBSTEPS; s++) {
        integrateBall(b, h, w.events);
        collideBallArena(b, w.arena, w.events);
        if (b.owner < 0 && b.ghostT <= 0) {
          for (const p of w.players) {
            if (p.isGK && keeperHands(w, p)) break;
          }
        }
        if (!b.held && b.ghostT <= 0) {
          for (const p of w.players) {
            if (p.id === b.owner || p.noTouch > 0) continue;
            collideBallBody(w, p);
          }
        }
        const g = goalCheck(b, w.arena);
        if (g !== -1) scoreGoal(w, g as TeamId);
        if (b.held) break;
      }
    }
    if (b.ghostT > 0) b.ghostT = Math.max(0, b.ghostT - DT);
    else updateControl(w, DT);
    dislodgeBall(w);
  }
  w.tick++;
  w.time += DT;
}
