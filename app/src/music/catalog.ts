/**
 * Scalable client-side song catalog index designed for up to 100,000 songs.
 * - Metadata index stores compact entries only (no tab bodies).
 * - Song payloads live in small shard files loaded lazily on demand with an LRU cap.
 */
export type CatalogTier = 'audio-aligned' | 'score-timed' | 'practice-est';

export interface CatalogEntry {
  id: string;
  title: string;
  artist: string;
  bpm: number;
  events: number;
  tier: CatalogTier;
  /** Shard identifier holding this song's full alphaTex/JSON payload. */
  shard: string;
  /** Optional short learner description (e.g. tuning or rhythm provenance). */
  note?: string;
}

export interface CatalogPayload {
  id: string;
  tex: string;
  untimed: boolean;
}

export interface CatalogIndex {
  version: 1;
  total: number;
  shardCount: number;
  entries: CatalogEntry[];
}

export const CATALOG_MAX_RESULTS = 50;
const LRU_LIMIT = 16;

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Lower-bound binary search on a pre-sorted array of normalized keys. */
export function lowerBound(keys: readonly string[], prefix: string): number {
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = lo + ((hi - lo) >> 1);
    if (keys[mid]! < prefix) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface PreparedCatalog {
  entries: readonly CatalogEntry[];
  normTitles: readonly string[];
  normArtists: readonly string[];
  sortedTitleIdx: readonly number[];
  sortedTitleKeys: readonly string[];
}

/** Pre-compute normalized strings and sorted title keys once when the index loads. */
export function prepareCatalog(entries: readonly CatalogEntry[]): PreparedCatalog {
  const normTitles = entries.map((e) => normalize(e.title));
  const normArtists = entries.map((e) => normalize(e.artist));
  const idx = entries.map((_, i) => i).sort((a, b) => (normTitles[a]! < normTitles[b]! ? -1 : normTitles[a]! > normTitles[b]! ? 1 : 0));
  return {
    entries,
    normTitles,
    normArtists,
    sortedTitleIdx: idx,
    sortedTitleKeys: idx.map((i) => normTitles[i]!),
  };
}

/** Fast prefix search (binary search) with pre-normalized substring/artist fallback. */
export function searchCatalog(prep: PreparedCatalog, query: string, limit = CATALOG_MAX_RESULTS): CatalogEntry[] {
  const q = normalize(query);
  if (!q) return prep.entries.slice(0, limit);
  const out: CatalogEntry[] = [];
  const seen = new Set<number>();

  // 1. O(log N + k) title prefix matches.
  let pos = lowerBound(prep.sortedTitleKeys, q);
  while (pos < prep.sortedTitleKeys.length && out.length < limit) {
    if (!prep.sortedTitleKeys[pos]!.startsWith(q)) break;
    const orig = prep.sortedTitleIdx[pos]!;
    seen.add(orig);
    out.push(prep.entries[orig]!);
    pos++;
  }

  // 2. Pre-normalized artist/title scan only if fewer than `limit` prefix hits.
  if (out.length < limit) {
    for (let i = 0; i < prep.entries.length && out.length < limit; i++) {
      if (seen.has(i)) continue;
      if (prep.normArtists[i]!.includes(q) || prep.normTitles[i]!.includes(q)) {
        out.push(prep.entries[i]!);
      }
    }
  }
  return out;
}

/** Deterministic two-char shard bucket (at most 1,296 shards -> ~77 songs/shard at 100k). */
export function shardKey(id: string): string {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1024).toString(16).padStart(3, '0');
}

/** Small bounded LRU cache so lazy-loaded tab shards stay under a few hundred KB in RAM. */
export class ShardCache {
  private readonly map = new Map<string, Record<string, CatalogPayload>>();
  private readonly max: number;
  constructor(max = LRU_LIMIT) { this.max = max; }
  get(shard: string): Record<string, CatalogPayload> | undefined {
    const v = this.map.get(shard);
    if (!v) return undefined;
    this.map.delete(shard);
    this.map.set(shard, v);
    return v;
  }
  set(shard: string, data: Record<string, CatalogPayload>): void {
    if (this.map.has(shard)) this.map.delete(shard);
    this.map.set(shard, data);
    if (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }
}
