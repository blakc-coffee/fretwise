// Finds six-line tab staves and the marks on them in a greyscale page. Geometry only: lib/tabOcr.ts reads the digits.
export const STRING_NAMES = ['e', 'B', 'G', 'D', 'A', 'E'];
/** Below this OCR confidence (0 to 100) a mark is shown as "?" for the user to fill in. */
const MIN_CONFIDENCE = 75;
const OPEN_STRINGS = [64, 59, 55, 50, 45, 40]; // high e to low E, MIDI
const FLATS = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'];

export interface Gray { data: ArrayLike<number>; width: number; height: number }
export interface Staff { lines: number[]; spacing: number; left: number; right: number; bars: number[] }
/** One printed mark on a string. `string` is 1 (high) to 6 (low); `fret` is null until it is read with confidence. */
export interface Mark { staff: number; string: number; x: number; y: number; width: number; height: number; fret: number | null }
export interface Page { staves: Staff[]; marks: Mark[]; notation: number; unclear: number }

/** Integral image over a greyscale buffer so local-mean masks run in O(width * height). */
function integral({ data, width, height }: Gray): Uint32Array {
  const stride = width + 1;
  const sums = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += data[y * width + x];
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + row;
    }
  }
  return sums;
}

/** Binary mask where pixels are darker than the surrounding mean by both ratio and absolute floor. */
function adaptiveMask(gray: Gray, sums: Uint32Array, ratio: number, minDrop: number): Uint8Array {
  const { data, width, height } = gray;
  const r = Math.max(8, Math.round(width / 40));
  const stride = width + 1;
  const ink = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - r) * stride;
    const bottom = Math.min(height, y + r + 1) * stride;
    const rows = (bottom - top) / stride;
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width, x + r + 1);
      const mean = (sums[bottom + x1] - sums[bottom + x0] - sums[top + x1] + sums[top + x0]) / (rows * (x1 - x0));
      const v = data[y * width + x];
      if (v < mean * ratio && mean - v >= minDrop) ink[y * width + x] = 1;
    }
  }
  return ink;
}

/** Running mean of each row over a few pixels either side. */
function smoothRows({ data, width, height }: Gray): Uint8Array {
  const r = Math.max(2, Math.round(width / 500));
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    let count = 0;
    for (let x = 0; x < r && x < width; x++, count++) sum += data[row + x];
    for (let x = 0; x < width; x++) {
      if (x + r < width) { sum += data[row + x + r]; count++; }
      if (x - r - 1 >= 0) { sum -= data[row + x - r - 1]; count--; }
      out[row + x] = sum / count;
    }
  }
  return out;
}

/** A level drop this large (0 to 255) below the background on both sides counts as part of a line. */
const LINE_DROP = 5;

/**
 * How far each pixel sits below the paper on BOTH sides of it, measured across rows. Being relative to the
 * neighbouring rows, it works on white, grey or tinted paper, and is zero inside solid blocks and on their edges.
 * Two samples per side keep it working when lines are thick or close together. Pixels are first averaged along
 * the row, which leaves horizontal lines alone and takes most of the paper and compression noise out.
 */
function rowDrop(gray: Gray): Uint8Array {
  const { width, height } = gray;
  const data = smoothRows(gray);
  const far = Math.max(3, Math.round(height / 350));
  const near = Math.ceil(far / 2);
  const drop = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const above = Math.max(0, y - far) * width;
    const above2 = Math.max(0, y - near) * width;
    const below = Math.min(height - 1, y + far) * width;
    const below2 = Math.min(height - 1, y + near) * width;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const paper = Math.min(Math.max(data[above + x], data[above2 + x]), Math.max(data[below + x], data[below2 + x]));
      const d = paper - data[row + x];
      if (d > 0) drop[row + x] = d;
    }
  }
  return drop;
}

