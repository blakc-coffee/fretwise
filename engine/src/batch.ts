import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import * as alphaTab from '../../app/node_modules/@coderline/alphatab/dist/alphaTab.mjs';
import { buildTimeline, fretTracks, type Timeline } from '../../app/src/music/timeline.ts';
import { alignTabToAudio, type SourceNote } from './align.ts';
import { alignScoreToWav } from './align-score.ts';
import { decideScoreTier, decideTextTier, rejectedTier, type AlignmentOutcome, type TimingTier } from './batch-tier.ts';
import { normalizeGuitarTab } from './guitarTab.ts';
import { TempoMap, bpmToUsPerQuarter, type TempoChange } from './tempo-map.ts';

export const PIPELINE_VERSION = 'gf7-batch-2';
const SCORE_EXT = new Set(['.alphatex', '.gp', '.gp3', '.gp4', '.gp5', '.gpx', '.xml', '.musicxml']);
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;

export type BatchStatus = 'accepted' | 'practice-only' | 'rejected' | 'failed' | 'oversize';

export interface BatchOptions {
  sourceDir: string;
  outputDir: string;
  minConfidence?: number;
  limit?: number;
  practiceBpm?: number;
  /** Optional hook for tests to interrupt mid-run after N processed items. */
  shouldStop?: (processed: number) => boolean;
}

export interface BatchProgress {
  pipelineVersion: string;
  total: number;
  processed: number;
  skippedUnchanged: number;
  dedupedArtifacts: number;
  counts: Record<string, number>;
  completed: boolean;
  updatedAt: string;
}

export interface AlignedScoreJson {
  format: 'fretwise-score-v1';
  pipelineVersion: string;
  sourceHash: string;
  timingProvenance: 'alphatab' | 'audio-dtw' | 'practice-est';
  /** audio-aligned | score-timed | practice-est. Never 'rejected': rejected inputs write no timeline. */
  timingTier: Exclude<TimingTier, 'rejected'>;
  confidence: number;
  audioOffsetMs: number;
  unreliableSections: number[];
  score: {
    title: string;
    bpm: number;
    timeline: Timeline;
    tempos: TempoChange[];
  };
  startTick: number;
}

function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function loadScore(bytes: Uint8Array, ext: string, settings: alphaTab.Settings) {
  if (ext === '.alphatex') {
    const importer = new alphaTab.importer.AlphaTexImporter();
    importer.initFromString(Buffer.from(bytes).toString('utf8'), settings);
    return importer.readScore();
  }
  return alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
}

function extractTempos(score: alphaTab.model.Score, settings: alphaTab.Settings) {
  const midi = new alphaTab.midi.MidiFile();
  const gen = new alphaTab.midi.MidiFileGenerator(score, settings, new alphaTab.midi.AlphaSynthMidiFileHandler(midi));
  gen.generate();
  const changes = new Map([[0, bpmToUsPerQuarter(score.tempo || 120)]]);
  for (const bar of gen.tickLookup.masterBars) {
    for (const point of bar.tempoChanges) changes.set(point.tick, bpmToUsPerQuarter(point.tempo));
  }
  const tempos = [...changes].map(([tick, usPerQuarter]) => ({ tick, usPerQuarter })).sort((a, b) => a.tick - b.tick);
  return { tempos, masterBars: gen.tickLookup.masterBars };
}

function textTabToTimeline(text: string): { timeline: Timeline; events: SourceNote[][]; hasRhythm: boolean } | null {
  const parsed = normalizeGuitarTab(text);
  const steps: Timeline['steps'] = [];
  const events: SourceNote[][] = [];
  let tick = 0;
  const stepTicks = 480; // practice eighth note
  for (const sys of parsed.systems) {
    const byCol = new Map<number, { row: number; fret: number; finger: string; estimated: boolean }[]>();
    for (const ev of sys.events) {
      if (ev.type !== 'fret' || ev.role !== 'fret') continue;
      let list = byCol.get(ev.column);
      if (!list) byCol.set(ev.column, (list = []));
      list.push({ row: ev.string - 1, fret: ev.fret, finger: '', estimated: true });
    }
    for (const col of [...byCol.keys()].sort((a, b) => a - b)) {
      const notes = byCol.get(col)!;
      steps.push({ tick, end: tick + stepTicks, bar: Math.floor(tick / 1920), chord: null, strum: null, text: '', notes });
      events.push(notes.map((n) => ({ string: n.row + 1, fret: n.fret })));
      tick += stepTicks;
    }
  }
  if (!steps.length) return null;
  const bars: Timeline['bars'] = [];
  for (let t = 0; t < tick; t += 1920) bars.push({ tick: t, end: Math.min(tick, t + 1920) });
  return {
    timeline: { steps, segments: [], bars, end: tick, tuning: [64, 59, 55, 50, 45, 40], capo: 0, maxFret: Math.max(...steps.flatMap((s) => s.notes.map((n) => n.fret))) },
    events,
    hasRhythm: !parsed.diagnostics.some((d) => d.code === 'DURATION_UNKNOWN'),
  };
}

