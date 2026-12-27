"""Build unanswerable questions from answerable ones.

missing_column / missing_table hide something the gold SQL needs. wrong_database asks a question of
a database that has none of the tables its gold SQL reads.
"""

from __future__ import annotations

import random
from collections.abc import Sequence
from dataclasses import replace
from difflib import SequenceMatcher

from queryforge.data.conversations import Example, SchemaStore
from queryforge.data.schema import Schema
from queryforge.sql.parse import used_names

SIMILAR = 0.8


def _plain(name: str) -> str:
    return "".join(c for c in name.lower() if c.isalnum())


def similar(a: str, b: str) -> bool:
    return SequenceMatcher(None, _plain(a), _plain(b)).ratio() > SIMILAR


def _in_hint(name: str, example: Example) -> bool:
    """The hint naming the hidden item would give the answer away."""
    return len(_plain(name)) > 2 and _plain(name) in _plain(example.evidence)


def _column_choices(example: Example, schema: Schema, used: set[str]) -> list[str]:
    keys = {f"{k.table}.{c}".lower() for k in schema.foreign_keys for c in k.columns}
    keys |= {f"{k.ref_table}.{c}".lower() for k in schema.foreign_keys for c in k.ref_columns}
    every = {f"{t.name}.{c.name}".lower(): (t.name, c) for t in schema.tables for c in t.columns}
    choices = []
    for item in sorted(used):
        table, column = every.get(item, ("", None))
        if column is None or column.pk or item in keys or _in_hint(column.name, example):
            continue
        others = (c.name for t in schema.tables for c in t.columns if f"{t.name}.{c.name}".lower() != item)
        if not any(similar(column.name, other) for other in others):
            choices.append(f"{table}.{column.name}")
    return choices


def _table_choices(example: Example, schema: Schema, used: set[str]) -> list[str]:
    names = {t.name.lower(): t.name for t in schema.tables}
    if len(names) < 2:
        return []
    return [
        names[t]
        for t in sorted(used)
        if t in names
        and not _in_hint(names[t], example)
        and not any(similar(t, other) for other in names if other != t)
    ]


def hide_needed(example: Example, store: SchemaStore, kind: str, rng: random.Random) -> Example | None:
    assert example.gold_sql is not None
    schema = store.get(example.db_id)
    tables, columns = used_names(example.gold_sql, schema)
    if kind == "missing_column":
        choices = _column_choices(example, schema, columns)
    else:
        choices = _table_choices(example, schema, tables)
    if not choices:
        return None
    item = rng.choice(choices)
    return replace(
        example,
        id=f"ref-{kind}-{example.id}",
        answerable=False,
        refusal_kind=kind,
        missing=item,
        hidden=(item,),
    )


def wrong_database(
    example: Example, databases: Sequence[str], store: SchemaStore, rng: random.Random
) -> Example | None:
    assert example.gold_sql is not None
    tables, _ = used_names(example.gold_sql, store.get(example.db_id))
    if not tables:
        return None
    others = [d for d in sorted(databases) if d != example.db_id]
    for other in rng.sample(others, len(others)):
        present = [t.name.lower() for t in store.get(other).tables]
        if not any(similar(t, p) for t in tables for p in present):
            return replace(
                example,
                id=f"ref-wrong_database-{example.id}",
                db_id=other,
                evidence="",
                answerable=False,
                refusal_kind="wrong_database",
                missing=sorted(tables)[0],
            )
    return None


def build_refusals(examples: Sequence[Example], store: SchemaStore, count: int, seed: int) -> list[Example]:
    """Up to `count` refusals, a third of each kind, deterministic for a seed."""
    rng = random.Random(seed)
    databases = sorted({e.db_id for e in examples})
    pool = rng.sample(list(examples), len(examples))
    kinds = ("missing_column", "missing_table", "wrong_database")
    out: list[Example] = []
    for example in pool:
        if len(out) == count:
            break
        first = len(out) % 3
        for kind in (*kinds[first:], *kinds[:first]):
            if kind == "wrong_database":
                made = wrong_database(example, databases, store, rng)
            else:
                made = hide_needed(example, store, kind, rng)
            if made is not None:
                out.append(made)
                break
    return out
