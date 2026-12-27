"""Split training databases into train and validation, by database."""

from __future__ import annotations

import random
import re
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from queryforge.config import DataConfig
from queryforge.data.bird import Question


@dataclass(frozen=True)
class Split:
    train: tuple[str, ...]
    val: tuple[str, ...]
    val_sample: tuple[str, ...]  # question ids, "val300"


def family(db_id: str) -> str:
    """Sibling databases share a family: movie_3 and movies_4, food_inspection and _2."""
    return re.sub(r"s$", "", re.split(r"[_\d]", db_id.lower())[0])


def _validation(records: Mapping[str, Any], config: DataConfig) -> list[str]:
    """The planned databases; if too few arrived, add the smallest ones without siblings."""
    chosen = [db for db in config.val_databases if db in records]
    if len(chosen) >= config.val_min_databases:
        return chosen
    families = [family(db) for db in records]
    spare = sorted(
        (db for db in records if db not in chosen and families.count(family(db)) == 1),
        key=lambda db: (records[db]["bytes"], db),
    )
    total = sum(records[db]["questions"] for db in chosen)
    for db in spare:
        if total >= config.val_min_questions:
            break
        chosen.append(db)
        total += records[db]["questions"]
    return chosen


def _stratified(groups: Mapping[str, Sequence[str]], size: int, seed: int) -> list[str]:
    """`size` ids, each database in proportion (largest remainder)."""
    total = sum(map(len, groups.values()))
    if total <= size:
        return sorted(i for ids in groups.values() for i in ids)
    shares = {db: size * len(ids) / total for db, ids in groups.items()}
    counts = {db: int(share) for db, share in shares.items()}
    by_remainder = sorted(shares, key=lambda db: (counts[db] - shares[db], db))
    for db in by_remainder[: size - sum(counts.values())]:
        counts[db] += 1
    picked: list[str] = []
    for db in sorted(groups):
        picked += random.Random(f"{seed}:{db}").sample(sorted(groups[db]), counts[db])
    return sorted(picked)


def make_split(
    subset: Mapping[str, Any],
    questions: Sequence[Question],
    dev_databases: Collection[str],
    config: DataConfig,
) -> Split:
    """Only accepted databases take part; anything that is a dev database is left out."""
    dev = {db.lower() for db in dev_databases}
    records = {db: r for db, r in subset["databases"].items() if r["accepted"] and db.lower() not in dev}
    val = _validation(records, config)
    train = sorted(db for db in records if db not in val)
    groups = {db: [q.id for q in questions if q.db_id == db] for db in val}
    sample = _stratified(groups, config.val_sample_size, config.seed)
    return Split(tuple(train), tuple(sorted(val)), tuple(sample))
