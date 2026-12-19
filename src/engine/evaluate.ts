/**
 * Position evaluation in centipawns (100 = one pawn), from the side to move's point of view.
 *
 * Material + piece-square tables (where pieces like to stand), blended between middlegame and
 * endgame by how much material is left ("tapered" eval), plus a few cheap pawn/piece terms:
 * bishop pair, doubled / isolated / passed pawns, rooks on open files.
 */
import { BISHOP, KING, KNIGHT, PAWN, type Position, QUEEN, ROOK, SQUARES, WHITE } from "../chess/position";

export const PIECE_VALUE = [0, 100, 320, 330, 500, 900, 0];

// Tables are written as seen from White, rank 8 at the top (index 0 = a8).
// prettier-ignore
const PAWN_MG = [
   0,  0,  0,  0,  0,  0,  0,  0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
   5,  5, 10, 25, 25, 10,  5,  5,
   0,  0,  0, 22, 22,  0,  0,  0,
   5, -5,-10,  0,  0,-10, -5,  5,
   5, 10, 10,-22,-22, 10, 10,  5,
   0,  0,  0,  0,  0,  0,  0,  0,
];
// prettier-ignore
const PAWN_EG = [
   0,  0,  0,  0,  0,  0,  0,  0,
  90, 90, 90, 90, 90, 90, 90, 90,
  55, 55, 55, 55, 55, 55, 55, 55,
  30, 30, 30, 30, 30, 30, 30, 30,
  15, 15, 15, 15, 15, 15, 15, 15,
   5,  5,  5,  5,  5,  5,  5,  5,
   0,  0,  0,  0,  0,  0,  0,  0,
   0,  0,  0,  0,  0,  0,  0,  0,
];
// prettier-ignore
const KNIGHT_T = [
  -50,-40,-30,-30,-30,-30,-40,-50,
  -40,-20,  0,  0,  0,  0,-20,-40,
  -30,  0, 10, 15, 15, 10,  0,-30,
  -30,  5, 15, 20, 20, 15,  5,-30,
  -30,  0, 15, 20, 20, 15,  0,-30,
  -30,  5, 10, 15, 15, 10,  5,-30,
  -40,-20,  0,  5,  5,  0,-20,-40,
  -50,-40,-30,-30,-30,-30,-40,-50,
];
// prettier-ignore
const BISHOP_T = [
  -20,-10,-10,-10,-10,-10,-10,-20,
  -10,  0,  0,  0,  0,  0,  0,-10,
  -10,  0,  5, 10, 10,  5,  0,-10,
  -10,  5,  5, 10, 10,  5,  5,-10,
  -10,  0, 10, 10, 10, 10,  0,-10,
  -10, 10, 10, 10, 10, 10, 10,-10,
  -10,  5,  0,  0,  0,  0,  5,-10,
  -20,-10,-10,-10,-10,-10,-10,-20,
];
// prettier-ignore
const ROOK_T = [
   0,  0,  0,  0,  0,  0,  0,  0,
   5, 10, 10, 10, 10, 10, 10,  5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
   0,  0,  0,  5,  5,  0,  0,  0,
];
// prettier-ignore
const QUEEN_T = [
  -20,-10,-10, -5, -5,-10,-10,-20,
  -10,  0,  0,  0,  0,  0,  0,-10,
  -10,  0,  5,  5,  5,  5,  0,-10,
   -5,  0,  5,  5,  5,  5,  0, -5,
    0,  0,  5,  5,  5,  5,  0, -5,
  -10,  5,  5,  5,  5,  5,  0,-10,
  -10,  0,  5,  0,  0,  0,  0,-10,
  -20,-10,-10, -5, -5,-10,-10,-20,
];
// prettier-ignore
const KING_MG = [
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -20,-30,-30,-40,-40,-30,-30,-20,
  -10,-20,-20,-20,-20,-20,-20,-10,
   20, 20,  0,  0,  0,  0, 20, 20,
   20, 30, 10,  0,  0, 10, 30, 20,
];
// prettier-ignore
const KING_EG = [
  -50,-40,-30,-20,-20,-30,-40,-50,
  -30,-20,-10,  0,  0,-10,-20,-30,
  -30,-10, 20, 30, 30, 20,-10,-30,
  -30,-10, 30, 40, 40, 30,-10,-30,
  -30,-10, 30, 40, 40, 30,-10,-30,
  -30,-10, 20, 30, 30, 20,-10,-30,
  -30,-30,  0,  0,  0,  0,-30,-30,
  -50,-30,-30,-30,-30,-30,-30,-50,
];

