// Reads plain-text guitar tab. It uses only the positions in the text; it never adds, moves or guesses notes.
const STRINGS = ['E', 'B', 'G', 'D', 'A', 'E'];
const MAX_FRET = 24;
const MAX_EVENTS = 4000;
const BEATS_PER_BAR = 4;
// A string name followed by a bar line, or directly by dashes.
const ROW = /^(\s*([A-Ga-g][#b]?)(?:\s*\||(?=--|-\d)))(.*)$/;
const UNNAMED_ROW = /^(?=.*--)(?=.*[\d|])[\s\d|hpbrx/\\~()-]+$/i;
const STANDARD = /^\W*(?:standard tuning(?:\W*E\W*A\W*D\W*G\W*B\W*E)?|tuning\W*(?:standard|E\W*A\W*D\W*G\W*B\W*E)|no capo|capo\W*(?:none|no|0))\W*$/i;

interface Row { line: number; start: number; body: string }
export interface TabNote { string: number; fret: number }
export interface AsciiTab {
  /** Notes that share a column, in reading order. */
  events: TabNote[][];
  /** Lines of other text (titles, chord names, lyrics) that were left out. */
  ignoredLines: number;
}

function readBlock(rows: Row[]): TabNote[][] {
  const top = rows[0];
  for (const row of rows) {
    const bad = /[^\d|-]/.exec(row.body);
    if (bad) throw new Error(`Line ${row.line}, column ${row.start + bad.index + 1}: “${bad[0]}” is not supported. Use only fret numbers, - and |. Techniques, mutes, repeats and spaces cannot be read.`);
    if (row.start !== top.start || row.body.length !== top.body.length) throw new Error(`Line ${row.line} does not line up with line ${top.line}. All six rows must start at the same column and have the same length.`);
  }
  for (let c = 0; c < top.body.length; c++) {
    const bars = rows.filter((row) => row.body[c] === '|').length;
    if (bars && bars < rows.length) throw new Error(`Bar lines do not line up at column ${top.start + c + 1} in the block starting on line ${top.line}.`);
  }
  const notes = rows.flatMap((row, k) => [...row.body.matchAll(/\d+/g)].map((m) => {
    const fret = Number(m[0]);
    if (fret > MAX_FRET || String(fret) !== m[0]) throw new Error(`Line ${row.line}, column ${row.start + m.index! + 1}: “${m[0]}” is not a fret from 0 to ${MAX_FRET}. Put a dash between separate notes.`);
    return { line: row.line, at: m.index!, end: m.index! + m[0].length, string: k + 1, fret };
  }));
  notes.sort((a, b) => a.at - b.at || a.string - b.string);
  const groups: (typeof notes)[] = [];
  for (const note of notes) {
    const group = groups.at(-1);
    if (group && group[0].at === note.at) group.push(note);
    else if (group?.some((n) => n.end > note.at)) throw new Error(`Line ${note.line}, column ${top.start + note.at + 1}: fret ${note.fret} overlaps another fret but starts at a different column. Line up the first digits if they sound together, or separate them.`);
    else groups.push([note]);
  }
  return groups.map((group) => group.map(({ string, fret }) => ({ string, fret })));
}

/** Reads complete six-row blocks (e B G D A E, high to low, standard tuning); throws a readable error for anything unclear. */
export function parseAsciiTab(text: string): AsciiTab {
  const events: TabNote[][] = [];
  let block: Row[] = [];
  let blocks = 0;
  let ignoredLines = 0;
  const finish = () => {
    if (block.length) throw new Error(`The block starting on line ${block[0].line} has ${block.length} of 6 rows. Keep all six rows (e B G D A E) together, with no gaps.`);
  };
  text.split(/\r\n?|\n/).forEach((raw, i) => {
    const line = i + 1;
    const match = ROW.exec(raw.trimEnd());
    if (!match) {
      if (UNNAMED_ROW.test(raw)) throw new Error(`Line ${line} looks like a tab row but has no string name. Start the rows with e B G D A E.`);
      finish();
      if (/\b(?:capo|tuning|tuned)\b/i.test(raw) && !STANDARD.test(raw)) throw new Error(`Line ${line} mentions a capo or tuning. Only standard tuning without a capo is supported.`);
      if (raw.trim()) ignoredLines++;
      return;
    }
    const expected = STRINGS[block.length];
    if (match[2].toUpperCase() !== expected) throw new Error(`Line ${line}: expected the ${expected} string but found “${match[2]}”. Rows must be e B G D A E, high to low, in standard tuning.`);
    block.push({ line, start: match[1].length, body: match[3] });
    if (block.length < STRINGS.length) return;
    for (const event of readBlock(block)) events.push(event);
    block = [];
    blocks++;
  });
  finish();
  if (!blocks) throw new Error('No tab rows found. Each block needs six rows starting with e B G D A E.');
  if (!events.length) throw new Error('The tab rows contain no fret numbers.');
  if (events.length > MAX_EVENTS) throw new Error(`This tab has more than ${MAX_EVENTS} notes and chords. Split it into parts.`);
  return { events, ignoredLines };
}

/** Text tab carries no rhythm, so every event is one beat. The last bar is filled up with rests. */
export function asciiTabToTex({ events }: AsciiTab, bpm: number): string {
  if (!Number.isInteger(bpm) || bpm < 30 || bpm > 300) throw new Error('Practice BPM must be a whole number from 30 to 300.');
  const beats = events.map((event) => `(${event.map((n) => `${n.fret}.${n.string}`).join(' ')}).4`);
  while (beats.length % BEATS_PER_BAR) beats.push('r.4');
  const bars = Array.from({ length: beats.length / BEATS_PER_BAR }, (_, i) => beats.slice(i * BEATS_PER_BAR, (i + 1) * BEATS_PER_BAR).join(' '));
  return `\\tempo ${bpm}\n\\instrument 27\n.\n${bars.join(' |\n')}\n`;
}
