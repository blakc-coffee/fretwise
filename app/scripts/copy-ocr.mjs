// Copies the OCR worker, engine and language data into public/ocr, so the app never fetches them from a CDN.
import { cpSync, mkdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const out = new URL('public/ocr/', root);
mkdirSync(out, { recursive: true });
for (const path of [
  'tesseract.js/dist/worker.min.js',
  'tesseract.js-core/tesseract-core-lstm.wasm.js',
  'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
]) cpSync(new URL(`node_modules/${path}`, root), new URL(path.split('/').at(-1), out));

cpSync(new URL('node_modules/tesseract.js/LICENSE.md', root), new URL('TESSERACT-JS-LICENSE.md', out));
cpSync(new URL('node_modules/tesseract.js-core/LICENSE', root), new URL('TESSERACT-CORE-LICENSE.txt', out));
cpSync(new URL('node_modules/@tesseract.js-data/eng/package.json', root), new URL('ENG-DATA-PACKAGE.json', out));
