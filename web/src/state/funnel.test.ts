import { describe, expect, it } from 'vitest';
import { funnel } from './funnel';
import type { Pour, Step } from './pour';

const pour = (...steps: Partial<Step>[]) => ({ steps: steps as Step[], duration: 8, reduced: false, chain: [], complete: true }) as Pour;

describe('funnel', () => {
  it('follows the rows from the join to the answer', () => {
    const p = pour({ kind: 'gate', total: 30 }, { kind: 'gate', total: 23657 }, { kind: 'sieve', rowsIn: 23657, rowsOut: 324 }, { kind: 'moulds', count: 12 }, { kind: 'cast' });
    expect(funnel(p, 5).map((s) => [s.value, s.label])).toEqual([[23657, 'rows joined'], [324, 'pass the filter'], [12, 'groups'], [5, 'rows in the answer']]);
  });

  it('shows nothing it has not measured', () => {
    const p = pour({ kind: 'gate', total: null }, { kind: 'sieve', rowsIn: null, rowsOut: null }, { kind: 'cast' });
    expect(funnel(p, null)).toEqual([]);
  });
});
