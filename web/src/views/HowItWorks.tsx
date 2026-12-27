// How the AI was made and how good it is: plain words first, the real settings for engineers folded below.
import { useEffect, useState } from 'react';
import { api, HttpError } from '../api/client';
import type { Results, Training } from '../api/types';
import { Curve } from '../charts/Curve';
import { useStore } from '../state/store';
import { failures, headline, lucky, measures, others, scoringCheck, steps, type PlainTable } from './plain';

const configs = import.meta.glob<string>('../../../configs/{data,prompt,sft_1p5b,grpo_1p5b,eval,serve,altered}.yaml', { query: '?raw', import: 'default', eager: true });
const configOf = (name: string) => Object.entries(configs).find(([path]) => path.endsWith(`/${name}.yaml`))?.[1];

const saved = import.meta.glob<{ results: unknown }>('../../../reports/runs/{served_choice,grpo}.json', { import: 'default', eager: true });
const runOf = <T,>(name: string) => Object.entries(saved).find(([path]) => path.endsWith(`/${name}.json`))?.[1]?.results as T | undefined;

const STATIONS = [
  { id: 'data', title: 'The data', term: 'BIRD', line: 'The AI learned from 35 real databases, with questions and correct queries. The test questions are about other databases, which it never saw in training.' },
  { id: 'prompt', title: 'What the AI reads', term: 'Prompt', line: 'The AI gets the names of the tables and columns, your question, and a hint if the example has one. It replies with a query, or says that the data cannot answer.' },
  { id: 'sft', title: 'Studying examples', term: 'SFT', line: 'First the AI studied questions together with their correct queries.' },
  { id: 'grpo', title: 'Practice with rewards', term: 'GRPO', line: 'Then it wrote its own queries. Each was run, and a right answer earned points.' },
  { id: 'evaluation', title: 'The test', term: 'Evaluation', line: 'Then it was tested on questions it had never seen. Most test questions come with a short hint, which it was given. An answer counts only if its rows match the right ones.' },
  { id: 'serving', title: 'This app', term: 'Serving', line: 'When you ask, the AI writes one query. The app only lets it read, never change, your data, and stops it after five seconds.' },
] as const;
type StationId = (typeof STATIONS)[number]['id'];

export default function HowItWorks() {
  const [station, setStation] = useState<StationId>('evaluation');
  const [results, setResults] = useState<Results | null>(null);
  const [training, setTraining] = useState<Training | null>(null);
  useEffect(() => {
    let live = true;
    api().results().then((r) => live && setResults(r), () => {});
    api().training().then((t) => live && setTraining(t), () => {});
    return () => { live = false; };
  }, []);

  return (
    <main className="sheet how">
      <header>
        <h1>How it works</h1>
        <p className="lead">You ask in plain English. The AI writes a database query (SQL), the app runs it, and you see the rows it found.</p>
        {headline(results) && <p className="verdict-line">{headline(results)}</p>}
        <p className="plain-note">So check its answers before you use them. Press a step to see how it was made and tested.</p>
      </header>
      <Cutaway station={station} choose={setStation} />
      <section className="station-panel" aria-live="polite">
        <h2>{STATIONS.find((s) => s.id === station)!.title}</h2>
        <p className="plain">{STATIONS.find((s) => s.id === station)!.line}</p>
        {station === 'data' && <Config name="data" />}
        {station === 'prompt' && <><Config name="prompt" /><Example /></>}
        {station === 'sft' && <><Curve label="Mistakes while studying (lower is better)" points={training?.sft.map((p) => ({ x: p.step, y: p.loss })) ?? []} /><Config name="sft_1p5b" /></>}
        {station === 'grpo' && <><GrpoInWords results={results} /><Rewards training={training} /><Config name="grpo_1p5b" /></>}
        {station === 'evaluation' && <Evaluation results={results} />}
        {station === 'serving' && <><ServedInWords /><Guard /><Config name="serve" /></>}
      </section>
    </main>
  );
}

