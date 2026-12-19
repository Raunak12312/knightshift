/**
 * Voice input: microphone → speech-to-text → list of transcript alternatives.
 *
 * Two recognizers:
 *  - "whisper": OpenAI Whisper running in this browser via Transformers.js (private: audio never
 *    leaves the device; one-time model download, then cached).
 *  - "browser": the browser's built-in Web Speech API (Chrome/Edge/Safari). Nothing to download,
 *    but the browser sends the audio to its vendor's speech service. Used as a fallback when
 *    Whisper can't load, or when the player picks it.
 *
 * Two modes: push-to-talk (hold Space or the 🎤 button) and hands-free (always listening).
 */
import { Recorder } from "./recorder";
import type { WhisperModel, WhisperReply, WhisperRequest } from "./whisper.worker";

export type VoiceEngine = "whisper" | "browser";
export type VoiceMode = "push" | "handsfree";
export type VoiceState = "off" | "loading" | "idle" | "listening" | "transcribing" | "error";

export interface VoiceEvents {
  state(state: VoiceState, detail?: string): void;
  transcript(alternatives: string[], info: { engine: VoiceEngine; ms: number }): void;
  level?(level: number): void;
}

interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}

const SpeechRecognitionCtor = (): (new () => SpeechRecognitionLike) | undefined => {
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition) as (new () => SpeechRecognitionLike) | undefined;
};

export const browserSpeechAvailable = (): boolean => SpeechRecognitionCtor() !== undefined;

export class VoiceController {
  engine: VoiceEngine = "whisper";
  model: WhisperModel = "tiny";
  mode: VoiceMode = "push";
  state: VoiceState = "off";
  /** Where Whisper runs: the GPU (fast) or the CPU (slower). */
  device: "webgpu" | "wasm" | null = null;
  /** While true (e.g. the game is reading a move aloud), heard speech is ignored. */
  muted = false;

  private worker: Worker | null = null;
  private workerModel: WhisperModel | null = null;
  private recorder: Recorder | null = null;
  private recognition: SpeechRecognitionLike | null = null;
  private wantRecognition = false;
  private nextId = 1;
  private talking = false;

  constructor(private readonly events: VoiceEvents) {}

  get on(): boolean {
    return this.state !== "off";
  }

  /** Turn voice on with the current engine/model/mode. Falls back to the browser recognizer. */
  async enable(): Promise<void> {
    this.disableAudio();
    if (this.engine === "whisper") {
      try {
        await this.loadWhisper();
        await this.openMic();
        this.setState(this.mode === "handsfree" ? "listening" : "idle");
        return;
      } catch (err) {
        console.warn("Whisper failed to start:", err);
        this.disableAudio();
        if (!browserSpeechAvailable()) {
          this.setState("error", `Voice couldn't start: ${message(err)}`);
          return;
        }
        this.engine = "browser";
        this.events.state("loading", `Whisper couldn't load (${message(err)}), using the browser's speech recognition instead.`);
      }
    }
    if (!browserSpeechAvailable()) {
      this.setState("error", "This browser has no built-in speech recognition. Choose Whisper in the voice settings.");
      return;
    }
    this.startBrowserRecognition();
  }

  disable(): void {
    this.disableAudio();
    this.setState("off");
  }

  setMode(mode: VoiceMode): void {
    this.mode = mode;
    if (!this.on) return;
    if (this.engine === "whisper") {
      this.recorder?.setHandsFree(mode === "handsfree");
      this.setState(mode === "handsfree" ? "listening" : "idle");
    } else {
      this.stopBrowserRecognition();
      this.startBrowserRecognition();
    }
  }

  /** Push-to-talk pressed. */
  pushStart(): void {
    if (!this.on || this.mode !== "push" || this.talking || this.state === "loading") return;
    this.talking = true;
    if (this.engine === "whisper") this.recorder?.start();
    else this.recognitionStart();
    this.setState("listening");
  }

  /** Push-to-talk released. */
  async pushEnd(): Promise<void> {
    if (!this.talking) return;
    this.talking = false;
    if (this.engine === "browser") {
      this.recognition?.stop(); // final result arrives via onresult
      this.setState("transcribing");
      return;
    }
    const audio = await this.recorder?.stop();
    if (!audio) {
      this.setState("idle", "Too short: hold the button while you speak.");
      return;
    }
    await this.transcribe(audio);
  }

  // ------------------------------------------------------------------ whisper

