// Fretting-hand planner, neck geometry and camera for the cinematic 3D view.
// Pure and dependency-free: no DOM, no Three.js, so Node can import it directly.
//
// Everything is a function of (plan, tick, bpm). Nothing is integrated from frame to frame, so playing,
// scrubbing and looping to the same tick always give exactly the same picture.
//
// Model space, in centimetres: +x runs from the nut to the bridge, +y comes out of the fretboard,
// +z runs from the high e string (row 0) to the low E string (row 5).

export type Vec3 = [number, number, number];
export type FingerId = 1 | 2 | 3 | 4;

/* ---------- Input: structural subsets of app/src/music/timeline.ts ---------- */

export interface PoseNote {
  row: number;
  fret: number;
  finger: string;
  slideTo?: number;
  bend?: string;
  legato?: { to: number; kind: 'H' | 'P' };
  harmonic?: boolean;
  pitch?: number;
}
export interface PoseShape {
  frets: number[];
  fingers: number[];
  barre?: { fret: number; from: number; to: number; finger: number };
}
export interface PoseStep {
  tick: number;
  end: number;
  bar: number;
  chord: string | null;
  notes: PoseNote[];
  held?: PoseNote[];
}
export interface PoseSegment {
  name: string | null;
  tick: number;
  end: number;
  shape: PoseShape | null;
  boxOnly?: boolean;
}
export interface PoseTimeline {
  steps: PoseStep[];
  segments: PoseSegment[];
  bars: { tick: number; end: number }[];
  end: number;
  tuning: number[];
  capo: number;
}

/* ---------- Maths ---------- */

export const TICKS_PER_BEAT = 960;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mixV = (a: Vec3, b: Vec3, t: number): Vec3 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
export const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const unit = (a: Vec3): Vec3 => mul(a, 1 / Math.max(1e-6, Math.hypot(a[0], a[1], a[2])));

/** Quintic smootherstep: zero velocity and zero acceleration at both ends. */
export function quintic(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}
/** Quintic progress through a tick range; an empty range is a step. */
const ramp = (t: number, from: number, to: number) => (to - from < 1e-6 ? (t >= to ? 1 : 0) : quintic((t - from) / (to - from)));
/** Rises and falls once, smooth at both ends. */
const hump = (u: number) => 4 * u * (1 - u);

/* ---------- Neck ---------- */

export const SCALE_CM = 64.8;
export const LAST_FRET = 24;
export const fretX = (n: number) => SCALE_CM * (1 - 2 ** (-n / 12));
export const boardWidth = (x: number) => 4.2 + Math.max(0, x) * 0.032;
export const stringY = (x: number) => 0.2 + Math.max(0, x) * 0.003;
export const stringZ = (row: number, x: number, rows = 6) => (row - (rows - 1) / 2) * (5 / Math.max(1, rows - 1)) * (0.7 + (x * 0.34) / SCALE_CM);
/** Centre of the fingertip pad above a pressed string. */
export const TIP_LIFT = 0.42;

/** Where a finger stops a fret, just behind the wire. Frets count from the capo. Accepts fractions while sliding. */
export function fingerX(fret: number, capo = 0): number {
  const f = fret + capo;
  return mix(fretX(f - 1), fretX(f), 0.66);
}

/* ---------- Camera ---------- */

export interface CameraSpec {
  position: Vec3;
  target: Vec3;
  up: Vec3;
  fov: number;
  distance: number;
}

/** Roll of the finished view. Positive turns the picture clockwise: nut up on the left, body down on the right. */
export const VIEW_ROLL = 0.4;

/**
 * The player's own view down the neck: headstock top-left, higher frets bottom-right.
 * Left-handed players get the exact mirror image (headstock top-right), as the neck itself is mirrored in x.
 */
export function cinematicCamera(centerX: number, span: number, aspect: number, leftHanded = false): CameraSpec {
  const side = leftHanded ? -1 : 1;
  const fov = 28;
  const d = span / (2 * Math.tan((fov * Math.PI) / 360) * Math.max(0.2, aspect));
  const target: Vec3 = [side * centerX, -0.5, -2.6];
  const position: Vec3 = [side * (centerX + d * 0.2), d * 0.8, d * 0.56 - 1.7];
  const forward = unit(sub(target, position));
  const right = unit(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const roll = VIEW_ROLL * side;
  return { position, target, up: sub(mul(up, Math.cos(roll)), mul(right, Math.sin(roll))), fov, distance: d };
}

/** World point to normalised device coordinates: x right, y up, both -1..1 inside the picture. Same maths as Three's lookAt + perspective. */
export function projectPoint(camera: CameraSpec, aspect: number, world: Vec3): { x: number; y: number; depth: number } {
  const forward = unit(sub(camera.target, camera.position));
  const right = unit(cross(forward, camera.up));
  const up = cross(right, forward);
  const v = sub(world, camera.position);
  const depth = dot(v, forward);
  const f = 1 / Math.tan((camera.fov * Math.PI) / 360);
  return { x: (dot(v, right) * f) / (depth * aspect), y: (dot(v, up) * f) / depth, depth };
}

/** Model space to world space: left-handed necks are mirrored. */
export const toWorld = (p: Vec3, leftHanded: boolean): Vec3 => [leftHanded ? -p[0] : p[0], p[1], p[2]];

/* ---------- Anatomy ---------- */

/** Proximal, middle and distal phalanx of each finger, index first. */
export const BONES: Record<FingerId, Vec3> = { 1: [4.5, 2.6, 2.2], 2: [5, 3, 2.3], 3: [4.7, 2.9, 2.3], 4: [3.8, 2.2, 2] };
/** Metacarpal, proximal and distal bone of the thumb. */
export const THUMB_BONES: Vec3 = [4.3, 3.3, 2.7];
/** Knuckles on the transverse arch of the palm, relative to its centre. */
const KNUCKLES: Record<FingerId, Vec3> = { 1: [-2.9, 0, 0], 2: [-0.95, 0.2, 0.3], 3: [1, 0.05, 0.05], 4: [2.8, -0.35, -0.6] };
const FINGERS: readonly FingerId[] = [1, 2, 3, 4];

/** Palm centre, yaw (radial/ulnar deviation) and roll (forearm pronation), in radians. */
type Frame = [x: number, y: number, z: number, yaw: number, roll: number];

/** Turns an offset in the palm by the hand's roll, then by its yaw. */
function turn(v: Vec3, yaw: number, roll: number): Vec3 {
  const cr = Math.cos(roll), sr = Math.sin(roll), cy = Math.cos(yaw), sy = Math.sin(yaw);
  const x = v[0] * cr - v[1] * sr, y = v[0] * sr + v[1] * cr;
  return [x * cy + v[2] * sy, y, -x * sy + v[2] * cy];
}
const place = (f: Frame, v: Vec3): Vec3 => add([f[0], f[1], f[2]], turn(v, f[3], f[4]));

/**
 * Three-bone chain in the plane of `hint`. The distal joint bends two thirds as far as the middle one,
 * because one tendon moves both. Bone lengths are always exact; a target out of reach leaves the chain almost straight.
 */
function curl(base: Vec3, target: Vec3, L: Vec3, hint: Vec3): Vec3[] {
  const to = sub(target, base);
  const far = Math.max(0.001, Math.hypot(to[0], to[1], to[2]));
  const e1 = mul(to, 1 / far);
  // Near full stretch the joints would snap straight, so the last few per cent are approached softly.
  const full = L[0] + L[1] + L[2], knee = 0.955 * full, room = 0.035 * full;
  const d = far > knee ? knee + room * Math.tanh((far - knee) / room) : far;
  const end = (t: number) => [L[0] + L[1] * Math.cos(t) + L[2] * Math.cos((t * 5) / 3), -L[1] * Math.sin(t) - L[2] * Math.sin((t * 5) / 3)];
  let lo = 0, hi = 1.9;
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2, q = end(mid);
    if (Math.hypot(q[0], q[1]) > d) lo = mid;
    else hi = mid;
  }
  const t = (lo + hi) / 2, q = end(t), phi = -Math.atan2(q[1], q[0]), c = Math.cos(phi), s = Math.sin(phi);
  const e2 = unit(sub(hint, mul(e1, dot(hint, e1))));
  const at = (x: number, y: number) => add(base, add(mul(e1, x * c - y * s), mul(e2, x * s + y * c)));
  return [base, at(L[0], 0), at(L[0] + L[1] * Math.cos(t), -L[1] * Math.sin(t)), at(q[0], q[1])];
}

