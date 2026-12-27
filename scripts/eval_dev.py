"""Score predictions on BIRD dev. Without --preds, gold is scored against gold (metric sanity check)."""

from __future__ import annotations

import argparse
import json
from dataclasses import asdict
from pathlib import Path

from queryforge.config import REPO, EvalConfig, data_dir, load_config
from queryforge.data.bird import database_path, load_questions
from queryforge.evaluate.metric import Item, rerun_slow, score_all, summarise
from queryforge.runs import save_run, sha256_file, write_jsonl


def load_predictions(path: Path) -> dict[str, str]:
    """JSONL rows with 'id' and 'sql'."""
    lines = path.read_text(encoding="utf-8").splitlines()
    return {row["id"]: row["sql"] for row in map(json.loads, filter(None, lines))}


def build_items(dev: Path, preds: dict[str, str] | None) -> list[Item]:
    return [
        Item(
            id=q.id,
            db_path=database_path(dev / "dev_databases", q.db_id),
            gold_sql=q.gold_sql,
            pred_sql=q.gold_sql if preds is None else preds.get(q.id, ""),
            difficulty=q.difficulty,
        )
        for q in load_questions(dev / "dev.json", "dev")
    ]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preds", type=Path)
    parser.add_argument("--run", default="gold_vs_gold_dev")
    args = parser.parse_args()
    config = load_config("eval", EvalConfig)
    dev = data_dir() / "dev"
    items = build_items(dev, load_predictions(args.preds) if args.preds else None)
    first = score_all(items, config.timeout_s, config.workers)
    verdicts, slow = rerun_slow(items, first, config.timeout_s, config.slow_s)
    preds_out = REPO / "reports" / "preds" / f"{args.run}.jsonl"
    write_jsonl(preds_out, (asdict(v) | {"sql": i.pred_sql} for v, i in zip(verdicts, items, strict=True)))
    summary = summarise(verdicts)
    path = save_run(
        args.run,
        config.model_dump(),
        seed=0,
        results=summary
        | {
            "predictions": str(args.preds) if args.preds else "gold",
            "dev_json_sha256": sha256_file(dev / "dev.json"),
            "slow": slow,
            "not_correct": [asdict(v) for v in verdicts if not v.correct] if not args.preds else None,
            "verdicts_path": str(preds_out),
        },
    )
    print(json.dumps(summary, indent=2))
    print(f"slow (rerun alone): {len(slow)}  run file: {path}")


if __name__ == "__main__":
    main()
