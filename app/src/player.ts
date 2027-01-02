import { useCallback, useEffect, useRef, useState } from 'react';
import * as alphaTab from '@coderline/alphatab';
import type { Skin } from './lib/skins.ts';
import { changeSpeed, clampSpeed, observe, seekPosition, strumSpreadMs, msToTicks, type Position } from './music/humanize.ts';

export type { Position } from './music/humanize.ts';

/** Clean General MIDI guitars, counted from 0 as alphaTab does: 27 electric (clean), 25 acoustic (steel). */
export const CLEAN_PROGRAM: Record<Skin, number> = { electric: 27, acoustic: 25 };

/**
 * The guitar tracks whose file names no instrument, so the skin may choose one. alphaTex without \instrument would
 * always play steel acoustic; other formats leave 0, the grand piano, on a track with six or more strings.
 */
export function unvoicedTracks(score: alphaTab.model.Score, tex: string): alphaTab.model.Track[] {
  if (/instrument/i.test(tex)) return [];
  return score.tracks.filter((t) => !t.isPercussion && (t.staves[0]?.tuning.length ?? 0) >= 6 && (tex !== '' || t.playbackInfo.program === 0));
}

/**
 * Lets chords ring and strums spread by editing the score model before alphaTab builds its MIDI (call from `scoreLoaded`).
 * Uses alphaTab's own model: Note.isLetRing keeps a string sounding until it is replucked, Beat.brushType/brushDuration
 * staggers the strings (brushDuration is the whole spread in MIDI ticks), Beat.dynamics shapes downbeats.
 * Field names follow alphaTab's score model; they were not type-checked here because alphaTab is not installed in this workspace.
 */
export function humanizeScore(score: alphaTab.model.Score, bpmOf: (beat: alphaTab.model.Beat) => number = () => score.tempo || 100): void {
  let stroke = 0;
  for (const track of score.tracks) {
    if (track.isPercussion) continue;
    for (const staff of track.staves) {
      for (const bar of staff.bars) {
        for (const voice of bar.voices) {
          for (const beat of voice.beats) {
            const live = beat.notes.filter((n) => !n.isDead);
            if (!live.length) continue;
            // Every written note may ring on; alphaTab mutes a string when it is replucked.
            for (const n of live) n.isLetRing = true;
            // Hammer-ons, pull-offs and slides are single pitches of one picked note: never strum them.
            if (live.length >= 3 && beat.brushType === alphaTab.model.BrushType.None && !live.some((n) => n.isHammerPullOrigin || n.isSlurOrigin)) {
              const down = stroke++ % 2 === 0 || beat.index === 0;
              beat.brushType = down ? alphaTab.model.BrushType.BrushDown : alphaTab.model.BrushType.BrushUp;
              beat.brushDuration = Math.round(msToTicks(strumSpreadMs(live.length, bpmOf(beat)), bpmOf(beat)));
            }
            // A downbeat is played a little harder than the off-beats.
            if (beat.index === 0 && beat.dynamics === alphaTab.model.DynamicValue.F) beat.dynamics = alphaTab.model.DynamicValue.FF;
          }
        }
      }
    }
  }
}

/** One alphaTab instance: renders the tab, synthesises audio and reports the playback tick. */
export function usePlayer() {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<alphaTab.AlphaTabApi | null>(null);
  const position = useRef<Position>({ tick: 0, at: 0, rate: 0 });
  const speedRef = useRef(1);
  const playingRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [tick, setTick] = useState(0);
  const [speed, setSpeedState] = useState(1);
  const [error, setError] = useState('');

  useEffect(() => {
    const base = new URL(import.meta.env.BASE_URL, location.href).href;
    const a = new alphaTab.AlphaTabApi(host.current!, {
      core: { fontDirectory: `${base}font/`, enableLazyLoading: false },
      display: { staveProfile: alphaTab.StaveProfile.Tab, scale: 0.95 },
      player: {
        playerMode: alphaTab.PlayerMode.EnabledSynthesizer,
        soundFont: `${base}soundfont/default.sf3`,
        scrollMode: alphaTab.ScrollMode.Off,
      },
    });
    a.scoreLoaded.on((score) => humanizeScore(score));
    a.playerReady.on(() => setReady(true));
    a.playerStateChanged.on((e) => {
      const isPlaying = e.state === alphaTab.synth.PlayerState.Playing;
      playingRef.current = isPlaying;
      // Interpolation starts from now, not from whenever the last position arrived.
      if (isPlaying) position.current = { ...position.current, at: performance.now() };
      setPlaying(isPlaying);
    });
    a.playerPositionChanged.on((e) => {
      // A report that moves backwards is a loop wrap or seek: re-anchor, keep the rate (observe ignores it as a sample).
      position.current = observe(position.current, e.currentTick, performance.now());
      setTick(e.currentTick);
    });
    a.error.on((e) => setError(e.message));
    api.current = a;
    return () => {
      a.destroy();
      api.current = null;
    };
  }, []);

  const seek = useCallback((t: number) => {
    position.current = seekPosition(position.current, t, performance.now());
    setTick(t);
    if (api.current?.isReadyForPlayback) api.current.tickPosition = t;
  }, []);

  /** 0.5x-1.5x. MIDI tempo scaling: pitch is unchanged. The clock is rescaled at once so the cursor does not lurch. */
  const setSpeed = useCallback((next: number) => {
    const to = clampSpeed(next);
    position.current = changeSpeed(position.current, performance.now(), speedRef.current, to, playingRef.current);
    speedRef.current = to;
    setSpeedState(to);
    if (api.current) api.current.playbackSpeed = to;
  }, []);

  return { host, api, position, ready, playing, tick, seek, speed, setSpeed, error, setError };
}
