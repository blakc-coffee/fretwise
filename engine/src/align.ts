import { createHash } from 'node:crypto';
import { extractFeatures, isLocalPeak, type AudioFeatures } from './audio-features.ts';
import { tempoChangesFromAnchors, type TempoChange } from './tempo-map.ts';
import { assertInteger } from './validate.ts';
import type { WavInput } from './wav.ts';

export { extractFeatures, type AudioFeatures } from './audio-features.ts';

export interface SourceNote {
  /** 1 = highest string, matching the tab normalizer; indexes `tuning`. */
  readonly string: number;
  readonly fret: number;
  /** Sounding MIDI pitch when string + fret does not give it (harmonics). */
  readonly pitch?: number;
}
export type SourceEvent = readonly SourceNote[];

export const STANDARD_TUNING: readonly number[] = [64, 59, 55, 50, 45, 40];

export interface EventPitch {
  /** Exact sounding MIDI pitches, ascending, without duplicates. */
  readonly pitches: number[];
  /** L2-normalized pitch-class vector, C = 0. */
  readonly chroma: number[];
}

export interface AlignInput {
  readonly events: readonly SourceEvent[];
  readonly tuning?: readonly number[];
  readonly capo?: number;
  /** Identifies the source file. Defaults to the hash of the positions. */
  readonly sourceHash?: string;
  /** Score position of each event, when the rhythm is known. Without it, rhythm is inferred. */
  readonly ticks?: readonly number[];
  readonly ppq?: number;
  /** Events per section in sectionConfidence. */
  readonly sectionSize?: number;
}

export type RejectionReason =
  | 'silence'
  | 'too-few-events'
  | 'audio-too-short'
  | 'audio-too-long'
  | 'onset-count-mismatch'
  | 'pitch-mismatch'
  | 'onset-mismatch'
  | 'unreliable-sections';

export interface AlignedEvent {
  eventIndex: number;
  onsetMs: number;
  durationMs: number;
  confidence: number;
}
export interface SectionConfidence {
  startEvent: number;
  /** Exclusive. */
  endEvent: number;
  confidence: number;
  reliable: boolean;
}
export interface AlignMetrics {
  /** Mean centred cosine between each event and its audio: 1 = same pitches, about 0 = unrelated. */
  chromaScore: number;
  /** chromaScore minus the best score of the same tab transposed by 1..11 semitones. */
  transpositionMargin: number;
  /** Share of events with a detected attack within 40 ms. */
  onsetHitRatio: number;
  detectedOnsets: number;
  audioDurationMs: number;
}

export interface AlignResult {
  status: 'aligned' | 'rejected';
  sourceHash: string;
  positionHash: string;
  timingProvenance: 'audio-dtw';
  /** 'score': ticks were supplied. 'inferred': note values and beat octave are estimates. */
  rhythmProvenance: 'score' | 'inferred';
  rejectionReasons: RejectionReason[];
  confidence: number;
  estimatedBpm: number | null;
  ppq: number;
  /** For TempoMap: audio ms = tickToMs(tick) + audioOffsetMs. */
  tempoChanges: TempoChange[];
  audioOffsetMs: number | null;
  /** Tick of each event in tempoChanges coordinates. */
  eventTicks: number[];
  events: AlignedEvent[];
  sectionConfidence: SectionConfidence[];
  metrics: AlignMetrics;
}

