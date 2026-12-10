import { describe, expect, it } from 'vitest';
import { createWorld, makeInput, stepWorld, BTN, type PlayerInput, type RosterEntry, type World } from '../../src/sim';
import { AIController } from '../../src/sim/ai/controller';
import {
  decodeInput,
  encodeInput,
  normalizeRoomCode,
  quantizeInput,
  sanitizeInput,
  sanitizeName,
  sanitizeSettings,
  PROTOCOL_VERSION,
} from '../../src/net/protocol';
import { ByteWriter, copyWorld, emptyMeta, layoutSignature, readSnapshot, WorldLayout, writeSnapshot } from '../../src/net/snapshot';
import { Predictor } from '../../src/net/predictor';

function roster(n: number): RosterEntry[] {
  const r: RosterEntry[] = [];
  for (const team of [0, 1] as const) for (let i = 0; i < n; i++) r.push({ team, name: `P${team}${i}`, number: i + 2, isBot: true });
  return r;
}

function playedWorld(ticks: number, seed = 11): World {
  const w = createWorld({ mode: 'match', teamSize: 3, duration: 300, difficulty: 'elite', seed, goldenGoal: true }, roster(3));
  const ai = new AIController('elite', seed);
  const inputs = w.players.map(() => makeInput());
  for (let i = 0; i < ticks; i++) {
    ai.update(w, inputs);
    stepWorld(w, inputs);
  }
  return w;
}

function leaves(o: unknown, path = '', out: [string, unknown][] = []): [string, unknown][] {
  if (o === null || typeof o !== 'object') {
    out.push([path, o]);
    return out;
  }
  for (const [k, v] of Object.entries(o)) {
    if (!path && (k === 'config' || k === 'arena' || k === 'events')) continue;
    if (k === 'lastGoal') out.push([`${path}.${k}`, JSON.stringify(v)]);
    else leaves(v, path ? `${path}.${k}` : k, out);
  }
  return out;
}

describe('input codec', () => {
  it('round-trips a quantized input exactly and keeps legitimate inputs bit-identical', () => {
    const inp: PlayerInput = { moveX: 0.7071, moveZ: -0.7071, aimOX: 3.3, aimOY: 2.1, aimOZ: -14.2, aimDX: 0.6, aimDY: -0.1, aimDZ: 0.79, buttons: BTN.SHOOT | BTN.SPRINT };
    const d = Math.hypot(inp.aimDX, inp.aimDY, inp.aimDZ);
    inp.aimDX /= d;
    inp.aimDY /= d;
    inp.aimDZ /= d;
    quantizeInput(inp);
    const out = makeInput();
    expect(decodeInput(encodeInput(42, inp), out)).toBe(42);
    expect(out).toEqual(inp);
    const before = { ...out };
    sanitizeInput(out, 20, 30);
    expect(out).toEqual(before);
  });

  it('rejects malformed messages and repairs hostile values', () => {
    expect(decodeInput(new Uint8Array(5), makeInput())).toBe(-1);
    const bad: PlayerInput = { moveX: 50, moveZ: NaN, aimOX: 1e9, aimOY: -1e9, aimOZ: Infinity, aimDX: 0, aimDY: 0, aimDZ: 0, buttons: 0 };
    sanitizeInput(bad, 20, 30);
    expect(Math.hypot(bad.moveX, bad.moveZ)).toBeLessThanOrEqual(1.0000001);
    expect(Math.abs(bad.aimOX)).toBeLessThanOrEqual(40);
    expect(bad.aimOY).toBeGreaterThanOrEqual(-2);
    expect(Number.isFinite(bad.aimOZ)).toBe(true);
    expect(Math.hypot(bad.aimDX, bad.aimDY, bad.aimDZ)).toBeCloseTo(1, 6);
  });

  it('sanitizes names, settings and room codes', () => {
    expect(sanitizeName('  Ann‮\u0000 Lee   the  Third Of Many ')).toBe('Ann Lee the Thir');
    expect(sanitizeName('   ')).toBe('Player');
    expect(sanitizeName(42)).toBe('Player');
    expect(sanitizeSettings({ teamSize: 9, duration: 1, difficulty: 'god', private: 'yes' })).toEqual({ teamSize: 3, duration: 180, difficulty: 'pro', private: false });
    expect(normalizeRoomCode(' ab-c2d ')).toBe('ABC2D');
    expect(normalizeRoomCode('ABCD0')).toBe(''); // 0 is not in the alphabet
    expect(normalizeRoomCode('ABC')).toBe('');
  });
});

