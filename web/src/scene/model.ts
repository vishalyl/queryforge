// What every crucible and channel should look like in this frame. One writer (the Director), many readers.
import type { Edge, Schema } from '../api/types';
import { ease, sample, tablesMentioned, type Frame, type Pour } from '../state/pour';
import type { Run, Target } from '../state/store';
import type { Layout } from './layout';

export const IDLE_HEAT = 0.2;
export const TICK_ROWS = [10, 1_000, 100_000, 10_000_000];

/** Fill level: row count on a log scale, full at ten million. An empty table holds nothing. */
export const fillOf = (rows: number) => (rows <= 0 ? 0 : Math.min(1, Math.max(0.035, Math.log10(rows + 1) / 7)));

export interface TableState {
  name: string;
  x: number;
  z: number;
  rows: number;
  fill: number;
  delay: number;
  heat: number;
  burner: number;
  band: number;
  visibility: number;
  appear: number;
  /** Columns named by the hovered or active clause. */
  lit: Set<string>;
}
export interface EdgeState {
  id: string;
  edge: Edge;
  delay: number;
  front: number;
  heat: number;
  reverse: boolean;
  unmeasured: boolean;
  show: number;
  highlight: number;
  dim: number;
}

export interface SceneModel {
  tables: TableState[];
  byName: Map<string, TableState>;
  edges: EdgeState[];
  frame: Frame | null;
}

/** Breadth-first from the best connected table, so the hall lights up along its channels. */
function riseOrder(schema: Schema): Map<string, number> {
  const next = new Map<string, string[]>(schema.tables.map((t) => [t.name, []]));
  for (const e of schema.edges) {
    next.get(e.from_table)?.push(e.to_table);
    next.get(e.to_table)?.push(e.from_table);
  }
  const depth = new Map<string, number>();
  const byDegree = [...next.keys()].sort((a, b) => next.get(b)!.length - next.get(a)!.length);
  let i = 0;
  for (const root of byDegree) {
    if (depth.has(root)) continue;
    const queue = [root];
    depth.set(root, i++);
    while (queue.length) {
      for (const n of next.get(queue.shift()!)!) {
        if (depth.has(n)) continue;
        depth.set(n, i++);
        queue.push(n);
      }
    }
  }
  return depth;
}

export function createModel(schema: Schema, layout: Layout): SceneModel {
  const order = riseOrder(schema);
  const step = Math.min(0.13, 1.5 / schema.tables.length);
  const tables = schema.tables.map((t) => ({
    name: t.name, ...layout.tables.get(t.name)!, rows: t.rows, fill: fillOf(t.rows), delay: order.get(t.name)! * step,
    heat: IDLE_HEAT, burner: 0, band: 0, visibility: 1, appear: 0, lit: new Set<string>(),
  }));
  const byName = new Map(tables.map((t) => [t.name, t]));
  const edges = schema.edges.map((edge) => ({
    id: edge.id, edge, delay: Math.min(byName.get(edge.from_table)?.delay ?? 0, byName.get(edge.to_table)?.delay ?? 0) + 0.2,
    front: 0, heat: 0, reverse: false, unmeasured: false, show: 0, highlight: 0, dim: 0,
  }));
  return { tables, byName, edges, frame: null };
}

export interface Selection { tables: Set<string>; edges: Set<string>; columns: Set<string> }

export function selectionOf(target: Target, run: Run | null, schema: Schema): Selection | null {
  if (!target) return null;
  const sel: Selection = { tables: new Set(), edges: new Set(), columns: new Set() };
  if (target.kind === 'clause') {
    const c = run?.clauses.find((x) => x.id === target.id);
    if (!c) return null;
    c.tables.forEach((t) => sel.tables.add(t));
    c.edge_ids.forEach((e) => sel.edges.add(e));
    c.columns.forEach((x) => sel.columns.add(x));
    if (!sel.tables.size && !sel.edges.size) return null;
  } else if (target.kind === 'table') {
    sel.tables.add(target.id);
    for (const e of schema.edges) {
      if (e.from_table !== target.id && e.to_table !== target.id) continue;
      sel.edges.add(e.id);
      sel.tables.add(e.from_table);
      sel.tables.add(e.to_table);
    }
  } else {
    const e = schema.edges.find((x) => x.id === target.id);
    if (!e) return null;
    sel.edges.add(e.id);
    sel.tables.add(e.from_table);
    sel.tables.add(e.to_table);
    e.from_columns.forEach((c) => sel.columns.add(`${e.from_table}.${c}`));
    e.to_columns.forEach((c) => sel.columns.add(`${e.to_table}.${c}`));
  }
  return sel;
}

export interface StepInput {
  dt: number;
  introT: number;
  pour: Pour | null;
  t: number;
  run: Run | null;
  selection: Selection | null;
  still: boolean;
}

export function stepModel(model: SceneModel, { dt, introT, pour, t, run, selection, still }: StepInput): void {
  const frame = pour && t >= 0 ? sample(pour, t) : null;
  model.frame = frame;
  const k = still ? 1 : 1 - Math.exp(-dt * 8);
  const generating = run && !pour && !run.error && !run.refusal && run.phase !== 'done';
  const pilots = new Set(generating ? tablesMentioned(run.text, model.tables.map((x) => x.name)) : []);
  // Without a pour (an SQL error, say) the tables named by the query still light.
  const touched = new Set(!pour && run?.error ? run.clauses.flatMap((c) => c.tables) : []);
  const activeColumns = new Set(run?.clauses.find((c) => c.id === frame?.active)?.columns ?? []);
  const inPour = new Set(pour?.chain ?? []);
  const focusing = Boolean(frame && pour && t < pour.duration);

  for (const table of model.tables) {
    const burner = frame?.burner.get(table.name);
    const heat = Math.max(IDLE_HEAT, frame?.heat.get(table.name) ?? 0, pilots.has(table.name) ? 0.42 : 0, touched.has(table.name) ? 0.5 : 0,
      selection?.tables.has(table.name) ? 0.55 : 0);
    table.heat += (heat - table.heat) * k;
    table.burner += ((burner?.level ?? (pilots.has(table.name) ? 0.25 : 0)) * (frame && pour && t > pour.duration + 1.5 ? 0.3 : 1) - table.burner) * k;
    table.band = burner?.access === 'search' ? 1 : 0;
    // Tables the query does not touch are dim while it pours, then come back with their names.
    const visibility = selection ? (selection.tables.has(table.name) ? 1 : 0.14) : pour && !inPour.has(table.name) ? (t < pour.duration ? 0.14 : 0.62) : 1;
    table.visibility += (visibility - table.visibility) * k;
    table.appear = still ? 1 : ease((introT - table.delay) / 0.9);
    table.lit.clear();
    for (const columns of [activeColumns, selection?.columns]) {
      columns?.forEach((c) => {
        if (c.startsWith(`${table.name}.`)) table.lit.add(c.slice(table.name.length + 1));
      });
    }
  }
  for (const e of model.edges) {
    const flow = frame?.edges.get(e.id);
    e.front = flow?.front ?? 0;
    e.heat += ((flow?.heat ?? 0) - e.heat) * k;
    if (flow) {
      e.reverse = flow.reverse;
      e.unmeasured = !flow.measured;
    }
    e.show = still ? 1 : Math.min(1, Math.max(0, (introT - e.delay) / 0.8));
    const chosen = selection?.edges.has(e.id) ?? false;
    e.highlight += ((chosen ? 1 : 0) - e.highlight) * k;
    e.dim += ((selection && !chosen ? 1 : focusing && !flow ? 0.6 : 0) - e.dim) * k;
  }
}
