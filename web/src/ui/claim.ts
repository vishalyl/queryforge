// The model names what it believes is missing. That is a claim, and the schema can prove it false.
import type { Schema } from '../api/types';

const plain = (s: string) => s.trim().replace(/^["'`[]+|["'`\].]+$/g, '').toLowerCase();

/** Where the "missing" item is after all, in words, or null when nothing has that name. */
export function existing(missing: string | null, schema: Schema | null): string | null {
  if (!missing || !schema) return null;
  const parts = missing.trim().split('.').map(plain).filter(Boolean);
  if (parts.length === 2) {
    const table = schema.tables.find((t) => plain(t.name) === parts[0]);
    const column = table?.columns.find((c) => plain(c.name) === parts[1]);
    return table && column ? `a column ${column.name} in the table ${table.name}` : null;
  }
  const name = plain(missing);
  const table = schema.tables.find((t) => plain(t.name) === name);
  if (table) return `a table ${table.name}`;
  for (const t of schema.tables) {
    const column = t.columns.find((c) => plain(c.name) === name);
    if (column) return `a column ${column.name} in the table ${t.name}`;
  }
  return null;
}
