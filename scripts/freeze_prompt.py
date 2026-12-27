"""Apply reports/runs/prompt_choice.json: the chosen prompt becomes configs/prompt.yaml."""

from __future__ import annotations

import json
import shutil

from queryforge.config import REPO


def main() -> None:
    record = json.loads((REPO / "reports" / "runs" / "prompt_choice.json").read_text(encoding="utf-8"))
    chosen = record["results"]["chosen"]
    if chosen != "prompt":
        shutil.copyfile(REPO / "configs" / f"{chosen}.yaml", REPO / "configs" / "prompt.yaml")
        preds = REPO / "reports" / "preds"
        for suffix in (".gen.jsonl", ".jsonl"):  # the untrained val300 rows of the chosen prompt
            shutil.copyfile(preds / f"base-noexamples_val300{suffix}", preds / f"base_val300{suffix}")
        shutil.copyfile(
            REPO / "reports" / "runs" / "score_base-noexamples_val300.json",
            REPO / "reports" / "runs" / "score_base_val300.json",
        )
    print("frozen prompt:", chosen)


if __name__ == "__main__":
    main()
