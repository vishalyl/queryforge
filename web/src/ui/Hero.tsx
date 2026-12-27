// The first thing a visitor reads: what this is, which of the three steps is happening, and the question.
import { useStore } from '../state/store';

const STEPS = ['Your question', 'The AI writes a query', 'The answer'];

export function Hero() {
  const run = useStore((s) => s.run);
  const pour = useStore((s) => s.pour);
  const stepIndex = useStore((s) => s.stepIndex);
  const databases = useStore((s) => s.databases);
  const dbId = useStore((s) => s.dbId);
  const title = databases.find((d) => d.id === dbId)?.title;

  const poured = !pour || stepIndex >= pour.steps.length;
  const done = !!(run?.refusal || run?.error || (run?.result && poured));
  const at = !run ? 0 : done ? 2 : run.text || run.sql ? 1 : 0;
  const third = run?.refusal ? 'The AI says it can’t' : run?.error ? 'It failed' : STEPS[2];

  return (
    <div className="hero">
      <h1>Ask in plain English. Watch an AI dig the answer out of real data.</h1>
      <ol className="steps" aria-label="What happens">
        {STEPS.map((s, i) => (
          <li key={s} className={i === at && run ? 'now' : i < at ? 'past' : i === 0 && !run ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>
            <span className="n">{i + 1}</span>{i === 2 ? third : s}
          </li>
        ))}
      </ol>
      {run?.question ? (
        <p className="asked" key={run.key}>
          “{run.question}”
          {run.saved && <small>Replay of a saved model run{run.modelStage === 'base' ? ' (before training)' : ''}{title ? ` on the ${title} data` : ''}</small>}
          {run.evidence && <small className="hint"><b>Hint given to the AI:</b> {run.evidence}</small>}
        </p>
      ) : (
        <p className="asked waiting">{run ? 'Running your SQL' : 'Each glass is a table of real data.'}</p>
      )}
    </div>
  );
}
