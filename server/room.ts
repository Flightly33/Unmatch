// One online room: a lobby (seats per team, host, quick-match auto start) and, while a
// match is on, the authoritative simulation at 60 Hz. Bots hold every seat no person has,
// take over when someone drops (until they reconnect) and when someone leaves.

import { matchMaker, Room, ServerError, type Client } from '@colyseus/core';
import { createWorld, DT, makeInput, stepWorld, type MatchConfig, type PlayerInput, type RosterEntry, type SimEvent, type TeamId, type World } from '../src/sim';
import { AIController } from '../src/sim/ai/controller';
import { BRAND } from '../src/client/branding';
import {
  AUTO_START_SECONDS,
  decodeInput,
  FULL_START_SECONDS,
  makeRoomCode,
  MSG,
  PROTOCOL_VERSION,
  RECONNECT_SECONDS,
  RESULTS_SECONDS,
  sanitizeInput,
  sanitizeName,
  sanitizeSettings,
  SNAPSHOT_EVERY,
  DURATIONS,
  DIFFICULTIES,
  type JoinOptions,
  type LobbyState,
  type MatchStart,
  type RoomPhase,
  type RoomSettings,
} from '../src/net/protocol';
import { AUTHORITATIVE_EVENTS } from '../src/net/predictor';
import { ByteWriter, layoutSignature, writeSnapshot, WorldLayout } from '../src/net/snapshot';
import { balanceTeams, leaveChange, rankFor, ratingChange, RANKED_DURATION, RANKED_OVERTIME_LIMIT, RANKED_TEAM_SIZES, type RankResult } from '../src/net/ranks';
import type { AccountService } from './ranked/accounts';
import type { Account } from './ranked/store';

interface Seat {
  team: TeamId;
  /** Position within the team (the last one starts in goal). */
  index: number;
  sessionId: string | null;
  name: string;
  connected: boolean;
  botName: string;
  /** Ranked rooms: the signed-in account holding this seat. */
  account: Account | null;
}

/** One account's stake in a ranked match, fixed at kickoff. */
interface RankedEntry {
  account: Account;
  team: TeamId;
  sessionId: string;
  /** Result already recorded (left early, or the match ended). */
  settled: boolean;
}

interface Conn {
  queue: { seq: number; inp: PlayerInput }[];
  /** Highest sequence accepted into the queue (drops duplicates / replays). */
  lastQueued: number;
  /** Highest sequence applied to the simulation (acked in snapshots). */
  lastApplied: number;
  /** Ticks in a row with no input waiting. */
  starve: number;
}

/** Inputs beyond this are merged away so a burst cannot add lasting latency. */
const MAX_QUEUE = 8;
/** A client further ahead than this is flooding; extra inputs are dropped. */
const HARD_QUEUE = 40;
/** After this many ticks without input a player stops (tab hidden, connection stalled). */
const STARVE_NEUTRAL = 20;
const NUMBERS = [10, 7, 9, 4, 8];
/** Ranked: seconds between the room filling up and kickoff. */
const RANKED_START_SECONDS = 5;

export class SoccerRoom extends Room {
  /** Process-wide cap so a script cannot spin up unlimited simulations. */
  static maxRooms = 50;
  static liveRooms = 0;
  /** Ranked accounts (set by the server at start-up; null = ranked play unavailable). */
  static accounts: AccountService | null = null;
  /** Accounts currently in any ranked room: one ranked match at a time per account. */
  static readonly rankedAccounts = new Set<number>();
  /** Lower-case usernames allowed to use the admin panel online (ADMIN_USERS). */
  static adminUsers = new Set<string>();
  /** Sessions signed in as an admin account, and the cheats each has switched on. */
  private readonly admins = new Set<string>();
  private readonly cheats = new Map<string, { fly: boolean; goal: boolean }>();

  /** RankedRoom sets this: ranked rules instead of quick match / private room rules. */
  protected readonly ranked: boolean = false;
  private rankedEntries: RankedEntry[] = [];
  private teamAvg: [number, number] = [0, 0];

