// Application shell: owns renderer, input, audio, menus and the active session; runs the
// frame loop (fixed-step sim + interpolated rendering); turns sim events into sound,
// particles, camera work and HUD banners; handles pause, results and the attract-mode
// match playing behind the main menu.

import * as THREE from 'three';
import { aimTarget, attackSign, DT, findPassTarget, makeInput, MOVE, surgeLevel, type SimEvent, type World } from '../sim';
import { AudioEngine } from './audio/audio';
import { BRAND, STORAGE_PREFIX } from './branding';
import { GameSession, SNAP_STRIDE, type PlaySession, type SessionOptions } from './game/session';
import type { NetClient, NetEvents } from './net/netClient';
import { AccountApi } from './net/account';
import { rankFor, type RankResult } from '../net/ranks';
import { checkServer, joinErrorText, noServerText, resolveServerUrl } from './net/serverUrl';
import { NetSession } from './net/netSession';
import { normalizeRoomCode, type LobbyState, type MatchStart } from '../net/protocol';
import { InputManager } from './input/input';
import { BallView } from './render/ballView';
import { CameraRig } from './render/cameraRig';
import { Effects } from './render/effects';
import { PlayerView } from './render/playerView';
import { Renderer } from './render/renderer';
import { Stadium } from './render/stadium';
import { activeControls, deviceHasTouch, effectiveControlStyle, saveSettings, type Settings } from './settings';
import { TouchControls } from './input/touch';
import { ADMIN_WORD, AdminPanel, SecretWord, type Cheats } from './ui/admin';
import {
  LADDER_DURATION,
  LADDER_OVERTIME_LIMIT,
  LadderStore,
  ladderRank,
  ladderSkill,
  opponentLabel,
  recordResult,
  startMatch as startLadderMatch,
  freshLadder,
  type LadderOutcome,
  type LadderResult,
  type LadderState,
} from './game/ladder';
import { Hud, type ScreenPoint } from './ui/hud';
import { Menu, type MatchSetup } from './ui/menu';
import { Toasts } from './ui/toasts';

type AppState = 'menu' | 'playing' | 'paused' | 'results';

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** Surge streak motes per second at full drive (alternating boots). */
const SURGE_STREAK_RATE = 150;

/** 0 at jog pace, 1 at full sprint: drives the camera's speed FOV. */
function sprintAmount(speed: number): number {
  const t = Math.min(1, Math.max(0, (speed - MOVE.jogSpeed) / (MOVE.sprintSpeed - MOVE.jogSpeed)));
  return t * t * (3 - 2 * t);
}
function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  return a + d * t;
}

