"""Named question sets. Built once into data/queryforge/processed/ and then only read."""

from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path
from typing import Any

from queryforge.config import REPO
from queryforge.data.bird import load_questions
from queryforge.data.conversations import Example, SchemaStore, from_question
from queryforge.data.refusals import build_refusals
from queryforge.runs import write_jsonl

SEED = 17
REFUSALS = {"val_refusal": ("val", 100), "dev_refusal": ("dev", 150)}


def example_from_row(row: dict[str, Any]) -> Example:
    fields = {k: v for k, v in row.items() if k in Example.__dataclass_fields__}
    fields["hidden"] = tuple(fields.get("hidden") or ())
    return Example(**fields)


def read_examples(path: Path) -> list[Example]:
    lines = path.read_text(encoding="utf-8").splitlines()
    return [example_from_row(json.loads(line)) for line in lines if line.strip()]


def _split(data: Path) -> dict[str, Any]:
    split: dict[str, Any] = json.loads((data / "processed" / "split.json").read_text(encoding="utf-8"))
    return split


def _filtered(data: Path, databases: list[str]) -> list[Example]:
    questions = load_questions(data / "bird23" / "train_filtered.json", "train")
    return [from_question(q) for q in questions if q.db_id in set(databases)]


def build_set(name: str, data: Path) -> list[Example]:
    if name == "dev":
        return [from_question(q) for q in load_questions(data / "dev" / "dev.json", "dev")]
    if name in ("handmade_refusal", "demo"):
        file = "handmade_refusal.jsonl" if name == "handmade_refusal" else "demo_questions.jsonl"
        return read_examples(REPO / "configs" / file)
    if name in ("train", "val"):
        return _filtered(data, _split(data)[name])
    if name == "val300":
        keep = set(_split(data)["val_sample"])
        return [e for e in _filtered(data, _split(data)["val"]) if e.id in keep]
    base, count = REFUSALS[name]
    return build_refusals(load_set(base, data), SchemaStore.bird(data), count, SEED)


def load_set(name: str, data: Path) -> list[Example]:
    """`dev` and the handmade set are read from their sources; the rest is frozen on first use."""
    if name in ("dev", "handmade_refusal", "demo"):
        return build_set(name, data)
    path = data / "processed" / f"{name}.jsonl"
    if not path.is_file():
        write_jsonl(path, (asdict(e) for e in build_set(name, data)))
    return read_examples(path)
