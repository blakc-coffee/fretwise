import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import * as alphaTab from '../app/node_modules/@coderline/alphatab/dist/alphaTab.mjs';
import { buildTimeline, fretTracks } from '../app/src/music/timeline.ts';
import { alignTabToAudio } from './src/align.ts';
import { alignScoreToWav } from './src/align-score.ts';

const args = process.argv.slice(2);
let truthPath = '';
let outPath = '';
let trackArg = '';
const pos = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--truth') truthPath = args[++i] ?? '';
  else if (args[i] === '--out') outPath = args[++i] ?? '';
  else if (args[i] === '--track') trackArg = args[++i] ?? '';
  else pos.push(args[i]);
}
const [scorePath, wavPath] = pos;
if (!scorePath || !wavPath) {
  throw new Error('Usage: node validate-real.mjs <local score/alphatex> <local authorized wav> [--track N] [--truth onsets_ms.json] [--out report.json]');
}

const bytes = await readFile(resolve(scorePath));
const wav = resolve(wavPath);
const ext = extname(scorePath).toLowerCase();
const settings = new alphaTab.Settings();
let score;
if (ext === '.alphatex') {
  const imp = new alphaTab.importer.AlphaTexImporter();
  imp.initFromString(bytes.toString('utf8'), settings);
  score = imp.readScore();
} else {
  score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
}
const tracks = fretTracks(score);
const track = trackArg ? Number(trackArg) : tracks[0];
if (track === undefined || !tracks.includes(track)) throw new Error('No fretted track found');
const timeline = buildTimeline(score, track, settings);
const midi = new alphaTab.midi.MidiFile();
const gen = new alphaTab.midi.MidiFileGenerator(score, settings, new alphaTab.midi.AlphaSynthMidiFileHandler(midi));
gen.generate();

const t0 = performance.now();
const result = alignScoreToWav({ score, track, timeline, masterBars: gen.tickLookup.masterBars, source: bytes, wav });
const wallMs = Math.round(performance.now() - t0);

const summary = {
  score: scorePath,
  wav: wavPath,
  sourceHash: createHash('sha256').update(bytes).digest('hex'),
  status: result.status,
  confidence: result.confidence,
  estimatedBpm: result.estimatedBpm,
  audioOffsetMs: result.audioOffsetMs,
  reasons: result.reasons,
  unreliableSections: result.sectionConfidence.filter((s) => !s.reliable),
  eventsAligned: result.events.length,
  wallMs,
  rssMB: Math.round(process.memoryUsage().rss / 1048576),
};

if (truthPath && result.status === 'aligned') {
  const truth = JSON.parse(await readFile(resolve(truthPath), 'utf8'));
  const errs = result.events
    .slice(0, truth.length)
    .map((ev, i) => Math.abs(ev.onsetMs - truth[i]))
    .sort((a, b) => a - b);
  if (errs.length) {
    summary.truthCompared = errs.length;
    summary.medianErrorMs = Number(errs[Math.floor(errs.length / 2)].toFixed(2));
    summary.p95ErrorMs = Number(errs[Math.min(errs.length - 1, Math.floor(errs.length * 0.95))].toFixed(2));
    summary.maxErrorMs = Number(errs[errs.length - 1].toFixed(2));
  }
}

if (outPath) await writeFile(resolve(outPath), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
void alignTabToAudio;
