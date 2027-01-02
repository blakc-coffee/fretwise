// Node check for tab image geometry, using an invented page drawn here. OCR itself needs a browser.
import assert from 'node:assert/strict';
import * as alphaTab from '@coderline/alphatab';
import { asciiTabToTex, parseAsciiTab } from '../src/music/asciiTab.ts';
import { agreeFret, analysePage, estimateSkew, groupStaves, pageToText, parseTuning, readFret, setupTex } from '../src/music/tabImage.ts';
import { buildTimeline } from '../src/music/timeline.ts';

const width = 900;
const height = 420;
const data = new Uint8Array(width * height).fill(255);
const rect = (x, y, w, h, value = 0) => {
  for (let j = y; j < y + h; j++) data.fill(value, j * width + x, j * width + x + w);
};
/** A hollow box stands in for a digit; the string line is broken around it, as in printed tab. */
const digit = (x, line, w) => {
  rect(x - 1, line - 9, w + 2, 18, 255);
  rect(x, line - 9, w, 18);
  rect(x + 3, line - 6, w - 6, 12, 255);
};
for (let k = 0; k < 5; k++) rect(40, 40 + k * 12, 820, 1);
for (let k = 0; k < 6; k++) rect(40, 200 + k * 20, 820, 1);
for (const x of [40, 450, 858]) rect(x, 200, 2, 101);
for (const k of [0, 1, 2]) digit(114, 200 + k * 20, 12);
digit(194, 300, 12);
digit(288, 260, 10);
digit(301, 260, 10);
digit(514, 280, 12);

const page = analysePage({ data, width, height });
assert.equal(page.notation, 1, 'the five-line staff is not tab');
assert.equal(page.unclear, 0);
assert.equal(page.staves.length, 1);
assert.ok(Math.abs(page.staves[0].spacing - 20) < 0.1);
assert.equal(page.staves[0].bars.length, 3);
assert.deepEqual(page.marks.map((m) => m.string), [1, 2, 3, 4, 5, 6]);

// Pretend OCR read every mark except the one on string 5.
const frets = [0, 1, 0, 12, null, 3];
for (const mark of page.marks) mark.fret = frets[mark.string - 1];
const text = pageToText(page);
assert.equal(text, [
  'e|-0------|---|',
  'B|-1------|---|',
  'G|-0------|---|',
  'D|-----12-|---|',
  'A|--------|-?-|',
  'E|---3----|---|',
].join('\n'));
assert.throws(() => parseAsciiTab(text), /not supported/, 'an unread mark can never be played');
const tab = parseAsciiTab(text.replace('?', '2'));
assert.deepEqual(tab.events.map((e) => e.map((n) => `${n.fret}.${n.string}`)), [['0.1', '1.2', '0.3'], ['3.6'], ['12.4'], ['2.5']]);

assert.deepEqual(groupStaves([10, 20, 30, 40]), { tabs: [], notation: 0, unclear: 1 });
assert.equal(readFret('12\n', 90), 12);
assert.equal(readFret('7', 40), null);
assert.equal(readFret('(3)', 95), null);
assert.equal(readFret('33', 95), null);
assert.equal(readFret('', 95), null);

// Tuning and capo reach the score; nothing is assumed.
assert.deepEqual(parseTuning('E A D G B E'), [64, 59, 55, 50, 45, 40]);
assert.deepEqual(parseTuning('D A D G A D'), [62, 57, 55, 50, 45, 38]);
assert.deepEqual(parseTuning('Eb Ab Db Gb Bb Eb'), [63, 58, 54, 49, 44, 39]);
assert.throws(() => parseTuning('D A D'), /six note names/);
const tuning = parseTuning('D G C F A D');
const setup = setupTex(tuning, 2);
assert.equal(setup, '\\tuning d4 a3 f3 c3 g2 d2\n\\capo 2\n');
const settings = new alphaTab.Settings();
const importer = new alphaTab.importer.AlphaTexImporter();
importer.initFromString(asciiTabToTex(tab, 80, setup), settings);
const timeline = buildTimeline(importer.readScore(), 0, settings, {});
assert.deepEqual([...timeline.tuning], tuning);
assert.equal(timeline.capo, 2);
assert.equal(timeline.steps.filter((s) => s.notes.length).length, 4);

