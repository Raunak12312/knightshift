/** A chess game: move history, undo, results (checkmate, stalemate and the draw rules). */
import { toSan } from "./notation";
import {
  BISHOP,
  BLACK,
  fileOf,
  KING,
  KNIGHT,
  moveToUci,
  PAWN,
  pieceColor,
  pieceType,
  Position,
  rankOf,
  SQUARES,
  START_FEN,
  WHITE,
} from "./position";

export type Result = "1-0" | "0-1" | "1/2-1/2";
export type Reason =
  | "checkmate"
  | "stalemate"
  | "fifty-move rule"
  | "threefold repetition"
  | "insufficient material"
  | "resignation";
export interface Outcome {
  result: Result;
  reason: Reason;
  winner: "white" | "black" | null;
}

export class Game {
  readonly startFen: string;
  readonly pos: Position;
  readonly moves: number[] = [];
  readonly sans: string[] = [];
  private legalCache: number[] | null = null;

  constructor(fen: string = START_FEN) {
    this.startFen = fen;
    this.pos = new Position(fen);
  }

  static fromUci(startFen: string, uciMoves: string[]): Game {
    const game = new Game(startFen);
    for (const uci of uciMoves) {
      const m = game.legal().find((x) => moveToUci(x) === uci);
      if (m === undefined) throw new Error(`illegal move in history: ${uci}`);
      game.play(m);
    }
    return game;
  }

  get turn(): "white" | "black" {
    return this.pos.side === WHITE ? "white" : "black";
  }

  legal(): number[] {
    this.legalCache ??= this.pos.legalMoves();
    return this.legalCache;
  }

  play(m: number): string {
    if (!this.legal().includes(m)) throw new Error(`illegal move ${moveToUci(m)}`);
    const san = toSan(this.pos, m, this.legal());
    this.pos.make(m);
    this.moves.push(m);
    this.sans.push(san);
    this.legalCache = null;
    return san;
  }

  undo(): number | null {
    const m = this.moves.pop();
    if (m === undefined) return null;
    this.sans.pop();
    this.pos.unmake();
    this.legalCache = null;
    return m;
  }

  uciHistory(): string[] {
    return this.moves.map(moveToUci);
  }

  fen(): string {
    return this.pos.fen();
  }

  inCheck(): boolean {
    return this.pos.inCheck();
  }

  /** Game result, or null while the game goes on. */
  outcome(): Outcome | null {
    if (this.legal().length === 0) {
      if (this.pos.inCheck()) {
        const winner = this.pos.side === WHITE ? "black" : "white";
        return { result: winner === "white" ? "1-0" : "0-1", reason: "checkmate", winner };
      }
      return draw("stalemate");
    }
    if (this.insufficientMaterial()) return draw("insufficient material");
    if (this.pos.halfmove >= 100) return draw("fifty-move rule");
    if (this.pos.repetitions(false) >= 2) return draw("threefold repetition");
    return null;
  }

  /** Neither side can possibly checkmate: K v K, K+minor v K, K+B v K+B with same-coloured bishops. */
  insufficientMaterial(): boolean {
    const minors: { type: number; color: number; squareColor: number }[] = [];
    for (const sq of SQUARES) {
      const p = this.pos.board[sq];
      if (!p || pieceType(p) === KING) continue;
      const t = pieceType(p);
      if (t !== KNIGHT && t !== BISHOP) return false; // pawn, rook or queen: mate is possible
      minors.push({ type: t, color: pieceColor(p), squareColor: (fileOf(sq) + rankOf(sq)) % 2 });
    }
    if (minors.length <= 1) return true;
    return minors.every((m) => m.type === BISHOP && m.squareColor === minors[0].squareColor);
  }

  /** Pieces each side has captured since the game's starting position (for the display). */
  captured(): { white: number[]; black: number[] } {
    const count = (board: Int8Array): Record<number, number[]> => {
      const c = { [WHITE]: [0, 0, 0, 0, 0, 0, 0], [BLACK]: [0, 0, 0, 0, 0, 0, 0] } as Record<number, number[]>;
      for (const sq of SQUARES) {
        const p = board[sq];
        if (p) c[pieceColor(p)][pieceType(p)]++;
      }
      return c;
    };
    const start = count(new Position(this.startFen).board);
    const now = count(this.pos.board);
    const lost = (color: number): number[] => {
      const out: number[] = [];
      // A promoted pawn left the board without being captured: every piece beyond the starting
      // count (e.g. a second queen) was a pawn, so it doesn't count as a lost pawn.
      let promoted = 0;
      for (let t = PAWN + 1; t < KING; t++) promoted += Math.max(0, now[color][t] - start[color][t]);
      for (let t = PAWN; t < KING; t++) {
        let missing = Math.max(0, start[color][t] - now[color][t]);
        if (t === PAWN) missing = Math.max(0, missing - promoted);
        for (let i = 0; i < missing; i++) out.push(t);
      }
      return out;
    };
    // pieces captured BY white are black's losses
    return { white: lost(BLACK), black: lost(WHITE) };
  }
}

function draw(reason: Reason): Outcome {
  return { result: "1/2-1/2", reason, winner: null };
}
