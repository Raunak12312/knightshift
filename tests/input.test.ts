import { describe, expect, it } from "vitest";
import { Game } from "../src/chess/game";
import { moveToUci, parseSquare as sq, WHITE } from "../src/chess/position";
import { MoveInput, type InputResult } from "../src/ui/input";

function setup(fen?: string, humanTurn = true) {
  const game = new Game(fen);
  const input = new MoveInput({
    position: () => game.pos,
    legal: () => game.legal(),
    canMove: () => humanTurn,
    humanColor: () => WHITE,
  });
  return { game, input };
}
const uciOf = (r: InputResult): string => (r.kind === "move" ? moveToUci(r.move) : r.kind);

describe("move input pipeline", () => {
  it("click-click plays a move and shows targets", () => {
    const { input } = setup();
    const sel = input.square(sq("g1"));
    expect(sel.kind).toBe("selected");
    expect(sel.kind === "selected" && sel.targets.sort()).toEqual([sq("f3"), sq("h3")].sort());
    expect(uciOf(input.square(sq("f3")))).toBe("g1f3");
  });
  it("re-selects another own piece and deselects on empty squares", () => {
    const { input } = setup();
    input.square(sq("g1"));
    expect(input.square(sq("b1")).kind).toBe("selected");
    expect(input.square(sq("e5")).kind).toBe("deselected");
    expect(input.selected).toBeNull();
    expect(input.square(sq("e7")).kind).toBe("deselected"); // opponent's piece
  });
  it("drag-and-drop and illegal drops", () => {
    const { input } = setup();
    expect(uciOf(input.drop(sq("e2"), sq("e4")))).toBe("e2e4");
    expect(input.drop(sq("e2"), sq("e5")).kind).toBe("illegal");
  });
  it("asks which piece for promotions", () => {
    const { input } = setup("8/P6k/8/8/8/8/8/K7 w - - 0 1");
    const r = input.drop(sq("a7"), sq("a8"));
    expect(r.kind).toBe("promotion");
    expect(r.kind === "promotion" && r.options.length).toBe(4);
  });
  it("mixes methods: select with the mouse, finish by typing", () => {
    const { input } = setup();
    input.square(sq("g1"));
    expect(uciOf(input.text("Nf3"))).toBe("g1f3");
    expect(input.selected).toBeNull();
  });
  it("typed moves report ambiguity and errors", () => {
    const { input } = setup("4k3/8/8/8/8/2N3N1/8/4K3 w - - 0 1");
    expect(input.text("Ne4").kind).toBe("ambiguous");
    expect(uciOf(input.text("Nce4"))).toBe("c3e4");
    expect(input.text("Qh5").kind).toBe("illegal");
  });
  it("ignores input while it's not the player's turn", () => {
    const { input } = setup(undefined, false);
    expect(input.square(sq("e2")).kind).toBe("not-your-turn");
    expect(input.text("e4").kind).toBe("not-your-turn");
  });
});
