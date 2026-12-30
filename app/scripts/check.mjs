// Node check: every preset parses, and the timeline has the expected chords, fingers and slides.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import * as alphaTab from '@coderline/alphatab';
import { buildTimeline, nextSegment, segmentAt, tuningLabel } from '../src/music/timeline.ts';
import { asciiTabToTex, parseAsciiTab } from '../src/music/asciiTab.ts';
import { loadTheme, saveTheme, THEMES } from '../src/lib/themes.ts';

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

// Text tab: supplied positions only, equal beats, and a clear error instead of a guess.
const tab = parseAsciiTab(readFileSync(new URL('./fixtures/text-tab.txt', import.meta.url), 'utf8'));
assert.equal(tab.ignoredLines, 1);
const tabTex = asciiTabToTex(tab, 72);
assert.equal(tabTex, '\\tempo 72\n\\instrument 27\n.\n(0.1 1.2 0.3).4 (2.3).4 (10.1 10.2).4 (3.6).4 |\n(0.6).4 (1.6).4 r.4 r.4\n');
assert.deepEqual(
  load(tabTex).steps.filter((s) => s.notes.length).map((s) => s.notes.map((n) => `${n.fret}.${n.row + 1}`).sort()),
  [['0.1', '0.3', '1.2'], ['2.3'], ['10.1', '10.2'], ['3.6'], ['0.6'], ['1.6']],
);
assert.throws(() => asciiTabToTex(tab, 0), /BPM/);
const rows = (...bodies) => bodies.map((body, k) => `${'eBGDAE'[k]}|${body}`).join('\n');
const block = (...bodies) => rows(...bodies, ...Array(6 - bodies.length).fill('-----|'));
for (const [text, reason] of [
  ['just words', /No tab rows/],
  [block(), /no fret numbers/],
  [rows('-0---|', '-----|', '-----|', '-----|', '-----|'), /5 of 6 rows/],
  [block('-0---|').replace('G|-----|\n', ''), /expected the G string/],
  [block('-0---|').replace('G|', ''), /no string name/],
  [block('-0---|').replace('E|', 'D|'), /standard tuning/],
  [`Capo 2\n${block('-0---|')}`, /capo/],
  [block('-0--|'), /does not line up/],
  [block('-0-|-|'), /Bar lines do not line up/],
  [block('-10--|', '--8--|'), /starts at a different column/],
  [block('-5h7-|'), /“h” is not supported/],
  [block('-35--|'), /not a fret/],
]) assert.throws(() => parseAsciiTab(text), reason);

// Themes: Classic Amber by default, choices persist, bad or blocked storage is harmless.
const kept = new Map();
const store = () => ({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) });
assert.equal(loadTheme(store), 'amber');
const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
for (const { id } of THEMES) {
  saveTheme(id, store);
  assert.equal(loadTheme(store), id);
  assert.ok(styles.includes(`[data-theme="${id}"]`), `${id} has colours`);
}
for (const key of kept.keys()) kept.set(key, 'nonsense');
assert.equal(loadTheme(store), 'amber');
const blocked = () => {
  throw new Error('blocked');
};
saveTheme('teal', blocked);
assert.equal(loadTheme(blocked), 'amber');
console.log('OK: text tab and theme checks passed');
console.log('OK: preset and timeline checks passed');
