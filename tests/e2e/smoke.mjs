#!/usr/bin/env node
// End-to-end smoke test: boots the real game in headless Chromium and drives it through
// the UI the way a player would (menus, recorded sounds loading, free play goal, full match
// to the results screen, rematch, pause, settings, key rebinding, a Bot Ladder win and
// forfeit, and the touch-screen controls). Fails on any uncaught page error.
//
//   npm run test:e2e                         starts its own Vite dev server on a free port
//   E2E_URL=http://localhost:4173 npm run test:e2e   tests a running server (e.g. vite preview)
//
// Needs Playwright with Chromium (`npm i -D playwright && npx playwright install chromium`).
// It is not a package dependency because many dev machines/CI images already ship one.
// The game exposes `window.__unmatch` (state + an input override hook). The test reads
// state and steers the human through the normal input path. The one shortcut: the
// full-time step jumps the clock (and sets a two-goal lead to skip golden goal), because it
// tests the end-of-match flow, not five minutes of play.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('Playwright is not installed. Run: npm i -D playwright && npx playwright install chromium');
  process.exit(2);
}

const HEADLESS_GL = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const results = [];
const pageErrors = [];
let server = null;

async function startServer() {
  if (process.env.E2E_URL) return process.env.E2E_URL.replace(/\/$/, '');
  const { createServer } = await import('vite');
  server = await createServer({ server: { port: 0, strictPort: false, host: '127.0.0.1' }, logLevel: 'error' });
  await server.listen();
  const addr = server.httpServer.address();
  return `http://127.0.0.1:${addr.port}`;
}

async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  PASS  ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - t0, err });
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

