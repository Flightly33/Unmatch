// All gameplay tuning lives here so feel can be iterated without touching logic.
// Units: meters, seconds, radians. Shared by sim, AI and the client animation layer.

export const SIM_HZ = 60;
export const DT = 1 / SIM_HZ;
/** Ball is integrated at SIM_HZ * BALL_SUBSTEPS so 35 m/s shots cannot tunnel posts or bodies. */
export const BALL_SUBSTEPS = 4;

/** Slightly stronger than Earth gravity: snappier arcs, readable volleys. */
export const GRAVITY = 11.0;

export const BALL = {
  radius: 0.17,
  /** Quadratic drag coefficient (1/m): a = -k |v| v. */
  dragK: 0.0062,
  /** Magnus coefficient: a = k (spin x v). */
  magnusK: 0.0072,
  spinDampAir: 0.3,
  restitutionGround: 0.6,
  frictionGround: 0.42,
  /** Below this vertical speed a grounded ball settles into rolling. */
  settleSpeed: 0.9,
  rollDecel: 1.1,
  rollDamp: 0.3,
  restitutionWall: 0.7,
  frictionWall: 0.22,
  restitutionPost: 0.78,
  restitutionNet: 0.12,
  netTangentKeep: 0.45,
  restitutionBody: 0.3,
  bodyTangentKeep: 0.75,
  maxSpeed: 45,
} as const;

export const PLAYER = {
  radius: 0.36,
  height: 1.82,
  bodyRadius: 0.32,
} as const;

/**
 * Locomotion: every number that shapes how players move, in one place. Speeds m/s,
 * accelerations m/s², turn rates rad/s, times s. The client animation and camera read the
 * same values. It is a plain (mutable) object only so the dev-build movement panel can tune
 * it live in offline play; online, the server always runs these defaults.
 */
export const MOVE = {
  // ---- Speed caps
  /** Light stick push (gamepad); keyboard input is always full magnitude. */
  walkSpeed: 2.0,
  jogSpeed: 5.7,
  /** ~1.46x jog. */
  sprintSpeed: 8.3,
  /** Carrying the ball is slower. */
  ballJogSpeed: 5.2,
  ballSprintSpeed: 7.4,
  /** Close-control dribble stance (Stance held with the ball). */
  dribbleSpeed: 3.3,
  /** Defensive stance shuffle. */
  stanceSpeed: 4.4,
  /** Keeper carrying the ball in their hands. */
  holdSpeed: 4.8,
  chargeSpeedMul: 0.62,
  /** Moving backwards / sideways relative to facing, when facing is not the run direction
   *  (stances, charging a kick). */
  backpedalMul: 0.72,
  strafeMul: 0.93,

  // ---- Acceleration: by current speed, lerped through standstill -> jog -> sprint
  accelStart: 19,
  accelJog: 9,
  accelSprint: 3.2,
  /** Stances turn and accelerate on a dime. */
  agileAccel: 24,
  agileTurnRate: 16,

  // ---- Braking with the stick released: firm at low speed, longer from a sprint (momentum)
  brakeLow: 22,
  brakeHigh: 14,
  /** Settling down to a lower cap with the stick still pushed (sprint let go, surge ending). */
  easeDecel: 6.5,

  // ---- Turning: arcs that widen with speed
  turnRateLow: 13,
  turnRateHigh: 4.4,
  /** Fraction of speed lost per radian of arc, at full sprint. */
  cornerCost: 0.1,
  /** Sharp cut: plant the outside foot, shed speed, redirect fast, then push off. */
  cutMinAngle: 1.35,
  cutMinSpeed: 3.6,
  /** Plant length for a 77-degree cut at full sprint; longer for sharper cuts, shorter when
   *  slower. The body redirects evenly through the plant. */
  cutTime: 0.22,
  /** Plant braking at full sprint; scales with speed^1.5, so faster cuts shed a bigger share. */
  cutBrake: 19,
  /** Below cut speed, a change of direction past this angle brakes, then steps off anew. */
  turnaroundAngle: 1.9,
  /** Full reversal: brake along the old line with the body side-on, then push off back. */
  pivotMinAngle: 2.6,
  pivotMinSpeed: 3.2,
  pivotDecel: 27,
  pivotExitSpeed: 1.0,
  /** Extra acceleration for the first strides after a cut or pivot. */
  pushOffAccel: 9,
  pushOffTime: 0.28,
  facingTurnRate: 15,

  // ---- Shift lock (people playing with a camera): the body always faces the camera, A/S/D
  //      side-step and backpedal, and the run is steered as a velocity vector: firm stops,
  //      grippy changes of direction at jog speed, wider arcs at a sprint.
  /** How fast the body swings to the camera heading (rad/s). */
  lockTurnRate: 24,
  /** Sideways grip (m/s²) from standing to full sprint. */
  lockGripLow: 34,
  lockGripHigh: 13,
  /** Braking against the run with the stick held the other way. */
  lockReverseLow: 30,
  lockReverseHigh: 19,
  /** Speed share when backpedalling / side-stepping under shift lock. */
  lockBackMul: 0.8,
  lockStrafeMul: 0.95,
  /** Sprint only with the stick at most this far off facing (cosine). */
  lockSprintCos: 0.55,
  /** Facing in the close-control stance follows the camera at this rate. */
  dribbleFacingRate: 10,

  // ---- Surge: a short burst above sprint speed (blue streaks at the boots)
  surgeDur: 0.9,
  /** Added to the sprint cap at full strength. */
  surgeSpeed: 1.8,
  surgeBallSpeed: 1.1,
  surgeAccel: 9,
  /** Seconds for the burst to reach full drive. */
  surgeRamp: 0.12,
  surgeCost: 0.2,
  /** Measured from activation. */
  surgeCooldown: 2.2,
  /** Strength left with an empty stamina bar: weakened, never disabled. */
  surgeMinStrength: 0.45,
  surgeTurnMul: 0.7,
  /** The chase burst after a push-ball. */
  pushSurgeDur: 0.5,
  pushSurgeCost: 0.04,
  pushSurgeStrength: 0.8,

  // ---- Stamina (walking and jogging are free)
  staminaDrain: 0.15,
  staminaRegenIdle: 0.16,
  staminaRegenMove: 0.09,
  staminaRegenDelay: 0.7,
  /** Below this, sprint speed and surge strength fade toward their tired floor. */
  tiredBelow: 0.3,
  /** Share of the sprint bonus (sprint - jog) left at zero stamina. */
  tiredSprintKeep: 0.4,
  staminaRecover: 0.25,

  // ---- Air and landing
  jumpSpeed: 5.0,
  airAccel: 4,
  landScrub: 0.88,
  landRecover: 0.2,
  landSlow: 0.3,

  // ---- Body contact
  /** Relative closing speed for a full stumble (loses the ball). */
  bumpStumble: 6.5,
  /** Relative closing speed for a weight-shift flinch. */
  bumpFlinch: 2.2,
  flinchTime: 0.32,
  flinchSlow: 0.3,
};

