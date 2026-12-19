/**
 * Microphone capture for Whisper: mono audio, resampled to 16 kHz.
 *
 * Two modes:
 *  - push-to-talk: start() … stop() returns what was said in between;
 *  - hands-free: a simple voice-activity detector cuts speech into utterances automatically
 *    (speech starts when loudness rises above the background noise, ends after ~0.7 s of quiet).
 */
const TARGET_RATE = 16_000;

export interface RecorderEvents {
  onUtterance?: (audio: Float32Array) => void; // hands-free: one finished utterance
  onLevel?: (level: number) => void; // 0..1 loudness, for the mic meter
  onSpeaking?: (speaking: boolean) => void;
}

export class Recorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: ScriptProcessorNode | null = null;
  private chunks: Float32Array[] = [];
  private recording = false;
  private handsFree = false;
  // voice activity detection state
  private noiseFloor = 0.01;
  private speaking = false;
  private silentMs = 0;
  private speechMs = 0;

  constructor(private readonly events: RecorderEvents = {}) {}

  get active(): boolean {
    return this.stream !== null;
  }

  /** Ask for the microphone (once) and start listening. */
  async open(handsFree: boolean): Promise<void> {
    this.handsFree = handsFree;
    if (this.stream) return;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.ctx = new AudioContext();
    const source = this.ctx.createMediaStreamSource(this.stream);
    // ScriptProcessorNode is deprecated but supported everywhere and simple for raw samples
    this.node = this.ctx.createScriptProcessor(2048, 1, 1);
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    source.connect(this.node);
    this.node.connect(mute).connect(this.ctx.destination);
    this.node.onaudioprocess = (e) => this.onAudio(e.inputBuffer.getChannelData(0));
  }

  setHandsFree(handsFree: boolean): void {
    this.handsFree = handsFree;
    this.chunks = [];
    this.speaking = false;
  }

  /** Push-to-talk: start collecting audio. */
  start(): void {
    this.chunks = [];
    this.recording = true;
  }

  /** Push-to-talk: stop and return the utterance at 16 kHz (null if too short). */
  async stop(): Promise<Float32Array | null> {
    this.recording = false;
    const audio = this.take();
    if (!audio || audio.length < 0.25 * (this.ctx?.sampleRate ?? 48_000)) return null;
    return this.resample(audio);
  }

  close(): void {
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close();
    this.node = null;
    this.stream = null;
    this.ctx = null;
    this.recording = false;
    this.chunks = [];
  }

  private onAudio(samples: Float32Array): void {
    const rate = this.ctx?.sampleRate ?? 48_000;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / samples.length);
    this.events.onLevel?.(Math.min(1, rms * 12));
    const ms = (samples.length / rate) * 1000;

    if (!this.handsFree) {
      if (this.recording) this.chunks.push(samples.slice());
      return;
    }

    // hands-free voice activity detection
    const threshold = Math.max(0.015, this.noiseFloor * 3);
    if (!this.speaking) {
      this.noiseFloor = this.noiseFloor * 0.98 + rms * 0.02; // adapt to the room
      this.chunks.push(samples.slice());
      if (this.chunks.length > 6) this.chunks.shift(); // keep ~0.25 s of lead-in
      if (rms > threshold) {
        this.speechMs += ms;
        if (this.speechMs > 120) {
          this.speaking = true;
          this.silentMs = 0;
          this.events.onSpeaking?.(true);
        }
      } else this.speechMs = 0;
      return;
    }
    this.chunks.push(samples.slice());
    this.silentMs = rms > threshold * 0.7 ? 0 : this.silentMs + ms;
    const total = this.chunks.reduce((n, c) => n + c.length, 0) / rate;
    if (this.silentMs > 700 || total > 6) {
      this.speaking = false;
      this.speechMs = 0;
      this.events.onSpeaking?.(false);
      const audio = this.take();
      if (audio && audio.length > 0.4 * rate) void this.resample(audio).then((a) => this.events.onUtterance?.(a));
    }
  }

  private take(): Float32Array | null {
    if (!this.chunks.length) return null;
    const total = this.chunks.reduce((n, c) => n + c.length, 0);
    const out = new Float32Array(total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    this.chunks = [];
    return out;
  }

  private async resample(audio: Float32Array): Promise<Float32Array> {
    const rate = this.ctx?.sampleRate ?? TARGET_RATE;
    if (rate === TARGET_RATE) return audio;
    const length = Math.ceil((audio.length * TARGET_RATE) / rate);
    const offline = new OfflineAudioContext(1, length, TARGET_RATE);
    const buffer = offline.createBuffer(1, audio.length, rate);
    buffer.copyToChannel(new Float32Array(audio), 0);
    const src = offline.createBufferSource();
    src.buffer = buffer;
    src.connect(offline.destination);
    src.start();
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0).slice();
  }
}
