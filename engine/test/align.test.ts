import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { alignTabToAudio, assertPositionsUnchanged, buildEventPitches, extractFeatures, hashPositions, type AlignResult, type SourceEvent } from '../src/align.ts';
import { isLocalPeak } from '../src/audio-features.ts';
import { TempoMap, tempoChangesFromAnchors } from '../src/tempo-map.ts';
import { EIGHTH_92, evenTicks, ramp, song, steady, unrelated } from './align-songs.ts';
import { chord, encodeWav, errors, random, render, single, wavOf } from './synth.ts';

const onsets = (r: AlignResult): number[] => r.events.map((e) => e.onsetMs);

function assertAccurate(t: TestContext, r: AlignResult, truth: readonly number[], medianMs: number, p95Ms: number): void {
  assert.equal(r.status, 'aligned', r.rejectionReasons.join());
  assert.equal(r.events.length, truth.length);
  const e = errors(onsets(r), truth);
  t.diagnostic(`median ${e.median.toFixed(1)} ms, p95 ${e.p95.toFixed(1)} ms, max ${e.max.toFixed(1)} ms, confidence ${r.confidence}, bpm ${r.estimatedBpm}`);
  assert.ok(e.median <= medianMs && e.p95 <= p95Ms, JSON.stringify(e));
  r.events.forEach((x, i) => {
    assert.equal(x.eventIndex, i);
    assert.ok(x.durationMs > 0);
    if (i) assert.ok(x.onsetMs > r.events[i - 1]!.onsetMs, `not monotonic at ${i}`);
  });
}

function assertRejected(r: AlignResult, reason?: string): void {
  assert.equal(r.status, 'rejected', JSON.stringify(r.metrics));
  assert.ok(r.rejectionReasons.length);
  if (reason) assert.ok(r.rejectionReasons.includes(reason as never), r.rejectionReasons.join());
  // No timing of any kind may leak out of a rejection.
  assert.deepEqual([r.events, r.tempoChanges, r.eventTicks, r.estimatedBpm, r.audioOffsetMs], [[], [], [], null, null]);
}

/** The compact tempo map must reproduce the aligned onsets. */
function assertTempoMapMatches(r: AlignResult): void {
  const map = new TempoMap(r.ppq, r.tempoChanges);
  r.events.forEach((e, i) => assert.ok(Math.abs(map.tickToMs(r.eventTicks[i]!) + r.audioOffsetMs! - e.onsetMs) <= 10.01));
}

test('builds exact sounding pitches and pitch classes with tuning and capo', () => {
  const [c, octave] = buildEventPitches([chord('01023x'), [{ string: 6, fret: 0 }, { string: 1, fret: 0 }]]);
  assert.deepEqual(c!.pitches, [48, 52, 55, 60, 64]);
  assert.deepEqual(c!.chroma.map((v) => v > 0), [0, 4, 7].reduce((a, p) => { a[p] = true; return a; }, Array(12).fill(false)));
  assert.ok(Math.abs(c!.chroma.reduce((a, v) => a + v * v, 0) - 1) < 1e-12);
  assert.deepEqual(octave!.pitches, [40, 64]);
  assert.deepEqual(buildEventPitches([single(6, 2)], [62, 57, 53, 48, 43, 38], 3)[0]!.pitches, [43]);
  assert.deepEqual(buildEventPitches([[{ string: 1, fret: 12, pitch: 76 }]], undefined, 2)[0]!.pitches, [76]);
  assert.throws(() => buildEventPitches([single(7, 0)]), RangeError);
  assert.throws(() => buildEventPitches([single(1, 0)], undefined, 13), RangeError);
  assert.throws(() => buildEventPitches([[]]), RangeError);
});

test('position hash detects any changed string or fret', () => {
  const events = [chord('01023x'), single(2, 3)];
  const hash = hashPositions(events);
  assert.doesNotThrow(() => assertPositionsUnchanged(structuredClone(events), hash));
  assert.throws(() => assertPositionsUnchanged([chord('01023x'), single(2, 4)], hash), /changed/);
  assert.throws(() => assertPositionsUnchanged([chord('01023x'), single(3, 3)], hash), /changed/);
  assert.throws(() => assertPositionsUnchanged([events[1]!, events[0]!], hash), /changed/);
});

