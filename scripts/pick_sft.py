"""Choose the SFT checkpoint on val300.

Rule, written before any SFT score existed: the last checkpoint. (It was "the better of the last two";
changed, still before any SFT score, so that GRPO gets the five minutes.)

    pick_sft.py list    the checkpoint to score
    pick_sft.py apply   keep the chosen adapter as data/runs/sft/best and its val300 rows as "sft"
"""

from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

from queryforge.config import REPO, data_dir
from queryforge.runs import save_run


def checkpoints() -> list[Path]:
    folder = data_dir() / "runs" / "sft"
    return sorted(p for p in folder.glob("step-*") if (p / "trainer.pt").is_file())[-1:]


def main() -> None:
    if sys.argv[1] == "list":
        print(" ".join(p.name for p in checkpoints()))
        return
    runs, preds = REPO / "reports" / "runs", REPO / "reports" / "preds"
    scores = {}
    for folder in checkpoints():
        record = runs / f"score_sft-{folder.name}_val300.json"
        scores[folder.name] = json.loads(record.read_text("utf-8"))["results"]["ex"]
    best = max(scores, key=lambda name: (scores[name]["value"], name))
    target = data_dir() / "runs" / "sft" / "best"
    shutil.copytree(
        data_dir() / "runs" / "sft" / best,
        target,
        ignore=shutil.ignore_patterns("trainer.pt"),
        dirs_exist_ok=True,
    )
    for suffix in (".gen.jsonl", ".jsonl"):
        shutil.copyfile(preds / f"sft-{best}_val300{suffix}", preds / f"sft_val300{suffix}")
    shutil.copyfile(runs / f"score_sft-{best}_val300.json", runs / "score_sft_val300.json")
    save_run(
        "sft_choice",
        {"rule": "the last checkpoint"},
        17,
        {"chosen": best, "scores": scores},
    )
    print("chosen", best, {k: v["value"] for k, v in scores.items()})


if __name__ == "__main__":
    main()
