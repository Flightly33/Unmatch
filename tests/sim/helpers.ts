import { createWorld, makeInput, stepWorld } from '../../src/sim/world';
import { DEFAULT_CONFIG } from '../../src/sim/world';
import type { MatchConfig, PlayerInput, PlayerState, RosterEntry, TeamId, World } from '../../src/sim/types';

export function roster(home: number, away: number, humanOnHome = true): RosterEntry[] {
  const r: RosterEntry[] = [];
  for (let i = 0; i < home; i++) r.push({ team: 0, name: `H${i}`, number: i + 1, isBot: !(humanOnHome && i === 0) });
  for (let i = 0; i < away; i++) r.push({ team: 1, name: `A${i}`, number: i + 1, isBot: true });
  return r;
}

export function makeWorld(home: number, away: number, cfg: Partial<MatchConfig> = {}): World {
  return createWorld({ ...DEFAULT_CONFIG, ...cfg }, roster(home, away));
}

/** Skip the kickoff countdown so play starts immediately. */
export function startPlay(w: World): void {
  w.match.phase = 'playing';
  w.match.phaseT = 0;
}

export function placePlayer(p: PlayerState, x: number, z: number, yaw = 0): void {
  p.pos.x = x;
  p.pos.y = 0;
  p.pos.z = z;
  p.vel.x = p.vel.y = p.vel.z = 0;
  p.yaw = yaw;
  p.onGround = true;
  p.action = 'none';
}

/** Input aiming from the player's head at a world point. */
export function aimAt(p: PlayerState, tx: number, ty: number, tz: number, extra: Partial<PlayerInput> = {}): PlayerInput {
  const inp = makeInput();
  inp.aimOX = p.pos.x;
  inp.aimOY = p.pos.y + 1.7;
  inp.aimOZ = p.pos.z;
  const dx = tx - inp.aimOX;
  const dy = ty - inp.aimOY;
  const dz = tz - inp.aimOZ;
  const l = Math.hypot(dx, dy, dz) || 1;
  inp.aimDX = dx / l;
  inp.aimDY = dy / l;
  inp.aimDZ = dz / l;
  return Object.assign(inp, extra);
}

export function run(w: World, ticks: number, inputs: (t: number) => (PlayerInput | undefined)[] = () => []): void {
  for (let t = 0; t < ticks; t++) stepWorld(w, inputs(t));
}

export function giveBall(w: World, p: PlayerState): void {
  const b = w.ball;
  b.owner = p.id;
  b.held = false;
  b.pos.x = p.pos.x + Math.sin(p.yaw) * 0.6;
  b.pos.y = 0.17;
  b.pos.z = p.pos.z + Math.cos(p.yaw) * 0.6;
  b.vel.x = b.vel.y = b.vel.z = 0;
}

export const otherTeam = (t: TeamId): TeamId => (t === 0 ? 1 : 0);
