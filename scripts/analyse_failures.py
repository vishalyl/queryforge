"""Count why dev answers fail, per stage, from the scored rows. Writes reports/failures.json."""

from __future__ import annotations

import collections
import json
import re

from queryforge.config import REPO, data_dir
from queryforge.data.sets import load_set
from queryforge.evaluate.generate import read_rows

STAGES = (("base", "Untrained"), ("sft", "SFT"), ("grpo", "SFT + GRPO"))
ERRORS = (
    ("no such column", "names a column that does not exist"),
    ("no such table", "names a table that does not exist"),
    ("no such function", "calls a function SQLite does not have"),
    ("syntax error", "is not valid SQL"),
)


def category(row: dict[str, object], gold_sql: str) -> str:
    if row["status"] == "pred_error":
        message = str(row["error"])
        return next((label for key, label in ERRORS if key in message), "fails to run for another reason")
    if row["status"] == "timeout":
        return "runs longer than the time limit"
    if row["refused"]:
        return "refuses an answerable question"
    joins = [len(re.findall(r"\bJOIN\b", str(sql), re.IGNORECASE)) for sql in (row["sql"], gold_sql)]
    if joins[0] != joins[1]:
        return "runs, wrong rows: fewer joins than the gold query" if joins[0] < joins[1] else (
            "runs, wrong rows: more joins than the gold query"
        )
    return "runs, wrong rows: same number of joins (filter, aggregate or column choice)"


def main() -> None:
    gold = {e.id: e.gold_sql or "" for e in load_set("dev", data_dir())}
    out = []
    for stage, label in STAGES:
        rows = read_rows(REPO / "reports" / "preds" / f"{stage}_dev.jsonl")
        if not rows:
            continue
        counts = collections.Counter(category(r, gold[r["id"]]) for r in rows if not r["correct"])
        out += [
            {"model": label, "kind": kind, "count": n, "of_questions": len(rows)}
            for kind, n in counts.most_common()
        ]
    (REPO / "reports" / "failures.json").write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8")
    print(f"{len(out)} rows")


if __name__ == "__main__":
    main()
