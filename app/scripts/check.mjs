// Node check: every preset parses, and the timeline has the expected chords, fingers and slides.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import * as alphaTab from '@coderline/alphatab';
import { buildTimeline, nextSegment, segmentAt, tuningLabel } from '../src/music/timeline.ts';
import { asciiTabToTex, detectBpm, parseAsciiTab } from '../src/music/asciiTab.ts';
import { CLEAN_PROGRAM, unvoicedTracks } from '../src/player.ts';
import { loadTheme, saveTheme, THEMES } from '../src/lib/themes.ts';
import { LABELS, loadDotLabel, loadSkin, saveDotLabel, saveSkin, SKINS } from '../src/lib/skins.ts';
import { chordName, lookupChord, nameVoicing, searchChords, shapeNotes, voicings } from '../src/music/chordDb.ts';
import { dotLabel } from '../src/music/dotLabel.ts';
import { autoSpan, fretWindows } from '../src/music/fretWindow.ts';
import generated from '../src/music/guitarChords.generated.json' with { type: 'json' };
import { pitchClass } from '../src/music/pitch.ts';
import { SHAPES } from '../src/music/shapes.ts';

const dir = new URL('../src/presets/', import.meta.url);
const settings = new alphaTab.Settings();
const read = (tex) => {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(tex, settings);
  return importer.readScore();
};
const load = (tex, shapes) => buildTimeline(read(tex), 0, settings, shapes);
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

// Text tab: supplied positions only, dash-proportional lengths, and a clear error instead of a guess.
const tab = parseAsciiTab(readFileSync(new URL('./fixtures/text-tab.txt', import.meta.url), 'utf8'));
assert.equal(tab.ignoredLines, 1);
const tabTex = asciiTabToTex(tab, 72);
assert.equal(tabTex, '\\tempo 72\n.\n(0.1 1.2 0.3).2 (2.3).2 |\n(10.1 10.2).2 (3.6).2 |\n(0.6).2 (1.6).2\n');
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
  [block('-5x7-|'), /“x” is not supported/],
  [block('-5r7-|'), /“r” is not supported/],
  [block('-5h--|'), /“h” needs a fret on both sides/],
  [block('--p5-|'), /“p” must touch/],
  [block('-7h5-|'), /goes to a higher fret/],
  [block('-5/7\\9|'), /goes to a lower fret/],
  [block('-7b5-|'), /is not a bend/],
  [block('5//7-|'), /is unclear/],
  [block('-35--|'), /not a fret/],
]) assert.throws(() => parseAsciiTab(text), reason);

const grid = (bodies) => [0, 1, 2, 3, 4, 5].map((k) => `${'eBGDAE'[k]}|${bodies[k] ?? Object.values(bodies)[0].replace(/[^|]/g, '-')}`).join('\n');
const lengths = (body) => asciiTabToTex(parseAsciiTab(grid({ 0: body })), 80).split('.\n')[1].trim().replace(/\((\d+)\.1\)/g, '$1');
// Dash counts share out the bar: evenly spaced notes stay even, wider gaps last longer, any bar width fills 4/4.
assert.equal(lengths('-0---0---0---0---|'), '0.4 0.4 0.4 0.4');
assert.equal(lengths('-0--0--0--0--|'), '0.4 0.4 0.4 0.4');
assert.equal(lengths('-0-1-2-3-4-5-6-7-|'), '0.8 1.8 2.8 3.8 4.8 5.8 6.8 7.8');
assert.equal(lengths('-0-------1---2-3-|'), '0.2 1.4 2.8 3.8');
assert.equal(lengths('-10-12-10-12-|'), '10.4 12.4 10.4 12.4', 'two-digit frets take no extra time');
assert.equal(lengths('-----0---0---|'), 'r.4 0.4 0.2', 'more than padding before the first note is a rest');
assert.equal(lengths('-0---|------|-0---||'), '0.1 |\nr.1 |\n0.1', 'an empty bar rests, a double bar line does not');
for (const body of ['-0-1--2-3---4-5-|', '-0-0-0---0-|', '-0-1-2-3-4-5-6-7-8-9-0-1-|', `-${'0-'.repeat(40)}|`]) {
  for (const bar of parseAsciiTab(grid({ 0: body })).bars) {
    assert.ok(bar.every((b, k) => b.length > 0 && b.at + b.length <= (bar[k + 1]?.at ?? 32)), body);
  }
  const bars = read(asciiTabToTex(parseAsciiTab(grid({ 0: body })), 80)).tracks[0].staves[0].bars;
  for (const bar of bars) assert.equal(bar.voices[0].beats.reduce((n, b) => n + b.playbackDuration, 0), 3840, `${body} fills its bars`);
}

