"""Keep the model's answers to the fixed demo questions in a file of their own.

For display only: these dev questions take no part in prompt choice, training or model selection.
The question list (configs/demo_questions.jsonl) was fixed before any answer existed, and every
answer is kept, right or wrong. A stage that is already saved is never overwritten.
"""

from __future__ import annotations

import argparse
import json
import os
from datetime import datetime
from typing import Any

from queryforge.api.saved import DEMO_FILE
from queryforge.api.stream import result_payload
from queryforge.config import REPO, data_dir
from queryforge.data.conversations import SchemaStore
from queryforge.data.sets import load_set
from queryforge.evaluate.generate import parse_output, read_rows
from queryforge.evaluate.metric import Item, score_item
from queryforge.sql.execute import SqlError, execute
from queryforge.sql.guard import SqlRejected
from queryforge.sql.trace import trace_safely
from queryforge.sql.worker import Worker

LABELS = {"base": "untrained", "sft": "SFT", "grpo": "SFT + GRPO"}


def saved_run(
    row: dict[str, Any], gold_sql: str | None, store: SchemaStore, worker: Worker, answerable: bool = True
) -> dict[str, Any]:
    answer = parse_output(row["output"])
    run: dict[str, Any] = {
        "id": row["id"],
        "db_id": row["db_id"],
        "question": row["question"],
        "output": row["output"],
        "sql": answer.sql,
        "refused": answer.refused,
        "gold_sql": gold_sql,
        "result": None,
        "trace": None,
        "error": None,
        "date": datetime.now().astimezone().isoformat(timespec="seconds"),
    }
    if not answerable:  # its gold_sql belongs to another database
        run["verdict"] = "refused" if answer.refused else "wrong"
        return run
    if answer.refused:
        run["verdict"] = "wrong"
        return run
    path = store.path(row["db_id"])
    try:
        run["result"] = result_payload(execute(path, answer.sql))
        run["trace"] = trace_safely(worker, path, answer.sql, store.get(row["db_id"]))
    except (SqlRejected, SqlError) as error:
        run["error"] = str(error)[:200]
    verdict = score_item(Item(row["id"], path, gold_sql, answer.sql))
    run["verdict"] = "correct" if verdict.correct and not run["error"] else "wrong"
    return run


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=("base", "sft", "grpo"))
    args = parser.parse_args()
    target = REPO / "reports" / DEMO_FILE
    body = json.loads(target.read_text(encoding="utf-8")) if target.is_file() else {"stages": {}}
    if args.stage in body["stages"]:
        parser.error(f"{args.stage} is already saved in {target}")
    gold = {e.id: e for e in load_set("demo", data_dir())}
    source = REPO / "reports" / "preds" / f"{args.stage}_demo.gen.jsonl"
    store = SchemaStore.bird()
    worker = Worker()
    try:
        runs = {
            row["id"]: saved_run(row, gold[row["id"]].gold_sql, store, worker, gold[row["id"]].answerable) | {"model_stage": LABELS[args.stage]}
            for row in read_rows(source)
        }
    finally:
        worker.kill()
    body["stages"][args.stage] = runs
    body["note"] = "Display only. Questions fixed in configs/demo_questions.jsonl before any answer."
    part = target.with_suffix(".part")
    part.write_text(json.dumps(body, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(part, target)
    verdicts = [r["verdict"] for r in runs.values()]
    print({v: verdicts.count(v) for v in set(verdicts)}, target)


if __name__ == "__main__":
    main()
