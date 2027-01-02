// Writes src/music/guitarChords.generated.json: the standard-tuning guitar voicings of the MIT-licensed
// @tombatossals/chords-db, minus every voicing that is wrong or cannot be fingered as written.
// Run by hand after changing the package version: node scripts/make-chords.mjs
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const root = new URL('../', import.meta.url);
const source = new URL('node_modules/@tombatossals/chords-db/', root);
const pkg = JSON.parse(readFileSync(new URL('package.json', source), 'utf8'));
if (pkg.license !== 'MIT') throw new Error(`Unexpected licence: ${pkg.license}`);
const db = JSON.parse(readFileSync(new URL('lib/guitar.json', source), 'utf8'));
if (db.tunings.standard.join() !== 'E2,A2,D3,G3,B3,E4') throw new Error('Unexpected tuning');

/** chords-db suffix -> [suffix used in the app, semitones above the root, semitones a guitarist may leave out]. */
const QUALITIES = {
  major: ['', [0, 4, 7]], minor: ['m', [0, 3, 7]], 7: ['7', [0, 4, 7, 10], [7]], m7: ['m7', [0, 3, 7, 10], [7]], maj7: ['maj7', [0, 4, 7, 11], [7]],
  sus2: ['sus2', [0, 2, 7]], sus4: ['sus4', [0, 5, 7]], '7sus4': ['7sus4', [0, 5, 7, 10], [7]], add9: ['add9', [0, 2, 4, 7], [7]], madd9: ['madd9', [0, 2, 3, 7], [7]],
  6: ['6', [0, 4, 7, 9], [7]], m6: ['m6', [0, 3, 7, 9], [7]], 69: ['6/9', [0, 2, 4, 7, 9], [7]], m69: ['m6/9', [0, 2, 3, 7, 9], [7]],
  9: ['9', [0, 2, 4, 7, 10], [7]], m9: ['m9', [0, 2, 3, 7, 10], [7]], maj9: ['maj9', [0, 2, 4, 7, 11], [7]],
  dim: ['dim', [0, 3, 6]], dim7: ['dim7', [0, 3, 6, 9]], m7b5: ['m7b5', [0, 3, 6, 10]], aug: ['aug', [0, 4, 8]], aug7: ['aug7', [0, 4, 8, 10]], aug9: ['aug9', [0, 2, 4, 8, 10]],
  '7b5': ['7b5', [0, 4, 6, 10]], '7b9': ['7b9', [0, 1, 4, 7, 10], [7]], '7#9': ['7#9', [0, 3, 4, 7, 10], [7]], '9b5': ['9b5', [0, 2, 4, 6, 10]], '9#11': ['9#11', [0, 2, 4, 6, 7, 10], [2, 7]],
  11: ['11', [0, 2, 4, 5, 7, 10], [2, 7]], m11: ['m11', [0, 2, 3, 5, 7, 10], [2, 7]], maj11: ['maj11', [0, 2, 4, 5, 7, 11], [2, 7]],
  13: ['13', [0, 2, 4, 5, 7, 9, 10], [2, 5, 7]], maj13: ['maj13', [0, 2, 4, 5, 7, 9, 11], [2, 5, 7]],
  'maj7b5': ['maj7b5', [0, 4, 6, 11]], 'maj7#5': ['maj7#5', [0, 4, 8, 11]],
  mmaj7: ['mMaj7', [0, 3, 7, 11], [7]], mmaj7b5: ['mMaj7b5', [0, 3, 6, 11]], mmaj9: ['mMaj9', [0, 2, 3, 7, 11], [7]], mmaj11: ['mMaj11', [0, 2, 3, 5, 7, 11], [2, 7]],
  // Left out: `alt` and `7sg`, whose notes do not match one agreed chord.
};
const OPEN = [40, 45, 50, 55, 59, 64];
const pc = (s) => ('C D EF G A B'.indexOf(s[0]) + (s[1] === '#' ? 1 : s[1] === 'b' ? 11 : 0)) % 12;
const code = (n) => (n < 0 ? 'x' : n.toString(36));

