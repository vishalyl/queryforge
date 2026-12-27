import { describe, expect, it } from 'vitest';
import type { Schema } from '../api/types';
import schemaJson from '../fixtures/schema_formula_1.json';
import { layoutSchema } from './layout';
import { fillOf } from './model';

const schema = schemaJson as unknown as Schema;

describe('layoutSchema', () => {
  it('always draws a database the same way, with no crucibles overlapping', () => {
    const a = layoutSchema(schema);
    expect(layoutSchema(schema).tables).toEqual(a.tables);
    const points = [...a.tables.values()];
    for (let i = 0; i < points.length; i++)
      for (let j = i + 1; j < points.length; j++) expect(Math.hypot(points[i].x - points[j].x, points[i].z - points[j].z)).toBeGreaterThan(3.6);
    expect(a.channels.size).toBe(schema.edges.length);
  });

  it('places forty tables, linked or not', () => {
    const tables = Array.from({ length: 40 }, (_, i) => ({ name: `t${i}`, rows: i, columns: [] }));
    const big: Schema = { id: 'big', title: 'big', tables, edges: [{ id: 'e', from_table: 't0', from_columns: ['a'], to_table: 't1', to_columns: ['a'], inferred: true }] };
    expect(layoutSchema(big).tables.size).toBe(40);
  });
});

describe('fillOf', () => {
  it('is zero for an empty table and grows with the log of the row count', () => {
    expect(fillOf(0)).toBe(0);
    expect(fillOf(1000)).toBeCloseTo(3 / 7, 2);
    expect(fillOf(100_000)).toBeCloseTo(5 / 7, 2);
    expect(fillOf(1e9)).toBe(1);
  });
});