/** Interpolates bone directions, never positions, so bones keep their length during the blend. */
function blendChain(a: Vec3[], b: Vec3[], t: number, L: Vec3): Vec3[] {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const out = [mixV(a[0], b[0], t)];
  for (let j = 0; j < 3; j++) out.push(add(out[j], mul(unit(mixV(unit(sub(a[j + 1], a[j])), unit(sub(b[j + 1], b[j])), t)), L[j])));
  return out;
}

/* ---------- Plan ---------- */

export type Arrival = 'press' | 'hammer' | 'slide';
export type Departure = 'lift' | 'pull' | 'slide';

interface Contact {
  finger: FingerId;
  fret: number;
  /** Lowest and highest row covered; they differ for a barre. */
  from: number;
  to: number;
}
/** One unbroken press of one finger. While it lasts, the fingertip does not leave its place on the board. */
export interface Hold extends Contact {
  start: number;
  end: number;
  /** Onsets of the notes this finger itself sounds during the hold. */
  played: number[];
  arrival: Arrival;
  departure: Departure;
  /** Fret the finger glides to when no later note takes over. */
  glideTo?: number;
  x: number;
}
export interface Bend {
  row: number;
  fret: number;
  finger: FingerId | null;
  tick: number;
  end: number;
  semitones: number;
  kind: 'bend' | 'pre' | 'release' | 'hold';
}
export interface Slide {
  row: number;
  from: number;
  to: number;
  tick: number;
  land: number;
}
export interface Legato {
  kind: 'H' | 'P';
  row: number;
  from: number;
  to: number;
  tick: number;
  land: number;
}
interface FrameKey {
  tick: number;
  frame: Frame;
  /** 0 = thumb behind the neck, 1 = thumb hooked over its edge. */
  wrap: number;
}
export interface HandPlan {
  timeline: PoseTimeline;
  rows: number;
  capo: number;
  /** Per finger, in time order and never overlapping. */
  holds: Record<FingerId, Hold[]>;
  bends: Bend[];
  slides: Slide[];
  legatos: Legato[];
  frames: FrameKey[];
}

const covers = (c: Contact, row: number) => row >= c.from && row <= c.to;
const sameContact = (a: Contact, b: Contact) => a.fret === b.fret && a.from === b.from && a.to === b.to;

/** Last item whose tick is not after `tick`, or -1. */
function lastAt<T>(items: readonly T[], tick: number, at: (item: T) => number): number {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at(items[mid]) <= tick) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}
export const stepAt = (steps: readonly PoseStep[], tick: number) => Math.max(0, lastAt(steps, tick, (s) => s.tick));
export const segmentFor = (timeline: PoseTimeline, tick: number): PoseSegment | undefined => timeline.segments[lastAt(timeline.segments, tick, (s) => s.tick)];
/** The chord shape the whole hand holds at this tick, if the song plays one. */
export function shapeAt(timeline: PoseTimeline, tick: number): PoseShape | null {
  const segment = segmentFor(timeline, tick);
  return segment?.shape && !segment.boxOnly && timeline.tuning.length === 6 ? segment.shape : null;
}

/** "1½" -> 3 semitones, "pre full" -> 2. */
export function bendSemitones(label: string): number {
  if (label.includes('full')) return 2;
  const whole = Number(/\d+/.exec(label)?.[0] ?? 0);
  return whole * 2 + (label.includes('½') ? 1 : label.includes('¼') ? 0.5 : label.includes('¾') ? 1.5 : 0);
}

/** Contacts that fit under one hand: at most four frets apart near the nut, five higher up. */
const fits = (list: Contact[], fret: number, capo: number) => {
  const frets = [...list.map((c) => c.fret), fret];
  return Math.max(...frets) - Math.min(...frets) <= (Math.min(...frets) + capo >= 7 ? 4 : 3);
};

/** The step on which a slide or slur lands: the next note on the same string, if it is the expected one. */
function landing(steps: PoseStep[], i: number, row: number, fret: number): number {
  for (let k = i + 1; k < Math.min(steps.length, i + 9); k++) {
    const hit = steps[k].notes.filter((n) => n.row === row);
    if (hit.length) return hit.some((n) => n.fret === fret) ? k : -1;
  }
  return -1;
}

