// The pure function behind "every effect is true": received events in, timed scene steps out.
// Nothing here invents a value. A missing field means the matching effect is not produced.
import type { Clause, ClauseKind, PlanStep, Result, Schema, Trace, TraceStage } from '../api/types';

export interface PourInput {
  schema: Schema;
  sql: string;
  clauses: Clause[];
  plan: PlanStep[] | null;
  trace: Trace | null;
  result: Result | null;
}

interface Base {
  key: string;
  clauseId: string | null;
  t0: number;
  t1: number;
  /** Tables this step heats. */
  tables: string[];
  /** Short name of the step, for the counter tag and the screen reader. */
  title: string;
  /** What was measured, or "not measured". Empty when there is nothing to count. */
  counter: string;
}
export interface BurnStep extends Base { kind: 'burn'; access: 'scan' | 'search' | null; index: string | null }
export interface GateStep extends Base {
  kind: 'gate';
  edgeId: string | null;
  from: string;
  to: string;
  /** True when the metal runs from the key's parent to its child. */
  reverse: boolean;
  pairs: (number | null)[][];
  total: number | null;
  measured: boolean;
  left: boolean;
  condition: string;
}
export interface SieveStep extends Base { kind: 'sieve'; rowsIn: number | null; rowsOut: number | null; keep: number | null }
export interface MouldStep extends Base { kind: 'moulds'; count: number; sizes: number[]; labels: string[] }
export interface PressStep extends Base { kind: 'press'; values: (number | null)[]; column: string }
export interface CrackStep extends Base { kind: 'crack'; removed: number | null; which: number[] | null }
export interface SlideStep extends Base { kind: 'slide'; order: number[] | null }
export interface ShearStep extends Base { kind: 'shear'; keep: number | null; of: number | null }
export interface CastStep extends Base { kind: 'cast'; columns: string[] }
export interface SideStep extends Base { kind: 'side' }
export type Step = BurnStep | GateStep | SieveStep | MouldStep | PressStep | CrackStep | SlideStep | ShearStep | CastStep | SideStep;

export interface Pour {
  steps: Step[];
  duration: number;
  reduced: boolean;
  /** Tables in the order the metal reaches them. */
  chain: string[];
  complete: boolean;
}

export const fmt = (n: number) => n.toLocaleString('en-US');
export const rowsText = (n: number | null | undefined) => (n == null ? 'not measured' : `${fmt(n)} ${n === 1 ? 'row' : 'rows'}`);

const ORDER: Record<ClauseKind, number> = { cte: 0, subquery: 0, from: 1, join: 2, where: 3, group: 4, having: 6, order: 7, limit: 8, set: 9, select: 10 };

const WEIGHT: Record<Step['kind'], number> = { burn: 1.4, gate: 1.8, sieve: 2.0, moulds: 1.5, press: 1.0, crack: 1.1, slide: 0.9, shear: 0.9, cast: 1.8, side: 0.9 };
type Draft = Step extends infer S ? (S extends Step ? Omit<S, 't0' | 't1'> : never) : never;

/**
 * The WHERE condition in words, only when it is a short list of simple comparisons; otherwise the general
 * phrase. Words never say more than the SQL does.
 */
export function plainFilter(text: string): string {
  const words: Record<string, string> = { '=': 'is', '!=': 'is not', '<>': 'is not', '>': 'is over', '<': 'is under', '>=': 'is at least', '<=': 'is at most' };
  const parts = text.replace(/^\s*where\s+/i, '').trim().split(/\s+and\s+/i).map((part) => {
    const m = /^(?:\w+\.)?(\w+)\s*(=|!=|<>|>=|<=|>|<)\s*('[^']*'|-?\d+(?:\.\d+)?)$/.exec(part.trim());
    return m ? `${m[1]} ${words[m[2]]} ${m[3]}` : null;
  });
  const said = parts.every((p) => p != null) ? `Keep rows where ${parts.join(' and ')}` : '';
  return said && said.length <= 70 ? said : 'Keep only matching rows';
}

