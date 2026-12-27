// The API contract. Field names are the server's, in snake_case.
export type Cell = string | number | null;

export interface Health {
  status: string;
  model: { name: string; stage: 'base' | 'sft' | 'grpo'; state: 'cold' | 'loading' | 'ready' | 'failed' | 'stuck'; busy?: boolean; device: 'cuda' | 'cpu' | null; precision: string | null };
  version: string;
}

export interface DatabaseInfo {
  id: string;
  title: string;
  source: 'bird-dev' | 'bird-val' | 'upload';
  tables: number;
  rows: number;
  bytes: number;
  expires_at: string | number | null;
}

export interface Column { name: string; type: string; pk: boolean; fk: boolean; examples: string[] }
export interface Table { name: string; rows: number; columns: Column[] }
export interface Edge { id: string; from_table: string; from_columns: string[]; to_table: string; to_columns: string[]; inferred: boolean }
export interface Schema { id: string; title: string; tables: Table[]; edges: Edge[] }
export interface UploadResponse extends Schema { expires_at: string | number; warnings: string[] }
export interface TableRows { columns: string[]; rows: Cell[][] }
export interface Example { id: string; question: string; evidence: string | null; kind: 'answer' | 'refusal' | 'model_wrong'; has_saved_run: boolean }

/** The benchmark's own answer to one of its questions. */
export interface Reference { sql: string; result: Result }

export type ClauseKind = 'from' | 'join' | 'where' | 'group' | 'having' | 'select' | 'order' | 'limit' | 'set' | 'cte' | 'subquery';
export interface Clause { id: string; kind: ClauseKind; start: number; end: number; scope: number; tables: string[]; columns: string[]; edge_ids: string[] }

export interface PlanStep { id: number; parent: number; detail: string; table: string | null; access: 'scan' | 'search' | 'other'; index: string | null }

export interface ResultColumn { name: string; type: 'number' | 'text' | 'date' | 'null' }
export interface Result { columns: ResultColumn[]; rows: Cell[][]; row_count: number; truncated: boolean; elapsed_ms: number }

export interface TraceStage { clause_id: string; kind: ClauseKind; rows_in: number | null; rows_out: number | null; exact: boolean }
export interface TraceJoin { clause_id: string; edge_id: string | null; from_table: string; to_table: string; pairs: (number | null)[][] }
export interface TraceGroups { count: number; sizes: number[]; labels: string[] }
export interface Trace {
  available: true;
  scope: number;
  complete: boolean;
  stages: TraceStage[];
  joins: TraceJoin[];
  groups: TraceGroups | null;
  samples: Record<string, { rowid: number; cells: Cell[] }[]>;
}
export interface NoTrace { available: false; reason: string }

export interface ChartSpec { type: 'number' | 'bar' | 'line' | 'scatter' | 'table'; x: string | null; y: string[]; sort: 'as_returned'; reason: string }

export interface ApiError { code: string; message: string; hint: string | null }
export interface Timings { load: number | null; generate: number | null; execute: number | null; trace: number | null; total: number | null }

interface Base { seq: number; t_ms: number }
export type StreamEvent =
  | { type: 'start'; data: Base & { request_id: string; saved: boolean; run_id: string | null; model_stage: string | null } }
  | { type: 'status'; data: Base & { phase: 'loading_model' | 'queued' | 'generating' | 'checking' | 'executing' | 'tracing'; queue_position: number | null } }
  | { type: 'token'; data: Base & { text: string } }
  | { type: 'refusal'; data: Base & { message: string; missing: string | null } }
  | { type: 'sql_final'; data: Base & { sql: string; clauses: Clause[] } }
  | { type: 'plan'; data: Base & { steps: PlanStep[] } }
  | { type: 'result'; data: Base & Result }
  | { type: 'trace'; data: Base & (Trace | NoTrace) }
  | { type: 'chart'; data: Base & ChartSpec }
  | { type: 'done'; data: Base & { timings_ms: Timings; tokens: number | null } }
  | { type: 'error'; data: Base & ApiError & { stage: string | null; sql: string | null } };

export interface AskBody { database_id: string; question: string; evidence?: string; saved_example_id?: string }
export interface RunBody { database_id: string; sql: string }

export type Verdict = 'correct' | 'lucky' | 'wrong' | 'error' | 'refused';
export interface ReplayItem { id: string; database_id: string; question: string; difficulty: string | null }
export interface ReplayStage {
  stage: string;
  step: number | null;
  run_id: string;
  output: string;
  refused: boolean;
  clauses: Clause[];
  result: Result | null;
  error: string | ApiError | null;
  verdict: Verdict;
  /** Not in the contract yet; the "altered data" switch appears only if the server sends it. */
  altered_result?: Result | null;
}
export interface ReplayDetail { id: string; database_id: string; question: string; evidence: string | null; gold_sql: string; gold_result: Result; stages: ReplayStage[] }
export interface Training {
  sft: { step: number; loss: number; lr: number }[];
  grpo: { step: number; reward: number; components: Record<string, number>; length: number }[];
  run_ids: string[];
}
export interface Results {
  main_table: Record<string, unknown>[];
  references: Record<string, unknown>[];
  metric_check: Record<string, unknown> | null;
  lucky_cases: Record<string, unknown>[];
  failures: (Record<string, unknown> | string)[];
  generated_from: string[];
  /** Written by the backend's make_tables.py; shown when the API passes it on. */
  differences?: Record<string, unknown>[];
}
