#!/usr/bin/env node
// Online end-to-end test: the real multiplayer server + two separate browser profiles
// driving the game through its menus. Host creates a private room, a friend joins from an
// invite link, they switch teams, the host starts, movement replicates between the two
// browsers, pause keeps the match running, and leaving hands the seat to a bot.
//
//   npm run test:e2e:online
//   E2E_URL=http://localhost:4173 E2E_SERVER=http://localhost:2567 npm run test:e2e:online
//
// Needs Playwright with Chromium (see tests/e2e/smoke.mjs).

import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('Playwright is not installed. Run: npm i -D playwright && npx playwright install chromium');
  process.exit(2);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.env.E2E_SHOTS || path.join(ROOT, 'tests/e2e/screenshots');
const HEADLESS_GL = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const pageErrors = [];
let vite = null;
let mp = null;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function startMultiplayer() {
  if (process.env.E2E_SERVER) return process.env.E2E_SERVER.replace(/\/$/, '');
  const port = await freePort();
  mp = spawn(process.execPath, [path.join(ROOT, 'node_modules/tsx/dist/cli.mjs'), 'server/index.ts'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', STATIC_DIR: 'off' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  mp.stdout.on('data', (d) => (log += d));
  mp.stderr.on('data', (d) => (log += d));
  const t0 = Date.now();
  while (!/listening on port/.test(log)) {
    if (Date.now() - t0 > 20000 || mp.exitCode !== null) throw new Error(`multiplayer server did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  return `http://127.0.0.1:${port}`;
}

async function startVite() {
  if (process.env.E2E_URL) return process.env.E2E_URL.replace(/\/$/, '');
  const { createServer } = await import('vite');
  vite = await createServer({ root: ROOT, server: { port: 0, strictPort: false, host: '127.0.0.1' }, logLevel: 'error' });
  await vite.listen();
  return `http://127.0.0.1:${vite.httpServer.address().port}`;
}

async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    console.log(`  PASS  ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    console.log(`  FAIL  ${name}: ${err.message}`);
    throw err;
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const state = (page) => page.evaluate(() => window.__unmatch?.state() ?? null);

async function waitFor(page, pred, what, timeoutMs = 20000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await state(page);
    if (last && pred(last)) return last;
    await page.waitForTimeout(150);
  }
  throw new Error(`timed out waiting for ${what}; last state: ${JSON.stringify(last)}`);
}

const menuButton = (page, label) => page.locator(`#menu button:has-text("${label}")`).first();

async function openPlayer(browser, url, label) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 660 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(`${label}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(`${label} console: ${m.text()}`);
  });
  await page.goto(url);
  await page.waitForFunction(() => !!window.__unmatch?.state(), null, { timeout: 30000 });
  return page;
}

async function setName(page, name) {
  const input = page.locator('#menu input[aria-label="Your name"]');
  await input.fill(name);
  await input.press('Tab');
}

const playerByName = (st, name) => st.roster.find((p) => p.name === name);

async function main() {
  const server = await startMultiplayer();
  const url = await startVite();
  fs.mkdirSync(SHOTS, { recursive: true });
  console.log(`UNMATCH online e2e: client ${url} · server ${server}`);
  const browser = await chromium.launch({ args: HEADLESS_GL });
  let failed = false;
  try {
    await step('with no server at the address, Play Online says so in plain words', async () => {
      // What a page on a static host (e.g. Netlify alone) shows: nothing is listening here.
      const closed = await freePort();
      const ctx = await browser.newContext({ viewport: { width: 1100, height: 660 } });
      const P = await ctx.newPage();
      const unexpected = [];
      P.on('pageerror', (e) => unexpected.push(e.message));
      P.on('console', (m) => {
        // Chromium logs the refused requests themselves; any other error is a real one.
        if (m.type() === 'error' && !/Failed to load resource: net::ERR_CONNECTION_REFUSED/.test(m.text())) unexpected.push(`console: ${m.text()}`);
      });
      await P.goto(`${url}/?server=${encodeURIComponent(`http://127.0.0.1:${closed}`)}`);
      await P.waitForFunction(() => !!window.__unmatch?.state(), null, { timeout: 30000 });
      await menuButton(P, 'Play Online').click();
      await P.waitForSelector('.srv-status.bad', { timeout: 8000 });
      await menuButton(P, 'Find Match').click();
      const err = P.locator('#menu .online .error');
      await err.waitFor({ timeout: 10000 });
      const text = (await err.textContent()) ?? '';
      assert(text.includes(`No multiplayer server is answering at http://127.0.0.1:${closed}`), `unclear error: "${text}"`);
      assert(text.includes('Offline modes still work'), `error does not mention offline play: "${text}"`);
      assert(unexpected.length === 0, `errors:\n${unexpected.join('\n')}`);
      await ctx.close();
    });

    const q = `?server=${encodeURIComponent(server)}`;
    const A = await openPlayer(browser, `${url}/${q}`, 'host');
    let code = '';

    await step('host creates a private room and sees its code', async () => {
      await menuButton(A, 'Play Online').click();
      await A.waitForSelector('#menu.screen-online');
      await A.waitForSelector('.srv-status.ok', { timeout: 8000 });
      await setName(A, 'Alice');
      await menuButton(A, 'Create Room').click();
      await A.waitForSelector('#menu.screen-lobby', { timeout: 10000 });
      code = (await A.locator('.room-code .code').textContent()).trim();
      assert(/^[A-Z2-9]{5}$/.test(code), `bad room code "${code}"`);
      const slots = await A.locator('.lobby-team .slot').allTextContents();
      assert(slots.length === 4, `expected 4 seats in a 2v2, got ${slots.length}`);
      assert(slots.some((t) => t.includes('Alice') && t.includes('HOST')), `host seat missing: ${slots}`);
      await A.screenshot({ path: path.join(SHOTS, 'online-lobby.png') });
    });

    const B = await openPlayer(browser, `${url}/${q}&room=${code}`, 'friend');

    await step('friend opens the invite link and joins by code', async () => {
      await B.waitForSelector('#menu.screen-online');
      const prefilled = await B.locator('#menu input[aria-label="Room code"]').inputValue();
      assert(prefilled === code, `invite code not prefilled (${prefilled})`);
      await setName(B, 'Bob');
      await menuButton(B, 'Join').click();
      await B.waitForSelector('#menu.screen-lobby', { timeout: 10000 });
      await A.waitForFunction(() => [...document.querySelectorAll('.lobby-team .slot')].some((e) => e.textContent.includes('Bob')), null, { timeout: 8000 });
      assert((await B.locator('#menu button:has-text("Start Match")').count()) === 0, 'non-host sees a Start button');
      assert(!B.url().includes('room='), 'invite parameter was not cleared from the URL');
    });

    await step('friend switches teams in the lobby', async () => {
      const bobTeam = () => A.evaluate(() => {
        const el = [...document.querySelectorAll('.lobby-team')].find((t) => t.textContent.includes('Bob'));
        return el ? (el.classList.contains('t0') ? 0 : 1) : -1;
      });
      const before = await bobTeam();
      const target = before === 0 ? 'Join Blaze' : 'Join Azure';
      await menuButton(B, target).click();
      await A.waitForFunction((b) => {
        const el = [...document.querySelectorAll('.lobby-team')].find((t) => t.textContent.includes('Bob'));
        return el && (el.classList.contains('t0') ? 0 : 1) !== b;
      }, before, { timeout: 8000 });
    });

    await step('host starts the match; both browsers drop in', async () => {
      await menuButton(A, 'Start Match').click();
      for (const P of [A, B]) {
        await waitFor(P, (s) => s.appState === 'playing' && s.online?.inMatch && s.players === 4, 'online match on both pages', 15000);
      }
      const sa = await state(A);
      assert(playerByName(sa, 'Bob') && !playerByName(sa, 'Bob').isBot, 'Bob is not a human player on the host');
      assert(sa.roster.filter((p) => p.isBot).length === 2, 'expected two bots filling the empty seats');
    });

    await step('movement replicates between the browsers', async () => {
      await waitFor(A, (s) => s.phase === 'playing', 'kickoff countdown to finish', 12000);
      await waitFor(B, (s) => s.phase === 'playing', 'kickoff on friend', 6000);
      const x0 = playerByName(await state(A), 'Bob').x;
      await B.evaluate(() => {
        window.__unmatch.app.testInput = (inp) => {
          inp.moveX = 1;
          inp.moveZ = 0;
        };
      });
      await B.waitForTimeout(1500);
      const onHost = playerByName(await state(A), 'Bob');
      const onFriend = await state(B);
      assert(Math.abs(onHost.x - x0) > 3, `Bob barely moved on the host's screen (${x0.toFixed(2)} -> ${onHost.x.toFixed(2)})`);
      const own = onFriend.human;
      assert(Math.hypot(own.x - onHost.x, own.z - onHost.z) < 2.5, `friend's prediction far from host view: ${own.x},${own.z} vs ${onHost.x},${onHost.z}`);
      await B.evaluate(() => (window.__unmatch.app.testInput = null));
      await A.screenshot({ path: path.join(SHOTS, 'online-match-host.png') });
      await B.screenshot({ path: path.join(SHOTS, 'online-match-friend.png') });
    });

    await step('HUD shows the connection; pause keeps an online match running', async () => {
      const badge = (await A.locator('.netbadge').textContent()) ?? '';
      assert(/ONLINE · \d+ ms/.test(badge), `connection badge reads "${badge}"`);
      await A.evaluate(() => window.__unmatch.app.pause());
      await A.waitForSelector('#menu.screen-pause');
      assert((await A.locator('#menu button:has-text("Restart")').count()) === 0, 'Restart offered online');
      assert((await A.locator('#menu button:has-text("Leave Room")').count()) === 1, 'Leave Room missing');
      const t1 = (await state(A)).tick;
      await A.waitForTimeout(700);
      const t2 = (await state(A)).tick;
      assert(t2 - t1 > 20, `match froze while paused (${t1} -> ${t2})`);
      await menuButton(A, 'Resume').click();
    });

    await step('leaving hands the seat to a bot and tells the others', async () => {
      // Watch for the toast from now on: it can come and fade while the roster check waits.
      await A.evaluate(() => {
        window.__sawLeft = false;
        const box = document.getElementById('toasts');
        new MutationObserver(() => {
          if (box.textContent.includes('Bob left')) window.__sawLeft = true;
        }).observe(box, { childList: true, subtree: true, characterData: true });
      });
      await B.evaluate(() => window.__unmatch.app.pause());
      await menuButton(B, 'Leave Room').click();
      await B.waitForSelector('#menu.screen-online', { timeout: 8000 });
      await waitFor(A, (s) => !s.roster.some((p) => p.name === 'Bob') && s.roster.filter((p) => p.isBot).length === 3, 'bot takes Bob\'s seat', 8000);
      await A.waitForFunction(() => window.__sawLeft, null, { timeout: 4000 });
    });

    await step('no page errors', async () => {
      assert(pageErrors.length === 0, `page errors:\n${pageErrors.join('\n')}`);
    });
  } catch {
    failed = true;
  } finally {
    await browser.close();
    if (vite) await vite.close();
    if (mp) mp.kill();
  }
  if (pageErrors.length) console.log(`page errors:\n${pageErrors.join('\n')}`);
  console.log(failed ? 'ONLINE E2E FAILED' : 'ONLINE E2E PASSED');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  if (mp) mp.kill();
  process.exit(1);
});
