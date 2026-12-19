import { describe, expect, it } from "vitest";
import { Game } from "../src/chess/game";
import { describeMove, parseMove, toSan, uciToMove } from "../src/chess/notation";
import { moveToUci, Position, START_FEN } from "../src/chess/position";

const play = (game: Game, ...moves: string[]): void => {
  for (const san of moves) {
    const r = parseMove(game.pos, san, game.legal());
    if (!r.ok) throw new Error(`could not play ${san}: ${JSON.stringify(r)}`);
    game.play(r.move);
  }
};

describe("FEN", () => {
  it("round-trips positions", () => {
    for (const fen of [
      START_FEN,
      "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
      "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3",
    ]) {
      expect(new Position(fen).fen()).toBe(fen);
    }
  });
  it("rejects broken FEN", () => {
    expect(() => new Position("8/8/8/8/8/8/8/8 w - - 0 1")).toThrow(/king/);
    expect(() => new Position("rnbqkbnr/pppppppp w")).toThrow();
  });
});

describe("SAN", () => {
  it("writes standard notation", () => {
    const g = new Game();
    play(g, "e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Bxc6", "dxc6", "O-O");
    expect(g.sans).toEqual(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Bxc6", "dxc6", "O-O"]);
  });
  it("disambiguates, marks checks, mates and promotions", () => {
    const pos = new Position("4k3/1P6/8/8/8/2N3N1/8/4K2R w K - 0 1");
    const san = (uci: string): string => toSan(pos, uciToMove(pos, uci));
    expect(san("c3e4")).toBe("Nce4");
    expect(san("g3e4")).toBe("Nge4");
    expect(san("b7b8q")).toBe("b8=Q+");
    expect(san("e1g1")).toBe("O-O");
    expect(toSan(new Position("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1"), uciToMove(new Position("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1"), "a1a8"))).toBe("Ra8#");
  });
  it("describes moves in words", () => {
    const pos = new Position();
    expect(describeMove(pos, uciToMove(pos, "g1f3"))).toBe("knight from g1 to f3");
  });
});

describe("typed moves", () => {
  const pos = new Position("r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 3");
  const uci = (text: string): string => {
    const r = parseMove(pos, text);
    return r.ok ? moveToUci(r.move) : r.reason;
  };
  it("accepts many spellings", () => {
    expect(uci("Ng5")).toBe("f3g5");
    expect(uci("ng5")).toBe("f3g5");
    expect(uci("Nxe5")).toBe("f3e5");
    expect(uci("Ne5")).toBe("f3e5"); // capture without "x"
    expect(uci("O-O")).toBe("e1g1");
    expect(uci("0-0")).toBe("e1g1");
    expect(uci("e1g1")).toBe("e1g1");
    expect(uci("d2-d4")).toBe("d2d4");
    expect(uci("Bxf7+")).toBe("c4f7");
  });
  it("explains bad input", () => {
    expect(uci("Qz9")).toBe("invalid");
    expect(uci("hello")).toBe("invalid");
    expect(uci("Ke3")).toBe("illegal");
  });
  it("handles promotions and ambiguity", () => {
    const promo = new Position("8/P6k/8/8/8/8/8/K7 w - - 0 1");
    const r = parseMove(promo, "a8");
    expect(r.ok && moveToUci(r.move)).toBe("a7a8q");
    const r2 = parseMove(promo, "a8=N");
    expect(r2.ok && moveToUci(r2.move)).toBe("a7a8n");
    const twoKnights = new Position("4k3/8/8/8/8/2N3N1/8/4K3 w - - 0 1");
    const amb = parseMove(twoKnights, "Ne4");
    expect(amb.ok).toBe(false);
    expect(!amb.ok && amb.reason).toBe("ambiguous");
  });
});

describe("game results", () => {
  it("detects checkmate (fool's mate)", () => {
    const g = new Game();
    play(g, "f3", "e5", "g4", "Qh4#");
    expect(g.outcome()).toEqual({ result: "0-1", reason: "checkmate", winner: "black" });
  });
  it("detects stalemate", () => {
    expect(new Game("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1").outcome()?.reason).toBe("stalemate");
  });
  it("detects insufficient material", () => {
    expect(new Game("8/8/4k3/8/8/2B5/4K3/8 w - - 0 1").outcome()?.reason).toBe("insufficient material");
    expect(new Game("8/8/4k3/8/8/2N5/4K3/8 w - - 0 1").outcome()?.reason).toBe("insufficient material");
    expect(new Game("8/8/4k3/8/8/2R5/4K3/8 w - - 0 1").outcome()).toBeNull();
  });
  it("detects threefold repetition", () => {
    const g = new Game();
    play(g, "Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8");
    expect(g.outcome()?.reason).toBe("threefold repetition");
  });
  it("detects the fifty-move rule", () => {
    expect(new Game("8/8/4k3/8/8/2R5/4K3/8 w - - 100 80").outcome()?.reason).toBe("fifty-move rule");
  });
  it("supports undo and replay from UCI", () => {
    const g = new Game();
    play(g, "e4", "e5", "Nf3");
    expect(g.undo()).not.toBeNull();
    expect(g.sans).toEqual(["e4", "e5"]);
    const again = Game.fromUci(START_FEN, g.uciHistory());
    expect(again.fen()).toBe(g.fen());
  });
  it("lists captured pieces", () => {
    const g = new Game();
    play(g, "e4", "d5", "exd5", "Qxd5");
    expect(g.captured()).toEqual({ white: [1], black: [1] });
  });
  it("does not count a promoted pawn as captured", () => {
    const g = new Game("8/P5k1/8/8/8/8/6K1/8 w - - 0 1");
    play(g, "a8=Q");
    expect(g.captured()).toEqual({ white: [], black: [] });
  });
  it("en passant and castling rights work through the game", () => {
    const g = new Game();
    play(g, "e4", "a6", "e5", "d5", "exd6");
    expect(g.sans.at(-1)).toBe("exd6");
    expect(g.fen().split(" ")[0]).toBe("rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR"); // d5 pawn removed
  });
});
