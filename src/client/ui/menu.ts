// Menu screens: main menu, bot-match and free-play setup, controls guide, settings (with
// key rebinding), pause and results. Every button leads to a working screen or action.

import type { Difficulty, PlayerStats, World } from '../../sim';
import { BRAND } from '../branding';
import {
  ACTION_ORDER,
  DEFAULT_BINDINGS,
  DEFAULT_TOUCHPAD_BINDINGS,
  GAMEPAD_GUIDE,
  GAMEPAD_GUIDE_SIMPLE,
  RESERVED_CODES,
  actionInfo,
  codeLabel,
  isContextScheme,
  schemeActions,
  type ActionName,
  type Bindings,
} from '../input/bindings';
import type { InputManager } from '../input/input';
import type { ServerStatus } from '../net/serverUrl';
import type { AccountApi } from '../net/account';
import { LEAVE_PENALTY, PLACEMENT_GAMES, RANKED_TEAM_SIZES, TIERS, rankFor, passwordProblem, usernameProblem, type RankProfile, type RankResult } from '../../net/ranks';
import { DURATIONS, QUICK_TEAM_SIZES, TEAM_SIZES, type LobbyState, type RoomSettings } from '../../net/protocol';
import { activeControls, deviceHasTouch, effectiveControlStyle, type ControlStyle, type QualityPreset, type Settings } from '../settings';
import {
  DRAW_POINTS,
  FORFEIT_EXTRA,
  LADDER_DURATION,
  LADDER_OVERTIME_LIMIT,
  LADDER_TEAM_SIZES,
  LOSS_BY_TIER,
  MARGIN_BONUS,
  MARGIN_BONUS_MAX,
  STREAK_BONUS,
  WIN_BASE,
  ladderDelta,
  ladderRank,
  opponentLabel,
  type LadderResult,
  type LadderState,
} from '../game/ladder';
import { h, show } from './dom';

export interface MatchSetup {
  teamSize: number;
  difficulty: Difficulty;
  duration: number;
}

export interface OnlineCallbacks {
  quick(teamSize: number): void;
  /** Queue for a ranked match (needs a signed-in account). */
  ranked(teamSize: number): void;
  /** Ranked account on the current server. */
  account(): AccountApi;
  create(s: RoomSettings): void;
  join(code: string): void;
  /** Abort a connection attempt in progress. */
  cancel(): void;
  leave(): void;
  team(t: 0 | 1): void;
  start(): void;
  settings(duration: number, difficulty: Difficulty): void;
  serverUrl(): string;
  /** '' restores the default address. */
  setServer(url: string): void;
  check(): Promise<ServerStatus>;
  /** Back from the results screen to the room lobby. */
  toLobby(): void;
}

export interface LadderCallbacks {
  state(): LadderState;
  play(teamSize: number): void;
  reset(): void;
}

export interface MenuCallbacks {
  online: OnlineCallbacks;
  ladder: LadderCallbacks;
  startMatch(setup: MatchSetup): void;
  startFreeplay(keeper: boolean): void;
  startKeeperPractice(): void;
  resume(): void;
  restart(): void;
  quitToMenu(): void;
  settingsChanged(s: Settings): void;
  ui(kind: 'hover' | 'click' | 'back'): void;
}

type Screen = 'main' | 'bot' | 'ladder' | 'freeplay' | 'controls' | 'settings' | 'pause' | 'results' | 'online' | 'ranked' | 'leaderboard' | 'connecting' | 'lobby' | 'none';

const DIFF_LABEL: Record<Difficulty, string> = { rookie: 'Rookie', pro: 'Pro', elite: 'Elite' };

/** Touch-screen guide rows: [on-screen control, action, help]. */
const TOUCH_GUIDE: [string, string, string][] = [
  ['Left side', 'Move', 'Touch anywhere on the left half and drag. Push to the edge to sprint'],
  ['Right side', 'Camera / aim', 'Drag anywhere on the right half'],
  ['SHOOT', 'Shoot / tackle', 'Hold to charge, release to shoot; drag the button to aim as you charge. Without the ball: volley, header or tackle'],
  ['PASS', 'Pass / lob', 'Tap to pass, hold with the ball to lob. While a shot is charging it curls it (CURVE)'],
  ['JUMP', 'Jump / flick', 'Headers; with the ball, flick it up over a defender'],
  ['SLIDE', 'Slide / rainbow / dive', 'Slide tackle; rainbow with the ball; in goal, dive (the stick picks the side)'],
  ['SURGE', 'Surge / push', 'Burst of speed; with the ball, knock it ahead and chase'],
  ['STANCE', 'Stance / close control', 'Hold: defensive stance, or tight close control with the ball'],
  ['II  CAM', 'Pause, ball camera', 'Top left. In Free Play, BALL and CROSS sit next to them'],
];

export class Menu {
  readonly root: HTMLElement;
  private screen: Screen = 'none';
  private returnTo: Screen = 'main';
  private setup: MatchSetup = { teamSize: 3, difficulty: 'pro', duration: 300 };
  private keeper = true;
  private settingsTab: 'gameplay' | 'graphics' | 'audio' | 'controls' = 'gameplay';
  private lastResults: { world: World; humanId: number } | null = null;
  /** In an online room: pause / results offer leave-room actions instead of restart. */
  private onlineMode = false;
  private onlineError = '';
  private connectingText = '';
  private lobby: LobbyState | null = null;
  private mySession = '';
  private joinCode = '';
  private quickSize = 3;
  private roomSetup: RoomSettings = { teamSize: 2, duration: 180, difficulty: 'pro', private: true };
  private showServer = false;
  private rankedSize = 1;
  private rankedError = '';
  /** 'signin' or 'register' form on the Ranked screen when signed out. */
  private authMode: 'signin' | 'register' = 'signin';
  /** Rating change from the last ranked match (shown on the results screen). */
  private rankResult: RankResult | null = null;
  /** The results on screen came from a ranked room. */
  private resultsRanked = false;
  /** In a Bot Ladder match: pause offers a forfeit instead of restart/quit. */
  private ladderMode = false;
  /** Ladder change from the match on the results screen (null: not a ladder match). */
  private ladderResult: LadderResult | null = null;

  constructor(
    parent: HTMLElement,
    private settings: Settings,
    private readonly cb: MenuCallbacks,
    private readonly input: InputManager,
  ) {
    this.root = h('div', { id: 'menu' });
    parent.append(this.root);
    // Hover sound for any button.
    this.root.addEventListener('pointerover', (e) => {
      const t = e.target as HTMLElement;
      if (t.closest('button') && !(e.relatedTarget as HTMLElement | null)?.closest?.('button')) this.cb.ui('hover');
    });
  }

  get current(): Screen {
    return this.screen;
  }

  get visible(): boolean {
    return this.screen !== 'none';
  }

  updateSettings(s: Settings): void {
    this.settings = s;
  }

