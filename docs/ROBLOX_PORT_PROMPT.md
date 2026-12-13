# Prompt: port UNMATCH to Roblox

> How to use this: paste everything below the line into a new conversation with Claude
> Opus 5.5. If you can, also give it the original repository (it is on GitHub). The
> TypeScript source is the ground truth for anything this prompt summarises; the numbers here
> were copied from it. Work through the phases in order and test each one before the next.

---

You are a senior Roblox engineer (Luau, `--!strict`, Rojo). Port an existing browser game
called UNMATCH (working title) to Roblox so that it plays as close to identically as
possible. The original is a TypeScript game: a deterministic 60 Hz soccer simulation shared
by a Three.js client and an authoritative Node server. Your job is to reproduce its *feel and
rules* exactly: the same numbers, the same physics model, the same controls and the same
modes. Build in phases (listed at the end), keep the code organised, and stop after each
phase so I can test it in Studio.

If the original source is attached, port function by function from it, and treat this
document as a map of it. If something here conflicts with the source, the source wins. If
something is ambiguous, ask me before guessing. Tell me plainly when Roblox forces a
deviation, and what you chose instead.

## 0. Ground rules

1. **Do not use Roblox physics for gameplay.** The ball and the players are driven by our own
   simulation, stepped at a fixed 60 Hz. Parts are anchored, and their CFrames are set from
   the sim state every render frame (interpolated). Humanoid physics, `workspace.Gravity`,
   `BodyVelocity` and constraints must not decide anything that matters. That is the only
   way to get the original feel and to keep server and client prediction in agreement.
2. **Sim units are metres, seconds and radians.** Keep the whole sim in metres internally.
   Convert only when rendering: `STUDS_PER_METRE = 1 / 0.28 ≈ 3.571` (Roblox's official
   scale: 1 stud = 0.28 m). Never mix studs into sim maths.
3. **The sim is pure Luau ModuleScripts in `ReplicatedStorage/Shared/Sim`.** No Instances, no
   services and no `tick()` inside the sim; all randomness comes from the sim's own seeded
   RNG. The server and the client run the same modules.
4. **One input struct for everyone.** Humans, bots and network clients all produce the same
   `PlayerInput` every tick: `moveX, moveZ` (world-space, camera-relative already resolved),
   an aim ray `aimO (x,y,z)` + `aimD (x,y,z)` (camera crosshair), and a `buttons` bitfield.
   Bots fill the same struct.
5. **Coordinate frame.** The pitch is centred at the origin. X is across the pitch, Z is
   along it, Y is up. Team 0 (Azure) defends −Z and attacks +Z; team 1 (Blaze) is the
   reverse. Yaw 0 faces +Z, and `yaw = atan2(dx, dz)`.
6. **Branding.** "UNMATCH" is a working title. It resembles the game *Rematch* and the
   *Unmatched* board game, so choose a final name before publishing. Do not copy any
   Rematch name, art, UI or sound. Everything visual in the original is original and was
   generated in code; keep it that way. Teams, sponsors and bot names below are invented.

## 1. What the game is

Third-person arcade soccer in an enclosed neon arena (glass walls, no throw-ins or corners:
the ball rebounds off the walls, and there is a ceiling). You control one player. The camera
sits over your right shoulder (shift lock on by default), and shots go where the crosshair
points. Teams of 1v1 to 5v5. There are no fixed goalkeepers: whoever is deepest inside their
own penalty box automatically becomes the keeper and gets hands and dives. Matches have a
clock, then golden goal on a draw. Bots fill every empty seat.

Modes:
- **Quick Match**: instant 3v3 against bots.
- **Bot Match**: 1v1 to 5v5; difficulty Rookie, Pro or Elite; 3, 5 or 8 minutes.
- **Free Play**: no clock, ball respawns 2 s after a goal; AI keeper or empty net; tools
  "ball to feet" (B) and "cross to volley" (N).
- **Keeper Practice**: you are in goal; a bot striker shoots rounds from 11–20 m that get
  harder (corners, near and far post, then curlers); a panel counts saves and goals conceded.
- **Bot Ladder**: an offline-style ranked climb against bots (section 13).
- **Online**: quick match by team size, private rooms with a 5-character code, and Ranked
  (section 12). Bots fill empty seats and take over a leaver's seat.
- **Admin panel**: fly and auto goal (section 14).

## 2. Architecture on Roblox

```
src/
  shared/Sim/        -- pure sim (port of src/sim): Config, Vec, Rng, Arena, Ball, Player,
                     -- Possession, Kick, Solve, Strike, Actions, Goalkeeper, Match, World,
                     -- Predict, AI/Controller, AI/Perception, AI/Difficulty
  shared/Net/        -- snapshot codec (buffer), input codec, protocol constants, Ranks
  server/            -- MatchService (owns World per match), Matchmaking, Ranked, Ladder, Admin
  client/            -- Input (ContextActionService/UserInputService), Prediction, Camera,
                     -- Render (rig + ball + arena), HUD, Menus, Touch, Audio
```

- **Server:** each match is one World. Step it with a fixed-timestep accumulator on
  `RunService.Heartbeat` (`DT = 1/60`, cap catch-up to 5 steps). Apply each player's queued
  input for that tick (bots get inputs from the AI controller). Broadcast a snapshot every
  2 ticks (30 Hz).