test('fails when a source position mutates during alignment', () => {
  const events: SourceEvent[] = song(300, 8);
  const { samples, sampleRate } = render(events, steady(8));
  let reads = 0;
  const shifty = { string: 1, get fret() { return reads++ < 3 ? 0 : 1; } };
  events[1] = [shifty];
  assert.throws(() => alignTabToAudio({ events }, encodeWav(samples, sampleRate)), /changed/);
});

test('decodes 16-bit and float, mono and stereo, from bytes and from disk', () => {
  const events = song(301, 8);
  const r = render(events, steady(8));
  const reference = extractFeatures(encodeWav(r.samples, r.sampleRate, { float: true }));
  const dir = mkdtempSync(join(tmpdir(), 'fretwise-align-'));
  try {
    for (const options of [{}, { stereo: true }, { float: true, stereo: true }]) {
      const wav = encodeWav(r.samples, r.sampleRate, options);
      const path = join(dir, 'a.wav');
      writeFileSync(path, wav);
      const fromBytes = extractFeatures(wav);
      assert.deepEqual(extractFeatures(path).onset, fromBytes.onset);
      assert.equal(fromBytes.frames, reference.frames);
      for (let f = 0; f < reference.frames; f++) assert.ok(Math.abs(fromBytes.rms[f]! - reference.rms[f]!) < 1e-4);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.throws(() => extractFeatures(Buffer.from('not a wav file at all')), /RIFF/);
  const eightBit = encodeWav(r.samples, r.sampleRate);
  eightBit.writeUInt16LE(8, 34);
  assert.throws(() => extractFeatures(eightBit), /Unsupported WAV encoding/);
});

test('onset timing is unbiased and chroma finds the played pitch class', () => {
  const rand = random(777);
  const events = Array.from({ length: 60 }, (_, i) => single(1 + (i % 6), Math.floor(rand() * 12)));
  for (const sampleRate of [22_050, 44_100, 48_000]) {
    const r = render(events, steady(60, 270), { sampleRate, seed: 777, ring: 1 });
    const f = extractFeatures(wavOf(r));
    const peaks = [...f.onset.keys()].filter((k) => f.onset[k]! > 0.12 && isLocalPeak(f.onset, k, 3));
    const offsets = r.onsetsMs.map((ms) => peaks.map((k) => f.onsetMs(k) - ms).reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a), Infinity)).sort((a, b) => a - b);
    assert.ok(Math.abs(offsets[30]!) < 3, `${sampleRate}: bias ${offsets[30]}`);
  }
  const a = extractFeatures(wavOf(render([single(3, 2)], [800])));
  const row = Math.round(400 / a.frameMs) * 12;
  const chroma = [...a.chroma.subarray(row, row + 12)];
  assert.equal(chroma.indexOf(Math.max(...chroma)), 9); // A3
});

test('steady 92 BPM chords and melody, untimed and with score rhythm', (t) => {
  const events = song(302, 64);
  const before = structuredClone(events);
  const r = render(events, steady(64), { seed: 302 });
  const wav = wavOf(r);
  const untimed = alignTabToAudio({ events, sourceHash: 'source-file-hash' }, wav);
  assertAccurate(t, untimed, r.onsetsMs, 15, 25);
  assert.deepEqual(events, before);
  assert.equal(untimed.sourceHash, 'source-file-hash');
  assert.equal(untimed.positionHash, hashPositions(before));
  assert.equal(untimed.timingProvenance, 'audio-dtw');
  assert.equal(untimed.rhythmProvenance, 'inferred');
  assert.ok(Math.abs(untimed.estimatedBpm! - 92) < 0.5);
  assertTempoMapMatches(untimed);
  const timed = alignTabToAudio({ events, ticks: evenTicks(64) }, wav);
  assertAccurate(t, timed, r.onsetsMs, 15, 25);
  assert.equal(timed.rhythmProvenance, 'score');
  assert.equal(timed.sourceHash, timed.positionHash);
  assert.ok(Math.abs(timed.estimatedBpm! - 92) < 0.5);
  assert.deepEqual(alignTabToAudio({ events, ticks: evenTicks(64) }, wav), timed, 'must be deterministic');
});

