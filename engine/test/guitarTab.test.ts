import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeGuitarTab } from '../src/guitarTab.ts';
import type { DiagnosticCode, NormalizedTab, TabSystem } from '../src/guitarTab.ts';

// All fixtures are arbitrary notation samples, not excerpts from songs.
const LABELS = ['e', 'B', 'G', 'D', 'A', 'E'];

function fixture(
  supplied: Readonly<Record<number, string>> = {},
  labels: readonly string[] = LABELS,
): string {
  const width = Math.max(8, ...Object.values(supplied).map((body) => body.length));
  const blank = `|${'-'.repeat(width - 2)}|`;
  return labels.map((label, index) => `${label}${supplied[index + 1] ?? blank}`).join('\n');
}

function onlySystem(result: NormalizedTab): TabSystem {
  assert.equal(result.systems.length, 1);
  const system = result.systems[0];
  assert.ok(system);
  return system;
}

function hasCode(result: NormalizedTab, code: DiagnosticCode): boolean {
  return result.diagnostics.some((diagnostic) => diagnostic.code === code);
}

test('preserves frets, columns, mutes and bar lines', () => {
  const blank = '|------|-----|';
  const bodies = { 1: '|--12--|--X--|', 2: blank, 3: blank, 4: blank, 5: blank, 6: blank };
  const result = normalizeGuitarTab(fixture(bodies));
  const system = onlySystem(result);
  assert.deepEqual(system.barlines, [0, 7, 13]);
  assert.deepEqual(system.events, [
    { type: 'fret', string: 1, column: 3, raw: '12', duration: 'unknown', fret: 12, role: 'fret' },
    { type: 'mute', string: 1, column: 10, raw: 'X', duration: 'unknown' },
  ]);
  assert.equal(system.rows[0]?.body, '|--12--|--x--|');
  assert.ok(hasCode(result, 'DURATION_UNKNOWN'));
});

test('silent rows do not produce events', () => {
  assert.deepEqual(onlySystem(normalizeGuitarTab(fixture())).events, []);
});

test('parses techniques and distinguishes bend targets from fretted notes', () => {
  const system = onlySystem(normalizeGuitarTab(fixture({ 2: '|-5h7p5-7/9\\7-3s4-7b9r7-|' })));
  const techniques = system.events.flatMap((event) =>
    event.type === 'technique' ? [[event.technique, event.fromFret, event.toFret]] : [],
  );
  assert.deepEqual(techniques, [
    ['hammer-on', 5, 7],
    ['pull-off', 7, 5],
    ['slide-up', 7, 9],
    ['slide-down', 9, 7],
    ['slide', 3, 4],
    ['bend', 7, 9],
    ['release', 9, 7],
  ]);
  const roles = system.events.flatMap((event) => (event.type === 'fret' ? [event.role] : []));
  assert.deepEqual(roles.slice(-3), ['fret', 'bend-target', 'release-target']);
});

test('reports missing technique endpoints without inventing them', () => {
  const result = normalizeGuitarTab(fixture({ 3: '|--7b--/5--4h--|' }));
  const missing = result.diagnostics.filter(
    (diagnostic) => diagnostic.code === 'TECHNIQUE_ENDPOINT_UNKNOWN',
  );
  assert.equal(missing.length, 3);
  const frets = onlySystem(result).events.flatMap((event) =>
    event.type === 'fret' ? [event.fret] : [],
  );
  assert.deepEqual(frets, [7, 5, 4]);
});

test('reports a bend target that may be a fraction', () => {
  assert.ok(hasCode(normalizeGuitarTab(fixture({ 2: '|--7b1/2--|' })), 'AMBIGUOUS_BEND'));
});

test('accepts unlabelled rows and does not infer tuning or capo', () => {
  const result = normalizeGuitarTab(fixture({}, ['', '', '', '', '', '']));
  onlySystem(result);
  assert.equal(result.tuning.highToLow, null);
  assert.equal(result.capo.fret, null);
  assert.ok(hasCode(result, 'LABELS_MISSING'));
  assert.ok(hasCode(result, 'TUNING_UNKNOWN'));
  assert.ok(hasCode(result, 'CAPO_UNKNOWN'));
});

test('retains blocks with too few or too many rows without parsing them', () => {
  for (const count of [5, 7, 12]) {
    const source = Array.from({ length: count }, () => '|--1--|').join('\n');
    const result = normalizeGuitarTab(source);
    assert.deepEqual(result.systems, []);
    assert.equal(result.unparsed[0]?.lines.length, count);
    assert.ok(hasCode(result, 'AMBIGUOUS_ROWS'));
  }
});

test('does not reorder rows labelled low-to-high', () => {
  const result = normalizeGuitarTab(fixture({}, [...LABELS].reverse()));
  assert.deepEqual(result.systems, []);
  assert.equal(result.unparsed.length, 1);
  assert.ok(hasCode(result, 'ROW_ORDER_CONFLICT'));
});

