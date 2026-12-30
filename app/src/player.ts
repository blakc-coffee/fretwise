import { useCallback, useEffect, useRef, useState } from 'react';
import * as alphaTab from '@coderline/alphatab';

/** The last position alphaTab reported, and how fast it has been moving (ticks per ms, 0 = not yet measured). */
export interface Position {
  tick: number;
  at: number;
  rate: number;
}

/** One alphaTab instance: renders the tab, synthesises audio and reports the playback tick. */
export function usePlayer() {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<alphaTab.AlphaTabApi | null>(null);
  const position = useRef<Position>({ tick: 0, at: 0, rate: 0 });
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [tick, setTick] = useState(0);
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
    a.playerReady.on(() => setReady(true));
    a.playerStateChanged.on((e) => {
      const isPlaying = e.state === alphaTab.synth.PlayerState.Playing;
      // Interpolation starts from now, not from whenever the last position arrived.
      if (isPlaying) position.current = { ...position.current, at: performance.now() };
      setPlaying(isPlaying);
    });
    a.playerPositionChanged.on((e) => {
      const last = position.current;
      const at = performance.now();
      const dt = at - last.at;
      const measured = (e.currentTick - last.tick) / dt;
      const rate = dt > 15 && dt < 500 && measured > 0 && measured < 12 ? (last.rate ? last.rate * 0.8 + measured * 0.2 : measured) : last.rate;
      position.current = { tick: e.currentTick, at, rate };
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
    position.current = { tick: t, at: performance.now(), rate: 0 };
    setTick(t);
    if (api.current?.isReadyForPlayback) api.current.tickPosition = t;
  }, []);

  return { host, api, position, ready, playing, tick, seek, error, setError };
}
