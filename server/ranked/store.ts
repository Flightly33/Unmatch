// Where ranked accounts live. Postgres when DATABASE_URL is set (any host: Neon, Supabase,
// Render Postgres...), otherwise an in-memory store for local development and tests that
// forgets everything when the process restarts.
//
// Only what ranked play needs is stored: a username, a password hash (never the password),
// rating and win/loss counts, and hashed sign-in tokens. No email, no real names.

import { PLACEMENT_GAMES, START_RATING, type LeaderboardEntry, type RankProfile } from '../../src/net/ranks';

export interface Account extends RankProfile {
  id: number;
}

export interface ResultUpdate {
  id: number;
  delta: number;
  win: boolean;
  loss: boolean;
}

export interface RankStore {
  readonly persistent: boolean;
  init(): Promise<void>;
  /** Returns null when the username (case-insensitive) is taken. */
  createAccount(username: string, passHash: string): Promise<Account | null>;
  /** The account and its stored password hash, for sign-in. */
  findForLogin(username: string): Promise<{ account: Account; passHash: string } | null>;
  saveSession(tokenHash: string, accountId: number): Promise<void>;
  accountForSession(tokenHash: string): Promise<Account | null>;
  deleteSession(tokenHash: string): Promise<void>;
  getAccount(id: number): Promise<Account | null>;
  applyResults(updates: ResultUpdate[]): Promise<Account[]>;
  leaderboard(limit: number): Promise<LeaderboardEntry[]>;
  /** 1-based position among placed accounts (0 while in placements). */
  position(account: Account): Promise<number>;
  close(): Promise<void>;
}

/** Sessions unused for this long stop working. */
export const SESSION_DAYS = 60;

// ---------------------------------------------------------------------------------------

interface MemRow {
  account: Account;
  passHash: string;
}

export class MemoryStore implements RankStore {
  readonly persistent = false;
  private readonly rows = new Map<number, MemRow>();
  private readonly byName = new Map<string, number>();
  private readonly sessions = new Map<string, { id: number; used: number }>();
  private nextId = 1;

  async init(): Promise<void> {}

  async createAccount(username: string, passHash: string): Promise<Account | null> {
    const key = username.toLowerCase();
    if (this.byName.has(key)) return null;
    const account: Account = { id: this.nextId++, username, rating: START_RATING, games: 0, wins: 0, losses: 0 };
    this.rows.set(account.id, { account, passHash });
    this.byName.set(key, account.id);
    return { ...account };
  }

  async findForLogin(username: string): Promise<{ account: Account; passHash: string } | null> {
    const id = this.byName.get(username.toLowerCase());
    const row = id ? this.rows.get(id) : undefined;
    return row ? { account: { ...row.account }, passHash: row.passHash } : null;
  }

  async saveSession(tokenHash: string, accountId: number): Promise<void> {
    this.sessions.set(tokenHash, { id: accountId, used: Date.now() });
  }

  async accountForSession(tokenHash: string): Promise<Account | null> {
    const s = this.sessions.get(tokenHash);
    if (!s) return null;
    if (Date.now() - s.used > SESSION_DAYS * 86400e3) {
      this.sessions.delete(tokenHash);
      return null;
    }
    s.used = Date.now();
    return this.getAccount(s.id);
  }

  async deleteSession(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
  }

  async getAccount(id: number): Promise<Account | null> {
    const row = this.rows.get(id);
    return row ? { ...row.account } : null;
  }

  async applyResults(updates: ResultUpdate[]): Promise<Account[]> {
    const out: Account[] = [];
    for (const u of updates) {
      const row = this.rows.get(u.id);
      if (!row) continue;
      const a = row.account;
      a.rating = Math.max(0, a.rating + u.delta);
      a.games++;
      if (u.win) a.wins++;
      if (u.loss) a.losses++;
      out.push({ ...a });
    }
    return out;
  }

  async leaderboard(limit: number): Promise<LeaderboardEntry[]> {
    return [...this.rows.values()]
      .map((r) => r.account)
      .filter((a) => a.games >= PLACEMENT_GAMES)
      .sort((a, b) => b.rating - a.rating || a.id - b.id)
      .slice(0, limit)
      .map((a, i) => ({ position: i + 1, username: a.username, rating: a.rating, games: a.games, wins: a.wins, losses: a.losses }));
  }

  async position(account: Account): Promise<number> {
    if (account.games < PLACEMENT_GAMES) return 0;
    let ahead = 0;
    for (const { account: a } of this.rows.values()) {
      if (a.games >= PLACEMENT_GAMES && (a.rating > account.rating || (a.rating === account.rating && a.id < account.id))) ahead++;
    }
    return ahead + 1;
  }

  async close(): Promise<void> {}
}

// ---------------------------------------------------------------------------------------

type Pool = import('pg').Pool;

const ACCOUNT_COLS = 'id, username, rating, games, wins, losses';

function toAccount(r: Record<string, unknown>): Account {
  return {
    id: Number(r.id),
    username: String(r.username),
    rating: Number(r.rating),
    games: Number(r.games),
    wins: Number(r.wins),
    losses: Number(r.losses),
  };
}

export class PgStore implements RankStore {
  readonly persistent = true;
  private pool: Pool | null = null;

  constructor(
    private readonly url: string,
    /** DATABASE_SSL=no-verify: encrypt but skip certificate checks (hosts with a private CA). */
    private readonly sslMode: 'verify' | 'no-verify' | 'off',
  ) {}

