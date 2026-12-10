// Binary world snapshots.
//
// The layout is derived from the World object itself: every leaf (number / boolean /
// string / nullable object) is visited in a fixed order, so a field added to the sim later
// is replicated automatically, and client and server agree on the order because they run
// the same code. `signature` hashes the layout; the server refuses clients whose layout
// differs (a stale cached bundle talking to a newer server).
//
// Numbers default to float32 (positions, velocities, timers: ~7 significant digits is far
// below anything visible and the next snapshot corrects drift). Exact types where it
// matters: tick (u32), sim time and match timers (f64), the RNG state (i32).

import { createWorld, DEFAULT_CONFIG, type PlayerInput, type RosterEntry, type SimEvent, type World } from '../sim';

const enum Kind {
  F32,
  F64,
  I32,
  U32,
  BOOL,
  STR,
  JSON,
}

interface Leaf {
  path: string;
  parent: (string | number)[];
  key: string | number;
  kind: Kind;
}

/** Static or per-tick fields that are never replicated. */
const EXCLUDE = new Set(['config', 'arena', 'events']);

function numberKind(path: string): Kind {
  if (path === 'tick') return Kind.U32;
  if (path === 'rng.s') return Kind.I32;
  if (path === 'time' || path.startsWith('match.')) return Kind.F64;
  return Kind.F32;
}

function collectLeaves(obj: unknown, parent: (string | number)[], path: string, out: Leaf[]): void {
  const entries: [string | number, unknown][] = Array.isArray(obj)
    ? obj.map((v, i) => [i, v] as [number, unknown])
    : Object.entries(obj as Record<string, unknown>);
  for (const [key, v] of entries) {
    if (parent.length === 0 && EXCLUDE.has(String(key))) continue;
    const p = path ? `${path}.${typeof key === 'number' ? '*' : key}` : String(key);
    if (v === null || NULLABLE.has(p)) out.push({ path: p, parent, key, kind: Kind.JSON });
    else if (typeof v === 'number') out.push({ path: p, parent, key, kind: numberKind(p) });
    else if (typeof v === 'boolean') out.push({ path: p, parent, key, kind: Kind.BOOL });
    else if (typeof v === 'string') out.push({ path: p, parent, key, kind: Kind.STR });
    else if (typeof v === 'object') collectLeaves(v, [...parent, key], p, out);
    else throw new Error(`snapshot: unsupported field ${p} (${typeof v})`);
  }
}

