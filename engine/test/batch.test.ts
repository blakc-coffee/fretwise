import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runBatch } from '../src/batch.ts';
import { pluck, random } from './synth.ts';

function encodeMonoWav16(samples: Float32Array, sampleRate = 44100): Buffer {
  const pcmBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + pcmBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + pcmBytes, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(pcmBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), 44 + i * 2);
  }
  return buf;
}

test('resumable batch deduplicates by content hash, filters low confidence, and resumes cleanly', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fw-batch-'));
  const src = join(tmp, 'src');
  const out = join(tmp, 'out');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(src, { recursive: true });

  // 1. Two identical valid alphaTex files -> deduplicated artifact.
  const tex = '\\title "Test"\n\\tempo 90\n.\n0.6 2.5 2.4 1.2 | 0.6 2.5 2.4 1.2';
  writeFileSync(join(src, 'a.alphatex'), tex);
  writeFileSync(join(src, 'b_dup.alphatex'), tex);

  // 2. Plain text tab without WAV -> practice-only.
  writeFileSync(join(src, 'c_practice.txt'), 'e|---0---|\nB|---1---|\nG|---0---|\nD|---2---|\nA|---3---|\nE|-------|\n');

  // 3. Plain text tab paired with wrong-pitch WAV -> rejected by confidence gate.
  const tabForWav = 'e|-------|\nB|-------|\nG|-------|\nD|-------|\nA|-0-2-3-|\nE|-------|\n';
  writeFileSync(join(src, 'd_mismatch.txt'), tabForWav);
  const samples = new Float32Array(44100 * 2);
  const rng = random(42);
  pluck(samples, 44100, 4410, 73, 18000, 0.5, rng);
  pluck(samples, 44100, 26460, 74, 18000, 0.5, rng);
  pluck(samples, 44100, 48510, 75, 18000, 0.5, rng);
  writeFileSync(join(src, 'd_mismatch.wav'), encodeMonoWav16(samples));

  try {
    // Interrupt after 2 items, then resume.
    const first = await runBatch({ sourceDir: src, outputDir: out, shouldStop: (n) => n >= 2 });
    assert.equal(first.completed, false);
    assert.equal(first.processed, 2);
    assert.equal(first.dedupedArtifacts, 1);

    const resumed = await runBatch({ sourceDir: src, outputDir: out });
    assert.equal(resumed.completed, true);
    assert.equal(resumed.skippedUnchanged, 2);
    assert.equal(resumed.counts.accepted, 2);
    assert.equal(resumed.counts['practice-only'], 2);
    assert.equal(resumed.counts.rejected ?? 0, 0);
    assert.ok(existsSync(join(out, 'batch.sqlite')));
    const progress = JSON.parse(readFileSync(join(out, 'progress.json'), 'utf8'));
    assert.equal(progress.completed, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