/** Which finger plays which note of each step. Written fingers stand; missing ones follow the hand position. */
function assignFingers(steps: PoseStep[]): (FingerId | null)[][] {
  let position = 1;
  const out = steps.map((s) => {
    const fretted = s.notes.filter((n) => n.fret > 0);
    const known = fretted.find((n) => '1234'.includes(n.finger) && n.finger);
    if (known) position = Math.max(1, known.fret - Number(known.finger) + 1);
    else if (fretted.length) {
      const lo = Math.min(...fretted.map((n) => n.fret)), hi = Math.max(...fretted.map((n) => n.fret));
      if (lo < position || hi > position + 3) position = Math.max(1, hi > position + 3 && hi - lo <= 3 ? hi - 3 : lo);
    }
    const used = new Set(fretted.map((n) => n.finger));
    return s.notes.map((n): FingerId | null => {
      if (n.fret <= 0 || n.harmonic || n.finger === 'T') return null;
      if (n.finger && '1234'.includes(n.finger)) return Number(n.finger) as FingerId;
      const want = clamp(n.fret - position + 1, 1, 4);
      const free = FINGERS.filter((f) => !used.has(String(f))).sort((a, b) => Math.abs(a - want) - Math.abs(b - want))[0];
      if (free) used.add(String(free));
      return free ?? null;
    });
  });
  // A slide keeps its finger on the string, whatever the next note says.
  steps.forEach((s, i) => s.notes.forEach((n, k) => {
    if (n.slideTo === undefined || !out[i][k]) return;
    // Repeats of the landing note keep it too: swapping fingers on a note already held would be a wasted move.
    for (let at = landing(steps, i, n.row, n.slideTo); at >= 0 && at < steps.length; at++) {
      const m = steps[at].notes.findIndex((x) => x.row === n.row && x.fret === n.slideTo);
      if (m < 0 || out[at].some((f, x) => x !== m && f === out[i][k])) break;
      out[at][m] = out[i][k];
    }
  }));
  return out;
}

/** Merges notes of one finger into contacts, and drops whatever would cover a string that must sound lower. */
function contactsOf(places: { finger: FingerId; fret: number; row: number }[], step: PoseStep): Contact[] {
  const out: Contact[] = [];
  for (const f of FINGERS) {
    const mine = places.filter((p) => p.finger === f);
    if (!mine.length) continue;
    const fret = mine[0].fret, rows = mine.filter((p) => p.fret === fret).map((p) => p.row);
    const c = { finger: f, fret, from: Math.min(...rows), to: Math.max(...rows) };
    if (!conflicts(c, step)) out.push(c);
    else for (const row of rows) if (!conflicts({ ...c, from: row, to: row }, step)) { out.push({ ...c, from: row, to: row }); break; }
  }
  return out;
}
/** A planted finger is in the way when its string has to sound open or at a lower fret. */
const conflicts = (c: Contact, step: PoseStep) => step.notes.some((n) => covers(c, n.row) && n.fret < c.fret && !n.harmonic);

/** How many steps ahead to look for a finger's next use before letting it relax. */
const LOOKAHEAD = 12;

/** What every finger presses on every step. */
function buildGrips(timeline: PoseTimeline, fingers: (FingerId | null)[][], rows: number, capo: number): Contact[][] {
  const { steps } = timeline;
  const own = steps.map((s, i) => contactsOf(s.notes.flatMap((n, k) => (fingers[i][k] ? [{ finger: fingers[i][k]!, fret: n.fret, row: n.row }] : [])), s));
  const grips: Contact[][] = [];
  /** Strings on which a step is hammered, with the fret the hammer came from. */
  const hammered = new Map<number, { row: number; from: number }[]>();
  steps.forEach((s, i) => s.notes.forEach((n) => {
    const to = n.legato?.kind === 'H' ? landing(steps, i, n.row, n.legato.to) : -1;
    if (to >= 0) hammered.set(to, [...(hammered.get(to) ?? []), { row: n.row, from: n.fret }]);
  }));
  steps.forEach((s, i) => {
    const shape = shapeAt(timeline, s.tick);
    const before = steps[i - 1];
    const sameHand = before && shapeAt(timeline, before.tick) === shape && before.chord === s.chord;
    const grip: Contact[] = [];
    const take = (c: Contact) => {
      if (grip.some((g) => g.finger === c.finger) || conflicts(c, s) || !fits(grip, c.fret, capo)) return;
      // Two fingertips cannot share one fret of one string.
      if (grip.some((g) => g.fret === c.fret && g.from <= c.to && c.from <= g.to)) return;
      grip.push(c);
    };
    const shaped = shape ? contactsOf(shape.frets.flatMap((fret, k) => (fret > 0 && shape.fingers[k] > 0 ? [{ finger: shape.fingers[k] as FingerId, fret, row: rows - 1 - k }] : [])), s) : [];
    const held = contactsOf((s.held ?? []).flatMap((n) => (n.fret > 0 && '1234'.includes(n.finger) && n.finger ? [{ finger: Number(n.finger) as FingerId, fret: n.fret, row: n.row }] : [])), s);
    const last = grips[i - 1] ?? [];

    // What sounds now comes first. A wider contact that already covers the note (a barre) is kept as it is.
    for (const c of own[i]) {
      const wider = [...shaped, ...last].find((g) => g.finger === c.finger && g.fret === c.fret && g.from <= c.from && g.to >= c.to && !conflicts(g, s));
      take(wider ?? c);
    }
    // A hammer-on lands beside the finger that played the lower note, which stays down.
    for (const c of last) if (hammered.get(i)?.some((h) => covers(c, h.row) && h.from === c.fret)) take(c);
    // A pull-off needs the finger that takes over to be down already.
    s.notes.forEach((n) => {
      if (n.legato?.kind !== 'P' || n.legato.to <= 0) return;
      const land = landing(steps, i, n.row, n.legato.to);
      const c = own[land]?.find((x) => covers(x, n.row) && x.fret === n.legato!.to);
      if (c) take(c);
    });
    for (const c of shaped) take(c);
    // Anchors: stay planted through one chord, and otherwise whenever the same place is needed again soon.
    for (const c of last) {
      if (sameHand && s.chord && s.tick - before.end < TICKS_PER_BEAT * 2) { take(c); continue; }
      for (let k = i; k < Math.min(steps.length, i + LOOKAHEAD); k++) {
        if (conflicts(c, steps[k])) break;
        const use = own[k].find((x) => x.finger === c.finger);
        if (use) { if (use.fret === c.fret && use.from >= c.from && use.to <= c.to) take(c); break; }
        if (own[k].some((x) => !fits([x], c.fret, capo))) break;
      }
    }
    for (const c of held) take(c);
    grips.push(grip);
  });
  return grips;
}