  show(screen: Screen): void {
    this.screen = screen;
    this.root.replaceChildren();
    this.root.className = screen === 'none' ? '' : `screen-${screen}`;
    show(this.root, screen !== 'none');
    if (screen === 'none') return;
    const panel = this.build(screen);
    this.root.append(panel);
    const first = panel.querySelector<HTMLElement>('button.primary, button');
    first?.focus({ preventScroll: true });
  }

  private btn(label: string, onClick: () => void, cls = '', sub?: string): HTMLButtonElement {
    return h(
      'button',
      {
        class: `btn ${cls}`,
        onclick: () => {
          this.cb.ui(cls.includes('back') ? 'back' : 'click');
          onClick();
        },
      },
      h('span', { class: 'label' }, label),
      sub ? h('span', { class: 'sub' }, sub) : null,
    );
  }

  private segmented<T extends string | number>(
    options: [T, string][],
    value: T,
    onChange: (v: T) => void,
  ): HTMLElement {
    const wrap = h('div', { class: 'seg' });
    for (const [v, label] of options) {
      const b = h('button', { class: v === value ? 'on' : '' }, label);
      b.addEventListener('click', () => {
        this.cb.ui('click');
        onChange(v);
        for (const c of Array.from(wrap.children)) c.classList.remove('on');
        b.classList.add('on');
      });
      wrap.append(b);
    }
    return wrap;
  }

  private build(screen: Screen): HTMLElement {
    switch (screen) {
      case 'main':
        return this.mainScreen();
      case 'bot':
        return this.botScreen();
      case 'ladder':
        return this.ladderScreen();
      case 'freeplay':
        return this.freeplayScreen();
      case 'controls':
        return this.controlsScreen();
      case 'settings':
        return this.settingsScreen();
      case 'pause':
        return this.pauseScreen();
      case 'results':
        return this.resultsScreen();
      case 'online':
        return this.onlineScreen();
      case 'ranked':
        return this.rankedScreen();
      case 'leaderboard':
        return this.leaderboardScreen();
      case 'connecting':
        return this.connectingScreen();
      case 'lobby':
        return this.lobbyScreen();
      default:
        return h('div');
    }
  }

  private mainScreen(): HTMLElement {
    return h(
      'div',
      { class: 'panel main' },
      h('div', { class: 'logo' }, h('span', { class: 'l1' }, BRAND.name), h('span', { class: 'l2' }, BRAND.tagline)),
      h(
        'div',
        { class: 'stack' },
        this.btn('Quick Match', () => this.cb.startMatch({ teamSize: 3, difficulty: 'pro', duration: 300 }), 'primary', '3v3 vs bots · 5 min'),
        this.btn('Play Online', () => this.show('online'), '', 'Quick match or a private room with friends'),
        this.btn('Ranked', () => this.show('ranked'), '', 'Real players only · climb Bronze to Legend'),
        h(
          'div',
          { class: 'pair' },
          this.btn('Bot Match', () => this.show('bot'), '', '1v1 to 5v5 · pick difficulty'),
          this.btn('Bot Ladder', () => this.show('ladder'), '', `${ladderRank(this.cb.ladder.state().points).label} · climb vs bots`),
        ),
        h(
          'div',
          { class: 'pair' },
          this.btn('Free Play', () => this.show('freeplay'), '', 'Shooting, volleys, headers'),
          this.btn('Keeper Practice', () => this.cb.startKeeperPractice(), '', 'You in goal vs a striker'),
        ),
        h(
          'div',
          { class: 'pair' },
          this.btn('Controls', () => {
            this.returnTo = 'main';
            this.show('controls');
          }),
          this.btn('Settings', () => {
            this.returnTo = 'main';
            this.show('settings');
          }),
        ),
        // Inside another page's frame (e.g. a Google Site), offer the full-window version.
        ...(window.self !== window.top
          ? [this.btn('Open in a new tab', () => window.open(location.href, '_blank', 'noopener'), '', 'Bigger, and the mouse stays locked to the game')]
          : []),
      ),
      h('div', { class: 'foot' }, 'Original game · procedural art · CC0 sounds via Openverse · play offline vs AI or online with friends'),
    );
  }

  private botScreen(): HTMLElement {
    const s = this.setup;
    return h(
      'div',
      { class: 'panel' },
      h('h2', {}, 'Bot Match'),
      h('label', {}, 'Team size'),
      this.segmented<number>([[1, '1v1'], [2, '2v2'], [3, '3v3'], [4, '4v4'], [5, '5v5']], s.teamSize, (v) => (s.teamSize = v)),
      h('label', {}, 'Bot difficulty'),
      this.segmented<Difficulty>([['rookie', 'Rookie'], ['pro', 'Pro'], ['elite', 'Elite']], s.difficulty, (v) => (s.difficulty = v)),
      h('label', {}, 'Match length'),
      this.segmented<number>([[180, '3 min'], [300, '5 min'], [480, '8 min']], s.duration, (v) => (s.duration = v)),
      h('p', { class: 'note' }, 'Golden goal if level at full time. One keeper per team takes the gloves automatically in their own box.'),
      h('div', { class: 'row' }, this.btn('Back', () => this.show('main'), 'back'), this.btn('Kick Off', () => this.cb.startMatch({ ...s }), 'primary')),
    );
  }

  private ladderCard(st: LadderState): HTMLElement {
    const rk = ladderRank(st.points);
    const color = rk.tier.color;
    const best = ladderRank(st.best);
    const bar = h('div', { class: 'rk-bar' }, h('div', { class: 'fill', style: `width:${Math.round(rk.progress * 100)}%;background:${color}` }));
    const streak = st.streak >= 2 ? ` · ${st.streak} wins in a row` : st.streak <= -2 ? ` · ${-st.streak} losses in a row` : '';
    return h(
      'div',
      { class: 'rank-card', style: `--rc:${color}` },
      h('div', { class: 'emblem' }, rk.tier.name.slice(0, 1)),
      h(
        'div',
        { class: 'info' },
        h('div', { class: 'who' }, 'Bot Ladder'),
        h('div', { class: 'rk-big' }, rk.label),
        bar,
        h('div', { class: 'note' }, rk.legend ? `${rk.rp} Legend points` : `${rk.rp} / 100 RP to ${ladderRank(st.points - rk.rp + 100).label}`),
        h('div', { class: 'note' }, `${st.wins}W ${st.losses}L ${st.draws}D${streak} · best ${best.label}`),
      ),
    );
  }

