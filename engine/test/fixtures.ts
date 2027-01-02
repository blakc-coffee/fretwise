import type { Note, Song } from '../src/index.ts';

export const note = (id: string, startTick: number, durationTicks: number, pitch: number): Note => ({
  id, startTick, durationTicks, pitch, velocity: 90, channel: 0,
});

/** Original synthetic data built only to exercise boundaries. */
export const song: Song = {
  ppq: 480,
  tempos: [
    { tick: 1920, usPerQuarter: 1_000_000 },
    { tick: 0, usPerQuarter: 500_000 },
    { tick: 960, usPerQuarter: 250_000 },
  ],
  notes: [
    note('e', 1920, 480, 55),
    note('d', 960, 480, 72),
    note('b', 0, 1440, 64),
    note('c', 960, 960, 67),
    note('a', 0, 960, 60),
  ],
};
