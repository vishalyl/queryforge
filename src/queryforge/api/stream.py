"""The server-sent event stream of /api/ask and /api/run."""

from __future__ import annotations

import json
import time
import uuid
from collections.abc import Generator, Iterator
from contextlib import closing
from dataclasses import asdict
from pathlib import Path
from typing import Any

from queryforge.api.catalog import Catalog
from queryforge.api.errors import ApiError
from queryforge.api.model_host import ModelHost
from queryforge.api.saved import Saved, SavedRuns
from queryforge.api.schemas import AskRequest, RunRequest
from queryforge.api.sql_service import SqlService
from queryforge.evaluate.generate import parse_output
from queryforge.sql.chart import choose, column_type
from queryforge.sql.execute import Result, SqlError, SqlTimeout
from queryforge.sql.guard import SqlRejected, check_select
from queryforge.sql.parse import clauses
from queryforge.sql.plan import explain

PING = ": still working\n\n"  # a comment: readers of the stream skip it


class Events:
    """Numbers and times every event of one request."""

    def __init__(self) -> None:
        self.seq = 0
        self.start = time.perf_counter()

    def now_ms(self) -> float:
        return round((time.perf_counter() - self.start) * 1000, 1)

    def __call__(self, kind: str, payload: dict[str, Any]) -> str:
        self.seq += 1
        body = payload | {"seq": self.seq, "t_ms": self.now_ms()}
        return f"event: {kind}\ndata: {json.dumps(body, ensure_ascii=False, allow_nan=False)}\n\n"


def result_payload(result: Result) -> dict[str, Any]:
    rows = [[_finite(v) for v in row] for row in result.rows]
    columns = [
        {"name": n, "type": column_type(n, [r[i] for r in rows])} for i, n in enumerate(result.columns)
    ]
    return {
        "columns": columns,
        "rows": rows,
        "row_count": len(rows),
        "truncated": result.truncated,
        "elapsed_ms": round(result.elapsed_ms, 2),
    }


def _finite(value: Any) -> Any:
    """JSON has no infinity."""
    if isinstance(value, float) and value - value != 0:
        return str(value)
    return value


class Pipeline:
    def __init__(self, catalog: Catalog, model: ModelHost, saved: SavedRuns, sql: SqlService) -> None:
        self.catalog, self.model, self.saved, self.sql = catalog, model, saved, sql

    def ask(self, request: AskRequest) -> Generator[str]:
        events = Events()
        yield from self._guard(events, self._ask(events, request))

    def run(self, request: RunRequest) -> Generator[str]:
        events = Events()
        path = self.catalog.get(request.database_id).path
        yield from self._guard(events, self._answer(events, path, request.database_id, request.sql, {}, 0))

    def _guard(self, events: Events, stream: Iterator[str]) -> Iterator[str]:
        try:
            yield from stream
        except ApiError as error:
            yield events("error", error.body() | {"stage": "request", "sql": None})
        except Exception as error:  # the stream must end with a readable event
            yield events(
                "error",
                {"code": "internal", "message": str(error)[:300], "hint": None, "stage": "internal", "sql": None},
            )

    def _ask(self, events: Events, request: AskRequest) -> Iterator[str]:
        item = self.catalog.get(request.database_id)
        saved: Saved | None = None
        if request.saved_example_id:
            stage = request.stage or self.model.config.stage
            saved = self.saved.find(request.saved_example_id, stage, only=request.stage is not None)
            if saved is None or saved.row["db_id"] != request.database_id:
                raise ApiError("not_found", "There is no saved run for that example.")
        yield events(
            "start",
            {
                "request_id": uuid.uuid4().hex[:12],
                "saved": saved is not None,
                "run_id": saved.run_id if saved else None,
                "model_stage": saved.stage if saved else self.model.config.stage,
            },
        )
        timings = {"load": 0.0, "generate": 0.0}
        pieces: list[str] = []
        if saved is not None:
            pieces.append(saved.row["output"])
            yield events("token", {"text": saved.row["output"]})
        else:
            began = events.now_ms()
            schema = self.catalog.schema(item.id)
            source = self.model.generate(schema, item.id, request.question, request.evidence or "")
            with closing(source):
                for kind, value in source:
                    if kind == "status":
                        if value == "generating":
                            timings["load"] = round(events.now_ms() - began, 1)
                            began = events.now_ms()
                        yield events("status", {"phase": value, "queue_position": 0})
                    elif kind == "ping":
                        yield PING
                    else:
                        pieces.append(value)
                        yield events("token", {"text": value})
            timings["generate"] = round(events.now_ms() - began, 1)
        answer = parse_output("".join(pieces))
        if answer.refused:
            what = answer.missing or "something this database does not have"
            yield events(
                "refusal",
                {"message": f"The model says it cannot answer this: {what}", "missing": answer.missing},
            )
            yield events("done", {"timings_ms": _timings(events, timings), "tokens": len(pieces)})
            return
        yield from self._answer(events, item.path, item.id, answer.sql, timings, len(pieces))

    def _answer(
        self, events: Events, path: Path, db_id: str, sql: str, timings: dict[str, float], tokens: int
    ) -> Iterator[str]:
        stage = "checking"
        try:
            check_select(sql)
            schema = self.catalog.schema(db_id)
            found = clauses(sql, schema)
            yield events("sql_final", {"sql": sql, "clauses": [asdict(c) for c in found]})
            yield events("status", {"phase": "executing", "queue_position": 0})
            stage = "executing"
            began = events.now_ms()
            result = self.sql.run(path, sql)
            steps = [asdict(s) for s in explain(path, sql)]
            timings["execute"] = round(events.now_ms() - began, 1)
            yield events("plan", {"steps": steps})
            payload = result_payload(result)
            yield events("result", payload)
            yield events("status", {"phase": "tracing", "queue_position": 0})
            began = events.now_ms()
            traced = self.sql.trace(path, sql, schema)
            timings["trace"] = round(events.now_ms() - began, 1)
            yield events("trace", traced)
            yield events("chart", asdict(choose(result.columns, result.rows)))
            yield events("done", {"timings_ms": _timings(events, timings), "tokens": tokens})
        except SqlRejected as error:
            yield _failure(events, "sql_rejected", error, stage, sql)
        except SqlTimeout as error:
            yield _failure(events, "timeout", error, stage, sql)
        except SqlError as error:
            yield _failure(events, "sql_error", error, stage, sql)


def _timings(events: Events, timings: dict[str, float]) -> dict[str, float]:
    keys = ("load", "generate", "execute", "trace")
    return {k: timings.get(k, 0.0) for k in keys} | {"total": events.now_ms()}


def _failure(events: Events, code: str, error: Exception, stage: str, sql: str) -> str:
    return events(
        "error", {"code": code, "message": str(error)[:300], "hint": None, "stage": stage, "sql": sql}
    )
