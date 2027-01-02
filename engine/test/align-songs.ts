/** Original random songs over a small set of open-position chords and scale notes. */
import type { SourceEvent } from '../src/align.ts';
import { chord, random, single } from './synth.ts';

const CHORDS = ['01023x', '01220x', '112331', '300023'].map(chord); // C Am F G
const NOTES: [number, number][] = [[1, 0], [1, 3], [2, 1], [2, 3], [3, 0], [3, 2], [4, 2], [4, 3], [2, 0], [1, 1]];

export function song(seed: number, length: number): SourceEvent[] {
  const rand = random(seed);
  return Array.from({ length }, (_, i) => {
    if (i % 4 === 0) return CHORDS[Math.floor(rand() * CHORDS.length)]!;
    return single(...NOTES[Math.floor(rand() * NOTES.length)]!);
  });
}

/** Unrelated chromatic notes anywhere on the first 12 frets. */
export function unrelated(seed: number, length: number): SourceEvent[] {
  const rand = random(seed);
  return Array.from({ length }, () => single(1 + Math.floor(rand() * 6), Math.floor(rand() * 13)));
}

export const EIGHTH_92 = 60_000 / 92 / 2;
export const evenTicks = (n: number): number[] => Array.from({ length: n }, (_, i) => i * 480);
export const steady = (n: number, ms = EIGHTH_92): number[] => Array<number>(n).fill(ms);
/** Eighth-note gaps moving linearly from one tempo to another. */
export const ramp = (n: number, from: number, to: number): number[] =>
  Array.from({ length: n }, (_, i) => 30_000 / (from + ((to - from) * i) / (n - 1)));