test('mixed note values with score rhythm', (t) => {
  const rand = random(303);
  const values = Array.from({ length: 48 }, () => [0.5, 1, 1, 2, 3][Math.floor(rand() * 5)]!);
  const events = song(303, 48);
  const r = render(events, values.map((v) => v * EIGHTH_92), { seed: 303 });
  const ticks = [0];
  for (const v of values.slice(0, -1)) ticks.push(ticks.at(-1)! + v * 480);
  const a = alignTabToAudio({ events, ticks }, wavOf(r));
  assertAccurate(t, a, r.onsetsMs, 15, 25);
  assert.ok(Math.abs(a.estimatedBpm! - 92) < 0.5);
});

for (const [name, gaps] of [['ramp', ramp(64, 80, 110)], ['step', [...steady(32, 30_000 / 80), ...steady(32, 30_000 / 110)]]] as const) {
  test(`variable tempo, 80 to 110 BPM ${name}`, (t) => {
    const events = song(304, 64);
    const r = render(events, gaps, { seed: 304 });
    const wav = wavOf(r);
    assertAccurate(t, alignTabToAudio({ events }, wav), r.onsetsMs, 15, 25);
    const a = alignTabToAudio({ events, ticks: evenTicks(64) }, wav);
    assertAccurate(t, a, r.onsetsMs, 15, 25);
    assertTempoMapMatches(a);
    // Local tempo over 8-event windows, read back through the tempo map.
    const map = new TempoMap(a.ppq, a.tempoChanges);
    let worst = 0;
    for (let i = 0; i + 8 < 64; i++) {
      const measured = map.tickToMs(a.eventTicks[i + 8]!) - map.tickToMs(a.eventTicks[i]!);
      worst = Math.max(worst, Math.abs(measured / (r.onsetsMs[i + 8]! - r.onsetsMs[i]!) - 1));
    }
    t.diagnostic(`worst local tempo error ${(worst * 100).toFixed(2)}%`);
    assert.ok(worst < 0.02);
  });
}

test('skips leading and trailing silence and keeps a repeated section in order', (t) => {
  const phrase = song(305, 16);
  const events = [...phrase, ...song(306, 8), ...phrase, ...phrase];
  const r = render(events, steady(events.length), { seed: 305, leadMs: 3500, tailMs: 4000 });
  const a = alignTabToAudio({ events }, wavOf(r));
  assertAccurate(t, a, r.onsetsMs, 15, 25);
  assert.ok(a.events[0]!.onsetMs > 3450);
  const last = a.events.at(-1)!;
  assert.ok(last.onsetMs + last.durationMs < r.onsetsMs.at(-1)! + 1000, 'the last note must not extend through the silence');
});

test('rejects silence, near-silence and noise', () => {
  const events = song(307, 32);
  assertRejected(alignTabToAudio({ events }, encodeWav(new Float32Array(44_100 * 10), 44_100)), 'silence');
  assertRejected(alignTabToAudio({ events }, encodeWav(new Float32Array(0), 44_100)), 'silence');
  const rand = random(307);
  assertRejected(alignTabToAudio({ events }, encodeWav(Float32Array.from({ length: 441_000 }, () => 0.0005 * (rand() - 0.5)), 44_100)), 'silence');
  assertRejected(alignTabToAudio({ events }, encodeWav(Float32Array.from({ length: 441_000 }, () => 0.5 * (rand() - 0.5)), 44_100)));
});

test('rejects wrong recordings, including same-key and transposed ones', (t) => {
  const events = song(308, 48);
  const wrong: [string, SourceEvent[], number][] = [
    ['unrelated pitches', unrelated(309, 48), 0],
    ['same chords and scale, different order', song(310, 48), 0],
    ['reversed', [...events].reverse(), 0],
    ['one semitone up', events, 1],
    ['a fourth up', events, 5],
  ];
  for (const [name, played, transpose] of wrong) for (const ticks of [undefined, evenTicks(48)]) {
    const a = alignTabToAudio({ events, ticks }, wavOf(render(played, steady(48), { seed: 308, transpose })));
    t.diagnostic(`${name}${ticks ? ' (score rhythm)' : ''}: chroma ${a.metrics.chromaScore}, margin ${a.metrics.transpositionMargin} -> ${a.rejectionReasons.join()}`);
    assertRejected(a, 'pitch-mismatch');
  }
});

