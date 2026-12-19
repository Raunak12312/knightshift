/** Tiny synthesized sound effects (Web Audio): no audio files to download. */
type Effect = "move" | "capture" | "check" | "end" | "illegal";

let ctx: AudioContext | null = null;

function tone(freq: number, start: number, duration: number, type: OscillatorType, gain: number): void {
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const vol = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  const t0 = ctx.currentTime + start;
  vol.gain.setValueAtTime(0.0001, t0);
  vol.gain.exponentialRampToValueAtTime(gain, t0 + 0.008);
  vol.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(vol).connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.02);
}

export function play(effect: Effect, enabled: boolean): void {
  if (!enabled) return;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    switch (effect) {
      case "move":
        tone(520, 0, 0.07, "triangle", 0.18);
        break;
      case "capture":
        tone(300, 0, 0.09, "square", 0.08);
        tone(180, 0.03, 0.12, "triangle", 0.18);
        break;
      case "check":
        tone(660, 0, 0.09, "triangle", 0.2);
        tone(880, 0.1, 0.14, "triangle", 0.2);
        break;
      case "end":
        [523, 659, 784].forEach((f, i) => tone(f, i * 0.12, 0.25, "sine", 0.18));
        break;
      case "illegal":
        tone(140, 0, 0.12, "sawtooth", 0.05);
        break;
    }
  } catch {
    // audio unavailable (autoplay policy, old browser): play silently
  }
}
