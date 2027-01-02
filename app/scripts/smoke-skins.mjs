// The `skins` part of smoke.mjs: guitar skins, dot labels, chord finder and the moving fret window.
import assert from 'node:assert/strict';

const WIDTHS = [[1440, 900], [768, 1024], [390, 844]];
const tex = (body) => ({ mimeType: 'text/plain', buffer: Buffer.from(`\\tempo 100\n.\n${body}`) });
// Original patterns: open position, then up the neck to frets 7 to 15, then back.
const CLIMB = tex('3.6.4 2.5.4 0.4.4 3.5.4 | 7.4.4 9.4.4 7.3.4 9.3.4 | 10.2.4 12.2.4 12.1.4 15.1.4 | 1.2.4 3.2.4 0.1.4 3.1.4');
const CAPO = { ...tex(''), buffer: Buffer.from('\\capo 2\n\\tempo 100\n.\n(3.6 2.5 0.4 0.3 0.2 3.1).1 | (12.3{nh} 0.6).1') };

export async function skins({ open, openMenu, song, panel, shut, overflow, dots, count, ok, shots }) {
  const choose = async (page, id) => {
    await openMenu(page);
    await page.getByTestId(id).click();
  };
  const load = async (page, name, file) => {
    await page.getByTestId('import').setInputFiles({ name, ...file });
    await page.getByRole('heading', { name }).waitFor();
  };
  const texts = (page) => page.locator('.neck [data-testid="dot"]').evaluateAll((all) => all.map((e) => `${e.dataset.pos.split(':').slice(0, 2).join(':')}=${e.dataset.label}`).sort());
  const drawn = (page) => page.locator('.neck .finger').allTextContents().then((t) => t.sort());
  const skin = (page) => page.evaluate(() => ({ id: document.documentElement.dataset.skin, pickup: getComputedStyle(document.querySelector('.neck .pickup')).display !== 'none', rosette: getComputedStyle(document.querySelector('.neck .rosette')).display !== 'none' }));

  const page = await open(1440, 900);
  assert.deepEqual(await skin(page), { id: 'electric', pickup: true, rosette: false });
  assert.equal(await page.getByTestId('fretboard').first().getAttribute('data-labels'), 'finger');
  await song(page, '1-open-chords');
  await page.screenshot({ path: `${shots}gf5b_electric_finger.png` });

  // White dots against the wood, for every skin, theme and view. WCAG contrast, from the painted colours.
  const contrast = () => page.evaluate(() => {
    const g = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    const luminance = (colour) => {
      g.fillStyle = colour;
      g.fillRect(0, 0, 1, 1);
      const [r, gr, b] = [...g.getImageData(0, 0, 1, 1).data].map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * gr + 0.0722 * b;
    };
    const dot = luminance(getComputedStyle(document.querySelector('.neck .dot')).fill);
    const ink = luminance(getComputedStyle(document.querySelector('.neck .finger')).fill);
    const wood = Math.max(...[...document.querySelectorAll('.neck linearGradient')[0].children].map((s) => luminance(getComputedStyle(s).stopColor)));
    return { wood: (dot + 0.05) / (wood + 0.05), ink: (dot + 0.05) / (ink + 0.05) };
  });
  const looks = new Set();
  for (const id of ['acoustic', 'electric']) {
    await choose(page, `skin-${id}`);
    assert.deepEqual(await skin(page), { id, pickup: id === 'electric', rosette: id === 'acoustic' });
    let worst = { wood: Infinity, ink: Infinity };
    for (const theme of ['teal', 'violet', 'graphite', 'amber']) {
      await choose(page, `theme-${theme}`);
      const c = await contrast();
      worst = { wood: Math.min(worst.wood, c.wood), ink: Math.min(worst.ink, c.ink) };
      looks.add(await page.evaluate(() => getComputedStyle(document.querySelectorAll('.neck linearGradient')[0].children[1]).stopColor));
      for (const mode of ['flat', 'reel', '3d']) {
        await choose(page, `view-${mode}`);
        assert.equal(await overflow(page), 0, `${id} ${theme} ${mode}`);
      }
    }
    assert.ok(worst.wood >= 4.5 && worst.ink >= 7, `${id} contrast ${JSON.stringify(worst)}`);
    console.log(`     ${id}: lowest dot-to-wood contrast ${worst.wood.toFixed(2)}:1, number-to-dot ${worst.ink.toFixed(2)}:1 over 4 themes`);
  }
  assert.equal(looks.size, 8, 'every skin and theme pair has its own wood');
  ok('Electric and Acoustic work in 3 views and 4 themes, with readable white dots');

  // Dot labels. Am: frets 1, 2, 2 on B, G, D are C, A, E.
  assert.deepEqual(await drawn(page), ['1', '2', '3']);
  await choose(page, 'label-fret');
  assert.deepEqual(await texts(page), ['1:1=1', '2:2=2', '3:2=2']);
  assert.deepEqual(await drawn(page), ['1', '2', '2']);
  await page.locator('[data-testid="highway"][data-labels="fret"]').waitFor();
  await choose(page, 'skin-acoustic');
  await page.screenshot({ path: `${shots}gf5b_acoustic_fret.png` });
  await page.reload();
  await page.getByTestId('play').filter({ hasText: 'Play' }).waitFor({ timeout: 60000 });
  assert.equal((await skin(page)).id, 'acoustic', 'skin persists');
  assert.equal(await page.getByTestId('fretboard').first().getAttribute('data-labels'), 'fret', 'labels persist');
  await openMenu(page);
  assert.equal(await page.getByTestId('skin-acoustic').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByTestId('label-fret').getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  await choose(page, 'label-note');
  await choose(page, 'skin-electric');
  await song(page, '2-barre');
  assert.deepEqual(await drawn(page), ['A', 'C', 'C', 'F', 'F', 'F'], 'each string under the F barre is named');
  await page.screenshot({ path: `${shots}gf5b_note_labels.png` });
  await load(page, 'capo.alphatex', CAPO);
  assert.deepEqual(await texts(page), ['0:3=A', '4:2=C#', '5:3=A'], 'a capo raises the names');
  assert.deepEqual((await page.getByTestId('open-label').allTextContents()).sort(), ['A', 'C#', 'E']);
  await choose(page, 'label-finger');
  assert.equal(await count(page, 'open-label'), 0);
  ok('Finger, Fret and Note dots, on barres and with a capo; skin and labels survive a reload');

  // The moving window. Every note played must be on the neck, and the neck must glide rather than jump.
  for (const [width, height] of WIDTHS) {
    const p = width === 1440 ? page : await open(width, height);
    await load(p, 'climb.alphatex', CLIMB);
    const board = p.locator('.neck [data-testid="fretboard"]');
    const span = width === 390 ? 7 : 12;
    const starts = [];
    let firstMove = 0;
    let smallest = Infinity;
    const sizes = new Set();
    for (let i = 0; i < 16; i++) {
      await p.locator('.neck [data-moving="false"]').waitFor();
      const s = await board.evaluate((e) => ({ first: Number(e.dataset.first), last: Number(e.dataset.last), marks: e.querySelectorAll('.dot.lit, .open.lit').length, dot: (38 * e.getBoundingClientRect().width) / e.viewBox.baseVal.width }));
      assert.equal(s.last - s.first, span);
      assert.equal(s.marks, 1, `${width}px step ${i}: the note is on the neck`);
      smallest = Math.min(smallest, s.dot);
      sizes.add(Math.round(s.dot));
      if (starts.at(-1) !== s.first) {
        if (starts.length === 1) firstMove = i;
        starts.push(s.first);
      }
      assert.equal(await overflow(p), 0);
      if (i === 11 && width === 1440) await p.screenshot({ path: `${shots}gf5b_high_frets.png` });
      if (i === 11 && width === 390) await p.screenshot({ path: `${shots}gf5b_mobile_390_high_frets.png` });
      if (i < 15) await p.getByTestId('next-beat').click();
    }
    assert.equal(starts[0], 0);
    assert.equal(starts.at(-1), 0);
    assert.ok(starts.length >= 3 && starts.length <= 5, `window starts ${starts}`);
    assert.ok(smallest >= (width === 390 ? 20 : 26), `smallest dot ${smallest}px`);
    // Sample the first glide while the song is really playing, starting one quarter note before it.
    await p.getByTestId('scrub').fill(String((firstMove - 1) * 960));
    await p.locator('.neck [data-moving="false"]').waitFor();
    await p.getByTestId('play').click();
    const path = await board.evaluate(async (e) => {
      const seen = [];
      const until = performance.now() + 7000;
      while (performance.now() < until) {
        await new Promise(requestAnimationFrame);
        const wire = [...e.querySelectorAll('.fretnum')].map((t) => [Number(t.textContent), Number(t.getAttribute('x'))]);
        if (!wire.length) continue;
        const at = wire[0][0] - (wire[0][1] - 78) / 76 - 0.5;
        if (seen.at(-1) !== at) seen.push(at);
        if (seen.length > 5 && e.dataset.moving === 'false') break;
      }
      return seen;
    });
    await p.getByTestId('play').click();
    const jumps = path.slice(1).map((v, k) => Math.abs(v - path[k]));
    assert.ok(path.length >= 8, `${path.length} positions in the glide`);
    assert.ok(path.slice(1).every((v, k) => v >= path[k] - 1e-9), 'the glide never turns back');
    assert.ok(Math.max(...jumps) < Math.abs(path.at(-1) - path[0]) * 0.6, `biggest jump ${Math.max(...jumps)}`);
    console.log(`     ${width}px: window starts ${starts.join(' > ')} (${span} frets), ${path.length} positions in one glide, dots ${[...sizes].join('/')} px wide`);
    // Manual views still win over the song.
    await panel(p, 'tab');
    for (const v of ['0-5', '0-12', '0-15', '5-15', 'auto']) {
      await p.getByTestId('fret-view').selectOption(v);
      const s = await board.evaluate((e) => `${e.dataset.first}-${e.dataset.last}`);
      if (v !== 'auto') assert.equal(s, v);
      assert.equal(await overflow(p), 0, `${width}px ${v}`);
    }
    await shut(p, 'tab');
    if (width !== 1440) await p.context().close();
    ok(`${width}px: the fret window follows the song and glides; manual fret views work; 0px overflow`);
  }

  // Chord finder: with a song, then with nothing loaded.
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const p = width === 1440 ? page : await open(width, height);
    if (width === 1440) await song(p, '1-open-chords');
    await panel(p, 'tab');
    await p.getByTestId('chord-finder').click();
    const input = p.getByTestId('finder-input');
    await input.fill('H7');
    await p.getByTestId('finder-none').waitFor();
    await input.fill('Cadd9');
    assert.equal(await p.getByTestId('found-chord').textContent(), 'Cadd9');
    assert.match(await p.getByTestId('finder-notes').textContent(), /C E G D/);
    await input.fill('f#m');
    assert.equal(await p.getByTestId('found-chord').textContent(), 'F#m');
    assert.deepEqual((await p.getByTestId('finder-positions').locator('li').allTextContents()).map((t) => t.replace(/^.*?(fret|open|do)/, '$1')),
      ['fret 2, finger 1', 'fret 4, finger 3', 'fret 4, finger 4', 'fret 2, finger 1', 'fret 2, finger 1', 'fret 2, finger 1']);
    assert.equal(await overflow(p), 0);
    await p.waitForTimeout(300);
    if (width === 1440) await p.screenshot({ path: `${shots}gf5b_chord_finder.png` });
    else await p.screenshot({ path: `${shots}gf5b_mobile_390_finder.png` });
    await p.getByTestId('finder-show').click();
    assert.match(await p.getByTestId('previewing').textContent(), /F#m/);
    assert.deepEqual((await dots(p)).filter((d) => !d.startsWith('undefined')), ['0:2:1', '1:2:1', '2:2:1', '3:4:4', '4:4:3', '5:2:1']);
    assert.equal(await p.locator('.neck').getByTestId('barre').count(), 1);
    assert.equal(await overflow(p), 0);
    await p.getByTestId('drawer-tab').waitFor({ state: 'hidden' });
    if (width === 1440) await p.screenshot({ path: `${shots}gf5b_finder_on_neck.png` });
    await p.getByTestId('previewing').getByRole('button').click();
    assert.equal(await count(p, 'previewing'), 0);
    // A second preview gives way as soon as the song moves.
    await panel(p, 'tab');
    await p.getByTestId('finder-show').click();
    await p.getByTestId('next-beat').click();
    assert.equal(await count(p, 'previewing'), 0);
    if (width === 390) {
      await p.screenshot({ path: `${shots}gf5b_mobile_390.png`, fullPage: true });
      await p.context().close();
    }
    ok(`${width}px: chord finder shows Cadd9 and F#m and puts F#m on the neck`);
  }
  const empty = await open(390, 844, new URL('/', page.url()).href);
  await shut(empty, 'library');
  await panel(empty, 'tab');
  await empty.getByTestId('chord-finder').click();
  await empty.getByTestId('finder-input').fill('Bb');
  await empty.getByTestId('finder-show').click();
  assert.equal(await empty.locator('.neck').getByTestId('fretboard').count(), 1);
  assert.equal(await count(empty, 'empty'), 0);
  await empty.getByTestId('previewing').getByRole('button').click();
  assert.equal(await count(empty, 'empty'), 1);
  await empty.context().close();
  ok('the finder also works with no song loaded');

  // A chord name from outside the ten built-in shapes gets a diagram, and the neck shows only notes the song plays.
  await load(page, 'names.alphatex', tex('(2.5 4.4 2.3 3.2 2.1).1{ch "Bm7"} | (0.6 2.5 0.4 1.3 0.2 0.1).1{ch "E7"} | 14.1.1{ch "Amaj7"}'));
  const names = [];
  for (let i = 0; i < 3; i++) {
    await page.locator('.neck [data-moving="false"]').waitFor();
    names.push(`${await page.getByTestId('current-chord').textContent()} ${await page.locator('.strip .chordbox').first().locator('svg').count()} ${(await dots(page)).filter((d) => d.startsWith('0:14')).length}`);
    await page.getByTestId('next-chord-btn').click();
  }
  assert.deepEqual(names, ['Bm7 1 0', 'E7 1 0', 'Amaj7 1 1']);
  ok('Bm7, E7 and Amaj7 in a song draw their diagrams');
}
