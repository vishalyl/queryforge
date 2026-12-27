import { useState } from 'react';
import { Chart, Grid } from '../charts/Charts';
import { useStore } from '../state/store';
import { refusalWords } from './answer';
import { GateIcon, WarnIcon } from './icons';

const ERROR_TITLES: Record<string, string> = {
  sql_error: 'The SQL did not run', sql_rejected: 'That statement is not allowed', timeout: 'The query was stopped after 5 seconds',
  model_unavailable: 'No model is available', busy: 'The AI is busy', too_large: 'Too large', internal: 'Something failed', bad_request: 'That request was not understood',
  not_found: 'Not found',
};

export function ResultPlate() {
  const run = useStore((s) => s.run);
  const schema = useStore((s) => s.schema);
  const [table, setTable] = useState(false);
  const pour = useStore((s) => s.pour);
  const stepIndex = useStore((s) => s.stepIndex);
  const example = useStore((s) => s.examples.find((x) => x.id === s.run?.exampleId) ?? null);
  if (!run) return null;

  if (run.refusal) {
    const claim = refusalWords(run.refusal.missing, schema);
    const right = example?.kind === 'refusal';
    const wrong = !right && (claim.false || example != null);
    return (
      <section className={`plate refusal${wrong ? ' false' : ''}`} role="status">
        <header><GateIcon /><h2>The AI says it can’t answer this</h2></header>
        {claim.text && <p className="missing">{claim.text}</p>}
        <p className="note">{right ? 'It is right: this question is about other data.' : wrong ? 'So this refusal is a mistake. Try asking in other words.' : 'It can be wrong about that. Try asking in other words.'} These tables exist:</p>
        <ul className="chips">{schema?.tables.map((t) => <li key={t.name}>{t.name}</li>)}</ul>
        {run.saved && <footer>Saved run.</footer>}
      </section>
    );
  }
  if (run.error) {
    return (
      <section className="plate failure" role="alert">
        <header><WarnIcon /><h2>{ERROR_TITLES[run.error.code] ?? 'Something failed'}</h2></header>
        <p>{run.error.message}</p>
        {run.error.hint && <p className="note">{run.error.hint}</p>}
        <details><summary>Details</summary><p className="mono">{run.error.code}{run.error.stage ? ` while ${run.error.stage}` : ''}</p></details>
      </section>
    );
  }
  const { result, chart } = run;
  if (!result) return null;
  // The answer waits for the rows: nothing is shown until they reach the casting floor.
  const cast = pour?.steps.findIndex((s) => s.kind === 'cast') ?? -1;
  const arrived = pour ? stepIndex >= (cast >= 0 ? cast : pour.steps.length) : run.phase === 'done';
  if (!arrived) {
    return (
      <section className="plate result-plate waiting" aria-label="Answer">
        <header><h2>Answer</h2></header>
        <div className="empty-mould">
          <div aria-hidden="true" />
          <p>It appears when the rows reach the casting floor.</p>
        </div>
      </section>
    );
  }
  const hasChart = chart && chart.type !== 'table' && result.row_count > 0;
  const rows = `${result.truncated ? 'first ' : ''}${result.row_count.toLocaleString('en-US')} ${result.row_count === 1 ? 'row' : 'rows'}`;
  return (
    <section className="plate result-plate" aria-label="Answer" key={run.key}>
      <header>
        <h2>Answer</h2>
        <span className="count">{rows}</span>
        <span className="grow" />
        {hasChart && (
          <div className="switch" role="group" aria-label="View">
            <button type="button" aria-pressed={!table} onClick={() => setTable(false)}>Chart</button>
            <button type="button" aria-pressed={table} onClick={() => setTable(true)}>Table</button>
          </div>
        )}
      </header>
      {result.row_count === 0 ? (
        <div className="empty-mould">
          <div aria-hidden="true" />
          <p>The query ran and found no rows.</p>
        </div>
      ) : hasChart && !table ? (
        <div className="chart-wrap"><Chart result={result} spec={chart} /></div>
      ) : (
        <Grid result={result} />
      )}
    </section>
  );
}
