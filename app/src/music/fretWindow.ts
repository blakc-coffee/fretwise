// Which frets the neck shows while a song plays. Pure, so scripts/check.mjs can run it in Node.
import { segmentAt } from './lookup.ts';
import type { ChordShape } from './shapes.ts';
import type { Timeline } from './timeline.ts';

/** Lowest and highest fret one step needs on screen, or null when it is all open strings. */
function reach(timeline: Timeline, i: number): [number, number] | null {
  const { steps, segments } = timeline;
  const segment = segmentAt(segments, steps[i].tick);
  const frets = steps[i].notes.flatMap((n) => [n.fret, n.slideTo ?? 0, n.legato?.to ?? 0]);
  if (segment?.shape && !segment.boxOnly) frets.push(...segment.shape.frets);
  const fretted = frets.filter((f) => f > 0);
  return fretted.length ? [Math.min(...fretted), Math.max(...fretted)] : null;
}

/** A chord on its own, held and silent, so the neck can show it without a song. */
export function chordTimeline(name: string, shape: ChordShape): Timeline {
  const end = 960;
  return {
    steps: [{ tick: 0, end, bar: 0, chord: name, strum: null, text: '', notes: [] }],
    segments: [{ name, tick: 0, end, shape }],
    bars: [{ tick: 0, end }],
    end,
    tuning: [64, 59, 55, 50, 45, 40],
    capo: 0,
    maxFret: Math.max(...shape.frets),
  };
}

/** How many frets Auto shows. A long neck for songs near the nut; fewer, larger frets for songs that go higher or on small screens. */
export const autoSpan = (maxFret: number, small: boolean) => (small ? 7 : maxFret > 12 ? 12 : 15);

/**
 * For every step, the fret just left of the window (0 = the nut is visible); `span` frets are shown.
 * Steps are grouped as far ahead as they fit in one window, so the neck moves as rarely as possible.
 * A function of the step only: scrubbing, looping and playing all show the same window.
 */
export function fretWindows(timeline: Timeline, span: number): number[] {
  const count = timeline.steps.length;
  const starts: number[] = [];
  let at = 0;
  while (at < count) {
    let low = Infinity;
    let high = 0;
    let end = at;
    for (; end < count; end++) {
      const r = reach(timeline, end);
      if (!r) continue;
      const [l, h] = [Math.min(low, r[0]), Math.max(high, r[1])];
      if (high && h - l + 1 > span) break;
      [low, high] = [l, h];
    }
    // Keep the nut in view when possible, otherwise move no further than needed, with a fret to spare on each side.
    const [least, most] = [high - span, low - 1];
    const spare = Math.min(1, Math.floor((most - least) / 2));
    const start = high <= span ? 0 : Math.min(most - spare, Math.max(least + spare, starts.at(-1) ?? 0));
    while (starts.length < end) starts.push(start);
    at = end;
  }
  return starts;
}
