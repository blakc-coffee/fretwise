// Real OCR in headless Edge on invented pictures drawn here. Run `npm run build` first.
// Counts per printed fret: hit (right), ? (left for the user), WRONG (accepted but incorrect), miss (no mark).
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from 'playwright-core';

const server = await preview({ preview: { port: 4182, strictPort: true }, logLevel: 'warn' });
const url = 'http://127.0.0.1:4182/';
const browser = await chromium.launch({ channel: 'msedge' });
const errors = [];
const external = [];
const STRINGS = [0, 2, 4, 1, 3, 5, 2, 0, 3, 1, 4];

try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await context.route('**/*', (r) => (r.request().url().startsWith(url) ? r.continue() : (external.push(r.request().url()), r.abort())));
  const page = await context.newPage();
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !m.text().startsWith('Service Worker registration blocked') && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.getByTestId('tab-image').click();
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const status = page.getByTestId('tab-image-status');

  const picture = async (spec) => Buffer.from(await page.evaluate(({ frets, font, ink, gap, tilt, staffLines, strings, line }) => {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 240;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 640, 240);
    g.translate(320, 120);
    g.rotate((tilt * Math.PI) / 180);
    g.translate(-320, -120);
    g.fillStyle = line;
    for (let k = 0; k < staffLines; k++) g.fillRect(30, 60 + k * gap, 580, 1);
    g.font = font;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = ink;
    const step = 480 / Math.max(1, frets.length - 1);
    frets.forEach((fret, i) => g.fillText(String(fret), 90 + i * step, 61.5 + strings[i] * gap));
    return c.toDataURL('image/png').split(',')[1];
  }, { line: '#bcbcbc', staffLines: 6, strings: STRINGS, tilt: -0.9, ink: '#222', gap: 18, ...spec }), 'base64');

  const upload = async (name, buffer) => {
    // The same status element is reused, so wait for it to leave the previous result first.
    await page.getByTestId('tab-image-file').setInputFiles({ name, mimeType: 'image/png', buffer });
    await page.waitForFunction(() => /Six-line|Five-line|could not/.test(document.querySelector('[data-testid="tab-image-status"]')?.textContent ?? ''), null, { timeout: 60000 });
    return status.textContent();
  };

  /** Uploads, reads, and lines the text box's tokens up against the printed frets, left to right. */
  const read = async (spec) => {
    const found = await upload('invented.png', await picture(spec));
    const marks = Number(/Marks on strings: (\d+)/.exec(found)?.[1] ?? 0);
    const tally = { hit: 0, unread: [], wrong: [], miss: 0 };
    if (!marks) return { ...tally, miss: spec.frets.length, marks, found };
    await page.getByTestId('tab-image-read').click();
    const box = page.getByTestId('tab-image-text');
    await box.waitFor({ timeout: 120000 });
    const tokens = (await box.inputValue()).split('\n').flatMap((row, string) => [...row.slice(2).matchAll(/\d+|\?/g)].map((m) => ({ string: string % 7, at: m.index, text: m[0] })));
    tokens.sort((a, b) => a.at - b.at);
    spec.frets.forEach((fret, i) => {
      // One mark per column, so the i-th token belongs to the i-th printed number when the counts match.
      const token = tokens.length === spec.frets.length ? tokens[i] : undefined;
      if (!token || token.string !== STRINGS[i]) tally.miss++;
      else if (token.text === '?') tally.unread.push(fret);
      else if (Number(token.text) === fret) tally.hit++;
      else tally.wrong.push(`${fret}->${token.text}`);
    });
    return { ...tally, marks, found };
  };

  const report = async (title, specs) => {
    const sum = { printed: 0, hit: 0, unread: [], wrong: [], miss: 0 };
    for (const spec of specs) {
      const r = await read(spec);
      sum.printed += spec.frets.length;
      sum.hit += r.hit;
      sum.miss += r.miss;
      sum.unread.push(...r.unread);
      sum.wrong.push(...r.wrong);
      if (r.miss) console.log(`     structure differs: ${spec.font} printed ${spec.frets.length}, marks ${r.marks}`);
    }
    console.log(`${title}: printed ${sum.printed}, hit ${sum.hit}, ? ${sum.unread.length} [${sum.unread}], WRONG ${sum.wrong.length} [${sum.wrong}], miss ${sum.miss}`);
    assert.equal(await overflow(), 0, '390px overflow');
    return sum;
  };

  const main = [0, 2, 3, 5, 7, 10, 12, 15];
  const a = await report('tilted faint grey, Arial 16px', [{ frets: main, font: '16px Arial' }]);
  const b = await report('same with 22, three sizes', [16, 13, 20].map((size) => ({ frets: [...main, 22], font: `${size}px Arial`, gap: size + 2 })));
  // Fonts, inks and numbers that played no part in choosing the settings.
  const held = [];
  for (const font of ['16px Verdana', '17px "Times New Roman"', '16px "Courier New"', 'bold 15px Arial', '15px "Segoe UI"', '16px Georgia']) {
    for (const ink of ['#111', '#777']) held.push({ frets: [1, 4, 6, 8, 9, 11, 14, 17, 19, 20, 24], font, ink, tilt: 0.6 }, { frets: [13, 16, 18, 21, 23, 1, 10, 4, 22], font, ink, tilt: 0 });
  }
  const c = await report('held-out fonts and numbers', held);

  const black = ['16px Arial', '16px Verdana', '16px "Courier New"', 'bold 15px Arial'].flatMap((font) => [
    { frets: [1, 4, 6, 8, 9, 11, 14, 17, 19, 20, 24], font, line: '#000', ink: '#000', tilt: 0 },
    { frets: [13, 16, 18, 21, 23, 1, 10, 4, 22], font, line: '#444', ink: '#111', tilt: 0.6 },
  ]);
  const d = await report('dark lines', black);

  const notation = await upload('notation.png', await picture({ frets: [], font: '16px Arial', staffLines: 5, ink: '#222' }));
  console.log('five-line only:', notation);
  assert.match(notation, /No six-line tab.*Five-line staves skipped: 1\./);
  assert.equal(await page.getByTestId('tab-image-read').count(), 0);
  assert.equal(await overflow(), 0, '390px overflow');

  console.log(`console errors or warnings: ${errors.length}, external requests: ${external.length}, 390px overflow: 0px`);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  // The first two sets must stay perfect. The others record known limits, printed above, and do not fail the run.
  for (const r of [a, b]) assert.deepEqual([r.hit, r.wrong.length], [r.printed, 0]);
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