/** Canonical hash of the (string, fret[, pitch]) positions, in source order. */
export function hashPositions(events: readonly SourceEvent[]): string {
  const canonical = events.map((e) => e.map((n) => (n.pitch === undefined ? [n.string, n.fret] : [n.string, n.fret, n.pitch])));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function assertPositionsUnchanged(events: readonly SourceEvent[], expectedHash: string): void {
  if (hashPositions(events) !== expectedHash) throw new Error('Source positions changed during alignment');
}

export function buildEventPitches(events: readonly SourceEvent[], tuning: readonly number[] = STANDARD_TUNING, capo = 0): EventPitch[] {
  assertInteger(capo, 0, 12, 'capo');
  if (!tuning.length) throw new RangeError('tuning must not be empty');
  tuning.forEach((p) => assertInteger(p, 0, 127, 'tuning pitch'));
  return events.map((event) => {
    if (!event.length) throw new RangeError('events must contain at least one note');
    const pitches = new Set<number>();
    for (const n of event) {
      assertInteger(n.string, 1, tuning.length, 'string');
      assertInteger(n.fret, 0, 36, 'fret');
      const pitch = n.pitch ?? tuning[n.string - 1]! + capo + n.fret;
      assertInteger(pitch, 0, 127, 'sounding pitch');
      pitches.add(pitch);
    }
    const chroma = Array<number>(12).fill(0);
    for (const p of pitches) chroma[p % 12] = 1;
    const norm = Math.sqrt(chroma.reduce((a, b) => a + b, 0));
    return { pitches: [...pitches].sort((a, b) => a - b), chroma: chroma.map((v) => v / norm) };
  });
}

// --- Model constants. Fixed for all inputs; see GF6_ALIGN_REPORT.md for how they were checked. ---
const MIN_GAP_MS = 50;
const MAX_GAP_MS = 6000;
const SNAP_MS = 40;
const CHROMA_WEIGHT = 2;
const ONSET_WEIGHT = 1;
const SKIP_WEIGHT = 0.5;
const PEAK_THRESHOLD = 0.12;
/** Frames from an onset until the analysis window is mostly filled by the new note. */
const CHROMA_LAG = 2;
const MAX_PATH_CELLS = 60_000_000;
const TEMPO_TOLERANCE_MS = 10;
export const GATE = { chromaScore: 0.7, transpositionMargin: 0.15, onsetHitRatio: 0.6, sectionConfidence: 0.35, silenceRms: 0.001 } as const;

const mean = (v: readonly number[]): number => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
const median = (v: readonly number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1]! + s[s.length >> 1]!) / 2 : 0;
};
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const round = (v: number, digits: number): number => Number(v.toFixed(digits));

/** Subtracts the mean and normalizes, so that flat spectra and unrelated pitches score about 0, not 0.5. */
function centre(v: ArrayLike<number>, at = 0): Float64Array {
  const out = new Float64Array(12);
  let sum = 0;
  for (let p = 0; p < 12; p++) sum += v[at + p]!;
  let norm = 0;
  for (let p = 0; p < 12; p++) { out[p] = v[at + p]! - sum / 12; norm += out[p]! ** 2; }
  if (norm > 1e-12) for (let p = 0; p < 12; p++) out[p]! /= Math.sqrt(norm);
  else out.fill(0);
  return out;
}

/** What the extractor is expected to see: each pitch with its harmonics inside E2..E6. */
function harmonicTemplate(pitches: readonly number[]): Float64Array {
  const v = new Float64Array(12);
  for (const pitch of pitches) for (let h = 1; h <= 6; h++) {
    const partial = pitch + 12 * Math.log2(h);
    if (partial < 39.5 || partial > 88.5) continue;
    v[Math.round(partial) % 12]! += 0.75 ** (h - 1);
  }
  return centre(v);
}

function dot(chroma: Float32Array, row: number, template: Float64Array): number {
  let s = 0;
  for (let p = 0; p < 12; p++) s += chroma[row + p]! * template[p]!;
  return s;
}

interface Problem {
  audio: AudioFeatures;
  /** Centred chroma, zero in inactive frames. */
  centred: Float32Array;
  start: number;
  end: number;
  /** Candidate onset frames: every peak, plus a regular grid for attacks that are missing. */
  candidates: Int32Array;
}

/**
 * Banded monotonic Viterbi over (event, candidate frame). Every frame between two onsets is
 * scored against the event that sounds there, so scores of different paths are comparable.
 */