// Chord names above a block land on the notes below them, reach alphaTex and give NOW and NEXT.
const sheet = `Morning steps\nTempo: 88\n\n  Am      C       G       D/F#\n${grid({ 0: '-0-------0-------3-------2-------|', 1: '-1-------1-------0-------3-------|', 2: '-2-------0-------0-------2-------|' })}\n`;
const song = parseAsciiTab(sheet);
assert.equal(song.bpm, 88);
assert.deepEqual([song.ignoredLines, song.unplacedChords], [1, 0]);
assert.deepEqual(song.bars.flat().map((b) => b.chord), ['Am', 'C', 'G', 'D/F#']);
const songTex = asciiTabToTex(song, song.bpm);
assert.ok(songTex.startsWith('\\tempo 88\n') && songTex.includes('(0.1 1.2 2.3).4{ch "Am"}'), songTex);
const songLine = load(songTex);
assert.deepEqual(songLine.segments.map((s) => s.name), ['Am', 'C', 'G', 'D/F#']);
assert.ok(songLine.segments.every((s) => !s.inferred));
assert.equal(nextSegment(songLine.segments, songLine.segments[0]).name, 'C');
const chordsOver = (line, bodies) => parseAsciiTab(`${line}\n${grid(bodies)}`).bars.map((bar) => bar.map((b) => b.chord ?? '-').join(' '));
assert.deepEqual(chordsOver('   C       F#m7b5', { 0: '-0---0---|-2---2---|' }), ['C -', 'F#m7b5 -']);
assert.deepEqual(chordsOver('  Am   |  G/B ', { 0: '-0---|-3---|' }), ['Am', 'G/B']);
assert.deepEqual(chordsOver('Come away', { 0: '-0---|' }), ['-'], 'lyrics are not chords');
assert.equal(parseAsciiTab(`  Am C G\n${grid({ 0: '-0---|' })}`).unplacedChords, 2);
assert.throws(() => parseAsciiTab(`${grid({ 0: '-0---|' }).replace('B|', 'Am\nB|')}`), /of 6 rows/);
for (const [line, want] of [['BPM 88', 88], ['88 BPM', 88], ['♩ = 88', 88], ['tempo: 88', 88], ['Tempo ♩=96', 96], ['120.4 bpm', 120], ['BPM 999', undefined], ['Written in 1988', undefined], ['Track 12', undefined]]) assert.equal(detectBpm(`Title\n${line}\n${grid({ 0: '-0---|' })}`), want, line);

// Slides, hammer-ons, pull-offs and bends arrive in the score as such, also with another string or a rest in between.
const moves = (bodies) => load(asciiTabToTex(parseAsciiTab(grid(bodies)), 80)).steps.flatMap((s) => s.notes.map((n) => [n.fret, n.slideTo !== undefined && `>${n.slideTo}`, n.legato && `${n.legato.kind}${n.legato.to}`, n.bend].filter((v) => v !== false && v !== undefined).join(' ')));
assert.deepEqual(moves({ 1: '-5/7-7\\5-|' }), ['5 >7', '7', '7 >5', '5']);
assert.deepEqual(moves({ 1: '-5h7p5---|' }), ['5 H7', '7 P5', '5']);
assert.deepEqual(moves({ 1: '-7b9-7b-7b8-|' }), ['7 full', '7 full', '7 ½']);
assert.deepEqual(moves({ 0: '-5/7-----|', 1: '--3------|' }), ['5 >7', '3', '7'], 'a slide across another string');
assert.deepEqual(moves({ 0: '-5h7-----|', 1: '--3------|' }), ['5 H7', '3', '7']);
const open = read(asciiTabToTex(parseAsciiTab(grid({ 0: '-/5--7/--7\\--|' })), 80)).tracks[0].staves[0].bars[0].voices[0].beats.map((b) => b.notes[0]);
const { SlideInType, SlideOutType } = alphaTab.model;
assert.deepEqual([open[0].slideInType, open[1].slideOutType, open[2].slideOutType], [SlideInType.IntoFromBelow, SlideOutType.OutUp, SlideOutType.OutDown]);

