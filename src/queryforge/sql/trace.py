"""Row counts, joined row pairs, groups and sample rows for the scene.

The stages are logical: prefix queries built from the outermost SELECT (FROM, then each JOIN, WHERE,
GROUP BY, HAVING, LIMIT). Anything that cannot be measured within the budget is reported as null.
"""

from __future__ import annotations

import sqlite3
import time
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError

from queryforge.data.schema import Schema, quote
from queryforge.sql.execute import SqlError, SqlTimeout, _cell, connect_readonly, deadline
from queryforge.sql.guard import SqlRejected, authorizer, check_select
from queryforge.sql.parse import Clause, clauses, edge_id
from queryforge.sql.worker import Worker, WorkerCrashed, WorkerTimeout

BUDGET_S = 3.0
MAX_PAIRS, MAX_GROUPS, MAX_SAMPLES = 200, 24, 40
_FAILURES = (SqlTimeout, sqlite3.Error, sqlite3.Warning, OverflowError, MemoryError, ValueError)


@dataclass
class _Runner:
    """Runs queries against the shared time budget; None means not measured."""

    conn: sqlite3.Connection
    end: float

    def rows(self, sql: str, limit: int) -> list[tuple[Any, ...]] | None:
        left = self.end - time.monotonic()
        if left <= 0:
            return None
        try:
            with deadline(self.conn, left):
                return self.conn.execute(sql).fetchmany(limit)
        except _FAILURES:
            return None

    def count(self, query: exp.Expr) -> int | None:
        found = self.rows(f"SELECT count(*) FROM ({query.sql('sqlite')})", 1)
        return int(found[0][0]) if found else None


@dataclass
class _Query:
    """The outermost SELECT and the parts needed to rebuild prefixes of it."""

    select: exp.Select
    with_: exp.Expr | None
    complete: bool
    joins: list[exp.Join] = field(default_factory=list)

    def prefix(self, joins: int, where: bool = False, group: bool = False, having: bool = False,
               columns: Sequence[exp.Expr] | None = None) -> exp.Select:
        query = exp.Select()
        if columns is None:
            columns = self.select.expressions if group else [exp.Literal.number(1)]
        query.set("expressions", [c.copy() for c in columns])
        for key in ("from_", "from"):
            if self.select.args.get(key) is not None:
                query.set(key, self.select.args[key].copy())
        query.set("joins", [j.copy() for j in self.joins[:joins]])
        for wanted, key in ((where, "where"), (group, "group"), (having, "having")):
            if wanted and self.select.args.get(key) is not None:
                query.set(key, self.select.args[key].copy())
        if self.with_ is not None:
            query.set("with_" if "with_" in exp.Select.arg_types else "with", self.with_.copy())
        return query

    @property
    def source(self) -> exp.Expr | None:
        node = self.select.args.get("from_") or self.select.args.get("from")
        return node.this if node is not None else None


def _outer(sql: str) -> _Query:
    tree = sqlglot.parse_one(sql, read="sqlite")
    with_ = tree.args.get("with_") or tree.args.get("with")
    complete = with_ is None
    while not isinstance(tree, exp.Select):
        complete = False
        tree = tree.this
    query = _Query(tree, with_, complete, list(tree.args.get("joins") or []))
    nested = any(node is not tree for node in tree.find_all(exp.Select))
    query.complete = query.complete and not nested
    return query


def _group_keys(query: _Query) -> list[exp.Expr]:
    """GROUP BY expressions, with ordinals and output aliases replaced by what they stand for."""
    group = query.select.args.get("group")
    outputs = query.select.expressions
    aliases = {e.alias.lower(): e.this for e in outputs if isinstance(e, exp.Alias)}
    keys = []
    for key in group.expressions if group is not None else []:
        if isinstance(key, exp.Literal) and key.is_int and 0 < int(key.this) <= len(outputs):
            key = outputs[int(key.this) - 1].unalias()
        elif isinstance(key, exp.Column) and not key.table:
            key = aliases.get(key.name.lower(), key)
        keys.append(key)
    return keys


