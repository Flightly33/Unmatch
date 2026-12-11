# UNMATCH — Development Plan & Checklist

Browser-based, third-person, team arcade soccer. Original game: gameplay is *inspired by*
the genre (enclosed-arena 5v5 soccer, manual aiming, volleys, dynamic goalkeeper), with
original branding, characters, stadium, UI and animation. Sounds are synthesized, plus a few
CC0 recordings found through Openverse.

> Working title "UNMATCH" comes from the repo name and lives in one constant
> (`src/client/branding.ts`). See README "Branding risk" before publishing.

## Architecture decisions

| Decision | Choice | Why |
|---|---|---|
| Rendering | Three.js + TypeScript + Vite | As requested. |
| Physics | **Custom shared simulation** (`src/sim`), not Rapier | The geometry is simple (sphere, capsules, planes, rounded-rect walls, post cylinders), but the *feel* needs custom forces anyway (Magnus curve, drag, spin/ground coupling, rolling resistance). A plain-data TS sim is trivially cloneable for rollback/reconciliation, runs unchanged on a Node authoritative server, needs no WASM download, and is fully unit-testable. Rapier would add ~1.5 MB WASM and snapshot cost without removing the custom work. |
| Sim/render split | `src/sim` has **no DOM and no three.js** (enforced by `tsconfig.sim.json`) | The same code will run on the multiplayer server (Stage 4). |
| Timestep | Fixed 60 Hz, ball sub-stepped x4, render interpolation | Frame-rate independent, stable, tunnel-free shots. |
| Bots | Bots emit the same `PlayerInput` as humans | Identical physics/fairness; server can run bots; bots fill empty slots online. |
| Characters | Procedural articulated humanoids + procedural animation (pose keyframes, gait synced to ground speed, layered blending); body parts sculpted as lofts, kits and faces painted on canvases | Fully original and license-clean; every soccer-specific move (bicycle kick, GK dive, slide) can be authored. Rig uses a standard humanoid joint set so skinned GLTF + mocap can replace it later. |
| Audio | Web Audio: CC0 recordings (via Openverse) for kicks, touches, bounces and the crowd bed; everything else synthesized, and synthesized fallbacks for every sample | Real impacts and crowd sound better than synthesis; CC0 avoids attribution duties (credits kept anyway); the fallbacks mean a failed download never silences the game. |
| Multiplayer | Colyseus 0.18 rooms (matchmaking, private codes, reconnection, transport) with custom binary messages in `src/net`; the server runs `src/sim` + bots at 60 Hz; clients predict the whole world and reconcile on 30 Hz snapshots | Colyseus as requested. Colyseus Schema and its built-in input/prediction API are not used: the sim state is plain data, and a layout derived from it replicates new fields automatically. Whole-world prediction makes the ball react to your own touch instantly; the cost is visible corrections when a remote player does something unexpected. |

## Stages & checklist

Legend: [x] done & tested · [~] partial · [ ] not started

### Stage 1: Playable foundation
- [x] Project scaffold (Vite, strict TS, sim/client split, Vitest, typecheck for 3 targets)
- [x] Arena: rounded-rect walls, goals with posts/crossbar/nets, goal detection
- [x] Ball physics: gravity, drag, Magnus curve, spin, bounce w/ friction-spin coupling, rolling
- [x] Player locomotion: walk/jog/sprint, accel/decel, momentum-limited turning, stamina, jump
- [x] Third-person camera with crosshair aim, spring-arm collision with the arena, sprint FOV, ball cam
- [x] Possession & dribbling (spring dribble, first touch refuses balls that are too fast)
- [x] Shooting (charge, aim-ray solver with drag compensation, curve from steering, momentum)
- [x] Passing (tap/driven/lob, snaps to a teammate in the assist cone and leads them), push ball, flick
- [x] Skills: curled shots (right mouse while charging; bend compensated so it returns to the
      crosshair), rainbow flick (slide key with the ball), sideways jump kick (strike when
      airborne, or auto-hop, with the ball beside you). Possession no longer drops on sharp
      turns: the ball orbits the carrier and is lost only 2 m from the body. A loose ball
      wedged on top of players drops off after 0.4 s. Protocol version 2.
      Checked by screenshots (CURVE tag, rainbow lift frames, jump kick mid-air) and tests.
      The 5v5 bot test now plays six games (5v5 scores under one goal per 3 minutes, so two
      games made "someone scores" a coin flip).
