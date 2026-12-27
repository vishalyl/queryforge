"""Visitors who leave, wait, or meet a broken model must never block the next question."""

from __future__ import annotations

import json
import socket
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
import uvicorn

from queryforge.api.app import create_app
from queryforge.api.model_host import ModelHost, ServeConfig, _Job
from tests.api.test_api import data, events  # noqa: F401

ANSWER = "SELECT City FROM customers LIMIT 2"


class SlowModel(ModelHost):
    """A model without a GPU. The question says what it does."""

    def __init__(self, **limits: Any) -> None:
        super().__init__(ServeConfig(**limits))
        self.freed = threading.Event()  # ends a "hang"
        self.pieces = 0

    def _load(self) -> None:
        time.sleep(0.3)
        self._model, self.state = object(), "ready"

    def _write(self, job: _Job, schema: Any, db_id: str, question: str, evidence: str) -> None:
        if question == "crash":
            raise RuntimeError("CUDA out of memory")
        if question == "die":
            raise SystemExit
        if question == "hang":
            self.freed.wait(20)
        if question == "long":
            for _ in range(400):  # 20 s, unless somebody stops it
                if job.cancelled.is_set():
                    return
                time.sleep(0.05)
                self.pieces += 1
                job.put("token", "x ")
        job.put("token", ANSWER)


class Server:
    def __init__(self, root: Path, host: ModelHost) -> None:
        self.host = host
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        app = create_app(root, root / "reports", host)
        self.uvicorn = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=self.port, log_level="error"))
        self.thread = threading.Thread(target=self.uvicorn.run, daemon=True)
        self.thread.start()
        until(lambda: self.uvicorn.started)

    def ask(self, question: str) -> dict[str, dict[str, Any]]:
        body = {"database_id": "shop", "question": question}
        text = httpx.post(f"http://127.0.0.1:{self.port}/api/ask", json=body, timeout=25).text
        return dict(events("\n\n".join(b for b in text.split("\n\n") if not b.startswith(":"))))

    def leave(self, question: str, after: str) -> None:
        """Asks over a plain socket and closes it as soon as the reply contains `after`."""
        body = json.dumps({"database_id": "shop", "question": question}).encode()
        head = f"POST /api/ask HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {len(body)}"
        with socket.create_connection(("127.0.0.1", self.port), timeout=10) as conn:
            conn.sendall(f"{head}\r\n\r\n".encode() + body)
            got = b""
            while after.encode() not in got:
                got += conn.recv(4096)

    def health(self) -> dict[str, Any]:
        found: dict[str, Any] = httpx.get(f"http://127.0.0.1:{self.port}/api/health").json()["model"]
        return found


def until(true: Callable[[], bool], seconds: float = 10) -> None:
    end = time.monotonic() + seconds
    while not true():
        assert time.monotonic() < end, "it did not happen in time"
        time.sleep(0.02)


@pytest.fixture
def serve(data: Path) -> Iterator[Callable[..., Server]]:  # noqa: F811
    started: list[Server] = []

    def start(**limits: Any) -> Server:
        started.append(Server(data, SlowModel(**limits)))
        return started[-1]

    yield start
    for server in started:
        server.host.freed.set()  # type: ignore[attr-defined]
        server.uvicorn.should_exit = True
        server.thread.join(10)


def test_leaving_while_the_model_loads_or_writes_frees_it(serve: Callable[..., Server]) -> None:
    server = serve()
    for phase in ("loading_model", "generating", "token", "token"):
        server.leave("long", after=phase)
        until(lambda: not server.host._lock.locked(), 5)
    assert server.host.pieces < 100  # type: ignore[attr-defined]  # stopped, not run to the end
    found = server.ask("a normal question")
    assert found["result"]["row_count"] == 2 and "done" in found
    assert server.host._slots._value == server.host.config.queue  # type: ignore[attr-defined]


def test_leaving_while_waiting_gives_the_place_back(serve: Callable[..., Server]) -> None:
    server = serve()
    busy = threading.Thread(target=server.ask, args=("hang",))
    busy.start()
    until(lambda: server.host._job is not None and server.host.state == "ready")
    for _ in range(6):  # more visitors than places
        server.leave("a", after="queued")
        until(lambda: server.host._slots._value == server.host.config.queue - 1, 5)  # type: ignore[attr-defined]
    server.host.freed.set()  # type: ignore[attr-defined]
    busy.join(10)
    assert "done" in server.ask("a normal question")


def test_waiting_has_a_limit_and_says_so(serve: Callable[..., Server]) -> None:
    server = serve(wait_seconds=1)
    threading.Thread(target=server.ask, args=("hang",)).start()
    until(lambda: server.host.state == "ready")
    assert server.health()["busy"] is True
    found = server.ask("a normal question")
    assert found["status"]["phase"] == "queued"
    assert found["error"]["code"] == "busy" and "was not answered" in found["error"]["message"]
    server.host.freed.set()  # type: ignore[attr-defined]
    until(lambda: not server.host._lock.locked())
    assert "done" in server.ask("a normal question")
    assert server.health()["busy"] is False


def test_a_stuck_model_is_reported_by_health_and_to_visitors(serve: Callable[..., Server]) -> None:
    server = serve(stall_seconds=1)
    assert server.ask("hang")["error"]["message"] == "The model has stopped responding."
    assert server.health()["state"] == "stuck"
    began = time.monotonic()
    refused = server.ask("a normal question")["error"]
    assert refused["code"] == "model_unavailable" and "Restart" in refused["hint"]
    assert time.monotonic() - began < 1
    server.host.freed.set()  # type: ignore[attr-defined]  # if it comes back after all, so does the app
    until(lambda: server.health()["state"] == "ready")
    assert "done" in server.ask("a normal question")


@pytest.mark.parametrize(("question", "said"), [("crash", "CUDA out of memory"), ("die", "SystemExit")])
def test_a_failed_worker_is_reported_and_replaced(serve: Callable[..., Server], question: str, said: str) -> None:
    server = serve()
    error = server.ask(question)["error"]
    assert error["code"] == "model_unavailable" and said in error["message"]
    until(lambda: not server.host._lock.locked())
    assert "done" in server.ask("a normal question")


def test_waiting_for_a_model_that_loads_says_so(serve: Callable[..., Server]) -> None:
    server = serve()
    server.host._lock.acquire()  # somebody else's question is loading the model
    threading.Timer(0.5, setattr, (server.host, "_model", object())).start()
    threading.Timer(2.5, server.host._lock.release).start()
    phases = [value for kind, value in server.host.generate(None, "shop", "q", "") if kind == "status"]
    assert phases == ["loading_model", "queued", "generating"]