const planCache = new WeakMap<PoseTimeline, HandPlan>();

/** Plans the whole song once. Cached per timeline object. */
export function planHand(timeline: PoseTimeline): HandPlan {
  const known = planCache.get(timeline);
  if (known) return known;
  const { steps } = timeline;
  const rows = timeline.tuning.length || 6;
  const capo = clamp(Math.round(timeline.capo) || 0, 0, 12);
  const fingers = assignFingers(steps);
  const grips = buildGrips(timeline, fingers, rows, capo);
  const holds: HandPlan['holds'] = { 1: [], 2: [], 3: [], 4: [] };
  const bends: Bend[] = [], slides: Slide[] = [], legatos: Legato[] = [];

  steps.forEach((s, i) => {
    const end = Math.max(s.tick + 1, steps[i + 1]?.tick ?? s.end);
    for (const c of grips[i]) {
      const list = holds[c.finger], last = list.at(-1);
      const plays = s.notes.some((_, k) => fingers[i][k] === c.finger);
      if (last && last.end === s.tick && sameContact(last, c)) last.end = end;
      else list.push({ ...c, start: s.tick, end, played: [], arrival: 'press', departure: 'lift', x: 0 });
      if (plays) list.at(-1)!.played.push(s.tick);
    }
  });
  const holdAt = (finger: FingerId | null, tick: number) => (finger ? holds[finger][lastAt(holds[finger], tick, (h) => h.start)] : undefined);

  steps.forEach((s, i) => s.notes.forEach((n, k) => {
    const finger = fingers[i][k];
    const mine = holdAt(finger, s.tick);
    if (n.slideTo !== undefined && n.slideTo !== n.fret) {
      const to = landing(steps, i, n.row, n.slideTo);
      const land = to < 0 ? s.end : steps[to].tick;
      slides.push({ row: n.row, from: n.fret, to: n.slideTo, tick: s.tick, land });
      if (mine) {
        const next = to < 0 ? undefined : holdAt(finger, land);
        if (next && next !== mine && next.start === land && next.fret === n.slideTo) {
          // Nothing lifts in between, even if other notes sound meanwhile.
          mine.end = land;
          [mine.departure, next.arrival] = ['slide', 'slide'];
        } else if (to < 0) [mine.departure, mine.glideTo, mine.end] = ['slide', n.slideTo, Math.min(mine.end, s.end)];
      }
    }
    if (n.legato) {
      const to = landing(steps, i, n.row, n.legato.to);
      const land = to < 0 ? s.end : steps[to].tick;
      legatos.push({ kind: n.legato.kind, row: n.row, from: n.fret, to: n.legato.to, tick: s.tick, land });
      if (n.legato.kind === 'P' && mine && mine.end === land) mine.departure = 'pull';
      if (n.legato.kind === 'H' && to >= 0) {
        const f = fingers[to][steps[to].notes.findIndex((x) => x.row === n.row)];
        const next = holdAt(f, land);
        if (next?.start === land && f !== finger) next.arrival = 'hammer';
      }
    }
    if (n.bend) {
      const kind = n.bend.startsWith('pre') ? 'pre' : n.bend.startsWith('release') ? 'release' : n.bend.startsWith('hold') ? 'hold' : 'bend';
      bends.push({ row: n.row, fret: n.fret, finger, tick: s.tick, end: s.end, semitones: bendSemitones(n.bend), kind });
    }
  }));

  // Fingers that share a fret stand side by side in it. Fixed for the whole hold, so a neighbour's arrival never nudges an anchor.
  const all = FINGERS.flatMap((f) => holds[f]);
  const byFret = new Map<number, Hold[]>();
  for (const h of all) byFret.set(h.fret, [...(byFret.get(h.fret) ?? []), h]);
  for (const group of byFret.values()) {
    group.sort((a, b) => a.start - b.start);
    const longest = Math.max(...group.map((h) => h.end - h.start));
    group.forEach((h, i) => {
      const mates = new Set<FingerId>([h.finger]);
      for (let k = i - 1; k >= 0 && group[k].start > h.start - longest; k--) if (group[k].end > h.start) mates.add(group[k].finger);
      for (let k = i + 1; k < group.length && group[k].start < h.end; k++) mates.add(group[k].finger);
      const left = fretX(h.fret + capo - 1), right = fretX(h.fret + capo), w = right - left;
      if (mates.size < 2) { h.x = fingerX(h.fret, capo); return; }
      const order = [...mates].sort((a, b) => a - b);
      const gap = clamp((w - 1.3) / (mates.size - 1), 0.2, 1);
      h.x = Math.max(left + 0.1, right - Math.min(0.65, w * 0.3) - (order.length - 1 - order.indexOf(h.finger)) * gap);
    });
  }

  const plan: HandPlan = { timeline, rows, capo, holds, bends, slides, legatos, frames: [] };
  plan.frames = planFrames(plan, grips);
  planCache.set(timeline, plan);
  return plan;
}

/* ---------- Palm placement ---------- */

/** Resting fingertip position of a hold, before bends and slides. */
function contactPoint(plan: HandPlan, h: Hold, fret = h.fret): Vec3 {
  const x = h.x + fingerX(fret, plan.capo) - fingerX(h.fret, plan.capo);
  return [x, stringY(x) + TIP_LIFT, stringZ(h.to, x, plan.rows) + (h.to > h.from ? 0.35 : 0)];
}

interface Aim { finger: FingerId; at: Vec3; bar: boolean }

/** How awkward a palm placement is for the fingers that have to press. */
function frameCost(p: Frame, aims: Aim[], wrap: number): number {
  let cost = 0.06 * (p[2] + mix(5.4, 4.3, wrap)) ** 2 + 0.3 * (p[1] - 0.9) ** 2 + 2 * p[3] ** 2 + 6 * (p[4] - 0.06) ** 2;
  for (const { finger, at, bar } of aims) {
    const L = BONES[finger], base = place(p, KNUCKLES[finger]), v = sub(at, base);
    cost += ((Math.atan2(v[0], v[2]) - p[3]) / 0.3) ** 2;
    if (bar) {
      cost += ((distance(base, add(at, [0, 0, -(L[1] + L[2])])) - L[0]) / 0.8) ** 2;
      continue;
    }
    const d = Math.hypot(v[0], v[1], v[2]) / (L[0] + L[1] + L[2]);
    cost += ((d - 0.72) / 0.16) ** 2 + 500 * (Math.max(0, d - 0.95) + Math.max(0, 0.34 - d));
  }
  return cost;
}
const inReach = (p: Frame, aims: Aim[]) => aims.every(({ finger, at, bar }) => {
  const L = BONES[finger], d = distance(place(p, KNUCKLES[finger]), at) / (L[0] + L[1] + L[2]);
  return bar || (d < 0.95 && d > 0.36);
});

