import type { Cell, ResultColumn } from '../api/types';

/** Years and identifiers are names, not quantities: no thousands separators. */
export const isName = (column: ResultColumn | undefined) => !column || column.type !== 'number' || /(^|_)(year|id|code|number|no)$|Id$|^year/i.test(column.name);

export function formatCell(v: Cell, column?: ResultColumn): string {
  if (v === null) return 'NULL';
  if (typeof v !== 'number') return v;
  return isName(column) ? String(v) : v.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

/** Clean axis steps covering zero and the data. */
export function ticks(min: number, max: number, count = 4): number[] {
  if (min === max) max = min + 1;
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v < max + step * 0.999; v += step) out.push(Math.round(v / step) * step);
  return out;
}

export const short = (v: number) =>
  Math.abs(v) >= 10_000 ? v.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 }) : v.toLocaleString('en-US', { maximumFractionDigits: 2 });