  settings: RoomSettings = sanitizeSettings({});
  phase: RoomPhase = 'lobby';
  seats: Seat[] = [];
  host: string | null = null;
  countdown = -1;
  world: World | null = null;
  matchId = 0;
  private ai: AIController | null = null;
  private layout: WorldLayout | null = null;
  private simInputs: PlayerInput[] = [];
  private acks: number[] = [];
  private queues: number[] = [];
  private pendingEvents: [number, SimEvent][] = [];
  private readonly conns = new Map<string, Conn>();
  private acc = 0;
  private ticks = 0;
  private endedFor = 0;
  private readonly writer = new ByteWriter(4096);
  private lastLobby = '';
  private counted = false;
  private readonly scratch: PlayerInput = makeInput();

  override async onCreate(options: JoinOptions): Promise<void> {
    if (SoccerRoom.liveRooms >= SoccerRoom.maxRooms) throw new ServerError(4503, 'The server is busy right now. Try again in a minute.');
    SoccerRoom.liveRooms++;
    this.counted = true;
    this.settings = sanitizeSettings(options);
    if (this.ranked) {
      const size = (RANKED_TEAM_SIZES as readonly number[]).includes(options?.teamSize as number) ? (options.teamSize as number) : 1;
      this.settings = { teamSize: size, duration: RANKED_DURATION, difficulty: 'pro', private: false };
    }
    // Short, readable room codes double as the Colyseus room id (join by code = joinById).
    for (let i = 0; i < 25; i++) {
      const code = makeRoomCode();
      if (!(await matchMaker.getRoomById(code))) {
        this.roomId = code;
        break;
      }
    }
    this.maxClients = this.settings.teamSize * 2;
    if (this.settings.private) await this.setPrivate(true);
    const names = [...BRAND.botNames].sort(() => Math.random() - 0.5);
    for (const team of [0, 1] as const) {
      for (let i = 0; i < this.settings.teamSize; i++) {
        const botName = names[(team * this.settings.teamSize + i) % names.length]!;
        this.seats.push({ team, index: i, sessionId: null, name: botName, connected: false, botName, account: null });
      }
    }

    // Binary messages (client sendBytes) have their own handler registry.
    this.onMessageBytes(MSG.input, (client, data: Uint8Array) => this.onInput(client, data));
    this.onMessage(MSG.team, (client, msg: { team?: unknown }) => this.onTeam(client, msg?.team));
    this.onMessage(MSG.start, (client) => {
      if (!this.ranked && client.sessionId === this.host && this.phase === 'lobby') this.startMatch();
    });
    this.onMessage(MSG.settings, (client, msg: { duration?: unknown; difficulty?: unknown }) => {
      if (this.ranked || client.sessionId !== this.host || this.phase !== 'lobby' || !msg || typeof msg !== 'object') return;
      if (DURATIONS.includes(msg.duration as (typeof DURATIONS)[number])) this.settings.duration = msg.duration as number;
      if (DIFFICULTIES.includes(msg.difficulty as RoomSettings['difficulty'])) this.settings.difficulty = msg.difficulty as RoomSettings['difficulty'];
      this.broadcastLobby();
    });
    this.onMessage(MSG.cheat, (client, msg: { fly?: unknown; goal?: unknown }) => this.onCheat(client, msg));
    this.setTimestep((dtMs) => this.update(dtMs), 1000 / 60);
  }

  override async onAuth(_client: Client, options: JoinOptions): Promise<Account | true> {
    if (!options || options.protocol !== PROTOCOL_VERSION || options.layout !== layoutSignature()) {
      throw new ServerError(4010, 'This copy of the game is out of date for this server. Reload the page to update.');
    }
    if (!this.ranked) {
      // Optional sign-in outside ranked: only used to recognise admins.
      if (!options.token || !SoccerRoom.accounts || SoccerRoom.adminUsers.size === 0) return true;
      const acct = await SoccerRoom.accounts.accountForToken(options.token).catch(() => null);
      return acct ?? true;
    }
    const svc = SoccerRoom.accounts;
    if (!svc) throw new ServerError(4013, 'Ranked play is not set up on this server.');
    const account = await svc.accountForToken(options.token);
    if (!account) throw new ServerError(4011, 'Your sign-in has expired. Sign in again to play ranked.');
    if (SoccerRoom.rankedAccounts.has(account.id)) throw new ServerError(4012, 'You are already in a ranked match (maybe in another tab).');
    return account;
  }

