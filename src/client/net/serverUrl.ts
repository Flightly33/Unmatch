// Multiplayer helpers that do not need the Colyseus SDK (kept out of the lazily loaded
// netClient chunk): where the server is, whether it answers, readable join errors.

/**
 * Where the multiplayer server lives, in priority order:
 *   1. ?server=wss://host in the page URL (handy for testing a deployment),
 *   2. the address saved in Play Online -> Server...,
 *   3. VITE_MULTIPLAYER_URL baked in at build time,
 *   4. the Vite dev/preview ports -> the local dev server on :2567,
 *   5. otherwise the page's own origin (when the Node server hosts the game too).
 * Nothing here is secret: it is a public address.
 */
export function resolveServerUrl(saved: string): string {
  const fromQuery = new URLSearchParams(location.search).get('server');
  const raw = (fromQuery || saved || (import.meta.env.VITE_MULTIPLAYER_URL as string | undefined) || '').trim();
  if (raw) return raw.replace(/\/$/, '');
  if (location.port === '5173' || location.port === '4173') return `${location.protocol}//${location.hostname}:2567`;
  return location.origin;
}

/** ws(s)://host -> http(s)://host for plain HTTP requests (health check). */
export function httpBase(url: string): string {
  return url.replace(/^ws(s?):\/\//, 'http$1://');
}

export type ServerStatus = { ok: true; rooms: number } | { ok: false; reason: string };

export async function checkServer(url: string, timeoutMs = 4000): Promise<ServerStatus> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${httpBase(url)}/health`, { signal: ctl.signal, cache: 'no-store' });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    const j = (await res.json()) as { ok?: boolean; rooms?: number };
    return j.ok ? { ok: true, rooms: j.rooms ?? 0 } : { ok: false, reason: 'unexpected reply' };
  } catch (e) {
    const mixed = location.protocol === 'https:' && /^(http|ws):/.test(url);
    return { ok: false, reason: mixed ? 'this page is https, so the server must be https/wss too' : (e as Error).name === 'AbortError' ? 'no answer' : 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * For a join that failed while the health check fails too. Without it, a page on a static
 * host with no game server (the Netlify build on its own) shows a raw HTTP error from the
 * matchmaking request, such as "Unsupported method ('POST')".
 */
export function noServerText(url: string, reason: string): string {
  return `No multiplayer server is answering at ${url} (${reason}). Offline modes still work. To play online, run the Unmatch server and set its address with the Server… button.`;
}

/** Human-readable text for a failed join. */
export function joinErrorText(e: unknown): string {
  const err = e as { code?: number; message?: string };
  const msg = err?.message || String(e);
  if (/not found|invalid room|no rooms found/i.test(msg) || err?.code === 4212 || err?.code === 522) return 'No room with that code (it may have closed).';
  if (/locked|full/i.test(msg)) return 'That room is full.';
  if (/out of date/i.test(msg)) return msg;
  if (/fetch|network|ECONNREFUSED|Failed to fetch|NetworkError/i.test(msg)) return 'Could not reach the multiplayer server.';
  return msg.length > 140 ? `${msg.slice(0, 140)}…` : msg;
}
