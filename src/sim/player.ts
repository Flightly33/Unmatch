// Player locomotion, one unified controller for every player (human, bot, network): velocity
// with speed-dependent acceleration and braking, arcs that widen with speed, sharp cuts with a
// planted foot, full reversals that brake along the old line before pushing off, a stamina-
// weighted sprint, the Surge burst, close-control and defensive stances, flinches, landings.
// All tuning lives in config.ts (MOVE). Deterministic: the server and every client run it.

import { constrainPlayer, inBox, ownGoalZ, wallDistance, type SdfOut } from './arena';
import { CHEAT, GRAVITY, MOVE, PLAYER } from './config';
import { BTN, type PlayerInput, type PlayerState, type RosterEntry, type World } from './types';
import { angleDiff, clamp, lerp, turnToward, v3, yawOf } from './vec';

export function createPlayer(id: number, entry: RosterEntry, slot: number): PlayerState {
  return {
    id,
    team: entry.team,
    slot,
    name: entry.name,
    number: entry.number,
    isBot: entry.isBot,
    pos: v3(),
    vel: v3(),
    yaw: entry.team === 0 ? 0 : Math.PI,
    onGround: true,
    stamina: 1,
    exhausted: false,
    sprintIdle: 10,
    sprinting: false,
    stance: false,
    dribbling: false,
    isGK: false,
    loco: 'idle',
    cutT: 0,
    cutSide: 1,
    cutK: 0,
    pushT: 0,
    surgeT: 0,
    surgeDur: 0,
    surgePow: 0,
    cdSurge: 0,
    flinchT: 0,
    flinchX: 0,
    flinchZ: 0,
    landT: 0,
    action: 'none',
    actionT: 0,
    actionDur: 0,
    contactT: 0,
    actionDone: false,
    actionDirX: 0,
    actionDirZ: 1,
    actionSide: 1,
    actionPower: 0,
    actionVariant: 0,
    strikeType: 'kick',
    strikeIntent: 'shot',
    warpX: 0,
    warpZ: 0,
    actionFlag: false,
    charge: 0,
    chargeKind: 'none',
    curl: 0,
    cdSlide: 0,
    cdTackle: 0,
    cdDive: 0,
    cdPush: 0,
    cdJump: 0,
    noTouch: 0,
    holdTime: 0,
    prevButtons: 0,
    cheatFly: false,
    cheatGoal: false,
    stats: {
      goals: 0,
      assists: 0,
      shots: 0,
      shotsOnTarget: 0,
      saves: 0,
      passes: 0,
      passesCompleted: 0,
      tackles: 0,
      interceptions: 0,
      touches: 0,
    },
  };
}

export const fwdX = (p: PlayerState): number => Math.sin(p.yaw);
export const fwdZ = (p: PlayerState): number => Math.cos(p.yaw);
export const speedXZ = (p: PlayerState): number => Math.sqrt(p.vel.x * p.vel.x + p.vel.z * p.vel.z);

/** Actions whose velocity is fully scripted by the action system. */
export function isScripted(p: PlayerState): boolean {
  const a = p.action;
  return a === 'slide' || a === 'dive' || a === 'gkDive' || a === 'knockdown' || a === 'getup';
}

/** Actions that prevent controlling the ball. */
export function cannotControl(p: PlayerState): boolean {
  const a = p.action;
  return (
    a === 'slide' ||
    a === 'getup' ||
    a === 'knockdown' ||
    a === 'dive' ||
    a === 'gkDive' ||
    a === 'stumble' ||
    a === 'strike' ||
    a === 'tackle' ||
    p.noTouch > 0 ||
    p.chargeKind !== 'none' ||
    p.pos.y > 0.6
  );
}

const isKickAction = (a: string): boolean =>
  a === 'shoot' || a === 'pass' || a === 'lob' || a === 'flick' || a === 'gkThrow' || a === 'gkPunt';

const sdf: SdfOut = { nx: 0, nz: 0 };

const sstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Acceleration available at the current speed: explosive first steps, hard-won top speed. */
export function accelAt(s: number): number {
  const M = MOVE;
  if (s <= M.jogSpeed) return lerp(M.accelStart, M.accelJog, s / M.jogSpeed);
  return lerp(M.accelJog, M.accelSprint, clamp((s - M.jogSpeed) / (M.sprintSpeed - M.jogSpeed), 0, 1));
}

