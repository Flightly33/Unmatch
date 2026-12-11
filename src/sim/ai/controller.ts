// AI controller: produces PlayerInput for every bot each tick (same interface as humans).
// Roles: carrier (shoot / pass / dribble decisions), chaser (intercept, volley), presser
// (goal-side jockeying, timed tackles), support (find open space), marker, keeper.

import { inBox, wallDistance, type SdfOut } from '../arena';
import { MOVE, SHOT } from '../config';
import { createRng, rngGauss, rngNext, type RngState } from '../rng';
import { BTN, type Difficulty, type PlayerInput, type PlayerState, type World } from '../types';
import { clamp } from '../vec';
import { makeInput } from '../world';
import { DIFFICULTY, type DifficultyParams } from './difficulty';
import { Perception, segDist, type TeamView } from './perception';

type Plan = 'none' | 'dribble';

interface BotMemory {
  nextDecide: number;
  plan: Plan;
  holdBtn: number;
  holdUntil: number;
  aimX: number;
  aimY: number;
  aimZ: number;
  moveX: number;
  moveZ: number;
  supportX: number;
  supportZ: number;
  supportUntil: number;
  tackleCheck: number;
  gkThrowAt: number;
  volleyFor: number;
  dribbleX: number;
  dribbleZ: number;
}

const newMemory = (): BotMemory => ({
  nextDecide: 0,
  plan: 'none',
  holdBtn: 0,
  holdUntil: 0,
  aimX: 0,
  aimY: 0,
  aimZ: 0,
  moveX: 0,
  moveZ: 0,
  supportX: 0,
  supportZ: 0,
  supportUntil: 0,
  tackleCheck: 0,
  gkThrowAt: 0,
  volleyFor: -1,
  dribbleX: 0,
  dribbleZ: 1,
});

const sdf: SdfOut = { nx: 0, nz: 0 };

export class AIController {
  readonly perception = new Perception();
  private readonly mem = new Map<number, BotMemory>();
  private readonly rng: RngState;
  private params: DifficultyParams;

  constructor(difficulty: Difficulty, seed = 7) {
    this.params = DIFFICULTY[difficulty];
    this.rng = createRng(seed);
  }

  setDifficulty(d: Difficulty): void {
    this.params = DIFFICULTY[d];
  }

  /** Custom strength (the Bot Ladder's interpolated levels, see `skillParams`). */
  setParams(p: DifficultyParams): void {
    this.params = p;
  }

  /** Fill `inputs[id]` for every bot in the world. */
  update(w: World, inputs: PlayerInput[]): void {
    this.perception.update(w);
    for (const p of w.players) {
      if (!p.isBot) continue;
      let inp = inputs[p.id];
      if (!inp) inp = inputs[p.id] = makeInput();
      this.think(w, p, inp);
    }
  }

  private memory(id: number): BotMemory {
    let m = this.mem.get(id);
    if (!m) this.mem.set(id, (m = newMemory()));
    return m;
  }

  // -------------------------------------------------------------------------------------
  // Helpers

  private aim(inp: PlayerInput, p: PlayerState, x: number, y: number, z: number): void {
    inp.aimOX = p.pos.x;
    inp.aimOY = p.pos.y + 1.7;
    inp.aimOZ = p.pos.z;
    const dx = x - inp.aimOX;
    const dy = y - inp.aimOY;
    const dz = z - inp.aimOZ;
    const l = Math.hypot(dx, dy, dz) || 1;
    inp.aimDX = dx / l;
    inp.aimDY = dy / l;
    inp.aimDZ = dz / l;
  }

