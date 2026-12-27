// The answer, cast. Flat, facing the reader, with real axes: no perspective on values.
import { useState } from 'react';
import type { ChartSpec, Result } from '../api/types';
import { formatCell, short, ticks } from './format';

const W = 440;
const H = 260;
const SERIES = ['#d8b45a', '#5c8fa8'];

interface Props { result: Result; spec: ChartSpec }

const column = (r: Result, name: string | null) => r.columns.findIndex((c) => c.name === name);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function Chart({ result, spec }: Props) {
  if (spec.type === 'number') return <BigNumber result={result} spec={spec} />;
  if (spec.type === 'bar') return <Bars result={result} spec={spec} />;
  if (spec.type === 'line' || spec.type === 'scatter') return <Points result={result} spec={spec} />;
  return <Grid result={result} />;
}

function BigNumber({ result, spec }: Props) {
  const names = spec.y.length ? spec.y : result.columns.map((c) => c.name);
  return (
    <div className="numbers">
      {names.map((name) => {
        const i = column(result, name);
        if (i < 0) return null;
        const text = formatCell(result.rows[0][i], result.columns[i]);
        return (
          <figure key={name}>
            <output className="cast" style={{ fontSize: `min(${Math.floor(520 / Math.max(4, text.length))}px, 112px)` }}>{text}</output>
            <figcaption>{name}</figcaption>
          </figure>
        );
      })}
    </div>
  );
}