// --- Synthetic whole-page stress cases (100% invented geometry, zero copyrighted material) ---
const makeBuf = (w, h) => {
  const buf = new Uint8Array(w * h).fill(255);
  const fill = (x, y, rw, rh, val = 0) => {
    for (let j = Math.max(0, y); j < Math.min(h, y + rh); j++) {
      buf.fill(val, j * w + Math.max(0, x), j * w + Math.min(w, x + rw));
    }
  };
  const box = (x, line, bw = 8, bh = 12, val = 0) => {
    const h2 = Math.floor(bh / 2);
    fill(x - 1, line - h2, bw + 2, bh, 255);
    fill(x, line - h2, bw, bh, val);
    if (bw > 5 && bh > 6) fill(x + 2, line - h2 + 2, bw - 4, bh - 4, 255);
  };
  return { data: buf, width: w, height: h, fill, box };
};

// 1. Faint grey staff lines at low resolution (495x700), 3 paired notation+TAB systems.
{
  const p = makeBuf(495, 700);
  for (let s = 0; s < 3; s++) {
    const ny = 80 + s * 200;
    const ty = ny + 75;
    for (let k = 0; k < 5; k++) p.fill(35, ny + k * 8, 425, 1, 228);
    for (let k = 0; k < 6; k++) p.fill(35, ty + k * 10, 425, 1, 228);
    p.fill(35, ty, 2, 51, 30);
    p.fill(458, ty, 2, 51, 30);
    p.box(90, ty + 20, 6, 8, 20);
    p.box(160, ty + 30, 6, 8, 20);
  }
  const res = analysePage(p);
  assert.equal(res.notation, 3, 'all 3 paired 5-line notation staves detected');
  assert.equal(res.staves.length, 3, 'all 3 faint-grey 6-line tab staves detected');
  assert.equal(res.marks.length, 6, 'all 6 marks on faint low-res page detected');
}

// 2. Diagonal light watermark over a 6-line tab staff must not break detection or spawn ghost marks.
{
  const p = makeBuf(900, 300);
  for (let y = 0; y < p.height; y++) {
    const x0 = Math.round(y * 1.6);
    p.fill(x0, y, 22, 1, 220);
    p.fill(x0 + 260, y, 22, 1, 220);
  }
  for (let k = 0; k < 6; k++) p.fill(40, 90 + k * 20, 820, 1, 160);
  p.fill(40, 90, 2, 101, 0);
  p.fill(858, 90, 2, 101, 0);
  p.box(200, 130, 12, 18, 0);
  p.box(400, 150, 12, 18, 0);
  const res = analysePage(p);
  assert.equal(res.staves.length, 1, 'watermarked staff detected');
  assert.equal(res.marks.length, 2, 'watermark does not create fake marks');
}

// 3. Vocal/sheet-only page (5-line staves only, no TAB) returns zero tab staves cleanly.
{
  const p = makeBuf(600, 500);
  for (let s = 0; s < 3; s++) {
    for (let k = 0; k < 5; k++) p.fill(40, 60 + s * 140 + k * 12, 520, 1, 80);
  }
  const res = analysePage(p);
  assert.equal(res.staves.length, 0, 'notation-only page yields zero tab staves');
  assert.equal(res.notation, 3, 'counts the 3 notation staves');
}

// 4. Tab without a printed TAB clef keeps beat 1 right next to the left barline.
{
  const p = makeBuf(600, 240);
  for (let k = 0; k < 6; k++) p.fill(40, 60 + k * 20, 520, 1, 0);
  p.fill(40, 60, 2, 101, 0);
  p.box(58, 160, 12, 18, 0);
  const res = analysePage(p);
  assert.equal(res.staves.length, 1);
  assert.equal(res.marks.length, 1, 'first mark near left barline is not clipped');
}

