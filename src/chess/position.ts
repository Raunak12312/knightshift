/**
 * Chess position: board, move generation, make/unmake, attacks, FEN, Zobrist hashing.
 *
 * Board: "0x88" layout, 128 slots, square = rank * 16 + file (a1 = 0, h1 = 7, a8 = 112).
 * A square is on the board when (square & 0x88) === 0, which makes off-board checks cheap.
 * Pieces: colour bit (WHITE 0 / BLACK 8) | type (PAWN 1 … KING 6).
 * Moves are packed integers: from | to << 7 | promotion << 14 | flags << 17.
 */

export const WHITE = 0;
export const BLACK = 8;
export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

export const F_CAPTURE = 1;
export const F_EP = 2;
export const F_CASTLE = 4;
export const F_DOUBLE = 8;

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export const CASTLE_WK = 1;
export const CASTLE_WQ = 2;
export const CASTLE_BK = 4;
export const CASTLE_BQ = 8;

const KNIGHT_OFFSETS = [33, 31, 18, 14, -14, -18, -31, -33];
const KING_OFFSETS = [1, -1, 16, -16, 15, 17, -15, -17];
const BISHOP_DIRS = [15, 17, -15, -17];
const ROOK_DIRS = [1, -1, 16, -16];

export const pieceType = (p: number): number => p & 7;
export const pieceColor = (p: number): number => p & 8;
export const moveFrom = (m: number): number => m & 127;
export const moveTo = (m: number): number => (m >> 7) & 127;
export const movePromo = (m: number): number => (m >> 14) & 7;
export const moveFlags = (m: number): number => (m >> 17) & 31;
export const encodeMove = (from: number, to: number, promo = 0, flags = 0): number =>
  from | (to << 7) | (promo << 14) | (flags << 17);

export const fileOf = (sq: number): number => sq & 7;
export const rankOf = (sq: number): number => sq >> 4;
export const square = (file: number, rank: number): number => rank * 16 + file;
export const squareName = (sq: number): string => "abcdefgh"[fileOf(sq)] + String(rankOf(sq) + 1);
export function parseSquare(name: string): number {
  const f = "abcdefgh".indexOf(name[0]?.toLowerCase() ?? "");
  const r = Number(name[1]) - 1;
  if (f < 0 || !(r >= 0 && r < 8) || name.length !== 2) return -1;
  return square(f, r);
}
/** Every on-board square, a1 … h8. */
export const SQUARES: number[] = [];
for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) SQUARES.push(square(f, r));

// castling rights that survive a move touching each square
const CASTLE_MASK = new Int8Array(128).fill(15);
CASTLE_MASK[square(0, 0)] = 15 & ~CASTLE_WQ;
CASTLE_MASK[square(7, 0)] = 15 & ~CASTLE_WK;
CASTLE_MASK[square(4, 0)] = 15 & ~(CASTLE_WK | CASTLE_WQ);
CASTLE_MASK[square(0, 7)] = 15 & ~CASTLE_BQ;
CASTLE_MASK[square(7, 7)] = 15 & ~CASTLE_BK;
CASTLE_MASK[square(4, 7)] = 15 & ~(CASTLE_BK | CASTLE_BQ);

// ------------------------------------------------------------------ Zobrist keys (two 32-bit halves)

let seed = 0x9e3779b9 | 0;
function rand32(): number {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return seed | 0;
}
const PIECE_KEYS_A = new Int32Array(16 * 128);
const PIECE_KEYS_B = new Int32Array(16 * 128);
for (let i = 0; i < 16 * 128; i++) {
  PIECE_KEYS_A[i] = rand32();
  PIECE_KEYS_B[i] = rand32();
}
const CASTLE_KEYS_A = Int32Array.from({ length: 16 }, rand32);
const CASTLE_KEYS_B = Int32Array.from({ length: 16 }, rand32);
const EP_KEYS_A = Int32Array.from({ length: 8 }, rand32);
const EP_KEYS_B = Int32Array.from({ length: 8 }, rand32);
const SIDE_KEY_A = rand32();
const SIDE_KEY_B = rand32();

// ------------------------------------------------------------------ position

export class Position {
  board = new Int8Array(128);
  side = WHITE;
  castling = 0;
  ep = -1; // en-passant target square, or -1
  halfmove = 0;
  fullmove = 1;
  kings = [square(4, 0), square(4, 7)]; // indexed by side >> 3
  hashA = 0;
  hashB = 0;
  /** hash of every position reached (for repetition detection), aligned with the undo stack */
  keysA: number[] = [];
  keysB: number[] = [];
  private stack: number[] = []; // 7 numbers per made move

