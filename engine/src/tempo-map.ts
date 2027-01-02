import { partitionPoint } from './search.ts';
import { assertInteger } from './validate.ts';

export interface TempoChange {
  readonly tick: number;
  /** Integer microseconds per quarter note. */
  readonly usPerQuarter: number;
}

interface Segment extends TempoChange {
  /** Exact elapsed time at this tick, in units of 1 / (ppq * 1000) ms. */
  readonly units: number;
}

export const DEFAULT_US_PER_QUARTER = 500_000;
/** The lower bound keeps adjacent ticks distinguishable after conversion to floating-point ms. */
export const MIN_US_PER_QUARTER = 1_000;
export const MAX_US_PER_QUARTER = 0xffffff;

export function bpmToUsPerQuarter(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm <= 0) throw new RangeError('bpm must be positive and finite');
  const value = Math.round(60_000_000 / bpm);
  assertInteger(value, MIN_US_PER_QUARTER, MAX_US_PER_QUARTER, 'usPerQuarter');
  return value;
}

export class TempoMap {
  readonly ppq: number;
  /** Largest tick whose elapsed time can be represented exactly. */
  readonly maxTick: number;
  private readonly segments: readonly Segment[];
  private readonly unitsPerMs: number;

  constructor(ppq: number, changes: readonly TempoChange[] = []) {
    assertInteger(ppq, 1, 1_000_000, 'ppq');
    this.ppq = ppq;
    this.unitsPerMs = ppq * 1000;

    const sorted = changes.map((c) => ({ tick: c.tick, usPerQuarter: c.usPerQuarter }));
    for (const c of sorted) {
      assertInteger(c.tick, 0, Number.MAX_SAFE_INTEGER, 'tempo tick');
      assertInteger(c.usPerQuarter, MIN_US_PER_QUARTER, MAX_US_PER_QUARTER, 'usPerQuarter');
    }
    sorted.sort((a, b) => a.tick - b.tick);
    if (sorted[0]?.tick !== 0) sorted.unshift({ tick: 0, usPerQuarter: DEFAULT_US_PER_QUARTER });

    const segments: Segment[] = [];
    for (const change of sorted) {
      const prev = segments[segments.length - 1];
      if (prev && prev.tick === change.tick) throw new Error(`duplicate tempo at tick ${change.tick}`);
      const units = prev ? prev.units + (change.tick - prev.tick) * prev.usPerQuarter : 0;
      assertInteger(units, 0, Number.MAX_SAFE_INTEGER, 'accumulated tempo time');
      segments.push({ ...change, units });
    }
    this.segments = segments;

    const last = segments[segments.length - 1]!;
    this.maxTick = last.tick + Math.floor((Number.MAX_SAFE_INTEGER - last.units) / last.usPerQuarter);
  }

  usPerQuarterAt(tick: number): number {
    return this.segmentAtTick(tick).usPerQuarter;
  }

  tickToMs(tick: number): number {
    const s = this.segmentAtTick(tick);
    return (s.units + (tick - s.tick) * s.usPerQuarter) / this.unitsPerMs;
  }

  /**
   * Inverse of tickToMs: the greatest integer tick with tickToMs(tick) <= ms.
   * Guarantees msToTick(tickToMs(t)) === t.
   */
  msToTick(ms: number): number {
    if (!Number.isFinite(ms) || ms < 0 || ms > this.tickToMs(this.maxTick)) {
      throw new RangeError(`ms out of range: ${ms}`);
    }
    const index = partitionPoint(this.segments, (s) => s.units / this.unitsPerMs > ms) - 1;
    const s = this.segments[index]!;
    const estimate = s.tick + Math.floor((ms * this.unitsPerMs - s.units) / s.usPerQuarter);
    let tick = Math.min(this.maxTick, Math.max(s.tick, estimate));
    // Correct any floating-point error in the estimate.
    while (tick > 0 && this.tickToMs(tick) > ms) tick--;
    while (tick < this.maxTick && this.tickToMs(tick + 1) <= ms) tick++;
    return tick + 0; // normalizes -0
  }

  private segmentAtTick(tick: number): Segment {
    assertInteger(tick, 0, this.maxTick, 'tick');
    return this.segments[partitionPoint(this.segments, (s) => s.tick > tick) - 1]!;
  }
}

export interface TimedTick {
  readonly tick: number;
  readonly ms: number;
}

export interface TempoFit {
  readonly tempoChanges: TempoChange[];
  /** Position of tick 0 in the audio: audio ms = TempoMap.tickToMs(tick) + offsetMs. May be negative. */
  readonly offsetMs: number;
  /** Largest anchor error after a real round trip through TempoMap. */
  readonly maxErrorMs: number;
}

/**
 * Fits piecewise-constant tempos through anchors (strictly increasing tick and ms).
 * toleranceMs 0 emits one segment per anchor pair; a positive value merges neighbours
 * for as long as one constant tempo keeps every anchor within the tolerance.
 * Fitting continues from the map's own accumulated time, so rounding never drifts.
 */
export function tempoChangesFromAnchors(anchors: readonly TimedTick[], ppq: number, toleranceMs = 0): TempoFit {
  assertInteger(ppq, 1, 1_000_000, 'ppq');
  if (!Number.isFinite(toleranceMs) || toleranceMs < 0) throw new RangeError('toleranceMs must be finite and >= 0');
  if (anchors.length < 2) throw new RangeError('at least two anchors are required');
  anchors.forEach((a, i) => {
    assertInteger(a.tick, 0, Number.MAX_SAFE_INTEGER, 'anchor tick');
    if (!Number.isFinite(a.ms)) throw new RangeError('anchor ms must be finite');
    const prev = anchors[i - 1];
    if (prev && (a.tick <= prev.tick || a.ms <= prev.ms)) throw new RangeError(`anchors must increase strictly (index ${i})`);
  });

  const usPerMsTick = ppq * 1000;
  const changes: TempoChange[] = [];
  let start = 0;
  let startMs = anchors[0]!.ms;
  while (start < anchors.length - 1) {
    const from = anchors[start]!;
    let lo = 0;
    let hi = Infinity;
    let end = start;
    let slope = 0;
    for (let k = start + 1; k < anchors.length; k++) {
      const to = anchors[k]!;
      const ticks = to.tick - from.tick;
      const exact = ((to.ms - startMs) * usPerMsTick) / ticks;
      const slack = (toleranceMs * usPerMsTick) / ticks;
      const nextLo = Math.max(lo, exact - slack);
      const nextHi = Math.min(hi, exact + slack);
      if (k > start + 1 && (toleranceMs === 0 || nextLo > nextHi)) break;
      [lo, hi, end] = [nextLo, nextHi, k];
      slope = Math.min(hi, Math.max(lo, exact));
    }
    const usPerQuarter = Math.round(slope);
    assertInteger(usPerQuarter, MIN_US_PER_QUARTER, MAX_US_PER_QUARTER, 'usPerQuarter');
    // The first tempo also covers any rest before the first anchor.
    if (changes.at(-1)?.usPerQuarter !== usPerQuarter) changes.push({ tick: start === 0 ? 0 : from.tick, usPerQuarter });
    startMs += ((anchors[end]!.tick - from.tick) * usPerQuarter) / usPerMsTick;
    start = end;
  }

  const map = new TempoMap(ppq, changes);
  const offsetMs = anchors[0]!.ms - map.tickToMs(anchors[0]!.tick);
  const maxErrorMs = Math.max(...anchors.map((a) => Math.abs(map.tickToMs(a.tick) + offsetMs - a.ms)));
  return { tempoChanges: changes, offsetMs, maxErrorMs };
}
