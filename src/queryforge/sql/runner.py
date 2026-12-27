"""Read-only execution with all limits. This is all a serving worker imports: no sqlglot here."""

from __future__ import annotations

import sqlite3
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from queryforge.sql.authorizer import SqlRejected, authorizer

Cell = str | int | float | None

_PROGRESS_OPS = 1000
_HEAP_LIMIT_BYTES = 256 * 1024 * 1024


@dataclass(frozen=True)
class Limits:
    timeout_s: float = 5.0
    max_rows: int = 500
    max_columns: int = 50
    max_cell_chars: int = 2000
    max_value_bytes: int = 1_000_000  # hard cap inside SQLite, before anything reaches Python


DEFAULT_LIMITS = Limits()


@dataclass(frozen=True)
class Result:
    columns: list[str]
    rows: list[list[Cell]]
    truncated: bool
    elapsed_ms: float


class SqlError(Exception):
    """The query was accepted but failed to run."""


class SqlTimeout(SqlError):
    """The query was interrupted at the time limit."""


def connect_readonly(path: Path) -> sqlite3.Connection:
    """Open a database that cannot be written, with extension loading off."""
    if not path.is_file():
        raise FileNotFoundError(path)
    conn = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
    conn.enable_load_extension(False)
    conn.execute("PRAGMA query_only=ON")
    conn.execute("PRAGMA trusted_schema=OFF")
    return conn


@contextmanager
def deadline(conn: sqlite3.Connection, seconds: float) -> Iterator[None]:
    """Interrupt statements on this connection once `seconds` have passed."""
    end = time.monotonic() + seconds
    conn.set_progress_handler(lambda: int(time.monotonic() > end), _PROGRESS_OPS)
    try:
        yield
    except sqlite3.OperationalError as error:
        if time.monotonic() > end:
            raise SqlTimeout(f"stopped after {seconds:g} s") from error
        raise
    finally:
        conn.set_progress_handler(None, 0)


def run_checked(path: Path, sql: str, limits: Limits = DEFAULT_LIMITS) -> Result:
    """Every protection except the parser check: read-only, authorizer, time and size limits."""
    conn = connect_readonly(path)
    try:
        conn.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, limits.max_value_bytes)
        conn.setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, 0)
        conn.set_authorizer(authorizer)
        conn.text_factory = lambda raw: raw.decode("utf-8", "replace")
        with deadline(conn, limits.timeout_s):
            return _fetch(conn, sql, limits)
    except sqlite3.DatabaseError as error:
        if "not authorized" in str(error) or "prohibited" in str(error):
            raise SqlRejected(str(error)) from error
        raise SqlError(str(error)) from error
    except (sqlite3.Warning, OverflowError, MemoryError, UnicodeError) as error:
        raise SqlError(str(error) or type(error).__name__) from error
    finally:
        conn.close()


def _fetch(conn: sqlite3.Connection, sql: str, limits: Limits) -> Result:
    start = time.perf_counter()
    cursor = conn.execute(sql)
    names = [column[0] for column in cursor.description or ()]
    if len(names) > limits.max_columns:
        raise SqlError(f"result has {len(names)} columns, the limit is {limits.max_columns}")
    rows: list[list[Cell]] = []
    truncated = False
    for raw in cursor:
        if len(rows) == limits.max_rows:
            truncated = True
            break
        row = [_cell(value, limits.max_cell_chars) for value in raw]
        truncated |= any(cut for _, cut in row)
        rows.append([value for value, _ in row])
    return Result(names, rows, truncated, (time.perf_counter() - start) * 1000)


def _cell(value: object, max_chars: int) -> tuple[Cell, bool]:
    """Return a JSON-safe cell and whether it was cut."""
    if isinstance(value, bytes):
        return f"<blob {len(value)} bytes>", False
    if isinstance(value, str):
        return value[:max_chars], len(value) > max_chars
    assert value is None or isinstance(value, int | float)
    return value, False


def execute_in_worker(path: Path, sql: str, limits: Limits) -> tuple[str, object]:
    with sqlite3.connect(":memory:") as heap:
        heap.execute(f"PRAGMA hard_heap_limit={_HEAP_LIMIT_BYTES}")
    try:
        return "ok", run_checked(path, sql, limits)
    except SqlRejected as error:
        return "rejected", str(error)
    except SqlTimeout as error:
        return "timeout", str(error)
    except SqlError as error:
        return "error", str(error)


def is_imported(module: str) -> bool:
    """For the test that proves what a worker has loaded."""
    return module in sys.modules