  constructor(fen: string = START_FEN) {
    this.load(fen);
  }

  // ---------------------------------------------------------------- FEN

  load(fen: string): void {
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 4) throw new Error(`invalid FEN: ${fen}`);
    const [placement, side, castling, ep, half = "0", full = "1"] = parts;
    this.board.fill(0);
    const rows = placement.split("/");
    if (rows.length !== 8) throw new Error(`invalid FEN placement: ${placement}`);
    const letters = " pnbrqk";
    let kingsFound = 0;
    rows.forEach((row, i) => {
      const rank = 7 - i;
      let file = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) {
          file += Number(ch);
          continue;
        }
        const type = letters.indexOf(ch.toLowerCase());
        if (type <= 0 || file > 7) throw new Error(`invalid FEN piece: ${ch}`);
        const color = ch === ch.toUpperCase() ? WHITE : BLACK;
        const sq = square(file, rank);
        this.board[sq] = color | type;
        if (type === KING) {
          this.kings[color >> 3] = sq;
          kingsFound++;
        }
        file++;
      }
      if (file !== 8) throw new Error(`invalid FEN rank: ${row}`);
    });
    if (kingsFound !== 2) throw new Error("FEN must contain exactly one king per side");
    if (side !== "w" && side !== "b") throw new Error(`invalid side to move: ${side}`);
    this.side = side === "w" ? WHITE : BLACK;
    this.castling = 0;
    if (castling !== "-") {
      for (const ch of castling) {
        this.castling |= { K: CASTLE_WK, Q: CASTLE_WQ, k: CASTLE_BK, q: CASTLE_BQ }[ch] ?? 0;
      }
    }
    this.ep = ep === "-" ? -1 : parseSquare(ep);
    this.halfmove = Number(half) || 0;
    this.fullmove = Number(full) || 1;
    this.stack = [];
    this.computeHash();
    this.keysA = [this.hashA];
    this.keysB = [this.hashB];
  }

  fen(): string {
    const letters = " pnbrqk";
    const rows: string[] = [];
    for (let rank = 7; rank >= 0; rank--) {
      let row = "";
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const p = this.board[square(file, rank)];
        if (!p) {
          empty++;
          continue;
        }
        if (empty) row += String(empty);
        empty = 0;
        const ch = letters[pieceType(p)];
        row += pieceColor(p) === WHITE ? ch.toUpperCase() : ch;
      }
      if (empty) row += String(empty);
      rows.push(row);
    }
    let castling = "";
    if (this.castling & CASTLE_WK) castling += "K";
    if (this.castling & CASTLE_WQ) castling += "Q";
    if (this.castling & CASTLE_BK) castling += "k";
    if (this.castling & CASTLE_BQ) castling += "q";
    return [
      rows.join("/"),
      this.side === WHITE ? "w" : "b",
      castling || "-",
      this.ep >= 0 ? squareName(this.ep) : "-",
      String(this.halfmove),
      String(this.fullmove),
    ].join(" ");
  }

  private computeHash(): void {
    let a = 0;
    let b = 0;
    for (const sq of SQUARES) {
      const p = this.board[sq];
      if (p) {
        a ^= PIECE_KEYS_A[p * 128 + sq];
        b ^= PIECE_KEYS_B[p * 128 + sq];
      }
    }
    a ^= CASTLE_KEYS_A[this.castling];
    b ^= CASTLE_KEYS_B[this.castling];
    if (this.ep >= 0) {
      a ^= EP_KEYS_A[fileOf(this.ep)];
      b ^= EP_KEYS_B[fileOf(this.ep)];
    }
    if (this.side === BLACK) {
      a ^= SIDE_KEY_A;
      b ^= SIDE_KEY_B;
    }
    this.hashA = a;
    this.hashB = b;
  }

  // ---------------------------------------------------------------- attacks

  /** Is `sq` attacked by any piece of colour `by`? */
  isAttacked(sq: number, by: number): boolean {
    const b = this.board;
    if (by === WHITE) {
      if (!((sq - 15) & 0x88) && b[sq - 15] === (WHITE | PAWN)) return true;
      if (!((sq - 17) & 0x88) && b[sq - 17] === (WHITE | PAWN)) return true;
    } else {
      if (!((sq + 15) & 0x88) && b[sq + 15] === (BLACK | PAWN)) return true;
      if (!((sq + 17) & 0x88) && b[sq + 17] === (BLACK | PAWN)) return true;
    }
    const knight = by | KNIGHT;
    for (const off of KNIGHT_OFFSETS) {
      const t = sq + off;
      if (!(t & 0x88) && b[t] === knight) return true;
    }
    const king = by | KING;
    for (const off of KING_OFFSETS) {
      const t = sq + off;
      if (!(t & 0x88) && b[t] === king) return true;
    }
    const bishop = by | BISHOP;
    const rook = by | ROOK;
    const queen = by | QUEEN;
    for (const d of BISHOP_DIRS) {
      let t = sq + d;
      while (!(t & 0x88)) {
        const p = b[t];
        if (p) {
          if (p === bishop || p === queen) return true;
          break;
        }
        t += d;
      }
    }
    for (const d of ROOK_DIRS) {
      let t = sq + d;
      while (!(t & 0x88)) {
        const p = b[t];
        if (p) {
          if (p === rook || p === queen) return true;
          break;
        }
        t += d;
      }
    }
    return false;
  }

  /** Is the side to move in check? */
  inCheck(): boolean {
    return this.isAttacked(this.kings[this.side >> 3], this.side ^ 8);
  }

  /** After make(): did the side that just moved leave its own king in check (illegal)? */
  leftKingInCheck(): boolean {
    const mover = this.side ^ 8;
    return this.isAttacked(this.kings[mover >> 3], this.side);
  }

  // ---------------------------------------------------------------- move generation

  /** Pseudo-legal moves (may leave the king in check). `capturesOnly` also includes promotions. */
  generate(list: number[] = [], capturesOnly = false): number[] {
    const b = this.board;
    const us = this.side;
    const them = us ^ 8;
    for (let from = 0; from < 128; from++) {
      if (from & 0x88) {
        from += 7;
        continue;
      }
      const p = b[from];
      if (!p || (p & 8) !== us) continue;
      const type = p & 7;
      if (type === PAWN) {
        const dir = us === WHITE ? 16 : -16;
        const promoRank = us === WHITE ? 7 : 0;
        const startRank = us === WHITE ? 1 : 6;
        const one = from + dir;
        if (!(one & 0x88) && !b[one]) {
          if (one >> 4 === promoRank) addPromotions(list, from, one, 0);
          else if (!capturesOnly) {
            list.push(encodeMove(from, one));
            const two = one + dir;
            if (from >> 4 === startRank && !b[two]) list.push(encodeMove(from, two, 0, F_DOUBLE));
          }
        }
        for (let k = 0; k < 2; k++) {
          const to = from + dir + (k === 0 ? -1 : 1);
          if (to & 0x88) continue;
          const target = b[to];
          if (target && (target & 8) === them) {
            if (to >> 4 === promoRank) addPromotions(list, from, to, F_CAPTURE);
            else list.push(encodeMove(from, to, 0, F_CAPTURE));
          } else if (to === this.ep) {
            list.push(encodeMove(from, to, 0, F_CAPTURE | F_EP));
          }
        }
      } else if (type === KNIGHT || type === KING) {
        const offsets = type === KNIGHT ? KNIGHT_OFFSETS : KING_OFFSETS;
        for (const off of offsets) {
          const to = from + off;
          if (to & 0x88) continue;
          const target = b[to];
          if (!target) {
            if (!capturesOnly) list.push(encodeMove(from, to));
          } else if ((target & 8) === them) list.push(encodeMove(from, to, 0, F_CAPTURE));
        }
        if (type === KING && !capturesOnly) this.generateCastling(list);
      } else {
        const dirs = type === BISHOP ? BISHOP_DIRS : type === ROOK ? ROOK_DIRS : KING_OFFSETS;
        for (const d of dirs) {
          let to = from + d;
          while (!(to & 0x88)) {
            const target = b[to];
            if (!target) {
              if (!capturesOnly) list.push(encodeMove(from, to));
            } else {
              if ((target & 8) === them) list.push(encodeMove(from, to, 0, F_CAPTURE));
              break;
            }
            to += d;
          }
        }
      }
    }
    return list;
  }

  private generateCastling(list: number[]): void {
    const b = this.board;
    if (this.side === WHITE) {
      if (this.castling & CASTLE_WK && !b[5] && !b[6] && b[7] === (WHITE | ROOK)) {
        if (!this.isAttacked(4, BLACK) && !this.isAttacked(5, BLACK) && !this.isAttacked(6, BLACK))
          list.push(encodeMove(4, 6, 0, F_CASTLE));
      }
      if (this.castling & CASTLE_WQ && !b[3] && !b[2] && !b[1] && b[0] === (WHITE | ROOK)) {
        if (!this.isAttacked(4, BLACK) && !this.isAttacked(3, BLACK) && !this.isAttacked(2, BLACK))
          list.push(encodeMove(4, 2, 0, F_CASTLE));
      }
    } else {
      if (this.castling & CASTLE_BK && !b[117] && !b[118] && b[119] === (BLACK | ROOK)) {
        if (!this.isAttacked(116, WHITE) && !this.isAttacked(117, WHITE) && !this.isAttacked(118, WHITE))
          list.push(encodeMove(116, 118, 0, F_CASTLE));
      }
      if (this.castling & CASTLE_BQ && !b[115] && !b[114] && !b[113] && b[112] === (BLACK | ROOK)) {
        if (!this.isAttacked(116, WHITE) && !this.isAttacked(115, WHITE) && !this.isAttacked(114, WHITE))
          list.push(encodeMove(116, 114, 0, F_CASTLE));
      }
    }
  }

  /** Fully legal moves. */
  legalMoves(): number[] {
    const legal: number[] = [];
    for (const m of this.generate()) {
      this.make(m);
      if (!this.leftKingInCheck()) legal.push(m);
      this.unmake();
    }
    return legal;
  }

  // ---------------------------------------------------------------- make / unmake

  make(m: number): void {
    const from = m & 127;
    const to = (m >> 7) & 127;
    const promo = (m >> 14) & 7;
    const flags = (m >> 17) & 31;
    const b = this.board;
    const us = this.side;
    const them = us ^ 8;
    const piece = b[from];
    const capSq = flags & F_EP ? to + (us === WHITE ? -16 : 16) : to;
    const captured = b[capSq];

    this.stack.push(m, captured, this.castling, this.ep, this.halfmove, this.hashA, this.hashB);

    let a = this.hashA ^ PIECE_KEYS_A[piece * 128 + from];
    let h = this.hashB ^ PIECE_KEYS_B[piece * 128 + from];
    b[from] = 0;
    if (captured) {
      b[capSq] = 0;
      a ^= PIECE_KEYS_A[captured * 128 + capSq];
      h ^= PIECE_KEYS_B[captured * 128 + capSq];
    }
    const placed = promo ? us | promo : piece;
    b[to] = placed;
    a ^= PIECE_KEYS_A[placed * 128 + to];
    h ^= PIECE_KEYS_B[placed * 128 + to];

    if (flags & F_CASTLE) {
      const [rf, rt] = castleRookSquares(to);
      const rook = b[rf];
      b[rf] = 0;
      b[rt] = rook;
      a ^= PIECE_KEYS_A[rook * 128 + rf] ^ PIECE_KEYS_A[rook * 128 + rt];
      h ^= PIECE_KEYS_B[rook * 128 + rf] ^ PIECE_KEYS_B[rook * 128 + rt];
    }
    if ((piece & 7) === KING) this.kings[us >> 3] = to;

    a ^= CASTLE_KEYS_A[this.castling];
    h ^= CASTLE_KEYS_B[this.castling];
    this.castling &= CASTLE_MASK[from] & CASTLE_MASK[to];
    a ^= CASTLE_KEYS_A[this.castling];
    h ^= CASTLE_KEYS_B[this.castling];

    if (this.ep >= 0) {
      a ^= EP_KEYS_A[this.ep & 7];
      h ^= EP_KEYS_B[this.ep & 7];
    }
    this.ep = flags & F_DOUBLE ? from + (us === WHITE ? 16 : -16) : -1;
    if (this.ep >= 0) {
      a ^= EP_KEYS_A[this.ep & 7];
      h ^= EP_KEYS_B[this.ep & 7];
    }

    this.halfmove = (piece & 7) === PAWN || captured ? 0 : this.halfmove + 1;
    if (us === BLACK) this.fullmove++;
    this.side = them;
    a ^= SIDE_KEY_A;
    h ^= SIDE_KEY_B;
    this.hashA = a;
    this.hashB = h;
    this.keysA.push(a);
    this.keysB.push(h);
  }

  unmake(): void {
    const s = this.stack;
    const hashB = s.pop() as number;
    const hashA = s.pop() as number;
    const halfmove = s.pop() as number;
    const ep = s.pop() as number;
    const castling = s.pop() as number;
    const captured = s.pop() as number;
    const m = s.pop() as number;
    this.keysA.pop();
    this.keysB.pop();

    const from = m & 127;
    const to = (m >> 7) & 127;
    const promo = (m >> 14) & 7;
    const flags = (m >> 17) & 31;
    const b = this.board;
    const us = this.side ^ 8;
    this.side = us;
    if (us === BLACK) this.fullmove--;

    const placed = b[to];
    b[from] = promo ? us | PAWN : placed;
    b[to] = 0;
    if (flags & F_EP) b[to + (us === WHITE ? -16 : 16)] = captured;
    else b[to] = captured;
    if (flags & F_CASTLE) {
      const [rf, rt] = castleRookSquares(to);
      b[rf] = b[rt];
      b[rt] = 0;
    }
    if ((b[from] & 7) === KING) this.kings[us >> 3] = from;
    this.castling = castling;
    this.ep = ep;
    this.halfmove = halfmove;
    this.hashA = hashA;
    this.hashB = hashB;
  }

  /** Pass the turn (search "null move" heuristic). */
  makeNull(): void {
    this.stack.push(0, 0, this.castling, this.ep, this.halfmove, this.hashA, this.hashB);
    let a = this.hashA;
    let h = this.hashB;
    if (this.ep >= 0) {
      a ^= EP_KEYS_A[this.ep & 7];
      h ^= EP_KEYS_B[this.ep & 7];
    }
    this.ep = -1;
    this.side ^= 8;
    this.halfmove++;
    this.hashA = a ^ SIDE_KEY_A;
    this.hashB = h ^ SIDE_KEY_B;
    this.keysA.push(this.hashA);
    this.keysB.push(this.hashB);
  }

  unmakeNull(): void {
    const s = this.stack;
    this.hashB = s.pop() as number;
    this.hashA = s.pop() as number;
    this.halfmove = s.pop() as number;
    this.ep = s.pop() as number;
    this.castling = s.pop() as number;
    s.pop();
    s.pop();
    this.keysA.pop();
    this.keysB.pop();
    this.side ^= 8;
  }

  /** Number of earlier occurrences of the current position (same side to move). */
  repetitions(limitToHalfmove = true): number {
    const n = this.keysA.length - 1;
    const stop = limitToHalfmove ? Math.max(0, n - this.halfmove) : 0;
    let count = 0;
    for (let i = n - 2; i >= stop; i -= 2) {
      if (this.keysA[i] === this.hashA && this.keysB[i] === this.hashB) count++;
    }
    return count;
  }

  /** Does `color` have any piece other than pawns and king? */
  hasNonPawnMaterial(color: number): boolean {
    for (const sq of SQUARES) {
      const p = this.board[sq];
      if (p && (p & 8) === color && (p & 7) !== PAWN && (p & 7) !== KING) return true;
    }
    return false;
  }
}

function addPromotions(list: number[], from: number, to: number, flags: number): void {
  list.push(
    encodeMove(from, to, QUEEN, flags),
    encodeMove(from, to, ROOK, flags),
    encodeMove(from, to, BISHOP, flags),
    encodeMove(from, to, KNIGHT, flags),
  );
}

function castleRookSquares(kingTo: number): [number, number] {
  switch (kingTo) {
    case 6:
      return [7, 5];
    case 2:
      return [0, 3];
    case 118:
      return [119, 117];
    default:
      return [112, 115];
  }
}

export function moveToUci(m: number): string {
  const promo = movePromo(m);
  return squareName(moveFrom(m)) + squareName(moveTo(m)) + (promo ? " pnbrqk"[promo] : "");
}

/** Count leaf nodes of the legal move tree to `depth` (standard correctness test). */
export function perft(pos: Position, depth: number): number {
  if (depth === 0) return 1;
  let nodes = 0;
  for (const m of pos.generate()) {
    pos.make(m);
    if (!pos.leftKingInCheck()) nodes += depth === 1 ? 1 : perft(pos, depth - 1);
    pos.unmake();
  }
  return nodes;
}
