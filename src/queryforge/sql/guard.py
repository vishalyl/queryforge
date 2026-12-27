"""The static one-SELECT check, run in the parent. The authorizer lives in sql/authorizer.py."""

from __future__ import annotations

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError

from queryforge.sql.authorizer import ALLOWED_FUNCTIONS, SqlRejected, authorizer

__all__ = ["ALLOWED_FUNCTIONS", "MAX_SQL_CHARS", "SqlRejected", "authorizer", "check_select"]

MAX_SQL_CHARS = 20_000


def check_select(sql: str) -> None:
    """Raise SqlRejected unless the text parses as exactly one SELECT (WITH ... SELECT included)."""
    if len(sql) > MAX_SQL_CHARS:
        raise SqlRejected(f"query is longer than {MAX_SQL_CHARS} characters")
    if "\x00" in sql:
        raise SqlRejected("query contains a NUL character")
    try:
        statements = [s for s in sqlglot.parse(sql, read="sqlite") if s and not isinstance(s, exp.Semicolon)]
    except (SqlglotError, RecursionError) as error:
        raise SqlRejected(f"cannot parse the query: {str(error)[:200]}") from error
    if len(statements) != 1:
        raise SqlRejected(f"expected one statement, found {len(statements)}")
    _require_query(statements[0])


def _require_query(statement: exp.Expr) -> None:
    node = statement
    while isinstance(node, exp.Subquery):
        node = node.this
    if not isinstance(node, exp.Select | exp.SetOperation):
        raise SqlRejected(f"only SELECT is allowed, got {node.key.upper()}")
    writes = (exp.Insert, exp.Update, exp.Delete, exp.Create, exp.Drop, exp.Alter, exp.Pragma)
    if statement.find(*writes):
        raise SqlRejected("the query contains a write or PRAGMA")