function findPath(problem: Problem, templates: readonly Float64Array[], expectedGaps: readonly number[], centres: ArrayLike<number>, bandFrames: number, tempoWeight: number): Int32Array | null {
  const { audio, centred, start, end, candidates } = problem;
  const n = templates.length;
  const { frameMs, onset } = audio;
  const chromaScale = (CHROMA_WEIGHT * frameMs) / median(expectedGaps);
  const skipScale = (SKIP_WEIGHT * frameMs) / median(expectedGaps);
  const minGap = Math.max(1, Math.ceil(MIN_GAP_MS / frameMs));
  const longestGap = Math.floor(MAX_GAP_MS / frameMs);
  const logs = Float64Array.from({ length: longestGap + 1 }, (_, g) => Math.log(Math.max(1, g) * frameMs));
  const lower = (frame: number): number => {
    let lo = 0;
    let hi = candidates.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (candidates[m]! < frame) lo = m + 1; else hi = m; }
    return lo;
  };

  const from = new Int32Array(n);
  const back: Uint16Array[] = [];
  let previous = new Float64Array(0);
  let cumulative = new Float64Array(0); // chroma score of event i-1 from its band start to frame
  let cumulativeStart = 0;
  for (let i = 0; i < n; i++) {
    const lo = lower(Math.floor(Math.max(start, centres[i]! - bandFrames)));
    const hi = lower(Math.floor(Math.min(end, centres[i]! + bandFrames)) + 1);
    if (hi <= lo) return null;
    from[i] = lo;
    const scores = new Float64Array(hi - lo).fill(-Infinity);
    const steps = new Uint16Array(hi - lo);
    if (i === 0) {
      for (let j = lo; j < hi; j++) scores[j - lo] = ONSET_WEIGHT * onset[candidates[j]!]! - skipScale * (candidates[j]! - start);
    } else {
      const prevLo = from[i - 1]!;
      const prevHi = prevLo + previous.length;
      const expected = Math.log(expectedGaps[i - 1]!);
      const maxGap = Math.min(longestGap, Math.ceil(Math.max(2500, 6 * expectedGaps[i - 1]!) / frameMs));
      let first = prevLo;
      for (let j = lo; j < hi; j++) {
        const frame = candidates[j]!;
        while (first < prevHi && frame - candidates[first]! > maxGap) first++;
        let best = -Infinity;
        let bestK = -1;
        for (let k = first; k < prevHi; k++) {
          const gap = frame - candidates[k]!;
          if (gap < minGap) break;
          const deviation = logs[gap]! - expected;
          const s = previous[k - prevLo]! - cumulative[candidates[k]! - cumulativeStart]! - tempoWeight * deviation * deviation;
          if (s > best) { best = s; bestK = k; }
        }
        if (bestK < 0 || best === -Infinity) continue;
        scores[j - lo] = best + cumulative[frame - cumulativeStart]! + ONSET_WEIGHT * onset[frame]!;
        steps[j - lo] = j - bestK;
      }
    }
    back.push(steps);
    // Cumulative chroma score of event i, covering its own band and the next event's.
    cumulativeStart = candidates[lo]!;
    const nextCentre = i + 1 < n ? centres[i + 1]! : end;
    const last = Math.min(end, Math.max(candidates[hi - 1]!, Math.floor(nextCentre + bandFrames)));
    cumulative = new Float64Array(last - cumulativeStart + 2);
    const template = templates[i]!;
    for (let f = cumulativeStart; f <= last; f++) {
      const row = Math.min(audio.frames - 1, f + CHROMA_LAG) * 12;
      cumulative[f - cumulativeStart + 1] = cumulative[f - cumulativeStart]! + chromaScale * dot(centred, row, template);
    }
    previous = scores;
  }

  // The last event rings for a few expected gaps; active audio beyond that is unexplained.
  const ring = Math.ceil((expectedGaps.at(-1)! * 3) / frameMs);
  let best = -Infinity;
  let j = -1;
  for (let k = 0; k < previous.length; k++) {
    const frame = candidates[from[n - 1]! + k]!;
    const stop = Math.min(end, frame + ring);
    const s = previous[k]! + cumulative[stop - cumulativeStart]! - cumulative[frame - cumulativeStart]! - skipScale * (end - stop);
    if (s > best) { best = s; j = from[n - 1]! + k; }
  }
  if (j < 0) return null;
  const path = new Int32Array(n);
  for (let i = n - 1; i >= 0; i--) {
    path[i] = candidates[j]!;
    j -= back[i]![j - from[i]!]!;
  }
  return path;
}

