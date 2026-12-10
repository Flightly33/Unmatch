# UNMATCH

Third-person arcade soccer that runs in the browser. You control one player in an
enclosed neon arena. You aim shots with a crosshair, volley crosses, tackle and slide,
and play in goal when you're the last one back.
Everything is original: the branding, stadium, characters, animation and audio are
generated in code. There are no third-party game assets.

> **Status:** single-player against AI is playable and tested (Quick Match, Bot Match 1v1–5v5,
> Free Play). Online multiplayer, special abilities, Goalkeeper Training, customization and
> replays are **not built yet**. The menus only offer what works. See
> [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) for the stage-by-stage checklist.

## Quick start

Needs Node 20.19+ (developed on Node 22).

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:5173 and click **Quick Match**. Click the game to capture the mouse,
and press **Esc** to pause.

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with hot reload |
| `npm run build` | Type-check everything, then build a static site into `dist/` |
| `npm run preview` | Serve the production build on http://localhost:4173 |
| `npm test` | Simulation unit tests (Vitest): physics, mechanics, match flow, full AI matches |
| `npm run typecheck` | Strict TypeScript for the client, the engine-agnostic sim and the Node scripts |
| `npm run test:e2e` | Headless-browser smoke test of the real game (needs Playwright, see below) |
| `npm run sim:match` | Plays a full bot match in the terminal and prints the result and stats |

## Controls

All keyboard and mouse controls can be rebound in **Settings → Controls**. Press **H** in game
for an overlay.

| Action | Keyboard / mouse | Gamepad |
|---|---|---|
| Move (camera-relative) | W A S D / arrows | Left stick |
| Camera / aim | Mouse | Right stick |
| Sprint | Left Shift | LT |
| Shoot (hold to charge, release to strike) | Left mouse | RT |
| Pass (tap) / driven pass (hold) | Right mouse | RB |
| Lob pass | F | LB |
| Push ball ahead | E | X / Square |
| Jump / flick the ball up | Space | A / Cross |
| Slide tackle | C | B / Circle |
| Standing tackle | Middle mouse (or Shoot near a dribbler) | D-pad up |
| Defensive stance (hold) | Q | LB |
| Dive (keeper dive / diving header) | R | Y / Triangle |
| Dash | X | D-pad down |
| Ball camera | V | R3 |
| Pause | Esc | Start |
| Free Play: ball to feet / cross | B / N | — |

**How the ball works.** Shots go where the crosshair points: hold to add power, then steer
left or right as you release to curve it. A ball in the air is struck first-time on release.
The game picks a volley, side volley, header, diving header or bicycle kick from where the
ball is relative to you. Whoever is deepest in their own box becomes the keeper
automatically and gets the gloves and keeper dives. A draw at full time goes to golden goal.

## Architecture

```
src/
  sim/            Deterministic game simulation: plain data, no DOM, no three.js
    world.ts        createWorld / stepWorld: fixed 60 Hz step, events out
    ball.ts         gravity, drag, Magnus curve, spin, bounces, rolling, nets, goal detection
    player.ts       locomotion, momentum turning, stamina, jumps, collisions
    possession.ts   first touch and spring-based dribbling
    kick.ts strike.ts  aimed shots, passes with teammate assist, volleys, headers, bicycles
    actions.ts      tackles, slides, stance, dash, dives, flicks, push ball
    goalkeeper.ts   automatic keeper role, catches, parries, dives, throws and punts
    match.ts        kickoff countdown, clock, goals, golden goal, free play resets
    ai/             bots: perception, roles (carrier, presser, support, cover, keeper),
                    three difficulty levels; bots produce the same PlayerInput a human does
  client/
    app.ts          game loop: fixed-step accumulator, interpolation, events to audio/FX/HUD
    game/session.ts sim session, roster, snapshots, Free Play tools
    render/         renderer and quality presets, stadium, ball, players, camera, particles
    anim/           procedural humanoid rig, IK gait, keyframed action clips, blending
    input/          keyboard, mouse (pointer lock), gamepad, rebindable keys
    ui/             HUD and menus (HTML/CSS), settings
    audio/          procedural Web Audio (kicks, bounces, whistles, crowd that reacts to play)
tests/sim/        Vitest unit and integration tests for the simulation
tests/e2e/        Headless-browser smoke test driving the real UI
scripts/          headless match runner
```

Key points:

- **One simulation, separate from rendering.** `src/sim` is TypeScript with no browser or
  three.js dependency, enforced by its own `tsconfig.sim.json`. The planned multiplayer
  server can run exactly the same code. It is deterministic: the same inputs and seed give
  the same match, which a unit test checks.
- **Inputs are data.** Humans and bots both produce a `PlayerInput`: a move vector, an aim
  ray and a held-buttons bitmask. The sim derives button presses and releases itself, so
  inputs can be sent over a network or replayed.
- **Fixed timestep with interpolation.** The sim steps at 60 Hz, and the ball sub-steps four
  times per tick so fast shots can't pass through posts. Rendering interpolates between the
  last two ticks. On a very slow machine the game slows down instead of stuttering through a backlog of
  catch-up steps.