// Picked chords are named from the whole bar or half bar, and the guess is marked as one.
const picked = load('.\n0.5.8 2.4.8 2.3.8 1.2.8 0.1.8 1.2.8 2.3.8 2.4.8 | 3.5.8 2.4.8 0.3.8 1.2.8 3.6.8 0.4.8 0.3.8 3.1.8 | 5.1.4 7.1.4 8.1.4 5.2.4');
assert.deepEqual(picked.segments.map((s) => [s.name, !!s.inferred, s.tick / 960]), [['Am', true, 0], ['C', true, 4], ['G', true, 6], [null, false, 8]]);
assert.ok(picked.segments.slice(0, 3).every((s) => s.shape));
assert.deepEqual(load('.\n0.5.8 2.4.8 2.3.8 1.2.8 0.1.8 3.1.8 0.1.8 1.2.8').segments.map((s) => s.name), ['Am'], 'a melody on one string does not hide the chord');
assert.deepEqual(load('.\n5.6.4 7.6.4 5.5.4 7.5.4 | 5.4.4 7.4.4 5.3.4 7.3.4').segments.map((s) => s.name), [null], 'a scale run has no chord');
assert.deepEqual(load('\\tuning D4 A3 F3 C3 G2 C2\n.\n0.5.8 2.4.8 2.3.8 1.2.8 0.1.2').segments.map((s) => s.name), [null], 'no standard names in an altered tuning');
// A written name lasts while the notes fit it, then stops.
const stops = load('.\n(0.1 1.2 2.3 2.4 0.5).1{ch "Am"} | 0.5.4 2.4.4 2.3.4 1.2.4 | 1.6.4 2.6.4 4.6.4 2.6.4');
assert.deepEqual(stops.segments.map((s) => [s.name, s.tick / 960]), [['Am', 0], [null, 8]]);

// Fingers the file leaves out come from the solver, stay on the written strings and are marked as estimates.
const run = load('.\n5.4.8 7.4.8 4.3.8 5.3.8 7.3.8 5.2.8 7.2.8 8.2.8').steps.map((s) => s.notes[0]);
assert.deepEqual(run.map((n) => `${n.fret}.${n.row + 1}`), ['5.4', '7.4', '4.3', '5.3', '7.3', '5.2', '7.2', '8.2']);
assert.ok(run.every((n) => n.estimated && /^[1-4]$/.test(n.finger)), JSON.stringify(run));
assert.ok(run.some((n, i) => i && n.fret > run[i - 1].fret && n.finger > run[i - 1].finger));
const wide = load('.\n(1.6 12.1).1').steps[0].notes;
assert.deepEqual(wide.map((n) => [n.finger, n.estimated]), [['', true], ['', true]], 'no number when no hand can hold it');
assert.equal(load('.\n5.3{lf 5}.4 7.3.4').steps[0].notes[0].estimated, false, 'written fingers are kept');
const glide = load('.\n5.3{sl}.4 9.3.4 5.3.4 5.3.4').steps.map((s) => s.notes[0].finger);
assert.equal(glide[0], glide[1], 'a slide keeps its finger');
// The hand's other positions in the bar: real notes only, one finger each, on other strings.
const hand = load('.\n5.4.4 7.3.4 6.2.4 5.1.4 | 1.4.4 12.3.4 1.4.4 12.3.4').steps;
assert.deepEqual(hand[0].held.map((n) => `${n.row}:${n.fret}`).sort(), ['0:5', '1:6', '2:7']);
for (const s of hand.slice(0, 4)) {
  const all = [...s.notes, ...s.held];
  assert.equal(new Set(all.map((n) => n.row)).size, all.length);
  for (const a of all) for (const b of all) assert.ok(a.finger !== b.finger || a.fret === b.fret, 'one finger cannot hold two frets');
}
assert.equal(hand[4].held, undefined, 'a position out of reach is not held');

