import { assertInteger } from './validate.ts';

export interface Note {
  readonly id: string;
  readonly startTick: number;
  readonly durationTicks: number;
  readonly pitch: number;
  readonly velocity: number;
  readonly channel: number;
}

function compareNotes(a: Note, b: Note): number {
  return (
    a.startTick - b.startTick ||
    a.channel - b.channel ||
    a.pitch - b.pitch ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

const endOf = (n: Note): number => n.startTick + n.durationTicks;

/** Immutable interval index. A note sounds during [startTick, startTick + durationTicks). */
export class NoteIndex {
  readonly notes: readonly Note[];
  readonly endTick: number;
  /** maxEnd[mid] is the latest end within the implicit subtree rooted at mid. */
  private readonly maxEnd: number[];

  constructor(input: readonly Note[]) {
    const ids = new Set<string>();
    const notes = input.map((n) => {
      if (ids.has(n.id)) throw new Error(`duplicate note id: ${n.id}`);
      ids.add(n.id);
      assertInteger(n.startTick, 0, Number.MAX_SAFE_INTEGER, 'startTick');
      assertInteger(n.durationTicks, 1, Number.MAX_SAFE_INTEGER, 'durationTicks');
      assertInteger(endOf(n), 1, Number.MAX_SAFE_INTEGER, 'note end');
      assertInteger(n.pitch, 0, 127, 'pitch');
      assertInteger(n.velocity, 1, 127, 'velocity');
      assertInteger(n.channel, 0, 15, 'channel');
      return Object.freeze({ ...n });
    });
    this.notes = Object.freeze(notes.sort(compareNotes));
    this.maxEnd = new Array<number>(notes.length).fill(0);
    this.endTick = this.build(0, notes.length);
  }

  /** Stateless query, so the result does not depend on earlier playback or seeks. */
  activeAt(tick: number): Note[] {
    assertInteger(tick, 0, Number.MAX_SAFE_INTEGER, 'tick');
    const out: Note[] = [];
    this.visit(0, this.notes.length, tick, out);
    return out;
  }

  private build(lo: number, hi: number): number {
    if (lo >= hi) return 0;
    const mid = lo + Math.floor((hi - lo) / 2);
    const max = Math.max(endOf(this.notes[mid]!), this.build(lo, mid), this.build(mid + 1, hi));
    this.maxEnd[mid] = max;
    return max;
  }

  private visit(lo: number, hi: number, tick: number, out: Note[]): void {
    if (lo >= hi) return;
    const mid = lo + Math.floor((hi - lo) / 2);
    if (this.maxEnd[mid]! <= tick) return;
    this.visit(lo, mid, tick, out);
    const note = this.notes[mid]!;
    if (note.startTick > tick) return;
    if (endOf(note) > tick) out.push(note);
    this.visit(mid + 1, hi, tick, out);
  }
}
