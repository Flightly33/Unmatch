// Rebindable keyboard/mouse actions and the fixed gamepad layout (standard mapping).
// Codes are KeyboardEvent.code values, or Mouse0/Mouse1/Mouse2 for mouse buttons.

import { BTN } from '../../sim';

export type ActionName =
  | 'forward'
  | 'back'
  | 'left'
  | 'right'
  | 'sprint'
  | 'shoot'
  | 'pass'
  | 'lob'
  | 'push'
  | 'jump'
  | 'slide'
  | 'stance'
  | 'dive'
  | 'dash'
  | 'tackle'
  | 'ballCam';

export interface ActionInfo {
  label: string;
  /** What it does, shown in the controls guide. */
  help: string;
  /** Sim button bit, or 0 for client-only actions (movement axes, camera). */
  bit: number;
}

export const ACTIONS: Record<ActionName, ActionInfo> = {
  forward: { label: 'Move forward', help: 'Camera-relative movement', bit: 0 },
  back: { label: 'Move back', help: '', bit: 0 },
  left: { label: 'Move left', help: '', bit: 0 },
  right: { label: 'Move right', help: '', bit: 0 },
  sprint: { label: 'Sprint', help: 'Hold. About 1.5x jog speed; drains stamina, and slower with the ball. Sharp turns at full speed plant a foot and cost speed', bit: BTN.SPRINT },
  shoot: {
    label: 'Shoot / tackle',
    help: 'Hold to charge, release to shoot at the crosshair. Hold Pass (right mouse) while charging to curl it: A/D pick the side, otherwise it bends right to left. In the air with the ball beside you: sideways jump kick. Without the ball: volley/header when it arrives, or a standing tackle on a nearby opponent',
    bit: BTN.SHOOT,
  },
  pass: {
    label: 'Pass',
    help: 'Tap for a short pass toward the crosshair (snaps to a teammate in the cone), hold for a driven pass. Without the ball: first-time pass or header',
    bit: BTN.PASS,
  },
  lob: { label: 'Lob pass', help: 'Hold and release for a lofted pass over defenders', bit: BTN.LOB },
  push: { label: 'Push ball', help: 'Knock the ball ahead and surge after it', bit: BTN.PUSH },
  jump: { label: 'Jump / flick', help: 'Jump for headers. With the ball: flick it up over a defender', bit: BTN.JUMP },
  slide: { label: 'Slide tackle', help: 'Momentum slide. Big reward, long recovery if you miss. With the ball: rainbow flick over your head', bit: BTN.SLIDE },
  stance: { label: 'Stance / close control', help: 'Hold. Without the ball: defensive stance, lower and quicker side-steps, bigger tackle reach. With it: close-control dribble, slower and tight to your feet, square to the camera for quick side-steps', bit: BTN.STANCE },
  dive: { label: 'Dive', help: 'Goalkeeper: dive toward the crosshair. Outfield: diving header/block', bit: BTN.DIVE },
  dash: { label: 'Surge', help: 'A short burst above sprint speed (costs stamina, then a cooldown; weaker when tired)', bit: BTN.DASH },
  tackle: { label: 'Standing tackle', help: 'Poke the ball off an opponent (also on Shoot when one is close)', bit: BTN.TACKLE },
  ballCam: { label: 'Ball camera', help: 'Toggle camera tracking the ball', bit: 0 },
};

export const ACTION_ORDER: ActionName[] = [
  'forward', 'back', 'left', 'right', 'sprint', 'shoot', 'pass', 'lob', 'push', 'jump',
  'slide', 'stance', 'dive', 'dash', 'tackle', 'ballCam',
];

export type Bindings = Record<ActionName, string[]>;

/**
 * Simple (default): fewer keys, with context deciding what a key does. C slides, or dives
 * as the keeper; E pushes the ball ahead and surges after it when you have it, and surges
 * when you don't; Pass tapped passes, held with the ball at your feet lobs; Q is defensive
 * stance, or close control with the ball. Advanced: every action on its own key.
 */
export type ControlScheme = 'simple' | 'advanced';

/** Actions shown (guides, rebinding) in the Simple scheme; the others still work if pressed. */
export const SIMPLE_ACTIONS: readonly ActionName[] = [
  'forward', 'back', 'left', 'right', 'sprint', 'shoot', 'pass', 'jump', 'slide', 'push', 'stance', 'ballCam',
];

