/**
 * Deterministic normalizer for six-string ASCII guitar tab.
 *
 * Conventions:
 * - Rows are supplied high-to-low; string 1 is the first row.
 * - Columns are zero-based offsets into a row body (after its label).
 *   Source line numbers are one-based.
 * - Adjacent digits form one fret number: '12' is fret 12, never 1 then 2.
 * - Frets are never transposed for capo or tuning, and repeats are never expanded.
 * - Spacing is not rhythm, so every duration is 'unknown'.
 * - An 'xN' suffix after the final bar line is a repeat count, not a mute.
 * - Anything that cannot be interpreted is reported, not guessed.
 */

export type Severity = 'info' | 'warning' | 'error';

export type DiagnosticCode =
  | 'AMBIGUOUS_ALIGNMENT'
  | 'AMBIGUOUS_BEND'
  | 'AMBIGUOUS_FRET'
  | 'AMBIGUOUS_ROWS'
  | 'BARLINE_MISMATCH'
  | 'CAPO_CONFLICT'
  | 'CAPO_UNKNOWN'
  | 'CAPO_UNRESOLVED'
  | 'DURATION_UNKNOWN'
  | 'IGNORED_TEXT'
  | 'LABELS_MISSING'
  | 'NO_TAB_FOUND'
  | 'REPEAT_COUNT'
  | 'REPEAT_SIGN'
  | 'ROW_ORDER_CONFLICT'
  | 'ROW_START_MISMATCH'
  | 'ROW_WIDTH_MISMATCH'
  | 'TECHNIQUE_ENDPOINT_UNKNOWN'
  | 'TUNING_CONFLICT'
  | 'TUNING_UNKNOWN'
  | 'TUNING_UNRESOLVED'
  | 'UNKNOWN_SYMBOL';

export interface Diagnostic {
  code: DiagnosticCode;
  severity: Severity;
  message: string;
  line?: number;
  string?: number;
  column?: number;
}

interface EventBase {
  string: number;
  column: number;
  /** Exact source characters. */
  raw: string;
  duration: 'unknown';
}

export interface FretEvent extends EventBase {
  type: 'fret';
  fret: number;
  /** Bend and release targets describe pitch, not separately fretted notes. */
  role: 'fret' | 'bend-target' | 'release-target';
}

export interface MuteEvent extends EventBase {
  type: 'mute';
}

export interface AmbiguousFretEvent extends EventBase {
  type: 'ambiguous-fret';
}

export type Technique =
  | 'hammer-on'
  | 'pull-off'
  | 'slide-up'
  | 'slide-down'
  | 'slide'
  | 'bend'
  | 'release';

export interface TechniqueEvent extends EventBase {
  type: 'technique';
  technique: Technique;
  /** Null means no directly adjacent, unambiguous fret was supplied. */
  fromFret: number | null;
  toFret: number | null;
}

export type TabEvent = FretEvent | MuteEvent | AmbiguousFretEvent | TechniqueEvent;

export interface RepeatSign {
  kind: 'start' | 'end';
  column: number;
  /** Strings on which the sign was written. */
  strings: number[];
}

export interface NormalizedRow {
  string: number;
  line: number;
  label: string | null;
  /** Source body with technique and mute letters lowercased. */
  body: string;
  repeatCount: number | null;
}

export interface TabSystem {
  rows: NormalizedRow[];
  /** Columns where all six rows contain a bar line. */
  barlines: number[];
  repeats: RepeatSign[];
  /** Sorted by column, then string. */
  events: TabEvent[];
}

export interface UnparsedBlock {
  startLine: number;
  lines: string[];
}

export interface TuningInfo {
  highToLow: string[] | null;
  source: 'option' | 'labels' | 'unknown';
  /** Tuning header values exactly as written, apart from outer whitespace. */
  declared: string[];
}

export interface CapoInfo {
  /** Zero means explicitly no capo; null means unknown. */
  fret: number | null;
  source: 'option' | 'header' | 'unknown';
  declared: string[];
}

export interface NormalizedTab {
  tuning: TuningInfo;
  capo: CapoInfo;
  systems: TabSystem[];
  unparsed: UnparsedBlock[];
  diagnostics: Diagnostic[];
  /** Parsed systems only. Tuning, capo and unparsed blocks remain separate fields. */
  normalizedText: string;
}

