from __future__ import annotations

import importlib.util
import json
import sqlite3
import sys
import time
from collections.abc import Generator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from queryforge.api import model_host
from queryforge.api.app import create_app
from queryforge.api.model_host import ModelHost, ServeConfig
from tests.conftest import build_shop


class FakeModel(ModelHost):
    """Answers without a GPU: the reply is whatever the test put in the question."""

    def __init__(self) -> None:
        super().__init__(ServeConfig())

    def generate(self, schema: Any, db_id: str, question: str, evidence: str) -> Generator[tuple[str, str]]:
        yield "status", "generating"
        yield from (("token", piece) for piece in (question[:4], question[4:]))


@pytest.fixture
def data(tmp_path: Path) -> Path:
    root = tmp_path / "data"
    folder = root / "dev" / "dev_databases" / "shop"
    folder.mkdir(parents=True)
    build_shop(folder / "shop.sqlite")
    record = {"question_id": 1, "db_id": "shop", "question": "Which cities?", "evidence": "", "SQL": "SELECT 1"}
    (root / "dev" / "dev.json").write_text(json.dumps([record]), encoding="utf-8")
    return root


@pytest.fixture
def client(data: Path, tmp_path: Path) -> TestClient:
    return TestClient(create_app(data, tmp_path / "reports", FakeModel()))


def events(text: str) -> list[tuple[str, dict[str, Any]]]:
    out = []
    for block in text.strip().split("\n\n"):
        kind, body = block.split("\n", 1)
        out.append((kind.removeprefix("event: "), json.loads(body.removeprefix("data: "))))
    return out


def ask(client: TestClient, reply: str) -> list[tuple[str, dict[str, Any]]]:
    response = client.post("/api/ask", json={"database_id": "shop", "question": reply})
    assert response.status_code == 200
    return events(response.text)


def names(found: list[tuple[str, dict[str, Any]]]) -> list[str]:
    return [k for k, _ in found if k not in ("status", "token")]


def test_health_databases_and_schema(client: TestClient) -> None:
    assert client.get("/api/health").json()["model"]["state"] == "cold"
    databases = client.get("/api/databases").json()["databases"]
    assert [(d["id"], d["tables"], d["rows"]) for d in databases] == [("shop", 3, 640)]
    schema = client.get("/api/databases/shop/schema").json()
    assert {e["id"] for e in schema["edges"]} == {"e0", "e1"}
    assert client.get("/api/databases/shop/tables/customers/rows?limit=2").json()["rows"][1][0] == 2
    assert client.get("/api/databases/shop/examples").json()["examples"][0]["has_saved_run"] is False


def test_answer_event_order(client: TestClient) -> None:
    found = ask(client, "SELECT City, count(*) AS n FROM customers GROUP BY City")
    assert names(found) == ["start", "sql_final", "plan", "result", "trace", "chart", "done"]
    assert [p["seq"] for _, p in found] == list(range(1, len(found) + 1))
    assert dict(found)["chart"]["type"] == "bar"


def test_refusal(client: TestClient) -> None:
    found = ask(client, "CANNOT_ANSWER: customers.Age")
    assert names(found) == ["start", "refusal", "done"]
    assert dict(found)["refusal"]["missing"] == "customers.Age"


@pytest.mark.parametrize(
    ("sql", "code"),
    [
        ("DELETE FROM customers", "sql_rejected"),
        ("SELECT nothing FROM customers", "sql_error"),
        ("WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM r) SELECT count(*) FROM r", "timeout"),
    ],
)
def test_run_errors_end_the_stream(client: TestClient, sql: str, code: str) -> None:
    found = events(client.post("/api/run", json={"database_id": "shop", "sql": sql}).text)
    assert found[-1][0] == "error"
    assert found[-1][1]["code"] == code


def test_errors_have_one_shape(client: TestClient) -> None:
    missing = client.get("/api/databases/nope/schema")
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "not_found"
    assert client.post("/api/ask", json={"database_id": "shop"}).json()["error"]["code"] == "bad_request"
    foreign = client.post("/api/run", json={}, headers={"origin": "http://evil.example"})
    assert foreign.status_code == 400