/** Flat technical drawing: six stations in the order the metal passes them. */
function Cutaway({ station, choose }: { station: StationId; choose: (s: StationId) => void }) {
  const art: Record<StationId, string> = {
    data: 'M20 40 H100 L86 86 H34 Z M20 40 Q60 24 100 40 M36 56 H84',
    prompt: 'M24 34 H96 V86 H24 Z M36 48 H84 M36 60 H72 M36 72 H80',
    sft: 'M22 86 V52 Q60 16 98 52 V86 Z M46 86 V66 H74 V86 M60 20 V8',
    grpo: 'M22 86 V52 Q60 16 98 52 V86 Z M46 86 V66 H74 V86 M88 26 A30 30 0 0 0 40 20 M40 20 L42 32 M40 20 L52 18',
    evaluation: 'M60 24 V88 M28 36 H92 M28 36 L16 62 H40 Z M92 36 L80 62 H104 Z M44 88 H76',
    serving: 'M22 88 V30 H98 V88 M22 48 H98 M46 48 V88 M74 48 V88',
  };
  return (
    <nav className="cutaway" aria-label="Stations">
      {STATIONS.map((s, i) => (
        <button key={s.id} type="button" aria-pressed={station === s.id} onClick={() => choose(s.id)}>
          <svg viewBox="0 0 120 100" aria-hidden="true">
            <path d={art[s.id]} />
            {i < STATIONS.length - 1 && <path className="run" d="M100 96 H120" />}
            {i > 0 && <path className="run" d="M0 96 H20" />}
            <path className="run" d="M20 96 H100" />
          </svg>
          <span>{s.title}</span>
          <small>{s.term}</small>
        </button>
      ))}
    </nav>
  );
}

function Config({ name }: { name: string }) {
  const text = configOf(name);
  return text ? (
    <details className="config">
      <summary>For engineers: the exact settings (configs/{name}.yaml)</summary>
      <pre>{text}</pre>
    </details>
  ) : <p className="not-run">configs/{name}.yaml is not there yet.</p>;
}

function Example() {
  const examples = useStore((s) => s.examples);
  const schema = useStore((s) => s.schema);
  const x = examples.find((e) => e.kind === 'answer');
  if (!x || !schema) return null;
  return (
    <figure className="config">
      <figcaption>A real question for {schema.title}</figcaption>
      <pre>{x.question}{x.evidence ? `\n\nHint: ${x.evidence}` : ''}</pre>
    </figure>
  );
}

/** The plain verdict on the reinforcement learning run, with its numbers read from the saved runs. */
function GrpoInWords({ results }: { results: Results | null }) {
  const run = runOf<{ steps: number; seconds: number }>('grpo');
  const d = (results?.differences as { comparison: string; difference: number; ci95: number[]; n: number; verdict: string }[] | undefined)?.find((x) => x.comparison === 'grpo minus sft');
  if (!run || !d) return null;
  return <p className="plain">It was short: {run.steps} steps in {Math.round(run.seconds / 60)} minutes. {steps([d])[0]}</p>;
}

function ServedInWords() {
  const choice = runOf<{ served: string; scores: Record<string, { robust_ex: { value: number; n: number } }> }>('served_choice');
  if (!choice) return null;
  const { sft, grpo } = choice.scores;
  return (
    <p className="plain">
      This app uses the AI {choice.served === 'grpo' ? 'after practice with rewards' : 'as it was after studying examples'}. A rule fixed beforehand picks the one that does better on {grpo.robust_ex.n} separate
      questions: {grpo.robust_ex.value.toFixed(1)} of 100 right with practice, {sft.robust_ex.value.toFixed(1)} without. The gap is too small to show that it is really better.
    </p>
  );
}

const ANSWERED: Record<string, string> = {
  correct: 'right', lucky: 'right by luck', wrong: 'wrong rows', error: 'the SQL failed', refused_right: 'rightly refused', refused_wrong: 'refused, but there was an answer',
  answered_unanswerable: 'answered what the data does not hold',
};

