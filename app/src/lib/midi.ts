// Minimal Standard MIDI File reader (format 0 and 1): notes and tempo map only. No dependencies.

export const MAX_MIDI_BYTES = 2 * 1024 * 1024;
export const MAX_MIDI_NOTES = 20000;

export interface MidiNote {
  pitch: number;
  /** Seconds, through the tempo map. */
  onset: number;
  duration: number;
  /** Musical time in quarter notes. */
  beat: number;
  beats: number;
  track: number;
}
export interface MidiSong {
  format: number;
  notes: MidiNote[];
  /** Tempo changes, always starting at beat 0. */
  tempos: { beat: number; seconds: number; bpm: number }[];
  /** Notes on channel 10 (drums), which are left out. */
  drumNotes: number;
}

export function parseMidi(bytes: Uint8Array): MidiSong {
  if (bytes.length > MAX_MIDI_BYTES) throw new Error('MIDI file is larger than 2 MB.');
  let at = 0;
  let limit = bytes.length;
  const byte = () => {
    if (at >= limit) throw new Error('MIDI file is truncated.');
    return bytes[at++];
  };
  const uint = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 256 + byte();
    return v;
  };
  const varlen = () => {
    let v = 0;
    for (let i = 0; i < 4; i++) {
      const b = byte();
      v = v * 128 + (b & 0x7f);
      if (b < 0x80) return v;
    }
    throw new Error('Bad variable-length number in MIDI file.');
  };
  const tag = () => String.fromCharCode(byte(), byte(), byte(), byte());

  if (bytes.length < 14 || tag() !== 'MThd') throw new Error('Not a MIDI file.');
  const headerLength = uint(4);
  const format = uint(2);
  const tracks = uint(2);
  const division = uint(2);
  at = 8 + headerLength;
  if (format > 1) throw new Error(`MIDI format ${format} is not supported (only 0 and 1).`);
  if (division & 0x8000 || division === 0) throw new Error('SMPTE-timed MIDI files are not supported.');

  const raw: { pitch: number; start: number; end: number; track: number }[] = [];
  const tempoEvents: { tick: number; usPerQuarter: number }[] = [];
  let drumNotes = 0;

  for (let track = 0; track < tracks && at + 8 <= bytes.length; ) {
    limit = bytes.length;
    const name = tag();
    const length = uint(4);
    const end = at + length;
    if (end > bytes.length) throw new Error('MIDI file is truncated.');
    if (name !== 'MTrk') {
      at = end;
      continue;
    }
    limit = end;
    let tick = 0;
    let status = 0;
    // Notes waiting for their note-off, keyed by channel and pitch (first on, first off).
    const open = new Map<number, number[]>();
    const close = (key: number, start: number) => {
      raw.push({ pitch: key & 0x7f, start, end: tick, track });
      if (raw.length > MAX_MIDI_NOTES) throw new Error(`MIDI file has more than ${MAX_MIDI_NOTES} notes.`);
    };
    while (at < end) {
      tick += varlen();
      let first = byte();
      if (first === 0xff) {
        const type = byte();
        const size = varlen();
        if (at + size > end) throw new Error('MIDI file is truncated.');
        if (type === 0x51 && size === 3) tempoEvents.push({ tick, usPerQuarter: bytes[at] * 65536 + bytes[at + 1] * 256 + bytes[at + 2] });
        at += size;
        if (type === 0x2f) break;
        continue;
      }
      if (first === 0xf0 || first === 0xf7) {
        const size = varlen();
        at += size;
        status = 0;
        continue;
      }
      if (first >= 0x80) {
        if (first >= 0xf0) throw new Error('Unsupported MIDI event.');
        status = first;
        first = byte();
      } else if (!status) throw new Error('Bad running status in MIDI file.');
      const kind = status & 0xf0;
      const channel = status & 0x0f;
      const second = kind === 0xc0 || kind === 0xd0 ? 0 : byte();
      if (kind !== 0x90 && kind !== 0x80) continue;
      const on = kind === 0x90 && second > 0;
      if (channel === 9) {
        if (on) drumNotes++;
        continue;
      }
      const key = channel * 128 + first;
      if (on) (open.get(key) ?? open.set(key, []).get(key)!).push(tick);
      else {
        const start = open.get(key)?.shift();
        if (start !== undefined) close(key, start);
      }
    }
    // A note with no note-off lasts to the end of its track rather than being dropped.
    for (const [key, starts] of open) for (const start of starts) close(key, start);
    at = end;
    track++;
  }

  tempoEvents.sort((a, b) => a.tick - b.tick);
  const map = [{ tick: 0, seconds: 0, usPerQuarter: 500000 }];
  for (const e of tempoEvents) {
    const last = map.at(-1)!;
    const seconds = last.seconds + ((e.tick - last.tick) / division) * (last.usPerQuarter / 1e6);
    if (e.tick === last.tick) last.usPerQuarter = e.usPerQuarter;
    else map.push({ tick: e.tick, seconds, usPerQuarter: e.usPerQuarter });
  }
  const seconds = (tick: number) => {
    let lo = 0;
    let hi = map.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (map[mid].tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    return map[lo].seconds + ((tick - map[lo].tick) / division) * (map[lo].usPerQuarter / 1e6);
  };

  return {
    format,
    drumNotes,
    tempos: map.map((t) => ({ beat: t.tick / division, seconds: t.seconds, bpm: 60e6 / t.usPerQuarter })),
    notes: raw
      .sort((a, b) => a.start - b.start || a.pitch - b.pitch)
      .map((n) => ({
        pitch: n.pitch,
        track: n.track,
        onset: seconds(n.start),
        duration: seconds(n.end) - seconds(n.start),
        beat: n.start / division,
        beats: (n.end - n.start) / division,
      })),
  };
}
