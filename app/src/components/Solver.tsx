import { useEffect, useMemo, useState } from 'react';
import { startSolve, type SolveReply } from '../lib/solverClient.ts';
import ChordBox from './ChordBox.tsx';
import Fretboard from './Fretboard.tsx';
import { PRESETS, STANDARD_TUNING, type Pin } from '../lib/fingeringDp.ts';
import { MAX_MIDI_BYTES, parseMidi, type MidiNote, type MidiSong } from '../lib/midi.ts';
import { noteName, parseNotes, toTimeline } from '../lib/solverInput.ts';

// An original little exercise: a scale, three shapes and an F barre.
const EXAMPLE = 'C3 D3 E3 F3 G3 A3 B3 C4 [C3 E3 G3 C4 E4] [A2 E3 A3 C4 E4] [F2 C3 F3 A3 C4 F4] [G2 B2 D3 G3 B3 G4]';

interface Loaded {
  title: string;
  kind: 'typed' | 'midi';
  song: Pick<MidiSong, 'notes' | 'drumNotes'>;
}

/** A finished solve, kept together with the input it was computed from. */
interface Result extends Extract<SolveReply, { solution: unknown }> {
  request: object;
  source: MidiNote[];
  loaded: Loaded;
  timeline: ReturnType<typeof toTimeline>;
}