function solveFrame(aims: Aim[], wrap: number): Frame {
  const min = [-20, -1.5, -9, -0.6, -0.3], max = [70, 2.5, -3.4, 0.6, 0.4], size = [2, 1, 1.5, 0.25, 0.12];
  const meanX = aims.reduce((t, a) => t + a.at[0] - (a.finger - 2.5) * 1.9, 0) / aims.length;
  let p: Frame = [meanX, 0.9, -5.4, 0, 0.06], best = frameCost(p, aims, wrap);
  for (let round = 0; round < 90 && size[0] > 0.004; round++) {
    let improved = false;
    for (let k = 0; k < 5; k++) for (const dir of [-1, 1]) {
      const q = [...p] as Frame;
      q[k] = clamp(q[k] + dir * size[k], min[k], max[k]);
      const c = frameCost(q, aims, wrap);
      if (c < best - 1e-9) [best, p, improved] = [c, q, true];
    }
    if (!improved) for (let k = 0; k < 5; k++) size[k] *= 0.5;
  }
  return p;
}

/** One palm placement per step. The palm only moves when the fingers would otherwise be uncomfortable. */
function planFrames(plan: HandPlan, grips: Contact[][]): FrameKey[] {
  const { steps } = plan.timeline;
  const cache = new Map<string, Frame>();
  const keys: FrameKey[] = [];
  const cursor: Record<FingerId, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let bendAt = 0;
  steps.forEach((s, i) => {
    const aims = grips[i].map((c): Aim => {
      const list = plan.holds[c.finger];
      while (cursor[c.finger] + 1 < list.length && list[cursor[c.finger] + 1].start <= s.tick) cursor[c.finger]++;
      return { finger: c.finger, at: contactPoint(plan, list[cursor[c.finger]]), bar: c.to > c.from };
    });
    while (bendAt < plan.bends.length && plan.bends[bendAt].tick < s.tick) bendAt++;
    const thumbFrets = s.notes.some((n) => n.finger === 'T' && n.fret > 0);
    const wrap = thumbFrets ? 1 : plan.bends[bendAt]?.tick === s.tick && !aims.some((a) => a.bar) ? 0.8 : 0;
    const last = keys.at(-1);
    if (!aims.length) {
      // Open strings: the hand waits where it is.
      if (last) keys.push({ tick: s.tick, frame: last.frame, wrap });
      return;
    }
    let frame = last?.frame;
    const sig = `${wrap}|${aims.map((a) => `${a.finger}:${a.at.map((v) => v.toFixed(2)).join()}:${a.bar}`).sort().join('|')}`;
    if (!frame || last!.wrap !== wrap || !inReach(frame, aims) || frameCost(frame, aims, wrap) > 1.6 + 0.9 * aims.length) {
      frame = cache.get(sig) ?? solveFrame(aims, wrap);
      cache.set(sig, frame);
    }
    keys.push({ tick: s.tick, frame, wrap });
  });
  if (!keys.length) keys.push({ tick: 0, frame: solveFrame([{ finger: 1, at: [fingerX(1, plan.capo), 0.6, 0], bar: false }], 0), wrap: 0 });
  // Before the first fretted note the hand already waits in place.
  return keys;
}

/* ---------- Strings ---------- */

export interface StringState {
  row: number;
  /** Fret that stops the string now, fractional during a slide; 0 = nut or capo. */
  fret: number;
  /** Model x where the vibrating length begins. */
  x: number;
  /** Sideways displacement at the stop, in cm: bends and pull-off flicks. */
  push: number;
  /** Bend in semitones right now. */
  bend: number;
  /** 0 = silent, 1 = just struck. */
  energy: number;
  /** Belongs to the current step. */
  lit: boolean;
  /** How the sounding note was started. */
  attack: 'pluck' | 'H' | 'P' | 'slide';
  /** Seconds since the string was last set in motion. */
  age: number;
}

const ticksPer = (bpm: number) => (TICKS_PER_BEAT * Math.max(20, bpm || 0)) / 60;

/** Current size of a bend in semitones. Quintic up, hold, quintic back. */
export function bendAmount(b: Bend, tick: number, bpm: number): number {
  const sec = ticksPer(bpm), len = b.end - b.tick;
  const rise = Math.min(0.28 * sec, len * 0.45), back = Math.min(0.14 * sec, len * 0.2);
  const up = b.kind === 'bend' ? ramp(tick, b.tick + Math.min(0.05 * sec, len * 0.08), b.tick + Math.min(0.05 * sec, len * 0.08) + rise)
    : ramp(tick, b.tick - Math.min(0.12 * sec, len * 0.3), b.tick);
  const down = b.kind === 'release' ? ramp(tick, b.tick + len * 0.25, b.tick + len * 0.7) : ramp(tick, b.end - back, b.end);
  return b.semitones * up * (1 - down);
}
/** The three high strings are pushed up towards the low E; the low ones are pulled down. */
const bendDirection = (row: number, rows: number) => (row < rows / 2 ? 1 : -1);
const BEND_CM = 0.42;

/** When a slide starts to move: late, so the first note is heard, but never rushed. */
const glideStart = (s: { tick: number; land: number }, sec: number) => s.land - Math.min(0.34 * sec, (s.land - s.tick) * 0.7);
const PULL_S = 0.09;
const pullStart = (from: number, land: number, sec: number) => land - Math.min(PULL_S * sec, (land - from) * 0.4);

/** Sideways displacement of a string at a fret, from every bend and pull-off active on it. */
function pushAt(plan: HandPlan, row: number, tick: number, bpm: number): { push: number; bend: number } {
  const sec = ticksPer(bpm);
  let push = 0, bend = 0;
  for (let i = lastAt(plan.bends, tick + 0.12 * sec, (b) => b.tick); i >= 0 && i > lastAt(plan.bends, tick, (b) => b.tick) - 8; i--) {
    const b = plan.bends[i];
    if (b.row !== row || tick > b.end) continue;
    bend = Math.max(bend, bendAmount(b, tick, bpm));
  }
  push += bend * BEND_CM * bendDirection(row, plan.rows);
  for (let i = lastAt(plan.legatos, tick, (l) => l.tick), n = 0; i >= 0 && n < 8; i--, n++) {
    const l = plan.legatos[i];
    // The finger plucks towards the floor and lets go exactly on the landing note.
    if (l.kind === 'P' && l.row === row && tick < l.land) push -= 0.3 * ramp(tick, pullStart(l.tick, l.land, sec), l.land);
  }
  return { push, bend };
}

