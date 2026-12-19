/** Messages between the page and the engine worker, and the worker's request handler. */
import { Game } from "../chess/game";
import { moveToUci } from "../chess/position";
import { chooseMove, hintMove, type Level } from "./levels";
import type { Searcher } from "./search";

export interface EngineRequest {
  id: number;
  kind: "move" | "hint";
  startFen: string;
  moves: string[]; // UCI history, so the engine knows earlier positions (repetitions)
  level: Level;
  timeMs?: number;
}

export interface EngineReply {
  id: number;
  uci: string;
  score: number; // side to move's point of view
  depth: number;
  nodes: number;
  ms: number;
  error?: string;
}

export function handleRequest(req: EngineRequest, searcher: Searcher): EngineReply {
  try {
    const game = Game.fromUci(req.startFen, req.moves);
    if (game.legal().length === 0) throw new Error("no legal moves in this position");
    const r = req.kind === "hint" ? hintMove(game.pos, searcher, req.timeMs ?? 1200) : chooseMove(game.pos, req.level, searcher, Math.random, req.timeMs ?? 2500);
    return { id: req.id, uci: moveToUci(r.move), score: r.score, depth: r.depth, nodes: r.nodes, ms: r.ms };
  } catch (err) {
    return { id: req.id, uci: "", score: 0, depth: 0, nodes: 0, ms: 0, error: err instanceof Error ? err.message : String(err) };
  }
}
