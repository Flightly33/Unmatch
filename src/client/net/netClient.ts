// Browser side of the multiplayer connection: joins rooms through the Colyseus SDK and
// turns room messages into callbacks the App understands. The SDK reconnects on its own
// after a drop; we just report it. Loaded on demand (dynamic import) so single-player
// players never download the SDK.

import { Client, type Room } from '@colyseus/sdk';
import { layoutSignature } from '../../net/snapshot';
import {
  MSG,
  normalizeRoomCode,
  PROTOCOL_VERSION,
  ROOM_NAME,
  type JoinOptions,
  type LobbyState,
  type MatchStart,
  type RoomSettings,
  type Welcome,
} from '../../net/protocol';
import { RANKED_ROOM, type RankResult } from '../../net/ranks';

export interface NetEvents {
  lobby(state: LobbyState): void;
  match(start: MatchStart): void;
  snapshot(bytes: Uint8Array): void;
  notice(text: string): void;
  /** Ranked: your rating change after the match (sent by the server). */
  rankResult(r: RankResult): void;
  dropped(): void;
  reconnected(): void;
  /** The room is gone for good (left, kicked, server shut down, reconnection failed). */
  closed(reason: string, consented: boolean): void;
}

export class NetClient {
  readonly url: string;
  private readonly client: Client;
  room: Room | null = null;
  sessionId = '';
  code = '';
  lobby: LobbyState | null = null;
  ping = 0;
  dropped = false;
  /** Input sequence numbers continue across matches / reconnects in this room. */
  lastSeq = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private closedReported = false;

  constructor(
    url: string,
    private readonly ev: NetEvents,
    private readonly playerName: string,
    /** Sign-in token, if any: lets the server recognise admin accounts in any room. */
    private readonly token = '',
  ) {
    this.url = url;
    this.client = new Client(url);
  }

  private opts(extra: Partial<JoinOptions> = {}): JoinOptions {
    return { name: this.playerName, protocol: PROTOCOL_VERSION, layout: layoutSignature(), ...(this.token ? { token: this.token } : {}), ...extra };
  }

  async quickMatch(teamSize: number): Promise<void> {
    this.attach(await this.client.joinOrCreate(ROOM_NAME, this.opts({ teamSize, private: false })));
  }

  /** Ranked queue: joins (or opens) a ranked room of this size with the sign-in token. */
  async ranked(teamSize: number, token: string): Promise<void> {
    this.attach(await this.client.joinOrCreate(RANKED_ROOM, this.opts({ teamSize, token })));
  }

  async createRoom(s: RoomSettings): Promise<void> {
    this.attach(await this.client.create(ROOM_NAME, this.opts({ ...s, private: s.private })));
  }

  async joinByCode(code: string): Promise<void> {
    const c = normalizeRoomCode(code);
    if (!c) throw new Error('Room codes are 5 letters/numbers, e.g. K7QXM.');
    this.attach(await this.client.joinById(c, this.opts()));
  }

  private attach(room: Room): void {
    this.room = room;
    this.sessionId = room.sessionId;
    this.code = room.roomId;
    room.onMessage(MSG.welcome, (m: Welcome) => {
      this.sessionId = m.sessionId;
      this.code = m.code;
    });
    room.onMessage(MSG.lobby, (s: LobbyState) => {
      this.lobby = s;
      this.ev.lobby(s);
    });
    room.onMessage(MSG.match, (m: MatchStart) => this.ev.match(m));
    room.onMessage(MSG.snapshot, (b: Uint8Array) => this.ev.snapshot(b));
    room.onMessage(MSG.rankResult, (r: RankResult) => this.ev.rankResult(r));
    room.onMessage(MSG.notice, (n: { text?: string }) => {
      if (typeof n?.text === 'string') this.ev.notice(n.text);
    });
    room.onDrop(() => {
      this.dropped = true;
      this.ev.dropped();
    });
    room.onReconnect(() => {
      this.dropped = false;
      this.ev.reconnected();
    });
    room.onLeave((code: number) => {
      this.stopPing();
      this.room = null;
      if (this.closedReported) return;
      this.closedReported = true;
      const consented = code === 4000;
      this.ev.closed(consented ? 'You left the room.' : code === 4001 ? 'The server restarted.' : 'Disconnected from the server.', consented);
    });
    room.onError((code: number, message?: string) => {
      console.warn('room error', code, message);
    });
    this.pingTimer = setInterval(() => {
      if (this.room && !this.dropped) this.room.ping((ms) => (this.ping = ms));
    }, 2000);
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  sendInput(bytes: Uint8Array): void {
    // Never queue inputs while dropped: the SDK would replay stale ones after reconnecting.
    if (this.room && !this.dropped) this.room.sendBytes(MSG.input, bytes);
  }

  send(type: (typeof MSG)[keyof typeof MSG], payload: unknown = {}): void {
    if (this.room && !this.dropped) this.room.send(type, payload);
  }

  isHost(): boolean {
    return !!this.lobby && this.lobby.host === this.sessionId;
  }

  async leave(): Promise<void> {
    this.stopPing();
    const r = this.room;
    this.closedReported = true;
    this.room = null;
    if (r) await r.leave(true).catch(() => undefined);
  }
}
