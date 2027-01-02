import { useEffect, useRef, useState } from 'react';
import { readMarks, scanImage, type Scan } from '../lib/tabOcr.ts';
import { pageToText, parseTuning, setupTex, STRING_NAMES } from '../music/tabImage.ts';

const TUNINGS = {
  'E A D G B E': 'Standard',
  'Eb Ab Db Gb Bb Eb': 'Half step down',
  'D G C F A D': 'Whole step down',
  'D A D G B E': 'Drop D',
};
const BLANK = STRING_NAMES.map((name) => `${name}|----------------|`).join('\n');

interface Props {
  bpm: string;
  setBpm: (bpm: string) => void;
  /** Receives text the user has checked, alphaTex tuning settings and a readable label for them. */
  open: (name: string, text: string, setup: string, label: string) => void;
}

function describe({ page, scale }: Scan): string {
  const gap = Math.min(...page.staves.map((s) => s.spacing)) / scale;
  return [
    `Six-line tab rows: ${page.staves.length}. Marks on strings: ${page.marks.length}. Five-line staves skipped: ${page.notation}.`,
    page.unclear > 0 && `Unclear line groups skipped: ${page.unclear}.`,
    gap < 8 && `Low resolution: the strings are only about ${gap.toFixed(1)} pixels apart, so expect errors. A larger picture will work better.`,
  ].filter(Boolean).join(' ');
}

/** The page as a data URL; after reading, solid boxes mark accepted frets and dashed boxes unread marks. */
function draw({ canvas, page }: Scan, boxes: boolean): string {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const context = copy.getContext('2d')!;
  context.drawImage(canvas, 0, 0);
  if (boxes) {
    for (const m of page.marks) {
      context.lineWidth = m.fret === null ? 4 : 2;
      context.strokeStyle = m.fret === null ? '#c22000' : '#0067c5';
      context.setLineDash(m.fret === null ? [6, 4] : []);
      context.strokeRect(m.x - 3, m.y, m.width + 6, m.height);
    }
  }
  return copy.toDataURL('image/jpeg', 0.85);
}

