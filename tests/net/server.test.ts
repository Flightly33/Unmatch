// End-to-end over real sockets: the multiplayer server in-process, Colyseus SDK clients
// in Node. Covers quick match, private codes, outdated clients, inputs moving a player,
// leaving (bot takes over) and dropping + reconnecting.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, type Room } from '@colyseus/sdk';
import { startServer, type RunningServer } from '../../server/index';
import { encodeInput, MSG, PROTOCOL_VERSION, quantizeInput, ROOM_NAME, type LobbyState, type MatchStart, type Welcome } from '../../src/net/protocol';
import { layoutSignature } from '../../src/net/snapshot';
import { Predictor } from '../../src/net/predictor';
import { makeInput, type PlayerInput } from '../../src/sim';

let srv: RunningServer;
let url = '';

beforeAll(async () => {
  srv = await startServer({ port: 0, host: '127.0.0.1', staticDir: null });
  url = `http://127.0.0.1:${srv.port}`;
});

afterAll(async () => {
  await srv?.close();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(fn: () => T | undefined | null | false, ms = 8000, what = 'condition'): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

/** A connected test player: records lobby / match messages and predicts from snapshots. */
class Player {
  room!: Room;
  welcome: Welcome | null = null;
  lobby: LobbyState | null = null;
  match: MatchStart | null = null;
  pred: Predictor | null = null;
  notices: string[] = [];
  snapshots = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  readonly input: PlayerInput = makeInput();

  constructor(readonly name: string) {}

  attach(room: Room): this {
    this.room = room;
    room.onMessage(MSG.welcome, (m: Welcome) => (this.welcome = m));
    room.onMessage(MSG.lobby, (m: LobbyState) => (this.lobby = m));
    room.onMessage(MSG.notice, (m: { text: string }) => this.notices.push(m.text));
    room.onMessage(MSG.match, (m: MatchStart) => {
      this.match = m;
      this.pred = new Predictor(m);
    });
    room.onMessage(MSG.snapshot, (b: Uint8Array) => {
      this.snapshots++;
      this.pred?.applySnapshot(b);
    });
    return this;
  }

  opts(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { name: this.name, protocol: PROTOCOL_VERSION, layout: layoutSignature(), ...extra };
  }

  /** Send this.input every 1/60 s, predicting locally like the browser does. */
  startInputs(): void {
    const buf = new Uint8Array(32);
    this.timer = setInterval(() => {
      if (!this.pred || this.pred.snapshots === 0) return;
      const inp = { ...this.input };
      quantizeInput(inp);
      const seq = this.pred.step(inp);
      if (seq) this.room.sendBytes(MSG.input, encodeInput(seq, inp, buf));
    }, 1000 / 60);
  }

  stopInputs(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

describe('multiplayer server', () => {
  it('quick match fills a 1v1 room, starts it and replicates movement', async () => {
    const a = new Player('Ann');
    const b = new Player('Ben');
    const ca = new Client(url);
    const cb = new Client(url);
    a.attach(await ca.joinOrCreate(ROOM_NAME, a.opts({ teamSize: 1 })));
    b.attach(await cb.joinOrCreate(ROOM_NAME, b.opts({ teamSize: 1 })));
    try {
      expect(b.room.roomId).toBe(a.room.roomId);
      expect(a.room.roomId).toMatch(/^[A-Z2-9]{5}$/);
      await waitFor(() => a.welcome && b.welcome, 4000, 'welcome');
      // Full room -> automatic start within FULL_START_SECONDS.
      await waitFor(() => a.match && b.match, 8000, 'match start');
      expect(new Set([a.match!.you, b.match!.you])).toEqual(new Set([0, 1]));
      expect(a.match!.roster.every((r) => !r.isBot)).toBe(true);
      await waitFor(() => a.snapshots > 5 && b.snapshots > 5, 4000, 'snapshots');

      // Wait out the kickoff countdown, then hold "move +x" on Ben.
      await waitFor(() => b.pred && b.pred.auth.match.phase === 'playing', 8000, 'kickoff');
      const me = b.match!.you;
      const x0 = b.pred!.auth.players[me]!.pos.x;
      b.input.moveX = 1;
      b.startInputs();
      await sleep(1200);
      // Server-side position (as seen by the OTHER client) moved a long way in +x.
      const seenByAnn = a.pred!.auth.players[me]!.pos.x;
      expect(seenByAnn - x0).toBeGreaterThan(4);
      // Ben's own prediction agrees with the server within a few centimetres once settled.
      b.input.moveX = 0;
      await sleep(600);
      b.stopInputs();
      await sleep(300);
      const authX = b.pred!.auth.players[me]!.pos.x;
      expect(Math.abs(b.pred!.pred.players[me]!.pos.x - authX)).toBeLessThan(0.05);
      expect(b.pred!.ack).toBeGreaterThan(30);
    } finally {
      a.stopInputs();
      b.stopInputs();
      await a.room.leave();
      await b.room.leave();
    }
  });

  it('private rooms: join by code only, outdated clients refused, host starts, leaver becomes a bot', async () => {
    const host = new Player('Host');
    const friend = new Player('Friend');
    const ch = new Client(url);
    host.attach(await ch.create(ROOM_NAME, host.opts({ teamSize: 2, private: true })));
    try {
      const code = host.room.roomId;
      await waitFor(() => host.lobby, 4000, 'lobby');
      expect(host.lobby!.private).toBe(true);
      expect(host.lobby!.host).toBe(host.room.sessionId);
      expect(host.lobby!.countdown).toBe(-1); // private rooms never auto start

      // Quick match for the same team size must not land in the private room.
      const stranger = new Player('Stranger');
      const cs = new Client(url);
      stranger.attach(await cs.joinOrCreate(ROOM_NAME, stranger.opts({ teamSize: 2 })));
      expect(stranger.room.roomId).not.toBe(code);
      await stranger.room.leave();

      // An outdated client is refused with a readable message.
      await expect(new Client(url).joinById(code, { name: 'Old', protocol: 0, layout: 'x' })).rejects.toThrow(/out of date/i);

      const cf = new Client(url);
      friend.attach(await cf.joinById(code, friend.opts({ team: 1 })));
      await waitFor(() => host.lobby && host.lobby.slots.filter((s) => s.human).length === 2, 4000, 'friend in lobby');
      const fs = host.lobby!.slots.find((s) => s.sessionId === friend.room.sessionId)!;
      expect(fs.team).toBe(1);

      // Only the host can start.
      friend.room.send(MSG.start, {});
      await sleep(300);
      expect(friend.match).toBeNull();
      host.room.send(MSG.start, {});
      await waitFor(() => host.match && friend.match, 4000, 'match');
      expect(host.match!.roster.filter((r) => !r.isBot).length).toBe(2);
      await waitFor(() => host.snapshots > 3, 4000, 'snapshots');

      const fid = friend.match!.you;
      await friend.room.leave();
      await waitFor(() => host.pred && host.pred.auth.players[fid]!.isBot, 4000, 'bot takeover');
      expect(host.pred!.auth.players[fid]!.name).not.toBe('Friend');
      expect(host.notices.some((n) => n.includes('Friend left'))).toBe(true);
    } finally {
      await host.room.leave();
    }
  });

  it('a dropped player is covered by a bot and gets their seat back on reconnect', async () => {
    const p = new Player('Dana');
    const watcher = new Player('Eli');
    const c1 = new Client(url);
    p.attach(await c1.create(ROOM_NAME, p.opts({ teamSize: 1, private: true })));
    const c2 = new Client(url);
    watcher.attach(await c2.joinById(p.room.roomId, watcher.opts()));
    try {
      await waitFor(() => p.lobby && p.lobby.slots.filter((s) => s.human).length === 2, 4000, 'both in lobby');
      p.room.send(MSG.start, {});
      await waitFor(() => p.match && watcher.match && watcher.snapshots > 2, 6000, 'match');
      const id = p.match!.you;
      let reconnected = false;
      // The SDK only auto-reconnects rooms that were up for 5 s (avoids loops on instant failures).
      p.room.reconnection.minUptime = 0;
      p.room.onReconnect(() => (reconnected = true));
      // Close the socket without consent: the server keeps the seat for RECONNECT_SECONDS.
      // (4000 would mean a consented leave; 4010 = "may try to reconnect".)
      p.room.connection.close(4010, 'test drop');
      await waitFor(() => watcher.pred!.auth.players[id]!.isBot, 6000, 'bot covers the dropped seat');
      expect(watcher.pred!.auth.players[id]!.name).toBe('Dana');
      await waitFor(() => reconnected, 15000, 'automatic reconnection');
      await waitFor(() => !watcher.pred!.auth.players[id]!.isBot, 6000, 'seat returned');
    } finally {
      await p.room.leave().catch(() => undefined);
      await watcher.room.leave().catch(() => undefined);
    }
  });
});