test('rejects audio far too short or too long for the tab', () => {
  const events = song(311, 48);
  assertRejected(alignTabToAudio({ events }, wavOf(render(events.slice(0, 6), steady(6)))), 'onset-count-mismatch');
  assertRejected(alignTabToAudio({ events }, wavOf(render(events.slice(0, 24), steady(24)))));
  assertRejected(alignTabToAudio({ events: events.slice(0, 12) }, wavOf(render(events, steady(48)))), 'onset-count-mismatch');
  assertRejected(alignTabToAudio({ events: events.slice(0, 2) }, wavOf(render(events, steady(48)))), 'too-few-events');
});

test('missing notes keep the rest aligned and lower the reported confidence', (t) => {
  const events = song(312, 64);
  const drop = new Set([5, 13, 21, 29, 37, 45, 53, 61]);
  const full = alignTabToAudio({ events }, wavOf(render(events, steady(64), { seed: 312 })));
  const r = render(events, steady(64), { seed: 312, drop });
  const a = alignTabToAudio({ events }, wavOf(r));
  assert.equal(a.status, 'aligned');
  const played = a.events.filter((e) => !drop.has(e.eventIndex));
  const e = errors(played.map((x) => x.onsetMs), played.map((x) => r.onsetsMs[x.eventIndex]!));
  const avg = (v: number[]): number => v.reduce((x, y) => x + y, 0) / v.length;
  const missing = avg(a.events.filter((x) => drop.has(x.eventIndex)).map((x) => x.confidence));
  t.diagnostic(`played events: median ${e.median.toFixed(1)} ms, p95 ${e.p95.toFixed(1)} ms; confidence ${full.confidence} -> ${a.confidence}; missing events ${missing.toFixed(2)}`);
  assert.ok(e.median <= 15 && e.p95 <= 25);
  assert.ok(a.confidence < full.confidence - 0.04);
  assert.ok(missing < 0.45 && avg(played.map((x) => x.confidence)) > 0.8);
});

test('reports low confidence for the section that does not match', () => {
  const events = song(313, 64);
  const played = [...events.slice(0, 48), ...unrelated(314, 16)];
  const a = alignTabToAudio({ events, ticks: evenTicks(64) }, wavOf(render(played, steady(64), { seed: 313 })));
  assert.deepEqual(a.sectionConfidence.map((s) => [s.startEvent, s.endEvent]), [[0, 16], [16, 32], [32, 48], [48, 64]]);
  assert.deepEqual(a.sectionConfidence.map((s) => s.reliable), [true, true, true, false]);
});

test('converts anchors to tempo changes and back through TempoMap', () => {
  const rand = random(315);
  const anchors = [{ tick: 960, ms: 700 }];
  for (let i = 0; i < 300; i++) anchors.push({ tick: anchors.at(-1)!.tick + 120 * (1 + Math.floor(rand() * 8)), ms: anchors.at(-1)!.ms + 80 + rand() * 900 });
  for (const tolerance of [0, 5, 15]) {
    const fit = tempoChangesFromAnchors(anchors, 960, tolerance);
    const map = new TempoMap(960, fit.tempoChanges);
    const worst = Math.max(...anchors.map((a) => Math.abs(map.tickToMs(a.tick) + fit.offsetMs - a.ms)));
    assert.equal(worst, fit.maxErrorMs);
    assert.ok(worst <= tolerance + 0.01, `${tolerance}: ${worst}`);
    for (const a of anchors) assert.equal(map.msToTick(map.tickToMs(a.tick)), a.tick);
    assert.equal(fit.tempoChanges[0]!.tick, 0);
  }
  const constant = Array.from({ length: 50 }, (_, i) => ({ tick: i * 480, ms: 100 + i * 326 + (i % 2) * 3 }));
  assert.equal(tempoChangesFromAnchors(constant, 960, 5).tempoChanges.length, 1);
  assert.throws(() => tempoChangesFromAnchors([{ tick: 0, ms: 5 }, { tick: 10, ms: 5 }], 960), RangeError);
  assert.throws(() => tempoChangesFromAnchors([{ tick: 0, ms: 5 }], 960), RangeError);
});