- [x] Match flow: kickoff countdown, clock, goals, reset, golden-goal overtime, full time
- [x] 3v3 vs AI playable
- [x] Stadium visuals (pitch shader, boards, glass, nets, stands, animated crowd, canopy, lights)
- [x] HUD (score, clock, possession, stamina, charge ring, crosshair, off-screen ball arrow, hints, name tags)

### Stage 2: Complete gameplay
- [x] Standing tackle (also contextual on Shoot), slide tackle, defensive stance, Surge, dive
- [x] Movement overhaul: speed-dependent acceleration and braking, arcs, planted cuts, pivoting
      reversals, Surge (burst with cooldown, trail, sound, HUD meter), close control with the
      ball, stamina that weakens but never disables sprinting, contact flinches, landing
      recovery. Animation follows the movement: gait blend space, foot IK, acceleration lean,
      planted feet in cuts, braced reversals. Camera trails with speed, leads sideways motion
      and widens the FOV at sprint and Surge. Near a wall or in front of a goal it backs out
      behind the glass (short of the stands) instead of collapsing into the player, and the
      goal nets, frame and nearby glass posts fade out of the way. The goal orbit is kept out
      of the stands. All values live in `MOVE` (`src/sim/config.ts`);
      `npm run dev` has a movement overlay with live sliders (F8, or `?debug=move`) that is
      compiled out of production builds. Protocol version 3.
- [x] Goalkeeper: automatic role in own box, catch/parry, low/mid/high dives, hold/throw/punt
- [x] Keeper overhaul: sideways shuffle facing the play, distance-scaled side dives with a light
      assist (bend at most `GK.diveAssist` rad toward the predicted crossing), forward smother,
      on-the-spot jump catch, quick getup (`GK.getupDur`), keeper camera (shorter arm, wider FOV)
- [x] Shift lock (default on): input bit `BTN.LOCK`; body faces the camera yaw, velocity steered
      as a vector (`steerLocked`), strafe/backpedal speed factors, over-the-shoulder camera.
      `PROTOCOL_VERSION` 4
- [x] Strikes: kick, volley, side volley, header, diving header, bicycle kick (chosen by ball position)
- [x] Procedural animation for every action (checked on pose contact sheets, side + front)
- [ ] Special abilities framework + the 7 listed abilities (only the input bit `BTN.ABILITY` is reserved)

### Stage 3: AI & modes
- [x] AI roles (carrier, presser, support, cover, keeper) and Rookie/Pro/Elite difficulty
- [x] Modes: Quick Match, Bot Match 1v1-5v5, Free Play (AI keeper / empty net, ball + cross tools),
      Keeper Practice (`src/client/game/keeperDrill.ts`: a bot striker whose input the drill
      writes before each step; offline only)
- [x] Bot Ladder (`src/client/game/ladder.ts`): Bronze III to Legend in 100 RP divisions, saved in
      localStorage, separate from online Ranked. Bot skill is a 0..1 value per division, mapped
      by `skillParams` in `src/sim/ai/difficulty.ts`, which interpolates from a below-Rookie set
      to an above-Elite set. 3-minute matches with golden goal capped at 2 minutes. A pending
      marker turns a quit or a reload into a forfeit.
- [x] Admin panel (`src/client/ui/admin.ts`, typed word "ender"): `cheatFly` / `cheatGoal` on
      PlayerState (replicated like any field) and `ghostT` on the ball (an auto-goal shot ignores
      bodies and keepers). Online the server sets them only for `ADMIN_USERS` accounts
      (protocol 5).