async function main() {
  const url = await startServer();
  console.log(`UNMATCH e2e smoke against ${url}`);
  const browser = await chromium.launch({ args: HEADLESS_GL });
  const page = await browser.newPage({ viewport: { width: 1100, height: 660 } });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(`console: ${m.text()}`);
  });

  try {
    await step('boots to the main menu with a live attract match', async () => {
      await page.goto(url, { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__unmatch, null, { timeout: 30000 });
      const a = await waitFor(page, (s) => s.appState === 'menu' && s.menu === 'main', 'main menu');
      await page.waitForTimeout(1200);
      const b = await state(page);
      assert(b.tick > a.tick, `attract sim is not advancing (${a.tick} -> ${b.tick})`);
      assert(await menuButton(page, 'Quick Match').isVisible(), 'Quick Match button missing');
      assert((await page.locator('#fatal').isVisible()) === false, 'fatal screen is showing');
    });

    await step('controls guide opens and returns', async () => {
      await menuButton(page, 'Controls').click();
      await page.locator('#menu h2:has-text("Controls")').waitFor();
      const rows = await page.locator('#menu .guide .g-row').count();
      assert(rows >= 15, `controls guide has only ${rows} rows`);
      await menuButton(page, 'Back').click();
      await waitFor(page, (s) => s.menu === 'main', 'back to main');
    });

    await step('recorded sounds load and decode after the first click', async () => {
      // The Controls click above unlocked audio, which starts loading public/sfx/.
      const s = await waitFor(page, (st) => (st.sounds?.length ?? 0) === 5, 'all five sample groups', 15000);
      assert(['kick', 'touch', 'bounce', 'wall', 'crowd'].every((k) => s.sounds.includes(k)), `loaded: ${s.sounds}`);
      // Record which samples actually play from here on.
      await page.evaluate(() => {
        const audio = window.__unmatch.app.audio;
        const orig = audio.sample.bind(audio);
        window.__played = [];
        audio.sample = (name, ...rest) => {
          const ok = orig(name, ...rest);
          if (ok) window.__played.push(name);
          return ok;
        };
      });
    });

    await step('free play: ball at feet, charged shot scores in the empty net', async () => {
      await menuButton(page, 'Free Play').click();
      await menuButton(page, 'Empty net').click();
      await menuButton(page, 'Start').click();
      await waitFor(page, (s) => s.appState === 'playing' && s.phase === 'freeplay', 'free play running');
      // Put the player 13 m out facing the far goal, drop the ball, then hold + release
      // shoot with the aim ray on the goal mouth, through the same input path as the mouse.
      await page.evaluate(() => {
        const app = window.__unmatch.app;
        const s = app.session;
        const w = s.world;
        const p = w.players[s.humanId];
        p.pos.x = 0;
        p.pos.z = w.arena.halfL - 13;
        p.vel.x = p.vel.z = 0;
        p.yaw = 0;
        s.practiceBall();
        let t = 0;
        app.testInput = (inp, world) => {
          const me = world.players[s.humanId];
          const tx = 0.8, ty = 1.0, tz = world.arena.halfL;
          inp.moveX = 0;
          inp.moveZ = 0;
          inp.aimOX = me.pos.x;
          inp.aimOY = me.pos.y + 1.7;
          inp.aimOZ = me.pos.z;
          const dx = tx - inp.aimOX, dy = ty - inp.aimOY, dz = tz - inp.aimOZ;
          const l = Math.hypot(dx, dy, dz);
          inp.aimDX = dx / l;
          inp.aimDY = dy / l;
          inp.aimDZ = dz / l;
          const owned = world.ball.owner === me.id;
          if (!owned && t === 0) {
            // Walk onto the ball first.
            inp.moveX = world.ball.pos.x - me.pos.x;
            inp.moveZ = world.ball.pos.z - me.pos.z;
            const m = Math.hypot(inp.moveX, inp.moveZ) || 1;
            inp.moveX /= m;
            inp.moveZ /= m;
            inp.buttons = 0;
            return;
          }
          t++;
          inp.buttons = t < 28 ? 2 /* BTN.SHOOT */ : 0;
        };
      });
      await waitFor(page, (s) => s.score[0] >= 1, 'a free play goal', 15000);
      await page.evaluate(() => (window.__unmatch.app.testInput = () => {}));
      // The goal banner cuts in front of anything else (e.g. the FREE PLAY intro).
      await page.waitForFunction(() => /GOAL/.test(document.querySelector('.banner.show .big')?.textContent ?? ''), null, { timeout: 3000 })
        .catch(() => { throw new Error('no GOAL banner within 3 s of scoring'); });
      const played = await page.evaluate(() => window.__played);
      assert(played.includes('kick'), `the shot did not play a recorded kick (played: ${played.join(', ') || 'nothing'})`);
    });

    await step('pause menu via Esc, then quit to main menu', async () => {
      await page.waitForTimeout(400);
      await page.keyboard.press('Escape');
      await waitFor(page, (s) => s.appState === 'paused' && s.menu === 'pause', 'pause menu');
      await menuButton(page, 'Resume').click();
      await waitFor(page, (s) => s.appState === 'playing', 'resumed');
      await page.keyboard.press('Escape');
      await waitFor(page, (s) => s.appState === 'paused', 'paused again');
      await menuButton(page, 'Quit').click();
      await waitFor(page, (s) => s.appState === 'menu' && s.menu === 'main', 'main menu after quit');
    });

    await step('bot match 1v1: kickoff countdown, then live play with a running clock', async () => {
      await menuButton(page, 'Bot Match').click();
      await menuButton(page, '1v1').click();
      await menuButton(page, 'Rookie').click();
      await menuButton(page, '3 min').click();
      await menuButton(page, 'Kick Off').click();
      const k = await waitFor(page, (s) => s.appState === 'playing' && s.players === 2, '1v1 session');
      assert(k.phase === 'kickoff', `expected kickoff phase, got ${k.phase}`);
      // The countdown itself carries the matchup line; no separate banner may delay it.
      const cd = await page.waitForFunction(() => {
        const big = document.querySelector('.banner.show .big')?.textContent ?? '';
        const sub = document.querySelector('.banner.show .sub')?.textContent ?? '';
        return /^[123]$/.test(big) ? { big, sub } : null;
      }, null, { timeout: 4000 }).then((h) => h.jsonValue()).catch(() => null);
      assert(cd, 'no countdown number shown during kickoff');
      assert(/ vs /.test(cd.sub), `countdown is missing the matchup line (sub: "${cd.sub}")`);
      await page.evaluate(() => (window.__unmatch.app.testInput = () => {}));
      const p = await waitFor(page, (s) => s.phase === 'playing', 'play after kickoff', 15000);
      await page.waitForTimeout(1500);
      const q = await state(page);
      assert(q.clock < p.clock, `clock is not running (${p.clock} -> ${q.clock})`);
    });

    await step('match runs to full time and shows the results screen', async () => {
      // Jump the clock to the last seconds; the sim then ends the match by itself (or goes
      // to golden goal, in which case we force a decision by scoring for the human).
      await page.evaluate(() => {
        const w = window.__unmatch.app.session.world;
        w.match.clock = Math.min(w.match.clock, 1.5);
        // Two clear goals, so a late bot goal can't send it to golden goal.
        w.match.score[0] = w.match.score[1] + 2;
      });
      // Allow for one more goal celebration + kickoff in a slow software-rendered browser.
      await waitFor(page, (s) => s.phase === 'ended', 'match end', 30000);
      await waitFor(page, (s) => s.appState === 'results' && s.menu === 'results', 'results screen', 10000);
      const text = await page.locator('#menu').innerText();
      assert(/VICTORY|DEFEAT|DRAW/.test(text), 'results title missing');
      assert(/Player/.test(text) && /Pass/.test(text), 'stats table missing');
    });

    await step('rematch starts a fresh match with the same setup', async () => {
      await menuButton(page, 'Rematch').click();
      const s = await waitFor(page, (st) => st.appState === 'playing' && st.phase === 'kickoff', 'rematch kickoff');
      assert(s.players === 2 && s.score[0] === 0 && s.score[1] === 0, `bad rematch state ${JSON.stringify(s)}`);
      await page.keyboard.press('Escape');
      await waitFor(page, (st) => st.appState === 'paused', 'paused');
      await menuButton(page, 'Quit').click();
      await waitFor(page, (st) => st.menu === 'main', 'main menu');
    });

    await step('settings: quality switch rebuilds the arena without errors', async () => {
      await menuButton(page, 'Settings').click();
      await page.locator('#menu .tabs button:has-text("Graphics")').click();
      const before = await page.evaluate(() => window.__unmatch.app.renderer.preset);
      const target = before === 'low' ? 'High' : 'Low';
      await menuButton(page, target).click();
      await page.waitForTimeout(600);
      const after = await page.evaluate(() => ({
        preset: window.__unmatch.app.renderer.preset,
        shadows: window.__unmatch.app.renderer.gl.shadowMap.enabled,
        saved: JSON.parse(localStorage.getItem('unmatch.settings.v1') || '{}').quality,
      }));
      assert(after.preset === target.toLowerCase(), `preset did not change (${JSON.stringify(after)})`);
      assert(after.saved === target.toLowerCase(), 'quality was not saved');
      assert(after.shadows === (target === 'High'), 'shadow setting does not match the preset');
      await menuButton(page, before[0].toUpperCase() + before.slice(1)).click();
    });

    await step('controls: Simple by default, rebinding saves and resets, Advanced shows every action', async () => {
      await page.locator('#menu .tabs button:has-text("Controls")').click();
      const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('unmatch.settings.v1') || '{}'));
      assert(await page.locator('#menu .set-row', { hasText: 'Control style' }).count() === 1, 'no control style setting');
      assert(await page.locator('#menu .set-row', { hasText: 'Lob pass' }).count() === 0, 'Simple scheme should hide the separate lob key');
      const row = page.locator('#menu .set-row').filter({ has: page.locator('.set-label', { hasText: /^Surge$/ }) }).first();
      await row.locator('button.bind').first().click();
      await page.keyboard.press('KeyG');
      await page.waitForTimeout(200);
      let st = await saved();
      assert(st.bindings?.push?.[0] === 'KeyG', `surge binding not saved: ${JSON.stringify(st.bindings?.push)}`);
      await menuButton(page, 'Reset to defaults').click();
      st = await saved();
      assert(st.bindings?.push?.[0] === 'KeyE', `reset did not restore surge: ${JSON.stringify(st.bindings?.push)}`);
      await menuButton(page, 'Advanced').click();
      st = await saved();
      assert(st.controlScheme === 'advanced', 'advanced scheme not saved');
      assert(await page.locator('#menu .set-row', { hasText: 'Lob pass' }).count() === 1, 'Advanced scheme should list the lob key');
      await menuButton(page, 'Simple').click();
      st = await saved();
      assert(st.controlScheme === 'simple', 'simple scheme not restored');
      await menuButton(page, 'Back').click();
      await waitFor(page, (s) => s.menu === 'main', 'main menu');
    });

    await step('bot ladder: a win earns RP, a forfeit costs RP, both saved in the browser', async () => {
      const ladder = () => page.evaluate(() => JSON.parse(localStorage.getItem('unmatch.ladder.v1') || 'null'));
      await menuButton(page, 'Bot Ladder').click();
      await waitFor(page, (s) => s.menu === 'ladder', 'ladder screen');
      assert(/Bronze III/.test(await page.locator('#menu').innerText()), 'a fresh ladder should start at Bronze III');
      await menuButton(page, '1v1').click();
      await menuButton(page, 'Play Ladder Match').click();
      await waitFor(page, (s) => s.appState === 'playing' && s.players === 2, 'ladder match');
      const opts = await page.evaluate(() => window.__unmatch.app.session.opts.ladder);
      assert(opts && opts.skill === 0, `ladder match should use Bronze III bots: ${JSON.stringify(opts)}`);
      assert((await ladder())?.pending, 'match start should be recorded so quitting can count as a forfeit');
      await page.evaluate(() => (window.__unmatch.app.testInput = () => {}));
      await waitFor(page, (s) => s.phase === 'playing', 'play after kickoff', 15000);
      await page.evaluate(() => {
        const a = window.__unmatch.app;
        const w = a.session.world;
        const t = w.players[a.session.humanId].team;
        w.match.clock = Math.min(w.match.clock, 1.5);
        w.match.score[t] = w.match.score[1 - t] + 2;
      });
      await waitFor(page, (s) => s.appState === 'results' && s.menu === 'results', 'results screen', 30000);
      const won = await ladder();
      assert(won.wins === 1 && won.points >= 30 && !won.pending, `win not recorded: ${JSON.stringify(won)}`);
      assert((await page.locator('#menu .ladder-panel').innerText()).includes(`+${won.points}`), 'results should show the RP gained');
      await menuButton(page, 'Next Match').click();
      await waitFor(page, (s) => s.appState === 'playing', 'next ladder match');
      await page.keyboard.press('Escape');
      await waitFor(page, (s) => s.appState === 'paused', 'paused');
      assert((await menuButton(page, 'Restart').count()) === 0, 'a ladder match must not offer Restart');
      await menuButton(page, 'Forfeit Match').click();
      assert((await ladder()).losses === 0, 'the first tap on Forfeit must only ask');
      await menuButton(page, 'Tap again to forfeit').click();
      await waitFor(page, (s) => s.menu === 'main', 'main menu');
      const lost = await ladder();
      assert(lost.losses === 1 && lost.points === won.points - 17 && !lost.pending, `forfeit not charged: ${JSON.stringify(lost)}`);
      await page.evaluate(() => (window.__unmatch.app.testInput = null));
    });

    await step('touch screen: auto picks the on-screen controls, the joystick moves, Legacy turns them off', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1100, height: 660 }, hasTouch: true });
      const tp = await ctx.newPage();
      tp.on('pageerror', (e) => pageErrors.push(`touch page: ${e.message}`));
      try {
        await tp.goto(url, { waitUntil: 'load' });
        await tp.waitForFunction(() => !!window.__unmatch, null, { timeout: 30000 });
        await waitFor(tp, (s) => s.appState === 'menu' && s.menu === 'main', 'main menu (touch)');
        assert((await tp.evaluate(() => window.__unmatch.app.controlStyle)) === 'touch', 'a touch screen should get the touch controls');
        await menuButton(tp, 'Free Play').tap();
        await menuButton(tp, 'Start').tap();
        await waitFor(tp, (s) => s.appState === 'playing', 'free play (touch)');
        await tp.waitForTimeout(400);
        assert(await tp.locator('.touch-ui').isVisible(), 'on-screen controls are not showing');
        assert(!(await tp.locator('.click-to-play').isVisible()), 'touch play must not ask for a mouse click');
        const z0 = await tp.evaluate(() => window.__unmatch.app.session.world.players[window.__unmatch.app.session.humanId].pos.z);
        const cdp = await ctx.newCDPSession(tp);
        const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1, radiusX: 6, radiusY: 6, force: 1 })) });
        await touch('touchStart', [[180, 480]]);
        for (let i = 1; i <= 6; i++) await touch('touchMove', [[180, 480 - i * 12]]);
        await tp.waitForTimeout(800);
        await touch('touchEnd', []);
        const z1 = await tp.evaluate(() => window.__unmatch.app.session.world.players[window.__unmatch.app.session.humanId].pos.z);
        assert(Math.abs(z1 - z0) > 2, `joystick did not move the player (${z0.toFixed(2)} -> ${z1.toFixed(2)})`);
        await tp.locator('.touch-ui .t-pause').tap();
        await waitFor(tp, (s) => s.appState === 'paused', 'paused by the on-screen button');
        await menuButton(tp, 'Settings').tap();
        await tp.locator('#menu .tabs button:has-text("Controls")').tap();
        await menuButton(tp, 'Revert to legacy controls').tap();
        const saved = await tp.evaluate(() => JSON.parse(localStorage.getItem('unmatch.settings.v1') || '{}').controlStyle);
        assert(saved === 'legacy', `legacy choice not saved (${saved})`);
        assert((await tp.evaluate(() => window.__unmatch.app.input.scheme)) === 'simple', 'legacy should bring back the classic keys');
      } finally {
        await ctx.close();
      }
    });

    await step('no uncaught page errors', async () => {
      assert(pageErrors.length === 0, `page errors:\n    ${pageErrors.join('\n    ')}`);
    });
  } catch {
    // Already reported by step(); fall through to the summary.
  } finally {
    await browser.close();
    if (server) await server.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} steps passed`);
  if (pageErrors.length && failed.length) console.log(`page errors seen:\n  ${pageErrors.join('\n  ')}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
