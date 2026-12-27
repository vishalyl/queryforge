import { describe, expect, it } from 'vitest';
import { segments } from './SqlText';

describe('segments', () => {
  it('rebuilds the SQL and gives each piece its innermost clause', () => {
    const sql = 'SELECT a FROM t WHERE a IN (SELECT b FROM u)';
    const base = { scope: 0, tables: [], columns: [], edge_ids: [] };
    const parts = segments(sql, [
      { ...base, id: 'w', kind: 'where', start: 16, end: sql.length },
      { ...base, id: 's', kind: 'subquery', start: 28, end: sql.length - 1 },
    ]);
    expect(parts.map((p) => p.text).join('')).toBe(sql);
    expect(parts.find((p) => p.text.startsWith('SELECT b'))?.clause?.id).toBe('s');
    expect(parts[0].clause).toBeNull();
  });
});