  private moveTo(inp: PlayerInput, p: PlayerState, x: number, z: number, sprint: boolean, arrive = 1.5): number {
    const dx = x - p.pos.x;
    const dz = z - p.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.12) {
      inp.moveX = 0;
      inp.moveZ = 0;
      return d;
    }
    const mag = clamp(d / arrive, 0.18, 1);
    inp.moveX = (dx / d) * mag;
    inp.moveZ = (dz / d) * mag;
    if (sprint && d > 4 && p.stamina > this.params.sprintReserve && !p.exhausted) inp.buttons |= BTN.SPRINT;
    return d;
  }

  private nearestOpponent(w: World, p: PlayerState, x = p.pos.x, z = p.pos.z): { d: number; q: PlayerState | null } {
    let best: PlayerState | null = null;
    let bd = Infinity;
    for (const q of w.players) {
      if (q.team === p.team) continue;
      const d = Math.hypot(q.pos.x - x, q.pos.z - z);
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
    return { d: bd, q: best };
  }

  /** Smallest distance from any opponent (optionally excluding the keeper) to segment a-b. */
  private laneClearance(w: World, p: PlayerState, ax: number, az: number, bx: number, bz: number, skipGK = false): number {
    let m = Infinity;
    for (const q of w.players) {
      if (q.team === p.team || (skipGK && q.isGK)) continue;
      // Only opponents roughly between the points matter.
      const abx = bx - ax;
      const abz = bz - az;
      const t = ((q.pos.x - ax) * abx + (q.pos.z - az) * abz) / (abx * abx + abz * abz || 1);
      if (t < 0.05 || t > 1.05) continue;
      m = Math.min(m, segDist(q.pos.x, q.pos.z, ax, az, bx, bz));
    }
    return m;
  }

  private startHold(m: BotMemory, w: World, btn: number, seconds: number, x: number, y: number, z: number): void {
    m.holdBtn = btn;
    m.holdUntil = w.time + seconds;
    m.aimX = x;
    m.aimY = y;
    m.aimZ = z;
  }

  // -------------------------------------------------------------------------------------
  // Main dispatch

  private think(w: World, p: PlayerState, inp: PlayerInput): void {
    inp.moveX = 0;
    inp.moveZ = 0;
    inp.buttons = 0;
    const b = w.ball;
    const m = this.memory(p.id);
    const tv = this.perception.teams[p.team];
    this.aim(inp, p, b.pos.x, b.pos.y, b.pos.z);

    const phase = w.match.phase;
    if (phase === 'kickoff') {
      m.holdBtn = 0;
      m.plan = 'none';
      return;
    }
    if (phase === 'ended') return;
    if (phase === 'goal') {
      this.celebrate(w, p, inp);
      return;
    }

    // Finish an in-progress button hold (charging a shot/pass, timing a volley).
    if (m.holdBtn) {
      this.aim(inp, p, m.aimX, m.aimY, m.aimZ);
      if (w.time < m.holdUntil) {
        inp.buttons |= m.holdBtn;
        inp.moveX = m.moveX;
        inp.moveZ = m.moveZ;
        return;
      }
      // Release this tick (button bit absent = release edge). Keep movement for curve-free shot.
      m.holdBtn = 0;
      inp.moveX = 0;
      inp.moveZ = 0;
      return;
    }

    if (b.owner === p.id) {
      if (b.held) this.keeperHolding(w, p, inp, m, tv);
      else this.carrier(w, p, inp, m, tv);
      return;
    }
    m.gkThrowAt = 0;
    if (p.id === tv.keeper) {
      this.keeper(w, p, inp, m, tv);
      return;
    }
    // Small teams have no dedicated keeper: the player not winning the ball sweeps in goal.
    if (w.config.teamSize === 2 && !tv.hasBall && p.id !== tv.chaser) {
      this.keeper(w, p, inp, m, tv);
      return;
    }
    if (tv.hasBall) this.support(w, p, inp, m, tv);
    else if (p.id === tv.chaser) {
      if (tv.oppHasBall) this.press(w, p, inp, m, tv);
      else this.chase(w, p, inp, m, tv);
    } else if (tv.oppHasBall) this.defend(w, p, inp, m, tv);
    else this.position(w, p, inp, m, tv);
  }

  // -------------------------------------------------------------------------------------
  // Carrier

  private carrier(w: World, p: PlayerState, inp: PlayerInput, m: BotMemory, tv: TeamView): void {
    const P = this.params;
    const b = w.ball;
    const a = w.arena;
    // Keeper with the ball at feet: clear it quickly.
    const panic = p.isGK || Math.abs(p.pos.z - tv.ownGoalZ) < 6;

    if (w.time >= m.nextDecide || m.plan === 'none') {
      m.nextDecide = w.time + P.decide * (0.8 + 0.4 * rngNext(this.rng));

      // --- shot
      const shot = this.evalShot(w, p, tv);
      // --- passes
      let bestPass = -1;
      let bestPassScore = -Infinity;
      let bestPassLob = false;
      let px = 0;
      let pz = 0;
      for (const q of w.players) {
        if (q.team !== p.team || q.id === p.id) continue;
        const lx = q.pos.x + q.vel.x * 0.55;
        const lz = q.pos.z + q.vel.z * 0.55;
        const dist = Math.hypot(lx - b.pos.x, lz - b.pos.z);
        if (dist < 4 || dist > 34) continue;
        const lane = this.laneClearance(w, p, b.pos.x, b.pos.z, lx, lz);
        const open = this.nearestOpponent(w, p, lx, lz).d;
        const progress = (lz - p.pos.z) * tv.sgn;
        const goalDist = Math.hypot(lx, lz - tv.oppGoalZ);
        let s =
          0.3 * clamp(open / 7, 0, 1) +
          0.3 * clamp(lane / 3, 0, 1) +
          0.25 * clamp((progress + 6) / 22, 0, 1) +
          0.15 * clamp(1 - goalDist / 40, 0, 1);
        if (q.id === tv.keeper) s -= 0.35;
        if (dist > 26) s -= 0.1;
        let lob = false;
        if (lane < 1.3 && open > 3.5 && dist > 9) {
          const ls = s - 0.3 * clamp(lane / 3, 0, 1) + 0.2;
          if (ls > s) {
            s = ls;
            lob = true;
          }
        }
        if (s > bestPassScore) {
          bestPassScore = s;
          bestPass = q.id;
          bestPassLob = lob;
          px = lx;
          pz = lz;
        }
      }
      // --- dribble
      const near = this.nearestOpponent(w, p);
      const space = this.spaceAhead(w, p, tv);
      const dribble = 0.42 + 0.3 * clamp(space / 8, 0, 1) - 0.4 * clamp((3 - near.d) / 3, 0, 1) - (panic ? 0.25 : 0);

      if (shot.score > P.shootThreshold && shot.score >= bestPassScore - 0.05) {
        const dist = shot.dist;
        const charge = clamp(0.28 + dist / 28, 0.3, 0.95) * SHOT.chargeTime;
        const err = P.aimErr * clamp(dist / 20, 0.4, 1.4);
        const tx = shot.x + rngGauss(this.rng) * err * 0.5;
        const ty = clamp(shot.y + rngGauss(this.rng) * err * 0.25, 0.2, 2.6);
        this.startHold(m, w, BTN.SHOOT, charge, tx, ty, tv.oppGoalZ);
        m.moveX = 0;
        m.moveZ = 0;
        m.plan = 'none';
        inp.buttons |= BTN.SHOOT;
        this.aim(inp, p, tx, ty, tv.oppGoalZ);
        return;
      }
      if (bestPass >= 0 && (bestPassScore > dribble + 0.06 || (near.d < 2.2 && bestPassScore > 0.3) || panic)) {
        const btn = bestPassLob ? BTN.LOB : BTN.PASS;
        const dist = Math.hypot(px - b.pos.x, pz - b.pos.z);
        const hold = bestPassLob ? 0.05 : dist > 18 ? 0.25 : 0.05;
        this.startHold(m, w, btn, hold, px, 0, pz);
        m.moveX = 0;
        m.moveZ = 0;
        m.plan = 'none';
        inp.buttons |= btn;
        this.aim(inp, p, px, 0, pz);
        return;
      }
      if (panic && p.isGK) {
        // Clear long toward a flank.
        const cx = (p.pos.x >= 0 ? 1 : -1) * a.halfW * 0.6;
        const cz = tv.ownGoalZ + tv.sgn * a.halfL * 0.9;
        this.startHold(m, w, BTN.SHOOT, 0.55, cx, 0, cz);
        m.plan = 'none';
        inp.buttons |= BTN.SHOOT;
        return;
      }
      m.plan = 'dribble';
      const dir = this.dribbleDir(w, p, tv);
      m.dribbleX = dir.x;
      m.dribbleZ = dir.z;

      // Burst past an approaching defender with a push or flick.
      if (near.q && near.d < 4.5 && near.d > 1.6 && Math.hypot(p.vel.x, p.vel.z) > 4 && p.stamina > 0.3) {
        const toQx = near.q.pos.x - p.pos.x;
        const toQz = near.q.pos.z - p.pos.z;
        const inFront = (toQx * dir.x + toQz * dir.z) / near.d > 0.5;
        if (inFront && rngNext(this.rng) < P.pushWill) {
          // Push diagonally away from the defender's side.
          const side = toQx * -dir.z + toQz * dir.x > 0 ? -1 : 1;
          const ddx = dir.x + -dir.z * side * 0.7;
          const ddz = dir.z + dir.x * side * 0.7;
          const l = Math.hypot(ddx, ddz);
          inp.moveX = ddx / l;
          inp.moveZ = ddz / l;
          const flick = near.d < 2.6 && rngNext(this.rng) < P.pushWill * 0.4;
          inp.buttons |= (flick ? BTN.JUMP : BTN.PUSH) | BTN.SPRINT;
          return;
        }
      }
    }

    // Execute dribble.
    const dir = this.dribbleDir(w, p, tv);
    m.dribbleX = dir.x;
    m.dribbleZ = dir.z;
    inp.moveX = dir.x;
    inp.moveZ = dir.z;
    const space = this.spaceAhead(w, p, tv);
    if (space > 5 && p.stamina > this.params.sprintReserve && !p.exhausted) inp.buttons |= BTN.SPRINT;
    this.aim(inp, p, 0, 1, tv.oppGoalZ);
  }

  private spaceAhead(w: World, p: PlayerState, tv: TeamView): number {
    const gx = -p.pos.x;
    const gz = tv.oppGoalZ - p.pos.z;
    const gl = Math.hypot(gx, gz) || 1;
    let best = 12;
    for (const q of w.players) {
      if (q.team === p.team) continue;
      const dx = q.pos.x - p.pos.x;
      const dz = q.pos.z - p.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.01) continue;
      if ((dx * gx + dz * gz) / (d * gl) > 0.55) best = Math.min(best, d);
    }
    return best;
  }

  private dribbleDir(w: World, p: PlayerState, tv: TeamView): { x: number; z: number } {
    let dx = -p.pos.x * 0.6;
    let dz = tv.oppGoalZ - p.pos.z;
    const l0 = Math.hypot(dx, dz) || 1;
    dx /= l0;
    dz /= l0;
    let sx = 0;
    let sz = 0;
    for (const q of w.players) {
      if (q.team === p.team) continue;
      const rx = q.pos.x - p.pos.x;
      const rz = q.pos.z - p.pos.z;
      const d = Math.hypot(rx, rz);
      if (d > 7 || d < 0.01) continue;
      const front = (rx * dx + rz * dz) / d;
      if (front < 0.1) continue;
      // Steer perpendicular, away from the opponent.
      const perp = rx * -dz + rz * dx; // >0: opponent on the left side of travel
      const k = (front * 2.6) / Math.max(1, d);
      sx += -dz * -Math.sign(perp || 1) * k;
      sz += dx * -Math.sign(perp || 1) * k;
    }
    const wd = wallDistance(w.arena, p.pos.x, p.pos.z, sdf);
    if (wd < 3.5) {
      const k = ((3.5 - wd) / 3.5) * 1.8;
      sx -= sdf.nx * k;
      sz -= sdf.nz * k;
    }
    const ox = dx + sx;
    const oz = dz + sz;
    const l = Math.hypot(ox, oz) || 1;
    return { x: ox / l, z: oz / l };
  }

  private evalShot(w: World, p: PlayerState, tv: TeamView): { score: number; x: number; y: number; dist: number } {
    const a = w.arena;
    const b = w.ball;
    const gz = tv.oppGoalZ;
    const dist = Math.hypot(b.pos.x, b.pos.z - gz);
    const res = { score: 0, x: 0, y: 1, dist };
    if (dist > this.params.shootRange) return res;
    if ((gz - b.pos.z) * tv.sgn < 2) return res; // behind the goal line angle
    const gw = a.goalHalfW;
    const v1x = -gw - b.pos.x;
    const v2x = gw - b.pos.x;
    const vz = gz - b.pos.z;
    const ang = Math.acos(clamp((v1x * v2x + vz * vz) / (Math.hypot(v1x, vz) * Math.hypot(v2x, vz)), -1, 1));
    const angF = clamp(ang / 0.45, 0, 1);
    const distF = clamp(1 - (dist - 7) / (this.params.shootRange - 7), 0, 1);
    const oppTeam = p.team === 0 ? 1 : 0;
    const gkId = w.gk[oppTeam];
    const gk = gkId >= 0 ? w.players[gkId]! : null;
    let best = -Infinity;
    for (const fx of [-0.78, -0.45, 0.45, 0.78]) {
      for (const ty of [0.45, 1.6]) {
        const tx = fx * gw;
        let open = 3;
        if (gk) {
          // Where along the goal mouth is the keeper covering?
          const t = (gk.pos.z - b.pos.z) / (gz - b.pos.z || 1);
          const lineX = b.pos.x + (tx - b.pos.x) * clamp(t, 0, 1);
          open = Math.abs(lineX - gk.pos.x) + Math.abs(ty - 1.0) * 0.4;
          if (Math.abs(gk.pos.z - gz) > 3) open += 0.6; // keeper off their line: aim for goal
        }
        const lane = this.laneClearance(w, p, b.pos.x, b.pos.z, tx, gz, true);
        const blocked = lane < 0.9 ? 1 : 0;
        const s = clamp(open / 2.6, 0, 1) - blocked * 0.8;
        if (s > best) {
          best = s;
          res.x = tx;
          res.y = ty;
        }
      }
    }
    res.score = 0.42 * distF + 0.28 * angF + 0.3 * best;
    return res;
  }

  // -------------------------------------------------------------------------------------
  // Off the ball

  private chase(w: World, p: PlayerState, inp: PlayerInput, m: BotMemory, tv: TeamView): void {
    const b = w.ball;
    const ic = this.perception.intercepts[p.id]!;
    if (this.tryVolley(w, p, inp, m, tv)) return;
    // Approach so we arrive facing upfield where possible.
    const tx = ic.x;
    let tz = ic.z;
    const d = Math.hypot(tx - p.pos.x, tz - p.pos.z);
    if (d > 1.2 && d < 6) tz -= tv.sgn * 0.35;
    this.moveTo(inp, p, tx, tz, d > 3, 0.6);
    this.aim(inp, p, b.pos.x, b.pos.y, b.pos.z);
  }

  /** Time a volley/header on an aerial ball passing through our space. */
  private tryVolley(w: World, p: PlayerState, inp: PlayerInput, m: BotMemory, tv: TeamView): boolean {
    const b = w.ball;
    if (b.owner >= 0 || b.pos.y < 0.7) return false;
    const path = this.perception.path;
    let hitI = -1;
    for (let i = 3; i < Math.min(path.n, 24); i++) {
      const t = path.t[i]!;
      const px = p.pos.x + p.vel.x * t * 0.5;
      const pz = p.pos.z + p.vel.z * t * 0.5;
      const d = Math.hypot(path.x[i]! - px, path.z[i]! - pz);
      const h = path.y[i]!;
      if (d < 0.9 && h > 0.5 && h < 2.3) {
        hitI = i;
        break;
      }
    }
    if (hitI < 0) return false;
    // Decide once per ball flight.
    const flightId = Math.round(b.lastKickTime * 60);
    if (m.volleyFor === flightId) return false;
    m.volleyFor = flightId;
    if (rngNext(this.rng) > this.params.volleyWill) return false;
    const t = path.t[hitI]!;
    const distGoal = Math.hypot(path.x[hitI]!, path.z[hitI]! - tv.oppGoalZ);
    const nearOwn = Math.abs(path.z[hitI]! - tv.ownGoalZ) < 14;
    let tx: number;
    let ty: number;
    let tz: number;
    if (distGoal < 24) {
      tx = (rngNext(this.rng) < 0.5 ? -0.6 : 0.6) * w.arena.goalHalfW;
      ty = 0.8;
      tz = tv.oppGoalZ;
    } else if (nearOwn) {
      tx = (p.pos.x >= 0 ? 1 : -1) * w.arena.halfW * 0.7;
      ty = 0;
      tz = tv.ownGoalZ + tv.sgn * 25;
    } else {
      return false; // midfield: let it drop and control it
    }
    const holdFor = Math.max(0.04, t - 0.22);
    this.startHold(m, w, BTN.SHOOT, holdFor, tx, ty, tz);
    m.moveX = (path.x[hitI]! - p.pos.x) * 0.3;
    m.moveZ = (path.z[hitI]! - p.pos.z) * 0.3;
    inp.buttons |= BTN.SHOOT;
    this.aim(inp, p, tx, ty, tz);
    return true;
  }

  private press(w: World, p: PlayerState, inp: PlayerInput, m: BotMemory, tv: TeamView): void {
    const P = this.params;
    const b = w.ball;
    const c = w.players[b.owner]!;
    const gx = 0 - c.pos.x;
    const gz = tv.ownGoalZ - c.pos.z;
    const gl = Math.hypot(gx, gz) || 1;
    const tx = c.pos.x + (gx / gl) * 1.3 + c.vel.x * 0.25;
    const tz = c.pos.z + (gz / gl) * 1.3 + c.vel.z * 0.25;
    const d = Math.hypot(c.pos.x - p.pos.x, c.pos.z - p.pos.z);
    if (b.held) {
      // Can't challenge a keeper holding the ball: drop off.
      this.position(w, p, inp, m, tv);
      return;
    }
    if (d > 4) {
      this.moveTo(inp, p, tx, tz, true, 1.0);
    } else {
      if (P.usesStance && d < 3.2) inp.buttons |= BTN.STANCE;
      this.moveTo(inp, p, tx, tz, false, 0.7);
      const bd = Math.hypot(b.pos.x - p.pos.x, b.pos.z - p.pos.z);
      if (bd < 1.5 && w.time >= m.tackleCheck && p.cdTackle <= 0) {
        m.tackleCheck = w.time + 0.1;
        const exposed = clamp(Math.hypot(b.pos.x - c.pos.x, b.pos.z - c.pos.z) - 0.4, 0, 0.8);
        const prob = P.tackleSkill * 0.1 * (0.5 + exposed);
        if (rngNext(this.rng) < prob) {
          inp.buttons = (inp.buttons & ~BTN.STANCE) | BTN.SHOOT;
          return;
        }
      }
      // Slide from behind/side on a runner.
      const runningAway = c.vel.x * (c.pos.x - p.pos.x) + c.vel.z * (c.pos.z - p.pos.z) > 0;
      const mySpeed = Math.hypot(p.vel.x, p.vel.z);
      if (runningAway && bd < 3 && bd > 1.0 && mySpeed > 5 && p.cdSlide <= 0 && rngNext(this.rng) < P.slideWill * 0.05) {
        inp.moveX = (b.pos.x - p.pos.x) / bd;
        inp.moveZ = (b.pos.z - p.pos.z) / bd;
        inp.buttons = BTN.SLIDE | BTN.SPRINT;
        return;
      }
    }
    this.aim(inp, p, b.pos.x, b.pos.y, b.pos.z);
  }

  private support(w: World, p: PlayerState, inp: PlayerInput, m: BotMemory, tv: TeamView): void {
    const a = w.arena;
    const b = w.ball;
    const c = w.players[b.owner]!;
    if (p.id === tv.keeper) {
      this.keeper(w, p, inp, m, tv);
      return;
    }
    if (w.time >= m.supportUntil) {
      m.supportUntil = w.time + 0.55 + rngNext(this.rng) * 0.35;
      // Rest defense: the deepest outfield player stays behind the ball.
      const isRest = this.isDeepest(w, p, tv) && w.config.teamSize >= 3;
      let bestS = -Infinity;
      for (const ang of [-1.2, -0.7, -0.3, 0, 0.3, 0.7, 1.2]) {
        for (const dist of [8, 13, 18]) {
          const dx = Math.sin(ang) * dist;
          const dz = Math.cos(ang) * dist * tv.sgn;
          let x = clamp(c.pos.x + dx, -a.halfW + 2.5, a.halfW - 2.5);
          let z = clamp(c.pos.z + dz, -a.halfL + 3, a.halfL - 3);
          if (isRest) {
            x = clamp(c.pos.x * 0.4, -a.halfW + 3, a.halfW - 3);
            z = c.pos.z - tv.sgn * 9;
            z = clamp(z, -a.halfL + 6, a.halfL - 6);
          }
          const open = Math.min(8, this.nearestOpponent(w, p, x, z).d);
          const lane = Math.min(4, this.laneClearance(w, p, c.pos.x, c.pos.z, x, z));
          const progress = (z - c.pos.z) * tv.sgn;
          let crowd = 0;
          for (const q of w.players) {
            if (q.team !== p.team || q.id === p.id || q.id === c.id) continue;
            const mq = this.mem.get(q.id);
            const qx = mq && q.isBot ? mq.supportX : q.pos.x;
            const qz = mq && q.isBot ? mq.supportZ : q.pos.z;
            if (Math.hypot(qx - x, qz - z) < 6) crowd += 1;
          }
          const travel = Math.hypot(x - p.pos.x, z - p.pos.z);
          const s = open * 0.9 + lane * 0.7 + progress * 0.12 - travel * 0.05 - crowd * 3;
          if (s > bestS) {
            bestS = s;
            m.supportX = x;
            m.supportZ = z;
          }
          if (isRest) break;
        }
        if (isRest) break;
      }
    }
    this.moveTo(inp, p, m.supportX, m.supportZ, true, 2.0);
    this.aim(inp, p, b.pos.x, b.pos.y, b.pos.z);
  }

  private isDeepest(w: World, p: PlayerState, tv: TeamView): boolean {
    const mine = (p.pos.z - tv.ownGoalZ) * tv.sgn;
    for (const q of w.players) {
      if (q.team !== p.team || q.id === p.id || q.id === tv.keeper || q.id === tv.carrier) continue;
      if ((q.pos.z - tv.ownGoalZ) * tv.sgn < mine) return false;
    }
    return true;
  }

  private defend(w: World, p: PlayerState, inp: PlayerInput, _m: BotMemory, tv: TeamView): void {
    const b = w.ball;
    const a = w.arena;
    const c = w.players[b.owner]!;
    if (p.id === tv.second) {
      // Cover: between the carrier and our goal, a few meters off.
      const gx = -c.pos.x;
      const gz = tv.ownGoalZ - c.pos.z;
      const gl = Math.hypot(gx, gz) || 1;
      const off = Math.min(6, gl * 0.4);
      this.moveTo(inp, p, c.pos.x + (gx / gl) * off, c.pos.z + (gz / gl) * off, true, 1.5);
      this.aim(inp, p, b.pos.x, b.pos.y, b.pos.z);
      return;
    }
    // Mark: pick the most dangerous unmarked attacker (closest to our goal).
    const attackers = w.players
      .filter((q) => q.team !== p.team && q.id !== c.id && !q.isGK)
      .sort((q1, q2) => Math.abs(q1.pos.z - tv.ownGoalZ) - Math.abs(q2.pos.z - tv.ownGoalZ));
    const defenders = w.players
      .filter((q) => q.team === p.team && q.id !== tv.chaser && q.id !== tv.second && q.id !== tv.keeper)
      .sort((q1, q2) => Math.abs(q1.pos.z - tv.ownGoalZ) - Math.abs(q2.pos.z - tv.ownGoalZ));
    const idx = defenders.findIndex((q) => q.id === p.id);
    const target = attackers[idx];
    if (target) {
      const gx = -target.pos.x;
      const gz = tv.ownGoalZ - target.pos.z;
      const gl = Math.hypot(gx, gz) || 1;
      const bx = b.pos.x - target.pos.x;
      const bz = b.pos.z - target.pos.z;
      const bl = Math.hypot(bx, bz) || 1;
      const x = target.pos.x + (gx / gl) * 2 + (bx / bl) * 0.6;
      const z = target.pos.z + (gz / gl) * 2 + (bz / bl) * 0.6;
      this.moveTo(inp, p, x, z, true, 1.5);
    } else {
      // Zonal: protect the space in front of goal.
      const z = tv.ownGoalZ + tv.sgn * Math.min(a.boxDepth + 3, Math.abs(b.pos.z - tv.ownGoalZ) * 0.5);
      this.moveTo(inp, p, b.pos.x * 0.3, z, true, 1.5);
    }
    this.aim(inp, p, b.pos.x, b.pos.y, b.pos.z);
  }

  /** Formation positioning for loose-ball situations. */
  private position(w: World, p: PlayerState, inp: PlayerInput, m: BotMemory, tv: TeamView): void {
    const a = w.arena;
    const b = w.ball;
    if (p.id === tv.keeper) {
      this.keeper(w, p, inp, m, tv);
      return;
    }
    const n = w.config.teamSize;
    const outfield = n >= 3 ? n - 1 : n;
    const slot = Math.min(p.slot, outfield - 1);
    // Base depth (team frame, -1 own goal .. +1 opponent goal) and width per slot.
    const depth = outfield === 1 ? 0 : 0.25 - (slot / Math.max(1, outfield - 1)) * 0.55;
    const width = outfield <= 2 ? 0 : slot % 2 === 1 ? -0.45 : slot === 0 ? 0 : 0.45;
    const bt = b.pos.z * tv.sgn; // ball in team frame
    let zt = depth * a.halfL * 0.7 + bt * 0.55;
    zt = clamp(zt, -a.halfL + 5, a.halfL - 4);
    const x = clamp(width * a.halfW + b.pos.x * 0.35, -a.halfW + 2, a.halfW - 2);
    // The second-closest player supports the chase from a few meters away.
    if (p.id === tv.second) {
      const ic = this.perception.intercepts[p.id]!;
      const d = Math.hypot(ic.x - p.pos.x, ic.z - p.pos.z);
      if (d < 14) {
        this.moveTo(inp, p, ic.x, ic.z - tv.sgn * 4, true, 2);
        this.aim(inp, p, b.pos.x, b.pos.y, b.pos.z);
        return;
      }
    }
    this.moveTo(inp, p, x, zt * tv.sgn, Math.abs(zt * tv.sgn - p.pos.z) > 8, 2.0);
    this.aim(inp, p, b.pos.x, b.pos.y, b.pos.z);
  }

  // -------------------------------------------------------------------------------------
  // Keeper

  private keeper(w: World, p: PlayerState, inp: PlayerInput, _m: BotMemory, tv: TeamView): void {
    const P = this.params;
    const a = w.arena;
    const b = w.ball;
    const gz = tv.ownGoalZ;
    const sgn = tv.sgn;
    const path = this.perception.path;
    this.aim(inp, p, b.pos.x, b.pos.y, b.pos.z);

    // React to a shot heading in.
    const threat = b.owner < 0 && path.goalTeam === p.team && path.goalT < 1.6;
    if (threat && w.time - b.lastKickTime > P.gkReact) {
      const cx = path.goalX;
      const cy = path.goalY;
      const tg = path.goalT;
      const dx = cx - p.pos.x;
      const reach = cy > 1.9 ? 0.55 : 0.85;
      const canStep = MOVE.jogSpeed * 0.8 * Math.max(0, tg - 0.15);
      const jitter = (rngNext(this.rng) - 0.5) * P.gkJitter;
      if (p.isGK && Math.abs(dx) > reach + canStep * 0.6 && tg < 0.62 + jitter && p.cdDive <= 0) {
        inp.moveX = Math.sign(dx);
        inp.moveZ = 0;
        inp.buttons |= BTN.DIVE;
        return;
      }
      if (p.isGK && cy > 2.0 && Math.abs(dx) < 1.2 && tg < 0.45 && p.cdDive <= 0) {
        // Tip it over: straight-up set jump.
        inp.buttons |= BTN.DIVE;
        return;
      }
      this.moveTo(inp, p, clamp(cx, -a.goalHalfW + 0.2, a.goalHalfW - 0.2), gz + sgn * 0.7, false, 0.4);
      return;
    }

    // Claim a loose ball in the box if we're clearly first.
    if (b.owner < 0 && inBox(a, p.team, b.pos.x, b.pos.z)) {
      const myT = this.perception.intercepts[p.id]!.t;
      let oppT = Infinity;
      for (const q of w.players) if (q.team !== p.team) oppT = Math.min(oppT, this.perception.intercepts[q.id]!.t);
      if (myT < oppT - 0.15) {
        const ic = this.perception.intercepts[p.id]!;
        this.moveTo(inp, p, ic.x, ic.z, true, 0.5);
        return;
      }
    }

    // Narrow the angle: stand on the line from goal center to the ball.
    let bx = b.pos.x;
    let bz = b.pos.z;
    if (b.owner >= 0) {
      const o = w.players[b.owner]!;
      bx = o.pos.x;
      bz = o.pos.z;
    }
    const dxb = bx;
    const dzb = bz - gz;
    const db = Math.hypot(dxb, dzb) || 1;
    let depth = clamp(db * 0.11, 0.6, 3.0);
    // Come out to smother a carrier bearing down in the box.
    const oppCarrier = b.owner >= 0 && w.players[b.owner]!.team !== p.team;
    if (oppCarrier && db < a.boxDepth + 1) depth = clamp(db - 2.2, 0.6, a.boxDepth - 1);
    let tx = (dxb / db) * depth;
    const tz = gz + (dzb / db) * depth;
    tx = clamp(tx, -a.goalHalfW + 0.25, a.goalHalfW - 0.25);
    const dist = this.moveTo(inp, p, tx, tz, false, 0.8);
    if (oppCarrier && db < a.boxDepth && P.usesStance) inp.buttons |= BTN.STANCE;
    if (dist > 4) inp.buttons |= BTN.SPRINT;
  }

  private keeperHolding(w: World, p: PlayerState, inp: PlayerInput, m: BotMemory, tv: TeamView): void {
    const a = w.arena;
    if (m.gkThrowAt === 0) m.gkThrowAt = w.time + 0.6 + rngNext(this.rng) * 0.8;
    if (w.time < m.gkThrowAt) {
      // Step to the edge of the box while looking for an option.
      this.moveTo(inp, p, p.pos.x * 0.8, tv.ownGoalZ + tv.sgn * (a.boxDepth - 2), false, 1.5);
      return;
    }
    m.gkThrowAt = 0;
    let best: PlayerState | null = null;
    let bestS = 0.25;
    for (const q of w.players) {
      if (q.team !== p.team || q.id === p.id) continue;
      const open = this.nearestOpponent(w, p, q.pos.x, q.pos.z).d;
      const lane = this.laneClearance(w, p, p.pos.x, p.pos.z, q.pos.x, q.pos.z);
      const dist = Math.hypot(q.pos.x - p.pos.x, q.pos.z - p.pos.z);
      const s = clamp(open / 6, 0, 1) * 0.5 + clamp(lane / 3, 0, 1) * 0.4 + (dist > 30 ? -0.3 : 0.1);
      if (s > bestS) {
        bestS = s;
        best = q;
      }
    }
    if (best) {
      this.startHold(m, w, BTN.PASS, 0.15, best.pos.x + best.vel.x * 0.5, 0, best.pos.z + best.vel.z * 0.5);
      inp.buttons |= BTN.PASS;
      this.aim(inp, p, best.pos.x, 0, best.pos.z);
    } else {
      const x = (rngNext(this.rng) - 0.5) * a.halfW;
      const z = tv.ownGoalZ + tv.sgn * a.halfL * 1.2;
      this.startHold(m, w, BTN.SHOOT, 0.5, x, 0, z);
      inp.buttons |= BTN.SHOOT;
      this.aim(inp, p, x, 0, z);
    }
  }

  private celebrate(w: World, p: PlayerState, inp: PlayerInput): void {
    const g = w.match.lastGoal;
    if (!g) return;
    if (g.team === p.team && g.scorer >= 0 && g.scorer !== p.id) {
      const s = w.players[g.scorer]!;
      const d = Math.hypot(s.pos.x - p.pos.x, s.pos.z - p.pos.z);
      if (d < 18 && d > 1.6) this.moveTo(inp, p, s.pos.x, s.pos.z, false, 2);
    }
  }
}
