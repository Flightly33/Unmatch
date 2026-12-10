# UNMATCH — Development Plan & Checklist

Browser-based, third-person, team arcade soccer. Original game: gameplay is *inspired by*
the genre (enclosed-arena 5v5 soccer, manual aiming, volleys, dynamic goalkeeper), with
original branding, characters, stadium, UI, animation and audio.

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
| Characters | Procedural articulated humanoids + procedural animation (pose keyframes, gait synced to ground speed, layered blending) | Fully original and license-clean; every soccer-specific move (bicycle kick, GK dive, slide) can be authored. Rig uses a standard humanoid joint set so skinned GLTF + mocap can replace it later. |
| Audio | Procedural Web Audio | No licensing questions; reacts to gameplay intensity. |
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
- [x] Match flow: kickoff countdown, clock, goals, reset, golden-goal overtime, full time
- [x] 3v3 vs AI playable
- [x] Stadium visuals (pitch shader, boards, glass, nets, stands, animated crowd, canopy, lights)
- [x] HUD (score, clock, possession, stamina, charge ring, crosshair, off-screen ball arrow, hints, name tags)

### Stage 2: Complete gameplay
- [x] Standing tackle (also contextual on Shoot), slide tackle, defensive stance, dash, dive
- [x] Goalkeeper: automatic role in own box, catch/parry, low/mid/high dives, hold/throw/punt
- [x] Strikes: kick, volley, side volley, header, diving header, bicycle kick (chosen by ball position)
- [x] Procedural animation for every action (checked on pose contact sheets, side + front)
- [ ] Special abilities framework + the 7 listed abilities (only the input bit `BTN.ABILITY` is reserved)

### Stage 3: AI & modes
- [x] AI roles (carrier, presser, support, cover, keeper) and Rookie/Pro/Elite difficulty
- [~] Modes: Quick Match, Bot Match 1v1-5v5, Free Play (AI keeper / empty net, ball + cross tools) done;
      Goalkeeper Training not started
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
- [ ] Not done: per-IP rate limiting, horizontal scaling (single process, in-memory rooms),
      spectators, voice/text chat

### Stage 5: Polish
- [~] Goal sequence (banner, slow motion, orbit camera, confetti, net bulge), particles, procedural
      audio with a reactive crowd, quality presets, adaptive resolution, loader, WebGL 2 check done;
      replays not started

### Stage 6: Deployment
- [x] Static build works from any path (`base: './'`); Netlify config (`netlify.toml`, `_headers`)
- [x] Multiplayer server: Dockerfile (game + server in one container), `npm start`, env vars in
      `.env.example`; production install + bundle checked by running the online e2e against it
- [ ] Not deployed anywhere yet (host not chosen); Docker image build itself not run here (no daemon)

## Verification log

- `npm test`: 52 tests: 34 sim (physics, mechanics, match flow, determinism, full bot matches),
  8 Simple-controls, 7 network codec/prediction, 3 real-server integration.
- `npm run test:e2e:online`: two browser profiles play an online match through the real server
  (private room, invite link, team switch, host start, replicated movement, pause, leave → bot).
  Also run against the production build (minified client + bundled server + `npm ci --omit=dev`).
- `npm run test:e2e`: headless Chromium plays through the real UI (menus, Free Play goal, pause,
  1v1 match to results, rematch, quality switch, key rebinding), failing on any page error.
- Manual browser checks by screenshot: menu over the attract match, kickoff, goal sequence,
  23 animation poses from two angles, stadium from corner/top/goal-line views.
- Bug found by screenshot and fixed: in SwiftShader, the 400 m ground quad under the pitch got
  wrong depth at certain drawing-buffer sizes (adaptive resolution made it appear intermittent)
  and covered the pitch. Replaced by a subdivided ring that never overlaps the pitch, and
  checked with a sweep over 3 viewports x 21 render scales x 3 camera views.

## Known gaps / open questions

- **Only tested in headless Chromium with software rendering.** Real-GPU frame times, Firefox and
  Safari (pointer lock, Web Audio), and real gamepads (standard mapping assumed) are untested.
- **Audio has only been checked for errors**, not listened to. Mix levels need a human ear.
- **No touch controls**; phones/tablets are not supported yet.
- **Characters are segmented low-poly figures** (no skinning) and the crowd is voxel-style. Art
  direction is an open question; the rig's joint set allows swapping in skinned glTF later.
- **Bundle**: main chunk ~767 KB (~209 KB gzip); the Colyseus SDK (~55 KB gzip) loads only when
  a player opens online play. Splitting three.js into its own chunk would help caching.
- **Branding**: "UNMATCH" is close to Rematch and to the Unmatched board game; see README.
- **Online play has only been tested on localhost** (and with simulated latency in unit tests).
  Real-internet latency, jitter and packet loss over TCP, and how corrections feel at 100 ms+,
  still need a human playtest on a deployed server.