@dataclass
class _Stages:
    by_kind: dict[str, list[str]]
    stages: list[dict[str, Any]] = field(default_factory=list)
    current: int | None = None

    def add(self, kind: str, rows_out: int | None, nth: int = 0, rows_in: int | None = None) -> None:
        ids = self.by_kind.get(kind, [])
        if nth >= len(ids):
            return
        before = self.current if rows_in is None else rows_in
        self.stages.append(
            {"clause_id": ids[nth], "kind": kind, "rows_in": before, "rows_out": rows_out,
             "exact": rows_out is not None}
        )
        self.current = rows_out


def _count_stages(run: _Runner, query: _Query, out: _Stages) -> None:
    select, total = query.select, len(query.joins)
    first = run.count(query.prefix(0))
    out.add("from", first, rows_in=first)
    for index in range(total):
        out.add("join", run.count(query.prefix(index + 1)), index)
    if select.args.get("where") is not None:
        out.add("where", run.count(query.prefix(total, where=True)))
    grouped = select.args.get("group") is not None
    if grouped:
        out.add("group", run.count(query.prefix(total, where=True, group=True)))
        if select.args.get("having") is not None:
            out.add("having", run.count(query.prefix(total, where=True, group=True, having=True)))
    full = select.copy()
    for key in ("limit", "offset", "order"):
        full.set(key, None)
    if query.with_ is not None:
        full.set("with_" if "with_" in exp.Select.arg_types else "with", query.with_.copy())
    result = run.count(full)
    out.add("select", result)
    out.add("order", out.current)
    if select.args.get("limit") is not None:
        limited = select.copy()
        if query.with_ is not None:
            limited.set("with_" if "with_" in exp.Select.arg_types else "with", query.with_.copy())
        out.add("limit", run.count(limited))


def _table_of(node: exp.Expr | None, schema: Schema) -> tuple[str, str] | None:
    """(alias used in the query, real table name) for a plain table source."""
    if not isinstance(node, exp.Table):
        return None
    real = {t.name.lower(): t.name for t in schema.tables}.get(node.name.lower())
    return (node.alias_or_name, real) if real else None


def _join_partner(join: exp.Join, earlier: list[tuple[str, str]], schema: Schema) -> tuple[str, str] | None:
    """The earlier table that the ON condition refers to, else the previous table."""
    condition = join.args.get("on")
    if condition is not None:
        for column in condition.find_all(exp.Column):
            for alias, real in earlier:
                if column.table.lower() == alias.lower():
                    return alias, real
    return earlier[-1] if earlier else None


def _edge(a: str, b: str, schema: Schema, columns: set[str]) -> str | None:
    for index, key in enumerate(schema.foreign_keys):
        if {key.table, key.ref_table} == {a, b}:
            ends = [f"{key.table}.{c}" for c in key.columns]
            ends += [f"{key.ref_table}.{c}" for c in key.ref_columns]
            if columns.issuperset(ends):
                return edge_id(index)
    return None


def _joins(run: _Runner, query: _Query, schema: Schema, found: list[Clause]) -> list[dict[str, Any]]:
    first = _table_of(query.source, schema)
    earlier = [first] if first else []
    out = []
    join_clauses = [c for c in found if c.kind == "join"]
    for index, join in enumerate(query.joins):
        right = _table_of(join.this, schema)
        if right is None or index >= len(join_clauses):
            continue
        left = _join_partner(join, earlier, schema)
        earlier.append(right)
        if left is None:
            continue
        ids = [exp.column("rowid", table=exp.to_identifier(a, quoted=True)) for a, _ in (left, right)]
        pairs = run.rows(query.prefix(index + 1, columns=ids).sql("sqlite"), MAX_PAIRS)
        clause = join_clauses[index]
        out.append(
            {"clause_id": clause.id, "edge_id": _edge(left[1], right[1], schema, set(clause.columns)),
             "from_table": left[1], "to_table": right[1],
             "pairs": [list(p) for p in pairs or [] if None not in p]}
        )
    return out


