// Pitch -> (string, fret, finger) by Viterbi search. See ../../../FINGERING_DP_DESIGN.md.
// Pure functions, no dependencies, no DOM. Strings are numbered 1 (top, high e) to 6 (low E).

export interface InputNote {
  /** MIDI note number. */
  pitch: number;
  /** Seconds. */
  onset: number;
  duration: number;
}
export type Finger = 0 | 1 | 2 | 3 | 4 | 'T';
export interface SolvedNote extends InputNote {
  /** Position of this note in the input array. */
  index: number;
  string: number | null;
  /** Relative to the capo. */
  fret: number | null;
  finger: Finger | null;
  /** Fret under the index finger, or null before the hand is placed. */
  handPos: number | null;
  isBarre: boolean;
  unplayable: boolean;
}
export interface Weights {
  stretch: number;
  weakFinger: number;
  highPosition: number;
  openString: number;
  barre: number;
  thumb: number;
  handJump: number;
  stringChange: number;
  samePitchMoved: number;
}
export interface Preset {
  maxFret: number;
  weights: Weights;
}
const BASE: Weights = {
  stretch: 2.0,
  weakFinger: 0.3,
  highPosition: 0.1,
  openString: -0.5,
  barre: 1.5,
  thumb: 2.0,
  handJump: 1.0,
  stringChange: 0.2,
  samePitchMoved: 1.0,
};
export const PRESETS: Record<'beginner' | 'advanced', Preset> = {
  beginner: { maxFret: 5, weights: BASE },
  advanced: { maxFret: 19, weights: { ...BASE, openString: 0, barre: 0.3 } },
};

export interface Pin {
  /** Index into the input notes. */
  index: number;
  string: number;
  fret: number;
}
export interface Options {
  preset?: keyof typeof PRESETS;
  /** Open-string MIDI values, top string first. */
  tuning?: number[];
  capo?: number;
  maxFret?: number;
  weights?: Partial<Weights>;
  pinnedNotes?: Pin[];
  /** Candidates kept per slice. */
  k?: number;
}
export type CostBreakdown = Weights & { total: number };
export interface Slice {
  onset: number;
  /** Indexes into the input notes. */
  notes: number[];
  unplayable: boolean;
  reason?: string;
  /** A ringing note had to be cut short to play this slice. */
  releasedHeld: boolean;
  barre: { fret: number; from: number; to: number } | null;
}
export interface Solution {
  notes: SolvedNote[];
  slices: Slice[];
  cost: CostBreakdown;
  unplayableSlices: number[];
  unplayable: boolean;
}

export const STANDARD_TUNING = [64, 59, 55, 50, 45, 40];
const WINDOW = 0.04;
const RELEASE_PENALTY = 100;

interface Place {
  string: number;
  fret: number;
  finger: Finger;
}
interface Candidate {
  /** Same order as the slice's notes. */
  places: Place[];
  /** Hand position, or null when every note is open. */
  p: number | null;
  barre: Slice['barre'];
  shape: number;
  terms: Partial<Weights>;
  meanString: number;
}

/** Group notes whose onsets are within 40 ms of the first note of the group. */
export function groupSlices(notes: InputNote[]): { onset: number; notes: number[] }[] {
  const order = notes.map((_, i) => i).sort((a, b) => notes[a].onset - notes[b].onset || notes[a].pitch - notes[b].pitch);
  const out: { onset: number; notes: number[] }[] = [];
  for (const i of order) {
    const last = out.at(-1);
    if (last && notes[i].onset - last.onset <= WINDOW + 1e-9) last.notes.push(i);
    else out.push({ onset: notes[i].onset, notes: [i] });
  }
  return out;
}

/** Every strictly increasing choice of `n` fingers from `from`..4. */
function fingerSets(n: number, from: number): number[][] {
  if (n === 0) return [[]];
  const out: number[][] = [];
  for (let f = from; f <= 4; f++) for (const rest of fingerSets(n - 1, f + 1)) out.push([f, ...rest]);
  return out;
}

