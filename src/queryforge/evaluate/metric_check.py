"""Check our EX against published numbers: GPT-4 47.80 and GPT-3.5-turbo 38.00 on BIRD mini-dev.

The prediction files are the ones in bird-bench/mini_dev (llm/exp_result/sql_output_kg). The table
may predate the July 2025 gold changes, so both gold versions are scored. Pass: one version is
within 1.0 point for both models.
"""

from __future__ import annotations

import json
from typing import Any

from queryforge.config import REPO, EvalConfig, data_dir, load_config
from queryforge.data.bird import database_path
from queryforge.evaluate.metric import Item, rerun_slow, score_all
from queryforge.runs import save_run, sha256_file

PUBLISHED = {"gpt-4": 47.80, "gpt-35-turbo": 38.00}
TOLERANCE = 1.0
MARK = "\t----- bird -----\t"


def main() -> None:
    data, config = data_dir(), load_config("eval", EvalConfig)
    folder = data / "metric_check"
    mini = json.loads((folder / "mini_dev_sqlite.json").read_text(encoding="utf-8"))
    dev = json.loads((data / "dev" / "dev.json").read_text(encoding="utf-8"))
    by_id = {r["question_id"]: r["SQL"] for r in dev}
    golds = {
        "mini_dev_2025-07-04": [r["SQL"] for r in mini],
        "dev_20240627": [by_id[r["question_id"]] for r in mini],
    }
    scores: dict[str, dict[str, Any]] = {version: {} for version in golds}
    files = {}
    for model in PUBLISHED:
        path = folder / f"predict_{model}_sqlite.json"
        preds = json.loads(path.read_text(encoding="utf-8"))
        files[path.name] = sha256_file(path)
        names = [preds[str(i)].rsplit(MARK, 1)[1] for i in range(len(mini))]
        assert names == [r["db_id"] for r in mini], "prediction order does not match mini-dev"
        for version, gold in golds.items():
            items = [
                Item(
                    str(r["question_id"]),
                    database_path(data / "dev" / "dev_databases", r["db_id"]),
                    gold[i],
                    preds[str(i)].rsplit(MARK, 1)[0],
                )
                for i, r in enumerate(mini)
            ]
            first = score_all(items, config.timeout_s, config.workers)
            verdicts, slow = rerun_slow(items, first, config.timeout_s, config.slow_s)
            correct = sum(v.correct for v in verdicts)
            scores[version][model] = {
                "ex": 100.0 * correct / len(verdicts),
                "published": PUBLISHED[model],
                "correct": correct,
                "n": len(verdicts),
                "timeouts": sum(v.status == "timeout" for v in verdicts),
                "rerun_alone": len(slow),
            }
            print(version, model, scores[version][model], flush=True)
    passing = [
        v for v, by_model in scores.items()
        if all(abs(s["ex"] - s["published"]) <= TOLERANCE for s in by_model.values())
    ]
    result = {
        "passed": bool(passing),
        "passing_gold_versions": passing,
        "tolerance": TOLERANCE,
        "scores": scores,
        "prediction_files": files,
        "same_gold_in_both": sum(a == b for a, b in zip(*golds.values())),
    }
    (REPO / "reports" / "metric_check.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    save_run("metric_check", config.model_dump(), 0, result)
    print("passed" if passing else "FAILED", passing)


if __name__ == "__main__":
    main()