// Only a tab without an instrument of its own gets the clean guitar of the skin.
assert.deepEqual(CLEAN_PROGRAM, { electric: 27, acoustic: 25 });
const voices = (tex, source = tex) => unvoicedTracks(read(tex), source).length;
assert.deepEqual([voices(songTex), voices('\\instrument 30\n.\n5.3.4'), voices('.\n5.3.4', '')], [1, 0, 0]);
console.log('OK: chord line, tempo, technique, dash timing, arpeggio, solver fingering and clean guitar checks passed');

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

// Dot labels: pitch = string + capo + fret; harmonics name the pitch that sounds.
const E_STD = [64, 59, 55, 50, 45, 40];
const at = (row, fret, extra) => ({ row, fret, finger: '2', ...extra });
assert.equal(dotLabel('finger', at(0, 2), E_STD, 0), '2');
assert.equal(dotLabel('fret', at(0, 12), E_STD, 0), '12');
for (const [row, fret, capo, chord, want] of [
  [5, 0, 0, null, 'E'], [0, 2, 0, null, 'F#'], [4, 3, 0, null, 'C'], [2, 12, 0, null, 'G'], [5, 3, 2, null, 'A'],
  [4, 1, 0, null, 'A#'], [4, 1, 0, 'Bb', 'Bb'], [2, 3, 0, 'C7', 'Bb'], [0, 2, 0, 'D', 'F#'], [3, 1, 0, 'Cm7', 'Eb'], [3, 1, 0, 'Cmaj7', 'D#'],
]) assert.equal(dotLabel('note', at(row, fret), E_STD, capo, chord), want, `row ${row} fret ${fret} capo ${capo} ${chord}`);
assert.equal(dotLabel('note', at(5, 0), [62, 57, 53, 48, 43, 38], 0), 'D', 'follows the tuning');
const harmonic = load('.\n7.6{nh}.4 7.6.4 0.5.4 0.5.4').steps;
assert.equal(harmonic[0].notes[0].harmonic, true);
assert.equal(dotLabel('note', harmonic[0].notes[0], E_STD, 0), 'B', 'harmonic at fret 7 sounds B');

// Skins and dot labels persist like themes.
for (const [read, write, options] of [[loadSkin, saveSkin, SKINS], [loadDotLabel, saveDotLabel, LABELS]]) {
  kept.clear();
  assert.equal(read(store), options[0].id);
  for (const { id } of options) {
    write(id, store);
    assert.equal(read(store), id);
  }
  for (const key of kept.keys()) kept.set(key, 'nonsense');
  assert.equal(read(store), options[0].id);
  write(options[1].id, blocked);
  assert.equal(read(blocked), options[0].id);
}
assert.deepEqual([loadSkin(blocked), loadDotLabel(blocked)], ['electric', 'finger']);
for (const { id } of SKINS) assert.ok(styles.includes(`[data-skin="${id}"]`), `${id} has colours`);
console.log('OK: dot-label pitch and skin/label persistence checks passed');

