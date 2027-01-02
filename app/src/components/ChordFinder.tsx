import { useState } from 'react';
import { chordName, searchChords, shapeNotes, voicings } from '../music/chordDb.ts';
import { pitchName } from '../music/pitch.ts';
import type { ChordShape } from '../music/shapes.ts';
import ChordBox from './ChordBox.tsx';

const OPEN = [40, 45, 50, 55, 59, 64];
const EXAMPLES = ['F#m', 'Cadd9', 'Bm7', 'Dsus4', 'E7', 'Amaj7', 'Bb'];

/** Type a chord name, see how to hold it, and put it on the neck. Works offline from the bundled list. */
export default function ChordFinder({ leftHanded, show }: { leftHanded: boolean; show: (name: string, shape: ChordShape) => void }) {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const pick = (name: string) => (setQuery(name), setAt(0));
  const name = chordName(query);
  const shapes = name ? voicings(name) : [];
  const shape = shapes[at];
  const offers = query.trim() ? searchChords(query).filter((n) => n !== name) : EXAMPLES;

  return (
    <details className="finder">
      <summary data-testid="chord-finder">Chord finder</summary>
      <div className="editors">
        <label>Chord name
          <input type="text" data-testid="finder-input" placeholder="F#m, Cadd9, Bb7…" autoComplete="off" autoCapitalize="off" spellCheck={false} value={query} onChange={(e) => pick(e.target.value)} />
        </label>
        {offers.length > 0 && (
          <div className="offers" role="group" aria-label={query.trim() ? 'Similar chords' : 'Examples'}>
            {offers.map((n) => <button key={n} onClick={() => pick(n)}>{n}</button>)}
          </div>
        )}
        <p className="sr" role="status">{name ? `${name}, ${shapes.length} shapes` : ''}</p>
        {name && shape && (
          <div className="found" data-testid="finder-result">
            <ChordBox label="Found chord" title={`Shape ${at + 1} of ${shapes.length}`} segment={{ name, tick: 0, end: 0, shape }} leftHanded={leftHanded} />
            <p className="muted" data-testid="finder-notes">Notes, low to high: {shapeNotes(shape, name).join(' ')}</p>
            <ol className="positions" data-testid="finder-positions">
              {shape.frets.map((fret, s) => (
                <li key={s}>
                  <b>{pitchName(OPEN[s])}{s === 5 ? ' (high)' : s === 0 ? ' (low)' : ''}</b> {fret < 0 ? 'do not play' : fret === 0 ? 'open' : `fret ${fret}, finger ${shape.fingers[s]}`}
                </li>
              ))}
            </ol>
            <div className="row">
              {shapes.length > 1 && <button data-testid="finder-next" onClick={() => setAt((at + 1) % shapes.length)}>Next shape</button>}
              <button className="primary" data-testid="finder-show" onClick={() => show(name, shape)}>Show on the neck</button>
            </div>
          </div>
        )}
        {query.trim() && !name && <p className="muted" data-testid="finder-none">No shape for “{query.trim()}”. Names look like C, F#m, Bb7, Dsus4, Cadd9 or G/B.</p>}
      </div>
    </details>
  );
}
