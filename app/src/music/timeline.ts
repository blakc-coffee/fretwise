// Pure score -> timeline conversion. No DOM access, so scripts/check.mjs can run it in Node.
import * as alphaTab from '@coderline/alphatab';
import { solveFingering, type InputNote, type Pin } from '../lib/fingeringDp.ts';
import { segmentAt } from './lookup.ts';
import { nameVoicing, voicings } from './chordDb.ts';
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
  /** Sounding MIDI pitch, set for harmonics only: every other note is string + capo + fret. */
  pitch?: number;
}
export interface Step {
  tick: number;
  end: number;
  bar: number;
  chord: string | null;
  strum: 'D' | 'U' | null;
  text: string;
  notes: Note[];
  /** Fretted positions the same bar plays on other strings, close enough for the hand to stay on them. */
  held?: Note[];
}
export interface Segment {
  name: string | null;
  tick: number;
  end: number;
  shape: ChordShape | null;
  /** The file names no chord here: the name was worked out from the notes. */
  inferred?: boolean;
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

const OPEN = STANDARD.split(',').map(Number);
const ROOTS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
/** Plain types first: on a tie the simpler name wins. */
const TYPES = ['', 'm', '7', 'm7', 'maj7', 'sus4', 'sus2', 'add9'];
let common: [string, ChordShape][] | undefined;

/** One fret per string, low E first and -1 for silent, or null when a string plays two different frets. */
function posture(notes: Note[]): number[] | null {
  const frets = Array<number>(6).fill(-1);
  for (const n of notes) {
    if (frets[5 - n.row] >= 0 && frets[5 - n.row] !== n.fret) return null;
    frets[5 - n.row] = n.fret;
  }
  return frets;
}

/** Name a hand position: the built-in shapes, then exact chords-db voicings, then most of a common voicing over its own bass note. */
function matchChord(frets: number[]): string | null {
  const count = frets.filter((f) => f >= 0).length;
  if (count < 3) return null;
  const closest = (shapes: Iterable<[string, ChordShape]>) => {
    let best: string | null = null;
    let bestShare = 0;
    for (const [name, s] of shapes) {
      const share = count / s.frets.filter((f) => f >= 0).length;
      if (share >= 0.6 && share > bestShare && frets.every((f, k) => f < 0 || f === s.frets[k])) [best, bestShare] = [name, share];
    }
    return best;
  };
  const known = closest(Object.entries(SHAPES)) ?? nameVoicing(frets);
  if (known || count < 4) return known;
  common ??= TYPES.flatMap((type) => ROOTS.flatMap((root) => voicings(root + type).map((s): [string, ChordShape] => [root + type, s])));
  const bass = frets.findIndex((f) => f >= 0);
  return closest(common.filter(([, s]) => s.frets.findIndex((f) => f >= 0) === bass));
}

/** The chord a group of notes spells, whether strummed or picked one by one. */
function inferChord(notes: Note[]): string | null {
  const frets = posture(notes.filter((n) => !n.harmonic));
  return frets && matchChord(frets);
}

/** As above, but one string may carry a melody: it is left out of the match. */
function inferUnderMelody(notes: Note[]): string | null {
  const moving = [0, 1, 2, 3, 4, 5].filter((row) => new Set(notes.filter((n) => n.row === row).map((n) => n.fret)).size > 1);
  return moving.length === 1 ? inferChord(notes.filter((n) => n.row !== moving[0])) : null;
}

/** Share of the notes that belong to the chord, read as a shape above the capo. Null when the chord is unknown. */
function chordShare(name: string, notes: Note[], own: Record<string, ChordShape>): number | null {
  const shape = Object.hasOwn(own, name) ? own[name] : voicings(name)[0];
  if (!shape) return null;
  const tones = new Set(shape.frets.flatMap((f, k) => (f < 0 ? [] : [(OPEN[5 - k] + f) % 12])));
  return notes.filter((n) => tones.has((OPEN[n.row] + n.fret) % 12)).length / notes.length;
}

/** Chord names for one bar without any: the whole bar if it is one hand position, else each half, else each strum. */
function inferBar(steps: Step[], middle: number): (string | null)[] {
  const all = (list: Step[]) => list.flatMap((s) => s.notes);
  const whole = inferChord(all(steps));
  if (whole) return steps.map(() => whole);
  const halves = [steps.filter((s) => s.tick < middle), steps.filter((s) => s.tick >= middle)];
  const names = halves.map((h) => inferChord(all(h)));
  if (!names[0] || !names[1]) {
    const under = inferUnderMelody(all(steps));
    if (under) return steps.map(() => under);
  }
  return halves.flatMap((half, k) => {
    const name = names[k] ?? inferUnderMelody(all(half));
    return half.map((s) => name ?? inferChord(s.notes));
  });
}

/** The shape for a named chord, given the frets (row:fret) the song plays while it lasts. */
function shapeFor(name: string, played: Set<string>, own: Record<string, ChordShape>, standard: boolean, inferred: boolean): Pick<Segment, 'shape' | 'boxOnly'> {
  if (Object.hasOwn(own, name)) return { shape: own[name] };
  if (!standard) return { shape: null };
  if (!inferred && Object.hasOwn(SHAPES, name)) return { shape: SHAPES[name] };
  const known = voicings(name);
  const match = known.find((s) => [...played].every((p) => s.frets.some((f, idx) => p === `${5 - idx}:${f}`)));
  if (match) return { shape: match };
  // The song plays this chord some other way: show a usual shape in the box, but only the real notes on the neck.
  return known.length ? { shape: known[0], boxOnly: true } : { shape: null };
}

/**
 * Names every step's chord. A written name lasts until the next one, but not into bars that play something else:
 * a bar without names keeps it only while the notes fit, and is otherwise read from its own notes.
 */
function nameChords(steps: Step[], bars: Timeline['bars'], written: Map<number, string>, own: Record<string, ChordShape>, readable: boolean): Set<Step> {
  const inferred = new Set<Step>();
  let chord: string | null = null;
  let guessed = false;
  let at = 0;
  bars.forEach((bar, b) => {
    const from = at;
    while (at < steps.length && steps[at].bar === b) at++;
    const inside = steps.slice(from, at);
    const set = (s: Step, name: string | null, guess: boolean) => {
      [s.chord, chord, guessed] = [name, name, guess];
      if (name && guess) inferred.add(s);
    };
    if (inside.some((s) => written.has(s.tick))) {
      for (const s of inside) written.has(s.tick) ? set(s, written.get(s.tick)!, false) : set(s, chord, guessed);
      return;
    }
    const notes = inside.flatMap((s) => s.notes);
    const share = chord && readable && notes.length ? chordShare(chord, notes, own) : null;
    if (!notes.length || (share === 1 && !guessed)) return inside.forEach((s) => set(s, chord, guessed));
    const names = readable ? inferBar(inside, (bar.tick + bar.end) / 2) : [];
    if (names.some(Boolean)) {
      // Between two named strums, chord tones and rests belong to the strum before them.
      inside.forEach((s, k) => set(s, names[k] ?? (chord && (!s.notes.length || chordShare(chord, s.notes, own) === 1) ? chord : null), true));
    } else {
      const keep = share !== null && share >= 0.75;
      inside.forEach((s) => set(s, keep ? chord : null, guessed));
    }
  });
  return inferred;
}

/** Finger numbers the file does not give, from the solver with every note pinned to its written string and fret. '' = no hand shape found. */
function estimateFingers(steps: Step[], tuning: number[], capo: number, tempo: number) {
  if (!steps.some((s) => s.notes.some((n) => n.fret > 0 && !n.finger))) return;
  // The solver groups onsets within 40 ms, so even 32nd notes must stay further apart than that.
  const seconds = Math.max(60 / tempo, 0.35) / 960;
  const input: InputNote[] = [];
  const pins: Pin[] = [];
  const source: Note[] = [];
  const last = new Map<number, number>();
  let window: { bar: number; chord: string | null; picked: boolean } | undefined;
  steps.forEach((s, i) => {
    if (window?.bar !== s.bar || window.chord !== s.chord) {
      let to = i;
      while (steps[to]?.bar === s.bar && steps[to].chord === s.chord) to++;
      const frets = steps.slice(i, to).flatMap((x) => x.notes);
      const fretted = frets.map((n) => n.fret).filter((f) => f > 0);
      const rows = new Set(frets.map((n) => n.row)).size;
      const positions = new Set(frets.map((n) => `${n.row}:${n.fret}`)).size;
      window = { bar: s.bar, chord: s.chord, picked: rows >= 3 && rows === positions && Math.max(...fretted) - Math.min(...fretted) <= 3 };
      last.clear();
    }
    const rows = new Set<number>();
    for (const n of s.notes) {
      if (rows.has(n.row)) continue; // Two voices on one string: the first one decides.
      rows.add(n.row);
      const before = last.get(n.row);
      // A picked chord keeps ringing, so its notes need a finger each; a line lets go of every note.
      if (window.picked && before !== undefined) input[before].duration = s.tick * seconds - input[before].onset;
      last.set(n.row, input.length);
      pins.push({ index: input.length, string: n.row + 1, fret: n.fret });
      input.push({ pitch: tuning[n.row] + capo + n.fret, onset: s.tick * seconds, duration: (s.end - s.tick) * seconds * 0.9 });
      source.push(n);
    }
    const next = steps[i + 1];
    if (window.picked && (next?.bar !== s.bar || next.chord !== s.chord)) for (const k of last.values()) input[k].duration = s.end * seconds * 0.9999 - input[k].onset;
  });
  const { notes } = solveFingering(input, { preset: 'advanced', tuning, capo, maxFret: 24, pinnedNotes: pins, k: 12 });
  source.forEach((n, k) => {
    if (n.fret === 0 || n.finger) return;
    n.finger = notes[k].finger ? String(notes[k].finger) : '';
    n.estimated = true;
  });
  // A slide keeps its finger on the string.
  steps.forEach((s, i) => {
    for (const n of s.notes) {
      if (n.slideTo === undefined || !n.finger) continue;
      const landing = steps.slice(i + 1, i + 5).find((x) => x.notes.some((m) => m.row === n.row));
      const end = landing?.notes.find((m) => m.row === n.row && m.fret === n.slideTo);
      if (end?.estimated && !landing!.notes.some((m) => m !== end && m.finger === n.finger)) end.finger = n.finger;
    }
  });
}

/** The rest of the hand: what the bar plays on the other strings, nearest in time first, while one hand can hold it all. */
function holdPositions(steps: Step[]) {
  let from = 0;
  while (from < steps.length) {
    let to = from;
    while (steps[to]?.bar === steps[from].bar && steps[to].chord === steps[from].chord) to++;
    const window = steps.slice(from, to);
    window.forEach((s, i) => {
      const hand = s.notes.filter((n) => n.fret > 0);
      const taken = new Set(s.notes.map((n) => n.row));
      // What has been played stays down before what is still to come.
      for (const x of [...window.slice(0, i).reverse(), ...window.slice(i + 1)]) for (const n of x.notes) {
        if (taken.has(n.row)) continue;
        taken.add(n.row);
        if (n.fret === 0 || n.harmonic || !n.finger) continue;
        const frets = [...hand.map((h) => h.fret), n.fret];
        if (Math.max(...frets) - Math.min(...frets) > 3 || hand.some((h) => h.finger === n.finger && h.fret !== n.fret)) continue;
        hand.push(n);
        (s.held ??= []).push({ row: n.row, fret: n.fret, finger: n.finger, estimated: n.estimated });
      }
    });
    from = to;
  }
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
  // Shapes keep their names when every string is tuned up or down by the same amount, or behind a capo.
  const readable = strings === 6 && staff.tuning.every((v, k) => v - OPEN[k] === staff.tuning[0] - OPEN[0]);

  const byTick = new Map<number, Step>();
  const bars: Timeline['bars'] = [];
  const written = new Map<number, string>();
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
      if (beat.chord?.name) written.set(tick, beat.chord.name);
      let step = byTick.get(tick);
      if (!step) {
        step = { tick, end: tick + beat.playbackDuration, bar: bars.length - 1, chord: null, strum: null, text: '', notes: [] };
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
          pitch: n.isHarmonic ? n.realValue : undefined,
        });
      }
    }
  }

  const steps = [...byTick.values()].sort((a, b) => a.tick - b.tick);
  const inferred = nameChords(steps, bars, written, shapes, readable);

  const end = bars.at(-1)?.end ?? 0;
  const segments: Segment[] = [];
  for (const s of steps) {
    const last = segments.at(-1);
    if (last && last.name === s.chord) {
      // Written once anywhere in the segment is enough.
      if (!inferred.has(s)) delete last.inferred;
      continue;
    }
    if (last) last.end = s.tick;
    segments.push({ name: s.chord, tick: s.tick, end, shape: null, ...(inferred.has(s) && { inferred: true }) });
  }
  if (strings === 6) for (const g of segments) {
    if (!g.name) continue;
    const played = new Set(steps.filter((s) => s.tick >= g.tick && s.tick < g.end).flatMap((s) => s.notes.map((n) => `${n.row}:${n.fret}`)));
    Object.assign(g, shapeFor(g.name, played, shapes, g.inferred ? readable : standard, !!g.inferred));
  }

  // Fingering: written value, else the held chord shape, else a flagged estimate. The fingers of a guessed chord are estimates too.
  for (const s of steps) {
    const segment = segmentAt(segments, s.tick);
    const shape = segment?.boxOnly ? null : segment?.shape;
    for (const n of s.notes) {
      if (n.fret === 0 || n.finger || !shape || shape.frets[5 - n.row] !== n.fret || !(shape.fingers[5 - n.row] > 0)) continue;
      n.finger = String(shape.fingers[5 - n.row]);
      if (segment!.inferred) n.estimated = true;
    }
  }
  estimateFingers(steps, staff.tuning, staff.capo, score.tempo || 120);
  holdPositions(steps);

  return { steps, segments, bars, end, tuning: [...staff.tuning], capo: staff.capo, maxFret };
}