// Chord lookup. The expected notes are written out here, not taken from the generator.
const NOTES = { Bm7: 'B D F# A', 'F#m': 'F# A C#', Dsus4: 'D G A', Cadd9: 'C E G D', E7: 'E G# B D', Amaj7: 'A C# E G#', Bb: 'Bb D F', 'F#': 'F# A# C#', 'G/B': 'G B D', Cdim7: 'C D# F# A', 'E7#9': 'E G# B D G', 'Gm7b5': 'G A# C# F' };
const PC = (n) => pitchClass(n);
for (const [name, want] of Object.entries(NOTES)) {
  assert.ok(lookupChord(name), name);
  const allowed = new Set(want.split(' ').map(PC));
  for (const v of voicings(name)) for (const n of shapeNotes(v, name)) assert.ok(allowed.has(PC(n)), `${name} ${v.frets}: ${n}`);
}
assert.deepEqual(lookupChord('F#m').frets, [2, 4, 4, 2, 2, 2]);
assert.deepEqual(lookupChord('F#m').barre, { fret: 2, from: 6, to: 1, finger: 1 });
for (const [name, shape] of Object.entries(SHAPES)) assert.equal(lookupChord(name), shape, `${name} keeps the hand-written shape`);
for (const [a, b] of [['Db', 'C#'], ['A♯m', 'Bbm'], ['CM7', 'Cmaj7'], ['C△7', 'Cmaj7'], ['C△', 'Cmaj7'], ['Cmin7', 'Cm7'], ['C-7', 'Cm7'], ['Cø', 'Cm7b5'], ['C°7', 'Cdim7'], ['C+', 'Caug'], ['Csus', 'Csus4'], ['CmM7', 'Cm(maj7)'], ['C6/9', 'C69'], ['Cm69', 'Cm6/9'], ['Cadd2', 'Cadd9'], ['Cmaj', 'C'], ['c', 'C'], ['bb7', 'Bb7'], ['D/A#', 'D/Bb'], ['C/C', 'C']]) {
  assert.ok(lookupChord(a), a);
  assert.deepEqual(lookupChord(a).frets, lookupChord(b).frets, `${a} = ${b}`);
}
assert.notDeepEqual(lookupChord('CM7').frets, lookupChord('Cm7').frets);
for (const bad of ['', 'H7', 'hello', 'Cxyz', 'C/', 'C/H', 'constructor', 'Emadd9', 'Calt']) assert.equal(lookupChord(bad), null, bad);
assert.equal(chordName('f#min'), 'F#m');
assert.deepEqual(searchChords('F#').slice(0, 5), ['F#', 'F#m', 'F#7', 'F#m7', 'F#maj7']);
assert.ok(searchChords('Cadd').includes('Cadd9'));
let voicingCount = 0;
for (const [key, types] of Object.entries(generated.chords)) for (const type of Object.keys(types)) for (const v of voicings(key + type)) {
  voicingCount++;
  const where = `${key}${type} ${v.frets}`;
  assert.equal(v.frets.length, 6, where);
  assert.equal(v.fingers.length, 6, where);
  assert.ok(v.frets.every((f) => Number.isInteger(f) && f >= -1 && f <= 15), where);
  const fretted = v.frets.filter((f) => f > 0);
  assert.ok(!fretted.length || Math.max(...fretted) - Math.min(...fretted) <= 4, `${where} stretch`);
  v.frets.forEach((f, s) => assert.equal(f > 0, v.fingers[s] > 0, where));
  if (type.includes('/') && /[A-G]/.test(type.split('/')[1])) assert.equal(PC(shapeNotes(v, key)[0]), PC(type.split('/')[1]), `${where} bass`);
}
assert.equal(nameVoicing([-1, 2, 4, 2, 3, 2]), 'Bm7');
assert.deepEqual(lookupChord('Bm7').frets, [-1, 2, 0, 2, 3, 2], 'root in the bass first');
assert.deepEqual(lookupChord('B').frets, [-1, 2, 4, 4, 4, 2]);
assert.equal(nameVoicing([3, 2, 0, 0, 3, 3]), 'G');
assert.equal(nameVoicing([-1, 2, 0, 0, 0, 3]), 'G/B');
assert.equal(nameVoicing([-1, 3, 2, 0, 1, 0]), 'C');
assert.equal(nameVoicing([-1, -1, -1, 5, 1, 9]), null);
const bytes = readFileSync(new URL('../src/music/guitarChords.generated.json', import.meta.url));
assert.ok(gzipSync(bytes, { level: 9 }).length < 100_000);
console.log(`OK: chord lookup checks passed (${voicingCount} voicings; ${bytes.length} bytes raw, ${gzipSync(bytes, { level: 9 }).length} gzip)`);

