// Multiplayer wire protocol shared by the browser client, the Node server and the tests.
// Engine-agnostic: no DOM, no three.js, no Colyseus imports (tsconfig.sim.json enforces it).
//
// Transport: Colyseus rooms carry custom messages only (no Schema state). The server runs
// the same deterministic sim as single player at 60 Hz and broadcasts binary snapshots;
// clients send one binary input per tick and predict the whole world locally (see
// predictor.ts).

import { BTN, type Difficulty, type MatchConfig, type PlayerInput, type RosterEntry, type TeamId } from '../sim';

/** Bump whenever the message formats or the simulation's state layout change. */
export const PROTOCOL_VERSION = 5;
export const ROOM_NAME = 'soccer';
/** Server ticks per snapshot (60 Hz sim -> 30 Hz snapshots). */
export const SNAPSHOT_EVERY = 2;

export const MSG = {
  /** client -> server, bytes: one PlayerInput per predicted tick. */
  input: 'i',
  /** server -> client, bytes: world snapshot + acks + last inputs + match events. */
  snapshot: 's',
  /** server -> client: sent once on join. */
  welcome: 'welcome',
  /** server -> client: room / lobby state, broadcast on every change. */
  lobby: 'lobby',
  /** server -> client: a match started (or you joined / reconnected into one). */
  match: 'match',
  /** server -> client: short text shown as a toast. */
  notice: 'notice',
  /** client -> server: { team } switch team (lobby only). */
  team: 'team',
  /** client -> server: host starts the match. */
  start: 'start',
  /** client -> server: host changes { duration, difficulty } (lobby only). */
  settings: 'settings',
  /** server -> client: RankResult after a ranked match (see ranks.ts). */
  rankResult: 'rank',
  /** client -> server: admin panel { fly, goal }; honoured only for admin accounts. */
  cheat: 'cheat',
} as const;

export const TEAM_SIZES = [1, 2, 3, 4, 5] as const;
export const QUICK_TEAM_SIZES = [1, 2, 3] as const;
export const DURATIONS = [120, 180, 300] as const;
export const DIFFICULTIES: readonly Difficulty[] = ['rookie', 'pro', 'elite'];
export const MAX_NAME = 16;
/** Quick-match rooms start on their own this long after the first player arrives. */
export const AUTO_START_SECONDS = 15;
/** ...or this soon once every seat is taken by a person. */
export const FULL_START_SECONDS = 3;
/** Results stay up this long before the room returns to its lobby. */
export const RESULTS_SECONDS = 10;
/** Seconds a dropped player may take to reconnect before their seat is released. */
export const RECONNECT_SECONDS = 30;

export interface RoomSettings {
  teamSize: number;
  duration: number;
  difficulty: Difficulty;
  /** Private rooms are only reachable by code; quick match never puts strangers in them. */
  private: boolean;
}

export interface JoinOptions extends Partial<RoomSettings> {
  name?: string;
  protocol?: number;
  /** Simulation layout signature (catches a stale cached client talking to a newer server). */
  layout?: string;
  team?: number;
  /** Sign-in token from the account API: required in ranked, and identifies admins anywhere. */
  token?: string;
}

export type RoomPhase = 'lobby' | 'match' | 'results';

export interface LobbySlot {
  team: TeamId;
  name: string;
  /** A person holds this seat (connected or within the reconnect window). */
  human: boolean;
  connected: boolean;
  sessionId: string | null;
  /** Ranked rooms: the player's rank label ("Gold II", "Placement 2/5"). */
  rank?: string;
}

export interface LobbyState {
  phase: RoomPhase;
  code: string;
  private: boolean;
  teamSize: number;
  duration: number;
  difficulty: Difficulty;
  host: string | null;
  /** Seconds until an automatic start (quick match) or until results end; -1 when none. */
  countdown: number;
  slots: LobbySlot[];
  /** A ranked room: no bots fill seats, teams are balanced by rating, results count. */
  ranked?: boolean;
}

export interface Welcome {
  protocol: number;
  sessionId: string;
  code: string;
}

export interface MatchStart {
  matchId: number;
  config: MatchConfig;
  roster: RosterEntry[];
  /** Your player id in this match (-1 if you are only watching). */
  you: number;
}

export interface Notice {
  text: string;
}

// ---------------------------------------------------------------------------------------
// Validation

const pick = <T>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);

export function sanitizeSettings(o: unknown, defaults: RoomSettings = { teamSize: 3, duration: 180, difficulty: 'pro', private: false }): RoomSettings {
  const r = (o && typeof o === 'object' ? o : {}) as Record<string, unknown>;
  return {
    teamSize: pick(r.teamSize, TEAM_SIZES as readonly number[], defaults.teamSize),
    duration: pick(r.duration, DURATIONS as readonly number[], defaults.duration),
    difficulty: pick(r.difficulty, DIFFICULTIES, defaults.difficulty),
    private: r.private === true,
  };
}

/** Printable, trimmed, at most MAX_NAME characters; never empty. */
export function sanitizeName(v: unknown, fallback = 'Player'): string {
  if (typeof v !== 'string') return fallback;
  // Drop control / format characters (incl. bidi overrides), collapse whitespace.
  const clean = v
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(clean).slice(0, MAX_NAME).join('') || fallback;
}

// Room codes: no 0/O/1/I so they survive being read out loud.
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 5;

