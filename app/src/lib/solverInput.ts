// Turns typed notes into solver input, and a solver result into the Timeline the fretboard draws.
import type { Segment, Step, Timeline } from '../music/timeline.ts';
import type { ChordShape } from '../music/shapes.ts';
import { STANDARD_TUNING, type Solution, type SolvedNote } from './fingeringDp.ts';
import type { MidiNote } from './midi.ts';

export const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (pitch: number) => `${NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`;

/** "C3 D3 [F2 C3 F3]": one beat per note or bracketed chord, at 90 bpm. C4 is middle C (60). */
export function parseNotes(text: string): MidiNote[] {
  const beatSeconds = 60 / 90;
  const out: MidiNote[] = [];
  const groups = text.match(/\[[^\]]*\]|[^\s[\]]+/g) ?? [];
  if (groups.length > 2000) throw new Error('Too many notes to type; use a MIDI file.');
  groups.forEach((group, beat) => {
    for (const word of group.replace(/[[\]]/g, ' ').split(/\s+/).filter(Boolean)) {
      const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(word);
      if (!m) throw new Error(`“${word}” is not a note. Write notes like E2, F#3 or Bb4.`);
      const pitch = NAMES.indexOf(m[1].toUpperCase()) + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (Number(m[3]) + 1) * 12;
      out.push({ pitch, beat, beats: 1, onset: beat * beatSeconds, duration: beatSeconds, track: 0 });
    }
  });
  if (!out.length) throw new Error('Type at least one note.');
  return out;
}

const QUALITIES: [string, number[]][] = [
  ['', [0, 4, 7]], ['m', [0, 3, 7]], ['5', [0, 7]], ['7', [0, 4, 7, 10]], ['maj7', [0, 4, 7, 11]], ['m7', [0, 3, 7, 10]],
  ['sus2', [0, 2, 7]], ['sus4', [0, 5, 7]], ['dim', [0, 3, 6]], ['aug', [0, 4, 8]],
];
/** A chord name for common pitch sets (bass note tried first), otherwise the note names. */
export function chordName(pitches: number[]): string {
  const sorted = [...pitches].sort((a, b) => a - b);
  if (sorted.length === 1) return noteName(sorted[0]);
  const classes = [...new Set(sorted.map((p) => p % 12))];
  for (const root of classes)
    for (const [suffix, steps] of QUALITIES)
      if (steps.length === classes.length && steps.every((s) => classes.includes((root + s) % 12))) return NAMES[root] + suffix;
  return classes.map((c) => NAMES[c]).join(' ');
}

/** One step and one segment per slice. Ticks are 960 per quarter, from the notes' musical time. */
export function toTimeline(solution: Solution, source: MidiNote[], capo: number): Timeline {
  const steps: Step[] = [];
  const segments: Segment[] = [];
  let maxFret = 0;
  let end = 0;
  solution.slices.forEach((slice) => {
    const tick = Math.round(source[slice.notes[0]].beat * 960);
    const stop = Math.max(...slice.notes.map((i) => Math.round((source[i].beat + source[i].beats) * 960)));
    end = Math.max(end, stop);
    const placed: SolvedNote[] = slice.unplayable ? [] : slice.notes.map((i) => solution.notes[i]);
    const name = slice.unplayable ? 'Unplayable' : chordName(slice.notes.map((i) => source[i].pitch));

    let shape: ChordShape | null = null;
    if (placed.length) {
      shape = { frets: [-1, -1, -1, -1, -1, -1], fingers: [0, 0, 0, 0, 0, 0] };
      for (const n of placed) {
        maxFret = Math.max(maxFret, n.fret!);
        shape.frets[6 - n.string!] = n.fret!;
        shape.fingers[6 - n.string!] = n.finger === 'T' ? 0 : n.finger!;
      }
      if (slice.barre) shape.barre = { ...slice.barre, finger: 1 };
    }
    steps.push({
      tick, end: stop, bar: 0, chord: name, strum: null, text: '',
      notes: placed.map((n) => ({ row: n.string! - 1, fret: n.fret!, finger: n.finger ? String(n.finger) : '', estimated: false })),
    });
    segments.push({
      name, tick, end: stop, shape,
      boxOnly: placed.length < 2 || placed.some((n) => n.finger === 'T'),
      note: slice.unplayable ? 'See the list below' : undefined,
    });
  });
  for (let i = 0; i + 1 < segments.length; i++) segments[i].end = steps[i].end = segments[i + 1].tick;
  return { steps, segments, bars: [{ tick: 0, end }], end, tuning: [...STANDARD_TUNING], capo, maxFret };
}
