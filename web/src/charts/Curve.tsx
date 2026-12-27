// A training curve with points only where values were saved; nothing is drawn between runs.
import { short, ticks } from './format';

export function Curve({ points: saved, label, marks = [], cursor }: { points: { x: number; y: number }[]; label: string; marks?: { x: number; label: string }[]; cursor?: number }) {
  // A resumed run records some steps twice: the later value counts.
  const points = [...new Map(saved.map((p) => [p.x, p])).values()].sort((a, b) => a.x - b.x);
  if (!points.length) return <p className="not-run">{label}: Not run</p>;
  const W = 480;
  const H = 180;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x0 = Math.min(...xs, ...marks.map((m) => m.x));
  const x1 = Math.max(...xs, ...marks.map((m) => m.x));
  const yt = ticks(Math.min(0, ...ys), Math.max(...ys));
  const px = (v: number) => 44 + ((v - x0) / (x1 - x0 || 1)) * (W - 60);
  const py = (v: number) => H - 28 - ((v - yt[0]) / (yt[yt.length - 1] - yt[0] || 1)) * (H - 52);
  return (
    <svg className="chart curve" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}, ${points.length} saved points, last ${short(ys[ys.length - 1])}`}>
      <text className="axis title" x={4} y={12}>{label}</text>
      {yt.map((t) => (
        <g key={t}>
          <line className="rule" x1={44} x2={W - 16} y1={py(t)} y2={py(t)} />
          <text className="axis" x={38} y={py(t) + 4} textAnchor="end">{short(t)}</text>
        </g>
      ))}
      {ticks(x0, x1, 5).filter((t) => t >= x0 && t <= x1).map((t) => <text key={t} className="axis" x={px(t)} y={H - 10} textAnchor="middle">{short(t)}</text>)}
      <text className="axis" x={W - 16} y={H - 10} textAnchor="end">step</text>
      {marks.map((m) => (
        <g key={m.label}>
          <line className="mark" x1={px(m.x)} x2={px(m.x)} y1={20} y2={H - 28} />
          <text className="value" x={px(m.x) - 4} y={28} textAnchor="end">{m.label}</text>
        </g>
      ))}
      <polyline className="wire" style={{ stroke: '#d8b45a' }} points={points.map((p) => `${px(p.x)},${py(p.y)}`).join(' ')} />
      {points.length < 80 && points.map((p) => <circle key={p.x} cx={px(p.x)} cy={py(p.y)} r={2.2} fill="#d8b45a"><title>{`step ${p.x}: ${p.y}`}</title></circle>)}
      {cursor != null && points[cursor] && <circle cx={px(points[cursor].x)} cy={py(points[cursor].y)} r={5} fill="none" stroke="#fff3dc" strokeWidth={2} />}
    </svg>
  );
}
