"""Record the training databases that have arrived, then make the train/validation split.

Run it again while the download continues; fix the result at the data freeze.
"""

from __future__ import annotations

import argparse
import json
from dataclasses import asdict
from pathlib import Path

from queryforge.config import DataConfig, data_dir, load_config
from queryforge.data.bird import load_questions
from queryforge.data.split import make_split
from queryforge.data.verify import record_arrivals
from queryforge.runs import save_run, sha256_file


def main() -> None:
    data = data_dir()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--questions", type=Path, default=data / "train.json")
    args = parser.parse_args()
    config = load_config("data", DataConfig)
    questions = load_questions(args.questions, "train")
    subset = record_arrivals(data, questions, config)
    dev = {q.db_id for q in load_questions(data / "dev" / "dev.json", "dev")}
    split = make_split(subset, questions, dev, config)
    out = data / "processed" / "split.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(asdict(split), indent=2) + "\n", encoding="utf-8")
    counts = {
        name: sum(q.db_id in dbs for q in questions)
        for name, dbs in (("train", split.train), ("val", split.val))
    }
    path = save_run(
        "databases_and_split",
        config.model_dump(mode="json"),
        config.seed,
        {
            "questions_file": str(args.questions),
            "subset_sha256": sha256_file(data / "subset.json"),
            "arrived": len(subset["databases"]),
            "rejected": sorted(db for db, r in subset["databases"].items() if not r["accepted"]),
            "train_databases": split.train,
            "val_databases": split.val,
            "questions": counts,
            "val_sample": len(split.val_sample),
            "split_path": str(out),
        },
    )
    print(f"train {len(split.train)} dbs, val {len(split.val)} dbs, {counts}; run file: {path}")


if __name__ == "__main__":
    main()
