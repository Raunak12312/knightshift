/**
 * Difficulty levels. The same engine plays at every level; what changes is how deep it looks
 * and how willing it is to pick a move other than its best one.
 *
 * - Beginner: looks one move ahead (plus the captures that follow), prefers good moves but picks
 *   among them at random and sometimes plays an outright careless move.
 * - Intermediate: looks about three half-moves ahead and picks among near-equal best moves.
 * - Advanced: full iterative-deepening search with a time budget; varies only its first moves.
 */
import type { Position } from "../chess/position";
import { Searcher, type RootScore } from "./search";

export type Level = "beginner" | "intermediate" | "advanced";
export const LEVELS: Level[] = ["beginner", "intermediate", "advanced"];

export interface LevelInfo {
  label: string;
  blurb: string;
}
export const LEVEL_INFO: Record<Level, LevelInfo> = {
  beginner: { label: "Beginner", blurb: "Looks one move ahead and makes human-like mistakes" },
  intermediate: { label: "Intermediate", blurb: "Thinks a few moves ahead, plays solid chess" },
  advanced: { label: "Advanced", blurb: "Deep search with a time limit; punishes mistakes" },
};

export interface EngineMove {
  move: number;
  score: number; // from the side to move's point of view
  depth: number;
  nodes: number;
  ms: number;
}

export type Rng = () => number;

/** Seeded random numbers (tests and reproducible matches). */
export function seededRng(seed: number): Rng {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** Pick a move with probability ~ exp((score - best) / temperature), only within `window` of the best. */
function softPick(scores: RootScore[], temperature: number, window: number, rng: Rng): RootScore {
  const best = scores[0].score;
  const pool = scores.filter((s) => s.score >= best - window);
  const weights = pool.map((s) => Math.exp((s.score - best) / temperature));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}

export function chooseMove(
  pos: Position,
  level: Level,
  searcher: Searcher,
  rng: Rng = Math.random,
  timeMs = 2500,
): EngineMove {
  const started = performance.now();
  const done = (choice: RootScore, depth: number): EngineMove => ({
    move: choice.move,
    score: choice.score,
    depth,
    nodes: searcher.nodes,
    ms: Math.round(performance.now() - started),
  });
  const plyPlayed = pos.keysA.length - 1 + (pos.fullmove - 1) * 2; // rough game phase

  if (level === "beginner") {
    const scores = searcher.scoreRootMoves(pos, 1, 600);
    if (rng() < 0.12 && scores.length > 1) {
      // careless move, but never one that loses the queen outright… just a random legal move
      return done(scores[Math.floor(rng() * scores.length)], 1);
    }
    return done(softPick(scores, 90, 400, rng), 1);
  }

  if (level === "intermediate") {
    const scores = searcher.scoreRootMoves(pos, 3, Math.min(timeMs, 1500));
    return done(softPick(scores, 12, 40, rng), 3);
  }

  // advanced
  if (plyPlayed < 6) {
    const scores = searcher.scoreRootMoves(pos, 3, 800);
    return done(softPick(scores, 6, 20, rng), 3);
  }
  const result = searcher.search(pos, { maxDepth: 64, timeMs });
  return { move: result.move, score: result.score, depth: result.depth, nodes: result.nodes, ms: result.ms };
}

/** Best move for the player (the "Hint" button). */
export function hintMove(pos: Position, searcher: Searcher, timeMs = 1200): EngineMove {
  const r = searcher.search(pos, { maxDepth: 64, timeMs });
  return { move: r.move, score: r.score, depth: r.depth, nodes: r.nodes, ms: r.ms };
}