  override onJoin(client: Client, options: JoinOptions): void {
    const signedIn = client.auth && typeof client.auth === 'object' ? (client.auth as Account) : null;
    if (signedIn && SoccerRoom.adminUsers.has(signedIn.username.toLowerCase())) this.admins.add(client.sessionId);
    const account = this.ranked ? signedIn : null;
    if (account && SoccerRoom.rankedAccounts.has(account.id)) throw new ServerError(4012, 'You are already in a ranked match (maybe in another tab).');
    const seat = this.pickSeat(typeof options?.team === 'number' ? options.team : -1);
    if (!seat) throw new ServerError(4005, 'That room is full.');
    seat.sessionId = client.sessionId;
    seat.name = account ? account.username : sanitizeName(options?.name);
    seat.account = account;
    if (account) SoccerRoom.rankedAccounts.add(account.id);
    seat.connected = true;
    this.conns.set(client.sessionId, { queue: [], lastQueued: 0, lastApplied: 0, starve: 0 });
    if (!this.host) this.host = client.sessionId;
    client.send(MSG.welcome, { protocol: PROTOCOL_VERSION, sessionId: client.sessionId, code: this.roomId });
    if (this.phase === 'match' && this.world) {
      this.humanTakesSeat(seat);
      client.send(MSG.match, this.matchStartFor(client.sessionId));
      this.notice(`${seat.name} joined`, client);
    }
    this.broadcastLobby();
  }

  override onDrop(client: Client): void {
    const seat = this.seatOf(client.sessionId);
    if (seat) {
      seat.connected = false;
      // A bot plays the seat until the person is back.
      const p = this.world?.players[this.seats.indexOf(seat)];
      if (p) p.isBot = true;
      this.applyCheats();
      this.notice(`${seat.name} lost connection`);
    }
    this.broadcastLobby();
    this.allowReconnection(client, RECONNECT_SECONDS).catch(() => undefined);
  }

  override onReconnect(client: Client): void {
    const seat = this.seatOf(client.sessionId);
    const c = this.conns.get(client.sessionId);
    if (c) {
      c.queue.length = 0;
      c.starve = 0;
    }
    if (seat) {
      seat.connected = true;
      if (this.phase === 'match' && this.world) {
        this.humanTakesSeat(seat);
        client.send(MSG.match, this.matchStartFor(client.sessionId));
      }
      this.notice(`${seat.name} is back`);
    }
    this.broadcastLobby();
  }

  override onLeave(client: Client): void {
    const seat = this.seatOf(client.sessionId);
    this.conns.delete(client.sessionId);
    this.admins.delete(client.sessionId);
    this.cheats.delete(client.sessionId);
    if (seat?.account) {
      SoccerRoom.rankedAccounts.delete(seat.account.id);
      // Leaving a ranked match before the end counts as a loss with a penalty.
      const entry = this.rankedEntries.find((e) => e.sessionId === client.sessionId && !e.settled);
      if (entry && this.phase === 'match' && this.world?.match.phase !== 'ended') this.settle([[entry, 'left']]);
      seat.account = null;
    }
    if (seat) {
      const name = seat.name;
      const id = this.seats.indexOf(seat);
      seat.sessionId = null;
      seat.connected = false;
      seat.name = seat.botName;
      const p = this.world?.players[id];
      if (p) {
        p.isBot = true;
        p.name = seat.botName;
      }
      this.notice(`${name} left · ${seat.botName} (bot) takes over`);
    }
    if (this.host === client.sessionId) this.host = this.seats.find((s) => s.sessionId && s.connected)?.sessionId ?? this.seats.find((s) => s.sessionId)?.sessionId ?? null;
    if (!this.humans()) {
      // Nobody left to play for: stop simulating (the room is disposed shortly anyway).
      this.toLobby();
    }
    this.broadcastLobby();
  }

