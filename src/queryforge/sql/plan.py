"""SQLite's own plan for a query (EXPLAIN QUERY PLAN), with table aliases resolved."""

from __future__ import annotations

import re
import sqlite3
from dataclasses import dataclass
from pathlib import Path

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError

from queryforge.sql.execute import SqlError, SqlTimeout, connect_readonly, deadline
from queryforge.sql.guard import authorizer, check_select

_ACCESS = re.compile(r"^(SCAN|SEARCH)\s+(\S+)(?:\s+AS\s+(\S+))?")
_INDEX = re.compile(r"USING (?:COVERING |AUTOMATIC |PARTIAL )*(?:INDEX (\S+)|(INTEGER PRIMARY KEY|PRIMARY KEY))")


@dataclass(frozen=True)
class PlanStep:
    id: int
    parent: int
    detail: str
    table: str | None
    access: str  # scan | search | other
    index: str | None


def table_aliases(sql: str) -> dict[str, str]:
    """alias or name (lower case) -> table name as written."""
    try:
        tree = sqlglot.parse_one(sql, read="sqlite")
    except (SqlglotError, RecursionError):
        return {}
    found: dict[str, str] = {}
    for table in tree.find_all(exp.Table):
        found[table.alias_or_name.lower()] = table.name
        found.setdefault(table.name.lower(), table.name)
    return found


def _step(row: tuple[int, int, int, str], aliases: dict[str, str]) -> PlanStep:
    step_id, parent, _, detail = row
    table, access, index = None, "other", None
    match = _ACCESS.match(detail)
    if match:
        access = match.group(1).lower()
        table = aliases.get((match.group(3) or match.group(2)).lower())
        used = _INDEX.search(detail)
        index = (used.group(1) or used.group(2)) if used else None
    return PlanStep(step_id, parent, detail, table, access, index)


def explain(path: Path, sql: str, timeout_s: float = 2.0) -> list[PlanStep]:
    check_select(sql)
    conn = connect_readonly(path)
    try:
        conn.set_authorizer(authorizer)
        with deadline(conn, timeout_s):
            rows = conn.execute(f"EXPLAIN QUERY PLAN {sql}").fetchall()
    except SqlTimeout:
        return []
    except (sqlite3.Error, sqlite3.Warning) as error:
        raise SqlError(str(error)) from error
    finally:
        conn.close()
    aliases = table_aliases(sql)
    return [_step(row, aliases) for row in rows]
