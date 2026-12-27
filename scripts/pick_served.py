"""Which model the app serves.

Rule fixed before any trained score existed: GRPO only if its robust execution
accuracy on val300 is higher than SFT's.
"""

from __future__ import annotations

import json

from queryforge.config import REPO
from queryforge.runs import save_run


def main() -> None:
    scores = {}
    for stage in ("sft", "grpo"):
        record = REPO / "reports" / "runs" / f"score_{stage}_val300.json"
        results = json.loads(record.read_text("utf-8"))["results"]
        scores[stage] = {"ex": results["ex"], "robust_ex": results["robust_ex"]}
    better = scores["grpo"]["robust_ex"]["value"] > scores["sft"]["robust_ex"]["value"]
    served = "grpo" if better else "sft"
    save_run(
        "served_choice",
        {"rule": "higher val300 robust EX, tie to SFT"},
        17,
        {"served": served, "scores": scores},
    )
    print("served", served, scores)


if __name__ == "__main__":
    main()
