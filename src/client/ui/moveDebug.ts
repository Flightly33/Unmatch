// Development-only movement overlay. app.ts loads this module behind `import.meta.env.DEV`,
// so production builds never contain it. Press F8 (or open the page with ?debug=move) to
// show it.
//
// It reads the local player's locomotion state every frame (speed graph, phase, cut, Surge,
// stamina) and exposes every MOVE tuning value as a slider. The sliders edit the shared
// config the local simulation reads, so tuning only works offline: in an online match the
// server's copy is authoritative and changing the client's would break prediction.

import { MOVE, MOVE_DEFAULTS, surgeLevel, type MoveTuning, type PlayerState } from '../../sim';
import { h } from './dom';
import './moveDebug.css';

type Key = keyof MoveTuning;

const GRAPH_W = 276;
const GRAPH_H = 56;
const GRAPH_SECONDS = 3;

function stepFor(v: number): number {
  const a = Math.abs(v);
  if (a >= 10) return 0.1;
  if (a >= 1) return 0.01;
  if (a >= 0.1) return 0.005;
  return 0.001;
}

export class MoveDebug {
  private readonly root: HTMLElement;
  private readonly readout: HTMLElement;
  private readonly note: HTMLElement;
  private readonly graph: HTMLCanvasElement;
  private readonly g: CanvasRenderingContext2D | null;
  private readonly rows = new Map<Key, { input: HTMLInputElement; value: HTMLElement; row: HTMLElement }>();
  private readonly speeds: number[] = [];
  private sampleT = 0;
  private visible: boolean;
  private online = false;

  constructor(parent: HTMLElement, startVisible: boolean) {
    this.visible = startVisible;
    this.readout = h('pre', { class: 'md-readout' });
    this.note = h('div', { class: 'md-note' });
    this.graph = h('canvas', { width: String(GRAPH_W), height: String(GRAPH_H), class: 'md-graph' });
    this.g = this.graph.getContext('2d');
    const filter = h('input', { type: 'search', placeholder: 'filter values…', class: 'md-filter' });
    filter.addEventListener('input', () => {
      const q = filter.value.trim().toLowerCase();
      for (const [k, r] of this.rows) r.row.style.display = !q || k.toLowerCase().includes(q) ? '' : 'none';
    });
    const list = h('div', { class: 'md-list' });
    for (const key of Object.keys(MOVE_DEFAULTS) as Key[]) {
      const def = MOVE_DEFAULTS[key];
      const max = Math.max(1, def * 2.5);
      const input = h('input', { type: 'range', min: '0', max: String(max), step: String(stepFor(def)), value: String(MOVE[key]) });
      const value = h('span', { class: 'md-val' });
      const row = h('label', { class: 'md-row', title: `default ${def}` }, h('span', { class: 'md-key' }, key), input, value);
      input.addEventListener('input', () => {
        MOVE[key] = Number(input.value);
        this.refreshRow(key);
      });
      this.rows.set(key, { input, value, row });
      list.append(row);
      this.refreshRow(key);
    }
    const reset = h('button', { type: 'button' }, 'Reset all');
    reset.addEventListener('click', () => {
      Object.assign(MOVE, MOVE_DEFAULTS);
      for (const k of this.rows.keys()) this.refreshRow(k);
    });
    const copy = h('button', { type: 'button' }, 'Copy changes');
    copy.addEventListener('click', () => {
      const changed: Partial<Record<Key, number>> = {};
      for (const k of this.rows.keys()) if (MOVE[k] !== MOVE_DEFAULTS[k]) changed[k] = MOVE[k];
      const text = JSON.stringify(changed, null, 2);
      void navigator.clipboard?.writeText(text).catch(() => undefined);
      console.info('[move tuning]', text);
    });
    this.root = h(
      'div',
      { class: 'move-debug' },
      h('div', { class: 'md-head' }, h('b', {}, 'Movement (dev)'), h('span', {}, 'F8 hides')),
      this.graph,
      this.readout,
      h('div', { class: 'md-buttons' }, reset, copy),
      this.note,
      filter,
      list,
    );
    // Keep the game's input handlers (window / document listeners) out of the panel.
    for (const ev of ['keydown', 'keyup', 'mousedown', 'mouseup', 'wheel'] as const) {
      this.root.addEventListener(ev, (e) => e.stopPropagation());
    }
    window.addEventListener('keydown', (e) => {
      if (e.code === 'F8') {
        e.preventDefault();
        this.visible = !this.visible;
        this.root.style.display = this.visible ? '' : 'none';
      }
    });
    this.root.style.display = this.visible ? '' : 'none';
    parent.append(this.root);
  }

