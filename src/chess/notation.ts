/**
 * Standard algebraic notation (SAN): writing moves ("Nf3", "exd5", "O-O", "e8=Q+") and
 * understanding moves typed (or, later, spoken) by a player.
 */
import {
  BISHOP,
  F_CAPTURE,
  F_CASTLE,
  fileOf,
  KING,
  KNIGHT,
  moveFlags,
  moveFrom,
  movePromo,
  moveTo,
  moveToUci,
  PAWN,
  parseSquare,
  pieceType,
  type Position,
  QUEEN,
  rankOf,
  ROOK,
  squareName,
} from "./position";

const LETTER = ["", "", "N", "B", "R", "Q", "K"];
export const PIECE_NAMES = ["", "pawn", "knight", "bishop", "rook", "queen", "king"];

/** SAN for a legal move in the current position. */
export function toSan(pos: Position, m: number, legal: number[] = pos.legalMoves()): string {
  const from = moveFrom(m);
  const to = moveTo(m);
  const flags = moveFlags(m);
  const type = pieceType(pos.board[from]);
  let san: string;
  if (flags & F_CASTLE) {
    san = fileOf(to) === 6 ? "O-O" : "O-O-O";
  } else {
    san = "";
    if (type === PAWN) {
      if (flags & F_CAPTURE) san += "abcdefgh"[fileOf(from)];
    } else {
      san += LETTER[type];
      const rivals = legal.filter(
        (o) => o !== m && moveTo(o) === to && pieceType(pos.board[moveFrom(o)]) === type && !movePromo(o),
      );
      if (rivals.length) {
        const sameFile = rivals.some((o) => fileOf(moveFrom(o)) === fileOf(from));
        const sameRank = rivals.some((o) => rankOf(moveFrom(o)) === rankOf(from));
        if (!sameFile) san += "abcdefgh"[fileOf(from)];
        else if (!sameRank) san += String(rankOf(from) + 1);
        else san += squareName(from);
      }
    }
    if (flags & F_CAPTURE) san += "x";
    san += squareName(to);
    const promo = movePromo(m);
    if (promo) san += "=" + LETTER[promo];
  }
  pos.make(m);
  if (pos.inCheck()) san += pos.legalMoves().length === 0 ? "#" : "+";
  pos.unmake();
  return san;
}

/** Human description, e.g. "knight from g1 to f3" (screen readers, voice feedback). */
export function describeMove(pos: Position, m: number): string {
  const type = pieceType(pos.board[moveFrom(m)]);
  if (moveFlags(m) & F_CASTLE) return fileOf(moveTo(m)) === 6 ? "castles kingside" : "castles queenside";
  const captured = pos.board[moveTo(m)];
  let text = `${PIECE_NAMES[type]} from ${squareName(moveFrom(m))} to ${squareName(moveTo(m))}`;
  if (moveFlags(m) & F_CAPTURE) text += captured ? `, captures ${PIECE_NAMES[pieceType(captured)]}` : ", captures en passant";
  if (movePromo(m)) text += `, promotes to ${PIECE_NAMES[movePromo(m)]}`;
  return text;
}

export type ParseResult =
  | { ok: true; move: number }
  | { ok: false; reason: "ambiguous"; candidates: number[] }
  | { ok: false; reason: "illegal" | "invalid"; message: string };

