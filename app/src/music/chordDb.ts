// Offline chord lookup: the hand-written SHAPES first, then a checked subset of the MIT-licensed chords-db
// (built by scripts/make-chords.mjs). Standard tuning only. No DOM access, so scripts/check.mjs can run it in Node.
import generated from './guitarChords.generated.json' with { type: 'json' };
import { pitchClass, pitchName } from './pitch.ts';
import { SHAPES, type ChordShape } from './shapes.ts';

const DB: Record<string, Record<string, string>> = generated.chords;
const ROOTS = Object.fromEntries(Object.keys(DB).map((k) => [pitchClass(k), k]));
/** The types people look for most, in this order; the rest follow. */
const COMMON = ['', 'm', '7', 'm7', 'maj7', 'sus4', 'sus2', 'add9', '6', 'm6', '9', 'm9', 'maj9', 'dim', 'aug'];
const rank = (type: string) => (COMMON.indexOf(type) + 1 || COMMON.length + 1) + (/\/[A-G]/.test(type) ? 1 : 0);
const OPEN = [40, 45, 50, 55, 59, 64];

/** 12 characters: six frets (x muted, base 36), then six fingers. The barre is any finger used more than once. */
function decode(code: string): ChordShape {
  const frets = [...code.slice(0, 6)].map((c) => (c === 'x' ? -1 : parseInt(c, 36)));
  const fingers = [...code.slice(6)].map(Number);
  // The box and the neck draw one bar; a second one (rare) stays as separate dots with the same finger number.
  const finger = [1, 2, 3, 4].find((f) => fingers.indexOf(f) !== fingers.lastIndexOf(f));
  if (!finger) return { frets, fingers };
  const low = fingers.indexOf(finger);
  return { frets, fingers, barre: { fret: frets[low], from: 6 - low, to: 6 - fingers.lastIndexOf(finger), finger } };
}

