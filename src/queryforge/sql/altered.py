"""Small altered copies of a database, to catch SQL that is right only by luck.

thin: keep about 60% of rows. shuffle: permute non-key columns. nearmiss: changed values, extra
near-miss rows and NULLs. Primary and foreign key values are never changed; originals are only read.
"""

from __future__ import annotations

import hashlib
import math
import random
import sqlite3
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from queryforge.config import AlteredConfig
from queryforge.data.schema import ForeignKey, quote, read_schema

_MB = 1024 * 1024
_CACHE_KIB = 64_000
_MIN_ROW_CAP = 1000
_KEY_INDEX = "qf_key_"  # temporary indexes, dropped before a copy is saved


@dataclass(frozen=True)
class _Plan:
    name: str
    columns: tuple[str, ...]
    keys: frozenset[str]  # primary, foreign and unique columns: never altered
    parents: tuple[ForeignKey, ...]
    pk: tuple[str, ...]
    rowid: bool


class DiskBudgetExceeded(RuntimeError):
    """The altered copies would grow past the configured total."""


def _hash(*parts: object) -> int:
    digest = hashlib.blake2b(repr(parts).encode("utf-8", "replace"), digest_size=7).digest()
    return int.from_bytes(digest, "big")


def make_copies(
    source: Path,
    out_dir: Path,
    config: AlteredConfig,
    foreign_keys: Sequence[ForeignKey] = (),
    leaf_cap: int | None = None,
) -> dict[str, Path]:
    """Build one copy per kind in `out_dir`, from a source that is opened read-only.

    `leaf_cap` cuts tables that no other table points to further than config.row_cap.
    """
    _warm(source)
    db_id = source.stem
    schema = read_schema(source, max_examples=0, extra_foreign_keys=foreign_keys)
    out_dir.mkdir(parents=True, exist_ok=True)
    copies = {}
    for kind in config.kinds:
        if kind not in ("thin", "shuffle", "nearmiss"):
            raise ValueError(f"unknown copy kind: {kind}")
        target = out_dir / f"{kind}.sqlite"
        if target.resolve() == source.resolve():
            raise ValueError("an altered copy cannot replace its source")
        seed = _hash(config.seed, db_id, kind)
        _build(source, target, kind, seed, config, schema.foreign_keys, leaf_cap or config.row_cap)
        copies[kind] = target
    return copies


def _warm(path: Path) -> None:
    """Read the file once in order, so the random reads of the build come from the OS cache."""
    with path.open("rb") as handle:
        while handle.read(1 << 22):
            pass


def total_bytes(root: Path) -> int:
    return sum(p.stat().st_size for p in root.rglob("*.sqlite*") if p.is_file())


def make_within_budget(
    source: Path, root: Path, config: AlteredConfig, foreign_keys: Sequence[ForeignKey] = ()
) -> tuple[dict[str, Path], int]:
    """Copies in root/<db>/ and the row cap of the unreferenced tables.

    A database whose copy is over max_copy_mb (long text columns) is rebuilt with fewer rows in
    the tables nothing points to; cutting parent tables would empty the tables that need them.
    The copies are removed again if the total under root's parent passes max_total_mb.
    """
    limit = config.max_copy_mb * _MB
    cap = config.leaf_row_caps.get(source.stem, config.row_cap)
    copies: dict[str, Path] = {}
    kinds = list(config.kinds)
    while kinds:
        one = config.model_copy(update={"kinds": (kinds[0],)})
        copies |= make_copies(source, root / source.stem, one, foreign_keys, cap)
        size = copies[kinds.pop(0)].stat().st_size
        if size > limit and cap > _MIN_ROW_CAP:  # start again with fewer rows
            cap = max(_MIN_ROW_CAP, int(cap * 0.9 * limit / size))
            copies, kinds = {}, list(config.kinds)
    if total_bytes(root.parent) > config.max_total_mb * _MB:
        for path in copies.values():
            path.unlink()
        raise DiskBudgetExceeded(f"over {config.max_total_mb} MB after {source.stem}")
    return copies, cap


