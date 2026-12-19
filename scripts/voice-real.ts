/**
 * Real speech test (local, needs internet): plays a spoken WAV file into Edge as a fake
 * microphone, turns voice on (Whisper, hands-free) and checks the right move gets played.
 *
 *   npx tsx scripts/voice-real.ts <file.wav> "<expected uci>" [startFen]
 *
 * The WAV should have silence before and after the phrase (Edge loops the file).
 */
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";

const [wav, expected, startFen] = process.argv.slice(2);
const DIST = resolve("dist");
const ORIGIN = "https://knightshift.test"; // the microphone needs a secure (https) page
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".map": "application/json" };

async function main(): Promise<void> {
  const context = await chromium.launchPersistentContext(join(tmpdir(), "knightshift-voice-profile"), {
    channel: "msedge",
    headless: true,
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${resolve(wav)}`, "--autoplay-policy=no-user-gesture-required", ...(process.env.NO_GPU ? ["--disable-features=WebGPU,Vulkan", "--disable-gpu"] : [])],
    permissions: ["microphone"],
  });
  await context.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = join(DIST, path === "/" ? "index.html" : path);
    try {
      await route.fulfill({
        body: await readFile(file),
        contentType: TYPES[extname(file)] ?? "application/octet-stream",
        headers: process.env.ISOLATE ? { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "credentialless" } : {},
      });
    } catch {
      await route.fulfill({ status: 404, body: "not found" });
    }
  });
  const page = context.pages()[0] ?? (await context.newPage());
  page.on("console", (m) => !m.text().includes("content-length") && !m.text().includes("ScriptProcessor") && console.log(`  console.${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => console.log("page error:", e.message));
  await page.goto(`${ORIGIN}/index.html`);
  await page.evaluate(([fen, voiceMode]) => {
    localStorage.setItem("knightshift.settings.v1", JSON.stringify({ level: "beginner", colorChoice: "white", voiceMode, speakMoves: false }));
    localStorage.setItem("knightshift.game.v1", JSON.stringify({ startFen: fen, moves: [], level: "beginner", playerColor: "white", flipped: false, outcome: null }));
  }, [startFen || "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", process.env.PUSH ? "push" : "handsfree"]);
  await page.reload();
  await page.waitForSelector("#board .piece");

  const t0 = Date.now();
  console.log(`  isolated: ${await page.evaluate(() => crossOriginIsolated)}, cores: ${await page.evaluate(() => navigator.hardwareConcurrency)}, webgpu: ${await page.evaluate(async () => !!(await (navigator as any).gpu?.requestAdapter()))}`);
  await page.click("#btnVoice");
  let last = "";
  for (;;) {
    const state = (await page.locator("#voiceState").textContent()) ?? "";
    if (state !== last) console.log(`  [${((Date.now() - t0) / 1000).toFixed(1)} s] ${state}`);
    last = state;
    if (/Listening|Understanding|Ready/.test(state)) break;
    if (/unavailable|couldn't/i.test(state) || Date.now() - t0 > 300_000) throw new Error(`voice did not start: ${state}`);
    await page.waitForTimeout(250);
  }
  console.log(`  model ready after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (process.env.PUSH) {
    // push-to-talk: hold Space for one loop of the audio file, then release
    await page.keyboard.down("Space");
    await page.waitForTimeout(Number(process.env.PUSH));
    await page.keyboard.up("Space");
    console.log(`  released Space; voice on: ${await page.locator("#btnVoice").getAttribute("aria-pressed")}`);
  }
  const t1 = Date.now();
  const moves = () => page.evaluate(() => (JSON.parse(localStorage.getItem("knightshift.game.v1") ?? "{}").moves ?? []) as string[]);
  while ((await moves()).length === 0 && Date.now() - t1 < 60_000) await page.waitForTimeout(250);
  const heard = await page.locator("#voiceHeard").textContent();
  if (process.env.SHOT) {
    await page.waitForTimeout(1500);
    await page.screenshot({ path: resolve("e2e-screenshots", process.env.SHOT) });
  }
  const played = (await moves())[0];
  console.log(`  heard: ${heard}`);
  await page.waitForTimeout(Number(process.env.LISTEN_MORE ?? 0));
  console.log(played === expected ? `  ✓ played ${played}` : `  ✗ expected ${expected}, got ${played ?? "nothing"}`);
  await context.close();
  process.exit(played === expected ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