/** Other ways people write the same chord type, applied in order. */
const SPELLINGS: [RegExp, string][] = [
  [/[()\s,]/g, ''],
  [/^(maj|major|M)$/, ''],
  [/[Δ△]7?|^M(?=\d)|^ma(?=\d)|^major/, 'maj'],
  [/^maj$/, 'maj7'],
  [/^(minor|min|mi|-)/, 'm'],
  [/^m-?(maj|M|ma)(?=\d)/, 'mMaj'],
  [/^(ø|Ø)7?/, 'm7b5'],
  [/^(°|o)/, 'dim'],
  [/^(\+7|7\+|7#5)$/, 'aug7'],
  [/^\+$/, 'aug'],
  [/-5/, 'b5'],
  [/^sus$/, 'sus4'],
  [/^7sus$/, '7sus4'],
  [/add2$/, 'add9'],
  [/^dom/, ''],
  [/^(m?)69$/, '$16/9'],
];

interface Parsed {
  /** As typed, apart from the capital letter. */
  root: string;
  quality: string;
  bass: string;
}
function parse(name: string): Parsed | null {
  const m = name.trim().replaceAll('♯', '#').replaceAll('♭', 'b').match(/^([A-Ga-g])([#b]?)(.*?)(?:\/([A-Ga-g][#b]?))?$/);
  if (!m) return null;
  const quality = SPELLINGS.reduce((q, [from, to]) => q.replace(from, to), m[3]);
  const bass = m[4] ? m[4][0].toUpperCase() + m[4].slice(1) : '';
  return { root: m[1].toUpperCase() + m[2], quality, bass };
}

/**
 * chords-db files some everyday shapes as slash chords only: x24232 is listed as D/B, but guitarists call it Bm7.
 * [slash chord type, bass above its root in semitones, the usual name counted from the bass].
 */
const SAME_NOTES: [string, number, string][] = [['', 9, 'm7'], ['m', 9, 'm7b5'], ['m', 8, 'maj7']];
const bassOf = (s: ChordShape) => {
  const low = s.frets.findIndex((f) => f >= 0);
  return (OPEN[low] + s.frets[low]) % 12;
};

/** Every known voicing of a chord, best first: the root in the bass, then the order of chords-db. Empty when the name is unknown. */
export function voicings(name: string): ChordShape[] {
  const p = parse(name);
  if (!p) return [];
  const types = DB[ROOTS[pitchClass(p.root)]];
  const over = p.bass && pitchClass(p.bass) !== pitchClass(p.root);
  // Slash chords are stored per bass note, whose spelling differs between keys.
  const type = over ? Object.keys(types).find((t) => t.startsWith(`${p.quality}/`) && !/\d$/.test(t) && pitchClass(t.split('/')[1]) === pitchClass(p.bass)) : p.quality;
  const codes = type !== undefined && Object.hasOwn(types, type) ? types[type].split(' ') : [];
  const root = pitchClass(p.root);
  for (const [minor, up, usual] of over ? [] : SAME_NOTES) {
    if (usual !== p.quality) continue;
    const other = DB[ROOTS[(root - up + 12) % 12]];
    const slash = Object.keys(other).find((t) => t.startsWith(`${minor}/`) && pitchClass(t.split('/')[1]) === root);
    if (slash) codes.push(...other[slash].split(' '));
  }
  const all = codes.map(decode).filter((s, i, list) => list.findIndex((o) => o.frets.join() === s.frets.join()) === i);
  const lowFirst = (a: ChordShape, b: ChordShape) => Math.max(...a.frets) - Math.max(...b.frets);
  const stored = over ? all : [...all.filter((s) => bassOf(s) === root).sort(lowFirst), ...all.filter((s) => bassOf(s) !== root)];
  const own = over ? undefined : SHAPES[p.root + p.quality];
  return own ? [own, ...stored.filter((s) => s.frets.join() !== own.frets.join())] : stored;
}

export const lookupChord = (name: string): ChordShape | null => voicings(name)[0] ?? null;

/** The chord name with a tidy spelling ("f#min" -> "F#m"), or null when there is no voicing for it. */
export function chordName(name: string): string | null {
  const p = parse(name);
  return p && voicings(name).length ? `${p.root}${p.quality}${p.bass && `/${p.bass}`}` : null;
}

/** Names to offer while someone types: exact match first, then longer names that start the same way. */
export function searchChords(query: string, limit = 12): string[] {
  const p = parse(query);
  if (!p) return [];
  const typed = query.trim().slice(p.root.length).toLowerCase();
  const exact = chordName(query);
  const more = Object.keys(DB[ROOTS[pitchClass(p.root)]]).filter((t) => t.toLowerCase().startsWith(typed)).sort((a, b) => rank(a) - rank(b)).map((t) => p.root + t);
  return [...new Set([...(exact ? [exact] : []), ...more])].slice(0, limit);
}

let names: Map<string, string> | undefined;
/** Reverse lookup: the name of an exact voicing, frets low E to high e with -1 for muted. */
export function nameVoicing(frets: number[]): string | null {
  if (!names) {
    names = new Map();
    const types = [...new Set(Object.values(DB).flatMap(Object.keys))].sort((a, b) => rank(a) - rank(b));
    const inversions: [string, string][] = [];
    const usualName = (root: string, type: string) => {
      const [minor, bass] = type.split('/');
      const up = bass && /^[A-G]/.test(bass) ? (pitchClass(bass) - pitchClass(root) + 12) % 12 : -1;
      const same = SAME_NOTES.find(([m, u]) => m === minor && u === up);
      return same ? ROOTS[pitchClass(bass)] + same[2] : root + type;
    };
    for (const [name, s] of Object.entries(SHAPES)) names.set(s.frets.join(), name);
    // The four-finger open G is missing from chords-db.
    names.set('3,2,0,0,3,3', 'G');
    // The same notes can carry several names (C6 and Am7): the one whose root is in the bass wins, then the simpler type.
    for (const type of types) for (const [root, all] of Object.entries(DB)) for (const code of all[type]?.split(' ') ?? []) {
      const shape = decode(code);
      const key = shape.frets.join();
      if (bassOf(shape) !== pitchClass(root)) inversions.push([key, usualName(root, type)]);
      else if (!names.has(key)) names.set(key, root + type);
    }
    // A name that matches the bass note (Bm7, G/B) is clearer than an inversion's plain name.
    const named = ([key, name]: [string, string]) => Number(pitchClass(name.match(/\/([A-G].*)/)?.[1] ?? name) === bassOf({ frets: key.split(',').map(Number), fingers: [] }));
    inversions.sort((a, b) => named(b) - named(a));
    for (const [key, name] of inversions) if (!names.has(key)) names.set(key, name);
  }
  return names.get(frets.join()) ?? null;
}

/** The notes of a shape, low to high, spelled to suit the chord name. */
export const shapeNotes = (shape: ChordShape, name: string) => shape.frets.flatMap((f, s) => (f < 0 ? [] : [pitchName(OPEN[s] + f, name)]));