- **Network:** inputs go client → server every tick on an `UnreliableRemoteEvent`. Pack them
  into a `buffer` with a sequence number, quantised the same way on both sides. Snapshots go
  server → client the same way, carrying the full world state (packed with `buffer`, f32 for
  positions, velocities and timers; u32 tick; f64 match clock), plus the last acknowledged
  input sequence for each client. Lobby, match start, notices and results use reliable
  `RemoteEvent`s.
- **Client prediction:** keep a predicted copy of the whole world. Re-simulate from each
  snapshot by replaying your unacknowledged inputs, and blend visual corrections out over
  about 100 ms. Other players are predicted with their last known input. The original stays
  within 1 cm of the server when the inputs are known; aim for the same.
- **Validation (server):** clamp the movement vector to length ≤ 1, normalise the aim
  direction, clamp the aim origin to the arena, drop duplicate or stale sequence numbers, and
  only accept the button bits that exist.
- **Rendering:** interpolate between the last two sim states with
  `alpha = accumulator / DT`. Players and the ball are anchored models positioned each
  `RenderStepped`.
- **Private rooms:** `TeleportService:ReserveServer` plus a short code (alphabet
  `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, length 5) stored in `MemoryStoreService` and mapped to
  the reserved-server access code. Quick match and ranked queues go through
  `MemoryStoreService` sorted maps or queues. If that is too much for the first version,
  start with one match per server instance and say so.

## 3. Constants (copy exactly)

```
SIM_HZ = 60; DT = 1/60; BALL_SUBSTEPS = 4 (ball integrated at 240 Hz); GRAVITY = 11.0

BALL = { radius 0.17, dragK 0.0062 (a = -k|v|v), magnusK 0.0072 (a = k spin×v),
  spinDampAir 0.3, restitutionGround 0.6, frictionGround 0.42, settleSpeed 0.9,
  rollDecel 1.1, rollDamp 0.3, restitutionWall 0.7, frictionWall 0.22,
  restitutionPost 0.78, restitutionNet 0.12, netTangentKeep 0.45,
  restitutionBody 0.3, bodyTangentKeep 0.75, maxSpeed 45 }

PLAYER = { radius 0.36, height 1.82, bodyRadius 0.32 }

MOVE = {
  walkSpeed 2.0, jogSpeed 5.7, sprintSpeed 8.3, ballJogSpeed 5.2, ballSprintSpeed 7.4,
  dribbleSpeed 3.3, stanceSpeed 4.4, holdSpeed 4.8, chargeSpeedMul 0.62,
  backpedalMul 0.72, strafeMul 0.93,
  accelStart 19, accelJog 9, accelSprint 3.2, agileAccel 24, agileTurnRate 16,
  brakeLow 22, brakeHigh 14, easeDecel 6.5,
  turnRateLow 13, turnRateHigh 4.4, cornerCost 0.1,
  cutMinAngle 1.35, cutMinSpeed 3.6, cutTime 0.22, cutBrake 19, turnaroundAngle 1.9,
  pivotMinAngle 2.6, pivotMinSpeed 3.2, pivotDecel 27, pivotExitSpeed 1.0,
  pushOffAccel 9, pushOffTime 0.28, facingTurnRate 15,
  lockTurnRate 24, lockGripLow 34, lockGripHigh 13, lockReverseLow 30, lockReverseHigh 19,
  lockBackMul 0.8, lockStrafeMul 0.95, lockSprintCos 0.55, dribbleFacingRate 10,
  surgeDur 0.9, surgeSpeed 1.8, surgeBallSpeed 1.1, surgeAccel 9, surgeRamp 0.12,
  surgeCost 0.2, surgeCooldown 2.2, surgeMinStrength 0.45, surgeTurnMul 0.7,
  pushSurgeDur 0.5, pushSurgeCost 0.04, pushSurgeStrength 0.8,
  staminaDrain 0.15, staminaRegenIdle 0.16, staminaRegenMove 0.09, staminaRegenDelay 0.7,
  tiredBelow 0.3, tiredSprintKeep 0.4, staminaRecover 0.25,
  jumpSpeed 5.0, airAccel 4, landScrub 0.88, landRecover 0.2, landSlow 0.3,
  bumpStumble 6.5, bumpFlinch 2.2, flinchTime 0.32, flinchSlow 0.3 }

CONTROL = { controlOffset 0.42, reach 0.78, bodyReach 0.64, stanceReachBonus 0.22,
  maxHeight 0.8, chestHeight 1.5, chestMaxRel 1.5, maxRelSpeed 11.5,
  stanceMaxRelSpeed 15, gkMaxRelSpeed 13, dribbleLeadBase 0.55, dribbleLeadPerSpeed 0.07,
  dribbleLeadCharging 0.42, dribbleSpring 14, dribbleSpringSprint 8, dribbleMaxAccel 70,
  dribbleLeadClose 0.4, dribbleSpringClose 22, dribbleMaxAccelClose 95,
  loseDistance 2.0, orbitStep 0.85, loseHeight 1.25, kickNoTouch 0.3 }

SHOT = { minSpeed 13, maxSpeed 33, chargeTime 0.95, momentumFactor 0.4, maxTotal 40,
  curveSpin 26, curlSpin 60, curlPace 0.88, liftSpin 22, powerSpreadDeg 2.2,
  balanceSpreadDeg 3.5, minPitchDeg -3, maxPitchDeg 50 }

PASS = { chargeTime 0.6, arriveSpeed 7.5, minSpeed 7, maxSpeed 27, drivenBonus 9,
  assistConeDeg 24, assistMaxDist 45, lobChargeTime 0.6, lobAngleDeg 38, lobMaxSpeed 26 }

ACTION (duration, contact moment in s) = { shoot 0.42/0.13, pass 0.30/0.08, lob 0.42/0.13,
  push 0.26/0.05, flick 0.42/0.10, rainbow 0.62/0.30 (lift 0.05),
  tackle 0.42 (active 0.05–0.28, missRecover 0.22), slide 0.72 (active 0.03–0.60),
  getup 0.48, dive 0.55, gkDive 0.62, gkThrow 0.45/0.17, gkPunt 0.55/0.22,
  stumble 0.42, knockdown 1.0, celebrate 2.6 }

STRIKE = { window 0.42,
  windup  { kick .09, volley .10, sideVolley .12, jumpKick .14, header .07, divingHeader .14, bicycle .16 },
  follow  { kick .32, volley .36, sideVolley .42, jumpKick .75, header .30, divingHeader .55, bicycle .70, whiff .40 },
  powerMul{ kick 1.0, volley 1.08, sideVolley 1.02, jumpKick 1.15, header .72, divingHeader .86, bicycle 1.0 },
  spreadDeg{ kick 3, volley 5, sideVolley 6, jumpKick 4, header 6, divingHeader 7, bicycle 8 },
  maxWarp 0.8, incomingBonus 0.15 }

TACKLE = { range 2.6, footOffset 0.65, hitRadius 0.58, stanceReachBonus 0.15, lunge 3.2,
  pokeSpeed 5.5, cooldown 0.65, victimNoTouch 0.45 }
SLIDE  = { minSpeed 3.5, maxSpeed 11, footOffset 0.85, ballRadius 0.45, playerRadius 0.62, cooldown 1.4 }

GK = { catchSpeed 18.5, diveCatchSpeed 16, handRadius 0.5, reachHeight 2.25,
  diveSpeed 6.6, diveMinSpeed 3.6, diveMaxSpeed 7.8, diveArm 1.15, diveAssist 0.21 rad,
  diveCooldown 1.0, smotherSpeed 7.2, smotherRange 3.2, smotherDur 0.5,
  jumpSpeed 3.7, jumpDur 0.8, getupDur 0.34, maxHold 6,
  puntMin 20, puntMax 30, throwMin 11, throwMax 20 }

MATCH = { kickoffCountdown 3.0, goalCelebration 3.6, freeplayGoalReset 2.0 }

CHEAT = { flySpeed 9, flySprintSpeed 14, flyClimb 7, flyAccel 40, flyCeilingGap 3,
  autoGoalSpeed 30, ghostTime 3 }

BUTTONS (bitfield) = SPRINT 1<<0, SHOOT 1<<1, PASS 1<<2, LOB 1<<3, PUSH 1<<4, JUMP 1<<5,
  SLIDE 1<<6, STANCE 1<<7, DIVE 1<<8, DASH(surge) 1<<9, ABILITY 1<<10 (reserved, unused),
  TACKLE 1<<11, CURVE 1<<12 (held while charging = curl), LOCK 1<<13 (shift lock on)
```

## 4. Arena (by team size)

| Team size | halfW | halfL | goalHalfW | goalH | boxDepth | centreR |
|---|---|---|---|---|---|---|
| 1 | 13 | 20 | 2.6 | 2.2 | 6 | 4.5 |
| 2 | 15 | 23 | 2.8 | 2.3 | 6 | 4.5 |
| 3 | 17 | 26 | 3.1 | 2.4 | 7 | 5.5 |
| 4 | 19 | 29 | 3.25 | 2.44 | 8 | 5.5 |
| 5 | 21 | 32 | 3.4 | 2.44 | 8 | 5.5 |

Every size has cornerR 5 (a rounded rectangle), wallH 4.2 (visual boards + glass), ceiling 28
(the collision walls go all the way up to it), goalDepth 1.9, postR 0.07,
boxHalfW = goalHalfW + 4.6, smallBoxHalfW = goalHalfW + 1.4, smallBoxDepth 2.4, and
penaltyDist = boxDepth − 1.6. Goals are recessed boxes behind the end walls, with posts, a
crossbar and nets that catch the ball (net restitution 0.12, keeps 45% of tangential speed).
Collisions use a signed-distance function to the rounded rectangle plus the goal-mouth
cut-outs. A goal is scored when the whole ball crosses the goal line inside the mouth.
Players are kept inside the walls; they can walk into the goal mouth but not through the
nets.

## 5. Ball physics (exact algorithm)

Per substep (DT/4):
- **Grounded** when `y ≤ R + 0.001` and `|vy| < settleSpeed`: rolling. Set
  `y = R, vy = 0`; horizontal speed `s` becomes `max(0, s − (rollDecel + rollDamp·s)·dt)`.
  Spin blends toward the rolling spin (`wx = vz/R, wz = −vx/R`) at a rate of
  `min(1, 14·dt)`, and `wy *= exp(−3·dt)`.
- **Airborne:** `a = −dragK·|v|·v + magnusK·(spin × v) − (0, GRAVITY, 0)`, using
  semi-implicit Euler (update velocity, then position). Spin decays by
  `exp(−spinDampAir·dt)`.
- **Ground impact** (`y < R` while moving down): `vy = vn·0.6`, zeroed if below settleSpeed.
  Apply a friction impulse at the contact point from the slip velocity
  `(vx + R·wz, vz − R·wx)`: `j = min(0.42·(1+e)·vn, slip/2.5)` along −slip; then
  `wx += (1.5/R)·(−jz)` and `wz += (1.5/R)·jx`, and `wy *= 0.7`. A bounce event fires above
  1.2 m/s.
- Clamp the speed to 45.
- Then collide with the arena (walls 0.7/0.22, posts 0.78, net, ceiling), then with player
  bodies (capsule vs sphere, restitution 0.3, keeps 75% tangential), then keeper hands, then
  run the goal check.
- `solveLaunch(from, target, speed, spin, minPitch, maxPitch)`: start from the vacuum
  ballistic angle, refine it with 6 secant iterations against the real flight model
  (drag + Magnus), and clamp to the pitch range. Shots, passes, crosses, punts and the auto
  goal all use it; curled shots also compensate the aim so the bend returns onto the target.
- A "stuck" ball (motionless off the ground for 0.4 s, wedged on bodies) is dislodged.

## 6. Movement (feel is the priority)

Players have momentum. Acceleration depends on current speed, interpolated
start → jog → sprint (19 / 9 / 3.2). Letting go of the stick brakes over a few steps
(22 at low speed down to 14 from a sprint) rather than stopping dead. Small direction
changes are near instant; wider ones arc, with the turn rate falling from 13 to 4.4 rad/s as
speed rises, and each radian of arc costs 10% speed at a full sprint.
- **Cut:** at ≥ 3.6 m/s and an angle ≥ 1.35 rad, plant the outside foot for about 0.22 s.
  Braking scales with speed^1.5; then push off with +9 acceleration for 0.28 s.
- **Turnaround:** below cut speed, a change of direction past 1.9 rad brakes first, then
  steps off anew.
- **Pivot:** reversing (≥ 2.6 rad) at ≥ 3.2 m/s brakes along the old line at 27 m/s² with
  the body side-on, then pushes off the other way from 1.0 m/s.
- **Sprint** (Shift) is about 1.46× jog and drains stamina at 0.15/s. Walking and jogging
  regenerate it after a 0.7 s delay (0.16/s idle, 0.09/s moving). Below 30% stamina, the
  sprint bonus fades toward 40% of normal. At 0 you are exhausted until you are back above
  25%. Being tired weakens sprinting and surges but never disables them.
- **Surge** (Simple: E without the ball): a 0.9 s burst, +1.8 m/s above sprint speed (+1.1
  with the ball), ramping in over 0.12 s. Costs 0.2 stamina, 2.2 s cooldown measured from
  activation, minimum strength 45% when tired, and turning is 0.7× during it. It shows blue
  streaks at the boots, plays a sound and has a meter under the stamina bar.
- **Carrying the ball** caps you at 5.2 jog / 7.4 sprint. **Close control** (Stance held
  with the ball) caps you at 3.3 m/s, keeps the ball tight to the feet and squares you to the
  camera so A/D side-step with it. **Defensive stance** (Stance without the ball) caps you at
  4.4 m/s, with agile 24 m/s² acceleration and 16 rad/s turns, faces the ball, and adds
  tackle reach.
- **Shift lock (default ON):** the body faces the camera heading (turning at 24 rad/s). A/D
  strafe at 0.95× speed, S backpedals at 0.8×, and you can only sprint when the stick is
  within cos 0.55 of facing. The velocity is steered with grip (34 → 13 m/s² sideways from
  standing to sprint) and reverse braking (30 → 19). Turning it off in Settings makes the
  player turn toward the direction of movement.
- **Charging a kick** multiplies speed by 0.62. Strafing and backpedalling multipliers apply
  whenever facing differs from the run.
- **Jump:** 5.0 m/s up, limited air control (4 m/s²); landing scrubs horizontal speed ×0.88
  and briefly slows you.
- **Body contact:** a closing speed of 2.2 m/s causes a flinch (0.32 s, slowed); 6.5 m/s
  causes a stumble that loses the ball.

## 7. Ball skills and actions

- **Possession:** a loose ball is controlled when it is within `reach` 0.78 of a control
  point 0.42 m in front of the body (plus 0.22 in stance), at most 0.8 m high (1.5 m chest
  height if the relative speed is under 1.5), and slower than 11.5 m/s relative (15 in
  stance, 13 for keepers); faster balls deflect. The dribbled ball follows a spring
  (14, or 8 when sprinting; 22 in close control) toward a lead point
  `0.55 + 0.07·speed` m ahead. Turning swings the ball around the body (up to 0.85 rad per
  tick) instead of losing it, so even a full about-face keeps it. You lose it beyond 2.0 m,
  or when it is 1.25 m above you. After a kick you cannot touch it for 0.3 s.
- **Shoot** (hold to charge over 0.95 s, release): speed is
  `lerp(13, 33, charge^0.85) + max(0, run speed along the shot)·0.4`, capped at 40. The shot
  goes to the crosshair target (raycast of the aim ray against the arena) via `solveLaunch`.
  Steering left or right as you release adds curve spin (26); forward or back adds top or
  back spin (22). Spread is `2.2°·charge²` plus up to 3.5° when off-balance (sideways speed
  above 3 m/s).
- **Curl:** hold Pass while charging a shot. The crosshair shows CURVE. Side spin is 60 and
  pace ×0.88. It bends right to left by default; A or D pick the side. The aim is
  compensated so the ball swings out and comes back onto the crosshair.
- **Pass:** a tap sends a ground pass toward the crosshair. It snaps to the teammate closest
  to the aim within 24° and 45 m, leads a running teammate, and is sized to arrive at
  7.5 m/s. Holding gives a driven pass (+9). That teammate shows a "PASS ▸" name tag before
  you pass.
- **Lob** (Simple: hold Pass for 10 ticks with the ball): a 38° lofted pass, up to 26 m/s.
- **Push** (Simple: E with the ball): knocks the ball ahead, then a 0.5 s chase surge at
  0.8 strength costing 0.04 stamina.
- **Flick** (Jump with the ball): pops the ball up over a defender.
- **Rainbow flick** (Slide key with the ball): rolls the ball up the back of the leg and over
  the head to drop a few metres ahead (0.62 s, released at 0.30 s).
- **Strikes on a moving ball** (Shoot or Pass released without the ball): search 0.42 s ahead
  for the ball. Pick kick, volley, side volley, jump kick (in the air with the ball beside
  you at hip-to-head height), header, diving header or bicycle kick from where the ball will
  be relative to you, warping up to 0.8 m to meet it. Use the STRIKE table for windup,
  follow-through, power and spread. A miss is a "whiff". The game may hop you up for a
  volley.
- **Standing tackle** (Shoot near an opponent without the ball, or the Tackle key): range
  2.6 m, lunge 3.2, pokes the ball away at 5.5 m/s, 0.65 s cooldown; the victim can't touch
  the ball for 0.45 s.
- **Slide tackle:** a momentum slide from 3.5 m/s (up to 11), 1.4 s cooldown. Winning the
  ball is a big reward; a miss means a long recovery. Hitting a player knocks them down
  (1.0 s, then a get-up).
- **Kick events** record shots, shots on target (predicted to cross the goal line inside the
  mouth), passes and completions, assists, tackles, interceptions, saves and touches for the
  results table.

## 8. Goalkeeping (automatic role, "light assist")

- In each team, the player inside their own box closest to their goal line (distance to the
  line + 0.3·|x|) becomes the keeper. They lose the role when they leave the box, unless
  they are holding the ball. A keeper holding the ball cannot leave the box (they are
  clamped inside it), may hold it for at most 6 s (then an auto-throw), and moves at
  4.8 m/s.
- **Hands:** catch balls up to 18.5 m/s (16 while diving); faster balls are parried away from
  goal. Hand radius 0.5, reach height 2.25.
- In goal the keeper shuffles sideways along the line at full speed while facing the play,
  and the camera pulls in lower with a wider view (distance −0.8, FOV +8).
- **Dive** (Slide key as keeper in Simple, R in Advanced) depends on the stick:
  - **Sideways:** a full-stretch dive, low, mid or high depending on where the ball will
    cross. It covers just the distance needed (3.6–7.8 m/s, arms reaching 1.15 m, up to
    about 3.5 m). The dive line bends up to 0.21 rad toward the shot's path. You still have
    to read it and time it.
  - **Forward:** a smother at 7.2 m/s within 3.2 m, claiming a loose ball at the attacker's
    feet.
  - **No direction:** a set jump catch on the spot (3.7 m/s up, 0.8 s), landing on your feet.
  - Quick get-up (0.34 s); dive cooldown 1.0 s.
- **Distribution:** Shoot = punt (20–30 m/s), Pass = throw (11–20 m/s), toward the
  crosshair.

## 9. Match flow

- Phases: `kickoff` (3 s countdown "3, 2, 1", everyone frozen, ball at the centre) →
  `playing` → `goal` (3.6 s celebration: banner, slow motion, orbit camera, confetti, net
  bulge) → kickoff by the team that conceded … → `ended`. Free Play uses phase `freeplay`.
- The clock counts down from the duration. If it is a draw at 0 and golden goal is on, go to
  overtime: the clock counts up, there is a random kickoff team, and the next goal wins.
  Ranked and the Bot Ladder cap overtime at 120 s, then it is a draw.
- **Kickoff formations** (team frame: x in halfW units, z in metres, negative = own half;
  `near = −0.9` for the kicking team, `−(centreR + 1)` for the other; GK spot `[0, −L + 1.3]`):
  - 1v1: `[0, near]`
  - 2v2: kicking `[0,near], [0.35W, −0.45L]`; defending `[0,near], [−0.3W, −0.5L]`
  - 3v3: kicking `[0,near], [−0.45W, −0.3L], GK`; defending `[0,near], [0.4W, −0.45L], GK`
  - 4v4: kicking `[0,near], [−0.5W, −0.22L], [0.45W, −0.45L], GK`; defending
    `[0,near], [−0.45W, −0.35L], [0.45W, −0.5L], GK`
  - 5v5: kicking `[0,near], [−0.55W, −0.18L], [0.55W, −0.18L], [0, −0.5L], GK`; defending
    `[0,near], [−0.5W, −0.3L], [0.5W, −0.3L], [0, −0.55L], GK`
  - Mirror the x and z signs for team 1. At kickoff everyone faces the opponent's goal,
    actions and charges are cleared, and stamina is set to at least 0.6.
- Results screen: VICTORY / DEFEAT / DRAW, the score, then a table per player with columns
  G, A, Sh, Sv, Pass (completed/attempted) and Tkl. Buttons: Rematch, Main Menu.

## 10. Controls

Store the input as button bits and run the same context mapping on every device.

**Simple (default for keyboard and mouse; 8 buttons, context picks the move):**

| Action | Keyboard / mouse | Gamepad |
|---|---|---|
| Move (camera-relative) | WASD / arrows | Left stick |
| Camera / aim | Mouse | Right stick |
| Shoot (hold to charge) · no ball: tackle | Left mouse | RT |
| Curl: hold while charging (A/D side) | Right mouse | RB |
| Pass (tap) · hold with the ball: lob | Right mouse | RB |
| Sprint | Left Shift | LT |
| Jump · with ball: flick · in air: Shoot = jump kick | Space | A |
| Slide · with ball: rainbow · as keeper: dive | C | B |
| Surge · with ball: push it ahead and surge | E | X |
| Stance (hold) · with ball: close control | Q | LB / L3 |
| Ball camera | V | R3 |
| Pause | Esc | Start |
| Free Play: ball to feet / cross | B / N | — |

Mapping rules (the original `SimpleMapper`): SLIDE becomes DIVE when you are the keeper and
don't have the ball. PUSH becomes DASH (surge) when you don't have the ball. Pass with the
ball: release within 10 ticks → one-tick PASS (quick pass); hold 10+ ticks → LOB held until
release. Without the ball, PASS passes straight through, so first-time passes keep their
timing. A "CurveGate": Pass pressed while a shot is charging becomes CURVE, not a pass.

**Advanced (every move on its own key):** Shoot LMB, Pass RMB (tap / hold driven), Lob F,
Push E, Jump Space, Slide C, Standing tackle MMB, Stance Q, Dive R, Surge X, Ball cam V,
Sprint Shift.

**Touch & touchpad style** (for Surface-type devices; Auto picks it when touch exists):
- Keys: WASD move; arrows turn the camera (yaw 2.6 rad/s, pitch 1.3 rad/s, easing in as
  `min(1, 0.35 + t·3)`); Space or click = Shoot; E or right-click = Pass (curl while
  charging); Shift sprint; Q surge/push; F jump/flick; C slide/rainbow/dive; X stance/close
  control; V ball cam; Esc pause. No Ctrl bindings.
- On Roblox, map this to `ContextActionService` with keyboard, gamepad and touch bindings.
  On mobile, replace the default thumbstick with the custom overlay:
  - **Floating joystick:** the left 42% of the screen; radius 62 px; dead zone 0.12, rescaled
    so output starts from 0 at its edge; ≥ 0.92 push = sprint; the base follows the finger
    beyond 1.25 R.
  - **Look:** drag on the right side, 0.0058 rad/px × look speed, pitch ×0.7.
  - **Buttons** (centre measured from the bottom-right, px, diameter):
    SHOOT (82, 92) 100 · PASS (200, 66) 76 · JUMP (172, 176) 64 · SLIDE (78, 214) 64 ·
    SURGE (300, 58) 58 · STANCE (274, 154) 56. Dragging a finger that holds SHOOT or PASS
    also aims.
  - **Context labels:**
    - SHOOT → PUNT (holding) / SHOOT "hold" (with the ball) / TACKLE (opponent has it) /
      SHOOT "volley"
    - PASS → THROW / CURVE (charging) / PASS "hold: lob"
    - JUMP → FLICK with the ball
    - SLIDE → DIVE (keeper without the ball) / RAINBOW (with the ball)
    - SURGE → PUSH with the ball
    - STANCE → CLOSE with the ball
  - **Top-left buttons:** pause (II), CAM, and BALL / CROSS in Free Play.
  - **Settings:** touch look speed 0.3–3 and button size 75–140%.
- Settings → Controls has Control style (Auto / Touch & touchpad / Legacy) and a "Revert to
  legacy controls" button. Keys can be rebound, with separate bindings per style.

## 11. Camera

- Third person over the right shoulder (offset 0.32). Distance 4.6, base FOV 72, pivot
  height 1.45, raise 0.75, pitch clamped to −0.6 … 0.62 rad. Mouse sensitivity setting,
  invert-Y option.
- Follow smoothing omega 6.5. It trails 0.042·speed when accelerating and leads sideways runs
  by up to 0.42 m (0.055·speed). FOV +4 when sprinting, +4.5 when surging. Optional camera
  shake on big hits and goals.
- Spring arm: the camera never goes under the ground or inside the walls. With your back to
  a wall or your own goal it backs out *through* the glass rather than collapsing onto the
  player. Goal nets, frames and nearby glass posts fade out by distance when they sit
  between the camera and the pitch, so the net never cuts the keeper's view.
- **Keeper mode:** when you are the keeper (and not holding the ball), the camera blends in
  lower and closer with a wider FOV.
- **Ball cam (V):** looks toward the ball. There is a setting for it to be on by default.
- **Goal replay feel:** orbit camera at radius 6.5 around the scorer during the
  celebration.
- **Crosshair:** a dot at the screen centre; the aim ray is the camera ray. A charge ring
  fills as you charge, and the label shows CURVE when curling.

## 12. Online Ranked (adapt to Roblox accounts)

The original uses its own username and password accounts. On Roblox, use `Player.UserId`
and DataStores instead; there are no passwords.
- Elo. Start at 1000. The first 5 games are placements (the rank shows "Placement n/5").
  K = 60 during placements, 36 until game 20, then 24. Team matches compare team average
  ratings: `expected = 1/(1+10^((opp−team)/400))`,
  `delta = round(K·(score − expected))`. A win is at least +1 and a loss at least −1.
- Leaving a ranked match early costs `min(−20, normal loss)`.
- Tiers (minimum rating, colour): Bronze 0 #c98a55, Silver 800 #c4cdd8, Gold 1000 #f2c14e,
  Platinum 1200 #5ee0c8, Diamond 1400 #7fb6ff, Champion 1600 #d58bff, Legend 1800 #ff6b7a.
  Divisions III → I split each tier into thirds. Bronze's divisions only cover its top 300
  (500–800), so a low rating reads as Bronze III. Legend has no divisions.
- Ranked is 1v1, 2v2 or 3v3, 3 minutes, golden goal capped at 120 s. Teams are balanced by
  rating with a snake draft (best to team 0, then 0 1 1 0 0 1 …).
- Leaderboard: `OrderedDataStore`. Results screen: "+18 · Gold II" with a progress bar.
- Only one ranked match at a time per account.

## 13. Bot Ladder (save in DataStore per UserId instead of localStorage)

- The same 7 tiers. 18 divisions of 100 RP below Legend (Bronze III = step 0 … Champion I =
  step 17); Legend starts at 1800 points and its points are unbounded.
- Win +30; +5 for each goal of margin beyond 1 (max +10); +5 streak bonus when the previous
  streak was ≥ 2 wins. Draw +5. A loss costs, by tier: Bronze 12, Silver 15, Gold 18,
  Platinum 20, Diamond 22, Champion 25, Legend 25. A forfeit costs the loss amount + 5.
- A loss empties your current division first. Only a loss at 0 RP drops a division (to the
  previous division's top minus the remainder).
- Bot skill = `step/18`, interpolated linearly through these anchors: 0 = BEGINNER,
  1/6 = Rookie, 1/2 = Pro, 5/6 = Elite, 1 = BEYOND_ELITE. `usesStance` turns on at ≥ 0.5 of
  the way from Rookie to Pro.
- Matches are 1v1, 2v2 or 3v3, 3 minutes, golden goal capped at 120 s. A "pending" marker is
  saved at kickoff: quitting, or rejoining with a pending match, counts as a forfeit (with a
  message). Pause shows "Forfeit Match" and needs a second press ("Tap again to forfeit").
  There is no Restart button in ladder matches.
- The UI keeps the last 10 results (W/L/D/F, score, size, ±RP), plus best rank, streak, a
  Reset button (two-step) and "Next Match" on the results screen.

## 14. Admin panel

- Typing `ender` during a match toggles a small panel (right side) with two switches:
  - **Fly:** no gravity; hold Jump to rise (7 m/s), Stance to sink, Sprint for 14 m/s
    horizontal (otherwise 9), acceleration 40, capped 3 m below the ceiling; you hover when
    nothing is held; you land normally.
  - **Auto goal:** every shot, volley, header or bicycle kick is re-solved with
    `solveLaunch` at 30 m/s and no spin, toward the far side of the opponent's goal from the
    keeper (`x = ±(goalHalfW − 0.6)`, `y = min(0.45·goalH, 1.1)`, 0.8 m inside the line;
    pitch −20°…30°). The ball then ignores all bodies and keeper hands for 3 s (`ghostT`),
    and normal possession pickup is skipped while `ghostT > 0`.
- These are per-player sim flags (`cheatFly`, `cheatGoal`) replicated in the snapshots.
- **Roblox security:** the client only *requests* a change. The server enables it only for
  UserIds on an admin list (or a group rank). Everyone in the server is told: "Admin: Name
  turned fly on". Never trust the client.

## 15. AI

One controller fills `PlayerInput` for every bot each tick, through a perception layer
(predicted ball path, nearest players, who will reach the ball first). Roles are
re-evaluated continuously:
- **Carrier:** decides every `decide` seconds between shooting (shot quality from angle,
  distance ≤ `shootRange`, open goal side given the keeper's position, threshold
  `shootThreshold`), passing (open teammates, lanes free of opponents), dribbling (away
  from pressure, steering perpendicular from an approaching opponent), or push/flick past a
  close defender (`pushWill`). A keeper with the ball at their feet clears it quickly; a
  keeper holding it throws when an option is open.
- **Chaser:** intercepts the predicted ball, and attempts volleys or headers (`volleyWill`).
- **Presser:** jockeys goal-side, times standing tackles (`tackleSkill`), and slides from
  behind or the side on a runner (`slideWill`, if `usesStance`). Never challenges a keeper
  holding the ball.
- **Support:** finds open space ahead of the ball, with the second-closest player supporting
  from a few metres. Rest defence: the deepest outfield player stays behind the ball. Cover
  sits between the carrier and our goal; markers pick the most dangerous attacker; zonal
  players protect the space in front of goal.
- **Keeper:** narrows the angle on the line from the goal centre to the ball, reacts to shots
  after `gkReact` ± `gkJitter`, dives or set-jumps, comes out to smother in the box, and
  claims loose balls in the box. Small teams with no dedicated keeper: whoever isn't
  winning the ball sweeps in goal.
- Bots stop sprinting below `sprintReserve` stamina and aim with Gaussian error `aimErr`
  (metres at 20 m).

| param | Beginner | Rookie | Pro | Elite | Beyond |
|---|---|---|---|---|---|
| react | .46 | .36 | .22 | .12 | .09 |
| decide | .42 | .34 | .22 | .14 | .11 |
| aimErr | 2.7 | 2.0 | 1.2 | .65 | .52 |
| tackleSkill | .55 | .9 | 1.8 | 3.0 | 3.5 |
| gkReact | .42 | .34 | .21 | .13 | .105 |
| gkJitter | .16 | .12 | .07 | .04 | .03 |
| shootRange | 15 | 17 | 21 | 24 | 25 |
| shootThreshold | .56 | .52 | .46 | .42 | .40 |
| volleyWill | .12 | .25 | .6 | .9 | .95 |
| usesStance | no | no | yes | yes | yes |
| slideWill | .06 | .15 | .35 | .5 | .56 |
| sprintReserve | .55 | .45 | .3 | .2 | .15 |
| pushWill | .06 | .15 | .35 | .55 | .62 |

(The AI controller is about 780 lines in the original. Port it from the source if you have
it; otherwise implement the roles above and tune them against these numbers.)

## 16. Look, feel and UI

- **Arena "NEON YARD":** night stadium, glowing boards and glass, an animated crowd in the
  stands (cheers rise with "excitement" near goals), a canopy, floodlights, a striped pitch
  with markings (centre circle, boxes, small boxes, penalty spots), nets that bulge on
  goals.
- **Sponsor boards** (fictional): ZEPHYRA, KORVEX, BLUMIX, QUILLON, VANTRIQ, FIZZBOLT,
  TIDEWELL, MARRAKO.
- **Teams:** Azure "AZR" (shirt #2a6df4, trim #f2f6ff, shorts #13224a, socks #2a6df4, UI
  #4d8dff, pinstripe, sponsor ZEPHYRA) and Blaze "BLZ" (shirt #f4572a, trim #fff4ec, shorts
  #3b1409, socks #f4572a, UI #ff7a45, sash, sponsor KORVEX).
- **Bot names:** Rook, Vega, Tano, Juno, Kase, Mila, Odin, Pace, Rhea, Sol, Tib, Ura, Vic,
  Wren, Yara, Zed, Ari, Bo, Cruz, Dax.
- **Characters:** athletic, stylised, numbered kits, seven hair styles. On Roblox, use a
  custom R15-style rig whose joints you pose procedurally from the sim state (do not let the
  Humanoid animate or move it). Animations: a gait blend space (idle/walk/jog/sprint), lean
  into turns, foot plants on cuts, pivot and brake poses, surge, dribble and close control,
  every kick type, slide, tackle, keeper dives/smother/jump/throw/punt, stumble, knockdown
  and get-up, jump and land, celebrate.
- **HUD:**
  - top centre: scoreboard (AZR 0 · clock · 0 BLZ) with possession bars
  - bottom left: player card (number · name, stamina bar, surge meter)
  - crosshair and charge ring
  - an off-screen ball arrow
  - name tags over players (optional), including the "PASS ▸" tag
  - kickoff countdown banner with the matchup line ("Azure vs Blaze")
  - goal banner (scorer, assist, shot speed in m/s)
  - toasts
  - H toggles the controls overlay
  - FPS counter option
- **Menus:** Main (Quick Match, Bot Match, Bot Ladder, Free Play, Keeper Practice, Play
  Online, Ranked, Settings, Controls), Pause (Resume, Restart, Controls, Settings, Quit),
  Results.
  - Settings tabs:
    - Gameplay: name, sensitivity, invert Y, ball cam default, name tags, shift lock,
      camera shake
    - Graphics: quality Low/Medium/High, adaptive resolution, show FPS
    - Audio: master, effects, crowd, UI
    - Controls: as in section 10
  - Style: dark navy glass panels (#0b1630-ish), cyan accents, bold italic headings.
- **Audio events:** kick (scaled by power), touch, bounce (ground, wall, post, net), whistle
  (kickoff, end, overtime), countdown, goal roar, crowd bed loop whose level follows the
  excitement, surge whoosh, UI clicks. The originals are CC0 recordings from Openverse; on
  Roblox, upload your own CC0 sounds or use Roblox's audio library.

## 17. Acceptance tests (write them as TestEZ specs or a server test harness)

1. A deterministic replay produces identical worlds on server and client (same inputs →
   same state hash after 10,000 ticks).
2. The ball never leaves the arena (fuzz with random kicks for 60 simulated minutes).
3. A 0.95 s charged shot reaches ≈33 m/s (+ momentum), lands on the crosshair within the
   spread, and curls and comes back when curled.
4. Full sprint, then release: the stopping distance matches the original braking (test the
   brake constants).
5. A sprint reversal triggers a pivot (`loco = 'pivot'`), and a 90° cut at full speed plants
   a foot.
6. A keeper's timed side dive saves a low corner shot that otherwise goes in; dive speed
   scales with distance.
7. Bot vs bot matches at every size and difficulty finish without stuck balls, NaNs or bots
   that never shoot.
8. Golden goal, and its 120 s cap in ranked and ladder.
9. Ladder RP maths (all the cases in section 13).
10. The admin panel: a non-admin's request is refused; auto goal scores from anywhere, even
    aimed backwards, through a keeper and a defender.
11. Prediction: your own player feels instant at 150 ms ping, and corrections are invisible
    in normal play.
12. Touch controls work on a phone and a tablet; rebinding works on PC; the gamepad works.

## 18. Phases (stop after each one so I can test)

1. Rojo project, the shared sim (Config, Vec, Rng, Arena, Ball, Solve), and an arena built
   from the dimensions. A debug ball you can kick from the command bar.
2. Player locomotion with keyboard input, shift-lock camera and crosshair, offline. Tune
   until the movement numbers in section 6 hold.
3. Possession, shooting, passing, lob, curl, push, flick, rainbow, strikes, tackles,
   slides.
4. Goalkeeping and match flow (kickoff, goals, clock, golden goal), HUD, results.
5. AI with difficulties; Quick Match, Bot Match, Free Play, Keeper Practice.
6. Server-authoritative networking with client prediction, quick match and private rooms.
7. Ranked (DataStores, leaderboard) and the Bot Ladder.
8. Touch and gamepad controls, settings and rebinding.
9. Visual polish: procedural rig animation, stadium, crowd, effects, audio.
10. The admin panel (server-checked).

For each phase, give me the files (full contents), where they go in Rojo, how to test them
in Studio, and the known deviations from the original.
