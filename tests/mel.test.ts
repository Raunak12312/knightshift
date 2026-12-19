import { describe, expect, it } from "vitest";
import { logMel, N_FRAMES, powerSpectrum } from "../src/voice/mel";

describe("fast FFT for Whisper features", () => {
  it("matches a plain DFT", () => {
    const frame = Float32Array.from({ length: 400 }, (_, n) => Math.sin(n * 0.37) + 0.5 * Math.cos(n * 1.91) + ((n * 7919) % 13) / 13 - 0.5);
    const power = new Float32Array(201);
    powerSpectrum(frame, power);
    for (let k = 0; k < 201; k++) {
      let re = 0;
      let im = 0;
      for (let n = 0; n < 400; n++) {
        re += frame[n] * Math.cos((2 * Math.PI * k * n) / 400);
        im -= frame[n] * Math.sin((2 * Math.PI * k * n) / 400);
      }
      const expected = re * re + im * im;
      expect(Math.abs(power[k] - expected)).toBeLessThan(1e-3 * Math.max(1, expected));
    }
  });

  it("produces 3000 frames and the silence value after the audio", () => {
    const filters = Array.from({ length: 80 }, (_, m) => Float32Array.from({ length: 201 }, (_, k) => (k === m + 1 ? 1 : 0)));
    const audio = Float32Array.from({ length: 16000 }, (_, n) => Math.sin(n * 0.2));
    const f = logMel(audio, filters);
    expect(f.length).toBe(80 * N_FRAMES);
    expect(f[2999]).toBe(f[2500]); // padding frames are all the same clamped value
    expect(Math.max(...f.subarray(0, 100))).toBeGreaterThan(f[2999]);
  });
});
