"""Build what the app and README show (results, training curves, replay) from saved run files only."""

from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path
from typing import Any

from queryforge.api.stream import result_payload
from queryforge.config import REPO, data_dir
from queryforge.data.conversations import SchemaStore
from queryforge.data.sets import load_set
from queryforge.evaluate.generate import parse_output, read_rows
from queryforge.evaluate.lucky import score_lucky
from queryforge.evaluate.report import paired_difference
from queryforge.sql.execute import SqlError, execute
from queryforge.sql.guard import SqlRejected
from queryforge.sql.parse import clauses
from queryforge.train.tasks import altered_copies

REPORTS = REPO / "reports"
STAGES = (("base", "Untrained"), ("sft", "SFT"), ("grpo", "SFT + GRPO"))
# replay questions per (untrained correct, last stage correct): chosen to show every outcome
REPLAY_QUOTA = {(False, True): 4, (False, False): 3, (True, False): 2, (True, True): 2}
REFERENCES = [
    {"model": "Qwen2.5-3B, untrained", "dev EX": 31.88, "source": "birdsql/bird23-train-filtered card",
     "setup": "other people's run"},
    {"model": "Qwen2.5-3B, SFT on the same filtered data", "dev EX": 50.0,
     "source": "birdsql/bird23-train-filtered card", "setup": "other people's run, full data"},
    {"model": "SLM-SQL, Qwen2.5-Coder-1.5B", "dev EX": 67.08, "source": "arXiv 2507.22478",
     "setup": "far more data, four 80 GB GPUs, many samples per question"},
    {"model": "SQL-R1 3B", "dev EX": 54.6, "source": "arXiv 2504.08600",
     "setup": "8 candidates per question, eight 80 GB GPUs"},
    {"model": "Arctic-Text2SQL 7B", "dev EX": 68.9, "source": "arXiv 2505.20315", "setup": "7B model"},
]


def _run(name: str) -> dict[str, Any] | None:
    path = REPORTS / "runs" / f"{name}.json"
    if not path.is_file():
        return None
    loaded: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))["results"]
    return loaded


def _shown(entry: dict[str, Any] | None) -> str | None:
    if not entry or entry.get("value") is None:
        return None
    low, high = entry["ci95"]
    return f"{entry['value']:.1f} [{low:.1f}, {high:.1f}]"


def _number(value: float | None) -> float | None:
    return None if value is None else round(value, 1)


def main_table(used: list[str]) -> list[dict[str, Any]]:
    table = []
    for stage, label in STAGES:
        dev = _run(f"score_{stage}_dev")
        if dev is None:
            continue
        used.append(f"score_{stage}_dev")
        row: dict[str, Any] = {
            "model": label,
            "dev EX": _shown(dev["ex"]),
            "robust EX": _shown(dev["robust_ex"]),
            "lucky rate": _number(dev["lucky_rate"]),
            "lucky coverage": _number(dev["coverage"]),
            "executable": _number(dev["executable"]["value"]),
            "false refusals": _number(dev["false_refusals"]["value"]),
        }
        for level, entry in dev["by_difficulty"].items():
            row[f"EX {level}"] = _number(entry["value"])
        for name, column in (("dev_refusal", "refusal recall"), ("handmade_refusal", "handmade recall")):
            refusal = _run(f"score_{stage}_{name}")
            if refusal is not None:
                used.append(f"score_{stage}_{name}")
                row[column] = _number(refusal["refusal_recall"]["value"])
                if name == "dev_refusal":
                    row["named missing"] = _number(refusal["named_missing"]["value"])
                else:
                    row["handmade false refusals"] = _number(refusal["false_refusals"]["value"])
        table.append(row)
    return table


def _correct(stage: str, name: str) -> dict[str, bool]:
    path = REPORTS / "preds" / f"{stage}_{name}.jsonl"
    return {r["id"]: r["correct"] for r in read_rows(path) if r["answerable"]}


def differences() -> list[dict[str, Any]]:
    out = []
    for before, after in (("base", "sft"), ("sft", "grpo")):
        a, b = _correct(before, "dev"), _correct(after, "dev")
        if a and b:
            found = paired_difference(a, b)
            verdict = "measurable" if found["measurable"] else "no measurable difference"
            out.append({"comparison": f"{after} minus {before}", "verdict": verdict} | found)
    return out


def lucky_cases(used: list[str], limit: int = 20) -> list[dict[str, Any]]:
    for stage, _ in reversed(STAGES):
        path = REPORTS / "preds" / f"{stage}_dev.jsonl"
        rows = [r for r in read_rows(path) if r["lucky"]]
        if rows:
            used.append(path.name)
            gold = {e.id: e for e in load_set("dev", data_dir())}
            return [
                {"stage": stage, "question": gold[r["id"]].question, "predicted": r["sql"],
                 "gold": gold[r["id"]].gold_sql}
                for r in rows[:limit]
            ]
    return []


