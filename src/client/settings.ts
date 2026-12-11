// Player settings, persisted to localStorage. Loading is defensive: unknown or out-of-range
// values fall back to defaults so a stale or hand-edited save can never break the game.

import { STORAGE_PREFIX } from './branding';
import { ACTION_ORDER, DEFAULT_BINDINGS, RESERVED_CODES, type Bindings, type ControlScheme } from './input/bindings';

export type QualityPreset = 'low' | 'medium' | 'high';

export interface Settings {
  version: 1;
  // Camera & gameplay
  mouseSensitivity: number;
  gamepadSensitivity: number;
  invertY: boolean;
  fov: number;
  cameraDistance: number;
  ballCamDefault: boolean;
  nameTags: boolean;
  cameraShake: boolean;
  /** Body always faces the camera; A/S/D side-step and backpedal (on by default). */
  shiftLock: boolean;
  // Graphics
  quality: QualityPreset;
  autoResolution: boolean;
  renderScale: number;
  showFps: boolean;
  // Audio
  masterVolume: number;
  sfxVolume: number;
  crowdVolume: number;
  // Controls
  controlScheme: ControlScheme;
  bindings: Bindings;
  // Profile
  playerName: string;
  /** Multiplayer server address chosen in Play Online → Server ('' = automatic). */
  serverUrl: string;
}

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  mouseSensitivity: 1,
  gamepadSensitivity: 1,
  invertY: false,
  fov: 72,
  cameraDistance: 4.6,
  ballCamDefault: false,
  nameTags: true,
  cameraShake: true,
  shiftLock: true,
  quality: 'medium',
  autoResolution: true,
  renderScale: 1,
  showFps: false,
  masterVolume: 0.8,
  sfxVolume: 0.9,
  crowdVolume: 0.6,
  controlScheme: 'simple',
  bindings: structuredClone(DEFAULT_BINDINGS),
  playerName: 'You',
  serverUrl: '',
};

const KEY = `${STORAGE_PREFIX}.settings.v1`;

const num = (v: unknown, def: number, lo: number, hi: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;
const bool = (v: unknown, def: boolean): boolean => (typeof v === 'boolean' ? v : def);

export function sanitizeSettings(raw: unknown): Settings {
  const d = DEFAULT_SETTINGS;
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof Settings, unknown>>;
  const quality = r.quality === 'low' || r.quality === 'medium' || r.quality === 'high' ? r.quality : d.quality;
  const bindings = structuredClone(DEFAULT_BINDINGS);
  const rb = r.bindings && typeof r.bindings === 'object' ? (r.bindings as Record<string, unknown>) : {};
  for (const a of ACTION_ORDER) {
    const codes = rb[a];
    if (Array.isArray(codes)) {
      const ok = codes.filter((c): c is string => typeof c === 'string' && c.length < 32 && !RESERVED_CODES.has(c));
      bindings[a] = ok.slice(0, 2);
    }
  }
  const name = typeof r.playerName === 'string' ? r.playerName.replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 14) : '';
  return {
    version: 1,
    mouseSensitivity: num(r.mouseSensitivity, d.mouseSensitivity, 0.1, 4),
    gamepadSensitivity: num(r.gamepadSensitivity, d.gamepadSensitivity, 0.1, 4),
    invertY: bool(r.invertY, d.invertY),
    fov: num(r.fov, d.fov, 55, 95),
    cameraDistance: num(r.cameraDistance, d.cameraDistance, 3.2, 7),
    ballCamDefault: bool(r.ballCamDefault, d.ballCamDefault),
    nameTags: bool(r.nameTags, d.nameTags),
    cameraShake: bool(r.cameraShake, d.cameraShake),
    shiftLock: bool(r.shiftLock, d.shiftLock),
    quality,
    autoResolution: bool(r.autoResolution, d.autoResolution),
    renderScale: num(r.renderScale, d.renderScale, 0.5, 1),
    showFps: bool(r.showFps, d.showFps),
    masterVolume: num(r.masterVolume, d.masterVolume, 0, 1),
    sfxVolume: num(r.sfxVolume, d.sfxVolume, 0, 1),
    crowdVolume: num(r.crowdVolume, d.crowdVolume, 0, 1),
    controlScheme: r.controlScheme === 'advanced' ? 'advanced' : 'simple',
    bindings,
    playerName: name || d.playerName,
    serverUrl: typeof r.serverUrl === 'string' && /^(https?|wss?):\/\/[^\s]{1,200}$/i.test(r.serverUrl.trim()) ? r.serverUrl.trim() : '',
  };
}

export function loadSettings(): Settings {
  try {
    const s = localStorage.getItem(KEY);
    return sanitizeSettings(s ? JSON.parse(s) : null);
  } catch {
    return sanitizeSettings(null);
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Private mode / quota: settings just won't persist.
  }
}

/** Pick a sensible first-run preset from the device. */
export function guessQuality(): QualityPreset {
  const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const cores = navigator.hardwareConcurrency ?? 4;
  if (mobile || cores <= 2) return 'low';
  if (cores >= 8) return 'high';
  return 'medium';
}

export function hasSavedSettings(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}
