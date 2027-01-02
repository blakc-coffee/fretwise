import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, extname, resolve, join } from 'node:path';
import { normalizeGuitarTab } from './src/guitarTab.ts';

const [input, output, limitArgument = '0'] = process.argv.slice(2);
if (!input || !output || !/^\d+$/.test(limitArgument)) {
  throw new Error('Usage: node compile.mjs <manifest.json or directory> <private output directory> [limit]');
}
const limit = Number(limitArgument);
const items = extname(input).toLowerCase() === '.json'
  ? JSON.parse((await readFile(input, 'utf8')).replace(/^\uFEFF/, ''))
  : (await readdir(input, { withFileTypes: true })).filter(x => x.isFile() && x.name.endsWith('.txt')).map(x => ({ file: join(input, x.name), song: basename(x.name, '.txt') }));
if (!Array.isArray(items)) throw new Error('Expected a manifest array');
await mkdir(output, { recursive: true });
const reports = [];
for (const item of items.slice(0, limit || items.length)) {
  try {
    const text = await readFile(resolve(item.file), 'utf8');
    const id = createHash('sha256').update(text).digest('hex');
    const tab = normalizeGuitarTab(text);
    const counts = {};
    for (const diagnostic of tab.diagnostics) counts[diagnostic.code] = (counts[diagnostic.code] || 0) + 1;
    const frets = tab.systems.flatMap(s => s.events).filter(e => e.type === 'fret' && e.role === 'fret').length;
    const status = frets ? 'review-required' : 'no-playable-tab';
    const report = { id, song: item.song, artist: item.artist, systems: tab.systems.length, unparsed: tab.unparsed.length, frets, timing: 'unknown', status, diagnostics: counts };
    // Save exact normalized data for private review, never declare unmeasured rhythm complete.
    await writeFile(join(output, `${id}.json`), JSON.stringify({ report, tab }));
    reports.push(report);
  } catch (error) {
    reports.push({ song: item.song, artist: item.artist, status: 'failed', error: String(error.message) });
  }
}
await writeFile(join(output, 'report.json'), JSON.stringify(reports, null, 2));
console.log(JSON.stringify({ total: reports.length, reviewRequired: reports.filter(r=>r.status==='review-required').length, noPlayableTab: reports.filter(r=>r.status==='no-playable-tab').length, failed: reports.filter(r=>r.status==='failed').length }));
