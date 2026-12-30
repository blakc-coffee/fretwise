// Node check: every preset parses, and the timeline has the expected chords, fingers and slides.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import * as alphaTab from '@coderline/alphatab';
import { buildTimeline, nextSegment, segmentAt, tuningLabel } from '../src/music/timeline.ts';

const dir = new URL('../src/presets/', import.meta.url);
const settings = new alphaTab.Settings();
const load = (tex, shapes) => {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(tex, settings);
  return buildTimeline(importer.readScore(), 0, settings, shapes);
};
const t = {};
for (const f of readdirSync(dir).filter((x) => x.endsWith('.alphatex')).sort()) {
  t[f[0]] = load(readFileSync(new URL(f, dir), 'utf8'), JSON.parse(readFileSync(new URL(f.replace('.alphatex', '.json'), dir), 'utf8')).shapes);
  const x = t[f[0]];
  console.log(f.padEnd(26), 'bars', x.bars.length, 'steps', x.steps.length, 'chords', x.segments.map((s) => s.name ?? '-').join(' '),
    'estimated', x.steps.flatMap((s) => s.notes).filter((n) => n.estimated).length);
}
assert.equal(Object.keys(t).length, 7);
// The featured original demo: 8 full bars, fully fingered, with hammer-ons, pull-offs and a slide.
const demo = t[0].steps.flatMap((s) => s.notes);
assert.equal(t[0].bars.length, 8);
assert.ok(t[0].segments.every((s) => s.shape), 'every demo chord has a shape');
assert.equal(demo.filter((n) => n.estimated).length, 0);
assert.deepEqual([...new Set(demo.flatMap((n) => (n.legato ? [n.legato.kind] : [])))].sort(), ['H', 'P']);
assert.ok(demo.some((n) => n.slideTo !== undefined), 'demo has a slide');
assert.deepEqual(t[1].segments.map((s) => s.name), ['Am', 'C', 'G', 'D']);
assert.ok(t[2].segments[0].shape.barre, 'F has a barre');
assert.equal(t[3].steps.slice(0, 6).map((s) => s.strum).join(''), 'DDUUDU');
assert.ok(t[4].steps.some((s) => s.notes.some((n) => n.slideTo !== undefined)), 'riff has a slide');
assert.equal(t[5].steps.slice(0, 4).map((s) => s.text).join(''), 'pima');
assert.equal(t[4].steps[0].notes[0].finger, '1', 'lf 2 = index finger');
for (const id of [1, 2, 3, 4, 5, 6]) assert.equal(t[id].steps.flatMap((s) => s.notes).filter((n) => n.estimated).length, 0, `preset ${id} fingering`);
assert.equal(t[1].steps[0].notes.find((n) => n.row === 4).fret, 0, 'Am open A string is row 4');
assert.equal(nextSegment(t[1].segments, segmentAt(t[1].segments, t[1].end - 1)).name, 'Am', 'next chord wraps');
assert.equal(tuningLabel(t[1].tuning), 'Standard E A D G B E');

// Repeats must follow playback order, and unannotated chords must be inferred from the notes.
const rep = load('\\tempo 90\n.\n\\ro (0.1 1.2 2.3 2.4 0.5).1 |\\rc 2 (0.1 0.2 0.3 2.4 2.5 0.6).1');
assert.deepEqual(rep.segments.map((s) => s.name), ['Am', 'Em', 'Am', 'Em']);
console.log('OK: preset and timeline checks passed');
