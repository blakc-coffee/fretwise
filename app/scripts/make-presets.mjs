// Writes the six original practice pieces to src/presets (alphaTex + JSON metadata).
import { writeFileSync } from 'node:fs';
import { SHAPES } from '../src/music/shapes.ts';

const out = new URL('../src/presets/', import.meta.url);
const def = (name) => `\\chord ("${name}" ${[...SHAPES[name].frets].reverse().map((f) => (f < 0 ? 'x' : f)).join(' ')})`;
const notes = (name) => SHAPES[name].frets.map((f, i) => (f < 0 ? null : `${f}.${6 - i}`)).filter(Boolean);
const beat = (list, dur, fx = []) => `(${list.join(' ')}).${dur}${fx.length ? `{${fx.join(' ')}}` : ''}`;
const withChord = (name, i, fx) => (i === 0 ? [`ch "${name}"`, ...fx] : fx);

const quarters = (name) => [0, 1, 2, 3].map((i) => beat(notes(name), 4, withChord(name, i, ['bd']))).join(' ');
const PATTERN = [['bd', 4], ['bd', 8], ['bu', 4], ['bu', 8], ['bd', 8], ['bu', 8]]; // D DU UDU
const strum = (name) => PATTERN.map(([fx, dur], i) => beat(notes(name), dur, withChord(name, i, [fx]))).join(' ');
const PIMA = ['p', 'i', 'm', 'a', 'm', 'i', 'm', 'a'];
const arpeggio = (name) => {
  const bass = SHAPES[name].frets.findIndex((f) => f >= 0);
  const string = { p: 6 - bass, i: 3, m: 2, a: 1 };
  return PIMA.map((p, i) => beat([`${SHAPES[name].frets[6 - string[p]]}.${string[p]}`], 8, withChord(name, i, [`txt "${p}"`]))).join(' ');
};

function write(id, title, mode, blurb, tempo, chords, bars) {
  const tex = [`\\title "${title}"`, `\\tempo ${tempo}`, ...chords.map(def), '.', bars.join(' |\n')].join('\n') + '\n';
  writeFileSync(new URL(`${id}.alphatex`, out), tex);
  writeFileSync(new URL(`${id}.json`, out), JSON.stringify({ id, title, mode, blurb, shapes: {} }, null, 2) + '\n');
}

const set = (id, title, mode, blurb, tempo, chords, fn) => write(id, title, mode, blurb, tempo, chords, chords.map(fn));
set('1-open-chords', 'First four: Am C G D', 'Chord', 'Four beats each. Watch the dashed dots and move early.', 72, ['Am', 'C', 'G', 'D'], quarters);
set('2-barre', 'Meet the barre: F C G Am', 'Chord (barre)', 'One finger holds all six strings on F.', 66, ['F', 'C', 'G', 'Am'], quarters);
set('3-strumming', 'Down, down-up, up-down-up', 'Strumming', 'One pattern over G Em C D.', 80, ['G', 'Em', 'C', 'D'], strum);
write('4-riff', 'Porch light riff', 'Tab', 'An original A minor pentatonic line with slides.', 76, [], [
  '5.6{lf 2}.8 8.6{lf 5}.8 5.5{lf 2}.8 7.5{sl lf 4}.8 9.5{lf 4}.8 7.5{lf 4}.8 5.4{lf 2}.4',
  '7.4{lf 4}.8 5.3{lf 2}.8 7.3{sl lf 4}.8 9.3{lf 4}.8 7.3{lf 4}.8 5.3{lf 2}.8 7.4{lf 4}.4',
  '5.2{lf 2}.8 8.2{lf 5}.8 5.1{lf 2}.8 8.1{lf 5}.8 5.1{lf 2}.8 8.2{sl lf 4}.8 10.2{lf 4}.4',
  '8.2{lf 5}.8 5.2{lf 2}.8 7.3{lf 4}.8 5.3{lf 2}.8 7.4{sl lf 4}.8 5.4{lf 4}.8 7.6{lf 4}.4',
]);
set('5-fingerstyle', 'Thumb and three: C Am F G', 'Fingerstyle', 'p = thumb, i m a = index, middle, ring.', 70, ['C', 'Am', 'F', 'G'], arpeggio);
write('6-play-along', 'Play-along: evening loop', 'Play-Along', 'Strum four chords, then answer with a short fill.', 84, ['Am', 'F', 'C', 'G'], [
  strum('Am'), strum('F'), strum('C'), strum('G'),
  '5.1{ch "Am" lf 5}.8 3.1{lf 4}.8 1.1{lf 2}.8 0.1.8 3.2{lf 4}.8 1.2{lf 2}.8 0.2.4',
]);

