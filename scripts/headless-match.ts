// Headless AI-vs-AI match runner: `npm run sim:match -- [teamSize] [difficulty] [minutes] [seed]`
// Prints score, shots, possession and stuck-ball diagnostics. Used to tune and sanity-check AI.
import { AIController } from '../src/sim/ai/controller';
import { DT } from '../src/sim/config';
import type { Difficulty, PlayerInput, RosterEntry } from '../src/sim/types';
import { createWorld, DEFAULT_CONFIG, stepWorld } from '../src/sim/world';

export interface MatchReport {
  score: [number, number];
  shots: number;
  onTarget: number;
  saves: number;
  passes: number;
  passesCompleted: number;
  tackles: number;
  goals: number;
  longestStill: number;
  maxOutside: number;
  nan: boolean;
  possession: [number, number];
  kicks: Record<string, number>;
  whiffs: number;
  volleys: number;
}

export function runHeadless(teamSize: number, difficulty: Difficulty, minutes: number, seed: number): MatchReport {
  const roster: RosterEntry[] = [];
  for (const team of [0, 1] as const)
    for (let i = 0; i < teamSize; i++) roster.push({ team, name: `${team ? 'A' : 'H'}${i}`, number: i + 1, isBot: true });
  const w = createWorld({ ...DEFAULT_CONFIG, teamSize, duration: minutes * 60, difficulty, seed, goldenGoal: false }, roster);
  const ai = new AIController(difficulty, seed * 7 + 1);
  const inputs: PlayerInput[] = [];
  let stillT = 0;
  let longestStill = 0;
  let lastX = w.ball.pos.x;
  let lastZ = w.ball.pos.z;
  let maxOutside = 0;
  let nan = false;
  const kicks: Record<string, number> = {};
  let whiffs = 0;
  let volleys = 0;
  const maxTicks = Math.ceil((minutes * 60 + 120) / DT);
  for (let t = 0; t < maxTicks && w.match.phase !== 'ended'; t++) {
    ai.update(w, inputs);
    stepWorld(w, inputs);
    for (const e of w.events) {
      if (e.type === 'kick') {
        kicks[e.kind] = (kicks[e.kind] ?? 0) + 1;
        if (e.kind === 'volley' || e.kind === 'header' || e.kind === 'bicycle') volleys++;
      }
      if (e.type === 'whiff') whiffs++;
    }
    const b = w.ball.pos;
    if (!Number.isFinite(b.x + b.y + b.z)) nan = true;
    for (const p of w.players) {
      if (!Number.isFinite(p.pos.x + p.pos.z)) nan = true;
      maxOutside = Math.max(maxOutside, Math.abs(p.pos.x) - w.arena.halfW, Math.abs(p.pos.z) - w.arena.halfL - 0.6);
    }
    if (w.match.phase === 'playing') {
      const moved = Math.hypot(b.x - lastX, b.z - lastZ);
      if (moved < 0.02 && w.ball.owner < 0) stillT += DT;
      else stillT = 0;
      longestStill = Math.max(longestStill, stillT);
    }
    lastX = b.x;
    lastZ = b.z;
  }
  const sum = (k: keyof (typeof w.players)[0]['stats']) => w.players.reduce((s, p) => s + p.stats[k], 0);
  return {
    score: [...w.match.score] as [number, number],
    shots: sum('shots'),
    onTarget: sum('shotsOnTarget'),
    saves: sum('saves'),
    passes: sum('passes'),
    passesCompleted: sum('passesCompleted'),
    tackles: sum('tackles'),
    goals: sum('goals'),
    longestStill,
    maxOutside,
    nan,
    possession: [...w.match.possession] as [number, number],
    kicks,
    whiffs,
    volleys,
  };
}

const isMain = process.argv[1]?.endsWith('headless-match.ts');
if (isMain) {
  const [n = '3', d = 'pro', min = '5', seed = '1'] = process.argv.slice(2);
  const t0 = performance.now();
  const r = runHeadless(Number(n), d as Difficulty, Number(min), Number(seed));
  const ms = performance.now() - t0;
  console.log(JSON.stringify(r, null, 1));
  console.log(`simulated ${min} min in ${(ms / 1000).toFixed(2)} s`);
}
