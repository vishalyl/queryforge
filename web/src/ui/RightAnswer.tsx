// Beside a wrong answer: what the benchmark's own query returns on the same data.
import { Grid } from '../charts/Charts';
import { arrived } from '../state/arrived';
import { useStore } from '../state/store';
import { TickIcon } from './icons';
import { highlight } from './SqlText';

export function RightAnswer() {
  const reference = useStore((s) => (s.reference?.key === s.run?.key ? s.reference : null));
  const ready = useStore(arrived);
  if (!reference || !ready) return null;
  const { data } = reference;
  return (
    <section className="plate right-answer" aria-label="The right answer">
      <header>
        <TickIcon /><h2>The right answer</h2>
        {data && <span className="count">{data.result.truncated ? 'first ' : ''}{data.result.row_count.toLocaleString('en-US')} {data.result.row_count === 1 ? 'row' : 'rows'}</span>}
      </header>
      {data ? (
        <>
          {data.result.row_count ? <Grid result={data.result} /> : <p>The right query finds no rows.</p>}
          <p className="note">From this query, written by the people who made the test:</p>
          <pre className="sql">{highlight(data.sql)}</pre>
        </>
      ) : <p className="note">The right answer could not be loaded.</p>}
    </section>
  );
}
