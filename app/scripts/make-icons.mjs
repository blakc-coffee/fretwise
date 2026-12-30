// Renders public/icon.svg to the PNG sizes the manifest lists, on a canvas in the installed Edge.
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const svg = readFileSync(new URL('../public/icon.svg', import.meta.url), 'utf8');
const browser = await chromium.launch({ channel: 'msedge' });
try {
  const page = await browser.newPage();
  for (const size of [192, 512]) {
    const data = await page.evaluate(async ([svg, size]) => {
      const img = new Image();
      img.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
      await img.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
      canvas.getContext('2d').drawImage(img, 0, 0, size, size);
      return canvas.toDataURL('image/png').split(',')[1];
    }, [svg, size]);
    writeFileSync(new URL(`../public/icon-${size}.png`, import.meta.url), Buffer.from(data, 'base64'));
  }
} finally {
  await browser.close();
}
