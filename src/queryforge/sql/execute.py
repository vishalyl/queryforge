"""Safe read-only execution of untrusted SQL: parser check here, protections in sql/runner.py."""

from __future__ import annotations

from pathlib import Path

from queryforge.sql.guard import SqlRejected, check_select
from queryforge.sql.runner import (
    DEFAULT_LIMITS,
    Cell,
    Limits,
    Result,
    SqlError,
    SqlTimeout,
    _cell,
    connect_readonly,
    deadline,
    execute_in_worker,
    run_checked,
)
from queryforge.sql.worker import Worker, WorkerCrashed, WorkerTimeout

__all__ = [
    "DEFAULT_LIMITS",
    "Cell",
    "Limits",
    "Result",
    "SafeExecutor",
    "SqlError",
    "SqlTimeout",
    "_cell",
    "connect_readonly",
    "deadline",
    "execute",
]


def execute(path: Path, sql: str, limits: Limits = DEFAULT_LIMITS) -> Result:
    """Run one SELECT with all limits, in this process. Use SafeExecutor for untrusted serving."""
    check_select(sql)
    return run_checked(path, sql, limits)


class SafeExecutor:
    """Serving path: a killable worker process with a heap limit. Not thread safe."""

    def __init__(self, limits: Limits = DEFAULT_LIMITS, grace_s: float = 2.0) -> None:
        self.limits = limits
        self._grace_s = grace_s
        self._worker = Worker()

    def run(self, path: Path, sql: str) -> Result:
        check_select(sql)
        wait = self.limits.timeout_s + self._grace_s
        try:
            status, value = self._worker.call(execute_in_worker, (path, sql, self.limits), wait)
        except WorkerTimeout as error:
            raise SqlTimeout(str(error)) from error
        except WorkerCrashed as error:
            raise SqlError(str(error)) from error
        if status == "ok":
            assert isinstance(value, Result)
            return value
        errors: dict[str, type[Exception]] = {"rejected": SqlRejected, "timeout": SqlTimeout}
        raise errors.get(status, SqlError)(value)

    def close(self) -> None:
        self._worker.kill()