/** Match of one event with the audio it was given (at most 600 ms, so long decays do not dominate). */
function eventScore(problem: Problem, path: Int32Array, i: number, template: Float64Array): number {
  const { audio, centred, end } = problem;
  const from = path[i]! + CHROMA_LAG;
  const limit = i + 1 < path.length ? path[i + 1]! : end;
  const to = Math.min(audio.frames, Math.max(from + 1, Math.min(limit, from + Math.ceil(600 / audio.frameMs))));
  const sum = new Float64Array(12);
  for (let f = from; f < to; f++) for (let p = 0; p < 12; p++) sum[p]! += centred[f * 12 + p]!;
  const v = centre(sum);
  let s = 0;
  for (let p = 0; p < 12; p++) s += v[p]! * template[p]!;
  return s;
}

/** Local tempo as ms per beat around each gap, from a window of neighbouring gaps. */
function localPeriods(path: ArrayLike<number>, beats: readonly number[], unit: number, radius: number): number[] {
  return beats.map((_, i) => {
    const lo = Math.max(0, i - radius);
    const hi = Math.min(beats.length, i + radius + 1);
    const ratios: number[] = [];
    for (let k = lo; k < hi; k++) ratios.push(((path[k + 1]! - path[k]!) * unit) / beats[k]!);
    return median(ratios);
  });
}

const NOTE_VALUES = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];

/** Rhythm estimate for untimed tabs: gaps as simple multiples of a slowly drifting pulse. */
function inferTicks(onsets: readonly number[], ppq: number): number[] {
  const gaps = onsets.slice(1).map((v, i) => v - onsets[i]!);
  let pulse = median(gaps);
  // Beat octave is a convention, not a measurement: put the pulse's beat in 70..140 BPM.
  let pulsesPerBeat = 1;
  while (60_000 / (pulse * pulsesPerBeat) >= 140 && pulsesPerBeat < 8) pulsesPerBeat *= 2;
  while (60_000 / (pulse * pulsesPerBeat) < 70 && pulsesPerBeat > 1 / 8) pulsesPerBeat /= 2;
  const ticks = [0];
  for (const gap of gaps) {
    let value = 1;
    for (const v of NOTE_VALUES) if (Math.abs(Math.log(gap / pulse / v)) < Math.abs(Math.log(gap / pulse / value))) value = v;
    ticks.push(ticks.at(-1)! + Math.max(1, Math.round((value * ppq) / pulsesPerBeat)));
    pulse += 0.2 * (gap / value - pulse);
  }
  return ticks;
}

export function alignTabToAudio(input: AlignInput, wav: WavInput): AlignResult {
  // Validate before spending time on audio.
  const pitches = buildEventPitches(input.events, input.tuning, input.capo);
  const positionHash = hashPositions(input.events);
  const ppq = input.ppq ?? 960;
  assertInteger(ppq, 1, 1_000_000, 'ppq');
  if (input.ticks) {
    if (input.ticks.length !== input.events.length) throw new RangeError('ticks must have one entry per event');
    input.ticks.forEach((t, i) => assertInteger(t, i ? input.ticks![i - 1]! + 1 : 0, Number.MAX_SAFE_INTEGER, 'event tick'));
  }
  assertInteger(input.sectionSize ?? 16, 2, 1_000_000, 'sectionSize');
  const result = alignFeatures(input, pitches, positionHash, ppq, extractFeatures(wav));
  assertPositionsUnchanged(input.events, positionHash);
  return result;
}

