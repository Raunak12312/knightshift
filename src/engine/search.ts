/**
 * Game-tree search: negamax with alpha-beta pruning, iterative deepening, a transposition table,
 * quiescence search (keep resolving captures so the engine doesn't stop in the middle of a trade),
 * null-move pruning, late-move reductions, killer/history move ordering and a time limit.
 */
import {
  F_CAPTURE,
  moveFlags,
  moveFrom,
  movePromo,
  moveTo,
  type Position,
} from "../chess/position";
import { evaluate, PIECE_VALUE } from "./evaluate";

export const INF = 1_000_000;
export const MATE = 100_000;
const MATE_BOUND = MATE - 1000;

const EXACT = 1;
const LOWER = 2; // score >= stored (fail-high)
const UPPER = 3; // score <= stored (fail-low)

export interface SearchOptions {
  maxDepth: number;
  timeMs: number;
}

export interface SearchResult {
  move: number;
  score: number; // centipawns from the side to move; mates are near ±MATE
  depth: number;
  nodes: number;
  pv: number[];
  ms: number;
}

export interface RootScore {
  move: number;
  score: number;
}

export class Searcher {
  private readonly size: number;
  private readonly ttKeyA: Int32Array;
  private readonly ttKeyB: Int32Array;
  private readonly ttMove: Int32Array;
  private readonly ttScore: Int32Array;
  private readonly ttDepth: Int8Array;
  private readonly ttFlag: Uint8Array;
  private readonly killers = new Int32Array(128 * 2);
  private readonly history = new Int32Array(16 * 128);
  private pos!: Position;
  private deadline = 0;
  private stopped = false;
  nodes = 0;

  constructor(ttBits = 20) {
    this.size = 1 << ttBits;
    this.ttKeyA = new Int32Array(this.size);
    this.ttKeyB = new Int32Array(this.size);
    this.ttMove = new Int32Array(this.size);
    this.ttScore = new Int32Array(this.size);
    this.ttDepth = new Int8Array(this.size);
    this.ttFlag = new Uint8Array(this.size);
  }

  clear(): void {
    this.ttFlag.fill(0);
    this.history.fill(0);
    this.killers.fill(0);
  }

  /** Iterative deepening search for the best move. */
  search(pos: Position, opts: SearchOptions): SearchResult {
    const started = performance.now();
    this.begin(pos, opts.timeMs);
    this.history.fill(0);
    this.killers.fill(0);
    const legal = pos.legalMoves();
    if (legal.length === 0) return { move: 0, score: pos.inCheck() ? -MATE : 0, depth: 0, nodes: 0, pv: [], ms: 0 };
    let best: SearchResult = { move: legal[0], score: 0, depth: 0, nodes: 0, pv: [legal[0]], ms: 0 };
    for (let depth = 1; depth <= opts.maxDepth; depth++) {
      const score = this.negamax(depth, -INF, INF, 0, true);
      if (this.stopped && depth > 1) break;
      const move = this.probeMove();
      if (move && legal.includes(move)) {
        best = { move, score, depth, nodes: this.nodes, pv: this.principalVariation(depth), ms: 0 };
      }
      if (Math.abs(score) > MATE_BOUND && MATE - Math.abs(score) <= depth) break; // forced mate found
      if (performance.now() - started > opts.timeMs * 0.55) break; // the next depth would not finish
      if (legal.length === 1) break;
    }
    best.nodes = this.nodes;
    best.ms = Math.round(performance.now() - started);
    return best;
  }

  /**
   * Score every legal root move with a full-window search of `depth` (used by the levels that
   * pick among good moves instead of always the best one).
   */
  scoreRootMoves(pos: Position, depth: number, timeMs: number): RootScore[] {
    this.begin(pos, timeMs);
    const out: RootScore[] = [];
    for (const m of pos.legalMoves()) {
      pos.make(m);
      const score = -this.negamax(depth - 1, -INF, INF, 1, true);
      pos.unmake();
      if (this.stopped && out.length) break;
      out.push({ move: m, score });
    }
    return out.sort((a, b) => b.score - a.score);
  }

  private begin(pos: Position, timeMs: number): void {
    this.pos = pos;
    this.nodes = 0;
    this.stopped = false;
    this.deadline = performance.now() + timeMs;
  }

  // ---------------------------------------------------------------- core search

