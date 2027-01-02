import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { DotLabel } from '../lib/skins.ts';
import { dotLabel } from '../music/dotLabel.ts';
import { segmentAt, stepIndexAt } from '../music/lookup.ts';
import { pitchName } from '../music/pitch.ts';
import type { Segment, Timeline } from '../music/timeline.ts';

const FRET_W = 76;
const ROW_H = 42;
const NUT_X = 78;
const TOP = 34;
/** Plain board to the right of the last fret. */
const END = 14;
const SHIFT_MS = 360;
/** How long a plucked string stays in motion. */
const RING_MS = 450;

interface Props {
  timeline: Timeline;
  tick: number;
  first: number;
  last: number;
  leftHanded: boolean;
  next: Segment | undefined;
  /** Pluck, pop and technique motion. Off for stills. */
  animate?: boolean;
  /** What the dots say. */
  labels?: DotLabel;
}

/** `first`, eased while the neck moves within one song. A new song or a new number of frets jumps straight there. */
function useShift(first: number, scene: unknown, frets: number, animate: boolean) {
  const [offset, setOffset] = useState(first);
  const now = useRef({ at: first, scene, frets });
  useLayoutEffect(() => {
    const from = now.current.at;
    const same = now.current.scene === scene && now.current.frets === frets;
    const put = (at: number) => {
      now.current = { at, scene, frets };
      setOffset(at);
    };
    if (from === first || !animate || !same || matchMedia('(prefers-reduced-motion: reduce)').matches) return put(first);
    const start = performance.now();
    let frame = requestAnimationFrame(function run(t) {
      const p = Math.min(1, Math.max(0, (t - start) / SHIFT_MS));
      put(p === 1 ? first : from + (first - from) * (1 - (1 - p) ** 3));
      if (p < 1) frame = requestAnimationFrame(run);
    });
    return () => cancelAnimationFrame(frame);
  }, [first, scene, frets, animate]);
  return offset;
}

interface StringProps {
  row: number;
  y: number;
  /** From the nut to the bridge end; `pin` is where the finger stops the string. Already mirrored for left-handed players. */
  nut: number;
  pin: number;
  end: number;
  gauge: number;
  wound: string;
  lit: boolean;
  /** Changes with every pluck; null while the string is at rest. */
  pluck: number | null;
}

