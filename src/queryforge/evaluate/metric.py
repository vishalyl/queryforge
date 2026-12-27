"""BIRD execution accuracy (EX), with the verdict of the official mini_dev evaluation_ex.py.

Official rule: correct when set(predicted_rows) == set(gold_rows); one 30 s limit covers both
queries; any error or timeout scores 0. Here gold runs first so predicted rows can be streamed and
dropped at the first row that is not in the gold set, which keeps memory low.
"""

from __future__ import annotations

import queue
import sqlite3
import time
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any

from queryforge.sql.authorizer import SqlRejected, authorizer
from queryforge.sql.runner import SqlTimeout, connect_readonly, deadline
from queryforge.sql.worker import Worker, WorkerCrashed, WorkerTimeout

_KILL_GRACE_S = 5.0
_CACHE_KIB = 16_000
Rows = set[tuple[Any, ...]]


@dataclass(frozen=True)
class Item:
    id: str
    db_path: Path
    gold_sql: str
    pred_sql: str
    difficulty: str | None = None


@dataclass(frozen=True)
class Verdict:
    id: str
    correct: bool
    status: str  # ok | wrong | pred_error | gold_error | timeout
    gold_s: float
    total_s: float
    difficulty: str | None = None
    error: str | None = None


def official_connection(path: Path) -> sqlite3.Connection:
    """Read-only, with the default text decoding of the official script and our authorizer."""
    conn = connect_readonly(path)
    conn.execute(f"PRAGMA cache_size=-{_CACHE_KIB}")
    conn.set_authorizer(authorizer)
    return conn


def rows_match(conn: sqlite3.Connection, pred_sql: str, gold: Rows) -> bool:
    """Same verdict as set(pred_rows) == set(gold), stopping at the first unknown row."""
    seen: Rows = set()
    for row in conn.execute(pred_sql):
        if row not in gold:
            return False
        seen.add(row)
    return len(seen) == len(gold)


def score_item(item: Item, timeout_s: float = 30.0) -> Verdict:
    """Score one prediction in this process."""
    start = time.monotonic()
    gold_s = 0.0
    stage = "gold_error"

    def verdict(status: str, error: str | None = None) -> Verdict:
        total = time.monotonic() - start
        return Verdict(item.id, status == "ok", status, gold_s, total, item.difficulty, error)

    try:
        conn = official_connection(item.db_path)
        try:
            with deadline(conn, timeout_s):
                gold = set(conn.execute(item.gold_sql).fetchall())
                gold_s = time.monotonic() - start
                stage = "pred_error"
                matched = rows_match(conn, item.pred_sql, gold)
        finally:
            conn.close()
    except SqlTimeout:
        return verdict("timeout")
    except (sqlite3.Error, sqlite3.Warning, SqlRejected, OverflowError, MemoryError, ValueError) as error:
        return verdict(stage, f"{type(error).__name__}: {error}"[:300])
    return verdict("ok" if matched else "wrong")


def _score_guarded(worker: Worker, item: Item, timeout_s: float) -> Verdict:
    """Score in a worker that is killed if the progress handler cannot stop the query."""
    try:
        result = worker.call(score_item, (item, timeout_s), timeout_s + _KILL_GRACE_S)
    except WorkerTimeout:
        return Verdict(item.id, False, "timeout", 0.0, timeout_s, item.difficulty, "worker killed")
    except WorkerCrashed as error:
        return Verdict(item.id, False, "pred_error", 0.0, 0.0, item.difficulty, str(error)[:300])
    assert isinstance(result, Verdict)
    return result


def score_all(items: Sequence[Item], timeout_s: float = 30.0, workers: int = 2) -> list[Verdict]:
    """Score in a few worker processes; results keep the order of `items`."""
    idle: queue.SimpleQueue[Worker] = queue.SimpleQueue()
    pool = [Worker() for _ in range(max(1, workers))]
    for worker in pool:
        idle.put(worker)

    def run(item: Item) -> Verdict:
        worker = idle.get()
        try:
            return _score_guarded(worker, item, timeout_s)
        finally:
            idle.put(worker)

    try:
        with ThreadPoolExecutor(len(pool)) as threads:
            return list(threads.map(run, items))
    finally:
        for worker in pool:
            worker.kill()


def rerun_slow(
    items: Sequence[Item], verdicts: Sequence[Verdict], timeout_s: float, slow_s: float
) -> tuple[list[Verdict], list[dict[str, Any]]]:
    """Rerun every question over `slow_s` alone, so parallel load cannot decide a verdict."""
    final = list(verdicts)
    slow: list[dict[str, Any]] = []
    with Worker() as worker:
        for index, first in enumerate(verdicts):
            if first.total_s <= slow_s and first.status != "timeout":
                continue
            final[index] = _score_guarded(worker, items[index], timeout_s)
            slow.append({"first": asdict(replace(first, error=None)), "alone": asdict(final[index])})
    return final, slow


def summarise(verdicts: Sequence[Verdict]) -> dict[str, Any]:
    """EX in percent, overall and by difficulty."""

    def group(rows: Sequence[Verdict]) -> dict[str, Any]:
        correct = sum(v.correct for v in rows)
        ex = 100.0 * correct / len(rows) if rows else None
        return {"n": len(rows), "correct": correct, "ex": ex}

    levels = sorted({v.difficulty for v in verdicts if v.difficulty})
    statuses = sorted({v.status for v in verdicts})
    return {
        "overall": group(verdicts),
        "by_difficulty": {level: group([v for v in verdicts if v.difficulty == level]) for level in levels},
        "statuses": {s: sum(v.status == s for v in verdicts) for s in statuses},
    }
