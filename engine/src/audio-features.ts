import { monoBlocks, readWavInfo, withWavSource, type WavInput } from './wav.ts';

export interface AudioFeatures {
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly frames: number;
  readonly frameMs: number;
  /** Onset envelope: rectified spectral flux above its local mean, scaled so strong onsets are near 1. */
  readonly onset: Float32Array;
  /** frames x 12, each row L2-normalized (all zero when the frame has no pitched energy). */
  readonly chroma: Float32Array;
  readonly rms: Float32Array;
  /** Audio time of a (possibly fractional) onset frame. */
  onsetMs(frame: number): number;
}

const LOW_HZ = 440 * 2 ** ((40 - 0.5 - 69) / 12); // E2
const HIGH_HZ = 440 * 2 ** ((88 + 0.5 - 69) / 12); // E6

/**
 * An attack raises the flux once it reaches the steep part of the Hann window, before the
 * window centre passes it. Expressed as the attack's position within the window; measured
 * on isolated synthetic plucks (see the calibration test).
 */
const ONSET_WINDOW_POSITION = 0.61;

/** In-place radix-2 FFT with precomputed tables. */
function createFft(size: number): (re: Float64Array, im: Float64Array) => void {
  const cos = Float64Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
  const sin = Float64Array.from({ length: size / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / size));
  const bits = Math.log2(size);
  const reversed = Uint32Array.from({ length: size }, (_, i) => {
    let r = 0;
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
    return r;
  });
  return (re, im) => {
    for (let i = 0; i < size; i++) {
      const j = reversed[i]!;
      if (j > i) {
        const a = re[i]!; re[i] = re[j]!; re[j] = a;
        const b = im[i]!; im[i] = im[j]!; im[j] = b;
      }
    }
    for (let half = 1; half < size; half *= 2) {
      const step = size / (half * 2);
      for (let base = 0; base < size; base += half * 2) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const p = base + k;
          const q = p + half;
          const c = cos[t]!;
          const s = sin[t]!;
          const xr = re[q]! * c + im[q]! * s;
          const xi = im[q]! * c - re[q]! * s;
          re[q] = re[p]! - xr; im[q] = im[p]! - xi;
          re[p] = re[p]! + xr; im[p] = im[p]! + xi;
        }
      }
    }
  };
}