export default function Solver({ open, leftHanded, narrow }: { open: boolean; leftHanded: boolean; narrow: boolean }) {
  const [text, setText] = useState(EXAMPLE);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [track, setTrack] = useState<number | 'all'>('all');
  const [preset, setPreset] = useState<keyof typeof PRESETS>('beginner');
  const [capo, setCapo] = useState(0);
  const [pins, setPins] = useState<Pin[]>([]);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');

  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => setPlaying(false), [open]);

  const show = (title: string, kind: Loaded['kind'], song: Loaded['song']) => {
    setLoaded({ title, kind, song });
    setTrack(song.notes.length ? song.notes.reduce((a, n) => Math.min(a, n.track), Infinity) : 'all');
    setPins([]);
    setAt(0);
    setPlaying(false);
    setError('');
  };
  const solveText = () => {
    try {
      show('Typed notes', 'typed', { notes: parseNotes(text), drumNotes: 0 });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const readFile = async (file: File) => {
    try {
      if (!/\.midi?$/i.test(file.name)) throw new Error('Choose a .mid or .midi file.');
      if (file.size > MAX_MIDI_BYTES) throw new Error('MIDI file is larger than 2 MB.');
      const song = parseMidi(new Uint8Array(await file.arrayBuffer()));
      if (!song.notes.length) throw new Error('This MIDI file has no pitched notes.');
      show(file.name, 'midi', song);
      setText('');
    } catch (e) {
      setError(`Could not read ${file.name}: ${(e as Error).message}`);
    }
  };

  const tracks = useMemo(() => [...new Set(loaded?.song.notes.map((n) => n.track))].sort((a, b) => a - b), [loaded]);
  const source: MidiNote[] = useMemo(
    () => loaded?.song.notes.filter((n) => track === 'all' || n.track === track) ?? [],
    [loaded, track],
  );
  // A new object whenever the input changes; a result is current only if it answers this one.
  const request = useMemo(() => ({ notes: source, options: { preset, capo, pinnedNotes: pins } }), [source, preset, capo, pins]);
  useEffect(() => {
    if (!request.notes.length) return;
    setPlaying(false);
    return startSolve(request.notes, request.options, (reply) => {
      if ('error' in reply) return setError(`Solver failed: ${reply.error}`);
      setResult({ ...reply, request, source: request.notes, loaded: loaded!, timeline: toTimeline(reply.solution, request.notes, request.options.capo) });
    });
  }, [request]);
  const solving = source.length > 0 && result?.request !== request;

  const count = result?.timeline.steps.length ?? 0;
  const i = Math.min(at, Math.max(0, count - 1));

  // Silent playback: hold each slice until the next one's onset.
  useEffect(() => {
    if (!playing || !result) return;
    const { slices } = result.solution;
    if (i + 1 >= slices.length) return setPlaying(false);
    const t = setTimeout(() => setAt(i + 1), Math.max(30, (slices[i + 1].onset - slices[i].onset) * 1000));
    return () => clearTimeout(t);
  }, [playing, i, result]);

  const timeline = result?.timeline;
  const slice = result?.solution.slices[i];
  const segment = timeline?.segments[i];
  const next = timeline?.segments[i + 1];
  const [first, last] = useMemo(() => {
    const top = timeline?.maxFret ?? 0;
    const width = narrow ? 6 : 12;
    if (top <= width) return [0, Math.max(5, top)];
    const frets = timeline!.steps[i]?.notes.map((n) => n.fret).filter((f) => f > 0) ?? [];
    const from = frets.length ? Math.max(0, Math.min(Math.min(...frets) - 1, top - width)) : 0;
    return [from, from + width];
  }, [timeline, narrow, i]);

  const bad = result?.solution.slices.flatMap((s, n) => (s.unplayable ? [{ n, s }] : [])) ?? [];
  const released = result?.solution.slices.filter((s) => s.releasedHeld).length ?? 0;
  const pin = (index: number, value: string) => {
    const [string, fret] = value.split(':').map(Number);
    setPins((old) => [...old.filter((p) => p.index !== index), ...(value ? [{ index, string, fret }] : [])]);
    setPlaying(false);
  };

  return (
    <section className="solver" data-testid="solver" data-solving={solving} data-engine={result?.engine}>
      <h2>MIDI / Note Solver</h2>
      {open && (
        <div className="solverbody">
          <p>Give it pitches and it picks a string, fret and finger for each note. Files are read in this browser; nothing is uploaded.</p>
          <p className="badge" data-testid="solver-badge">DP-computed fingering — verify comfort</p>
          <div className="row">
            <input type="text" aria-label="Notes" data-testid="solver-text" placeholder={loaded?.kind === 'midi' ? 'Type notes here to replace the MIDI file' : 'C3 E3 [F2 C3 F3]'} value={text} onChange={(e) => setText(e.target.value)} />
            <button data-testid="solver-solve" onClick={solveText}>Solve notes</button>
            <label className="file">MIDI file (.mid, up to 2 MB)
              <input type="file" data-testid="solver-file" accept=".mid,.midi" onChange={(e) => (e.target.files?.[0] && void readFile(e.target.files[0]), (e.target.value = ''))} />
            </label>
          </div>
          <div className="row" role="group" aria-label="Difficulty">
            {(['beginner', 'advanced'] as const).map((p) => (
              <button key={p} data-testid={`solver-${p}`} aria-pressed={preset === p} onClick={() => setPreset(p)}>
                {p === 'beginner' ? 'Beginner' : 'Advanced'} (frets 0–{PRESETS[p].maxFret})
              </button>
            ))}
            <label>Capo
              <select value={capo} onChange={(e) => (setCapo(Number(e.target.value)), setPins([]))}>
                {[0, 1, 2, 3, 4, 5, 6, 7].map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            {tracks.length > 1 && (
              <label>MIDI track
                <select data-testid="solver-track" value={track} onChange={(e) => (setTrack(e.target.value === 'all' ? 'all' : Number(e.target.value)), setPins([]), setAt(0))}>
                  {tracks.map((t) => <option key={t} value={t}>Track {t + 1} ({loaded!.song.notes.filter((n) => n.track === t).length} notes)</option>)}
                  <option value="all">All tracks together</option>
                </select>
              </label>
            )}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          {loaded && (
            <p className="source" data-testid="solver-source">
              Source: <b>{loaded.kind === 'midi' ? `MIDI file ${loaded.title}` : 'Typed notes'}</b>
              {solving && <span role="status"> · solving…</span>}
            </p>
          )}

          {result && timeline && slice && (
            <>
              <p data-testid="solver-summary">
                {result.loaded.title}: {result.source.length} notes in {count} slices, solved in {result.ms.toFixed(0)} ms, cost {result.solution.cost.total.toFixed(1)}.
                {result.loaded.song.drumNotes > 0 && ` ${result.loaded.song.drumNotes} drum note${result.loaded.song.drumNotes > 1 ? 's' : ''} left out.`}
              </p>
              {bad.length > 0 && (
                <div className="warn" data-testid="solver-unplayable">
                  <p>{bad.length} slice{bad.length > 1 ? 's' : ''} cannot be played and {bad.length > 1 ? 'are' : 'is'} shown empty:</p>
                  <ul>
                    {bad.slice(0, 5).map(({ n, s }) => (
                      <li key={n}>Slice {n + 1} ({s.notes.map((x) => noteName(result.source[x].pitch)).join(' ')}): {s.reason}</li>
                    ))}
                    {bad.length > 5 && <li>and {bad.length - 5} more</li>}
                  </ul>
                </div>
              )}
              {released > 0 && <p className="warn">{released} slice{released > 1 ? 's need' : ' needs'} a ringing note to be let go early.</p>}
              <div className="solverboxes">
                <ChordBox label="Solver now" segment={segment} leftHanded={leftHanded} />
                <ChordBox label="Solver next" segment={next ?? { name: null, tick: 0, end: 0, shape: null, note: 'End of notes' }} leftHanded={leftHanded} />
              </div>
              <Fretboard timeline={timeline} tick={segment!.tick} first={first} last={last} leftHanded={leftHanded} next={next} />
              <div className="row">
                <button data-testid="solver-prev" onClick={() => (setPlaying(false), setAt(Math.max(0, i - 1)))}>‹ Prev</button>
                <button data-testid="solver-next" onClick={() => (setPlaying(false), setAt(Math.min(count - 1, i + 1)))}>Next ›</button>
                <button data-testid="solver-play" onClick={() => (playing || i < count - 1 || setAt(0), setPlaying(!playing))}>{playing ? 'Pause' : 'Play (silent)'}</button>
                <input className="scrub" type="range" aria-label="Slice" min={0} max={count - 1} value={i} onChange={(e) => (setPlaying(false), setAt(Number(e.target.value)))} />
                <span data-testid="solver-position">{i + 1} / {count}</span>
              </div>
              <ul className="saved" data-testid="solver-notes">
                {slice.notes.map((x) => {
                  const n = result.solution.notes[x];
                  const chosen = pins.find((p) => p.index === x);
                  return (
                    <li key={x} className="row">
                      <span>
                        <b>{noteName(n.pitch)}</b>{' '}
                        {n.unplayable ? 'not placed' : `string ${n.string}, ${n.fret === 0 ? 'open' : `fret ${n.fret}, finger ${n.finger}`}${n.isBarre ? ' (barre)' : ''}`}
                      </span>
                      <label>Pin
                        <select data-testid="solver-pin" disabled={solving} value={chosen ? `${chosen.string}:${chosen.fret}` : ''} onChange={(e) => pin(x, e.target.value)}>
                          <option value="">Auto</option>
                          {STANDARD_TUNING.flatMap((openPitch, row) => {
                            const fret = n.pitch - openPitch - capo;
                            return fret >= 0 && fret <= 19 ? [<option key={row} value={`${row + 1}:${fret}`}>string {row + 1}, fret {fret}</option>] : [];
                          })}
                        </select>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <details>
                <summary>Cost breakdown</summary>
                <p>{Object.entries(result.solution.cost).map(([term, v]) => `${term} ${v.toFixed(1)}`).join(' · ')}</p>
              </details>
            </>
          )}
        </div>
      )}
    </section>
  );
}