/** Braking with the stick released: firm when slow, longer from a sprint. */
export function brakeAt(s: number): number {
  return lerp(MOVE.brakeLow, MOVE.brakeHigh, clamp(s / MOVE.sprintSpeed, 0, 1));
}

/** 0..1 tiredness scale: 1 = fresh, fading below `tiredBelow` stamina. */
export function freshness(p: PlayerState): number {
  return clamp(p.stamina / MOVE.tiredBelow, 0, 1);
}

/** Current surge drive (0..1): ramps in fast, holds, eases out. */
export function surgeLevel(p: PlayerState): number {
  if (p.surgeT <= 0 || p.surgeDur <= 0) return 0;
  const t = p.surgeDur - p.surgeT;
  const tail = Math.min(0.35, p.surgeDur * 0.45);
  return p.surgePow * sstep(0, MOVE.surgeRamp, t) * (1 - sstep(p.surgeDur - tail, p.surgeDur, t));
}

/** Start a surge burst. Weaker with low stamina, never refused for it. */
export function beginSurge(w: World, p: PlayerState, dur: number, strength: number, cost: number): void {
  const fresh = clamp(p.stamina / Math.max(cost, MOVE.tiredBelow), 0, 1);
  p.surgePow = strength * lerp(MOVE.surgeMinStrength, 1, fresh);
  p.surgeT = dur;
  p.surgeDur = dur;
  p.stamina = Math.max(0, p.stamina - cost);
  p.sprintIdle = 0;
  w.events.push({ type: 'surge', player: p.id, power: p.surgePow });
}

/** Speed factor for moving off the facing direction (stances, aiming): backpedal is slowest. */
function directionFactor(p: PlayerState, wx: number, wz: number): number {
  const c = wx * Math.sin(p.yaw) + wz * Math.cos(p.yaw);
  return c >= 0 ? lerp(MOVE.strafeMul, 1, c) : lerp(MOVE.strafeMul, MOVE.backpedalMul, -c);
}

/** Shift-lock speed share by stick direction relative to facing. */
function lockDirectionFactor(p: PlayerState, wx: number, wz: number): number {
  const c = wx * Math.sin(p.yaw) + wz * Math.cos(p.yaw);
  // Keepers shuffle along the line at full speed.
  const side = p.isGK ? 1 : MOVE.lockStrafeMul;
  return c >= 0 ? lerp(side, 1, c) : lerp(side, MOVE.lockBackMul, -c);
}

/**
 * Shift-lock steering: velocity moves toward the stick target as a vector. The part along
 * the current run accelerates (with the usual speed curve) or brakes; the sideways part is
 * limited by grip, which falls with speed, so sprints still arc and jogs turn on a dime.
 */
function steerLocked(p: PlayerState, mx: number, mz: number, mag: number, target: number, s: number, control: number, agile: boolean, surge: number, dt: number): void {
  const M = MOVE;
  const tx = mag > 0.05 ? (mx / mag) * target : 0;
  const tz = mag > 0.05 ? (mz / mag) * target : 0;
  let ux: number, uz: number;
  if (s > 0.3) {
    ux = p.vel.x / s;
    uz = p.vel.z / s;
  } else if (mag > 0.05) {
    ux = mx / mag;
    uz = mz / mag;
  } else {
    ux = Math.sin(p.yaw);
    uz = Math.cos(p.yaw);
  }
  const dvx = tx - p.vel.x;
  const dvz = tz - p.vel.z;
  const par = dvx * ux + dvz * uz;
  const px = dvx - par * ux;
  const pz = dvz - par * uz;
  const sn = clamp(s / M.sprintSpeed, 0, 1);
  let parStep: number;
  if (par >= 0) {
    let acc = (agile ? M.agileAccel : accelAt(s)) * control;
    if (p.pushT > 0) acc += M.pushOffAccel * (p.pushT / M.pushOffTime);
    if (surge > 0) acc += M.surgeAccel * surge;
    parStep = Math.min(par, acc * dt);
  } else {
    const tl = Math.hypot(tx, tz);
    const sameWay = mag > 0.05 && tl > 0.1 && (tx * ux + tz * uz) / tl > 0.7;
    let dec: number;
    if (mag < 0.05) dec = agile ? M.agileAccel : brakeAt(s);
    else if (sameWay) dec = agile ? M.agileAccel : M.easeDecel; // settling to a lower cap
    else dec = lerp(M.lockReverseLow, M.lockReverseHigh, sn);
    parStep = Math.max(par, -dec * dt * (0.5 + 0.5 * control));
  }
  const pl = Math.hypot(px, pz);
  let grip = (agile ? Math.max(M.agileAccel, M.lockGripLow) : lerp(M.lockGripLow, M.lockGripHigh, sn * sn)) * (0.35 + 0.65 * control);
  if (surge > 0) grip *= lerp(1, M.surgeTurnMul, surge);
  const perpStep = pl > 1e-6 ? Math.min(pl, grip * dt) / pl : 0;
  p.vel.x += ux * parStep + px * perpStep;
  p.vel.z += uz * parStep + pz * perpStep;
  // A sideways step off the run counts toward the push-off lean.
  p.cutT = 0;
  const ns = Math.hypot(p.vel.x, p.vel.z);
  if (mag < 0.05) p.loco = ns > 0.6 ? 'brake' : 'idle';
  else if (par < -2.5 && ns > 2.5 && !(tx * ux + tz * uz > 0)) p.loco = 'brake';
  else {
    if (p.loco === 'brake' && ns < 2) p.pushT = M.pushOffTime; // planted, now drive away
    p.loco = 'move';
  }
}