function hashString(s: string): string {
  // FNV-1a, 32 bit.
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Fields that are null in a fresh world and become objects later (sent as JSON). */
const NULLABLE = new Set(['match.lastGoal']);

export class WorldLayout {
  readonly leaves: Leaf[] = [];
  readonly players: number;

  /**
   * `like` only supplies the config and team list: the layout is always taken from a FRESH
   * world, so it never depends on match state (e.g. lastGoal being set after a goal).
   */
  constructor(like: World) {
    const fresh = createWorld(
      like.config,
      like.players.map((p) => ({ team: p.team, name: '', number: 0, isBot: true })),
    );
    collectLeaves(fresh, [], '', this.leaves);
    for (const l of this.leaves) if (NULLABLE.has(l.path) && l.kind !== Kind.JSON) throw new Error(`snapshot: ${l.path} must be null in a fresh world`);
    this.players = fresh.players.length;
  }

  /** Layout of a single player plus the world-level fields: independent of team size. */
  get signature(): string {
    const seen = new Set<string>();
    const parts: string[] = [];
    for (const l of this.leaves) {
      const k = `${l.path}:${l.kind}`;
      if (!seen.has(k)) {
        seen.add(k);
        parts.push(k);
      }
    }
    return hashString(parts.join('|'));
  }
}

let cachedSignature = '';
/** Signature of the current build's layout (computed once from a tiny template world). */
export function layoutSignature(): string {
  if (!cachedSignature) {
    const roster: RosterEntry[] = [
      { team: 0, name: 'a', number: 1, isBot: true },
      { team: 1, name: 'b', number: 1, isBot: true },
    ];
    cachedSignature = new WorldLayout(createWorld({ ...DEFAULT_CONFIG, teamSize: 1 }, roster)).signature;
  }
  return cachedSignature;
}

const resolve = (root: unknown, parent: (string | number)[]): Record<string | number, unknown> => {
  let o = root as Record<string | number, unknown>;
  for (const k of parent) o = o[k] as Record<string | number, unknown>;
  return o;
};

// ---------------------------------------------------------------------------------------
// Byte writer / reader

const enc = new TextEncoder();
const dec = new TextDecoder();

export class ByteWriter {
  private buf: ArrayBuffer;
  private dv: DataView;
  private u8: Uint8Array;
  off = 0;

  constructor(size = 8192) {
    this.buf = new ArrayBuffer(size);
    this.dv = new DataView(this.buf);
    this.u8 = new Uint8Array(this.buf);
  }

  reset(): this {
    this.off = 0;
    return this;
  }

  private need(n: number): void {
    if (this.off + n <= this.buf.byteLength) return;
    const next = new ArrayBuffer(Math.max(this.buf.byteLength * 2, this.off + n));
    new Uint8Array(next).set(this.u8);
    this.buf = next;
    this.dv = new DataView(next);
    this.u8 = new Uint8Array(next);
  }

  u8v(v: number): void {
    this.need(1);
    this.dv.setUint8(this.off, v);
    this.off += 1;
  }
  i8(v: number): void {
    this.need(1);
    this.dv.setInt8(this.off, v);
    this.off += 1;
  }
  u16(v: number): void {
    this.need(2);
    this.dv.setUint16(this.off, v, true);
    this.off += 2;
  }
  u32(v: number): void {
    this.need(4);
    this.dv.setUint32(this.off, v >>> 0, true);
    this.off += 4;
  }
  i32(v: number): void {
    this.need(4);
    this.dv.setInt32(this.off, v | 0, true);
    this.off += 4;
  }
  f32(v: number): void {
    this.need(4);
    this.dv.setFloat32(this.off, v, true);
    this.off += 4;
  }
  f64(v: number): void {
    this.need(8);
    this.dv.setFloat64(this.off, v, true);
    this.off += 8;
  }
  /** Short string: u8 byte length (truncated at 255 bytes). */
  str(s: string): void {
    const b = enc.encode(s);
    const n = Math.min(255, b.length);
    this.u8v(n);
    this.need(n);
    this.u8.set(b.subarray(0, n), this.off);
    this.off += n;
  }
  /** Long string: u32 byte length. */
  text(s: string): void {
    const b = enc.encode(s);
    this.u32(b.length);
    this.need(b.length);
    this.u8.set(b, this.off);
    this.off += b.length;
  }
  /** A copy of the bytes written so far. */
  bytes(): Uint8Array {
    return this.u8.slice(0, this.off);
  }
}

export class ByteReader {
  private readonly dv: DataView;
  private readonly u8: Uint8Array;
  off = 0;

  constructor(bytes: Uint8Array) {
    this.u8 = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private need(n: number): void {
    if (this.off + n > this.u8.byteLength) throw new RangeError('snapshot truncated');
  }
  u8v(): number {
    this.need(1);
    return this.dv.getUint8(this.off++);
  }
  i8(): number {
    this.need(1);
    return this.dv.getInt8(this.off++);
  }
  u16(): number {
    this.need(2);
    const v = this.dv.getUint16(this.off, true);
    this.off += 2;
    return v;
  }
  u32(): number {
    this.need(4);
    const v = this.dv.getUint32(this.off, true);
    this.off += 4;
    return v;
  }
  i32(): number {
    this.need(4);
    const v = this.dv.getInt32(this.off, true);
    this.off += 4;
    return v;
  }
  f32(): number {
    this.need(4);
    const v = this.dv.getFloat32(this.off, true);
    this.off += 4;
    return v;
  }
  f64(): number {
    this.need(8);
    const v = this.dv.getFloat64(this.off, true);
    this.off += 8;
    return v;
  }
  str(): string {
    const n = this.u8v();
    this.need(n);
    const s = dec.decode(this.u8.subarray(this.off, this.off + n));
    this.off += n;
    return s;
  }
  text(): string {
    const n = this.u32();
    this.need(n);
    const s = dec.decode(this.u8.subarray(this.off, this.off + n));
    this.off += n;
    return s;
  }
}

// ---------------------------------------------------------------------------------------
// World <-> bytes

export function writeWorld(layout: WorldLayout, w: World, wr: ByteWriter): void {
  for (const l of layout.leaves) {
    const v = resolve(w, l.parent)[l.key];
    switch (l.kind) {
      case Kind.F32:
        wr.f32(v as number);
        break;
      case Kind.F64:
        wr.f64(v as number);
        break;
      case Kind.I32:
        wr.i32(v as number);
        break;
      case Kind.U32:
        wr.u32(v as number);
        break;
      case Kind.BOOL:
        wr.u8v(v ? 1 : 0);
        break;
      case Kind.STR:
        wr.str(v as string);
        break;
      case Kind.JSON:
        wr.text(v === null || v === undefined ? '' : JSON.stringify(v));
        break;
    }
  }
}

export function readWorld(layout: WorldLayout, rd: ByteReader, w: World): void {
  for (const l of layout.leaves) {
    const o = resolve(w, l.parent);
    switch (l.kind) {
      case Kind.F32:
        o[l.key] = rd.f32();
        break;
      case Kind.F64:
        o[l.key] = rd.f64();
        break;
      case Kind.I32:
        o[l.key] = rd.i32();
        break;
      case Kind.U32:
        o[l.key] = rd.u32();
        break;
      case Kind.BOOL:
        o[l.key] = rd.u8v() === 1;
        break;
      case Kind.STR:
        o[l.key] = rd.str();
        break;
      case Kind.JSON: {
        const t = rd.text();
        o[l.key] = t ? JSON.parse(t) : null;
        break;
      }
    }
  }
}

/** Copy every replicated field of `src` into `dst` (same layout), keeping object identity. */
export function copyWorld(layout: WorldLayout, dst: World, src: World): void {
  for (const l of layout.leaves) {
    const v = resolve(src, l.parent)[l.key];
    resolve(dst, l.parent)[l.key] = l.kind === Kind.JSON && v !== null && typeof v === 'object' ? structuredClone(v) : v;
  }
}

// ---------------------------------------------------------------------------------------
// Snapshot message
//   u8 protocol | u16 matchId | u8 players
//   per player: u32 ack | u8 queue | i8 moveX | i8 moveZ | u16 buttons | f32 x6 aim
//   world leaves
//   text: JSON [[tick, event], ...] authoritative match events since the last snapshot

export interface SnapshotMeta {
  matchId: number;
  /** Last input sequence the server applied for each player (0 for bots). */
  acks: number[];
  /** Inputs waiting in the server's queue for each player (clock-sync feedback). */
  queues: number[];
  /** Input each player used on the snapshot's last tick (remote prediction). */
  inputs: PlayerInput[];
  events: [number, SimEvent][];
}

export function writeSnapshot(layout: WorldLayout, w: World, meta: SnapshotMeta, protocol: number, wr: ByteWriter): Uint8Array {
  wr.reset();
  wr.u8v(protocol);
  wr.u16(meta.matchId & 0xffff);
  wr.u8v(layout.players);
  for (let i = 0; i < layout.players; i++) {
    const inp = meta.inputs[i]!;
    wr.u32(meta.acks[i] ?? 0);
    wr.u8v(Math.min(255, meta.queues[i] ?? 0));
    wr.i8(Math.round(Math.max(-1, Math.min(1, inp.moveX)) * 127));
    wr.i8(Math.round(Math.max(-1, Math.min(1, inp.moveZ)) * 127));
    wr.u16(inp.buttons & 0xffff);
    wr.f32(inp.aimOX);
    wr.f32(inp.aimOY);
    wr.f32(inp.aimOZ);
    wr.f32(inp.aimDX);
    wr.f32(inp.aimDY);
    wr.f32(inp.aimDZ);
  }
  writeWorld(layout, w, wr);
  wr.text(meta.events.length ? JSON.stringify(meta.events) : '');
  return wr.bytes();
}

/** Reads the header only: [protocol, matchId]. */
export function peekSnapshot(bytes: Uint8Array): { protocol: number; matchId: number } {
  const rd = new ByteReader(bytes);
  return { protocol: rd.u8v(), matchId: rd.u16() };
}

/** Decodes into `w` and `meta` (whose arrays are reused). Throws on a malformed message. */
export function readSnapshot(layout: WorldLayout, bytes: Uint8Array, w: World, meta: SnapshotMeta): void {
  const rd = new ByteReader(bytes);
  rd.u8v();
  meta.matchId = rd.u16();
  const n = rd.u8v();
  if (n !== layout.players) throw new Error(`snapshot has ${n} players, expected ${layout.players}`);
  for (let i = 0; i < n; i++) {
    meta.acks[i] = rd.u32();
    meta.queues[i] = rd.u8v();
    const inp = (meta.inputs[i] ??= { moveX: 0, moveZ: 0, aimOX: 0, aimOY: 0, aimOZ: 0, aimDX: 0, aimDY: 0, aimDZ: 1, buttons: 0 });
    inp.moveX = rd.i8() / 127;
    inp.moveZ = rd.i8() / 127;
    inp.buttons = rd.u16();
    inp.aimOX = rd.f32();
    inp.aimOY = rd.f32();
    inp.aimOZ = rd.f32();
    inp.aimDX = rd.f32();
    inp.aimDY = rd.f32();
    inp.aimDZ = rd.f32();
  }
  readWorld(layout, rd, w);
  const t = rd.text();
  meta.events = t ? (JSON.parse(t) as [number, SimEvent][]) : [];
}

export function emptyMeta(): SnapshotMeta {
  return { matchId: 0, acks: [], queues: [], inputs: [], events: [] };
}
