import type { DotLabel } from '../lib/skins.ts';
import { pitchName } from './pitch.ts';

interface Placed {
  row: number;
  fret: number;
  finger: string;
  /** Sounding MIDI pitch when it is not simply string + capo + fret (harmonics). */
  pitch?: number;
}

/** The text on one dot. Frets count from the capo, so the pitch adds it back. */
export function dotLabel(mode: DotLabel, n: Placed, tuning: number[], capo: number, chord?: string | null): string {
  if (mode === 'finger') return n.finger;
  if (mode === 'fret') return String(n.fret);
  return pitchName(n.pitch ?? tuning[n.row] + capo + n.fret, chord);
}
