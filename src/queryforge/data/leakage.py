"""Checks that train, validation and dev share no database, file, question or (mostly) schema."""

from __future__ import annotations

import json
import re
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from queryforge.config import REPO, data_dir
from queryforge.data.conversations import Example, SchemaStore
from queryforge.data.sets import load_set
from queryforge.runs import save_run, sha256_file

TABLE_JACCARD = 0.5
QUESTION_JACCARD = 0.8
NGRAM = 5


@dataclass(frozen=True)
class SplitData:
    databases: Mapping[str, frozenset[str]]  # db_id -> table names, lower case
    examples: Sequence[Example]
    files: Mapping[str, str]  # db_id -> sha256


def normalise(text: str) -> str:
    return " ".join(re.sub(r"[^a-z0-9 ]+", " ", text.lower()).split())


def ngrams(text: str, n: int = NGRAM) -> frozenset[str]:
    text = normalise(text)
    return frozenset(text[i : i + n] for i in range(max(1, len(text) - n + 1)))


def jaccard(a: frozenset[str], b: frozenset[str]) -> float:
    return len(a & b) / len(a | b) if a | b else 0.0


def similar_questions(
    left: Sequence[Example], right: Sequence[Example], threshold: float = QUESTION_JACCARD
) -> list[tuple[str, str, float]]:
    """(left id, right id, Jaccard) for near-duplicate question texts, via an n-gram index."""
    grams = [ngrams(e.question) for e in right]
    index: dict[str, list[int]] = defaultdict(list)
    for number, found in enumerate(grams):
        for gram in found:
            index[gram].append(number)
    pairs = []
    for example in left:
        mine = ngrams(example.question)
        shared: dict[int, int] = defaultdict(int)
        for gram in mine:
            for number in index.get(gram, ()):
                shared[number] += 1
        for number, common in shared.items():
            score = common / (len(mine) + len(grams[number]) - common)
            if score > threshold:
                pairs.append((example.id, right[number].id, round(score, 3)))
    return sorted(pairs)


def check(splits: Mapping[str, SplitData]) -> dict[str, Any]:
    report: dict[str, Any] = {}
    names = list(splits)
    for i, a in enumerate(names):
        for b in names[i + 1 :]:
            left, right = splits[a], splits[b]
            texts = {normalise(e.question): e.id for e in right.examples}
            golds = {normalise(e.gold_sql or ""): e.id for e in right.examples if e.gold_sql}
            report[f"{a}|{b}"] = {
                "shared_databases": sorted(set(left.databases) & set(right.databases)),
                "shared_files": sorted(set(left.files.values()) & set(right.files.values())),
                "table_overlap": sorted(
                    (x, y, round(jaccard(s, t), 3))
                    for x, s in left.databases.items()
                    for y, t in right.databases.items()
                    if jaccard(s, t) > TABLE_JACCARD
                ),
                "exact_questions": sorted(
                    (e.id, texts[normalise(e.question)])
                    for e in left.examples
                    if normalise(e.question) in texts
                ),
                "similar_questions": similar_questions(left.examples, right.examples),
                "exact_gold_sql": sorted(
                    (e.id, golds[normalise(e.gold_sql)])
                    for e in left.examples
                    if e.gold_sql and normalise(e.gold_sql) in golds
                ),
            }
    return report


def training_drop_list(report: Mapping[str, Any]) -> list[str]:
    """Training questions to leave out: exact or near duplicates of a val or dev question."""
    drop: set[str] = set()
    for pair, found in report.items():
        if pair.startswith("train|"):
            drop |= {row[0] for row in found["exact_questions"]}
            drop |= {row[0] for row in found["similar_questions"]}
    return sorted(drop)


def _split_data(examples: Sequence[Example], store: SchemaStore) -> SplitData:
    databases = sorted({e.db_id for e in examples})
    return SplitData(
        {db: frozenset(t.name.lower() for t in store.get(db).tables) for db in databases},
        examples,
        {db: sha256_file(store.path(db)) for db in databases},
    )


def main() -> None:
    data = data_dir()
    store = SchemaStore.bird(data)
    splits = {name: _split_data(load_set(name, data), store) for name in ("train", "val", "dev")}
    report = check(splits)
    drop = training_drop_list(report)
    (data / "processed" / "drop_from_train.json").write_text(json.dumps(drop), encoding="utf-8")
    full = {"pairs": report, "dropped_from_train": drop, "thresholds": [TABLE_JACCARD, QUESTION_JACCARD]}
    out: Path = REPO / "reports" / "leakage.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(full, indent=1) + "\n", encoding="utf-8")
    counts = {pair: {k: len(v) for k, v in found.items()} for pair, found in report.items()}
    save_run("leakage", {"table_jaccard": TABLE_JACCARD, "question_jaccard": QUESTION_JACCARD}, 0,
             {"counts": counts, "dropped_from_train": len(drop), "report": str(out)})
    print(json.dumps(counts, indent=1), f"\ndropped from train: {len(drop)}")


if __name__ == "__main__":
    main()
