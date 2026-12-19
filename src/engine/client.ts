/** Page-side handle to the engine worker. `cancel()` stops a search instantly (undo, new game). */
import type { EngineReply, EngineRequest } from "./protocol";

type Pending = { resolve: (r: EngineReply) => void; reject: (e: Error) => void };

export class EngineClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();

  private ensure(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      this.worker.onmessage = (e: MessageEvent<EngineReply>) => {
        const p = this.pending.get(e.data.id);
        if (!p) return;
        this.pending.delete(e.data.id);
        if (e.data.error) p.reject(new Error(e.data.error));
        else p.resolve(e.data);
      };
      this.worker.onerror = (e) => {
        const error = new Error(e.message || "engine worker failed");
        for (const p of this.pending.values()) p.reject(error);
        this.pending.clear();
        this.worker = null;
      };
    }
    return this.worker;
  }

  ask(req: Omit<EngineRequest, "id">): Promise<EngineReply> {
    const id = this.nextId++;
    const worker = this.ensure();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ ...req, id } satisfies EngineRequest);
    });
  }

  /** Abort any running search (the worker is restarted; pending answers are discarded). */
  cancel(): void {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    for (const p of this.pending.values()) p.reject(new CancelledError());
    this.pending.clear();
  }
}

export class CancelledError extends Error {
  constructor() {
    super("cancelled");
  }
}
