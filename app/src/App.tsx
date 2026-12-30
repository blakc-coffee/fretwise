import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import * as alphaTab from '@coderline/alphatab';
import ChordBox from './components/ChordBox.tsx';
import Creator from './components/Creator.tsx';
import Solver from './components/Solver.tsx';
import Fretboard from './components/Fretboard.tsx';
import Highway from './components/Highway.tsx';
import { MAX_MIDI_BYTES, parseMidi } from './lib/midi.ts';
import { startSolve } from './lib/solverClient.ts';
import { loadTheme, saveTheme, THEMES } from './lib/themes.ts';
import { asciiTabToTex, parseAsciiTab } from './music/asciiTab.ts';
import { mainTrack, midiToTex } from './music/midiImport.ts';
import { PRESETS, type Lesson } from './music/presets.ts';
import { buildTimeline, fretTracks, nextSegment, segmentAt, stepIndexAt, tuningLabel, type Segment, type Timeline } from './music/timeline.ts';
import { usePlayer } from './player.ts';

/** Playback rate limits, 1 = the speed written in the score. */
const SPEED = { min: 0.25, max: 1.25, step: 0.01 };
const VIEWS = { '0-5': [0, 5], '0-7': [0, 7], '0-12': [0, 12], '5-12': [5, 12] } as const;
const MODES = { '3d': '3D', flat: 'Flat', reel: 'Reel' } as const;
const PANELS = { library: 'Songs', tab: 'Tab', midi: 'MIDI', create: 'Create' } as const;
const TOOLS: Panel[] = ['tab', 'midi', 'create'];
type View = 'auto' | keyof typeof VIEWS;
type Loop = 'off' | 'all' | 'pair' | 'bars';
type Panel = keyof typeof PANELS;
const EXTENSIONS = /\.(gp|gp3|gp4|gp5|gpx|xml|musicxml|alphatex|mid|midi|txt)$/i;
const ACCEPT = '.gp,.gp3,.gp4,.gp5,.gpx,.xml,.musicxml,.alphatex,.mid,.midi,.txt';
const MAX_BYTES = 8 * 1024 * 1024;
/** Only `?practice=1` offers the original exercises; the regression tests use it. */
const PRACTICE = new URLSearchParams(location.search).get('practice') === '1';
/** Titles only: no notes or audio are bundled, so each card asks for the user's own tab. */
const SONGS = [
  { title: 'Under the Bridge', artist: 'Red Hot Chili Peppers' },
  { title: 'Wonderwall', artist: 'Oasis' },
  { title: 'Creep', artist: 'Radiohead' },
  { title: 'Forget Her', artist: 'Jeff Buckley' },
  { title: 'Wish You Were Here', artist: 'Pink Floyd' },
];
type Song = (typeof SONGS)[number];
const BLANK: Lesson = { id: 'new', title: 'New lesson', mode: 'Custom', blurb: '', shapes: {}, tex: '' };

interface Loaded {
  score: alphaTab.model.Score;
  track: number;
  lesson: Lesson;
  timeline: Timeline;
}

function parseTex(tex: string) {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(tex, new alphaTab.Settings());
  return importer.readScore();
}

/** A side sheet. Closed ones stay laid out (only hidden), so alphaTab can render and load audio inside. */
function Drawer({ id, panel, close, children }: { id: Panel; panel: Panel | null; close: () => void; children: ReactNode }) {
  return (
    <aside id={`drawer-${id}`} role={id === 'library' ? 'dialog' : undefined} className={`drawer${panel === id ? ' is-open' : ''}`} aria-label={PANELS[id]} data-testid={`drawer-${id}`}>
      <button className="close" data-testid={`close-${id}`} onClick={close} aria-label={`Close ${PANELS[id]}`}>✕</button>
      {children}
    </aside>
  );
}