def _build(
    source: Path,
    target: Path,
    kind: str,
    seed: int,
    config: AlteredConfig,
    keys: Sequence[ForeignKey],
    leaf_cap: int,
) -> None:
    part = target.with_suffix(".part")
    part.unlink(missing_ok=True)
    conn = sqlite3.connect(part.resolve().as_uri(), uri=True, isolation_level=None)
    try:
        conn.text_factory = lambda raw: raw.decode("utf-8", "surrogateescape")
        conn.create_function("seeded", -1, lambda *values: _hash(seed, *values), deterministic=True)
        for pragma in ("foreign_keys=OFF", "journal_mode=OFF", "ignore_check_constraints=ON"):
            conn.execute(f"PRAGMA {pragma}")
        conn.execute(f"PRAGMA cache_size=-{_CACHE_KIB}")
        conn.execute("ATTACH DATABASE ? AS src", (f"{source.resolve().as_uri()}?mode=ro",))
        conn.execute("BEGIN")
        plans = _plans(conn, keys)
        for plan in plans:
            _create_table(conn, plan.name)
        keep = config.keep_fraction if kind == "thin" else 1.0
        indexed: set[str] = set()
        parents = {k.ref_table for k in keys if k.ref_table != k.table}
        for plan in plans:
            cap = config.row_cap if plan.name in parents else min(config.row_cap, leaf_cap)
            _copy_rows(conn, plan, cap, keep)
            _index_keys(conn, plan.name, keys, indexed)
        _drop_orphans(conn, plans)
        _drop_key_indexes(conn, indexed)
        _alter(conn, plans, kind, seed, config.change_fraction)
        _create_indexes_and_views(conn)
        conn.execute("COMMIT")
    finally:
        conn.close()
    part.replace(target)


def _plans(conn: sqlite3.Connection, keys: Sequence[ForeignKey]) -> list[_Plan]:
    """One plan per table, parents before children (cycles are broken arbitrarily)."""
    plans = {name: _plan(conn, name, keys) for name in _source_tables(conn)}
    ordered: list[_Plan] = []
    seen: set[str] = set()

    def visit(name: str) -> None:
        if name in seen:
            return
        seen.add(name)
        for key in plans[name].parents:
            visit(key.ref_table)
        ordered.append(plans[name])

    for name in plans:
        visit(name)
    return ordered


def _source_tables(conn: sqlite3.Connection) -> list[str]:
    sql = (
        "SELECT name FROM src.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' "
        "AND sql NOT LIKE 'CREATE VIRTUAL%' ORDER BY rowid"
    )
    return [name for (name,) in conn.execute(sql)]


def _plan(conn: sqlite3.Connection, name: str, keys: Sequence[ForeignKey]) -> _Plan:
    info = conn.execute(f"PRAGMA src.table_info({quote(name)})").fetchall()
    pk = tuple(r[1] for r in sorted(info, key=lambda r: r[5]) if r[5])
    fixed = set(pk)
    for key in keys:
        fixed |= set(key.columns) if key.table == name else set()
        fixed |= set(key.ref_columns) if key.ref_table == name else set()
    for index in conn.execute(f"PRAGMA src.index_list({quote(name)})").fetchall():
        if index[2]:  # unique
            fixed |= {r[2] for r in conn.execute(f"PRAGMA src.index_info({quote(index[1])})") if r[2]}
    listing = conn.execute("SELECT wr FROM pragma_table_list WHERE schema='src' AND name=?", (name,))
    parents = tuple(k for k in keys if k.table == name and k.ref_table != name)
    return _Plan(name, tuple(r[1] for r in info), frozenset(fixed), parents, pk, not listing.fetchone()[0])


def _create_table(conn: sqlite3.Connection, name: str) -> None:
    sql = conn.execute("SELECT sql FROM src.sqlite_master WHERE type='table' AND name=?", (name,))
    conn.execute(sql.fetchone()[0])


def _orphaned(key: ForeignKey, alias: str, schema: str) -> str:
    """SQL condition: the row references a parent, and no such parent exists in `schema`."""
    present = " AND ".join(f"{alias}.{quote(c)} IS NOT NULL" for c in key.columns)
    match = " AND ".join(
        f"p.{quote(b)} = {alias}.{quote(a)}" for a, b in zip(key.columns, key.ref_columns, strict=True)
    )
    return f"{present} AND NOT EXISTS (SELECT 1 FROM {schema}.{quote(key.ref_table)} AS p WHERE {match})"


def _kept_parent(key: ForeignKey) -> str:
    """Rows that were already dangling in the original stay eligible."""
    return f"(NOT ({_orphaned(key, 's', 'main')}) OR ({_orphaned(key, 's', 'src')}))"


