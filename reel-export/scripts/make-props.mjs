// Parse two of the app's original presets with the app's own timeline code, so the reel never re-derives chords.
import { readFileSync, writeFileSync } from 'node:fs';
import * as alphaTab from '../../app/node_modules/@coderline/alphatab/dist/alphaTab.mjs';
import { buildTimeline } from '../../app/src/music/timeline.ts';

const out = {};
for (const [key, file] of [['am', '1-open-chords'], ['barre', '2-barre']]) {
  const path = new URL(`../../app/src/presets/${file}`, import.meta.url);
  const meta = JSON.parse(readFileSync(new URL(`${path}.json`), 'utf8'));
  const settings = new alphaTab.Settings();
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(readFileSync(new URL(`${path}.alphatex`), 'utf8'), settings);
  const score = importer.readScore();
  // Constant tempo only. A file with tempo changes would need its tempo map to turn seconds into ticks.
  out[key] = { title: meta.title, bpm: score.tempo, timeline: buildTimeline(score, 0, settings, meta.shapes) };
}
writeFileSync(new URL('../src/songs.generated.json', import.meta.url), JSON.stringify(out));
console.log(Object.entries(out).map(([k, v]) => `${k}: ${v.title}, ${v.bpm} bpm, ${v.timeline.segments.map((s) => s.name).join(' ')}`).join('\n'));
