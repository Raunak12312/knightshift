import { describe, expect, it } from "vitest";
import { Game } from "../src/chess/game";
import { parseMove } from "../src/chess/notation";
import { moveToUci, parseSquare } from "../src/chess/position";
import { interpret, moveToSpeech, normalize, type VoiceIntent } from "../src/voice/phrases";

const ITALIAN = "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 3";

function heard(fen: string, ...alternatives: string[]): string {
  const game = new Game(fen);
  const intent: VoiceIntent = interpret(alternatives, game.pos, game.legal());
  if (intent.kind === "move") return moveToUci(intent.move);
  if (intent.kind === "command") return `cmd:${intent.command}`;
  return intent.kind;
}

describe("normalizing transcripts", () => {
  it("cleans punctuation, case and notation", () => {
    expect(normalize("Knight to F3.")).toBe("knight to f3");
    expect(normalize("E-4!")).toBe("e 4");
    expect(normalize("O-O")).toBe("castle short");
  });
});

describe("spoken moves", () => {
  it("understands clean speech", () => {
    expect(heard(ITALIAN, "Knight to G5")).toBe("f3g5");
    expect(heard(ITALIAN, "knight takes e5")).toBe("f3e5");
    expect(heard(ITALIAN, "bishop takes f7")).toBe("c4f7");
    expect(heard(ITALIAN, "castle")).toBe("e1g1");
    expect(heard(ITALIAN, "castles kingside")).toBe("e1g1");
    expect(heard(ITALIAN, "d4")).toBe("d2d4");
    expect(heard(ITALIAN, "pawn to d4")).toBe("d2d4");
  });

  it("copes with typical mishearings", () => {
    expect(heard(ITALIAN, "night two G five")).toBe("f3g5");
    expect(heard(ITALIAN, "A knight to F3, G5")).toBe("f3g5"); // "a" article, two squares: from f3 to g5
    expect(heard(ITALIAN, "Night G5.")).toBe("f3g5");
    expect(heard(ITALIAN, "pawn to D for")).toBe("d2d4");
    expect(heard(ITALIAN, "Dee four")).toBe("d2d4");
    expect(heard(ITALIAN, "rock to F one")).toBe("h1f1");
    expect(heard(ITALIAN, "Bishop B5")).toBe("c4b5");
    expect(heard(ITALIAN, "E two to E three")).toBe("illegal"); // the e-pawn already left e2
  });

  it("handles 'from-to' squares and coordinates", () => {
    expect(heard(ITALIAN, "f3 to g5")).toBe("f3g5");
    expect(heard(ITALIAN, "c four to b five")).toBe("c4b5");
  });

  it("uses the best of several alternatives", () => {
    expect(heard(ITALIAN, "the weather is nice", "knight G5")).toBe("f3g5");
  });

  it("pawn captures with a file", () => {
    const fen = "rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2";
    expect(heard(fen, "e takes d5")).toBe("e4d5");
    expect(heard(fen, "pawn takes d5")).toBe("e4d5");
    expect(heard(fen, "takes d5")).toBe("e4d5");
  });

  it("captures named by piece: 'bishop takes queen'", () => {
    expect(heard("4k3/8/8/3q4/8/8/6B1/4K3 w - - 0 1", "bishop takes queen")).toBe("g2d5");
  });

  it("asks when two pieces fit, and reports impossible moves", () => {
    const twoKnights = "4k3/8/8/8/8/2N3N1/8/4K3 w - - 0 1";
    expect(heard(twoKnights, "knight to e4")).toBe("ambiguous");
    expect(heard(twoKnights, "knight c to e4")).toBe("c3e4");
    expect(heard(ITALIAN, "queen to h8")).toBe("illegal");
    expect(heard(ITALIAN, "what a lovely day")).toBe("unknown");
  });

  it("promotions default to a queen, or the named piece", () => {
    const fen = "8/P5k1/8/8/8/8/6K1/8 w - - 0 1";
    expect(heard(fen, "a8")).toBe("a7a8q");
    expect(heard(fen, "a eight knight")).toBe("a7a8n");
    expect(heard(fen, "pawn to A8 promote to rook")).toBe("a7a8r");
  });

  it("queenside castling", () => {
    expect(heard("r3k3/8/8/8/8/8/8/R3K2R w KQq - 0 1", "castle queenside")).toBe("e1c1");
    expect(heard("r3k3/8/8/8/8/8/8/R3K2R w KQq - 0 1", "castle long")).toBe("e1c1");
    expect(heard("r3k3/8/8/8/8/8/8/R3K2R w KQq - 0 1", "castle")).toBe("ambiguous");
  });
});

describe("commands", () => {
  it("recognizes game commands", () => {
    expect(heard(ITALIAN, "undo")).toBe("cmd:undo");
    expect(heard(ITALIAN, "Take back.")).toBe("cmd:undo");
    expect(heard(ITALIAN, "give me a hint")).toBe("cmd:hint");
    expect(heard(ITALIAN, "flip the board")).toBe("cmd:flip");
    expect(heard(ITALIAN, "New game!")).toBe("cmd:new-game");
    expect(heard(ITALIAN, "I resign")).toBe("cmd:resign");
    expect(heard(ITALIAN, "Yes.")).toBe("cmd:yes");
    expect(heard(ITALIAN, "cancel")).toBe("cmd:cancel");
  });
});

describe("mixing with mouse selection", () => {
  it("a lone square finishes a move whose piece is picked up", () => {
    const game = new Game(ITALIAN);
    const intent = interpret(["G5"], game.pos, game.legal(), parseSquare("f3"));
    expect(intent).toEqual({ kind: "square", square: parseSquare("g5") });
  });
});

describe("reading moves aloud", () => {
  it("says the AI's move in words", () => {
    const game = new Game(ITALIAN);
    const r = parseMove(game.pos, "Bxf7+");
    if (!r.ok) throw new Error("setup");
    expect(moveToSpeech(game.pos, r.move, "Bxf7+")).toBe("bishop takes F 7, check");
  });
});

describe("real Whisper transcripts", () => {
  const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  it("'Knight to F3' transcribed as '9-2-F-3'", () => {
    expect(heard(START, "9-2-F-3")).toBe("g1f3");
    expect(heard(START, "Nine to F3.")).toBe("g1f3");
  });
  it("asks instead of guessing a pawn move when part of the phrase wasn't understood", () => {
    expect(heard(START, "Blorp F3")).toBe("ambiguous"); // f-pawn or knight?
    expect(heard(START, "F3")).toBe("f2f3"); // a clean "f3" is the pawn, like written notation
  });
});

describe("digits stuck together", () => {
  it("'92F3' is 'nine two F3'", () => {
    expect(normalize("92F3")).toBe("9 2 f3");
    expect(heard("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "92F3")).toBe("g1f3");
  });
});
