import { describe, expect, it } from "vitest";
import { Game } from "../src/chess/game";
import { moveToUci, Position, START_FEN } from "../src/chess/position";
import { evaluate } from "../src/engine/evaluate";
import { chooseMove, hintMove, seededRng } from "../src/engine/levels";
import { MATE, Searcher } from "../src/engine/search";

const searcher = new Searcher(16);
const best = (fen: string, timeMs = 1500, maxDepth = 64) =>
  searcher.search(new Position(fen), { maxDepth, timeMs });

describe("evaluation", () => {
  it("is symmetric: the start position is roughly equal", () => {
    expect(Math.abs(evaluate(new Position(START_FEN)))).toBeLessThan(15);
  });
  it("counts material from the side to move", () => {
    const upQueen = "rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    expect(evaluate(new Position(upQueen))).toBeGreaterThan(700);
    expect(evaluate(new Position(upQueen.replace(" w ", " b ")))).toBeLessThan(-700);
  });
});

describe("search", () => {
  it("finds mate in one (back rank)", () => {
    const r = best("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1");
    expect(moveToUci(r.move)).toBe("a1a8");
    expect(r.score).toBeGreaterThan(MATE - 10);
  });
  it("finds mate in one for black (fool's mate)", () => {
    expect(moveToUci(best("rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq g3 0 2").move)).toBe("d8h4");
  });
  it("finds a mate in two that starts with a sacrifice", () => {
    // 1. Ra6!! bxa6 2. b7#
    expect(moveToUci(best("kbK5/pp6/1P6/8/8/8/8/R7 w - - 0 1", 3000).move)).toBe("a1a6");
  });
  it("takes a hanging queen", () => {
    expect(moveToUci(best("rnb1kb1r/pppppppp/5n2/3Q4/8/8/PPPP1PPP/RNB1KBNR b KQkq - 0 3").move)).toBe("f6d5");
  });
  it("does not walk into stalemate when winning", () => {
    // Qg6?? stalemates; anything sensible keeps the win
    const r = best("7k/8/5K2/8/8/8/8/6Q1 w - - 0 1");
    const pos = new Position("7k/8/5K2/8/8/8/8/6Q1 w - - 0 1");
    pos.make(r.move);
    expect(pos.legalMoves().length > 0 || pos.inCheck()).toBe(true);
  });
  it("respects the time budget", () => {
    const r = best(START_FEN, 300);
    expect(r.ms).toBeLessThan(1200);
    expect(r.depth).toBeGreaterThanOrEqual(3);
  });
});

describe("levels", () => {
  it("every level returns a legal move", () => {
    for (const level of ["beginner", "intermediate", "advanced"] as const) {
      const game = new Game();
      const r = chooseMove(game.pos, level, searcher, seededRng(7), 500);
      expect(game.legal()).toContain(r.move);
    }
  });
  it("beginner varies its moves; advanced does not blunder its queen", () => {
    const seen = new Set<string>();
    for (let s = 1; s <= 12; s++) seen.add(moveToUci(chooseMove(new Position(), "beginner", searcher, seededRng(s)).move));
    expect(seen.size).toBeGreaterThan(2);
    const r = chooseMove(new Position("rnb1kb1r/pppppppp/5n2/3Q4/8/8/PPPP1PPP/RNB1KBNR b KQkq - 0 3"), "advanced", searcher, seededRng(1), 800);
    expect(moveToUci(r.move)).toBe("f6d5");
  });
  it("hint suggests the winning move", () => {
    expect(moveToUci(hintMove(new Position("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1"), searcher, 500).move)).toBe("a1a8");
  });
});
