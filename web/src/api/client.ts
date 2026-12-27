import { readStream } from './stream';
import type {
  ApiError, AskBody, DatabaseInfo, Example, Health, Reference, ReplayDetail, ReplayItem, Results, RunBody, Schema, StreamEvent, TableRows, Training, UploadResponse,
} from './types';

export class HttpError extends Error {
  constructor(public readonly error: ApiError, public readonly status: number) {
    super(error.message);
  }
}
/** The server could not be reached at all. */
export class Offline extends Error {}

export interface Transport {
  health(): Promise<Health>;
  databases(): Promise<DatabaseInfo[]>;
  schema(id: string): Promise<Schema>;
  rows(id: string, table: string): Promise<TableRows>;
  examples(id: string): Promise<Example[]>;
  reference(id: string, exampleId: string): Promise<Reference>;
  ask(body: AskBody, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<void>;
  run(body: RunBody, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<void>;
  upload(files: File[]): Promise<UploadResponse>;
  remove(id: string): Promise<void>;
  replayList(): Promise<ReplayItem[]>;
  replay(id: string): Promise<ReplayDetail>;
  training(): Promise<Training>;
  results(): Promise<Results>;
}

async function send(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (e) {
    if (init?.signal?.aborted) throw e;
    throw new Offline('The local server is not responding.');
  }
  if (res.ok) return res;
  let error: ApiError | null;
  try {
    error = ((await res.json()) as { error?: ApiError }).error ?? null;
  } catch {
    error = null;
  }
  // A proxy in front of a stopped server answers 502/503/504 without our error body.
  if (!error && res.status >= 500) throw new Offline('The local server is not responding.');
  throw new HttpError(error ?? { code: 'internal', message: `The server answered ${res.status}.`, hint: null }, res.status);
}

const json = async <T>(path: string, init?: RequestInit): Promise<T> => (await send(path, init)).json() as Promise<T>;
const enc = encodeURIComponent;

async function streamPost(path: string, body: unknown, onEvent: (e: StreamEvent) => void, signal: AbortSignal) {
  const res = await send(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!res.body) throw new Offline('The server sent no stream.');
  await readStream(res.body, onEvent);
}

export const http: Transport = {
  health: () => json('/api/health'),
  databases: async () => (await json<{ databases: DatabaseInfo[] }>('/api/databases')).databases,
  schema: (id) => json(`/api/databases/${enc(id)}/schema`),
  rows: (id, table) => json(`/api/databases/${enc(id)}/tables/${enc(table)}/rows?limit=20`),
  examples: async (id) => (await json<{ examples: Example[] }>(`/api/databases/${enc(id)}/examples`)).examples,
  reference: (id, exampleId) => json(`/api/databases/${enc(id)}/examples/${enc(exampleId)}/reference`),
  ask: (body, onEvent, signal) => streamPost('/api/ask', body, onEvent, signal),
  run: (body, onEvent, signal) => streamPost('/api/run', body, onEvent, signal),
  upload: (files) => {
    const form = new FormData();
    for (const f of files) form.append('files', f);
    return json('/api/uploads', { method: 'POST', body: form });
  },
  remove: async (id) => {
    await send(`/api/databases/${enc(id)}`, { method: 'DELETE' });
  },
  replayList: async () => (await json<{ items: ReplayItem[] }>('/api/replay')).items,
  replay: (id) => json(`/api/replay/${enc(id)}`),
  training: () => json('/api/training'),
  results: () => json('/api/results'),
};

let transport: Transport = http;
export const api = (): Transport => transport;
export const setTransport = (t: Transport) => {
  transport = t;
};
