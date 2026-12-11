// Ranked play over real sockets and HTTP: accounts, the ranked queue, results recorded by
// the server (never by clients) and the leaver penalty. Uses the in-memory store, or Postgres
// when TEST_DATABASE_URL is set (a local throwaway database).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, type Room } from '@colyseus/sdk';
import { matchMaker } from '@colyseus/core';
import { startServer, type RunningServer } from '../../server/index';
import { MemoryStore, PgStore, withoutSslParams } from '../../server/ranked/store';
import { hashPassword, verifyPassword } from '../../server/ranked/accounts';
import type { SoccerRoom } from '../../server/room';
import { MSG, PROTOCOL_VERSION, type LobbyState, type MatchStart } from '../../src/net/protocol';
import { layoutSignature } from '../../src/net/snapshot';
import { LEAVE_PENALTY, RANKED_ROOM, START_RATING, balanceTeams, rankFor, ratingChange, type RankProfile, type RankResult } from '../../src/net/ranks';

let srv: RunningServer;
let base = '';
const DB = process.env.TEST_DATABASE_URL;
/** Unique names per run so a reused test database never collides. */
const tag = Date.now().toString(36).slice(-5);
const nm = (s: string): string => `${s}${tag}`.slice(0, 16);

beforeAll(async () => {
  srv = await startServer({ port: 0, host: '127.0.0.1', staticDir: null, store: DB ? new PgStore(DB, 'off') : new MemoryStore(), trustProxy: 0, registerPerHour: 1000 });
  base = `http://127.0.0.1:${srv.port}`;
});

