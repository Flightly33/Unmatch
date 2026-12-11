// Ranked accounts over plain HTTP (JSON): create an account, sign in, who am I, sign out,
// leaderboard. Passwords are hashed with scrypt (Node's crypto, no extra packages); the
// browser keeps a random sign-in token, and the server stores only its SHA-256.
//
//   POST /api/register   { username, password }  -> { token, profile }
//   POST /api/login      { username, password }  -> { token, profile }
//   GET  /api/me         Authorization: Bearer <token> -> { profile }
//   POST /api/logout     Authorization: Bearer <token>
//   GET  /api/leaderboard                         -> { entries, persistent }

import crypto from 'node:crypto';
import { promisify } from 'node:util';
import express, { type Application, type Request, type Response } from 'express';
import { passwordProblem, usernameProblem, type RankProfile } from '../../src/net/ranks';
import type { Account, RankStore } from './store';

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hashB64, 'base64');
  const got = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

export const tokenHash = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

/** Fixed-window counter per key (IP or username): cheap protection against guessing. */
class Limiter {
  private readonly hits = new Map<string, { n: number; until: number }>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}
  /** False when `key` is over its budget. */
  take(key: string): boolean {
    const now = Date.now();
    if (this.hits.size > 20000) for (const [k, v] of this.hits) if (v.until < now) this.hits.delete(k);
    const h = this.hits.get(key);
    if (!h || h.until < now) {
      this.hits.set(key, { n: 1, until: now + this.windowMs });
      return true;
    }
    h.n++;
    return h.n <= this.max;
  }
}

export interface AccountService {
  readonly store: RankStore;
  /** The signed-in account for a token, or null. */
  accountForToken(token: unknown): Promise<Account | null>;
}

export function createAccountService(store: RankStore): AccountService {
  return {
    store,
    async accountForToken(token: unknown): Promise<Account | null> {
      if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
      return store.accountForSession(tokenHash(token));
    },
  };
}

function bearer(req: Request): string {
  const h = req.headers.authorization ?? '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

async function profileOf(store: RankStore, a: Account): Promise<RankProfile> {
  return { username: a.username, rating: a.rating, games: a.games, wins: a.wins, losses: a.losses, position: await store.position(a) };
}

export interface AccountLimits {
  /** New accounts per IP per hour. Schools and homes share one IP, so not too low. */
  registerPerHour?: number;
}

export function mountAccountRoutes(app: Application, svc: AccountService, allowedOrigins: string[], limits: AccountLimits = {}): void {
  const store = svc.store;
  const registerLimit = new Limiter(limits.registerPerHour ?? 30, 60 * 60e3);
  const loginIpLimit = new Limiter(30, 10 * 60e3);
  const loginNameLimit = new Limiter(10, 10 * 60e3);

  // The game page is usually on another site (Netlify) than this server (Render). Sign-in
  // uses a bearer token, not cookies, so allowing cross-origin requests exposes nothing.
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    const ok = !allowedOrigins.length || !origin || allowedOrigins.includes(origin.replace(/\/$/, ''));
    if (origin && ok) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigins.length ? origin : '*');
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
      res.status(ok ? 204 : 403).end();
      return;
    }
    if (!ok) {
      res.status(403).json({ error: 'This site is not allowed to use this server.' });
      return;
    }
    next();
  });
  app.use('/api', express.json({ limit: '4kb' }));

  const fail = (res: Response, status: number, error: string): void => {
    res.status(status).json({ error });
  };
  const guard =
    (fn: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response): void => {
      fn(req, res).catch((e: unknown) => {
        console.error('[ranked api]', e);
        if (!res.headersSent) fail(res, 500, 'The ranked server had a problem. Try again in a moment.');
      });
    };

  const signIn = async (res: Response, a: Account): Promise<void> => {
    const token = crypto.randomBytes(32).toString('base64url');
    await store.saveSession(tokenHash(token), a.id);
    res.json({ token, profile: await profileOf(store, a) });
  };

  app.post(
    '/api/register',
    guard(async (req, res) => {
      const { username, password } = (req.body ?? {}) as { username?: unknown; password?: unknown };
      const problem = usernameProblem(username) || passwordProblem(password);
      if (problem) return fail(res, 400, problem);
      if (!registerLimit.take(req.ip ?? '?')) return fail(res, 429, 'Too many new accounts from here. Try again later.');
      const a = await store.createAccount(username as string, await hashPassword(password as string));
      if (!a) return fail(res, 409, 'That username is taken.');
      await signIn(res, a);
    }),
  );

  app.post(
    '/api/login',
    guard(async (req, res) => {
      const { username, password } = (req.body ?? {}) as { username?: unknown; password?: unknown };
      if (typeof username !== 'string' || typeof password !== 'string' || !username || password.length > 200) return fail(res, 400, 'Enter your username and password.');
      if (!loginIpLimit.take(req.ip ?? '?') || !loginNameLimit.take(username.toLowerCase())) {
        return fail(res, 429, 'Too many sign-in attempts. Wait 10 minutes and try again.');
      }
      const found = await store.findForLogin(username);
      // Hash even for unknown names so timing does not reveal which usernames exist.
      const ok = found ? await verifyPassword(password, found.passHash) : (await hashPassword(password), false);
      if (!found || !ok) return fail(res, 401, 'Wrong username or password.');
      await signIn(res, found.account);
    }),
  );

  app.get(
    '/api/me',
    guard(async (req, res) => {
      const a = await svc.accountForToken(bearer(req));
      if (!a) return fail(res, 401, 'Signed out. Sign in again.');
      res.json({ profile: await profileOf(store, a) });
    }),
  );

  app.post(
    '/api/logout',
    guard(async (req, res) => {
      const t = bearer(req);
      if (t) await store.deleteSession(tokenHash(t));
      res.json({ ok: true });
    }),
  );

  app.get(
    '/api/leaderboard',
    guard(async (_req, res) => {
      res.json({ entries: await store.leaderboard(50), persistent: store.persistent });
    }),
  );
}
