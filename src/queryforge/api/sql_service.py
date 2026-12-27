"""One warm SQL worker for the whole server.

Starting a process costs seconds on a busy PC (it has to import sqlglot), so the worker is started
with the server and reused. A timeout or crash still kills it; the replacement is warmed in the
background so that the next request does not pay for the start.
"""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

from queryforge.data.schema import Schema
from queryforge.sql.execute import Limits, Result, SafeExecutor, SqlError, SqlTimeout
from queryforge.sql.trace import trace_safely

_WARM_TIMEOUT_S = 90.0


def warm_up() -> bool:
    """Runs in the worker: unpickling this function imports everything a query needs."""
    return True


class SqlService:
    def __init__(self, limits: Limits = Limits()) -> None:
        self._executor = SafeExecutor(limits)
        self._lock = threading.Lock()
        self._closed = False
        self.warm_in_background()

    def warm_in_background(self) -> None:
        threading.Thread(target=self._warm, daemon=True).start()

    def _warm(self) -> None:
        with self._lock:
            if not self._closed:
                self._executor._worker.call(warm_up, (), _WARM_TIMEOUT_S)

    def run(self, path: Path, sql: str) -> Result:
        try:
            with self._lock:
                return self._executor.run(path, sql)
        except (SqlTimeout, SqlError):
            self.warm_in_background()  # a no-op when the worker survived
            raise

    def trace(self, path: Path, sql: str, schema: Schema) -> dict[str, Any]:
        with self._lock:
            traced = trace_safely(self._executor._worker, path, sql, schema)
        if not traced["available"]:
            self.warm_in_background()
        return traced

    def close(self) -> None:
        with self._lock:
            self._closed = True
            self._executor.close()