export default function App() {
  const { host, api, position, ready, playing, tick: playerTick, seek, error, setError } = usePlayer();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState<Loop>('all');
  const [metronome, setMetronome] = useState(false);
  const [leftHanded, setLeftHanded] = useState(false);
  const [view, setView] = useState<View>('auto');
  const [mode, setMode] = useState<keyof typeof MODES>('3d');
  const [panel, setPanel] = useState<Panel | null>(PRACTICE ? null : 'library');
  const [busy, setBusy] = useState('');
  const [dragging, setDragging] = useState(false);
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 700px)').matches);
  const range = useRef<[number, number]>([0, Infinity]);
  const [online, setOnline] = useState(navigator.onLine);
  const [imports, setImports] = useState<Loaded[]>([]);
  const [tabText, setTabText] = useState('');
  const [tabBpm, setTabBpm] = useState('80');
  const [theme, setTheme] = useState(loadTheme);
  // A layout effect runs before the highway's own effect, which then reads the new colours.
  useLayoutEffect(() => void (document.documentElement.dataset.theme = theme), [theme]);
  const close = () => setPanel(null);

  // Opening the library moves focus to the current song; closing it hands focus back to its button.
  const libraryButton = useRef<HTMLButtonElement>(null);
  const library = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (panel !== 'library') return;
    const list = library.current!;
    (list.querySelector<HTMLElement>('[aria-current]') ?? list.querySelector('button'))?.focus({ preventScroll: true });
    return () => {
      const at = document.activeElement;
      if (!at || at === document.body || at.closest('#drawer-library')) libraryButton.current?.focus();
    };
  }, [panel]);

  // The menu closes on a choice, Escape, a press outside it, or focus moving elsewhere.
  const [menu, setMenu] = useState(false);
  const menuBox = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeMenu = () => {
    setMenu(false);
    menuButton.current?.focus();
  };
  useEffect(() => {
    if (!menu) return;
    const outside = (e: PointerEvent) => !menuBox.current?.contains(e.target as Node) && setMenu(false);
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, [menu]);

  // Drawers open below the top bar, so its buttons stay usable for switching between them.
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const observer = new ResizeObserver(() => document.documentElement.style.setProperty('--bar', `${bar.current!.offsetHeight}px`));
    observer.observe(bar.current!);
    return () => observer.disconnect();
  }, []);

  // Only "offline" is worth claiming: onLine=true does not prove the network works.
  useEffect(() => {
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', on);
    };
  }, []);

  useEffect(() => {
    const mq = matchMedia('(max-width: 700px)');
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  const show = useCallback((score: alphaTab.model.Score, lesson: Lesson, track?: number) => {
    const tracks = fretTracks(score);
    if (!tracks.length) throw new Error('This file has no fretted track (string and fret data), so there is nothing to show on the neck.');
    const index = track ?? tracks[0];
    const built = buildTimeline(score, index, new alphaTab.Settings(), lesson.shapes);
    // Guessed chord shapes would draw notes that a text tab never contained.
    const timeline = lesson.untimed ? { ...built, segments: built.segments.map(({ name: _name, shape: _shape, ...rest }) => rest as Segment) } : built;
    if (!timeline.steps.length) throw new Error('This track has no playable notes.');
    api.current!.stop();
    api.current!.playbackRange = null;
    api.current!.renderScore(score, [index]);
    seek(0);
    setError('');
    const entry = { score, track: index, lesson, timeline };
    setLoaded(entry);
    if (lesson.id.startsWith('file:')) setImports((list) => (list.some((x) => x.lesson.id === lesson.id) ? list.map((x) => (x.lesson.id === lesson.id ? entry : x)) : [...list, entry]));
  }, [api, seek, setError]);

  /** Load a lesson from alphaTex; returns false (and shows why) if it does not parse. */
  const open = useCallback((lesson: Lesson) => {
    try {
      show(parseTex(lesson.tex), lesson);
      return true;
    } catch (e) {
      const err = e as Error & { iterateDiagnostics?: () => Iterable<{ message: string }> };
      const detail = err.iterateDiagnostics ? [...err.iterateDiagnostics()].map((d) => d.message).join('; ') : '';
      setError(`Could not load “${lesson.title}”: ${detail || err.message}`);
      return false;
    }
  }, [show, setError]);

  useEffect(() => {
    if (PRACTICE) open(PRESETS[0]);
  }, [open]);

  /** A .mid file has no strings or fingers, so the solver works them out before it reaches the stage. */
  const importMidi = async (file: File, lesson: Lesson) => {
    if (file.size > MAX_MIDI_BYTES) throw new Error('MIDI file is larger than 2 MB.');
    const song = parseMidi(new Uint8Array(await file.arrayBuffer()));
    if (!song.notes.length) throw new Error('This MIDI file has no pitched notes.');
    const { notes, otherNotes } = mainTrack(song);
    setBusy('Working out fingering…');
    const reply = await new Promise<Parameters<Parameters<typeof startSolve>[2]>[0]>((done) => startSolve(notes, { preset: 'advanced' }, done));
    if ('error' in reply) throw new Error(reply.error);
    const missed = reply.solution.unplayableSlices.length;
    lesson.tex = midiToTex(reply.solution, notes.map((n) => n.beat), notes.map((n) => n.beats), song.tempos[0].bpm);
    lesson.mode = [
      'MIDI · computed fingering, verify comfort',
      missed && `${missed} unplayable slice${missed > 1 ? 's' : ''} left silent`,
      otherNotes && `${otherNotes} notes on other tracks left out`,
    ].filter(Boolean).join(' · ');
    return open(lesson);
  };

  const importFile = async (file: File, song?: Song) => {
    try {
      if (!EXTENSIONS.test(file.name)) throw new Error('Unsupported file type.');
      if (file.size > MAX_BYTES) throw new Error('File is larger than 8 MB.');
      const title = song?.title ?? file.name;
      const mode = song ? `${song.artist} · your file ${file.name} · stays on this device` : 'Your file · stays on this device';
      const lesson: Lesson = { id: `file:${title}`, title, mode, blurb: 'Read locally; nothing was uploaded.', shapes: {}, tex: '' };
      if (/\.midi?$/i.test(file.name)) {
        if (!(await importMidi(file, lesson))) return;
      } else if (/\.alphatex$/i.test(file.name)) {
        lesson.tex = await file.text();
        if (!open(lesson)) return;
      } else if (/\.txt$/i.test(file.name)) {
        const tab = parseAsciiTab(await file.text());
        lesson.tex = asciiTabToTex(tab, Number(tabBpm));
        lesson.untimed = true;
        lesson.mode = `Text tab · original rhythm unknown, equal beats${tab.ignoredLines ? ` · other text ignored (lines: ${tab.ignoredLines})` : ''} · ${mode}`;
        if (!open(lesson)) return;
      } else {
        const bytes = new Uint8Array(await file.arrayBuffer());
        show(alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, new alphaTab.Settings()), lesson);
      }
      close();
    } catch (e) {
      setError(`Import failed: ${(e as Error).message}`);
    } finally {
      setBusy('');
    }
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) void importFile(file);
  };

  const timeline = loaded?.timeline;
  const tempo = loaded?.score.tempo ?? 0;
  const sectionLoop = loop === 'pair' || loop === 'bars';

  // Smooth position for drawing: alphaTab reports a few times a second, so interpolate between reports.
  // While paused (and after seek or loop) it snaps to the reported tick.
  const live = useRef({ playing: false, tick: 0, rate: 0, to: Infinity });
  const shown = useRef(0);
  live.current = { playing, tick: playerTick, rate: (tempo * speed * 960) / 60000, to: sectionLoop ? range.current[1] : (timeline?.end ?? Infinity) };
  const clock = useCallback(() => {
    const s = live.current;
    if (!s.playing) return (shown.current = s.tick);
    const p = position.current;
    const rate = p.rate ? Math.min(s.rate * 1.5, Math.max(s.rate * 0.6, p.rate)) : s.rate;
    let t = p.tick + Math.min(180, performance.now() - p.at) * rate;
    // Never step backwards for a late report; a big jump back is a loop or a seek.
    if (t < shown.current && shown.current - t < 240) t = shown.current;
    return (shown.current = Math.min(t, s.to - 2));
  }, [position]);

  // The React side only re-renders when the note or half-beat changes.
  const [playTick, setPlayTick] = useState(0);
  useEffect(() => {
    if (!playing || !timeline) return;
    let frame = 0;
    let key = '';
    const run = () => {
      const t = clock();
      const now = `${stepIndexAt(timeline.steps, t)}:${Math.floor(t / 480)}`;
      if (now !== key) {
        key = now;
        setPlayTick(t);
      }
      frame = requestAnimationFrame(run);
    };
    run();
    return () => cancelAnimationFrame(frame);
  }, [playing, timeline, clock]);
  const tick = playing ? Math.min(playTick, live.current.to - 2) : playerTick;
  const segment = timeline && segmentAt(timeline.segments, tick);

  // Loop range: fixed when chosen, recomputed only if the player is moved outside it.
  const applyLoop = useCallback((mode: Loop, at: number) => {
    const a = api.current;
    if (!a || !timeline) return;
    let from = 0;
    let to = timeline.end;
    if (mode === 'pair') {
      const k = Math.max(0, timeline.segments.indexOf(segmentAt(timeline.segments, at)!));
      const start = Math.min(k, Math.max(0, timeline.segments.length - 2));
      from = timeline.segments[start].tick;
      to = timeline.segments[Math.min(start + 1, timeline.segments.length - 1)].end;
    } else if (mode === 'bars') {
      const bar = Math.max(0, timeline.bars.findLastIndex((b) => b.tick <= at));
      const start = Math.min(bar, Math.max(0, timeline.bars.length - 4));
      from = timeline.bars[start].tick;
      to = timeline.bars[Math.min(start + 3, timeline.bars.length - 1)].end;
    }
    range.current = [from, to];
    a.isLooping = mode !== 'off';
    a.playbackRange = mode === 'pair' || mode === 'bars' ? { startTick: from, endTick: to - 1 } : null;
  }, [api, timeline]);

  useEffect(() => {
    const a = api.current;
    if (!a) return;
    a.playbackSpeed = speed;
    a.metronomeVolume = metronome ? 1 : 0;
    position.current.rate = 0;
  }, [api, position, speed, metronome, ready, loaded]);
  useEffect(() => applyLoop(loop, 0), [applyLoop, loop, ready]);

  const goTo = useCallback((t: number) => {
    if ((loop === 'pair' || loop === 'bars') && (t < range.current[0] || t >= range.current[1])) applyLoop(loop, t);
    shown.current = t;
    setPlayTick(t);
    seek(t);
  }, [loop, applyLoop, seek]);

  const stepBy = useCallback((dir: 1 | -1) => {
    if (!timeline) return;
    api.current?.pause();
    const i = stepIndexAt(timeline.steps, tick);
    goTo(timeline.steps[(i + dir + timeline.steps.length) % timeline.steps.length].tick);
  }, [api, timeline, tick, goTo]);
  const chordBy = useCallback((dir: 1 | -1) => {
    if (!timeline || !segment) return;
    api.current?.pause();
    const n = timeline.segments.length;
    goTo(timeline.segments[(timeline.segments.indexOf(segment) + dir + n) % n].tick);
  }, [api, timeline, segment, goTo]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return menu ? closeMenu() : setPanel(null);
      if (!timeline || /^(INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY)$/.test((e.target as HTMLElement).tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'Space') api.current?.playPause();
      else if (e.code === 'ArrowRight') stepBy(1);
      else if (e.code === 'ArrowLeft') stepBy(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [api, timeline, stepBy, menu]);

  const next = timeline && nextSegment(timeline.segments, segment, ...(sectionLoop ? range.current : [0, Infinity]));
  const beatsLeft = segment && next ? Math.max(1, Math.ceil((segment.end - tick) / 960)) : 0;

  const step = timeline?.steps[stepIndexAt(timeline.steps, tick)];
  const barSteps = timeline?.steps.filter((s) => s.bar === step?.bar) ?? [];
  const [first, last] = useMemo(() => {
    const top = timeline?.maxFret ?? 0;
    if (view !== 'auto') return VIEWS[view];
    // A long neck by default; fewer frets where they would become too small to read.
    return [0, Math.max(top, narrow || mode === 'reel' ? 7 : 15)] as const;
  }, [view, narrow, mode, timeline]);
  const hidden = timeline?.steps.some((s) => s.notes.some((n) => n.fret > 0 && (n.fret <= first || n.fret > last)));
  const estimated = timeline?.steps.some((s) => s.notes.some((n) => n.estimated));
  const tracks = loaded ? fretTracks(loaded.score) : [];
  const listed = (id: string) => PRESETS.some((p) => p.id === id) || imports.some((x) => x.lesson.id === id);
  const yours = loaded && !listed(loaded.lesson.id) ? [...imports, loaded] : imports;
  const songItem = (lesson: Lesson, pick: () => void) => (
    <li key={lesson.id}>
      <button data-testid={`song-${lesson.id}`} aria-current={loaded?.lesson.id === lesson.id ? 'true' : undefined} onClick={pick}>
        {lesson.title}
        <small>{lesson.mode}</small>
      </button>
    </li>
  );
  const songKeys = (e: ReactKeyboardEvent<HTMLElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll('button'));
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const moves: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 };
    if (!(e.key in moves)) return;
    e.preventDefault();
    items[(moves[e.key] + items.length) % items.length].focus();
  };
  const percent = Math.round(speed * 100);
  const clockText = (t: number) => {
    const seconds = tempo ? Math.round((t / 960) * (60 / (tempo * speed))) : 0;
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  };

  return (
    <div
      className={`app mode-${mode}${panel ? ' has-drawer' : ''}`}
      onDragOver={(e) => (e.preventDefault(), setDragging(true))}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false)}
      onDrop={drop}
    >
      <header className="topbar" ref={bar}>
        <div className="menu" ref={menuBox} onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node) && setMenu(false)}>
          <button className="menubutton" data-testid="open-menu" ref={menuButton} aria-label="View and tools" title="View and tools" aria-expanded={menu} aria-controls="topbar-menu" onClick={() => setMenu(!menu)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </button>
          <div id="topbar-menu" className="menupop" hidden={!menu}>
            <div className="seg" role="group" aria-label="View">
              {(Object.keys(MODES) as (keyof typeof MODES)[]).map((m) => (
                <button key={m} data-testid={`view-${m}`} aria-pressed={mode === m} onClick={() => (setMode(m), closeMenu())}>{MODES[m]}</button>
              ))}
            </div>
            <nav aria-label="Tools">
              {TOOLS.map((p) => (
                <button key={p} data-testid={`open-${p}`} aria-expanded={panel === p} aria-controls={`drawer-${p}`} onClick={() => (setPanel(panel === p ? null : p), closeMenu())}>{PANELS[p]}</button>
              ))}
            </nav>
            <div className="themes" role="group" aria-label="Theme">
              {THEMES.map((t) => (
                <button key={t.id} data-testid={`theme-${t.id}`} aria-pressed={theme === t.id} onClick={() => (setTheme(t.id), saveTheme(t.id), closeMenu())}>
                  <i className="swatch" data-theme={t.id} aria-hidden="true" />
                  {t.name}
                </button>
              ))}
            </div>
          </div>
        </div>
        <p className="brand">Fretwise</p>
        <button className="library" data-testid="open-library" ref={libraryButton} aria-label="Songs" title="Songs" aria-expanded={panel === 'library'} aria-controls="drawer-library" onClick={() => setPanel(panel === 'library' ? null : 'library')}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h8M3 11h8M3 16h4M15 17V5l6-1.5V15" /><circle cx="12.5" cy="17" r="2.5" /><circle cx="18.5" cy="15" r="2.5" /></svg>
        </button>
        {loaded && (
          <p className="song">
            {loaded.lesson.title}
            <small data-testid="song-kind" title={loaded.lesson.mode}>{loaded.lesson.mode}</small>
          </p>
        )}
        {!online && <p className="offline" role="status" data-testid="offline">Offline</p>}
      </header>

      {error && (
        <p className="error" role="alert">
          {error} <button onClick={() => setError('')} aria-label="Dismiss">✕</button>
        </p>
      )}
      {busy && <p className="error busy" role="status">{busy}</p>}
      {dragging && <div className="dropveil" aria-hidden="true">Drop a tab or MIDI file to put it on the stage</div>}

      <main className="screen">
        <h1 className="sr">{loaded?.lesson.title ?? 'No song loaded'}</h1>
        <div className="frame">
          <section className="strip cards" hidden={!loaded}>
            <ChordBox label="Current chord" title="Now" segment={segment} leftHanded={leftHanded} />
            <div className="nextwrap">
              <ChordBox label="Next chord" title="Next" segment={next} leftHanded={leftHanded} soon={beatsLeft === 1} />
              <p className="countdown" aria-label={next ? `in ${beatsLeft} beats` : undefined}>
                {next && beatsLeft <= 8 ? Array.from({ length: beatsLeft }, (_, i) => <i key={i} />) : next ? `${beatsLeft} beats` : ''}
              </p>
            </div>
          </section>

          <section className={`stage${!playing && tick === 0 ? ' idle' : ''}`} aria-label="Fretboard">
            {!loaded && (
              <div className="empty" data-testid="empty">
                <p>No song loaded</p>
                <button onClick={() => setPanel('library')}>Choose a song</button>
              </div>
            )}
            {timeline && (
              <>
                <div className="highway">
                  <Highway timeline={timeline} clock={clock} playing={playing} leftHanded={leftHanded} theme={theme} />
                </div>
                <div className="neck">
                  <Fretboard timeline={timeline} tick={tick} first={first} last={last} leftHanded={leftHanded} next={next} animate />
                </div>
              </>
            )}
            {barSteps.some((s) => s.strum) && (
              <ol className="strum" aria-label="Strumming pattern for this bar">
                {barSteps.map((s) => (
                  <li key={s.tick} aria-current={s === step ? 'step' : undefined}>
                    {s.strum === 'D' ? '↓' : s.strum === 'U' ? '↑' : '·'}
                    <small>{s.strum === 'D' ? 'down' : s.strum === 'U' ? 'up' : ''}</small>
                  </li>
                ))}
              </ol>
            )}
            {barSteps.some((s) => s.text) && (
              <ol className="strum" aria-label="Picking fingers for this bar">
                {barSteps.map((s) => <li key={s.tick} aria-current={s === step ? 'step' : undefined}>{s.text || '·'}</li>)}
              </ol>
            )}
            {(estimated || hidden || loaded?.lesson.untimed) && (
              <p className="chips">
                {loaded?.lesson.untimed && <span>Original rhythm unknown: each note or chord gets one equal beat</span>}
                {estimated && <span>Some finger numbers are estimates</span>}
                {hidden && <span>Some notes are outside this fret view</span>}
              </p>
            )}
          </section>
        </div>
      </main>

      <section className="controls" aria-label="Playback">
        <div className="timeline">
          <span>{clockText(tick)}</span>
          <input type="range" data-testid="scrub" aria-label="Position" disabled={!timeline} min={0} max={Math.max(0, (timeline?.end ?? 1) - 1)} step={1} value={Math.round(tick)}
            style={{ ['--done' as string]: `${timeline ? (tick / timeline.end) * 100 : 0}%` }}
            onChange={(e) => goTo(Number(e.target.value))} />
          <span>{clockText(timeline?.end ?? 0)}</span>
        </div>
        <div className="transport">
          <button disabled={!timeline} onClick={() => (api.current?.stop(), goTo(range.current[0]))} aria-label="Restart" title="Restart">⟲</button>
          <button disabled={!timeline} onClick={() => chordBy(-1)} aria-label="Previous chord" title="Previous chord">«</button>
          <button disabled={!timeline} onClick={() => stepBy(-1)} aria-label="Previous beat" title="Previous beat (←)">‹</button>
          <button className="primary" data-testid="play" disabled={!loaded || !ready} onClick={() => api.current?.playPause()}>
            {!loaded ? 'No song loaded' : !ready ? 'Loading sound…' : playing ? '❚❚ Pause' : '▶ Play'}
          </button>
          <button disabled={!timeline} data-testid="next-beat" onClick={() => stepBy(1)} aria-label="Next beat" title="Next beat (→)">›</button>
          <button disabled={!timeline} data-testid="next-chord-btn" onClick={() => chordBy(1)} aria-label="Next chord" title="Next chord">»</button>
        </div>
        <div className="options">
          <label className="speed">Speed
            <input type="range" data-testid="speed" min={SPEED.min} max={SPEED.max} step={SPEED.step} value={speed} aria-valuetext={`${percent}%`}
              style={{ ['--done' as string]: `${((speed - SPEED.min) / (SPEED.max - SPEED.min)) * 100}%` }}
              onChange={(e) => setSpeed(Number(e.target.value))} />
          </label>
          <button className="percent" data-testid="speed-percent" title="Reset to full speed" aria-label={`${percent}%, reset to full speed`} onClick={() => setSpeed(1)}>{percent}%</button>
          <label>Loop
            <select data-testid="loop" value={loop} onChange={(e) => setLoop(e.target.value as Loop)}>
              <option value="off">Off</option>
              <option value="all">All</option>
              <option value="pair">2 chords</option>
              <option value="bars">4 bars</option>
            </select>
          </label>
          <span className="bpm" title={timeline ? `${tuningLabel(timeline.tuning)}${timeline.capo ? `, capo ${timeline.capo}` : ''}` : ''}>{timeline ? `${Math.round(tempo * speed)} BPM` : ''}</span>
          <label className="toggle" title="Metronome"><input type="checkbox" checked={metronome} onChange={(e) => setMetronome(e.target.checked)} /><span aria-hidden="true">♩</span><em className="sr">Metronome</em></label>
          <label className="toggle" title="Left-handed"><input type="checkbox" data-testid="left" checked={leftHanded} onChange={(e) => setLeftHanded(e.target.checked)} /><span aria-hidden="true">L</span><em className="sr">Left-handed</em></label>
        </div>
      </section>

      <Drawer id="library" panel={panel} close={close}>
        <h2>Songs</h2>
        <label className="addfile">
          Open your own tab
          <input type="file" data-testid="import" accept={ACCEPT} onChange={(e) => (e.target.files?.[0] && void importFile(e.target.files[0]), (e.target.value = ''))} />
        </label>
        <p className="muted">Guitar Pro (.gp .gp3 .gp4 .gp5 .gpx), MusicXML (.musicxml .xml), alphaTex (.alphatex), text tab (.txt, rhythm not included) or MIDI (.mid .midi, fingering is computed). Files stay on this device and are listed until you reload. Use files you have the right to use.</p>
        <details>
          <summary data-testid="text-tab">Paste a text tab</summary>
          <div className="editors">
            <p className="muted" id="text-tab-help">Use six rows named e B G D A E, high to low, with only dashes, bar lines and fret numbers. Only the positions you supply are used. Text tab does not record the original rhythm, so each note or chord gets one equal beat at the BPM below. Pictures of tabs cannot be read.</p>
            <label>Practice BPM, also used for .txt files
              <input type="number" data-testid="text-tab-bpm" inputMode="numeric" min={30} max={300} step={1} value={tabBpm} onChange={(e) => setTabBpm(e.target.value)} />
            </label>
            <label>Text tab
              <textarea data-testid="text-tab-input" aria-describedby="text-tab-help" rows={8} wrap="off" autoCapitalize="off" spellCheck={false} value={tabText} onChange={(e) => setTabText(e.target.value)} />
            </label>
            <button data-testid="text-tab-open" disabled={!tabText.trim()} onClick={() => void importFile(new File([tabText], 'Pasted tab.txt'))}>Put it on the stage</button>
          </div>
        </details>
        <div ref={library} onKeyDown={songKeys}>
          {yours.length > 0 && (
            <>
              <h3>Your songs</h3>
              <ul className="songs">{yours.map((x) => songItem(x.lesson, () => (show(x.score, x.lesson, x.track), close())))}</ul>
            </>
          )}
          <h3>Popular songs</h3>
          <p className="muted">No tabs are included. Choose a song to add your own tab file.</p>
          <ul className="songs">
            {SONGS.map((s) => (
              <li key={s.title}>
                <button data-testid="song-card" onClick={(e) => (e.currentTarget.nextElementSibling as HTMLInputElement).click()}>
                  {s.title}
                  <small>{s.artist}</small>
                  <span className="add">Add your tab</span>
                </button>
                <input type="file" hidden aria-label={`Tab file for ${s.title}`} accept={ACCEPT} onChange={(e) => (e.target.files?.[0] && void importFile(e.target.files[0], s), (e.target.value = ''))} />
              </li>
            ))}
          </ul>
          {PRACTICE && (
            <>
              <h3>Exercises</h3>
              <ul className="songs">{PRESETS.map((p) => songItem(p, () => void (open(p) && close())))}</ul>
            </>
          )}
        </div>
      </Drawer>

      <Drawer id="tab" panel={panel} close={close}>
        <h2>Tab</h2>
        <div className="row">
          {tracks.length > 1 && loaded && (
            <label>Track
              <select value={loaded.track} onChange={(e) => show(loaded.score, loaded.lesson, Number(e.target.value))}>
                {tracks.map((i) => <option key={i} value={i}>{loaded.score.tracks[i].name || `Track ${i + 1}`}</option>)}
              </select>
            </label>
          )}
          <label>Frets on the neck
            <select value={view} onChange={(e) => setView(e.target.value as View)}>
              <option value="auto">Auto</option>
              {Object.keys(VIEWS).map((v) => <option key={v} value={v}>{v.replace('-', ' to ')}</option>)}
            </select>
          </label>
          {timeline && <span className="muted">{tuningLabel(timeline.tuning)}{timeline.capo ? `, capo ${timeline.capo}` : ''}</span>}
        </div>
        {!loaded && <p className="muted">Open a song to see its tab.</p>}
        <div className="tab" ref={host} />
        <p className="legend">
          Light dot: fretting finger (1 index to 4 little, T thumb) · Small square: fret number · Ring: open string · Dashed: coming next · Glowing string: play now · Curved arrow: bend (½ half step, full whole step) · Arc H / P: hammer-on / pull-off · Diamond: harmonic
        </p>
      </Drawer>

      <Drawer id="midi" panel={panel} close={close}>
        <Solver open={panel === 'midi'} leftHanded={leftHanded} narrow />
      </Drawer>

      <Drawer id="create" panel={panel} close={close}>
        <Creator lesson={loaded?.lesson ?? BLANK} preview={open} />
      </Drawer>
    </div>
  );
}