test('records repeat signs and counts without expanding events', () => {
  const source = fixture({ 3: '|:--4--:|', 4: '|:-----:|' })
    .split('\n')
    .map((row, index) => (index === 0 ? `${row} x3` : row))
    .join('\n');
  const result = normalizeGuitarTab(source);
  const system = onlySystem(result);
  assert.deepEqual(system.repeats, [
    { kind: 'start', column: 1, strings: [3, 4] },
    { kind: 'end', column: 7, strings: [3, 4] },
  ]);
  assert.equal(system.rows[0]?.repeatCount, 3);
  assert.equal(system.events.length, 1);
  assert.ok(hasCode(result, 'REPEAT_SIGN'));
  assert.ok(hasCode(result, 'REPEAT_COUNT'));
});

test('resolves low-to-high tuning headers against labels and preserves frets with capo', () => {
  const result = normalizeGuitarTab(
    `Tuning: EADGBE\nCapo: 2nd fret\n${fixture({ 1: '|--3---|' })}`,
  );
  assert.deepEqual(result.tuning, {
    highToLow: LABELS,
    source: 'labels',
    declared: ['EADGBE'],
  });
  assert.equal(result.capo.fret, 2);
  const event = onlySystem(result).events[0];
  assert.ok(event?.type === 'fret');
  assert.equal(event.fret, 3);
});

test('reports conflicting and unresolved metadata', () => {
  const conflict = normalizeGuitarTab(`Tuning: DADGAD\nCapo 1\nCapo 4\n${fixture()}`);
  assert.equal(conflict.tuning.highToLow, null);
  assert.equal(conflict.capo.fret, null);
  assert.ok(hasCode(conflict, 'TUNING_CONFLICT'));
  assert.ok(hasCode(conflict, 'CAPO_CONFLICT'));

  const unresolved = normalizeGuitarTab(`Tuning: custom\nCapo: somewhere\n${fixture()}`);
  assert.ok(hasCode(unresolved, 'TUNING_UNRESOLVED'));
  assert.ok(hasCode(unresolved, 'CAPO_UNRESOLVED'));
});

test('explicit options take precedence and zero capo is distinct from unknown', () => {
  const tuning = ['D', 'A', 'F#', 'D', 'A', 'D'];
  const result = normalizeGuitarTab(fixture({}, ['', '', '', '', '', '']), { tuning, capo: 0 });
  assert.deepEqual(result.tuning.highToLow, tuning);
  assert.equal(result.tuning.source, 'option');
  assert.equal(result.capo.fret, 0);
  assert.equal(normalizeGuitarTab(`No capo\n${fixture()}`).capo.fret, 0);
});

test('preserves ambiguous digit runs without choosing frets', () => {
  const result = normalizeGuitarTab(fixture({ 1: '|--123--05--99--|' }));
  assert.deepEqual(
    onlySystem(result).events.map((event) => [event.type, event.raw]),
    [
      ['ambiguous-fret', '123'],
      ['ambiguous-fret', '05'],
      ['ambiguous-fret', '99'],
    ],
  );
  assert.ok(hasCode(result, 'AMBIGUOUS_FRET'));
});

test('reports uncertain alignment and mismatched row structure', () => {
  const overlap = normalizeGuitarTab(fixture({ 1: '|--10--|', 2: '|---7--|' }));
  assert.ok(hasCode(overlap, 'AMBIGUOUS_ALIGNMENT'));

  const uneven = normalizeGuitarTab(fixture({ 6: '|--2-|' }));
  assert.ok(hasCode(uneven, 'ROW_WIDTH_MISMATCH'));
  assert.ok(hasCode(uneven, 'BARLINE_MISMATCH'));
  assert.equal(onlySystem(uneven).rows[5]?.body, '|--2-|');
});

test('reports unknown symbols while preserving the source row', () => {
  const body = '|--(5)~--|';
  const result = normalizeGuitarTab(fixture({ 4: body }));
  assert.equal(
    result.diagnostics.filter((diagnostic) => diagnostic.code === 'UNKNOWN_SYMBOL').length,
    3,
  );
  assert.equal(onlySystem(result).rows[3]?.body, body);
});

test('handles multiple systems and ignored text', () => {
  const result = normalizeGuitarTab(`Exercise fixture\n${fixture()}\n\n${fixture()}`);
  assert.equal(result.systems.length, 2);
  assert.ok(hasCode(result, 'IGNORED_TEXT'));
});

test('is deterministic, newline-independent and idempotent when rendered', () => {
  const source = fixture({ 1: '|--5H7--X--|', 6: '|:--10---:|' });
  const first = normalizeGuitarTab(source);
  assert.deepEqual(normalizeGuitarTab(source), first);
  assert.deepEqual(normalizeGuitarTab(source.replaceAll('\n', '\r\n')), first);
  assert.equal(normalizeGuitarTab(first.normalizedText).normalizedText, first.normalizedText);
});

test('reports empty input and rejects invalid options', () => {
  const empty = normalizeGuitarTab('');
  assert.ok(hasCode(empty, 'NO_TAB_FOUND'));
  assert.equal(empty.normalizedText, '');
  assert.throws(() => normalizeGuitarTab('', { tuning: ['E'] }), TypeError);
  assert.throws(() => normalizeGuitarTab('', { capo: -1 }), RangeError);
  assert.throws(() => normalizeGuitarTab('', { maxFret: 100 }), RangeError);
});

test('does not mistake an email heading for a fret row', () => {
  const result = normalizeGuitarTab('e-mail: author@example.invalid\n' + fixture({1:'|-2----|'}));
  assert.equal(result.systems.length, 1);
  assert.equal(result.unparsed.length, 0);
});
