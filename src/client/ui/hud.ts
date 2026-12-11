// In-match HUD (DOM overlay): scoreboard + clock, possession bar, crosshair with charge
// ring, player card with stamina, event banners, contextual control hints, name tags,
// off-screen ball arrow and an optional FPS counter.

import { MOVE, type PlayerState, type World } from '../../sim';
import { BRAND } from '../branding';
import { codeLabel, type ActionName, type Bindings, type ControlScheme } from '../input/bindings';
import { formatClock, h, setStyle, setText, show } from './dom';

export interface ScreenPoint {
  x: number;
  y: number;
  /** In front of the camera. */
  front: boolean;
}

export interface HudFrame {
  world: World;
  humanId: number;
  fps: number;
  showFps: boolean;
  nameTags: boolean;
  project: (x: number, y: number, z: number) => ScreenPoint;
  width: number;
  height: number;
  freeplay: boolean;
  ballCam: boolean;
  gamepad: boolean;
  /** Online matches only: round-trip time and whether the connection is being restored. */
  net?: { ping: number; reconnecting: boolean } | null;
  /** Teammate the pass assist would pick from the current aim (-1: none). */
  passTarget?: number;
  /** Keeper Practice tally, when the drill is running. */
  drill?: { round: number; saves: number; goals: number } | null;
}

const RING_LEN = 2 * Math.PI * 21;

export class Hud {
  readonly root: HTMLElement;
  private readonly score0: HTMLElement;
  private readonly score1: HTMLElement;
  private readonly clock: HTMLElement;
  private readonly ot: HTMLElement;
  private readonly poss0: HTMLElement;
  private readonly crosshair: HTMLElement;
  private readonly ring: SVGCircleElement;
  private readonly bannerEl: HTMLElement;
  private readonly practiceFree: HTMLElement;
  private readonly practiceDrill: HTMLElement;
  private readonly drillShot: HTMLElement;
  private readonly drillTally: HTMLElement;
  private readonly bannerBig: HTMLElement;
  private readonly bannerSub: HTMLElement;
  private readonly card: HTMLElement;
  private readonly cardName: HTMLElement;
  private readonly cardRole: HTMLElement;
  private readonly stamina: HTMLElement;
  private readonly staminaWrap: HTMLElement;
  private readonly surgeWrap: HTMLElement;
  private readonly surgeFill: HTMLElement;
  private readonly hints: HTMLElement;
  private readonly arrow: HTMLElement;
  private readonly tags: HTMLElement;
  private readonly tagEls: HTMLElement[] = [];
  private readonly fpsEl: HTMLElement;
  private readonly practice: HTMLElement;
  private readonly camTag: HTMLElement;
  private readonly help: HTMLElement;
  private readonly netEl: HTMLElement;
  private readonly reconnectEl: HTMLElement;
  private bannerUntil = 0;
  private bannerQueue: { big: string; sub: string; cls: string; ms: number }[] = [];
  private bindings: Bindings;
  private scheme: ControlScheme = 'simple';
  private hintKey = '';
  helpVisible = false;

