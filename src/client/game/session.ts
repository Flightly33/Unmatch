// Offline game session: owns the authoritative World, runs it at a fixed 60 Hz with an
// accumulator, drives bots through the AI controller, and keeps the previous/current tick
// snapshots the renderer interpolates between.

import {
  createWorld,
  DT,
  makeInput,
  stepWorld,
  type Difficulty,
  type GameMode,
  type PlayerInput,
  type RosterEntry,
  type SimEvent,
  type World,
} from '../../sim';
import { AIController } from '../../sim/ai/controller';
import { skillParams } from '../../sim/ai/difficulty';
import { placeBall } from '../../sim/ball';
import { solveLaunch } from '../../sim/solve';
import { BRAND } from '../branding';
import { KeeperDrill } from './keeperDrill';

export interface SessionOptions {
  mode: GameMode;
  teamSize: number;
  difficulty: Difficulty;
  /** Regulation seconds (match mode). */
  duration: number;
  /** Free play: add an AI goalkeeper in the far goal. */
  freeplayKeeper: boolean;
  /** Free play: Keeper Practice (you in goal, a bot striker shooting). */
  keeperDrill?: boolean;
  /** Attract mode: bots only, nobody controlled. */
  spectate?: boolean;
  /** Bot Ladder match: bot strength from the ladder skill (0..1), golden goal capped. */
  ladder?: { skill: number; overtimeLimit: number };
  seed?: number;
  playerName: string;
}

const SNAP = 4; // x, y, z, yaw per player

/** What the App needs from a session: offline (GameSession) or online (NetSession). */
export interface PlaySession {
  readonly world: World;
  readonly humanId: number;
  readonly opts: SessionOptions;
  readonly online: boolean;
  readonly prev: Float32Array;
  readonly cur: Float32Array;
  readonly prevBall: Float32Array;
  readonly curBall: Float32Array;
  timeScale: number;
  readonly ballTeleported: boolean;
  update(frameDt: number, fillHuman: ((inp: PlayerInput) => void) | null): number;
  drainEvents(out: SimEvent[]): void;
}

export class GameSession implements PlaySession {
  readonly online = false;
  readonly world: World;
  readonly ai: AIController;
  readonly humanId: number;
  readonly opts: SessionOptions;
  private readonly inputs: PlayerInput[] = [];
  private acc = 0;
  readonly prev: Float32Array;
  readonly cur: Float32Array;
  readonly prevBall = new Float32Array(3);
  readonly curBall = new Float32Array(3);
  /** Events produced since the last `drainEvents`. */
  private readonly pending: SimEvent[] = [];
  timeScale = 1;
  /** Set when the ball teleported this frame (kickoff reset / respawn) so trails reset. */
  ballTeleported = false;
  /** Keeper Practice drill, when running. */
  readonly drill: KeeperDrill | null = null;

  constructor(opts: SessionOptions) {
    this.opts = opts;
    const seed = opts.seed ?? (Math.random() * 2 ** 31) | 0;
    const roster: RosterEntry[] = [];
    const names = [...BRAND.botNames];
    let ni = seed % names.length;
    const botName = (): string => names[ni++ % names.length]!;
    if (opts.mode === 'freeplay' && opts.keeperDrill) {
      roster.push({ team: 0, name: opts.playerName, number: 1, isBot: false });
      roster.push({ team: 1, name: botName(), number: 9, isBot: true });
    } else if (opts.mode === 'freeplay') {
      roster.push({ team: 0, name: opts.playerName, number: 10, isBot: false });
      if (opts.freeplayKeeper) roster.push({ team: 1, name: botName(), number: 1, isBot: true });
    } else {
      for (let i = 0; i < opts.teamSize; i++) {
        const human = i === 0 && !opts.spectate;
        roster.push({ team: 0, name: human ? opts.playerName : botName(), number: human ? 10 : i === opts.teamSize - 1 ? 1 : 2 + i * 3, isBot: !human });
      }
      for (let i = 0; i < opts.teamSize; i++) {
        roster.push({ team: 1, name: botName(), number: i === opts.teamSize - 1 ? 1 : 3 + i * 4, isBot: true });
      }
    }
    this.world = createWorld(
      {
        mode: opts.mode,
        teamSize: opts.mode === 'freeplay' ? 3 : opts.teamSize,
        duration: opts.duration,
        difficulty: opts.difficulty,
        seed,
        goldenGoal: true,
        ...(opts.ladder ? { overtimeLimit: opts.ladder.overtimeLimit } : {}),
      },
      roster,
    );
    this.humanId = opts.spectate ? -1 : 0;
    this.ai = new AIController(opts.difficulty, seed ^ 0x5bd1e995);
    if (opts.ladder) this.ai.setParams(skillParams(opts.ladder.skill));
    if (opts.mode === 'freeplay' && opts.freeplayKeeper) this.ai.perception.forcedKeeper[1] = 1;
    if (opts.mode === 'freeplay' && opts.keeperDrill) {
      this.drill = new KeeperDrill(0, 1);
      this.drill.placeKeeper(this.world);
    }
    for (let i = 0; i < this.world.players.length; i++) this.inputs.push(makeInput());
    this.prev = new Float32Array(this.world.players.length * SNAP);
    this.cur = new Float32Array(this.world.players.length * SNAP);
    this.capture(this.cur, this.curBall);
    this.prev.set(this.cur);
    this.prevBall.set(this.curBall);
  }

