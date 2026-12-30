// Tick lookups with no alphaTab import, so renderers (the app and reel-export) can share them cheaply.
import type { Segment, Step } from './timeline.ts';

export function stepIndexAt(steps: Step[], tick: number): number {
  let i = 0;
  while (i + 1 < steps.length && steps[i + 1].tick <= tick) i++;
  return i;
}
export function segmentAt(segments: Segment[], tick: number): Segment | undefined {
  return segments.findLast((s) => s.tick <= tick) ?? segments[0];
}
/** The next segment with a different chord, wrapping to the start of the range. */
export function nextSegment(segments: Segment[], current: Segment | undefined, from = 0, to = Infinity): Segment | undefined {
  if (!current) return undefined;
  const inRange = segments.filter((s) => s.end > from && s.tick < to && s.name);
  return inRange.find((s) => s.tick > current.tick && s.name !== current.name) ?? inRange.find((s) => s.name !== current.name);
}
