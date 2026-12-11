// Ranked account calls to the multiplayer server's /api routes. The browser keeps only a
// random sign-in token (localStorage); the password goes to the server once, over HTTPS,
// and is never stored here.

import type { LeaderboardEntry, RankProfile } from '../../net/ranks';
import { httpBase } from './serverUrl';

const TOKEN_KEY = 'unmatch.rankToken';

export class AccountError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export class AccountApi {
  profile: RankProfile | null = null;

  constructor(private readonly serverUrl: () => string) {}

  get token(): string {
    try {
      return localStorage.getItem(TOKEN_KEY) ?? '';
    } catch {
      return '';
    }
  }

  private setToken(t: string): void {
    try {
      if (t) localStorage.setItem(TOKEN_KEY, t);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      // Storage blocked (private mode in some browsers): stays signed in for this page only.
    }
  }

  get signedIn(): boolean {
    return !!this.token;
  }

  private async call<T>(path: string, body?: unknown): Promise<T> {
    const token = this.token;
    let res: Response;
    try {
      res = await fetch(`${httpBase(this.serverUrl())}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
      });
    } catch {
      throw new AccountError('Could not reach the ranked server. Check the server address under Play Online → Server…', 0);
    }
    let json: Record<string, unknown> = {};
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      // A server without the ranked API (older version or a plain static host).
      throw new AccountError('This server does not support ranked play yet. It needs to be updated.', res.status);
    }
    if (!res.ok) {
      if (res.status === 401 && path === '/api/me') {
        this.setToken('');
        this.profile = null;
      }
      throw new AccountError(typeof json.error === 'string' ? json.error : `Request failed (${res.status}).`, res.status);
    }
    return json as T;
  }

  async register(username: string, password: string): Promise<RankProfile> {
    const r = await this.call<{ token: string; profile: RankProfile }>('/api/register', { username, password });
    this.setToken(r.token);
    this.profile = r.profile;
    return r.profile;
  }

  async login(username: string, password: string): Promise<RankProfile> {
    const r = await this.call<{ token: string; profile: RankProfile }>('/api/login', { username, password });
    this.setToken(r.token);
    this.profile = r.profile;
    return r.profile;
  }

  /** Fresh profile from the server (null when signed out). */
  async refresh(): Promise<RankProfile | null> {
    if (!this.token) {
      this.profile = null;
      return null;
    }
    const r = await this.call<{ profile: RankProfile }>('/api/me');
    this.profile = r.profile;
    return r.profile;
  }

  async logout(): Promise<void> {
    const had = this.token;
    this.setToken('');
    this.profile = null;
    if (had) {
      await fetch(`${httpBase(this.serverUrl())}/api/logout`, { method: 'POST', headers: { Authorization: `Bearer ${had}` } }).catch(() => undefined);
    }
  }

  async leaderboard(): Promise<{ entries: LeaderboardEntry[]; persistent: boolean }> {
    return this.call('/api/leaderboard');
  }
}
