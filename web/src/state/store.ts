import { create } from 'zustand';
import { api, HttpError, Offline } from '../api/client';
import type {
  ApiError, ChartSpec, Clause, DatabaseInfo, Example, Health, PlanStep, Reference, Result, Schema, StreamEvent, Timings, Trace,
} from '../api/types';
import { layoutSchema, type Layout } from '../scene/layout';
import { clock } from '../scene/live';
import { buildPour, type Pour } from './pour';
import { buildShowcase, NO_SHOWCASE, type Pick, type Showcase } from './showcase';
import { moveTable as movedLayout } from '../scene/layout';

export type Phase = 'idle' | 'sent' | 'loading_model' | 'queued' | 'generating' | 'checking' | 'executing' | 'tracing' | 'done';

export interface Run {
  key: number;
  question: string;
  exampleId: string | null;
  /** The hint sent to the AI with the question; the visitor has to know about it. */
  evidence: string | null;
  phase: Phase;
  startedAt: number;
  queuePosition: number | null;
  saved: boolean;
  runId: string | null;
  modelStage: string | null;
  text: string;
  sql: string | null;
  clauses: Clause[];
  plan: PlanStep[] | null;
  result: Result | null;
  trace: Trace | null;
  traceMissing: string | null;
  chart: ChartSpec | null;
  refusal: { message: string; missing: string | null } | null;
  error: (ApiError & { stage: string | null }) | null;
  timings: Timings | null;
}

export type Target = { kind: 'clause'; id: string } | { kind: 'table'; id: string } | { kind: 'edge'; id: string } | null;
export interface DropletInfo { from: string; to: string; a: number | null; b: number | null; x: number; y: number }
export type View = 'foundry' | 'replay' | 'how';
export type QualitySetting = 'auto' | 'high' | 'low';

export const DEFAULT_DATABASE = 'formula_1';

const emptyRun = (key: number, question: string, exampleId: string | null, evidence: string | null): Run => ({
  key, question, exampleId, evidence, phase: 'sent', startedAt: Date.now(), queuePosition: null, saved: false, runId: null, modelStage: null, text: '', sql: null,
  clauses: [], plan: null, result: null, trace: null, traceMissing: null, chart: null, refusal: null, error: null, timings: null,
});

const media = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;
export const isPhone = () => media('(max-width: 768px)');

interface State {
  view: View;
  online: boolean;
  health: Health | null;
  databases: DatabaseInfo[];
  dbId: string | null;
  schema: Schema | null;
  layout: Layout | null;
  examples: Example[];
  run: Run | null;
  pour: Pour | null;
  stepIndex: number;
  hover: Target;
  pin: Target;
  droplet: DropletInfo | null;
  inspect: string | null;
  upload: { busy: boolean; error: string | null; expiresAt: number | null; warnings: string[] };
  reducedMotion: boolean;
  quality: QualitySetting;
  low: boolean;
  tour: number | null;
  sound: boolean;
  showcase: Showcase;
  /** The right answer to the question of run `key`, fetched when the AI is known to get it wrong. */
  reference: { key: number; data: Reference | null } | null;
  /** The list of example questions lies over the hall. */
  listOpen: boolean;
  /** Set by the first click or key: from then on nothing plays by itself. */
  touched: boolean;
  play(pick: Pick): Promise<void>;
  moveTable(name: string, x: number, z: number): void;
  init(): Promise<void>;
  selectDatabase(id: string): Promise<void>;
  ask(question: string, exampleId?: string | null): Promise<void>;
  runSql(sql: string): Promise<void>;
  stop(): void;
  replayPour(): void;
  sendFiles(files: File[]): Promise<void>;
  deleteUpload(): Promise<void>;
  set(patch: Partial<State>): void;
  setQuality(q: QualitySetting): void;
  setReducedMotion(on: boolean): void;
}

let controller: AbortController | null = null;
let runKey = 0;

const toUploadTime = (v: string | number) => (typeof v === 'number' ? v * (v < 1e12 ? 1000 : 1) : Date.parse(v));

