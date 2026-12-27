"""Reward tasks for a set of examples."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from queryforge.data.conversations import Example, SchemaStore, hide
from queryforge.train.rewards import Task


def altered_copies(data: Path, split: str, db_id: str) -> dict[str, Path]:
    folder = data / "altered" / split / db_id
    return {p.stem: p for p in sorted(folder.glob("*.sqlite"))}


def make_tasks(examples: Sequence[Example], store: SchemaStore, data: Path, split: str) -> dict[str, Task]:
    tasks = {}
    for e in examples:
        if not e.answerable:
            tasks[e.id] = Task(e.id, False)
            continue
        tasks[e.id] = Task(
            e.id,
            True,
            e.gold_sql,
            store.path(e.db_id),
            altered_copies(data, split, e.db_id),
            hide(store.get(e.db_id), e.hidden),
        )
    return tasks
