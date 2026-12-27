import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError, Offline, setTransport } from '../api/client';
import { fixtures } from '../fixtures/transport';
import { tablesMentioned } from './pour';
import { useStore } from './store';

const ask = async (name: string) => {
  vi.useFakeTimers();
  const example = useStore.getState().examples.find((x) => x.id === name)!;
  const done = useStore.getState().ask(example.question, example.id);
  await vi.runAllTimersAsync();
  await done;
  vi.useRealTimers();
  return useStore.getState();
};

beforeEach(async () => {
  setTransport(fixtures);
  useStore.setState({ dbId: null, run: null, pour: null, online: true });
  await useStore.getState().init();
});

describe('store', () => {
  it('opens formula_1 and marks a saved run', async () => {
    expect(useStore.getState().dbId).toBe('formula_1');
    const s = await ask('winners');
    expect(s.run?.saved).toBe(true);
    expect(s.run?.result?.row_count).toBe(5);
    expect(s.pour?.steps.length).toBeGreaterThan(5);
  });

  it('keeps the gates shut on a refusal', async () => {
    const s = await ask('refusal');
    expect(s.run?.refusal?.missing).toBe('driver salaries');
    expect(s.pour).toBeNull();
  });

  it('keeps the SQL visible on an error', async () => {
    const s = await ask('sql_error');
    expect(s.run?.error?.code).toBe('sql_error');
    expect(s.run?.sql).toContain('GROUP BY team');
    expect(s.pour).toBeNull();
  });

  it('reports a timeout in the server words', async () => {
    expect((await ask('timeout')).run?.error?.message).toBe('The query was stopped after 5 seconds.');
  });

  it('notices a lost server and a refused upload', async () => {
    setTransport({ ...fixtures, ask: () => Promise.reject(new Offline('down')), upload: () => Promise.reject(new HttpError({ code: 'unsupported_file', message: 'Not an SQLite file.', hint: null }, 415)) });
    await useStore.getState().ask('anything');
    expect(useStore.getState().online).toBe(false);
    await useStore.getState().sendFiles([]);
    expect(useStore.getState().upload.error).toBe('Not an SQLite file.');
  });

  it('keeps the hint that was sent with an example, and none for a typed question', async () => {
    const sent: (string | undefined)[] = [];
    setTransport({ ...fixtures, ask: async (body) => { sent.push(body.evidence); } });
    useStore.setState({ examples: [{ id: 'x', question: 'Who was second?', evidence: 'second refers to position = 2', kind: 'answer', has_saved_run: true }] });
    await useStore.getState().ask('Who was second?', 'x');
    expect(useStore.getState().run?.evidence).toBe('second refers to position = 2');
    await useStore.getState().ask('Who was third?');
    expect(useStore.getState().run?.evidence).toBeNull();
    // The same words typed again are the same question, with its hint.
    await useStore.getState().ask(' Who was second? ');
    expect(useStore.getState().run).toMatchObject({ exampleId: 'x', evidence: 'second refers to position = 2' });
    const example = useStore.getState().examples[0];
    await useStore.getState().play({ databaseId: 'formula_1', example, events: [{ type: 'done', data: { seq: 1, t_ms: 1, timings_ms: { load: 0, generate: 0, execute: 0, trace: 0, total: 1 }, tokens: 1 } }] });
    expect(useStore.getState().run?.evidence).toBe('second refers to position = 2');
    expect(sent).toEqual(['second refers to position = 2', undefined, 'second refers to position = 2']);
  });

  it('fetches the right answer only for a question the AI is known to get wrong', async () => {
    const data = { sql: 'SELECT 1', result: { columns: [], rows: [[1]], row_count: 1, truncated: false, elapsed_ms: 1 } };
    const asked: string[] = [];
    setTransport({ ...fixtures, reference: async (_db, id) => { asked.push(id); return data; } });
    const examples = useStore.getState().examples;
    useStore.setState({ examples: examples.map((x) => (x.id === 'sql_error' ? { ...x, kind: 'model_wrong' } : x)) });
    const s = await ask('sql_error');
    expect(s.reference).toEqual({ key: s.run!.key, data });
    expect((await ask('winners')).reference).toBeNull();
    expect(asked).toEqual(['sql_error']);
  });

  it('cancels the request on stop', async () => {
    let signal: AbortSignal | null = null;
    setTransport({ ...fixtures, ask: (_b, _e, s) => { signal = s; return new Promise(() => {}); } });
    void useStore.getState().ask('a question');
    useStore.getState().stop();
    expect(signal!.aborted).toBe(true);
    expect(useStore.getState().run).toBeNull();
  });
});

describe('pilot flames', () => {
  it('light only for a table name that is complete in the streamed text', () => {
    const names = ['races', 'results', 'drivers'];
    expect(tablesMentioned('SELECT * FROM race', names)).toEqual([]);
    expect(tablesMentioned('SELECT * FROM races', names)).toEqual([]);
    expect(tablesMentioned('SELECT * FROM races JOIN', names)).toEqual(['races']);
    expect(tablesMentioned('SELECT r.raceId FROM results AS r', names)).toEqual(['results']);
  });
});