  override onDispose(): void {
    for (const seat of this.seats) if (seat.account) SoccerRoom.rankedAccounts.delete(seat.account.id);
    if (this.counted) SoccerRoom.liveRooms--;
    this.counted = false;
  }

  override onUncaughtException(error: unknown, methodName: string): void {
    console.error(`[room ${this.roomId}] ${methodName} failed:`, error);
    if (methodName === 'setTimestep' || methodName === 'setSimulationInterval') {
      // Never let a simulation error take the whole process down: end this match.
      this.notice('The match hit an error and was stopped.');
      this.toLobby();
    }
  }

  override onUnhandledMessage(): void {
    // Ignore unknown message types from modified clients.
  }

  // -------------------------------------------------------------------------------------
  // Seats

  private humans(): number {
    return this.seats.filter((s) => s.sessionId).length;
  }

  private seatOf(sessionId: string): Seat | undefined {
    return this.seats.find((s) => s.sessionId === sessionId);
  }

  private pickSeat(preferTeam: number): Seat | undefined {
    const free = (t: number): Seat[] => this.seats.filter((s) => s.team === t && !s.sessionId);
    const humansOn = (t: number): number => this.seats.filter((s) => s.team === t && s.sessionId).length;
    if ((preferTeam === 0 || preferTeam === 1) && free(preferTeam).length) return free(preferTeam)[0];
    const order = humansOn(0) <= humansOn(1) ? [0, 1] : [1, 0];
    for (const t of order) if (free(t).length) return free(t)[0];
    return undefined;
  }

  private onTeam(client: Client, team: unknown): void {
    if (this.ranked || this.phase !== 'lobby' || (team !== 0 && team !== 1)) return;
    const seat = this.seatOf(client.sessionId);
    if (!seat || seat.team === team) return;
    const target = this.seats.find((s) => s.team === team && !s.sessionId);
    if (!target) {
      client.send(MSG.notice, { text: `${BRAND.teams[team].name} is full` });
      return;
    }
    target.sessionId = seat.sessionId;
    target.name = seat.name;
    target.connected = seat.connected;
    target.account = seat.account;
    seat.account = null;
    seat.sessionId = null;
    seat.connected = false;
    seat.name = seat.botName;
    this.broadcastLobby();
  }

  private humanTakesSeat(seat: Seat): void {
    const p = this.world?.players[this.seats.indexOf(seat)];
    if (!p) return;
    p.isBot = false;
    p.name = seat.name;
    this.applyCheats();
  }

  // -------------------------------------------------------------------------------------
  // Admin panel (fly, auto goal): only accounts listed in ADMIN_USERS, announced to everyone.

  private onCheat(client: Client, msg: { fly?: unknown; goal?: unknown }): void {
    if (!this.admins.has(client.sessionId)) {
      client.send(MSG.notice, { text: 'The admin panel only works online for admin accounts on this server' });
      return;
    }
    const before = this.cheats.get(client.sessionId) ?? { fly: false, goal: false };
    const next = { fly: msg?.fly === true, goal: msg?.goal === true };
    this.cheats.set(client.sessionId, next);
    this.applyCheats();
    const name = this.seatOf(client.sessionId)?.name ?? 'Admin';
    if (next.fly !== before.fly) this.notice(`Admin: ${name} turned fly ${next.fly ? 'on' : 'off'}`);
    if (next.goal !== before.goal) this.notice(`Admin: ${name} turned auto goal ${next.goal ? 'on' : 'off'}`);
  }