def test_csv_upload_infers_a_key_and_can_be_deleted(client: TestClient) -> None:
    files = [
        ("files", ("team.csv", b"team_id,name\n1,Red\n2,Blue\n", "text/csv")),
        ("files", ("player.csv", b"player,team_id,score\nA,1,3.5\nB,2,\nC,1,4\n", "text/csv")),
    ]
    made = client.post("/api/uploads", files=files)
    assert made.status_code == 201, made.text
    body = made.json()
    assert body["edges"][0]["inferred"] is True and body["expires_at"]
    assert client.delete(f"/api/databases/{body['id']}").status_code == 204
    assert client.get(f"/api/databases/{body['id']}/schema").status_code == 404


def test_fake_sqlite_file_and_virtual_table_are_refused(client: TestClient, tmp_path: Path) -> None:
    fake = client.post("/api/uploads", files=[("files", ("x.sqlite", b"not a database", "application/x"))])
    assert fake.status_code == 415
    path = tmp_path / "v.sqlite"
    conn = sqlite3.connect(path)
    conn.execute("CREATE VIRTUAL TABLE t USING fts5(body)")
    conn.commit()
    conn.close()
    virtual = client.post("/api/uploads", files=[("files", ("v.sqlite", path.read_bytes(), "application/x"))])
    assert virtual.status_code == 415
    assert client.delete("/api/databases/shop").status_code == 400


def test_second_small_query_reuses_the_warm_worker(client: TestClient) -> None:
    body = {"database_id": "shop", "sql": "SELECT City FROM customers LIMIT 3"}
    client.post("/api/run", json=body)
    started = time.perf_counter()
    found = events(client.post("/api/run", json=body).text)
    assert found[-1][0] == "done"
    assert time.perf_counter() - started < 0.5


def test_results_keep_paired_differences(data: Path, tmp_path: Path) -> None:
    reports = tmp_path / "reports"
    reports.mkdir()
    body = {
        "main_table": [],
        "references": [],
        "metric_check": {},
        "lucky_cases": [],
        "failures": [],
        "differences": [{"comparison": "sft minus base", "difference": 1.0}],
        "generated_from": [],
    }
    (reports / "results.json").write_text(json.dumps(body), encoding="utf-8")
    client = TestClient(create_app(data, reports, FakeModel()))
    assert client.get("/api/results").json()["differences"][0]["comparison"] == "sft minus base"


def test_a_saved_run_is_offered_and_replayed_as_saved(data: Path, tmp_path: Path) -> None:
    preds = tmp_path / "reports" / "preds"
    preds.mkdir(parents=True)
    row = {"id": "dev-1", "db_id": "shop", "output": "SELECT City FROM customers LIMIT 2"}
    (preds / "base_dev.gen.jsonl").write_text(json.dumps(row) + "\n", encoding="utf-8")
    client = TestClient(create_app(data, tmp_path / "reports", FakeModel()))
    assert client.get("/api/databases/shop/examples").json()["examples"][0]["has_saved_run"] is True
    body = {"database_id": "shop", "question": "x", "saved_example_id": "dev-1"}
    start = events(client.post("/api/ask", json=body).text)[0][1]
    assert (start["saved"], start["run_id"], start["model_stage"]) == (True, "base_dev", "base")


def test_demo_answers_can_be_replayed_before_and_after_training(data: Path, tmp_path: Path) -> None:
    reports = tmp_path / "reports"
    reports.mkdir()
    stages = {
        stage: {"dev-1": {"id": "dev-1", "db_id": "shop", "output": sql, "verdict": verdict}}
        for stage, sql, verdict in (
            ("base", "SELECT nothing FROM customers", "wrong"),
            ("sft", "SELECT City FROM customers LIMIT 2", "correct"),
        )
    }
    (reports / "demo_runs.json").write_text(json.dumps({"stages": stages}), encoding="utf-8")
    client = TestClient(create_app(data, reports, FakeModel()))
    example = client.get("/api/databases/shop/examples").json()["examples"][0]
    assert example["saved_stages"] == ["base", "sft"]
    body = {"database_id": "shop", "question": "x", "saved_example_id": "dev-1"}
    for stage in ("base", "sft"):
        start = events(client.post("/api/ask", json=body | {"stage": stage}).text)[0][1]
        assert (start["model_stage"], start["run_id"]) == (stage, f"{stage}_demo")
    assert client.post("/api/ask", json=body | {"stage": "grpo"}).text.count("not_found") == 1