export function plainGroup(sql: string, c: Clause): string {
  const verb = /\bcount\s*\(/i.test(sql) ? 'Count' : /\bsum\s*\(/i.test(sql) ? 'Add up' : /\bavg\s*\(/i.test(sql) ? 'Average' : 'One group';
  const [table, column] = c.columns[0]?.split('.') ?? [];
  if (!column) return verb === 'One group' ? 'Sort rows into groups' : `${verb} per group`;
  return `${verb} per ${/^(name|title)$/i.test(column) ? table.replace(/s$/i, '') : column}`;
}

/**
 * Where each mould's group appears in the result, matched on text cells only.
 * A number is its row, null means the group is not in the result, undefined means it cannot be told.
 */
function matchRows(labels: string[], result: Result | null): (number | null | undefined)[] {
  if (!result) return labels.map(() => undefined);
  const textCols = result.columns.map((c, i) => (c.type === 'text' || c.type === 'date' ? i : -1)).filter((i) => i >= 0);
  return labels.map((label) => {
    const repeated = labels.indexOf(label) !== labels.lastIndexOf(label);
    const hits: number[] = [];
    result.rows.forEach((row, r) => {
      if (textCols.some((i) => String(row[i]) === label)) hits.push(r);
    });
    if (!hits.length) return null;
    return hits.length === 1 && !repeated ? hits[0] : undefined;
  });
}

export function buildPour(input: PourInput, reduced = false): Pour {
  const { schema, sql, plan, trace, result } = input;
  const clauses = input.clauses
    .filter((c) => c.scope === 0 || c.kind === 'subquery' || c.kind === 'cte')
    .map((c, i) => [c, i] as const)
    .sort((a, b) => ORDER[a[0].kind] - ORDER[b[0].kind] || a[1] - b[1])
    .map(([c]) => c);
  const stageOf = (c: Clause): TraceStage | undefined => trace?.stages.find((s) => s.clause_id === c.id);
  const known = new Set(schema.tables.map((t) => t.name));
  const planOf = (table: string) => plan?.find((p) => p.table === table) ?? null;
  const chain: string[] = [];
  const drafts: Draft[] = [];
  const has = (kind: ClauseKind) => clauses.some((c) => c.kind === kind);

  let rowOf: (number | null | undefined)[] = [];

  for (const c of clauses) {
    const base = { key: c.id, clauseId: c.id };
    const stage = stageOf(c);
    const tables = c.tables.filter((t) => known.has(t));
    switch (c.kind) {
      case 'cte':
      case 'subquery':
      case 'set':
        drafts.push({ ...base, kind: 'side', tables, title: c.kind === 'set' ? 'set operation' : 'inner query', counter: '' });
        break;
      case 'from':
        for (const table of tables) {
          const step = planOf(table);
          const access = step && step.access !== 'other' ? step.access : null;
          const rows = tables.length === 1 && stage ? stage.rows_out : (schema.tables.find((t) => t.name === table)?.rows ?? null);
          chain.push(table);
          drafts.push({
            kind: 'burn', key: `${c.id}:${table}`, clauseId: c.id, tables: [table], access, index: access === 'search' ? step!.index : null,
            title: `Read ${table} (FROM)`, counter: rowsText(rows),
          });
        }
        break;
      case 'join': {
        const join = trace?.joins.find((j) => j.clause_id === c.id);
        const edgeId = join ? join.edge_id : (c.edge_ids[0] ?? null);
        const edge = schema.edges.find((e) => e.id === edgeId) ?? null;
        const ends = edge ? [edge.from_table, edge.to_table] : tables;
        const from = join?.from_table ?? ends.find((t) => chain.includes(t)) ?? chain[chain.length - 1];
        const to = join?.to_table ?? ends.find((t) => !chain.includes(t)) ?? tables[tables.length - 1];
        if (!from || !to) break;
        chain.push(to);
        const text = sql.slice(c.start, c.end);
        const total = stage?.rows_out ?? null;
        drafts.push({
          ...base, kind: 'gate', tables: [from, to], edgeId: edge ? edge.id : null, from, to,
          reverse: edge ? edge.from_table !== from : false,
          pairs: total == null ? [] : (join?.pairs ?? []),
          total, measured: total != null, left: /^\s*left/i.test(text),
          condition: /\bon\b([\s\S]*)$/i.exec(text)?.[1].trim() ?? '',
          title: `Match ${from} with ${to} (JOIN)`, counter: rowsText(total),
        });
        break;
      }
      case 'where': {
        const rowsIn = stage?.rows_in ?? null;
        const rowsOut = stage?.rows_out ?? null;
        const keep = rowsIn != null && rowsOut != null && rowsIn > 0 ? rowsOut / rowsIn : null;
        drafts.push({
          ...base, kind: 'sieve', tables, rowsIn, rowsOut, keep, title: `${plainFilter(sql.slice(c.start, c.end))} (WHERE)`,
          counter: rowsIn == null || rowsOut == null ? 'not measured' : `${fmt(rowsIn)} → ${rowsText(rowsOut)}`,
        });
        break;
      }
      case 'group': {
        const groups = trace?.groups ?? null;
        const count = stage?.rows_out ?? groups?.count ?? null;
        if (!groups) {
          drafts.push({ ...base, kind: 'side', tables, title: `${plainGroup(sql, c)} (GROUP BY)`, counter: count == null ? 'not measured' : `${fmt(count)} groups` });
          break;
        }
        const labels = groups.labels.slice(0, 24);
        rowOf = matchRows(labels, result);
        drafts.push({
          ...base, kind: 'moulds', tables, count: groups.count, sizes: groups.sizes.slice(0, 24), labels, title: `${plainGroup(sql, c)} (GROUP BY)`,
          counter: `${fmt(groups.count)} ${groups.count === 1 ? 'group' : 'groups'}${groups.count > labels.length ? `, ${labels.length} shown` : ''}`,
        });
        // The press stamps a number only where the result itself shows that group's value.
        const col = result?.columns.findIndex((x) => x.type === 'number') ?? -1;
        if (result && col >= 0 && rowOf.some((r) => r != null)) {
          const values = rowOf.map((r) => (r == null ? null : typeof result.rows[r][col] === 'number' ? (result.rows[r][col] as number) : null));
          drafts.push({ ...base, key: `${c.id}:press`, kind: 'press', tables: [], values, column: result.columns[col].name, title: 'Work out the numbers', counter: result.columns[col].name });
        }
        break;
      }
      case 'having': {
        const rowsIn = stage?.rows_in ?? null;
        const rowsOut = stage?.rows_out ?? null;
        const removed = rowsIn != null && rowsOut != null ? rowsIn - rowsOut : null;
        // Which moulds failed is known only when every surviving group is visible in the result.
        const visible = !has('limit') && result && !result.truncated && rowOf.some((r) => r != null);
        const which = visible ? rowOf.map((r, i) => (r === null ? i : -1)).filter((i) => i >= 0) : null;
        drafts.push({
          ...base, kind: 'crack', tables: [], removed, which, title: 'Keep only some groups (HAVING)',
          counter: rowsIn == null || rowsOut == null ? 'not measured' : `${fmt(rowsIn)} → ${fmt(rowsOut)} groups`,
        });
        break;
      }
      case 'order': {
        const order = rowOf.some((r) => r != null)
          ? rowOf.map((r, i) => [r ?? Number.MAX_SAFE_INTEGER, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, i]) => i)
          : null;
        drafts.push({ ...base, kind: 'slide', tables, order, title: 'Sort (ORDER BY)', counter: result ? 'sorted' : '' });
        break;
      }
      case 'limit': {
        const keep = stage?.rows_out ?? null;
        const of = stage?.rows_in ?? null;
        drafts.push({
          ...base, kind: 'shear', tables: [], keep, of, title: `${keep == null ? 'Keep only the first ones' : `Keep the first ${fmt(keep)}`} (LIMIT)`,
          counter: keep == null || of == null ? 'not measured' : `${fmt(keep)} of ${fmt(of)}`,
        });
        break;
      }
      case 'select':
        if (!result) break;
        drafts.push({
          ...base, kind: 'cast', tables: tables.length ? tables : chain.slice(-1), columns: c.columns, title: 'The answer (SELECT)',
          counter: `${result.truncated ? 'first ' : ''}${rowsText(result.row_count)}`,
        });
        break;
    }
  }

  return { ...schedule(drafts, reduced), reduced, chain, complete: trace?.complete ?? false };
}

/** Slow enough to follow: 4.5 to 8 seconds however many clauses there are; 400 ms steps with reduced motion. */
function schedule(drafts: Draft[], reduced: boolean): { steps: Step[]; duration: number } {
  if (!drafts.length) return { steps: [], duration: 0 };
  if (reduced) {
    const steps = drafts.map((d, i) => ({ ...d, t0: i * 0.4, t1: i * 0.4 + 0.001 }) as Step);
    return { steps, duration: drafts.length * 0.4 };
  }
  const overlap = 0.18;
  let at = 0;
  const raw = drafts.map((d) => {
    const t0 = at;
    at += WEIGHT[d.kind] * (1 - overlap);
    return [t0, t0 + WEIGHT[d.kind]] as const;
  });
  const end = Math.max(...raw.map((r) => r[1]));
  const duration = Math.min(8, Math.max(4.5, end));
  const k = duration / end;
  return { steps: drafts.map((d, i) => ({ ...d, t0: raw[i][0] * k, t1: raw[i][1] * k }) as Step), duration };
}

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
/** Heavy metal: slow start, no bounce. */
export const ease = (x: number) => {
  const t = clamp01(x);
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
};
export const progressOf = (pour: Pour, step: Step, t: number) => (pour.reduced ? (t >= step.t0 ? 1 : 0) : clamp01((t - step.t0) / (step.t1 - step.t0)));

export interface Frame {
  heat: Map<string, number>;
  burner: Map<string, { level: number; access: 'scan' | 'search' | null }>;
  edges: Map<string, { front: number; heat: number; reverse: boolean; measured: boolean }>;
  /** Clause being played right now. */
  active: string | null;
  /** Clauses already played. */
  done: Set<string>;
}

export function sample(pour: Pour, t: number): Frame {
  const frame: Frame = { heat: new Map(), burner: new Map(), edges: new Map(), active: null, done: new Set() };
  const bump = (table: string, v: number) => frame.heat.set(table, Math.max(frame.heat.get(table) ?? 0, v));
  for (const step of pour.steps) {
    if (t < step.t0) continue;
    const p = progressOf(pour, step, t);
    if (step.clauseId) {
      if (t < step.t1 && !pour.reduced) frame.active = step.clauseId;
      else frame.done.add(step.clauseId);
    }
    // A vessel is hottest while its step runs and stays warm afterwards.
    const cooling = clamp01((t - step.t1) / 2.5);
    const warmth = t < step.t1 ? Math.min(1, p * 2.2) : 1 - cooling * 0.45;
    if (step.kind === 'gate') {
      bump(step.from, warmth);
      bump(step.to, pour.reduced ? warmth : t < step.t1 ? clamp01(p * 1.8 - 0.8) : warmth);
      if (step.edgeId) frame.edges.set(step.edgeId, { front: ease(p), heat: warmth, reverse: step.reverse, measured: step.measured });
    } else if (step.kind === 'burn' || step.kind === 'cast') {
      for (const table of step.tables) bump(table, warmth);
    }
    if (step.kind === 'burn') frame.burner.set(step.tables[0], { level: ease(p * 1.6), access: step.access });
  }
  return frame;
}

/** Spoken and listed form of a step, for the screen reader. */
export const announce = (s: Step) => (s.counter ? `${s.title}: ${s.counter}` : s.title);

/** Table names that are complete in the SQL streamed so far: each gets a pilot flame. */
export function tablesMentioned(text: string, names: string[]): string[] {
  const lower = text.toLowerCase();
  return names.filter((name) => {
    const n = name.toLowerCase();
    for (let at = lower.indexOf(n); at >= 0; at = lower.indexOf(n, at + 1)) {
      const before = lower[at - 1];
      const after = lower[at + n.length];
      if ((before === undefined || !/[a-z0-9_.]/.test(before)) && after !== undefined && !/[a-z0-9_]/.test(after)) return true;
    }
    return false;
  });
}
