import { useEffect, useRef, useState } from 'react';
import type { Lesson } from '../music/presets.ts';
import { parseMeta } from '../music/presets.ts';
import { deleteLesson, listLessons, saveLesson } from '../storage.ts';

const toJson = (l: Lesson) => JSON.stringify({ title: l.title, mode: l.mode, blurb: l.blurb, shapes: l.shapes }, null, 2);

export default function Creator({ lesson, preview }: { lesson: Lesson; preview: (l: Lesson) => boolean }) {
  const [json, setJson] = useState(() => toJson(lesson));
  const [tex, setTex] = useState(lesson.tex);
  const [saved, setSaved] = useState<Lesson[]>([]);
  const [status, setStatus] = useState('');
  const dirty = useRef(false);

  const refresh = () => listLessons().then(setSaved, () => setStatus('Local storage is unavailable.'));
  useEffect(() => void refresh(), []);
  // Follow the lesson picked elsewhere, unless this change came from typing here.
  useEffect(() => {
    if (lesson.id === 'draft') return;
    setJson(toJson(lesson));
    setTex(lesson.tex);
    dirty.current = false;
  }, [lesson]);

  const draft = (): Lesson => ({ ...parseMeta(json), id: 'draft', tex });
  const apply = () => {
    try {
      setStatus(preview(draft()) ? 'Preview updated.' : 'Fix the alphaTex error shown above.');
    } catch (e) {
      setStatus((e as Error).message);
    }
  };
  useEffect(() => {
    if (!dirty.current) return;
    const t = setTimeout(apply, 700);
    return () => clearTimeout(t);
  }, [json, tex]);

  const save = async () => {
    try {
      const l = { ...draft() };
      l.id = `user:${l.title}`;
      if (!preview(l)) return setStatus('Not saved: fix the alphaTex error first.');
      await saveLesson(l);
      await refresh();
      setStatus(`Saved “${l.title}” in this browser.`);
    } catch (e) {
      setStatus((e as Error).message);
    }
  };
  const edit = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    dirty.current = true;
    set(e.target.value);
  };

  return (
    <section className="creator">
      <h2>Preset creator</h2>
      <p>Edit the lesson JSON and alphaTex. The preview updates as you type; saving keeps it in this browser only.</p>
      <div className="editors">
        <label>Lesson JSON<textarea value={json} onChange={edit(setJson)} spellCheck={false} rows={12} /></label>
        <label>alphaTex<textarea value={tex} onChange={edit(setTex)} spellCheck={false} rows={12} /></label>
      </div>
      <div className="row">
        <button onClick={apply}>Preview</button>
        <button onClick={save}>Save locally</button>
        <span role="status">{status}</span>
      </div>
      {saved.length > 0 && (
        <ul className="saved">
          {saved.map((l) => (
            <li key={l.id}>
              <button onClick={() => (preview(l), setJson(toJson(l)), setTex(l.tex), (dirty.current = false))}>{l.title}</button>
              <button aria-label={`Delete ${l.title}`} onClick={() => deleteLesson(l.id).then(refresh)}>Delete</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