/** Ingots. Length equals value, measured from zero, with the value written on each. */
function Bars({ result, spec }: Props) {
  const xi = column(result, spec.x);
  const series = spec.y.map((n) => column(result, n)).filter((i) => i >= 0).slice(0, 2);
  const values = result.rows.flatMap((r) => series.map((i) => Number(r[i] ?? 0)));
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const rowH = series.length > 1 ? 30 : 24;
  const left = 128;
  const right = 56;
  const height = result.rows.length * rowH + 22;
  const scale = (v: number) => left + ((v - min) / (max - min || 1)) * (W - left - right);
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${height}`} role="img" aria-label={`Bar chart of ${spec.y.join(', ')} by ${spec.x}`}>
      {ticks(min, max).filter((t) => t <= max).map((t) => (
        <g key={t}>
          <line className="rule" x1={scale(t)} x2={scale(t)} y1={0} y2={height - 18} />
          <text className="axis" x={scale(t)} y={height - 5} textAnchor="middle">{short(t)}</text>
        </g>
      ))}
      {result.rows.map((row, r) => {
        const name = formatCell(row[xi], result.columns[xi]);
        return (
          <g key={r} transform={`translate(0 ${r * rowH})`}>
            <text className="label" x={left - 8} y={rowH / 2 + 4} textAnchor="end">
              {clip(name, 18)}
              <title>{name}</title>
            </text>
            {series.map((i, k) => {
              const v = row[i] == null ? null : Number(row[i]);
              const h = (rowH - 6) / series.length;
              if (v == null) return <text key={k} className="axis" x={scale(0) + 4} y={3 + h * k + h * 0.75}>NULL</text>;
              const x0 = scale(Math.min(0, v));
              const w = Math.max(1, scale(Math.max(0, v)) - x0);
              const skew = Math.min(3, w / 2);
              return (
                <g key={k}>
                  <path className="ingot" style={{ animationDelay: `${500 + r * Math.min(280, 2800 / result.rows.length)}ms`, fill: SERIES[k] }}
                    d={`M${x0} ${3 + h * k} h${w - skew} l${skew} ${skew} v${h - 1 - skew * 2} l${-skew} ${skew} h${-(w - skew)} z`}>
                    <title>{`${name}: ${formatCell(v, result.columns[i])} ${result.columns[i].name}`}</title>
                  </path>
                  <text className="value" style={{ animationDelay: `${900 + r * Math.min(280, 2800 / result.rows.length)}ms` }} x={scale(Math.max(0, v)) + 5} y={3 + h * k + h / 2 + 4}>{formatCell(v, result.columns[i])}</text>
                </g>
              );
            })}
          </g>
        );
      })}
      <line className="base" x1={scale(0)} x2={scale(0)} y1={0} y2={height - 18} />
    </svg>
  );
}

/** A drawn wire with a point per row, or shot pellets. */
function Points({ result, spec }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const xi = column(result, spec.x);
  const series = spec.y.map((n) => column(result, n)).filter((i) => i >= 0).slice(0, 2);
  const line = spec.type === 'line';
  const xs = result.rows.map((r) => Number(r[xi]));
  const numericX = xs.every((x) => Number.isFinite(x));
  const x = numericX ? xs : result.rows.map((_, i) => i);
  const ys = result.rows.flatMap((r) => series.filter((i) => r[i] != null).map((i) => Number(r[i])));
  const xMin = Math.min(...x);
  const xMax = Math.max(...x);
  const yTicks = ticks(Math.min(0, ...ys), Math.max(...ys));
  const [y0, y1] = [yTicks[0], yTicks[yTicks.length - 1]];
  const px = (v: number) => 46 + ((v - xMin) / (xMax - xMin || 1)) * (W - 62);
  const py = (v: number) => H - 36 - ((v - y0) / (y1 - y0 || 1)) * (H - 52);
  const order = result.rows.map((_, i) => i).sort((a, b) => x[a] - x[b]);
  const xLabels = numericX ? ticks(xMin, xMax, 5).filter((t) => t >= xMin && t <= xMax) : [0, result.rows.length - 1];
  const row = hover == null ? null : result.rows[hover];
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${spec.type} chart of ${spec.y.join(', ')} against ${spec.x}`} onPointerLeave={() => setHover(null)}>
      {yTicks.map((t) => (
        <g key={t}>
          <line className="rule" x1={46} x2={W - 16} y1={py(t)} y2={py(t)} />
          <text className="axis" x={40} y={py(t) + 4} textAnchor="end">{short(t)}</text>
        </g>
      ))}
      {xLabels.map((t) => (
        <text key={t} className="axis" x={px(t)} y={H - 20} textAnchor="middle">
          {numericX ? (result.columns[xi].name.toLowerCase().includes('year') ? String(t) : short(t)) : String(result.rows[t]?.[xi] ?? '')}
        </text>
      ))}
      <text className="axis title" x={(W + 30) / 2} y={H - 4} textAnchor="middle">{spec.x}</text>
      <text className="axis title" x={4} y={10}>{spec.y.join(', ')}</text>
      {series.map((i, k) => (
        <g key={k}>
          {line && <polyline className="wire" style={{ stroke: SERIES[k] }} points={order.filter((r) => result.rows[r][i] != null).map((r) => `${px(x[r])},${py(Number(result.rows[r][i]))}`).join(' ')} />}
          {result.rows.map((r, n) =>
            r[i] == null ? null : (
              <circle key={n} className="pellet" style={{ fill: SERIES[k], animationDelay: `${Math.min(n * 3, 400)}ms` }} cx={px(x[n])} cy={py(Number(r[i]))} r={line ? 2.6 : 3}
                fillOpacity={line ? 1 : 0.72} onPointerEnter={() => setHover(n)} />
            ),
          )}
        </g>
      ))}
      {row && (
        <text className="readout" x={W - 16} y={10} textAnchor="end">
          {spec.x} {formatCell(row[xi], result.columns[xi])} · {series.map((i) => `${result.columns[i].name} ${formatCell(row[i], result.columns[i])}`).join(' · ')}
        </text>
      )}
    </svg>
  );
}

export function Grid({ result }: { result: Result }) {
  return (
    <div className="grid-wrap" tabIndex={0} aria-label="Result table">
      <table className="grid">
        <thead>
          <tr>{result.columns.map((c, i) => <th key={i} className={c.type === 'number' ? 'num' : ''} title={c.name}>{c.name}</th>)}</tr>
        </thead>
        <tbody>
          {result.rows.map((r, n) => (
            <tr key={n}>{r.map((v, i) => <td key={i} className={`${result.columns[i]?.type === 'number' ? 'num' : ''}${v === null ? ' null' : ''}`} title={String(v ?? 'NULL')}>{formatCell(v, result.columns[i])}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
