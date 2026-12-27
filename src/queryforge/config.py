"""Paths and YAML config loading."""

from __future__ import annotations

import os
from pathlib import Path

import yaml
from pydantic import BaseModel, ConfigDict

REPO = Path(__file__).resolve().parents[2]


class Strict(BaseModel):
    """Base for config models: unknown keys are errors."""

    model_config = ConfigDict(extra="forbid", frozen=True)


def data_dir() -> Path:
    """Data lives in data/, which git ignores; QUERYFORGE_DATA overrides the default."""
    override = os.environ.get("QUERYFORGE_DATA")
    return Path(override) if override else REPO / "data"


def load_config[ModelT: BaseModel](name: str, model: type[ModelT]) -> ModelT:
    text = (REPO / "configs" / f"{name}.yaml").read_text(encoding="utf-8")
    return model.model_validate(yaml.safe_load(text))


class EvalConfig(Strict):
    timeout_s: float = 30.0
    workers: int = 2
    slow_s: float = 10.0


class DataConfig(Strict):
    seed: int = 17
    val_databases: tuple[str, ...]
    val_min_databases: int = 3
    val_min_questions: int = 300
    val_sample_size: int = 300
    min_gold_pass: float = 0.95
    gold_timeout_s: float = 30.0


class AlteredConfig(Strict):
    seed: int = 17
    kinds: tuple[str, ...] = ("thin", "shuffle", "nearmiss")
    row_cap: int = 20_000
    keep_fraction: float = 0.6
    change_fraction: float = 0.1
    max_total_mb: int = 500
    max_copy_mb: int = 80  # a bigger copy is rebuilt with a lower row cap
    leaf_row_caps: dict[str, int] = {}  # per database, for tables nothing points to
    timeout_s: float = 5.0