  /** Copy each connected admin's cheats onto their player; everyone else plays clean. */
  private applyCheats(): void {
    const w = this.world;
    if (!w) return;
    this.seats.forEach((seat, i) => {
      const p = w.players[i];
      if (!p) return;
      const c = seat.sessionId && seat.connected ? this.cheats.get(seat.sessionId) : undefined;
      p.cheatFly = !!c?.fly;
      p.cheatGoal = !!c?.goal;
    });
  }

  // -------------------------------------------------------------------------------------
  // Match lifecycle

  private startMatch(): void {
    if (this.ranked) this.prepareRanked();
    const s = this.settings;
    const seed = (Math.random() * 2 ** 31) | 0;
    const roster: RosterEntry[] = this.seats.map((seat) => ({
      team: seat.team,
      name: seat.sessionId ? seat.name : seat.botName,
      number: seat.index === s.teamSize - 1 && s.teamSize > 1 ? 1 : NUMBERS[seat.index % NUMBERS.length]!,
      isBot: !(seat.sessionId && seat.connected),
    }));
    const config: MatchConfig = { mode: 'match', teamSize: s.teamSize, duration: s.duration, difficulty: s.difficulty, seed, goldenGoal: true, ...(this.ranked ? { overtimeLimit: RANKED_OVERTIME_LIMIT } : {}) };
    this.world = createWorld(config, roster);
    this.ai = new AIController(s.difficulty, seed ^ 0x5bd1e995);
    this.layout = new WorldLayout(this.world);
    this.simInputs = this.world.players.map(() => makeInput());
    this.acks = this.world.players.map(() => 0);
    this.queues = this.world.players.map(() => 0);
    this.pendingEvents = [];
    this.matchId = (this.matchId + 1) & 0xffff;
    for (const c of this.conns.values()) {
      c.queue.length = 0;
      c.starve = 0;
    }
    this.phase = 'match';
    this.countdown = -1;
    this.acc = 0;
    this.ticks = 0;
    this.endedFor = 0;
    this.applyCheats();
    for (const client of this.clients) client.send(MSG.match, this.matchStartFor(client.sessionId));
    this.broadcastLobby();
  }

  private matchStartFor(sessionId: string): MatchStart {
    const w = this.world!;
    const you = this.seats.findIndex((s) => s.sessionId === sessionId);
    return {
      matchId: this.matchId,
      config: w.config,
      roster: w.players.map((p) => ({ team: p.team, name: p.name, number: p.number, isBot: p.isBot })),
      you,
    };
  }

  // -------------------------------------------------------------------------------------
  // Ranked

  /** Balance the teams by rating, lock the room and fix everyone's stake. */
  private prepareRanked(): void {
    const people = this.seats.filter((s) => s.sessionId && s.account).map((s) => ({ sessionId: s.sessionId!, name: s.name, connected: s.connected, account: s.account! }));
    const teams = balanceTeams(people.map((p) => p.account.rating));
    for (const seat of this.seats) {
      seat.sessionId = null;
      seat.account = null;
      seat.connected = false;
      seat.name = seat.botName;
    }
    people.forEach((p, i) => {
      const seat = this.seats.find((s) => s.team === teams[i] && !s.sessionId)!;
      seat.sessionId = p.sessionId;
      seat.name = p.name;
      seat.connected = p.connected;
      seat.account = p.account;
    });
    this.rankedEntries = this.seats.filter((s) => s.account).map((s) => ({ account: s.account!, team: s.team, sessionId: s.sessionId!, settled: false }));
    for (const t of [0, 1] as const) {
      const r = this.rankedEntries.filter((e) => e.team === t).map((e) => e.account.rating);
      this.teamAvg[t] = r.length ? r.reduce((a, b) => a + b, 0) / r.length : 1000;
    }
    void this.lock();
  }

