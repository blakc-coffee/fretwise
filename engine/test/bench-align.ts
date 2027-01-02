/**
 * Measurements for GF6_ALIGN_REPORT.md. Everything is synthesized here.
 *   node --experimental-transform-types test/bench-align.ts accuracy [first seed] [seed count]
 *   node --experimental-transform-types test/bench-align.ts throughput [events]
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alignTabToAudio, type SourceEvent } from '../src/align.ts';
import { EIGHTH_92, evenTicks, ramp, song, steady, unrelated } from './align-songs.ts';
import { errors, random, render, wavOf, type RenderOptions } from './synth.ts';

const [mode = 'accuracy', first = '', second = ''] = process.argv.slice(2);
const N = 64;

function accuracy(firstSeed: number, seeds: number): void {
  const rows: Record<string, unknown>[] = [];
  const good = (name: string, make: (seed: number) => { events: SourceEvent[]; gaps: number[]; options?: RenderOptions; ticks?: number[] }): void => {
    const deviations: number[] = [], chroma: number[] = [], margin: number[] = [], hit: number[] = [], confidence: number[] = [];
    let accepted = 0;
    for (let seed = firstSeed; seed < firstSeed + seeds; seed++) {
      const { events, gaps, options, ticks } = make(seed);
      const r = render(events, gaps, { seed, ...options });
      const a = alignTabToAudio({ events, ticks }, wavOf(r));
      chroma.push(a.metrics.chromaScore); margin.push(a.metrics.transpositionMargin); hit.push(a.metrics.onsetHitRatio); confidence.push(a.confidence);
      if (a.status !== 'aligned') continue;
      accepted++;
      for (const e of a.events) if (!options?.drop?.has(e.eventIndex)) deviations.push(Math.abs(e.onsetMs - r.onsetsMs[e.eventIndex]!));
    }
    const e = deviations.length ? errors(deviations, deviations.map(() => 0)) : null;
    rows.push({ name, accepted: `${accepted}/${seeds}`, median: e?.median.toFixed(1), p95: e?.p95.toFixed(1), max: e?.max.toFixed(1), minChroma: Math.min(...chroma), minMargin: Math.min(...margin), minHit: Math.min(...hit), meanConf: (confidence.reduce((x, y) => x + y, 0) / seeds).toFixed(3) });
  };
  const wrong = (name: string, make: (seed: number, events: SourceEvent[]) => { played: SourceEvent[]; options?: RenderOptions }): void => {
    for (const timed of [false, true]) {
      let rejected = 0;
      const chroma: number[] = [], margin: number[] = [];
      for (let seed = firstSeed; seed < firstSeed + seeds; seed++) {
        const events = song(seed, N);
        const { played, options } = make(seed, events);
        const a = alignTabToAudio({ events, ticks: timed ? evenTicks(N) : undefined }, wavOf(render(played, steady(played.length), { seed, ...options })));
        if (a.status === 'rejected') rejected++;
        chroma.push(a.metrics.chromaScore); margin.push(a.metrics.transpositionMargin);
      }
      rows.push({ name: `WRONG ${name}${timed ? ' (timed)' : ''}`, rejected: `${rejected}/${seeds}`, maxChroma: Math.max(...chroma), maxMargin: Math.max(...margin) });
    }
  };
  const mixed = (seed: number): number[] => { const q = random(seed + 9000); return Array.from({ length: N }, () => [0.5, 1, 1, 2, 3][Math.floor(q() * 5)]!); };
  const cumulative = (values: number[]): number[] => values.slice(0, -1).reduce((t, v) => [...t, t.at(-1)! + v * 480], [0]);
  const step = [...steady(N / 2, 30_000 / 80), ...steady(N / 2, 30_000 / 110)];
  const drop = new Set(Array.from({ length: N / 8 }, (_, i) => i * 8 + 5));

  good('steady 92', (s) => ({ events: song(s, N), gaps: steady(N) }));
  good('steady 92 (timed)', (s) => ({ events: song(s, N), gaps: steady(N), ticks: evenTicks(N) }));
  good('ramp 80-110', (s) => ({ events: song(s, N), gaps: ramp(N, 80, 110) }));
  good('ramp 80-110 (timed)', (s) => ({ events: song(s, N), gaps: ramp(N, 80, 110), ticks: evenTicks(N) }));
  good('step 80-110', (s) => ({ events: song(s, N), gaps: step }));
  good('mixed rhythm', (s) => ({ events: song(s, N), gaps: mixed(s).map((v) => v * EIGHTH_92) }));
  good('mixed rhythm (timed)', (s) => ({ events: song(s, N), gaps: mixed(s).map((v) => v * EIGHTH_92), ticks: cumulative(mixed(s)) }));
  good('silence + repeats', (s) => { const p = song(s, 16); const events = [...p, ...song(s + 500, 16), ...p, ...p]; return { events, gaps: steady(N), options: { leadMs: 3500, tailMs: 4000 } }; });
  good('12.5% notes missing', (s) => ({ events: song(s, N), gaps: steady(N), options: { drop } }));
  good('white noise added', (s) => ({ events: song(s, N), gaps: steady(N), options: { noise: 0.02 } }));
  good('detuned +30 cents', (s) => ({ events: song(s, N), gaps: steady(N), options: { transpose: 0.3 } }));
  wrong('unrelated pitches', (s) => ({ played: unrelated(s + 700, N) }));
  wrong('same key and chords', (s) => ({ played: song(s + 700, N) }));
  wrong('reversed', (_, events) => ({ played: [...events].reverse() }));
  wrong('+1 semitone', (_, events) => ({ played: events, options: { transpose: 1 } }));
  wrong('first half only', (_, events) => ({ played: events.slice(0, N / 2) }));
  for (const row of rows) console.log(JSON.stringify(row));
}

if (mode === 'accuracy') accuracy(Number(first || 1000), Number(second || 2));
else if (mode === 'throughput') {
  const dir = mkdtempSync(join(tmpdir(), 'fretwise-bench-'));
  try {
    const events = song(1, Number(first || 600));
    const path = join(dir, 'a.wav');
    writeFileSync(path, wavOf(render(events, steady(events.length))));
    writeFileSync(join(dir, 'a.json'), JSON.stringify(events));
    // A fresh process, so the synthesizer's memory is not counted.
    const child = spawnSync(process.execPath, ['--experimental-transform-types', fileURLToPath(import.meta.url), 'measure', path, join(dir, 'a.json')], { stdio: 'inherit' });
    process.exitCode = child.status ?? 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else if (mode === 'measure') {
  const { readFileSync } = await import('node:fs');
  const events = JSON.parse(readFileSync(second, 'utf8')) as SourceEvent[];
  const before = process.resourceUsage().maxRSS;
  const t = performance.now();
  const a = alignTabToAudio({ events }, first);
  const wallMs = performance.now() - t;
  console.log(JSON.stringify({ status: a.status, events: events.length, audioSeconds: a.metrics.audioDurationMs / 1000, wallMs: Math.round(wallMs), timesRealTime: Number((a.metrics.audioDurationMs / wallMs).toFixed(1)), peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024), baselineRssMB: Math.round(before / 1024) }));
} else throw new Error(`Unknown mode: ${mode}`);