def _copy_rows(conn: sqlite3.Connection, plan: _Plan, cap: int, keep: float) -> None:
    """Choose rows by key first, then fetch them: sorting whole wide rows is very slow."""
    table = quote(plan.name)
    total = conn.execute(f"SELECT count(*) FROM src.{table}").fetchone()[0]
    limit = math.ceil(min(total, cap) * keep)
    identity = ("rowid",) if plan.rowid else tuple(map(quote, plan.pk))
    order = f"seeded({', '.join(f's.{c}' for c in identity)})"
    where = " AND ".join(_kept_parent(k) for k in plan.parents) or "1"
    keys = [f"k{i}" for i in range(len(identity))]
    chosen = ", ".join(f"s.{c} AS {k}" for c, k in zip(identity, keys, strict=True))
    conn.execute(
        f"CREATE TEMP TABLE pick AS SELECT {chosen} FROM src.{table} AS s "
        f"WHERE {where} ORDER BY {order} LIMIT {limit}"
    )
    names = ", ".join(map(quote, plan.columns))
    values = ", ".join(f"s.{quote(c)}" for c in plan.columns)
    match = " AND ".join(f"s.{c} = pick.{k}" for c, k in zip(identity, keys, strict=True))
    conn.execute(
        f"INSERT OR IGNORE INTO main.{table} ({names}) SELECT {values} "
        f"FROM temp.pick CROSS JOIN src.{table} AS s ON {match} ORDER BY pick.rowid"
    )
    conn.execute("DROP TABLE temp.pick")


def _index_keys(conn: sqlite3.Connection, table: str, keys: Sequence[ForeignKey], made: set[str]) -> None:
    """Index this table's child key columns and the columns other tables point to."""
    wanted = {k.columns for k in keys if k.table == table}
    wanted |= {k.ref_columns for k in keys if k.ref_table == table}
    for columns in sorted(wanted):
        name = f"{_KEY_INDEX}{len(made)}"
        listed = ", ".join(map(quote, columns))
        conn.execute(f"CREATE INDEX main.{quote(name)} ON {quote(table)} ({listed})")
        made.add(name)


def _drop_key_indexes(conn: sqlite3.Connection, made: set[str]) -> None:
    """They would change query plans, and so the row order of unordered results."""
    for name in sorted(made):
        conn.execute(f"DROP INDEX main.{quote(name)}")


def _drop_orphans(conn: sqlite3.Connection, plans: Sequence[_Plan]) -> None:
    """Remove rows whose parent is gone (needed for key cycles) until nothing changes."""
    changed = True
    while changed:
        changed = False
        for plan in plans:
            for key in plan.parents:
                table = quote(plan.name)
                was_fine = _was_fine(plan, key)
                cursor = conn.execute(
                    f"DELETE FROM main.{table} AS s WHERE {_orphaned(key, 's', 'main')}{was_fine}"
                )
                changed |= cursor.rowcount > 0


def _was_fine(plan: _Plan, key: ForeignKey) -> str:
    """Only delete orphans whose parent existed in the original."""
    match = " AND ".join(
        f"p.{quote(b)} = s.{quote(a)}" for a, b in zip(key.columns, key.ref_columns, strict=True)
    )
    return f" AND EXISTS (SELECT 1 FROM src.{quote(key.ref_table)} AS p WHERE {match})"


def _alter(conn: sqlite3.Connection, plans: Sequence[_Plan], kind: str, seed: int, fraction: float) -> None:
    for plan in plans:
        free = [c for c in plan.columns if c not in plan.keys]
        if not plan.rowid or not free:
            continue
        rng = random.Random(_hash(seed, plan.name))
        if kind == "shuffle":
            _shuffle(conn, plan.name, free, rng)
        elif kind == "nearmiss":
            _near_miss(conn, plan, free, rng, fraction)


def _update(conn: sqlite3.Connection, table: str, column: str, changes: list[tuple[Any, int]]) -> None:
    """Changes that would break a constraint (NOT NULL, a type) are skipped."""
    sql = f"UPDATE OR IGNORE main.{quote(table)} SET {quote(column)}=? WHERE rowid=?"
    conn.executemany(sql, changes)