/** Everything the renderer needs to draw the strings at a tick. */
export function stringStates(plan: HandPlan, tick: number, bpm: number): StringState[] {
  const { steps } = plan.timeline;
  const sec = ticksPer(bpm);
  const i = steps.length ? stepAt(steps, tick) : -1;
  const chord = i >= 0 ? segmentFor(plan.timeline, tick) : undefined;
  return Array.from({ length: plan.rows }, (_, row): StringState => {
    const open = plan.capo ? fretX(plan.capo) : 0;
    const out: StringState = { row, fret: 0, x: open, push: 0, bend: 0, energy: 0, lit: false, attack: 'pluck', age: Infinity };
    for (let k = i; k >= 0 && k > i - 16; k--) {
      const s = steps[k], n = s.notes.find((x) => x.row === row);
      if (!n || s.tick > tick) continue;
      out.lit = k === i && tick <= s.end;
      // Picked chords ring on until the chord changes; a lone note stops with its step.
      const rings = tick <= s.end || (!!chord?.name && chord.tick <= s.tick);
      out.age = (tick - s.tick) / sec;
      out.fret = n.fret;
      const from = plan.legatos.find((l) => l.row === row && l.land === s.tick && l.to === n.fret);
      const slid = plan.slides.find((l) => l.row === row && l.land === s.tick && l.to === n.fret);
      out.attack = slid ? 'slide' : (from?.kind ?? 'pluck');
      const start = { pluck: 1, H: 0.8, P: 0.85, slide: 0.65 }[out.attack];
      out.energy = rings ? start * Math.exp(-1.5 * out.age) : 0;
      const slide = plan.slides.find((l) => l.row === row && l.tick === s.tick);
      if (slide && tick <= Math.max(s.end, slide.land)) {
        out.fret = mix(slide.from, slide.to, ramp(tick, glideStart(slide, sec), slide.land));
        out.energy = Math.max(out.energy, 0.45);
      }
      break;
    }
    if (out.fret > 0) {
      const holder = FINGERS.map((f) => plan.holds[f][lastAt(plan.holds[f], tick, (h) => h.start)]).find((h) => h && tick < h.end && covers(h, row) && h.fret === Math.round(out.fret));
      out.x = holder && holder.fret === out.fret ? holder.x : fingerX(out.fret, plan.capo);
    }
    Object.assign(out, pushAt(plan, row, tick, bpm));
    return out;
  });
}

/* ---------- Pose ---------- */

export type FingerAction = 'hover' | 'travel' | 'press' | 'anchor' | 'hammer' | 'pull' | 'slide' | 'bend';
export interface FingerPose {
  id: FingerId;
  action: FingerAction;
  /** On the string, holding it down. */
  press: boolean;
  /** Height of the fingertip above its pressed position, in cm. */
  lift: number;
  /** The fret it presses, or null in the air. Fractional while sliding. */
  fret: number | null;
  /** Rows covered while pressing. */
  rows: [number, number] | null;
  knuckle: Vec3;
  mcp: Vec3;
  pip: Vec3;
  dip: Vec3;
  tip: Vec3;
  /** Flexion in radians: 0 = straight. */
  flex: { mcp: number; pip: number; dip: number };
}
export interface HandPose3d {
  fingers: FingerPose[];
  palm: Vec3;
  wrist: { at: Vec3; flexion: number; deviation: number; pronation: number };
  elbow: Vec3;
  thumb: { joints: Vec3[]; mode: 'anchor' | 'wrap'; wrap: number };
}

const MOVE_S = 0.22;
const RELEASE_S = 0.12;
const STRIKE_S = 0.07;

/** When the palm sets off for its placement `i`. Long shifts take longer; a slide carries the whole hand along with it. */
function shiftStart(plan: HandPlan, i: number, sec: number): number {
  const a = plan.frames[i - 1], b = plan.frames[i];
  const slide = plan.slides.find((s) => s.land === b.tick);
  if (slide) return Math.max(a.tick, glideStart(slide, sec));
  return b.tick - Math.min((MOVE_S * 1.15 + Math.min(0.15, distance([...b.frame.slice(0, 3)] as Vec3, [...a.frame.slice(0, 3)] as Vec3) * 0.01)) * sec, (b.tick - a.tick) * 0.6);
}

/** Palm placement, eased into each step that needs a new one. The palm leads the fingers slightly. */
function frameAt(plan: HandPlan, tick: number, sec: number): { frame: Frame; wrap: number } {
  const keys = plan.frames;
  const i = Math.max(0, lastAt(keys, tick, (k) => k.tick));
  const a = keys[i], b = keys[i + 1];
  if (!b || (a.frame === b.frame && a.wrap === b.wrap)) return a;
  const u = ramp(tick, shiftStart(plan, i + 1, sec), b.tick);
  return { frame: a.frame.map((v, k) => mix(v, b.frame[k], u)) as Frame, wrap: mix(a.wrap, b.wrap, u) };
}

interface TipState {
  tip: Vec3;
  /** How much the finger belongs to the relaxed hand rather than to a contact. */
  free: number;
  bar: number;
  action: FingerAction;
  hold: Hold | null;
  fret: number | null;
}