  /** Record results for these entries and tell each player (still here) how they did. */
  private settle(list: [RankedEntry, RankResult['outcome']][]): void {
    const svc = SoccerRoom.accounts;
    if (!svc || !list.length) return;
    const pending = list.map(([e, outcome]) => {
      e.settled = true;
      const own = this.teamAvg[e.team];
      const opp = this.teamAvg[e.team === 0 ? 1 : 0];
      const g = e.account.games;
      const delta = outcome === 'left' ? leaveChange(own, opp, g) : ratingChange(own, opp, outcome === 'win' ? 1 : outcome === 'draw' ? 0.5 : 0, g);
      return { e, outcome, delta };
    });
    svc.store
      .applyResults(pending.map((x) => ({ id: x.e.account.id, delta: x.delta, win: x.outcome === 'win', loss: x.outcome === 'loss' || x.outcome === 'left' })))
      .then((accounts) => {
        for (const x of pending) {
          const after = accounts.find((a) => a.id === x.e.account.id);
          if (!after) continue;
          const result: RankResult = { outcome: x.outcome, before: x.e.account.rating, after: after.rating, delta: after.rating - x.e.account.rating, games: after.games };
          this.clients.find((c) => c.sessionId === x.e.sessionId)?.send(MSG.rankResult, result);
        }
      })
      .catch((err: unknown) => {
        console.error(`[room ${this.roomId}] could not save ranked results:`, err);
        this.notice('Ranked results could not be saved (database problem).');
      });
  }

  private settleMatchEnd(): void {
    const w = this.world;
    if (!w) return;
    const open = this.rankedEntries.filter((e) => !e.settled);
    this.settle(open.map((e) => [e, w.match.winner === -1 ? 'draw' : w.match.winner === e.team ? 'win' : 'loss']));
  }

  private toResults(): void {
    this.phase = 'results';
    this.countdown = RESULTS_SECONDS;
    this.broadcastLobby();
  }

  private toLobby(): void {
    this.phase = 'lobby';
    this.world = null;
    this.ai = null;
    this.layout = null;
    this.countdown = -1;
  }

  // -------------------------------------------------------------------------------------
  // Loop

  private update(dtMs: number): void {
    const dt = Math.min(0.25, Math.max(0, dtMs / 1000));
    if (this.phase === 'lobby') {
      this.lobbyTick(dt);
      return;
    }
    if (this.phase === 'results') {
      const before = Math.ceil(this.countdown);
      this.countdown -= dt;
      if (this.countdown <= 0 && this.ranked) {
        // A ranked room plays one match; everyone queues again for the next.
        void this.disconnect(4000);
        return;
      }
      if (this.countdown <= 0) {
        this.toLobby();
        this.broadcastLobby();
      } else if (Math.ceil(this.countdown) !== before) this.broadcastLobby();
      return;
    }
    this.acc += dt;
    let steps = 0;
    while (this.acc >= DT && steps < 5 && this.phase === 'match') {
      this.acc -= DT;
      steps++;
      this.stepOnce();
    }
    if (steps === 5) this.acc = 0;
  }

  private lobbyTick(dt: number): void {
    const humans = this.humans();
    if (this.ranked) {
      // Ranked starts only with a person in every seat: no bots, no early start.
      if (humans < this.seats.length) {
        if (this.countdown !== -1) {
          this.countdown = -1;
          this.broadcastLobby();
        }
        return;
      }
      if (this.countdown < 0) this.countdown = RANKED_START_SECONDS;
      const b = Math.ceil(this.countdown);
      this.countdown -= dt;
      if (this.countdown <= 0) this.startMatch();
      else if (Math.ceil(this.countdown) !== b) this.broadcastLobby();
      return;
    }
    if (this.settings.private || humans === 0) {
      if (this.countdown !== -1) {
        this.countdown = -1;
        this.broadcastLobby();
      }
      return;
    }
    if (this.countdown < 0) this.countdown = AUTO_START_SECONDS;
    if (humans === this.seats.length) this.countdown = Math.min(this.countdown, FULL_START_SECONDS);
    const before = Math.ceil(this.countdown);
    this.countdown -= dt;
    if (this.countdown <= 0) this.startMatch();
    else if (Math.ceil(this.countdown) !== before) this.broadcastLobby();
  }

