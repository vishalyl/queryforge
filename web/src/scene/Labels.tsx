import { useMemo, type KeyboardEvent } from 'react';
import { fmt, type GateStep, type Step } from '../state/pour';
import { useStore } from '../state/store';
import { drag, startDrag } from './drag';
import { labelRef } from './labelNodes';

/** Crucible names, counters and mould values as real text, positioned over the scene each frame. */
export function Labels() {
  const schema = useStore((s) => s.schema);
  const layout = useStore((s) => s.layout);
  const pour = useStore((s) => s.pour);
  const stepIndex = useStore((s) => s.stepIndex);
  const low = useStore((s) => s.low);
  const hover = useStore((s) => s.hover);
  const pin = useStore((s) => s.pin);
  const run = useStore((s) => s.run);

  // Above 15 tables only hovered, active and the largest ones are named.
  const large = useMemo(() => new Set([...(schema?.tables ?? [])].sort((a, b) => b.rows - a.rows).slice(0, 8).map((t) => t.name)), [schema]);
  if (!schema || !layout) return null;
  const active = new Set(run?.clauses.flatMap((c) => c.tables) ?? []);
  const focus = hover ?? pin;
  const many = schema.tables.length > 15;
  // A phone has room to name only the largest few.
  const named = new Set([...large].slice(0, 5));

  const move = (name: string, e: KeyboardEvent) => {
    const dirs: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const dir = dirs[e.key];
    if (!dir) return;
    e.preventDefault();
    const here = layout.tables.get(name)!;
    // Follow the foreign key that points most nearly in the direction of the arrow.
    const linked = schema.edges.flatMap((x) => (x.from_table === name ? [x.to_table] : x.to_table === name ? [x.from_table] : []));
    const best = linked
      .map((other) => {
        const p = layout.tables.get(other)!;
        const d = Math.hypot(p.x - here.x, p.z - here.z) || 1;
        return { other, score: ((p.x - here.x) * dir[0] + (p.z - here.z) * dir[1]) / d };
      })
      .filter((x) => x.score > 0.2)
      .sort((a, b) => b.score - a.score)[0];
    if (best) document.getElementById(`crucible-${best.other}`)?.focus();
  };

  const select = (name: string) => {
    const { pin: current, set } = useStore.getState();
    const same = current?.kind === 'table' && current.id === name;
    set({ pin: same ? null : { kind: 'table', id: name }, inspect: same ? null : name });
  };

  const moulds = pour?.steps.find((s) => s.kind === 'moulds');
  const press = pour?.steps.find((s) => s.kind === 'press');
  const cast = pour?.steps.findIndex((x) => x.kind === 'cast') ?? -1;
  const pressed = press ? stepIndex >= pour!.steps.indexOf(press) : false;

  return (
    <div className="labels">
      {schema.tables.map((t) => {
        const near = focus?.kind === 'table' && focus.id === t.name;
        const quiet = many && !large.has(t.name) && !active.has(t.name) && !near;
        return (
          <div key={t.name} ref={labelRef(`table:${t.name}`)} className="pin">
            <button
              id={`crucible-${t.name}`}
              type="button"
              className={`nameplate${named.has(t.name) ? ' big' : ''}${active.has(t.name) ? ' hot' : ''}${near ? ' near' : ''}${quiet ? ' quiet' : ''}`}
              onClick={() => { if (!drag.moved) select(t.name); }}
              onPointerDown={(e) => { if (e.pointerType === 'mouse' && e.button === 0) startDrag(t.name, e.clientX, e.clientY); }}
              data-tip="Click to see its rows. Drag to move it"
              onKeyDown={(e) => move(t.name, e)}
              onPointerEnter={() => useStore.getState().set({ hover: { kind: 'table', id: t.name } })}
              onPointerLeave={() => useStore.getState().set({ hover: null })}
              onFocus={() => useStore.getState().set({ hover: { kind: 'table', id: t.name } })}
              onBlur={() => useStore.getState().set({ hover: null })}
              aria-label={`Table ${t.name}, ${fmt(t.rows)} rows, ${t.columns.length} columns${t.columns.length > 48 ? ', 48 shown' : ''}`}
            >
              <span className="name">{t.name}</span>
              <span className="rows">
                {fmt(t.rows)} {t.rows === 1 ? 'row' : 'rows'}
                {t.columns.length > 48 && ` · +${t.columns.length - 48} columns`}
              </span>
            </button>
          </div>
        );
      })}
      {pour?.steps.map((step) => <Tag key={`${run?.key}:${step.key}`} step={step} low={low} />)}
      {moulds?.kind === 'moulds' && moulds.labels.map((label, i) => {
        const value = press?.kind === 'press' ? press.values[i] : null;
        // A mould with a number in the answer is named; before that, names only when there are few.
        const few = moulds.labels.length <= 6 || (pressed && value != null);
        return (
          <div key={`${run?.key}:${i}`} ref={labelRef(`mould:${i}`)} className="pin">
            <span className="mould-label" title={`${label}: ${fmt(moulds.sizes[i])} rows in this group`}>
              {pressed && value != null && <strong>{fmt(value)}</strong>}
              {few && <span>{label}</span>}
            </span>
          </div>
        );
      })}
      <div ref={labelRef('station:slag')} className="pin">
        <span className="station">{pour && stepIndex >= 0 ? 'rows filtered out' : ''}</span>
      </div>
      <div ref={labelRef('station:bed')} className="pin">
        <span className="station bed">{run?.result && pour && stepIndex >= (cast >= 0 ? cast : pour.steps.length) ? `answer: ${run.result.truncated ? 'first ' : ''}${fmt(run.result.row_count)} ${run.result.row_count === 1 ? 'row' : 'rows'}` : 'the answer is poured here'}</span>
      </div>
      {schema.edges.some((e) => e.inferred) && <p className="inferred-note">Dashed channels are keys guessed from column names.</p>}
    </div>
  );
}

