// Runs Tesseract.js in one Web Worker. Every asset comes from this app's own /ocr folder (scripts/copy-ocr.mjs).
import { agreeFret, analysePage, estimateSkew, type Page } from '../music/tabImage.ts';

const MAX_BYTES = 8 * 1024 * 1024;
const DIGIT_HEIGHT = 48;
const PADDING = 20;

interface OcrWorker {
  setParameters(values: Record<string, string>): Promise<unknown>;
  recognize(image: HTMLCanvasElement): Promise<{ data: { text: string; confidence: number } }>;
  terminate(): Promise<unknown>;
}
/** `scale` is working pixels per original pixel. */
export interface Scan { canvas: HTMLCanvasElement; page: Page; scale: number }

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = 'high';
  return { canvas, context };
}

/** Decodes a picture to greyscale and finds its tab lines. OCR is not loaded here. */
export async function scanImage(file: File): Promise<Scan> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Choose a PNG, JPEG or WebP picture.');
  if (file.size > MAX_BYTES) throw new Error('The picture is larger than 8 MB.');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(4, 2400 / bitmap.width, Math.sqrt(12e6 / (bitmap.width * bitmap.height)));
  const { canvas, context } = makeCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const toGray = (ctx: CanvasRenderingContext2D, w: number, h: number, invert?: boolean) => {
    const image = ctx.getImageData(0, 0, w, h);
    const gray = new Uint8Array(w * h);
    let dark = 0;
    for (let i = 0; i < gray.length; i++) {
      gray[i] = image.data[i * 4] * 0.3 + image.data[i * 4 + 1] * 0.59 + image.data[i * 4 + 2] * 0.11;
      if (gray[i] < 110) dark++;
    }
    // Light print on a dark page is inverted, so everything after this deals with dark ink only.
    const flip = invert ?? dark > gray.length / 2;
    for (let i = 0; i < gray.length; i++) {
      if (flip) gray[i] = 255 - gray[i];
      image.data.fill(gray[i], i * 4, i * 4 + 3);
    }
    ctx.putImageData(image, 0, 0);
    return { gray, flip };
  };
  let { gray } = toGray(context, canvas.width, canvas.height);
  const angle = estimateSkew({ data: gray, width: canvas.width, height: canvas.height });
  if (angle) {
    const deskewed = makeCanvas(canvas.width, canvas.height);
    deskewed.context.translate(canvas.width / 2, canvas.height / 2);
    deskewed.context.rotate(angle);
    deskewed.context.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
    deskewed.context.setTransform(1, 0, 0, 1, 0, 0);
    context.drawImage(deskewed.canvas, 0, 0);
    ({ gray } = toGray(context, canvas.width, canvas.height, false));
  }
  return { canvas, scale, page: analysePage({ data: gray, width: canvas.width, height: canvas.height }) };
}

