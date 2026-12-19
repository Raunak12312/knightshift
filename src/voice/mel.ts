/**
 * Whisper's input features (80-bin log-mel spectrogram over a 30-second window), computed fast.
 *
 * Whisper always looks at 30 s of audio; a spoken chess move is ~2 s and the rest is zero
 * padding. The generic feature extractor computes all 3000 frames (~1.7 s in a browser); every
 * frame that lies entirely in the zero padding has the same, known value, so we only compute the
 * frames that touch real audio. The output is identical (checked against Transformers.js).
 *
 * Steps (same as OpenAI's reference): pad/trim to 480,000 samples, STFT with a 400-sample periodic
 * Hann window and hop 160 (centered, reflect-padded), power spectrum, mel filter bank, log10 with a
 * 1e-10 floor, clamp to (max - 8), then (x + 4) / 4.
 */
export const N_SAMPLES = 480_000;
export const N_FRAMES = 3000;
const N_FFT = 400;
const HOP = 160;
const N_FREQ = N_FFT / 2 + 1; // 201

// twiddle factors e^(-2πij/400) and the periodic Hann window
const twRe = new Float64Array(N_FFT);
const twIm = new Float64Array(N_FFT);
const hann = new Float32Array(N_FFT);
for (let j = 0; j < N_FFT; j++) {
  twRe[j] = Math.cos((2 * Math.PI * j) / N_FFT);
  twIm[j] = -Math.sin((2 * Math.PI * j) / N_FFT);
  hann[j] = 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / N_FFT);
}
const inIm = new Float64Array(N_FFT);
const outRe = new Float64Array(N_FFT);
const outIm = new Float64Array(N_FFT);
const yRe = new Float64Array(5);
const yIm = new Float64Array(5);

/**
 * Mixed-radix FFT for n = 400 = 2^4 · 5^2 (recursive decimation in time):
 * ~7,000 multiply-adds per frame instead of ~160,000 for a plain DFT.
 */
function fft(re: Float64Array | Float32Array, im: Float64Array, off: number, stride: number, n: number, out: number): void {
  if (n === 1) {
    outRe[out] = re[off];
    outIm[out] = im[off];
    return;
  }
  const p = n % 2 === 0 ? 2 : n % 5 === 0 ? 5 : n;
  const m = n / p;
  for (let r = 0; r < p; r++) fft(re, im, off + r * stride, stride * p, m, out + r * m);
  const step = N_FFT / n;
  for (let k = 0; k < m; k++) {
    for (let r = 0; r < p; r++) {
      yRe[r] = outRe[out + r * m + k];
      yIm[r] = outIm[out + r * m + k];
    }
    for (let q = 0; q < p; q++) {
      const idx = k + q * m;
      let sr = 0;
      let si = 0;
      for (let r = 0; r < p; r++) {
        const e = (r * idx * step) % N_FFT;
        sr += yRe[r] * twRe[e] - yIm[r] * twIm[e];
        si += yRe[r] * twIm[e] + yIm[r] * twRe[e];
      }
      outRe[out + idx] = sr;
      outIm[out + idx] = si;
    }
  }
}

/** |X[k]|² for k = 0..200 of a 400-sample (already windowed) frame. */
export function powerSpectrum(frame: Float32Array, power: Float32Array): void {
  fft(frame, inIm, 0, 1, N_FFT, 0);
  for (let k = 0; k < N_FREQ; k++) power[k] = outRe[k] * outRe[k] + outIm[k] * outIm[k];
}

/**
 * @param audio 16 kHz mono samples
 * @param melFilters filter bank as nMels rows of 201 frequency weights
 * @returns features laid out [nMels][3000]
 */
export function logMel(audio: Float32Array, melFilters: Float32Array[]): Float32Array {
  const win = hann;
  const nMels = melFilters.length;
  const length = Math.min(audio.length, N_SAMPLES);
  // sample i of the zero-padded 30 s signal, with reflect padding of N_FFT/2 at both ends
  const sample = (i: number): number => {
    if (i < 0) i = -i;
    else if (i >= N_SAMPLES) i = 2 * (N_SAMPLES - 1) - i;
    return i < length ? audio[i] : 0;
  };
  // frames whose window touches real audio; all later frames are pure zero padding
  const busyFrames = Math.min(N_FRAMES, Math.ceil((length + N_FFT / 2) / HOP) + 1);

  const out = new Float32Array(nMels * N_FRAMES);
  const frame = new Float32Array(N_FFT);
  const power = new Float32Array(N_FREQ);
  let max = -Infinity;
  for (let t = 0; t < busyFrames; t++) {
    const start = t * HOP - N_FFT / 2;
    for (let n = 0; n < N_FFT; n++) frame[n] = sample(start + n) * win[n];
    powerSpectrum(frame, power);
    for (let m = 0; m < nMels; m++) {
      const f = melFilters[m];
      let e = 0;
      for (let k = 0; k < N_FREQ; k++) e += f[k] * power[k];
      const v = Math.log10(Math.max(e, 1e-10));
      out[m * N_FRAMES + t] = v;
      if (v > max) max = v;
    }
  }
  const silent = Math.log10(1e-10); // value of a frame of pure zero padding
  if (busyFrames < N_FRAMES && silent > max) max = silent;
  const floor = max - 8;
  for (let m = 0; m < nMels; m++) {
    const base = m * N_FRAMES;
    for (let t = 0; t < N_FRAMES; t++) {
      const v = t < busyFrames ? out[base + t] : silent;
      out[base + t] = (Math.max(v, floor) + 4) / 4;
    }
  }
  return out;
}
