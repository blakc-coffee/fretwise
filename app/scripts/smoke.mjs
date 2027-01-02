// Headless Edge smoke test against the production build. Run `npm run build` first.
// The parts are independent and run two at a time (more browsers than that starve each other into timeouts); `node scripts/smoke.mjs stage` runs just one.
// `timing` measures main-thread blocking and `feel` samples animation frames, so each runs alone after the others.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';
import { chromium } from 'playwright-core';
import * as alphaTab from '@coderline/alphatab';
import { makeLongMidi, makeMidi } from './make-midi.mjs';
import { skins } from './smoke-skins.mjs';

const shots = fileURLToPath(new URL('../../shots/', import.meta.url));
mkdirSync(shots, { recursive: true });
const PORTS = { stage: 4179, panels: 4180, offline: 4181, skins: 4182, timing: 4183, lessons: 4184, feel: 4185 };
const part = process.argv[2];
if (!part) {
  const run = (name) => new Promise((done) => {
    const began = Date.now();
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), name]);
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => {
      console.log(`[${name}] ${Math.round((Date.now() - began) / 1000)} s\n${out.trimEnd()}`);
      done({ name, code, passed: Number(out.match(/PASS (\d+) checks/)?.[1] ?? 0) });
    });
  });
  const started = Date.now();
  const queue = ['stage', 'panels', 'offline', 'lessons', 'skins'];
  const results = [];
  await Promise.all([1, 2].map(async () => {
    while (queue.length) results.push(await run(queue.shift()));
  }));
  results.push(await run('timing'), await run('feel'));
  const failed = results.filter((r) => r.code !== 0 || !r.passed).map((r) => r.name);
  const total = results.reduce((n, r) => n + r.passed, 0);
  console.log(failed.length ? `FAILED: ${failed.join(', ')}` : `PASS ${total} checks in ${results.length} parts, ${Math.round((Date.now() - started) / 1000)} s`);
  process.exit(failed.length ? 1 : 0);
}
const port = PORTS[part];
if (!port) throw new Error(`Unknown part ${part}: use ${Object.keys(PORTS).join(', ')}`);
/** Add one key to shots/smoke_metrics.json. */
const record = (key, value) => {
  const file = `${shots}smoke_metrics.json`;
  writeFileSync(file, JSON.stringify({ ...(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}), [key]: value }, null, 2));
};
const server = await preview({ preview: { port, strictPort: true }, logLevel: 'warn' });
const url = `http://127.0.0.1:${port}/`;
// The original exercises, which most checks below use, are only offered in practice mode.
const practice = `${url}?practice=1`;
const browser = await chromium.launch({ channel: 'msedge', args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
// The older checks run with service workers blocked; Playwright announces that as a warning.
const BLOCKED = 'Service Worker registration blocked by Playwright';
const errors = [];
const external = [];
let passed = 0;
const ok = (name) => (passed++, console.log('  ok', name));

try {
  const open = async (width, height, start = practice) => {
    const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
    await context.route('**/*', (r) => (r.request().url().startsWith(url) ? r.continue() : (external.push(r.request().url()), r.abort())));
    const page = await context.newPage();
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && m.text() !== BLOCKED && errors.push(`${width}px ${m.type()}: ${m.text()}`));
    page.on('pageerror', (e) => errors.push(`${width}px pageerror: ${e.message}`));
    await page.goto(start);
    if (start !== practice) return page;
    await page.getByTestId('play').filter({ hasText: 'Play' }).waitFor({ timeout: 60000 });
    // The Tab drawer is closed here: its score must still have rendered.
    await page.locator('.tab svg').first().waitFor({ state: 'attached' });
    return page;
  };
  const chord = async (page) => [await page.getByTestId('current-chord').textContent(), await page.getByTestId('next-chord').textContent()];
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const count = (page, id) => page.getByTestId(id).count();
  const song = async (page, id) => {
    await page.getByTestId('open-library').click();
    await page.getByTestId(`song-${id}`).click();
    await page.getByTestId('drawer-library').waitFor({ state: 'hidden' });
  };
  /** The view and tool buttons sit in the top bar menu, which closes after each choice. */
  const openMenu = async (page) => {
    const button = page.getByTestId('open-menu');
    if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
  };
  const panel = async (page, id) => {
    if (id !== 'library') await openMenu(page);
    await page.getByTestId(`open-${id}`).click();
  };
  const shut = (page, id) => page.getByTestId(`close-${id}`).click();
  /** Canvas pixels and timeline position, to prove something moved. */
  const frameOf = (page) => page.evaluate(() => ({ pixels: document.querySelector('[data-testid="highway"]').toDataURL(), at: Number(document.querySelector('[data-testid="scrub"]').value) }));
  const dots = (page) => page.getByTestId('dot').evaluateAll((els) => els.map((e) => e.dataset.pos).sort());

  const parts = {
    async stage() {
      // Normal startup: nothing is loaded, the library is open and playback cannot start.
      const fresh = await open(390, 844, url);
      const cards = fresh.getByTestId('song-card');
      await cards.first().waitFor();
      assert.deepEqual(await cards.evaluateAll((all) => all.map((c) => `${c.firstChild.textContent} / ${c.querySelector('small').textContent}`)), [
        'Under the Bridge / Red Hot Chili Peppers',
        'Wonderwall / Oasis',
        'Creep / Radiohead',
        'Forget Her / Jeff Buckley',
        'Wish You Were Here / Pink Floyd',
      ]);
      assert.equal(await fresh.locator('[data-testid^="song-0-"], [data-testid^="song-1-"]').count(), 0, 'no bundled exercises');
      const play = fresh.getByTestId('play');
      assert.equal(await play.textContent(), 'No song loaded');
      await shut(fresh, 'library');
      await fresh.locator('.topbar .brand').click();
      await fresh.keyboard.press('Space');
      await fresh.waitForTimeout(500);
      assert.equal(await play.isDisabled(), true);
      assert.equal(await play.textContent(), 'No song loaded');
      assert.equal(await fresh.getByTestId('scrub').inputValue(), '0');
      assert.equal(await overflow(fresh), 0);
      await fresh.getByTestId('empty').getByRole('button').click();
      ok('normal startup is empty, lists five song cards and cannot play');

      // A card opens the file picker and loads whatever file is supplied; this one is a neutral test pattern.
      const [chooser] = await Promise.all([fresh.waitForEvent('filechooser'), fresh.getByRole('button', { name: /^Creep/ }).click()]);
      await chooser.setFiles({ name: 'test-pattern.alphatex', mimeType: 'text/plain', buffer: Buffer.from('\\tempo 90\n.\n3.6.4 2.5.4 0.4.4 0.3.4') });
      await fresh.getByRole('heading', { name: 'Creep' }).waitFor();
      assert.match(await fresh.getByTestId('song-kind').textContent(), /Radiohead · your file test-pattern\.alphatex/);
      await play.filter({ hasText: 'Play' }).waitFor({ timeout: 60000 });

      // Themes: the choice reaches the highway canvas and survives a reload.
      await openMenu(fresh);
      assert.equal(await fresh.getByTestId('theme-amber').getAttribute('aria-pressed'), 'true', 'Classic Amber is the default');
      assert.equal(await overflow(fresh), 0, 'overflow with the menu open');
      await fresh.getByTestId('theme-teal').click();
      await fresh.locator('[data-testid="highway"][data-rendered-theme="teal"]').waitFor();
      assert.equal(await fresh.getByTestId('highway').evaluate((c) => {
        const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
        for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200 && data[i + 1] - data[i] > 80) return true;
        return false;
      }), true, 'the rendered highway uses the teal accent');
      await fresh.reload();
      await openMenu(fresh);
      assert.equal(await fresh.getByTestId('theme-teal').getAttribute('aria-pressed'), 'true', 'theme persists');
      assert.equal(await fresh.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()), '#65ebd5');
      ok('theme choice recolours the highway and survives a reload');

      await fresh.context().close();
      ok('a song card imports the supplied tab and enables Play');

      const page = await open(1440, 1000);
      ok('1440px loads and the SoundFont is ready');

      // The featured original demo, with every drawer closed.
      assert.equal(await page.getByTestId('song-0-evening-bridge').getAttribute('aria-current'), 'true');
      assert.equal(await page.getByRole('heading', { level: 1 }).textContent(), 'Evening Bridge (Original)');
      assert.equal(await page.getByTestId('song-kind').textContent(), 'Original demo');
      assert.equal(await page.locator('.drawer.is-open').count(), 0);
      for (const id of ['library', 'tab', 'midi', 'create']) assert.equal(await page.getByTestId(`drawer-${id}`).isVisible(), false, `${id} starts closed`);
      assert.equal(await page.locator('.legend').isVisible(), false);
      assert.deepEqual(await chord(page), ['G', 'Em7']);
      const finger = await page.locator('.stage .finger').first().evaluate((t) => ({ text: t.textContent, size: t.getBoundingClientRect().height, dot: getComputedStyle(t.previousElementSibling).fill }));
      assert.match(finger.text, /^[1-4T]$/);
      assert.ok(finger.size >= 24, `finger numeral ${finger.size}px tall`);
      assert.equal(finger.dot, 'rgb(255, 241, 217)');
      await page.screenshot({ path: `${shots}desktop_stage_3d.png` });
      ok('featured original demo loads with large bone-white finger dots and closed drawers');

      // Real movement during Play.
      const idle = await frameOf(page);
      assert.equal(idle.at, 0);
      await page.getByTestId('play').click();
      await page.waitForFunction(() => Number(document.querySelector('[data-testid="scrub"]').value) > 0);
      await page.waitForTimeout(600);
      const t0 = await frameOf(page);
      await page.screenshot({ path: `${shots}desktop_stage_playing_t0.png` });
      await page.waitForTimeout(700);
      const t1 = await frameOf(page);
      await page.screenshot({ path: `${shots}desktop_stage_playing_t1.png` });
      assert.ok(t1.at > t0.at, `timeline moved ${t0.at} -> ${t1.at}`);
      assert.notEqual(t1.pixels, t0.pixels, 'highway redrew');
      ok(`play moves the timeline and highway (ticks ${t0.at} -> ${t1.at})`);

      // The highway interpolates: count distinct canvas frames over about half a second.
      const smooth = await page.evaluate(async () => {
        const canvas = document.querySelector('[data-testid="highway"]');
        const seen = new Set();
        let frames = 0;
        const start = performance.now();
        while (performance.now() - start < 500) {
          await new Promise(requestAnimationFrame);
          frames++;
          seen.add(canvas.toDataURL());
        }
        return { frames, distinct: seen.size };
      });
      assert.ok(smooth.distinct >= smooth.frames * 0.8, `canvas changed on ${smooth.distinct} of ${smooth.frames} frames`);
      await page.getByTestId('play').click();
      await page.getByTestId('play').filter({ hasText: 'Play' }).waitFor();
      await page.waitForTimeout(300);
      const paused = await frameOf(page);
      await page.waitForTimeout(400);
      assert.equal((await frameOf(page)).pixels, paused.pixels, 'still when paused');
      ok(`highway changes on ${smooth.distinct}/${smooth.frames} animation frames while playing, holds still when paused`);

      // Scrub, then walk the demo: its techniques and pluck motion all appear.
      const seen0 = new Set();
      await page.getByTestId('scrub').fill('0');
      for (let i = 0; i < 80; i++) {
        for (const k of await page.locator('.stage').evaluate((s) => [...s.querySelectorAll('[data-testid="legato"], [data-testid="slide"], .pop, .vibrate, .glide, .draw')].map((e) => e.dataset.kind ?? e.dataset.testid ?? e.getAttribute('class').split(' ').at(-1)))) seen0.add(k);
        await page.getByTestId('next-beat').click();
      }
      for (const k of ['H', 'P', 'slide', 'pop', 'vibrate', 'glide', 'draw']) assert.ok(seen0.has(k), `demo shows ${k}: ${[...seen0]}`);
      ok('demo shows hammer-on, pull-off, slide, pluck vibration and finger pop');

      // 3D, Flat and Reel views at three widths.
      const styleOf = (p, sel) => p.locator(sel).evaluate((e) => getComputedStyle(e).transform);
      for (const [width, height, name] of [[1440, 1000, 'desktop'], [768, 1024, 'tablet'], [390, 844, 'mobile']]) {
        const p = width === 1440 ? page : await open(width, height);
        await song(p, '0-evening-bridge');
        await p.getByTestId('scrub').fill('0');
        for (const mode of ['flat', 'reel', '3d']) {
          await openMenu(p);
          await p.getByTestId(`view-${mode}`).click();
          await p.waitForTimeout(150);
          assert.equal(await overflow(p), 0, `${width}px ${mode} overflow`);
          assert.equal((await styleOf(p, '.neck')) === 'none', mode !== '3d', `${width}px ${mode} tilt`);
          if (mode === 'reel') {
            const box = await p.locator('.frame').boundingBox();
            assert.ok(Math.abs(box.width / box.height - 9 / 16) < 0.02, `${width}px reel is ${box.width}x${box.height}`);
          }
          if (width === 1440 && mode !== '3d') await p.screenshot({ path: `${shots}${mode === 'flat' ? 'desktop_stage_flat' : 'desktop_reel_mode'}.png` });
          if (width !== 1440 && mode === 'reel') await p.screenshot({ path: `${shots}${name}_${width}_reel.png`, fullPage: true });
        }
        if (width !== 1440) await p.screenshot({ path: `${shots}${name}_${width}_stage.png`, fullPage: true });
        if (width !== 1440) await p.context().close();
        ok(`${width}px: 3D, Flat and 9:16 Reel switch cleanly with 0px horizontal overflow`);
      }
      await panel(page, 'tab');
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.tab svg').first().isVisible(), true);
      // Visible is not enough: a stray style once painted every glyph in the score with no fill.
      const inked = () => page.locator('.tab svg text').evaluateAll((all) => all.length > 0 && all.every((e) => getComputedStyle(e).fill !== 'none'));
      assert.equal(await inked(), true, 'score glyphs are filled');
      await page.screenshot({ path: `${shots}desktop_stage_tab_open.png` });
      await page.keyboard.press('Escape');
      assert.equal(await page.getByTestId('drawer-tab').isVisible().then(async (v) => (await page.waitForTimeout(400), page.getByTestId('drawer-tab').isVisible())), false);
      ok('Tab drawer shows the rendered score and closes with Escape');

      // The menu is reachable by keyboard and closes with Escape or a click outside.
      const menuButton = page.getByTestId('open-menu');
      const focused = (locator) => locator.evaluate((e) => e === document.activeElement);
      await openMenu(page);
      await page.keyboard.press('Tab');
      assert.equal(await focused(page.getByTestId('view-3d')), true, 'Tab enters the menu');
      await page.keyboard.press('Escape');
      assert.equal(await page.getByTestId('view-3d').isVisible(), false, 'Escape closes the menu');
      assert.equal(await focused(menuButton), true, 'Escape returns focus to the menu button');
      await openMenu(page);
      await page.locator('.topbar .brand').click();
      assert.equal(await page.getByTestId('view-3d').isVisible(), false, 'a click outside closes the menu');
      ok('top bar menu: keyboard focus, Escape and click outside');

      // Every drawer button stays clickable while another drawer is open.
      for (const id of ['tab', 'library', 'midi', 'create', 'tab']) {
        await panel(page, id);
        assert.equal(await page.locator('.drawer.is-open').getAttribute('data-testid'), `drawer-${id}`);
      }
      ok('drawers switch directly from the top bar');

      // alphaTab draws its logo into the first system of scores over 10 bars, as part of the staff-line path.
      // So: the whole score must be painted and nothing may cover its top. The screenshot shows the logo itself.
      const long = `\\tempo 90\n.\n${Array(16).fill('3.6.4 2.5.4 0.4.4 0.3.4').join(' |\n')}`;
      await page.getByTestId('import').setInputFiles({ name: 'sixteen-bars.alphatex', mimeType: 'text/plain', buffer: Buffer.from(long) });
      await page.getByRole('heading', { name: 'sixteen-bars.alphatex' }).waitFor();
      await panel(page, 'tab');
      await page.waitForTimeout(1500);
      assert.equal(await page.locator('.tab svg :is(path, rect, text)').evaluateAll((all) => all.length > 0 && all.every((e) => getComputedStyle(e).fill !== 'none' || e.hasAttribute('fill'))), true);
      assert.deepEqual(await page.locator('.tab').evaluate((tab) => {
        const r = tab.getBoundingClientRect();
        const covered = [];
        for (let x = 0.03; x < 1; x += 0.047) for (let y = 4; y < 200; y += 14) {
          const hit = document.elementFromPoint(r.x + r.width * x, r.y + y);
          if (!hit?.closest('.tab')) covered.push([x, y, hit?.className]);
        }
        return covered;
      }), [], 'nothing covers the first system');
      await page.screenshot({ path: `${shots}desktop_stage_tab_logo.png` });
      await shut(page, 'tab');
      ok('16-bar score: painted, first system (where alphaTab puts its logo) uncovered');

    },

    async lessons() {
      const page = await open(1440, 1000);
      await song(page, '1-open-chords');
      assert.deepEqual(await chord(page), ['Am', 'C']);
      assert.deepEqual(await dots(page), ['1:1:1', '2:2:3', '3:2:2']);
      assert.equal(await count(page, 'barre'), 0);
      assert.ok((await count(page, 'ghost')) > 0, 'upcoming positions shown');
      assert.equal(await overflow(page), 0);
      await page.screenshot({ path: `${shots}desktop_chord.png` });
      ok('Am chord: current/next, finger dots, dashed preview');

      await page.getByTestId('next-chord-btn').click();
      assert.deepEqual(await chord(page), ['C', 'G']);
      ok('chord step moves Am/C to C/G');

      await song(page, '2-barre');
      assert.deepEqual(await chord(page), ['F', 'C']);
      assert.equal(await count(page, 'barre'), 1);
      await page.screenshot({ path: `${shots}desktop_barre.png` });
      ok('F shows the connected barre bar');

      const x = () => page.locator('[data-pos="3:2:2"] circle, [data-pos="4:3:3"] circle').first().getAttribute('cx').then(Number);
      const before = await x();
      const width = await page.getByTestId('fretboard').evaluate((s) => s.viewBox.baseVal.width);
      await page.getByTestId('left').check();
      assert.equal(await x(), width - before);
      await page.screenshot({ path: `${shots}desktop_left_handed.png` });
      await page.getByTestId('left').uncheck();
      ok('left-handed view mirrors the neck');

      await song(page, '3-strumming');
      assert.deepEqual(await chord(page), ['G', 'Em']);
      assert.equal((await page.locator('.strum').first().locator('li').allTextContents()).join(''), '↓down↓down↑up↑up↓down↑up');
      ok('strumming preset shows D D U U D U');

      await song(page, '4-riff');
      let slides = 0;
      for (let i = 0; i < 8 && !slides; i++) {
        slides = await count(page, 'slide');
        if (!slides) await page.getByTestId('next-beat').click();
      }
      assert.equal(slides, 1);
      await page.screenshot({ path: `${shots}desktop_slide.png` });
      ok('riff shows a slide arrow');

      await song(page, '5-fingerstyle');
      assert.deepEqual(await chord(page), ['C', 'Am']);
      assert.match(await page.locator('.strum').first().textContent(), /pimamima/);
      await song(page, '6-play-along');
      assert.deepEqual(await chord(page), ['Am', 'F']);
      ok('fingerstyle and play-along presets');

      // Real playback: the tick has to advance through chords, and a pair loop has to stay inside them.
      await song(page, '1-open-chords');
      await page.getByTestId('speed').fill('1.25');
      await page.getByTestId('loop').selectOption('pair');
      await page.getByTestId('play').click();
      const seen = [];
      for (let i = 0; i < 75; i++) {
        const c = (await chord(page))[0];
        if (seen.at(-1) !== c) seen.push(c);
        await page.waitForTimeout(150);
      }
      assert.ok((await count(page, 'glow')) > 0, 'a string glows during playback');
      await page.getByTestId('play').click();
      assert.deepEqual([...new Set(seen)].sort(), ['Am', 'C'], `pair loop visited ${seen}`);
      assert.ok(seen.length >= 3, `loop should wrap, saw ${seen}`);
      ok(`playback advances and loops the chord pair (${seen.join(' ')})`);
      await page.getByTestId('loop').selectOption('all');

      // Imports: a Guitar Pro 7 file generated here, a bad file, then an unsupported type.
      const settings = new alphaTab.Settings();
      const importer = new alphaTab.importer.AlphaTexImporter();
      importer.initFromString(readFileSync(new URL('../src/presets/2-barre.alphatex', import.meta.url), 'utf8'), settings);
      const gp = new alphaTab.exporter.Gp7Exporter().export(importer.readScore(), settings);
      await page.getByTestId('import').setInputFiles({ name: 'roundtrip.gp', mimeType: 'application/octet-stream', buffer: Buffer.from(gp) });
      await page.getByRole('heading', { name: 'roundtrip.gp' }).waitFor();
      assert.deepEqual(await chord(page), ['F', 'C']);
      ok('imports a .gp file');
      const xml = `<?xml version="1.0"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>G</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines>${['E2', 'A2', 'D3', 'G3', 'B3', 'E4'].map((n, i) => `<staff-tuning line="${i + 1}"><tuning-step>${n[0]}</tuning-step><tuning-octave>${n[1]}</tuning-octave></staff-tuning>`).join('')}</staff-details></attributes><note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type><notations><technical><string>5</string><fret>3</fret></technical></notations></note></measure></part></score-partwise>`;
      await page.getByTestId('import').setInputFiles({ name: 'one-note.musicxml', mimeType: 'text/xml', buffer: Buffer.from(xml) });
      await page.getByRole('heading', { name: 'one-note.musicxml' }).waitFor();
      assert.deepEqual(await dots(page), ['4:3:1']);
      ok('imports .musicxml with string/fret data');
      await page.getByTestId('import').setInputFiles({ name: 'broken.gp5', mimeType: 'application/octet-stream', buffer: Buffer.from('not a tab') });
      await page.getByRole('alert').filter({ hasText: 'Import failed' }).waitFor();
      await page.getByTestId('import').setInputFiles({ name: 'song.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('x') });
      await page.getByRole('alert').filter({ hasText: 'Unsupported' }).waitFor();
      ok('bad and unsupported files show an error');

      // Text tab: an original exercise, uploaded and then pasted.
      const textTab = readFileSync(new URL('./fixtures/text-tab.txt', import.meta.url), 'utf8');
      await page.getByTestId('import').setInputFiles({ name: 'exercise.txt', mimeType: 'text/plain', buffer: Buffer.from(textTab) });
      await page.getByRole('heading', { name: 'exercise.txt' }).waitFor();
      assert.match(await page.getByTestId('song-kind').textContent(), /original rhythm unknown/);
      assert.deepEqual((await dots(page)).map((d) => d.slice(0, 3)), ['1:1'], 'only supplied positions are drawn');
      assert.equal(await count(page, 'open'), 2);
      await panel(page, 'library');
      await page.getByTestId('text-tab').click();
      await page.getByTestId('text-tab-input').fill(textTab.replace('G|', 'X|'));
      await page.getByTestId('text-tab-open').click();
      await page.getByRole('alert').filter({ hasText: 'no string name' }).waitFor();
      await page.getByTestId('text-tab-bpm').fill('72');
      await page.getByTestId('text-tab-input').fill(textTab);
      await page.getByTestId('text-tab-open').click();
      await page.getByRole('heading', { name: 'Pasted tab.txt' }).waitFor();
      assert.match(await page.locator('.chips').textContent(), /Original rhythm unknown/);
      ok('text tab: upload and paste use only supplied positions and disclose the unknown rhythm');

      // A .mid dropped on the stage gets computed fingering and plays there.
      const dataTransfer = await page.evaluateHandle((bytes) => {
        const d = new DataTransfer();
        d.items.add(new File([new Uint8Array(bytes)], 'dropped.mid', { type: 'audio/midi' }));
        return d;
      }, [...makeMidi({ format: 1 })]);
      await page.dispatchEvent('.app', 'drop', { dataTransfer });
      await page.getByRole('heading', { name: 'dropped.mid' }).waitFor();
      assert.match(await page.getByTestId('song-kind').textContent(), /computed fingering, verify comfort/);
      assert.ok((await count(page, 'dot')) + (await count(page, 'open')) > 0, 'notes are on the neck');
      await page.getByTestId('play').click();
      await page.waitForFunction(() => Number(document.querySelector('[data-testid="scrub"]').value) > 0);
      await page.getByTestId('play').click();
      ok('a dropped .mid lands on the stage with computed fingering and plays');

      // Creator: live preview, save, survive a reload.
      await song(page, '1-open-chords');
      await panel(page, 'create');
      await page.getByLabel('Lesson JSON').fill('{"title":"My two chords","mode":"Custom"}');
      await page.getByRole('textbox', { name: 'alphaTex' }).fill('\\tempo 70\n.\n(0.1 0.2 0.3 2.4 2.5 0.6).1{ch "Em"} | (0.1 1.2 2.3 2.4 0.5).1{ch "Am"}');
      await page.getByRole('heading', { name: 'My two chords' }).waitFor();
      assert.deepEqual(await chord(page), ['Em', 'Am']);
      await page.getByRole('button', { name: 'Save locally' }).click();
      await page.getByText('Saved “My two chords”').waitFor();
      await page.reload();
      await panel(page, 'create');
      await page.getByRole('button', { name: 'My two chords', exact: true }).click();
      assert.deepEqual(await chord(page), ['Em', 'Am']);
      ok('creator previews, saves to IndexedDB and reloads');

      // Keyboard stepping with focus on the page body.
      await shut(page, 'create');
      await page.locator('.topbar .brand').click();
      for (let i = 0; i < 1; i++) await page.keyboard.press('ArrowRight');
      assert.deepEqual(await chord(page), ['Am', 'Em']);
      ok('arrow keys step beats');
    },

    async panels() {
      const page = await open(1440, 1000);
      const mobile = await open(390, 844);
      assert.equal(await overflow(mobile), 0);
      await mobile.screenshot({ path: `${shots}mobile_390.png`, fullPage: true });
      await panel(mobile, 'tab');
      await mobile.waitForTimeout(500);
      await mobile.locator('.tab').screenshot({ path: `${shots}mobile_390_tab.png` });
      assert.equal(await overflow(mobile), 0, 'overflow with tab open');
      await shut(mobile, 'tab');
      for (const id of ['1-open-chords', '2-barre', '3-strumming', '4-riff', '5-fingerstyle', '6-play-along']) {
        await song(mobile, id);
        await mobile.waitForTimeout(400);
        assert.equal(await overflow(mobile), 0, `overflow on ${id}`);
      }
      await panel(mobile, 'create');
      assert.equal(await overflow(mobile), 0, 'overflow with creator open');
      await shut(mobile, 'create');
      ok('390px: no horizontal overflow on any preset or the creator');

      // MIDI / Note Solver drawer, at both widths.
      const solver = async (target, width, shot) => {
        await target.reload();
        await target.getByTestId('play').filter({ hasText: 'Play' }).waitFor({ timeout: 60000 });
        const drawer = target.getByTestId('solver');
        const board = drawer.getByTestId('fretboard');
        const settled = () => target.locator('[data-testid="solver"][data-solving="false"]').waitFor();
        const placed = () => board.getByTestId('dot').evaluateAll((els) => els.map((e) => e.dataset.pos).sort());
        await panel(target, 'midi');
        assert.equal(await drawer.getByTestId('solver-badge').textContent(), 'DP-computed fingering — verify comfort');
        await drawer.getByTestId('solver-solve').click();
        await settled();
        assert.match(await drawer.getByTestId('solver-summary').textContent(), /12 slices/);
        assert.equal(await overflow(target), 0);

        // E5 is fret 12 on the top string: reported in Beginner, solved in Advanced.
        await drawer.getByTestId('solver-text').fill('E5 C3');
        await drawer.getByTestId('solver-solve').click();
        await settled();
        assert.match(await drawer.getByTestId('solver-unplayable').textContent(), /outside frets 0 to 5/);
        await drawer.getByTestId('solver-advanced').click();
        await settled();
        assert.equal(await drawer.getByTestId('solver-unplayable').count(), 0);
        assert.equal(await drawer.getByTestId('solver-advanced').getAttribute('aria-pressed'), 'true');
        assert.equal((await placed()).length, 1);
        await drawer.getByTestId('solver-beginner').click();
        await settled();
        assert.equal(await drawer.getByTestId('solver-unplayable').count(), 1);
        ok(`${width}px: solver drawer, Beginner/Advanced switch, unplayable report`);

        await drawer.getByTestId('solver-file').setInputFiles({ name: 'synthetic.mid', mimeType: 'audio/midi', buffer: Buffer.from(makeMidi({ format: 1 })) });
        await drawer.getByTestId('solver-summary').filter({ hasText: 'synthetic.mid: 8 notes in 3 slices' }).waitFor();
        assert.match(await drawer.getByTestId('solver-summary').textContent(), /1 drum note left out/);
        await drawer.getByTestId('solver-next').click();
        await drawer.getByTestId('solver-next').click();
        assert.equal(await drawer.getByTestId('solver-position').textContent(), '3 / 3');
        assert.equal(await board.getByTestId('barre').count(), 1);
        assert.equal(await board.locator('.barrelabel').textContent(), 'fr 1');
        assert.equal(await drawer.getByTestId('solver-notes').locator('li').count(), 6);
        assert.equal(await overflow(target), 0);
        assert.equal(await drawer.getAttribute('data-engine'), 'worker');
        assert.equal(await drawer.getByTestId('solver-text').inputValue(), '', 'typed notes cleared when a file loads');
        assert.match(await drawer.getByTestId('solver-source').textContent(), /MIDI file synthetic\.mid/);
        await drawer.screenshot({ path: `${shots}${shot}` });
        if (width === 1440) await target.screenshot({ path: `${shots}desktop_stage_dp_open.png` });
        await drawer.getByTestId('solver-prev').click();
        await drawer.getByTestId('solver-prev').click();
        const free = await placed();
        const pin = drawer.getByTestId('solver-pin').first();
        const values = await pin.locator('option').evaluateAll((o) => o.map((x) => x.value).filter(Boolean));
        const other = values.find((v) => !free[0].startsWith(`${Number(v.split(':')[0]) - 1}:`));
        await pin.selectOption(other);
        await settled();
        const [s, f] = other.split(':').map(Number);
        assert.ok((await placed())[0].startsWith(`${s - 1}:${f}:`) || f === 0, 'pinned position is drawn');
        await drawer.getByTestId('solver-play').click();
        await drawer.getByTestId('solver-position').filter({ hasText: '3 / 3' }).waitFor({ timeout: 5000 });
        ok(`${width}px: synthetic .mid parses, F barre drawn, pin and silent play work`);

        await drawer.getByTestId('solver-file').setInputFiles({ name: 'broken.mid', mimeType: 'audio/midi', buffer: Buffer.from('nope') });
        await drawer.getByRole('alert').filter({ hasText: 'Not a MIDI file' }).waitFor();
        assert.equal(await overflow(target), 0);
        await drawer.getByTestId('solver-text').fill('C3 D3');
        await drawer.getByTestId('solver-solve').click();
        await settled();
        assert.match(await drawer.getByTestId('solver-source').textContent(), /Typed notes/);
        ok(`${width}px: bad .mid shows an error, source label follows the input, solve ran in the worker`);
      };
      await solver(page, 1440, 'desktop_dp_solver.png');
      await solver(mobile, 390, 'mobile_390_dp.png');

      // Articulation markers, from an original fixture loaded through the normal import button.
      const techniques = readFileSync(new URL('./fixtures/techniques.alphatex', import.meta.url));
      const marks = async (target, width, shot) => {
        await target.reload();
        await target.getByTestId('play').filter({ hasText: 'Play' }).waitFor({ timeout: 60000 });
        await target.getByTestId('import').setInputFiles({ name: 'techniques.alphatex', mimeType: 'text/plain', buffer: techniques });
        await target.getByRole('heading', { name: 'techniques.alphatex' }).waitFor();
        const stage = target.locator('.stage');
        const board = stage.getByTestId('fretboard');
        const strips = [];
        const seen = [];
        for (let i = 0; i < 10; i++) {
          // On a narrow screen the neck glides to frets 7 to 12 first.
          await target.locator('.neck [data-moving="false"]').waitFor();
          const found = await board.evaluate((svg) => [
            ...[...svg.querySelectorAll('[data-testid="bend"]')].map((e) => `bend ${e.textContent}`),
            ...[...svg.querySelectorAll('[data-testid="legato"]')].map((e) => e.dataset.kind),
            ...[...svg.querySelectorAll('[data-testid="harmonic"]')].map(() => 'harmonic'),
            ...[...svg.querySelectorAll('[data-testid="slide"]')].map(() => 'slide'),
          ]);
          // Nothing may be clipped by the SVG's own viewBox.
          assert.ok(await board.evaluate((svg) => {
            const outer = svg.getBoundingClientRect();
            return [...svg.querySelectorAll('[data-testid="bend"], [data-testid="legato"], [data-testid="harmonic"]')].every((e) => {
              const r = e.getBoundingClientRect();
              return r.top >= outer.top - 1 && r.left >= outer.left - 1 && r.right <= outer.right + 1 && r.bottom <= outer.bottom + 1;
            });
          }), `marker clipped at step ${i}`);
          if (found.length) {
            seen.push(...found);
            strips.push(await board.screenshot({ animations: 'disabled' }));
          }
          await target.getByTestId('next-beat').click();
        }
        assert.deepEqual(seen, ['bend full', 'H', 'P', 'harmonic', 'slide', 'bend ½', 'harmonic']);
        assert.match(await target.locator('.legend').textContent(), /bend.*hammer-on.*harmonic/);
        assert.equal(await overflow(target), 0);
        // Left-handed: the first bend mirrors to the other side of its dot.
        await target.getByTestId('import').setInputFiles({ name: 'techniques.alphatex', mimeType: 'text/plain', buffer: techniques });
        const side = () => board.evaluate((svg) => {
          const bend = svg.querySelector('[data-testid="bend"] path').getBBox();
          return bend.x + bend.width / 2 - svg.querySelector('[data-testid="dot"] circle').cx.baseVal.value;
        });
        await board.getByTestId('bend').waitFor();
        assert.ok((await side()) > 0);
        await target.getByTestId('left').check();
        assert.ok((await side()) < 0);
        strips.push(await board.screenshot({ animations: 'disabled' }));
        await target.getByTestId('left').uncheck();
        // One image with every marked step, so all marker types can be looked at together.
        const sheet = await browser.newPage({ viewport: { width, height: 800 } });
        await sheet.setContent(`<style>body{margin:0;padding:8px;background:#f5f2ea;font:14px system-ui}img{display:block;width:100%;margin-bottom:8px}</style>
          <p>Technique fixture, each step with a marker (last strip: left-handed)</p>${strips.map((b) => `<img src="data:image/png;base64,${b.toString('base64')}">`).join('')}`);
        await sheet.screenshot({ path: `${shots}${shot}`, fullPage: true });
        await sheet.close();
        ok(`${width}px: bend, H, P, harmonic and slide markers, mirrored when left-handed, not clipped`);
      };
      await marks(page, 1440, 'desktop_techniques.png');
      await marks(mobile, 390, 'mobile_390_techniques.png');

      // Practice mode: every lesson must be in the library, plus the demo.
      assert.deepEqual((await page.locator('#drawer-library [data-testid^="song-"]').evaluateAll((o) => o.map((x) => x.dataset.testid.slice(5)))).filter((v) => /^[0-6]-/.test(v)),
        ['0-evening-bridge', '1-open-chords', '2-barre', '3-strumming', '4-riff', '5-fingerstyle', '6-play-along']);
      await song(page, '1-open-chords');
      assert.equal(await page.locator('.stage .ghost circle').first().evaluate((c) => getComputedStyle(c).fill), 'rgb(44, 33, 24)');
      await page.locator('.stage').screenshot({ path: `${shots}ghost_contrast.png` });
      ok('picker lists the demo and all six lessons; dark ghost dots behind white numerals');
    },

    async timing() {
      // How long the page is blocked while a large .mid solves, in the worker and on the main-thread fallback.
      const timings = [];
      const files = [['1,000 slices', makeLongMidi(1000)], ['20,000 single notes', makeLongMidi(20000, { chords: false })]];
      for (const engine of ['worker', 'main']) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
        // Refusing only the solver's worker exercises the fallback; alphaTab keeps its own workers.
        if (engine === 'main') await context.addInitScript(() => {
          const Real = window.Worker;
          window.Worker = class extends Real {
            constructor(u, o) {
              if (String(u).includes('solver.worker')) throw new Error('blocked for test');
              super(u, o);
            }
          };
        });
        const p = await context.newPage();
        p.on('console', (m) => ['error', 'warning'].includes(m.type()) && m.text() !== BLOCKED && errors.push(`${engine} ${m.type()}: ${m.text()}`));
        p.on('pageerror', (e) => errors.push(`${engine} pageerror: ${e.message}`));
        await p.goto(practice);
        await p.getByTestId('play').filter({ hasText: 'Play' }).waitFor({ timeout: 60000 });
        const drawer = p.getByTestId('solver');
        await panel(p, 'midi');
        await drawer.getByTestId('solver-advanced').click();
        for (const [label, buffer] of files) {
          const runs = [];
          for (let run = 0; run < 3; run++) {
            await p.evaluate(() => {
              window.longest = 0;
              window.observer?.disconnect();
              window.observer = new PerformanceObserver((l) => l.getEntries().forEach((e) => (window.longest = Math.max(window.longest, e.duration))));
              window.observer.observe({ type: 'longtask' });
            });
            const name = `long-${buffer.length}-${run}.mid`;
            await drawer.getByTestId('solver-file').setInputFiles({ name, mimeType: 'audio/midi', buffer });
            await drawer.getByTestId('solver-summary').filter({ hasText: name }).waitFor({ timeout: 60000 });
            await p.waitForTimeout(200);
            const solveMs = Number((await drawer.getByTestId('solver-summary').textContent()).match(/solved in (\d+) ms/)[1]);
            runs.push({ blockMs: Math.round(await p.evaluate(() => window.longest)), solveMs });
            assert.equal(await drawer.getAttribute('data-engine'), engine);
          }
          timings.push({ engine, file: label, runs });
          console.log(`     ${engine.padEnd(6)} ${label.padEnd(20)} longest main-thread task / solve ms: ${runs.map((r) => `${r.blockMs}/${r.solveMs}`).join(', ')}`);
        }
        // A newer request must win over one still running.
        await drawer.getByTestId('solver-file').setInputFiles({ name: 'slow.mid', mimeType: 'audio/midi', buffer: files[1][1] });
        await drawer.getByTestId('solver-text').fill('C3 D3 E3');
        await drawer.getByTestId('solver-solve').click();
        await p.locator('[data-testid="solver"][data-solving="false"]').waitFor();
        await p.waitForTimeout(2500);
        assert.match(await drawer.getByTestId('solver-summary').textContent(), /Typed notes: 3 notes/);
        await context.close();
      }
      record('timings', timings);
      ok('large .mid solves in the worker and in the main-thread fallback; a superseded solve is dropped');
    },

    async offline() {
      // Offline: its own context with the service worker allowed. The server is shut down before reloading.
      const pwa = [];
      const barre = readFileSync(new URL('../src/presets/2-barre.alphatex', import.meta.url));
      for (const width of [1440, 390]) {
        const context = await browser.newContext({ viewport: { width, height: 900 } });
        const p = await context.newPage();
        p.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(`pwa ${width} ${m.type()}: ${m.text()}`));
        p.on('pageerror', (e) => errors.push(`pwa ${width} pageerror: ${e.message}`));
        const failed = [];
        context.on('requestfailed', (r) => failed.push(`${r.url()} ${r.failure()?.errorText}`));
        context.on('request', (r) => /^https?:/.test(r.url()) && !r.url().startsWith(url) && external.push(r.url()));
        const supply = async () => {
          await p.getByTestId('import').setInputFiles({ name: 'barre.alphatex', mimeType: 'text/plain', buffer: barre });
          await p.getByTestId('play').filter({ hasText: 'Play' }).waitFor({ timeout: 60000 });
        };
        await p.goto(url);
        await supply();
        await p.evaluate(async () => void (await navigator.serviceWorker.ready));
        await p.waitForFunction(async () => {
          const all = [];
          for (const name of await caches.keys()) all.push(...(await (await caches.open(name)).keys()).map((r) => r.url));
          return all.some((u) => u.includes('/soundfont/')) && all.some((u) => u.includes('/font/'));
        }, null, { polling: 250, timeout: 30000 });
        const manifest = await p.evaluate(async () => {
          const m = await (await fetch('./manifest.webmanifest')).json();
          const sizes = await Promise.all(m.icons.map(async (i) => (await (await fetch(i.src)).arrayBuffer()).byteLength > 0));
          return { name: m.name, display: m.display, iconsOk: sizes.every(Boolean) };
        });
        assert.deepEqual(manifest, { name: 'Fretwise', display: 'standalone', iconsOk: true });
        const stored = await p.evaluate(async () => {
          const out = [];
          for (const name of await caches.keys()) {
            const cache = await caches.open(name);
            const files = [];
            for (const request of await cache.keys()) {
              const body = await (await cache.match(request, { ignoreVary: true })).arrayBuffer();
              files.push({ path: new URL(request.url).pathname, bytes: body.byteLength });
            }
            out.push({ name, entries: files.length, bytes: files.reduce((a, f) => a + f.bytes, 0), files });
          }
          return { caches: out, estimate: (await navigator.storage.estimate()).usage };
        });

        if (width === 390) await new Promise((r) => (server.httpServer.closeAllConnections(), server.httpServer.close(r)));
        await context.setOffline(true);
        const cdp = await context.newCDPSession(p);
        await cdp.send('Network.enable');
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
        failed.length = 0;
        await p.reload();
        await p.getByTestId('empty').waitFor();
        await supply();
        await p.locator('.tab svg').first().waitFor({ state: 'attached' });
        assert.equal(await p.locator('.brand').textContent(), 'Fretwise');
        console.log('     after offline reload: navigator.onLine =', await p.evaluate(() => navigator.onLine), 'controlled =', await p.evaluate(() => !!navigator.serviceWorker.controller));
        // Emulated offline does not carry into the new document's onLine flag, so flip it to test the notice.
        await context.setOffline(false);
        await context.setOffline(true);
        await p.getByTestId('offline').waitFor({ timeout: 5000 });
        assert.deepEqual(await chord(p), ['F', 'C']);
        await p.getByTestId('play').click();
        await p.locator('.stage [data-testid="chordbox"], .strip [data-testid="current-chord"]').first().waitFor();
        await p.waitForFunction(() => document.querySelector('[data-testid="current-chord"]').textContent.includes('C'), null, { timeout: 20000 });
        await p.getByTestId('play').click();
        const drawer = p.getByTestId('solver');
        await panel(p, 'midi');
        await drawer.getByTestId('solver-solve').click();
        await drawer.getByTestId('solver-summary').filter({ hasText: '12 slices' }).waitFor();
        assert.equal(await drawer.getAttribute('data-engine'), 'worker');
        assert.equal(await overflow(p), 0);
        await p.screenshot({ path: `${shots}offline_${width}.png` });
        assert.deepEqual(failed, [], 'no failed requests offline');
        pwa.push({ width, serverStopped: width === 390, ...stored });
        for (const c of stored.caches) console.log(`     ${width}px cache ${c.name}: ${c.entries} entries, ${c.bytes} bytes`);
        ok(`${width}px: offline reload${width === 390 ? ' with the server stopped' : ''} starts empty, opens a supplied tab, plays and solves; 0 failed requests`);
        await context.close();
      }
      record('pwa', pwa);

      {
        // Reduced motion: the highway steps from note to note and CSS animation is off.
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
        const p = await context.newPage();
        p.on('console', (m) => ['error', 'warning'].includes(m.type()) && m.text() !== BLOCKED && errors.push(`reduced ${m.type()}: ${m.text()}`));
        // The service worker shutdown test above stopped the server; start it again for this one.
        const again = await preview({ preview: { port, strictPort: true }, logLevel: 'warn' });
        await p.goto(practice);
        await p.getByTestId('play').filter({ hasText: 'Play' }).waitFor({ timeout: 60000 });
        await p.getByTestId('play').click();
        await p.waitForFunction(() => Number(document.querySelector('[data-testid="scrub"]').value) > 0);
        const distinct = await p.evaluate(async () => {
          const canvas = document.querySelector('[data-testid="highway"]');
          const seen = new Set();
          const start = performance.now();
          while (performance.now() - start < 1000) {
            await new Promise(requestAnimationFrame);
            seen.add(canvas.toDataURL());
          }
          return seen.size;
        });
        assert.ok(distinct <= 5, `reduced motion drew ${distinct} different frames in 1 s`);
        assert.equal(await p.locator('.stage .string').first().evaluate((e) => getComputedStyle(e).animationName), 'none');
        await context.close();
        await new Promise((r) => (again.httpServer.closeAllConnections(), again.httpServer.close(r)));
        ok(`reduced motion: highway steps (${distinct} frames in 1 s), CSS animation off`);
      }
    },

    // Strings, picked chords, slides and the clean guitar.
    async feel() {
      const tab = [
        'Quiet harbour, an original exercise', 'BPM 88', '',
        '   Am              C               G               Em',
        'e|-----------0---|-----------0---|-----------3---|-----------0---|',
        'B|-------1-------|-------1-------|-------0-------|-------0-------|',
        'G|-----2---2---2-|-----0---0---0-|-----0---0---0-|-----0---0---0-|',
        'D|---2-----------|---2-----------|---0-----------|---2-----------|',
        'A|-0-------------|-3-------------|---------------|---------------|',
        'E|---------------|---------------|-3-------------|-0-------------|', '',
        'e|---------------|',
        'B|-5/8---8\\5-----|',
        'G|-------------7-|',
        'D|---------------|',
        'A|---------------|',
        'E|---------------|',
      ].join('\n');
      // What the page tells the synthesizer, to see the program changes.
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
      await context.route('**/*', (r) => (r.request().url().startsWith(url) ? r.continue() : (external.push(r.request().url()), r.abort())));
      await context.addInitScript(() => {
        window.sent = [];
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (m, ...rest) {
          if (/program/i.test(m?.cmd ?? '')) window.sent.push(m);
          return post.call(this, m, ...rest);
        };
      });
      const page = await context.newPage();
      page.on('console', (m) => ['error', 'warning'].includes(m.type()) && m.text() !== BLOCKED && errors.push(`feel ${m.type()}: ${m.text()}`));
      page.on('pageerror', (e) => errors.push(`feel pageerror: ${e.message}`));
      await page.goto(url);
      await page.getByTestId('text-tab').click();
      await page.getByTestId('text-tab-input').fill(tab);
      assert.equal(await page.getByTestId('text-tab-bpm').inputValue(), '88', 'the tempo in the text fills the field');
      await page.getByTestId('text-tab-open').click();
      await page.getByRole('heading', { name: 'Pasted tab.txt' }).waitFor();
      await page.getByTestId('play').filter({ hasText: 'Play' }).waitFor({ timeout: 60000 });
      assert.match(await page.locator('.bpm').textContent(), /88 BPM/);
      assert.deepEqual(await chord(page), ['Am', 'C']);
      const next = () => page.getByTestId('next-beat').click();
      const resting = () => page.getByTestId('resting').evaluateAll((els) => els.map((e) => e.dataset.pos.slice(0, 3)).sort());
      await next();
      assert.deepEqual((await dots(page)).map((d) => d.slice(0, 3)), ['3:2'], 'only the played note is a full dot');
      await next();
      assert.ok((await resting()).includes('3:2'), 'the hand stays on the bar\'s other notes');
      await next();
      await page.waitForTimeout(700);
      await page.screenshot({ path: `${shots}gf6_arpeggio_chords.png` });
      ok('pasted tab: tempo and chord names from the text, NOW and NEXT, hand stays in view');

      // Every animation frame of one pluck: ends fixed, middle moving smoothly, straight again after 450 ms.
      const pluck = await page.evaluate(async () => {
        document.querySelector('[data-testid="scrub"]').focus();
        document.querySelector('[data-testid="next-chord-btn"]').click();
        const frames = [];
        const start = performance.now();
        while (performance.now() - start < 800) {
          await new Promise(requestAnimationFrame);
          const path = document.querySelector('.neck .vibrate .string');
          if (!path) continue;
          const total = path.getTotalLength();
          const points = Array.from({ length: 41 }, (_, k) => path.getPointAtLength((total * k) / 40));
          frames.push({ t: performance.now() - start, d: path.getAttribute('d'), y: points.map((p) => p.y), x: [points[0].x, points[40].x], transform: getComputedStyle(path).transform });
        }
        return frames;
      });
      const rest = pluck.at(-1);
      const base = rest.y[0];
      const swing = pluck.map((f) => ({ t: f.t, by: Math.max(...f.y.map((y) => Math.abs(y - base))) }));
      const largest = Math.max(...swing.map((v) => v.by));
      assert.ok(pluck.every((f) => Math.abs(f.y[0] - base) < 0.01 && Math.abs(f.y[40] - base) < 0.01 && f.transform === 'none'), 'both ends stay put');
      assert.ok(pluck.every((f) => Math.abs(f.x[0] - rest.x[0]) < 0.01 && Math.abs(f.x[1] - rest.x[1]) < 0.01));
      assert.ok(largest > 4 && largest < 16, `largest swing ${largest}`);
      assert.ok(new Set(pluck.map((f) => f.d)).size > 10, 'a new curve on most frames');
      assert.ok(swing.filter((v) => v.t > 560).every((v) => v.by < 0.01), 'straight again');
      const late = Math.max(...swing.filter((v) => v.t > 300).map((v) => v.by));
      assert.ok(late < largest * 0.35, `damped: ${late} of ${largest}`);
      const moving = swing.filter((v) => v.by >= 0.01).at(-1).t;
      record('string', { frames: pluck.length, curves: new Set(pluck.map((f) => f.d)).size, largestSwing: Number(largest.toFixed(2)), stillAfterMs: Math.round(moving) });
      ok(`string bow: ends fixed, largest swing ${largest.toFixed(1)} units, still after ${Math.round(moving)} ms`);

      // The skin picks the clean guitar while the tab names none.
      const programs = () => page.evaluate(() => window.sent.map((m) => m.program));
      await page.waitForFunction(() => window.sent.length > 0);
      assert.equal((await programs()).at(-1), 27);
      await openMenu(page);
      await page.getByTestId('skin-acoustic').click();
      await page.waitForFunction(() => window.sent.at(-1).program === 25);
      await openMenu(page);
      await page.getByTestId('skin-electric').click();
      await page.waitForFunction(() => window.sent.at(-1).program === 27);
      ok('text tab plays a clean electric or steel acoustic program, following the skin');

      for (let i = 0; i < 40 && !(await count(page, 'slide')); i++) await next();
      assert.equal(await page.getByTestId('slide').getAttribute('data-dir'), 'right');
      assert.match(await page.getByTestId('slide').textContent(), /5 → 8/);
      assert.equal(await count(page, 'slide-landing'), 1);
      const glide = await page.evaluate(() => {
        const g = document.querySelector('.glide');
        const [a] = g.getAnimations();
        a.pause();
        const at = (t) => ((a.currentTime = t), g.getBoundingClientRect().x + g.getBoundingClientRect().width / 2);
        const land = document.querySelector('[data-testid="slide-landing"]').getBoundingClientRect();
        const out = { from: at(0), to: at(485), land: land.x + land.width / 2 };
        a.currentTime = 280;
        return out;
      });
      assert.ok(glide.to > glide.from && Math.abs(glide.to - glide.land) < 3, `finger lands on the ringed fret: ${JSON.stringify(glide)}`);
      await page.screenshot({ path: `${shots}gf6_slide.png` });
      ok('slide: track, travelling finger and ringed landing fret');

      for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(300);
        assert.equal(await overflow(page), 0, `${width}px`);
        if (width < 1440) await page.screenshot({ path: `${shots}gf6_slide_${width}.png` });
      }
      ok('0px overflow at 1440, 768 and 390 with chords and a slide on screen');
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const still = await page.evaluate(async () => {
        document.querySelector('[data-testid="next-beat"]').click();
        const seen = new Set();
        for (let k = 0; k < 12; k++) {
          await new Promise(requestAnimationFrame);
          for (const p of document.querySelectorAll('.neck .string')) seen.add(p.getBBox().height);
        }
        return [...seen];
      });
      assert.deepEqual(still, [0], 'strings stay straight');
      ok('reduced motion: strings stay straight');

      // A screenshot takes longer than the motion lasts, so stop the page's clock on a real frame near the widest swing.
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.getByTestId('scrub').fill('0');
      await page.waitForTimeout(700);
      const height = () => page.evaluate(() => document.querySelector('.neck .vibrate .string')?.getBBox().height ?? 0);
      // The string asks for its next frame right after drawing one, so refusing that request keeps the drawn curve.
      await page.evaluate(() => {
        const ask = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = (f) => ((document.querySelector('.neck .vibrate .string')?.getBBox().height ?? 0) > 5 ? 0 : ask(f));
        document.querySelector('[data-testid="next-beat"]').click();
      });
      await page.waitForTimeout(600);
      assert.ok((await height()) > 5, 'caught in motion');
      await page.locator('.stage').screenshot({ path: `${shots}gf6_smooth_string.png` });
      await context.close();
    },

    async skins() {
      await skins({ open, openMenu, panel, shut, song, overflow, dots, count, ok, shots, url });
    },
  };
  await parts[part]();

  assert.deepEqual(external, [], 'no requests may leave this machine');
  assert.deepEqual(errors, []);
  ok('0 console errors or warnings, 0 external requests');
  console.log(`PASS ${passed} checks`);
} catch (e) {
  console.log(errors.join('\n'));
  console.error(e.stack ?? e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
  if (server.httpServer.listening) await new Promise((r) => server.httpServer.close(r));
}