/** All legal candidates for one set of pitches, cheapest first. */
function candidates(pitches: number[], pins: (Pin | undefined)[], tuning: number[], capo: number, maxFret: number, w: Weights): Candidate[] {
  const strings = tuning.length;
  if (pitches.length > strings) return [];
  const options = pitches.map((pitch, n) => {
    const out: [number, number][] = [];
    const pin = pins[n];
    tuning.forEach((open, row) => {
      const fret = pitch - open - capo;
      // A pin is the player's own choice, so it may go past maxFret.
      if (pin ? pin.string === row + 1 && pin.fret === fret && fret >= 0 : fret >= 0 && fret <= maxFret) out.push([row + 1, fret]);
    });
    return out;
  });

  const out: Candidate[] = [];
  const thumbed: Candidate[] = [];
  const chosen: [number, number][] = [];
  const used = new Set<number>();

  const add = (list: Candidate[], fingers: Finger[], barre: Slice['barre']) => {
    const places = chosen.map(([string, fret], n) => ({ string, fret, finger: fingers[n] }));
    const fretted = places.filter((x) => x.fret > 0);
    // Index position, read from the lowest fretted note (the thumb does not place the index).
    let p: number | null = null;
    const anchor = fretted.filter((x) => x.finger !== 'T').sort((a, b) => a.fret - b.fret || Number(a.finger) - Number(b.finger))[0];
    if (anchor) p = Math.max(1, anchor.fret - (Number(anchor.finger) - 1));
    else if (fretted.length) p = fretted[0].fret;
    const frets = fretted.map((x) => x.fret);
    const span = frets.length ? Math.max(...frets) - Math.min(...frets) : 0;
    const terms: Partial<Weights> = {
      stretch: w.stretch * Math.max(0, span - 3) ** 2,
      weakFinger: w.weakFinger * fretted.filter((x) => x.finger === 4).length,
      highPosition: p === null ? 0 : w.highPosition * Math.max(0, p - 5),
      openString: w.openString * (places.length - fretted.length),
      barre: barre ? w.barre : 0,
      thumb: fretted.some((x) => x.finger === 'T') ? w.thumb : 0,
    };
    list.push({
      places,
      p,
      barre,
      terms,
      shape: Object.values(terms).reduce((a, b) => a + b, 0),
      meanString: places.reduce((a, x) => a + x.string, 0) / places.length,
    });
  };

  /** Give increasing fingers to `idx` (sorted by fret, then bass first), starting at finger `from`. */
  const assign = (list: Candidate[], idx: number[], base: Finger[], from: number, barre: Slice['barre']) => {
    idx.sort((a, b) => chosen[a][1] - chosen[b][1] || chosen[b][0] - chosen[a][0]);
    for (const set of fingerSets(idx.length, from)) {
      const fingers = [...base];
      idx.forEach((n, k) => (fingers[n] = set[k] as Finger));
      add(list, fingers, barre);
    }
  };

  const finish = () => {
    const fretted = chosen.map((_, n) => n).filter((n) => chosen[n][1] > 0);
    const base: Finger[] = chosen.map(() => 0);
    if (!fretted.length) return add(out, base, null);
    const frets = fretted.map((n) => chosen[n][1]);
    const low = Math.min(...frets);
    if (Math.max(...frets) - low > (low < 5 ? 4 : 5)) return;

    if (fretted.length <= 4) assign(out, [...fretted], base, 1, null);

    const atLow = fretted.filter((n) => chosen[n][1] === low);
    if (atLow.length >= 2) {
      const from = Math.max(...atLow.map((n) => chosen[n][0]));
      const to = Math.min(...atLow.map((n) => chosen[n][0]));
      const openInside = chosen.some(([s, f]) => f === 0 && s > to && s < from);
      if (!openInside) {
        const barred = [...base];
        for (const n of atLow) barred[n] = 1;
        assign(out, fretted.filter((n) => chosen[n][1] > low), barred, 2, { fret: low, from, to });
      }
    }

    // Thumb over the neck: only the lowest string, only used when nothing else is legal.
    const bass = fretted.find((n) => chosen[n][0] === strings);
    if (bass !== undefined) {
      const rest = fretted.filter((n) => n !== bass);
      if (rest.length <= 4) {
        const withThumb = [...base];
        withThumb[bass] = 'T';
        assign(thumbed, rest, withThumb, 1, null);
      }
    }
  };

  const walk = (n: number) => {
    if (n === pitches.length) return finish();
    for (const o of options[n]) {
      if (used.has(o[0])) continue;
      used.add(o[0]);
      chosen.push(o);
      walk(n + 1);
      chosen.pop();
      used.delete(o[0]);
    }
  };
  walk(0);

  const list = out.length ? out : thumbed;
  // Tie-break only (not a cost term): among equal costs prefer one finger per fret.
  const awkward = (c: Candidate) => {
    const fretted = c.places.filter((x) => x.fret > 0 && x.finger !== 'T');
    return fretted.reduce((a, x) => a + Math.abs(x.fret - (c.p ?? x.fret) - (Number(x.finger) - 1)), 0);
  };
  return list
    .map((c) => ({ c, a: awkward(c) }))
    .sort((x, y) => x.c.shape - y.c.shape || x.a - y.a)
    .map((x) => x.c);
}

