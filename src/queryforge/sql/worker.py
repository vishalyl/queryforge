"""A child process that can be killed when a call does not come back."""

from __future__ import annotations

import multiprocessing as mp
from collections.abc import Callable
from multiprocessing.connection import Connection
from typing import Any

_START_TIMEOUT_S = 60.0


class WorkerTimeout(TimeoutError):
    """The worker did not answer in time and was killed."""


class WorkerCrashed(RuntimeError):
    """The worker process died during a call."""


def _serve(pipe: Connection) -> None:
    pipe.send("ready")
    while (job := pipe.recv()) is not None:
        function, args = job
        try:
            pipe.send((True, function(*args)))
        except BaseException as error:  # the parent re-raises it
            pipe.send((False, f"{type(error).__name__}: {error}"))


class Worker:
    """One persistent spawned process. Functions and arguments must be picklable."""

    def __init__(self) -> None:
        self._process: mp.process.BaseProcess | None = None
        self._pipe: Any = None

    def call(self, function: Callable[..., Any], args: tuple[Any, ...], timeout_s: float) -> Any:
        pipe = self._ensure()
        try:
            pipe.send((function, args))
            if not pipe.poll(timeout_s):
                self.kill()
                raise WorkerTimeout(f"no answer within {timeout_s:.1f} s")
            ok, value = pipe.recv()
        except (EOFError, BrokenPipeError, ConnectionResetError) as error:
            self.kill()
            raise WorkerCrashed("the worker process died") from error
        if not ok:
            raise WorkerCrashed(value)
        return value

    def _ensure(self) -> Any:
        if self._pipe is not None and self._process is not None and self._process.is_alive():
            return self._pipe
        context = mp.get_context("spawn")
        self._pipe, child = context.Pipe()
        self._process = context.Process(target=_serve, args=(child,), daemon=True)
        self._process.start()
        child.close()
        if not self._pipe.poll(_START_TIMEOUT_S):
            self.kill()
            raise WorkerCrashed("the worker process did not start")
        self._pipe.recv()
        return self._pipe

    def kill(self) -> None:
        if self._process is not None:
            self._process.kill()
            self._process.join()
        if self._pipe is not None:
            self._pipe.close()
        self._process = self._pipe = None

    def __enter__(self) -> Worker:
        return self

    def __exit__(self, *exc: object) -> None:
        self.kill()