afterAll(async () => {
  await srv?.close();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(fn: () => T | undefined | null | false, ms = 10000, what = 'condition'): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

async function api(path: string, body?: unknown, token?: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function register(username: string): Promise<string> {
  const r = await api('/api/register', { username, password: 'correct horse' });
  expect(r.status).toBe(200);
  return r.json.token as string;
}

class RankedPlayer {
  room!: Room;
  lobby: LobbyState | null = null;
  match: MatchStart | null = null;
  result: RankResult | null = null;

  async join(token: string | undefined, teamSize = 1): Promise<this> {
    const room = await new Client(base).joinOrCreate(RANKED_ROOM, { protocol: PROTOCOL_VERSION, layout: layoutSignature(), teamSize, token });
    this.room = room;
    room.onMessage(MSG.lobby, (m: LobbyState) => (this.lobby = m));
    room.onMessage(MSG.match, (m: MatchStart) => (this.match = m));
    room.onMessage(MSG.rankResult, (m: RankResult) => (this.result = m));
    room.onMessage(MSG.snapshot, () => undefined);
    room.onMessage(MSG.welcome, () => undefined);
    room.onMessage(MSG.notice, () => undefined);
    return this;
  }
}

const liveRoom = (id: string): SoccerRoom => matchMaker.getLocalRoomById(id) as unknown as SoccerRoom;

/** End the server's match now with `team` ahead 1-0. */
function finishMatch(id: string, team: 0 | 1): void {
  const w = liveRoom(id).world!;
  w.match.score = team === 0 ? [1, 0] : [0, 1];
  w.match.phase = 'playing';
  w.match.clock = 0.001;
}

describe('rank rules', () => {
  it('tiers, placements and rating changes behave', () => {
    expect(rankFor(START_RATING, 2).label).toBe('Placement 2/5');
    expect(rankFor(1000, 5).label).toBe('Gold III');
    expect(rankFor(1199, 9).label).toBe('Gold I');
    expect(rankFor(2100, 30).label).toBe('Legend');
    expect(rankFor(100, 30).label).toBe('Bronze III');
    // Beating a stronger team pays more than beating a weaker one.
    expect(ratingChange(1000, 1200, 1, 30)).toBeGreaterThan(ratingChange(1200, 1000, 1, 30));
    expect(ratingChange(1500, 900, 1, 30)).toBeGreaterThanOrEqual(1);
    expect(ratingChange(900, 1500, 0, 30)).toBeLessThanOrEqual(-1);
    // Snake draft keeps team totals close.
    const r = [1500, 1400, 1100, 1000];
    const t = balanceTeams(r);
    const sum = (team: number): number => r.filter((_, i) => t[i] === team).reduce((a, b) => a + b, 0);
    expect(Math.abs(sum(0) - sum(1))).toBeLessThanOrEqual(100);
  });

  it('lets DATABASE_SSL decide over ?sslmode= in a host-provided URL', () => {
    expect(withoutSslParams('postgresql://u:p@db.example.com/app?sslmode=require&channel_binding=require')).toBe(
      'postgresql://u:p@db.example.com/app?channel_binding=require',
    );
    expect(withoutSslParams('not a url')).toBe('not a url');
  });

  it('hashes passwords with a salt and verifies them', async () => {
    const a = await hashPassword('hunter22hunter');
    const b = await hashPassword('hunter22hunter');
    expect(a).not.toBe(b);
    expect(a).not.toContain('hunter22hunter');
    expect(await verifyPassword('hunter22hunter', a)).toBe(true);
    expect(await verifyPassword('wrong-password', a)).toBe(false);
  });
});

describe('ranked accounts API', () => {
  it('registers, refuses duplicates and bad input, signs in and out', async () => {
    const reg = await api('/api/register', { username: nm('Striker_1'), password: 'longenough' });
    expect(reg.status).toBe(200);
    expect((reg.json.profile as RankProfile).rating).toBe(START_RATING);
    expect((await api('/api/register', { username: nm('Striker_1').toLowerCase(), password: 'longenough' })).status).toBe(409);
    expect((await api('/api/register', { username: 'x', password: 'longenough' })).status).toBe(400);
    expect((await api('/api/register', { username: 'bad name!', password: 'longenough' })).status).toBe(400);
    expect((await api('/api/register', { username: 'Shorty', password: 'short' })).status).toBe(400);

    expect((await api('/api/login', { username: nm('Striker_1'), password: 'wrong-one' })).status).toBe(401);
    expect((await api('/api/login', { username: 'nobody_here', password: 'whatever1' })).status).toBe(401);
    const login = await api('/api/login', { username: nm('Striker_1').toUpperCase(), password: 'longenough' });
    expect(login.status).toBe(200);
    const token = login.json.token as string;
    const me = await api('/api/me', undefined, token);
    expect((me.json.profile as RankProfile).username).toBe(nm('Striker_1'));
    expect((await api('/api/me', undefined, 'not-a-real-token-at-all-xyz')).status).toBe(401);
    await api('/api/logout', {}, token);
    expect((await api('/api/me', undefined, token)).status).toBe(401);

    const board = await api('/api/leaderboard');
    expect(Array.isArray(board.json.entries)).toBe(true);
    expect(board.json.persistent).toBe(!!DB);
  });
});

describe('ranked matches', () => {
  it('refuses players who are not signed in', async () => {
    await expect(new RankedPlayer().join(undefined)).rejects.toThrow(/sign in/i);
    await expect(new RankedPlayer().join('made-up-token-made-up-token-123')).rejects.toThrow(/sign in/i);
  });

  it('starts only when full, records the result on the server and reports it', async () => {
    const ta = await register(nm('alpha_one'));
    const tb = await register(nm('bravo_two'));
    const a = await new RankedPlayer().join(ta);
    await waitFor(() => a.lobby, 5000, 'lobby');
    expect(a.lobby!.ranked).toBe(true);
    await sleep(400);
    expect(a.match).toBeNull(); // no bots: waits for a real opponent
    // One account cannot queue twice.
    await expect(new RankedPlayer().join(ta)).rejects.toThrow(/already in a ranked match/i);
    const b = await new RankedPlayer().join(tb);
    expect(b.room.roomId).toBe(a.room.roomId);
    await waitFor(() => a.match && b.match, 12000, 'ranked kickoff');
    expect(a.match!.roster.every((p) => !p.isBot)).toBe(true);

    const aTeam = a.match!.roster[a.match!.you]!.team as 0 | 1;
    finishMatch(a.room.roomId, aTeam);
    await waitFor(() => a.result && b.result, 8000, 'rank results');
    expect(a.result!.outcome).toBe('win');
    expect(b.result!.outcome).toBe('loss');
    expect(a.result!.delta).toBeGreaterThan(0);
    expect(b.result!.delta).toBeLessThan(0);

    const meA = (await api('/api/me', undefined, ta)).json.profile as RankProfile;
    expect(meA.games).toBe(1);
    expect(meA.wins).toBe(1);
    expect(meA.rating).toBe(a.result!.after);
    await a.room.leave();
    await b.room.leave();
  }, 30000);

  it('counts leaving mid-match as a loss with a penalty', async () => {
    const tc = await register(nm('charlie_3'));
    const td = await register(nm('delta_four'));
    const c = await new RankedPlayer().join(tc);
    const d = await new RankedPlayer().join(td);
    await waitFor(() => c.match && d.match, 12000, 'ranked kickoff');
    await c.room.leave();
    let profC = (await api('/api/me', undefined, tc)).json.profile as RankProfile;
    for (let i = 0; i < 60 && profC.games === 0; i++) {
      await sleep(50);
      profC = (await api('/api/me', undefined, tc)).json.profile as RankProfile;
    }
    expect(profC.games).toBe(1);
    expect(profC.losses).toBe(1);
    expect(profC.rating).toBeLessThanOrEqual(START_RATING - LEAVE_PENALTY);
    // The player who stayed finishes against a bot and the match still counts for them.
    const dTeam = d.match!.roster[d.match!.you]!.team as 0 | 1;
    finishMatch(d.room.roomId, dTeam);
    await waitFor(() => d.result, 8000, 'stayer result');
    expect(d.result!.outcome).toBe('win');
    await d.room.leave();
  }, 30000);
});
