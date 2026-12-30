// Unit tests and a benchmark for the fingering solver and the MIDI reader. Run: node scripts/test-fingering-dp.mjs
import assert from 'node:assert/strict';
import os from 'node:os';
import { solveFingering, groupSlices, PRESETS } from '../src/lib/fingeringDp.ts';
import { parseMidi, MAX_MIDI_BYTES } from '../src/lib/midi.ts';
import { makeMidi } from './make-midi.mjs';

let passed = 0;
const test = (name, fn) => {
  fn();
  passed++;
  console.log('  ok', name);
};
const line = (pitches, gap = 0.5) => pitches.map((pitch, i) => ({ pitch, onset: i * gap, duration: gap }));
const chord = (pitches, onset = 0, duration = 1) => pitches.map((pitch) => ({ pitch, onset, duration }));
const show = (r) => r.notes.map((n) => `${n.string}/${n.fret}/${n.finger}`).join(' ');

test('slices group onsets within 40 ms', () => {
  const g = groupSlices([{ pitch: 60, onset: 0 }, { pitch: 64, onset: 0.03 }, { pitch: 67, onset: 0.08 }].map((n) => ({ ...n, duration: 1 })));
  assert.deepEqual(g.map((s) => s.notes), [[0, 1], [2]]);
});

test('C major scale stays on frets 0 to 3 (Beginner)', () => {
  const r = solveFingering(line([48, 50, 52, 53, 55, 57, 59, 60]));
  console.log('     ', show(r));
  assert.ok(!r.unplayable);
  assert.ok(r.notes.every((n) => n.fret >= 0 && n.fret <= 3), show(r));
});

test('F major chord is a fret-1 barre', () => {
  for (const preset of ['beginner', 'advanced']) {
    const r = solveFingering(chord([41, 48, 53, 57, 60, 65]), { preset });
    assert.ok(!r.unplayable);
    const barred = r.notes.filter((n) => n.isBarre);
    assert.ok(barred.length >= 2 && barred.every((n) => n.finger === 1 && n.fret === 1), show(r));
    assert.deepEqual(r.notes.map((n) => [n.string, n.fret, n.finger]), [[6, 1, 1], [5, 3, 3], [4, 3, 4], [3, 2, 2], [2, 1, 1], [1, 1, 1]]);
    assert.deepEqual(r.slices[0].barre, { fret: 1, from: 6, to: 1 });
  }
});

test('arpeggiated F barre keeps ringing notes without releasing them', () => {
  const r = solveFingering([41, 48, 53, 57, 60, 65].map((pitch, i) => ({ pitch, onset: i * 0.25, duration: 3 })));
  assert.ok(!r.unplayable && r.slices.every((s) => !s.releasedHeld), show(r));
});

test('chromatic run does not reuse a finger on consecutive different frets', () => {
  for (const preset of ['beginner', 'advanced']) {
    const r = solveFingering(line([45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60]), { preset });
    console.log('     ', preset, show(r));
    assert.ok(!r.unplayable);
    for (let i = 1; i < r.notes.length; i++) {
      const [a, b] = [r.notes[i - 1], r.notes[i]];
      if (a.fret > 0 && b.fret > 0 && a.fret !== b.fret) assert.notEqual(a.finger, b.finger, `${preset} note ${i}: ${show(r)}`);
    }
  }
});

test('impossible 7-note chord is reported, no note dropped', () => {
  const input = [...chord([40, 45, 50, 55, 59, 64, 67]), { pitch: 45, onset: 2, duration: 1 }];
  const r = solveFingering(input);
  assert.equal(r.unplayable, true);
  assert.deepEqual(r.unplayableSlices, [0]);
  assert.equal(r.notes.length, 8);
  assert.ok(r.notes.slice(0, 7).every((n) => n.unplayable && n.string === null));
  assert.equal(r.notes[7].unplayable, false, 'the rest of the piece is still solved');
  assert.match(r.slices[0].reason, /7 notes/);
});

test('unreachable stretches and out-of-range notes are reported', () => {
  assert.equal(solveFingering(chord([41, 42])).unplayable, true, 'F2 and F#2 exist only on the low E string');
  assert.match(solveFingering(line([84])).slices[0].reason, /outside frets 0 to 5/);
  assert.equal(solveFingering(line([84]), { preset: 'advanced' }).unplayable, true);
  assert.equal(solveFingering(line([83]), { preset: 'advanced' }).notes[0].fret, 19);
});

test('pinnedNotes forces the exact string and fret', () => {
  const free = solveFingering(line([64]), { preset: 'advanced' }).notes[0];
  const pinned = solveFingering(line([64]), { preset: 'advanced', pinnedNotes: [{ index: 0, string: 3, fret: 9 }] }).notes[0];
  assert.notDeepEqual([free.string, free.fret], [3, 9]);
  assert.deepEqual([pinned.string, pinned.fret], [3, 9]);
  const past = solveFingering(line([64]), { pinnedNotes: [{ index: 0, string: 4, fret: 14 }] }).notes[0];
  assert.deepEqual([past.string, past.fret], [4, 14], 'a pin may go past the preset max fret');
  assert.equal(solveFingering(line([64]), { pinnedNotes: [{ index: 0, string: 6, fret: 1 }] }).unplayable, true, 'wrong pitch for the pin');
});