function Rewards({ training }: { training: Training | null }) {
  const steps = training?.grpo ?? [];
  const [at, setAt] = useState(0);
  if (!steps.length) return <p className="not-run">Practice with rewards: Not run</p>;
  const step = steps[Math.min(at, steps.length - 1)];
  const scale = Math.max(1e-9, ...steps.flatMap((s) => Object.values(s.components).map(Math.abs)));
  return (
    <div>
      <Curve label="Points per try (higher is better)" points={steps.map((p) => ({ x: p.step, y: p.reward }))} cursor={at} />
      <label className="slider">
        Saved step {step.step}
        <input type="range" min={0} max={steps.length - 1} value={at} onChange={(e) => setAt(Number(e.target.value))} />
      </label>
      <table className="grid">
        <thead><tr><th>How its answers in this step came out</th><th className="num">share</th><th aria-hidden="true" /></tr></thead>
        <tbody>
          {Object.entries(step.components).map(([k, v]) => (
            <tr key={k}>
              <td>{ANSWERED[k] ?? k}</td>
              <td className="num">{Math.round(v * 100)}%</td>
              <td className="bar-cell" aria-hidden="true"><i style={{ width: `${(Math.abs(v) / scale) * 100}%`, background: k === 'correct' || k === 'refused_right' ? '#7fa08c' : '#d8b45a' }} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Table({ title, note, table }: { title: string; note?: string; table: PlainTable }) {
  return (
    <section>
      <h3>{title}</h3>
      {note && <p className="plain-note">{note}</p>}
      {!table.rows.length ? <p className="not-run">Not run</p> : (
        <div className="grid-wrap" tabIndex={0} aria-label={title}>
          <table className="grid plain-grid">
            <thead><tr>{table.head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{table.rows.map((r, i) => <tr key={i}>{r.map((v, j) => (j ? <td key={j}>{v}</td> : <th key={j} scope="row">{v}</th>))}</tr>)}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Evaluation({ results }: { results: Results | null }) {
  const changes = steps(results?.differences ?? []);
  return (
    <>
      <Table title="How well it does" table={measures(results?.main_table ?? [])}
        note="Every number is out of 100. In brackets: the range the true value is likely to be in." />
      {changes.length > 0 && <><h3>Did each step of training help?</h3>{changes.map((c) => <p className="plain" key={c}>{c}</p>)}</>}
      <Table title="What went wrong" table={failures((results?.failures ?? []).filter((r): r is Record<string, unknown> => typeof r === 'object'))} />
      <Table title="How other people’s models do" table={others(results?.references ?? [])}
        note="Published by others on the same questions, with bigger models or far more data and computers. This project is well below the best of them." />
      <Table title="Right only by luck" table={lucky(results?.lucky_cases ?? [])}
        note="These answers matched, but the query was wrong: it gave a different answer once the data was changed." />
      <Table title="Is our scoring fair?" table={scoringCheck(results?.metric_check)}
        note="We scored answers that the makers of the test had already scored. Close numbers mean that our scoring works. It is closest with the newer answer key; our own scores above use the older one." />
      {results && results.generated_from.length > 0 && <p className="note">Read from the saved runs {results.generated_from.join(', ')}</p>}
    </>
  );
}

/** Try a statement the guard must refuse, against the real server. */
function Guard() {
  const dbId = useStore((s) => s.dbId);
  const schema = useStore((s) => s.schema);
  const [sql, setSql] = useState('');
  const [answer, setAnswer] = useState<{ blocked: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const value = sql || `DROP TABLE ${schema?.tables[0]?.name ?? 'races'}`;
  const run = async () => {
    if (!dbId) return;
    setBusy(true);
    setAnswer(null);
    let text = '';
    let blocked = false;
    try {
      await api().run({ database_id: dbId, sql: value }, (e) => {
        if (e.type === 'error') {
          blocked = true;
          const d = e.data as typeof e.data & { error?: { code: string; message: string } };
          const x = d.error ?? d;
          text = `${x.code} while ${d.stage ?? 'running'}: ${x.message}`;
        }
        if (e.type === 'result') text = `Allowed and run: ${e.data.row_count} rows.`;
      }, new AbortController().signal);
    } catch (e) {
      blocked = true;
      text = e instanceof HttpError ? `${e.error.code}: ${e.error.message}` : 'The server is not responding.';
    }
    setAnswer({ blocked, text });
    setBusy(false);
  };
  return (
    <form className="guard" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <label htmlFor="guard-sql">Try to get a harmful statement past the server</label>
      <div>
        <input id="guard-sql" className="mono" value={value} onChange={(e) => setSql(e.target.value)} spellCheck={false} />
        <button type="submit" className="tag-btn" disabled={busy}>{busy ? 'Checking…' : 'Send'}</button>
      </div>
      {answer && <p className={answer.blocked ? 'verdict refused' : 'verdict correct'} role="status">{answer.blocked ? 'Rejected. ' : ''}{answer.text}</p>}
    </form>
  );
}
