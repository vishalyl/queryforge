// The answer, cast in metal over the floor it was poured onto: white-hot letter by letter, then cooling.
import { useEffect, useState } from 'react';
import { arrived } from '../state/arrived';
import { useStore } from '../state/store';
import { castWords, rightAnswer } from './answer';

export function AnswerCast() {
  const run = useStore((s) => s.run);
  const ready = useStore(arrived);
  const example = useStore((s) => s.examples.find((x) => x.id === s.run?.exampleId) ?? null);
  const covered = useStore((s) => s.inspect != null || s.tour != null || s.listOpen);
  const reference = useStore((s) => (s.reference?.key === s.run?.key ? (s.reference?.data ?? null) : null));
  const schema = useStore((s) => s.schema);
  const [hidden, setHidden] = useState<number | null>(null);
  useEffect(() => setHidden(null), [run?.key]);
  if (!run || !ready || covered || hidden === run.key) return null;
  if (!run.refusal && !run.error && !run.result) return null;

  const answer = castWords(run, example?.kind ?? null, schema);
  if (!answer) return null;
  const { kicker, tone } = answer;
  const all = run.result && (run.result.row_count > answer.lines.length || run.result.truncated);
  const length = Math.max(...answer.lines.map((l) => l.length));
  let n = 0;
  return (
    <div className={`answer-cast${tone === 'wrong' ? ' wrong' : tone === 'refused' ? ' refused' : tone === 'none' ? ' unanswered' : ''}`} key={run.key} role="status" aria-label={`${kicker}: ${answer.lines.join('; ')}`}>
      <p className="kicker">{kicker}{run.saved && <span> · saved run</span>}</p>
      <div className="words" aria-hidden="true" style={{ '--len': Math.max(9, length) } as React.CSSProperties}>
        {answer.lines.map((line, i) => (
          <p key={i}>
            {line.split(' ').map((word, w) => (
              <span className={word.length > 14 ? 'word long' : 'word'} key={w}>
                {[...word].map((ch, c) => <span key={c} style={{ animationDelay: `${Math.min(n++, 40) * 45}ms` }}>{ch}</span>)}
              </span>
            ))}
          </p>
        ))}
      </div>
      {answer.more && <p className="more">{answer.more}</p>}
      {reference && <p className="more truth"><b>The right answer:</b> {rightAnswer(reference.result)}</p>}
      {(all || reference) && (
        <button type="button" className="quiet-btn see-all" onClick={() => document.querySelector('.phone-tabs')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
          {reference ? 'See how it should be done' : 'See every row'}
        </button>
      )}
      <div className="sparks" aria-hidden="true">{Array.from({ length: 14 }, (_, i) => <i key={i} style={{ '--i': i } as React.CSSProperties} />)}</div>
      <button type="button" className="quiet-btn" data-tip="Put this away to see the tables" onClick={() => setHidden(run.key)}>Hide</button>
    </div>
  );
}