  private get db(): Pool {
    if (!this.pool) throw new Error('database not initialised');
    return this.pool;
  }

  async init(): Promise<void> {
    const { default: pg } = await import('pg');
    const ssl = this.sslMode === 'off' ? false : this.sslMode === 'no-verify' ? { rejectUnauthorized: false } : true;
    this.pool = new pg.Pool({ connectionString: withoutSslParams(this.url), ssl, max: 5, idleTimeoutMillis: 30000 });
    await this.db.query(`
      create table if not exists ranked_players (
        id bigserial primary key,
        username text not null,
        username_lc text not null unique,
        pass_hash text not null,
        rating integer not null default ${START_RATING},
        games integer not null default 0,
        wins integer not null default 0,
        losses integer not null default 0,
        created_at timestamptz not null default now()
      );
      create index if not exists ranked_players_rating on ranked_players (rating desc) where games >= ${PLACEMENT_GAMES};
      create table if not exists ranked_sessions (
        token_hash text primary key,
        player_id bigint not null references ranked_players(id) on delete cascade,
        created_at timestamptz not null default now(),
        last_used timestamptz not null default now()
      );
    `);
    await this.db.query(`delete from ranked_sessions where last_used < now() - interval '${SESSION_DAYS} days'`);
  }

  async createAccount(username: string, passHash: string): Promise<Account | null> {
    const r = await this.db.query(
      `insert into ranked_players (username, username_lc, pass_hash) values ($1, $2, $3)
       on conflict (username_lc) do nothing returning ${ACCOUNT_COLS}`,
      [username, username.toLowerCase(), passHash],
    );
    return r.rows[0] ? toAccount(r.rows[0]) : null;
  }

  async findForLogin(username: string): Promise<{ account: Account; passHash: string } | null> {
    const r = await this.db.query(`select ${ACCOUNT_COLS}, pass_hash from ranked_players where username_lc = $1`, [username.toLowerCase()]);
    const row = r.rows[0];
    return row ? { account: toAccount(row), passHash: String(row.pass_hash) } : null;
  }

  async saveSession(tokenHash: string, accountId: number): Promise<void> {
    await this.db.query('insert into ranked_sessions (token_hash, player_id) values ($1, $2)', [tokenHash, accountId]);
  }

  async accountForSession(tokenHash: string): Promise<Account | null> {
    const r = await this.db.query(
      `update ranked_sessions set last_used = now()
       where token_hash = $1 and last_used > now() - interval '${SESSION_DAYS} days'
       returning player_id`,
      [tokenHash],
    );
    const id = r.rows[0]?.player_id;
    return id === undefined ? null : this.getAccount(Number(id));
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.db.query('delete from ranked_sessions where token_hash = $1', [tokenHash]);
  }

  async getAccount(id: number): Promise<Account | null> {
    const r = await this.db.query(`select ${ACCOUNT_COLS} from ranked_players where id = $1`, [id]);
    return r.rows[0] ? toAccount(r.rows[0]) : null;
  }

  async applyResults(updates: ResultUpdate[]): Promise<Account[]> {
    const client = await this.db.connect();
    try {
      await client.query('begin');
      const out: Account[] = [];
      for (const u of updates) {
        const r = await client.query(
          `update ranked_players set rating = greatest(0, rating + $2), games = games + 1,
             wins = wins + $3, losses = losses + $4
           where id = $1 returning ${ACCOUNT_COLS}`,
          [u.id, u.delta, u.win ? 1 : 0, u.loss ? 1 : 0],
        );
        if (r.rows[0]) out.push(toAccount(r.rows[0]));
      }
      await client.query('commit');
      return out;
    } catch (e) {
      await client.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async leaderboard(limit: number): Promise<LeaderboardEntry[]> {
    const r = await this.db.query(
      `select username, rating, games, wins, losses from ranked_players where games >= $1 order by rating desc, id asc limit $2`,
      [PLACEMENT_GAMES, limit],
    );
    return r.rows.map((row, i) => ({ position: i + 1, username: String(row.username), rating: Number(row.rating), games: Number(row.games), wins: Number(row.wins), losses: Number(row.losses) }));
  }

  async position(account: Account): Promise<number> {
    if (account.games < PLACEMENT_GAMES) return 0;
    const r = await this.db.query(
      `select count(*)::int as ahead from ranked_players where games >= $1 and (rating > $2 or (rating = $2 and id < $3))`,
      [PLACEMENT_GAMES, account.rating, account.id],
    );
    return Number(r.rows[0]?.ahead ?? 0) + 1;
  }

  async close(): Promise<void> {
    await this.pool?.end();
    this.pool = null;
  }
}

/**
 * Hosts hand out URLs ending in ?sslmode=require. pg lets those override the ssl option,
 * so DATABASE_SSL would be ignored; strip them and let DATABASE_SSL decide.
 */
export function withoutSslParams(url: string): string {
  try {
    const u = new URL(url);
    for (const k of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return url;
  }
}

export function storeFromEnv(env: NodeJS.ProcessEnv): RankStore {
  const url = env.DATABASE_URL?.trim();
  if (!url) return new MemoryStore();
  const mode = env.DATABASE_SSL === 'no-verify' ? 'no-verify' : env.DATABASE_SSL === 'off' ? 'off' : 'verify';
  return new PgStore(url, mode);
}