  private ladderScreen(): HTMLElement {
    const cb = this.cb.ladder;
    const st = cb.state();
    let size: number = (LADDER_TEAM_SIZES as readonly number[]).includes(st.teamSize) ? st.teamSize : 3;
    const rk = ladderRank(st.points);
    const loss = -ladderDelta(st, 'loss', 0, 1).delta;
    const recent = h('div', { class: 'ladder-recent' });
    for (const e of st.history.slice(0, 5)) {
      const tag = { win: 'W', loss: 'L', draw: 'D', forfeit: 'F' }[e.outcome];
      const score = e.outcome === 'forfeit' ? 'left early' : `${e.score[0]}–${e.score[1]}`;
      recent.append(
        h(
          'div',
          { class: `lr ${e.outcome}` },
          h('b', {}, tag),
          h('span', {}, `${score} · ${e.teamSize}v${e.teamSize}`),
          h('span', { class: 'd' }, `${e.delta > 0 ? '+' : e.delta < 0 ? '−' : '±'}${Math.abs(e.delta)}`),
        ),
      );
    }
    let confirmReset = false;
    const reset = this.btn('Reset ladder', () => {
      if (!confirmReset) {
        confirmReset = true;
        reset.querySelector('.label')!.textContent = 'Tap again to reset to Bronze III';
        return;
      }
      cb.reset();
      this.show('ladder');
    }, 'back small');
    return h(
      'div',
      { class: 'panel ladder' },
      h('h2', {}, 'Bot Ladder'),
      this.ladderCard(st),
      h(
        'p',
        { class: 'note' },
        `Next match: ${opponentLabel(st.points)}${rk.legend ? ' at full strength' : ''}. Bots get smarter with every division you climb. Saved in this browser, separate from online ranked.`,
      ),
      h('label', {}, 'Team size (your teammates are bots too)'),
      this.segmented<number>(LADDER_TEAM_SIZES.map((n) => [n, `${n}v${n}`] as [number, string]), size, (v) => (size = v)),
      h(
        'p',
        { class: 'note' },
        `${LADDER_DURATION / 60} min, golden goal for up to ${LADDER_OVERTIME_LIMIT / 60} min, then a draw. Win +${WIN_BASE} RP (+${MARGIN_BONUS} per extra goal of margin up to +${MARGIN_BONUS_MAX}, +${STREAK_BONUS} on a 3+ win streak) · draw +${DRAW_POINTS} · loss −${loss} at your tier · leaving early −${loss + FORFEIT_EXTRA}. A loss at 0 RP drops a division.`,
      ),
      st.history.length ? h('label', {}, 'Recent') : null,
      st.history.length ? recent : null,
      h('div', { class: 'row' }, reset, this.btn('Back', () => this.show('main'), 'back'), this.btn('Play Ladder Match', () => cb.play(size), 'primary')),
    );
  }

  private freeplayScreen(): HTMLElement {
    return h(
      'div',
      { class: 'panel' },
      h('h2', {}, 'Free Play'),
      h('p', { class: 'note' }, 'No clock, no opponents chasing you. B drops the ball at your feet, N sends a cross for volleys and headers.'),
      h('label', {}, 'Goalkeeper in the far goal'),
      this.segmented<string>([['on', 'AI keeper'], ['off', 'Empty net']], this.keeper ? 'on' : 'off', (v) => (this.keeper = v === 'on')),
      h('div', { class: 'row' }, this.btn('Back', () => this.show('main'), 'back'), this.btn('Start', () => this.cb.startFreeplay(this.keeper), 'primary')),
    );
  }

  private controlsScreen(): HTMLElement {
    const style = effectiveControlStyle(this.settings);
    const { scheme, bindings: b } = activeControls(this.settings, style);
    const kb = h('div', { class: 'guide' });
    const row = (act: string, help: string, keys: string): HTMLElement =>
      h('div', { class: 'g-row' }, h('div', { class: 'g-act' }, act, help ? h('small', {}, help) : null), h('kbd', {}, keys));
    const keyOf = (a: ActionName): string => b[a].map(codeLabel)[0] ?? '-';
    for (const a of schemeActions(scheme)) {
      if (a === 'back' || a === 'left' || a === 'right' || a === 'lookRight' || a === 'lookUp' || a === 'lookDown') continue;
      if (a === 'forward') {
        kb.append(row('Move', 'Relative to the camera', [b.forward, b.left, b.back, b.right].map((c) => c.map(codeLabel)[0] ?? '-').join(' ')));
        continue;
      }
      if (a === 'lookLeft') {
        kb.append(row('Camera', 'Or a finger on the trackpad (click the game first), or a two-finger swipe', ['lookLeft', 'lookRight', 'lookUp', 'lookDown'].map((x) => keyOf(x as ActionName).replace(' Arrow', '')).join(' ')));
        continue;
      }
      const info = actionInfo(a, scheme);
      kb.append(row(info.label, info.help, b[a].map(codeLabel).join(' / ') || 'unbound'));
    }
    if (scheme !== 'touchpad') kb.append(row('Camera / aim', 'Mouse (click the game to capture the pointer)', 'Mouse'));
    kb.append(row('Pause / menu', '', 'Esc'));
    const pad = h('div', { class: 'guide pad' });
    for (const [k, v] of isContextScheme(scheme) ? GAMEPAD_GUIDE_SIMPLE : GAMEPAD_GUIDE) pad.append(h('div', { class: 'g-row' }, h('div', { class: 'g-act' }, v), h('kbd', {}, k)));
    const touch = h('div', { class: 'guide touch' });
    for (const [k, act, help] of TOUCH_GUIDE) touch.append(row(act, help, k));
    const diveKey = scheme === 'advanced' ? 'the dive key' : style === 'touch' ? 'the slide key, or DIVE on screen' : 'the slide key';
    const kbTitle = scheme === 'touchpad' ? 'Keyboard & trackpad' : 'Keyboard & mouse';
    return h(
      'div',
      { class: 'panel wide' },
      h('h2', {}, 'Controls'),
      style === 'touch'
        ? h('div', { class: 'cols' }, h('div', {}, h('h3', {}, kbTitle), kb), h('div', {}, h('h3', {}, 'Touch screen'), touch, h('h3', {}, 'Gamepad'), pad))
        : h('div', { class: 'cols' }, h('div', {}, h('h3', {}, kbTitle), kb), h('div', {}, h('h3', {}, 'Gamepad'), pad)),
      h('h3', {}, 'Goalkeeping'),
      h(
        'p',
        { class: 'note' },
        `In goal, move left/right to shuffle along the line while facing the play. Dive (${diveKey}) with a direction: sideways is a full-stretch dive, forward is a smother at the attacker's feet, no direction is a jump catch on the spot. Dives aim a little toward the ball's line, so time it as the shot is struck. Try it in Keeper Practice.`,
      ),
      h('p', { class: 'note' }, `Tip: shots go where the crosshair points. Hold to add power; steer left/right as you release to curve. ${style === 'touch' ? 'Switch to the legacy controls' : 'Rebind keys or try the touch & touchpad controls'} in Settings → Controls.`),
      h('div', { class: 'row' }, this.btn('Back', () => this.show(this.returnTo), 'back')),
    );
  }

  private settingsScreen(): HTMLElement {
    const s = this.settings;
    const change = (): void => this.cb.settingsChanged(s);
    const body = h('div', { class: 'settings-body' });
    const tabs = h('div', { class: 'tabs' });
    const tabList: [typeof this.settingsTab, string][] = [
      ['gameplay', 'Gameplay'],
      ['graphics', 'Graphics'],
      ['audio', 'Audio'],
      ['controls', 'Controls'],
    ];
    const render = (): void => {
      tabs.replaceChildren(
        ...tabList.map(([id, label]) =>
          h('button', {
            class: id === this.settingsTab ? 'on' : '',
            text: label,
            onclick: () => {
              this.cb.ui('click');
              this.settingsTab = id;
              render();
            },
          }),
        ),
      );
      body.replaceChildren(...this.settingsRows(s, change, render));
    };
    render();
    return h(
      'div',
      { class: 'panel wide' },
      h('h2', {}, 'Settings'),
      tabs,
      body,
      h('div', { class: 'row' }, this.btn('Back', () => this.show(this.returnTo), 'back')),
    );
  }