  constructor(parent: HTMLElement, bindings: Bindings) {
    this.bindings = bindings;
    const t0 = BRAND.teams[0];
    const t1 = BRAND.teams[1];
    this.score0 = h('span', { class: 'tscore' }, '0');
    this.score1 = h('span', { class: 'tscore' }, '0');
    this.clock = h('div', { class: 'clock' }, '5:00');
    this.ot = h('div', { class: 'ot' }, 'GOLDEN GOAL');
    this.poss0 = h('div', { class: 'p0' });
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '-26 -26 52 52');
    svg.setAttribute('class', 'ring');
    const bg = document.createElementNS(svgNS, 'circle');
    bg.setAttribute('r', '21');
    bg.setAttribute('class', 'ring-bg');
    this.ring = document.createElementNS(svgNS, 'circle');
    this.ring.setAttribute('r', '21');
    this.ring.setAttribute('class', 'ring-fg');
    this.ring.setAttribute('stroke-dasharray', `0 ${RING_LEN}`);
    svg.append(bg, this.ring);
    this.crosshair = h('div', { class: 'crosshair' }, h('div', { class: 'dot' }), h('div', { class: 'curl-tag' }, 'CURVE'));
    this.crosshair.append(svg);
    this.bannerBig = h('div', { class: 'big' });
    this.bannerSub = h('div', { class: 'sub' });
    this.bannerEl = h('div', { class: 'banner' }, this.bannerBig, this.bannerSub);
    this.cardName = h('div', { class: 'name' });
    this.cardRole = h('div', { class: 'role' });
    this.stamina = h('div', { class: 'fill' });
    this.staminaWrap = h('div', { class: 'stamina' }, this.stamina);
    this.surgeFill = h('div', { class: 'fill' });
    this.surgeWrap = h('div', { class: 'surge' }, h('span', { class: 'label' }, 'SURGE'), h('div', { class: 'meter' }, this.surgeFill));
    this.card = h('div', { class: 'card' }, this.cardName, this.cardRole, this.staminaWrap, this.surgeWrap);
    this.hints = h('div', { class: 'hints' });
    this.arrow = h('div', { class: 'ball-arrow' });
    this.tags = h('div', { class: 'tags' });
    this.fpsEl = h('div', { class: 'fps' });
    this.camTag = h('div', { class: 'camtag' }, 'BALL CAM');
    this.practiceFree = h(
      'div',
      {},
      h('b', {}, 'FREE PLAY'),
      h('span', { class: 'kb' }, 'B  ball to feet'),
      h('span', { class: 'kb' }, 'N  cross to volley'),
      h('span', { class: 'kb' }, 'H  controls'),
      h('span', { class: 'kb' }, 'Esc  menu'),
      h('span', { class: 'tc' }, 'BALL / CROSS buttons, top left'),
    );
    this.drillShot = h('span', {});
    this.drillTally = h('span', { class: 'tally' });
    this.practiceDrill = h(
      'div',
      {},
      h('b', {}, 'KEEPER PRACTICE'),
      this.drillShot,
      this.drillTally,
      h('span', { class: 'kb' }, 'H  controls'),
      h('span', { class: 'kb' }, 'Esc  menu'),
    );
    this.practice = h('div', { class: 'practice' }, this.practiceFree, this.practiceDrill);
    this.help = h('div', { class: 'help-overlay' });
    this.netEl = h('div', { class: 'netbadge' });
    this.reconnectEl = h('div', { class: 'reconnecting' }, h('span', { class: 'spinner' }, 'Connection lost · reconnecting'));
    this.root = h(
      'div',
      { id: 'hud' },
      h(
        'div',
        { class: 'scoreboard' },
        h('div', { class: 'team t0', style: `--tc:${t0.ui}` }, h('span', { class: 'tname' }, t0.short), this.score0),
        h('div', { class: 'mid' }, this.clock, this.ot),
        h('div', { class: 'team t1', style: `--tc:${t1.ui}` }, this.score1, h('span', { class: 'tname' }, t1.short)),
      ),
      h('div', { class: 'possession', style: `--c0:${t0.ui};--c1:${t1.ui}` }, this.poss0),
      this.crosshair,
      this.bannerEl,
      this.card,
      this.hints,
      this.arrow,
      this.tags,
      this.fpsEl,
      this.camTag,
      this.practice,
      this.help,
      this.netEl,
      this.reconnectEl,
    );
    parent.append(this.root);
    this.setControls(bindings, 'simple');
  }

  setControls(b: Bindings, scheme: ControlScheme): void {
    this.bindings = b;
    this.scheme = scheme;
    this.hintKey = '';
    const k = (a: ActionName): string => b[a].map(codeLabel).join(' / ') || 'unbound';
    const rows: [string, string][] =
      scheme === 'touchpad'
        ? [
            ['Move', `${k('forward')} ${k('left')} ${k('back')} ${k('right')}`],
            ['Camera', `${k('lookLeft')} ${k('lookRight')} ${k('lookUp')} ${k('lookDown')} · trackpad · two-finger swipe`],
            ['Shoot / tackle (hold to charge)', k('shoot')],
            ['Pass (hold with the ball = lob)', k('pass')],
            ['Curve: press Pass while charging', k('pass')],
            ['Sprint', k('sprint')],
            ['Jump / flick · in the air: jump kick', k('jump')],
            ['Slide / keeper dive · with ball: rainbow', k('slide')],
            ['Surge · with the ball: push it ahead', k('push')],
            ['Stance · with the ball: close control', k('stance')],
            ['Ball camera', k('ballCam')],
          ]
        : scheme === 'simple'
        ? [
            ['Move', `${k('forward')} ${k('left')} ${k('back')} ${k('right')}`],
            ['Shoot / tackle (hold to charge)', k('shoot')],
            ['Curve the shot (hold while charging)', k('pass')],
            ['Pass (hold with the ball = lob)', k('pass')],
            ['Sprint', k('sprint')],
            ['Jump / flick · in the air: jump kick', k('jump')],
            ['Slide / keeper dive · with ball: rainbow', k('slide')],
            ['Surge · with the ball: push it ahead and surge after it', k('push')],
            ['Stance · with the ball: close control', k('stance')],
            ['Ball camera', k('ballCam')],
          ]
        : [
            ['Move', `${k('forward')} ${k('left')} ${k('back')} ${k('right')}`],
            ['Shoot / tackle (hold)', k('shoot')],
            ['Curve the shot (hold while charging)', k('pass')],
            ['Pass (hold = driven)', k('pass')],
            ['Lob pass', k('lob')],
            ['Push ball', k('push')],
            ['Jump / flick', k('jump')],
            ['Sprint', k('sprint')],
            ['Slide tackle · with ball: rainbow flick', k('slide')],
            ['Stance · with the ball: close control', k('stance')],
            ['Dive', k('dive')],
            ['Surge', k('dash')],
            ['Ball camera', k('ballCam')],
          ];
    this.help.replaceChildren(
      h('h3', {}, scheme === 'touchpad' ? 'Controls (Touch & touchpad)' : scheme === 'simple' ? 'Controls (Simple)' : 'Controls (Advanced)'),
      ...rows.map(([a, c]) => h('div', { class: 'row' }, h('span', {}, a), h('kbd', {}, c))),
      h('p', {}, 'Press H to hide · switch style in Settings → Controls'),
    );
  }

  setVisible(on: boolean): void {
    show(this.root, on);
  }

  /** On-screen touch controls are showing: move the card out of the joystick's way. */
  setTouchMode(on: boolean): void {
    this.root.classList.toggle('touch', on);
  }

  banner(big: string, sub = '', cls = 'info', ms = 1600): void {
    // Countdown and goal banners must show the moment they happen: they cut off the current
    // banner and drop anything still queued (a stale POST! or SAVE! is not worth the delay).
    if (cls.startsWith('count') || cls.startsWith('goal')) {
      this.bannerQueue.length = 0;
      this.bannerUntil = 0;
    }
    this.bannerQueue.push({ big, sub, cls, ms });
  }

  clearBanners(): void {
    this.bannerQueue.length = 0;
    this.bannerUntil = 0;
    this.bannerEl.className = 'banner';
  }

  private key(a: ActionName): string {
    const c = this.bindings[a][0];
    if (!c) return '?';
    if (c === 'Mouse0') return 'LMB';
    if (c === 'Mouse1') return 'MMB';
    if (c === 'Mouse2') return 'RMB';
    return codeLabel(c).replace('Left ', 'L').replace('Right ', 'R');
  }

  private updateHints(w: World, me: PlayerState | undefined, gamepad: boolean): void {
    let key = 'none';
    if (!me || (w.match.phase !== 'playing' && w.match.phase !== 'freeplay')) key = 'none';
    else if (w.ball.owner === me.id && w.ball.held) key = 'hold';
    else if (w.ball.owner === me.id) key = 'ball';
    else if (w.ball.owner >= 0 && w.players[w.ball.owner]!.team !== me.team) key = me.isGK ? 'gkdef' : 'def';
    else key = me.isGK ? 'gk' : 'free';
    const full = key + (gamepad ? ':pad' : '');
    if (full === this.hintKey) return;
    this.hintKey = full;
    const k = (a: ActionName): string => this.key(a);
    const simple = this.scheme !== 'advanced';
    const padSimple: Record<string, string> = {
      ball: 'RT shoot (+RB: curve) · RB pass · X surge · LB close control · A flick · B rainbow',
      hold: 'RT punt · RB throw',
      def: 'RT tackle · B slide · X surge · LB stance',
      gkdef: 'Stick sideways + B: dive · stick up + B: smother · B alone: jump catch · RT tackle',
      gk: 'Stick sideways + B: dive · stick up + B: smother · B alone: jump catch · RT clear',
      free: 'RT volley / header · RB first-time pass · A jump (+RT: jump kick)',
    };
    const kbSimple: Record<string, string> = {
      ball: `${k('shoot')} shoot (+${k('pass')}: curve) · ${k('pass')} pass · ${k('push')} surge · ${k('stance')} close control · ${k('jump')} flick · ${k('slide')} rainbow`,
      hold: `${k('shoot')} punt · ${k('pass')} throw`,
      def: `${k('shoot')} tackle · ${k('slide')} slide · ${k('push')} surge · ${k('stance')} stance`,
      gkdef: `${k('left')}/${k('right')} shuffle · ${k('left')}/${k('right')} + ${k('slide')} dive · ${k('forward')} + ${k('slide')} smother · ${k('slide')} alone: jump catch · ${k('shoot')} tackle`,
      gk: `${k('left')}/${k('right')} shuffle · ${k('left')}/${k('right')} + ${k('slide')} dive · ${k('forward')} + ${k('slide')} smother · ${k('slide')} alone: jump catch · ${k('shoot')} clear`,
      free: `${k('shoot')} volley / header · ${k('pass')} first-time pass · ${k('jump')} jump (+${k('shoot')}: jump kick)`,
    };
    const pad: Record<string, string> = {
      ball: 'RT shoot (+RB: curve) · RB pass · LB lob · X push · A flick · B rainbow',
      hold: 'RT punt · RB throw',
      def: 'RT tackle · B slide · LB stance · D-pad down surge',
      gkdef: 'Stick + Y: dive / smother · Y alone: jump catch · RT tackle',
      gk: 'Stick + Y: dive / smother · Y alone: jump catch · RT volley/clear',
      free: 'RT volley / header · RB first-time pass · A jump',
    };
    const kb: Record<string, string> = {
      ball: `${k('shoot')} shoot (+${k('pass')}: curve) · ${k('pass')} pass · ${k('lob')} lob · ${k('push')} push · ${k('stance')} close control · ${k('jump')} flick · ${k('slide')} rainbow`,
      hold: `${k('shoot')} punt · ${k('pass')} throw`,
      def: `${k('shoot')} tackle · ${k('slide')} slide · ${k('stance')} stance · ${k('dash')} surge`,
      gkdef: `${k('left')}/${k('right')} shuffle · ${k('left')}/${k('right')} + ${k('dive')} dive · ${k('forward')} + ${k('dive')} smother · ${k('dive')} alone: jump catch · ${k('shoot')} tackle`,
      gk: `${k('left')}/${k('right')} shuffle · ${k('left')}/${k('right')} + ${k('dive')} dive · ${k('forward')} + ${k('dive')} smother · ${k('dive')} alone: jump catch · ${k('shoot')} volley/clear`,
      free: `${k('shoot')} volley / header · ${k('pass')} first-time pass · ${k('jump')} jump`,
    };
    const table = simple ? (gamepad ? padSimple : kbSimple) : gamepad ? pad : kb;
    const text = key === 'none' ? '' : table[key] ?? '';
    setText(this.hints, text);
  }

  update(f: HudFrame, now: number): void {
    const w = f.world;
    const m = w.match;
    const me = f.humanId >= 0 ? w.players[f.humanId] : undefined;

    setText(this.score0, String(m.score[0]));
    setText(this.score1, String(m.score[1]));
    setText(this.clock, f.freeplay ? 'PRACTICE' : m.overtime ? `+${formatClock(m.clock)}` : formatClock(m.clock));
    show(this.ot, m.overtime);
    const pt = m.possession[0] + m.possession[1];
    setStyle(this.poss0, 'width', `${pt > 0 ? Math.round((m.possession[0] / pt) * 100) : 50}%`);

    // Crosshair + charge ring.
    if (me && me.chargeKind !== 'none') {
      const c = me.charge;
      this.ring.setAttribute('stroke-dasharray', `${(c * RING_LEN).toFixed(1)} ${RING_LEN}`);
      this.crosshair.dataset.kind = me.chargeKind;
      this.crosshair.classList.toggle('full', c >= 0.999);
      this.crosshair.classList.toggle('curl', me.chargeKind === 'shoot' && me.curl > 0);
    } else if (this.crosshair.dataset.kind !== '') {
      this.ring.setAttribute('stroke-dasharray', `0 ${RING_LEN}`);
      this.crosshair.dataset.kind = '';
      this.crosshair.classList.remove('full', 'curl');
    }
    show(this.crosshair, !!me && (m.phase === 'playing' || m.phase === 'freeplay' || m.phase === 'kickoff'));

    // Player card.
    if (me) {
      setText(this.cardName, `${me.number} · ${me.name}`);
      setText(this.cardRole, me.isGK ? 'GOALKEEPER' : w.ball.owner === me.id ? 'IN POSSESSION' : '');
      setStyle(this.stamina, 'width', `${Math.round(me.stamina * 100)}%`);
      this.staminaWrap.classList.toggle('low', me.exhausted || me.stamina < 0.2);
      // Surge: fills while cooling down, glows when ready, flares while active.
      const cool = MOVE.surgeCooldown > 0 ? Math.min(1, Math.max(0, 1 - me.cdSurge / MOVE.surgeCooldown)) : 1;
      setStyle(this.surgeFill, 'width', `${Math.round(cool * 100)}%`);
      this.surgeWrap.classList.toggle('ready', me.cdSurge <= 0 && me.surgeT <= 0);
      this.surgeWrap.classList.toggle('active', me.surgeT > 0);
      this.surgeWrap.classList.toggle('weak', me.cdSurge <= 0 && me.stamina < MOVE.tiredBelow);
    }
    show(this.card, !!me);
    show(this.practice, f.freeplay);
    show(this.practiceFree, !f.drill);
    show(this.practiceDrill, !!f.drill);
    if (f.drill) {
      setText(this.drillShot, `Shot ${Math.max(1, f.drill.round)}`);
      setText(this.drillTally, `Saved ${f.drill.saves} · Conceded ${f.drill.goals}`);
    }
    show(this.camTag, f.ballCam);
    this.updateHints(w, me, f.gamepad);
    show(this.help, this.helpVisible);

    // Banners.
    if (now >= this.bannerUntil && this.bannerQueue.length) {
      const b = this.bannerQueue.shift()!;
      setText(this.bannerBig, b.big);
      setText(this.bannerSub, b.sub);
      this.bannerEl.className = 'banner';
      void this.bannerEl.offsetWidth; // restart CSS animation
      this.bannerEl.className = `banner show ${b.cls}`;
      this.bannerUntil = now + b.ms;
    } else if (now >= this.bannerUntil && this.bannerEl.classList.contains('show')) {
      this.bannerEl.className = 'banner';
    }

    // Name tags.
    while (this.tagEls.length < w.players.length) {
      const el = h('div', { class: 'tag' });
      this.tags.append(el);
      this.tagEls.push(el);
    }
    for (const p of w.players) {
      const el = this.tagEls[p.id]!;
      const passMark = p.id === f.passTarget;
      const visible = (f.nameTags || passMark) && p.id !== f.humanId;
      if (!visible) {
        show(el, false);
        continue;
      }
      const s = f.project(p.pos.x, p.pos.y + 2.12, p.pos.z);
      const onScreen = s.front && s.x > -50 && s.x < f.width + 50 && s.y > -50 && s.y < f.height + 50;
      show(el, onScreen);
      if (!onScreen) continue;
      setText(el, p.isGK ? `${p.name} · GK` : p.name);
      el.dataset.team = String(p.team);
      el.classList.toggle('ball', w.ball.owner === p.id);
      el.classList.toggle('pass', passMark);
      setStyle(el, 'transform', `translate(${s.x.toFixed(0)}px, ${s.y.toFixed(0)}px) translate(-50%, -100%)`);
    }

    // Off-screen ball arrow.
    const b = w.ball.pos;
    const s = f.project(b.x, b.y, b.z);
    const margin = 40;
    const inView = s.front && s.x > margin && s.x < f.width - margin && s.y > margin && s.y < f.height - margin;
    show(this.arrow, !inView && m.phase !== 'kickoff');
    if (!inView) {
      const cx = f.width / 2;
      const cy = f.height / 2;
      let dx = s.x - cx;
      let dy = s.y - cy;
      if (!s.front) {
        dx = -dx;
        dy = -dy;
      }
      const ang = Math.atan2(dy, dx);
      const rx = cx - margin;
      const ry = cy - margin;
      const k = Math.min(Math.abs(rx / (Math.cos(ang) || 1e-6)), Math.abs(ry / (Math.sin(ang) || 1e-6)));
      const ax = cx + Math.cos(ang) * k;
      const ay = cy + Math.sin(ang) * k;
      setStyle(this.arrow, 'transform', `translate(${ax.toFixed(0)}px, ${ay.toFixed(0)}px) rotate(${ang.toFixed(3)}rad)`);
    }

    show(this.fpsEl, f.showFps);
    if (f.showFps) setText(this.fpsEl, `${f.fps.toFixed(0)} FPS`);

    const net = f.net;
    show(this.netEl, !!net);
    show(this.reconnectEl, !!net?.reconnecting);
    if (net) {
      setText(this.netEl, net.reconnecting ? 'OFFLINE' : `ONLINE · ${Math.round(net.ping)} ms`);
      const cls = `netbadge${net.reconnecting || net.ping > 250 ? ' bad' : net.ping > 120 ? ' warn' : ''}`;
      if (this.netEl.className !== cls) this.netEl.className = cls;
    }
  }

  dispose(): void {
    this.root.remove();
  }
}