export const useStore = create<State>((set, get) => {
  const fail = (e: unknown) => {
    if (e instanceof Offline) set({ online: false });
    else console.warn(e);
  };

  const startPour = (run: Run) => {
    const { schema, reducedMotion } = get();
    if (!schema || !run.sql) return;
    const pour = buildPour({ schema, sql: run.sql, clauses: run.clauses, plan: run.plan, trace: run.trace, result: run.result }, reducedMotion);
    set({ pour, stepIndex: -1 });
    clock.start(pour.duration);
  };

  const onEvent = (key: number) => (e: StreamEvent) => {
    const run = get().run;
    if (!run || run.key !== key) return;
    const next: Run = { ...run };
    switch (e.type) {
      case 'start':
        next.saved = e.data.saved;
        next.runId = e.data.run_id;
        next.modelStage = e.data.model_stage;
        break;
      case 'status':
        next.phase = e.data.phase;
        next.queuePosition = e.data.queue_position;
        break;
      case 'token':
        next.phase = 'generating';
        next.text += e.data.text;
        break;
      case 'refusal':
        next.refusal = { message: e.data.message, missing: e.data.missing };
        break;
      case 'sql_final':
        next.sql = e.data.sql;
        next.clauses = e.data.clauses;
        next.phase = 'executing';
        break;
      case 'plan':
        next.plan = e.data.steps;
        break;
      case 'result':
        next.result = e.data;
        break;
      case 'trace':
        if (e.data.available) next.trace = e.data;
        else next.traceMissing = e.data.reason;
        break;
      case 'chart':
        next.chart = e.data;
        break;
      case 'done':
        next.timings = e.data.timings_ms;
        next.phase = 'done';
        break;
      case 'error': {
        // The server sends the error fields flat beside stage and sql; a nested object is accepted too.
        const d = e.data as typeof e.data & { error?: ApiError };
        const { code, message, hint } = d.error ?? d;
        next.error = { code, message, hint, stage: d.stage };
        next.sql = next.sql ?? d.sql;
        next.phase = 'done';
        break;
      }
    }
    set({ run: next });
    // The answer never waits for the animation; the pour starts once its counts are in.
    if (e.type === 'trace') startPour(next);
  };

  const stream = async (question: string, exampleId: string | null, evidence: string | null, send: (on: (e: StreamEvent) => void, signal: AbortSignal) => Promise<void>) => {
    controller?.abort();
    const own = (controller = new AbortController());
    const key = ++runKey;
    clock.reset();
    set({ run: emptyRun(key, question, exampleId, evidence), reference: null, listOpen: false, pour: null, pin: null, hover: null, droplet: null, inspect: null });
    const finish = (error: ApiError) => {
      const run = get().run;
      if (run?.key === key) set({ run: { ...run, phase: 'done', error: { ...error, stage: null } } });
    };
    try {
      await send(onEvent(key), own.signal);
      const run = get().run;
      if (run?.key !== key) return;
      if (run.phase !== 'done') finish({ code: 'internal', message: 'The answer stream ended early.', hint: 'Ask again.' });
      set({ online: true });
      const known = get().examples.find((x) => x.id === exampleId);
      const database = get().dbId;
      if (known?.kind === 'model_wrong' && database) {
        const data = await api().reference(database, known.id).catch(() => null);
        if (get().run?.key === key) set({ reference: { key, data } });
      }
      if (run.modelStage && !run.saved) void api().health().then((health) => set({ health }), () => {}); // is the model still well?
    } catch (e) {
      if (own.signal.aborted) return;
      if (e instanceof Offline) {
        set({ online: false, run: null });
      } else if (e instanceof HttpError) finish(e.error);
      else finish({ code: 'internal', message: 'The answer stream broke.', hint: String(e) });
    }
  };

  return {
    view: 'foundry',
    online: true,
    health: null,
    databases: [],
    dbId: null,
    schema: null,
    layout: null,
    examples: [],
    run: null,
    pour: null,
    stepIndex: -1,
    hover: null,
    pin: null,
    droplet: null,
    inspect: null,
    upload: { busy: false, error: null, expiresAt: null, warnings: [] },
    reducedMotion: media('(prefers-reduced-motion: reduce)'),
    quality: 'auto',
    low: isPhone(),
    tour: null,
    sound: false,
    showcase: NO_SHOWCASE,
    reference: null,
    listOpen: false,
    touched: false,

    async play(pick) {
      if (get().dbId !== pick.databaseId) await get().selectDatabase(pick.databaseId);
      if (!pick.events.length) return get().ask(pick.example.question, pick.example.id);
      // A recorded saved run: the same events, paced so that the SQL can be read as it arrives.
      await stream(pick.example.question, pick.example.id, pick.example.evidence || null, async (on, signal) => {
        for (const e of pick.events) {
          await new Promise((resolve) => setTimeout(resolve, e.type === 'token' ? 22 : e.type === 'start' ? 0 : e.type === 'sql_final' ? 250 : 30));
          if (signal.aborted) return;
          on(e);
        }
      });
    },

    moveTable(name, x, z) {
      const { schema, layout } = get();
      if (schema && layout) set({ layout: movedLayout(schema, layout, name, { x, z }) });
    },

    set: (patch) => set(patch),
    setQuality: (quality) => set({ quality, low: quality === 'low' || (quality === 'auto' && isPhone()) }),
    setReducedMotion: (reducedMotion) => {
      clock.skip();
      set({ reducedMotion });
    },

    async init() {
      try {
        const [health, databases] = await Promise.all([api().health(), api().databases()]);
        set({ online: true, health, databases });
        if (get().dbId) return;
        await get().selectDatabase((databases.find((d) => d.id === DEFAULT_DATABASE) ?? databases[0])?.id);
        const shown = get().examples;
        void buildShowcase(databases, DEFAULT_DATABASE, shown, (pick) => {
          // The demo, unless the visitor has already taken over.
          const s = get();
          if (!s.touched && !s.run && s.view === 'foundry') void s.play(pick);
        }, (early) => set({ showcase: early })).then((showcase) => set({ showcase }), fail);
      } catch (e) {
        if (e instanceof Offline) set({ online: false });
        else {
          console.warn(e);
          set({ online: false });
        }
      }
    },

    async selectDatabase(id) {
      if (!id) return;
      controller?.abort();
      clock.reset();
      try {
        const schema = await api().schema(id);
        const layout = layoutSchema(schema);
        set({ dbId: id, schema, layout, run: null, pour: null, pin: null, hover: null, droplet: null, inspect: null, examples: [], reference: null, listOpen: false });
        const examples = await api().examples(id).catch(() => []);
        if (get().dbId === id) set({ examples });
      } catch (e) {
        fail(e);
      }
    },

    async ask(question, exampleId = null) {
      const database_id = get().dbId;
      if (!database_id || !question.trim()) return;
      // The same words are the same question: it keeps its hint and what is known about its answer.
      const example = get().examples.find((x) => (exampleId ? x.id === exampleId : x.question === question.trim()));
      await stream(question.trim(), example?.id ?? exampleId, example?.evidence || null, (on, signal) =>
        api().ask(
          {
            database_id, question: question.trim(),
            ...(example?.evidence ? { evidence: example.evidence } : {}),
            // Only a stored run may be replayed; otherwise the model answers.
            ...(example?.has_saved_run ? { saved_example_id: example.id } : {}),
          },
          on, signal,
        ),
      );
    },

    async runSql(sql) {
      const database_id = get().dbId;
      if (!database_id || !sql.trim()) return;
      await stream(get().run?.question ?? '', null, null, (on, signal) => api().run({ database_id, sql }, on, signal));
    },

    stop() {
      controller?.abort();
      clock.reset();
      set({ run: null, pour: null });
    },

    replayPour() {
      const run = get().run;
      if (run?.sql && !run.error) startPour(run);
    },

    async sendFiles(files) {
      set({ upload: { busy: true, error: null, expiresAt: null, warnings: [] }, view: 'foundry' });
      try {
        const body = await api().upload(files);
        const databases = await api().databases();
        set({ databases });
        await get().selectDatabase(body.id);
        set({ upload: { busy: false, error: null, expiresAt: toUploadTime(body.expires_at), warnings: body.warnings } });
      } catch (e) {
        if (e instanceof Offline) set({ online: false });
        const message = e instanceof HttpError ? [e.error.message, e.error.hint].filter(Boolean).join(' ') : 'The file could not be sent.';
        set({ upload: { busy: false, error: message, expiresAt: null, warnings: [] } });
      }
    },

    async deleteUpload() {
      const id = get().dbId;
      if (!id) return;
      try {
        await api().remove(id);
        const databases = await api().databases();
        set({ databases, upload: { busy: false, error: null, expiresAt: null, warnings: [] } });
        await get().selectDatabase((databases.find((d) => d.id === DEFAULT_DATABASE) ?? databases[0])?.id);
      } catch (e) {
        fail(e);
      }
    },
  };
});