  private slider(label: string, value: number, min: number, max: number, step: number, fmt: (v: number) => string, onInput: (v: number) => void): HTMLElement {
    const out = h('span', { class: 'val' }, fmt(value));
    const inp = h('input', { type: 'range', min, max, step, value });
    inp.addEventListener('input', () => {
      const v = Number(inp.value);
      out.textContent = fmt(v);
      onInput(v);
    });
    return h('div', { class: 'set-row' }, h('span', { class: 'set-label' }, label), inp, out);
  }

  private toggle(label: string, value: boolean, onChange: (v: boolean) => void, note?: string): HTMLElement {
    const inp = h('input', { type: 'checkbox' });
    inp.checked = value;
    inp.addEventListener('change', () => {
      this.cb.ui('click');
      onChange(inp.checked);
    });
    return h('label', { class: 'set-row toggle' }, h('span', { class: 'set-label' }, label, note ? h('small', {}, note) : null), inp, h('span', { class: 'switch' }));
  }

  private settingsRows(s: Settings, change: () => void, rerender: () => void): HTMLElement[] {
    const pct = (v: number): string => `${Math.round(v * 100)}%`;
    switch (this.settingsTab) {
      case 'gameplay': {
        const name = h('input', { type: 'text', maxlength: 14, value: s.playerName, class: 'text' });
        name.addEventListener('change', () => {
          s.playerName = name.value.replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 14) || 'You';
          name.value = s.playerName;
          change();
        });
        return [
          h('div', { class: 'set-row' }, h('span', { class: 'set-label' }, 'Player name', h('small', {}, 'Applies from your next match')), name),
          this.slider('Mouse sensitivity', s.mouseSensitivity, 0.1, 4, 0.05, (v) => v.toFixed(2), (v) => ((s.mouseSensitivity = v), change())),
          this.slider('Gamepad look speed', s.gamepadSensitivity, 0.1, 4, 0.05, (v) => v.toFixed(2), (v) => ((s.gamepadSensitivity = v), change())),
          this.toggle('Invert vertical look', s.invertY, (v) => ((s.invertY = v), change())),
          this.slider('Field of view', s.fov, 55, 95, 1, (v) => `${v}°`, (v) => ((s.fov = v), change())),
          this.slider('Camera distance', s.cameraDistance, 3.2, 7, 0.1, (v) => `${v.toFixed(1)} m`, (v) => ((s.cameraDistance = v), change())),
          this.toggle('Ball camera on by default', s.ballCamDefault, (v) => ((s.ballCamDefault = v), change())),
          this.toggle('Name tags', s.nameTags, (v) => ((s.nameTags = v), change())),
          this.toggle('Shift lock (face the camera)', s.shiftLock, (v) => ((s.shiftLock = v), change())),
          this.toggle('Camera shake', s.cameraShake, (v) => ((s.cameraShake = v), change())),
        ];
      }
      case 'graphics':
        return [
          h(
            'div',
            { class: 'set-row' },
            h('span', { class: 'set-label' }, 'Quality preset', h('small', {}, 'Shadows, bloom, crowd density, resolution cap')),
            this.segmented<QualityPreset>([['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], s.quality, (v) => ((s.quality = v), change())),
          ),
          this.toggle('Adaptive resolution', s.autoResolution, (v) => ((s.autoResolution = v), change(), rerender()), 'Lowers render scale to hold 60 FPS'),
          ...(s.autoResolution ? [] : [this.slider('Render scale', s.renderScale, 0.5, 1, 0.05, pct, (v) => ((s.renderScale = v), change()))]),
          this.toggle('Show FPS', s.showFps, (v) => ((s.showFps = v), change())),
        ];
      case 'audio':
        return [
          this.slider('Master volume', s.masterVolume, 0, 1, 0.01, pct, (v) => ((s.masterVolume = v), change())),
          this.slider('Effects', s.sfxVolume, 0, 1, 0.01, pct, (v) => ((s.sfxVolume = v), change())),
          this.slider('Crowd', s.crowdVolume, 0, 1, 0.01, pct, (v) => ((s.crowdVolume = v), change())),
        ];
      case 'controls': {
        const style = effectiveControlStyle(s);
        const note =
          s.controlStyle === 'auto'
            ? `Auto picked ${style === 'touch' ? 'Touch & touchpad' : 'Legacy'} for this device (${deviceHasTouch() ? 'it has a touch screen' : 'no touch screen found'})`
            : style === 'touch'
            ? 'On-screen controls when you touch the screen, and keys a left hand reaches so a trackpad only aims'
            : 'The classic controls: mouse buttons with the Simple or Advanced keys';
        const rows: HTMLElement[] = [
          h(
            'div',
            { class: 'set-row' },
            h('span', { class: 'set-label' }, 'Control style', h('small', {}, note)),
            this.segmented<ControlStyle>([['auto', 'Auto'], ['touch', 'Touch & touchpad'], ['legacy', 'Legacy']], s.controlStyle, (v) => {
              s.controlStyle = v;
              change();
              rerender();
            }),
          ),
        ];
        if (style === 'touch') {
          rows.push(
            h(
              'div',
              { class: 'row start' },
              this.btn('Revert to legacy controls', () => {
                s.controlStyle = 'legacy';
                change();
                rerender();
              }, 'back', 'Mouse buttons and the classic keys'),
            ),
            this.slider('Touch look speed', s.touchLookSpeed, 0.3, 3, 0.05, (v) => v.toFixed(2), (v) => ((s.touchLookSpeed = v), change())),
            this.slider('Touch button size', s.touchButtonScale, 0.75, 1.4, 0.05, (v) => `${Math.round(v * 100)}%`, (v) => ((s.touchButtonScale = v), change())),
            this.toggle('Reverse two-finger swipe', s.reverseSwipe, (v) => ((s.reverseSwipe = v), change()), 'A swipe turns the camera the way your fingers move. Flip it if it turns the wrong way'),
            h('h3', {}, 'Keys (touchpad layout)'),
          );
          rows.push(...this.bindingRows(s.touchBindings, 'touchpad', change, rerender));
          rows.push(
            h(
              'div',
              { class: 'row' },
              this.btn('Reset keys to defaults', () => {
                s.touchBindings = structuredClone(DEFAULT_TOUCHPAD_BINDINGS);
                change();
                rerender();
              }),
            ),
          );
          return rows;
        }
        rows.push(
          h(
            'div',
            { class: 'set-row' },
            h('span', { class: 'set-label' }, 'Keyboard scheme', h('small', {}, s.controlScheme === 'simple' ? 'Fewer keys; context picks the move (C slides or dives, E surges or pushes the ball, Q stance or close control, hold Pass to lob)' : 'Every action on its own key')),
            this.segmented<'simple' | 'advanced'>([['simple', 'Simple'], ['advanced', 'Advanced']], s.controlScheme, (v) => {
              s.controlScheme = v;
              change();
              rerender();
            }),
          ),
        );
        rows.push(...this.bindingRows(s.bindings, s.controlScheme, change, rerender));
        rows.push(
          h(
            'div',
            { class: 'row' },
            this.btn('Reset to defaults', () => {
              s.bindings = structuredClone(DEFAULT_BINDINGS);
              change();
              rerender();
            }),
          ),
        );
        return rows;
      }
    }
  }

  private bindingRows(binds: Bindings, scheme: 'simple' | 'advanced' | 'touchpad', change: () => void, rerender: () => void): HTMLElement[] {
    const rows: HTMLElement[] = [];
    for (const a of schemeActions(scheme)) {
      const slots = h('div', { class: 'binds' });
      for (let i = 0; i < 2; i++) {
        const code = binds[a][i];
        const b = h('button', { class: 'bind' }, code ? codeLabel(code) : '—');
        b.addEventListener('click', () => this.capture(a, i, b, binds, change, rerender));
        slots.append(b);
      }
      rows.push(h('div', { class: 'set-row' }, h('span', { class: 'set-label' }, actionInfo(a, scheme).label), slots));
    }
    return rows;
  }

  private capture(a: ActionName, slot: number, el: HTMLElement, binds: Bindings, change: () => void, rerender: () => void): void {
    el.textContent = 'Press a key…';
    el.classList.add('listening');
    // Let this click finish before listening, so it isn't captured as Mouse0.
    setTimeout(() => {
      this.input.captureHandler = (code: string) => {
        this.input.captureHandler = null;
        if (code === 'Escape') {
          rerender();
          return;
        }
        const list = [...binds[a]];
        if (code === 'Backspace' || code === 'Delete') {
          list.splice(slot, 1);
        } else if (RESERVED_CODES.has(code)) {
          rerender();
          return;
        } else {
          // Steal the key from any other action so one key never does two things.
          for (const other of ACTION_ORDER) {
            if (other !== a) binds[other] = binds[other].filter((c) => c !== code);
          }
          const dup = list.indexOf(code);
          if (dup >= 0) list.splice(dup, 1);
          list[Math.min(slot, list.length)] = code;
        }
        binds[a] = list.filter(Boolean).slice(0, 2);
        change();
        rerender();
      };
    }, 0);
  }

  private pauseScreen(): HTMLElement {
    return h(
      'div',
      { class: 'panel' },
      h('h2', {}, 'Paused'),
      h(
        'div',
        { class: 'stack' },
        this.btn('Resume', () => this.cb.resume(), 'primary', this.onlineMode ? 'The match keeps running while this menu is open' : undefined),
        this.onlineMode || this.ladderMode ? null : this.btn('Restart', () => this.cb.restart()),
        this.btn('Controls', () => {
          this.returnTo = 'pause';
          this.show('controls');
        }),
        this.btn('Settings', () => {
          this.returnTo = 'pause';
          this.show('settings');
        }),
        this.onlineMode ? this.btn('Leave Room', () => this.cb.online.leave(), 'back') : this.ladderMode ? this.forfeitButton() : this.btn('Quit to Menu', () => this.cb.quitToMenu(), 'back'),
      ),
    );
  }

  /** Ladder: leaving counts as a loss, so the first press only asks. */
  private forfeitButton(): HTMLElement {
    const st = this.cb.ladder.state();
    const cost = LOSS_BY_TIER[Math.min(LOSS_BY_TIER.length - 1, ladderRank(st.pending?.points ?? st.points).tierIndex)]! + FORFEIT_EXTRA;
    let armed = false;
    const b = this.btn('Forfeit Match', () => {
      if (!armed) {
        armed = true;
        b.querySelector('.label')!.textContent = 'Tap again to forfeit';
        const sub = b.querySelector('.sub');
        if (sub) sub.textContent = `Counts as a loss: −${cost} RP`;
        return;
      }
      this.cb.quitToMenu();
    }, 'back', `Leaving counts as a loss (−${cost} RP)`);
    return b;
  }

  /** In a Bot Ladder match (pause offers a forfeit). */
  setLadderMode(on: boolean): void {
    this.ladderMode = on;
  }

  /** Show a ladder result on the next results screen (null: not a ladder match). */
  setLadderResult(r: LadderResult | null): void {
    this.ladderResult = r;
  }

  // -------------------------------------------------------------------------------------
  // Online

  setOnline(on: boolean): void {
    this.onlineMode = on;
  }

  /** Show the online screen with an error line (failed join, disconnect...). */
  showOnlineError(msg: string, screen: 'online' | 'ranked' = 'online'): void {
    if (screen === 'ranked') this.rankedError = msg;
    else this.onlineError = msg;
    this.show(screen);
  }

  /** A ranked match's rating change (null clears it before a new match). */
  setRankResult(r: RankResult | null): void {
    this.rankResult = r;
    if (r && this.screen === 'results') this.show('results');
  }

  showConnecting(text: string): void {
    this.connectingText = text;
    this.show('connecting');
  }

  /** Prefill the join box (invite links: ?room=CODE). */
  setJoinCode(code: string): void {
    this.joinCode = code;
  }

  showLobby(state: LobbyState, mySession: string, force = false): void {
    this.lobby = state;
    this.mySession = mySession;
    if (force || this.screen === 'lobby') this.show('lobby');
  }

  private onlineScreen(): HTMLElement {
    const o = this.cb.online;
    const err = this.onlineError;
    this.onlineError = '';
    const status = h('span', { class: 'srv-status' }, 'checking…');
    const url = o.serverUrl();
    void o.check().then((r) => {
      status.textContent = r.ok ? `online · ${r.rooms} room${r.rooms === 1 ? '' : 's'} open` : `not reachable (${r.reason})`;
      status.className = `srv-status ${r.ok ? 'ok' : 'bad'}`;
    });
    const name = h('input', { class: 'text', type: 'text', maxlength: 16, value: this.settings.playerName, 'aria-label': 'Your name' });
    name.addEventListener('change', () => {
      this.settings.playerName = name.value.trim().slice(0, 16) || 'Player';
      this.cb.settingsChanged(this.settings);
    });
    const code = h('input', { class: 'text code', type: 'text', maxlength: 7, placeholder: 'CODE', value: this.joinCode, 'aria-label': 'Room code', autocomplete: 'off', spellcheck: 'false' });
    code.addEventListener('input', () => (this.joinCode = code.value));
    code.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter') o.join(code.value);
    });
    const r = this.roomSetup;
    const serverBox = h('div', { class: 'server-box' });
    const renderServer = (): void => {
      serverBox.replaceChildren();
      if (!this.showServer) return;
      const inp = h('input', { class: 'text', type: 'url', value: url, placeholder: 'wss://your-server.example.com', 'aria-label': 'Server address' });
      serverBox.append(
        h('p', { class: 'note' }, 'Address of a running Unmatch multiplayer server (see README → Multiplayer). Pages served over https need a wss:// / https:// server.'),
        inp,
        h(
          'div',
          { class: 'row' },
          this.btn('Use default', () => {
            o.setServer('');
            this.show('online');
          }, 'back'),
          this.btn('Save', () => {
            o.setServer(inp.value.trim());
            this.show('online');
          }),
        ),
      );
    };
    renderServer();
    return h(
      'div',
      { class: 'panel wide online' },
      h('h2', {}, 'Play Online'),
      h('p', { class: 'note' }, 'Server ', h('code', {}, url), ' · ', status),
      err ? h('p', { class: 'error' }, err) : null,
      h('div', { class: 'set-row' }, h('span', { class: 'set-label' }, 'Your name'), name),
      h(
        'div',
        { class: 'cols online-cols' },
        h(
          'div',
          {},
          h('h3', {}, 'Quick match'),
          h('p', { class: 'note' }, 'Join an open room (or open one). Bots fill empty seats and step aside when people join.'),
          this.segmented<number>(QUICK_TEAM_SIZES.map((n) => [n, `${n}v${n}`] as [number, string]), this.quickSize, (v) => (this.quickSize = v)),
          h('div', { class: 'row' }, this.btn('Find Match', () => o.quick(this.quickSize), 'primary')),
        ),
        h(
          'div',
          {},
          h('h3', {}, 'Private room'),
          h('p', { class: 'note' }, 'Get a code to share. You start the match when everyone is in.'),
          this.segmented<number>(TEAM_SIZES.map((n) => [n, `${n}v${n}`] as [number, string]), r.teamSize, (v) => (r.teamSize = v)),
          h('div', { style: 'height:8px' }),
          this.segmented<number>(DURATIONS.map((d) => [d, `${d / 60} min`] as [number, string]), r.duration, (v) => (r.duration = v)),
          h('div', { class: 'row' }, this.btn('Create Room', () => o.create({ ...r, private: true }), 'primary')),
        ),
        h(
          'div',
          {},
          h('h3', {}, 'Join with code'),
          h('p', { class: 'note' }, 'Type the 5-character code a friend shared.'),
          code,
          h('div', { class: 'row' }, this.btn('Join', () => o.join(code.value), 'primary')),
        ),
      ),
      serverBox,
      h(
        'div',
        { class: 'row' },
        this.btn(this.showServer ? 'Hide server' : 'Server…', () => {
          this.showServer = !this.showServer;
          this.show('online');
        }, 'back'),
        this.btn('Back', () => this.show('main'), 'back'),
      ),
    );
  }