test('capo and tuning change the answer', () => {
  assert.equal(solveFingering(line([66]), { capo: 2 }).notes[0].fret, 0);
  const dropD = [64, 59, 55, 50, 45, 38];
  assert.deepEqual([solveFingering(line([38]), { tuning: dropD }).notes[0].string, solveFingering(line([38])).unplayable], [6, true]);
});

test('presets differ: Beginner stays at or below fret 5', () => {
  assert.equal(PRESETS.beginner.maxFret, 5);
  assert.equal(PRESETS.advanced.maxFret, 19);
  assert.ok(PRESETS.beginner.weights.barre > PRESETS.advanced.weights.barre);
});

test('a held note blocks its string; a forced release is flagged', () => {
  // Low E held, then F2, which only exists on that string.
  const r = solveFingering([{ pitch: 40, onset: 0, duration: 4 }, { pitch: 41, onset: 1, duration: 1 }]);
  assert.equal(r.unplayable, false);
  assert.equal(r.slices[1].releasedHeld, true);
  // E4 held open: the next E4 has to use another string.
  const s = solveFingering([{ pitch: 64, onset: 0, duration: 4 }, { pitch: 64, onset: 1, duration: 1 }]);
  assert.notEqual(s.notes[0].string, s.notes[1].string);
});

test('cost breakdown adds up to the total', () => {
  const { cost } = solveFingering(line([48, 55, 60, 65, 41]));
  const sum = Object.entries(cost).reduce((a, [k, v]) => (k === 'total' ? a : a + v), 0);
  assert.ok(Math.abs(sum - cost.total) < 1e-9);
});

test('MIDI: format 0 and 1, running status, tempo change, drums left out', () => {
  for (const format of [0, 1]) {
    const song = parseMidi(makeMidi({ format }));
    assert.equal(song.format, format);
    assert.deepEqual(song.notes.map((n) => n.pitch), [48, 50, 41, 48, 53, 57, 60, 65]);
    assert.equal(song.drumNotes, 1);
    // 120 bpm for two quarters, then 60 bpm.
    assert.deepEqual(song.notes.slice(0, 3).map((n) => [n.beat, n.onset]), [[0, 0], [1, 0.5], [2, 1]]);
    assert.equal(song.notes[2].duration, 2);
    assert.deepEqual(song.tempos.map((t) => t.bpm), [120, 60]);
  }
});

test('MIDI: bad, truncated and oversized input is rejected', () => {
  assert.throws(() => parseMidi(new Uint8Array(20)), /Not a MIDI/);
  assert.throws(() => parseMidi(makeMidi({}).slice(0, 30)), /truncated/);
  assert.throws(() => parseMidi(new Uint8Array(MAX_MIDI_BYTES + 1)), /2 MB/);
});

// Benchmark: 1,000 slices of single notes, dyads and chords, from a fixed pseudo-random seed.
let seed = 1;
const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
const shapes = [[41, 48, 53, 57, 60, 65], [45, 52, 57, 60, 64], [48, 52, 55, 60, 64], [43, 47, 50, 55, 59, 67], [50, 57, 62, 65]];
const piece = [];
for (let i = 0; i < 1000; i++) {
  const onset = i * 0.25;
  const kind = rand(10);
  if (kind < 6) piece.push({ pitch: 40 + rand(30), onset, duration: 0.25 });
  else if (kind < 8) {
    const low = 45 + rand(15);
    piece.push(...chord([low, low + 7], onset, 0.25));
  } else piece.push(...chord(shapes[rand(shapes.length)], onset, 0.25));
}
console.log(`\nBenchmark: 1000 slices, ${piece.length} notes; ${os.cpus()[0].model.trim()}, Node ${process.version}`);
for (const preset of ['beginner', 'advanced']) {
  const times = [];
  let r;
  for (let run = 0; run < 7; run++) {
    const t = performance.now();
    r = solveFingering(piece, { preset });
    times.push(performance.now() - t);
  }
  assert.equal(r.slices.length, 1000);
  assert.equal(r.notes.length, piece.length);
  const sorted = [...times].sort((a, b) => a - b);
  console.log(`  ${preset.padEnd(8)} first ${times[0].toFixed(1)} ms, median of 7 ${sorted[3].toFixed(1)} ms, max ${sorted[6].toFixed(1)} ms, unplayable slices ${r.unplayableSlices.length}, released-held ${r.slices.filter((s) => s.releasedHeld).length}`);
  assert.ok(sorted[3] < 3000, 'benchmark should finish well under 3 s');
}
console.log(`PASS ${passed} tests + benchmark`);
