/** Original piece artwork (simple flat SVG shapes), returned as CSS data-URI backgrounds. */
import { BISHOP, KING, KNIGHT, PAWN, QUEEN, ROOK, WHITE } from "../chess/position";

const BASE = `<rect x="22" y="80" width="56" height="10" rx="3"/>`;
const BODY = `<path d="M36 66 C36 72 32 76 30 80 H70 C68 76 64 72 64 66 Z"/>`;

const SHAPES: Record<number, (accent: string) => string> = {
  [PAWN]: () =>
    `<circle cx="50" cy="30" r="12"/><rect x="39" y="43" width="22" height="7" rx="3"/>` +
    `<path d="M41 50 C40 62 34 72 30 80 H70 C66 72 60 62 59 50 Z"/>${BASE}`,
  [ROOK]: () =>
    `<path d="M27 20 H38 V27 H45 V20 H55 V27 H62 V20 H73 V38 H27 Z"/>` +
    `<rect x="30" y="37" width="40" height="7" rx="2"/><path d="M34 44 H66 L68 76 H32 Z"/>` +
    `<rect x="27" y="74" width="46" height="7" rx="3"/>${BASE}`,
  [KNIGHT]: (accent) =>
    `<path d="M30 80 H72 C72 61 70 45 62 33 C58 27 54 23 48 21 L46 12 L40 20 C32 24 26 34 24 44 ` +
    `C23 51 28 55 34 51 L41 46 C43 53 39 59 35 63 C31 68 30 74 30 80 Z"/>` +
    `<circle cx="43" cy="31" r="2.8" fill="${accent}" stroke="none"/>` +
    `<path d="M53 26 C60 34 64 46 64 60" fill="none" stroke="${accent}" stroke-width="2.4" opacity=".55"/>${BASE}`,
  [BISHOP]: (accent) =>
    `<circle cx="50" cy="15" r="5.5"/><path d="M50 21 C36 33 34 47 38 58 H62 C66 47 64 33 50 21 Z"/>` +
    `<path d="M55 30 L46 43" stroke="${accent}" stroke-width="3" fill="none" stroke-linecap="round"/>` +
    `<rect x="35" y="58" width="30" height="7" rx="3"/><path d="M39 65 C39 72 35 76 32 80 H68 C65 76 61 72 61 65 Z"/>${BASE}`,
  [QUEEN]: () =>
    `<path d="M24 32 L34 60 H66 L76 32 L64 46 L60 24 L55 42 L50 17 L45 42 L40 24 L36 46 Z"/>` +
    `<circle cx="24" cy="30" r="4.5"/><circle cx="40" cy="22" r="4.5"/><circle cx="50" cy="14" r="4.5"/>` +
    `<circle cx="60" cy="22" r="4.5"/><circle cx="76" cy="30" r="4.5"/>` +
    `<rect x="32" y="59" width="36" height="7" rx="3"/>${BODY}${BASE}`,
  [KING]: () =>
    `<rect x="46.5" y="5" width="7" height="20" rx="1.5"/><rect x="40" y="10.5" width="20" height="7" rx="1.5"/>` +
    `<path d="M29 41 C29 29 40 25 50 31 C60 25 71 29 71 41 C71 51 63 56 63 60 H37 C37 56 29 51 29 41 Z"/>` +
    `<rect x="33" y="59" width="34" height="7" rx="3"/>${BODY}${BASE}`,
};

const cache = new Map<string, string>();

/** CSS `url(...)` for a piece of `type` and `color` (WHITE / BLACK). */
export function pieceImage(type: number, color: number): string {
  const key = `${type}-${color}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const white = color === WHITE;
  const fill = white ? "#fbf8f0" : "#2b2e35";
  const stroke = white ? "#24262b" : "#0c0d10";
  const accent = white ? "#24262b" : "#e9e4d6";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">` +
    `<g fill="${fill}" stroke="${stroke}" stroke-width="3" stroke-linejoin="round">${SHAPES[type](accent)}</g></svg>`;
  const url = `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`;
  cache.set(key, url);
  return url;
}