  private connectingScreen(): HTMLElement {
    return h(
      'div',
      { class: 'panel' },
      h('h2', {}, 'Connecting'),
      h('p', { class: 'note spinner' }, this.connectingText),
      h('div', { class: 'row' }, this.btn('Cancel', () => this.cb.online.cancel(), 'back')),
    );
  }

  private lobbyScreen(): HTMLElement {
    const L = this.lobby;
    const o = this.cb.online;
    if (!L) return h('div');
    const me = L.slots.find((sl) => sl.sessionId === this.mySession);
    const isHost = L.host === this.mySession;
    const hostName = L.slots.find((sl) => sl.sessionId === L.host)?.name ?? '';
    const invite = `${location.origin}${location.pathname}?room=${L.code}`;
    const copy = (text: string, btnLabel: HTMLElement): void => {
      void navigator.clipboard?.writeText(text).then(
        () => (btnLabel.textContent = 'Copied!'),
        () => (btnLabel.textContent = 'Copy failed'),
      );
    };
    const copyCode = this.btn('Copy code', () => copyCode.querySelector('.label') && copy(L.code, copyCode.querySelector('.label')!));
    const copyLink = this.btn('Copy invite link', () => copyLink.querySelector('.label') && copy(invite, copyLink.querySelector('.label')!));
    const teamCol = (team: 0 | 1): HTMLElement => {
      const t = BRAND.teams[team];
      const slots = L.slots.filter((sl) => sl.team === team);
      const canSwitch = !L.ranked && L.phase === 'lobby' && me && me.team !== team && slots.some((sl) => !sl.human);
      return h(
        'div',
        { class: `lobby-team t${team}`, style: `--tc:${t.ui}` },
        h('h3', {}, t.name),
        ...slots.map((sl) =>
          h(
            'div',
            { class: `slot${sl.human ? ' human' : ' bot'}${sl.sessionId === this.mySession ? ' me' : ''}${sl.human && !sl.connected ? ' away' : ''}` },
            h('span', { class: 'nm' }, sl.name),
            sl.rank ? h('span', { class: 'rk', style: `color:${tierColor(sl.rank)}` }, sl.rank) : null,
            h('span', { class: 'tag' }, L.ranked && !sl.human ? 'OPEN' : !sl.human ? 'BOT' : L.ranked && sl.sessionId === this.mySession ? 'YOU' : sl.sessionId === L.host ? 'HOST' : !sl.connected ? 'RECONNECTING' : sl.sessionId === this.mySession ? 'YOU' : ''),
          ),
        ),
        canSwitch ? h('div', { class: 'row' }, this.btn(`Join ${t.name}`, () => o.team(team))) : null,
      );
    };
    let status = '';
    if (L.ranked) {
      const missing = L.slots.filter((sl) => !sl.human).length;
      if (L.phase === 'match') status = 'Match in progress…';
      else if (L.phase === 'results') status = 'Match over';
      else if (missing > 0) status = `Waiting for ${missing} more player${missing === 1 ? '' : 's'} · ranked matches need a real person in every seat`;
      else status = L.countdown >= 0 ? `Kickoff in ${L.countdown}s · teams are balanced by rating` : 'Starting…';
    } else if (L.phase === 'match') status = 'Match in progress — you will drop in shortly…';
    else if (L.phase === 'results') status = `Back to the lobby in ${Math.max(0, L.countdown)}s`;
    else if (!L.private) status = L.countdown >= 0 ? `Match starts in ${L.countdown}s · bots fill empty seats` : 'Waiting for players…';
    else status = isHost ? 'You are the host: start when everyone is in. Empty seats get bots.' : `Waiting for ${hostName || 'the host'} to start the match`;
    const hostControls =
      isHost && !L.ranked && L.phase === 'lobby'
        ? h(
            'div',
            { class: 'host-controls' },
            h('label', {}, 'Match length'),
            this.segmented<number>(DURATIONS.map((d) => [d, `${d / 60} min`] as [number, string]), L.duration, (v) => o.settings(v, L.difficulty)),
            h('label', {}, 'Bot difficulty'),
            this.segmented<Difficulty>([['rookie', 'Rookie'], ['pro', 'Pro'], ['elite', 'Elite']], L.difficulty, (v) => o.settings(L.duration, v)),
          )
        : null;
    return h(
      'div',
      { class: 'panel wide lobby' },
      h('h2', {}, L.ranked ? `Ranked ${L.teamSize}v${L.teamSize}` : L.private ? 'Private Room' : 'Quick Match'),
      L.ranked
        ? h('p', { class: 'note' }, `${L.duration / 60} min · leaving before the final whistle counts as a loss (at least −${LEAVE_PENALTY})`)
        : h(
            'div',
            { class: 'room-code' },
            h('span', { class: 'lbl' }, 'Room code'),
            h('span', { class: 'code' }, L.code),
            copyCode,
            copyLink,
          ),
      L.ranked ? null : h('p', { class: 'note' }, `${L.teamSize}v${L.teamSize} · ${L.duration / 60} min · ${DIFF_LABEL[L.difficulty]} bots`),
      h('div', { class: 'cols lobby-cols' }, teamCol(0), teamCol(1)),
      h('p', { class: 'lobby-status' }, status),
      hostControls,
      h(
        'div',
        { class: 'row' },
        this.btn(L.ranked && L.phase === 'lobby' ? 'Leave Queue' : 'Leave Room', () => o.leave(), 'back'),
        isHost && !L.ranked && L.phase === 'lobby' ? this.btn(L.private ? 'Start Match' : 'Start Now', () => o.start(), 'primary') : null,
      ),
    );
  }