export type MoveTuning = typeof MOVE;
/** Pristine copy, for the dev panel's reset button. */
export const MOVE_DEFAULTS: Readonly<MoveTuning> = Object.freeze({ ...MOVE });

/** Possession / dribbling. */
export const CONTROL = {
  /** Distance of the control point in front of the body. */
  controlOffset: 0.42,
  reach: 0.78,
  /** Radius around the body center within which a soft ball is cushioned and controlled. */
  bodyReach: 0.64,
  stanceReachBonus: 0.22,
  maxHeight: 0.8,
  /** A slow ball (relative speed below chestMaxRel) can be controlled up to chest height. */
  chestHeight: 1.5,
  chestMaxRel: 1.5,
  /** Relative speed above which the ball deflects instead of being controlled. */
  maxRelSpeed: 11.5,
  stanceMaxRelSpeed: 15,
  gkMaxRelSpeed: 13,
  dribbleLeadBase: 0.55,
  dribbleLeadPerSpeed: 0.07,
  dribbleLeadCharging: 0.42,
  dribbleSpring: 14,
  dribbleSpringSprint: 8,
  dribbleMaxAccel: 70,
  /** Close-control stance: the ball stays tight to the feet. */
  dribbleLeadClose: 0.4,
  dribbleSpringClose: 22,
  dribbleMaxAccelClose: 95,
  /** The carrier loses the ball when it gets this far from their body. */
  loseDistance: 2.0,
  /** Most the dribbled ball may swing around the body per tick when the carrier turns (rad). */
  orbitStep: 0.85,
  loseHeight: 1.25,
  /** After kicking, the kicker can't re-control for this long. */
  kickNoTouch: 0.3,
} as const;

export const SHOT = {
  minSpeed: 13,
  maxSpeed: 33,
  chargeTime: 0.95,
  momentumFactor: 0.4,
  maxTotal: 40,
  /** Side spin (rad/s) at full lateral input. */
  curveSpin: 26,
  /** Side spin of a deliberately curled shot (Curve held). */
  curlSpin: 60,
  /** Curled shots trade a little pace for the bend. */
  curlPace: 0.88,
  /** Top/back spin (rad/s) at full forward/back input. */
  liftSpin: 22,
  /** Random spread at full charge (degrees) — power costs precision. */
  powerSpreadDeg: 2.2,
  /** Extra spread when shooting off-balance (sprinting across the shot). */
  balanceSpreadDeg: 3.5,
  minPitchDeg: -3,
  maxPitchDeg: 50,
} as const;

