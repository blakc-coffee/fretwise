import { createHash } from 'node:crypto';
import { alignTabToAudio, type AlignResult, type SourceNote } from './align.ts';
import type { WavInput } from './wav.ts';

/** The parts of an alphaTab score and an app timeline that are needed here. */
interface ScoreNote { string: number; isTieDestination: boolean; isDead: boolean }
interface ScoreBeat { playbackStart: number; notes: ScoreNote[] }
interface ScoreStaff { tuning: number[]; bars: { voices: { beats: ScoreBeat[] }[] }[] }
export interface ScoreAlignment {
  score: { tracks: { staves: ScoreStaff[] }[] };
  track: number;
  timeline: { steps: { tick: number; notes: { row: number; fret: number; pitch?: number }[] }[]; tuning: number[]; capo: number };
  /** Bars in playback order, repeats expanded. */
  masterBars: { start: number; masterBar: { index: number } }[];
  /** Score file bytes, for the source hash. */
  source: Uint8Array;
  wav: WavInput;
}

export function alignScoreToWav({ score, track, timeline, masterBars, source, wav }: ScoreAlignment): AlignResult {
  // Tied notes have no attack and dead notes no pitch; the timeline does not mark either.
  const staff = score.tracks[track]!.staves[0]!;
  const attacks = new Set<string>();
  for (const mb of masterBars) for (const voice of staff.bars[mb.masterBar.index]!.voices) for (const beat of voice.beats) {
    for (const n of beat.notes) if (!n.isTieDestination && !n.isDead) attacks.add(`${mb.start + beat.playbackStart}:${staff.tuning.length - n.string}`);
  }
  const events: SourceNote[][] = [];
  const ticks: number[] = [];
  for (const step of timeline.steps) {
    const notes = step.notes.filter((n) => attacks.has(`${step.tick}:${n.row}`));
    if (!notes.length) continue;
    events.push(notes.map((n) => ({ string: n.row + 1, fret: n.fret, ...(n.pitch !== undefined && { pitch: n.pitch }) })));
    ticks.push(step.tick);
  }
  return alignTabToAudio({
    events, ticks, ppq: 960, tuning: timeline.tuning, capo: timeline.capo,
    sourceHash: createHash('sha256').update(source).digest('hex'),
  }, wav);
}
