// The saved results in everyday words. Every number here is read from reports/results.json.
import type { Results } from '../api/types';

type Row = Record<string, unknown>;
export interface PlainTable { head: string[]; rows: string[][] }

const STAGES: Record<string, string> = {
  Untrained: 'Before training', SFT: 'After studying examples', 'SFT + GRPO': 'After practice with rewards',
};
export const stageName = (model: unknown) => STAGES[String(model)] ?? String(model);

const MEASURES: [key: string, label: string][] = [
  ['dev EX', 'Answers that are right'],
  ['EX simple', '… on easy questions'],
  ['EX moderate', '… on medium questions'],
  ['EX challenging', '… on hard questions'],
  ['robust EX', 'Answers still right after the data is changed'],
  ['executable', 'Queries that run without an error'],
  ['refusal recall', 'Says “I can’t answer” when the data really can’t'],
  ['named missing', '… and then names the right missing thing'],
  ['false refusals', 'Says “I can’t answer” although there is an answer'],
  ['handmade recall', '20 hand-written questions without an answer: says “I can’t answer”'],
  ['handmade false refusals', '20 hand-written questions with an answer: still says “I can’t answer”'],
  ['lucky rate', 'Of the right answers: only luck'],
  ['lucky coverage', 'Of the right answers: could be checked for luck'],
];

const one = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** "31.4 [29.0, 33.6]" becomes "31.4 (29.0 to 33.6)". */
export function score(value: unknown): string {
  if (value === null || value === undefined) return 'Not run';
  if (typeof value === 'number') return one(value);
  return String(value).replace(/\[(.+), (.+)\]/, '($1 to $2)');
}

const whole = (row: Row | undefined) => {
  const v = parseFloat(String(row?.['dev EX']));
  return Number.isFinite(v) ? Math.round(v) : null;
};

/** The one sentence to remember. */
export function headline(results: Results | null): string | null {
  const table = results?.main_table ?? [];
  const before = whole(table.find((r) => r.model === 'Untrained'));
  const now = whole(table[table.length - 1]);
  if (before === null || now === null || table.length < 2) return null;
  return `The AI gets ${now} of 100 test questions right. Before training it got ${before}.`;
}

/** One line per measure, one column per stage: three columns fit on any screen. */
export function measures(table: Row[]): PlainTable {
  const rows = MEASURES.filter(([key]) => table.some((r) => r[key] != null)).map(([key, label]) => [label, ...table.map((r) => (key in r && r[key] === null ? 'never refused' : score(r[key])))]);
  return { head: ['Out of 100', ...table.map((r) => stageName(r.model))], rows };
}

export function steps(differences: Row[]): string[] {
  const what: Record<string, string> = { 'sft minus base': 'Studying examples', 'grpo minus sft': 'Practice with rewards' };
  return differences.map((d) => {
    const by = Number(d.difference);
    const [low, high] = d.ci95 as number[];
    const range = `likely between ${one(low)} and ${one(high)}`;
    const name = what[String(d.comparison)] ?? String(d.comparison);
    const n = Number(d.n).toLocaleString('en-US');
    return d.measurable
      ? `${name} changed the score by ${by > 0 ? '+' : ''}${one(by)} points (${range}, ${n} questions). That is ${by > 0 ? 'a real gain' : 'a real loss'}.`
      : `${name} changed the score by ${by > 0 ? '+' : ''}${one(by)} points (${range}, ${n} questions). That is too small to count as a change.`;
  });
}

export function failures(rows: Row[]): PlainTable {
  const models = [...new Set(rows.map((r) => String(r.model)))];
  const kinds = [...new Set(rows.map((r) => String(r.kind)))];
  const of = Number(rows[0]?.of_questions ?? 0).toLocaleString('en-US');
  const count = (kind: string, model: string) => rows.find((r) => r.kind === kind && r.model === model)?.count;
  return {
    head: [`What went wrong, in ${of} questions`, ...models.map(stageName)],
    rows: kinds.map((k) => [k.replaceAll('gold query', 'right query'), ...models.map((m) => String(count(k, m) ?? 0))]),
  };
}

export function others(rows: Row[]): PlainTable {
  return { head: ['Model', 'Right answers out of 100', 'How it was made', 'Source'], rows: rows.map((r) => [String(r.model), score(r['dev EX']), String(r.setup ?? ''), String(r.source ?? '')]) };
}

export function lucky(rows: Row[]): PlainTable {
  return { head: ['Question', 'The AI’s query', 'The right query'], rows: rows.map((r) => [String(r.question), String(r.predicted), String(r.gold)]) };
}

interface Check { ex: number; published: number; n: number }
export function scoringCheck(check: Row | null | undefined): PlainTable {
  const versions = Object.entries((check?.scores ?? {}) as Record<string, Record<string, Check>>);
  return {
    head: ['Answers scored', 'Answer key', 'Our score', 'Published score'],
    rows: versions.flatMap(([version, models]) => Object.entries(models).map(([model, c]) => [`${model}, ${c.n} questions`, version, one(c.ex), one(c.published)])),
  };
}