  private stepOnce(): void {
    const w = this.world!;
    for (let id = 0; id < this.seats.length; id++) {
      const seat = this.seats[id]!;
      const inp = this.simInputs[id]!;
      const c = seat.sessionId && seat.connected ? this.conns.get(seat.sessionId) : undefined;
      if (!c) {
        this.acks[id] = 0;
        this.queues[id] = 0;
        continue;
      }
      while (c.queue.length > MAX_QUEUE) {
        // Merge the oldest input into the next one so a press is never lost.
        const old = c.queue.shift()!;
        c.queue[0]!.inp.buttons |= old.inp.buttons;
      }
      const next = c.queue.shift();
      if (next) {
        Object.assign(inp, next.inp);
        c.lastApplied = next.seq;
        c.starve = 0;
      } else if (++c.starve > STARVE_NEUTRAL) {
        inp.moveX = 0;
        inp.moveZ = 0;
        inp.buttons = 0;
      }
      this.acks[id] = c.lastApplied;
      this.queues[id] = c.queue.length;
    }
    this.ai!.update(w, this.simInputs);
    stepWorld(w, this.simInputs);
    for (const e of w.events) if (AUTHORITATIVE_EVENTS.has(e.type)) this.pendingEvents.push([w.tick, structuredClone(e)]);
    this.ticks++;
    if (this.ticks % SNAPSHOT_EVERY === 0) {
      const bytes = writeSnapshot(
        this.layout!,
        w,
        { matchId: this.matchId, acks: this.acks, queues: this.queues, inputs: this.simInputs, events: this.pendingEvents },
        PROTOCOL_VERSION,
        this.writer,
      );
      this.pendingEvents = [];
      this.broadcast(MSG.snapshot, bytes);
    }
    if (w.match.phase === 'ended') {
      if (this.endedFor === 0 && this.ranked) this.settleMatchEnd();
      this.endedFor += DT;
      // Let the final whistle and celebration play out before the results screen.
      if (this.endedFor >= 3) this.toResults();
    }
  }

  private onInput(client: Client, data: Uint8Array): void {
    if (this.phase !== 'match' || !this.world) return;
    const c = this.conns.get(client.sessionId);
    if (!c || c.queue.length >= HARD_QUEUE) return;
    const inp = this.scratch;
    const seq = decodeInput(data, inp);
    if (seq <= c.lastQueued) return;
    c.lastQueued = seq;
    sanitizeInput(inp, this.world.arena.halfW, this.world.arena.halfL);
    c.queue.push({ seq, inp: { ...inp } });
  }

  // -------------------------------------------------------------------------------------
  // Messages

  lobbyState(): LobbyState {
    return {
      phase: this.phase,
      code: this.roomId,
      private: this.settings.private,
      teamSize: this.settings.teamSize,
      duration: this.settings.duration,
      difficulty: this.settings.difficulty,
      host: this.host,
      countdown: this.countdown < 0 ? -1 : Math.ceil(this.countdown),
      slots: this.seats.map((s) => ({
        team: s.team,
        name: s.sessionId ? s.name : this.ranked ? 'Open seat' : s.botName,
        human: !!s.sessionId,
        connected: s.connected,
        sessionId: s.sessionId,
        ...(s.account ? { rank: rankFor(s.account.rating, s.account.games).label } : {}),
      })),
      ...(this.ranked ? { ranked: true } : {}),
    };
  }

  private broadcastLobby(): void {
    const st = this.lobbyState();
    const key = JSON.stringify(st);
    if (key === this.lastLobby) return;
    this.lastLobby = key;
    this.broadcast(MSG.lobby, st);
  }

  private notice(text: string, except?: Client): void {
    this.broadcast(MSG.notice, { text }, except ? { except } : undefined);
  }
}

/** Ranked queue: same room, ranked rules (see SoccerRoom.ranked). */
export class RankedRoom extends SoccerRoom {
  protected override readonly ranked: boolean = true;
}