/** One string. A pluck bows it between the fretted position and the bridge, both fixed, and the bow dies away smoothly. */
function NeckString({ row, y, nut, pin, end, gauge, wound, lit, pluck }: StringProps) {
  const group = useRef<SVGGElement>(null);
  const place = useRef({ nut, pin, end });
  place.current = { nut, pin, end };
  const line = (near = 0, far = near) => {
    const p = place.current;
    const third = (p.end - p.pin) / 3;
    // A cubic reaches three quarters of its control points' height.
    return `M ${p.nut} ${y} L ${p.pin} ${y} C ${p.pin + third} ${y + near / 0.75} ${p.end - third} ${y + far / 0.75} ${p.end} ${y}`;
  };
  useLayoutEffect(() => {
    const strings = group.current!.querySelectorAll('.glow, .string, .winding');
    const haze = group.current!.querySelector('.haze');
    if (pluck === null || !haze || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const start = performance.now();
    const still = () => {
      strings.forEach((s) => s.setAttribute('d', line()));
      haze.setAttribute('d', '');
    };
    let frame = requestAnimationFrame(function run(now) {
      const t = Math.max(0, now - start);
      if (t >= RING_MS) return still();
      const p = place.current;
      // Heavier strings swing wider and slower; a short free length swings less.
      const size = (4.5 + gauge * 1.3) * Math.min(1, Math.abs(p.end - p.pin) / (3 * FRET_W)) * Math.exp((-2.5 * t) / RING_MS) * (1 - t / RING_MS);
      const turn = (2 * Math.PI * (11.5 - row * 0.8) * t) / 1000;
      const main = size * Math.cos(turn);
      const second = size * 0.22 * Math.cos(turn * 2);
      const d = line(main + second, main - second);
      strings.forEach((s) => s.setAttribute('d', d));
      haze.setAttribute('d', `${line(size)} ${line(-size)}`);
      frame = requestAnimationFrame(run);
    });
    return () => {
      cancelAnimationFrame(frame);
      still();
    };
    // Only a new pluck restarts the motion; a moving neck is followed through `place`.
  }, [pluck]);
  return (
    <g ref={group} className={pluck === null ? undefined : 'vibrate'}>
      {lit && <path d={line()} className="glow" data-testid="glow" />}
      {pluck !== null && <path className="haze" />}
      <path d={line()} className={`string${wound}${lit ? ' lit' : ''}`} strokeWidth={gauge} />
      {wound && <path d={line()} className={`winding${wound}`} strokeWidth={gauge} />}
    </g>
  );
}

export default function Fretboard({ timeline, tick, first, last, leftHanded, next, animate = false, labels = 'finger' }: Props) {
  const id = useId();
  const { steps, segments, tuning } = timeline;
  const i = stepIndexAt(steps, tick);
  const step = steps[i];
  const segment = segmentAt(segments, tick);
  const strings = tuning.length;
  const frets = last - first;
  const offset = useShift(first, timeline, frets, animate);
  const width = NUT_X + frets * FRET_W + END;
  const height = TOP + (strings - 1) * ROW_H + 52;

  const x = (v: number) => (leftHanded ? width - v : v);
  const y = (row: number) => TOP + row * ROW_H;
  // Centre of a fretted position; open strings sit just outside the nut.
  const fx = (fret: number) => (fret === 0 ? NUT_X - 22 : NUT_X + (fret - offset - 0.5) * FRET_W);
  const visible = (fret: number) => fret === 0 || (fret > offset + 0.3 && fret < offset + frets + 0.7);
  const board = { x: Math.min(x(NUT_X), x(width - END)), y: TOP - 22, width: width - NUT_X - END, height: (strings - 1) * ROW_H + 44 };
  // Steel guitars wind the three lowest strings; acoustic sets wind the G string too.
  const wound = (row: number) => (strings < 6 || row > 2 ? ' wound' : row === 2 ? ' third' : '');

  const plucked = new Set(step?.notes.map((n) => n.row));
  const shape = segment?.boxOnly ? null : segment?.shape;
  // With a chord shape the whole hand position is held; otherwise show just the current notes.
  const held = shape
    ? shape.frets.flatMap((fret, idx) => (fret < 0 ? [] : [{ row: 5 - idx, fret, finger: shape.fingers[idx] ? String(shape.fingers[idx]) : '' }]))
    : (step?.notes ?? []);
  const extra = shape ? (step?.notes ?? []).filter((n) => !held.some((h) => h.row === n.row && h.fret === n.fret)) : [];
  const active = [...held.filter((h) => !extra.some((e) => e.row === h.row)), ...extra];
  // Without a shape on the neck, the rest of the hand stays in view instead of single dots flashing by.
  const resting = shape ? [] : (step?.held ?? []).filter((h) => visible(h.fret) && !active.some((a) => a.row === h.row));
  const muted = shape ? shape.frets.flatMap((f, idx) => (f < 0 && !plucked.has(5 - idx) ? [5 - idx] : [])) : [];

  const upcoming = next?.shape && next.boxOnly
    ? (steps[stepIndexAt(steps, next.tick)]?.notes ?? []).filter((n) => n.fret > 0)
    : next?.shape
    ? next.shape.frets.flatMap((fret, idx) => (fret > 0 ? [{ row: 5 - idx, fret, finger: String(next.shape!.fingers[idx] || '') }] : []))
    : !shape
      ? (steps[i + 1]?.notes ?? []).filter((n) => n.fret > 0)
      : [];
  const ghosts = upcoming.filter((g) => visible(g.fret) && !active.some((a) => a.row === g.row && a.fret === g.fret));
  const rests = resting.filter((h) => !ghosts.some((g) => g.row === h.row && g.fret === h.fret));

  const slides = (step?.notes ?? []).filter((n) => n.slideTo !== undefined && visible(n.fret) && visible(n.slideTo));
  /** This note is where the slide before it ends. */
  const landed = (row: number, fret: number) =>
    plucked.has(row) && steps.slice(Math.max(0, i - 4), i).findLast((s) => s.notes.some((n) => n.row === row))?.notes.some((n) => n.row === row && n.slideTo === fret);
  /** Where the string is stopped: at the fret wire in front of the finger, or at the nut. */
  const stop = (row: number) => {
    const fret = Math.max(0, ...(step?.notes ?? []).filter((n) => n.row === row).map((n) => n.slideTo ?? n.fret));
    return fret > 0 ? Math.min(width - END, Math.max(NUT_X, fx(fret) + FRET_W / 2)) : NUT_X;
  };

  // Bends and arcs on the top string need headroom above the neck.
  const headroom = steps.some((s) => s.notes.some((n) => n.bend || n.legato || n.slideTo !== undefined)) ? 24 : 0;
  const harmonics = new Set((step?.notes ?? []).filter((n) => n.harmonic).map((n) => `${n.row}:${n.fret}`));

  const barre = shape?.barre;
  const description = `${segment?.name ? `Chord ${segment.name}. ` : ''}${active
    .map((n) => `string ${n.row + 1} ${n.fret === 0 ? 'open' : `fret ${n.fret}${n.finger && ` finger ${n.finger}`}`}${harmonics.has(`${n.row}:${n.fret}`) ? ' harmonic' : ''}`)
    .join(', ')}${(step?.notes ?? [])
    .map((n) => `${n.bend ? `, bend ${n.bend} on string ${n.row + 1}` : ''}${n.legato ? `, ${n.legato.kind === 'H' ? 'hammer-on' : 'pull-off'} to fret ${n.legato.to} on string ${n.row + 1}` : ''}${n.slideTo !== undefined ? `, slide to fret ${n.slideTo} on string ${n.row + 1}` : ''}`)
    .join('')}${rests.length ? `. Hand near ${rests.map((h) => `string ${h.row + 1} fret ${h.fret}`).join(', ')}` : ''}`;
  const label = (n: Parameters<typeof dotLabel>[1], chord = segment?.name) => dotLabel(labels, n, tuning, timeline.capo, chord);
  const played = (n: { row: number; fret: number; finger: string }) => step?.notes.find((s) => s.row === n.row && s.fret === n.fret) ?? n;
  /** Dot text, smaller when it has two characters ("12", "F#"). */
  const numeral = (text: string, cx: number, cy: number) => <text x={cx} y={cy + (text.length > 1 ? 7 : 8.5)} className={text.length > 1 ? 'finger two' : 'finger'}>{text}</text>;
  const diamond = (cx: number, cy: number, r: number) => `M ${cx} ${cy - r} L ${cx + r} ${cy} L ${cx} ${cy + r} L ${cx - r} ${cy} Z`;

  return (
    <svg className="fretboard" viewBox={`0 ${-headroom} ${width} ${height + headroom}`} role="img" aria-label={description} data-testid="fretboard" data-left={leftHanded} data-first={first} data-last={last} data-moving={offset !== first} data-labels={labels}>
      <defs>
        <linearGradient id={`${id}w`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--neck-1)' }} />
          <stop offset=".45" style={{ stopColor: 'var(--neck-2)' }} />
          <stop offset=".7" style={{ stopColor: 'var(--neck-3)' }} />
          <stop offset="1" style={{ stopColor: 'var(--neck-4)' }} />
        </linearGradient>
        <linearGradient id={`${id}f`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#6d655a" />
          <stop offset=".5" stopColor="#efe6d4" />
          <stop offset="1" stopColor="#5a5249" />
        </linearGradient>
        <linearGradient id={`${id}p`} x1={leftHanded ? 1 : 0} y1="0" x2={leftHanded ? 0 : 1} y2="0">
          <stop offset="0" stopColor="#ffc37a" stopOpacity="0" />
          <stop offset=".6" stopColor="#ffc37a" stopOpacity=".2" />
          <stop offset="1" stopColor="#eef1f4" stopOpacity=".38" />
        </linearGradient>
      </defs>
      <rect {...board} rx={6} className="wood" fill={`url(#${id}w)`} />
      {[0.12, 0.31, 0.55, 0.78, 0.9].map((v) => (
        <path key={v} className="grain" d={`M ${board.x} ${board.y + v * board.height} q ${board.width / 4} ${v > 0.5 ? 7 : -6} ${board.width / 2} 0 t ${board.width / 2} 0`} />
      ))}
      <Body x={x(width - END)} inward={leftHanded ? 1 : -1} rows={tuning.map((_, row) => y(row))} glow={`url(#${id}p)`} />
      {Array.from({ length: frets + 1 }, (_, k) => Math.floor(offset) + k + 1).filter(visible).map((fret) => (
        <g key={fret}>
          <rect x={x(Math.min(width - END, fx(fret) + FRET_W / 2)) - 2.5} y={TOP - 22} width={5} height={(strings - 1) * ROW_H + 44} rx={2} className="fretwire" fill={`url(#${id}f)`} />
          {[3, 5, 7, 9, 15, 17, 19, 21].includes(fret) && <circle cx={x(fx(fret))} cy={y((strings - 1) / 2)} r={6} className="inlay" />}
          {fret === 12 && [1.5, strings - 2.5].map((r) => <circle key={r} cx={x(fx(fret))} cy={y(r)} r={6} className="inlay" />)}
          <text x={x(fx(fret))} y={height - 6} className="fretnum">{fret}</text>
        </g>
      ))}
      <line x1={x(NUT_X)} x2={x(NUT_X)} y1={TOP - 22} y2={y(strings - 1) + 22} className={offset === 0 ? 'nut' : 'edge'} />

      {tuning.map((midi, row) => (
        <g key={row}>
          <NeckString row={row} y={y(row)} nut={x(NUT_X)} pin={x(stop(row))} end={x(width - END)} gauge={1.2 + row * 0.65} wound={wound(row)} lit={plucked.has(row)} pluck={animate && plucked.has(row) ? step.tick : null} />
          <text x={x(18)} y={y(row) + 5} className="stringname">{pitchName(midi)}</text>
        </g>
      ))}

      {muted.map((row) => <text key={row} x={x(NUT_X - 22)} y={y(row) + 6} className="mute">×</text>)}

      {rests.map((h) => (
        <g key={`r${h.row}-${h.fret}`} className="resting" data-testid="resting" data-pos={`${h.row}:${h.fret}:${h.finger}`}>
          <circle cx={x(fx(h.fret))} cy={y(h.row)} r={15} />
          <text x={x(fx(h.fret))} y={y(h.row) + 5.5}>{label(h)}</text>
        </g>
      ))}

      {slides.map((n) => {
        const [from, to] = [x(fx(n.fret)), x(fx(n.slideTo!))];
        return (
          <g key={`l${n.row}`} data-testid="slide-lane">
            <rect x={Math.min(from, to) - 15} y={y(n.row) - 15} width={Math.abs(to - from) + 30} height={30} rx={15} className="slidelane" />
            <circle cx={to} cy={y(n.row)} r={23} className="landing" data-testid="slide-landing" />
          </g>
        );
      })}

      {ghosts.map((g) => (
        <g key={`g${g.row}-${g.fret}`} className="ghost" data-testid="ghost">
          <circle cx={x(fx(g.fret))} cy={y(g.row)} r={16} />
          <text x={x(fx(g.fret))} y={y(g.row) + 6}>{label(g, next?.shape ? next.name : segment?.name)}</text>
        </g>
      ))}

      {barre && visible(barre.fret) && (
        <rect x={x(fx(barre.fret)) - 17} y={y(barre.to - 1) - 17} width={34} height={(barre.from - barre.to) * ROW_H + 34} rx={17} className="barre" data-testid="barre" />
      )}
      {barre && visible(barre.fret) && labels !== 'note' && <text x={x(fx(barre.fret))} y={y(barre.to - 1) + 4} className="barrelabel">fr {barre.fret}</text>}

      {active.filter((n) => visible(n.fret)).map((n) =>
        n.fret === 0 && !harmonics.has(`${n.row}:0`) ? (
          <g key={`o${n.row}`}>
            <circle cx={x(fx(0))} cy={y(n.row)} r={13} className={plucked.has(n.row) ? 'open lit' : 'open'} data-testid="open" />
            {labels !== 'finger' && <text x={x(fx(0))} y={y(n.row) + 5} className="openlabel" data-testid="open-label">{label(n)}</text>}
          </g>
        ) : (
          <g key={`d${n.row}-${n.fret}`} data-testid="dot" data-pos={`${n.row}:${n.fret}:${n.finger}`} data-label={label(played(n))}>
            <g
              key={animate && plucked.has(n.row) ? step.tick : 'held'}
              className={animate && plucked.has(n.row) ? (step.notes.some((s) => s.row === n.row && s.bend) ? 'pull' : 'pop') : undefined}
            >
            {/* barre strings show the bar itself, not six separate dots */}
            {barre && n.fret === barre.fret && n.finger === String(barre.finger) && n.row !== barre.from - 1 ? (
              // One bar has one finger and one fret, but a different note on every string.
              labels === 'note' && numeral(label(played(n)), x(fx(n.fret)), y(n.row))
            ) : (
              <>
                {harmonics.has(`${n.row}:${n.fret}`) ? (
                  <path d={diamond(x(fx(n.fret)), y(n.row), 20)} className={plucked.has(n.row) ? 'dot lit' : 'dot'} data-testid="harmonic" />
                ) : (
                  <circle cx={x(fx(n.fret))} cy={y(n.row)} r={19} className={plucked.has(n.row) ? 'dot lit' : 'dot'} />
                )}
                {numeral(label(played(n)), x(fx(n.fret)), y(n.row))}
                {animate && landed(n.row, n.fret) && <circle cx={x(fx(n.fret))} cy={y(n.row)} r={23} className="touchdown" />}
              </>
            )}
            </g>
          </g>
        ),
      )}

      {slides.map((n) => {
        const from = x(fx(n.fret));
        const to = x(fx(n.slideTo!));
        const dir = Math.sign(to - from);
        const yy = y(n.row) - 20;
        // An arched track from the first fret to an arrowhead over the landing fret, and the finger travelling along the string.
        return (
          <g key={`s${n.row}`} data-testid="slide" data-dir={dir > 0 ? 'right' : 'left'}>
            <path d={`M ${from} ${yy} Q ${(from + to) / 2} ${yy - 26} ${to - 7 * dir} ${yy - 5}`} className="slide" />
            <path d={`M ${to + 2 * dir} ${yy + 1} l ${-17 * dir} -1 l ${8 * dir} -14 z`} className="slidehead" />
            <text x={(from + to) / 2} y={yy - 22} className="technique">{n.fret} → {n.slideTo}</text>
            {animate && (
              <g key={step.tick} className="glide" style={{ '--dx': `${to - from}px` } as CSSProperties}>
                <rect x={from - 20} y={y(n.row) - 15} width={40} height={30} rx={15} />
                {numeral(label(played(n)), from, y(n.row))}
              </g>
            )}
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

/** What the strings run over past the last fret shown: a pickup or a soundhole rosette. CSS shows the one for the skin. */
function Body({ x, inward, rows, glow }: { x: number; inward: 1 | -1; rows: number[]; glow: string }) {
  const middle = (rows[0] + rows.at(-1)!) / 2;
  const half = (rows.at(-1)! - rows[0]) / 2 + 22;
  // Arcs of circles centred to the right of the board, each ending on its edge.
  const arc = (reach: number) => {
    const dy = half * reach;
    return `M ${x} ${middle - dy} A ${Math.hypot(150, dy)} ${Math.hypot(150, dy)} 0 0 ${inward < 0 ? 0 : 1} ${x} ${middle + dy}`;
  };
  return (
    <>
      <g className="pickup" data-testid="pickup">
        <rect x={Math.min(x, x + inward * 58)} y={middle - half} width={58} height={half * 2} fill={glow} />
        {rows.map((cy) => <circle key={cy} cx={x + inward * 17} cy={cy} r={6} />)}
      </g>
      <g className="rosette" data-testid="rosette">
        <path d={`${arc(0.78)} Z`} className="hole" />
        <path d={arc(0.8)} className="rim" />
        <path d={arc(0.88)} className="inlaid" />
        <path d={arc(0.96)} className="rim" />
      </g>
    </>
  );
}
