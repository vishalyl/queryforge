// The words cast onto the floor, taken from the result and from nothing else.
import type { Example, Result, Schema } from '../api/types';
import { formatCell } from '../charts/format';
import type { Run } from '../state/store';
import { existing } from './claim';

export interface AnswerText {
  lines: string[];
  /** Said under the lines when the result holds more than they show. */
  more: string | null;
}

const clip = (s: string) => (s.length > 42 ? `${s.slice(0, 41)}…` : s);

export function answerText(result: Result): AnswerText {
  if (!result.row_count) return { lines: ['Nothing found'], more: 'The query ran and matched no rows.' };
  const shown = result.row_count <= 3 ? result.rows.slice(0, 3) : result.rows.slice(0, 1);
  const lines = shown.map((row) => {
    const cells = row.slice(0, 3).map((v, i) => formatCell(v, result.columns[i]));
    // Text beside text is usually one name in two columns; a number stands apart.
    const joined = row.slice(0, 3).every((v) => typeof v === 'string');
    return clip(cells.join(joined ? ' ' : ' · '));
  });
  const rest = result.row_count - shown.length;
  const more = rest > 0 ? `first of ${result.truncated ? 'more than ' : ''}${result.row_count.toLocaleString('en-US')} rows` : null;
  return { lines, more };
}

/** Errors of the SQL itself. Any other error means that no answer was given, which is not the AI's mistake. */
const SQL_ERRORS = new Set(['sql_error', 'sql_rejected', 'timeout']);

export interface CastWords extends AnswerText { kicker: string; tone: 'right' | 'wrong' | 'refused' | 'none' }

/** What is cast onto the floor for a finished run, and who is to blame for it. */
export function castWords(run: Run, kind: Example['kind'] | null, schema: Schema | null): CastWords | null {
  const own = run.exampleId === null && run.modelStage === null;
  if (run.error && !SQL_ERRORS.has(run.error.code)) {
    const lines = [run.error.code === 'busy' ? 'The AI is busy' : 'No answer this time'];
    return { kicker: 'Your question was not answered', lines, more: [run.error.message, run.error.hint].filter(Boolean).join(' '), tone: 'none' };
  }
  // A question the data cannot answer should be refused; anything else the model does with it is a mistake.
  const guessed = kind === 'refusal' && !run.refusal;
  if (run.error) {
    const more = guessed ? 'The data does not hold this. The right reply was “I can’t answer that”.' : `The database said: ${run.error.message}`;
    const kicker = guessed ? 'The AI should have said no. It guessed instead' : own ? 'Your SQL did not run' : 'The AI got this wrong';
    return { kicker, lines: [own ? 'The query failed' : 'Its query failed'], more, tone: 'wrong' };
  }
  if (run.refusal) {
    const claim = refusalWords(run.refusal.missing, schema);
    // Only a question that is known to have no answer proves the refusal right.
    if (kind === 'refusal') return { kicker: 'The AI says it can’t answer. That is right', lines: ['No answer in this data'], more: claim.text, tone: 'refused' };
    const known = kind === 'model_wrong' || kind === 'answer';
    const kicker = known ? 'The AI refused, but there is an answer' : claim.false ? 'The AI refused, and its reason is wrong' : 'The AI says it can’t answer this. It can be wrong';
    return { kicker, lines: ['“I can’t answer”'], more: claim.text, tone: known || claim.false ? 'wrong' : 'none' };
  }
  if (!run.result) return null;
  const wrong = kind === 'model_wrong' || guessed;
  const kicker = guessed ? 'The AI should have said no. It guessed instead' : wrong ? 'The AI’s answer. This one is wrong' : own ? 'Your SQL’s answer' : 'The AI’s answer';
  const answer = answerText(run.result);
  return { kicker, ...answer, more: emptied(run) ?? answer.more, tone: wrong ? 'wrong' : 'right' };
}

/** What the AI gave as its reason, always as its own words, and whether the data proves it false. */
export function refusalWords(missing: string | null, schema: Schema | null): { text: string | null; false: boolean } {
  if (!missing) return { text: null, false: false };
  const found = existing(missing, schema);
  return { text: `The AI says this is missing: ${missing}. ${found ? `But this data does have ${found}.` : 'No table or column has exactly that name.'}`, false: found !== null };
}

/** A filter that matched nothing makes a 0 look like a fact. */
export function emptied(run: Run): string | null {
  const stage = run.trace?.stages.find((s) => s.kind === 'where' && s.rows_out === 0 && s.rows_in !== 0);
  const clause = stage && run.clauses.find((c) => c.id === stage.clause_id);
  if (!clause || !run.sql) return null;
  const filter = run.sql.slice(clause.start, clause.end).replace(/^\s*where\s+/i, '').replace(/\s+/g, ' ').trim();
  return `The filter ${filter.length > 90 ? `${filter.slice(0, 89)}…` : filter} matched no rows. Check the SQL.`;
}

/** The right answer in one line. */
export function rightAnswer(result: Result): string {
  const { lines, more } = answerText(result);
  return `${lines.join(', ')}${more && result.row_count ? ` (${more})` : ''}`;
}