- [x] Control styles: Auto / Touch & touchpad / Legacy (`src/client/settings.ts`). Touch uses
      `src/client/input/touch.ts` (Pointer Events: floating joystick, look drag, context
      buttons) and a keyboard layout that needs no mouse (arrow-key and two-finger-swipe camera,
      no Ctrl). It has its own bindings, so switching back to Legacy loses nothing.
- [~] Main menu, pause, results + rematch, settings (gameplay/graphics/audio/rebinding), controls guide
      done; customization not started

### Stage 4: Online multiplayer
- [x] Authoritative Node server running `src/sim` (Colyseus 0.18): quick match by team size, private
      rooms with 5-character codes and invite links, host start, team switching, bots in every
      empty seat (cover dropped players, replace leavers), 30 s reconnection, results → lobby loop
- [x] Client prediction (whole world), reconciliation with input replay, correction blending,
      clock sync by tick-rate nudging, server-only match events, deduplicated cosmetic events
- [x] Input validation, origin allowlist, room cap, version/layout check on join
- [x] Tests: codec + prediction units, real server with SDK clients, two-browser e2e (dev and
      production builds)
- [x] Ranked: username/password accounts (scrypt, hashed bearer tokens, rate-limited sign-up and
      sign-in), Postgres store (`DATABASE_URL`, memory fallback), ranked rooms that need a person in
      every seat, Elo with placements and a leave penalty, seven tiers, leaderboard, rating
      change on the results screen. Tested with SDK clients (memory and Postgres 16) and two
      browsers (queue, kickoff, a leaver's penalty, full match to results)
- [ ] Not done: per-IP rate limiting on room joins, horizontal scaling (single process, in-memory rooms),
      spectators, voice/text chat

### Stage 5: Polish
- [~] Goal sequence (banner, slow motion, orbit camera, confetti, net bulge), particles, audio
      with a reactive crowd, quality presets, adaptive resolution, loader, WebGL 2 check done;
      replays not started
- [x] Graphics pass: sculpted athletes (loft body parts, seven hair styles, painted kits with
      name/number/crest/sponsor, painted faces with facial hair variants), environment lighting,
      canopy light halos, instanced low-poly crowd that cheers, CSS vignette; per-athlete cost
      kept at the old level (~35 draw calls, ~5.8k triangles)
- [x] Recorded sounds: 10 CC0 clips from Openverse/Freesound (kicks, touches, bounces, walls,
      crowd loop) with synthesized fallbacks; search and byte-exact rebuild scripts in
      `scripts/sfx`; credits in `public/sfx/CREDITS.md`
- [ ] Not done: whistle, goal cheer, post and net recordings (Openverse rate-limited this
      environment after one search, see Known gaps)

### Stage 6: Deployment
- [x] Static build works from any path (`base: './'`); Netlify config (`netlify.toml`, `_headers`)
- [x] Multiplayer server: Dockerfile (game + server in one container), `npm start`, env vars in
      `.env.example`; production install + bundle checked by running the online e2e against it
- [ ] Not deployed anywhere yet (host not chosen); Docker image build itself not run here (no daemon)

## Verification log

- `npm test`: 118 tests (see README → Testing). Earlier 65-test breakdown: 41 sim (physics, mechanics, skills, match flow, determinism, full bot
  matches), 10 controls (Simple mapping, right-mouse curve), 7 network codec/prediction, 3 real-server integration, 4 sample loader
  (silence trim, seamless loop, every sound file present with credits).
- `npm run test:e2e:online`: two browser profiles play an online match through the real server
  (private room, invite link, team switch, host start, replicated movement, pause, leave → bot).
  A first step points a page at an address with nothing listening and checks that Play Online
  says no server is answering. The Netlify zip was also served from a plain static server:
  the smoke test passes there, and Find Match gives the same message (before this fix it showed
  the raw matchmaking error "Unsupported method ('POST')").
  Also run against the production build (minified client + bundled server + `npm ci --omit=dev`).
- `npm run test:e2e`: headless Chromium plays through the real UI (menus, recorded sounds
  decoding, a Free Play goal that plays a recorded kick, pause, 1v1 match to results, rematch,
  quality switch, key rebinding, a Bot Ladder win and forfeit, and a touch-screen browser
  context), failing on any page error. Also run against the production build (`vite preview`).
- Touch controls checked in Chromium with touch emulation (`hasTouch` plus CDP multi-touch
  events). Checked by screenshot and by reading the game's state: the joystick and sprint, the
  stick and a camera drag held together, the shoot and pass labels changing while charging,
  BALL/CROSS, the on-screen pause, the controls guide and settings, and Revert to legacy. The
  touchpad layout was checked in a desktop context with Touch forced on: arrows and wheel
  events turn the camera, and Space charges and shoots.
- Graphics pass checked by screenshots (gameplay at High and Medium, menu, player close-ups
  from front/back/face for all six 3v3 players, crowd calm vs cheering) and by counting draw
  calls and triangles against the previous commit in the same harness.
- Sound clips: cut points chosen from spectrograms and onset analysis; the crowd window was
  picked for the steadiest level and has no impulse more than 8 dB above its background;
  decoded buffers checked in Chromium (every one-shot starts within 1 ms of its transient, the
  23 s loop's seam jump is within normal sample-to-sample variation).
- Manual browser checks by screenshot: menu over the attract match, kickoff, goal sequence,
  23 animation poses from two angles, stadium from corner/top/goal-line views.
- Bug found by screenshot and fixed: in SwiftShader, the 400 m ground quad under the pitch got
  wrong depth at certain drawing-buffer sizes (adaptive resolution made it appear intermittent)
  and covered the pitch. Replaced by a subdivided ring that never overlaps the pitch, and
  checked with a sweep over 3 viewports x 21 render scales x 3 camera views.

## Known gaps / open questions

- **Ranked has no password recovery** (no email by design) and no username filter. Matchmaking
  doesn't band by rating; with a small player base it only balances teams.

- **Only tested in headless Chromium with software rendering.** Real-GPU frame times, Firefox and
  Safari (pointer lock, Web Audio), and real gamepads (standard mapping assumed) are untested.
- **Audio has only been checked by measurement**, not listened to. Mix levels need a human ear.
  The crowd loop is a festival crowd (chatter, not chanting) and may contain words in English
  or German at a low level.
- **Openverse**: anonymous API use is rate limited per IP, and this environment's shared IP was
  throttled for about 10 hours after one search, so only the kick search's results were used.
  `scripts/sfx/openverse_search.py` can fetch the rest later (or with an API token).
- **Touch controls are only tested with emulated touch**, not on a real Surface Pro, tablet or
  phone. Button sizes, palm rejection, Windows edge swipes and the two-finger swipe speed may
  need tuning. The layout assumes landscape; phones in portrait are not supported.
- **Bot Ladder progress is per browser** (localStorage): another device or cleared site data
  starts over, and a player can edit it. That's acceptable for a single-player ladder, but it
  is not a competitive record.
- **Characters are segmented figures** (no skinning): sculpted and painted now, but joints can
  still show creases in extreme poses. Art direction is an open question; the rig's joint set
  allows swapping in skinned glTF later.
- **Bundle**: main chunk ~813 KB (~224 KB gzip), plus 204 KB of sound clips; the Colyseus SDK (~55 KB gzip) loads only when
  a player opens online play. Splitting three.js into its own chunk would help caching.
- **Branding**: "UNMATCH" is close to Rematch and to the Unmatched board game; see README.
- **Online play has only been tested on localhost** (and with simulated latency in unit tests).
  Real-internet latency, jitter and packet loss over TCP, and how corrections feel at 100 ms+,
  still need a human playtest on a deployed server.
