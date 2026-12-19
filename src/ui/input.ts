/**
 * One move pipeline for every input method. Mouse clicks, drags, touch, keyboard cursor and
 * typed moves all become calls on MoveInput, which answers with what should happen next.
 * Methods can be mixed freely: select with the mouse, finish by typing (or, later, by voice).
 */
import { parseMove } from "../chess/notation";
import { moveFrom, movePromo, moveTo, pieceColor, type Position } from "../chess/position";

export type InputResult =
  | { kind: "move"; move: number }
  | { kind: "selected"; from: number; targets: number[] }
  | { kind: "deselected" }
  | { kind: "promotion"; from: number; to: number; options: number[] }
  | { kind: "ambiguous"; candidates: number[] }
  | { kind: "illegal"; message: string }
  | { kind: "not-your-turn" };

export interface InputContext {
  position(): Position;
  legal(): number[];
  /** Is it the human's turn (and the game still running)? */
  canMove(): boolean;
  /** WHITE or BLACK: the colour the human plays. */
  humanColor(): number;
}

export class MoveInput {
  selected: number | null = null;

  constructor(private readonly ctx: InputContext) {}

  targetsOf(from: number): number[] {
    return [...new Set(this.ctx.legal().filter((m) => moveFrom(m) === from).map(moveTo))];
  }

  clear(): void {
    this.selected = null;
  }

  /** A click / tap / Enter on a square. */
  square(sq: number): InputResult {
    if (!this.ctx.canMove()) return { kind: "not-your-turn" };
    const pos = this.ctx.position();
    const own = pos.board[sq] && pieceColor(pos.board[sq]) === this.ctx.humanColor();
    if (this.selected !== null) {
      if (sq === this.selected) {
        this.selected = null;
        return { kind: "deselected" };
      }
      if (this.targetsOf(this.selected).includes(sq)) return this.drop(this.selected, sq);
      if (own) return this.select(sq);
      this.selected = null;
      return { kind: "deselected" };
    }
    if (own) return this.select(sq);
    return { kind: "deselected" };
  }

  /** A finished drag, or the second click of a click-click move. */
  drop(from: number, to: number): InputResult {
    if (!this.ctx.canMove()) return { kind: "not-your-turn" };
    const options = this.ctx.legal().filter((m) => moveFrom(m) === from && moveTo(m) === to);
    if (options.length === 0) {
      this.selected = null;
      return { kind: "illegal", message: "That move isn't legal." };
    }
    if (options.length > 1 && options.every((m) => movePromo(m))) {
      this.selected = null;
      return { kind: "promotion", from, to, options };
    }
    this.selected = null;
    return { kind: "move", move: options[0] };
  }

  /** A typed move ("Nf3", "e2e4", "O-O") — the same entry point voice will use. */
  text(input: string): InputResult {
    if (!this.ctx.canMove()) return { kind: "not-your-turn" };
    const r = parseMove(this.ctx.position(), input, this.ctx.legal());
    this.selected = null;
    if (r.ok) return { kind: "move", move: r.move };
    if (r.reason === "ambiguous") return { kind: "ambiguous", candidates: r.candidates };
    return { kind: "illegal", message: r.message };
  }

  private select(sq: number): InputResult {
    const targets = this.targetsOf(sq);
    this.selected = sq;
    return { kind: "selected", from: sq, targets };
  }
}