  private async loadWhisper(): Promise<void> {
    if (this.worker && this.workerModel === this.model) return;
    this.worker?.terminate();
    this.worker = new Worker(new URL("./whisper.worker.ts", import.meta.url), { type: "module" });
    this.workerModel = null;
    this.setState("loading", "Loading the speech model…");
    await new Promise<void>((resolve, reject) => {
      const w = this.worker as Worker;
      const onMessage = (e: MessageEvent<WhisperReply>): void => {
        const msg = e.data;
        if (msg.type === "progress") {
          const pct = msg.total ? Math.round((msg.loaded / msg.total) * 100) : 0;
          const mb = (msg.total / 1e6).toFixed(0);
          this.setState("loading", `Downloading the speech model (one time): ${pct}% of ${mb} MB`);
        } else if (msg.type === "ready") {
          w.removeEventListener("message", onMessage);
          this.workerModel = msg.model;
          if (msg.device) this.device = msg.device;
          resolve();
        } else if (msg.type === "error" && msg.id === undefined) {
          w.removeEventListener("message", onMessage);
          reject(new Error(msg.message));
        }
      };
      w.addEventListener("message", onMessage);
      w.addEventListener("error", (e) => reject(new Error(e.message || "worker failed")), { once: true });
      w.postMessage({ type: "load", model: this.model } satisfies WhisperRequest);
    });
  }

  private async openMic(): Promise<void> {
    if (!window.isSecureContext) throw new Error("the microphone only works on https:// pages (or localhost)");
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("no microphone access in this browser");
    this.recorder = new Recorder({
      onLevel: (l) => this.events.level?.(l),
      onSpeaking: (speaking) => {
        if (this.mode === "handsfree" && !this.muted) this.setState(speaking ? "listening" : "transcribing");
      },
      onUtterance: (audio) => {
        if (this.muted) {
          this.setState("listening");
          return;
        }
        void this.transcribe(audio);
      },
    });
    try {
      await this.recorder.open(this.mode === "handsfree");
    } catch (err) {
      this.recorder = null;
      const name = (err as { name?: string }).name;
      throw new Error(name === "NotAllowedError" ? "microphone permission was denied" : name === "NotFoundError" ? "no microphone found" : message(err));
    }
  }

  private async transcribe(audio: Float32Array): Promise<void> {
    const worker = this.worker;
    if (!worker) return;
    this.setState("transcribing");
    const id = this.nextId++;
    const reply = await new Promise<WhisperReply>((resolve) => {
      const onMessage = (e: MessageEvent<WhisperReply>): void => {
        const msg = e.data;
        if ((msg.type === "result" || msg.type === "error") && msg.id === id) {
          worker.removeEventListener("message", onMessage);
          resolve(msg);
        }
      };
      worker.addEventListener("message", onMessage);
      worker.postMessage({ type: "transcribe", id, audio } satisfies WhisperRequest, [audio.buffer]);
    });
    if (!this.on) return;
    const next: VoiceState = this.mode === "handsfree" ? "listening" : "idle";
    if (reply.type === "error") {
      this.setState(next, `Couldn't transcribe: ${reply.message}`);
      return;
    }
    if (reply.type !== "result") return;
    this.setState(next);
    if (reply.text && !this.muted) this.events.transcript([reply.text], { engine: "whisper", ms: reply.ms });
  }

  // ------------------------------------------------------------------ browser speech API

  private startBrowserRecognition(): void {
    const Ctor = SpeechRecognitionCtor();
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = "en-US";
    rec.continuous = this.mode === "handsfree";
    rec.interimResults = false;
    rec.maxAlternatives = 5;
    rec.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        if (!result.isFinal) continue;
        const alternatives = Array.from({ length: result.length }, (_, k) => result[k].transcript);
        if (!this.muted) this.events.transcript(alternatives, { engine: "browser", ms: 0 });
      }
      if (this.mode === "push") this.setState("idle");
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        this.wantRecognition = false;
        this.setState("error", "Microphone permission was denied.");
        return;
      }
      this.setState(this.mode === "handsfree" ? "listening" : "idle", `Speech recognition error: ${e.error}`);
    };
    rec.onend = () => {
      // hands-free: the browser stops after a while of silence; keep it going
      if (this.wantRecognition && this.mode === "handsfree" && this.recognition === rec) {
        try {
          rec.start();
        } catch {
          /* already started */
        }
      } else if (this.state === "transcribing" || this.state === "listening") this.setState(this.on ? "idle" : "off");
    };
    this.recognition = rec;
    this.wantRecognition = true;
    if (this.mode === "handsfree") {
      this.recognitionStart();
      this.setState("listening");
    } else this.setState("idle");
  }

  private recognitionStart(): void {
    try {
      this.recognition?.start();
    } catch {
      /* already running */
    }
  }

  private stopBrowserRecognition(): void {
    this.wantRecognition = false;
    const rec = this.recognition;
    this.recognition = null;
    if (rec) {
      rec.onend = null;
      rec.abort();
    }
  }

  // ------------------------------------------------------------------ helpers

  private disableAudio(): void {
    this.talking = false;
    this.stopBrowserRecognition();
    this.recorder?.close();
    this.recorder = null;
    this.events.level?.(0);
  }

  private setState(state: VoiceState, detail?: string): void {
    this.state = state;
    this.events.state(state, detail);
  }
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