  showResults(world: World, humanId: number): void {
    this.lastResults = { world, humanId };
    this.resultsRanked = this.onlineMode && !!this.lobby?.ranked;
    this.show('results');
  }

  private resultsScreen(): HTMLElement {
    const r = this.lastResults;
    if (!r) return h('div');
    const w = r.world;
    const me = w.players[r.humanId];
    const myTeam = me ? me.team : 0;
    const winner = w.match.winner;
    const title = winner === -1 ? 'DRAW' : winner === myTeam ? 'VICTORY' : 'DEFEAT';
    const cols: [keyof PlayerStats, string][] = [
      ['goals', 'G'],
      ['assists', 'A'],
      ['shots', 'Sh'],
      ['saves', 'Sv'],
      ['passesCompleted', 'Pass'],
      ['tackles', 'Tkl'],
    ];
    const table = h('table', { class: 'stats' });
    table.append(h('tr', {}, h('th', {}, 'Player'), ...cols.map(([, l]) => h('th', {}, l))));
    for (const team of [0, 1] as const) {
      for (const p of w.players.filter((q) => q.team === team)) {
        const tr = h('tr', { class: `t${team}${p.id === r.humanId ? ' me' : ''}` }, h('td', {}, `${p.name}`));
        for (const [k] of cols) {
          const v = k === 'passesCompleted' ? `${p.stats.passesCompleted}/${p.stats.passes}` : String(p.stats[k]);
          tr.append(h('td', {}, v));
        }
        table.append(tr);
      }
    }
    const t0 = BRAND.teams[0];
    const t1 = BRAND.teams[1];
    return h(
      'div',
      { class: 'panel wide results' },
      h('h2', { class: `result ${title.toLowerCase()}` }, title),
      h(
        'div',
        { class: 'final' },
        h('span', { style: `color:${t0.ui}` }, `${t0.name} ${w.match.score[0]}`),
        h('span', { class: 'dash' }, '–'),
        h('span', { style: `color:${t1.ui}` }, `${w.match.score[1]} ${t1.name}`),
      ),
      w.match.overtime ? h('p', { class: 'note' }, winner === -1 ? 'No goal in golden-goal overtime' : 'Decided by golden goal') : null,
      table,
      this.resultsRanked ? this.rankPanel() : null,
      this.ladderResult ? this.ladderPanel(this.ladderResult) : null,
      this.ladderResult
        ? h(
            'div',
            { class: 'row' },
            this.btn('Main Menu', () => this.cb.quitToMenu(), 'back'),
            this.btn('Ladder', () => this.show('ladder')),
            this.btn('Next Match', () => this.cb.ladder.play(this.cb.ladder.state().teamSize), 'primary'),
          )
        : this.resultsRanked
        ? h('div', { class: 'row' }, this.btn('Back to Ranked', () => this.cb.online.leave(), 'primary'))
        : this.onlineMode
        ? h('div', { class: 'row' }, this.btn('Leave Room', () => this.cb.online.leave(), 'back'), this.btn('Back to Lobby', () => this.cb.online.toLobby(), 'primary'))
        : h('div', { class: 'row' }, this.btn('Main Menu', () => this.cb.quitToMenu(), 'back'), this.btn('Rematch', () => this.cb.restart(), 'primary')),
    );
  }

