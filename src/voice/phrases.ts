/**
 * Turn what the speech recognizer heard into a chess move or a command.
 *
 * Speech recognizers mishear chess words ("night two F three", "pawn to before", "rock takes
 * D eight"), so the transcript is normalized into tokens (pieces, files, ranks, "takes",
 * "castle", commands) and then matched against the LEGAL moves only: a mishearing can never
 * produce an illegal move, and when two moves fit ("knight to d2" with two knights) we ask.
 */
import {
  BISHOP,
  F_CASTLE,
  fileOf,
  KING,
  KNIGHT,
  moveFlags,
  moveFrom,
  movePromo,
  moveTo,
  PAWN,
  pieceType,
  type Position,
  QUEEN,
  rankOf,
  ROOK,
  square,
} from "../chess/position";

export type VoiceCommand = "undo" | "hint" | "flip" | "new-game" | "resign" | "cancel" | "yes" | "no";

export type VoiceIntent =
  | { kind: "move"; move: number }
  | { kind: "ambiguous"; candidates: number[] }
  | { kind: "command"; command: VoiceCommand }
  | { kind: "square"; square: number } // only a square: e.g. finish a move started with the mouse
  | { kind: "illegal"; message: string }
  | { kind: "unknown" };

type Token =
  | { t: "piece"; piece: number }
  | { t: "square"; square: number }
  | { t: "file"; file: number }
  | { t: "capture" }
  | { t: "castle" }
  | { t: "long" }
  | { t: "short" }
  | { t: "promote" };

const PIECE_WORDS: Record<string, number> = {};
const addWords = (words: string[], piece: number): void => words.forEach((w) => (PIECE_WORDS[w] = piece));
// "nine": Whisper often hears "knight to" as "9-2"
addWords(["knight", "knights", "night", "nights", "nite", "knite", "horse", "nine", "9", "nein"], KNIGHT);
addWords(["bishop", "bishops", "bish"], BISHOP);
addWords(["rook", "rooks", "rock", "rocks", "brook", "ruk", "roof", "route"], ROOK);
addWords(["queen", "queens", "quinn", "quean"], QUEEN);
addWords(["king", "kings", "kink"], KING);
addWords(["pawn", "pawns", "pon", "pond", "prawn", "porn", "paun", "pa"], PAWN);

const FILE_WORDS: Record<string, number> = {};
const files: string[][] = [
  ["a", "alpha", "ay", "eh"],
  ["b", "bee", "be", "bravo"],
  ["c", "see", "sea", "charlie", "si"],
  ["d", "dee", "delta", "de"],
  ["e", "echo", "ee"],
  ["f", "eff", "ef", "foxtrot"],
  ["g", "gee", "golf", "ji", "jee"],
  ["h", "aitch", "age", "hotel", "eich"],
];
files.forEach((words, f) => words.forEach((w) => (FILE_WORDS[w] = f)));

const RANK_WORDS: Record<string, number> = {};
const ranks: string[][] = [
  ["1", "one", "won", "first"],
  ["2", "two", "too", "second"],
  ["3", "three", "tree", "free", "third"],
  ["4", "four", "for", "fore", "forth", "fourth"],
  ["5", "five", "fife", "fifth"],
  ["6", "six", "sicks", "sixth"],
  ["7", "seven", "seventh"],
  ["8", "eight", "ate", "eighth"],
];
ranks.forEach((words, r) => words.forEach((w) => (RANK_WORDS[w] = r)));

// words that glue a square onto a letter, e.g. "before" = "b four", "deforest"... keep it small
const SPLIT_WORDS: Record<string, string[]> = {
  before: ["b", "4"],
  beef: ["b", "8"], // rarely, but harmless: only used if it produces a legal move
  seaforth: ["c", "4"],
  eat: ["e", "8"],
  esix: ["e", "6"],
};