/** Coarse deskew estimator (±2.5°) using vertical centres of thin lines across sampled columns. */
export function estimateSkew(gray: Gray): number {
  const { width, height } = gray;
  const drop = rowDrop(gray);
  const maxThick = Math.max(4, Math.min(Math.round(height / 90), Math.round(width / 90)));
  const cols = Math.min(width, 200);
  const stepX = Math.max(1, Math.floor(width / cols));
  const raw: [number, number][] = [];
  // Requiring the pixel two columns on as well keeps paper noise out.
  const lineAt = (x: number, y: number) => drop[y * width + x] >= LINE_DROP && drop[y * width + Math.min(width - 1, x + 2)] >= LINE_DROP;
  for (let x = Math.floor(stepX / 2); x < width; x += stepX) {
    for (let y = 1; y < height - 1; y++) {
      if (!lineAt(x, y)) continue;
      const from = y;
      while (y + 1 < height && lineAt(x, y + 1)) y++;
      if (y - from + 1 <= maxThick) raw.push([x - width / 2, (from + y) / 2]);
    }
  }
  if (raw.length < 40) return 0;
  // Cap sampled points for speed and bucket vertically at ~1/300 of height so 1 px jitter fuses cleanly.
  const stride = Math.max(1, Math.ceil(raw.length / 3000));
  const pts = stride === 1 ? raw : raw.filter((_, i) => i % stride === 0);
  const binSize = Math.max(1, height / 600);
  const histLen = Math.ceil(height / binSize) + 128;
  const hist = new Uint32Array(histLen);
  const scoreFor = (deg: number) => {
    const s = Math.sin((deg * Math.PI) / 180);
    hist.fill(0);
    for (const [cx, y] of pts) {
      const bin = Math.round((y + cx * s) / binSize) + 64;
      if (bin >= 0 && bin < histLen) hist[bin]++;
    }
    let score = 0;
    for (let i = 0; i < histLen; i++) score += hist[i] * hist[i];
    return score;
  };
  let best = 0;
  let bestScore = -1;
  const search = (from: number, to: number, step: number) => {
    for (let deg = from; deg <= to + 0.001; deg += step) {
      const score = scoreFor(deg);
      if (score > bestScore) { bestScore = score; best = deg; }
    }
  };
  search(-2.5, 2.5, 0.25);
  search(best - 0.2, best + 0.2, 0.05);
  return Math.abs(best) >= 0.17 && bestScore > scoreFor(0) * 1.08 ? (best * Math.PI) / 180 : 0;
}

export interface Line { y: number; strength: number }

/**
 * Rows where a thin line runs across enough of the page, or of its left or right part, so that short and
 * slightly curved staves survive. `strength` grows with both the length and the darkness of the line.
 */
