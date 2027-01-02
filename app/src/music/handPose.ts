import { stepIndexAt } from './lookup.ts';
import type { Step, Timeline } from './timeline.ts';

interface FingerTarget {
  fret: number;
  row: number;
  press: boolean;
}

const FINGERS = ['1', '2', '3', '4'] as const;

/** Quintic smootherstep matching prepare-cinematic-clip.mjs. */
export function smootherstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function poseFromStep(step: Step | undefined, fallbackFret: number): Record<string, FingerTarget> {
  const map: Record<string, FingerTarget> = {};
  const notes = step?.notes ?? [];
  const fretted = notes.filter((n) => n.fret > 0);
  const anchor = fretted.length ? Math.min(...fretted.map((n) => n.fret)) : Math.max(1, fallbackFret);
  for (let idx = 0; idx < FINGERS.length; idx++) {
    const f = FINGERS[idx]!;
    const hit = fretted.find((n) => n.finger === f);
    map[f] = hit
      ? { fret: hit.fret, row: hit.row, press: true }
      : { fret: Math.max(1, anchor + idx), row: Math.min(5, idx + 1), press: false };
  }
  return map;
}

/** Computes smoothly anticipated finger positions between current and next step. */
export function interpolateHandPose(
  timeline: Timeline,
  tick: number,
  bpm: number,
  reducedMotion: boolean,
): { anchor: number; fingers: { id: string; fret: number; row: number; press: boolean; lift: number }[]; thumb: { fret: number; active: boolean } } {
  const { steps } = timeline;
  const idx = stepIndexAt(steps, tick);
  const cur = steps[idx];
  const next = steps[idx + 1];
  const curFretted = (cur?.notes ?? []).filter((n) => n.fret > 0);
  const baseAnchor = curFretted.length ? Math.min(...curFretted.map((n) => n.fret)) : 1;
  const curPose = poseFromStep(cur, baseAnchor);
  const thumbActive = (cur?.notes ?? []).some((n) => n.finger === 'T');

  if (reducedMotion || !cur || !next || !(bpm > 0)) {
    return {
      anchor: baseAnchor,
      fingers: FINGERS.map((id) => ({ id, ...curPose[id]!, lift: 0 })),
      thumb: { fret: baseAnchor, active: thumbActive },
    };
  }

  const gapSec = ((next.tick - cur.tick) / 960) * (60 / bpm);
  const remSec = ((next.tick - tick) / 960) * (60 / bpm);
  const winSec = Math.min(0.22, gapSec * 0.6);
  if (remSec >= winSec || winSec <= 0) {
    return {
      anchor: baseAnchor,
      fingers: FINGERS.map((id) => ({ id, ...curPose[id]!, lift: 0 })),
      thumb: { fret: baseAnchor, active: thumbActive },
    };
  }

  const nextFretted = next.notes.filter((n) => n.fret > 0);
  const nextAnchor = nextFretted.length ? Math.min(...nextFretted.map((n) => n.fret)) : baseAnchor;
  const nextPose = poseFromStep(next, nextAnchor);
  const overall = smootherstep(1 - remSec / winSec);

  const fingers = FINGERS.map((id) => {
    const a = curPose[id]!;
    const b = nextPose[id]!;
    const held = a.press && b.press && a.fret === b.fret && a.row === b.row;
    const release = a.press && !held ? Math.min(winSec, 0.12) : winSec;
    const u = held ? 0 : smootherstep(1 - remSec / release);
    const fret = a.fret + (b.fret - a.fret) * u;
    const row = a.row + (b.row - a.row) * u;
    const lift = held ? 0 : 12 * u * (1 - u);
    return { id, fret, row, press: (a.press && (held || u === 0)) || (b.press && u > 0.85), lift };
  });

  return {
    anchor: baseAnchor + (nextAnchor - baseAnchor) * overall,
    fingers,
    thumb: { fret: baseAnchor + (nextAnchor - baseAnchor) * overall, active: thumbActive },
  };
}
