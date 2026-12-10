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
| Multiplayer (Stage 4) | Node + Colyseus (or equivalent) authoritative server running `src/sim`; client prediction + interpolation | As requested. |

## Stages & checklist

Legend: [x] done & tested · [~] partial · [ ] not started

### Stage 1 — Playable foundation
- [ ] Project scaffold (Vite, TS strict, sim/client split, tests)
- [ ] Arena: rounded-rect walls, goals with posts/crossbar/nets, goal detection
- [ ] Ball physics: gravity, drag, Magnus curve, spin, bounce w/ friction-spin coupling, rolling
- [ ] Player locomotion: walk/jog/sprint, accel/decel, momentum-limited turning, stamina, jump
- [ ] Third-person camera with crosshair aim, collision with arena, sprint FOV
- [ ] Possession & dribbling (physical spring dribble, loses ball on blocks)
- [ ] Shooting (charge, aim ray solver, curve/dip/float from movement input, momentum)
- [ ] Passing (ground, driven, lob, teammate assist with lead), push ball, flick
- [ ] Match flow: kickoff countdown, timer, goals, reset, golden-goal overtime, full time
- [ ] 3v3 vs AI playable
- [ ] Stadium visuals (pitch shader, boards, glass, stands, crowd, lights)
- [ ] HUD (score, timer, stamina, power meter, crosshair, ball indicator)

### Stage 2 — Complete gameplay
- [ ] Standing tackle, slide tackle, defensive stance, dash, dive
- [ ] Goalkeeper: dynamic role, catch/parry, dives, holding/throw/punt
- [ ] Volley system: kick, volley, side volley, header, diving header, bicycle kick
- [ ] Procedural animation for all actions
- [ ] Special abilities framework + abilities

### Stage 3 — AI & modes
- [ ] AI roles (carrier, presser, support, cover, GK), difficulty levels
- [ ] Quick Match, Bot Match (1v1–5v5), Free Play, Goalkeeper Training
- [ ] Main menu, settings, controls guide, customization

### Stage 4 — Online multiplayer
- [ ] Authoritative server, rooms, join codes/links, reconnection, bots fill slots
- [ ] Client prediction, reconciliation, interpolation

### Stage 5 — Polish
- [ ] Replays, celebrations, effects, audio mix, performance presets, adaptive resolution

### Stage 6 — Deployment
- [ ] Vercel/Netlify frontend config, Render/Fly backend config, env example, docs

## Known gaps / open questions
(kept current as work progresses)