- **Procedural characters.** A segmented humanoid rig (no skinning) driven by procedural
  locomotion: the gait phase advances with distance travelled, so feet don't slide. Action
  clips are timed to the sim's contact moments. The joints match a standard humanoid set, so
  a skinned glTF character could replace the rig later.

### Why not Rapier?

The brief suggested Rapier "or an equally suitable physics solution". I chose a small custom
simulation instead, for these reasons:

- **The shapes are simple.** The arena is a ball, player capsules, rounded walls, posts and
  nets.
- **The soccer feel needs custom forces anyway.** Magnus curve, drag, spin and ground
  coupling, and rolling resistance would sit on top of Rapier, not come from it.
- **It stays small and testable.** Plain-data state is cheap to snapshot for network
  reconciliation and needs no ~1.5 MB WASM download. Every mechanic has a unit test.

**The trade-off:** if the game later needs ragdolls or complex shapes, Rapier is the right
tool, and the sim boundary makes it possible to swap in.

## Testing

- `npm test` runs 34 simulation tests. They cover ball physics (bounce decay, rolling
  distance, walls, posts, crossbar, curve, a fuzz test that the ball never leaves the arena),
  locomotion and stamina, possession, shots, passes, curve, push ball, tackles, slides,
  volleys, keeper catches and role changes, match flow and golden goal, determinism, and
  complete bot-vs-bot matches (1v1, 2v2, 5v5, and 3v3 at all three difficulties)
  checked for stuck balls, escapes, NaNs and bots that never shoot or pass.
- `npm run test:e2e` boots the game in headless Chromium and plays through it:
  1. Main menu with the live attract match, and the controls guide.
  2. A Free Play goal scored through the normal input path.
  3. Pause and resume.
  4. A 1v1 bot match from kickoff to the results screen, then a rematch.
  5. Switching graphics quality, which rebuilds the arena.
  6. Rebinding a key, and resetting the bindings.

  The test fails on any uncaught page error. It starts its own Vite server, or set `E2E_URL`
  to test a running build. Playwright isn't a dependency; install it with
  `npm i -D playwright && npx playwright install chromium`.

## Play it or publish it

### Open it on your computer

- **While developing:** `npm install`, then `npm run dev`, then open http://localhost:5173.
- **The finished build:** `npm run build`, then `npm run preview`, then open
  http://localhost:4173.
- **Don't double-click `dist/index.html`.** Browsers block the game's script when a page is
  opened straight from disk, so you get a blank loading screen. Serve the folder instead,
  for example with `npx serve dist` or `python3 -m http.server 8080 --directory dist`.

### Publish on Netlify

`npm run build` writes the complete site to `dist/`: `index.html`, an `assets/` folder and a
`_headers` file. It needs no server, keys or environment variables.
The `_headers` file is inside the folder, so drag-and-drop deploys get it too. It sets
long-term caching for the build files and a few safety headers.

**Option A: drag and drop (quickest, no Git).**

1. Log in to Netlify, or sign up for free, first. If you drop without an account, the site
   is password-protected and is deleted soon unless you claim it.
2. Run `npm run build`.
3. Open https://app.netlify.com/drop and drag the `dist` folder onto the page.
4. Netlify gives you an address like `https://some-random-name.netlify.app`. You can rename
   it in the site's settings (look for "change site/project name").
5. To update the site later, rebuild and drag the new `dist` folder onto that site's
   **Deploys** page. The address stays the same.

**Option B: connect GitHub (automatic deploys on every push).**

1. In Netlify, choose **Add new project → Import an existing project → GitHub** and pick
   this repository.
2. Netlify reads `netlify.toml`, which sets the build command (`npm run build`), the
   publish folder (`dist`) and Node 22. Confirm and deploy.
3. Netlify deploys the default branch. You can pick a different production branch in the
   site's build settings.

**Option C: Netlify CLI.**

```bash
npx netlify-cli login
```
```bash
npm run build && npx netlify-cli deploy --prod --dir=dist
```

Any other static host works too: Vercel, Cloudflare Pages, GitHub Pages or S3. Build
paths are relative, so the game also runs from a sub-folder.

There is **no multiplayer backend yet**. Deploying the frontend gives you the offline game
against AI. When the multiplayer server is built (Stage 4), it will be a separate Node
service with its own hosting, configured through environment variables.

## Branding risk: read before publishing

"UNMATCH" is a working title taken from the repo name. It sits close to two existing names:

- **Rematch**, the game this one takes mechanics from. Mechanics aren't protected, but a
  name that riffs on it invites a trademark complaint.
- **Unmatched**, an existing board game brand.

The name, tagline, team names and fictional sponsors all live in
`src/client/branding.ts`. Choose a clearly distinct name before any public release.

## Performance

The game picks a quality preset (Low, Medium or High) on first launch and can lower its render
resolution to hold 60 FPS. Both are adjustable in **Settings → Graphics**. Low turns off
shadows and bloom and thins the crowd. Browsers without WebGL 2 get a clear message instead
of a blank page.
