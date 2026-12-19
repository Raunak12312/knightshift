/**
 * Speech-to-text with OpenAI's Whisper, running in the player's browser (no server).
 *
 * Transformers.js and the ONNX Runtime are loaded from the jsDelivr CDN only when a player turns
 * voice on, so players who never use voice download nothing extra. The model files come from the
 * Hugging Face Hub once and are then cached by the browser.
 *
 * Speed: the audio features are computed by our own fast routine (mel.ts) instead of the generic
 * one, and the encoder runs on the GPU (WebGPU) when the browser offers it.
 */
import { logMel, N_FRAMES } from "./mel";

const TRANSFORMERS_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js";

export type WhisperModel = "tiny" | "base";
export const MODEL_IDS: Record<WhisperModel, string> = {
  tiny: "onnx-community/whisper-tiny.en",
  base: "onnx-community/whisper-base.en",
};

export type WhisperRequest =
  | { type: "load"; model: WhisperModel }
  | { type: "transcribe"; id: number; audio: Float32Array };

export type WhisperReply =
  | { type: "progress"; loaded: number; total: number; file: string }
  | { type: "ready"; model: WhisperModel; ms: number; device: "webgpu" | "wasm" }
  | { type: "result"; id: number; text: string; ms: number }
  | { type: "error"; id?: number; message: string };

interface Pipeline {
  processor: { feature_extractor: { config: { mel_filters: number[][] } }; (audio: Float32Array): Promise<{ input_features: { data: Float32Array } }> };
  tokenizer: { batch_decode(ids: unknown, options: { skip_special_tokens: boolean }): string[] };
  model: { generate(options: Record<string, unknown>): Promise<unknown> };
}
interface TransformersModule {
  pipeline: (task: string, model: string, options: Record<string, unknown>) => Promise<Pipeline>;
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
  env: { allowLocalModels: boolean };
}

const ctx = self as unknown as { postMessage(msg: WhisperReply): void; onmessage: ((e: MessageEvent<WhisperRequest>) => void) | null };
let lib: TransformersModule | null = null;
let asr: Pipeline | null = null;
let melRows: Float32Array[] = [];
let loading: Promise<void> | null = null;
let loadedModel: WhisperModel | null = null;
let device: "webgpu" | "wasm" = "wasm";
let checkFeatures = true; // compare our features with the library's once, as a safety net

async function load(model: WhisperModel): Promise<void> {
  const started = performance.now();
  lib = (await import(/* @vite-ignore */ TRANSFORMERS_URL)) as TransformersModule;
  lib.env.allowLocalModels = false;
  const files = new Map<string, { loaded: number; total: number }>();
  // The encoder (the heavy part) runs on the GPU when the browser offers WebGPU; the small
  // 8-bit decoder stays on the CPU, where it is fast and the download is small.
  const gpu = (self.navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  const useGpu = !!(await gpu?.requestAdapter().catch(() => null));
  device = useGpu ? "webgpu" : "wasm";
  asr = await lib.pipeline("automatic-speech-recognition", MODEL_IDS[model], {
    dtype: useGpu ? { encoder_model: "fp32", decoder_model_merged: "q8" } : "q8",
    device: useGpu ? { encoder_model: "webgpu", decoder_model_merged: "wasm" } : "wasm",
    progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
      if (p.status !== "progress" || !p.file) return;
      files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
      let loaded = 0;
      let total = 0;
      for (const f of files.values()) {
        loaded += f.loaded;
        total += f.total;
      }
      ctx.postMessage({ type: "progress", loaded, total, file: p.file });
    },
  });
  // mel filter bank, as one row of 201 frequency weights per mel bin
  const filters = asr.processor.feature_extractor.config.mel_filters;
  melRows = filters.length < filters[0].length ? filters.map((r) => Float32Array.from(r)) : transpose(filters);
  // Warm-up: the first runs compile GPU shaders and decoder paths and are much slower. Noise
  // (rather than silence) makes Whisper write a few words, so the word-by-word decoder warms up too.
  let seed = 1;
  const noise = Float32Array.from({ length: 24_000 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.3);
  await run(new Float32Array(16_000));
  await run(noise);
  loadedModel = model;
  const ms = Math.round(performance.now() - started);
  console.info(`whisper: ${MODEL_IDS[model]} ready (${useGpu ? "WebGPU encoder" : "WebAssembly"}) in ${ms} ms`);
  ctx.postMessage({ type: "ready", model, ms, device });
}

function transpose(m: number[][]): Float32Array[] {
  return Array.from({ length: m[0].length }, (_, j) => Float32Array.from(m, (row) => row[j]));
}

async function run(audio: Float32Array): Promise<string> {
  if (!asr || !lib) throw new Error("speech model not loaded");
  const t0 = performance.now();
  let features = logMel(audio, melRows);
  const t1 = performance.now();
  if (checkFeatures && audio.some((x) => x !== 0)) { // runs once, on the warm-up noise
    checkFeatures = false;
    const ref = (await asr.processor(audio)).input_features.data;
    let diff = 0;
    for (let i = 0; i < ref.length; i++) diff = Math.max(diff, Math.abs(ref[i] - features[i]));
    console.info(`whisper: fast features match the reference to within ${diff.toExponential(1)}`);
    if (!(diff < 1e-3)) {
      console.warn("whisper: fast features don't match, using the library's feature extractor");
      melRows = [];
      features = ref;
    }
  }
  if (!melRows.length) features = (await asr.processor(audio)).input_features.data;
  const input = new lib.Tensor("float32", features, [1, features.length / N_FRAMES, N_FRAMES]);
  const ids = await asr.model.generate({ input_features: input, max_new_tokens: 48 });
  const text = asr.tokenizer.batch_decode(ids, { skip_special_tokens: true })[0]?.trim() ?? "";
  console.debug(`whisper: features ${Math.round(t1 - t0)} ms, model ${Math.round(performance.now() - t1)} ms`);
  return text;
}

ctx.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === "load") {
    if (loadedModel === msg.model && asr) {
      ctx.postMessage({ type: "ready", model: msg.model, ms: 0, device });
      return;
    }
    loading = load(msg.model).catch((err: unknown) => {
      loading = null;
      ctx.postMessage({ type: "error", message: err instanceof Error ? err.message : String(err) });
    });
    return;
  }
  try {
    if (loading) await loading;
    const started = performance.now();
    const text = await run(msg.audio);
    const ms = Math.round(performance.now() - started);
    console.info(`whisper: ${(msg.audio.length / 16000).toFixed(1)} s of audio → "${text}" in ${ms} ms`);
    ctx.postMessage({ type: "result", id: msg.id, text, ms });
  } catch (err) {
    ctx.postMessage({ type: "error", id: msg.id, message: err instanceof Error ? err.message : String(err) });
  }
};