function findLines(drop: Uint8Array, width: number, height: number): Line[] {
  const tilt = Math.max(1, Math.round(width / 1200));
  const minRun = Math.max(8, Math.round(width * 0.012));
  const strips = [
    { from: 0, to: width, cover: 0.4 },
    { from: 0, to: Math.round(width * 0.55), cover: 0.5 },
    { from: Math.round(width * 0.45), to: width, cover: 0.5 },
  ];
  const covered = new Uint32Array(width + 1);
  const found = new Uint8Array(height);
  const weight = new Float64Array(height);
  const own = new Float64Array(height);
  const soft = new Uint8Array(width);
  for (let y = 0; y < height; y++) {
    // A pixel counts if it or a neighbour a row or so away drops, which absorbs a little leftover tilt.
    soft.fill(0);
    for (let d = -tilt; d <= tilt; d++) {
      if (y + d < 0 || y + d >= height) continue;
      const row = (y + d) * width;
      for (let x = 0; x < width; x++) if (drop[row + x] > soft[x]) soft[x] = drop[row + x];
    }
    // Only long runs count (bridging pinholes), so text, lyrics and crossing diagonals do not.
    covered.fill(0);
    let start = -1;
    let end = -1;
    for (let x = 0; x <= width + 3; x++) {
      if (x < width && soft[x] >= LINE_DROP) {
        if (start < 0) start = x;
        end = x;
      } else if (start >= 0 && (x - end > 3 || x >= width + 3)) {
        if (end - start + 1 >= minRun) covered.fill(1, start + 1, end + 2);
        start = -1;
      }
    }
    for (let x = 1; x <= width; x++) covered[x] += covered[x - 1];
    if (!strips.some(({ from, to, cover }) => covered[to] - covered[from] >= (to - from) * cover)) continue;
    found[y] = 1;
    for (let x = 0; x < width; x++) {
      if (covered[x + 1] === covered[x]) continue;
      weight[y] += Math.min(60, soft[x]);
      own[y] += Math.min(60, drop[y * width + x]);
    }
  }
  const raw: Line[] = [];
  for (let y = 0; y < height; y++) {
    let sum = 0;
    let moment = 0;
    let strength = 0;
    for (; y < height && found[y]; y++) {
      sum += own[y];
      moment += own[y] * y;
      strength = Math.max(strength, weight[y]);
    }
    if (sum) raw.push({ y: moment / sum, strength });
  }
  // Double edges (JPEG ringing, slight tilt) collapse into one line at the weighted centre.
  const apart = Math.max(3, width / 400);
  const lines: Line[] = [];
  for (const line of raw) {
    const last = lines.at(-1);
    if (last && line.y - last.y < apart) {
      const total = last.strength + line.strength;
      last.y = (last.y * last.strength + line.y * line.strength) / total;
      last.strength = Math.max(last.strength, line.strength);
    } else lines.push({ ...line });
  }
  return lines;
}

interface Group { from: number; to: number; ys: number[]; score: number }

/**
 * Picks evenly spaced sets of lines: six are tab, five are standard notation. A set may step over a few
 * stray lines inside it, and sets never overlap. Plain numbers are treated as equally strong lines.
 */
export function groupStaves(input: (number | Line)[]) {
  const lines = input.map((l) => (typeof l === 'number' ? { y: l, strength: 1 } : l));
  const n = lines.length;
  const groups: Group[] = [];
  for (const size of [6, 5]) {
    for (let from = 0; from + size <= n; from++) {
      for (let to = from + size - 1; to < n && to - from <= size + 2; to++) {
        const gap = (lines[to].y - lines[from].y) / (size - 1);
        if (gap < 3) continue;
        const tol = Math.max(2, gap * 0.16);
        const picks = [from];
        for (let k = 1, i = from + 1; k < size - 1; k++) {
          const want = lines[from].y + k * gap;
          let best = -1;
          for (let j = i; j < to; j++) {
            if (Math.abs(lines[j].y - want) <= tol && (best < 0 || Math.abs(lines[j].y - want) < Math.abs(lines[best].y - want))) best = j;
          }
          if (best < 0) break;
          picks.push(best);
          i = best + 1;
        }
        if (picks.length !== size - 1) continue;
        picks.push(to);
        const ys = picks.map((i) => lines[i].y);
        const dev = Math.max(...ys.slice(1).map((y, k) => Math.abs(y - ys[k] - gap)));
        if (dev > Math.max(2, gap * 0.16)) continue;
        const strengths = picks.map((i) => lines[i].strength).sort((a, b) => a - b);
        const median = strengths[size >> 1];
        // A much weaker member is a ledger line, lyric extender or watermark, not part of the staff.
        if (strengths[0] < median * 0.6) continue;
        let skipped = 0;
        let strong = false;
        for (let i = from + 1; i < to; i++) {
          if (picks.includes(i)) continue;
          skipped++;
          if (lines[i].strength > median * 1.15) strong = true;
        }
        if (strong) continue;
        // A line that was split or nudged is put back where the even spacing says it belongs.
        const fitted = ys.map((y, k) => (Math.abs(y - ys[0] - k * gap) > gap * 0.1 ? ys[0] + k * gap : y));
        const score = (size === 6 ? 80 : 55) - (dev / gap) * 40 - skipped * 3 + Math.min(10, (strengths[0] / median) * 10);
        groups.push({ from, to, ys: fitted, score });
      }
    }
  }
  // Best total score over groups that do not share any part of the page.
  groups.sort((a, b) => a.to - b.to);
  const best: { score: number; chosen: Group[] }[] = [{ score: 0, chosen: [] }];
  for (const [i, group] of groups.entries()) {
    let k = i;
    while (k > 0 && groups[k - 1].to >= group.from) k--;
    const take = best[k].score + group.score;
    best.push(take > best[i].score ? { score: take, chosen: [...best[k].chosen, group] } : best[i]);
  }
  const chosen = best.at(-1)!.chosen;
  const tabs = chosen.filter((g) => g.ys.length === 6).map((g) => g.ys);
  const notation = chosen.length - tabs.length;
  // Evenly spaced runs of four or more left over are reported, not guessed at.
  let unclear = 0;
  const free = lines.filter((_, i) => !chosen.some((g) => i >= g.from && i <= g.to));
  for (let i = 0; i + 1 < free.length; ) {
    const gap = free[i + 1].y - free[i].y;
    let count = 2;
    while (i + count < free.length && Math.abs(free[i + count].y - free[i + count - 1].y - gap) <= Math.max(2, gap * 0.16)) count++;
    if (count > 3) unclear++;
    i += count > 3 ? count : 1;
  }
  return { tabs, notation, unclear };
}

