"""Turn the official filtered question file into the JSON shape the loaders read.

Databases come from the official train.zip stream (tools/get_bird_train.py). The questions are
birdsql/bird23-train-filtered (CC BY-SA 4.0), downloaded from the Hugging Face Hub.
"""

from __future__ import annotations

import json
from pathlib import Path

from queryforge.config import data_dir

REVISION = "4068469807b255fcfc0816bdd520946fe460d256"


def convert_filtered(source: Path, target: Path) -> int:
    lines = source.read_text(encoding="utf-8").splitlines()
    records = [json.loads(line) for line in lines if line.strip()]
    target.write_text(json.dumps(records, ensure_ascii=False), encoding="utf-8")
    return len(records)


def main() -> None:
    folder = data_dir() / "bird23"
    count = convert_filtered(folder / "train.jsonl", folder / "train_filtered.json")
    print(f"{count} questions (revision {REVISION})")


if __name__ == "__main__":
    main()