describe('snapshots', () => {
  it('round-trip every replicated field (f32 where allowed, exact elsewhere)', () => {
    // Play until someone scores so the nullable lastGoal object is exercised too.
    let w = playedWorld(600);
    for (let seed = 12; !w.match.lastGoal && seed < 40; seed++) w = playedWorld(3600, seed);
    expect(w.match.lastGoal).not.toBeNull();
    const layout = new WorldLayout(w);
    const meta = emptyMeta();
    meta.matchId = 7;
    meta.acks = w.players.map((_, i) => 1000 + i);
    meta.queues = w.players.map((_, i) => i);
    meta.inputs = w.players.map(() => ({ ...makeInput(), moveX: 1, buttons: BTN.PASS }));
    meta.events = [[w.tick, { type: 'whistle', kind: 'goal' }]];
    const bytes = writeSnapshot(layout, w, meta, PROTOCOL_VERSION, new ByteWriter(64));
    expect(bytes.byteLength).toBeLessThan(2400);

    const dst = createWorld(w.config, roster(3));
    const got = emptyMeta();
    readSnapshot(layout, bytes, dst, got);
    expect(got.matchId).toBe(7);
    expect(got.acks).toEqual(meta.acks);
    expect(got.queues).toEqual(meta.queues);
    expect(got.inputs[2]!.moveX).toBe(1);
    expect(got.inputs[2]!.buttons).toBe(BTN.PASS);
    expect(got.events).toEqual(meta.events);

    const a = new Map(leaves(w));
    const b = new Map(leaves(dst));
    expect(b.size).toBe(a.size);
    for (const [k, v] of a) {
      const u = b.get(k);
      if (typeof v === 'number') expect(u, k).toBeCloseTo(v, Math.abs(v) > 100 ? 2 : 4);
      else expect(u, k).toEqual(v);
    }
    // Exact where it matters.
    expect(dst.tick).toBe(w.tick);
    expect(dst.time).toBe(w.time);
    expect(dst.rng.s).toBe(w.rng.s);
    expect(dst.match.clock).toBe(w.match.clock);
  });

  it('copyWorld keeps object identity and the layout signature is independent of team size', () => {
    const w = playedWorld(200);
    const dst = createWorld(w.config, roster(3));
    const p0 = dst.players[0]!;
    const pos = p0.pos;
    copyWorld(new WorldLayout(w), dst, w);
    expect(dst.players[0]).toBe(p0);
    expect(dst.players[0]!.pos).toBe(pos);
    expect(pos.x).toBe(w.players[0]!.pos.x);
    const sig1 = new WorldLayout(createWorld({ ...w.config, teamSize: 1 }, roster(1))).signature;
    expect(sig1).toBe(new WorldLayout(w).signature);
    expect(layoutSignature()).toBe(sig1);
  });
});

interface Rig {
  server: World;
  client: Predictor;
  srvPos: Map<number, { x: number; z: number }>;
  cliPos: Map<number, { x: number; z: number }>;
  lastApplied: number;
}

/**
 * A server and one predicting client in the same process with `lag` ticks of one-way
 * latency each way. The client steers player 0 in a slalom (and kicks); the server applies
 * one queued input per tick and snapshots every 2 ticks. Positions are recorded per input
 * sequence on both sides: the client's FIRST prediction for an input vs the server's result.
 */