export default function TabImage({ bpm, setBpm, open }: Props) {
  const [scan, setScan] = useState<Scan | null>(null);
  const [name, setName] = useState('');
  const [preview, setPreview] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [tuning, setTuning] = useState('');
  const [custom, setCustom] = useState('');
  const [capo, setCapo] = useState('');
  const [checked, setChecked] = useState(false);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);

  const choose = async (file: File) => {
    job.current?.abort();
    const control = (job.current = new AbortController());
    setBusy(false);
    setScan(null);
    setPreview('');
    setText('');
    setTuning('');
    setCapo('');
    setChecked(false);
    setStatus('Finding tab lines…');
    try {
      const found = await scanImage(file);
      if (control.signal.aborted) return;
      setName(file.name);
      setPreview(draw(found, false));
      setScan(found);
      if (found.page.marks.length) return setStatus(describe(found));
      setText(BLANK);
      const { notation, staves } = found.page;
      setStatus([
        staves.length ? `Six-line tab rows: ${staves.length}, but no marks were found on them.` : 'No six-line tab with marks was found.',
        notation > 0 && `Five-line staves skipped: ${notation}. Five-line notation is not read.`,
        'Type the tab below while looking at the picture, or use “Paste a text tab”.',
      ].filter(Boolean).join(' '));
    } catch (e) {
      if (!control.signal.aborted) setStatus(`This picture could not be opened: ${(e as Error).message} You can use “Paste a text tab” instead.`);
    }
  };

  const read = async (target: Scan) => {
    const control = (job.current = new AbortController());
    setBusy(true);
    setChecked(false);
    setStatus('Loading the reader…');
    try {
      await readMarks(target, control.signal, (done, total) => {
        if (!control.signal.aborted) setStatus(`Reading mark ${done} of ${total}…`);
      });
      if (job.current !== control) return;
      setText(pageToText(target.page));
      setPreview(draw(target, true));
      setStatus(describe(target));
    } catch (e) {
      if (job.current !== control) return;
      setText((old) => old || BLANK);
      setStatus(`${control.signal.aborted ? 'Reading stopped.' : `Reading failed: ${(e as Error).message}`} You can type the tab below or use “Paste a text tab”.`);
    } finally {
      if (job.current === control) setBusy(false);
    }
  };

  const submit = () => {
    const notes = tuning === 'custom' ? custom : tuning;
    try {
      open(name, text, setupTex(parseTuning(notes), Number(capo)), `tuning ${notes.trim()}, ${capo === '0' ? 'no capo' : `capo ${capo}`}`);
    } catch (e) {
      setStatus((e as Error).message);
    }
  };

  const unread = text.split('?').length - 1;
  return (
    <details>
      <summary data-testid="tab-image">Read a tab image</summary>
      <div className="editors">
        <p className="muted">Reads fret numbers from a straight, sharp picture of six-line tab. The picture stays on this device. Rhythm, repeats and techniques are not read. Use pictures you have the right to use.</p>
        <label>Picture (PNG, JPEG or WebP)
          <input type="file" data-testid="tab-image-file" accept="image/png,image/jpeg,image/webp" onChange={(e) => (e.target.files?.[0] && void choose(e.target.files[0]), (e.target.value = ''))} />
        </label>
        {status && <p role="status" aria-live={busy ? 'off' : 'polite'} data-testid="tab-image-status">{status}</p>}
        {preview && (
          <div className="tabphoto" tabIndex={0} role="group" aria-label="Your picture, scrollable">
            <img src={preview} alt="Your tab page. After reading, solid boxes are accepted frets and dashed boxes are unread marks." />
          </div>
        )}
        {scan && scan.page.marks.length > 0 && (
          <div className="row">
            <button data-testid="tab-image-read" disabled={busy} onClick={() => void read(scan)}>{text ? 'Read again (replaces the text)' : 'Read the fret numbers'}</button>
            {busy && <button onClick={() => job.current?.abort()}>Stop</button>}
          </div>
        )}
        {scan && text && !busy && (
          <>
            <label>Check and correct the tab
              <textarea data-testid="tab-image-text" aria-describedby="tab-image-help" rows={14} wrap="off" autoCapitalize="off" spellCheck={false} value={text} onChange={(e) => (setText(e.target.value), setChecked(false))} />
            </label>
            <p className="muted" id="tab-image-help">
              Replace each ? with the fret you see, or with a dash if it is not a note. Numbers in parentheses, ties and joined marks appear as ?. Accepted numbers can also be wrong, and marks can be missed. The row names e B G D A E mean string positions, whatever the tuning.
            </p>
            {unread > 0 && <p className="warn" role="status">Unread marks left: {unread}</p>}
            <label>Tuning, low to high
              <select data-testid="tab-image-tuning" value={tuning} onChange={(e) => setTuning(e.target.value)}>
                <option value="">Choose the tuning</option>
                {Object.entries(TUNINGS).map(([notes, label]) => <option key={notes} value={notes}>{label}: {notes}</option>)}
                <option value="custom">Other</option>
              </select>
            </label>
            {tuning === 'custom' && (
              <label>Six notes, lowest string first
                <input type="text" placeholder="D A D G A D" autoCapitalize="off" spellCheck={false} value={custom} onChange={(e) => setCustom(e.target.value)} />
              </label>
            )}
            <label>Capo
              <select data-testid="tab-image-capo" value={capo} onChange={(e) => setCapo(e.target.value)}>
                <option value="">Choose the capo</option>
                <option value="0">No capo</option>
                {Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>Fret {i + 1}</option>)}
              </select>
            </label>
            <p className="muted">Tuning and capo are not read from the picture. If the page does not state them, the pitch you hear depends on your choice.</p>
            <label>Practice BPM
              <input type="number" data-testid="tab-image-bpm" inputMode="numeric" min={30} max={300} step={1} value={bpm} onChange={(e) => setBpm(e.target.value)} />
            </label>
            <p className="muted">Approximate timing: every note or chord gets one equal beat. This is not the original rhythm.</p>
            <label className="confirm">
              <input type="checkbox" data-testid="tab-image-checked" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
              I compared this text with my picture
            </label>
            <button data-testid="tab-image-open" disabled={!checked || unread > 0 || !tuning || !capo} onClick={submit}>Put it on the stage</button>
          </>
        )}
      </div>
    </details>
  );
}
