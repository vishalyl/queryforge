import { describe, expect, it } from 'vitest';
import type { Result, Schema } from '../api/types';
import type { Run } from '../state/store';
import { answerText, castWords, rightAnswer, refusalWords } from './answer';

const result = (rows: Result['rows'], types: ('text' | 'number')[]): Result => ({
  columns: types.map((type, i) => ({ name: `c${i}`, type })), rows, row_count: rows.length, truncated: false, elapsed_ms: 1,
});

describe('answerText', () => {
  it('reads two text columns as one name', () => {
    expect(answerText(result([['Michael', 'Schumacher']], ['text', 'text']))).toEqual({ lines: ['Michael Schumacher'], more: null });
  });
  it('keeps numbers apart and counts what is not shown', () => {
    const many = answerText(result([['a', 1], ['b', 2], ['c', 3], ['d', 4]], ['text', 'number']));
    expect(many).toEqual({ lines: ['a · 1'], more: 'first of 4 rows' });
  });
  it('says so when nothing matched', () => {
    expect(answerText(result([], ['text'])).lines).toEqual(['Nothing found']);
  });
});

const run = (patch: Partial<Run>): Run => ({
  key: 1, question: 'q', exampleId: null, evidence: null, phase: 'done', startedAt: 0, queuePosition: null, saved: false, runId: null, modelStage: 'grpo', text: '', sql: null,
  clauses: [], plan: null, result: null, trace: null, traceMissing: null, chart: null, refusal: null, error: null, timings: null, ...patch,
});
const error = (code: string) => ({ code, message: 'Said so.', hint: 'Ask again.', stage: null });

describe('castWords', () => {
  it('does not blame the AI when no answer was given', () => {
    const busy = castWords(run({ error: error('busy') }), 'answer', null)!;
    expect(busy).toEqual({ kicker: 'Your question was not answered', lines: ['The AI is busy'], more: 'Said so. Ask again.', tone: 'none' });
    expect(castWords(run({ error: error('model_unavailable') }), null, null)!.tone).toBe('none');
  });
  it('blames it for SQL that fails, and not for the visitor’s own SQL', () => {
    expect(castWords(run({ error: error('sql_error') }), 'model_wrong', null)!.kicker).toBe('The AI got this wrong');
    expect(castWords(run({ error: error('sql_error'), modelStage: null }), null, null)!.kicker).toBe('Your SQL did not run');
  });
  it('calls a known wrong answer wrong', () => {
    expect(castWords(run({ exampleId: 'x', result: result([[1]], ['number']) }), 'model_wrong', null)!.tone).toBe('wrong');
    expect(castWords(run({ result: result([[1]], ['number']) }), 'answer', null)!.tone).toBe('right');
  });
});

it('puts the right answer in one line', () => {
  expect(rightAnswer(result([['Monaco']], ['text']))).toBe('Monaco');
  expect(rightAnswer(result([['a'], ['b'], ['c'], ['d']], ['text']))).toBe('a (first of 4 rows)');
});

const column = (name: string) => ({ name, type: 'TEXT', pk: false, fk: false, examples: [] });
const schema: Schema = { id: 'f', title: 'F', edges: [], tables: [{ name: 'circuits', rows: 72, columns: [column('circuitId'), column('location')] }, { name: 'races', rows: 976, columns: [column('year')] }] };
const refused = (missing: string | null) => run({ refusal: { message: '', missing } });

describe('a refusal is the AI’s claim', () => {
  it('is shown as wrong when the data has what it calls missing', () => {
    const words = castWords(refused('circuits.location'), null, schema)!;
    expect(words.tone).toBe('wrong');
    expect(words.kicker).toBe('The AI refused, and its reason is wrong');
    expect(words.more).toBe('The AI says this is missing: circuits.location. But this data does have a column location in the table circuits.');
    expect(words.lines).not.toContain('No answer in this data');
  });
  it('finds tables and bare or quoted names, in any case', () => {
    for (const name of ['Races', 'YEAR', '"circuits"."Location"', '`location`']) expect(refusalWords(name, schema).false, name).toBe(true);
    for (const name of ['races.location', 'driver salaries', 'race']) expect(refusalWords(name, schema).false, name).toBe(false);
  });
  it('is never stated as a fact for a question nobody has checked', () => {
    const words = castWords(refused('drivers.salary'), null, schema)!;
    expect([words.tone, words.kicker]).toEqual(['none', 'The AI says it can’t answer this. It can be wrong']);
  });
  it('is right only for a question known to have no answer, and wrong for one that has', () => {
    expect(castWords(refused('cards'), 'refusal', schema)!.tone).toBe('refused');
    expect(castWords(refused('cards'), 'answer', schema)!.tone).toBe('wrong');
  });
});

it('says when a filter matched nothing', () => {
  const sql = "SELECT COUNT(*) FROM circuits WHERE location = 'Italy'";
  const words = castWords(run({
    sql, result: result([[0]], ['number']),
    clauses: [{ id: 'c1', kind: 'where', start: sql.indexOf('WHERE'), end: sql.length, scope: 0, tables: [], columns: [], edge_ids: [] }],
    trace: { available: true, scope: 0, complete: true, joins: [], groups: null, samples: {}, stages: [{ clause_id: 'c1', kind: 'where', rows_in: 72, rows_out: 0, exact: true }] },
  }), null, schema)!;
  expect(words.more).toBe("The filter location = 'Italy' matched no rows. Check the SQL.");
});
