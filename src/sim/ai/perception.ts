// Shared per-tick AI perception: ball prediction, interception times and team roles.

import { attackSign, ownGoalZ } from '../arena';
import { BALL, PLAYER } from '../config';
import { BallPath, predictBall } from '../predict';
import type { PlayerState, TeamId, World } from '../types';

export interface Intercept {
  t: number;
  x: number;
  y: number;
  z: number;
}

export interface TeamView {
  team: TeamId;
  sgn: number;
  ownGoalZ: number;
  oppGoalZ: number;
  carrier: number;
  hasBall: boolean;
  oppHasBall: boolean;
  /** Primary ball winner / presser (bot or human). */
  chaser: number;
  /** Second presser / cover. */
  second: number;
  /** Designated keeper bot (teams of 3+, or forced via `forcedKeeper`), or -1. */
  keeper: number;
}

export class Perception {
  readonly path = new BallPath(90);
  readonly intercepts: Intercept[] = [];
  readonly teams: [TeamView, TeamView];
  private prevChaser: [number, number] = [-1, -1];
  /** Per team: a bot that always plays keeper regardless of slot (free play, drills). */
  readonly forcedKeeper: [number, number] = [-1, -1];

  constructor() {
    const mk = (team: TeamId): TeamView => ({
      team,
      sgn: 1,
      ownGoalZ: 0,
      oppGoalZ: 0,
      carrier: -1,
      hasBall: false,
      oppHasBall: false,
      chaser: -1,
      second: -1,
      keeper: -1,
    });
    this.teams = [mk(0), mk(1)];
  }

  update(w: World): void {
    const b = w.ball;
    predictBall(this.path, b, w.arena, 2.8, 1 / 30, 2);
    while (this.intercepts.length < w.players.length) this.intercepts.push({ t: 0, x: 0, y: 0, z: 0 });
    for (const p of w.players) this.computeIntercept(w, p, this.intercepts[p.id]!);

    const ownerTeam = b.owner >= 0 ? w.players[b.owner]!.team : -1;
    for (const tv of this.teams) {
      const team = tv.team;
      tv.sgn = attackSign(team);
      tv.ownGoalZ = ownGoalZ(w.arena, team);
      tv.oppGoalZ = -tv.ownGoalZ;
      tv.carrier = ownerTeam === team ? b.owner : -1;
      tv.hasBall = ownerTeam === team;
      tv.oppHasBall = ownerTeam !== -1 && ownerTeam !== team;
      tv.keeper = this.forcedKeeper[team];
      if (tv.keeper < 0 && w.config.teamSize >= 3) {
        let maxSlot = -1;
        for (const p of w.players) {
          if (p.team === team && p.isBot && p.slot === w.config.teamSize - 1 && p.slot > maxSlot) {
            maxSlot = p.slot;
            tv.keeper = p.id;
          }
        }
      }
      // Rank candidates by time to the ball (keeper excluded unless the ball is near its box).
      let best = -1;
      let bestT = Infinity;
      let second = -1;
      let secondT = Infinity;
      for (const p of w.players) {
        if (p.team !== team) continue;
        // The designated keeper runs its own logic (including claiming balls in the box).
        if (p.id === tv.keeper) continue;
        let t = this.intercepts[p.id]!.t;
        if (!p.isBot) t += 0.25; // let bots help a human who isn't clearly closer
        if (p.id === this.prevChaser[team]) t -= 0.2; // hysteresis
        if (t < bestT) {
          second = best;
          secondT = bestT;
          best = p.id;
          bestT = t;
        } else if (t < secondT) {
          second = p.id;
          secondT = t;
        }
      }
      tv.chaser = best;
      tv.second = second;
      this.prevChaser[team] = best;
    }
  }

  /** Earliest time a player can reach the ball's predicted path (at a controllable height). */
  private computeIntercept(w: World, p: PlayerState, out: Intercept): void {
    const b = w.ball;
    if (b.owner >= 0) {
      const o = w.players[b.owner]!;
      const d = Math.hypot(o.pos.x - p.pos.x, o.pos.z - p.pos.z);
      out.t = d / PLAYER.sprintSpeed;
      out.x = b.pos.x;
      out.y = b.pos.y;
      out.z = b.pos.z;
      if (o.id === p.id) out.t = 0;
      return;
    }
    const path = this.path;
    const spd = PLAYER.sprintSpeed * 0.92;
    const sp = Math.hypot(p.vel.x, p.vel.z);
    for (let i = 0; i < path.n; i++) {
      const by = path.y[i]!;
      if (by > BALL.radius + 1.6) continue;
      // Can't take it before our no-touch window ends (e.g. we just kicked it), nor while it's
      // still too fast to cushion.
      if (path.t[i]! < p.noTouch) continue;
      const bs = Math.hypot(path.vx[i]!, path.vz[i]!);
      if (bs > 12.5 && i < path.n - 1) continue;
      const dx = path.x[i]! - p.pos.x;
      const dz = path.z[i]! - p.pos.z;
      const d = Math.max(0, Math.hypot(dx, dz) - 0.7);
      // Turning penalty: running the wrong way costs time.
      let turn = 0;
      if (sp > 1 && d > 0.1) {
        const cos = (dx * p.vel.x + dz * p.vel.z) / (Math.hypot(dx, dz) * sp);
        turn = (1 - cos) * 0.18 * (sp / PLAYER.sprintSpeed);
      }
      const need = d / spd + turn;
      if (need <= path.t[i]!) {
        out.t = path.t[i]!;
        out.x = path.x[i]!;
        out.y = by;
        out.z = path.z[i]!;
        return;
      }
    }
    const last = path.n - 1;
    const dx = path.x[last]! - p.pos.x;
    const dz = path.z[last]! - p.pos.z;
    out.t = Math.max(path.t[last]!, Math.hypot(dx, dz) / spd);
    out.x = path.x[last]!;
    out.y = path.y[last]!;
    out.z = path.z[last]!;
  }
}

/** Distance from point (px,pz) to segment (ax,az)-(bx,bz). */
export function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax;
  const abz = bz - az;
  const l = abx * abx + abz * abz;
  let t = l > 1e-9 ? ((px - ax) * abx + (pz - az) * abz) / l : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = ax + abx * t;
  const cz = az + abz * t;
  return Math.hypot(px - cx, pz - cz);
}