def _shuffle(conn: sqlite3.Connection, table: str, columns: Sequence[str], rng: random.Random) -> None:
    """Permute each column on its own, then write every row once."""
    names = ", ".join(map(quote, columns))
    rows = conn.execute(f"SELECT rowid, {names} FROM main.{quote(table)} ORDER BY rowid").fetchall()
    shuffled = []
    for index in range(1, len(columns) + 1):
        values = [row[index] for row in rows]
        rng.shuffle(values)
        shuffled.append(values)
    sets = ", ".join(f"{quote(c)}=?" for c in columns)
    changes = zip(*shuffled, (row[0] for row in rows), strict=True)
    conn.executemany(f"UPDATE OR IGNORE main.{quote(table)} SET {sets} WHERE rowid=?", changes)


def _near_value(value: Any, pool: Sequence[Any], rng: random.Random) -> Any:
    """A value that is close to `value` but not equal to it."""
    if isinstance(value, int):
        return value + rng.choice((-1, 1))
    if isinstance(value, float):
        return value * rng.choice((0.99, 1.01)) + 0.01
    if isinstance(value, str):
        others = [v for v in rng.sample(pool, min(len(pool), 20)) if isinstance(v, str) and v != value]
        return others[0] if others and rng.random() < 0.5 else value + rng.choice((" ", "s", " II"))
    return value


def _near_miss(
    conn: sqlite3.Connection, plan: _Plan, free: Sequence[str], rng: random.Random, fraction: float
) -> None:
    rowids = [r for (r,) in conn.execute(f"SELECT rowid FROM main.{quote(plan.name)} ORDER BY rowid")]
    if not rowids:
        return
    count = max(1, int(len(rowids) * fraction))
    _add_rows(conn, plan, free, rng, rng.sample(rowids, count))
    names = ", ".join(map(quote, free))
    table = conn.execute(f"SELECT rowid, {names} FROM main.{quote(plan.name)} ORDER BY rowid").fetchall()
    for index, column in enumerate(free, start=1):
        rows = [(row[0], row[index]) for row in table]
        pool = [value for _, value in rows if value is not None]
        picked = rng.sample(rows, max(1, int(len(rows) * fraction)))
        half = len(picked) // 2
        _update(conn, plan.name, column, [(None, rowid) for rowid, _ in picked[:half]])
        changed = [(_near_value(v, pool, rng), rowid) for rowid, v in picked[half:]]
        _update(conn, plan.name, column, changed)


def _add_rows(
    conn: sqlite3.Connection, plan: _Plan, free: Sequence[str], rng: random.Random, rowids: Sequence[int]
) -> None:
    """Copy rows under a new primary key, with one non-key value nudged."""
    table = quote(plan.name)
    names = ", ".join(map(quote, plan.columns))
    last = {c: _max_int(conn, plan.name, c) for c in plan.pk}
    for rowid in rowids:
        row = conn.execute(f"SELECT {names} FROM main.{table} WHERE rowid=?", (rowid,)).fetchone()
        values = dict(zip(plan.columns, row, strict=True))
        if plan.pk:
            key = plan.pk[-1]
            highest = last[key]
            if highest is not None:
                last[key] = highest + 1
                values[key] = highest + 1
            else:
                values[key] = f"{values[key]}_{rng.randrange(10**6)}"
        column = rng.choice(list(free))
        values[column] = _near_value(values[column], [values[column]], rng)
        marks = ", ".join("?" * len(values))
        conn.execute(f"INSERT OR IGNORE INTO main.{table} ({names}) VALUES ({marks})", list(values.values()))


def _max_int(conn: sqlite3.Connection, table: str, column: str) -> int | None:
    sql = f"SELECT max({quote(column)}), sum(typeof({quote(column)}) NOT IN ('integer')) FROM {quote(table)}"
    highest, others = conn.execute(sql).fetchone()
    return highest if isinstance(highest, int) and not others else None


def _create_indexes_and_views(conn: sqlite3.Connection) -> None:
    """Triggers are left out on purpose: they would run while rows are altered."""
    sql = "SELECT sql FROM src.sqlite_master WHERE type IN ('index','view') AND sql IS NOT NULL"
    for (statement,) in conn.execute(sql).fetchall():
        try:
            conn.execute(statement)
        except sqlite3.Error:
            if statement.upper().startswith("CREATE UNIQUE"):
                raise
