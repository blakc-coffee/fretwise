// Pure score -> timeline conversion. No DOM access, so scripts/check.mjs can run it in Node.
import * as alphaTab from '@coderline/alphatab';
import { segmentAt } from './lookup.ts';
import { SHAPES, type ChordShape } from './shapes.ts';

export { nextSegment, segmentAt, stepIndexAt } from './lookup.ts';

export interface Note {
  /** 0 = top (highest) string. */
  row: number;
  fret: number;
  finger: string;
  estimated: boolean;
  slideTo?: number;
  /** Text beside the bend arrow: 'full', '½', '1½', 'pre full'... */
  bend?: string;
  /** Hammer-on or pull-off from this note to a later fret on the same string. */
  legato?: { to: number; kind: 'H' | 'P' };
  harmonic?: boolean;
}
export interface Step {
  tick: number;
  end: number;
  bar: number;
  chord: string | null;
  strum: 'D' | 'U' | null;
  text: string;
  notes: Note[];
}
export interface Segment {
  name: string | null;
  tick: number;
  end: number;
  shape: ChordShape | null;
  /** Draw `shape` in the chord box only; the neck shows the step's own notes. */
  boxOnly?: boolean;
  /** Chord box text when there is no shape. */
  note?: string;
}
export interface Timeline {
  steps: Step[];
  segments: Segment[];
  bars: { tick: number; end: number }[];
  end: number;
  /** Open-string MIDI values, top string first. */
  tuning: number[];
  capo: number;
  maxFret: number;
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const STANDARD = '64,59,55,50,45,40';
export const tuningLabel = (t: number[]) => {
  const names = [...t].reverse().map((v) => NAMES[v % 12]).join(' ');
  return t.join() === STANDARD ? `Standard ${names}` : names;
};

export function fretTracks(score: alphaTab.model.Score): number[] {
  return score.tracks.filter((t) => !t.isPercussion && (t.staves[0]?.tuning.length ?? 0) > 0).map((t) => t.index);
}

/** alphaTab bend values are quarter tones: 4 is a whole step ("full"), 2 is a half step. */
export function bendLabel(quarterTones: number): string {
  if (quarterTones === 4) return 'full';
  const q = Math.round(quarterTones);
  return `${Math.floor(q / 4) || ''}${['', '¼', '½', '¾'][q % 4]}`;
}

function bendOf(n: alphaTab.model.Note): string | undefined {
  const value = n.hasBend ? (n.maxBendPoint?.value ?? 0) : 0;
  if (value <= 0) return undefined;
  const { Prebend, PrebendBend, PrebendRelease, Release, Hold } = alphaTab.model.BendType;
  const prefix = [Prebend, PrebendBend, PrebendRelease].includes(n.bendType) ? 'pre ' : n.bendType === Release ? 'release ' : n.bendType === Hold ? 'hold ' : '';
  return prefix + bendLabel(value);
}

function legatoOf(n: alphaTab.model.Note): Note['legato'] {
  const to = n.isHammerPullOrigin ? n.hammerPullDestination : null;
  // A tapped destination on another string has no arc to draw.
  if (!to || to.string !== n.string || to.fret === n.fret) return undefined;
  return { to: to.fret, kind: to.fret > n.fret ? 'H' : 'P' };
}

/** Match a set of played notes against the built-in library (standard tuning only). */
function inferChord(notes: Note[]): string | null {
  if (notes.length < 3) return null;
  let best: string | null = null;
  let bestScore = 0;
  for (const [name, s] of Object.entries(SHAPES)) {
    const fits = notes.every((n) => s.frets[5 - n.row] === n.fret);
    const share = notes.length / s.frets.filter((f) => f >= 0).length;
    if (fits && share >= 0.6 && share > bestScore) [best, bestScore] = [name, share];
  }
  return best;
}

export function buildTimeline(
  score: alphaTab.model.Score,
  trackIndex: number,
  settings: alphaTab.Settings,
  shapes: Record<string, ChordShape> = {},
): Timeline {
  const generator = new alphaTab.midi.MidiFileGenerator(
    score,
    settings,
    new alphaTab.midi.AlphaSynthMidiFileHandler(new alphaTab.midi.MidiFile()),
  );
  generator.generate();

  const staff = score.tracks[trackIndex].staves[0];
  const strings = staff.tuning.length;
  const standard = staff.tuning.join() === STANDARD && staff.capo === 0;
  const library = standard ? { ...SHAPES, ...shapes } : shapes;
  const annotated = staff.bars.some((b) => b.voices.some((v) => v.beats.some((x) => x.chord?.name)));

  const byTick = new Map<number, Step>();
  const bars: Timeline['bars'] = [];
  let chord: string | null = null;
  let maxFret = 0;

  // The tick lookup lists bars in playback order, so repeats stay aligned with the audio.
  for (const mb of generator.tickLookup.masterBars) {
    bars.push({ tick: mb.start, end: mb.end });
    const bar = staff.bars[mb.masterBar.index];
    const beats = bar.voices
      .flatMap((v) => v.beats)
      .filter((b) => !b.isEmpty && b.graceType === alphaTab.model.GraceType.None)
      .sort((a, b) => a.playbackStart - b.playbackStart);
    for (const beat of beats) {
      const tick = mb.start + beat.playbackStart;
      if (beat.chord?.name) chord = beat.chord.name;
      let step = byTick.get(tick);
      if (!step) {
        step = { tick, end: tick + beat.playbackDuration, bar: bars.length - 1, chord: annotated ? chord : null, strum: null, text: '', notes: [] };
        byTick.set(tick, step);
      }
      if (beat.brushType === alphaTab.model.BrushType.BrushDown) step.strum = 'D';
      if (beat.brushType === alphaTab.model.BrushType.BrushUp) step.strum = 'U';
      if (beat.text) step.text = beat.text;
      for (const n of beat.notes) {
        const legato = legatoOf(n);
        maxFret = Math.max(maxFret, n.fret, n.slideTarget?.fret ?? 0, legato?.to ?? 0);
        const marked = n.leftHandFinger as number; // alphaTab: 0 thumb, 1..4 fingers, <0 unset
        step.notes.push({
          row: strings - n.string, // alphaTab numbers strings from the lowest (1)
          fret: n.fret,
          finger: marked >= 0 ? (marked === 0 ? 'T' : String(marked)) : '',
          estimated: false,
          slideTo: n.slideTarget && n.slideOutType !== alphaTab.model.SlideOutType.None ? n.slideTarget.fret : undefined,
          bend: bendOf(n),
          legato,
          harmonic: n.isHarmonic || undefined,
        });
      }
    }
  }

  const steps = [...byTick.values()].sort((a, b) => a.tick - b.tick);
  if (!annotated && strings === 6) for (const s of steps) s.chord = inferChord(s.notes);

  const end = bars.at(-1)?.end ?? 0;
  const segments: Segment[] = [];
  for (const s of steps) {
    const last = segments.at(-1);
    if (last && last.name === s.chord) continue;
    if (last) last.end = s.tick;
    segments.push({ name: s.chord, tick: s.tick, end, shape: (s.chord && strings === 6 && library[s.chord]) || null });
  }

  // Fingering: written value, else the held chord shape, else a flagged position-based guess.
  for (const s of steps) {
    const shape = segmentAt(segments, s.tick)?.shape;
    const lowest = Math.min(...s.notes.filter((n) => n.fret > 0).map((n) => n.fret));
    for (const n of s.notes) {
      if (n.fret === 0 || n.finger) continue;
      if (shape && shape.frets[5 - n.row] === n.fret && shape.fingers[5 - n.row] > 0) {
        n.finger = String(shape.fingers[5 - n.row]);
      } else {
        n.finger = String(Math.min(4, n.fret - lowest + 1));
        n.estimated = true;
      }
    }
  }

  return { steps, segments, bars, end, tuning: [...staff.tuning], capo: staff.capo, maxFret };
}