  private negamax(depth: number, alpha: number, beta: number, ply: number, allowNull: boolean): number {
    const pos = this.pos;
    if ((++this.nodes & 2047) === 0 && performance.now() > this.deadline) this.stopped = true;
    if (this.stopped) return 0;

    if (ply > 0) {
      if (pos.halfmove >= 100 || pos.repetitions() > 0) return 0; // draw
      // mate distance pruning
      alpha = Math.max(alpha, -MATE + ply);
      beta = Math.min(beta, MATE - ply - 1);
      if (alpha >= beta) return alpha;
    }

    const inCheck = pos.inCheck();
    if (inCheck) depth++; // check extension
    if (depth <= 0) return this.quiesce(alpha, beta, ply);

    // transposition table
    const slot = pos.hashA & (this.size - 1);
    let ttMove = 0;
    if (this.ttFlag[slot] && this.ttKeyA[slot] === pos.hashA && this.ttKeyB[slot] === pos.hashB) {
      ttMove = this.ttMove[slot];
      if (ply > 0 && this.ttDepth[slot] >= depth) {
        const s = fromTT(this.ttScore[slot], ply);
        const flag = this.ttFlag[slot];
        if (flag === EXACT) return s;
        if (flag === LOWER && s >= beta) return s;
        if (flag === UPPER && s <= alpha) return s;
      }
    }

    // null move pruning: if passing still beats beta, this position is too good to search fully
    if (allowNull && !inCheck && ply > 0 && depth >= 3 && pos.hasNonPawnMaterial(pos.side) && evaluate(pos) >= beta) {
      pos.makeNull();
      const s = -this.negamax(depth - 3, -beta, -beta + 1, ply + 1, false);
      pos.unmakeNull();
      if (this.stopped) return 0;
      if (s >= beta && Math.abs(s) < MATE_BOUND) return beta;
    }

    const moves = pos.generate();
    const scores = this.orderMoves(moves, ttMove, ply);
    const alphaOrig = alpha;
    let best = -INF;
    let bestMove = 0;
    let legal = 0;

    for (let i = 0; i < moves.length; i++) {
      pickNext(moves, scores, i);
      const m = moves[i];
      pos.make(m);
      if (pos.leftKingInCheck()) {
        pos.unmake();
        continue;
      }
      legal++;
      const quiet = !(moveFlags(m) & F_CAPTURE) && !movePromo(m);
      let score: number;
      if (legal === 1) {
        score = -this.negamax(depth - 1, -beta, -alpha, ply + 1, true);
      } else {
        // late move reduction for quiet moves searched late in a node
        let reduction = 0;
        if (depth >= 3 && legal > 4 && quiet && !inCheck && !pos.inCheck()) reduction = legal > 10 ? 2 : 1;
        score = -this.negamax(depth - 1 - reduction, -alpha - 1, -alpha, ply + 1, true);
        if (score > alpha && reduction) score = -this.negamax(depth - 1, -alpha - 1, -alpha, ply + 1, true);
        if (score > alpha && score < beta) score = -this.negamax(depth - 1, -beta, -alpha, ply + 1, true);
      }
      pos.unmake();
      if (this.stopped) return 0;

      if (score > best) {
        best = score;
        bestMove = m;
        if (score > alpha) {
          alpha = score;
          if (alpha >= beta) {
            if (quiet) {
              if (this.killers[ply * 2] !== m) {
                this.killers[ply * 2 + 1] = this.killers[ply * 2];
                this.killers[ply * 2] = m;
              }
              this.history[pos.board[moveFrom(m)] * 128 + moveTo(m)] += depth * depth;
            }
            break;
          }
        }
      }
    }

    if (legal === 0) return inCheck ? -MATE + ply : 0; // checkmate or stalemate

    const flag = best <= alphaOrig ? UPPER : best >= beta ? LOWER : EXACT;
    this.store(slot, depth, toTT(best, ply), flag, bestMove);
    return best;
  }