// 5. Stray line one spacing above a 6-line tab staff (7 evenly spaced lines).
assert.equal(groupStaves([80, 100, 120, 140, 160, 180, 200]).tabs.length, 1, 'recovers 6-line tab from 7-line run');

// 6. Tight consecutive marks separated by a narrow gap split cleanly instead of merging.
{
  const p = makeBuf(700, 240);
  for (let k = 0; k < 6; k++) p.fill(40, 60 + k * 20, 620, 1, 0);
  p.fill(40, 60, 2, 101, 0);
  p.box(150, 120, 11, 18, 0);
  p.box(167, 120, 11, 18, 0);
  p.box(184, 120, 11, 18, 0);
  const res = analysePage(p);
  assert.equal(res.marks.length, 3, 'three tight notes stay separated');
}

// 7. Skew estimator detects a 1.0 deg clockwise-tilted staff and leaves straight pages at 0.
{
  assert.equal(estimateSkew(makeBuf(600, 300)), 0, 'blank/level page has zero skew');
  const straight = makeBuf(600, 300);
  for (let k = 0; k < 6; k++) straight.fill(40, 100 + k * 16, 520, 1, 0);
  assert.equal(estimateSkew(straight), 0, 'straight staff has zero skew');
  const tilted = makeBuf(600, 300);
  const slope = Math.tan((-1.0 * Math.PI) / 180);
  for (let k = 0; k < 6; k++) {
    for (let x = 40; x < 560; x++) {
      const y = Math.round(110 + k * 16 + (x - 300) * slope);
      tilted.fill(x, y, 1, 1, 0);
    }
  }
  const ang = estimateSkew(tilted);
  assert.ok(ang > 0.01 && ang < 0.03, `expected positive deskew angle around 0.017 rad, got ${ang}`);
}