// The featured demo: an original 8-bar picked ballad in G, written for this app. It is not a transcription of any song.
// Shapes run low E -> high e; lf 1 = thumb, 2..5 = index..little. {lr} lets a note ring, {h} hammers on / pulls off, {sl} slides.
const BALLAD = {
  G: { frets: [3, 2, 0, 0, 3, 3], fingers: [2, 1, 0, 0, 3, 4] },
  Em7: { frets: [0, 2, 2, 0, 3, 0], fingers: [0, 1, 2, 0, 3, 0] },
  Cadd9: { frets: [-1, 3, 2, 0, 3, 0], fingers: [0, 2, 1, 0, 3, 0] },
  Dsus4: { frets: [-1, -1, 0, 2, 3, 3], fingers: [0, 0, 0, 1, 2, 3] },
  D: { frets: [-1, -1, 0, 2, 3, 2], fingers: [0, 0, 0, 1, 3, 2] },
  Am7: { frets: [-1, 0, 2, 0, 1, 0], fingers: [0, 0, 2, 0, 1, 0] },
};
const chordDef = ([name, s]) => `\\chord ("${name}" ${[...s.frets].reverse().map((f) => (f < 0 ? 'x' : f)).join(' ')})`;
const ballad = [
  '3.6{lr lf 3}.8{ch "G"} 0.3{lr}.8 3.2{lr lf 4}.8 3.1{lr lf 5}.8 0.3{lr}.8 3.2{lr lf 4}.8 2.6{lf 2}.4',
  '0.6{lr}.8{ch "Em7"} 0.5{h}.16 2.5{lr lf 2}.16 2.4{lr lf 3}.8 0.3{lr}.8 3.2{lr lf 4}.8 0.1{lr}.8 3.2{lr lf 4}.8 0.3{lr}.8',
  '3.5{lr lf 3}.8{ch "Cadd9"} 2.4{lr lf 2}.8 0.3{lr}.8 3.2{lr lf 4}.8 0.1{lr}.4 0.4{h}.16 2.4{lf 2}.16 3.2{lr lf 4}.8',
  '0.4{lr}.8{ch "Dsus4"} 2.3{lr lf 2}.8 3.2{lr lf 3}.8 3.1{lr lf 4}.8 2.1{lr lf 3}.8{ch "D"} 3.2{lr lf 4}.8 2.1{h lf 3}.16 0.1.16 0.5.8',
  '3.6{lr lf 3}.8{ch "G"} 0.4{lr}.8 0.3{lr}.8 3.2{lr lf 4}.8 3.1{sl lf 5}.8 5.1{lf 5}.8 3.1{lr lf 5}.4',
  '0.6{lr}.8{ch "Em7"} 2.5{lr lf 2}.8 2.4{lr lf 3}.8 0.3{lr}.8 3.1{h lf 5}.16 0.1.16 3.2{lr lf 4}.8 0.3{lr}.4',
  '0.5{lr}.8{ch "Am7"} 2.4{lr lf 3}.8 0.3{lr}.8 1.2{lr lf 2}.8 0.1{lr}.8 0.2{h}.16 1.2{lf 2}.16 0.3{lr}.8 2.5{lf 3}.8',
  '0.4{lr}.8{ch "Dsus4"} 2.3{lr lf 2}.8 3.2{lr lf 3}.8 3.1{lr lf 4}.8 2.3{lr lf 2}.8{ch "D"} 3.2{lr lf 4}.8 2.1{lr lf 3}.4',
];
const title = 'Evening Bridge (Original)';
writeFileSync(new URL('0-evening-bridge.alphatex', out), [`\\title "${title}"`, '\\tempo 68', '\\instrument 27', ...Object.entries(BALLAD).map(chordDef), '.', ballad.join(' |\n')].join('\n') + '\n');
writeFileSync(new URL('0-evening-bridge.json', out), JSON.stringify({ id: '0-evening-bridge', title, mode: 'Original demo', blurb: 'A slow picked ballad written for Fretwise.', shapes: BALLAD }, null, 2) + '\n');