const COMMANDS: [RegExp, VoiceCommand][] = [
  [/\b(undo|take ?back|go back|takeback)\b/, "undo"],
  [/\b(hint|help me|suggest|what should i (play|do))\b/, "hint"],
  [/\b(flip|rotate|turn) (the )?board\b|^flip$/, "flip"],
  [/\b(new game|restart|start over)\b/, "new-game"],
  [/\b(resign|i give up|give up)\b/, "resign"],
  [/^(cancel|never ?mind|stop|deselect|clear)$/, "cancel"],
  [/^(yes|yeah|yep|confirm|play it|do it|ok(ay)?|correct)$/, "yes"],
  [/^(no|nope|wrong|don'?t)$/, "no"],
];

/** Lowercase, drop punctuation, split letter+digit tokens, map the vocabulary. */
export function normalize(transcript: string): string {
  return transcript
    .toLowerCase()
    .replace(/[×]/g, " x ")
    .replace(/o-o-o|0-0-0/g, " castle long ")
    .replace(/o-o|0-0/g, " castle short ")
    .replace(/[.,!?;:"“”'’()[\]{}]/g, " ")
    .replace(/[-_/]/g, " ")
    .replace(/(\d)(?=[a-z\d])/g, "$1 ") // "92f3" → "9 2 f3", "f3e5" → "f3 e5"
    .replace(/\s+/g, " ")
    .trim();
}

// words that carry no chess meaning ("two"/"too" are a misheard "to")
const FILLER = new Set(["to", "two", "too", "2", "the", "a", "an", "my", "move", "moves", "play", "plays", "go", "goes", "on", "at", "onto", "please", "and", "then", "um", "uh", "ok", "okay", "from", "square", "with", "i", "ill", "will", "lets", "let", "me", "side", "now", "there", "it", "is", "of", "for", "so"]);

/** Chess tokens, plus how many words were not understood (a sign the transcript is unreliable). */
function tokenize(text: string): { tokens: Token[]; unknown: number } {
  const words = text.split(" ").flatMap((w) => SPLIT_WORDS[w] ?? [w]);
  const tokens: Token[] = [];
  let unknown = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const next = words[i + 1];
    const sq = /^([a-h])([1-8])$/.exec(w);
    if (sq) {
      tokens.push({ t: "square", square: square(sq[1].charCodeAt(0) - 97, Number(sq[2]) - 1) });
      continue;
    }
    if (w in FILE_WORDS && next !== undefined) {
      // a file word followed by a rank word is a square: "e four", "f to" (= f2, if nothing follows)
      const isTo = next === "to" && !(words[i + 2] && (words[i + 2] in FILE_WORDS || /^[a-h][1-8]$/.test(words[i + 2])));
      if (next in RANK_WORDS || isTo) {
        tokens.push({ t: "square", square: square(FILE_WORDS[w], isTo ? 1 : RANK_WORDS[next]) });
        i++;
        continue;
      }
    }
    if (w in PIECE_WORDS) tokens.push({ t: "piece", piece: PIECE_WORDS[w] });
    else if (["takes", "take", "captures", "capture", "x", "by", "eats"].includes(w)) tokens.push({ t: "capture" });
    else if (["castle", "castles", "castling"].includes(w)) tokens.push({ t: "castle" });
    else if (["long", "queenside"].includes(w) || (w === "queen" && next === "side")) tokens.push({ t: "long" });
    else if (["short", "kingside"].includes(w)) tokens.push({ t: "short" });
    else if (["promote", "promotes", "promoting", "promotion", "equals", "becomes"].includes(w)) tokens.push({ t: "promote" });
    else if (w in FILE_WORDS && w.length === 1) tokens.push({ t: "file", file: FILE_WORDS[w] });
    else if (!FILLER.has(w)) unknown++;
  }
  return { tokens, unknown };
}

/**
 * Interpret a transcript (try each alternative the recognizer offers, best first).
 * `selected` is the square currently picked up with the mouse/keyboard, if any.
 */
export function interpret(alternatives: string[], pos: Position, legal: number[], selected: number | null = null): VoiceIntent {
  let best: VoiceIntent = { kind: "unknown" };
  for (const alt of alternatives) {
    const intent = interpretOne(alt, pos, legal, selected);
    if (intent.kind === "move" || intent.kind === "command") return intent;
    if (rank(intent) > rank(best)) best = intent;
  }
  return best;
}

const rank = (i: VoiceIntent): number => ({ unknown: 0, illegal: 1, square: 2, ambiguous: 3, command: 4, move: 5 })[i.kind];

function interpretOne(transcript: string, pos: Position, legal: number[], selected: number | null): VoiceIntent {
  const text = normalize(transcript);
  if (!text) return { kind: "unknown" };
  for (const [re, command] of COMMANDS) if (re.test(text)) return { kind: "command", command };

  const words = text.split(" ");
  const { tokens, unknown } = tokenize(text);
  if (!tokens.length) return { kind: "unknown" };

  // castling: "castle", "castles kingside", "castle long", "queen side castle"
  if (tokens.some((t) => t.t === "castle") || (words.includes("side") && (words.includes("king") || words.includes("queen")))) {
    const long = tokens.some((t) => t.t === "long") || /queen ?side/.test(text);
    const short = tokens.some((t) => t.t === "short") || /king ?side/.test(text);
    const castles = legal.filter((m) => moveFlags(m) & F_CASTLE);
    const wanted = castles.filter((m) => (long ? fileOf(moveTo(m)) === 2 : short ? fileOf(moveTo(m)) === 6 : true));
    if (wanted.length === 1) return { kind: "move", move: wanted[0] };
    if (wanted.length > 1) return { kind: "ambiguous", candidates: wanted };
    return { kind: "illegal", message: "Castling isn't possible right now." };
  }

  const squares = tokens.filter((t) => t.t === "square").map((t) => (t as { square: number }).square);
  const pieceTokens = tokens.map((t, i) => ({ t, i })).filter((x) => x.t.t === "piece");
  const capture = tokens.some((t) => t.t === "capture");
  const destIndex = tokens.findIndex((t) => t.t === "square" && (t as { square: number }).square === squares.at(-1));

  if (!squares.length) {
    // "bishop takes queen": captures named by piece
    if (pieceTokens.length >= 2 && capture) {
      const mover = (pieceTokens[0].t as { piece: number }).piece;
      const victim = (pieceTokens[1].t as { piece: number }).piece;
      return pick(legal.filter((m) => pieceType(pos.board[moveFrom(m)]) === mover && pieceType(pos.board[moveTo(m)]) === victim && !movePromo(m)), "No such capture.");
    }
    return { kind: "unknown" };
  }

  const to = squares.at(-1) as number;
  const from = squares.length >= 2 ? squares.at(-2) : undefined;
  // the moving piece is named before the destination; a piece named after it is a promotion
  const moverToken = pieceTokens.find((x) => x.i < destIndex);
  const promoToken = pieceTokens.find((x) => x.i > destIndex);
  const mover = moverToken ? (moverToken.t as { piece: number }).piece : undefined;
  const promo = promoToken ? (promoToken.t as { piece: number }).piece : undefined;
  // A lone letter names the moving piece's file: "e takes d5" (pawn) or "knight b to d2".
  // Only then — recognizers often write "A knight to F3", where "a" is just the article.
  const fileIndex = tokens.findIndex((t, i) => t.t === "file" && i < destIndex && (moverToken ? i > moverToken.i : true));
  const fileToken = fileIndex >= 0 ? (tokens[fileIndex] as { file: number }) : undefined;

  let candidates = legal.filter((m) => moveTo(m) === to);
  if (from !== undefined) candidates = candidates.filter((m) => moveFrom(m) === from);
  if (mover !== undefined) candidates = candidates.filter((m) => pieceType(pos.board[moveFrom(m)]) === mover);
  if (fileToken) candidates = candidates.filter((m) => fileOf(moveFrom(m)) === fileToken.file);
  if (capture) {
    const isCapture = (m: number): boolean =>
      pos.board[moveTo(m)] !== 0 || (pieceType(pos.board[moveFrom(m)]) === PAWN && fileOf(moveFrom(m)) !== fileOf(moveTo(m)));
    const captures = candidates.filter(isCapture);
    if (captures.length) candidates = captures;
  }
  candidates = candidates.filter((m) => !movePromo(m) || movePromo(m) === (promo && promo !== PAWN && promo !== KING ? promo : QUEEN));

  if (mover === undefined && from === undefined && !fileToken) {
    // Only a square was said ("f3"). If a piece is picked up, finish its move; else prefer a pawn
    // move to that square (like written notation), otherwise any piece that can go there.
    if (selected !== null) return { kind: "square", square: to };
    // ...unless some words weren't understood: then the piece name may have been misheard
    // ("nine to F3"), so if several pieces can go there, ask instead of guessing.
    const pawnMoves = candidates.filter((m) => pieceType(pos.board[moveFrom(m)]) === PAWN);
    if (pawnMoves.length && unknown === 0) candidates = pawnMoves;
  }
  return pick(candidates, `${spoken(mover)} can't go to ${"abcdefgh"[fileOf(to)]}${rankOf(to) + 1}.`);
}

function pick(candidates: number[], illegalMessage: string): VoiceIntent {
  if (candidates.length === 1) return { kind: "move", move: candidates[0] };
  if (candidates.length > 1) return { kind: "ambiguous", candidates };
  return { kind: "illegal", message: illegalMessage };
}

const spoken = (piece?: number): string => (piece ? ["", "A pawn", "A knight", "A bishop", "A rook", "The queen", "The king"][piece] : "Nothing");

/** How the AI's move is read aloud: "knight to f6", "pawn takes d5, check". */
export function moveToSpeech(pos: Position, m: number, san: string): string {
  if (moveFlags(m) & F_CASTLE) return fileOf(moveTo(m)) === 6 ? "castles king side" : "castles queen side";
  const name = ["", "pawn", "knight", "bishop", "rook", "queen", "king"][pieceType(pos.board[moveFrom(m)])];
  const dest = `${"abcdefgh"[fileOf(moveTo(m))].toUpperCase()} ${rankOf(moveTo(m)) + 1}`;
  let text = `${name} ${san.includes("x") ? "takes" : "to"} ${dest}`;
  if (movePromo(m)) text += `, promotes to ${["", "", "knight", "bishop", "rook", "queen"][movePromo(m)]}`;
  if (san.endsWith("#")) text += ", checkmate";
  else if (san.endsWith("+")) text += ", check";
  return text;
}