export function updateLocomotion(w: World, p: PlayerState, inp: PlayerInput, dt: number, frozen: boolean): void {
  const M = MOVE;
  const ball = w.ball;
  const hasBall = ball.owner === p.id;
  const holding = hasBall && ball.held;
  const a = p.action;
  const scripted = isScripted(p);

  let mx = frozen ? 0 : inp.moveX;
  let mz = frozen ? 0 : inp.moveZ;
  let mag = Math.sqrt(mx * mx + mz * mz);
  if (mag > 1) {
    mx /= mag;
    mz /= mag;
    mag = 1;
  }

  // How much the stick matters during actions.
  let control = 1;
  let speedCap = Infinity;
  if (isKickAction(a)) {
    const before = p.actionT < p.contactT;
    control = before ? 0.35 : 0.6;
    speedCap = before ? 3.4 : 7;
  } else if (a === 'push') {
    control = 0.8;
  } else if (a === 'rainbow') {
    // Keep the run going: the ball drops ahead of you.
    control = 0.5;
  } else if (a === 'strike') {
    control = p.actionT < p.contactT ? 0.15 : 0.45;
    speedCap = p.actionT < p.contactT ? Infinity : 6;
  } else if (a === 'tackle') {
    control = 0.25;
  } else if (a === 'stumble') {
    control = 0.3;
    speedCap = 4;
  }

  p.pushT = Math.max(0, p.pushT - dt);
  p.flinchT = Math.max(0, p.flinchT - dt);
  p.landT = Math.max(0, p.landT - dt);
  if (p.surgeT > 0) p.surgeT = Math.max(0, p.surgeT - dt);
  if (scripted || frozen) p.surgeT = 0;
  const surge = surgeLevel(p);

  let s = Math.sqrt(p.vel.x * p.vel.x + p.vel.z * p.vel.z);
  p.sprinting = false;
  const agile = p.stance || p.dribbling;
  const aimOk = Math.abs(inp.aimDX) + Math.abs(inp.aimDZ) > 0.05;
  // Shift lock: a person steering with a camera always faces the camera heading.
  const locked = (inp.buttons & BTN.LOCK) !== 0 && aimOk && !frozen;

  if (!scripted && p.onGround) {
    // A surge with the stick at rest bursts straight ahead.
    if (surge > 0 && mag < 0.05) {
      mx = s > 0.5 ? p.vel.x / s : Math.sin(p.yaw);
      mz = s > 0.5 ? p.vel.z / s : Math.cos(p.yaw);
      mag = 1;
    }
    const sprintHeld = (inp.buttons & BTN.SPRINT) !== 0 || surge > 0;
    // Under shift lock you sprint only roughly the way you face.
    const fwdCos = mag > 0.05 ? (mx * Math.sin(p.yaw) + mz * Math.cos(p.yaw)) / mag : 1;
    const lockOk = !locked || fwdCos >= M.lockSprintCos || surge > 0;
    const canSprint = sprintHeld && mag > 0.3 && !agile && p.chargeKind === 'none' && !holding && control >= 0.8 && lockOk;
    let cap: number;
    if (p.dribbling) cap = M.dribbleSpeed;
    else if (p.stance) cap = M.stanceSpeed;
    else if (holding) cap = M.holdSpeed;
    else {
      const jog = hasBall ? M.ballJogSpeed : M.jogSpeed;
      cap = jog;
      if (canSprint) {
        const top = hasBall ? M.ballSprintSpeed : M.sprintSpeed;
        cap = jog + (top - jog) * lerp(M.tiredSprintKeep, 1, freshness(p));
        if (surge > 0) cap += (hasBall ? M.surgeBallSpeed : M.surgeSpeed) * surge;
      }
    }
    if (p.chargeKind !== 'none') cap *= M.chargeSpeedMul;
    const decoupled = agile || p.chargeKind !== 'none';
    if (locked && mag > 0.05 && surge <= 0) cap *= lockDirectionFactor(p, mx / mag, mz / mag);
    else if (decoupled && mag > 0.05) cap *= directionFactor(p, mx / mag, mz / mag);
    if (p.flinchT > 0) cap *= 1 - M.flinchSlow * (p.flinchT / M.flinchTime);
    if (p.landT > 0) cap *= 1 - M.landSlow * (p.landT / M.landRecover);
    const target = Math.min(cap * mag, speedCap);
    const sn = clamp(s / M.sprintSpeed, 0, 1);

    let dx = s > 1e-4 ? p.vel.x / s : Math.sin(p.yaw);
    let dz = s > 1e-4 ? p.vel.z / s : Math.cos(p.yaw);

    if (locked) {
      // Keepers shuffle on their toes: stance-like grip and acceleration along the line.
      steerLocked(p, mx, mz, mag, target, s, control, agile || (p.isGK && !holding && !p.sprinting), surge, dt);
      s = Math.sqrt(p.vel.x * p.vel.x + p.vel.z * p.vel.z);
      dx = s > 1e-4 ? p.vel.x / s : dx;
      dz = s > 1e-4 ? p.vel.z / s : dz;
    } else if (mag < 0.05) {
      // Stick released: brake over a few natural steps instead of stopping dead.
      p.cutT = 0;
      s = Math.max(0, s - (agile ? M.agileAccel : brakeAt(s)) * dt * (0.5 + 0.5 * control));
      p.loco = s > 0.6 ? 'brake' : 'idle';
    } else {
      const wx = mx / mag;
      const wz = mz / mag;
      if (s < 0.4 && p.loco !== 'pivot') {
        // From (nearly) standing: step straight off in the new direction.
        dx = wx;
        dz = wz;
        p.cutT = 0;
        s = Math.min(target, s + (agile ? M.agileAccel : accelAt(s)) * control * dt);
        p.loco = 'move';
      } else {
        const cur = Math.atan2(dx, dz);
        let diff = angleDiff(cur, Math.atan2(wx, wz));
        const ad = Math.abs(diff);
        // Next to a wall, never swing the run through it: the wall would cancel the turn
        // every tick and the player would slide along it the wrong way.
        if (ad > 0.5 && wallDistance(w.arena, p.pos.x, p.pos.z, sdf) < PLAYER.radius + 0.08) {
          const mid = cur + Math.sign(diff) * Math.min(ad * 0.5, Math.PI / 2);
          const into = Math.sin(mid) * sdf.nx + Math.cos(mid) * sdf.nz;
          const wantInto = wx * sdf.nx + wz * sdf.nz;
          if (into > 0.15 && wantInto < into) diff = diff - Math.sign(diff) * Math.PI * 2;
        }
        if (p.loco === 'pivot' && ad < 1.6) p.loco = 'move'; // changed their mind mid-pivot
        const steady = control >= 0.8 && p.chargeKind === 'none';
        if (p.loco !== 'pivot' && p.cutT <= 0 && !agile && steady) {
          if (ad >= M.pivotMinAngle && s >= M.pivotMinSpeed) {
            p.loco = 'pivot';
            p.cutSide = diff > 0 ? 1 : -1;
          } else if (ad >= M.cutMinAngle && s >= M.cutMinSpeed) {
            const k = clamp((ad - M.cutMinAngle) / (M.pivotMinAngle - M.cutMinAngle), 0, 1);
            p.cutK = k;
            p.cutSide = diff > 0 ? 1 : -1;
            p.cutT = M.cutTime * (0.4 + 0.6 * sn * Math.sqrt(sn)) * (0.8 + 0.4 * k);
          }
        }
        if (p.loco === 'pivot') {
          // Full reversal: brake hard along the old line (body turning side-on), then push off.
          s = Math.max(0, s - M.pivotDecel * dt);
          if (s <= M.pivotExitSpeed) {
            dx = wx;
            dz = wz;
            s = 0.5;
            p.loco = 'move';
            p.pushT = M.pushOffTime;
          }
        } else if (p.cutT > 0) {
          // Sharp cut: the planted foot redirects the body through the plant while it sheds
          // speed; quicker from a jog than from a sprint.
          const step = Math.abs(diff) * Math.min(1, dt / p.cutT);
          p.cutT = Math.max(0, p.cutT - dt);
          const ny = cur + Math.sign(diff) * step;
          dx = Math.sin(ny);
          dz = Math.cos(ny);
          s = Math.max(0.5, s - M.cutBrake * sn * Math.sqrt(sn) * (0.7 + 0.6 * p.cutK) * dt);
          if (p.cutT <= 0) p.pushT = M.pushOffTime;
          p.loco = 'move';
        } else if (ad >= M.turnaroundAngle && (agile || (steady && s < M.cutMinSpeed))) {
          // Turning round from a jog or a stance: stop along the line, then step off the new way.
          s = Math.max(0, s - (agile ? M.agileAccel : brakeAt(s)) * 1.2 * dt);
          p.loco = 'move';
        } else {
          // Arc: turn rate shrinks with speed; small corrections are almost immediate.
          const add = Math.abs(diff);
          let rate = agile ? M.agileTurnRate : lerp(M.turnRateLow, M.turnRateHigh, sn * sn) * (0.3 + 0.7 * control);
          if (add < 0.5) rate *= 1.3;
          if (surge > 0) rate *= lerp(1, M.surgeTurnMul, surge);
          const step = Math.min(add, rate * dt);
          const ny = cur + Math.sign(diff) * step;
          if (!agile) s -= s * step * M.cornerCost * sn;
          const left = add - step;
          if (s < target) {
            let acc = (agile ? M.agileAccel : accelAt(s)) * control;
            // Still swinging round: part of the push goes into the turn.
            acc *= clamp(Math.cos(left), 0.3, 1);
            if (p.pushT > 0) acc += M.pushOffAccel * (p.pushT / M.pushOffTime);
            if (surge > 0) acc += M.surgeAccel * surge;
            s = Math.min(target, s + acc * dt);
          } else if (s > target) {
            // Above the cap: settle smoothly when the stick is still pushed (sprint let go,
            // surge ending), brake when easing off the stick or dropping into a stance.
            const ease = agile ? 0 : clamp((mag - 0.5) / 0.45, 0, 1);
            const dec = lerp(agile ? M.agileAccel : brakeAt(s), M.easeDecel, ease);
            s = Math.max(target, s - dec * dt * (0.4 + 0.6 * control));
          }
          dx = Math.sin(ny);
          dz = Math.cos(ny);
          p.loco = 'move';
        }
      }
    }
    p.vel.x = dx * s;
    p.vel.z = dz * s;
    p.sprinting = canSprint && s > M.jogSpeed * 0.85;
  } else {
    p.cutT = 0;
    if (p.loco === 'pivot' || p.loco === 'brake') p.loco = 'move';
    if (!scripted && !p.onGround && p.cheatFly) {
      // Flying: full control in the air, quicker with Sprint.
      const fast = (inp.buttons & BTN.SPRINT) !== 0;
      const top = (fast ? CHEAT.flySprintSpeed : CHEAT.flySpeed) * mag;
      const k = CHEAT.flyAccel * dt;
      const tx = mag > 0.05 ? (mx / mag) * top : 0;
      const tz = mag > 0.05 ? (mz / mag) * top : 0;
      p.vel.x += clamp(tx - p.vel.x, -k, k);
      p.vel.z += clamp(tz - p.vel.z, -k, k);
    } else if (!scripted && !p.onGround && mag > 0.05) {
      // Limited air control.
      const tx = (mx / mag) * Math.max(s, M.jogSpeed * mag);
      const tz = (mz / mag) * Math.max(s, M.jogSpeed * mag);
      const k = M.airAccel * dt;
      p.vel.x += clamp(tx - p.vel.x, -k, k);
      p.vel.z += clamp(tz - p.vel.z, -k, k);
    }
  }

  // Facing.
  if (!scripted && a !== 'strike' && a !== 'tackle' && a !== 'celebrate') {
    let want = p.yaw;
    let rate = M.facingTurnRate;
    const aiming = p.chargeKind !== 'none' || (isKickAction(a) && p.actionT < p.contactT);
    const sp = Math.sqrt(p.vel.x * p.vel.x + p.vel.z * p.vel.z);
    if (locked) {
      want = yawOf(inp.aimDX, inp.aimDZ);
      rate = M.lockTurnRate;
    } else if (aiming && aimOk) {
      want = yawOf(inp.aimDX, inp.aimDZ);
    } else if (p.stance) {
      want = yawOf(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);
    } else if (p.dribbling && aimOk) {
      // Close control: square to the camera, so A/D step sideways with the ball.
      want = yawOf(inp.aimDX, inp.aimDZ);
      rate = M.dribbleFacingRate;
    } else if (p.loco === 'pivot' && sp > 0.3) {
      // Side-on while braking, hips already turning toward the new direction.
      const vy = yawOf(p.vel.x, p.vel.z);
      const iy = mag > 0.05 ? yawOf(mx, mz) : vy;
      want = vy + clamp(angleDiff(vy, iy), -1.75, 1.75);
      rate = 10;
    } else if (p.isGK && !holding && !p.sprinting && sp < M.jogSpeed + 0.3) {
      // Keepers stay square to the ball and shuffle sideways instead of turning to run.
      want = yawOf(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);
      rate = 12;
    } else if (sp > 0.6) {
      want = yawOf(p.vel.x, p.vel.z);
    } else if (mag > 0.1) {
      want = yawOf(mx, mz);
    } else if (frozen || p.isGK) {
      want = yawOf(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);
    }
    p.yaw = turnToward(p.yaw, want, rate * dt);
  }

  // Vertical motion.
  if (p.cheatFly && !scripted && !frozen) {
    // Hold Jump to rise, Stance to sink; let go of both to hover.
    const up = (inp.buttons & BTN.JUMP) !== 0;
    const down = (inp.buttons & BTN.STANCE) !== 0;
    if (up && p.onGround) p.onGround = false;
    if (!p.onGround) {
      const want = up && !down ? CHEAT.flyClimb : down && !up ? -CHEAT.flyClimb : 0;
      const k = CHEAT.flyAccel * dt;
      p.vel.y += clamp(want - p.vel.y, -k, k);
      const top = w.arena.ceiling - CHEAT.flyCeilingGap;
      if (p.pos.y > top && p.vel.y > 0) {
        p.pos.y = top;
        p.vel.y = 0;
      }
    }
  } else if (!p.onGround) p.vel.y -= GRAVITY * dt;
  p.pos.x += p.vel.x * dt;
  p.pos.y += p.vel.y * dt;
  p.pos.z += p.vel.z * dt;
  if (p.pos.y <= 0) {
    if (!p.onGround) {
      if (p.vel.y < -2) w.events.push({ type: 'land', player: p.id, speed: -p.vel.y });
      p.onGround = true;
      if (!scripted) {
        p.vel.x *= M.landScrub;
        p.vel.z *= M.landScrub;
        p.landT = M.landRecover * clamp(-p.vel.y / 6, 0.25, 1);
      }
    }
    p.pos.y = 0;
    p.vel.y = 0;
  }

  constrainPlayer(p.pos, p.vel, w.arena);
  if (holding) keepInBox(w, p);

  // Stamina: sprinting (and surging) drains it; walking and jogging are free.
  if (p.sprinting) {
    p.stamina -= M.staminaDrain * dt;
    p.sprintIdle = 0;
  } else {
    p.sprintIdle += dt;
    if (p.sprintIdle > M.staminaRegenDelay) {
      const sp = Math.sqrt(p.vel.x * p.vel.x + p.vel.z * p.vel.z);
      p.stamina += lerp(M.staminaRegenIdle, M.staminaRegenMove, clamp(sp / M.jogSpeed, 0, 1)) * dt;
    }
  }
  if (p.stamina <= 0) {
    p.stamina = 0;
    p.exhausted = true;
  } else if (p.exhausted && p.stamina > M.staminaRecover) {
    p.exhausted = false;
  }
  if (p.stamina > 1) p.stamina = 1;
}

/** A goalkeeper holding the ball can't leave the box. */
export function keepInBox(w: World, p: PlayerState): void {
  const a = w.arena;
  if (inBox(a, p.team, p.pos.x, p.pos.z)) return;
  p.pos.x = clamp(p.pos.x, -a.boxHalfW + 0.05, a.boxHalfW - 0.05);
  const gz = ownGoalZ(a, p.team);
  const sgn = -Math.sign(gz);
  const depth = (p.pos.z - gz) * sgn;
  if (depth > a.boxDepth - 0.05) p.pos.z = gz + sgn * (a.boxDepth - 0.05);
}
