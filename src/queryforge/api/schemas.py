"""Request and response shapes of the HTTP API."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

Cell = str | int | float | None


class AskRequest(BaseModel):
    database_id: str = Field(min_length=1, max_length=100)
    question: str = Field(min_length=1, max_length=1000)
    evidence: str | None = Field(default=None, max_length=1000)
    saved_example_id: str | None = Field(default=None, max_length=100)
    # which saved run to replay, for "before and after training"; default: the served model's
    stage: Literal["base", "sft", "grpo"] | None = None


class RunRequest(BaseModel):
    database_id: str = Field(min_length=1, max_length=100)
    sql: str = Field(min_length=1, max_length=20_000)


class ModelInfo(BaseModel):
    name: str
    stage: Literal["base", "sft", "grpo"]
    state: Literal["cold", "loading", "ready", "failed", "stuck"]  # stuck: no sign of life while answering
    busy: bool = False  # answering a question now
    device: Literal["cuda", "cpu"] | None
    precision: str | None


class Health(BaseModel):
    status: str
    model: ModelInfo
    version: str


class DatabaseInfo(BaseModel):
    id: str
    title: str
    source: Literal["bird-dev", "bird-val", "upload"]
    tables: int
    rows: int
    bytes: int
    expires_at: str | None = None


class Databases(BaseModel):
    databases: list[DatabaseInfo]


class ColumnInfo(BaseModel):
    name: str
    type: str
    pk: bool
    fk: bool
    examples: list[str]


class TableInfo(BaseModel):
    name: str
    rows: int
    columns: list[ColumnInfo]


class Edge(BaseModel):
    id: str
    from_table: str
    from_columns: list[str]
    to_table: str
    to_columns: list[str]
    inferred: bool


class SchemaInfo(BaseModel):
    id: str
    title: str
    tables: list[TableInfo]
    edges: list[Edge]


class UploadInfo(SchemaInfo):
    expires_at: str
    warnings: list[str]


class TableRows(BaseModel):
    columns: list[str]
    rows: list[list[Cell]]


class ExampleInfo(BaseModel):
    id: str
    question: str
    evidence: str
    kind: Literal["answer", "refusal", "model_wrong"]
    has_saved_run: bool
    saved_stages: list[str] = []  # demo questions: the stages that can be replayed side by side


class Reference(BaseModel):
    """The benchmark's own answer to one of its questions."""

    sql: str
    result: dict[str, Any]


class Examples(BaseModel):
    examples: list[ExampleInfo]


class ResultColumn(BaseModel):
    name: str
    type: Literal["number", "text", "date", "null"]


class ResultInfo(BaseModel):
    columns: list[ResultColumn]
    rows: list[list[Cell]]
    row_count: int
    truncated: bool
    elapsed_ms: float


class ClauseInfo(BaseModel):
    id: str
    kind: str
    start: int
    end: int
    scope: int
    tables: list[str]
    columns: list[str]
    edge_ids: list[str]


class ReplayItem(BaseModel):
    id: str
    database_id: str
    question: str
    difficulty: str | None


class Replay(BaseModel):
    items: list[ReplayItem]


class Training(BaseModel):
    sft: list[dict[str, Any]]
    grpo: list[dict[str, Any]]
    run_ids: list[str]


class Results(BaseModel):
    main_table: list[dict[str, Any]]
    references: list[dict[str, Any]]
    metric_check: dict[str, Any]
    lucky_cases: list[dict[str, Any]]
    failures: list[dict[str, Any]]
    differences: list[dict[str, Any]] = []
    generated_from: list[str]