def test_a_saved_demo_answer_is_labelled_by_its_own_verdict(data: Path, tmp_path: Path) -> None:
    """The evaluation can answer the same question differently; the label must fit the answer on screen."""
    reports = tmp_path / "reports"
    (reports / "preds").mkdir(parents=True)
    stage = FakeModel().info().stage
    evaluated = {"id": "dev-1", "db_id": "shop", "answerable": True, "correct": False, "lucky": False}
    (reports / "preds" / f"{stage}_dev.jsonl").write_text(json.dumps(evaluated) + "\n", encoding="utf-8")

    def kind() -> str:
        client = TestClient(create_app(data, reports, FakeModel()))
        found: str = client.get("/api/databases/shop/examples").json()["examples"][0]["kind"]
        return found

    assert kind() == "model_wrong"
    run = {"id": "dev-1", "db_id": "shop", "output": "SELECT City FROM customers", "verdict": "correct"}
    (reports / "demo_runs.json").write_text(json.dumps({"stages": {stage: {"dev-1": run}}}), encoding="utf-8")
    assert kind() == "answer"


def test_the_right_answer_to_a_benchmark_question_is_its_reference_sql(data: Path, tmp_path: Path) -> None:
    reports = tmp_path / "reports"
    reports.mkdir()
    client = TestClient(create_app(data, reports, FakeModel()))
    url = "/api/databases/shop/examples/dev-1/reference"
    assert client.get(url).json()["sql"] == "SELECT 1"
    gold = "SELECT City FROM customers WHERE CustomerID = 1"
    run = {"id": "dev-1", "db_id": "shop", "output": "SELECT 2", "verdict": "wrong", "gold_sql": gold}
    refusal = run | {"id": "ref-x"}
    stages = {"grpo": {"dev-1": run, "ref-x": refusal}}
    (reports / "demo_runs.json").write_text(json.dumps({"stages": stages}), encoding="utf-8")
    found = client.get(url).json()
    assert (found["sql"], found["result"]["rows"]) == (gold, [["Pune"]])
    # a question that cannot be answered has no right answer to show
    assert client.get("/api/databases/shop/examples/ref-x/reference").status_code == 404
    assert client.get("/api/databases/shop/examples/dev-9/reference").status_code == 404


def test_a_reference_query_that_is_not_a_select_gives_a_readable_error(data: Path, tmp_path: Path) -> None:
    reports = tmp_path / "reports"
    reports.mkdir()
    run = {"id": "dev-1", "db_id": "shop", "output": "SELECT 1", "verdict": "wrong", "gold_sql": "DROP TABLE customers"}
    (reports / "demo_runs.json").write_text(json.dumps({"stages": {"grpo": {"dev-1": run}}}), encoding="utf-8")
    found = TestClient(create_app(data, reports, FakeModel())).get("/api/databases/shop/examples/dev-1/reference")
    assert found.json()["error"]["code"] == "sql_error"


def test_the_server_module_loads_and_answers_without_windows(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    lock = tmp_path / ".gpu.lock"
    lock.write_text("x", encoding="utf-8")
    monkeypatch.setitem(sys.modules, "msvcrt", None)  # importing it now fails, as on Linux and macOS
    spec = importlib.util.spec_from_file_location("model_host_elsewhere", model_host.__file__)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, "model_host_elsewhere", module)
    spec.loader.exec_module(module)
    monkeypatch.setattr(sys, "platform", "linux")
    assert module.gpu_job_running(lock) is False
