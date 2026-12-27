"""Pick a chart for a result. Deterministic rules; the table is always available."""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from queryforge.sql.execute import Cell

_DATE = re.compile(r"^\d{4}([-/]\d{1,2}([-/]\d{1,2})?([ T].*)?)?$|^\d{6}$")
_TIME_NAME = re.compile(r"(year|date|month|day)", re.IGNORECASE)


@dataclass(frozen=True)
class ChartSpec:
    type: str  # number | bar | line | scatter | table
    x: str | None
    y: list[str]
    sort: str
    reason: str


def column_type(name: str, values: Sequence[Cell]) -> str:
    """number | text | date | null"""
    present = [v for v in values if v is not None]
    if not present:
        return "null"
    if all(isinstance(v, int | float) for v in present):
        years = all(isinstance(v, int) and 1800 <= v <= 2100 for v in present)
        return "date" if years and _TIME_NAME.search(name) else "number"
    if all(isinstance(v, str) and _DATE.match(v) for v in present):
        return "date"
    return "text"


def choose(columns: Sequence[str], rows: Sequence[Sequence[Cell]]) -> ChartSpec:
    types = [column_type(n, [r[i] for r in rows]) for i, n in enumerate(columns)]
    numbers = [n for n, t in zip(columns, types) if t == "number"]
    dates = [n for n, t in zip(columns, types) if t == "date"]
    texts = [n for n, t in zip(columns, types) if t == "text"]

    def spec(kind: str, x: str | None, y: list[str], reason: str) -> ChartSpec:
        return ChartSpec(kind, x, y, "as_returned", reason)

    if len(rows) == 1 and len(numbers) == len(columns) and 1 <= len(columns) <= 2:
        return spec("number", None, numbers, "one row of numbers")
    if len(rows) > 1 and len(dates) == 1 and numbers and not texts:
        return spec("line", dates[0], numbers, "numbers over dates or years")
    if 2 <= len(rows) <= 30 and len(texts) == 1 and numbers and not dates:
        return spec("bar", texts[0], numbers, "numbers for a few named items")
    if len(rows) > 10 and len(numbers) == 2 and len(columns) == 2:
        return spec("scatter", numbers[0], [numbers[1]], "two numbers across many rows")
    return spec("table", None, [], "no chart suits these columns")