export interface NormalizeOptions {
  /** Six note names, high-to-low, for example ['E', 'B', 'G', 'D', 'A', 'E']. */
  tuning?: readonly string[];
  /** Non-negative integer; zero means no capo. */
  capo?: number;
  /** Largest accepted fret number. Defaults to 36. */
  maxFret?: number;
}

interface SourceRow {
  line: number;
  source: string;
  label: string | null;
  body: string;
  bodyStart: number;
  repeatCount: number | null;
}

type Report = (diagnostic: Diagnostic) => void;

const STRING_COUNT = 6;
const DEFAULT_MAX_FRET = 36;
const STANDARD_LOW_TO_HIGH = ['E', 'A', 'D', 'G', 'B', 'E'];

const TECHNIQUES: ReadonlyMap<string, Technique> = new Map<string, Technique>([
  ['h', 'hammer-on'],
  ['p', 'pull-off'],
  ['/', 'slide-up'],
  ['\\', 'slide-down'],
  ['s', 'slide'],
  ['b', 'bend'],
  ['^', 'bend'],
  ['r', 'release'],
]);

function pitchClass(note: string): number {
  const natural = 'C D EF G A B'.indexOf(note.charAt(0).toUpperCase());
  const accidental = note.charAt(1);
  const shift = accidental === '#' ? 1 : accidental === 'b' ? -1 : 0;
  return (natural + shift + 12) % 12;
}

function sameNotes(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((note, index) => {
      const other = right[index];
      return other !== undefined && pitchClass(note) === pitchClass(other);
    })
  );
}