/** Joins neighbouring columns that pass `test` into [from, to] runs, bridging gaps up to `bridge` pixels. */
function columnRuns(from: number, to: number, bridge: number, test: (x: number) => boolean): [number, number][] {
  const runs: [number, number][] = [];
  for (let x = from; x <= to; x++) {
    if (!test(x)) continue;
    const last = runs.at(-1);
    if (last && x - last[1] - 1 <= bridge) last[1] = x;
    else runs.push([x, x]);
  }
  return runs;
}

export function analysePage(gray: Gray): Page {
  const { width, height } = gray;
  const sums = integral(gray);
  // Lines come from the faint-tolerant row drop; digits use the stricter ink mask so watermarks drop out.
  const drop = rowDrop(gray);
  const ink = adaptiveMask(gray, sums, 0.85, 16);
  const { tabs, notation, unclear } = groupStaves(findLines(drop, width, height));
  const marks: Mark[] = [];
  const staves = tabs.map((lines, staff): Staff => {
    const spacing = (lines[5] - lines[0]) / 5;
    const isInk = (x: number, y: number) => y >= 0 && y < height && ink[y * width + x] === 1;
    // Staff ends: columns where at least five of the six lines are present, ignoring specks beside the staff.
    const slop = Math.max(1, Math.round(spacing * 0.1));
    const onLine = (x: number, y: number) => {
      for (let d = -slop; d <= slop; d++) {
        const at = Math.round(y) + d;
        // A barline has no drop along the line it crosses, so plain ink counts too.
        if (at >= 0 && at < height && (drop[at * width + x] >= LINE_DROP || isInk(x, at))) return true;
      }
      return false;
    };
    const onStaff = columnRuns(0, width - 1, 3, (x) => lines.filter((y) => onLine(x, y)).length >= 5).filter(([a, b]) => b - a + 1 >= spacing * 0.5);
    const left = onStaff[0]?.[0] ?? 0;
    const right = onStaff.at(-1)?.[1] ?? width - 1;
    const top = Math.round(lines[0]);
    const bottom = Math.round(lines[5]);
    const barReach = Math.max(3, Math.round(spacing * 0.2));
    // Mean of a few pixels down one column: a faint vertical line survives it, noise mostly does not.
    const column = (x: number, y: number) => {
      let sum = 0;
      for (let d = -2; d <= 2; d++) sum += gray.data[Math.max(0, Math.min(height - 1, y + d)) * width + Math.max(0, Math.min(width - 1, x))];
      return sum / 5;
    };
    const barColumns = columnRuns(left, right, 0, (x) => {
      let filled = 0;
      for (let y = top; y <= bottom; y++) {
        if (isInk(x, y) || Math.min(column(x - barReach, y), column(x + barReach, y)) - column(x, y) >= LINE_DROP) filled++;
      }
      return filled >= (bottom - top + 1) * 0.85;
    });
    const edge = Math.ceil(spacing * 0.08);
    const nearBar = (x: number) => barColumns.some(([a, b]) => x >= a - edge && x <= b + edge);
    const bars: number[] = [];
    for (const [a, b] of barColumns) if (!bars.length || a - bars.at(-1)! > spacing) bars.push((a + b) / 2);
    const margin = Math.max(1, Math.round(spacing * 0.14));
    const reach = Math.floor(spacing / 2);
    // Skip the printed TAB letters only if ink spans the clef zone near the left edge.
    const clefEnd = Math.min(right, Math.round(left + spacing * 2.3));
    let clefHits = 0;
    for (let x = left + Math.round(spacing * 0.3); x < Math.min(right, Math.round(left + spacing * 1.9)); x++) {
      let vertical = 0;
      for (let y = top; y <= bottom; y++) if (isInk(x, y)) vertical++;
      if (vertical >= (bottom - top + 1) * 0.35) clefHits++;
    }
    const start = clefHits >= Math.max(2, Math.round(spacing * 0.15)) ? clefEnd : left;
    // Searching half a gap either side of each line puts every mark on its nearest string.
    lines.forEach((exact, index) => {
      const line = Math.round(exact);
      const amount = (x: number) => {
        if (x < left || x > right || nearBar(x)) return 0;
        let n = 0;
        for (let d = margin + 1; d <= reach; d++) n += Number(isInk(x, line - d)) + Number(isInk(x, line + d));
        return n;
      };
      const rawRuns = columnRuns(start, right, spacing * 0.18, (x) => amount(x) >= spacing * 0.18);
      // Split overly wide runs (tight 16th notes) at crisp empty valleys while keeping 2-digit frets intact.
      const splitRuns: [number, number][] = [];
      const queue: [number, number][] = [...rawRuns];
      while (queue.length) {
        const [a, b] = queue.shift()!;
        if (b - a + 1 <= spacing * 1.6) { splitRuns.push([a, b]); continue; }
        let maxV = 0;
        let minV = Infinity;
        let minX = -1;
        for (let x = a; x <= b; x++) maxV = Math.max(maxV, amount(x));
        const pad = Math.max(2, Math.round(spacing * 0.25));
        for (let x = a + pad; x <= b - pad; x++) {
          const v = amount(x);
          if (v < minV) { minV = v; minX = x; }
        }
        if (minX >= 0 && minV <= maxV * 0.25) {
          queue.unshift([minX + 1, b]);
          queue.unshift([a, minX - 1]);
        } else splitRuns.push([a, b]);
      }
      // The two digits of a fret such as 10 or 12 can stand further apart than the bridge above. After each
      // piece is widened to its real ink, two narrow ones that close, together no wider than a two-digit number,
      // are one mark.
      const slack = Math.round(spacing * 0.15);
      const joined: [number, number][] = [];
      for (let [from, to] of splitRuns) {
        for (let k = 0; k < slack && amount(from - 1); k++) from--;
        for (let k = 0; k < slack && amount(to + 1); k++) to++;
        const last = joined.at(-1);
        if (last && from - last[1] - 1 <= spacing * 0.27 && to - last[0] + 1 <= spacing * 1.3 && last[1] - last[0] + 1 <= spacing * 0.7 && to - from + 1 <= spacing * 0.7) last[1] = to;
        else joined.push([from, to]);
      }
      for (const [from, to] of joined) {
        const touches = (dir: 1 | -1) => columnRuns(from, to, 0, (x) => {
          for (let d = Math.ceil(spacing * 0.25); d <= reach; d++) if (isInk(x, line + dir * d)) return true;
          return false;
        }).length > 0;
        // Digits sit across the string. Ties, dots and stems are one-sided or too narrow.
        if (to - from + 1 < spacing * 0.2 || !touches(1) || !touches(-1)) continue;
        marks.push({ staff, string: index + 1, x: from, y: Math.round(line - spacing * 0.56), width: to - from + 1, height: Math.round(spacing * 1.12), fret: null });
      }
    });
    return { lines, spacing, left, right, bars };
  });
  return { staves, marks, notation, unclear };
}