  private refreshRow(key: Key): void {
    const r = this.rows.get(key);
    if (!r) return;
    const v = MOVE[key];
    r.input.value = String(v);
    r.value.textContent = String(Math.round(v * 1000) / 1000);
    r.row.classList.toggle('changed', v !== MOVE_DEFAULTS[key]);
  }

  update(me: PlayerState | undefined, online: boolean, dt: number): void {
    if (online !== this.online) {
      this.online = online;
      for (const r of this.rows.values()) r.input.disabled = online;
      this.note.textContent = online ? 'Online match: tuning is off (the server is authoritative).' : '';
    }
    if (!this.visible) return;
    const speed = me ? Math.hypot(me.vel.x, me.vel.z) : 0;
    this.sampleT += dt;
    if (this.sampleT >= 1 / 60) {
      this.sampleT = 0;
      this.speeds.push(speed);
      if (this.speeds.length > GRAPH_SECONDS * 60) this.speeds.shift();
    }
    this.drawGraph();
    if (!me) {
      this.readout.textContent = 'no local player';
      return;
    }
    const f = (v: number, d = 2): string => v.toFixed(d);
    this.readout.textContent = [
      `speed ${f(speed)} m/s   vy ${f(me.vel.y)}   ${me.onGround ? 'ground' : 'air'}`,
      `loco ${me.loco}   action ${me.action}`,
      `cut ${f(me.cutT, 3)} (k ${f(me.cutK)}, side ${me.cutSide})   push-off ${f(me.pushT)}`,
      `surge ${f(surgeLevel(me))} (t ${f(me.surgeT)}, pow ${f(me.surgePow)})   cooldown ${f(me.cdSurge)}`,
      `stamina ${f(me.stamina)}${me.exhausted ? ' EXHAUSTED' : ''}   sprinting ${me.sprinting ? 'yes' : 'no'}`,
      `stance ${me.stance ? 'on' : 'off'}   close control ${me.dribbling ? 'on' : 'off'}`,
      `flinch ${f(me.flinchT)}   landing ${f(me.landT)}`,
    ].join('\n');
  }

  private drawGraph(): void {
    const g = this.g;
    if (!g) return;
    g.clearRect(0, 0, GRAPH_W, GRAPH_H);
    const top = Math.max(MOVE.sprintSpeed + MOVE.surgeSpeed, 1);
    const y = (v: number): number => GRAPH_H - 2 - (v / top) * (GRAPH_H - 4);
    // Reference lines: jog and sprint.
    g.strokeStyle = 'rgba(255,255,255,0.15)';
    g.lineWidth = 1;
    for (const ref of [MOVE.jogSpeed, MOVE.sprintSpeed]) {
      g.beginPath();
      g.moveTo(0, y(ref));
      g.lineTo(GRAPH_W, y(ref));
      g.stroke();
    }
    const n = this.speeds.length;
    if (n < 2) return;
    g.strokeStyle = '#5fd0ff';
    g.lineWidth = 1.5;
    g.beginPath();
    const step = GRAPH_W / (GRAPH_SECONDS * 60);
    const x0 = GRAPH_W - (n - 1) * step;
    for (let i = 0; i < n; i++) {
      const px = x0 + i * step;
      if (i === 0) g.moveTo(px, y(this.speeds[i]!));
      else g.lineTo(px, y(this.speeds[i]!));
    }
    g.stroke();
  }
}