export class App {
  readonly renderer: Renderer;
  readonly input: InputManager;
  readonly audio = new AudioEngine();
  readonly camRig: CameraRig;
  readonly hud: Hud;
  readonly menu: Menu;
  private readonly effects = new Effects();
  private readonly ballView = new BallView();
  private stadium: Stadium | null = null;
  private stadiumKey = '';
  private views: PlayerView[] = [];
  session: PlaySession | null = null;
  /** Online room connection (lobby or match), if any. */
  net: NetClient | null = null;
  /** Ranked account (sign-in token, profile) on the current multiplayer server. */
  readonly account = new AccountApi(() => resolveServerUrl(this.settings.serverUrl));
  /** Screen to return to after leaving a room or a failed join. */
  private onlineBack: 'online' | 'ranked' = 'online';
  /** Connection attempt in flight (cancellable). */
  private pendingNet: NetClient | null = null;
  private connectSeq = 0;
  readonly toasts: Toasts;
  private lastOpts: SessionOptions | null = null;
  state: AppState = 'menu';
  private readonly events: SimEvent[] = [];
  private lastFrame = performance.now();
  private time = 0;
  private fps = 60;
  private excitement = 0;
  private goalBoost = 0;
  private slowMoT = 0;
  private endedAt = -1;
  private readonly clickToPlay: HTMLElement;
  /** Development builds only (see ui/moveDebug.ts). */
  private moveDebug: import('./ui/moveDebug').MoveDebug | null = null;
  private readonly aimO = new THREE.Vector3();
  private readonly aimD = new THREE.Vector3();
  private readonly aimProbe = makeInput();
  private readonly tmpFoot = new THREE.Vector3();
  private readonly projV = new THREE.Vector3();
  private readonly camFwd = new THREE.Vector3();
  private lastPhase = '';
  /** Subtitle under the kickoff countdown ("Azure vs Blaze", golden goal note); '' when none. */
  private kickoffNote = '';
  /** Debug: keep rendering/animating but stop advancing the sim (pose inspection). */
  debugFreeze = false;
  /** On-screen touch controls (touch & touchpad style). */
  private readonly touch: TouchControls;
  private readonly admin: AdminPanel;
  private readonly adminWord = new SecretWord(ADMIN_WORD);
  /** Control style in effect ('auto' resolved by the device). */
  private controlStyle: 'touch' | 'legacy' = 'legacy';
  /** The last input was a finger: show the touch controls (touch style only). */
  private touchActive = false;
  /** Pointer lock was released on purpose for a touch, so its loss must not pause. */
  private lockReleasedForTouch = false;
  /** Bot Ladder progress (saved in this browser). */
  private readonly ladderStore = new LadderStore(`${STORAGE_PREFIX}.ladder.v1`, safeStorage());
  ladder: LadderState;
  /** Test hook: overrides the human's input when set (used by automated browser tests). */
  testInput: ((inp: import('../sim').PlayerInput, w: World) => void) | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    uiRoot: HTMLElement,
    private settings: Settings,
  ) {
    this.ladder = this.ladderStore.load();
    this.renderer = new Renderer(canvas);
    this.renderer.applySettings(settings);
    this.camRig = new CameraRig(this.renderer.camera);
    this.input = new InputManager(canvas, settings.bindings);
    this.hud = new Hud(uiRoot, settings.bindings);
    this.hud.setVisible(false);
    this.admin = new AdminPanel(uiRoot, (c) => this.onCheats(c));
    this.touch = new TouchControls(uiRoot, {
      pause: () => this.input.trigger('pause'),
      ballCam: () => this.input.trigger('ballCam'),
      practiceBall: () => this.input.trigger('practiceBall'),
      practiceCross: () => this.input.trigger('practiceCross'),
    });
    this.menu = new Menu(
      uiRoot,
      settings,
      {
        online: {
          quick: (n) => void this.connectOnline('Finding a match', (c) => c.quickMatch(n)),
          create: (r) => void this.connectOnline('Creating a room', (c) => c.createRoom(r)),
          join: (code) => {
            const c = normalizeRoomCode(code);
            if (!c) this.menu.showOnlineError('Room codes are 5 letters/numbers, e.g. K7QXM.');
            else void this.connectOnline(`Joining room ${c}`, (cl) => cl.joinByCode(c));
          },
          ranked: (n) => {
            const token = this.account.token;
            if (!token) {
              this.menu.showOnlineError('Sign in to play ranked.', 'ranked');
              return;
            }
            this.menu.setRankResult(null);
            void this.connectOnline('Finding a ranked match', (c) => c.ranked(n, token), 'ranked');
          },
          account: () => this.account,
          cancel: () => void this.leaveOnline(this.onlineBack),
          leave: () => void this.leaveOnline(this.onlineBack),
          team: (t) => this.net?.send('team', { team: t }),
          start: () => this.net?.send('start'),
          settings: (duration, difficulty) => this.net?.send('settings', { duration, difficulty }),
          serverUrl: () => resolveServerUrl(this.settings.serverUrl),
          setServer: (url) => {
            this.settings.serverUrl = url;
            saveSettings(this.settings);
          },
          check: () => checkServer(resolveServerUrl(this.settings.serverUrl)),
          toLobby: () => this.showRoomLobby(),
        },
        ladder: {
          state: () => this.ladder,
          play: (n) => this.startLadder(n),
          reset: () => {
            this.ladder = freshLadder();
            this.ladderStore.save(this.ladder);
          },
        },
        startMatch: (s) => this.startMatch(s),
        startFreeplay: (k) => this.startFreeplay(k),
        startKeeperPractice: () => this.startKeeperPractice(),
        resume: () => this.resume(),
        restart: () => this.restart(),
        quitToMenu: () => this.toMenu(),
        settingsChanged: (s) => this.applySettings(s),
        ui: (k) => {
          this.audio.unlock();
          this.audio.ui(k);
        },
      },
      this.input,
    );
    this.clickToPlay = document.createElement('div');
    this.clickToPlay.className = 'click-to-play';
    this.clickToPlay.innerHTML = '<div><b>Click to play</b><span>Mouse controls the camera · Esc pauses</span></div>';
    this.clickToPlay.addEventListener('click', () => {
      this.audio.unlock();
      this.input.requestPointerLock();
    });
    uiRoot.append(this.clickToPlay);
    this.clickToPlay.style.display = 'none';
    this.toasts = new Toasts(uiRoot);
    // A ladder match left unfinished when the page closed counts as a forfeit.
    if (this.ladder.pending) {
      const r = this.settleLadder('forfeit', 0, 0);
      if (r) setTimeout(() => this.toasts.show(`Your unfinished Bot Ladder match counted as a loss (${signed(r.delta)} RP)`), 1200);
    }
    if (import.meta.env.DEV) {
      // Movement debug overlay with live tuning: F8, or start with ?debug=move. The DEV branch
      // (and so the module) is compiled out of production builds.
      const startVisible = new URLSearchParams(location.search).get('debug') === 'move';
      void import('./ui/moveDebug').then(({ MoveDebug }) => {
        this.moveDebug = new MoveDebug(uiRoot, startVisible);
      });
    }

    this.renderer.scene.add(this.ballView.group, this.effects.points);
    this.applySettings(settings, false);
    if (this.settings.controlStyle === 'auto' && this.controlStyle === 'touch' && !this.settings.touchNotice) {
      this.settings.touchNotice = true;
      saveSettings(this.settings);
      setTimeout(() => this.toasts.show('Touch & touchpad controls are on for this device · Settings → Controls → Legacy to switch back'), 2200);
    }

    window.addEventListener('resize', () => {
      this.renderer.resize();
      this.effects.setViewportHeight(this.renderer.size.height);
    });
    this.effects.setViewportHeight(this.renderer.size.height);
    document.addEventListener('pointerlockchange', () => {
      if (this.lockReleasedForTouch && !this.input.pointerLocked) {
        this.lockReleasedForTouch = false;
        return;
      }
      if (!this.input.pointerLocked && this.state === 'playing' && this.input.enabled) this.pause();
    });
    // Touch & touchpad style: fingers bring up the touch controls, a key press or the
    // trackpad hides them again.
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (this.controlStyle !== 'touch') return;
        if (e.pointerType === 'touch' || e.pointerType === 'pen') {
          this.touchActive = true;
          if (this.input.pointerLocked) {
            this.lockReleasedForTouch = true;
            this.input.exitPointerLock();
          }
        } else if (e.pointerType === 'mouse') {
          this.touchActive = false;
          // The trackpad steers the camera once the game has the pointer.
          if (e.target === canvas && this.state === 'playing' && !this.input.pointerLocked && !this.testInput) this.input.requestPointerLock();
        }
      },
      true,
    );
    window.addEventListener('pointermove', (e) => {
      if (this.touchActive && e.pointerType === 'mouse' && Math.abs(e.movementX) + Math.abs(e.movementY) > 4) this.touchActive = false;
    });
    window.addEventListener(
      'keydown',
      (e) => {
        if (this.state === 'playing' && !e.repeat && this.adminWord.push(e.key)) this.toggleAdmin();
        if (this.touchActive && this.state === 'playing' && !e.repeat && !['Escape', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight', 'AltLeft', 'AltRight', 'ControlLeft', 'ControlRight'].includes(e.code)) this.touchActive = false;
      },
      true,
    );
    // Safari pinch gestures would zoom the page instead of playing.
    document.addEventListener('gesturestart', (e) => {
      if (this.controlStyle === 'touch') e.preventDefault();
    });
    // Embedded without pointer lock: clicking outside the game frame releases the mouse.
    window.addEventListener('blur', () => {
      if (this.input.freeMouseMode && this.state === 'playing' && this.input.enabled) this.pause();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'playing') this.pause();
    });
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.fatal('The graphics context was lost. Reload the page to continue.');
    });
    // Any first interaction unlocks audio.
    window.addEventListener('pointerdown', () => this.audio.unlock(), { once: true });
    window.addEventListener('keydown', () => this.audio.unlock(), { once: true });
  }

  // ---------------------------------------------------------------------------------------
  // Lifecycle

  /** Bots-only match behind the main menu. */
  startAttract(): void {
    this.loadSession({ mode: 'match', teamSize: 3, difficulty: 'pro', duration: 600, freeplayKeeper: false, spectate: true, playerName: '' });
    this.camRig.setMode('broadcast');
    this.state = 'menu';
    this.hud.setVisible(false);
    this.input.enabled = false;
    // Invite links (?room=CODE) open the online screen with the code filled in.
    const params = new URLSearchParams(location.search);
    const invite = normalizeRoomCode(params.get('room') ?? '');
    if (params.has('room')) {
      // Use the invite once; leaving the room later should not reopen it.
      params.delete('room');
      const q = params.toString();
      history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`);
    }
    if (invite && !this.net) {
      this.menu.setJoinCode(invite);
      this.menu.show('online');
    } else this.menu.show(this.net?.lobby ? 'lobby' : 'main');
  }

  private loadSession(opts: SessionOptions): void {
    this.installSession(new GameSession(opts));
  }

  private installSession(session: PlaySession): void {
    this.session = session;
    const w = this.session.world;
    const key = `${w.config.teamSize}|${this.settings.quality}`;
    if (key !== this.stadiumKey) {
      this.stadium?.dispose();
      this.stadium = new Stadium(w.arena, this.renderer.quality, this.renderer.scene);
      this.renderer.scene.add(this.stadium.group);
      this.stadiumKey = key;
    }
    for (const v of this.views) v.dispose();
    this.views = w.players.map((p) => {
      const v = new PlayerView(p, BRAND.teams[p.team], p.id === this.session!.humanId);
      this.renderer.scene.add(v.object);
      return v;
    });
    this.ballView.setShadowMode(this.renderer.quality.shadows);
    this.ballView.resetTrail();
    this.endedAt = -1;
    this.goalBoost = 0;
    this.slowMoT = 0;
    this.lastPhase = '';
    this.hud.clearBanners();
    this.renderer.warmup();
  }

  private beginPlay(opts: SessionOptions): void {
    this.menu.setLadderMode(!!opts.ladder);
    this.menu.setLadderResult(null);
    this.audio.unlock();
    this.audio.startCrowd();
    this.lastOpts = opts;
    this.loadSession(opts);
    const w = this.session!.world;
    const me = w.players[this.session!.humanId];
    this.camRig.setMode('follow');
    this.camRig.ballCam = this.settings.ballCamDefault;
    this.camRig.faceYaw(me && attackSign(me.team) < 0 ? Math.PI : 0);
    this.state = 'playing';
    this.menu.show('none');
    this.hud.setVisible(true);
    this.input.enabled = true;
    this.lockForPlay();
    if (opts.keeperDrill) this.hud.banner('KEEPER PRACTICE', 'Shuffle with A/D · dive with a direction · H controls', 'info', 2600);
    else if (opts.mode === 'freeplay') this.hud.banner('FREE PLAY', 'B ball · N cross · H controls', 'info', 2200);
    // Shown under the first countdown instead of a separate KICK OFF banner, which used to
    // push the countdown back so that GO! appeared after play had already started.
    this.kickoffNote = opts.ladder
      ? `Bot Ladder · ${ladderRank(this.ladder.points).label} · vs ${opponentLabel(this.ladder.points)}`
      : opts.mode === 'match'
      ? `${BRAND.teams[0].name} vs ${BRAND.teams[1].name}`
      : '';
  }

  /** Capture the mouse for the camera, unless the player is on the touch controls. */
  private lockForPlay(): void {
    if (this.controlStyle === 'touch' && this.touchActive) return;
    this.input.requestPointerLock();
  }

  /** Bot Ladder match: bots at the strength of the current ladder division. */
  startLadder(teamSize: number): void {
    this.settleLadderIfPending();
    this.ladder = startLadderMatch(this.ladder, teamSize, Date.now());
    this.ladderStore.save(this.ladder);
    const skill = ladderSkill(this.ladder.points);
    const difficulty = skill < 1 / 3 ? 'rookie' : skill < 2 / 3 ? 'pro' : 'elite';
    this.beginPlay({
      mode: 'match',
      teamSize,
      difficulty,
      duration: LADDER_DURATION,
      freeplayKeeper: false,
      playerName: this.settings.playerName,
      ladder: { skill, overtimeLimit: LADDER_OVERTIME_LIMIT },
    });
  }

  /** Record the pending ladder match (if any) and save. */
  private settleLadder(outcome: LadderOutcome, goalsFor: number, goalsAgainst: number): LadderResult | null {
    if (!this.ladder.pending) return null;
    const teamSize = this.ladder.pending.teamSize;
    const { state, result } = recordResult(this.ladder, outcome, goalsFor, goalsAgainst, teamSize, Date.now());
    this.ladder = state;
    this.ladderStore.save(state);
    return result;
  }

  /**
   * Leaving a ladder match: a match that already reached full time counts as played, anything
   * else is a forfeit.
   */
  private settleLadderIfPending(): LadderResult | null {
    if (!this.ladder.pending) return null;
    const s = this.session;
    if (s instanceof GameSession && s.opts.ladder && s.world.match.phase === 'ended') {
      const r = this.ladderOutcome(s.world, s.humanId);
      return this.settleLadder(r.outcome, r.gf, r.ga);
    }
    const r = this.settleLadder('forfeit', 0, 0);
    if (r) this.toasts.show(`Forfeit: ${signed(r.delta)} RP · ${r.after.label}`);
    return r;
  }

  private ladderOutcome(w: World, humanId: number): { outcome: LadderOutcome; gf: number; ga: number } {
    const team = w.players[humanId]?.team ?? 0;
    const gf = w.match.score[team] ?? 0;
    const ga = w.match.score[1 - team] ?? 0;
    const winner = w.match.winner;
    return { outcome: winner === -1 ? 'draw' : winner === team ? 'win' : 'loss', gf, ga };
  }

  startMatch(s: MatchSetup): void {
    this.beginPlay({ mode: 'match', teamSize: s.teamSize, difficulty: s.difficulty, duration: s.duration, freeplayKeeper: false, playerName: this.settings.playerName });
  }

  startKeeperPractice(): void {
    this.beginPlay({ mode: 'freeplay', teamSize: 3, difficulty: 'pro', duration: 0, freeplayKeeper: false, keeperDrill: true, playerName: this.settings.playerName });
  }

  startFreeplay(keeper: boolean): void {
    this.beginPlay({ mode: 'freeplay', teamSize: 3, difficulty: 'pro', duration: 0, freeplayKeeper: keeper, playerName: this.settings.playerName });
  }

  restart(): void {
    if (this.lastOpts?.ladder) {
      this.startLadder(this.ladder.pending?.teamSize ?? this.ladder.teamSize);
      return;
    }
    if (this.lastOpts && !this.session?.online) this.beginPlay({ ...this.lastOpts, seed: undefined, playerName: this.settings.playerName });
  }

  // ---------------------------------------------------------------------------------------
  // Online

  /** Name shown to other players ("You" is the offline default and means nothing online). */
  private onlineName(): string {
    const n = this.settings.playerName.trim();
    if (n && n !== 'You') return n;
    const saved = sessionStorage.getItem('unmatch.guestName');
    if (saved) return saved;
    const g = `Player ${100 + Math.floor(Math.random() * 900)}`;
    sessionStorage.setItem('unmatch.guestName', g);
    return g;
  }

  private async connectOnline(label: string, join: (c: NetClient) => Promise<void>, back: 'online' | 'ranked' = 'online'): Promise<void> {
    await this.leaveOnline(null);
    this.onlineBack = back;
    const id = ++this.connectSeq;
    const url = resolveServerUrl(this.settings.serverUrl);
    this.audio.unlock();
    this.menu.showConnecting(`${label}…`);
    let client: NetClient | null = null;
    try {
      const { NetClient } = await import('./net/netClient');
      if (id !== this.connectSeq) return;
      const c = new NetClient(url, this.netEvents(() => c), this.onlineName(), this.account.token);
      client = c;
      this.pendingNet = c;
      await join(c);
    } catch (e) {
      if (id !== this.connectSeq) return;
      this.pendingNet = null;
      // Tell "no server here" apart from a real join error (bad code, full room).
      const health = await checkServer(url, 2500);
      if (id !== this.connectSeq) return;
      this.menu.showOnlineError(health.ok ? joinErrorText(e) : noServerText(url, health.reason), back);
      return;
    }
    if (!client) return;
    if (id !== this.connectSeq) {
      // Cancelled while connecting.
      await client.leave();
      return;
    }
    this.pendingNet = null;
    this.net = client;
    this.menu.setOnline(true);
    if (client.lobby && this.state === 'menu') this.menu.showLobby(client.lobby, client.sessionId, true);
    else if (this.state === 'menu') this.menu.showConnecting('Joining the room…');
  }

  /** Leave the room (if any). `then`: screen to show afterwards (null = leave it to the caller). */
  private async leaveOnline(then: 'online' | 'ranked' | 'main' | null): Promise<void> {
    this.connectSeq++;
    const n = this.net ?? this.pendingNet;
    this.net = null;
    this.pendingNet = null;
    this.menu.setOnline(false);
    if (this.session?.online) this.startAttract();
    if (then) this.menu.show(then);
    if (n) await n.leave();
    if (n && then === 'ranked') {
      // The server saves a leave/finish result just after the socket closes: show the new rating.
      await new Promise((r) => setTimeout(r, 400));
      if (this.menu.current === 'ranked' && !this.net && !this.pendingNet) this.menu.show('ranked');
    }
  }

  private isCurrent(c: NetClient): boolean {
    return c === this.net || c === this.pendingNet;
  }

  private netEvents(get: () => NetClient): NetEvents {
    return {
      lobby: (st: LobbyState) => {
        const c = get();
        if (!this.isCurrent(c)) return;
        const inOnlineMatch = !!this.session?.online && this.state !== 'menu';
        if (st.phase === 'lobby' && inOnlineMatch) {
          // Results are over: everyone is back in the room lobby.
          this.showRoomLobby();
          return;
        }
        if (this.state === 'menu') {
          const cur = this.menu.current;
          this.menu.showLobby(st, c.sessionId, cur === 'connecting' || cur === 'lobby');
        }
      },
      match: (m: MatchStart) => {
        const c = get();
        if (!this.isCurrent(c)) return;
        this.beginOnline(m, c);
      },
      snapshot: (b: Uint8Array) => {
        const sess = this.session;
        if (sess instanceof NetSession && this.isCurrent(get())) sess.pushSnapshot(b);
      },
      notice: (text: string) => {
        if (this.isCurrent(get())) this.toasts.show(text);
      },
      rankResult: (r: RankResult) => {
        if (!this.isCurrent(get())) return;
        this.menu.setRankResult(r);
        const sign = r.delta > 0 ? '+' : '';
        this.toasts.show(`Ranked: ${sign}${r.delta} · ${rankFor(r.after, r.games).label}`);
        void this.account.refresh().catch(() => undefined);
      },
      dropped: () => {
        if (!this.isCurrent(get())) return;
        if (this.session instanceof NetSession) this.session.connected = false;
        this.toasts.show('Connection lost · reconnecting…');
      },
      reconnected: () => {
        if (!this.isCurrent(get())) return;
        // The server re-sends the match state; prediction resumes when it arrives.
        this.toasts.show('Reconnected');
      },
      closed: (reason: string, consented: boolean) => {
        const c = get();
        if (!this.isCurrent(c)) return;
        this.net = null;
        this.pendingNet = null;
        this.menu.setOnline(false);
        if (this.session?.online) this.startAttract();
        if (!consented) this.menu.showOnlineError(reason, this.onlineBack);
        // A ranked room closes itself after the results: back to the Ranked screen (new rating).
        else if (this.onlineBack === 'ranked') this.menu.show('ranked');
      },
    };
  }

  private beginOnline(m: MatchStart, net: NetClient): void {
    const old = this.session;
    if (old instanceof NetSession) net.lastSeq = Math.max(net.lastSeq, old.lastSeq);
    const sess = new NetSession(m, this.onlineName(), (b) => net.sendInput(b), net.lastSeq);
    const resuming = old instanceof NetSession && old.matchId === m.matchId && this.state !== 'menu';
    this.audio.unlock();
    this.audio.startCrowd();
    this.lastOpts = null;
    this.installSession(sess);
    if (this.admin.state.fly || this.admin.state.goal) net.send('cheat', { ...this.admin.state });
    if (resuming) return; // reconnected mid-match: keep camera, menus and state as they are
    const me = sess.world.players[sess.humanId];
    this.camRig.setMode('follow');
    this.camRig.ballCam = this.settings.ballCamDefault;
    this.camRig.faceYaw(me && attackSign(me.team) < 0 ? Math.PI : 0);
    this.state = 'playing';
    this.menu.show('none');
    this.hud.setVisible(true);
    this.input.enabled = true;
    this.lockForPlay();
    this.kickoffNote = `${BRAND.teams[0].name} vs ${BRAND.teams[1].name}`;
  }

  /** From an online match / results back to the room lobby (attract match behind it). */
  private showRoomLobby(): void {
    const net = this.net;
    if (!net) {
      this.toMenu();
      return;
    }
    this.input.exitPointerLock();
    if (this.session?.online) this.startAttract();
    this.state = 'menu';
    if (net.lobby) this.menu.showLobby(net.lobby, net.sessionId, true);
    else this.menu.showConnecting('Returning to the lobby…');
  }

  pause(): void {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.input.enabled = false;
    this.input.exitPointerLock();
    this.menu.show('pause');
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.state = 'playing';
    this.menu.show('none');
    this.input.enabled = true;
    this.lockForPlay();
  }

  toMenu(): void {
    this.settleLadderIfPending();
    this.menu.setLadderMode(false);
    this.input.exitPointerLock();
    if (this.net || this.pendingNet) {
      void this.leaveOnline('main');
      return;
    }
    this.startAttract();
  }

  private showResults(): void {
    if (!this.session) return;
    this.state = 'results';
    this.input.enabled = false;
    this.input.exitPointerLock();
    this.hud.setVisible(false);
    const s = this.session;
    if (s instanceof GameSession && s.opts.ladder && this.ladder.pending) {
      const o = this.ladderOutcome(s.world, s.humanId);
      const r = this.settleLadder(o.outcome, o.gf, o.ga);
      this.menu.setLadderResult(r);
      this.menu.setLadderMode(false);
      if (r?.promoted) this.audio.ui('click');
    }
    this.menu.showResults(this.session.world, this.session.humanId);
  }

  applySettings(s: Settings, persist = true): void {
    const qualityChanged = s.quality !== this.settings.quality;
    this.settings = s;
    if (persist) saveSettings(s);
    this.renderer.applySettings(s);
    const style = effectiveControlStyle(s);
    if (style !== this.controlStyle) this.touchActive = style === 'touch' && primaryTouch();
    this.controlStyle = style;
    const controls = activeControls(s, style);
    this.input.setBindings(controls.bindings);
    this.input.scheme = controls.scheme;
    this.input.touch = style === 'touch' ? this.touch : null;
    this.touch.lookSpeed = s.touchLookSpeed;
    this.touch.setScale(s.touchButtonScale);
    this.input.mouseSensitivity = s.mouseSensitivity;
    this.input.shiftLock = s.shiftLock;
    this.input.padSensitivity = s.gamepadSensitivity;
    this.input.invertY = s.invertY;
    this.input.reverseSwipe = s.reverseSwipe;
    this.camRig.distance = s.cameraDistance;
    this.camRig.baseFov = s.fov;
    this.audio.setVolumes(s.masterVolume, s.sfxVolume, s.crowdVolume);
    this.hud.setControls(controls.bindings, controls.scheme);
    this.menu.updateSettings(s);
    if (qualityChanged && this.session) {
      // Shadows / crowd density are baked into the stadium build.
      this.stadiumKey = '';
      const w = this.session.world;
      this.stadium?.dispose();
      this.stadium = new Stadium(w.arena, this.renderer.quality, this.renderer.scene);
      this.renderer.scene.add(this.stadium.group);
      this.stadiumKey = `${w.config.teamSize}|${s.quality}`;
      this.ballView.setShadowMode(this.renderer.quality.shadows);
    }
  }

  fatal(msg: string): void {
    const el = document.getElementById('fatal');
    if (el) {
      el.querySelector('p')!.textContent = msg;
      el.style.display = 'flex';
    }
  }

  // ---------------------------------------------------------------------------------------
  // Frame loop

  start(): void {
    const loop = (): void => {
      requestAnimationFrame(loop);
      this.frame();
    };
    requestAnimationFrame(loop);
  }

  private frame(): void {
    const now = performance.now();
    const dtReal = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    this.time += dtReal;
    this.fps += (1 / Math.max(1e-3, dtReal) - this.fps) * 0.05;
    this.renderer.adapt(dtReal * 1000);

    const s = this.session;
    if (!s) {
      this.renderer.render();
      return;
    }
    const w = s.world;
    const playing = this.state === 'playing';

    // One-shot inputs.
    if (this.input.consume('pause')) {
      if (this.state === 'playing') this.pause();
      else if (this.state === 'paused' && this.menu.current === 'pause') this.resume();
    }
    if (this.input.consume('ballCam')) this.camRig.ballCam = !this.camRig.ballCam;
    if (this.input.consume('toggleHelp')) this.hud.helpVisible = !this.hud.helpVisible;
    if (s instanceof GameSession && s.opts.mode === 'freeplay' && !s.drill && playing) {
      if (this.input.consume('practiceBall')) s.practiceBall();
      if (this.input.consume('practiceCross')) s.practiceCross();
    } else {
      this.input.consume('practiceBall');
      this.input.consume('practiceCross');
    }

    const look = this.input.poll(dtReal);
    if (playing && this.camRig.mode === 'follow') this.camRig.look(look.yaw, look.pitch);

    // Slow motion right after a goal (offline only: an online prediction must keep pace).
    if (s.online) this.slowMoT = 0;
    if (this.slowMoT > 0) {
      this.slowMoT -= dtReal;
      s.timeScale = this.slowMoT > 0 ? 0.35 : 1;
    }

    // Simulate.
    let alpha = 1;
    // An online match never pauses: with the menu open the player just stands still.
    const simulate = this.state === 'playing' || this.state === 'menu' || s.online;
    if (simulate && !this.debugFreeze) {
      alpha = s.update(dtReal, (inp) => {
        this.camRig.aimRay(this.aimO, this.aimD);
        if (this.state !== 'playing') {
          inp.aimOX = this.aimO.x;
          inp.aimOY = this.aimO.y;
          inp.aimOZ = this.aimO.z;
          inp.aimDX = this.aimD.x;
          inp.aimDY = this.aimD.y;
          inp.aimDZ = this.aimD.z;
          return;
        }
        const meNow = s.humanId >= 0 ? w.players[s.humanId] : undefined;
        const own = !!meNow && w.ball.owner === meNow.id;
        this.input.fill(inp, this.camRig.forwardYaw, this.aimO, this.aimD, meNow ? { hasBall: own, holding: own && w.ball.held, isGK: meNow.isGK } : undefined);
        if (this.testInput) this.testInput(inp, w);
      });
      s.drainEvents(this.events);
      this.handleEvents(this.events);
      const drill = s instanceof GameSession ? s.drill : null;
      if (drill) {
        for (const r of drill.results) {
          const head = r.kind === 'save' ? 'Saved' : r.kind === 'goal' ? 'Goal' : 'Off target';
          this.toasts.show(`Shot ${r.round}: ${head} · ${r.saves} saved, ${r.goals} conceded`);
        }
        drill.results.length = 0;
      }
      if (s.ballTeleported) this.ballView.resetTrail();
    }
    this.handlePhase(w);

    // Interpolated render state.
    const me = s.humanId >= 0 ? w.players[s.humanId] : undefined;
    const ctx = {
      ballX: lerp(s.prevBall[0]!, s.curBall[0]!, alpha),
      ballY: lerp(s.prevBall[1]!, s.curBall[1]!, alpha),
      ballZ: lerp(s.prevBall[2]!, s.curBall[2]!, alpha),
      hasBall: false,
      holding: false,
      dt: simulate ? dtReal * s.timeScale : 0,
      tOffset: alpha * DT,
      time: this.time,
    };
    for (const p of w.players) {
      const o = p.id * SNAP_STRIDE;
      const x = lerp(s.prev[o]!, s.cur[o]!, alpha);
      const y = lerp(s.prev[o + 1]!, s.cur[o + 1]!, alpha);
      const z = lerp(s.prev[o + 2]!, s.cur[o + 2]!, alpha);
      const yaw = lerpAngle(s.prev[o + 3]!, s.cur[o + 3]!, alpha);
      ctx.hasBall = w.ball.owner === p.id;
      ctx.holding = ctx.hasBall && w.ball.held;
      const view = this.views[p.id]!;
      view.update(p, ctx, x, y, z, yaw, ctx.hasBall);
      // Surge: blue streaks shed from both boots while the burst is driving.
      const level = surgeLevel(p);
      if (level > 0.05 && ctx.dt > 0) {
        view.surgeEmit += SURGE_STREAK_RATE * level * ctx.dt;
        while (view.surgeEmit >= 1) {
          view.surgeEmit -= 1;
          const foot = view.surgeFoot++ % 2 === 0 ? view.rig.footL : view.rig.footR;
          foot.getWorldPosition(this.tmpFoot);
          this.effects.streak(this.tmpFoot.x, this.tmpFoot.y, this.tmpFoot.z, p.vel.x, p.vel.z, level);
        }
      } else {
        view.surgeEmit = 0;
      }
    }
    const b = w.ball;
    this.ballView.update(ctx.ballX, ctx.ballY, ctx.ballZ, b.spin.x, b.spin.y, b.spin.z, Math.hypot(b.vel.x, b.vel.y, b.vel.z), ctx.dt, b.held);

    // Camera.
    let camTarget = { x: 0, y: 0, z: 0 };
    if (me) {
      const o = me.id * SNAP_STRIDE;
      camTarget = { x: lerp(s.prev[o]!, s.cur[o]!, alpha), y: lerp(s.prev[o + 1]!, s.cur[o + 1]!, alpha), z: lerp(s.prev[o + 2]!, s.cur[o + 2]!, alpha) };
    }
    let orbitTarget: { x: number; y: number; z: number } | undefined;
    if (this.camRig.mode === 'orbit') {
      const g = w.match.lastGoal;
      const sc = g && g.scorer >= 0 ? w.players[g.scorer] : undefined;
      orbitTarget = sc ? sc.pos : w.match.phase === 'ended' ? { x: 0, y: 0, z: 0 } : b.pos;
    }
    this.camRig.update(dtReal, w.arena, camTarget, { x: ctx.ballX, y: ctx.ballY, z: ctx.ballZ }, {
      hasBall: !!me && b.owner === me.id,
      sprint: me ? sprintAmount(Math.hypot(me.vel.x, me.vel.z)) : 0,
      surge: me ? surgeLevel(me) : 0,
      shakeEnabled: this.settings.cameraShake,
      vel: me ? me.vel : undefined,
      orbitTarget,
      keeper: !!me && me.isGK && !(b.owner === me.id && b.held),
      shoulder: this.settings.shiftLock,
    });

    // Atmosphere.
    this.updateExcitement(w, dtReal);
    this.stadium?.update(dtReal, this.time, this.excitement, this.renderer.camera.position);
    this.effects.update(ctx.dt);
    this.audio.setListener({ x: this.renderer.camera.position.x, z: this.renderer.camera.position.z, yaw: this.camRig.forwardYaw });
    this.audio.updateCrowd(this.excitement, dtReal, this.state !== 'menu');

    // HUD.
    const showClickToPlay = this.state === 'playing' && !this.input.mouseActive && !this.testInput && this.controlStyle !== 'touch';
    this.updateTouch(w, s.humanId);
    this.updateAdmin(w, s.humanId);
    if ((this.clickToPlay.style.display !== 'none') !== showClickToPlay) this.clickToPlay.style.display = showClickToPlay ? 'flex' : 'none';
    if (this.state === 'playing' || this.state === 'paused') {
      const { width, height } = this.renderer.size;
      this.hud.update(
        {
          world: w,
          humanId: s.humanId,
          fps: this.fps,
          showFps: this.settings.showFps,
          nameTags: this.settings.nameTags,
          project: (x, y, z) => this.project(x, y, z, width, height),
          width,
          height,
          freeplay: s.opts.mode === 'freeplay',
          ballCam: this.camRig.ballCam,
          gamepad: this.input.gamepadConnected,
          net: s.online ? { ping: this.net?.ping ?? 0, reconnecting: !this.net || this.net.dropped } : null,
          passTarget: this.passTargetFor(w, me),
          drill: s instanceof GameSession && s.drill ? { round: s.drill.round, saves: s.drill.saves, goals: s.drill.goals } : null,
        },
        now,
      );
    }
    this.moveDebug?.update(s.humanId >= 0 ? w.players[s.humanId] : undefined, s.online, dtReal);

    this.renderer.render();
  }

  /** Show/hide the touch controls and keep their labels in step with the play. */
  // --- Admin panel (type the secret word in a match) -------------------------------------

  private toggleAdmin(): void {
    const open = !this.admin.open;
    this.admin.setOpen(open);
    if (!open) return;
    this.admin.setNote(
      this.session instanceof NetSession
        ? 'Online: works only for admin accounts set on the server (ADMIN_USERS), and everyone in the room is told.'
        : 'Offline: applies to you right away. Type the word again to close.',
    );
    // Free the mouse so the panel can be clicked, without pausing the game.
    if (this.input.pointerLocked) {
      this.lockReleasedForTouch = true;
      document.exitPointerLock();
    }
  }

  private onCheats(c: Cheats): void {
    if (this.session instanceof NetSession) this.net?.send('cheat', c);
  }

  /** Offline: the panel's cheats ride on your player; the panel only shows during play. */
  private updateAdmin(w: World, humanId: number): void {
    if (this.admin.open && this.state !== 'playing' && this.state !== 'paused') this.admin.setOpen(false);
    if (this.session instanceof NetSession) return;
    const me = humanId >= 0 ? w.players[humanId] : undefined;
    if (!me) return;
    me.cheatFly = this.admin.state.fly;
    me.cheatGoal = this.admin.state.goal;
  }

  private updateTouch(w: World, humanId: number): void {
    const me = humanId >= 0 ? w.players[humanId] : undefined;
    const on = this.controlStyle === 'touch' && this.touchActive && this.state === 'playing' && !!me;
    this.touch.setVisible(on);
    this.hud.setTouchMode(on);
    if (!on || !me) return;
    const sess = this.session;
    this.touch.setPractice(sess instanceof GameSession && sess.opts.mode === 'freeplay' && !sess.drill);
    const b = w.ball;
    const hasBall = b.owner === me.id;
    this.touch.update({
      hasBall,
      holding: hasBall && b.held,
      isGK: me.isGK,
      opponentHasBall: b.owner >= 0 && w.players[b.owner]!.team !== me.team,
      charging: me.chargeKind === 'shoot',
    });
  }

  /**
   * The teammate a ground pass would go to right now (the pass assist's pick from the current
   * aim), so the HUD can mark them before the button is pressed. -1 when not on the ball.
   */
  private passTargetFor(w: World, me: World['players'][number] | undefined): number {
    if (!me || w.ball.owner !== me.id || w.ball.held) return -1;
    const a = this.aimProbe;
    a.aimOX = this.aimO.x;
    a.aimOY = this.aimO.y;
    a.aimOZ = this.aimO.z;
    a.aimDX = this.aimD.x;
    a.aimDY = this.aimD.y;
    a.aimDZ = this.aimD.z;
    const hit = aimTarget(w, a);
    return findPassTarget(w, me, hit.x, hit.z)?.id ?? -1;
  }

  private project(x: number, y: number, z: number, width: number, height: number): ScreenPoint {
    const cam = this.renderer.camera;
    this.projV.set(x, y, z);
    cam.getWorldDirection(this.camFwd);
    const front = this.projV.clone().sub(cam.position).dot(this.camFwd) > 0.1;
    this.projV.project(cam);
    return { x: (this.projV.x * 0.5 + 0.5) * width, y: (-this.projV.y * 0.5 + 0.5) * height, front };
  }

  private handlePhase(w: World): void {
    const ph = w.match.phase;
    if (ph !== this.lastPhase) {
      this.lastPhase = ph;
      const s = this.session!;
      const me = s.humanId >= 0 ? w.players[s.humanId] : undefined;
      if (ph === 'kickoff') {
        if (this.state === 'playing' || this.state === 'menu') {
          if (me) {
            this.camRig.setMode('follow');
            this.camRig.faceYaw(attackSign(me.team) < 0 ? Math.PI : 0);
          }
        }
      } else if (ph === 'goal') {
        this.camRig.setMode('orbit');
      } else if (ph === 'ended') {
        this.endedAt = this.time;
        this.camRig.setMode('orbit');
        if (this.state === 'playing') {
          const winner = w.match.winner;
          const mine = me ? me.team : 0;
          this.hud.banner('FULL TIME', winner === -1 ? 'Draw' : winner === mine ? 'You win!' : 'You lose', 'info', 2400);
        }
      } else if (ph === 'playing' && me && this.state !== 'menu') {
        this.camRig.setMode('follow');
      }
      if (this.state === 'menu' && ph !== 'ended') this.camRig.setMode('broadcast');
    }
    if (ph === 'ended' && this.endedAt >= 0) {
      if (this.state === 'menu') {
        // Attract mode loops forever.
        if (this.time - this.endedAt > 3) this.startAttractQuiet();
      } else if (this.state === 'playing' && this.time - this.endedAt > 2.8) {
        this.showResults();
      }
    }
  }

  private startAttractQuiet(): void {
    const menuScreen = this.menu.current;
    this.loadSession({ mode: 'match', teamSize: 3, difficulty: 'pro', duration: 600, freeplayKeeper: false, spectate: true, playerName: '' });
    this.camRig.setMode('broadcast');
    if (menuScreen === 'none') this.menu.show('main');
  }

  private updateExcitement(w: World, dt: number): void {
    const b = w.ball;
    const a = w.arena;
    const goalDist = a.halfL - Math.abs(b.pos.z);
    const near = Math.max(0, 1 - goalDist / 14) * (Math.abs(b.pos.x) < a.boxHalfW + 4 ? 1 : 0.4);
    const speed = Math.min(1, Math.hypot(b.vel.x, b.vel.y, b.vel.z) / 28);
    this.goalBoost = Math.max(0, this.goalBoost - dt * 0.35);
    const shot = b.shotOnTarget ? 0.35 : 0;
    const target = Math.min(1, near * 0.55 + speed * 0.25 + shot + this.goalBoost);
    this.excitement += (target - this.excitement) * Math.min(1, dt * 3);
  }

  private handleEvents(events: SimEvent[]): void {
    const s = this.session!;
    const w = s.world;
    const inMenu = this.state === 'menu';
    for (const e of events) {
      switch (e.type) {
        case 'kick': {
          if (!inMenu) this.audio.kick(e.x, e.z, e.power, e.kind);
          if (e.y < 0.5 && e.power > 0.3) this.effects.turf(e.x, e.z, e.power);
          if (e.player === s.humanId && (e.kind === 'shot' || e.kind === 'volley' || e.kind === 'bicycle')) this.camRig.shake(0.03 + e.power * 0.05);
          break;
        }
        case 'bounce':
          if (!inMenu) this.audio.bounce(e.x, e.z, e.speed, e.surface);
          if (e.surface === 'post' && e.speed > 6) {
            this.effects.sparks(e.x, e.y, e.z);
            if (!inMenu) this.hud.banner('POST!', '', 'save', 900);
          }
          break;
        case 'netHit':
          this.stadium?.netHit(e.goal, e.x, e.y, e.speed);
          break;
        case 'tackle':
          if (!inMenu && e.success) this.audio.thud(w.players[e.player]!.pos.x, w.players[e.player]!.pos.z, 0.7);
          break;
        case 'slide': {
          const p = w.players[e.player]!;
          if (!inMenu) this.audio.scrape(p.pos.x, p.pos.z);
          this.effects.turf(p.pos.x, p.pos.z, 0.6);
          break;
        }
        case 'knockdown': {
          const p = w.players[e.player]!;
          if (!inMenu) this.audio.thud(p.pos.x, p.pos.z, 1);
          if (e.player === s.humanId) this.camRig.shake(0.08);
          break;
        }
        case 'bump':
          if (!inMenu && e.speed > 4) this.audio.thud(w.players[e.a]!.pos.x, w.players[e.a]!.pos.z, Math.min(1, e.speed / 9));
          break;
        case 'dive': {
          const p = w.players[e.player]!;
          if (!inMenu) this.audio.whoosh(p.pos.x, p.pos.z);
          break;
        }
        case 'surge': {
          const p = w.players[e.player]!;
          if (!inMenu) this.audio.surge(p.pos.x, p.pos.z, e.power);
          this.effects.surgeRing(p.pos.x, p.pos.z, e.power);
          break;
        }
        case 'land': {
          const p = w.players[e.player]!;
          if (e.speed > 4) this.effects.turf(p.pos.x, p.pos.z, 0.25);
          break;
        }
        case 'save':
          if (!inMenu) {
            const p = w.players[e.player]!;
            this.hud.banner(e.kind === 'catch' ? 'SAVE!' : 'PARRIED!', p.name, 'save', 1100);
            this.goalBoost = Math.max(this.goalBoost, 0.4);
            this.audio.roar(0.45);
          }
          break;
        case 'goal': {
          const g = e.info;
          const scorer = g.scorer >= 0 ? w.players[g.scorer] : undefined;
          const assist = g.assist >= 0 ? w.players[g.assist] : undefined;
          const team = BRAND.teams[g.team];
          const gz = g.team === 0 ? w.arena.halfL : -w.arena.halfL;
          this.effects.confetti(0, 3, gz * 0.92, [team.primary, team.secondary, '#ffffff', team.ui]);
          this.goalBoost = 1;
          if (!inMenu) {
            const sub = g.ownGoal
              ? `Own goal${scorer ? ' · ' + scorer.name : ''}`
              : `${scorer ? scorer.name : team.name}${assist ? ' · assist ' + assist.name : ''} · ${g.speed.toFixed(0)} m/s`;
            this.hud.banner('GOAL!', sub, `goal t${g.team}`, 2600);
            const me = s.humanId >= 0 ? w.players[s.humanId] : undefined;
            if (me && g.team !== me.team && s.opts.mode === 'match') this.audio.groan();
            this.audio.roar(1);
            if (s.opts.mode === 'match' && !s.online) this.slowMoT = 0.9;
          }
          break;
        }
        case 'whistle':
          if (!inMenu) this.audio.whistle(e.kind === 'end' ? 'triple' : e.kind === 'goal' ? 'long' : 'short');
          if (!inMenu && e.kind === 'kickoff') this.hud.banner('GO!', '', 'count go', 700);
          if (e.kind === 'kickoff') this.kickoffNote = '';
          // Overtime restarts with a kickoff countdown; the note rides under its numbers.
          if (e.kind === 'overtime') this.kickoffNote = 'Golden goal · next goal wins';
          break;
        case 'countdown':
          if (!inMenu) {
            this.audio.beep(false);
            this.hud.banner(String(e.n), this.kickoffNote, 'count', 850);
          }
          break;
        case 'whiff':
          break;
        default:
          break;
      }
    }
  }
}

/** localStorage, or null where it is blocked (private mode, sandboxed frames). */
function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The main pointer is a finger (a tablet, or a Surface without its keyboard). */
function primaryTouch(): boolean {
  try {
    return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && deviceHasTouch();
  } catch {
    return false;
  }
}

/** RP change with a typographic minus, matching the ladder screens. */
function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `\u2212${-n}` : '0';
}
