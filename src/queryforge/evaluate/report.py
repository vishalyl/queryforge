"""Score saved generations on the CPU: EX, robust EX, lucky rate, refusals, bootstrap intervals."""

from __future__ import annotations

import argparse
import queue
import random
from collections.abc import Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from queryforge.config import REPO, EvalConfig, data_dir, load_config
from queryforge.data.conversations import SchemaStore
from queryforge.data.sets import example_from_row
from queryforge.evaluate.generate import parse_output, read_rows
from queryforge.evaluate.lucky import LuckyVerdict, score_lucky, summarise_lucky
from queryforge.evaluate.metric import Item, rerun_slow, score_all
from queryforge.runs import save_run, sha256_file, write_jsonl
from queryforge.sql.guard import SqlRejected, check_select
from queryforge.sql.worker import Worker, WorkerCrashed, WorkerTimeout
from queryforge.train.tasks import altered_copies

RESAMPLES, SEED, WORKERS = 10_000, 17, 2
LUCKY_TIMEOUT_S = 5.0


def bootstrap(values: Sequence[float], resamples: int = RESAMPLES, seed: int = SEED) -> tuple[float, float]:
    """95% percentile interval of the mean, in the units of `values`."""
    if not values:
        return (0.0, 0.0)
    rng = random.Random(seed)
    n = len(values)
    means = sorted(sum(rng.choices(values, k=n)) / n for _ in range(resamples))
    return means[int(0.025 * resamples)], means[int(0.975 * resamples) - 1]


def percent_ci(flags: Sequence[bool]) -> dict[str, Any]:
    n = len(flags)
    if not n:
        return {"n": 0, "value": None, "ci95": None}
    low, high = bootstrap([100.0 * f for f in flags])
    return {"n": n, "value": 100.0 * sum(flags) / n, "ci95": [round(low, 2), round(high, 2)]}


def paired_difference(a: Mapping[str, bool], b: Mapping[str, bool]) -> dict[str, Any]:
    """b minus a in points, on the questions both runs answered."""
    ids = sorted(set(a) & set(b))
    deltas = [100.0 * (b[i] - a[i]) for i in ids]
    low, high = bootstrap(deltas)
    return {
        "n": len(ids),
        "difference": sum(deltas) / len(deltas) if deltas else None,
        "ci95": [round(low, 2), round(high, 2)],
        "measurable": bool(deltas) and (low > 0 or high < 0),
    }


def _lucky_all(jobs: Sequence[tuple[Any, ...]]) -> list[LuckyVerdict]:
    idle: queue.SimpleQueue[Worker] = queue.SimpleQueue()
    pool = [Worker() for _ in range(WORKERS)]
    for worker in pool:
        idle.put(worker)

    def one(job: tuple[Any, ...]) -> LuckyVerdict:
        worker = idle.get()
        try:
            verdict = worker.call(score_lucky, job, LUCKY_TIMEOUT_S * 8)
            assert isinstance(verdict, LuckyVerdict)
            return verdict
        except (WorkerTimeout, WorkerCrashed):
            return LuckyVerdict(True, False, (), ())  # already correct on the original
        finally:
            idle.put(worker)

    try:
        with ThreadPoolExecutor(WORKERS) as threads:
            return list(threads.map(one, jobs))
    finally:
        for worker in pool:
            worker.kill()


def _is_select(sql: str) -> bool:
    try:
        check_select(sql)
    except SqlRejected:
        return False
    return True


