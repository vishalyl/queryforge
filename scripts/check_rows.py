"""Stop a job chain unless a predictions file holds one row per question of a set."""

from __future__ import annotations

import sys

from queryforge.config import REPO, data_dir
from queryforge.data.sets import load_set
from queryforge.evaluate.generate import read_rows


def main() -> None:
    stage, *names = sys.argv[1:]
    for name in names:
        wanted = {e.id for e in load_set(name, data_dir())}
        path = REPO / "reports" / "preds" / f"{stage}_{name}.gen.jsonl"
        got = {r["id"] for r in read_rows(path)}
        if got != wanted:
            sys.exit(f"{path.name}: {len(got)} of {len(wanted)} rows")
        print(f"{path.name}: {len(got)} rows, complete")


if __name__ == "__main__":
    main()
