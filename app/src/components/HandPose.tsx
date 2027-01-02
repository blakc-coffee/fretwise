import { useMemo } from 'react';
import { interpolateHandPose } from '../music/handPose.ts';
import type { Timeline } from '../music/timeline.ts';

interface Props {
  timeline: Timeline;
  tick: number;
  bpm: number;
  leftHanded: boolean;
  reducedMotion?: boolean;
}

export default function HandPose({ timeline, tick, bpm, leftHanded, reducedMotion = false }: Props) {
  const pose = useMemo(() => interpolateHandPose(timeline, tick, bpm, reducedMotion), [timeline, tick, bpm, reducedMotion]);
  const w = 180;
  const h = 112;
  const baseFret = Math.max(1, Math.floor(pose.anchor));
  const fx = (fret: number) => {
    const v = 24 + (fret - baseFret + 0.5) * 32;
    return leftHanded ? w - v : v;
  };
  const fy = (row: number) => 16 + row * 12;
  const palmX = fx(pose.anchor + 1.1);
  const palmY = 98;

  return (
    <div className="handpose" data-testid="hand-pose" aria-label="Suggested fretting hand pose">
      <div className="handhead">
        <span>Hand</span>
        <small>fr {baseFret}–{baseFret + 3}</small>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5].map((r) => (
          <line key={r} x1={14} x2={w - 14} y1={fy(r)} y2={fy(r)} className="hstring" />
        ))}
        {[0, 1, 2, 3, 4].map((k) => {
          const x = leftHanded ? w - (24 + k * 32) : 24 + k * 32;
          return <line key={k} x1={x} x2={x} y1={12} y2={80} className="hfret" />;
        })}
        <ellipse cx={palmX} cy={palmY} rx={36} ry={14} className="hpalm" />
        <circle cx={fx(pose.thumb.fret)} cy={10} r={5} className={pose.thumb.active ? 'hthumb on' : 'hthumb'} />
        {pose.fingers.map((f, idx) => {
          const tx = fx(f.fret);
          const ty = fy(f.row) - f.lift;
          const kx = palmX + (tx - palmX) * 0.45 + (idx - 1.5) * 4;
          const ky = palmY - 18 - f.lift * 0.4;
          return (
            <g key={f.id}>
              <path d={`M ${palmX + (idx - 1.5) * 11} ${palmY - 4} Q ${kx} ${ky} ${tx} ${ty}`} className={f.press ? 'hbone on' : 'hbone'} />
              <circle cx={tx} cy={ty} r={f.press ? 7.5 : 5.5} className={f.press ? 'htip on' : 'htip'} />
              <text x={tx} y={ty + 3.2} className="hnum">{f.id}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
