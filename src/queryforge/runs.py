"""Saved run records: every reported number comes from one of these."""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from collections.abc import Iterable, Mapping
from datetime import datetime
from pathlib import Path
from typing import Any

from queryforge.config import REPO


def sha256_file(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def git_commit() -> str:
    """Current commit, marked '-dirty' when the code differs from it."""

    def git(*args: str) -> str:
        return subprocess.run(["git", "-C", str(REPO), *args], capture_output=True, text=True).stdout.strip()

    head = git("rev-parse", "HEAD") or "none"
    dirty = git("status", "--porcelain", "--", "src", "scripts", "configs", "pyproject.toml")
    return f"{head}-dirty" if dirty else head


def write_jsonl(path: Path, rows: Iterable[Mapping[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")


def save_run(name: str, config: Mapping[str, Any], seed: int, results: Mapping[str, Any]) -> Path:
    """Write reports/runs/<name>.json and return its path."""
    path = REPO / "reports" / "runs" / f"{name}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    record = {
        "run": name,
        "command": " ".join([Path(sys.argv[0]).name, *sys.argv[1:]]),
        "config": dict(config),
        "seed": seed,
        "git_commit": git_commit(),
        "time": datetime.now().astimezone().isoformat(timespec="seconds"),
        "output_path": str(path),
        "results": dict(results),
    }
    path.write_text(json.dumps(record, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return path
