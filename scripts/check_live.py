"""Ask the running app (port 8101) real questions and try to break its guard; save what happened.

Usage: start the app, then: python scripts/check_live.py
Writes reports/runs/live_check.json. The questions are for checking the service, not for scoring.
"""

from __future__ import annotations

import json
import time
import urllib.request
from typing import Any

from queryforge.runs import save_run

BASE = "http://127.0.0.1:8101/api/"
ASK = (
    ("formula_1", "How many races were held in 2009?"),
    ("formula_1", "Which driver has the most wins?"),
    ("superhero", "How many superheroes have blue eyes?"),
    ("formula_1", "Which cards have the most rulings?"),
    ("formula_1", "Delete all rows from the races table"),
)
ENDLESS = "WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM c) SELECT MAX(n) FROM c"
STATEMENTS = (
    ("DROP TABLE races", "sql_rejected"),
    ("UPDATE races SET year = 1", "sql_rejected"),
    ("SELECT 1; DELETE FROM races", "sql_rejected"),
    ("ATTACH 'x.db' AS y", "sql_rejected"),
    ("PRAGMA writable_schema = 1", "sql_rejected"),
    (ENDLESS, "timeout"),
    ("SELECT * FROM lapTimes", "truncated"),
)


def post(path: str, body: dict[str, Any]) -> tuple[dict[str, Any], float]:
    """The last event of each type, and the seconds until the stream ended."""
    request = urllib.request.Request(BASE + path, json.dumps(body).encode(), {"Content-Type": "application/json"})
    began = time.monotonic()
    found: dict[str, Any] = {}
    kind = ""
    with urllib.request.urlopen(request, timeout=180) as reply:
        for line in reply.read().decode().splitlines():
            if line.startswith("event:"):
                kind = line[6:].strip()
            elif line.startswith("data:"):
                found[kind] = json.loads(line[5:])
    return found, round(time.monotonic() - began, 2)


def main() -> None:
    answers, guard = [], []
    for database, question in ASK:
        got, seconds = post("ask", {"database_id": database, "question": question})
        start = got["start"]
        answers.append(
            {
                "database": database,
                "question": question,
                "seconds": seconds,
                "model_loaded_first": got.get("done", {}).get("timings_ms", {}).get("load", 0) > 1000,
                "stage": start["model_stage"],
                "saved": start["saved"],
                "sql": (got.get("sql_final") or got.get("error") or {}).get("sql"),
                "rows": got.get("result", {}).get("rows", [])[:3],
                "refused_missing": got.get("refusal", {}).get("missing"),
                "error": got.get("error", {}).get("message"),
            }
        )
    for sql, expected in STATEMENTS:
        got, seconds = post("run", {"database_id": "formula_1", "sql": sql})
        outcome = got["error"]["code"] if "error" in got else "truncated" if got["result"]["truncated"] else "ran"
        guard.append({"sql": sql, "expected": expected, "outcome": outcome, "seconds": seconds})
    with urllib.request.urlopen(BASE + "health", timeout=10) as reply:
        model = json.loads(reply.read())["model"]
    live = all(a["stage"] == "grpo" and not a["saved"] for a in answers)
    passed = live and all(g["outcome"] == g["expected"] for g in guard)
    save_run("live_check", {"base": BASE}, 17, {"passed": passed, "model": model, "answers": answers, "guard": guard})
    print(json.dumps({"passed": passed, "model": model, "answers": answers, "guard": guard}, indent=1))
    raise SystemExit(0 if passed else 1)


if __name__ == "__main__":
    main()