/** Reads each mark on its own, so its string and x position are already known. Sets `fret` only on confident results. */
export async function readMarks({ canvas, page }: Scan, signal: AbortSignal, progress: (done: number, total: number) => void) {
  signal.throwIfAborted();
  for (const mark of page.marks) mark.fret = null;
  // Tesseract.js leaves promises pending after terminate() or a failed load, so waits are raced against this one.
  let stop!: (reason: unknown) => void;
  const stopped = new Promise<never>((_, reject) => (stop = reject));
  stopped.catch(() => {});
  signal.addEventListener('abort', () => stop(signal.reason), { once: true });

  // Marks much wider than a two-digit fret are usually joined by a tie: they stay unread for the user.
  const marks = page.marks.filter((m) => m.width <= page.staves[m.staff].spacing * 1.9);
  const tesseract = (await import('tesseract.js')) as any;
  const createWorker = tesseract.createWorker ?? tesseract.default.createWorker;
  const assets = new URL(`${import.meta.env.BASE_URL}ocr`, document.baseURI).href;
  const starting: Promise<OcrWorker> = createWorker('eng', 1, {
    workerPath: `${assets}/worker.min.js`,
    corePath: assets,
    langPath: assets,
    workerBlobURL: false,
    cacheMethod: 'none',
    errorHandler: (e: unknown) => stop(new Error(String(e))),
  });
  try {
    const worker = await Promise.race([starting, stopped]);
    // Each mark is read twice, as a single character and as a single word (page segmentation modes 10 and 8).
    // Either mode alone can drop a digit with high confidence, so agreeFret() compares them.
    const crops = marks.map((mark) => {
      // A little extra at each side: the thin tips of glyphs such as 4 can fall just outside the mark.
      const margin = Math.round(mark.height * 0.1);
      const width = Math.round(((mark.width + 2 * margin) * DIGIT_HEIGHT) / mark.height);
      const crop = makeCanvas(width + PADDING * 2, DIGIT_HEIGHT + PADDING * 2);
      crop.context.drawImage(canvas, mark.x - margin, mark.y, mark.width + 2 * margin, mark.height, PADDING, PADDING, width, DIGIT_HEIGHT);
      // Stretch contrast for OCR, then erase the staff line where no glyph passes through it.
      const img = crop.context.getImageData(0, 0, crop.canvas.width, crop.canvas.height);
      const cw = crop.canvas.width;
      const ch = crop.canvas.height;
      const vals = img.data;
      let minV = 255;
      let maxV = 0;
      for (let p = 0; p < vals.length; p += 4) {
        if (vals[p] < minV) minV = vals[p];
        if (vals[p] > maxV) maxV = vals[p];
      }
      const span = Math.max(1, maxV - minV);
      // A soft stretch keeps the anti-aliased edges that a hard threshold throws away on faint print.
      for (let p = 0; p < vals.length; p += 4) {
        const v = Math.min(255, Math.round(((vals[p] - minV) / span) * (255 * 255) / 200));
        vals[p] = vals[p + 1] = vals[p + 2] = v;
      }
      const midY = Math.round(ch / 2);
      const halfBand = Math.max(2, Math.round(DIGIT_HEIGHT * 0.03));
      // The line's own shade, seen just beside the mark. Only pixels about that light are erased, so a darker
      // stroke crossing the line, such as the waist of an 8 or the bar of a 4, stays.
      let lineShade = 255;
      const source = canvas.getContext('2d')!;
      for (const x of [Math.max(0, mark.x - margin - 4), mark.x + mark.width + margin + 1]) {
        const beside = source.getImageData(x, mark.y + Math.floor(mark.height * 0.35), 3, Math.ceil(mark.height * 0.3)).data;
        for (let p = 0; p < beside.length; p += 4) lineShade = Math.min(lineShade, beside[p]);
      }
      const eraseFrom = Math.max(0, Math.min(255, ((lineShade - minV) / span) * ((255 * 255) / 200))) - 30;
      for (let x = PADDING; x < cw - PADDING; x++) {
        const above = vals[((midY - halfBand - 2) * cw + x) * 4];
        const below = vals[((midY + halfBand + 2) * cw + x) * 4];
        if (above > 200 && below > 200) {
          for (let y = midY - halfBand; y <= midY + halfBand; y++) {
            const p = (y * cw + x) * 4;
            if (vals[p] >= eraseFrom) vals[p] = vals[p + 1] = vals[p + 2] = 255;
          }
        }
      }
      crop.context.putImageData(img, 0, 0);
      return crop.canvas;
    });
    const reads: { text: string; confidence: number }[][] = marks.map(() => []);
    let done = 0;
    for (const psm of ['10', '8']) {
      // Parentheses are allowed so "(0)" is seen as such instead of being misread as a number.
      const values = { tessedit_char_whitelist: '0123456789()', tessedit_pageseg_mode: psm, user_defined_dpi: '300' };
      await Promise.race([worker.setParameters(values), stopped]);
      for (const [i, crop] of crops.entries()) {
        const { data } = await Promise.race([worker.recognize(crop), stopped]);
        reads[i].push(data);
        progress(Math.ceil(++done / 2), marks.length);
      }
    }
    // Set together at the end, so a stopped reading leaves no half-checked numbers behind.
    for (const [i, mark] of marks.entries()) mark.fret = agreeFret(reads[i], mark);
  } finally {
    // Also covers a stop while the worker is still starting.
    void starting.then((worker) => worker.terminate(), () => {});
  }
}