/** Why this voicing is unusable, or '' when it is fine. */
function fault(frets, fingers, midi, tones, optional, bass) {
  const played = frets.flatMap((f, s) => (f < 0 ? [] : [OPEN[s] + f]));
  if (played.join() !== midi.join()) return 'frets disagree with the listed pitches';
  const heard = new Set(played.map((m) => m % 12));
  if ([...heard].some((p) => !tones.includes(p))) return 'has a note outside the chord';
  if (tones.some((p) => !heard.has(p) && !optional.includes(p))) return 'lacks a note that defines the chord';
  if (bass !== undefined && played[0] % 12 !== bass) return 'wrong bass note';
  for (let s = 0; s < 6; s++) {
    if (frets[s] > 0 !== fingers[s] > 0) return 'fingers do not match the fretted strings';
    for (let u = s + 1; u < 6; u++) {
      if (!fingers[s] || fingers[s] !== fingers[u]) continue;
      if (frets[s] !== frets[u]) return 'one finger on two frets';
      if (frets.slice(s, u).some((f) => f >= 0 && f < frets[s])) return 'a barre over a lower or open string';
    }
  }
  return '';
}

const chords = {};
const dropped = {};
let read = 0;
let kept = 0;
let muted = 0;
const empty = [];
for (const list of Object.values(db.chords)) {
  for (const { key, suffix, positions } of list) {
    read += positions.length;
    const slash = suffix.match(/^(m?)\/(.+)$/);
    const [name, semis, optional = []] = slash ? [suffix, slash[1] ? [0, 3, 7] : [0, 4, 7]] : (QUALITIES[suffix] ?? []);
    if (!semis) {
      dropped['chord type not used'] = (dropped['chord type not used'] ?? 0) + positions.length;
      continue;
    }
    const at = (n) => (n + pc(key)) % 12;
    const bass = slash ? pc(slash[2]) : undefined;
    const tones = [...semis.map(at), ...(slash ? [bass] : [])];
    const good = new Set();
    for (const p of positions) {
      let frets = p.frets.map((f) => (f > 0 ? f + p.baseFret - 1 : f));
      const why = fault(frets, p.fingers, p.midi, tones, optional.map(at), bass);
      if (why) {
        dropped[why] = (dropped[why] ?? 0) + 1;
        continue;
      }
      let fingers = p.fingers;
      // chords-db lays A-shape barres over all six strings (B as 224442). Players leave the low E out (x24442), which
      // puts the root in the bass. Done only when the barre reaches the low E and nothing the chord needs is lost.
      if (!slash && fingers[0] && fingers[0] === fingers[1] && (OPEN[0] + frets[0]) % 12 !== at(0) && (OPEN[1] + frets[1]) % 12 === at(0)) {
        const [f, g] = [[-1, ...frets.slice(1)], [0, ...fingers.slice(1)]];
        if (!fault(f, g, p.midi.slice(1), tones, optional.map(at), bass)) {
          [frets, fingers] = [f, g];
          muted++;
        }
      }
      good.add(frets.map(code).join('') + fingers.join(''));
    }
    kept += good.size;
    if (good.size) (chords[key] ??= {})[name] = [...good].join(' ');
    else empty.push(key + name);
  }
}

const json = JSON.stringify({ source: `${pkg.name} ${pkg.version} (${pkg.license})`, chords });
writeFileSync(new URL('src/music/guitarChords.generated.json', root), `${json}\n`);
copyFileSync(new URL('LICENSE', source), new URL('public/CHORDS-DB-LICENSE.txt', root));
console.log(`${pkg.name} ${pkg.version}, ${pkg.license}`);
console.log(`voicings read ${read}, kept ${kept}, dropped or duplicate ${read - kept}`, dropped);
console.log(`A-shape barres with the low E left out: ${muted}`);
console.log(`chords ${Object.values(chords).reduce((n, c) => n + Object.keys(c).length, 0)}; left without any voicing: ${empty.join(', ') || 'none'}`);
console.log(`raw ${json.length + 1} bytes, gzip ${gzipSync(`${json}\n`, { level: 9 }).length} bytes (full guitar.json: ${readFileSync(new URL('lib/guitar.json', source)).length})`);
