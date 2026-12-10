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
  walkSpeed: 2.0,
  jogSpeed: 5.7,
  sprintSpeed: 8.3,
  ballJogSpeed: 5.2,
  ballSprintSpeed: 7.4,
  stanceSpeed: 4.4,
  holdSpeed: 4.8,
  chargeSpeedMul: 0.62,
  accel: 24,
  accelAtTop: 8.5,
  decel: 28,
  turnRateLow: 15,
  turnRateHigh: 4.2,
  facingTurnRate: 15,
  jumpSpeed: 5.0,
  airAccel: 4,
  staminaDrain: 0.15,
  staminaRegen: 0.12,
  staminaRegenDelay: 0.7,
  staminaRecover: 0.25,
} as const;

/** Possession / dribbling. */
export const CONTROL = {
  /** Distance of the control point in front of the body. */
  controlOffset: 0.42,
  reach: 0.78,
  /** Radius around the body center within which a soft ball is cushioned and controlled. */
  bodyReach: 0.64,
  stanceReachBonus: 0.22,
  maxHeight: 0.8,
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
  dash: { dur: 0.22 },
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

export const DASH = { speed: 10, stamina: 0.1, cooldown: 2.2 } as const;

export const GK = {
  catchSpeed: 18.5,
  diveCatchSpeed: 16,
  handRadius: 0.5,
  reachHeight: 2.25,
  diveSpeed: 6.6,
  diveCooldown: 1.2,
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
