// Client-side prediction and reconciliation for online matches.
//
// The client simulates the WHOLE world ahead of the server (the local player with its real
// inputs, everyone else with their last known input), so the ball reacts to your touches
// immediately instead of a round trip later. Each snapshot resets the prediction to the
// authoritative state and replays the inputs the server has not applied yet.
//
// Events: cosmetic ones (kicks, bounces, slides...) come from prediction and are
// de-duplicated across replays; match-flow ones (goals, saves, whistles, countdown) come
// only from the server so a mispredicted goal never shows a banner.
//
// Engine-agnostic (no DOM) so it runs in unit tests next to a simulated server.

import { cloneWorld, createWorld, makeInput, stepWorld, type PlayerInput, type SimEvent, type World } from '../sim';
import type { MatchStart } from './protocol';
import { copyWorld, emptyMeta, readSnapshot, WorldLayout } from './snapshot';

export const AUTHORITATIVE_EVENTS: ReadonlySet<SimEvent['type']> = new Set(['goal', 'save', 'whistle', 'countdown']);
/** Two predicted events with the same key closer than this many ticks are one event. */
const DEDUPE_TICKS = 8;
/** Inputs older than this are dropped from the replay buffer (server stopped acking). */
const MAX_HISTORY = 180;

function eventKey(e: SimEvent): string {
  switch (e.type) {
    case 'kick':
      return `k${e.player}${e.kind}`;
    case 'bounce':
      return `b${e.surface}`;
    case 'netHit':
      return `n${e.goal}`;
    case 'bump':
      return `bp${Math.min(e.a, e.b)}-${Math.max(e.a, e.b)}`;
    case 'gkRole':
      return `g${e.player}${e.on ? 1 : 0}`;
    case 'goal':
    case 'whistle':
    case 'countdown':
      return e.type;
    default:
      return `${e.type}${(e as { player?: number }).player ?? ''}`;
  }
}

export class Predictor {
  readonly layout: WorldLayout;
  /** Last authoritative state from the server. */
  readonly auth: World;
  /** Predicted present: what gets rendered. */
  readonly pred: World;
  readonly matchId: number;
  me: number;
  private readonly stepInputs: PlayerInput[];
  /** Last input the server applied for each player; remote players are predicted with it. */
  private readonly remote: PlayerInput[];
  private readonly meta = emptyMeta();
  private history: { seq: number; inp: PlayerInput }[] = [];
  private seq = 0;
  /** Highest input sequence the server has applied for us. */
  ack = 0;
  /** Smoothed length of our input queue on the server (clock-sync feedback). */
  queueEma = -1;
  snapshots = 0;
  lastServerTick = -1;
  /** Ticks replayed by the last reconciliation (diagnostics). */
  lastReplay = 0;
  private readonly recent: { key: string; tick: number }[] = [];
  /** Events produced since the owner last drained them. */
  readonly events: SimEvent[] = [];

  /**
   * `firstSeq`: sequence numbers continue across matches and reconnections within one room
   * connection (the server only accepts increasing numbers), so the owner passes the last
   * number it used.
   */
  constructor(start: MatchStart, firstSeq = 0) {
    this.seq = firstSeq;
    this.matchId = start.matchId;
    this.me = start.you;
    this.auth = createWorld(start.config, start.roster);
    this.pred = cloneWorld(this.auth);
    this.layout = new WorldLayout(this.auth);
    this.stepInputs = this.auth.players.map(() => makeInput());
    this.remote = this.auth.players.map(() => makeInput());
  }

  /** Last sequence number handed out. */
  get lastSeq(): number {
    return this.seq;
  }

  get pendingInputs(): number {
    return this.history.length;
  }

  /**
   * Advance the prediction one tick. `local` must already be quantized (it is replayed
   * verbatim later). Returns the sequence number to send with it, or 0 when there is no
   * local player.
   */
  step(local: PlayerInput | null): number {
    let seq = 0;
    if (this.me >= 0 && local) {
      seq = ++this.seq;
      const copy = { ...local };
      this.history.push({ seq, inp: copy });
      if (this.history.length > MAX_HISTORY) this.history.shift();
    }
    this.simulate(seq ? this.history[this.history.length - 1]!.inp : null);
    return seq;
  }

  private simulate(local: PlayerInput | null): void {
    const n = this.pred.players.length;
    for (let i = 0; i < n; i++) {
      const src = i === this.me && local ? local : this.remote[i]!;
      Object.assign(this.stepInputs[i]!, src);
    }
    stepWorld(this.pred, this.stepInputs);
    this.collect();
  }

  private collect(): void {
    const tick = this.pred.tick;
    const r = this.recent;
    // Forget events older than a second.
    while (r.length && r[0]!.tick < tick - 60) r.shift();
    for (const e of this.pred.events) {
      if (AUTHORITATIVE_EVENTS.has(e.type)) continue;
      const key = eventKey(e);
      let dup = false;
      for (let i = r.length - 1; i >= 0; i--) {
        const q = r[i]!;
        if (q.key === key && Math.abs(q.tick - tick) <= DEDUPE_TICKS) {
          dup = true;
          break;
        }
      }
      if (dup) continue;
      r.push({ key, tick });
      this.events.push({ ...e } as SimEvent);
    }
  }

  /**
   * Apply an authoritative snapshot and replay unacknowledged inputs on top of it.
   * Returns false when the snapshot belongs to another match or is older than one already
   * applied.
   */
  applySnapshot(bytes: Uint8Array): boolean {
    const m = this.meta;
    readSnapshot(this.layout, bytes, this.auth, m);
    if (m.matchId !== this.matchId) return false;
    // Match-flow events ride every snapshot; keep them even if the world state is stale.
    for (const [, e] of m.events) if (AUTHORITATIVE_EVENTS.has(e.type)) this.events.push(e);
    if (this.auth.tick <= this.lastServerTick) return false;
    this.lastServerTick = this.auth.tick;
    this.snapshots++;
    for (let i = 0; i < this.remote.length; i++) Object.assign(this.remote[i]!, m.inputs[i]!);
    if (this.me >= 0) {
      this.ack = m.acks[this.me] ?? 0;
      const q = m.queues[this.me] ?? 0;
      this.queueEma = this.queueEma < 0 ? q : this.queueEma + (q - this.queueEma) * 0.1;
      let drop = 0;
      while (drop < this.history.length && this.history[drop]!.seq <= this.ack) drop++;
      if (drop) this.history.splice(0, drop);
    }
    copyWorld(this.layout, this.pred, this.auth);
    this.lastReplay = this.history.length;
    for (const h of this.history) this.simulate(h.inp);
    return true;
  }

  drainEvents(out: SimEvent[]): void {
    for (const e of this.events) out.push(e);
    this.events.length = 0;
  }
}
