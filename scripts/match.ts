/**
 * Let the difficulty levels play each other to check that they really differ in strength.
 *
 *   npm run match                  (4 games per pairing, colours alternate)
 *   npm run match -- 10 500        (10 games per pairing, Advanced thinks 500 ms per move)
 */
import { Game } from "../src/chess/game";
import { chooseMove, type Level, seededRng } from "../src/engine/levels";
import { Searcher } from "../src/engine/search";

const GAMES = Number(process.argv[2] ?? 4);
const ADVANCED_MS = Number(process.argv[3] ?? 250);
const MAX_PLIES = 240;

function playGame(white: Level, black: Level, seed: number): "white" | "black" | "draw" {
  const game = new Game();
  const engines = { white: new Searcher(18), black: new Searcher(18) };
  const rng = seededRng(seed);
  while (game.moves.length < MAX_PLIES) {
    const outcome = game.outcome();
    if (outcome) return outcome.winner ?? "draw";
    const side = game.turn;
    const level = side === "white" ? white : black;
    const r = chooseMove(game.pos, level, engines[side], rng, ADVANCED_MS);
    game.play(r.move);
  }
  return "draw"; // adjudicated: too long
}

const pairings: [Level, Level][] = [
  ["intermediate", "beginner"],
  ["advanced", "beginner"],
  ["advanced", "intermediate"],
];

for (const [strong, weak] of pairings) {
  const score = { strong: 0, weak: 0, draw: 0 };
  const started = Date.now();
  for (let g = 0; g < GAMES; g++) {
    const strongIsWhite = g % 2 === 0;
    const result = strongIsWhite ? playGame(strong, weak, 1000 + g) : playGame(weak, strong, 1000 + g);
    if (result === "draw") score.draw++;
    else if ((result === "white") === strongIsWhite) score.strong++;
    else score.weak++;
  }
  const points = score.strong + score.draw / 2;
  console.log(
    `${strong.padEnd(12)} vs ${weak.padEnd(12)}  ${score.strong} wins, ${score.draw} draws, ${score.weak} losses` +
      `  → ${points}/${GAMES} for ${strong}  (${Math.round((Date.now() - started) / 1000)} s)`,
  );
}
