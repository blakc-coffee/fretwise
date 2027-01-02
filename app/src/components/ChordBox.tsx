import type { Segment } from '../music/timeline.ts';

interface Props {
  label: string;
  /** Visible heading when it should differ from the accessible label. */
  title?: string;
  segment: Segment | undefined;
  leftHanded: boolean;
  soon?: boolean;
}

export default function ChordBox({ label, title, segment, leftHanded, soon }: Props) {
  const shape = segment?.shape;
  const fretted = shape ? shape.frets.filter((f) => f > 0) : [];
  const base = fretted.length && Math.max(...fretted) > 4 ? Math.min(...fretted) - 1 : 0;
  const x = (idx: number) => 16 + (leftHanded ? 5 - idx : idx) * 18;
  const y = (fret: number) => 26 + (fret - base - 0.5) * 20;
  const barre = shape?.barre;
  // A wide reach above fret 5 needs more than the usual four rows.
  const rows = Math.max(4, fretted.length ? Math.max(...fretted) - base : 0);
  const bottom = 26 + rows * 20;

  return (
    <section className={`chordbox${soon ? ' soon' : ''}`} aria-label={`${label}: ${segment?.name ?? 'none'}`}>
      <h2>{title ?? label}</h2>
      <p className="chordname" data-testid={{ 'Current chord': 'current-chord', 'Found chord': 'found-chord' }[label] ?? 'next-chord'}>{segment?.name ?? '—'}</p>
      {shape ? (
        <svg viewBox={`0 0 122 ${bottom + 4}`} aria-hidden="true">
          {Array.from({ length: rows + 1 }, (_, f) => f).map((f) => <line key={f} x1={16} x2={106} y1={26 + f * 20} y2={26 + f * 20} className={f === 0 && base === 0 ? 'cnut' : 'cline'} />)}
          {shape.frets.map((fret, idx) => (
            <g key={idx}>
              <line x1={x(idx)} x2={x(idx)} y1={26} y2={bottom} className="cline" />
              {fret < 0 && <text x={x(idx)} y={18} className="cmark">×</text>}
              {fret === 0 && <circle cx={x(idx)} cy={13} r={5} className="copen" />}
            </g>
          ))}
          {barre && <rect x={Math.min(x(6 - barre.from), x(6 - barre.to)) - 8} y={y(barre.fret) - 8} width={(barre.from - barre.to) * 18 + 16} height={16} rx={8} className="cdot" />}
          {shape.frets.map((fret, idx) =>
            fret > 0 && !(barre && fret === barre.fret && shape.fingers[idx] === barre.finger && 6 - idx !== barre.from) ? (
              <g key={`d${idx}`}>
                <circle cx={x(idx)} cy={y(fret)} r={8} className="cdot" />
                <text x={x(idx)} y={y(fret) + 4} className="cfinger">{shape.fingers[idx] || ''}</text>
              </g>
            ) : null,
          )}
          {base > 0 && <text x={5} y={y(base + 1) + 4} className="cmark">{base + 1}</text>}
        </svg>
      ) : (
        <p className="nochord">{segment?.note ?? (segment?.name ? 'No shape saved' : 'Single notes')}</p>
      )}
    </section>
  );
}