const strip = (s: string): string => s.replace(/[+#!?\s]/g, "").replace(/^0-0-0$/i, "O-O-O").replace(/^0-0$/i, "O-O");
const loose = (s: string): string => strip(s).replace(/[x=:-]/g, "").toLowerCase();

/**
 * Understand a typed move: SAN ("Nf3", "nxe5", "exd5", "e8=Q", "O-O", "0-0"), with or without
 * "x"/"+"/"=", in any letter case, or coordinates ("e2e4", "e2-e4", "e7e8q").
 */
export function parseMove(pos: Position, text: string, legal: number[] = pos.legalMoves()): ParseResult {
  const raw = strip(text);
  if (!raw) return { ok: false, reason: "invalid", message: "Type a move, e.g. e4, Nf3 or O-O" };

  // coordinates: e2e4, e2-e4, e7e8q
  const coord = /^([a-h][1-8])[-x]?([a-h][1-8])([qrbn])?$/i.exec(raw);
  if (coord) {
    const from = parseSquare(coord[1].toLowerCase());
    const to = parseSquare(coord[2].toLowerCase());
    const promo = coord[3] ? " pnbrqk".indexOf(coord[3].toLowerCase()) : 0;
    const matches = legal.filter((m) => moveFrom(m) === from && moveTo(m) === to && (!movePromo(m) || !promo || movePromo(m) === promo));
    if (matches.length === 1) return { ok: true, move: matches[0] };
    if (matches.length > 1) {
      const queen = matches.find((m) => movePromo(m) === QUEEN);
      return promo || !queen ? { ok: false, reason: "ambiguous", candidates: matches } : { ok: true, move: queen };
    }
  }

  // 1) exact SAN, e.g. "Bc4" (bishop) — case-sensitive, "x" optional
  const sans = legal.map((m) => strip(toSan(pos, m, legal)));
  const exact = legal.filter((_, i) => sans[i] === raw || sans[i].replace("x", "") === raw.replace("x", ""));
  if (exact.length === 1) return { ok: true, move: exact[0] };
  const looseKey = loose(raw);
  const castles = legal.filter((_, i) => sans[i].startsWith("O-O") && loose(sans[i]) === looseKey);
  if (castles.length === 1) return { ok: true, move: castles[0] };

  // 2) piece-wise matching: [piece][from-file][from-rank][x]to[=promo], any letter case.
  //    Partial input like "Ne4" with two knights able to reach e4 becomes "ambiguous", not "illegal".
  const sanParts = /^([NBRQK])?([a-h])?([1-8])?x?([a-h][1-8])=?([NBRQ])?$/i.exec(raw);
  if (!sanParts) {
    return { ok: false, reason: "invalid", message: `"${text}" isn't a chess move. Try e4, Nf3, exd5 or O-O.` };
  }
  const [, pieceLetter, fromFile, fromRank, target, promoLetter] = sanParts;
  const to = parseSquare(target.toLowerCase());
  const promo = promoLetter ? " pnbrqk".indexOf(promoLetter.toLowerCase()) : 0;
  // a lowercase "b" may mean the b-file (pawn "bxc5") or a bishop ("bc4"): try both readings
  const readings: { type: number; file?: string }[] = [];
  if (pieceLetter) {
    const type = " pnbrqk".indexOf(pieceLetter.toLowerCase());
    readings.push({ type, file: fromFile });
    if (pieceLetter === "b" && !fromFile) readings.push({ type: PAWN, file: "b" });
  } else {
    readings.push({ type: PAWN, file: fromFile });
  }
  const matches = new Set<number>();
  for (const reading of readings) {
    for (const m of legal) {
      if (moveTo(m) !== to || pieceType(pos.board[moveFrom(m)]) !== reading.type) continue;
      if (reading.file && "abcdefgh"[fileOf(moveFrom(m))] !== reading.file.toLowerCase()) continue;
      if (fromRank && rankOf(moveFrom(m)) + 1 !== Number(fromRank)) continue;
      if (promo && movePromo(m) !== promo) continue;
      if (!promo && movePromo(m) && movePromo(m) !== QUEEN) continue; // "e8" means "e8=Q"
      matches.add(m);
    }
  }
  const found = [...matches];
  if (found.length === 1) return { ok: true, move: found[0] };
  if (found.length > 1) return { ok: false, reason: "ambiguous", candidates: found };
  return { ok: false, reason: "illegal", message: `${raw} isn't legal here.` };
}

/** Convert UCI ("e2e4", "e7e8q") to a legal move, or -1. */
export function uciToMove(pos: Position, uci: string, legal: number[] = pos.legalMoves()): number {
  return legal.find((m) => moveToUci(m) === uci.toLowerCase()) ?? -1;
}

export const isPieceMove = (pos: Position, m: number, type: number): boolean => pieceType(pos.board[moveFrom(m)]) === type;
export { BISHOP, KING, KNIGHT, QUEEN, ROOK };
