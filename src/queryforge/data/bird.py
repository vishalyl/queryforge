"""BIRD question files and database paths."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Question:
    id: str
    db_id: str
    question: str
    evidence: str
    gold_sql: str
    difficulty: str | None


def load_questions(path: Path, prefix: str) -> list[Question]:
    """Read dev.json or train.json. Ids are '<prefix>-<question_id or position>'."""
    records = json.loads(path.read_text(encoding="utf-8"))
    return [
        Question(
            id=f"{prefix}-{r['question_id']}" if "question_id" in r else f"{prefix}-{i:06d}",
            db_id=r["db_id"],
            question=r["question"],
            evidence=r.get("evidence") or "",
            gold_sql=r["SQL"],
            difficulty=r.get("difficulty"),
        )
        for i, r in enumerate(records)
    ]


def database_path(root: Path, db_id: str) -> Path:
    return root / db_id / f"{db_id}.sqlite"
