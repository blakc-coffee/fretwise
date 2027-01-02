import { useEffect, useRef } from 'react';
import type { DotLabel, Skin } from '../lib/skins.ts';
import { dotLabel } from '../music/dotLabel.ts';
import { stepIndexAt } from '../music/lookup.ts';
import { pitchName } from '../music/pitch.ts';
import type { Timeline } from '../music/timeline.ts';

/** A #rrggbb theme colour with transparency. */
const fade = (hex: string, alpha: number) => `${hex}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`;

interface Props {
  timeline: Timeline;
  /** Current position in ticks; called once per animation frame. */
  clock: () => number;
  playing: boolean;
  leftHanded: boolean;
  /** The colours come from the CSS theme; a new value makes the canvas read them again. */
  theme: string;
  /** Like `theme`: a new skin has other string colours. */
  skin: Skin;
  labels: DotLabel;
}

/** Notes flow along one lane per string (same order as the neck) into a glowing "play now" line. */
export default function Highway({ timeline, clock, playing, leftHanded, theme, skin, labels }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const g = canvas.getContext('2d')!;
    const css = getComputedStyle(document.documentElement);
    const [ACCENT, BONE, COPPER, DARK, INK, PLAIN, WOUND] = ['--accent', '--bone', '--copper', '--dark', '--ink', '--plain', '--wound'].map((name) => css.getPropertyValue(name).trim());
    const still = matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0;
    let height = 0;
    let drawn = '';
    let frame = 0;
    const resize = new ResizeObserver(() => {
      const dpr = Math.min(2, devicePixelRatio || 1);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawn = '';
    });
    resize.observe(canvas);

    const { steps, segments, bars, tuning } = timeline;
    const strings = tuning.length;
    const texts = steps.map((s) => s.notes.map((n) => dotLabel(labels, n, tuning, timeline.capo, s.chord)));

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (!width) return;
      const exact = clock();
      // Reduced motion: jump from note to note instead of scrolling.
      const tick = still.matches ? steps[stepIndexAt(steps, exact)].tick : exact;
      // Before the first Play the hit line breathes gently; a paused highway is not redrawn.
      const idle = !playing && tick === 0 && !still.matches;
      const signature = `${tick.toFixed(1)}|${width}|${height}|${idle ? Math.floor(now / 50) : ''}`;
      if (signature === drawn) return;
      drawn = signature;

      const top = 22;
      const lane = (height - top - 14) / strings;
      const hit = Math.max(46, width * 0.14);
      const beat = Math.max(62, Math.min(190, (width - hit) / 4.2));
      const x = (t: number) => hit + ((t - tick) / 960) * beat;
      const X = (v: number) => (leftHanded ? width - v : v);
      const y = (row: number) => top + (row + 0.5) * lane;
      const radius = Math.max(9, Math.min(19, lane * 0.47));
      const dir = leftHanded ? -1 : 1;
      const from = tick - ((hit + 40) / beat) * 960;
      const to = tick + ((width - hit + 40) / beat) * 960;

      const line = (x1: number, y1: number, x2: number, y2: number, colour: string, w: number) => {
        g.strokeStyle = colour;
        g.lineWidth = w;
        g.beginPath();
        g.moveTo(x1, y1);
        g.lineTo(x2, y2);
        g.stroke();
      };
      const label = (text: string, cx: number, cy: number, size: number, colour: string, weight = 800) => {
        g.fillStyle = colour;
        g.font = `${weight} ${size}px system-ui, "Segoe UI", sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(text, cx, cy);
      };

      g.clearRect(0, 0, width, height);
      g.lineCap = 'round';
      for (const bar of bars) {
        if (bar.end < from || bar.tick > to) continue;
        for (let t = bar.tick; t < bar.end; t += 960) line(X(x(t)), top, X(x(t)), height - 6, fade(INK, t === bar.tick ? 0.3 : 0.09), t === bar.tick ? 2 : 1);
      }
      for (let row = 0; row < strings; row++) line(0, y(row), width, y(row), fade(strings < 6 || row > 2 || (row === 2 && skin === 'acoustic') ? WOUND : PLAIN, 0.4), 0.8 + row * 0.35);
      for (const s of segments) {
        if (!s.name || s.end < from || s.tick > to) continue;
        const cx = X(Math.max(x(s.tick), Math.min(hit, x(s.end) - 40)));
        label(s.name, Math.max(22, Math.min(width - 22, cx + dir * 4)), 11, 13, ACCENT);
      }

      // Hit line.
      const pulse = idle ? 0.55 + 0.45 * Math.sin(now / 420) : 1;
      g.save();
      g.shadowColor = ACCENT;
      g.shadowBlur = 16 * pulse + 4;
      line(X(hit), top - 4, X(hit), height - 4, fade(ACCENT, 0.55 + 0.4 * pulse), 3);
      g.restore();

      const slides: { from: number; to: number; sx: number; tx: number; cy: number; at: number; on: boolean; track: (p: number) => [number, number] }[] = [];
      let first = stepIndexAt(steps, Math.max(0, from));
      // A note that started off-screen may still be sustaining into view.
      first = Math.max(0, first - 2);
      for (let i = first; i < steps.length && steps[i].tick <= to; i++) {
        const step = steps[i];
        if (step.end < from) continue;
        const sx = x(step.tick);
        const sounding = tick >= step.tick && tick < step.end;
        const age = tick - step.tick;
        for (const [k, n] of step.notes.entries()) {
          const text = texts[i][k];
          const cy = y(n.row);
          const tail = x(step.end) - radius;
          if (tail > sx + radius) line(X(sx), cy, X(tail), cy, sounding ? fade(ACCENT, 0.75) : fade(COPPER, 0.35), radius * 0.5);

          const target = n.slideTo !== undefined || n.legato ? steps.slice(i + 1, i + 4).find((s) => s.notes.some((m) => m.row === n.row)) : undefined;
          if (target) {
            const tx = x(target.tick);
            if (n.legato) {
              g.strokeStyle = ACCENT;
              g.lineWidth = 2.5;
              g.beginPath();
              g.moveTo(X(sx), cy - radius);
              g.quadraticCurveTo(X((sx + tx) / 2), cy - radius - 16, X(tx), cy - radius);
              g.stroke();
              label(n.legato.kind, X((sx + tx) / 2), cy - radius - 13, 12, BONE);
            } else {
              // A band that climbs to a higher fret and falls to a lower one, with an arrowhead on the landing note.
              const tilt = (n.slideTo! > n.fret ? -1 : 1) * radius * 0.75;
              const track = (p: number): [number, number] => [sx + (tx - sx) * p, cy - tilt * Math.cos(Math.PI * p)];
              const trace = (colour: string, w: number) => {
                g.strokeStyle = colour;
                g.lineWidth = w;
                g.lineCap = 'round';
                g.beginPath();
                for (let k = 0; k <= 16; k++) {
                  const [px, py] = track(k / 16);
                  g[k ? 'lineTo' : 'moveTo'](X(px), py);
                }
                g.stroke();
                g.lineCap = 'butt';
              };
              trace(fade(ACCENT, 0.28), radius * 1.1);
              trace(ACCENT, 4);
              const head = tx - radius - 3;
              g.fillStyle = ACCENT;
              g.beginPath();
              g.moveTo(X(head + 4), cy + tilt * 0.8);
              g.lineTo(X(head - 9), cy + tilt * 0.8 - 7);
              g.lineTo(X(head - 9), cy + tilt * 0.8 + 7);
              g.fill();
              g.lineWidth = 3;
              g.strokeStyle = ACCENT;
              g.beginPath();
              g.arc(X(tx), cy, radius + 4, 0, Math.PI * 2);
              g.stroke();
              slides.push({ from: n.fret, to: n.slideTo!, sx, tx, cy, at: Math.min(1, Math.max(0, (tick - step.tick) / (target.tick - step.tick))), on: tick >= step.tick && tick < target.tick, track });
            }
          }

          const passed = tick >= step.end;
          g.globalAlpha = passed ? 0.3 : 1;
          if (sounding) {
            g.save();
            g.shadowColor = ACCENT;
            g.shadowBlur = 22;
            g.fillStyle = ACCENT;
            g.beginPath();
            g.arc(X(sx), cy, radius + 2, 0, Math.PI * 2);
            g.fill();
            g.restore();
            if (age < 320 && playing && !still.matches) {
              g.strokeStyle = fade(ACCENT, 1 - age / 320);
              g.lineWidth = 2;
              g.beginPath();
              g.arc(X(hit), cy, radius + (age / 320) * 20, 0, Math.PI * 2);
              g.stroke();
            }
          }
          g.beginPath();
          if (n.harmonic) {
            g.moveTo(X(sx), cy - radius);
            g.lineTo(X(sx) + radius, cy);
            g.lineTo(X(sx), cy + radius);
            g.lineTo(X(sx) - radius, cy);
            g.closePath();
          } else g.arc(X(sx), cy, radius - (n.fret === 0 ? 2 : 0), 0, Math.PI * 2);
          if (n.fret === 0 && !n.harmonic) {
            g.fillStyle = DARK;
            g.fill();
            g.strokeStyle = BONE;
            g.lineWidth = 2.5;
            g.stroke();
            if (labels !== 'finger') label(text, X(sx), cy + 1, radius * (text.length > 1 ? 0.85 : 1), BONE);
          } else {
            g.fillStyle = BONE;
            g.fill();
            label(text, X(sx), cy + 1, radius * (text.length > 1 ? 1 : 1.3), DARK, 900);
            // Fret number in a square tag, so it cannot be mistaken for the finger. Not needed twice.
            if (labels !== 'fret') {
              const size = Math.max(12, radius * 0.85);
              const bx = X(sx) + dir * radius * 0.95 - size / 2;
              g.fillStyle = COPPER;
              g.fillRect(bx, cy + radius * 0.2, size, size);
              label(String(n.fret), bx + size / 2, cy + radius * 0.2 + size / 2 + 0.5, size * 0.78, DARK);
            }
          }
          if (n.bend) label(`↑ ${n.bend}`, X(sx), cy - radius - 8, 12, ACCENT);
          g.globalAlpha = 1;
        }
      }

      // Over the notes: which frets a slide joins, and the finger on its way.
      for (const s of slides) {
        const wide = radius * 2.6;
        const text = `${s.from} → ${s.to}`;
        if (s.on) {
          const [px, py] = s.track(s.at);
          g.fillStyle = ACCENT;
          g.beginPath();
          g.roundRect(X(px) - wide / 2, py - radius * 0.8, wide, radius * 1.6, radius * 0.8);
          g.fill();
          label(String(Math.round(s.from + (s.to - s.from) * s.at)), X(px), py + 1, radius * 1.15, DARK, 900);
        } else if (s.tx - s.sx > radius * 2 + 44) label(text, X((s.sx + s.tx) / 2), s.cy - radius * 0.9, 12, BONE);
      }

      for (let row = 0; row < strings; row++) {
        g.fillStyle = DARK;
        g.fillRect(leftHanded ? width - 18 : 0, y(row) - 8, 18, 16);
        label(pitchName(tuning[row]), X(9), y(row), 11, fade(INK, 0.75), 700);
      }
      if (canvas.dataset.renderedTheme !== theme) canvas.dataset.renderedTheme = theme;
      if (canvas.dataset.labels !== labels) canvas.dataset.labels = labels;
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, [timeline, clock, playing, leftHanded, theme, skin, labels]);

  return <canvas ref={ref} data-testid="highway" role="img" aria-label="Upcoming notes, one lane per string, moving toward the play-now line" />;
}