export function makeRoomCode(rand: () => number = Math.random, len = ROOM_CODE_LENGTH): string {
  let s = '';
  for (let i = 0; i < len; i++) s += ROOM_CODE_ALPHABET[Math.floor(rand() * ROOM_CODE_ALPHABET.length) % ROOM_CODE_ALPHABET.length];
  return s;
}

/** Uppercase, strip spaces/dashes; returns '' when it cannot be a room code. */
export function normalizeRoomCode(v: string): string {
  const s = v.toUpperCase().replace(/[\s-]/g, '');
  if (s.length !== ROOM_CODE_LENGTH) return '';
  for (const ch of s) if (!ROOM_CODE_ALPHABET.includes(ch)) return '';
  return s;
}

// ---------------------------------------------------------------------------------------
// Input codec: 32 bytes per tick.
//   u32 seq | i8 moveX | i8 moveZ | u16 buttons | f32 aimO xyz | f32 aimD xyz
// The client predicts with exactly the values the server will decode (quantizeInput), so
// replaying its own inputs reproduces the server's result bit for bit.

export const INPUT_BYTES = 32;
const BUTTON_MASK = Object.values(BTN).reduce((a, b) => a | b, 0);

export function quantizeInput(inp: PlayerInput): void {
  inp.moveX = quantAxis(inp.moveX);
  inp.moveZ = quantAxis(inp.moveZ);
  inp.buttons &= BUTTON_MASK;
  inp.aimOX = Math.fround(inp.aimOX);
  inp.aimOY = Math.fround(inp.aimOY);
  inp.aimOZ = Math.fround(inp.aimOZ);
  inp.aimDX = Math.fround(inp.aimDX);
  inp.aimDY = Math.fround(inp.aimDY);
  inp.aimDZ = Math.fround(inp.aimDZ);
}

function quantAxis(v: number): number {
  const c = Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
  return Math.round(c * 127) / 127;
}

export function encodeInput(seq: number, inp: PlayerInput, out: Uint8Array = new Uint8Array(INPUT_BYTES)): Uint8Array {
  const dv = new DataView(out.buffer, out.byteOffset, INPUT_BYTES);
  dv.setUint32(0, seq >>> 0, true);
  dv.setInt8(4, Math.round(Math.max(-1, Math.min(1, inp.moveX || 0)) * 127));
  dv.setInt8(5, Math.round(Math.max(-1, Math.min(1, inp.moveZ || 0)) * 127));
  dv.setUint16(6, inp.buttons & BUTTON_MASK, true);
  dv.setFloat32(8, inp.aimOX, true);
  dv.setFloat32(12, inp.aimOY, true);
  dv.setFloat32(16, inp.aimOZ, true);
  dv.setFloat32(20, inp.aimDX, true);
  dv.setFloat32(24, inp.aimDY, true);
  dv.setFloat32(28, inp.aimDZ, true);
  return out;
}

/** Decodes into `out`; returns the sequence number, or -1 for a malformed message. */
export function decodeInput(bytes: Uint8Array, out: PlayerInput): number {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== INPUT_BYTES) return -1;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, INPUT_BYTES);
  out.moveX = dv.getInt8(4) / 127;
  out.moveZ = dv.getInt8(5) / 127;
  out.buttons = dv.getUint16(6, true) & BUTTON_MASK;
  out.aimOX = dv.getFloat32(8, true);
  out.aimOY = dv.getFloat32(12, true);
  out.aimOZ = dv.getFloat32(16, true);
  out.aimDX = dv.getFloat32(20, true);
  out.aimDY = dv.getFloat32(24, true);
  out.aimDZ = dv.getFloat32(28, true);
  return dv.getUint32(0, true);
}

/**
 * Server-side guard for decoded input. Legitimate inputs pass through bit-identical (the
 * client predicted with them); only out-of-range values from a modified client are fixed:
 * non-finite numbers, an over-long move vector, a non-unit aim direction, or an aim
 * origin far outside the stadium (the camera never leaves it).
 */
export function sanitizeInput(inp: PlayerInput, halfW: number, halfL: number): void {
  const fin = (v: number, d: number): number => (Number.isFinite(v) ? v : d);
  inp.moveX = fin(inp.moveX, 0);
  inp.moveZ = fin(inp.moveZ, 0);
  const m = Math.hypot(inp.moveX, inp.moveZ);
  if (m > 1.05) {
    inp.moveX /= m;
    inp.moveZ /= m;
  }
  const lim = (v: number, a: number): number => Math.max(-a, Math.min(a, v));
  inp.aimOX = lim(fin(inp.aimOX, 0), halfW + 20);
  inp.aimOY = Math.max(-2, Math.min(50, fin(inp.aimOY, 1.7)));
  inp.aimOZ = lim(fin(inp.aimOZ, 0), halfL + 20);
  inp.aimDX = fin(inp.aimDX, 0);
  inp.aimDY = fin(inp.aimDY, 0);
  inp.aimDZ = fin(inp.aimDZ, 1);
  const d = Math.hypot(inp.aimDX, inp.aimDY, inp.aimDZ);
  if (d < 1e-6) {
    inp.aimDX = 0;
    inp.aimDY = 0;
    inp.aimDZ = 1;
  } else if (Math.abs(d - 1) > 0.02) {
    inp.aimDX /= d;
    inp.aimDY /= d;
    inp.aimDZ /= d;
  }
}