function tipState(plan: HandPlan, finger: FingerId, tick: number, sec: number, bpm: number, home: Vec3): TipState {
  const list = plan.holds[finger];
  const i = lastAt(list, tick, (h) => h.start);
  const a = i >= 0 ? list[i] : undefined, b = list[i + 1];
  const bar = (h: Hold | undefined) => (h && h.to > h.from ? 1 : 0);

  // How far the old contact has been left (u1) and the new one reached (u2), 0..1.
  let u1 = a ? 0 : 1, u2 = 0, leave = -Infinity, arrive = Infinity, left = -Infinity;
  const last = a ? (a.played.findLast((t) => t <= tick) ?? a.start) : -Infinity;
  const sliding = !!a && !!b && a.departure === 'slide' && b.arrival === 'slide' && b.start === a.end;
  if (a && !sliding) {
    const spare = a.end - Math.max(a.start, last);
    // At the end of the song nothing else needs the hand: it lets go after the last note, not before.
    const final = !b && a.end >= (plan.timeline.steps.at(-1)?.end ?? 0);
    if (a.departure === 'pull' || a.glideTo !== undefined || final) {
      leave = a.end;
      left = a.end + Math.min(RELEASE_S * sec, b ? (b.start - a.end) * 0.6 : Infinity);
      // No gap before the next contact: let go a moment early instead.
      if (left - leave < 0.02 * sec) [leave, left] = [a.end - Math.min(0.05 * sec, spare * 0.25), a.end];
    } else {
      leave = a.end - Math.min(RELEASE_S * sec, spare * 0.5);
      left = a.end;
      if (b && b.start - a.end < 0.02 * sec) leave = a.end - Math.min(MOVE_S * sec, spare * 0.6);
      // When the whole hand shifts, the finger lets go as the palm sets off, instead of being dragged along.
      const k = lastAt(plan.frames, a.end, (f) => f.tick);
      if (k > 0 && plan.frames[k].tick === a.end && plan.frames[k].frame !== plan.frames[k - 1].frame) leave = Math.max(last, Math.min(leave, shiftStart(plan, k, sec)));
    }
  }
  const strike = b?.arrival === 'hammer' ? Math.min(STRIKE_S * sec, (b.start - Math.max(leave, b.start - MOVE_S * sec)) * 0.4) : 0;
  if (b && !sliding) {
    arrive = b.start - strike;
    left = Math.min(left, Math.max(arrive, leave + 1e-3));
    u2 = ramp(tick, Math.max(arrive - MOVE_S * sec, leave), arrive);
  }
  if (a && !sliding) u1 = ramp(tick, leave, left);

  const shift = (h: Hold, p: Vec3): Vec3 => {
    const on = Math.max(...Array.from({ length: h.to - h.from + 1 }, (_, k) => Math.abs(pushAt(plan, h.from + k, tick, bpm).push)));
    if (!on) return p;
    // Only the finger stopping the sounding fret bends; helpers behind it ride along with the string.
    const row = Array.from({ length: h.to - h.from + 1 }, (_, k) => h.from + k).find((r) => Math.abs(pushAt(plan, r, tick, bpm).push) === on)!;
    return h.to > h.from ? p : [p[0], p[1], p[2] + pushAt(plan, row, tick, bpm).push];
  };

  if (a && sliding) {
    const s = plan.slides.find((x) => x.land === b!.start && covers(a, x.row)) ?? { tick: a.start, land: a.end };
    const u = ramp(tick, Math.max(last, glideStart(s, sec)), a.end);
    const fret = mix(a.fret, b!.fret, u), from = contactPoint(plan, a), to = contactPoint(plan, b!);
    const x = fingerX(fret, plan.capo) + mix(a.x - fingerX(a.fret, plan.capo), b!.x - fingerX(b!.fret, plan.capo), u);
    return { tip: [x, stringY(x) + TIP_LIFT, mix(from[2], to[2], u)], free: 0, bar: mix(bar(a), bar(b), u), action: u > 0 ? 'slide' : 'press', hold: a, fret };
  }
  let pa: Vec3 = home, fret: number | null = a?.fret ?? null;
  let gliding = false;
  if (a) {
    if (a.glideTo !== undefined) {
      const g = ramp(tick, glideStart({ tick: last, land: a.end }, sec), a.end);
      fret = mix(a.fret, a.glideTo, g);
      gliding = g > 0 && g < 1;
    }
    pa = shift(a, contactPoint(plan, a, fret!));
    // After a pull-off the finger leaves from where it plucked, not from the fretted spot.
    if (a.departure === 'pull' && tick >= a.end) pa = [pa[0], pa[1], pa[2] - 0.3 - 0.5 * u1];
  }
  if (a && u1 === 0 && u2 === 0 && !(a.departure === 'pull' && tick >= a.end)) {
    const pushed = pushAt(plan, a.from, tick, bpm);
    const plucking = a.departure === 'pull' && tick >= pullStart(last, a.end, sec) && tick < a.end;
    const struck = a.arrival === 'hammer' && tick - a.start < 0.1 * sec;
    const action: FingerAction = gliding ? 'slide' : plucking ? 'pull' : struck ? 'hammer' : pushed.bend > 0.01 && a.from === a.to ? 'bend' : tick - last < 1 || last === stepStart(plan, tick) ? 'press' : 'anchor';
    return { tip: pa, free: 0, bar: bar(a), action, hold: a, fret };
  }

  const pb = b ? shift(b, contactPoint(plan, b)) : home;
  // Co-articulation: a free finger drifts towards its next contact well before it has to land there.
  let rest = home;
  if (b) {
    const early = Math.max(leave, arrive - 0.9 * sec);
    rest = mixV(home, [pb[0], Math.max(home[1], pb[1] + 1), pb[2]], 0.45 * ramp(tick, early, Math.max(early + 1e-3, arrive - MOVE_S * sec * 0.5)));
  }
  const wa = 1 - u1, wb = u2, free = clamp(1 - wa - wb, 0, 1);
  const tip = add(add(mul(pa, wa), mul(pb, wb)), mul(rest, free));
  const apart = a && b ? clamp(distance(pa, pb) / 3, 0.25, 1) : 1;
  tip[1] += 0.45 * apart * (a ? hump(u1) + hump(u2) : hump(u2));
  let action: FingerAction = free > 0.999 ? 'hover' : 'travel';
  if (strike > 0) {
    // Cocked above the string, then thrown down. The fall is a quintic of a squared clock: slow start, hard landing.
    const fall = clamp((tick - arrive) / strike, 0, 1);
    tip[1] += 1.15 * u2 * (1 - quintic(fall * fall));
    if (u2 > 0.5) action = 'hammer';
  }
  if (a?.departure === 'pull' && tick >= a.end && u1 < 1) action = 'pull';
  return { tip, free, bar: bar(a) * wa + bar(b) * wb, action, hold: null, fret: null };
}
const stepStart = (plan: HandPlan, tick: number) => plan.timeline.steps[stepAt(plan.timeline.steps, tick)]?.tick;

const angle = (a: Vec3, b: Vec3) => Math.acos(clamp(dot(unit(a), unit(b)), -1, 1));

/**
 * The whole hand at a tick. `reducedMotion` holds each step's pose and drops everything in between.
 */