def score_rows(
    rows: Sequence[dict[str, Any]], store: SchemaStore, data: Path, split: str, config: EvalConfig
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Per-question records, and the slow queries that were rerun alone."""
    records: list[dict[str, Any]] = []
    items: list[Item] = []
    for row in rows:
        example, answer = example_from_row(row), parse_output(row["output"])
        records.append(
            {
                "id": example.id,
                "db_id": example.db_id,
                "difficulty": example.difficulty,
                "answerable": example.answerable,
                "refusal_kind": example.refusal_kind,
                "refused": answer.refused,
                "named_missing": bool(
                    answer.missing and example.missing and _names(example.missing, answer.missing)
                ),
                "sql": answer.sql,
                "correct": False,
                "lucky": False,
                "informative": [],
                "status": "refused" if answer.refused else "unanswerable",
            }
        )
        if example.answerable and not answer.refused:
            assert example.gold_sql is not None
            sql = answer.sql if _is_select(answer.sql) else ""
            path = store.path(example.db_id)
            items.append(Item(example.id, path, example.gold_sql, sql, example.difficulty))
    first = score_all(items, config.timeout_s, WORKERS)
    verdicts, slow = rerun_slow(items, first, config.timeout_s, config.slow_s)
    by_id = {r["id"]: r for r in records}
    for item, verdict in zip(items, verdicts):
        by_id[item.id].update(correct=verdict.correct, status=verdict.status, error=verdict.error)
    right = [(i, v) for i, v in zip(items, verdicts) if v.correct]
    jobs = [
        (i.db_path, altered_copies(data, split, by_id[i.id]["db_id"]), i.gold_sql, i.pred_sql, LUCKY_TIMEOUT_S)
        for i, _ in right
    ]
    for (item, _), lucky in zip(right, _lucky_all(jobs)):
        by_id[item.id].update(lucky=lucky.lucky, informative=list(lucky.informative))
    return records, slow


def _names(missing: str, said: str) -> bool:
    """The refusal names the hidden item (its column or table name)."""
    wanted = missing.split(".")[-1].lower()
    return wanted in said.lower()


def summarise_records(records: Sequence[dict[str, Any]]) -> dict[str, Any]:
    answerable = [r for r in records if r["answerable"]]
    refusals = [r for r in records if not r["answerable"]]
    out: dict[str, Any] = {"n": len(records), "answerable": len(answerable), "unanswerable": len(refusals)}
    if answerable:
        out["ex"] = percent_ci([r["correct"] for r in answerable])
        out["robust_ex"] = percent_ci([r["correct"] and not r["lucky"] for r in answerable])
        lucky = summarise_lucky(
            [LuckyVerdict(r["correct"], r["lucky"], tuple(r["informative"]), ()) for r in answerable]
        )
        out["lucky_rate"], out["coverage"] = lucky["lucky_rate"], lucky["coverage"]
        levels = sorted({r["difficulty"] for r in answerable if r["difficulty"]})
        out["by_difficulty"] = {
            level: percent_ci([r["correct"] for r in answerable if r["difficulty"] == level])
            for level in levels
        }
        ran = [r["status"] in ("ok", "wrong") for r in answerable]
        out["executable"] = percent_ci(ran)
        out["false_refusals"] = percent_ci([r["refused"] for r in answerable])
        out["statuses"] = {
            s: sum(r["status"] == s for r in answerable) for s in sorted({r["status"] for r in answerable})
        }
    if refusals:
        out["refusal_recall"] = percent_ci([r["refused"] for r in refusals])
        out["named_missing"] = percent_ci([r["named_missing"] for r in refusals if r["refused"]])
    return out


def score_run(run: str, split: str) -> Path:
    """reports/preds/<run>.gen.jsonl -> preds/<run>.jsonl and runs/score_<run>.json."""
    data = data_dir()
    source = REPO / "reports" / "preds" / f"{run}.gen.jsonl"
    config = load_config("eval", EvalConfig)
    records, slow = score_rows(read_rows(source), SchemaStore.bird(data), data, split, config)
    verdicts = REPO / "reports" / "preds" / f"{run}.jsonl"
    write_jsonl(verdicts, records)
    altered = sorted(p.name for p in (data / "altered" / split).glob("*")) if (data / "altered").is_dir() else []
    return save_run(
        f"score_{run}",
        config.model_dump() | {"split": split, "bootstrap_resamples": RESAMPLES},
        SEED,
        summarise_records(records)
        | {
            "generations": str(source),
            "generations_sha256": sha256_file(source),
            "verdicts_path": str(verdicts),
            "altered_databases": altered,
            "slow": slow,
        },
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runs", nargs="+", help="e.g. base_dev base_val_refusal")
    args = parser.parse_args()
    for run in args.runs:
        split = "dev" if run.split("_", 1)[1].startswith("dev") else "val"
        path = score_run(run, split)
        print(path.read_text(encoding="utf-8")[:2500], "\n", path, flush=True)



if __name__ == "__main__":
    main()
