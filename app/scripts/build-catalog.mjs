import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareCatalog, searchCatalog, shardKey } from '../src/music/catalog.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const srcSongs = join(root, '_private_songs', 'songs.json');
const outDir = join(root, '_private_songs', 'catalog');
const shardsDir = join(outDir, 'shards');

if (!existsSync(srcSongs)) {
  throw new Error(`Missing ${srcSongs}`);
}

const raw = JSON.parse(readFileSync(srcSongs, 'utf8'));
if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
mkdirSync(shardsDir, { recursive: true });

const entries = [];
const shards = new Map();

for (let i = 0; i < raw.length; i++) {
  const s = raw[i];
  const id = `${s.artist}-${s.title}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const shard = shardKey(id);
  entries.push({
    id,
    title: s.title,
    artist: s.artist,
    bpm: s.bpm,
    events: s.events ?? 0,
    tier: s.untimed ? 'practice-est' : 'score-timed',
    shard,
    note: s.untimed ? `rhythm estimated · ${s.bpm} BPM` : `${s.bpm} BPM`,
  });
  if (!shards.has(shard)) shards.set(shard, {});
  shards.get(shard)[id] = { id, tex: s.tex, untimed: Boolean(s.untimed) };
}

for (const [shard, map] of shards) {
  writeFileSync(join(shardsDir, `${shard}.json`), JSON.stringify(map));
}

const index = { version: 1, total: entries.length, shardCount: shards.size, entries };
writeFileSync(join(outDir, 'index.json'), JSON.stringify(index, null, 2));

// Benchmark metadata indexing & search at 100,000 entries.
const synth = [];
for (let i = 0; i < 100_000; i++) {
  const id = `s-${i}`;
  synth.push({
    id,
    title: i === 77777 ? 'Under the Bridge Study' : `Song ${String(i).padStart(5, '0')} Etude`,
    artist: `Artist ${i % 1500}`,
    bpm: 60 + (i % 90),
    events: 120 + (i % 400),
    tier: i % 3 === 0 ? 'score-timed' : 'practice-est',
    shard: shardKey(id),
  });
}
const t0 = performance.now();
const prep = prepareCatalog(synth);
const prepMs = +(performance.now() - t0).toFixed(2);
const t1 = performance.now();
const hitsPrefix = searchCatalog(prep, 'under the bridge', 20);
const prefixMs = +(performance.now() - t1).toFixed(3);
const t2 = performance.now();
const hitsSub = searchCatalog(prep, 'artist 42', 20);
const subMs = +(performance.now() - t2).toFixed(3);
const rssMB = Math.round(process.memoryUsage().rss / (1024 * 1024));

console.log(JSON.stringify({
  catalogSongs: entries.length,
  shards: shards.size,
  bench100k: { prepMs, prefixMs, prefixHits: hitsPrefix.length, subMs, subHits: hitsSub.length, rssMB },
}, null, 2));
