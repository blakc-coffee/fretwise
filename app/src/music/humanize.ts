// Pure guitar humanization and playback-clock helpers. No alphaTab or React imports, so Node can test it directly.
// Conventions: string 1 = highest (as asciiTab.ts and align.ts), ticks are alphaTab MIDI ticks (PPQ 960), velocities 1..127.

export const PPQ = 960;
export const MIN_SPEED = 0.5;
export const MAX_SPEED = 1.5;
/** Total spread of a strum from first to last string, in ms. */
export const STRUM_MIN_MS = 20;
export const STRUM_MAX_MS = 55;
export const BASE_VELOCITY = 84;

export type Stroke = 'down' | 'up';

export interface HNote {
  string: number;
  fret: number;
  /** Written link to the next note on this string. */
  to?: { kind: 'h' | 'p' | 'slide' };
  /** Bend height in quarter tones (4 = whole step). */
  bend?: number;
  slideIn?: 'sib' | 'sia';
  slideOut?: 'sou' | 'sod';
}
export interface HBeat {
  /** Start and written length in ticks. */
  tick: number;
  duration: number;
  notes: HNote[];
  /** Position in the bar in quarter notes (0 = downbeat); drives accents. */
  beatInBar?: number;
  stroke?: Stroke;
}

export interface PlayedNote {
  string: number;
  fret: number;
  /** Onset in ticks, after micro-timing. */
  tick: number;
  /** Onset shift in ms that produced `tick` (0 for the first string struck). */
  offsetMs: number;
  /** How long the note sounds, in ticks. */
  sustain: number;
  velocity: number;
  /** True when the note is not picked: hammer-on / pull-off / slide destination. */
  legato: boolean;
  /** Pitch bend curve: t is 0..1 of the sustain, cents. */
  bendCurve?: { t: number; cents: number }[];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const vel = (v: number) => clamp(Math.round(v), 1, 127);

// ---------- time ----------
export const msToTicks = (ms: number, bpm: number, ppq = PPQ) => (ms * bpm * ppq) / 60000;
export const ticksToMs = (ticks: number, bpm: number, ppq = PPQ) => (ticks * 60000) / (bpm * ppq);

// ---------- let ring / sustain ----------
export interface RingOptions {
  /** Longest a ringing note may sound, in ticks (default two 4/4 bars). */
  maxRing?: number;
  /** A ringing string is damped when it is plucked again (as on a real guitar). */
  cutOnRepluck?: boolean;
}

/**
 * Sounding length of every note under `let ring`: a note rings until its own string is plucked again (or maxRing),
 * not just until the end of its written beat. Other strings keep ringing through chord changes.
 * The result lines up with beats[i].notes[j]. Never shorter than the written duration.
 */
export function letRingSustain(beats: readonly HBeat[], { maxRing = PPQ * 8, cutOnRepluck = true }: RingOptions = {}): number[][] {
  return beats.map((beat, i) =>
    beat.notes.map((n) => {
      let stop = beat.tick + maxRing;
      if (cutOnRepluck) {
        const again = beats.slice(i + 1).find((b) => b.tick > beat.tick && b.notes.some((m) => m.string === n.string));
        if (again) stop = Math.min(stop, again.tick);
      }
      return Math.max(beat.duration, stop - beat.tick);
    }),
  );
}

// ---------- strum micro-timing ----------
/** Total strum spread: 20 ms for two strings up to 55 ms for six; a little tighter at fast tempos. */
export function strumSpreadMs(count: number, bpm = 100): number {
  if (count < 2) return 0;
  const base = STRUM_MIN_MS + ((Math.min(count, 6) - 2) * (STRUM_MAX_MS - STRUM_MIN_MS)) / 4;
  const feel = bpm < 80 ? 1 : bpm > 160 ? 0.7 : 1 - ((bpm - 80) / 80) * 0.3;
  return clamp(base * feel, STRUM_MIN_MS, STRUM_MAX_MS);
}

/**
 * Onset offsets in ms, in the order of `strings`. Downstroke: lowest-pitched string (highest number) first;
 * upstroke: highest-pitched string first. Even steps from 0 to the full spread.
 */
export function strumOffsets(strings: readonly number[], stroke: Stroke, bpm = 100): number[] {
  const spread = strumSpreadMs(strings.length, bpm);
  const order = [...strings].sort((a, b) => (stroke === 'down' ? b - a : a - b));
  return strings.map((s) => (order.length < 2 ? 0 : (order.indexOf(s) / (order.length - 1)) * spread));
}

// ---------- dynamics ----------
/** Velocity for one struck string. `rank` is 0 for the first string struck. Bass roots and downbeats accent; inner brush strings and upstrokes are softer. */
export function pickVelocity(o: { rank: number; count: number; stroke: Stroke; beatInBar?: number; root: boolean; base?: number }): number {
  let v = o.base ?? BASE_VELOCITY;
  if (o.beatInBar === 0) v += 10;
  else if (o.beatInBar !== undefined) v += Number.isInteger(o.beatInBar) ? 3 : -6;
  if (o.root) v += 12;
  else if (o.count > 1) v -= 8;
  if (o.count > 2) v -= Math.round((o.rank / (o.count - 1)) * 4);
  if (o.stroke === 'up') v -= 8;
  return vel(v);
}

// ---------- articulation ----------
export interface Articulation {
  legato: boolean;
  /** Multiplies velocity. */
  velocityScale: number;
  bendCurve?: { t: number; cents: number }[];
}

/** Hammer-on / pull-off / slide destinations are not picked (legato, softer); bends become a pitch curve. `prev` is the earlier note on the same string. */
export function articulate(note: HNote, prev?: HNote): Articulation {
  const link = prev?.to?.kind;
  if (link === 'h') return { legato: true, velocityScale: 0.75 };
  if (link === 'p') return { legato: true, velocityScale: 0.65 };
  if (link === 'slide') return { legato: true, velocityScale: 0.85 };
  const out: Articulation = { legato: false, velocityScale: note.slideIn ? 0.9 : 1 };
  if (note.bend) {
    const cents = note.bend * 50;
    // Hold, ease up to the target, hold there.
    out.bendCurve = [{ t: 0, cents: 0 }, { t: 0.15, cents: 0 }, { t: 0.4, cents }, { t: 1, cents }];
  }
  return out;
}

// ---------- humanize a beat list ----------
export interface HumanizeOptions {
  bpm: number;
  letRing?: boolean;
  /** Simultaneous notes of at least this many are strummed. */
  strumFrom?: number;
  ring?: RingOptions;
  base?: number;
}

/** Written beats to played notes: let-ring sustain, strum offsets, dynamics, articulation. Deterministic. */
export function humanize(beats: readonly HBeat[], opts: HumanizeOptions): PlayedNote[][] {
  const { bpm, letRing = false, strumFrom = 3 } = opts;
  const ring = letRing ? letRingSustain(beats, opts.ring) : null;
  return beats.map((beat, i) => {
    const count = beat.notes.length;
    const stroke = beat.stroke ?? 'down';
    const strummed = count >= strumFrom;
    const strings = beat.notes.map((n) => n.string);
    const offsets = strummed ? strumOffsets(strings, stroke, bpm) : strings.map(() => 0);
    const order = [...strings].sort((a, b) => (stroke === 'down' ? b - a : a - b));
    const bass = Math.max(...strings);
    return beat.notes.map((n, j) => {
      const prev = beats
        .slice(0, i)
        .reverse()
        .flatMap((b) => b.notes.filter((m) => m.string === n.string))[0];
      const art = articulate(n, prev);
      const root = count > 1 ? n.string === bass : n.string >= 4;
      const v = pickVelocity({ rank: strummed ? order.indexOf(n.string) : 0, count: strummed ? count : 1, stroke, beatInBar: beat.beatInBar, root, base: opts.base });
      const offsetMs = art.legato ? 0 : offsets[j]!;
      return {
        string: n.string,
        fret: n.fret,
        tick: beat.tick + Math.round(msToTicks(offsetMs, bpm)),
        offsetMs,
        sustain: ring ? ring[i]![j]! : beat.duration,
        velocity: vel(v * art.velocityScale),
        legato: art.legato,
        ...(art.bendCurve && { bendCurve: art.bendCurve }),
      };
    });
  });
}

// ---------- pitch-preserving speed and the shared position clock ----------
export interface Position {
  tick: number;
  /** performance.now() when `tick` was observed. */
  at: number;
  /** Ticks per ms at the current speed (0 = not yet measured). */
  rate: number;
}

export const clampSpeed = (s: number): number => (Number.isFinite(s) ? clamp(s, MIN_SPEED, MAX_SPEED) : 1);

/**
 * alphaTab's synth renders MIDI, so `playbackSpeed` scales the sequencer's tempo while samples play at native pitch:
 * nothing is time-stretched or resampled. Only the tick clock's rate changes, by exactly the speed factor.
 */
export const tickRate = (bpm: number, speed = 1, ppq = PPQ): number => (bpm * ppq * clampSpeed(speed)) / 60000;

/** Tick to draw at `now`, extrapolated from the last report. */
export const interpolate = (p: Position, now: number, playing = true): number => (playing && p.rate > 0 ? p.tick + Math.max(0, now - p.at) * p.rate : p.tick);

/** Speed change: freeze the clock at the interpolated tick, then continue at the rescaled rate (no jump, no stale rate). */
export function changeSpeed(p: Position, now: number, from: number, to: number, playing = true): Position {
  return { tick: interpolate(p, now, playing), at: now, rate: (p.rate * clampSpeed(to)) / clampSpeed(from) };
}

/** Seek: the rate stays valid (same speed), only the anchor moves. */
export const seekPosition = (p: Position, tick: number, now: number): Position => ({ tick, at: now, rate: p.rate });

export interface Loop { start: number; end: number }

/** Interpolated tick folded into the loop, so the cursor wraps where playback does. */
export function loopedTick(p: Position, now: number, loop?: Loop | null, playing = true): number {
  const t = interpolate(p, now, playing);
  if (!loop || loop.end <= loop.start || t < loop.end) return t;
  return loop.start + ((t - loop.start) % (loop.end - loop.start));
}

/** Folds an alphaTab report into the clock. Only forward, plausibly spaced steps update the rate; a loop wrap or seek is not a rate sample. */
export function observe(last: Position, tick: number, at: number, maxRate = 12): Position {
  const dt = at - last.at;
  const measured = (tick - last.tick) / dt;
  const ok = dt > 15 && dt < 500 && measured > 0 && measured < maxRate;
  return { tick, at, rate: ok ? (last.rate ? last.rate * 0.8 + measured * 0.2 : measured) : last.rate };
}