// --- Whole-page failure modes reported from local scans, rebuilt with invented geometry only ---
/** Deterministic noise, standing in for JPEG wobble. */
const noisy = (page, amount) => {
  let seed = 12345;
  for (let i = 0; i < page.data.length; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    if (page.data[i] > 100) page.data[i] = Math.max(0, Math.min(255, page.data[i] + ((seed >>> 16) % (2 * amount + 1)) - amount));
  }
  return page;
};
/** Bilinear enlargement, standing in for the browser's upscaling of a small scan. */
const upscale = ({ data: src, width: w, height: h }, factor) => {
  const W = Math.round(w * factor);
  const H = Math.round(h * factor);
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const fy = Math.max(0, Math.min(h - 1, (y + 0.5) / factor - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(h - 1, y0 + 1);
    for (let x = 0; x < W; x++) {
      const fx = Math.max(0, Math.min(w - 1, (x + 0.5) / factor - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(w - 1, x0 + 1);
      const top = src[y0 * w + x0] * (1 - fx + x0) + src[y0 * w + x1] * (fx - x0);
      const bottom = src[y1 * w + x0] * (1 - fx + x0) + src[y1 * w + x1] * (fx - x0);
      out[y * W + x] = Math.round(top * (1 - fy + y0) + bottom * (fy - y0));
    }
  }
  return { data: out, width: W, height: H };
};
const paper = (w, h, value) => {
  const p = makeBuf(w, h);
  p.data.fill(value);
  return p;
};
const summary = (res) => ({ tabs: res.staves.length, notation: res.notation, marks: res.marks.length });
const stress = [];
const check = (name, page, expected) => stress.push({ name, got: summary(analysePage(page)), expected });

// 8. Ultra-faint grey (235 on 246), 495x700, four paired 5+6 systems, native and enlarged 4x.
{
  const p = paper(495, 700, 246);
  for (let s = 0; s < 4; s++) {
    const ny = 14 + s * 172;
    const ty = ny + 72;
    for (let k = 0; k < 5; k++) p.fill(30, ny + k * 13, 440, 1, 235);
    for (let k = 0; k < 6; k++) p.fill(30, ty + k * 19, 440, 1, 235);
    p.fill(30, ty, 1, 96, 225);
    p.fill(469, ty, 1, 96, 225);
    p.box(100, ty + 38, 7, 11, 30);
    p.box(220, ty + 57, 7, 11, 30);
  }
  noisy(p, 3);
  check('faint 495x700', p, { tabs: 4, notation: 4, marks: 8 });
  check('faint 495x700 at 4x', upscale(p, 4), { tabs: 4, notation: 4, marks: 8 });
}

// 9. Off-white scan (mean about 233) with every line printed as a double edge: 739x1032 and a 2400x3352 page
//    whose edges sit 4 px apart, some with a third edge 3 px further on.
{
  const tinted = (w, h, gap, edges, thick) => {
    const p = paper(w, h, 235);
    const left = Math.round(w * 0.07);
    for (let s = 0; s < 4; s++) {
      const ty = Math.round(h * 0.06) + s * gap * 9;
      for (let k = 0; k < 6; k++) edges(k).forEach((dy, i) => p.fill(left, ty + k * gap + dy, w - 2 * left, thick, 196 + i * 8));
      p.fill(left * 3, ty + gap * 2 - Math.round(gap * 0.3), Math.round(gap * 0.4), Math.round(gap * 0.65), 40);
      p.fill(left * 6, ty + gap * 3 - Math.round(gap * 0.3), Math.round(gap * 0.4), Math.round(gap * 0.65), 40);
    }
    return noisy(p, 4);
  };
  check('tinted 739x1032', tinted(739, 1032, 26, () => [0, 2], 1), { tabs: 4, notation: 0, marks: 8 });
  check('tinted 2400x3352', tinted(2400, 3352, 84, (k) => (k % 2 ? [0, 4, 7] : [0, 4]), 2), { tabs: 4, notation: 0, marks: 8 });
}

// 10. Heavy diagonal watermark and weaker stray lines between the strings of six staves (36 px spacing).
{
  const p = paper(1012, 1600, 240);
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    if ((x + y) % 420 < 70 || (x - y + 4000) % 610 < 40) p.fill(x, y, 1, 1, 205);
  }
  const strays = [[3 * 36 + 30], [-24, 2 * 36 + 18], [4 * 36 + 16], [36 + 17, 5 * 36 + 25], [-20], [3 * 36 + 8, 3 * 36 + 20]];
  for (let s = 0; s < 6; s++) {
    const ty = 60 + s * 260;
    for (let k = 0; k < 6; k++) p.fill(60, ty + k * 36, 900, 2, 150);
    for (const dy of strays[s]) p.fill(60, ty + dy, 560, 1, 205);
    p.fill(200, ty + 24, 14, 24, 20);
    p.fill(500, ty + 132, 14, 24, 20);
  }
  noisy(p, 3);
  check('watermark and strays', p, { tabs: 6, notation: 0, marks: 12 });
}

// 11. Sharp 1074x1280 page with five paired 5+6 systems, native and enlarged to 2400 wide.
{
  const p = makeBuf(1074, 1280);
  for (let s = 0; s < 5; s++) {
    const ny = 40 + s * 248;
    const ty = ny + 92;
    for (let k = 0; k < 5; k++) p.fill(60, ny + k * 13, 960, 1, 40);
    for (let k = 0; k < 6; k++) p.fill(60, ty + k * 20, 960, 1, 40);
    p.fill(60, ty, 2, 101, 0);
    p.fill(1018, ty, 2, 101, 0);
    p.box(200, ty + 40, 10, 14, 0);
  }
  check('paired 1074x1280', p, { tabs: 5, notation: 5, marks: 5 });
  check('paired 1074x1280 at 2400 wide', upscale(p, 2400 / 1074), { tabs: 5, notation: 5, marks: 5 });
}

// 12. Vocal and piano page: five-line staves, lyric-like strokes and a half-width extender one gap below a staff.
{
  const p = paper(556, 720, 248);
  for (let s = 0; s < 4; s++) {
    const ny = 40 + s * 170;
    for (let k = 0; k < 5; k++) p.fill(30, ny + k * 11, 500, 1, 90);
    p.fill(30, ny + 5 * 11, 200, 1, 90);
    for (let x = 40; x < 500; x += 23) p.box(x, ny + 80, 9, 9, 30);
    for (let k = 0; k < 5; k++) p.fill(30, ny + 100 + k * 11, 500, 1, 90);
  }
  check('five-line only 556x720', p, { tabs: 0, notation: 8, marks: 0 });
  check('five-line only at 4x', upscale(p, 4), { tabs: 0, notation: 8, marks: 0 });
}

for (const { name, got, expected } of stress) console.log(name.padEnd(32), JSON.stringify(got), JSON.stringify(got) === JSON.stringify(expected) ? 'ok' : `expected ${JSON.stringify(expected)}`);
for (const { name, got, expected } of stress) assert.deepEqual(got, expected, name);

// 13. Grouping: a split line inside a staff, strays of weaker strength, and nothing invented from five lines.
{
  const split = groupStaves([334, 370, 406, 436, 447, 474, 510]);
  assert.equal(split.tabs.length, 1, 'six-line staff found around a split line');
  assert.ok(split.tabs[0].every((y, k) => Math.abs(y - (334 + k * 35.5)) < 6));
  const many = [334, 370, 406, [436, 447], 474, 510, 782, 814, 850, [878, 886, 895], 922, 957].flat();
  assert.equal(groupStaves(many).tabs.length, 2);
  assert.equal(groupStaves([100, 113, 126, 139, 152]).tabs.length, 0);
  assert.equal(groupStaves([100, 113, 126, 139, 152]).notation, 1);
  const weak = [100, 113, 126, 139, 152].map((y) => ({ y, strength: 100 })).concat({ y: 165, strength: 25 });
  assert.equal(groupStaves(weak).tabs.length, 0, 'a much weaker sixth line does not turn notation into tab');
}

// 14. Two-digit frets printed with a wide gap between the digits are one mark, not two numbers.
{
  const p = makeBuf(700, 240);
  for (let k = 0; k < 6; k++) p.fill(40, 60 + k * 20, 620, 1, 0);
  p.fill(150, 111, 3, 18, 0);
  p.fill(158, 111, 10, 18, 0);
  assert.equal(analysePage(p).marks.length, 1, 'two digits 5 px apart on a 20 px staff');
}

// 15. Readings must agree, and a wide mark is never a single digit.
{
  const read = (text, confidence = 95) => ({ text, confidence });
  const narrow = { width: 9, height: 22 };
  const wide = { width: 18, height: 22 };
  assert.equal(agreeFret([read('7'), read('7')], narrow), 7);
  assert.equal(agreeFret([read('7'), read('', 0)], narrow), 7);
  assert.equal(agreeFret([read('7'), read('1')], narrow), null, 'disagreement stays unread');
  assert.equal(agreeFret([read('2'), read('2')], wide), null, '22 read as 2 is refused');
  assert.equal(agreeFret([read('2'), read('22')], wide), 22);
  assert.equal(agreeFret([read('12', 60), read('12', 74)], wide), null, 'confidence floor is unchanged');
}

// 16. Skew is still found on faint lines and on tinted, noisy paper.
for (const [bg, ink] of [[246, 232], [233, 200]]) {
  const p = paper(900, 600, bg);
  const slope = Math.tan((-0.9 * Math.PI) / 180);
  for (let k = 0; k < 6; k++) for (let x = 40; x < 860; x++) p.fill(x, Math.round(250 + k * 20 + (x - 450) * slope), 1, 1, ink);
  const degrees = (estimateSkew(noisy(p, 3)) * 180) / Math.PI;
  assert.ok(Math.abs(degrees - 0.9) <= 0.15, `skew on paper ${bg}: ${degrees}`);
}

console.log('OK: tab image checks passed (baseline + 7 earlier stress cases + whole-page failure modes)');
