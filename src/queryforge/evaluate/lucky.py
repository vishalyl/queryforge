"""Compare predicted and gold SQL on the original database and on every altered copy."""

from __future__ import annotations

import sqlite3
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from queryforge.evaluate.metric import Rows, official_connection, rows_match
from queryforge.sql.authorizer import SqlRejected, authorizer
from queryforge.sql.runner import SqlTimeout, connect_readonly, deadline

_ERRORS = (SqlTimeout, SqlRejected, sqlite3.Error, sqlite3.Warning, OverflowError, MemoryError, ValueError)


@dataclass(frozen=True)
class LuckyVerdict:
    correct: bool  # EX on the original
    lucky: bool  # correct there, wrong on at least one informative copy
    informative: tuple[str, ...]
    failed: tuple[str, ...]

    @property
    def robust(self) -> bool:
        return self.correct and not self.lucky


def _gold_rows(path: Path, gold_sql: str, timeout_s: float, reverse: bool) -> Rows:
    conn = connect_readonly(path)
    try:
        if reverse:
            conn.execute("PRAGMA reverse_unordered_selects=ON")
        conn.set_authorizer(authorizer)
        with deadline(conn, timeout_s):
            return set(conn.execute(gold_sql).fetchall())
    finally:
        conn.close()


def informative_gold(path: Path, gold_sql: str, timeout_s: float) -> Rows | None:
    """Gold rows on a copy, or None when the copy cannot tell anything.

    Not informative: error, timeout, nothing or only NULL, or a result that depends on row order.
    """
    try:
        rows = _gold_rows(path, gold_sql, timeout_s, reverse=False)
        if not any(value is not None for row in rows for value in row):
            return None
        return rows if rows == _gold_rows(path, gold_sql, timeout_s, reverse=True) else None
    except _ERRORS:
        return None


def _matches(path: Path, pred_sql: str, gold: Rows, timeout_s: float) -> bool:
    try:
        conn = official_connection(path)
        try:
            with deadline(conn, timeout_s):
                return rows_match(conn, pred_sql, gold)
        finally:
            conn.close()
    except _ERRORS:
        return False


def score_lucky(
    original: Path, copies: Mapping[str, Path], gold_sql: str, pred_sql: str, timeout_s: float = 5.0
) -> LuckyVerdict:
    try:
        gold = _gold_rows(original, gold_sql, timeout_s, reverse=False)
    except _ERRORS:
        return LuckyVerdict(False, False, (), ())
    correct = _matches(original, pred_sql, gold, timeout_s)
    informative, failed = [], []
    for kind, path in copies.items() if correct else ():
        expected = informative_gold(path, gold_sql, timeout_s)
        if expected is None:
            continue
        informative.append(kind)
        if not _matches(path, pred_sql, expected, timeout_s):
            failed.append(kind)
    return LuckyVerdict(correct, bool(failed), tuple(informative), tuple(failed))


def summarise_lucky(verdicts: Sequence[LuckyVerdict]) -> dict[str, Any]:
    """Robust EX and lucky rate, with coverage: without it the lucky rate misleads."""
    n, correct = len(verdicts), sum(v.correct for v in verdicts)
    lucky = sum(v.lucky for v in verdicts)
    covered = sum(v.correct and bool(v.informative) for v in verdicts)
    return {
        "n": n,
        "correct": correct,
        "lucky": lucky,
        "covered": covered,
        "ex": 100.0 * correct / n if n else None,
        "robust_ex": 100.0 * (correct - lucky) / n if n else None,
        "lucky_rate": 100.0 * lucky / correct if correct else None,
        "coverage": 100.0 * covered / correct if correct else None,
    }
