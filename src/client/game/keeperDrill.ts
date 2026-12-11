// Keeper Practice (offline): you stand in goal and a bot striker shoots, round after round.
// Each round the striker gets the ball somewhere 11-20 m out, takes a moment, and strikes
// with the normal shooting mechanics (hold Shoot, release at a target): low or high, near
// post or far post or at you, sometimes curled. Shots get harder as the rounds go on.
// The drill only writes the striker's input and resets the ball between rounds; the sim
// decides everything else, so saves, parries and goals behave exactly as in a match.

import { BTN, makeInput, ownGoalZ, SHOT, type PlayerInput, type SimEvent, type World } from '../../sim';
import { placeBall } from '../../sim/ball';

type Phase = 'setup' | 'wait' | 'charge' | 'flight' | 'done';

export interface DrillResult {
  kind: 'save' | 'goal' | 'miss';
  saves: number;
  goals: number;
  round: number;
}

export class KeeperDrill {
  saves = 0;
  goals = 0;
  round = 0;
  private phase: Phase = 'setup';
  private t = 0;
  private chargeTicks = 0;
  private curve = false;
  private target = { x: 0, y: 0, z: 0 };
  private shotT = 0;
  private resolved: DrillResult['kind'] | null = null;
  /** Results to show (drained by the app). */
  readonly results: DrillResult[] = [];

  constructor(
    private readonly keeperId: number,
    private readonly strikerId: number,
    private readonly rand: () => number = Math.random,
  ) {}

  /** Put the keeper on their line at the start. */
  placeKeeper(w: World): void {
    const k = w.players[this.keeperId]!;
    const gz = ownGoalZ(w.arena, k.team);
    k.pos.x = 0;
    k.pos.z = gz - Math.sign(gz) * 1.2;
    k.yaw = gz < 0 ? 0 : Math.PI;
  }

  /** After the AI has written inputs, before the sim step: drive the striker. */
  beforeStep(w: World, inputs: PlayerInput[], dt: number): boolean {
    const s = w.players[this.strikerId]!;
    const inp = inputs[this.strikerId]!;
    Object.assign(inp, makeInput());
    this.t += dt;
    let teleported = false;
    switch (this.phase) {
      case 'setup':
        this.setup(w);
        teleported = true;
        this.phase = 'wait';
        this.t = 0;
        break;
      case 'wait': {
        this.aim(inp, s);
        // Keep the ball at the striker's feet while waiting.
        if (w.ball.owner !== s.id && this.t < 0.3) this.giveStriker(w);
        if (this.t > 1.1 + this.rand() * 0.02) {
          this.phase = 'charge';
          this.t = 0;
        }
        break;
      }
      case 'charge': {
        const ticks = Math.round(this.t * 60);
        this.aim(inp, s);
        if (ticks <= this.chargeTicks) {
          inp.buttons = BTN.SHOOT | (this.curve && ticks > 3 ? BTN.CURVE : 0);
        } else {
          this.phase = 'flight';
          this.t = 0;
          this.shotT = 0;
        }
        break;
      }
      case 'flight':
        // Keep aiming: the kick reads the aim when it lands, a few ticks after release.
        this.aim(inp, s);
        this.shotT += dt;
        this.check(w);
        break;
      case 'done':
        if (this.t > 1.5) this.phase = 'setup';
        break;
    }
    return teleported;
  }

  /** After the sim step: read goals and saves. */
  afterStep(w: World, events: readonly SimEvent[]): void {
    if (this.phase !== 'flight' && this.phase !== 'charge') return;
    for (const e of events) {
      if (e.type === 'goal' && e.info.team !== w.players[this.keeperId]!.team) this.finish('goal');
      else if (e.type === 'save' && e.player === this.keeperId) this.finish('save');
    }
  }

