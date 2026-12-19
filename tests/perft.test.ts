/**
 * Perft: count every legal move sequence to a fixed depth and compare with published totals.
 * One wrong rule (castling through check, en passant pins, promotions…) changes these numbers,
 * which is why chess engines use perft to prove their move generator is correct.
 */
import { describe, expect, it } from "vitest";
import { perft, Position, START_FEN } from "../src/chess/position";

const CASES: [string, string, number[]][] = [
  ["start position", START_FEN, [20, 400, 8902, 197281]],
  ["kiwipete (castling, pins, ep)", "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", [48, 2039, 97862]],
  ["position 3 (en passant edge cases)", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", [14, 191, 2812, 43238]],
  ["position 4 (promotions, checks)", "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", [6, 264, 9467]],
  ["position 5", "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", [44, 1486, 62379]],
];

describe("perft", () => {
  for (const [name, fen, expected] of CASES) {
    it(name, () => {
      const pos = new Position(fen);
      expected.forEach((nodes, i) => expect(perft(pos, i + 1), `${name} depth ${i + 1}`).toBe(nodes));
      expect(pos.fen()).toBe(new Position(fen).fen()); // make/unmake restored everything
    });
  }
});
