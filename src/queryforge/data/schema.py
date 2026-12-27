"""Read tables, columns, keys, example values and column descriptions from a database."""

from __future__ import annotations

import csv
import sqlite3
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from queryforge.sql.execute import SqlTimeout, connect_readonly, deadline

_SCAN_ROWS = 200
_EXAMPLE_TIMEOUT_S = 0.5


@dataclass(frozen=True)
class Column:
    name: str
    type: str
    pk: int = 0  # position in the primary key, 0 when not part of it
    examples: tuple[str, ...] = ()
    description: str = ""


@dataclass(frozen=True)
class ForeignKey:
    table: str
    columns: tuple[str, ...]
    ref_table: str
    ref_columns: tuple[str, ...]


@dataclass(frozen=True)
class Table:
    name: str
    columns: tuple[Column, ...]

    @property
    def primary_key(self) -> tuple[str, ...]:
        return tuple(c.name for c in sorted(self.columns, key=lambda c: c.pk) if c.pk)


@dataclass(frozen=True)
class Schema:
    db_id: str
    tables: tuple[Table, ...]
    foreign_keys: tuple[ForeignKey, ...]


def quote(identifier: str) -> str:
    return '"' + identifier.replace('"', '""') + '"'


def connect_for_schema(path: Path) -> sqlite3.Connection:
    conn = connect_readonly(path)
    conn.text_factory = lambda raw: raw.decode("utf-8", "replace")
    return conn


def table_names(conn: sqlite3.Connection) -> list[str]:
    sql = "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid"
    return [name for (name,) in conn.execute(sql)]


def read_schema(
    path: Path,
    db_id: str | None = None,
    max_examples: int = 2,
    example_chars: int = 24,
    extra_foreign_keys: Sequence[ForeignKey] = (),
) -> Schema:
    """Deterministic: independent of any question, examples taken in primary key order."""
    conn = connect_for_schema(path)
    try:
        tables = tuple(_read_table(conn, name, max_examples, example_chars) for name in table_names(conn))
        keys = _merge_keys(tables, [*_declared_keys(conn, tables), *extra_foreign_keys])
    finally:
        conn.close()
    descriptions = read_descriptions(path.parent / "database_description")
    return Schema(db_id or path.stem, tuple(_describe(t, descriptions) for t in tables), keys)


def _read_table(conn: sqlite3.Connection, name: str, max_examples: int, chars: int) -> Table:
    info = conn.execute(f"PRAGMA table_info({quote(name)})").fetchall()
    pk_order = [row[1] for row in sorted(info, key=lambda r: r[5]) if row[5]]
    columns = []
    for _, column, declared, _, _, pk in info:
        kind = (declared or "").strip().lower()
        examples: tuple[str, ...] = ()
        if max_examples and _is_text(kind):
            examples = _examples(conn, name, column, pk_order, max_examples, chars)
        columns.append(Column(column, kind, pk, examples))
    return Table(name, tuple(columns))


def _is_text(declared: str) -> bool:
    return any(word in declared for word in ("text", "char", "clob", "date", "time")) or not declared


def _examples(
    conn: sqlite3.Connection, table: str, column: str, pk: list[str], count: int, chars: int
) -> tuple[str, ...]:
    col = quote(column)
    order = f" ORDER BY {', '.join(map(quote, pk))}" if pk else ""
    sql = (
        f"SELECT {col} FROM {quote(table)} WHERE typeof({col})='text' AND {col}<>''{order} LIMIT {_SCAN_ROWS}"
    )
    try:
        with deadline(conn, _EXAMPLE_TIMEOUT_S):
            values = [" ".join(v.split())[:chars] for (v,) in conn.execute(sql)]
    except (SqlTimeout, sqlite3.Error):
        return ()
    return tuple(list(dict.fromkeys(v for v in values if v))[:count])


def _declared_keys(conn: sqlite3.Connection, tables: Sequence[Table]) -> list[ForeignKey]:
    by_name = {t.name.lower(): t for t in tables}
    keys: list[ForeignKey] = []
    for table in tables:
        grouped: dict[int, list[Any]] = {}
        for row in conn.execute(f"PRAGMA foreign_key_list({quote(table.name)})"):
            grouped.setdefault(row[0], []).append(row)
        for rows in grouped.values():
            rows.sort(key=lambda r: r[1])
            target = by_name.get(rows[0][2].lower())
            if target is None:
                continue
            refs = tuple(r[4] for r in rows if r[4] is not None) or target.primary_key
            keys.append(ForeignKey(table.name, tuple(r[3] for r in rows), target.name, refs))
    return keys


def _merge_keys(tables: Sequence[Table], keys: Sequence[ForeignKey]) -> tuple[ForeignKey, ...]:
    """Use the real spelling of names, drop keys that point nowhere and duplicates."""
    names = {t.name.lower(): (t.name, {c.name.lower(): c.name for c in t.columns}) for t in tables}
    merged: dict[tuple[str, ...], ForeignKey] = {}
    for key in keys:
        source, target = names.get(key.table.lower()), names.get(key.ref_table.lower())
        if source is None or target is None or len(key.columns) != len(key.ref_columns):
            continue
        columns = tuple(source[1].get(c.lower(), "") for c in key.columns)
        refs = tuple(target[1].get(c.lower(), "") for c in key.ref_columns)
        if not columns or "" in columns or "" in refs:
            continue
        fixed = ForeignKey(source[0], columns, target[0], refs)
        merged[(fixed.table, *columns, fixed.ref_table, *refs)] = fixed
    return tuple(merged.values())


def bird_foreign_keys(entry: Mapping[str, Any]) -> list[ForeignKey]:
    """Foreign keys of one database entry in BIRD's train_tables.json / dev_tables.json."""
    tables = entry["table_names_original"]
    columns = entry["column_names_original"]
    keys = []
    for source, target in entry["foreign_keys"]:
        pairs = zip(_as_list(source), _as_list(target), strict=True)
        for left, right in pairs:
            (t1, c1), (t2, c2) = columns[left], columns[right]
            keys.append(ForeignKey(tables[t1], (c1,), tables[t2], (c2,)))
    return keys


def _as_list(value: int | list[int]) -> list[int]:
    return value if isinstance(value, list) else [value]


def read_descriptions(folder: Path) -> dict[tuple[str, str], str]:
    """(table, column) in lower case -> description text from BIRD's per-table csv files."""
    found: dict[tuple[str, str], str] = {}
    for path in sorted(folder.glob("*.csv")) if folder.is_dir() else []:
        for row in csv.DictReader(_read_text(path).splitlines(keepends=True)):
            column = (row.get("original_column_name") or "").strip()
            parts = (row.get("column_description"), row.get("value_description"))
            text = "; ".join(" ".join(p.split()) for p in parts if p and p.strip())
            if column and text:
                found[(path.stem.lower(), column.lower())] = text
    return found


def _read_text(path: Path) -> str:
    raw = path.read_bytes()
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return raw.decode("cp1252", "replace")


def _describe(table: Table, descriptions: Mapping[tuple[str, str], str]) -> Table:
    columns = tuple(
        replace(c, description=descriptions.get((table.name.lower(), c.name.lower()), ""))
        for c in table.columns
    )
    return replace(table, columns=columns)