export function handPoseAt(plan: HandPlan, tick: number, bpm: number, reducedMotion = false): HandPose3d {
  const sec = ticksPer(bpm);
  const t = reducedMotion ? (stepStart(plan, tick) ?? tick) : tick;
  // A still pose sits on the onset itself: nothing has begun to lift yet.
  const { frame, wrap } = frameAt(plan, t, sec);

  const knuckles = FINGERS.map((f) => place(frame, KNUCKLES[f]));
  const homes = FINGERS.map((f, k): Vec3 => {
    const L = BONES[f], v = turn([0, 0, 0.66 * (L[0] + L[1] + L[2])], frame[3], 0);
    const x = knuckles[k][0] + v[0];
    return [x, stringY(x) + TIP_LIFT + 1 + 0.12 * k, clamp(knuckles[k][2] + v[2], -2.4, 2.2)];
  });
  const states = FINGERS.map((f, k) => tipState(plan, f, t, sec, bpm, homes[k]));

  // Tendons are shared: a free finger follows its neighbours a little.
  const tips = states.map((s, k): Vec3 => {
    if (s.free <= 0) return s.tip;
    let pull: Vec3 = [0, 0, 0];
    for (const n of [k - 1, k + 1]) if (states[n]) pull = add(pull, sub(states[n].tip, homes[n]));
    const moved = add(s.tip, [0.06 * s.free * pull[0], 0.12 * s.free * pull[1], 0.14 * s.free * pull[2]]);
    return [moved[0], Math.max(s.tip[1] - 0.3 * s.free, moved[1]), moved[2]];
  });

  const forearm = unit(turn([0.5, -0.5, -0.7], frame[3], frame[4] * 0.5));
  const fingers = FINGERS.map((f, k): FingerPose => {
    const L = BONES[f], s = states[k], tip = tips[k];
    let joints = curl(knuckles[k], tip, L, [0, 1, 0]);
    if (s.bar > 0) {
      // A barre lays the outer bones flat along the fret; the knuckle gives way to keep the first bone's length.
      const pip = add(tip, [0, 0.12, -(L[1] + L[2])]), dip = add(tip, [0, 0.06, -L[2]]);
      const flatDip = add(tip, mul(unit(sub(dip, tip)), L[2])), flatPip = add(flatDip, mul(unit(sub(pip, flatDip)), L[1]));
      joints = blendChain(joints, [add(flatPip, mul(unit(sub(knuckles[k], flatPip)), L[0])), flatPip, flatDip, tip], s.bar, L);
    }
    const [mcp, pip, dip, end] = joints;
    const bones = [sub(pip, mcp), sub(dip, pip), sub(end, dip)];
    const press = s.hold !== null;
    return {
      id: f, action: s.action, press, fret: s.fret, rows: s.hold ? [s.hold.from, s.hold.to] : null,
      lift: Math.max(0, end[1] - stringY(end[0]) - TIP_LIFT),
      knuckle: knuckles[k], mcp, pip, dip, tip: end,
      flex: { mcp: angle(mul(forearm, -1), bones[0]), pip: angle(bones[0], bones[1]), dip: angle(bones[1], bones[2]) },
    };
  });

  // The wrist drops and bends more as the fingers reach for the low strings; bending rotates the forearm.
  const reach = clamp((frame[2] + 5.4) / 3, -1, 1);
  const bend = FINGERS.reduce((m, _, k) => (states[k].action === 'bend' ? Math.max(m, Math.abs(pushAt(plan, states[k].hold!.from, t, bpm).push)) : m), 0);
  const pronation = frame[4] + bend * 0.16;
  const flexion = 0.35 + 0.2 * reach;
  const wristAt = place([frame[0], frame[1], frame[2], frame[3], pronation], [0.5, -4.5 - 0.7 * reach, -5.9 + 0.5 * reach]);
  const elbow = add(wristAt, mul(forearm, 20));

  // Thumb: its pad follows the outline of the neck from the middle of the back (90 degrees) over the edge (below 0).
  const thumbX = frame[0] + mix(-1.1, -2.3, wrap);
  const half = boardWidth(thumbX) / 2, a = mix(Math.PI / 2 + 0.12, -0.42, wrap), pad = 0.66;
  const tipAt: Vec3 = [thumbX, -0.67 - (1.65 + pad) * Math.sin(a), (half + pad) * Math.cos(a)];
  const root = place(frame, mixV([-2, -4.1, -3], [-1.9, -4.5, 0.1], wrap));
  const joints = curl(root, tipAt, THUMB_BONES, [0, -1, -0.15]);

  return {
    fingers,
    palm: [frame[0], frame[1], frame[2]],
    wrist: { at: wristAt, flexion, deviation: frame[3], pronation },
    elbow,
    thumb: { joints, mode: wrap > 0.5 ? 'wrap' : 'anchor', wrap },
  };
}

/**
 * Where the camera looks: a weighted average of the coming palm positions. Being an average over time rather than
 * a follower, it is smooth while playing and still the same for every visit to the same tick.
 */
export function cameraFocus(plan: HandPlan, tick: number, narrow = false): { center: number; span: number } {
  const keys = plan.frames, width = TICKS_PER_BEAT * 5, mid = tick + TICKS_PER_BEAT;
  let total = 0, sum = 0;
  for (let i = Math.max(0, lastAt(keys, mid - width, (k) => k.tick)); i < keys.length && keys[i].tick < mid + width; i++) {
    const from = Math.max(mid - width, i ? keys[i].tick : -Infinity), to = Math.min(mid + width, keys[i + 1]?.tick ?? Infinity);
    // Integral of a raised bump over the time this placement lasts.
    const f = (t: number) => { const v = clamp((t - mid) / width, -1, 1); return v - (2 * v ** 3) / 3 + v ** 5 / 5; };
    const weight = f(to) - f(from);
    const x = keys[i].frame[0];
    total += weight;
    sum += weight * x;
  }
  const x = total > 0 ? sum / total : keys[0].frame[0];
  const span = narrow ? 27 : 40;
  // Near the nut the headstock stays in the picture.
  return { center: Math.max(x, span * 0.2), span };
}

/** How often each finger leaves the strings between two ticks. Lower is calmer. */
export function countLifts(plan: HandPlan, from: number, to: number): Record<FingerId, number> {
  const out = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const f of FINGERS) out[f] = plan.holds[f].filter((h) => h.end > from && h.end < to && h.departure !== 'slide').length;
  return out;
}