const MG_TABLES = [[], PAWN_MG, KNIGHT_T, BISHOP_T, ROOK_T, QUEEN_T, KING_MG];
const EG_TABLES = [[], PAWN_EG, KNIGHT_T, BISHOP_T, ROOK_T, QUEEN_T, KING_EG];
const PHASE_WEIGHT = [0, 0, 1, 1, 2, 4, 0]; // full middlegame = 24

const PASSED_BONUS = [0, 10, 15, 25, 45, 75, 115, 0]; // by relative rank

/** Index into a White-oriented table for a piece of `color` on 0x88 square `sq`. */
const tableIndex = (sq: number, color: number): number => {
  const file = sq & 7;
  const rank = sq >> 4;
  return color === WHITE ? (7 - rank) * 8 + file : rank * 8 + file;
};

const pawnFiles = [new Int8Array(8), new Int8Array(8)];
const pawnMinRank = [new Int8Array(8), new Int8Array(8)]; // most advanced, by side
const pawnMaxRank = [new Int8Array(8), new Int8Array(8)];

export function evaluate(pos: Position): number {
  const b = pos.board;
  let mg = 0;
  let eg = 0;
  let phase = 0;
  const bishops = [0, 0];
  for (let c = 0; c < 2; c++) {
    pawnFiles[c].fill(0);
    pawnMinRank[c].fill(8);
    pawnMaxRank[c].fill(-1);
  }

  for (const sq of SQUARES) {
    const p = b[sq];
    if (!p) continue;
    const type = p & 7;
    const color = p & 8;
    const sign = color === WHITE ? 1 : -1;
    const idx = tableIndex(sq, color);
    mg += sign * (PIECE_VALUE[type] + MG_TABLES[type][idx]);
    eg += sign * (PIECE_VALUE[type] + EG_TABLES[type][idx]);
    phase += PHASE_WEIGHT[type];
    if (type === BISHOP) bishops[color >> 3]++;
    if (type === PAWN) {
      const c = color >> 3;
      const f = sq & 7;
      const r = sq >> 4;
      pawnFiles[c][f]++;
      if (r < pawnMinRank[c][f]) pawnMinRank[c][f] = r;
      if (r > pawnMaxRank[c][f]) pawnMaxRank[c][f] = r;
    }
  }

  // bishop pair
  if (bishops[0] >= 2) {
    mg += 30;
    eg += 45;
  }
  if (bishops[1] >= 2) {
    mg -= 30;
    eg -= 45;
  }

  // pawn structure
  for (let c = 0; c < 2; c++) {
    const sign = c === 0 ? 1 : -1;
    const files = pawnFiles[c];
    const enemy = c ^ 1;
    for (let f = 0; f < 8; f++) {
      const n = files[f];
      if (!n) continue;
      if (n > 1) {
        mg -= sign * 12 * (n - 1);
        eg -= sign * 20 * (n - 1);
      }
      const left = f > 0 ? files[f - 1] : 0;
      const right = f < 7 ? files[f + 1] : 0;
      if (!left && !right) {
        mg -= sign * 10;
        eg -= sign * 15;
      }
      // passed pawn: no enemy pawn ahead on this or adjacent files
      const front = c === 0 ? pawnMaxRank[0][f] : pawnMinRank[1][f];
      let passed = true;
      for (let ff = Math.max(0, f - 1); ff <= Math.min(7, f + 1) && passed; ff++) {
        if (!pawnFiles[enemy][ff]) continue;
        if (c === 0 && pawnMaxRank[1][ff] > front) passed = false;
        if (c === 1 && pawnMinRank[0][ff] < front) passed = false;
      }
      if (passed) {
        const relRank = c === 0 ? front : 7 - front;
        mg += sign * PASSED_BONUS[relRank] * 0.5;
        eg += sign * PASSED_BONUS[relRank];
      }
    }
  }

  // rooks on open / half-open files
  for (const sq of SQUARES) {
    const p = b[sq];
    if ((p & 7) !== ROOK) continue;
    const c = (p & 8) >> 3;
    const f = sq & 7;
    const sign = c === 0 ? 1 : -1;
    if (!pawnFiles[c][f]) mg += sign * (pawnFiles[c ^ 1][f] ? 10 : 20);
  }

  const ph = Math.min(phase, 24);
  const score = (mg * ph + eg * (24 - ph)) / 24;
  return Math.round(pos.side === WHITE ? score : -score);
}

/** Material only, from White's point of view (for the UI's material balance). */
export function materialBalance(pos: Position): number {
  let total = 0;
  for (const sq of SQUARES) {
    const p = pos.board[sq];
    if (p && (p & 7) !== KING) total += ((p & 8) === WHITE ? 1 : -1) * PIECE_VALUE[p & 7];
  }
  return total;
}

export { KNIGHT, QUEEN };