/** Only an unambiguous, confident fret from 0 to 24 counts. Anything else, such as "(3)", stays unread. */
export function readFret(text: string, confidence: number): number | null {
  return confidence >= MIN_CONFIDENCE && /^(?:\d|1\d|2[0-4])$/.test(text.trim()) ? Number(text) : null;
}

/**
 * One fret from several readings of the same mark, or null. Every accepted reading must agree, and the number
 * of digits must fit the mark's shape: a wide mark read as one digit has usually lost the other one.
 */
export function agreeFret(reads: { text: string; confidence: number }[], mark: { width: number; height: number }): number | null {
  const wide = mark.width >= mark.height * 0.65;
  const values = new Set<number>();
  for (const { text, confidence } of reads) {
    const fret = readFret(text, confidence);
    if (fret !== null && !(wide && fret < 10)) values.add(fret);
  }
  return values.size === 1 ? [...values][0] : null;
}

/** Six-row text for the existing tab parser. Marks that share an x position share a column; unread ones become "?". */
export function pageToText({ staves, marks }: Page): string {
  const centre = (m: Mark) => m.x + m.width / 2;
  return staves.map((staff, index) => {
    const columns: Mark[][] = [];
    for (const mark of marks.filter((m) => m.staff === index).sort((a, b) => centre(a) - centre(b))) {
      const column = columns.at(-1);
      if (column && centre(mark) - centre(column[0]) <= staff.spacing / 2 && !column.some((m) => m.string === mark.string)) column.push(mark);
      else columns.push([mark]);
    }
    if (!columns.length) return '';
    const rows = STRING_NAMES.map((name) => `${name}|-`);
    const append = (cell: (string: number) => string) => rows.forEach((_, k) => (rows[k] += cell(k + 1)));
    columns.forEach((column, k) => {
      const previous = k ? centre(columns[k - 1][0]) : Infinity;
      for (const bar of staff.bars) if (bar > previous && bar < centre(column[0])) append(() => '|-');
      const tokens = new Map(column.map((m) => [m.string, m.fret === null ? '?' : String(m.fret)] as const));
      const size = Math.max(...[...tokens.values()].map((t) => t.length));
      append((string) => `${(tokens.get(string) ?? '').padEnd(size, '-')}-`);
    });
    append(() => '|');
    return rows.join('\n');
  }).filter(Boolean).join('\n\n');
}

/** Six note names, low string to high, to MIDI numbers high to low. Each string takes the octave nearest to standard. */
export function parseTuning(text: string): number[] {
  const names = text.trim().split(/[\s,]+/);
  if (names.length !== 6 || !names.every((n) => /^[a-g][#b]?$/i.test(n))) throw new Error('Enter six note names from the lowest string to the highest, for example D A D G A D.');
  return names.reverse().map((name, k) => {
    const pitch = 'c d ef g a b'.indexOf(name[0].toLowerCase()) + (name[1] === '#' ? 1 : name[1] ? -1 : 0);
    return OPEN_STRINGS[k] + ((((pitch - OPEN_STRINGS[k] + 6) % 12) + 12) % 12) - 6;
  });
}

/** alphaTex staff settings for the tuning and capo the user chose. */
export function setupTex(tuning: number[], capo: number): string {
  const notes = tuning.map((midi) => `${FLATS[midi % 12]}${Math.floor(midi / 12) - 1}`);
  return `\\tuning ${notes.join(' ')}\n${capo ? `\\capo ${capo}\n` : ''}`;
}
