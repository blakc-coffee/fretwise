import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NoteIndex, TempoMap, TimingEngine, bpmToUsPerQuarter, type Note } from '../src/index.ts';
import { note, song } from './fixtures.ts';

const ids = (notes: readonly Note[]): string[] => notes.map((n) => n.id);

test('converts across tempo changes in both directions', () => {
  const { tempoMap } = new TimingEngine(song);
  const pairs: [number, number][] = [[0, 0], [960, 1000], [1440, 1250], [1920, 1500], [2400, 2500]];
  for (const [tick, ms] of pairs) {
    assert.equal(tempoMap.tickToMs(tick), ms);
    assert.equal(tempoMap.msToTick(ms), tick);
  }
  assert.equal(tempoMap.msToTick(999.999), 959);
  assert.equal(tempoMap.usPerQuarterAt(959), 500_000);
  assert.equal(tempoMap.usPerQuarterAt(960), 250_000);
});

test('round-trips every tick with non-terminating ms values', () => {
  const map = new TempoMap(96, [
    { tick: 0, usPerQuarter: 333_333 },
    { tick: 101, usPerQuarter: 714_285 },
    { tick: 997, usPerQuarter: 1_000 },
  ]);
  for (let tick = 0; tick <= 3000; tick++) {
    assert.equal(map.msToTick(map.tickToMs(tick)), tick);
  }
  assert.equal(map.msToTick(map.tickToMs(map.maxTick)), map.maxTick);
});

test('applies the default tempo before the first change', () => {
  const map = new TempoMap(480, [{ tick: 480, usPerQuarter: bpmToUsPerQuarter(60) }]);
  assert.equal(map.tickToMs(480), 500);
  assert.equal(map.tickToMs(960), 1500);
});

test('handles simultaneous notes and half-open boundaries', () => {
  const engine = new TimingEngine(song);
  const cases: [number, string[]][] = [
    [0, ['a', 'b']], [959, ['a', 'b']], [960, ['b', 'c', 'd']], [1439, ['b', 'c', 'd']],
    [1440, ['c']], [1919, ['c']], [1920, ['e']], [2399, ['e']], [2400, []],
  ];
  for (const [tick, expected] of cases) assert.deepEqual(ids(engine.activeAtTick(tick)), expected);
  assert.deepEqual(ids(engine.activeAtMs(999.999)), ['a', 'b']);
  assert.deepEqual(ids(engine.activeAtMs(1000)), ['b', 'c', 'd']);
});

test('seeking forwards and backwards yields correct state changes', () => {
  const cursor = new TimingEngine(song).createCursor();
  assert.deepEqual(ids(cursor.seekTick(0).started), ['a', 'b']);
  const forward = cursor.seekMs(1000);
  assert.deepEqual(ids(forward.started), ['c', 'd']);
  assert.deepEqual(ids(forward.stopped), ['a']);
  const back = cursor.seekTick(0);
  assert.deepEqual(ids(back.started), ['a']);
  assert.deepEqual(ids(back.stopped), ['c', 'd']);
  assert.deepEqual(ids(back.active), ['a', 'b']);
  assert.deepEqual(ids(cursor.seekTick(0).started), []);
  assert.deepEqual(ids(cursor.reset()), ['a', 'b']);
  assert.deepEqual(ids(cursor.seekTick(0).started), ['a', 'b']);
});

test('computes duration, including explicit trailing silence', () => {
  const engine = new TimingEngine(song);
  assert.equal(engine.durationTicks, 2400);
  assert.equal(engine.durationMs, 2500);
  assert.equal(new TimingEngine({ ...song, endTick: 2880 }).durationMs, 3500);
  assert.equal(new TimingEngine({ ppq: 480, notes: [] }).durationMs, 0);
  assert.throws(() => new TimingEngine({ ...song, endTick: 2399 }), RangeError);
});

test('ordering does not depend on input order', () => {
  const forward = new NoteIndex(song.notes);
  const reversed = new NoteIndex([...song.notes].reverse());
  assert.deepEqual(forward.notes, reversed.notes);
});

test('interval index matches a linear scan', () => {
  let seed = 7;
  const random = (limit: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % limit;
  };
  const notes = Array.from({ length: 300 }, (_, i) =>
    note(`n${i}`, random(2000), 1 + random(i % 20 === 0 ? 1500 : 80), random(128)));
  const index = new NoteIndex(notes);
  for (let tick = 0; tick <= 3600; tick++) {
    const expected = index.notes.filter(
      (n) => n.startTick <= tick && tick < n.startTick + n.durationTicks);
    assert.deepEqual(index.activeAt(tick), expected);
  }
});

test('rejects invalid input', () => {
  const map = new TempoMap(480);
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => map.msToTick(bad), RangeError);
  }
  assert.throws(() => map.tickToMs(1.5), RangeError);
  assert.throws(() => map.tickToMs(map.maxTick + 1), RangeError);
  assert.throws(() => new TempoMap(0), RangeError);
  assert.throws(() => new TempoMap(480, [{ tick: 0, usPerQuarter: 999 }]), RangeError);
  assert.throws(() => new TempoMap(480, [
    { tick: 5, usPerQuarter: 500_000 }, { tick: 5, usPerQuarter: 400_000 },
  ]), /duplicate tempo/);
  assert.throws(() => new NoteIndex([note('x', 0, 0, 60)]), RangeError);
  assert.throws(() => new NoteIndex([note('x', 0, 1, 60), note('x', 1, 1, 61)]), /duplicate note/);
});
