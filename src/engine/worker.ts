/** Web Worker: runs the engine off the main thread so the board never freezes while the AI thinks. */
import { handleRequest, type EngineRequest } from "./protocol";
import { Searcher } from "./search";

const searcher = new Searcher(20); // ~1M-entry transposition table, reused between moves
const ctx = self as unknown as { postMessage(msg: unknown): void; onmessage: ((e: MessageEvent<EngineRequest>) => void) | null };

ctx.onmessage = (e) => ctx.postMessage(handleRequest(e.data, searcher));
