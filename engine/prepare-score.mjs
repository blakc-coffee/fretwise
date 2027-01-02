import { readFile, writeFile, mkdir, open } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import * as alphaTab from '../app/node_modules/@coderline/alphatab/dist/alphaTab.mjs';
import { buildTimeline, fretTracks } from '../app/src/music/timeline.ts';
import { TempoMap, bpmToUsPerQuarter } from './src/tempo-map.ts';

const args = process.argv.slice(2);
const alignFlag = args.indexOf('--align-wav');
const alignWav = alignFlag < 0 ? null : args.splice(alignFlag, 2)[1];
const [input, output, trackArg, wavPath] = args;
if (!input || !output || alignWav === undefined || args.some((a) => a.startsWith('--'))) throw new Error('Usage: node prepare-score.mjs <local timed score> <private props.json> [track index] [WAV output adjacent to props] [--align-wav <authorized recording.wav>]');
if (alignWav && wavPath) throw new Error('--align-wav takes its timing from a recording, so it cannot be combined with a synthesized WAV output');
const data = await readFile(input);
const settings = new alphaTab.Settings();
let score;
if (extname(input).toLowerCase() === '.alphatex') {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(data.toString('utf8'), settings);
  score = importer.readScore();
} else score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(data, settings);
const tracks = fretTracks(score);
const track = !trackArg ? tracks[0] : Number(trackArg);
if (!tracks.includes(track)) throw new Error('Select a fretted score track');
const timeline = buildTimeline(score, track, settings);
if (!timeline.steps.length || !timeline.end) throw new Error('Score has no playable events');
const midi = new alphaTab.midi.MidiFile();
const generator = new alphaTab.midi.MidiFileGenerator(score, settings, new alphaTab.midi.AlphaSynthMidiFileHandler(midi));
generator.generate();
const changes = new Map([[0, bpmToUsPerQuarter(score.tempo)]]);
for (const bar of generator.tickLookup.masterBars) {
  for (const point of bar.tempoChanges) changes.set(point.tick, bpmToUsPerQuarter(point.tempo));
}
const tempos = [...changes].map(([tick, usPerQuarter]) => ({tick, usPerQuarter})).sort((a,b)=>a.tick-b.tick);
let alignment = null;
if (alignWav) {
  const { alignScoreToWav } = await import('./src/align-score.ts');
  alignment = alignScoreToWav({ score, track, timeline, masterBars: generator.tickLookup.masterBars, source: data, wav: alignWav });
}
// A rejected recording leaves the written tempos in place.
const finalTempos = alignment?.status === 'aligned' ? alignment.tempoChanges : tempos;
const map = new TempoMap(960, finalTempos);
const durationMs = map.tickToMs(timeline.end);
await mkdir(dirname(resolve(output)), {recursive:true});
const props = {score: { title: score.title || 'Guitar practice', bpm: score.tempo, timeline, tempos: finalTempos }, startTick: 0};
if (alignment) props.alignment = alignment;
if (wavPath) {
  if (dirname(resolve(wavPath)) !== dirname(resolve(output))) throw new Error('WAV must be adjacent to props JSON');
  const options = new alphaTab.synth.AudioExportOptions();
  options.sampleRate = 44100;
  const exporter = new alphaTab.synth.AlphaSynthAudioExporter(options);
  exporter.loadSoundFont(await readFile(new URL('../app/node_modules/@coderline/alphatab/dist/soundfont/sonivox.sf2', import.meta.url)));
  exporter.loadMidiFile(midi);
  exporter.setup();
  const file = await open(wavPath, 'w');
  let bytes = 0;
  const expectedSamples = Math.ceil(durationMs * options.sampleRate / 1000) * 2;
  try {
    await file.write(Buffer.alloc(44));
    for (;;) {
      const chunk = exporter.render(1000);
      if (!chunk) break;
      const count = Math.min(chunk.samples.length, expectedSamples - bytes / 2);
      if (count <= 0) break;
      const pcm = Buffer.allocUnsafe(count * 2);
      for (let i=0;i<count;i++) pcm.writeInt16LE(Math.round(Math.max(-1,Math.min(1,chunk.samples[i]))*32767),i*2);
      await file.write(pcm); bytes += pcm.length;
      if (bytes/2 >= expectedSamples) break;
    }
    if (bytes/2 < expectedSamples) { const tail = Buffer.alloc((expectedSamples-bytes/2)*2); await file.write(tail); bytes+=tail.length; }
    const header=Buffer.alloc(44);
    header.write('RIFF',0);header.writeUInt32LE(bytes+36,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(2,22);header.writeUInt32LE(options.sampleRate,24);header.writeUInt32LE(options.sampleRate*4,28);header.writeUInt16LE(4,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(bytes,40);
    await file.write(header,0,44,0);
  } finally { await file.close(); }
  props.audioFile=basename(wavPath);
}
await writeFile(output, JSON.stringify(props, null, 2));
console.log(JSON.stringify({track, bars: timeline.bars.length, steps: timeline.steps.length, durationMs, framesAt30Fps: Math.ceil(durationMs*30/1000), ...(alignment && {alignment: {status: alignment.status, reasons: alignment.rejectionReasons, confidence: alignment.confidence, bpm: alignment.estimatedBpm, audioOffsetMs: alignment.audioOffsetMs}})}));
if (alignment?.status === 'rejected') {
  console.error(`Recording rejected (${alignment.rejectionReasons.join(', ')}): kept the written tempo`);
  process.exitCode = 3;
}


