import { describe, expect, it } from 'vitest';
import type { Clause, PlanStep, Result, Schema, StreamEvent, Trace } from '../api/types';
import schemaJson from '../fixtures/schema_formula_1.json';
import winners from '../fixtures/stream_winners.json';
import having from '../fixtures/stream_having.json';
import leftJoin from '../fixtures/stream_left_join.json';
import unmeasured from '../fixtures/stream_unmeasured.json';
import zero from '../fixtures/stream_zero.json';
import { buildPour, sample, type CrackStep, type GateStep, type PourInput, type PressStep, type SieveStep, type SlideStep } from './pour';

const schema = schemaJson as unknown as Schema;

function inputOf(stream: unknown): PourInput {
  const events = (stream as { events: StreamEvent[] }).events;
  const get = <T,>(type: string) => events.find((e) => e.type === type)?.data as T | undefined;
  const final = get<{ sql: string; clauses: Clause[] }>('sql_final')!;
  const trace = get<Trace | { available: false }>('trace');
  return {
    schema, sql: final.sql, clauses: final.clauses, plan: get<{ steps: PlanStep[] }>('plan')?.steps ?? null,
    trace: trace && trace.available ? trace : null, result: get<Result>('result') ?? null,
  };
}
const kinds = (i: PourInput) => buildPour(i).steps.map((s) => s.kind);

describe('buildPour', () => {
  it('plays clauses in logical order, not in text order', () => {
    expect(kinds(inputOf(winners))).toEqual(['burn', 'gate', 'gate', 'sieve', 'moulds', 'press', 'slide', 'shear', 'cast']);
  });

  it('takes every number from the trace', () => {
    const input = inputOf(winners);
    const pour = buildPour(input);
    const sieve = pour.steps.find((s): s is SieveStep => s.kind === 'sieve')!;
    const stage = input.trace!.stages.find((s) => s.kind === 'where')!;
    expect([sieve.rowsIn, sieve.rowsOut]).toEqual([stage.rows_in, stage.rows_out]);
    const gate = pour.steps.find((s): s is GateStep => s.kind === 'gate')!;
    expect(gate.pairs).toBe(input.trace!.joins[0].pairs);
  });

  it('runs metal from the table already poured towards the joined one', () => {
    const [first] = buildPour(inputOf(winners)).steps.filter((s): s is GateStep => s.kind === 'gate');
    expect([first.from, first.to, first.reverse]).toEqual(['results', 'races', false]);
    const left = buildPour(inputOf(leftJoin)).steps.find((s): s is GateStep => s.kind === 'gate')!;
    expect([left.from, left.to, left.reverse, left.left]).toEqual(['circuits', 'races', true, true]);
  });

  it('stamps only values the result shows for that group, and sorts by result order', () => {
    const input = inputOf(winners);
    const pour = buildPour(input);
    const press = pour.steps.find((s): s is PressStep => s.kind === 'press')!;
    const shown = press.values.filter((v) => v != null);
    expect(shown.length).toBe(input.result!.rows.length);
    for (const v of shown) expect(input.result!.rows.map((r) => r[1])).toContain(v);
    const slide = pour.steps.find((s): s is SlideStep => s.kind === 'slide')!;
    const labels = input.trace!.groups!.labels;
    expect(labels[slide.order![0]]).toBe(input.result!.rows[0][0]);
  });

  it('cracks only moulds that are provably rejected', () => {
    const input = inputOf(having);
    const crack = buildPour(input).steps.find((s): s is CrackStep => s.kind === 'crack')!;
    const survivors = new Set(input.result!.rows.map((r) => r[0]));
    for (const i of crack.which ?? []) expect(survivors.has(input.trace!.groups!.labels[i])).toBe(false);
  });

  it('produces no counts without a trace', () => {
    const input = inputOf(winners);
    const pour = buildPour({ ...input, trace: null });
    expect(pour.steps.some((s) => s.kind === 'moulds' || s.kind === 'press')).toBe(false);
    const gates = pour.steps.filter((s): s is GateStep => s.kind === 'gate');
    expect(gates.every((g) => !g.measured && g.pairs.length === 0 && g.counter === 'not measured')).toBe(true);
    expect(pour.steps.find((s) => s.kind === 'sieve')!.counter).toBe('not measured');
  });

  it('says not measured when a stage has no count', () => {
    const input = inputOf(winners);
    const trace: Trace = { ...input.trace!, stages: input.trace!.stages.map((s) => (s.kind === 'where' ? { ...s, rows_out: null, exact: false } : s)) };
    const sieve = buildPour({ ...input, trace }).steps.find((s): s is SieveStep => s.kind === 'sieve')!;
    expect([sieve.keep, sieve.counter]).toEqual([null, 'not measured']);
  });

  it('keeps the whole pour between 4.5 and 8 seconds, and uses 400 ms steps with reduced motion', () => {
    for (const s of [winners, having, leftJoin, unmeasured, zero]) {
      const d = buildPour(inputOf(s)).duration;
      expect(d).toBeGreaterThanOrEqual(4.5);
      expect(d).toBeLessThanOrEqual(8);
    }
    const reduced = buildPour(inputOf(winners), true);
    expect(reduced.duration).toBeCloseTo(reduced.steps.length * 0.4);
  });
});

describe('sample', () => {
  it('is cold before the pour and ends with every clause done', () => {
    const input = inputOf(winners);
    const pour = buildPour(input);
    expect(sample(pour, -1).heat.size).toBe(0);
    const end = sample(pour, pour.duration + 1);
    expect(end.active).toBeNull();
    expect(end.done.size).toBe(input.clauses.length);
    expect([...end.heat.keys()].sort()).toEqual(['constructors', 'races', 'results']);
  });

  it('heats one band for an index search and the whole vessel for a scan', () => {
    const input = inputOf(winners);
    const frame = sample(buildPour(input), 10);
    const plan = input.plan!.find((p) => p.table === 'results')!;
    expect(frame.burner.get('results')!.access).toBe(plan.access);
  });
});