// Chord names in a song: matching voicing on the neck, otherwise a reference shape in the box only.
const named = load('.\n(2.5 4.4 2.3 3.2 2.1).1{ch "Bm7"} | 14.1.1{ch "Amaj7"} | 3.1.1{ch "Zed"}').segments;
assert.deepEqual(named.map((s) => [s.name, !!s.shape, !!s.boxOnly]), [['Bm7', true, false], ['Amaj7', true, true], ['Zed', false, false]]);
assert.equal(load('\\tuning D4 A3 F3 C3 G2 D2\n.\n(2.5 4.4 2.3 3.2 2.1).1{ch "Bm7"}').segments[0].shape, null, 'no standard shapes in another tuning');
assert.deepEqual(load('.\n(2.5 4.4 2.3 3.2 2.1).1').segments.map((s) => s.name), ['Bm7'], 'unnamed chords are recognised');

// Fret window: every note in view, no needless moves, the nut kept when it can be.
const climb = load('.\n3.6.4 2.5.4 0.4.4 3.5.4 | 7.4.4 9.4.4 7.3.4 9.3.4 | 10.2.4 12.2.4 12.1.4 15.1.4 | 1.2.4 3.2.4 0.1.4 3.1.4');
for (const span of [5, 7, 12, 15]) {
  const windows = fretWindows(climb, span);
  assert.equal(windows.length, climb.steps.length);
  climb.steps.forEach((s, i) => s.notes.forEach((n) => assert.ok(n.fret === 0 || (n.fret > windows[i] && n.fret <= windows[i] + span), `span ${span} step ${i} fret ${n.fret} from ${windows[i]}`)));
  const moves = windows.filter((w, i) => i && w !== windows[i - 1]).length;
  assert.ok(moves <= (span === 15 ? 0 : 4), `span ${span}: ${moves} moves`);
  assert.equal(windows[0], 0);
}
for (const id of [0, 1, 2, 3, 5, 6]) assert.ok(fretWindows(t[id], 15).every((w) => w === 0), `preset ${id} stays at the nut`);
assert.deepEqual([autoSpan(5, false), autoSpan(15, false), autoSpan(15, true)], [15, 12, 7]);
console.log('OK: song chord and fret window checks passed');

// Aligned score JSON & smooth HandPose interpolation checks.
const { parseAlignedScoreJson, provenanceLabel } = await import('../src/music/alignedScore.ts');
const { interpolateHandPose, smootherstep } = await import('../src/music/handPose.ts');
assert.equal(smootherstep(0), 0);
assert.equal(smootherstep(0.5), 0.5);
assert.equal(smootherstep(1), 1);
const mockAligned = parseAlignedScoreJson(JSON.stringify({
  format: 'fretwise-score-v1',
  sourceHash: 'abc',
  timingProvenance: 'audio-dtw',
  confidence: 0.91,
  audioOffsetMs: 0,
  unreliableSections: [],
  score: {
    title: 'Aligned test',
    bpm: 90,
    timeline: {
      steps: [
        { tick: 0, end: 480, bar: 0, chord: 'Am', strum: null, text: '', notes: [{ row: 1, fret: 1, finger: '1', estimated: false }, { row: 2, fret: 2, finger: '2', estimated: false }] },
        { tick: 480, end: 960, bar: 0, chord: 'C', strum: null, text: '', notes: [{ row: 1, fret: 1, finger: '1', estimated: false }, { row: 4, fret: 3, finger: '3', estimated: false }] },
      ],
      segments: [],
      bars: [{ tick: 0, end: 1920 }],
      end: 960,
      tuning: [64, 59, 55, 50, 45, 40],
      capo: 0,
      maxFret: 3,
    },
  },
}));
assert.match(provenanceLabel(mockAligned), /91% confidence/);
const midPose = interpolateHandPose(mockAligned.score.timeline, 440, 90, false);
const heldF1 = midPose.fingers.find((f) => f.id === '1');
const movingF3 = midPose.fingers.find((f) => f.id === '3');
assert.ok(heldF1 && heldF1.fret === 1 && heldF1.lift === 0, 'held finger 1 stays planted without lifting');
assert.ok(movingF3 && movingF3.row > 3 && movingF3.row < 4 && movingF3.lift > 0, 'finger 3 anticipates string 4 smoothly');
console.log('OK: aligned score JSON and HandPose smootherstep checks passed');
