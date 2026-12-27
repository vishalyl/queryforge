import { useState } from 'react';
import { clock, wake } from '../scene/live';
import { isPhone, useStore } from '../state/store';
import { highlight, segments } from './SqlText';

const WARNING = 'Written by a small model. Check the SQL before relying on it.';

export function Provenance() {
  const run = useStore((s) => s.run);
  if (!run || run.phase === 'sent') return null;
  if (run.saved) return <span className="stamp saved" title={run.runId ? `Run ${run.runId}` : undefined}>Saved run</span>;
  if (run.exampleId === null && run.modelStage === null) return <span className="stamp">Your SQL</span>;
  return <span className="stamp live" title={run.modelStage ? `Model: ${run.modelStage}` : undefined}>Live answer</span>;
}

export function SqlPlate() {
  const run = useStore((s) => s.run);
  const pour = useStore((s) => s.pour);
  const stepIndex = useStore((s) => s.stepIndex);
  const hover = useStore((s) => s.hover);
  const pin = useStore((s) => s.pin);
  const set = useStore((s) => s.set);
  const [draft, setDraft] = useState<string | null>(null);
  if (!run || (!run.sql && !run.text) || run.refusal) return null;

  const focus = hover ?? pin;
  const step = pour && stepIndex >= 0 ? pour.steps[stepIndex] : null;
  const activeClause = step && clock.playing ? step.clauseId : null;
  const counterOf = (id: string) => pour?.steps.filter((s) => s.clauseId === id && s.counter && s.kind !== 'press').map((s) => s.counter)[0] ?? null;
  const planTables = run.plan?.filter((p) => p.detail);
  const chosen = focus?.kind === 'clause' ? run.clauses.find((c) => c.id === focus.id) : null;
  const linked = (c: { tables: string[]; edge_ids: string[] }) =>
    (focus?.kind === 'table' && c.tables.includes(focus.id)) || (focus?.kind === 'edge' && c.edge_ids.includes(focus.id));
  const seen = new Set<string>();

  return (
    <section className="plate sql-plate" aria-label="SQL">
      <header>
        <h2>SQL</h2>
        <Provenance />
        <span className="grow" />
        {run.sql && draft === null && <button type="button" className="quiet-btn" onClick={() => setDraft(run.sql)}>Edit</button>}
        {pour && draft === null && !run.error && (
          <button type="button" className="quiet-btn" onClick={() => (clock.playing ? (clock.skip(), wake()) : useStore.getState().replayPour())}>
            {clock.playing ? 'Skip' : 'Pour again'}
          </button>
        )}
      </header>
      {draft !== null ? (
        <form className="editor" onSubmit={(e) => { e.preventDefault(); setDraft(null); void useStore.getState().runSql(draft); }}>
          <label htmlFor="sql-edit">Edit the SQL, then run it. Only a single SELECT is allowed.</label>
          <textarea id="sql-edit" value={draft} rows={8} spellCheck={false} autoFocus onChange={(e) => setDraft(e.target.value)} />
          <div>
            <button type="submit" className="tag-btn primary">Run SQL</button>
            <button type="button" className="quiet-btn" onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </form>
      ) : (
        <pre className="sql">
          {run.sql
            ? segments(run.sql, run.clauses).map((part, i) => {
                const c = part.clause;
                if (!c) return <span key={i}>{highlight(part.text)}</span>;
                const first = !seen.has(c.id);
                seen.add(c.id);
                const cls = `clause${activeClause === c.id ? ' active' : ''}${chosen?.id === c.id || linked(c) ? ' linked' : ''}`;
                const target = { kind: 'clause' as const, id: c.id };
                const togglePin = () => set({ pin: pin?.kind === 'clause' && pin.id === c.id ? null : target });
                return (
                  <span key={i} className={cls} data-clause={c.kind}
                    {...(first ? { tabIndex: 0, role: 'button', 'aria-pressed': pin?.kind === 'clause' && pin.id === c.id } : {})}
                    onPointerEnter={() => set({ hover: target })} onPointerLeave={() => set({ hover: null })}
                    onFocus={() => set({ hover: target })} onBlur={() => set({ hover: null })}
                    onClick={togglePin}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); togglePin(); } }}>
                    {highlight(part.text)}
                  </span>
                );
              })
            : <span>{highlight(run.text)}<span className="caret" /></span>}
        </pre>
      )}
      {run.sql && (
        <p className="clause-read" aria-live="polite">
          {chosen ? `${pour?.steps.find((s) => s.clauseId === chosen.id)?.title ?? chosen.kind.toUpperCase()}${counterOf(chosen.id) ? `: ${counterOf(chosen.id)}` : ''}` : step && clock.playing ? `${step.title}${step.counter ? `: ${step.counter}` : ''}` : `${isPhone() ? 'Tap' : 'Hover'} a part of the SQL to see what it did.`}
        </p>
      )}
      {run.traceMissing && <p className="note">Row counts were not measured for this query. {run.traceMissing}</p>}
      {pour && !pour.complete && run.trace && <p className="note">Only the outer query is counted; the inner query is shown without numbers.</p>}
      {planTables && planTables.length > 0 && (
        <details className="plan">
          <summary>SQLite's plan, {planTables.length} {planTables.length === 1 ? 'step' : 'steps'}</summary>
          <p>Shown in logical order. SQLite's own steps are listed here.</p>
          <ol>
            {planTables.map((p) => (
              <li key={p.id} tabIndex={0} onPointerEnter={() => p.table && set({ hover: { kind: 'table', id: p.table } })} onPointerLeave={() => set({ hover: null })}
                onFocus={() => p.table && set({ hover: { kind: 'table', id: p.table } })} onBlur={() => set({ hover: null })}>
                {p.detail}
              </li>
            ))}
          </ol>
        </details>
      )}
      <footer>
        <span>{WARNING}</span>
        {run.timings?.total != null && !run.saved && <span className="timing">{(run.timings.total / 1000).toFixed(1)} s</span>}
      </footer>
    </section>
  );
}
