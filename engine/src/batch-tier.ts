/**
 * Timing provenance tiers for batch output. Pure (no I/O, no alphaTab) so it can be unit-tested.
 *
 *  audio-aligned : timings measured from a user-supplied WAV that passed the alignment gates
 *  score-timed   : timings come from the score itself (GP / MusicXML / alphaTex tempo + note values)
 *  practice-est  : rhythm-less text tab on an assumed practice tempo
 *  rejected      : nothing usable (no fretted track, no events, unparsable)
 *
 * An audio file is OPTIONAL evidence. Failing to align it must never throw away a valid timed score.
 */
export type TimingTier = 'audio-aligned' | 'score-timed' | 'practice-est' | 'rejected';
export type TierStatus = 'accepted' | 'practice-only' | 'rejected';
export type TierProvenance = 'alphatab' | 'audio-dtw' | 'practice-est' | 'none';

/** The part of an AlignResult (or a thrown error) the decision needs. */
export interface AlignmentOutcome {
  status?: 'aligned' | 'rejected';
  confidence?: number;
  rejectionReasons?: readonly string[];
  /** Set when alignment threw instead of returning. */
  error?: string;
}

export interface TierDecision {
  status: TierStatus;
  tier: TimingTier;
  provenance: TierProvenance;
  confidence: number;
  /** True when the audio-derived tempo map and offset replace the score's own. */
  useAudioTiming: boolean;
  detail: Record<string, unknown>;
}

function audioPassed(a: AlignmentOutcome | undefined, minConfidence: number): a is AlignmentOutcome {
  return !!a && !a.error && a.status === 'aligned' && (a.confidence ?? 0) >= minConfidence;
}

function failedDetail(a: AlignmentOutcome | undefined, minConfidence: number): Record<string, unknown> {
  return {
    audioAlignment: 'failed',
    audioUsed: false,
    reasons: a?.rejectionReasons ?? [],
    audioConfidence: a?.confidence ?? 0,
    minConfidence,
    ...(a?.error && { error: a.error }),
  };
}

/** Score files (GP / MusicXML / alphaTex) that produced a playable timeline. */
export function decideScoreTier(opts: { hasWav: boolean; alignment?: AlignmentOutcome; minConfidence: number }): TierDecision {
  const { hasWav, alignment, minConfidence } = opts;
  if (hasWav && audioPassed(alignment, minConfidence)) {
    return { status: 'accepted', tier: 'audio-aligned', provenance: 'audio-dtw', confidence: alignment.confidence!, useAudioTiming: true, detail: {} };
  }
  return {
    status: 'accepted',
    tier: 'score-timed',
    provenance: 'alphatab',
    confidence: 1,
    useAudioTiming: false,
    detail: hasWav ? failedDetail(alignment, minConfidence) : {},
  };
}

/** Rhythm-less text tabs. Only audio can give them real timing; otherwise they are practice estimates. */
export function decideTextTier(opts: { hasWav: boolean; alignment?: AlignmentOutcome; minConfidence: number }): TierDecision {
  const { hasWav, alignment, minConfidence } = opts;
  if (hasWav && audioPassed(alignment, minConfidence)) {
    return { status: 'accepted', tier: 'audio-aligned', provenance: 'audio-dtw', confidence: alignment.confidence!, useAudioTiming: true, detail: {} };
  }
  return {
    status: 'practice-only',
    tier: 'practice-est',
    provenance: 'practice-est',
    confidence: 0,
    useAudioTiming: false,
    detail: hasWav ? failedDetail(alignment, minConfidence) : {},
  };
}

/** Tier for inputs that produced no usable timeline at all. */
export function rejectedTier(detail: Record<string, unknown>): TierDecision {
  return { status: 'rejected', tier: 'rejected', provenance: 'none', confidence: 0, useAudioTiming: false, detail };
}
