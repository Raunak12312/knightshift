/**
 * End-to-end check in a real browser: plays moves with the mouse (click and drag), the keyboard
 * and the typed-move box, waits for AI replies, tests undo / hint / flip / promotion / checkmate,
 * fails on any browser error, and saves screenshots to e2e-screenshots/.
 *
 *   npm run build && npm run e2e            (uses the installed Microsoft Edge or Chrome)
 *
 * The built files in dist/ are served to the browser by Playwright's request routing, so no web
 * server is started.
 */
import { readFile, mkdir } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";

const DIST = resolve("dist");
const SHOTS = resolve("e2e-screenshots");
const ORIGIN = "http://knightshift.test";
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".map": "application/json", ".svg": "image/svg+xml" };

let failures = 0;
function check(ok: boolean, what: string): void {
  console.log(`${ok ? "  ✓" : "  ✗"} ${what}`);
  if (!ok) failures++;
}

async function movesPlayed(page: Page): Promise<number> {
  return page.locator("#moveList .mv").evaluateAll((els) => els.filter((e) => e.textContent && e.textContent !== "…").length);
}

async function waitForMoves(page: Page, n: number): Promise<void> {
  await page.waitForFunction(
    (count) => [...document.querySelectorAll("#moveList .mv")].filter((e) => e.textContent && e.textContent !== "…").length >= count,
    n,
    { timeout: 20_000 },
  );
  await page.waitForFunction(() => (document.getElementById("thinking") as HTMLElement).hidden, null, { timeout: 20_000 });
}

const sq = (page: Page, name: string) => page.locator(`#board [data-square="${name}"]`);

async function startNewGame(page: Page, level: string, color: string): Promise<void> {
  if (!(await page.locator("#newGameDialog[open]").count())) await page.click("#btnNew");
  await page.locator(`#newGameDialog label:has(input[value="${level}"])`).click();
  await page.locator(`#newGameDialog label:has(input[value="${color}"])`).click();
  await page.click("#newGameStart");
  await page.waitForFunction(() => !document.querySelector("dialog[open]"));
}