export async function runBatch(opts: BatchOptions): Promise<BatchProgress> {
  const root = resolve(opts.sourceDir);
  const output = resolve(opts.outputDir);
  const minConfidence = opts.minConfidence ?? 0.7;
  const practiceBpm = opts.practiceBpm ?? 80;
  await mkdir(output, { recursive: true });
  await mkdir(join(output, 'timelines'), { recursive: true });

  const db = new DatabaseSync(join(output, 'batch.sqlite'));
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA cache_size=-16000;
    CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS files (
      name TEXT PRIMARY KEY,
      size INTEGER NOT NULL,
      mtime REAL NOT NULL,
      source_hash TEXT,
      artifact_key TEXT,
      status TEXT NOT NULL,
      confidence REAL NOT NULL,
      provenance TEXT NOT NULL,
      meta TEXT NOT NULL,
      seen INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS artifacts (
      artifact_key TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      confidence REAL NOT NULL,
      provenance TEXT NOT NULL,
      out_file TEXT,
      meta TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS files_seen ON files(seen);
  `);

  const cfgGet = db.prepare('SELECT value FROM config WHERE key = ?');
  const cfgSet = db.prepare('INSERT OR REPLACE INTO config VALUES (?, ?)');
  const priorRoot = cfgGet.get('root')?.value as string | undefined;
  if (priorRoot && priorRoot !== root) throw new Error('Checkpoint belongs to a different source directory');
  cfgSet.run('root', root);
  cfgSet.run('pipelineVersion', PIPELINE_VERSION);

  const getFile = db.prepare('SELECT size, mtime, status, artifact_key FROM files WHERE name = ?');
  const touchFile = db.prepare('UPDATE files SET seen = ? WHERE name = ?');
  const putFile = db.prepare('INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const getArtifact = db.prepare('SELECT status, confidence, provenance, out_file, meta FROM artifacts WHERE artifact_key = ?');
  const putArtifact = db.prepare('INSERT OR REPLACE INTO artifacts VALUES (?, ?, ?, ?, ?, ?)');

  let stopping = false;
  const onSig = () => { stopping = true; };
  process.on('SIGINT', onSig);
  process.on('SIGTERM', onSig);

  const allEntries = (await readdir(root, { withFileTypes: true }))
    .filter((e) => e.isFile() && (SCORE_EXT.has(extname(e.name).toLowerCase()) || extname(e.name).toLowerCase() === '.txt'))
    .sort((a, b) => a.name.localeCompare(b.name));
  const entries = opts.limit ? allEntries.slice(0, opts.limit) : allEntries;

  const generation = Date.now();
  let processed = 0;
  let skippedUnchanged = 0;
  let dedupedArtifacts = 0;

  const saveProgress = async (completed: boolean): Promise<BatchProgress> => {
    const counts: Record<string, number> = {};
    for (const row of db.prepare('SELECT status, count(*) AS n FROM files WHERE seen = ? GROUP BY status').all(generation) as { status: string; n: number }[]) {
      counts[row.status] = row.n;
    }
    const progress: BatchProgress = {
      pipelineVersion: PIPELINE_VERSION,
      total: entries.length,
      processed,
      skippedUnchanged,
      dedupedArtifacts,
      counts,
      completed,
      updatedAt: new Date().toISOString(),
    };
    await writeFile(join(output, 'progress.tmp'), JSON.stringify(progress, null, 2));
    await rename(join(output, 'progress.tmp'), join(output, 'progress.json'));
    if (processed > 0 && processed % 10000 === 0) {
      await writeFile(join(output, `milestone-${processed}.json`), JSON.stringify(progress, null, 2));
    }
    return progress;
  };

  let lastProgress: BatchProgress | null = null;
  try {
    for (let offset = 0; offset < entries.length && !stopping; offset += 100) {
      const slice = entries.slice(offset, offset + 100);
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const entry of slice) {
          if (stopping || opts.shouldStop?.(processed)) { stopping = true; break; }
          const full = join(root, entry.name);
          const ext = extname(entry.name).toLowerCase();
          let size = 0;
          let mtime = 0;
          try {
            const meta = await stat(full);
            size = meta.size;
            mtime = meta.mtimeMs;
            const known = getFile.get(entry.name) as { size: number; mtime: number; status: string; artifact_key: string | null } | undefined;
            if (known && known.size === size && known.mtime === mtime && known.status !== 'failed') {
              touchFile.run(generation, entry.name);
              skippedUnchanged++;
              processed++;
              continue;
            }
            if (size > MAX_SOURCE_BYTES) {
              putFile.run(entry.name, size, mtime, null, null, 'oversize', 0, 'none', '{}', generation);
              processed++;
              continue;
            }

            const bytes = await readFile(full);
            const sourceHash = sha256(bytes);
            const wavPath = full.slice(0, -ext.length) + '.wav';
            let wavMeta = 'no-wav';
            let wavStat: { size: number; mtimeMs: number } | null = null;
            try {
              const s = await stat(wavPath);
              wavStat = { size: s.size, mtimeMs: s.mtimeMs };
              wavMeta = `${s.size}:${s.mtimeMs}`;
            } catch {}

            const artifactKey = sha256(`${PIPELINE_VERSION}|${sourceHash}|${wavMeta}`);
            const cached = getArtifact.get(artifactKey) as { status: string; confidence: number; provenance: string; out_file: string | null; meta: string } | undefined;
            if (cached) {
              putFile.run(entry.name, size, mtime, sourceHash, artifactKey, cached.status, cached.confidence, cached.provenance, cached.meta, generation);
              dedupedArtifacts++;
              processed++;
              continue;
            }

            let status: BatchStatus = 'failed';
            let confidence = 0;
            let provenance: 'alphatab' | 'audio-dtw' | 'practice-est' | 'none' = 'none';
            let tier: TimingTier = 'rejected';
            let outFile: string | null = null;
            let detail: Record<string, unknown> = {};

            if (SCORE_EXT.has(ext)) {
              const settings = new alphaTab.Settings();
              const score = loadScore(bytes, ext, settings);
              const tracks = fretTracks(score);
              if (!tracks.length) {
                ({ status, tier, provenance, confidence, detail } = rejectedTier({ reason: 'no-fretted-track' }));
              } else {
                const track = tracks[0]!;
                const timeline = buildTimeline(score, track, settings);
                if (!timeline.steps.length || !timeline.end) {
                  ({ status, tier, provenance, confidence, detail } = rejectedTier({ reason: 'no-playable-events' }));
                } else {
                  let { tempos, masterBars } = extractTempos(score, settings);
                  let audioOffsetMs = 0;
                  let unreliableSections: number[] = [];
                  // The audio is optional evidence: a failed alignment keeps the score's own valid timing (score-timed).
                  let alignment: AlignmentOutcome | undefined;
                  let aligned: ReturnType<typeof alignScoreToWav> | undefined;
                  if (wavStat) {
                    try {
                      aligned = alignScoreToWav({ score, track, timeline, masterBars, source: bytes, wav: wavPath });
                      alignment = aligned;
                    } catch (err) {
                      alignment = { error: (err as Error).message };
                    }
                  }
                  const decision = decideScoreTier({ hasWav: !!wavStat, alignment, minConfidence });
                  status = decision.status;
                  provenance = decision.provenance;
                  confidence = decision.confidence;
                  tier = decision.tier;
                  detail = decision.detail;
                  if (decision.useAudioTiming && aligned) {
                    tempos = aligned.tempoChanges;
                    audioOffsetMs = aligned.audioOffsetMs ?? 0;
                    unreliableSections = aligned.sectionConfidence.flatMap((s, i) => (s.reliable ? [] : [i]));
                  }

                  if (status === 'accepted') {
                    const doc: AlignedScoreJson = {
                      format: 'fretwise-score-v1',
                      pipelineVersion: PIPELINE_VERSION,
                      sourceHash,
                      timingProvenance: provenance,
                      timingTier: tier as Exclude<TimingTier, 'rejected'>,
                      confidence,
                      audioOffsetMs,
                      unreliableSections,
                      score: { title: score.title || basename(entry.name, ext), bpm: score.tempo || 120, timeline, tempos },
                      startTick: 0,
                    };
                    outFile = `timelines/${artifactKey}.json`;
                    await writeFile(join(output, outFile), JSON.stringify(doc));
                  }
                }
              }
            } else {
              const txt = textTabToTimeline(bytes.toString('utf8'));
              if (!txt) {
                ({ status, tier, provenance, confidence, detail } = rejectedTier({ reason: 'no-tab-events' }));
              } else {
                let alignment: AlignmentOutcome | undefined;
                let aligned: ReturnType<typeof alignTabToAudio> | undefined;
                if (wavStat) {
                  try {
                    aligned = alignTabToAudio({
                      events: txt.events,
                      ppq: 960,
                      tuning: txt.timeline.tuning,
                      capo: txt.timeline.capo,
                      sourceHash,
                    }, wavPath);
                    alignment = aligned;
                  } catch (err) {
                    alignment = { error: (err as Error).message };
                  }
                }
                const decision = decideTextTier({ hasWav: !!wavStat, alignment, minConfidence });
                status = decision.status;
                tier = decision.tier;
                provenance = decision.provenance;
                confidence = decision.confidence;
                detail = decision.detail;
                let doc: AlignedScoreJson;
                if (decision.useAudioTiming && aligned) {
                  const map = new TempoMap(960, aligned.tempoChanges);
                  const offset = aligned.audioOffsetMs ?? 0;
                  // Map each step onto aligned ticks cleanly.
                  aligned.events.forEach((ev, idx) => {
                    const step = txt.timeline.steps[idx];
                    if (step) {
                      step.tick = map.msToTick(Math.max(0, ev.onsetMs - offset));
                      step.end = map.msToTick(Math.max(0, ev.onsetMs + ev.durationMs - offset));
                    }
                  });
                  txt.timeline.end = txt.timeline.steps.at(-1)?.end ?? txt.timeline.end;
                  doc = {
                    format: 'fretwise-score-v1',
                    pipelineVersion: PIPELINE_VERSION,
                    sourceHash,
                    timingProvenance: 'audio-dtw',
                    timingTier: 'audio-aligned',
                    confidence,
                    audioOffsetMs: offset,
                    unreliableSections: aligned.sectionConfidence.flatMap((s, i) => (s.reliable ? [] : [i])),
                    score: { title: basename(entry.name, ext), bpm: Math.round(aligned.estimatedBpm ?? 0) || practiceBpm, timeline: txt.timeline, tempos: aligned.tempoChanges },
                    startTick: 0,
                  };
                } else {
                  // No rhythm in the source and no usable audio: a practice tempo, labelled as such.
                  const tempos = [{ tick: 0, usPerQuarter: bpmToUsPerQuarter(practiceBpm) }];
                  doc = {
                    format: 'fretwise-score-v1',
                    pipelineVersion: PIPELINE_VERSION,
                    sourceHash,
                    timingProvenance: 'practice-est',
                    timingTier: 'practice-est',
                    confidence: 0,
                    audioOffsetMs: 0,
                    unreliableSections: [],
                    score: { title: basename(entry.name, ext), bpm: practiceBpm, timeline: txt.timeline, tempos },
                    startTick: 0,
                  };
                }
                outFile = `timelines/${artifactKey}.json`;
                await writeFile(join(output, outFile), JSON.stringify(doc));
              }
            }

            const metaStr = JSON.stringify({ ...detail, timingTier: tier });
            putArtifact.run(artifactKey, status, confidence, provenance, outFile, metaStr);
            putFile.run(entry.name, size, mtime, sourceHash, artifactKey, status, confidence, provenance, metaStr, generation);
          } catch (err) {
            putFile.run(entry.name, size, mtime, null, null, 'failed', 0, 'none', JSON.stringify({ error: (err as Error).message }), generation);
          }
          processed++;
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      if (processed % 1000 === 0 || processed === entries.length || stopping) {
        lastProgress = await saveProgress(!stopping && processed === entries.length);
      }
    }
    if (!stopping && processed === entries.length) {
      db.prepare('DELETE FROM files WHERE seen <> ?').run(generation);
      if (!lastProgress) lastProgress = await saveProgress(true);
    } else if (!lastProgress) {
      lastProgress = await saveProgress(false);
    }
  } finally {
    process.off('SIGINT', onSig);
    process.off('SIGTERM', onSig);
    db.close();
  }
  return lastProgress;
}