function alignFeatures(input: AlignInput, pitches: readonly EventPitch[], positionHash: string, ppq: number, audio: AudioFeatures): AlignResult {
  const n = pitches.length;
  const { frames, frameMs, onset, rms } = audio;
  const metrics: AlignMetrics = { chromaScore: 0, transpositionMargin: 0, onsetHitRatio: 0, detectedOnsets: 0, audioDurationMs: round(audio.durationMs, 3) };
  const base = {
    sourceHash: input.sourceHash ?? positionHash,
    positionHash,
    timingProvenance: 'audio-dtw' as const,
    rhythmProvenance: input.ticks ? ('score' as const) : ('inferred' as const),
    ppq,
    metrics,
  };
  // A rejection never carries timings.
  const reject = (reasons: RejectionReason[], confidence = 0, sectionConfidence: SectionConfidence[] = []): AlignResult => ({
    status: 'rejected', ...base, rejectionReasons: reasons, confidence: round(confidence, 3), estimatedBpm: null,
    tempoChanges: [], audioOffsetMs: null, eventTicks: [], events: [], sectionConfidence,
  });

  let loudest = 0;
  for (const v of rms) loudest = Math.max(loudest, v);
  if (loudest < GATE.silenceRms) return reject(['silence']);
  if (n < 4) return reject(['too-few-events']);

  const floor = Math.max(GATE.silenceRms / 4, loudest * 0.02);
  let start = 0;
  while (rms[start]! < floor) start++;
  let end = frames - 1;
  while (rms[end]! < floor) end--;
  const peaks: number[] = [];
  for (let f = start; f <= end; f++) if (onset[f]! >= PEAK_THRESHOLD && isLocalPeak(onset, f, 3)) peaks.push(f);
  metrics.detectedOnsets = peaks.length;

  // Structure: could this many events be in this audio at all?
  const spanMs = (end - start) * frameMs;
  const structural: RejectionReason[] = [];
  if (spanMs / n < 70) structural.push('audio-too-short');
  if (spanMs / n > 4000) structural.push('audio-too-long');
  if (peaks.length < n * 0.5 || peaks.length > n * 2.5) structural.push('onset-count-mismatch');
  if (structural.length) return reject(structural);

  const centred = new Float32Array(frames * 12);
  for (let f = 0; f < frames; f++) if (rms[f]! >= floor) centred.set(centre(audio.chroma, f * 12), f * 12);
  const grid = Math.max(1, Math.round(46 / frameMs));
  const isCandidate = new Uint8Array(frames);
  for (let f = start; f <= end; f += grid) isCandidate[f] = 1;
  for (const f of peaks) isCandidate[f] = 1;
  const candidates: number[] = [];
  for (let f = start; f <= end; f++) if (isCandidate[f]) candidates.push(f);
  const problem: Problem = { audio, centred, start, end, candidates: Int32Array.from(candidates) };

  const beats = input.ticks
    ? input.ticks.slice(1).map((t, i) => (t - input.ticks![i]!) / ppq)
    : Array<number>(n - 1).fill(1);
  const totalBeats = beats.reduce((a, b) => a + b, 0) + median(beats);
  const period = spanMs / totalBeats;
  const centres = [start];
  for (const b of beats) centres.push(centres.at(-1)! + (b * period) / frameMs);
  // Known rhythm needs only room for tempo drift; unknown rhythm needs much more.
  const wanted = Math.max(4000, spanMs * (input.ticks ? 0.15 : 0.25)) / frameMs;
  const density = candidates.length / (end - start + 1);
  const band = Math.ceil(Math.min(wanted, MAX_PATH_CELLS / (2 * n * density)));

  const templates = pitches.map((p) => harmonicTemplate(p.pitches));
  const firstGaps = beats.map((b) => b * period);
  const firstPath = findPath(problem, templates, firstGaps, centres, band, input.ticks ? 1 : 0.3);
  if (!firstPath) return reject(['audio-too-short']);
  // Later passes search near the first path, which keeps their cost linear in song length.
  // The second pass follows the local tempo found by the first.
  const periods = localPeriods(firstPath, beats, frameMs, 6);
  const path = findPath(problem, templates, beats.map((b, i) => b * periods[i]!), firstPath, 4000 / frameMs, input.ticks ? 4 : 0.6) ?? firstPath;

  // Snap to the nearest attack within 40 ms, keeping order.
  const snap = SNAP_MS / frameMs;
  const minGap = Math.ceil(MIN_GAP_MS / frameMs);
  const hits: boolean[] = [];
  const onsets: number[] = [];
  let p = 0;
  for (let i = 0; i < n; i++) {
    while (p + 1 < peaks.length && Math.abs(peaks[p + 1]! - path[i]!) <= Math.abs(peaks[p]! - path[i]!)) p++;
    const peak = peaks[p]!;
    const allowed = Math.abs(peak - path[i]!) <= snap
      && (i === 0 || peak - path[i - 1]! >= minGap)
      && (i === n - 1 || path[i + 1]! - peak >= minGap);
    if (allowed) path[i] = peak;
    hits.push(allowed);
    // Sub-frame position from the shape of the peak.
    const f = path[i]!;
    const [a, b, c] = [onset[f - 1] ?? 0, onset[f]!, onset[f + 1] ?? 0];
    const curve = a - 2 * b + c;
    onsets.push(audio.onsetMs(f + (allowed && curve < 0 ? (0.5 * (a - c)) / curve : 0)));
  }

  const scores = templates.map((t, i) => eventScore(problem, path, i, t));
  metrics.chromaScore = round(mean(scores), 4);
  metrics.onsetHitRatio = round(mean(hits.map(Number)), 4);
  let rival = -1;
  for (let shift = 1; shift < 12; shift++) {
    const moved = templates.map((t) => Float64Array.from(t, (_, k) => t[(k - shift + 12) % 12]!));
    const other = findPath(problem, moved, firstGaps, firstPath, 2000 / frameMs, input.ticks ? 1 : 0.3);
    if (other) rival = Math.max(rival, mean(moved.map((t, i) => eventScore(problem, other, i, t))));
  }
  metrics.transpositionMargin = round(mean(scores) - rival, 4);

  const confidences = scores.map((s, i) => clamp01((s - 0.1) / 0.7) * (hits[i] ? 0.75 + 0.25 * onset[path[i]!]! : 0.4));
  const confidence = mean(confidences);
  const size = input.sectionSize ?? 16;
  const sections: SectionConfidence[] = [];
  for (let at = 0; at < n; at += size) {
    // A short remainder joins the last section.
    const stop = n - (at + size) < size / 2 ? n : at + size;
    const c = mean(confidences.slice(at, stop));
    sections.push({ startEvent: at, endEvent: stop, confidence: round(c, 3), reliable: c >= GATE.sectionConfidence });
    if (stop === n) break;
  }

  const reasons: RejectionReason[] = [];
  if (metrics.chromaScore < GATE.chromaScore || metrics.transpositionMargin < GATE.transpositionMargin) reasons.push('pitch-mismatch');
  if (metrics.onsetHitRatio < GATE.onsetHitRatio) reasons.push('onset-mismatch');
  if (sections.filter((s) => !s.reliable).length * 2 > sections.length) reasons.push('unreliable-sections');
  if (reasons.length) return reject(reasons, confidence, sections);

  const eventTicks = input.ticks ? [...input.ticks] : inferTicks(onsets, ppq);
  const fit = tempoChangesFromAnchors(onsets.map((ms, i) => ({ tick: eventTicks[i]!, ms })), ppq, TEMPO_TOLERANCE_MS);
  const finalEnd = Math.min(audio.durationMs, audio.onsetMs(end));
  const beatCount = (eventTicks.at(-1)! - eventTicks[0]!) / ppq;
  return {
    status: 'aligned',
    ...base,
    rejectionReasons: [],
    confidence: round(confidence, 3),
    estimatedBpm: round((60_000 * beatCount) / (onsets.at(-1)! - onsets[0]!), 2),
    tempoChanges: fit.tempoChanges,
    audioOffsetMs: round(fit.offsetMs, 6),
    eventTicks,
    events: onsets.map((ms, i) => ({
      eventIndex: i,
      onsetMs: round(ms, 3),
      durationMs: round(Math.max(MIN_GAP_MS, (onsets[i + 1] ?? finalEnd) - ms), 3),
      confidence: round(confidences[i]!, 3),
    })),
    sectionConfidence: sections,
    metrics,
  };
}
