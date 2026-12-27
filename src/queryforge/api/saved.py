"""Saved model outputs from evaluation runs, and the example questions built on them."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from queryforge.api.schemas import ExampleInfo
from queryforge.config import REPO
from queryforge.evaluate.generate import read_rows

STAGES = ("grpo", "sft", "base")
DEMO_FILE = "demo_runs.json"  # written only by scripts/save_demo.py
SETS = ("dev", "val300", "val_refusal", "dev_refusal")
PER_DATABASE = 12
GARBLED = {"dev-937"}  # "AustChineseralian Grand Prix": a slip in the benchmark, not a question to offer


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


@dataclass
class Saved:
    row: dict[str, Any]
    run_id: str
    stage: str


class SavedRuns:
    def __init__(self, data: Path, reports: Path = REPO / "reports") -> None:
        self.data, self.preds = data, reports / "preds"
        self.demo = reports / DEMO_FILE
        self._cache: dict[Path, tuple[float, Any]] = {}
        self._lists: dict[tuple[str, str], tuple[tuple[float, ...], list[ExampleInfo]]] = {}

    def _load(self, path: Path, parse: Callable[[Path], Any], missing: Any) -> Any:
        """A parsed file, read again only when it changes."""
        if not path.is_file():
            return missing
        stamp = path.stat().st_mtime
        if path not in self._cache or self._cache[path][0] != stamp:
            self._cache[path] = (stamp, parse(path))
        return self._cache[path][1]

    def _rows(self, name: str) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = self._load(self.preds / name, read_rows, [])
        return rows

    def _row(self, name: str, example_id: str) -> dict[str, Any] | None:
        path = self.preds / name
        if not self._rows(name):
            return None
        key = path.with_name(name + "#ids")
        stamp = self._cache[path][0]
        if key not in self._cache or self._cache[key][0] != stamp:
            self._cache[key] = (stamp, {row["id"]: row for row in reversed(self._rows(name))})
        return self._cache[key][1].get(example_id)

    def _stamps(self) -> tuple[float, ...]:
        """Changes whenever a saved output appears or is rewritten."""
        files = sorted(self.preds.glob("*.jsonl")) + ([self.demo] if self.demo.is_file() else [])
        return tuple(f.stat().st_mtime for f in files)

    def _demo(self) -> dict[str, dict[str, Any]]:
        """stage -> id -> saved run, kept apart from the evaluation files."""
        stages: dict[str, dict[str, Any]] = self._load(
            self.demo, lambda p: _read_json(p)["stages"], {}
        )
        return stages

    def stages_of(self, example_id: str) -> list[str]:
        demo = self._demo()
        return [s for s in reversed(STAGES) if example_id in demo.get(s, {})]

    def find(self, example_id: str, stage: str, only: bool = False) -> Saved | None:
        """The output of `stage`, else of the latest stage that has one."""
        demo = self._demo()
        for candidate in (stage,) if only else (stage, *STAGES):
            if example_id in demo.get(candidate, {}):
                return Saved(demo[candidate][example_id], f"{candidate}_demo", candidate)
            for name in SETS:
                row = self._row(f"{candidate}_{name}.gen.jsonl", example_id)
                if row is not None:
                    return Saved(row, f"{candidate}_{name}", candidate)
        return None

    def reference_sql(self, database: str, example_id: str) -> str | None:
        """The benchmark's own SQL: saved with the demo answers, else in the dev questions."""
        if example_id.startswith("ref-"):  # cannot be answered: its SQL belongs to another database
            return None
        for runs in self._demo().values():
            run = runs.get(example_id)
            if run and run["db_id"] == database and run.get("gold_sql"):
                return str(run["gold_sql"])
        records: list[dict[str, Any]] = self._load(self.data / "dev" / "dev.json", _read_json, [])
        for record in records:
            if record["db_id"] == database and f"dev-{record['question_id']}" == example_id:
                return str(record["SQL"])
        return None

    def _wrong(self, stage: str, name: str) -> set[str]:
        wrong = {r["id"] for r in self._rows(f"{stage}_{name}.jsonl") if not r.get("correct", True)}
        # Where a demo run exists it is the one shown, so its own verdict counts: the same question can
        # get a different answer in the evaluation, which generates in other batches.
        demo = self._demo().get(stage, {})
        return (wrong - demo.keys()) | {key for key, run in demo.items() if run["verdict"] == "wrong"}

    def _questions(self, database: str) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        records: list[dict[str, Any]] = self._load(self.data / "dev" / "dev.json", _read_json, [])
        if records:
            rows = [
                {"id": f"dev-{r['question_id']}", "question": r["question"], "evidence": r.get("evidence", "")}
                for r in records
                if r["db_id"] == database
            ]
        for name in ("val300", "val_refusal", "dev_refusal"):
            path = self.data / "processed" / f"{name}.jsonl"
            rows += [r for r in self._load(path, read_rows, []) if r["db_id"] == database]
        return rows

    def examples(self, database: str, stage: str) -> list[ExampleInfo]:
        stamps = self._stamps()
        found = self._lists.get((database, stage))
        if found is None or found[0] != stamps:
            found = self._lists[(database, stage)] = (stamps, self._examples(database, stage))
        return found[1]

    def _examples(self, database: str, stage: str) -> list[ExampleInfo]:
        wrong = self._wrong(stage, "dev") | self._wrong(stage, "val300")
        picked: list[ExampleInfo] = []
        refusals: list[ExampleInfo] = []
        for row in self._questions(database):
            refusal = row.get("answerable") is False
            if row["id"] in GARBLED:
                continue
            if refusal and row.get("hidden"):
                continue  # these need a cut-down schema, which the app does not show
            saved = self.find(row["id"], stage) is not None
            kind = "refusal" if refusal else "model_wrong" if row["id"] in wrong else "answer"
            example = ExampleInfo(
                id=row["id"],
                question=row["question"],
                evidence=row.get("evidence") or "",
                kind=kind,  # type: ignore[arg-type]
                has_saved_run=saved,
                saved_stages=self.stages_of(row["id"]),
            )
            (refusals if refusal else picked).append(example)
        shown = {key for runs in self._demo().values() for key in runs}
        picked.sort(key=lambda e: (e.id not in shown, not e.has_saved_run))
        refusals.sort(key=lambda e: (e.id not in shown, not e.has_saved_run))
        return picked[: PER_DATABASE - min(3, len(refusals))] + refusals[:3]
