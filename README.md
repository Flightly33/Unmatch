# UNMATCH

Third-person arcade soccer that runs in the browser. You control one player in an
enclosed neon arena. You aim shots with a crosshair, volley crosses, tackle and slide,
and play in goal when you're the last one back.
The branding, stadium, characters, kits and animation are original and generated in code.
Kicks, touches, bounces and the crowd murmur are public-domain (CC0) recordings found
through [Openverse](https://openverse.org); every other sound is synthesized. See
[Art and audio](#art-and-audio).

> **Status:** playable and tested against AI (Quick Match, Bot Match 1v1–5v5, Bot Ladder, Free Play, Keeper Practice) and
> **online** (quick match or private rooms with a code, 1v1–5v5, bots fill empty seats). Online
> play needs the included Node server running somewhere (see [Multiplayer](#multiplayer)).
> Special abilities, customization and replays are **not built yet**. The
> menus only offer what works. See [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) for the
> stage-by-stage checklist.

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

To try online play locally, start the multiplayer server in a second terminal, then open the
game in two browser windows and use **Play Online**:

```bash
npm run server
```

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with hot reload |
| `npm run server` | Multiplayer server on http://localhost:2567 (the dev client finds it automatically) |
| `npm run build` | Type-check everything, then build a static site into `dist/` |
| `npm run build:server` / `npm start` | Bundle the multiplayer server, then run it (it also serves `dist/` if present) |
| `npm run preview` | Serve the production build on http://localhost:4173 |
| `npm test` | Simulation unit tests (Vitest): physics, mechanics, match flow, full AI matches |
| `npm run typecheck` | Strict TypeScript for the client, the engine-agnostic sim and the Node scripts |
| `npm run test:e2e` | Headless-browser smoke test of the real game (needs Playwright, see below) |
| `npm run test:e2e:online` | Two browsers play an online match through the real server |
| `npm run sim:match` | Plays a full bot match in the terminal and prints the result and stats |

## Controls

**Settings → Controls → Control style** has three choices:
- **Legacy**: the mouse-and-keyboard controls in the tables below (Simple or Advanced keys).
- **Touch & touchpad**: on-screen buttons for a touch screen, plus a keyboard layout that needs
  no mouse, for touch laptops and tablets such as the Surface Pro. See
  [Touch & touchpad](#touch--touchpad).
- **Auto** (the default): Touch & touchpad on any device with a touch screen, Legacy everywhere
  else.

In Touch & touchpad, the same tab has a **Revert to legacy controls** button. Every key can
be rebound there; the two styles keep separate bindings. **H** in game shows the current keys.

**Simple (default legacy keys)** uses eight buttons. The game picks the right action for the situation:

| Action | Keyboard / mouse | Gamepad |
|---|---|---|
| Move (camera-relative) | W A S D / arrows | Left stick |
| Camera / aim | Mouse | Right stick |
| Shoot (hold to charge) · without the ball: tackle | Left mouse | RT |
| Curl the shot: hold while charging (A/D pick the side) | Right mouse | RB |
| Pass (tap) · hold with the ball: lob | Right mouse | RB |
| Sprint | Left Shift | LT |
| Jump · with the ball: flick it up · in the air: Shoot for a jump kick | Space | A / Cross |
| Slide tackle · with the ball: rainbow flick · as keeper: dive (see below) | C | B / Circle |
| Surge (a short burst of speed) · with the ball: push it ahead and surge after it | E | X / Square |
| Defensive stance (hold) · with the ball: close control | Q | LB or L3 |
| Ball camera | V | R3 |
| Pause | Esc | Start |

**Advanced** gives every move its own button:

| Action | Keyboard / mouse | Gamepad |
|---|---|---|
| Move (camera-relative) | W A S D / arrows | Left stick |
| Camera / aim | Mouse | Right stick |
| Sprint | Left Shift | LT |
| Shoot (hold to charge, release to strike) | Left mouse | RT |
| Curl the shot (hold while charging) | Right mouse | RB |
| Pass (tap) / driven pass (hold) | Right mouse | RB |
| Lob pass | F | LB |
| Push ball ahead | E | X / Square |
| Jump / flick the ball up | Space | A / Cross |
| Slide tackle · with the ball: rainbow flick | C | B / Circle |
| Standing tackle | Middle mouse (or Shoot near a dribbler) | D-pad up |
| Defensive stance (hold) · with the ball: close control | Q | LB (L3 with the ball) |
| Dive (keeper dive / diving header) | R | Y / Triangle |
| Surge (a short burst of speed) | X | D-pad down |
| Ball camera | V | R3 |
| Pause | Esc | Start |
| Free Play: ball to feet / cross | B / N | — |

**How the ball works.** Shots go where the crosshair points: hold to add power, then steer
left or right as you release to add a little curve. For a real curler, hold right mouse while
you charge (the crosshair shows CURVE): the shot swings out and bends back onto the crosshair,
right to left unless you hold A or D to pick the side. It's a little slower than a straight
shot. A ball in the air is struck first-time on release. The game picks a volley, side volley,
header, diving header, bicycle kick or the sideways jump kick from where the ball is relative
to you: jump (or let the game hop you up) with the ball beside you at hip-to-head height and
release Shoot. With the ball at your feet, the slide key does a rainbow flick: it rolls the
ball up your back and over your head to drop a few metres ahead. Turning, even a full
about-face, swings the ball around you instead of losing it. Whoever is deepest in their own box becomes the keeper
automatically and gets the gloves and keeper dives. A draw at full time goes to golden goal.

**Shift lock (on by default).** Your player always faces where the camera looks, and the
camera sits just over the right shoulder, so you always see their back. A/D strafe, S
backpedals (a little slower), and sprinting only works roughly forward. Stops and direction
changes are quick and grippy. Turn it off in **Settings → Gameplay → Shift lock** to go back
to turning toward the direction you run.

**Goalkeeping.** In goal you shuffle sideways along the line at full speed while facing the
play, and the camera pulls in lower with a wider view. The dive key (C in Simple, R in
Advanced) does a different save depending on the stick:
- sideways: a full-stretch dive. It is low, mid or high depending on where the ball will
  cross. It covers just the distance needed (up to about 3.5 m), and the line bends slightly
  toward the shot. That is a light assist: you still have to read it and time it.
- forward: a smother, sliding out at the attacker's feet to claim a loose ball.
- no direction: a jump catch on the spot. You land on your feet, ready again.

The keeper gets up quickly after a dive, and the dive cooldown is 1 s. **Keeper Practice**
(main menu) puts you in goal against a striker who shoots round after round from 11–20 m:
corners, near post, far post, and curlers later on. Shots get harder as you go, and a panel
counts your saves and goals conceded.

**Passing.** With the ball, the teammate a pass would go to gets a **PASS ▸** name tag, so you
know who receives it before you press the button. The pass assist picks the teammate closest
to your aim within about 24 degrees and leads a running teammate.

**How movement works.** Players have momentum. They take a moment to reach full speed, and
letting go of the stick brakes them over a few steps instead of stopping dead. Small direction
changes are near instant and wider ones lean into an arc. A sharp cut at speed plants the
outside foot and costs speed. Reversing at a sprint brakes along the old line, pivots side-on
and pushes off the other way. All of this is quicker at low speed. Sprint is about 1.45 times
jog pace and costs stamina; walking and jogging recover it. **Surge** is a short, smooth burst
above sprint speed with a blue trail at the feet, a sound and a meter under the stamina bar.
It costs a chunk of stamina and has a 2.2 s cooldown. With the ball the push key knocks the
ball ahead and surges after it. Holding stance with the ball switches to **close control**:
slower, lower, quicker feet, with the ball kept tight so you can shift it left and right.
Low stamina makes sprints and surges weaker and the running heavier, but never switches
them off. Running with the ball is slower than without it.

**Camera near walls.** The camera trails slightly as you accelerate and leads sideways runs.
With your back to a wall or your own goal it backs out through the glass rather than closing
in on your player. Goal nets, the goal frame and nearby glass posts fade while they are
between the camera and the pitch.

**Tuning movement.** Every movement value (speeds, acceleration and braking curves, cut and
pivot timing, Surge strength, duration, cost and cooldown, stamina rates) is in `MOVE` in
`src/sim/config.ts`. In `npm run dev`, press **F8** (or open `/?debug=move`) for a movement
overlay with a speed graph, the live locomotion state and a slider for every value; it works
offline only and is compiled out of production builds. The server runs the same file, so
redeploy it with the game after changing a value.

### Touch & touchpad

This style is for touch-screen laptops and tablets such as the Surface Pro, with or without the
keyboard cover. Gamepads work in every style.

**Touch screen.** The on-screen controls appear when you touch the screen and hide again once
you use the mouse or keyboard:
- **Left half:** touch anywhere and drag to move. Push to the edge of the ring to sprint.
- **Right half:** drag to turn the camera and aim.
- **SHOOT:** hold to charge, release to strike. Drag the button to aim while you charge.
  Without the ball it volleys, heads or tackles.
- **PASS:** tap to pass, hold with the ball to lob. While a shot is charging it curls the shot
  (the label reads CURVE).
- **JUMP / FLICK, SLIDE / RAINBOW / DIVE, SURGE / PUSH, STANCE / CLOSE:** the labels change
  with the situation, the same way the Simple keys do.
- **Top left:** pause (II), ball camera (CAM), and in Free Play, BALL and CROSS.

Settings has sliders for touch look speed and button size.

**Keyboard & touchpad.** This layout needs no right-click and no mouse:

| Action | Key |
|---|---|
| Move (camera-relative) | W A S D |
| Camera | Arrow keys, or a two-finger swipe on the touchpad. You can also click the game and move a finger, which captures the pointer like a mouse. |
| Shoot (hold to charge) · without the ball: tackle | Space, or click |
| Pass (tap) · lob (hold) · curl the shot (while charging) | E, or right-click |
| Sprint | Left Shift |
| Surge · with the ball: push it ahead | Q |
| Jump · with the ball: flick | F |
| Slide · with the ball: rainbow · as keeper: dive | C |
| Stance (hold) · with the ball: close control | X |
| Ball camera | V |
| Pause | Esc |

By default a two-finger swipe turns the camera the way your fingers move, the same as dragging
on the touch screen. Browsers can't see the touchpad's scroll-direction setting, so if it turns
the wrong way, turn on **Reverse two-finger swipe** in Settings → Controls. Ctrl is left unbound
on purpose, because Ctrl+W closes the browser tab.

## Admin panel (fly, auto goal)

Type **ender** on the keyboard during a match to open the admin panel. Type it again, or press
×, to close it. Opening it frees the mouse so you can click the switches, and the game keeps
running.
- **Fly:** hold Jump to rise, Stance to sink (Q in Simple, X in the touchpad layout), and
  Sprint to fly faster. Let go of both to hover.
- **Auto goal:** every shot, volley or header flies hard into the far side of the opponent's
  net from wherever you are, even aimed the wrong way. It passes through players and the
  keeper.

**Offline** (Free Play, Bot Match, Keeper Practice, Bot Ladder) it works for anyone.
**Online** the server decides, so it works only for ranked accounts listed in the server's
`ADMIN_USERS` setting. Sign in to that account (Ranked on the main menu) before joining any
room. Everyone in the room gets a notice when an admin turns a cheat on or off. Anyone can find
the word in the game's code, so the server check is the only real protection: keep
`ADMIN_USERS` to accounts you trust. Cheats in a ranked match still count toward the ratings.

## Bot Ladder

**Bot Ladder** on the main menu is a ranked climb against bots that works offline. It uses the
same tiers as online Ranked, from Bronze III to Legend, but keeps its own rank.

- Each division is 100 RP. A win is worth +30, plus 5 for each goal of margin past the first
  (up to +10), plus 5 from the third win in a row onward. A draw is +5. A loss costs 12 RP in
  Bronze, rising to 25 in Champion and Legend.
- A loss empties your current division first. Only a loss at 0 RP drops you a division.
  Legend has no ceiling.
- The bots get smarter with every division. Reactions, aim, keeper reflexes, shooting range
  and tackling scale smoothly from below Rookie at Bronze III to above Elite at Legend.
- Matches are 1v1, 2v2 or 3v3 (your teammates are bots too) and last 3 minutes. A draw goes
  to golden goal for up to 2 minutes, then stays a draw.
- Leaving early counts as a loss plus 5 RP. The pause menu shows the cost and needs a second
  tap to confirm. A match left unfinished by closing or reloading the tab counts as a forfeit
  the next time the game opens.
- Progress is saved in this browser only (localStorage), so clearing site data or switching
  browsers starts over. The ladder screen has a **Reset ladder** button.

## Architecture

```
src/
  sim/            Deterministic game simulation: plain data, no DOM, no three.js
    world.ts        createWorld / stepWorld: fixed 60 Hz step, events out
    ball.ts         gravity, drag, Magnus curve, spin, bounces, rolling, nets, goal detection
    player.ts       locomotion: momentum, braking, arcs, cuts, pivots, Surge, stamina, jumps
    possession.ts   first touch and spring-based dribbling
    kick.ts strike.ts  aimed shots, passes with teammate assist, volleys, headers, bicycles
    actions.ts      tackles, slides, stance and close control, Surge, dives, flicks, push ball
    goalkeeper.ts   automatic keeper role, catches, parries, dives, throws and punts
    match.ts        kickoff countdown, clock, goals, golden goal, free play resets
    ai/             bots: perception, roles (carrier, presser, support, cover, keeper),
                    three difficulty levels; bots produce the same PlayerInput a human does
  client/
    app.ts          game loop: fixed-step accumulator, interpolation, events to audio/FX/HUD
    game/session.ts sim session, roster, snapshots, Free Play tools
    render/         renderer and quality presets, stadium, crowd, ball, players, camera,
                    particles, painted kit and face textures
    anim/           sculpted athlete (loft geometry), rig, IK gait, action clips, blending
    input/          keyboard, mouse (pointer lock), gamepad, rebindable keys
    ui/             HUD and menus (HTML/CSS), settings
    audio/          Web Audio: recorded samples with synthesized fallbacks, reactive crowd
public/sfx/       the recorded sound clips and their credits
tests/            Vitest unit/integration tests; tests/e2e/ drives the real UI in Chromium
scripts/          headless match runner; scripts/sfx/ finds and rebuilds the sound clips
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
  locomotion, so the animation always follows the simulated movement. A gait blend space
  over real speed sets cadence, stride, knee lift, arm pump, lean and pelvis height; the gait
  phase advances with distance travelled and two-bone IK places the feet, so they don't
  slide. Lean comes from the measured acceleration (forward when driving, back when braking,
  into turns), a sharp cut pins the planted foot in world space while the body turns over it,
  and reversals, stops, Surge, close control, tiredness, landings and bumps each shape the
  pose. Action clips are timed to the sim's contact moments. The joints match a standard humanoid set, so
  a skinned glTF character could replace the rig later. How the athletes look is described
  under [Art and audio](#art-and-audio).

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

### Online play (netcode)

- **Authoritative server.** `server/` is a [Colyseus](https://colyseus.io) 0.18 room that runs
  the same `src/sim` at 60 Hz with the same AI for bots. Colyseus provides matchmaking,
  private rooms, reconnection and the WebSocket transport. Game state goes over custom binary
  messages (`src/net`), not Colyseus Schema.
- **Snapshots.** 30 per second, about 1.5 KB each for 3v3. The field layout is derived from the
  sim's own state, so new sim fields replicate automatically. A layout hash stops a stale
  cached client from joining a newer server.
- **Whole-world prediction.** The browser simulates everything ahead of the server, using its
  own inputs and the others' last known inputs. The ball reacts to your touch at once, with no
  round-trip delay. Each snapshot resets to the server's state and replays your inputs the
  server hasn't applied yet. Corrections blend out over about 0.1 s.
- **Clock sync.** The client nudges its tick rate ±5% to keep about two of its inputs waiting
  on the server. That absorbs jitter without adding lasting lag.
- **Events.** Goals, saves, whistles and the countdown come only from the server, so a
  mispredicted goal never shows a banner. Kicks, bounces and slides come from prediction and
  are de-duplicated across replays.
- **Seats.** Bots hold every seat no person has. A bot covers for a dropped player during the
  30 s reconnect window and takes the seat for good if they leave.

### Art and audio

**Athletes.** Each body part is a loft: a surface swept through a handful of elliptical
cross-sections (`src/client/anim/loft.ts`, `bodyParts.ts`). That gives a shaped torso,
limbs with muscle profiles that overlap at the joints, a head with a jaw, boots with soles,
and seven hair styles (crop, buzz, curly, bun, spiky, mohawk, ponytail; some players are
bald). Kits and faces are painted on canvases at load time (`render/kitTextures.ts`): team
pattern (pinstripes, sash, keeper zigzag), crest, fictional sponsor, name and number on the
back, and shading baked in where cloth folds; faces get eyes, brows, a mouth and sometimes
stubble or a beard. A player's look comes from their id, so it is the same every match and
on every client online. Parts that share a joint and a material are pre-merged, so an
athlete costs about the same as the old blocky one: around 35 draw calls and 5,800
triangles.

**Arena.** A prefiltered environment map of a floodlit night arena lights every material
(sheen on boots and ball, softer skin). Glow halos line the canopy lights so they shine
even without bloom. The crowd is instanced low-poly people with skin tones and hair, about
90 triangles each, who raise their arms and bounce as the play heats up. A CSS vignette
frames the view at no GPU cost.

**Sounds.** Kicks, dribble touches, ground and wall bounces and the crowd bed are real
recordings. They were found through Openverse, come from Freesound and are all CC0 (credits
in [`public/sfx/CREDITS.md`](public/sfx/CREDITS.md)). Whistles, the post's metallic ring,
net, countdown, goal roars and menu clicks are synthesized, and so is every sampled sound
until its file loads (or if it fails to). Variants are picked at random with slight pitch
changes, and the crowd recording is turned into a seamless loop at runtime. The clips add
204 KB and load after the first click.

- `python3 scripts/sfx/openverse_search.py "referee whistle"` searches Openverse for CC0 /
  CC BY sounds. Anonymous use is rate limited per IP; set `OPENVERSE_TOKEN` (a free
  Openverse API app token) for more. Never commit the token or put it in frontend code.
- `python3 scripts/sfx/make_sfx.py` rebuilds `public/sfx/` from the sources listed in
  `scripts/sfx/sources.json` (needs ffmpeg and numpy). The output matches the committed
  files byte for byte.
- To add a sound: put its Openverse/Freesound record and cut points in `sources.json`,
  rebuild, list the file in `SAMPLE_FILES` (`src/client/audio/samples.ts`), play it from
  `audio.ts`, and credit it in `CREDITS.md`. Use CC0 or CC BY only; CC BY needs the
  attribution in `CREDITS.md`.

## Testing

- `npm test` runs 118 tests. 63 are simulation tests covering ball physics (bounce decay, rolling
  distance, walls, posts, crossbar, curve, a fuzz test that the ball never leaves the arena),
  movement (acceleration curves, braking steps, cut classes, arcs, the sprint reversal pivot,
  no diagonal bonus, Surge, low stamina weakening but never disabling), possession
  (including about-faces and sprint reversals), shots,
  passes, curve and curled shots, push ball, rainbow flick, jump kick, tackles, slides,
  volleys, keeper catches and role changes, keeper dives (a timed side dive saves a corner shot
  that otherwise goes in, dive speed scales with distance, the set jump lands on its feet, the
  smother claims a loose ball, the sideways shuffle), shift lock (backpedal and strafe facing,
  stopping distance, quick reversals, keeping the ball while strafing), match flow and golden goal (and its optional time limit), determinism, and
  complete bot-vs-bot matches (1v1, 2v2, 5v5, and 3v3 at all three difficulties)
  checked for stuck balls, escapes, NaNs and bots that never shoot or pass, plus the admin
  cheats (auto goal scores from anywhere through a keeper and a defender; fly rises, hovers
  and lands). The rest cover:
  - the Simple control mapping;
  - the Bot Ladder: RP maths, the demotion rule, forfeits, a broken or tampered save, bot
    skill scaling smoothly from below Rookie to above Elite, and full ladder matches at
    both ends;
  - touch controls: the joystick dead zone and direction, context labels, buttons that never
    overlap, the touchpad key layout (no duplicates, no Ctrl), auto-detection, and separate
    bindings per style;
  - Keeper Practice (an idle keeper concedes most shots; a keeper who dives saves clearly more);
  - the network codec (exact round trips, hostile input repair);
  - prediction (within 1 cm of the server when other inputs are known);
  - a real server with SDK clients (quick match, private codes, outdated clients refused,
    inputs moving a player, a leaver replaced by a bot, drop and reconnect);
  - ranked play: rank tiers and rating maths, password hashing, the accounts API (sign-up,
    duplicate names, wrong passwords, sign-out), ranked rooms refusing signed-out players
    and double queueing, a full 1v1 recorded on the server, and a leaver's penalty. Set
    `TEST_DATABASE_URL` to run these against a real Postgres instead of memory;
  - the admin panel online: only `ADMIN_USERS` accounts can turn cheats on, the room is told,
    and a bad token still joins without admin rights;
  - the sample loader (silence trimming, the seamless crowd loop) and that every sound file
    the game asks for exists, with credits.
- `npm run test:e2e` boots the game in headless Chromium and plays through it:
  1. Main menu with the live attract match, and the controls guide.
  2. The recorded sounds load and decode, and a Free Play goal scored through the normal
     input path plays a recorded kick.
  3. Pause and resume.
  4. A 1v1 bot match from kickoff to the results screen, then a rematch.
  5. Switching graphics quality, which rebuilds the arena.
  6. Rebinding a key, and resetting the bindings.
  7. A Bot Ladder win that earns RP, then a two-tap forfeit that costs RP, both saved.
  8. A browser with a touch screen: the on-screen controls appear, the joystick moves the
     player, the on-screen pause works, and Revert to legacy controls is saved.

  The test fails on any uncaught page error. It starts its own Vite server, or set `E2E_URL`
  to test a running build.
- `npm run test:e2e:online` starts the multiplayer server and two separate browser profiles:
  1. Pointed at an address with no server, Play Online says so in plain words (what a
     Netlify-only deploy shows).
  2. The host creates a private room.
  3. A friend joins from the invite link and switches team.
  4. The host starts the match.
  5. Movement made in one browser shows up in the other.
  6. Pausing doesn't stop an online match.
  7. When the friend leaves, a bot takes the seat.

  Playwright isn't a dependency; install it with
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

`npm run build` writes the complete site to `dist/`: `index.html`, an `assets/` folder, the
`sfx/` sound clips and a `_headers` file. It needs no server, keys or environment variables.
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

**Netlify only hosts static files.** A Netlify deploy gives you the full offline game. Online
play also needs the multiplayer server running somewhere Netlify can't host it; see below.
Until then, **Play Online** on the Netlify site says that no multiplayer server is answering.

### Put it on a Google Site (or any page builder)

Google Sites can't host the game's files, so host them first and then show the game on your
site.

1. Publish the game on Netlify (above) and copy its address, e.g. `https://your-name.netlify.app`.
2. Open [sites.google.com](https://sites.google.com) and create a site (or open yours).
3. Do one or both of these:
   - **Embed it in the page:** in the right panel choose **Insert > Embed**. On the **By URL**
     tab, paste the address, choose **Whole page**, then **Insert**. Drag the box's corners to
     make it big, at least 900 x 520.
   - **Add a play button:** choose **Insert > Button**, name it "Play UNMATCH" and paste the
     same address as the link. It opens the game in its own tab, which plays best.
4. Click **Publish** (top right) and pick the site's web address.

Inside an embed the browser may not let the game lock the mouse. The game then switches to
free-mouse mode on its own: the camera turns as you move the mouse, and clicking outside the
game pauses it. When the game is embedded, its main menu also shows **Open in a new tab**,
which gives the full-window version. Other page builders that take an embed URL or an
`<iframe>` work the same way, for example:

```html
<iframe src="https://your-name.netlify.app/" style="width:100%;height:600px;border:0"
  allow="fullscreen; autoplay; gamepad"></iframe>
```

Offline modes (bots, Free Play) need only the Netlify site. Online play also needs the
multiplayer server (below). School and office networks sometimes block `netlify.app` or
`onrender.com`. If one is blocked, the game or online play won't load on that network.

## Multiplayer

The server is a small Node process (`server/`). Browsers find it at a public address. No
keys or secrets are in the frontend. The only secret is the optional ranked database address,
and it lives in the server host's settings (see **Ranked** below).

**Deploying the game to Netlify does not deploy or update the server.** They are separate:
after changing server code, redeploy the server too (on Render: **Manual Deploy → Deploy
latest commit**; on Railway: push to the branch it watches or **Redeploy**). When the network
protocol changes (`PROTOCOL_VERSION` in `src/net/protocol.ts`, now **4** for shift lock), the
server refuses clients with a different version, so redeploy **both** the site and the server
or online play reports that the game is out of date.

### Option 1: one container for everything (simplest)

The included `Dockerfile` builds the game and runs the server, which also serves the game.
Then one URL does everything: open it, click **Play Online**, done.

```bash
docker build -t unmatch .
```
```bash
docker run --rm -p 2567:2567 unmatch
```

Any container host works: Render, Fly.io, Railway, or a VPS. They put it behind HTTPS for
you. Without Docker the steps are the same:

```bash
npm ci && npm run build && npm run build:server && npm start
```

### Option 2: game on Netlify, server elsewhere

Host the server as in Option 1, then point the Netlify game at it in one of three ways:

- **At build time:** set `VITE_MULTIPLAYER_URL=wss://your-server.example.com` in Netlify's
  environment variables, or in a local `.env` before `npm run build` (see `.env.example`).
- **Per player:** **Play Online → Server…** saves an address in that browser.
- **Per link:** `https://your-site.netlify.app/?server=wss://your-server.example.com`.

The drag-and-drop zip has no server address baked in. Use the second or third way, or rebuild
with the variable set.

### Ranked (accounts, ratings, leaderboard)

**Ranked** on the main menu is online play against real people only:

- Sign in with a username and password. There is no email, and nothing else is collected.
- Queue for 1v1, 2v2 or 3v3. A ranked match kicks off only when every seat holds a signed-in
  person. Bots never fill seats. Teams are balanced by rating.
- Matches are always 3 minutes. A tie goes to golden goal for up to 2 minutes, then it's a
  draw.
- Winning raises your rating and losing lowers it (Elo: beating stronger players is worth
  more). Your first 5 matches are placements and move your rating faster.
- Leaving before the final whistle counts as a loss of at least 20.
- Tiers: Bronze, Silver, Gold, Platinum, Diamond, Champion (three divisions each), then
  Legend. The leaderboard lists the top 50 players who have finished placements.

The server keeps results; the browser can't change them. Passwords are hashed with scrypt.
The browser keeps only a random sign-in token, and the server stores only a hash of it.

**Without a database, ranks are wiped whenever the server restarts.** That's fine for trying
it out. Free Render servers restart often, so for real use add a free Postgres database:

1. Create a free Postgres database at a hosted provider. [Neon](https://neon.tech) works with
   the default settings. Copy its **connection string**
   (`postgresql://user:password@host/dbname?sslmode=require`).
2. In Render, open your Unmatch server → **Environment** → **Add Environment Variable**:
   `DATABASE_URL` = that connection string. **Never** put it in the game's files, `.env`
   for Vite, or Netlify settings. Anything there is visible to every player.
3. Save. Render redeploys the server. The game's tables are created on first start.
4. Check `https://your-server.onrender.com/health`. It should say `"ranked":"database"`.
   `"memory"` means `DATABASE_URL` isn't set.

**On Railway:** in the project that runs the server, click **+ New → Database → PostgreSQL**.
Then open the game service → **Variables** and add `DATABASE_URL` with the value
`${{Postgres.DATABASE_URL}}`, which links Railway's database without copying the password
anywhere. Railway redeploys the service. Check `/health` as in step 4.

If the server log shows `The server does not support SSL connections`, add
`DATABASE_SSL=off`. That's fine only for a database reached over the host's private
network, like Railway's internal address.

If the server log shows a certificate error such as `self-signed certificate in certificate
chain` (some providers' connection poolers, e.g. Supabase's, use their own certificate
authority), add `DATABASE_SSL=no-verify`. The connection stays encrypted but the certificate
isn't checked. `DATABASE_SSL=off` is only for a database on the same private network or
machine.

**Ranked limits:**

- A forgotten password can't be reset, because there is no email. The sign-up screen says to
  use a password made just for this game. To reset one, an admin edits the database.
- Usernames are not checked for rude words.
- Matchmaking doesn't group players by rating: whoever queues for the same size plays
  together, and the teams are balanced. With few players that's the only way to get games.
- Ranked needs enough people online at once to fill a room (2 for 1v1, 6 for 3v3).
- If someone leaves mid-match, a bot takes their seat so the match can finish. The leaver's
  loss is recorded at once. Everyone else is rated on the final score.

### Server settings and safety

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `2567` / `0.0.0.0` | Where to listen |
| `STATIC_DIR` | `dist` | Built client to serve (`off` to disable) |
| `ALLOWED_ORIGINS` | any | Comma-separated sites allowed to use the server, e.g. `https://your-site.netlify.app`. Other sites' pages get CORS refusals and their sockets get HTTP 403 |
| `MAX_ROOMS` | `50` | Cap on simultaneous rooms (each match costs a little CPU) |
| `DATABASE_URL` | none | **Secret.** Postgres connection string for ranked accounts. Set it in the server host's environment settings only. Unset means ranks are kept in memory and reset on restart |
| `DATABASE_SSL` | `verify` | `no-verify` for providers with their own certificate authority, `off` for a local database. Overrides `sslmode` in the URL |
| `ADMIN_USERS` | none | Comma-separated ranked account names allowed to use the admin panel (fly, auto goal) online, e.g. `YourName`. Unset means nobody can cheat online |
| `TRUST_PROXY` | `1` | Proxy hops in front of the server (Render, Fly: 1). Used so the sign-in rate limits see real visitor addresses. Use `0` when nothing sits in front |

The server never trusts the client:

- Inputs are size-checked and range-checked.
- Names are sanitized and limited to 16 characters.
- Room settings are validated.
- Only the host can start a match or change its settings.
- Floods are dropped.
- An error in one match ends that match, not the process.

**Known limits:**

- It is a single process, and rooms live in memory. A restart ends running matches, and
  clients reconnect to an empty server.
- Sign-up (30 per hour per address) and sign-in (30 per 10 minutes per address, 10 per
  username) are rate-limited. Joining rooms isn't, and room codes (5 characters, about 33 million
  combinations) are the only protection for private rooms. That's fine for casual play, not
  for anything competitive.
- Over plain WebSockets a lost packet stalls the stream briefly (TCP), which can show as a
  small hitch on bad Wi-Fi.
- `npm audit` reports advisories in `@colyseus/auth`'s dependencies. Colyseus installs that
  package as an optional peer, but this server never loads it.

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
shadows and bloom and thins the crowd. A 3v3 frame on High is about 350 draw calls and
330k triangles, most of them the instanced crowd in a single draw call. Measured in
headless Chromium; real-GPU frame rates on phones and low-end laptops are not measured yet. Browsers without WebGL 2 get a clear message instead
of a blank page.
