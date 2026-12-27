import { describe, expect, it } from 'vitest';
import saved from '../../../reports/results.json';
import type { Results } from '../api/types';
import { failures, headline, lucky, measures, others, scoringCheck, steps } from './plain';

const results = saved as unknown as Results;
type Rows = Record<string, unknown>[];

describe('the saved results in plain words', () => {
  it('starts with one sentence made from the saved scores', () => {
    expect(headline(results)).toBe('The AI gets 31 of 100 test questions right. Before training it got 25.');
    expect(headline(null)).toBeNull();
    expect(headline({ ...results, main_table: [] })).toBeNull();
  });
  it('says which step helped and which did not', () => {
    const [studying, practice] = steps(results.differences!);
    expect(studying).toContain('+7.0 points (likely between 4.7 and 9.4, 1,534 questions). That is a real gain.');
    expect(practice).toContain('-0.5 points');
    expect(practice).toContain('too small to count');
  });
  it('has a column for each stage and keeps the range', () => {
    const table = measures(results.main_table);
    expect(table.head).toEqual(['Out of 100', 'Before training', 'After studying examples', 'After practice with rewards']);
    expect(table.rows[0]).toEqual(['Answers that are right', '24.8 (22.7 to 27.0)', '31.9 (29.5 to 34.2)', '31.4 (29.0 to 33.6)']);
    // Every saved measure is shown.
    expect(table.rows.length).toBe(Object.keys(results.main_table[0]).length - 1);
  });
  it('shows refusals of the hand-written questions with and without an answer together', () => {
    const rows = measures(results.main_table).rows;
    const at = rows.findIndex((r) => r[0].startsWith('20 hand-written questions without'));
    expect(rows[at].slice(1)).toEqual(['0.0', '100.0', '100.0']);
    expect(rows[at + 1][0]).toContain('with an answer');
    expect(rows[at + 1].slice(1)).toEqual(['0.0', '25.0', '25.0']);
    expect(rows.find((r) => r[0].includes('names the right missing thing'))!.slice(1)).toEqual(['never refused', expect.any(String), '38.8']);
  });
  it('shows no field names to the visitor', () => {
    const tables = [measures(results.main_table), failures(results.failures as Rows), others(results.references), scoringCheck(results.metric_check)];
    const words = tables.flatMap((t) => [...t.head, ...t.rows.map((r) => r[0])]).join(' ');
    expect(words).not.toMatch(/\bEX\b|ci95|recall|measurable|_|undefined|NaN|gold/);
    expect(lucky(results.lucky_cases).head).toEqual(['Question', 'The AI’s query', 'The right query']); // its cells are quotations
    for (const t of tables) for (const r of t.rows) expect(r.length).toBe(t.head.length);
  });
});