function readRow(source: string, line: number): SourceRow | null {
  const text = source.trim();
  const indent = source.length - source.trimStart().length;
  const labelled =
    /^([A-Ga-g][#b]?\d?)\s*(?=\|)/.exec(text) ??
    /^([A-Ga-g][#b]?)\s*(?=-[-\d|xX])/.exec(text);

  let label: string | null = null;
  let body = text;
  let bodyStart = indent;

  if (labelled) {
    label = labelled[1] ?? null;
    body = text.slice(labelled[0].length);
    bodyStart += labelled[0].length;
  } else if (!/^[-|\dxX/\\(:*]/.test(text) || !/[-|]/.test(text)) {
    return null;
  }

  let repeatCount: number | null = null;
  const suffix = /^(.*\|)\s*[xX](\d{1,3})$/.exec(body);
  if (suffix) {
    body = suffix[1] ?? body;
    repeatCount = Number(suffix[2]);
  }

  return { line, source, label, body, bodyStart, repeatCount };
}

function scanRow(
  row: SourceRow,
  string: number,
  maxFret: number,
  report: Report,
): { events: TabEvent[]; signs: { kind: 'start' | 'end'; column: number }[] } {
  const { body, line } = row;
  const events: TabEvent[] = [];
  const signs: { kind: 'start' | 'end'; column: number }[] = [];
  let column = 0;

  while (column < body.length) {
    const character = body.charAt(column);
    const previous = events.at(-1);
    const adjacent =
      previous !== undefined && previous.column + previous.raw.length === column
        ? previous
        : undefined;

    if (character === '-' || character === '|') {
      column += 1;
      continue;
    }

    if (/\d/.test(character)) {
      let end = column + 1;
      while (/\d/.test(body.charAt(end))) end += 1;
      const raw = body.slice(column, end);
      const fret = Number(raw);
      const base = { string, column, raw, duration: 'unknown' as const };

      if (raw.length > 2 || (raw.length > 1 && raw.startsWith('0')) || fret > maxFret) {
        events.push({ type: 'ambiguous-fret', ...base });
        report({
          code: 'AMBIGUOUS_FRET',
          severity: 'warning',
          message: `Digit run '${raw}' is not an unambiguous fret from 0 to ${maxFret}; no fret was chosen.`,
          line,
          string,
          column,
        });
      } else {
        let role: FretEvent['role'] = 'fret';
        if (adjacent?.type === 'technique') {
          adjacent.toFret = fret;
          if (adjacent.fromFret !== null) {
            if (adjacent.technique === 'bend') role = 'bend-target';
            if (adjacent.technique === 'release') role = 'release-target';
          }
        }
        events.push({ type: 'fret', ...base, fret, role });
      }
      column = end;
      continue;
    }

    const canonical = character.toLowerCase();
    const technique = TECHNIQUES.get(canonical);
    if (canonical === 'x') {
      events.push({ type: 'mute', string, column, raw: character, duration: 'unknown' });
    } else if (technique !== undefined) {
      events.push({
        type: 'technique',
        string,
        column,
        raw: character,
        duration: 'unknown',
        technique,
        fromFret: adjacent?.type === 'fret' ? adjacent.fret : null,
        toFret: null,
      });
    } else {
      const isDot = character === ':' || character === '*';
      const starts = isDot && body.charAt(column - 1) === '|';
      const ends = isDot && body.charAt(column + 1) === '|';
      if (starts) signs.push({ kind: 'start', column });
      if (ends) signs.push({ kind: 'end', column });
      if (!starts && !ends) {
        report({
          code: 'UNKNOWN_SYMBOL',
          severity: 'warning',
          message: `Symbol ${JSON.stringify(character)} was preserved in the row but not interpreted.`,
          line,
          string,
          column,
        });
      }
    }
    column += 1;
  }

  for (const event of events) {
    if (event.type !== 'technique') continue;
    if (event.fromFret === null || event.toFret === null) {
      report({
        code: 'TECHNIQUE_ENDPOINT_UNKNOWN',
        severity: 'warning',
        message: `The ${event.technique} notation has an unspecified endpoint; none was inferred.`,
        line,
        string,
        column: event.column,
      });
    } else if (event.technique === 'bend' && event.toFret <= event.fromFret) {
      report({
        code: 'AMBIGUOUS_BEND',
        severity: 'warning',
        message: 'The bend target is not above its source and may be an interval or fraction.',
        line,
        string,
        column: event.column,
      });
    }
  }

  return { events, signs };
}

function parseSystem(rows: SourceRow[], maxFret: number, report: Report): TabSystem {
  const line = rows[0]?.line;
  const at = line === undefined ? {} : { line };
  const missing = rows.filter((row) => row.label === null).length;
  if (missing > 0) {
    report({
      code: 'LABELS_MISSING',
      severity: missing === STRING_COUNT ? 'info' : 'warning',
      message: `${missing} of 6 rows have no label; the high-to-low input order was used.`,
      ...at,
    });
  }

  if (
    new Set(rows.map((row) => row.bodyStart)).size > 1 &&
    !rows.every((row) => row.body.startsWith('|'))
  ) {
    report({
      code: 'ROW_START_MISMATCH',
      severity: 'warning',
      message: 'Row bodies start at different source columns; vertical alignment is uncertain.',
      ...at,
    });
  }

  const widths = rows.map((row) => row.body.length);
  if (new Set(widths).size > 1) {
    report({
      code: 'ROW_WIDTH_MISMATCH',
      severity: 'warning',
      message: `Row widths differ (${widths.join(', ')}); no padding was added.`,
      ...at,
    });
  }

  const events: TabEvent[] = [];
  const repeats = new Map<string, RepeatSign>();
  rows.forEach((row, index) => {
    const string = index + 1;
    const scanned = scanRow(row, string, maxFret, report);
    events.push(...scanned.events);
    for (const sign of scanned.signs) {
      const key = `${sign.column}:${sign.kind}`;
      const existing = repeats.get(key);
      if (existing) existing.strings.push(string);
      else repeats.set(key, { ...sign, strings: [string] });
    }
    if (row.repeatCount !== null) {
      report({
        code: 'REPEAT_COUNT',
        severity: 'info',
        message: `Repeat count x${row.repeatCount} was recorded but not expanded.`,
        line: row.line,
        string,
      });
    }
  });
  events.sort((left, right) => left.column - right.column || left.string - right.string);

  const repeatSigns = [...repeats.values()].sort(
    (left, right) =>
      left.column - right.column ||
      (left.kind === right.kind ? 0 : left.kind === 'end' ? -1 : 1),
  );
  for (const sign of repeatSigns) {
    report({
      code: 'REPEAT_SIGN',
      severity: 'info',
      message: `Repeat ${sign.kind} on string(s) ${sign.strings.join(', ')} was recorded but not expanded.`,
      column: sign.column,
      ...at,
    });
  }

  const barlines: number[] = [];
  for (let column = 0; column < Math.max(...widths); column += 1) {
    const count = rows.filter((row) => row.body.charAt(column) === '|').length;
    if (count === STRING_COUNT) barlines.push(column);
    else if (count > 0) {
      report({
        code: 'BARLINE_MISMATCH',
        severity: 'warning',
        message: `Only ${count} of 6 rows have a bar line at this column.`,
        column,
        ...at,
      });
    }
  }

  const positions = events.filter((event) => event.type !== 'technique');
  const overlaps = new Set<number>();
  for (const event of positions) {
    if (
      event.raw.length > 1 &&
      positions.some(
        (other) =>
          other.string !== event.string &&
          other.column > event.column &&
          other.column < event.column + event.raw.length,
      )
    ) {
      overlaps.add(event.column);
    }
  }
  for (const column of overlaps) {
    report({
      code: 'AMBIGUOUS_ALIGNMENT',
      severity: 'warning',
      message: 'A multi-digit position overlaps a later-starting position; simultaneity is uncertain.',
      column,
      ...at,
    });
  }

  return {
    rows: rows.map((row, index) => ({
      string: index + 1,
      line: row.line,
      label: row.label,
      body: row.body.replace(/[XHPSBR]/g, (letter) => letter.toLowerCase()),
      repeatCount: row.repeatCount,
    })),
    barlines,
    repeats: repeatSigns,
    events,
  };
}

function completeLabels(rows: readonly { label: string | null }[]): string[] | null {
  const labels = rows.flatMap((row) => (row.label === null ? [] : [row.label]));
  return labels.length === STRING_COUNT ? labels : null;
}

function parseTuningHeader(value: string): string[] | null {
  if (!/^(?:[A-Ge][#b]?\d?[\s,-]*){6}$/.test(value)) return null;
  return value.match(/[A-Ge][#b]?\d?/g);
}

function resolveTuning(
  option: readonly string[] | undefined,
  declared: string[],
  systems: readonly TabSystem[],
  report: Report,
): TuningInfo {
  const labelSets = systems.flatMap((system) => {
    const labels = completeLabels(system.rows);
    return labels === null ? [] : [labels];
  });
  const base = option ?? labelSets[0];
  let conflict = false;

  if (base && labelSets.some((labels) => !sameNotes(base, labels))) {
    conflict = true;
    report({
      code: 'TUNING_CONFLICT',
      severity: 'warning',
      message: 'Row labels disagree with each other or with the supplied tuning.',
    });
  }

  for (const value of declared) {
    const notes = parseTuningHeader(value);
    if (notes === null || base === undefined) {
      report({
        code: 'TUNING_UNRESOLVED',
        severity: 'warning',
        message: `Tuning header ${JSON.stringify(value)} does not establish six notes in a known order.`,
      });
    } else if (!sameNotes(notes, base) && !sameNotes([...notes].reverse(), base)) {
      conflict = true;
      report({
        code: 'TUNING_CONFLICT',
        severity: 'warning',
        message: `Tuning header ${JSON.stringify(value)} disagrees with the option or row labels.`,
      });
    }
  }

  if (option) return { highToLow: [...option], source: 'option', declared };
  if (base && !conflict) return { highToLow: [...base], source: 'labels', declared };
  report({
    code: 'TUNING_UNKNOWN',
    severity: 'info',
    message: 'Tuning is unknown; standard tuning was not assumed.',
  });
  return { highToLow: null, source: 'unknown', declared };
}

function parseCapo(value: string): number | null {
  if (/^no\s+capo$/i.test(value)) return 0;
  const detail = value.replace(/^capo\s*[:=]?\s*/i, '');
  if (/^(?:none|no|off)$/i.test(detail)) return 0;
  const match = /^(?:(?:on|at)\s+)?(?:fret\s+)?(\d{1,2})(?:st|nd|rd|th)?(?:\s+fret)?$/i.exec(detail);
  return match ? Number(match[1]) : null;
}

function resolveCapo(option: number | undefined, declared: string[], report: Report): CapoInfo {
  const values = new Set<number>();
  let unresolved = false;
  for (const value of declared) {
    const fret = parseCapo(value);
    if (fret === null) {
      unresolved = true;
      report({
        code: 'CAPO_UNRESOLVED',
        severity: 'warning',
        message: `Capo declaration ${JSON.stringify(value)} could not be interpreted.`,
      });
    } else {
      values.add(fret);
    }
  }

  const all = new Set(values);
  if (option !== undefined) all.add(option);
  if (all.size > 1) {
    report({
      code: 'CAPO_CONFLICT',
      severity: 'warning',
      message: `Conflicting capo positions were supplied: ${[...all].join(', ')}.`,
    });
  }

  if (option !== undefined) return { fret: option, source: 'option', declared };
  const only = [...values][0];
  if (values.size === 1 && only !== undefined && !unresolved) {
    return { fret: only, source: 'header', declared };
  }
  report({
    code: 'CAPO_UNKNOWN',
    severity: 'info',
    message: 'Capo position is unknown; no capo position was assumed.',
  });
  return { fret: null, source: 'unknown', declared };
}

function renderSystem(system: TabSystem): string {
  const width = Math.max(...system.rows.map((row) => row.label?.length ?? 0));
  return system.rows
    .map((row) => {
      const suffix = row.repeatCount === null ? '' : ` x${row.repeatCount}`;
      return `${(row.label ?? '').padEnd(width)}${row.body}${suffix}`;
    })
    .join('\n');
}

function validateOptions(options: NormalizeOptions): void {
  const { tuning, capo, maxFret } = options;
  if (
    tuning !== undefined &&
    (tuning.length !== STRING_COUNT || !tuning.every((note) => /^[A-Ga-g][#b]?\d?$/.test(note)))
  ) {
    throw new TypeError('tuning must contain six note names ordered high-to-low');
  }
  if (capo !== undefined && (!Number.isInteger(capo) || capo < 0)) {
    throw new RangeError('capo must be a non-negative integer');
  }
  if (maxFret !== undefined && (!Number.isInteger(maxFret) || maxFret < 0 || maxFret > 99)) {
    throw new RangeError('maxFret must be an integer from 0 to 99');
  }
}

/**
 * Normalize tab text. Problems in the text become diagnostics; only invalid
 * options throw. Blocks without exactly six rows are retained in `unparsed`.
 */
export function normalizeGuitarTab(input: string, options: NormalizeOptions = {}): NormalizedTab {
  validateOptions(options);
  const maxFret = options.maxFret ?? DEFAULT_MAX_FRET;
  const diagnostics: Diagnostic[] = [];
  const report: Report = (diagnostic) => {
    diagnostics.push(diagnostic);
  };
  const systems: TabSystem[] = [];
  const unparsed: UnparsedBlock[] = [];
  const tunings: string[] = [];
  const capos: string[] = [];
  let block: SourceRow[] = [];

  const flush = (): void => {
    const rows = block;
    block = [];
    const first = rows[0];
    if (!first) return;
    const labels = completeLabels(rows);
    const reversed = labels !== null && sameNotes(labels, STANDARD_LOW_TO_HIGH);
    if (rows.length !== STRING_COUNT || reversed) {
      unparsed.push({ startLine: first.line, lines: rows.map((row) => row.source) });
      report({
        code: reversed ? 'ROW_ORDER_CONFLICT' : 'AMBIGUOUS_ROWS',
        severity: 'error',
        message: reversed
          ? 'Labels indicate low-to-high rows, but high-to-low is required; rows were not reordered.'
          : `Expected 6 adjacent tab rows but found ${rows.length}; no rows were added, removed or regrouped.`,
        line: first.line,
      });
      return;
    }
    systems.push(parseSystem(rows, maxFret, report));
  };

  input
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\n|\r/)
    .forEach((source, index) => {
      const line = index + 1;
      const text = source.trim();
      const tuning = /^tuning\b\s*[:=]?\s*(.*)$/i.exec(text);
      const isCapo = /^(?:no\s+capo|capo\b.*)$/i.test(text);
      const row = tuning || isCapo ? null : readRow(source, line);
      if (row) {
        block.push(row);
        return;
      }
      flush();
      if (tuning) tunings.push(tuning[1] ?? '');
      else if (isCapo) capos.push(text);
      else if (text !== '') {
        report({
          code: 'IGNORED_TEXT',
          severity: 'info',
          message: `Text was not interpreted as tab: ${JSON.stringify(text)}`,
          line,
        });
      }
    });
  flush();

  if (systems.length === 0) {
    report({
      code: 'NO_TAB_FOUND',
      severity: 'error',
      message: 'No unambiguous six-row tab system was found.',
    });
  } else {
    report({
      code: 'DURATION_UNKNOWN',
      severity: 'info',
      message: 'ASCII spacing does not specify rhythm; all event durations are unknown.',
    });
  }

  const tuning = resolveTuning(options.tuning, tunings, systems, report);
  const capo = resolveCapo(options.capo, capos, report);
  return {
    tuning,
    capo,
    systems,
    unparsed,
    diagnostics,
    normalizedText: systems.map(renderSystem).join('\n\n'),
  };
}