  private ladderPanel(r: LadderResult): HTMLElement {
    const sign = r.delta > 0 ? '+' : r.delta < 0 ? '−' : '±';
    const color = r.after.tier.color;
    const parts = r.parts.map((p) => `${p.label} ${p.value > 0 ? '+' : '−'}${Math.abs(p.value)}`).join(' · ');
    const capped = r.delta !== r.parts.reduce((a, b) => a + b.value, 0) ? ' (held at the division floor)' : '';
    const headline = r.promoted ? `Promoted to ${r.after.label}!` : r.demoted ? `Dropped to ${r.after.label}` : r.after.label;
    const bar = h('div', { class: 'rk-bar' }, h('div', { class: 'fill', style: `width:${Math.round(r.after.progress * 100)}%;background:${color}` }));
    return h(
      'div',
      { class: `rank-panel ladder-panel${r.promoted ? ' promoted' : ''}`, style: `--rc:${color}` },
      h('span', { class: `delta ${r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : ''}` }, `${sign}${Math.abs(r.delta)}`),
      h(
        'div',
        { class: 'info' },
        h('div', { class: 'rk-big', style: `color:${color}` }, headline),
        bar,
        h('div', { class: 'note' }, `${parts}${capped} · ${r.after.legend ? `${r.after.rp} Legend points` : `${r.after.rp} / 100 RP`}`),
      ),
    );
  }

  // Ranked

  private rankPanel(): HTMLElement {
    const r = this.rankResult;
    if (!r) return h('div', { class: 'rank-panel' }, h('p', { class: 'note spinner' }, 'Saving ranked result…'));
    const before = rankFor(r.before, Math.max(0, r.games - 1));
    const after = rankFor(r.after, r.games);
    const sign = r.delta > 0 ? '+' : r.delta < 0 ? '−' : '±';
    const outcome = { win: 'Win', loss: 'Loss', draw: 'Draw', left: 'Left early' }[r.outcome];
    const changed = before.label !== after.label;
    return h(
      'div',
      { class: 'rank-panel' },
      h('span', { class: `delta ${r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : ''}` }, `${sign}${Math.abs(r.delta)}`),
      h(
        'div',
        {},
        h('div', { class: 'rk-big', style: `color:${after.tier?.color ?? 'inherit'}` }, after.label),
        h('div', { class: 'note' }, `${outcome} · rating ${r.before} → ${r.after}${changed && !after.placement && !before.placement ? (r.delta > 0 ? ' · promoted!' : ' · demoted') : ''}`),
      ),
    );
  }