  private check(w: World): void {
    if (this.resolved) return;
    const b = w.ball;
    const k = w.players[this.keeperId]!;
    if (b.owner === k.id) return this.finish('save');
    const gz = ownGoalZ(w.arena, k.team);
    const sp = Math.hypot(b.vel.x, b.vel.y, b.vel.z);
    // Wide or over, or the ball died: no goal.
    if (this.shotT > 3.5 || (this.shotT > 0.6 && sp < 1.2) || Math.abs(b.pos.z) > Math.abs(gz) + 0.4) this.finish('miss');
    else if (this.shotT > 0.5 && Math.sign(b.vel.z) === -Math.sign(gz) && b.owner < 0 && Math.abs(b.pos.z - gz) > 6) {
      // Cleared back out (a parry that wasn't flagged as a save, or a kick clear).
      this.finish('save');
    }
  }

  private finish(kind: DrillResult['kind']): void {
    if (this.resolved) return;
    this.resolved = kind;
    if (kind === 'save') this.saves++;
    if (kind === 'goal') this.goals++;
    this.results.push({ kind, saves: this.saves, goals: this.goals, round: this.round });
    this.phase = 'done';
    this.t = 0;
  }

  private setup(w: World): void {
    this.round++;
    this.resolved = null;
    const a = w.arena;
    const k = w.players[this.keeperId]!;
    const s = w.players[this.strikerId]!;
    const gz = ownGoalZ(a, k.team);
    const out = -Math.sign(gz);
    // Striker spot: 11-20 m out, up to ~35 degrees off centre.
    const d = 11 + this.rand() * 9;
    const ang = (this.rand() * 2 - 1) * 0.6;
    s.pos.x = Math.max(-a.halfW + 2, Math.min(a.halfW - 2, Math.sin(ang) * d));
    s.pos.z = gz + out * Math.cos(ang) * d;
    s.pos.y = 0;
    s.vel.x = s.vel.y = s.vel.z = 0;
    s.action = 'none';
    s.chargeKind = 'none';
    s.onGround = true;
    s.yaw = Math.atan2(-s.pos.x, gz - s.pos.z);
    // Target: corners more often than the middle; low, mid or high.
    const side = this.rand() < 0.5 ? -1 : 1;
    const r = this.rand();
    const tx = r < 0.7 ? side * (a.goalHalfW - 0.35 - this.rand() * 0.6) : (this.rand() * 2 - 1) * 1.2;
    const hr = this.rand();
    const ty = hr < 0.4 ? 0.3 : hr < 0.75 ? 1.1 : Math.min(a.goalH - 0.35, 1.9);
    this.target = { x: tx, y: ty, z: gz };
    // Harder as the rounds go on: more power, more curl.
    const ramp = Math.min(1, (this.round - 1) / 8);
    const power = Math.min(1, 0.5 + 0.25 * ramp + this.rand() * 0.3);
    this.chargeTicks = Math.round(power * SHOT.chargeTime * 60);
    this.curve = this.rand() < 0.15 + 0.25 * ramp;
    this.giveStriker(w);
    // A keeper still holding the last ball lets it go.
    if (w.ball.owner === k.id) w.ball.held = false;
    w.match.resetTimer = 0;
  }

  private giveStriker(w: World): void {
    const s = w.players[this.strikerId]!;
    const b = w.ball;
    b.held = false;
    placeBall(b, s.pos.x + Math.sin(s.yaw) * 0.6, 0.17, s.pos.z + Math.cos(s.yaw) * 0.6);
    b.owner = s.id;
    b.ownerT = 0;
  }

  private aim(inp: PlayerInput, s: World['players'][number]): void {
    inp.aimOX = s.pos.x;
    inp.aimOY = s.pos.y + 1.7;
    inp.aimOZ = s.pos.z;
    const dx = this.target.x - inp.aimOX;
    const dy = this.target.y - inp.aimOY;
    const dz = this.target.z - inp.aimOZ;
    const l = Math.hypot(dx, dy, dz) || 1;
    inp.aimDX = dx / l;
    inp.aimDY = dy / l;
    inp.aimDZ = dz / l;
  }
}