function Tag({ step, low }: { step: Step; low: boolean }) {
  if (step.kind === 'press' || step.kind === 'cast' || step.kind === 'side') return null;
  if (step.kind === 'burn') {
    return step.index ? (
      <div ref={labelRef(`step:${step.key}`)} className="pin">
        <span className="tag">found by its key (index search)</span>
      </div>
    ) : null;
  }
  const anchorId = step.kind === 'gate' ? `step:${step.key}` : step.kind === 'sieve' ? 'station:sieve' : 'station:moulds';
  // GROUP BY, HAVING, ORDER BY and LIMIT share the mould rack; they are listed together.
  if (step.kind === 'crack' || step.kind === 'slide' || step.kind === 'shear') return null;
  return (
    <div ref={labelRef(anchorId)} className="pin">
      {step.kind === 'gate' && <GateTag step={step} low={low} />}
      {step.kind === 'sieve' && (
        <span className="tag"><em>{step.title}</em> {step.counter}</span>
      )}
      {step.kind === 'moulds' && <RackTag />}
    </div>
  );
}

function GateTag({ step, low }: { step: GateStep; low: boolean }) {
  const shown = Math.min(step.pairs.length, low ? 40 : 200);
  return (
    <span className="tag">
      <em>{step.title}</em> {step.counter}
      {step.measured && step.total != null && shown < step.total && <small>{fmt(shown)} of {fmt(step.total)} pairs shown</small>}
      {!step.edgeId && step.condition && <small>no declared key: {step.condition}</small>}
    </span>
  );
}

function RackTag() {
  const pour = useStore((s) => s.pour);
  const stepIndex = useStore((s) => s.stepIndex);
  const parts = pour?.steps.filter((s, i) => i <= stepIndex && (s.kind === 'moulds' || s.kind === 'crack' || s.kind === 'shear'));
  return (
    <span className="tag rack">
      {parts?.map((s) => (
        <span key={s.key}>
          <em>{s.title}</em> {s.counter}
        </span>
      ))}
    </span>
  );
}