  private quiesce(alpha: number, beta: number, ply: number): number {
    const pos = this.pos;
    if ((++this.nodes & 2047) === 0 && performance.now() > this.deadline) this.stopped = true;
    if (this.stopped) return 0;
    const standPat = evaluate(pos);
    if (standPat >= beta) return standPat;
    if (standPat > alpha) alpha = standPat;
    if (ply > 60) return standPat;

    const moves = pos.generate([], true);
    const scores = moves.map((m) => mvvLva(pos, m));
    for (let i = 0; i < moves.length; i++) {
      pickNext(moves, scores, i);
      const m = moves[i];
      // delta pruning: even winning this piece can't lift us to alpha
      if (!movePromo(m) && standPat + PIECE_VALUE[pos.board[moveTo(m)] & 7] + 200 < alpha) continue;
      pos.make(m);
      if (pos.leftKingInCheck()) {
        pos.unmake();
        continue;
      }
      const score = -this.quiesce(-beta, -alpha, ply + 1);
      pos.unmake();
      if (this.stopped) return 0;
      if (score >= beta) return score;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  // ---------------------------------------------------------------- helpers

  private orderMoves(moves: number[], ttMove: number, ply: number): number[] {
    const pos = this.pos;
    const k1 = this.killers[ply * 2];
    const k2 = this.killers[ply * 2 + 1];
    return moves.map((m) => {
      if (m === ttMove) return 10_000_000;
      if (moveFlags(m) & F_CAPTURE || movePromo(m)) return 1_000_000 + mvvLva(pos, m);
      if (m === k1) return 900_000;
      if (m === k2) return 800_000;
      return this.history[pos.board[moveFrom(m)] * 128 + moveTo(m)];
    });
  }

  private store(slot: number, depth: number, score: number, flag: number, move: number): void {
    // keep deeper results for the same position; always replace different positions
    const same = this.ttKeyA[slot] === this.pos.hashA && this.ttKeyB[slot] === this.pos.hashB;
    if (same && this.ttDepth[slot] > depth && flag !== EXACT) return;
    this.ttKeyA[slot] = this.pos.hashA;
    this.ttKeyB[slot] = this.pos.hashB;
    this.ttDepth[slot] = Math.min(depth, 127);
    this.ttScore[slot] = score;
    this.ttFlag[slot] = flag;
    if (move || !same) this.ttMove[slot] = move;
  }

  private probeMove(): number {
    const slot = this.pos.hashA & (this.size - 1);
    if (this.ttFlag[slot] && this.ttKeyA[slot] === this.pos.hashA && this.ttKeyB[slot] === this.pos.hashB) {
      return this.ttMove[slot];
    }
    return 0;
  }

  private principalVariation(maxLen: number): number[] {
    const pv: number[] = [];
    let made = 0;
    while (pv.length < maxLen) {
      const m = this.probeMove();
      if (!m || !this.pos.legalMoves().includes(m)) break;
      pv.push(m);
      this.pos.make(m);
      made++;
      if (this.pos.repetitions() > 0) break;
    }
    while (made--) this.pos.unmake();
    return pv;
  }
}

/** Most valuable victim, least valuable attacker: try PxQ before QxP. */
function mvvLva(pos: Position, m: number): number {
  const victim = moveFlags(m) & F_CAPTURE ? pos.board[moveTo(m)] & 7 || 1 : 0; // en passant: pawn
  const attacker = pos.board[moveFrom(m)] & 7;
  return victim * 16 - attacker + (movePromo(m) ? 50 : 0);
}

/** Selection sort step: bring the best remaining move to index i. */
function pickNext(moves: number[], scores: number[], i: number): void {
  let best = i;
  for (let j = i + 1; j < moves.length; j++) if (scores[j] > scores[best]) best = j;
  if (best !== i) {
    [moves[i], moves[best]] = [moves[best], moves[i]];
    [scores[i], scores[best]] = [scores[best], scores[i]];
  }
}

const toTT = (score: number, ply: number): number =>
  score > MATE_BOUND ? score + ply : score < -MATE_BOUND ? score - ply : score;
const fromTT = (score: number, ply: number): number =>
  score > MATE_BOUND ? score - ply : score < -MATE_BOUND ? score + ply : score;

/** "M3" / "+1.25" style text for a score from White's point of view. */
export function formatScore(scoreWhite: number): string {
  if (Math.abs(scoreWhite) > MATE_BOUND) {
    const plies = MATE - Math.abs(scoreWhite);
    return `${scoreWhite > 0 ? "" : "-"}M${Math.ceil(plies / 2)}`;
  }
  return `${scoreWhite >= 0 ? "+" : ""}${(scoreWhite / 100).toFixed(2)}`;
}
