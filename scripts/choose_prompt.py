"""Pick the prompt on val300 with the untrained model. Dev is never looked at here."""

from __future__ import annotations

import json

import freeze_prompt

from queryforge.config import REPO
from queryforge.data.conversations import prompt_hash
from queryforge.runs import save_run

VARIANTS = {"prompt": "base_val300", "prompt_noexamples": "base-noexamples_val300"}


def main() -> None:
    scores = {}
    for variant, run in VARIANTS.items():
        results = json.loads((REPO / "reports" / "runs" / f"score_{run}.json").read_text("utf-8"))["results"]
        scores[variant] = {"run": f"score_{run}", "ex": results["ex"], "hash": prompt_hash(variant)}
    best = max(VARIANTS, key=lambda v: scores[v]["ex"]["value"])  # a tie keeps the first: with examples
    save_run(
        "prompt_choice",
        {"rule": "higher EX on val300, untrained model"},
        17,
        {"chosen": best, "scores": scores},
    )
    freeze_prompt.main()  # same process: a chain restarted later never finds a choice not applied
    print(best, {v: s["ex"] for v, s in scores.items()})


if __name__ == "__main__":
    main()