  private capture(dst: Float32Array, ball: Float32Array): void {
    const w = this.world;
    for (const p of w.players) {
      const o = p.id * SNAP;
      dst[o] = p.pos.x;
      dst[o + 1] = p.pos.y;
      dst[o + 2] = p.pos.z;
      dst[o + 3] = p.yaw;
    }
    ball[0] = w.ball.pos.x;
    ball[1] = w.ball.pos.y;
    ball[2] = w.ball.pos.z;
  }

  /**
   * Advance real time. `fillHuman` writes the local player's input for each tick.
   * Returns the interpolation factor between the previous and current tick.
   */
  update(frameDt: number, fillHuman: ((inp: PlayerInput) => void) | null): number {
    this.ballTeleported = false;
    this.acc += Math.min(0.1, frameDt) * this.timeScale;
    let steps = 0;
    while (this.acc >= DT && steps < 6) {
      this.acc -= DT;
      steps++;
      this.prev.set(this.cur);
      this.prevBall.set(this.curBall);
      if (fillHuman && this.humanId >= 0) fillHuman(this.inputs[this.humanId]!);
      this.ai.update(this.world, this.inputs);
      const drillTeleport = this.drill ? this.drill.beforeStep(this.world, this.inputs, DT) : false;
      const before = this.world.match.phase;
      stepWorld(this.world, this.inputs);
      this.drill?.afterStep(this.world, this.world.events);
      for (const e of this.world.events) this.pending.push(e);
      this.capture(this.cur, this.curBall);
      const dx = this.curBall[0]! - this.prevBall[0]!;
      const dz = this.curBall[2]! - this.prevBall[2]!;
      if (drillTeleport || dx * dx + dz * dz > 9 || (before !== 'kickoff' && this.world.match.phase === 'kickoff')) {
        this.ballTeleported = true;
        // Don't interpolate across a teleport.
        this.prev.set(this.cur);
        this.prevBall.set(this.curBall);
      }
    }
    if (steps === 6) this.acc = 0;
    return this.acc / DT;
  }

  drainEvents(out: SimEvent[]): void {
    out.length = 0;
    for (const e of this.pending) out.push(e);
    this.pending.length = 0;
  }

  /** Free-play tool: drop the ball at the human's feet. */
  practiceBall(): void {
    const w = this.world;
    const h = w.players[this.humanId];
    if (!h) return;
    placeBall(w.ball, h.pos.x + Math.sin(h.yaw) * 1.2, 0.5, h.pos.z + Math.cos(h.yaw) * 1.2);
    w.match.resetTimer = 0;
    this.ballTeleported = true;
  }

  /** Free-play tool: launch a cross toward the human for volley/header practice. */
  practiceCross(): void {
    const w = this.world;
    const h = w.players[this.humanId];
    if (!h) return;
    const a = w.arena;
    const side = Math.random() < 0.5 ? -1 : 1;
    const from = { x: side * (a.halfW - 2.5), y: 0.6, z: Math.max(-a.halfL + 4, Math.min(a.halfL - 4, h.pos.z + 6 * Math.cos(h.yaw))) };
    const target = { x: h.pos.x + Math.sin(h.yaw) * 1.4, y: 1.2 + Math.random() * 0.7, z: h.pos.z + Math.cos(h.yaw) * 1.4 };
    const vel = { x: 0, y: 0, z: 0 };
    solveLaunch(from, target, 17 + Math.random() * 4, { x: 0, y: 0, z: 0 }, 0.05, 0.9, vel);
    placeBall(w.ball, from.x, from.y, from.z);
    w.ball.vel.x = vel.x;
    w.ball.vel.y = vel.y;
    w.ball.vel.z = vel.z;
    w.ball.onGround = false;
    w.match.resetTimer = 0;
    this.ballTeleported = true;
  }
}

export const SNAP_STRIDE = SNAP;