def _groups(run: _Runner, query: _Query) -> dict[str, Any] | None:
    keys = _group_keys(query)
    if not keys:
        return None
    total = len(query.joins)
    grouped = query.prefix(total, where=True, columns=[*keys, exp.Count(this=exp.Star())])
    grouped.set("group", exp.Group(expressions=[k.copy() for k in keys]))
    top = run.rows(f"{grouped.sql('sqlite')} ORDER BY {len(keys) + 1} DESC", MAX_GROUPS)
    count = run.count(grouped)
    if top is None or count is None:
        return None
    labels = [" / ".join("NULL" if v is None else str(v)[:40] for v in row[:-1]) for row in top]
    return {"count": count, "sizes": [row[-1] for row in top], "labels": labels}


def _samples(run: _Runner, query: _Query, schema: Schema, joins: list[dict[str, Any]]) -> dict[str, Any]:
    sources = [_table_of(query.source, schema)] + [_table_of(j.this, schema) for j in query.joins]
    samples: dict[str, list[dict[str, Any]]] = {}
    for source in filter(None, sources):
        alias, table = source
        wanted: dict[int, None] = {}
        for join in joins:
            for side, name in enumerate((join["from_table"], join["to_table"])):
                if name == table:
                    wanted.update(dict.fromkeys(pair[side] for pair in join["pairs"]))
        if not wanted:
            column = exp.column("rowid", table=exp.to_identifier(alias, quoted=True))
            prefix = query.prefix(len(query.joins), where=True, columns=[column])
            wanted = dict.fromkeys(r[0] for r in run.rows(prefix.sql("sqlite"), MAX_SAMPLES) or [])
        ids = [i for i in wanted if isinstance(i, int)][:MAX_SAMPLES]
        if ids:
            marks = ",".join(map(str, ids))
            rows = run.rows(f"SELECT rowid, * FROM {quote(table)} WHERE rowid IN ({marks})", MAX_SAMPLES)
        else:  # WITHOUT ROWID: number the first rows
            plain = run.rows(f"SELECT * FROM {quote(table)}", MAX_SAMPLES)
            rows = None if plain is None else [(n, *row) for n, row in enumerate(plain, 1)]
        samples[table] = [{"rowid": r[0], "cells": [_cell(v, 80)[0] for v in r[1:]]} for r in rows or []]
    return samples


def trace(path: Path, sql: str, schema: Schema, budget_s: float = BUDGET_S) -> dict[str, Any]:
    """Run in this process. Serving code calls `trace_safely`."""
    try:
        check_select(sql)
        query = _outer(sql)
    except (SqlRejected, SqlglotError, RecursionError, AttributeError) as error:
        return {"available": False, "reason": str(error)[:200]}
    found = clauses(sql, schema)
    selects = [c for c in found if c.kind == "select"]
    if not selects or query.source is None:
        return {"available": False, "reason": "the query reads no table"}
    top = max(selects, key=lambda c: c.scope) if query.with_ is not None else selects[0]
    own = [c for c in found if c.scope == top.scope]
    by_kind: dict[str, list[str]] = {}
    for clause in own:
        by_kind.setdefault(clause.kind, []).append(clause.id)
    conn = connect_readonly(path)
    try:
        conn.text_factory = lambda raw: raw.decode("utf-8", "replace")
        conn.set_authorizer(authorizer)
        run = _Runner(conn, time.monotonic() + budget_s)
        stages = _Stages(by_kind)
        _count_stages(run, query, stages)
        joins = _joins(run, query, schema, own)
        groups = _groups(run, query)
        samples = _samples(run, query, schema, joins)
    finally:
        conn.close()
    return {
        "available": True,
        "scope": top.scope,
        "complete": query.complete,
        "stages": stages.stages,
        "joins": joins,
        "groups": groups,
        "samples": samples,
    }


def trace_safely(worker: Worker, path: Path, sql: str, schema: Schema) -> dict[str, Any]:
    try:
        result: dict[str, Any] = worker.call(trace, (path, sql, schema), BUDGET_S + 4.0)
    except (WorkerTimeout, WorkerCrashed, SqlError, sqlite3.Error) as error:
        return {"available": False, "reason": str(error)[:200]}
    return result


