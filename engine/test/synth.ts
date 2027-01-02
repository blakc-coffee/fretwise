/** Original synthetic guitar-like audio for tests. No recorded or copyrighted material. */
import type { SourceEvent } from '../src/align.ts';

export const STANDARD = [64, 59, 55, 50, 45, 40];

export function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Karplus-Strong string with allpass fractional tuning, added into `out`. */
export function pluck(out: Float32Array, sampleRate: number, at: number, midi: number, length: number, gain: number, rand: () => number): void {
  const period = sampleRate / (440 * 2 ** ((midi - 69) / 12));
  let whole = Math.floor(period - 0.5);
  let fraction = period - 0.5 - whole;
  if (fraction < 0.1) { whole--; fraction++; }
  const coefficient = (1 - fraction) / (1 + fraction);
  const line = new Float32Array(whole);
  let smooth = 0;
  for (let i = 0; i < whole; i++) line[i] = smooth = 0.5 * smooth + 0.5 * (rand() * 2 - 1);
  let previous = 0, apIn = 0, apOut = 0;
  const release = Math.round(sampleRate * 0.02);
  for (let n = 0; n < length && at + n < out.length; n++) {
    const i = n % whole;
    const v = line[i]!;
    out[at + n]! += v * gain * Math.min(1, (length - n) / release);
    const low = 0.997 * 0.5 * (v + previous);
    previous = v;
    apOut = coefficient * low + apIn - coefficient * apOut;
    apIn = low;
    line[i] = apOut;
  }
}

export interface Rendered { samples: Float32Array; sampleRate: number; onsetsMs: number[] }

export interface RenderOptions {
  leadMs?: number;
  tailMs?: number;
  sampleRate?: number;
  seed?: number;
  /** Event indices left out of the audio. */
  drop?: ReadonlySet<number>;
  transpose?: number;
  noise?: number;
  /** Note ring as a multiple of the gap to the next event. */
  ring?: number;
}

/** gapsMs[i] is the time from event i to event i+1 (or to the end). */
export function render(events: readonly SourceEvent[], gapsMs: readonly number[], options: RenderOptions = {}): Rendered {
  const { leadMs = 150, tailMs = 300, sampleRate = 44_100, seed = 1, drop, transpose = 0, noise = 0.0005, ring = 1.15 } = options;
  const rand = random(seed);
  const total = leadMs + gapsMs.reduce((a, b) => a + b, 0) + tailMs;
  const samples = new Float32Array(Math.ceil((total * sampleRate) / 1000));
  const onsetsMs: number[] = [];
  let ms = leadMs;
  events.forEach((event, i) => {
    onsetsMs.push(ms);
    if (!drop?.has(i)) event.forEach((note, order) => {
      const at = Math.round(((ms + order * 3) * sampleRate) / 1000); // 3 ms strum per string
      pluck(samples, sampleRate, at, STANDARD[note.string - 1]! + note.fret + transpose, Math.round((gapsMs[i]! * ring * sampleRate) / 1000), 0.22 + 0.08 * rand(), rand);
    });
    ms += gapsMs[i]!;
  });
  for (let i = 0; i < samples.length; i++) samples[i]! += noise * (rand() * 2 - 1);
  return { samples, sampleRate, onsetsMs };
}

export function encodeWav(samples: Float32Array, sampleRate: number, { float = false, stereo = false } = {}): Buffer {
  const channels = stereo ? 2 : 1;
  const width = float ? 4 : 2;
  const data = samples.length * channels * width;
  const out = Buffer.alloc(44 + data);
  out.write('RIFF', 0); out.writeUInt32LE(36 + data, 4); out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16); out.writeUInt16LE(float ? 3 : 1, 20); out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(sampleRate, 24); out.writeUInt32LE(sampleRate * channels * width, 28);
  out.writeUInt16LE(channels * width, 32); out.writeUInt16LE(width * 8, 34);
  out.write('data', 36); out.writeUInt32LE(data, 40);
  let p = 44;
  for (const v of samples) for (let c = 0; c < channels; c++, p += width) {
    if (float) out.writeFloatLE(v, p);
    else out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), p);
  }
  return out;
}

export const wavOf = (r: Rendered): Buffer => encodeWav(r.samples, r.sampleRate);

/** Strings 1..6 (high to low), x = muted. */
export const chord = (frets: string): SourceEvent =>
  [...frets].flatMap((f, i) => (f === 'x' ? [] : [{ string: i + 1, fret: Number(f) }])).reverse();
export const single = (string: number, fret: number): SourceEvent => [{ string, fret }];

export function errors(actual: readonly number[], expected: readonly number[]): { median: number; p95: number; max: number } {
  const sorted = actual.map((v, i) => Math.abs(v - expected[i]!)).sort((a, b) => a - b);
  const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!;
  return { median: at(0.5), p95: at(0.95), max: sorted.at(-1)! };
}
