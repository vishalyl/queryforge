// DEVELOPMENT AND TESTS ONLY. Loaded by main.tsx under `vite dev` with ?fixtures; removed from the build.
import { HttpError, type Transport } from '../api/client';
import type { StreamEvent } from '../api/types';
import databases from './databases.json';
import schema from './schema_formula_1.json';
import rows from './rows_formula_1.json';

const files = import.meta.glob<{ name: string; kind: string; question: string; events: StreamEvent[] }>('./stream_*.json', { eager: true, import: 'default' });
const ORDER = ['winners', 'count', 'per_year', 'refusal', 'sql_error'];
const rank = (n: string) => (ORDER.includes(n) ? ORDER.indexOf(n) : ORDER.length);
const streams = Object.values(files).sort((a, b) => rank(a.name) - rank(b.name));
const no = () => Promise.reject(new HttpError({ code: 'not_found', message: 'Not available in development fixtures.', hint: null }, 404));
const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('aborted', 'AbortError'));
    });
  });

export const fixtures: Transport = {
  health: async () => ({ status: 'ok', model: { name: 'development fixtures', stage: 'base', state: 'cold', device: null, precision: null }, version: 'fixtures' }),
  databases: async () => databases.databases as Awaited<ReturnType<Transport['databases']>>,
  schema: async () => schema,
  rows: async (_id, table) => (rows as unknown as Record<string, Awaited<ReturnType<Transport['rows']>>>)[table],
  examples: async () => streams.map((s) => ({ id: s.name, question: s.question, evidence: null, kind: s.kind as 'answer', has_saved_run: true })),
  reference: no,
  ask: async (body, onEvent, signal) => {
    const s = streams.find((x) => x.name === body.saved_example_id || x.question === body.question);
    if (!s) return no();
    for (const e of s.events) {
      await wait(e.type === 'token' ? 28 : 40, signal);
      onEvent(e);
    }
  },
  run: no,
  upload: no,
  remove: no,
  replayList: async () => [],
  replay: no,
  training: async () => ({ sft: [], grpo: [], run_ids: [] }),
  results: async () => ({ main_table: [], references: [], metric_check: null, lucky_cases: [], failures: [], generated_from: [] }),
};
