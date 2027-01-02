import { NoteIndex, type Note } from './note-index.ts';
import { TempoMap, type TempoChange } from './tempo-map.ts';
import { assertInteger } from './validate.ts';

export interface Song {
  readonly ppq: number;
  readonly tempos?: readonly TempoChange[];
  readonly notes: readonly Note[];
  /** Optional explicit end, for trailing silence. Must not cut off a note. */
  readonly endTick?: number;
}

export interface StateChange {
  readonly tick: number;
  readonly active: readonly Note[];
  readonly started: readonly Note[];
  readonly stopped: readonly Note[];
}

export class TimingEngine {
  readonly tempoMap: TempoMap;
  readonly durationTicks: number;
  readonly durationMs: number;
  private readonly index: NoteIndex;

  constructor(song: Song) {
    this.tempoMap = new TempoMap(song.ppq, song.tempos);
    this.index = new NoteIndex(song.notes);
    const end = song.endTick ?? this.index.endTick;
    assertInteger(end, this.index.endTick, this.tempoMap.maxTick, 'endTick');
    this.durationTicks = end;
    this.durationMs = this.tempoMap.tickToMs(end);
  }

  activeAtTick(tick: number): Note[] {
    return this.index.activeAt(tick);
  }

  activeAtMs(ms: number): Note[] {
    return this.index.activeAt(this.tempoMap.msToTick(ms));
  }

  createCursor(): PlaybackCursor {
    return new PlaybackCursor(this);
  }
}

/**
 * Tracks which notes are sounding and reports the difference on each seek.
 * It works forwards and backwards. A note lying entirely between two positions
 * is not reported: this is state synchronization, not an event scheduler.
 */
export class PlaybackCursor {
  private active: readonly Note[] = [];

  constructor(private readonly engine: TimingEngine) {}

  seekTick(tick: number): StateChange {
    const next = this.engine.activeAtTick(tick);
    const before = new Set(this.active.map((n) => n.id));
    const after = new Set(next.map((n) => n.id));
    const change: StateChange = {
      tick,
      active: next,
      started: next.filter((n) => !before.has(n.id)),
      stopped: this.active.filter((n) => !after.has(n.id)),
    };
    this.active = [...next];
    return change;
  }

  seekMs(ms: number): StateChange {
    return this.seekTick(this.engine.tempoMap.msToTick(ms));
  }

  /** Releases everything, for example when playback stops. */
  reset(): readonly Note[] {
    const stopped = this.active;
    this.active = [];
    return stopped;
  }
}
