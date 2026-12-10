// Entry point: capability check, settings, then boot the app behind the loading screen.

import './ui/styles.css';
import { App } from './app';
import { BRAND } from './branding';
import { webglAvailable } from './render/renderer';
import { guessQuality, hasSavedSettings, loadSettings, saveSettings } from './settings';

function setLoader(progress: number, text: string): void {
  const fill = document.querySelector<HTMLElement>('.loader-fill');
  const label = document.querySelector<HTMLElement>('.loader-text');
  if (fill) fill.style.width = `${Math.round(progress * 100)}%`;
  if (label) label.textContent = text;
}

function fatal(msg?: string): void {
  document.getElementById('loader')?.remove();
  const el = document.getElementById('fatal');
  if (!el) return;
  if (msg) el.querySelector('p')!.textContent = msg;
  el.style.display = 'flex';
}

async function boot(): Promise<void> {
  document.title = `${BRAND.name} · Arcade Soccer`;
  // Team colours live in branding.ts; expose them to CSS (goal banner, etc.).
  document.documentElement.style.setProperty('--team0', BRAND.teams[0].ui);
  document.documentElement.style.setProperty('--team1', BRAND.teams[1].ui);
  if (!webglAvailable()) {
    fatal();
    return;
  }
  setLoader(0.15, 'Reading settings…');
  const settings = loadSettings();
  if (!hasSavedSettings()) {
    settings.quality = guessQuality();
    saveSettings(settings);
  }
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const ui = document.getElementById('ui') as HTMLElement;
  // Yield so the loader paints before the heavier procedural build.
  await new Promise((r) => requestAnimationFrame(() => r(null)));
  setLoader(0.4, 'Building the arena…');
  await new Promise((r) => setTimeout(r, 0));
  let app: App;
  try {
    app = new App(canvas, ui, settings);
    setLoader(0.75, 'Warming up…');
    await new Promise((r) => setTimeout(r, 0));
    app.startAttract();
  } catch (err) {
    console.error(err);
    fatal('Something went wrong while starting the game. Reload the page to try again.');
    return;
  }
  setLoader(1, 'Ready');
  app.start();
  const loader = document.getElementById('loader');
  if (loader) {
    loader.classList.add('done');
    setTimeout(() => loader.remove(), 600);
  }
  // Debug/test hook (read-only state + input override). Contains no secrets.
  (window as unknown as { __unmatch: unknown }).__unmatch = {
    app,
    state: () => {
      const s = app.session;
      if (!s) return null;
      const w = s.world;
      const me = s.humanId >= 0 ? w.players[s.humanId] : undefined;
      return {
        appState: app.state,
        menu: app.menu.current,
        phase: w.match.phase,
        score: [...w.match.score],
        clock: w.match.clock,
        tick: w.tick,
        players: w.players.length,
        human: me ? { x: me.pos.x, y: me.pos.y, z: me.pos.z, action: me.action, isGK: me.isGK, stamina: me.stamina } : null,
        ball: { x: w.ball.pos.x, y: w.ball.pos.y, z: w.ball.pos.z, owner: w.ball.owner },
        humanId: s.humanId,
        roster: w.players.map((p) => ({ name: p.name, team: p.team, isBot: p.isBot, x: p.pos.x, z: p.pos.z })),
        sounds: app.audio.loadedSamples(),
        online: app.net
          ? { code: app.net.code, phase: app.net.lobby?.phase ?? null, sessionId: app.net.sessionId, dropped: app.net.dropped, ping: app.net.ping, inMatch: s.online }
          : null,
      };
    },
  };
}

void boot();
