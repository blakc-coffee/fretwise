import { useId, type CSSProperties } from 'react';
import { segmentAt, stepIndexAt } from '../music/lookup.ts';
import type { Segment, Timeline } from '../music/timeline.ts';

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FRET_W = 76;
const ROW_H = 42;
const NUT_X = 78;
const TOP = 34;

interface Props {
  timeline: Timeline;
  tick: number;
  first: number;
  last: number;
  leftHanded: boolean;
  next: Segment | undefined;
  /** Pluck, pop and technique motion. Off for stills. */
  animate?: boolean;
}

export default function Fretboard({ timeline, tick, first, last, leftHanded, next, animate = false }: Props) {
  const id = useId();
  const { steps, segments, tuning } = timeline;
  const i = stepIndexAt(steps, tick);
  const step = steps[i];
  const segment = segmentAt(segments, tick);
  const strings = tuning.length;
  const frets = last - first;
  const width = NUT_X + frets * FRET_W + 14;
  const height = TOP + (strings - 1) * ROW_H + 52;

  const x = (v: number) => (leftHanded ? width - v : v);
  const y = (row: number) => TOP + row * ROW_H;
  // Centre of a fretted position; open strings sit just outside the nut.
  const fx = (fret: number) => (fret <= first ? NUT_X - 22 : NUT_X + (fret - first - 0.5) * FRET_W);
  const visible = (fret: number) => fret === 0 || (fret > first && fret <= last);

  const plucked = new Set(step?.notes.map((n) => n.row));
  const shape = segment?.boxOnly ? null : segment?.shape;
  // With a chord shape the whole hand position is held; otherwise show just the current notes.
  const held = shape
    ? shape.frets.flatMap((fret, idx) => (fret < 0 ? [] : [{ row: 5 - idx, fret, finger: shape.fingers[idx] ? String(shape.fingers[idx]) : '' }]))
    : (step?.notes ?? []);
  const extra = shape ? (step?.notes ?? []).filter((n) => !held.some((h) => h.row === n.row && h.fret === n.fret)) : [];
  const active = [...held.filter((h) => !extra.some((e) => e.row === h.row)), ...extra];
  const muted = shape ? shape.frets.flatMap((f, idx) => (f < 0 && !plucked.has(5 - idx) ? [5 - idx] : [])) : [];

  const upcoming = next?.shape
    ? next.shape.frets.flatMap((fret, idx) => (fret > 0 ? [{ row: 5 - idx, fret, finger: String(next.shape!.fingers[idx] || '') }] : []))
    : !shape
      ? (steps[i + 1]?.notes ?? []).filter((n) => n.fret > 0)
      : [];
  const ghosts = upcoming.filter((g) => visible(g.fret) && !active.some((a) => a.row === g.row && a.fret === g.fret));

  // Bends and arcs on the top string need headroom above the neck.
  const headroom = steps.some((s) => s.notes.some((n) => n.bend || n.legato)) ? 24 : 0;
  const harmonics = new Set((step?.notes ?? []).filter((n) => n.harmonic).map((n) => `${n.row}:${n.fret}`));

  const barre = shape?.barre;
  const description = `${segment?.name ? `Chord ${segment.name}. ` : ''}${active
    .map((n) => `string ${n.row + 1} ${n.fret === 0 ? 'open' : `fret ${n.fret} finger ${n.finger}`}${harmonics.has(`${n.row}:${n.fret}`) ? ' harmonic' : ''}`)
    .join(', ')}${(step?.notes ?? [])
    .map((n) => `${n.bend ? `, bend ${n.bend} on string ${n.row + 1}` : ''}${n.legato ? `, ${n.legato.kind === 'H' ? 'hammer-on' : 'pull-off'} to fret ${n.legato.to} on string ${n.row + 1}` : ''}`)
    .join('')}`;
  const diamond = (cx: number, cy: number, r: number) => `M ${cx} ${cy - r} L ${cx + r} ${cy} L ${cx} ${cy + r} L ${cx - r} ${cy} Z`;

  return (
    <svg className="fretboard" viewBox={`0 ${-headroom} ${width} ${height + headroom}`} role="img" aria-label={description} data-testid="fretboard" data-left={leftHanded}>
      <defs>
        <linearGradient id={`${id}w`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--wood-1)' }} />
          <stop offset=".45" style={{ stopColor: 'var(--wood-2)' }} />
          <stop offset=".7" style={{ stopColor: 'var(--wood-3)' }} />
          <stop offset="1" style={{ stopColor: 'var(--wood-4)' }} />
        </linearGradient>
        <linearGradient id={`${id}f`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#6d655a" />
          <stop offset=".5" stopColor="#efe6d4" />
          <stop offset="1" stopColor="#5a5249" />
        </linearGradient>
      </defs>
      <rect x={Math.min(x(NUT_X), x(width - 14))} y={TOP - 22} width={width - NUT_X - 14} height={(strings - 1) * ROW_H + 44} rx={6} className="wood" fill={`url(#${id}w)`} />
      {[0.12, 0.31, 0.55, 0.78, 0.9].map((v) => (
        <path key={v} className="grain" d={`M ${Math.min(x(NUT_X), x(width - 14))} ${TOP - 22 + v * ((strings - 1) * ROW_H + 44)} q ${(width - NUT_X) / 4} ${v > 0.5 ? 7 : -6} ${(width - NUT_X) / 2} 0 t ${(width - NUT_X - 14) / 2} 0`} />
      ))}
      {Array.from({ length: frets }, (_, k) => first + k + 1).map((fret) => (
        <g key={fret}>
          <rect x={x(fx(fret) + FRET_W / 2) - 2.5} y={TOP - 22} width={5} height={(strings - 1) * ROW_H + 44} rx={2} className="fretwire" fill={`url(#${id}f)`} />
          {[3, 5, 7, 9, 15, 17, 19, 21].includes(fret) && <circle cx={x(fx(fret))} cy={y((strings - 1) / 2)} r={6} className="inlay" />}
          {fret === 12 && [1.5, strings - 2.5].map((r) => <circle key={r} cx={x(fx(fret))} cy={y(r)} r={6} className="inlay" />)}
          <text x={x(fx(fret))} y={height - 6} className="fretnum">{fret}</text>
        </g>
      ))}
      <line x1={x(NUT_X)} x2={x(NUT_X)} y1={TOP - 22} y2={y(strings - 1) + 22} className={first === 0 ? 'nut' : 'fretwire'} />

      {tuning.map((midi, row) => (
        <g key={row}>
          {plucked.has(row) && <line x1={x(NUT_X)} x2={x(width - 14)} y1={y(row)} y2={y(row)} className="glow" data-testid="glow" />}
          <line x1={x(NUT_X)} x2={x(width - 14)} y1={y(row)} y2={y(row)} className={plucked.has(row) ? 'string lit' : 'string'} strokeWidth={1.2 + row * 0.65} />
          {animate && plucked.has(row) && (
            <line key={step.tick} x1={x(NUT_X)} x2={x(width - 14)} y1={y(row)} y2={y(row)} className="vibrate" strokeWidth={1.2 + row * 0.65} />
          )}
          <text x={x(18)} y={y(row) + 5} className="stringname">{NAMES[midi % 12]}</text>
        </g>
      ))}

      {muted.map((row) => <text key={row} x={x(NUT_X - 22)} y={y(row) + 6} className="mute">×</text>)}

      {ghosts.map((g) => (
        <g key={`g${g.row}-${g.fret}`} className="ghost" data-testid="ghost">
          <circle cx={x(fx(g.fret))} cy={y(g.row)} r={16} />
          <text x={x(fx(g.fret))} y={y(g.row) + 6}>{g.finger}</text>
        </g>
      ))}

      {barre && visible(barre.fret) && (
        <rect x={x(fx(barre.fret)) - 17} y={y(barre.to - 1) - 17} width={34} height={(barre.from - barre.to) * ROW_H + 34} rx={17} className="barre" data-testid="barre" />
      )}
      {barre && visible(barre.fret) && <text x={x(fx(barre.fret))} y={y(barre.to - 1) + 4} className="barrelabel">fr {barre.fret}</text>}

      {active.filter((n) => visible(n.fret)).map((n) =>
        n.fret === 0 && !harmonics.has(`${n.row}:0`) ? (
          <circle key={`o${n.row}`} cx={x(fx(0))} cy={y(n.row)} r={13} className={plucked.has(n.row) ? 'open lit' : 'open'} data-testid="open" />
        ) : (
          <g key={`d${n.row}-${n.fret}`} data-testid="dot" data-pos={`${n.row}:${n.fret}:${n.finger}`}>
            <g
              key={animate && plucked.has(n.row) ? step.tick : 'held'}
              className={animate && plucked.has(n.row) ? (step.notes.some((s) => s.row === n.row && s.bend) ? 'pull' : 'pop') : undefined}
            >
            {/* barre strings show the bar itself, not six separate dots */}
            {!(barre && n.fret === barre.fret && n.finger === String(barre.finger) && n.row !== barre.from - 1) && (
              <>
                {harmonics.has(`${n.row}:${n.fret}`) ? (
                  <path d={diamond(x(fx(n.fret)), y(n.row), 20)} className={plucked.has(n.row) ? 'dot lit' : 'dot'} data-testid="harmonic" />
                ) : (
                  <circle cx={x(fx(n.fret))} cy={y(n.row)} r={19} className={plucked.has(n.row) ? 'dot lit' : 'dot'} />
                )}
                <text x={x(fx(n.fret))} y={y(n.row) + 8.5} className="finger">{n.finger}</text>
              </>
            )}
            </g>
          </g>
        ),
      )}

      {step?.notes.filter((n) => n.slideTo !== undefined && visible(n.fret) && visible(n.slideTo!)).map((n) => {
        const from = x(fx(n.fret));
        const to = x(fx(n.slideTo!));
        const dir = Math.sign(to - from);
        const yy = y(n.row) - 25;
        // Dot where the slide starts, solid head where it lands.
        return (
          <g key={`s${n.row}`} data-testid="slide" data-dir={dir > 0 ? 'right' : 'left'}>
            <circle cx={from} cy={yy} r={5} className="slidehead" />
            {animate && <circle key={step.tick} cx={from} cy={y(n.row)} r={12} className="glide" style={{ '--dx': `${to - from}px` } as CSSProperties} />}
            <line x1={from} y1={yy} x2={to - 10 * dir} y2={yy} className="slide" />
            <path d={`M ${to + 3 * dir} ${yy} l ${-15 * dir} -8 v 16 z`} className="slidehead" />
          </g>
        );
      })}

      {step?.notes.filter((n) => n.legato && visible(n.fret) && visible(n.legato.to)).map((n) => {
        const from = x(fx(n.fret));
        const to = x(fx(n.legato!.to));
        const yy = y(n.row) - 19;
        return (
          <g key={`h${n.row}`} data-testid="legato" data-kind={n.legato!.kind}>
            <path key={step.tick} d={`M ${from} ${yy} Q ${(from + to) / 2} ${yy - 24} ${to} ${yy}`} pathLength={1} className={animate ? 'arc draw' : 'arc'} />
            <text x={(from + to) / 2} y={yy - 14} className="technique">{n.legato!.kind}</text>
          </g>
        );
      })}

      {step?.notes.filter((n) => n.bend && visible(n.fret)).map((n) => {
        // Drawn right-handed, then mirrored point by point through x().
        const cx = fx(n.fret);
        const cy = y(n.row);
        return (
          <g key={`b${n.row}`} data-testid="bend">
            <path d={`M ${x(cx + 4)} ${cy - 19} Q ${x(cx + 20)} ${cy - 19} ${x(cx + 20)} ${cy - 34}`} className="bend" />
            <path d={`M ${x(cx + 20)} ${cy - 43} L ${x(cx + 27)} ${cy - 31} L ${x(cx + 13)} ${cy - 31} Z`} className="slidehead" />
            <text x={x(cx + 30)} y={cy - 27} className="technique bendlabel" style={{ textAnchor: leftHanded ? 'end' : 'start' }}>{n.bend}</text>
          </g>
        );
      })}
    </svg>
  );
}

