// Online match session: same surface as the offline GameSession (world, prev/cur snapshots
// for interpolation, events), but the world is a prediction that is corrected by server
// snapshots. Corrections are blended out over ~0.1 s instead of popping, and the local
// tick rate is nudged so our inputs reach the server just before they are needed.

import { DT, makeInput, type PlayerInput, type SimEvent, type World } from '../../sim';
import { Predictor } from '../../net/predictor';
import { encodeInput, quantizeInput, type MatchStart } from '../../net/protocol';
import { SNAP_STRIDE, type PlaySession, type SessionOptions } from '../game/session';

/** Inputs we want waiting in the server's queue: absorbs ~30 ms of jitter. */
const TARGET_QUEUE = 2;
/** Corrections larger than this (metres) snap instead of blending (teleports, kickoff). */
const SNAP_PLAYER = 2.5;
const SNAP_BALL = 4;
/** Blend-out time constants (seconds). The ball converges faster than bodies. */
const TAU_PLAYER = 0.12;
const TAU_BALL = 0.06;
const MAX_STEPS = 8;

const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export class NetSession implements PlaySession {
  readonly online = true;
  readonly predictor: Predictor;
  readonly opts: SessionOptions;
  humanId: number;
  timeScale = 1;
  ballTeleported = false;
  /** Published render snapshots (raw prediction + blend-out offsets). */
  readonly prev: Float32Array;
  readonly cur: Float32Array;
  readonly prevBall = new Float32Array(3);
  readonly curBall = new Float32Array(3);
  private readonly rawPrev: Float32Array;
  private readonly rawCur: Float32Array;
  private readonly rawPrevBall = new Float32Array(3);
  private readonly rawCurBall = new Float32Array(3);
  private readonly off: Float32Array;
  private readonly offBall = new Float32Array(3);
  private readonly tmp: Float32Array;
  private readonly tmpBall = new Float32Array(3);
  private readonly queue: Uint8Array[] = [];
  private readonly inp: PlayerInput = makeInput();
  private acc = 0;
  private lastPhase: string;
  /** Prediction pauses while the connection is down. */
  connected = true;
  /** Current local tick-rate multiplier (clock sync), for diagnostics. */
  rate = 1;
  /** Largest correction seen recently (metres), for diagnostics. */
  lastCorrection = 0;

  constructor(
    start: MatchStart,
    playerName: string,
    private readonly sendInput: (bytes: Uint8Array) => void,
    firstSeq = 0,
  ) {
    this.predictor = new Predictor(start, firstSeq);
    this.humanId = start.you;
    const c = start.config;
    this.opts = { mode: 'match', teamSize: c.teamSize, difficulty: c.difficulty, duration: c.duration, freeplayKeeper: false, playerName };
    const n = this.predictor.pred.players.length * SNAP_STRIDE;
    this.prev = new Float32Array(n);
    this.cur = new Float32Array(n);
    this.rawPrev = new Float32Array(n);
    this.rawCur = new Float32Array(n);
    this.off = new Float32Array(n);
    this.tmp = new Float32Array(n);
    this.capture(this.rawCur, this.rawCurBall);
    this.rawPrev.set(this.rawCur);
    this.rawPrevBall.set(this.rawCurBall);
    this.lastPhase = this.world.match.phase;
    this.publish();
  }

  get world(): World {
    return this.predictor.pred;
  }

  get matchId(): number {
    return this.predictor.matchId;
  }

  /** True once the first snapshot arrived (before that the world is just the initial layout). */
  get ready(): boolean {
    return this.predictor.snapshots > 0;
  }

  get lastSeq(): number {
    return this.predictor.lastSeq;
  }

  /** Called from the network callback; applied at the start of the next frame. */
  pushSnapshot(bytes: Uint8Array): void {
    // Copy: the SDK may reuse its receive buffer.
    this.queue.push(bytes.slice());
    if (this.queue.length > 30) this.queue.shift();
  }

  private capture(dst: Float32Array, ball: Float32Array): void {
    const w = this.world;
    for (const p of w.players) {
      const o = p.id * SNAP_STRIDE;
      dst[o] = p.pos.x;
      dst[o + 1] = p.pos.y;
      dst[o + 2] = p.pos.z;
      dst[o + 3] = p.yaw;
    }
    ball[0] = w.ball.pos.x;
    ball[1] = w.ball.pos.y;
    ball[2] = w.ball.pos.z;
  }

  private reconcile(): void {
    if (!this.queue.length) return;
    const hadSnapshot = this.ready;
    for (const b of this.queue) {
      try {
        this.predictor.applySnapshot(b);
      } catch (e) {
        console.warn('bad snapshot', e);
      }
    }
    this.queue.length = 0;
    this.capture(this.tmp, this.tmpBall);
    if (!hadSnapshot) {
      // First state: nothing to blend from.
      this.rawPrev.set(this.tmp);
      this.rawCur.set(this.tmp);
      this.rawPrevBall.set(this.tmpBall);
      this.rawCurBall.set(this.tmpBall);
      this.off.fill(0);
      this.offBall.fill(0);
      this.ballTeleported = true;
      return;
    }
    let worst = 0;
    for (let o = 0; o < this.tmp.length; o += SNAP_STRIDE) {
      const dx = this.rawCur[o]! - this.tmp[o]!;
      const dy = this.rawCur[o + 1]! - this.tmp[o + 1]!;
      const dz = this.rawCur[o + 2]! - this.tmp[o + 2]!;
      const dyaw = wrapAngle(this.rawCur[o + 3]! - this.tmp[o + 3]!);
      const d = Math.hypot(dx, dy, dz);
      worst = Math.max(worst, d);
      if (d > SNAP_PLAYER) {
        this.off[o] = this.off[o + 1] = this.off[o + 2] = this.off[o + 3] = 0;
        for (let k = 0; k < SNAP_STRIDE; k++) this.rawPrev[o + k] = this.tmp[o + k]!;
      } else {
        this.off[o] = this.off[o]! + dx;
        this.off[o + 1] = this.off[o + 1]! + dy;
        this.off[o + 2] = this.off[o + 2]! + dz;
        this.off[o + 3] = wrapAngle(this.off[o + 3]! + dyaw);
        this.rawPrev[o] = this.rawPrev[o]! - dx;
        this.rawPrev[o + 1] = this.rawPrev[o + 1]! - dy;
        this.rawPrev[o + 2] = this.rawPrev[o + 2]! - dz;
        this.rawPrev[o + 3] = this.rawPrev[o + 3]! - dyaw;
      }
    }
    this.rawCur.set(this.tmp);
    const bx = this.rawCurBall[0]! - this.tmpBall[0]!;
    const by = this.rawCurBall[1]! - this.tmpBall[1]!;
    const bz = this.rawCurBall[2]! - this.tmpBall[2]!;
    const bd = Math.hypot(bx, by, bz);
    if (bd > SNAP_BALL) {
      this.offBall.fill(0);
      this.rawPrevBall.set(this.tmpBall);
      this.ballTeleported = true;
    } else {
      this.offBall[0] = this.offBall[0]! + bx;
      this.offBall[1] = this.offBall[1]! + by;
      this.offBall[2] = this.offBall[2]! + bz;
      this.rawPrevBall[0] = this.rawPrevBall[0]! - bx;
      this.rawPrevBall[1] = this.rawPrevBall[1]! - by;
      this.rawPrevBall[2] = this.rawPrevBall[2]! - bz;
    }
    this.rawCurBall.set(this.tmpBall);
    this.lastCorrection = Math.max(worst, bd);
  }

  update(frameDt: number, fill: ((inp: PlayerInput) => void) | null): number {
    this.ballTeleported = false;
    this.reconcile();
    if (!this.ready || !this.connected) {
      this.publish();
      return 1;
    }
    // Clock sync: run slightly fast while the server is starved of our inputs, slightly
    // slow while they pile up there.
    const q = this.predictor.queueEma;
    this.rate = this.humanId >= 0 && q >= 0 ? Math.max(0.95, Math.min(1.05, 1 + (TARGET_QUEUE - q) * 0.02)) : 1;
    this.acc += Math.min(0.1, frameDt) * this.rate;
    let steps = 0;
    while (this.acc >= DT && steps < MAX_STEPS) {
      this.acc -= DT;
      steps++;
      this.rawPrev.set(this.rawCur);
      this.rawPrevBall.set(this.rawCurBall);
      if (this.humanId >= 0 && fill) {
        const inp = this.inp;
        Object.assign(inp, makeInput());
        fill(inp);
        quantizeInput(inp);
        const seq = this.predictor.step(inp);
        // A fresh buffer per message: the SDK may hold on to it.
        this.sendInput(encodeInput(seq, inp));
      } else {
        this.predictor.step(null);
      }
      this.capture(this.rawCur, this.rawCurBall);
      const phase = this.world.match.phase;
      const dx = this.rawCurBall[0]! - this.rawPrevBall[0]!;
      const dz = this.rawCurBall[2]! - this.rawPrevBall[2]!;
      if (dx * dx + dz * dz > 9 || (phase === 'kickoff' && this.lastPhase !== 'kickoff')) {
        this.ballTeleported = true;
        this.rawPrev.set(this.rawCur);
        this.rawPrevBall.set(this.rawCurBall);
        this.off.fill(0);
        this.offBall.fill(0);
      }
      this.lastPhase = phase;
    }
    if (steps === MAX_STEPS) this.acc = 0;
    // Blend corrections out.
    const kp = Math.exp(-frameDt / TAU_PLAYER);
    const kb = Math.exp(-frameDt / TAU_BALL);
    for (let i = 0; i < this.off.length; i++) this.off[i] = this.off[i]! * kp;
    for (let i = 0; i < 3; i++) this.offBall[i] = this.offBall[i]! * kb;
    this.publish();
    return this.acc / DT;
  }

  private publish(): void {
    for (let i = 0; i < this.cur.length; i++) {
      this.prev[i] = this.rawPrev[i]! + this.off[i]!;
      this.cur[i] = this.rawCur[i]! + this.off[i]!;
    }
    for (let i = 0; i < 3; i++) {
      this.prevBall[i] = this.rawPrevBall[i]! + this.offBall[i]!;
      this.curBall[i] = this.rawCurBall[i]! + this.offBall[i]!;
    }
  }

  drainEvents(out: SimEvent[]): void {
    out.length = 0;
    this.predictor.drainEvents(out);
  }
}
