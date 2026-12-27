// The same hall as a flat drawing, for machines without WebGL. Same layout, same linking.
import { useEffect } from 'react';
import { useStore } from '../state/store';
import { selectionOf, fillOf } from '../scene/model';

export function FlatMap() {
  const schema = useStore((s) => s.schema);
  const layout = useStore((s) => s.layout);
  const run = useStore((s) => s.run);
  const hover = useStore((s) => s.hover);
  const pin = useStore((s) => s.pin);
  const set = useStore((s) => s.set);
  // Nothing pours on a flat map, so the answer counts as arrived at once.
  const pour = useStore((s) => s.pour);
  useEffect(() => {
    if (pour) set({ stepIndex: pour.steps.length });
  }, [pour, set]);
  if (!schema || !layout) return null;
  const selection = selectionOf(hover ?? pin, run, schema);
  const used = new Set(run?.clauses.flatMap((c) => c.tables) ?? []);
  const usedEdges = new Set(run?.clauses.flatMap((c) => c.edge_ids) ?? []);
  const b = layout.bounds;
  const k = 40;
  return (
    <div className="flat">
      <p className="note">WebGL is not available, so the hall is drawn flat.</p>
      <svg viewBox={`${(b.minX - 1) * k} ${(b.minZ - 1) * k} ${(b.maxX - b.minX + 2) * k} ${(b.maxZ - b.minZ + 2) * k}`} role="img" aria-label={`Schema map of ${schema.title}`}>
        {schema.edges.map((e) => {
          const line = layout.channels.get(e.id);
          if (!line) return null;
          const on = selection ? selection.edges.has(e.id) : usedEdges.has(e.id);
          return (
            <polyline key={e.id} className={`flat-edge${on ? ' on' : ''}${e.inferred ? ' inferred' : ''}${selection && !on ? ' dim' : ''}`}
              points={line.map((p) => `${p.x * k},${p.z * k}`).join(' ')}
              onPointerEnter={() => set({ hover: { kind: 'edge', id: e.id } })} onPointerLeave={() => set({ hover: null })}>
              <title>{`${e.from_table}.${e.from_columns.join(', ')} → ${e.to_table}.${e.to_columns.join(', ')}`}</title>
            </polyline>
          );
        })}
        {schema.tables.map((t) => {
          const p = layout.tables.get(t.name)!;
          const on = selection ? selection.tables.has(t.name) : used.has(t.name);
          const r = 0.95 * k;
          const level = fillOf(t.rows) * r * 2;
          return (
            <g key={t.name} className={`flat-table${on ? ' on' : ''}${selection && !on ? ' dim' : ''}`} transform={`translate(${p.x * k} ${p.z * k})`} tabIndex={0} role="button"
              aria-label={`Table ${t.name}, ${t.rows} rows`}
              onPointerEnter={() => set({ hover: { kind: 'table', id: t.name } })} onPointerLeave={() => set({ hover: null })}
              onFocus={() => set({ hover: { kind: 'table', id: t.name } })} onBlur={() => set({ hover: null })}
              onClick={() => set({ inspect: t.name, pin: { kind: 'table', id: t.name } })}
              onKeyDown={(e) => e.key === 'Enter' && set({ inspect: t.name, pin: { kind: 'table', id: t.name } })}>
              <clipPath id={`clip-${t.name}`}><circle r={r} /></clipPath>
              <circle className="vessel" r={r} />
              <rect className="melt" x={-r} y={r - level} width={r * 2} height={level} clipPath={`url(#clip-${t.name})`} />
              <circle className="rim" r={r} />
              <text y={r + 15} textAnchor="middle">{t.name}</text>
              <text className="rows" y={r + 29} textAnchor="middle">{t.rows.toLocaleString('en-US')}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