/** Label/help overrides for actions whose meaning widens in the Simple scheme. */
export const SIMPLE_INFO: Partial<Record<ActionName, { label: string; help: string }>> = {
  shoot: { label: 'Shoot / tackle', help: 'Hold to charge, release to shoot at the crosshair. Hold right mouse too to curl it (A/D pick the side). Jump, then shoot a ball beside you for a sideways jump kick. Without the ball: volley, header, or tackle' },
  pass: { label: 'Pass / lob', help: 'Tap to pass toward the crosshair (snaps to a teammate). Hold with the ball at your feet to lob' },
  slide: { label: 'Slide / rainbow', help: 'Slide tackle. With the ball: rainbow flick over your head. As the goalkeeper: dive toward the crosshair' },
  push: { label: 'Surge', help: 'A short burst above sprint speed (stamina, then a cooldown). With the ball: knock it ahead and surge after it' },
  stance: { label: 'Stance / close control', help: 'Hold. Without the ball: defensive stance. With it: close-control dribble, tight to your feet, quick side-steps' },
};

export function actionInfo(a: ActionName, scheme: ControlScheme): { label: string; help: string } {
  const base = ACTIONS[a];
  const o = scheme === 'simple' ? SIMPLE_INFO[a] : undefined;
  return { label: o?.label ?? base.label, help: o?.help ?? base.help };
}

export function schemeActions(scheme: ControlScheme): readonly ActionName[] {
  return scheme === 'simple' ? SIMPLE_ACTIONS : ACTION_ORDER;
}

export const DEFAULT_BINDINGS: Bindings = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  sprint: ['ShiftLeft'],
  shoot: ['Mouse0'],
  pass: ['Mouse2'],
  lob: ['KeyF'],
  push: ['KeyE'],
  jump: ['Space'],
  slide: ['KeyC'],
  stance: ['KeyQ'],
  dive: ['KeyR'],
  dash: ['KeyX'],
  tackle: ['Mouse1'],
  // The brief also listed C for ball camera, which collides with slide tackle; V is free.
  ballCam: ['KeyV'],
};

/** Keys the game reserves (never rebindable): menu/pause, help overlay, practice tools. */
export const RESERVED_CODES = new Set(['Escape', 'Tab', 'F11', 'F12', 'KeyH', 'KeyB', 'KeyN']);

export function codeLabel(code: string): string {
  if (code === 'Mouse0') return 'Left Mouse';
  if (code === 'Mouse1') return 'Middle Mouse';
  if (code === 'Mouse2') return 'Right Mouse';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Arrow')) return code.slice(5) + ' Arrow';
  const map: Record<string, string> = {
    ShiftLeft: 'Left Shift',
    ShiftRight: 'Right Shift',
    ControlLeft: 'Left Ctrl',
    ControlRight: 'Right Ctrl',
    AltLeft: 'Left Alt',
    AltRight: 'Right Alt',
    Space: 'Space',
    CapsLock: 'Caps Lock',
    Backquote: '`',
    Enter: 'Enter',
  };
  return map[code] ?? code;
}

/** Standard-mapping gamepad layout (fixed; shown in the controls guide). */
export const GAMEPAD = {
  shoot: 7, // RT
  pass: 5, // RB
  lobOrStance: 4, // LB: lob with the ball, defensive stance without it (Simple: stance / close control)
  stance: 10, // L3: stance / close control
  sprint: 6, // LT
  jump: 0, // A / Cross
  slide: 1, // B / Circle
  push: 2, // X / Square
  dive: 3, // Y / Triangle
  dash: 13, // D-pad down: surge
  tackle: 12, // D-pad up
  ballCam: 11, // R3
  pause: 9, // Start / Options
} as const;

export const GAMEPAD_GUIDE_SIMPLE: [string, string][] = [
  ['Left stick', 'Move'],
  ['Right stick', 'Camera / aim'],
  ['RT', 'Shoot (hold to charge) / tackle'],
  ['RB', 'Pass (hold with the ball to lob) · while charging RT: curve'],
  ['LT', 'Sprint'],
  ['A / Cross', 'Jump / flick'],
  ['B / Circle', 'Slide tackle / keeper dive · with the ball: rainbow flick'],
  ['X / Square', 'Surge (with the ball: push it ahead and surge after it)'],
  ['LB or L3', 'Defensive stance · with the ball: close control'],
  ['R3', 'Ball camera'],
  ['Start', 'Pause'],
];

export const GAMEPAD_GUIDE: [string, string][] = [
  ['Left stick', 'Move'],
  ['Right stick', 'Camera / aim'],
  ['RT', 'Shoot (hold to charge) / tackle'],
  ['RB', 'Pass (hold for driven pass) · while charging RT: curve'],
  ['LB', 'Lob pass with the ball, defensive stance without it'],
  ['L3', 'Stance · with the ball: close control'],
  ['LT', 'Sprint'],
  ['A / Cross', 'Jump / flick'],
  ['B / Circle', 'Slide tackle · with the ball: rainbow flick'],
  ['X / Square', 'Push ball'],
  ['Y / Triangle', 'Dive'],
  ['D-pad down', 'Surge'],
  ['D-pad up', 'Standing tackle'],
  ['R3', 'Ball camera'],
  ['Start', 'Pause'],
];