/** Streams the WAV once; memory is one window plus about 56 bytes per frame. */
export function extractFeatures(input: WavInput): AudioFeatures {
  return withWavSource(input, (source) => {
    const info = readWavInfo(source);
    const { sampleRate, length } = info;
    // 2048/512 at 44.1 and 48 kHz; the same duration at other rates.
    const size = 2 ** Math.round(Math.log2((2048 * sampleRate) / 44_100));
    const hop = size / 4;
    // Half a window of leading padding lets an onset at sample 0 be seen as a rise.
    const pad = size;
    const frames = length === 0 ? 0 : Math.ceil((length + pad) / hop);
    const flux = new Float32Array(frames);
    const chroma = new Float32Array(frames * 12);
    const rms = new Float32Array(frames);

    const window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
    // Real input packed as even + i*odd samples, so each frame needs only a half-size FFT.
    const packed = size / 2;
    const fft = createFft(packed);
    const re = new Float64Array(packed);
    const im = new Float64Array(packed);
    const twCos = Float64Array.from({ length: packed }, (_, k) => Math.cos((2 * Math.PI * k) / size));
    const twSin = Float64Array.from({ length: packed }, (_, k) => Math.sin((2 * Math.PI * k) / size));
    const bins = Math.min(size / 2 - 2, Math.floor((8000 * size) / sampleRate));
    const mag = new Float64Array(bins + 2);
    const previous = new Float64Array(bins + 2);
    const loBin = Math.max(1, Math.floor((LOW_HZ * size) / sampleRate));
    const hiBin = Math.min(bins, Math.ceil((HIGH_HZ * size) / sampleRate));

    const analyse = (ring: Float32Array, start: number, f: number): void => {
      let energy = 0;
      for (let i = 0; i < size; i++) {
        const v = ring[(start + i) & (size - 1)]!;
        energy += v * v;
        if (i & 1) im[i >> 1] = v * window[i]!;
        else re[i >> 1] = v * window[i]!;
      }
      rms[f] = Math.sqrt(energy / size);
      fft(re, im);
      let rise = 0;
      let peak = 0;
      for (let k = 1; k <= bins + 1; k++) {
        const j = packed - k;
        const evenRe = (re[k]! + re[j]!) / 2;
        const evenIm = (im[k]! - im[j]!) / 2;
        const oddRe = (im[k]! + im[j]!) / 2;
        const oddIm = (re[j]! - re[k]!) / 2;
        const xr = evenRe + twCos[k]! * oddRe + twSin[k]! * oddIm;
        const xi = evenIm + twCos[k]! * oddIm - twSin[k]! * oddRe;
        const m = Math.sqrt(xr * xr + xi * xi) / size;
        mag[k] = m;
        if (k >= loBin && k <= hiBin && m > peak) peak = m;
        const compressed = Math.sqrt(m);
        if (k <= bins) rise += Math.max(0, compressed - previous[k]!);
        previous[k] = compressed;
      }
      flux[f] = rise;
      // Spectral peaks with parabolic interpolation: far finer than the 21.5 Hz bin width.
      const row = f * 12;
      if (peak > 1e-6) for (let k = loBin; k <= hiBin; k++) {
        const m = mag[k]!;
        if (m < peak * 0.03 || m < mag[k - 1]! || m <= mag[k + 1]!) continue;
        const a = Math.log(mag[k - 1]! + 1e-12);
        const b = Math.log(m + 1e-12);
        const c = Math.log(mag[k + 1]! + 1e-12);
        const curve = a - 2 * b + c;
        const hz = ((k + (curve < 0 ? (0.5 * (a - c)) / curve : 0)) * sampleRate) / size;
        if (hz < LOW_HZ || hz > HIGH_HZ) continue;
        const pitch = 69 + 12 * Math.log2(hz / 440);
        const lower = Math.floor(pitch);
        const upperShare = Math.sin(((pitch - lower) * Math.PI) / 2) ** 2;
        const weight = Math.sqrt(m);
        chroma[row + (lower % 12)]! += weight * (1 - upperShare);
        chroma[row + ((lower + 1) % 12)]! += weight * upperShare;
      }
      let norm = 0;
      for (let p = 0; p < 12; p++) norm += chroma[row + p]! ** 2;
      if (norm > 0) for (let p = 0; p < 12; p++) chroma[row + p]! /= Math.sqrt(norm);
    };

    // ring holds the last `size` samples; frame f covers samples [f*hop + hop - size, f*hop + hop).
    const ring = new Float32Array(size);
    let written = 0;
    let frame = 0;
    const push = (v: number): void => {
      ring[written % size] = v;
      written++;
      if (written % hop === 0 && frame < frames) analyse(ring, written % size, frame++);
    };
    for (const block of monoBlocks(source, info)) for (let i = 0; i < block.length; i++) push(block[i]!);
    while (frame < frames) push(0);

    const frameMs = (hop * 1000) / sampleRate;
    const shift = ((hop - size + ONSET_WINDOW_POSITION * size) * 1000) / sampleRate;
    return {
      sampleRate,
      durationMs: (length * 1000) / sampleRate,
      frames,
      frameMs,
      onset: normalizeFlux(flux, frameMs),
      chroma,
      rms,
      onsetMs: (f) => Math.min((length * 1000) / sampleRate, Math.max(0, f * frameMs + shift)),
    };
  });
}

function normalizeFlux(flux: Float32Array, frameMs: number): Float32Array {
  const out = new Float32Array(flux.length);
  const half = Math.max(1, Math.round(120 / frameMs));
  const prefix = new Float64Array(flux.length + 1);
  for (let f = 0; f < flux.length; f++) prefix[f + 1] = prefix[f]! + flux[f]!;
  const peaks: number[] = [];
  for (let f = 0; f < flux.length; f++) {
    const lo = Math.max(0, f - half);
    const hi = Math.min(flux.length, f + half + 1);
    out[f] = Math.max(0, flux[f]! - (prefix[hi]! - prefix[lo]!) / (hi - lo));
  }
  for (let f = 0; f < out.length; f++) if (isLocalPeak(out, f, 3)) peaks.push(out[f]!);
  peaks.sort((a, b) => a - b);
  // Scale by the 90th percentile of the peaks: insensitive to one very loud transient.
  const top = peaks[Math.floor(peaks.length * 0.9)] ?? 0;
  if (top > 0) for (let f = 0; f < out.length; f++) out[f] = Math.min(1, out[f]! / top);
  return out;
}

export function isLocalPeak(values: Float32Array, f: number, radius: number): boolean {
  const v = values[f]!;
  if (v <= 0) return false;
  for (let k = Math.max(0, f - radius); k <= Math.min(values.length - 1, f + radius); k++) {
    if (values[k]! > v || (values[k] === v && k < f)) return false;
  }
  return true;
}
