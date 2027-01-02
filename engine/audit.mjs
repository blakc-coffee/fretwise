import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { normalizeGuitarTab } from './src/guitarTab.ts';

const [source, target, mode] = process.argv.slice(2);
if (!source || !target || (mode && mode !== '--watch')) throw new Error('Usage: node audit.mjs <local tab folder> <private checkpoint folder> [--watch]');
const root = resolve(source), output = resolve(target);
await mkdir(output, { recursive: true });
const db = new DatabaseSync(join(output, 'audit.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA cache_size=-16000;
CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (name TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime REAL NOT NULL, hash TEXT, tier TEXT NOT NULL, metrics TEXT NOT NULL, seen INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS files_hash ON files(hash); CREATE INDEX IF NOT EXISTS files_seen ON files(seen);`);
const config = db.prepare('SELECT value FROM config WHERE key = ?');
const setConfig = db.prepare('INSERT OR REPLACE INTO config VALUES (?, ?)');
if (config.get('root')?.value && config.get('root').value !== root) throw new Error('Checkpoint belongs to a different source');
setConfig.run('root', root);
const lookup = db.prepare('SELECT size, mtime, tier FROM files WHERE name=?');
const touch = db.prepare('UPDATE files SET seen=? WHERE name=?');
const store = db.prepare('INSERT OR REPLACE INTO files VALUES (?,?,?,?,?,?,?)');
let stopping = false;
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });
async function scan() {
  const entries = (await readdir(root, { withFileTypes: true })).filter(e => e.isFile() && e.name.toLowerCase().endsWith('.txt')).sort((a,b)=>a.name.localeCompare(b.name));
  const generation = Date.now();
  let processed = 0, reused = 0;
  async function save(done) {
    const counts = {};
    // Exact duplicate content is counted once. The index makes grouping cheap at 100k scale.
    for (const row of db.prepare('SELECT tier, count(*) AS n FROM files WHERE seen=? GROUP BY tier').all(generation)) counts[row.tier] = row.n;
    const duplicates = db.prepare('SELECT count(hash)-count(DISTINCT hash) AS n FROM files WHERE seen=?').get(generation).n;
    const data = { total: entries.length, processed, reused, counts, exactDuplicates: duplicates, completed: done, updatedAt: new Date().toISOString() };
    await writeFile(join(output, 'progress.tmp'), JSON.stringify(data, null, 2));
    await rename(join(output,'progress.tmp'),join(output,'progress.json'));
    if (processed % 10000 === 0 && processed) await writeFile(join(output, `milestone-${processed}.json`), JSON.stringify(data, null, 2));
    console.log(JSON.stringify(data));
  }
  for (let offset = 0; offset < entries.length && !stopping; offset += 100) {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const entry of entries.slice(offset,offset+100)) {
        const path = join(root, entry.name);
        let size = 0, mtime = 0;
        try {
          const meta = await stat(path); size = meta.size; mtime = meta.mtimeMs;
          const known = lookup.get(entry.name);
          if (known?.size === size && known?.mtime === mtime && known.tier !== 'failed') { touch.run(generation,entry.name); reused++; }
          else if (size > 2*1024*1024) store.run(entry.name,size,mtime,null,'oversize','{}',generation);
          else {
            const bytes = await readFile(path);
            const hash = createHash('sha256').update(bytes).digest('hex');
            const tab = normalizeGuitarTab(bytes.toString('utf8'));
            const frets = tab.systems.flatMap(s=>s.events).filter(e=>e.type==='fret'&&e.role==='fret').length;
            const diagnostics = {};
            for (const d of tab.diagnostics) diagnostics[d.code]=(diagnostics[d.code]||0)+1;
            const needsReview = tab.unparsed.length || tab.diagnostics.some(d=>d.severity==='error' || (d.severity==='warning'&&!['DURATION_UNKNOWN','TUNING_UNKNOWN','CAPO_UNKNOWN','LABELS_MISSING'].includes(d.code)));
            const tier = !frets?'reject':needsReview?'manual-review':'structurally-readable';
            store.run(entry.name,size,mtime,hash,tier,JSON.stringify({systems:tab.systems.length,frets,unparsed:tab.unparsed.length,timing:'unknown',diagnostics}),generation);
          }
        } catch(error) { store.run(entry.name,size,mtime,null,'failed',JSON.stringify({error:String(error.message)}),generation); }
        processed++;
      }
      db.exec('COMMIT');
    } catch(error) { db.exec('ROLLBACK'); throw error; }
    if (processed % 1000 === 0 || processed === entries.length || stopping) await save(processed===entries.length);
  }
  if (processed===entries.length) db.prepare('DELETE FROM files WHERE seen<>?').run(generation);
  if (processed===0) await save(entries.length===0);
}
try {
  do { await scan(); if (mode!=='--watch'||stopping) break; await new Promise(r=>setTimeout(r,60000)); } while(!stopping);
} finally { db.close(); }
