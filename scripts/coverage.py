"""Lucky-rate coverage per database: of the correct answers, how many an altered copy could check."""

from __future__ import annotations

import json
import sys

from queryforge.config import REPO
from queryforge.runs import save_run


def main() -> None:
    out = {}
    for run in sys.argv[1:]:
        table: dict[str, dict[str, int]] = {}
        path = REPO / "reports" / "preds" / f"{run}.jsonl"
        for line in path.read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            entry = table.setdefault(row["db_id"], {"correct": 0, "covered": 0, "lucky": 0})
            entry["correct"] += bool(row["correct"])
            entry["covered"] += bool(row["correct"] and row["informative"])
            entry["lucky"] += bool(row["lucky"])
        out[run] = dict(sorted(table.items()))
        print(run, out[run])
    save_run("coverage_" + "_".join(sys.argv[1:]), {}, 17, out)


if __name__ == "__main__":
    main()