  private rankCard(p: RankProfile): HTMLElement {
    const rk = rankFor(p.rating, p.games);
    const color = rk.tier?.color ?? '#9aa7b8';
    const bar = h('div', { class: 'rk-bar' }, h('div', { class: 'fill', style: `width:${Math.round(rk.progress * 100)}%;background:${color}` }));
    return h(
      'div',
      { class: 'rank-card', style: `--rc:${color}` },
      h('div', { class: 'emblem' }, rk.tier ? rk.tier.name.slice(0, 1) : '?'),
      h(
        'div',
        { class: 'info' },
        h('div', { class: 'who' }, p.username),
        h('div', { class: 'rk-big' }, rk.label),
        bar,
        h(
          'div',
          { class: 'note' },
          rk.placement
            ? `Win or lose, your rank appears after ${PLACEMENT_GAMES} matches · rating ${p.rating}`
            : `Rating ${p.rating} · ${p.wins}W ${p.losses}L${p.position ? ` · #${p.position} on the leaderboard` : ''}`,
        ),
      ),
    );
  }

  private rankedScreen(): HTMLElement {
    const o = this.cb.online;
    const acc = o.account();
    const err = this.rankedError;
    this.rankedError = '';
    const errLine = h('p', { class: 'error' }, err);
    show(errLine, !!err);
    const body = h('div', { class: 'ranked-body' });
    const fail = (e: unknown): void => {
      errLine.textContent = e instanceof Error ? e.message : String(e);
      show(errLine, true);
    };

    const signedOut = (): void => {
      const reg = this.authMode === 'register';
      const user = h('input', { class: 'text', type: 'text', maxlength: 16, placeholder: 'Username', 'aria-label': 'Username', autocomplete: 'username', spellcheck: 'false' });
      const pass = h('input', { class: 'text', type: 'password', maxlength: 72, placeholder: 'Password', 'aria-label': 'Password', autocomplete: reg ? 'new-password' : 'current-password' });
      const submit = async (): Promise<void> => {
        const u = user.value.trim();
        const pw = pass.value;
        const problem = reg ? usernameProblem(u) ?? passwordProblem(pw) : !u || !pw ? 'Enter your username and password.' : null;
        if (problem) return fail(problem);
        show(errLine, false);
        go.disabled = true;
        try {
          if (reg) await acc.register(u, pw);
          else await acc.login(u, pw);
          this.show('ranked');
        } catch (e) {
          go.disabled = false;
          fail(e);
        }
      };
      pass.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Enter') void submit();
      });
      const go = this.btn(reg ? 'Create Account' : 'Sign In', () => void submit(), 'primary');
      body.replaceChildren(
        h('p', { class: 'note' }, reg
          ? 'Pick a username (3–16 letters, numbers or _) and a password of 8+ characters. Use a new password just for this game: there is no email, so a forgotten password cannot be reset.'
          : 'Ranked matches are real players only. Your rating and rank are saved to your account.'),
        h('div', { class: 'auth-form' }, user, pass, go),
        h(
          'p',
          { class: 'note' },
          reg ? 'Already have an account? ' : 'New here? ',
          h('a', { href: '#', onclick: (e: Event) => { e.preventDefault(); this.authMode = reg ? 'signin' : 'register'; this.show('ranked'); } }, reg ? 'Sign in' : 'Create an account'),
        ),
      );
      user.focus({ preventScroll: true });
    };

    const signedIn = (p: RankProfile): void => {
      body.replaceChildren(
        this.rankCard(p),
        h('h3', {}, 'Find a ranked match'),
        h('p', { class: 'note' }, 'Kickoff when every seat has a real player. Teams are balanced by rating. Leaving early counts as a loss.'),
        this.segmented<number>(RANKED_TEAM_SIZES.map((n) => [n, `${n}v${n}`] as [number, string]), this.rankedSize, (v) => (this.rankedSize = v)),
        h(
          'div',
          { class: 'row' },
          this.btn('Sign out', () => void acc.logout().then(() => this.show('ranked')), 'back'),
          this.btn('Find Ranked Match', () => o.ranked(this.rankedSize), 'primary'),
        ),
      );
    };

    if (!acc.signedIn) signedOut();
    else {
      if (acc.profile) signedIn(acc.profile);
      else body.append(h('p', { class: 'note spinner' }, 'Loading your rank…'));
      acc.refresh().then(
        (p) => {
          if (this.screen !== 'ranked') return;
          if (p) signedIn(p);
          else signedOut();
        },
        (e: unknown) => {
          if (this.screen !== 'ranked') return;
          if (!acc.signedIn) signedOut();
          else if (!acc.profile) body.replaceChildren();
          fail(e);
        },
      );
    }

    return h(
      'div',
      { class: 'panel wide ranked' },
      h('h2', {}, 'Ranked'),
      h('p', { class: 'note' }, 'Server ', h('code', {}, o.serverUrl()), ' (change it under Play Online → Server…)'),
      errLine,
      body,
      h('div', { class: 'row' }, this.btn('Back', () => this.show('main'), 'back'), this.btn('Leaderboard', () => this.show('leaderboard'))),
    );
  }

  private leaderboardScreen(): HTMLElement {
    const acc = this.cb.online.account();
    const list = h('div', {}, h('p', { class: 'note spinner' }, 'Loading…'));
    const me = acc.profile?.username.toLowerCase();
    acc.leaderboard().then(
      ({ entries, persistent }) => {
        const table = h('table', { class: 'stats leaderboard' });
        table.append(h('tr', {}, h('th', {}, '#'), h('th', {}, 'Player'), h('th', {}, 'Rank'), h('th', {}, 'Rating'), h('th', {}, 'W–L')));
        for (const e of entries) {
          const rk = rankFor(e.rating, e.games);
          table.append(
            h(
              'tr',
              { class: e.username.toLowerCase() === me ? 'me' : '' },
              h('td', {}, String(e.position)),
              h('td', {}, e.username),
              h('td', { style: `color:${rk.tier?.color ?? 'inherit'}` }, rk.label),
              h('td', {}, String(e.rating)),
              h('td', {}, `${e.wins}–${e.losses}`),
            ),
          );
        }
        list.replaceChildren(entries.length ? table : h('p', { class: 'note' }, `Nobody has finished their ${PLACEMENT_GAMES} placement matches yet.`));
        if (!persistent) list.append(h('p', { class: 'note' }, 'This server has no database set up, so ranks reset when it restarts.'));
      },
      (e: unknown) => list.replaceChildren(h('p', { class: 'error' }, e instanceof Error ? e.message : String(e))),
    );
    return h(
      'div',
      { class: 'panel wide' },
      h('h2', {}, 'Leaderboard'),
      h('p', { class: 'note' }, TIERS.map((t) => t.name).join(' · ')),
      list,
      h('div', { class: 'row' }, this.btn('Back', () => this.show('ranked'), 'back')),
    );
  }
}

/** Colour of a rank label's tier ("Gold II" → gold). */
function tierColor(label: string): string {
  return TIERS.find((t) => label.startsWith(t.name))?.color ?? 'var(--muted, #9aa)';
}

export { DIFF_LABEL };