async function main(): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  const browser = await chromium
    .launch({ channel: "msedge", headless: true })
    .catch(() => chromium.launch({ channel: "chrome", headless: true }));
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
  await context.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = join(DIST, path === "/" ? "index.html" : decodeURIComponent(path));
    try {
      await route.fulfill({ body: await readFile(file), contentType: TYPES[extname(file)] ?? "application/octet-stream" });
    } catch {
      await route.fulfill({ status: 404, body: "not found" });
    }
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  console.log("first visit");
  await page.goto(`${ORIGIN}/index.html`);
  check(await page.locator("#newGameDialog[open]").isVisible(), "new-game dialog opens on first visit");
  await page.screenshot({ path: join(SHOTS, "1-new-game-dialog.png") });
  await startNewGame(page, "intermediate", "white");
  check((await page.locator("#board .piece").count()) === 32, "32 pieces on the board");

  console.log("mouse: click-click");
  await sq(page, "e2").click();
  check((await page.locator("#board .sq.target").count()) === 2, "e2 pawn shows 2 target squares");
  await sq(page, "e4").click();
  await waitForMoves(page, 2);
  check((await movesPlayed(page)) === 2, "AI replied to 1. e4");

  console.log("typed move");
  await page.fill("#moveInput", "Nf3");
  await page.press("#moveInput", "Enter");
  await waitForMoves(page, 4);
  check((await movesPlayed(page)) === 4, "typed Nf3 played and AI replied");
  await page.fill("#moveInput", "Qh8");
  await page.press("#moveInput", "Enter");
  check((await page.locator("#inputMsg.error").count()) === 1, "illegal typed move shows an error");
  await page.fill("#moveInput", "");

  console.log("mouse: drag and drop");
  const from = await sq(page, "f1").boundingBox();
  const to = await sq(page, "c4").boundingBox();
  const fen = () => page.evaluate(() => JSON.parse(localStorage.getItem("knightshift.game.v1") ?? "{}").moves as string[]);
  const canBishop = (await page.locator('#board [data-square="e2"] .piece').count()) === 0;
  if (from && to && canBishop) {
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 30, from.y + 10, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    await waitForMoves(page, 6).catch(() => undefined);
    check((await fen()).includes("f1c4"), "drag and drop played Bf1-c4");
  }

  console.log("keyboard");
  await page.focus("#board");
  const before = await movesPlayed(page);
  // walk the cursor from wherever it is (the last clicked square) to d2, pick up, go to d3, drop
  const goTo = async (target: string): Promise<void> => {
    const at = (await page.locator("#board .sq.cursor").getAttribute("data-square")) ?? "e2";
    const df = target.charCodeAt(0) - at.charCodeAt(0);
    const dr = Number(target[1]) - Number(at[1]);
    for (let i = 0; i < Math.abs(df); i++) await page.keyboard.press(df > 0 ? "ArrowRight" : "ArrowLeft");
    for (let i = 0; i < Math.abs(dr); i++) await page.keyboard.press(dr > 0 ? "ArrowUp" : "ArrowDown");
  };
  await goTo("d2");
  await page.keyboard.press("Enter");
  await goTo("d3");
  await page.keyboard.press("Enter");
  await waitForMoves(page, before + 2).catch(() => undefined);
  check((await fen()).includes("d2d3") && (await movesPlayed(page)) === before + 2, "keyboard: arrows + Enter played d2-d3, AI replied");

  console.log("hint, undo, flip");
  await page.keyboard.press("h");
  await page.waitForSelector("#arrowLayer line", { timeout: 10_000 }).catch(() => undefined);
  check((await page.locator("#arrowLayer line").count()) === 1, "hint draws an arrow");
  await page.screenshot({ path: join(SHOTS, "2-game-with-hint.png") });
  const n = await movesPlayed(page);
  await page.click("#btnUndo");
  check((await movesPlayed(page)) === n - 2, "undo takes back your move and the AI's reply");
  await page.click("#btnFlip");
  check((await page.locator("#board > div").first().getAttribute("data-square")) === "h1", "flip puts h1 top-left");
  await page.click("#btnFlip");

  console.log("auto-save / resume");
  const saved = await movesPlayed(page);
  await page.reload();
  await page.waitForSelector("#board .piece");
  check((await movesPlayed(page)) === saved, "game restored after reload");

  console.log("promotion");
  await page.evaluate(() =>
    localStorage.setItem("knightshift.game.v1", JSON.stringify({ startFen: "8/P5k1/8/8/8/8/6K1/8 w - - 0 1", moves: [], level: "beginner", playerColor: "white", flipped: false, outcome: null })),
  );
  await page.reload();
  await sq(page, "a7").click();
  await sq(page, "a8").click();
  check(await page.locator("#promoDialog[open]").isVisible(), "promotion picker opens");
  await page.screenshot({ path: join(SHOTS, "3-promotion.png") });
  await page.locator("#promoOptions button").first().click();
  await waitForMoves(page, 2);
  check((await page.locator("#moveList .mv").first().textContent())?.startsWith("a8=Q") ?? false, "pawn promoted to a queen");
  check((await page.locator("#playerTop .caps i").count()) === 0, "no phantom captured pieces in a custom start position");

  console.log("checkmate");
  await page.evaluate(() =>
    localStorage.setItem("knightshift.game.v1", JSON.stringify({ startFen: "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", moves: [], level: "advanced", playerColor: "white", flipped: false, outcome: null })),
  );
  await page.reload();
  await page.fill("#moveInput", "Ra8");
  await page.press("#moveInput", "Enter");
  await page.waitForSelector("#resultDialog[open]", { timeout: 5000 }).catch(() => undefined);
  check((await page.locator("#resultTitle").textContent()) === "You win!", "checkmate shows 'You win!'");
  await page.screenshot({ path: join(SHOTS, "4-checkmate.png") });
  await page.click("#resultClose");

  console.log("voice (simulated speech: the same path a Whisper transcript takes)");
  const hear = (...said: string[]) => page.evaluate((s) => (window as unknown as { knightshift: { hear(...a: string[]): void } }).knightshift.hear(...s), said);
  await page.evaluate(() => {
    localStorage.removeItem("knightshift.game.v1");
    localStorage.setItem("knightshift.settings.v1", JSON.stringify({ level: "beginner", colorChoice: "white" }));
  });
  await page.goto(`${ORIGIN}/index.html?voicetest`);
  await page.click("#newGameStart");
  check((await page.locator("#btnVoice").getAttribute("aria-pressed")) === "false", "voice is off until you turn it on");
  await hear("Night to F3.");
  await waitForMoves(page, 2);
  check((await fen())[0] === "g1f3", "said 'Night to F3' (misheard knight) → Nf3, AI replied");
  check((await page.locator("#voiceHeard").textContent())?.includes("Nf3") ?? false, "'heard' chip shows the transcript and the move");
  await hear("pawn to D for");
  await waitForMoves(page, 4);
  check((await fen())[2] === "d2d4", "said 'pawn to D for' → d4");
  await hear("what a lovely day");
  check((await movesPlayed(page)) === 4 && ((await page.locator("#voiceHeard").textContent())?.includes("not a move") ?? false), "small talk is ignored, with a gentle message");
  await hear("take back");
  check((await movesPlayed(page)) === 2, "said 'take back' → undo");
  await sq(page, "e2").click();
  await hear("E4");
  await waitForMoves(page, 4);
  check((await fen())[2] === "e2e4", "mixed input: clicked the e2 pawn, then said 'E4'");
  await hear("flip the board");
  check((await page.locator("#board > div").first().getAttribute("data-square")) === "h1", "said 'flip the board' → board flipped");
  await hear("I resign");
  check(await page.locator("#confirmDialog[open]").isVisible(), "said 'I resign' → asks for confirmation");
  await hear("no");
  check(!(await page.locator("#confirmDialog[open]").count()) && !(await page.locator("#resultDialog[open]").count()), "said 'no' → keeps playing");
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("knightshift.settings.v1") ?? "{}");
    localStorage.setItem("knightshift.settings.v1", JSON.stringify({ ...s, voiceConfirm: true }));
  });
  await page.reload();
  await page.waitForSelector("#board .piece");
  const m0 = await movesPlayed(page);
  await hear("knight c3");
  check((await movesPlayed(page)) === m0 && ((await page.locator("#voiceConfirmText").textContent())?.includes("Nc3") ?? false), "confirm mode: asks 'Play Nc3?' first");
  await hear("yes");
  await waitForMoves(page, m0 + 2);
  check((await fen())[m0] === "b1c3", "said 'yes' → Nc3 played");

  console.log("playing Black, dark mode, phone layout");
  await startNewGame(page, "beginner", "black");
  await waitForMoves(page, 1);
  check((await movesPlayed(page)) === 1, "as Black, the AI (White) moves first");
  check((await page.locator("#board > div").first().getAttribute("data-square")) === "h1", "board is flipped for Black");
  check(!(await page.locator("#status").textContent())?.includes("Welcome back"), "no stale 'welcome back' note in a new game");
  check(await page.locator("#thinking").isHidden(), "'AI is thinking' badge hidden on your turn");
  await page.click("#btnTheme");
  await page.screenshot({ path: join(SHOTS, "5-black-dark-mode.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check(!overflow, "no horizontal scrolling on a 390px phone screen");
  await page.screenshot({ path: join(SHOTS, "6-phone.png"), fullPage: true });

  check(errors.length === 0, `no browser errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
  await browser.close();
  console.log(failures ? `\n${failures} check(s) failed` : "\nall browser checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
