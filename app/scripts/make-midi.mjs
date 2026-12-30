// Builds a tiny synthetic MIDI file for tests: two notes, then an F chord, a drum hit and a tempo change.
export function makeMidi({ format = 1 }) {
  const str = (s) => [...s].map((c) => c.charCodeAt(0));
  const u32 = (v) => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const varlen = (v) => (v < 128 ? [v] : [...varlen(v >>> 7).map((b) => b | 128), v & 127]);
  const chunk = (name, data) => [...str(name), ...u32(data.length), ...data];
  const PPQ = 96;
  const F = [41, 48, 53, 57, 60, 65];

  const events = []; // [tick, bytes]
  const tempo = (tick, us) => events.push([tick, [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255], 'meta']);
  tempo(0, 500000);
  tempo(2 * PPQ, 1000000);
  const note = (pitch, start, length, channel = 0) => {
    events.push([start, [0x90 | channel, pitch, 90]]);
    events.push([start + length, [0x90 | channel, pitch, 0]]); // note-on with velocity 0 = off
  };
  note(48, 0, PPQ);
  note(50, PPQ, PPQ);
  for (const p of F) note(p, 2 * PPQ, 2 * PPQ);
  note(36, 0, PPQ, 9);

  const track = (list) => {
    const data = [];
    let at = 0;
    let running = -1;
    for (const [tick, bytes, meta] of [...list].sort((a, b) => a[0] - b[0])) {
      data.push(...varlen(tick - at));
      at = tick;
      if (!meta && bytes[0] === running) data.push(...bytes.slice(1));
      else data.push(...bytes);
      running = meta ? -1 : bytes[0];
    }
    data.push(0, 0xff, 0x2f, 0);
    return chunk('MTrk', data);
  };
  const tracks = format === 0 ? [track(events)] : [track(events.filter((e) => e[2])), track(events.filter((e) => !e[2]))];
  return new Uint8Array([...chunk('MThd', [0, format, 0, tracks.length, 0, PPQ]), ...tracks.flat()]);
}

/**
 * A long synthetic .mid for timing the solver, 8th notes apart: `slices` onsets, each a single note or,
 * with `chords`, sometimes a dyad or a chord. Fixed pseudo-random seed.
 */
export function makeLongMidi(slices, { chords = true } = {}) {
  const u32 = (v) => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const shapes = [[41, 48, 53, 57, 60, 65], [45, 52, 57, 60, 64], [48, 52, 55, 60, 64], [43, 47, 50, 55, 59, 67], [50, 57, 62, 65]];
  let seed = 1;
  const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const data = [];
  for (let i = 0; i < slices; i++) {
    const kind = chords ? rand(10) : 0;
    const low = 45 + rand(15);
    const pitches = kind < 6 ? [40 + rand(30)] : kind < 8 ? [low, low + 7] : shapes[rand(shapes.length)];
    for (const p of pitches) data.push(0, 0x90, p, 90);
    pitches.forEach((p, k) => data.push(k ? 0 : 48, 0x80, p, 0));
  }
  data.push(0, 0xff, 0x2f, 0);
  const header = [...'MThd'].map((c) => c.charCodeAt(0)).concat(u32(6), [0, 0, 0, 1, 0, 96]);
  const track = [...'MTrk'].map((c) => c.charCodeAt(0)).concat(u32(data.length));
  return Buffer.concat([Buffer.from(header), Buffer.from(track), Buffer.from(data)]);
}
