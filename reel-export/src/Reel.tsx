import { AbsoluteFill, Audio, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { useMemo } from 'react';
import CinematicFrame from './CinematicFrame.tsx';
import { TempoMap, bpmToUsPerQuarter, type TempoChange } from '../../engine/src/tempo-map.ts';
// Single source of truth: the drawing and lookup code is the app's own.
import ChordBox from '../../app/src/components/ChordBox.tsx';
import Fretboard from '../../app/src/components/Fretboard.tsx';
import { nextSegment, segmentAt, stepIndexAt } from '../../app/src/music/lookup.ts';
import type { Timeline } from '../../app/src/music/timeline.ts';
import songs from './songs.generated.json';
import '../../app/src/styles.css';
import './reel.css';

export type ReelScore = { title: string; bpm: number; timeline: Timeline; tempos?: TempoChange[] };
export type ReelProps = { song?: 'am' | 'barre'; score?: ReelScore; startTick: number; durationFrames?: number; audioFile?: string; cinematicFile?: string };
export function resolveScore(props: ReelProps): ReelScore {
  return props.score ?? songs[props.song ?? 'am'] as unknown as ReelScore;
}
export function scoreTime(score: ReelScore): TempoMap {
  return new TempoMap(960, score.tempos ?? [{ tick: 0, usPerQuarter: bpmToUsPerQuarter(score.bpm) }]);
}
export function durationFor(props: ReelProps, fps: number): number {
  const score = resolveScore(props), map = scoreTime(score);
  const start = Math.min(Math.max(0, props.startTick), score.timeline.end - 1);
  return Math.max(1, Math.min(props.durationFrames ?? Infinity, Math.ceil((map.tickToMs(score.timeline.end) - map.tickToMs(start)) * fps / 1000)));
}

export default function Reel(props: ReelProps) {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const score = resolveScore(props);
  const { title, bpm, timeline } = score;
  const map = useMemo(() => scoreTime(score), [score]);
  const startTick = Math.min(Math.max(0, props.startTick), timeline.end - 1);
  const startMs = map.tickToMs(startTick);
  const elapsed = Math.min(map.tickToMs(timeline.end), startMs + frame * 1000 / fps);
  const tick = Math.min(timeline.end - 1, map.msToTick(elapsed));
  const segment = segmentAt(timeline.segments, tick);
  const next = nextSegment(timeline.segments, segment);
  const step = timeline.steps[stepIndexAt(timeline.steps, tick)];
  const bar = timeline.steps.filter((s) => s.bar === step.bar);
  const strummed = bar.some((s) => s.strum);
  const frets = step.notes.map(n => n.fret).filter(fret => fret > 0);
  const low = frets.length ? Math.min(...frets) : 1;
  const high = frets.length ? Math.max(...frets) : 5;
  const first = Math.max(0, Math.min(low - 1, high - 12));
  const last = Math.max(first + 12, high);
  // The string glow fades from each pluck.
  const glow = Math.max(0.25, 0.9 - (tick - step.tick) / 1200);

  if (props.cinematicFile) return <AbsoluteFill style={{ background: '#0b0c0f' }}>
    {props.audioFile && <Audio src={staticFile(props.audioFile)} startFrom={Math.floor(startMs * fps / 1000)} />}
    <CinematicFrame file={props.cinematicFile} />
  </AbsoluteFill>;
  return (
    <AbsoluteFill className="reel" style={{ ['--glow' as string]: glow }}>
      {props.audioFile && <Audio src={staticFile(props.audioFile)} startFrom={Math.floor(startMs * fps / 1000)} />}
      <header>
        <h1>{title}</h1>
        <p>{bpm} BPM</p>
      </header>
      <div className="boxes">
        <ChordBox label="Current chord" segment={segment} leftHanded={false} />
        <ChordBox label="Next chord" segment={next} leftHanded={false} />
      </div>
      <Fretboard timeline={timeline} tick={tick} first={first} last={last} leftHanded={false} next={next} />
      <ol className="pulse">
        {strummed
          ? bar.map((s) => <li key={s.tick} aria-current={s === step ? 'step' : undefined}>{s.strum === 'D' ? '↓' : s.strum === 'U' ? '↑' : '·'}</li>)
          : [0, 1, 2, 3].map((beat) => <li key={beat} aria-current={Math.floor((tick - timeline.bars[step.bar].tick) / 960) === beat ? 'step' : undefined}>{beat + 1}</li>)}
      </ol>
      <footer>
        <div className="progress"><div style={{ width: `${((frame + 1) / durationInFrames) * 100}%` }} /></div>
        <p>Fretwise · Local score export</p>
      </footer>
    </AbsoluteFill>
  );
}