interface Held {
  end: number;
  string: number;
  fret: number;
  finger: Finger;
}
interface State {
  cost: number;
  cand: Candidate;
  p: number | null;
  held: Held[];
  prev: State | null;
  slice: number;
  move: { handJump: number; stringChange: number; samePitchMoved: number };
  released: boolean;
}

/** How many ringing notes this candidate would force the player to let go of. */
function conflicts(cand: Candidate, held: Held[], onset: number): number {
  let n = 0;
  for (const h of held) {
    if (h.end <= onset + WINDOW) continue;
    const clash =
      // Same string, or a new barre flattening a lower note that is still ringing.
      (cand.barre && h.string >= cand.barre.to && h.string <= cand.barre.from && h.fret < cand.barre.fret) ||
      cand.places.some(
        (x) =>
          x.string === h.string ||
          // Same finger. The index may keep barring the same fret.
          (x.finger !== 0 && x.finger === h.finger && !(x.finger === 1 && x.fret === h.fret)),
      );
    if (clash) n++;
  }
  return n;
}

export function solveFingering(input: InputNote[], options: Options = {}): Solution {
  const preset = PRESETS[options.preset ?? 'beginner'];
  const tuning = options.tuning ?? STANDARD_TUNING;
  const capo = options.capo ?? 0;
  const maxFret = options.maxFret ?? preset.maxFret;
  const w = { ...preset.weights, ...options.weights };
  const k = options.k ?? 30;
  const pins = new Map((options.pinnedNotes ?? []).map((p) => [p.index, p]));
  const cache = new Map<string, Candidate[]>();

  const slices: Slice[] = [];
  let beam: State[] = [];
  let lastOnset = 0;
  const pitchesOf: number[][] = [];

  groupSlices(input).forEach((g, s) => {
    const slice: Slice = { ...g, unplayable: false, releasedHeld: false, barre: null };
    slices.push(slice);
    const pitches = g.notes.map((i) => input[i].pitch);
    pitchesOf.push(pitches);
    const slicePins = g.notes.map((i) => pins.get(i));
    const key = `${pitches.join()}|${slicePins.map((p) => (p ? `${p.string}:${p.fret}` : '')).join()}`;
    let all = cache.get(key);
    if (!all) cache.set(key, (all = candidates(pitches, slicePins, tuning, capo, maxFret, w)));
    if (!all.length) {
      slice.unplayable = true;
      slice.reason =
        pitches.length > tuning.length
          ? `${pitches.length} notes at once on ${tuning.length} strings`
          : slicePins.some(Boolean)
            ? 'no legal fingering with the pinned position'
            : pitches.some((p) => !tuning.some((open) => p - open - capo >= 0 && p - open - capo <= maxFret))
              ? `a note is outside frets 0 to ${maxFret}`
              : 'no hand shape reaches all the notes';
      return;
    }

    const prevStates: (State | null)[] = beam.length ? beam : [null];
    const dt = Math.max(g.onset - lastOnset, 0.1);

    const extend = (cands: Candidate[], release: boolean) => {
      const best = new Map<string, State>();
      cands.forEach((cand, c) => {
        for (const prev of prevStates) {
          const clashes = prev ? conflicts(cand, prev.held, g.onset) : 0;
          if (clashes && !release) continue; // held note: infinite cost
          const p = cand.p ?? prev?.p ?? null;
          const move = { handJump: 0, stringChange: 0, samePitchMoved: 0 };
          if (prev) {
            if (p !== null && prev.p !== null) move.handJump = (w.handJump * Math.abs(p - prev.p)) / dt;
            move.stringChange = w.stringChange * Math.abs(cand.meanString - prev.cand.meanString);
            const before = pitchesOf[prev.slice];
            cand.places.forEach((x, n) => {
              const m = before.indexOf(pitches[n]);
              if (m >= 0 && (prev.cand.places[m].string !== x.string || prev.cand.places[m].fret !== x.fret)) move.samePitchMoved += w.samePitchMoved;
            });
          }
          const cost = (prev?.cost ?? 0) + cand.shape + move.handJump + move.stringChange + move.samePitchMoved + clashes * RELEASE_PENALTY;
          const id = `${c}:${p}`;
          const old = best.get(id);
          if (old && old.cost <= cost) continue;
          best.set(id, { cost, cand, p, prev, slice: s, move, released: clashes > 0, held: [] });
        }
      });
      return [...best.values()].sort((a, b) => a.cost - b.cost).slice(0, k);
    };

    let next = extend(all.slice(0, k), false);
    if (!next.length && all.length > k) next = extend(all, false);
    if (!next.length) next = extend(all.slice(0, k), true);

    for (const st of next) {
      const taken = new Set(st.cand.places.map((x) => x.string));
      st.held = (st.prev?.held ?? []).filter((h) => h.end > g.onset + WINDOW && !taken.has(h.string));
      st.cand.places.forEach((x, n) => {
        const note = input[g.notes[n]];
        st.held.push({ end: note.onset + note.duration, string: x.string, fret: x.fret, finger: x.finger });
      });
    }
    beam = next;
    lastOnset = g.onset;
  });

  const notes: SolvedNote[] = input.map((n, index) => ({
    ...n, index, string: null, fret: null, finger: null, handPos: null, isBarre: false, unplayable: true,
  }));
  const cost: CostBreakdown = {
    stretch: 0, weakFinger: 0, highPosition: 0, openString: 0, barre: 0, thumb: 0, handJump: 0, stringChange: 0, samePitchMoved: 0, total: 0,
  };
  for (let st: State | null = beam[0] ?? null; st; st = st.prev) {
    const { p: hand, cand } = st;
    const slice = slices[st.slice];
    slice.releasedHeld = st.released;
    slice.barre = st.cand.barre;
    st.cand.places.forEach((x, n) => {
      const note = notes[slice.notes[n]];
      Object.assign(note, {
        string: x.string,
        fret: x.fret,
        finger: x.finger,
        handPos: hand,
        isBarre: !!cand.barre && x.finger === 1 && x.fret === cand.barre.fret,
        unplayable: false,
      });
    });
    for (const [term, v] of [...Object.entries(st.cand.terms), ...Object.entries(st.move)]) cost[term as keyof Weights] += v;
  }
  // Release penalties are a search device, so they are not part of the reported cost.
  cost.total = Object.entries(cost).reduce((a, [term, v]) => (term === 'total' ? a : a + v), 0);
  const unplayableSlices = slices.flatMap((s, i) => (s.unplayable ? [i] : []));
  return { notes, slices, cost, unplayableSlices, unplayable: unplayableSlices.length > 0 };
}
