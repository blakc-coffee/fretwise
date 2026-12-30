import type { ChordShape } from './shapes.ts';

export interface Lesson {
  id: string;
  title: string;
  mode: string;
  blurb: string;
  shapes: Record<string, ChordShape>;
  tex: string;
  /** The source had no rhythm (text tab): equal practice beats, supplied positions only. */
  untimed?: boolean;
}

const meta = import.meta.glob<Omit<Lesson, 'tex'>>('../presets/*.json', { eager: true, import: 'default' });
const tex = import.meta.glob<string>('../presets/*.alphatex', { eager: true, query: '?raw', import: 'default' });

export const PRESETS: Lesson[] = Object.keys(meta)
  .sort()
  .map((k) => ({ ...meta[k], tex: tex[k.replace('.json', '.alphatex')] }));

/** Validate user-supplied lesson metadata; throws with a readable message. */
export function parseMeta(json: string): Omit<Lesson, 'id' | 'tex'> {
  const raw = JSON.parse(json);
  if (!raw || typeof raw !== 'object') throw new Error('JSON must be an object');
  const shapes = raw.shapes ?? {};
  for (const [name, s] of Object.entries(shapes) as [string, any][]) {
    for (const key of ['frets', 'fingers']) {
      if (!Array.isArray(s?.[key]) || s[key].length !== 6 || !s[key].every((n: unknown) => Number.isInteger(n) && (n as number) >= -1 && (n as number) <= 24))
        throw new Error(`shapes.${name}.${key} needs 6 whole numbers (low E to high e)`);
    }
    if (s.barre && !['fret', 'from', 'to', 'finger'].every((k) => Number.isInteger(s.barre[k])))
      throw new Error(`shapes.${name}.barre needs fret, from, to, finger`);
  }
  return { title: String(raw.title ?? 'My lesson'), mode: String(raw.mode ?? 'Custom'), blurb: String(raw.blurb ?? ''), shapes };
}
