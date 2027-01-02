import type { Timeline } from './timeline.ts';

export interface AlignedScoreDoc {
  format: 'fretwise-score-v1';
  sourceHash: string;
  timingProvenance: 'alphatab' | 'audio-dtw' | 'practice-est';
  confidence: number;
  audioOffsetMs: number;
  unreliableSections: number[];
  score: {
    title: string;
    bpm: number;
    timeline: Timeline;
  };
}

export function parseAlignedScoreJson(raw: string): AlignedScoreDoc {
  const doc = JSON.parse(raw) as Partial<AlignedScoreDoc>;
  if (doc.format !== 'fretwise-score-v1' || !doc.score?.timeline?.steps?.length) {
    throw new Error('Not a Fretwise aligned score JSON (fretwise-score-v1).');
  }
  return doc as AlignedScoreDoc;
}

export function provenanceLabel(doc: AlignedScoreDoc): string {
  if (doc.timingProvenance === 'audio-dtw') {
    const pct = Math.round(doc.confidence * 100);
    return doc.unreliableSections.length
      ? `Audio-aligned (${pct}% · ${doc.unreliableSections.length} uncertain section${doc.unreliableSections.length === 1 ? '' : 's'})`
      : `Audio-aligned (${pct}% confidence)`;
  }
  if (doc.timingProvenance === 'practice-est') return 'Practice timing only (estimated)';
  return 'Timed score (alphaTab)';
}