function runRig(lag: number, withAi: boolean, ticks = 900, stopAt = 700): Rig {
  const cfg = { mode: 'match' as const, teamSize: 2, duration: 300, difficulty: 'pro' as const, seed: 99, goldenGoal: true };
  const ros = roster(2);
  ros[0]!.isBot = false;
  const server = createWorld(cfg, ros);
  const ai = new AIController('pro', 5);
  const layout = new WorldLayout(server);
  const sInputs = server.players.map(() => makeInput());
  const client = new Predictor({ matchId: 1, config: cfg, roster: ros, you: 0 });
  const toServer: { at: number; bytes: Uint8Array }[] = [];
  const toClient: { at: number; bytes: Uint8Array }[] = [];
  const queue: { seq: number; inp: PlayerInput }[] = [];
  const rig: Rig = { server, client, srvPos: new Map(), cliPos: new Map(), lastApplied: 0 };
  const wr = new ByteWriter();
  const scratch = makeInput();
  for (let t = 0; t < ticks; t++) {
    while (toClient.length && toClient[0]!.at <= t) client.applySnapshot(toClient.shift()!.bytes);
    if (client.snapshots > 0) {
      if (t < stopAt) {
        const inp = makeInput();
        inp.moveX = Math.sin(t / 40);
        inp.moveZ = Math.cos(t / 55);
        inp.buttons = t % 90 < 20 ? BTN.SHOOT : t % 120 < 3 ? BTN.PASS : 0;
        quantizeInput(inp);
        const seq = client.step(inp);
        rig.cliPos.set(seq, { x: client.pred.players[0]!.pos.x, z: client.pred.players[0]!.pos.z });
        toServer.push({ at: t + lag, bytes: encodeInput(seq, inp) });
      } else client.step(null);
    }
    while (toServer.length && toServer[0]!.at <= t) {
      const seq = decodeInput(toServer.shift()!.bytes, scratch);
      queue.push({ seq, inp: { ...scratch } });
    }
    const next = queue.shift();
    if (next) {
      Object.assign(sInputs[0]!, next.inp);
      rig.lastApplied = next.seq;
    } else {
      sInputs[0]!.buttons = 0;
      sInputs[0]!.moveX = 0;
      sInputs[0]!.moveZ = 0;
    }
    if (withAi) ai.update(server, sInputs);
    stepWorld(server, sInputs);
    if (next) rig.srvPos.set(next.seq, { x: server.players[0]!.pos.x, z: server.players[0]!.pos.z });
    if (t % 2 === 0) {
      const meta = { matchId: 1, acks: server.players.map((_, i) => (i === 0 ? rig.lastApplied : 0)), queues: server.players.map(() => queue.length), inputs: sInputs, events: [] };
      toClient.push({ at: t + lag, bytes: writeSnapshot(layout, server, meta, PROTOCOL_VERSION, wr) });
    }
  }
  return rig;
}

describe('prediction', () => {
  it('predicts the local player to within a centimetre when every other input is known', () => {
    // Other players idle (no AI): nothing is unknown to the client, so its first guess for
    // every input must match what the server later computes.
    const r = runRig(6, false);
    let maxErr = 0;
    let compared = 0;
    for (const [seq, c] of r.cliPos) {
      const s = r.srvPos.get(seq);
      if (!s || seq < 60) continue;
      compared++;
      maxErr = Math.max(maxErr, Math.hypot(c.x - s.x, c.z - s.z));
    }
    expect(compared).toBeGreaterThan(500);
    // Not bit-exact by design: snapshots carry float32 positions/velocities, so the replay
    // starts a few micrometres off and contacts can grow that slightly. A centimetre is
    // far below anything visible.
    expect(maxErr).toBeLessThan(0.01);
    // The player really moved (the slalom is not a no-op).
    const xs = [...r.srvPos.values()].map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(5);
  });

  it('converges to the server with live AI opponents and de-duplicates replayed events', () => {
    const r = runRig(8, true);
    expect(r.client.snapshots).toBeGreaterThan(300);
    expect(r.client.ack).toBe(r.lastApplied);
    expect(r.client.pendingInputs).toBe(0);
    // After inputs stop and the pipe drains, the local player sits exactly where the server says.
    const c = r.client.pred.players[0]!.pos;
    const a = r.client.auth.players[0]!.pos;
    expect(Math.hypot(c.x - a.x, c.z - a.z)).toBeLessThan(0.05);
    // Most first guesses are good even with unpredictable bots around.
    let good = 0;
    let total = 0;
    for (const [seq, p] of r.cliPos) {
      const s = r.srvPos.get(seq);
      if (!s || seq < 60) continue;
      total++;
      if (Math.hypot(p.x - s.x, p.z - s.z) < 0.25) good++;
    }
    expect(good / total).toBeGreaterThan(0.8);
    // Replays re-simulate the same ticks many times; each kick must surface once.
    const evs: import('../../src/sim').SimEvent[] = [];
    r.client.drainEvents(evs);
    const kicks = evs.filter((e) => e.type === 'kick' && e.player === 0).length;
    const bounces = evs.filter((e) => e.type === 'bounce').length;
    expect(kicks).toBeLessThan(25);
    expect(bounces).toBeLessThan(200);
  });
});