def _curve(path: Path, keys: tuple[str, ...], points: int = 200) -> list[dict[str, Any]]:
    rows = read_rows(path)
    every = max(1, len(rows) // points)
    return [{k: row[k] for k in keys if k in row} for row in rows[::every]]


def training() -> dict[str, Any]:
    runs = data_dir() / "runs"
    grpo = [
        {"step": i + 1} | row
        for i, row in enumerate(
            _curve(runs / "grpo" / "rewards.jsonl", ("reward", "components", "length"))
        )
    ]
    ids = [n for n in ("sft", "grpo") if _run(n) is not None]
    return {"sft": _curve(runs / "sft" / "log.jsonl", ("step", "loss", "lr")), "grpo": grpo, "run_ids": ids}


def _outcome(path: Path, sql: str) -> tuple[dict[str, Any] | None, str | None]:
    try:
        return result_payload(execute(path, sql)), None
    except (SqlRejected, SqlError) as error:
        return None, str(error)[:200]


def _stage(stage: str, row: dict[str, Any], record: dict[str, Any], store: SchemaStore) -> dict[str, Any]:
    answer = parse_output(row["output"])
    path = store.path(row["db_id"])
    result = error = altered = None
    if not answer.refused:
        result, error = _outcome(path, answer.sql)
    verdict = "refused" if answer.refused else "error" if error else "wrong"
    if record["correct"]:
        verdict = "lucky" if record["lucky"] else "correct"
    if verdict == "lucky":
        copies = altered_copies(data_dir(), "dev", row["db_id"])
        failed = score_lucky(path, copies, row["gold_sql"], answer.sql).failed
        if failed:
            altered, _ = _outcome(copies[failed[0]], answer.sql)
    return {
        "stage": stage,
        "step": None,
        "run_id": f"{stage}_dev",
        "output": row["output"],
        "refused": answer.refused,
        "clauses": [asdict(c) for c in clauses(answer.sql, store.get(row["db_id"]))],
        "result": result,
        "error": error,
        "verdict": verdict,
        "altered_result": altered,
    }


def replay(used: list[str]) -> dict[str, Any]:
    stages = [s for s, _ in STAGES if (REPORTS / "preds" / f"{s}_dev.jsonl").is_file()]
    if not stages:
        return {"items": []}
    outputs = {s: {r["id"]: r for r in read_rows(REPORTS / "preds" / f"{s}_dev.gen.jsonl")} for s in stages}
    records = {s: {r["id"]: r for r in read_rows(REPORTS / "preds" / f"{s}_dev.jsonl")} for s in stages}
    store = SchemaStore.bird()
    first, last = records[stages[0]], records[stages[-1]]
    taken: dict[tuple[bool, bool], int] = dict.fromkeys(REPLAY_QUOTA, 0)
    items = []
    for example in sorted(load_set("dev", data_dir()), key=lambda e: (len(e.gold_sql or ""), e.id)):
        if example.id not in first or example.id not in last or len(example.gold_sql or "") < 80:
            continue
        key = (first[example.id]["correct"], last[example.id]["correct"])
        if taken[key] >= REPLAY_QUOTA[key]:
            continue
        assert example.gold_sql is not None
        gold, error = _outcome(store.path(example.db_id), example.gold_sql)
        if gold is None or error or not gold["rows"] or gold["truncated"]:
            continue
        taken[key] += 1
        items.append(
            {
                "id": example.id,
                "database_id": example.db_id,
                "question": example.question,
                "difficulty": example.difficulty,
                "evidence": example.evidence,
                "gold_sql": example.gold_sql,
                "gold_result": gold,
                "stages": [
                    _stage(s, outputs[s][example.id], records[s][example.id], store) for s in stages
                ],
            }
        )
    used.extend(f"{s}_dev.jsonl" for s in stages)
    return {"items": items, "selection": "chosen to show each outcome, not a representative sample"}


def _write(name: str, body: dict[str, Any]) -> None:
    path = REPORTS / f"{name}.json"
    path.write_text(json.dumps(body, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print("wrote", path)


def main() -> None:
    used: list[str] = []
    table = main_table(used)
    check = REPORTS / "metric_check.json"
    failures = REPORTS / "failures.json"
    results = {
        "main_table": table,
        "references": REFERENCES,
        "metric_check": json.loads(check.read_text(encoding="utf-8")) if check.is_file() else {},
        "lucky_cases": lucky_cases(used),
        "failures": json.loads(failures.read_text(encoding="utf-8")) if failures.is_file() else [],
        "differences": differences(),
        "generated_from": [],
    }
    results["generated_from"] = sorted(set(used))
    _write("results", results)
    _write("training", training())
    _write("replay", replay([]))


if __name__ == "__main__":
    main()