test('validates score ticks', () => {
  const events = song(316, 8);
  assert.throws(() => alignTabToAudio({ events, ticks: [0, 1] }, Buffer.alloc(0)), RangeError);
  assert.throws(() => alignTabToAudio({ events, ticks: [0, 1, 2, 3, 3, 4, 5, 6] }, Buffer.alloc(0)), RangeError);
});

const engine = fileURLToPath(new URL('..', import.meta.url));
const hasAlphaTab = existsSync(join(engine, '../app/node_modules/@coderline/alphatab'));
test('prepare-score --align-wav', { skip: !hasAlphaTab && 'app dependencies are not installed' }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fretwise-prepare-'));
  const run = (...args: string[]) => spawnSync(process.execPath, [join(engine, 'prepare-score.mjs'), ...args], { encoding: 'utf8' });
  const read = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
  try {
    // Original exercise: rests, a tie and a repeat. The recording is played at 100 BPM, the score says 80.
    const body = `. \\ro r.4 3.5.8 0.3.8 1.2.8 0.1.8 0.5.4 | 2.3.8 1.2.8 0.1.8 3.6.8 0.3.4 -.3.4 | \\rc 2 1.6.8 2.3.8 1.2.8 1.1.8 3.6.8 0.2.8 3.1.4`;
    writeFileSync(join(dir, 'score.alphatex'), `\\title "Alignment exercise" \\tempo 80 ${body}`);
    writeFileSync(join(dir, 'played.alphatex'), `\\title "Alignment exercise" \\tempo 100 ${body}`);
    writeFileSync(join(dir, 'other.alphatex'), `\\tempo 100 . ${Array.from({ length: 6 }, () => '1.1.8 4.2.8 6.3.8 4.4.8 1.5.8 4.5.8 2.6.8 6.2.8').join(' | ')}`);
    const [score, props] = [join(dir, 'score.alphatex'), join(dir, 'props.json')];
    for (const [source, wav] of [['played', 'take.wav'], ['other', 'other.wav']]) {
      const made = run(join(dir, `${source}.alphatex`), join(dir, `${source}.json`), '', join(dir, wav!));
      assert.equal(made.status, 0, made.stderr);
    }
    assert.equal(run(score, join(dir, 'plain.json')).status, 0);
    const plain = read('plain.json');
    assert.equal('alignment' in plain, false);

    const ok = run(score, props, '0', '--align-wav', join(dir, 'take.wav'));
    assert.equal(ok.status, 0, ok.stderr);
    const aligned = read('props.json');
    assert.equal(aligned.alignment.status, 'aligned');
    assert.deepEqual(aligned.score.timeline, plain.score.timeline);
    assert.ok(Math.abs(aligned.alignment.estimatedBpm - 100) < 1, `bpm ${aligned.alignment.estimatedBpm}`);
    const map = new TempoMap(960, aligned.score.tempos);
    const truth = new TempoMap(960, read('played.json').score.tempos);
    const ticks: number[] = aligned.alignment.eventTicks;
    const e = errors(ticks.map((k) => map.tickToMs(k) + aligned.alignment.audioOffsetMs), ticks.map((k) => truth.tickToMs(k)));
    t.diagnostic(`soundfont audio: median ${e.median.toFixed(1)} ms, p95 ${e.p95.toFixed(1)} ms`);
    assert.ok(e.p95 < 30, JSON.stringify(e));

    const bad = run(score, props, '--align-wav', join(dir, 'other.wav'));
    assert.equal(bad.status, 3, bad.stderr);
    const rejected = read('props.json');
    assert.equal(rejected.alignment.status, 'rejected');
    assert.deepEqual(rejected.alignment.events, []);
    assert.deepEqual(rejected.score.tempos, plain.score.tempos);
    assert.equal(run(score, props, '--align-wav').status, 1);
    assert.equal(run(score, props, '0', join(dir, 'out.wav'), '--align-wav', join(dir, 'take.wav')).status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
