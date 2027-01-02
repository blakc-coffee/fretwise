// Reads plain-text guitar tab. It uses only the positions in the text; it never adds, moves or guesses notes.
// Rhythm is an estimate: the dashes between notes set their share of the bar.
const STRINGS = ['E', 'B', 'G', 'D', 'A', 'E'];
const MAX_FRET = 24;
const MAX_EVENTS = 4000;
/** alphaTab's widest bend is 12 quarter tones. */
const MAX_BEND = 6;
/** One 4/4 bar, counted in 32nd notes. */
const BAR = 32;
/** A stretch between bar lines wider than this many columns is read as several bars. */
const WIDE = 48;
const MAX_BAR_EVENTS = 24;
// A string name followed by a bar line, or directly by dashes.
const ROW = /^(\s*([A-Ga-g][#b]?)(?:\s*\||(?=--|-\d)))(.*)$/;
const UNNAMED_ROW = /^(?=.*--)(?=.*[\d|])[\s\d|hpbrx/\\~()-]+$/i;
const STANDARD = /^\W*(?:standard tuning(?:\W*E\W*A\W*D\W*G\W*B\W*E)?|tuning\W*(?:standard|E\W*A\W*D\W*G\W*B\W*E)|no capo|capo\W*(?:none|no|0))\W*$/i;
const CHORD = /^[A-G][#b♯♭]?(?:maj|min|dim|aug|sus|add|dom|m|M|\+|-|°|ø|Δ|[#b]?\d+|\((?:maj|add|sus|[#b])?\d+\))*(?:\/(?:[A-G][#b♯♭]?|9))?$/;
const BPM = [
  /(?<![\d.])(\d{2,3}(?:\.\d+)?)\s*bpm\b/i,
  /\b(?:bpm|tempo)\b\s*[:=]?\s*(?:[♩𝅘𝅥]\s*=\s*)?(\d{2,3}(?:\.\d+)?)(?![\d.])/iu,
  /[♩𝅘𝅥]\s*=\s*(\d{2,3}(?:\.\d+)?)(?![\d.])/u,
];

interface Row { line: number; start: number; body: string }
export interface TabNote {
  string: number;
  fret: number;
  /** Hammer-on, pull-off or slide to the next note on the same string. */
  to?: { kind: 'h' | 'p' | 'slide'; fret: number };
  /** Bend height in quarter tones, as alphaTab counts it: 4 = a whole step. */
  bend?: number;
  /** A slide with only one written fret, as the alphaTex property: into the note from below/above, out of it up/down. */
  slideIn?: 'sib' | 'sia';
  slideOut?: 'sou' | 'sod';
}
export interface TabBeat {
  notes: TabNote[];
  /** Start in the bar and length, in 32nd notes. */
  at: number;
  length: number;
  chord?: string;
}
export interface AsciiTab {
  /** Notes that share a column, in reading order. */
  events: TabNote[][];
  /** The same notes in 4/4 bars; an empty bar is a rest. */
  bars: TabBeat[][];
  /** Tempo written above the first tab rows. */
  bpm?: number;
  /** Chord names that had no note left to stand on. */
  unplacedChords: number;
  /** Lines of other text (titles, lyrics) that were left out. */
  ignoredLines: number;
}
interface Placed { at: number; end: number; width: number; notes: TabNote[]; chord?: string }

/** The tempo in one line of text ("BPM 88", "88 BPM", "♩ = 88", "tempo: 88"), when it is a playable one. */
function bpmIn(line: string): number | undefined {
  for (const pattern of BPM) {
    const bpm = Math.round(Number(pattern.exec(line)?.[1]));
    if (bpm >= 30 && bpm <= 300) return bpm;
  }
  return undefined;
}

/** The first tempo written above the tab rows. Never throws, so it can run while someone types. */
export function detectBpm(text: string): number | undefined {
  for (const line of text.split(/\r\n?|\n/)) {
    if (ROW.test(line) && !chordLine(line)) return undefined;
    const bpm = bpmIn(line);
    if (bpm) return bpm;
  }
  return undefined;
}

/** Chord names with their columns, or null when the line holds anything else. */
function chordLine(raw: string): { name: string; at: number }[] | null {
  const names = [...raw.replace(/\t/g, (_, at: number) => ' '.repeat(8 - (at % 8))).matchAll(/[^\s|]+/g)].map((m) => ({ name: m[0], at: m.index }));
  return names.length && names.every((n) => CHORD.test(n.name)) ? names.map((n) => ({ ...n, name: n.name.replaceAll('♯', '#').replaceAll('♭', 'b') })) : null;
}

/** Notes and techniques of one string. */
function readRow(row: Row, string: number) {
  const fail = (at: number, why: string): never => {
    throw new Error(`Line ${row.line}, column ${row.start + at + 1}: ${why}`);
  };
  const { body } = row;
  const bad = /[^\d|hpb/\\-]/i.exec(body);
  if (bad) fail(bad.index, `“${bad[0]}” is not supported. Use only fret numbers, -, | and the marks h p b / \\. Mutes, repeats and spaces cannot be read.`);
  const twice = /[hpb/\\]{2}/i.exec(body);
  if (twice) fail(twice.index, `“${twice[0]}” is unclear. Use one mark between two frets.`);
  const found = [...body.matchAll(/([/\\])?(\d+)(b\d*)?([hp/\\])?/gi)];
  let read = 0;
  const notes = found.map((m) => {
    const at = m.index + (m[1]?.length ?? 0);
    const fret = Number(m[2]);
    if (fret > MAX_FRET || String(fret) !== m[2]) fail(at, `“${m[2]}” is not a fret from 0 to ${MAX_FRET}. Put a dash between separate notes.`);
    const stray = /[hpb/\\]/i.exec(body.slice(read, m.index));
    if (stray) fail(read + stray.index, `“${stray[0]}” must touch the fret it belongs to, as in 5h7, 7p5, 5/7, 7\\5 or 7b9.`);
    read = m.index + m[0].length;
    const note: TabNote = { string, fret };
    if (m[1]) note.slideIn = m[1] === '/' ? 'sib' : 'sia';
    if (m[3]) {
      // “7b” alone is the usual shorthand for a full bend.
      const steps = m[3].length > 1 ? Number(m[3].slice(1)) - fret : 2;
      if (steps < 1 || steps > MAX_BEND) fail(at, `“${m[2]}${m[3]}” is not a bend. Write the fret whose pitch you bend up to, as in 7b9, at most ${MAX_BEND} frets higher.`);
      note.bend = steps * 2;
    }
    return { at, end: at + m[2].length, width: m[2].length + (m[3]?.length ?? 0), after: read, mark: m[4]?.toLowerCase(), note };
  });
  const stray = /[hpb/\\]/i.exec(body.slice(read));
  if (stray) fail(read + stray.index, `“${stray[0]}” must touch the fret it belongs to, as in 5h7, 7p5, 5/7, 7\\5 or 7b9.`);
  notes.forEach(({ after, mark, note }, k) => {
    if (!mark) return;
    const next = notes[k + 1];
    const slide = mark === '/' || mark === '\\';
    if (next?.at !== after) {
      if (!slide) fail(after - 1, `“${mark}” needs a fret on both sides, as in 5h7 or 7p5.`);
      note.slideOut = mark === '/' ? 'sou' : 'sod';
      return;
    }
    const up = mark === 'h' || mark === '/';
    if (up ? next.note.fret <= note.fret : next.note.fret >= note.fret) fail(after - 1, `“${mark}” goes to a ${up ? 'higher' : 'lower'} fret, but ${note.fret}${mark}${next.note.fret} does not.`);
    note.to = { kind: slide ? 'slide' : (mark as 'h' | 'p'), fret: next.note.fret };
  });
  return notes.map(({ at, end, width, note }) => ({ line: row.line, at, end, width, note }));
}

/** Prefers musical note values over exact proportions. A length no single note has is worst, except on the last note, where it only leaves a rest. */
const awkward = (n: number, last: boolean) => ([32, 16, 8, 4].includes(n) ? 0 : n === 2 ? 0.3 : [24, 12, 6].includes(n) ? 0.4 : [3, 1].includes(n) ? 1 : last ? 0.5 : 4);

/** Shares the bar out by dash count. The last note takes what is left, since the padding before a bar line is arbitrary. */
function timeBar(events: Placed[], width: number): TabBeat[][] {
  if (!events.length) return [[]];
  // A dash or two before the first note is padding; more is a rest.
  const lead = events[0].at - 1 >= 3 ? events[0].at - 1 : 0;
  const columns = [lead];
  events.forEach((e, k) => columns.push(columns[k] + Math.max(1, (events[k + 1]?.at ?? width) - e.at - (e.width - 1))));
  const span = columns.at(-1)!;
  const bars = Math.max(1, Math.ceil(events.length / MAX_BAR_EVENTS), span > WIDE ? Math.round(span / BAR) : 0);
  const total = bars * BAR;
  const exact = total / span;
  let best: { cost: number; at: number[] } | undefined;
  for (const rate of [exact, 0.5, 2 / 3, 1, 4 / 3, 2, 8 / 3, 4, 16 / 3, 8, 32 / 3, 16, 32]) {
    const at = columns.slice(0, -1).map((c) => Math.round(c * rate));
    if (at.at(-1)! >= total || at.some((v, k) => k > 0 && v <= at[k - 1])) continue;
    const drift = at.reduce((sum, v, k) => sum + Math.abs(v - columns[k] * rate), 0);
    const odd = at.reduce((sum, v, k) => sum + awkward((at[k + 1] ?? total) - v, k === at.length - 1), 0);
    const cost = 1.5 * Math.abs(Math.log2(rate / exact)) + (drift + odd) / at.length;
    if (!best || cost < best.cost - 1e-9) best = { cost, at };
  }
  // Only when nothing above keeps every note apart: equal shares.
  const at = best?.at ?? events.map((_, k) => Math.floor((k * total) / events.length));
  const out: TabBeat[][] = Array.from({ length: bars }, () => []);
  events.forEach((e, k) => {
    const start = at[k] % BAR;
    const length = Math.min(BAR - start, (at[k + 1] ?? total) - at[k]);
    out[Math.floor(at[k] / BAR)].push({ notes: e.notes, at: start, length, ...(e.chord && { chord: e.chord }) });
  });
  return out;
}

/** Puts each chord name on the nearest note of its own bar. Returns how many found none. */
function placeChords(chords: { name: string; at: number }[], events: Placed[], start: number, bars: number[]): number {
  const barOf = (at: number) => bars.filter((b) => b < at).length;
  let from = 0;
  let unplaced = 0;
  for (const { name, at } of chords) {
    const column = at - start;
    const left = events.slice(from);
    // A name written on or right before a bar line starts the bar after it.
    const bar = barOf(Math.max(0, column) + 2);
    const near = left.filter((e) => barOf(e.at) === bar).sort((a, b) => Math.abs(a.at - column) - Math.abs(b.at - column) || b.at - a.at)[0] ?? left.find((e) => e.at >= column);
    if (!near) {
      unplaced++;
      continue;
    }
    near.chord = name;
    from = events.indexOf(near) + 1;
  }
  return unplaced;
}

function readBlock(rows: Row[], chords: { name: string; at: number }[]) {
  const top = rows[0];
  const notes = rows.flatMap((row, k) => {
    const read = readRow(row, k + 1);
    if (row.start !== top.start || row.body.length !== top.body.length) throw new Error(`Line ${row.line} does not line up with line ${top.line}. All six rows must start at the same column and have the same length.`);
    return read;
  });
  const lines: number[] = [];
  for (let c = 0; c < top.body.length; c++) {
    const bars = rows.filter((row) => row.body[c] === '|').length;
    if (bars && bars < rows.length) throw new Error(`Bar lines do not line up at column ${top.start + c + 1} in the block starting on line ${top.line}.`);
    if (bars) lines.push(c);
  }
  notes.sort((a, b) => a.at - b.at || a.note.string - b.note.string);
  const events: Placed[] = [];
  for (const { line, at, end, width, note } of notes) {
    const group = events.at(-1);
    if (group?.at === at) {
      group.notes.push(note);
      group.end = Math.max(group.end, end);
      group.width = Math.max(group.width, width);
    } else if (group && group.end > at) throw new Error(`Line ${line}, column ${top.start + at + 1}: fret ${note.fret} overlaps another fret but starts at a different column. Line up the first digits if they sound together, or separate them.`);
    else events.push({ at, end, width, notes: [note] });
  }
  const unplaced = placeChords(chords, events, top.start, lines);
  const bars: TabBeat[][] = [];
  let from = 0;
  for (const to of [...lines, top.body.length]) {
    const inside = events.filter((e) => e.at >= from && e.at < to).map((e) => ({ ...e, at: e.at - from }));
    // Double bar lines and stubs at the end of a row are not bars.
    if (inside.length || to - from >= 3) bars.push(...timeBar(inside, to - from));
    from = to + 1;
  }
  return { events, bars, unplaced };
}

/** Reads complete six-row blocks (e B G D A E, high to low, standard tuning); throws a readable error for anything unclear. */
export function parseAsciiTab(text: string): AsciiTab {
  const events: TabNote[][] = [];
  const bars: TabBeat[][] = [];
  let block: Row[] = [];
  let blocks = 0;
  let ignoredLines = 0;
  let unplacedChords = 0;
  /** Chord names on the last line of text, for the block right below it. */
  let chords: { name: string; at: number }[] = [];
  const finish = () => {
    if (block.length) throw new Error(`The block starting on line ${block[0].line} has ${block.length} of 6 rows. Keep all six rows (e B G D A E) together, with no gaps.`);
  };
  const drop = () => {
    if (chords.length) ignoredLines++;
    chords = [];
  };
  text.split(/\r\n?|\n/).forEach((raw, i) => {
    const line = i + 1;
    const names = block.length ? null : chordLine(raw);
    const match = names ? null : ROW.exec(raw.trimEnd());
    if (!match) {
      if (UNNAMED_ROW.test(raw)) throw new Error(`Line ${line} looks like a tab row but has no string name. Start the rows with e B G D A E.`);
      finish();
      if (/\b(?:capo|tuning|tuned)\b/i.test(raw) && !STANDARD.test(raw)) throw new Error(`Line ${line} mentions a capo or tuning. Only standard tuning without a capo is supported.`);
      if (!raw.trim()) return;
      drop();
      if (names) chords = names;
      else if (blocks || !bpmIn(raw)) ignoredLines++;
      return;
    }
    const expected = STRINGS[block.length];
    if (match[2].toUpperCase() !== expected) throw new Error(`Line ${line}: expected the ${expected} string but found “${match[2]}”. Rows must be e B G D A E, high to low, in standard tuning.`);
    block.push({ line, start: match[1].length, body: match[3] });
    if (block.length < STRINGS.length) return;
    const read = readBlock(block, chords);
    events.push(...read.events.map((e) => e.notes));
    bars.push(...read.bars);
    unplacedChords += read.unplaced;
    chords = [];
    block = [];
    blocks++;
  });
  finish();
  drop();
  if (!blocks) throw new Error('No tab rows found. Each block needs six rows starting with e B G D A E.');
  if (!events.length) throw new Error('The tab rows contain no fret numbers.');
  if (events.length > MAX_EVENTS) throw new Error(`This tab has more than ${MAX_EVENTS} notes and chords. Split it into parts.`);
  // Blank rows before and after the music are templates, not rests.
  const played = bars.slice(bars.findIndex((b) => b.length), bars.findLastIndex((b) => b.length) + 1);
  const bpm = detectBpm(text);
  return { events, bars: played, ...(bpm && { bpm }), unplacedChords, ignoredLines };
}

// Longest first: [32nd notes, alphaTex duration, dotted].
const VALUES: [number, number, boolean][] = [[32, 1, false], [24, 2, true], [16, 2, false], [12, 4, true], [8, 4, false], [6, 8, true], [4, 8, false], [3, 16, true], [2, 16, false], [1, 32, false]];

/** `setup` is alphaTex tuning and capo. No instrument is written, because the text names none: the player picks a clean guitar. */
export function asciiTabToTex({ bars }: AsciiTab, bpm: number, setup = ''): string {
  if (!Number.isInteger(bpm) || bpm < 30 || bpm > 300) throw new Error('Practice BPM must be a whole number from 30 to 300.');
  // What alphaTab sees as the next beat, rests included. It looks for the end of a slide or slur only there.
  const beats: { beat: TabBeat | null; duration: string; dotted: boolean; bar: number }[] = [];
  bars.forEach((bar, b) => {
    let at = 0;
    const write = (beat: TabBeat | null, length: number) => {
      for (let first = beat, left = length; left > 0; first = null) {
        const [size, value, dotted] = VALUES.find(([v]) => v <= left)!;
        // Lengths no single note has end in a short rest: a tie would look like a second pluck.
        beats.push({ beat: first, duration: String(value), dotted, bar: b });
        left -= size;
      }
      at += length;
    };
    for (const beat of bar) {
      if (beat.at > at) write(null, beat.at - at);
      write(beat, beat.length);
    }
    if (at < BAR) write(null, BAR - at);
  });
  const effects = new Map<TabNote, string[]>();
  const add = (note: TabNote, ...more: string[]) => effects.set(note, [...(effects.get(note) ?? []), ...more]);
  let links = 0;
  beats.forEach(({ beat }, i) => beat?.notes.forEach((note) => {
    if (note.slideIn) add(note, note.slideIn);
    if (note.bend) add(note, `b (0 ${note.bend})`);
    if (note.slideOut) add(note, note.slideOut);
    if (!note.to) return;
    const effect = note.to.kind === 'slide' ? 'sl' : 'h';
    const end = beats.findIndex((b, k) => k > i && b.beat?.notes.some((n) => n.string === note.string));
    if (end === i + 1) return add(note, effect);
    // Another string or a short rest comes in between, so both ends carry the same link name.
    const link = `${effect} "L${++links}"`;
    add(note, link);
    add(beats[end].beat!.notes.find((n) => n.string === note.string)!, link);
  }));
  const text = bars.map(() => [] as string[]);
  for (const { beat, duration, dotted, bar } of beats) {
    const notes = beat?.notes.map((n) => `${n.fret}.${n.string}${effects.has(n) ? `{${effects.get(n)!.join(' ')}}` : ''}`).join(' ');
    const marks = [dotted && 'd', beat?.chord && `ch "${beat.chord}"`].filter(Boolean).join(' ');
    text[bar].push(`${notes ? `(${notes})` : 'r'}.${duration}${marks && `{${marks}}`}`);
  }
  return `\\tempo ${bpm}\n${setup}.\n${text.map((b) => b.join(' ')).join(' |\n')}\n`;
}
