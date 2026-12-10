// Multiplayer server: Colyseus matchmaking + rooms over WebSocket, plus (optionally) the
// built game client from dist/ so one process can host everything.
//
// Environment (all optional):
//   PORT             listen port (default 2567)
//   HOST             bind address (default 0.0.0.0)
//   STATIC_DIR       folder with the built client to serve; "off" disables (default ./dist if present)
//   ALLOWED_ORIGINS  comma-separated origins allowed to use matchmaking / open sockets, e.g.
//                    "https://my-game.netlify.app". Unset = any origin.
//   MAX_ROOMS        cap on simultaneous rooms in this process (default 50)
//
// There are no secrets here and the client never needs any: the browser only learns this
// server's public URL.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { matchMaker, Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import express from 'express';
import { ROOM_NAME } from '../src/net/protocol';
import { SoccerRoom } from './room';

export interface StartOptions {
  port: number;
  host?: string;
  staticDir?: string | null;
  allowedOrigins?: string[];
  maxRooms?: number;
}

export interface RunningServer {
  port: number;
  close(): Promise<void>;
}

function originAllowed(origin: string | null | undefined, allowed: string[]): boolean {
  if (!allowed.length) return true;
  if (!origin) return true; // non-browser clients (tests, tools) send no Origin
  return allowed.includes(origin.replace(/\/$/, ''));
}

export async function startServer(opts: StartOptions): Promise<RunningServer> {
  const allowed = (opts.allowedOrigins ?? []).map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
  SoccerRoom.maxRooms = opts.maxRooms ?? 50;

  if (allowed.length) {
    matchMaker.controller.getCorsHeaders = (headers: Headers) => {
      const origin = headers.get('origin');
      return { 'Access-Control-Allow-Origin': origin && originAllowed(origin, allowed) ? origin : allowed[0]!, Vary: 'Origin' };
    };
  }

  const httpServer = http.createServer();
  const transport = new WebSocketTransport({
    server: httpServer,
    pingInterval: 3000,
    pingMaxRetries: 3,
    beforeUpgrade: (req: Request) => {
      if (!originAllowed(req.headers.get('origin'), allowed)) return new Response('origin not allowed', { status: 403 });
    },
  });

  const staticDir = opts.staticDir && fs.existsSync(path.join(opts.staticDir, 'index.html')) ? path.resolve(opts.staticDir) : null;
  const gameServer = new Server({
    transport,
    greet: false,
    // Never auto-mount @colyseus/auth routes: there are no accounts in this game.
    auth: false,
    express: (app) => {
      app.disable('x-powered-by');
      app.get('/health', (_req, res) => {
        res.json({ ok: true, rooms: SoccerRoom.liveRooms });
      });
      if (staticDir) {
        app.use(
          express.static(staticDir, {
            index: 'index.html',
            setHeaders: (res, file) => {
              res.setHeader('X-Content-Type-Options', 'nosniff');
              if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            },
          }),
        );
      }
    },
  });
  gameServer.define(ROOM_NAME, SoccerRoom).filterBy(['teamSize']);
  await gameServer.listen(opts.port, opts.host);
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : opts.port;
  return {
    port,
    close: async () => {
      await gameServer.gracefullyShutdown(false);
    },
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const env = process.env;
  const staticEnv = env.STATIC_DIR;
  const staticDir = staticEnv === 'off' ? null : path.resolve(staticEnv || 'dist');
  const port = Number(env.PORT) || 2567;
  startServer({
    port,
    host: env.HOST || '0.0.0.0',
    staticDir,
    allowedOrigins: (env.ALLOWED_ORIGINS || '').split(','),
    maxRooms: Number(env.MAX_ROOMS) || 50,
  })
    .then((s) => {
      const served = staticDir && fs.existsSync(path.join(staticDir, 'index.html')) ? ` · serving the game from ${staticDir}` : ' · no client build served (run npm run build first to host the game here too)';
      console.log(`Multiplayer server listening on port ${s.port}${served}`);
    })
    .catch((err) => {
      console.error('Failed to start the multiplayer server:', err);
      process.exit(1);
    });
}
