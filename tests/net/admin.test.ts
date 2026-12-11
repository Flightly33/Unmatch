// Admin panel online: only accounts listed in adminUsers may switch cheats on, and the room
// is told when they do. Everyone else is refused and plays clean.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, type Room } from '@colyseus/sdk';
import { startServer, type RunningServer } from '../../server/index';
import { MemoryStore } from '../../server/ranked/store';
import { MSG, PROTOCOL_VERSION, ROOM_NAME, type MatchStart } from '../../src/net/protocol';
import { layoutSignature } from '../../src/net/snapshot';
import { Predictor } from '../../src/net/predictor';

let srv: RunningServer;
let base = '';

beforeAll(async () => {
  srv = await startServer({ port: 0, host: '127.0.0.1', staticDir: null, store: new MemoryStore(), trustProxy: 0, registerPerHour: 1000, adminUsers: ['BossAdmin'] });
  base = `http://127.0.0.1:${srv.port}`;
});
afterAll(async () => {
  await srv?.close();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => T | undefined | null | false, ms = 8000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await sleep(20);
  }
}

async function register(username: string): Promise<string> {
  const r = await fetch(`${base}/api/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'correct horse' }) });
  return ((await r.json()) as { token: string }).token;
}

interface Joined {
  room: Room;
  notices: string[];
  match: () => MatchStart | null;
  pred: () => Predictor | null;
}

function track(room: Room): Joined {
  const notices: string[] = [];
  let match: MatchStart | null = null;
  let pred: Predictor | null = null;
  room.onMessage(MSG.notice, (m: { text: string }) => notices.push(m.text));
  room.onMessage(MSG.match, (m: MatchStart) => {
    match = m;
    pred = new Predictor(m);
  });
  room.onMessage(MSG.snapshot, (b: Uint8Array) => pred?.applySnapshot(b));
  for (const t of [MSG.welcome, MSG.lobby]) room.onMessage(t, () => undefined);
  return { room, notices, match: () => match, pred: () => pred };
}

const opts = (extra: Record<string, unknown>) => ({ protocol: PROTOCOL_VERSION, layout: layoutSignature(), teamSize: 1, private: true, ...extra });

describe('admin panel online', () => {
  it('lets an admin account fly and auto-goal, refuses everyone else, and tells the room', async () => {
    const adminTok = await register('BossAdmin');
    const plainTok = await register('Plain_Joe');
    const admin = track(await new Client(base).create(ROOM_NAME, opts({ name: 'Boss', token: adminTok })));
    const other = track(await new Client(base).joinById(admin.room.roomId, opts({ name: 'Joe', token: plainTok })));
    admin.room.send(MSG.start, {});
    await waitFor(() => admin.match() && other.match() && admin.pred()?.snapshots && other.pred()?.snapshots);
    const meA = admin.match()!.you;
    const meO = other.match()!.you;

    other.room.send(MSG.cheat, { fly: true, goal: true });
    await waitFor(() => other.notices.some((n) => /admin accounts/.test(n)));
    await sleep(150);
    const w = other.pred()!.pred;
    expect(w.players[meO]!.cheatFly).toBe(false);
    expect(w.players[meO]!.cheatGoal).toBe(false);

    admin.room.send(MSG.cheat, { fly: true, goal: true });
    await waitFor(() => other.notices.some((n) => /fly on/.test(n)) && other.notices.some((n) => /auto goal on/.test(n)));
    await waitFor(() => other.pred()!.pred.players[meA]!.cheatFly && other.pred()!.pred.players[meA]!.cheatGoal);
    expect(other.pred()!.pred.players[meO]!.cheatFly).toBe(false);

    admin.room.send(MSG.cheat, { fly: false, goal: false });
    await waitFor(() => !other.pred()!.pred.players[meA]!.cheatFly);
    await admin.room.leave();
    await other.room.leave();
  });

  it('an invalid token still joins a normal room (just without admin rights)', async () => {
    const r = track(await new Client(base).create(ROOM_NAME, opts({ name: 'Guest', token: 'not-a-real-token-at-all-xyz' })));
    r.room.send(MSG.cheat, { fly: true });
    await waitFor(() => r.notices.some((n) => /admin accounts/.test(n)));
    await r.room.leave();
  });
});
