// Turns a .mid file into alphaTex, so it plays on the same stage as a tab. Fingering comes from the DP solver.
import type { Solution } from '../lib/fingeringDp.ts';
import type { MidiSong } from '../lib/midi.ts';

const BAR = 16; // sixteenth notes per 4/4 bar
const MAX_BARS = 600;
// Longest first: [sixteenths, alphaTex duration, dotted]
const VALUES: [number, number, boolean][] = [[16, 1, false], [12, 2, true], [8, 2, false], [6, 4, true], [4, 4, false], [3, 8, true], [2, 8, false], [1, 16, false]];

/** The track with the most notes; drums are already left out by the parser. */
export function mainTrack(song: MidiSong) {
  const counts = new Map<number, number>();
  for (const n of song.notes) counts.set(n.track, (counts.get(n.track) ?? 0) + 1);
  const track = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  return { notes: song.notes.filter((n) => n.track === track), otherNotes: song.notes.length - (counts.get(track) ?? 0) };
}

export function midiToTex(solution: Solution, beats: number[], lengths: number[], bpm: number): string {
  const events = new Map<number, { notes: Map<number, string>; length: number }>();
  for (const slice of solution.slices) {
    const at = Math.round(beats[slice.notes[0]] * 4);
    const event = events.get(at) ?? { notes: new Map(), length: 1 };
    events.set(at, event);
    for (const i of slice.notes) {
      event.length = Math.max(event.length, Math.round(lengths[i] * 4));
      const n = solution.notes[i];
      if (slice.unplayable || n.string === null || n.fret === null) continue;
      const lf = n.fret === 0 || n.finger === null ? '' : `{lf ${n.finger === 'T' ? 1 : n.finger + 1}}`;
      event.notes.set(n.string, `${n.fret}.${n.string}${lf}`);
    }
  }
  const onsets = [...events.keys()].sort((a, b) => a - b);
  if (!onsets.length) throw new Error('No notes to show.');
  const start = Math.floor(onsets[0] / BAR) * BAR;
  const bars: string[][] = [[]];
  let at = 0;
  /** Writes `length` sixteenths, split at bar lines; later pieces are ties (or rests). */
  const write = (notes: string[], strings: number[], length: number) => {
    let tied = false;
    while (length > 0) {
      if (at === BAR) {
        bars.push([]);
        at = 0;
        if (bars.length > MAX_BARS) throw new Error(`This MIDI file is longer than ${MAX_BARS} bars.`);
      }
      const [size, duration, dotted] = VALUES.find(([v]) => v <= Math.min(length, BAR - at))!;
      const parts = !notes.length ? [] : tied ? strings.map((s) => `-.${s}`) : notes;
      bars.at(-1)!.push(`${parts.length ? `(${parts.join(' ')})` : 'r'}.${duration}${dotted ? '{d}' : ''}`);
      at += size;
      length -= size;
      tied = true;
    }
  };
  if (onsets[0] > start) write([], [], onsets[0] - start);
  onsets.forEach((onset, k) => {
    const event = events.get(onset)!;
    const length = k + 1 < onsets.length ? onsets[k + 1] - onset : event.length;
    write([...event.notes.values()], [...event.notes.keys()], length);
  });
  return `\\tempo ${Math.round(Math.max(20, Math.min(300, bpm)))}\n\\instrument 27\n.\n${bars.map((b) => b.join(' ')).join(' |\n')}\n`;
}
