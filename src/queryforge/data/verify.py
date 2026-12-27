"""Record which BIRD training databases have arrived and pass the acceptance checks."""

from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from queryforge.config import DataConfig
from queryforge.data.bird import Question, database_path
from queryforge.data.schema import connect_for_schema, quote, table_names
from queryforge.evaluate.metric import Item, score_all
from queryforge.runs import sha256_file

SOURCE = "official train.zip stream"
URL = "https://bird-bench.oss-cn-beijing.aliyuncs.com/train.zip"


def logged_databases(log: Path) -> dict[str, bool]:
    """db -> kept, from the extractor's log. A half-written last line is ignored."""
    kept: dict[str, bool] = {}
    for line in log.read_text(encoding="utf-8").splitlines() if log.is_file() else []:
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if "db" in entry:
            kept[entry["db"]] = bool(entry.get("kept"))
    return kept


def arrived(root: Path, log: Mapping[str, bool]) -> list[str]:
    """Databases whose .sqlite file is complete. *.part files are never looked at."""
    if not root.is_dir():
        return []
    names = []
    for folder in sorted(p for p in root.iterdir() if p.is_dir()):
        path = database_path(root, folder.name)
        unfinished = path.with_name(path.name + ".part").exists()
        if path.is_file() and not unfinished and log.get(folder.name, True):
            names.append(folder.name)
    return names


def quick_check(path: Path) -> bool:
    try:
        conn = connect_for_schema(path)
        try:
            return bool(conn.execute("PRAGMA quick_check(1)").fetchone()[0] == "ok")
        finally:
            conn.close()
    except sqlite3.Error:
        return False


def matches_tables_json(path: Path, entry: Mapping[str, Any]) -> list[str]:
    """Official tables and columns that are missing from the file."""
    conn = connect_for_schema(path)
    try:
        found = {
            (t.lower(), row[1].lower())
            for t in table_names(conn)
            for row in conn.execute(f"PRAGMA table_info({quote(t)})")
        }
    finally:
        conn.close()
    tables = entry["table_names_original"]
    wanted = [(tables[t], c) for t, c in entry["column_names_original"] if t >= 0]
    return [f"{t}.{c}" for t, c in wanted if (t.lower(), c.lower()) not in found]


def gold_pass(path: Path, questions: Sequence[Question], timeout_s: float, workers: int) -> float | None:
    items = [Item(q.id, path, q.gold_sql, q.gold_sql) for q in questions]
    if not items:
        return None
    verdicts = score_all(items, timeout_s, workers)
    return sum(v.correct for v in verdicts) / len(verdicts)


def check_database(
    path: Path, entry: Mapping[str, Any] | None, questions: Sequence[Question], config: DataConfig
) -> dict[str, Any]:
    record: dict[str, Any] = {
        "source": SOURCE,
        "revision": None,
        "url": URL,
        "bytes": path.stat().st_size,
        "mtime_ns": path.stat().st_mtime_ns,
        "sha256": sha256_file(path),
        "questions": len(questions),
        "quick_check": quick_check(path),
        "missing_from_file": [],
        "gold_pass_rate": None,
    }
    if record["quick_check"]:
        record["missing_from_file"] = matches_tables_json(path, entry) if entry else ["no official entry"]
        record["gold_pass_rate"] = gold_pass(path, questions, config.gold_timeout_s, workers=2)
    rate = record["gold_pass_rate"]
    record["accepted"] = bool(
        record["quick_check"] and not record["missing_from_file"] and rate and rate >= config.min_gold_pass
    )
    return record


def record_arrivals(data: Path, questions: Sequence[Question], config: DataConfig) -> dict[str, Any]:
    """Check new or changed files and write subset.json. Unchanged files keep their record."""
    root, output = data / "train_databases", data / "subset.json"
    old = json.loads(output.read_text(encoding="utf-8"))["databases"] if output.is_file() else {}
    official = {e["db_id"]: e for e in json.loads((data / "train_tables.json").read_text(encoding="utf-8"))}
    by_db: dict[str, list[Question]] = defaultdict(list)
    for question in questions:
        by_db[question.db_id].append(question)
    records = {}
    for name in arrived(root, logged_databases(data / "train_extract.jsonl")):
        path = database_path(root, name)
        stat = path.stat()
        previous = old.get(name)
        seen = (stat.st_size, stat.st_mtime_ns, len(by_db[name]))
        if previous and (previous["bytes"], previous["mtime_ns"], previous["questions"]) == seen:
            records[name] = previous
        else:
            records[name] = check_database(path, official.get(name), by_db[name], config)
        print(
            f"{name}: accepted={records[name]['accepted']} gold={records[name]['gold_pass_rate']}", flush=True
        )
    subset = {"databases": records}
    output.write_text(json.dumps(subset, indent=2) + "\n", encoding="utf-8")
    return subset