export const PASS = {
  chargeTime: 0.6,
  arriveSpeed: 7.5,
  minSpeed: 7,
  maxSpeed: 27,
  drivenBonus: 9,
  assistConeDeg: 24,
  assistMaxDist: 45,
  lobChargeTime: 0.6,
  lobAngleDeg: 38,
  lobMaxSpeed: 26,
} as const;

/** Action timings: total duration and contact moment (seconds). Client animation keys off these. */
export const ACTION = {
  shoot: { dur: 0.42, contact: 0.13 },
  pass: { dur: 0.3, contact: 0.08 },
  lob: { dur: 0.42, contact: 0.13 },
  push: { dur: 0.26, contact: 0.05 },
  flick: { dur: 0.42, contact: 0.1 },
  /** Rainbow flick: the ball is rolled up the back of the leg from `lift`, released over the head at `contact`. */
  rainbow: { dur: 0.62, contact: 0.3, lift: 0.05 },
  tackle: { dur: 0.42, activeStart: 0.05, activeEnd: 0.28, missRecover: 0.22 },
  slide: { dur: 0.72, activeStart: 0.03, activeEnd: 0.6 },
  getup: { dur: 0.48 },
  dive: { dur: 0.55 },
  gkDive: { dur: 0.62 },
  gkThrow: { dur: 0.45, contact: 0.17 },
  gkPunt: { dur: 0.55, contact: 0.22 },
  stumble: { dur: 0.42 },
  knockdown: { dur: 1.0 },
  celebrate: { dur: 2.6 },
} as const;

export const STRIKE = {
  /** How far ahead (s) a released strike searches for the ball. */
  window: 0.42,
  windup: { kick: 0.09, volley: 0.1, sideVolley: 0.12, jumpKick: 0.14, header: 0.07, divingHeader: 0.14, bicycle: 0.16, whiff: 0 },
  follow: { kick: 0.32, volley: 0.36, sideVolley: 0.42, jumpKick: 0.75, header: 0.3, divingHeader: 0.55, bicycle: 0.7, whiff: 0.4 },
  powerMul: { kick: 1.0, volley: 1.08, sideVolley: 1.02, jumpKick: 1.15, header: 0.72, divingHeader: 0.86, bicycle: 1.0, whiff: 0 },
  spreadDeg: { kick: 3, volley: 5, sideVolley: 6, jumpKick: 4, header: 6, divingHeader: 7, bicycle: 8, whiff: 0 },
  maxWarp: 0.8,
  incomingBonus: 0.15,
} as const;

export const TACKLE = {
  range: 2.6,
  footOffset: 0.65,
  hitRadius: 0.58,
  stanceReachBonus: 0.15,
  lunge: 3.2,
  pokeSpeed: 5.5,
  cooldown: 0.65,
  victimNoTouch: 0.45,
} as const;

export const SLIDE = {
  minSpeed: 3.5,
  maxSpeed: 11,
  footOffset: 0.85,
  ballRadius: 0.45,
  playerRadius: 0.62,
  cooldown: 1.4,
} as const;

export const GK = {
  catchSpeed: 18.5,
  diveCatchSpeed: 16,
  handRadius: 0.5,
  reachHeight: 2.25,
  /** Default sideways dive push; with a shot coming it is set from the distance instead. */
  diveSpeed: 6.6,
  diveMinSpeed: 3.6,
  diveMaxSpeed: 7.8,
  /** Reach of the arms beyond the body along the dive (m). */
  diveArm: 1.15,
  /** Light assist: most a dive line bends toward the ball's path (rad, ~12 degrees). */
  diveAssist: 0.21,
  diveCooldown: 1.0,
  /** Forward smother at the feet. */
  smotherSpeed: 7.2,
  smotherRange: 3.2,
  smotherDur: 0.5,
  /** Vertical set jump (no stick). */
  jumpSpeed: 3.7,
  jumpDur: 0.8,
  /** Back on the feet after a dive. */
  getupDur: 0.34,
  maxHold: 6,
  puntMin: 20,
  puntMax: 30,
  throwMin: 11,
  throwMax: 20,
} as const;

export const MATCH = {
  kickoffCountdown: 3.0,
  goalCelebration: 3.6,
  freeplayGoalReset: 2.0,
} as const;

/** Admin panel cheats (fly, auto goal). */
export const CHEAT = {
  flySpeed: 9,
  flySprintSpeed: 14,
  flyClimb: 7,
  flyAccel: 40,
  /** Highest a flier can go, below the arena ceiling. */
  flyCeilingGap: 3,
  autoGoalSpeed: 30,
  /** Seconds an auto-goal shot ignores players (it reaches the net well before). */
  ghostTime: 3,
} as const;
