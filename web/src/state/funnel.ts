// The measured row counts of a query, in the order the rows pass through it: what shrinks, and by how much.
import type { Pour } from './pour';

export interface Stage {
  value: number;
  label: string;
  /** Index of the pour step that produced it; the stage is shown from then on. */
  at: number;
}

export function funnel(pour: Pour, rows: number | null): Stage[] {
  const out: Stage[] = [];
  let groups: number | null = null;
  const add = (value: number | null, label: string, at: number) => {
    if (value != null) out.push({ value, label, at });
  };
  pour.steps.forEach((s, at) => {
    if (s.kind === 'gate') {
      // Each join replaces the count of the one before it.
      if (out.at(-1)?.label === 'rows joined') out.pop();
      add(s.total, 'rows joined', at);
    } else if (s.kind === 'sieve') {
      if (!out.length) add(s.rowsIn, 'rows read', at);
      add(s.rowsOut, 'pass the filter', at);
    } else if (s.kind === 'moulds') {
      groups = s.count;
      add(s.count, s.count === 1 ? 'group' : 'groups', at);
    } else if (s.kind === 'crack' && groups != null && s.removed != null) add(groups - s.removed, 'groups kept', at);
    else if (s.kind === 'cast') add(rows, rows === 1 ? 'row in the answer' : 'rows in the answer', at);
  });
  return out;
}
