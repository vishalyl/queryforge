"""Turn an uploaded SQLite file or a set of CSV files into a database in its own folder."""

from __future__ import annotations

import csv
import io
import re
import shutil
import sqlite3
import uuid
from collections.abc import Sequence
from pathlib import Path

from queryforge.api.catalog import Database
from queryforge.api.errors import ApiError
from queryforge.data.schema import ForeignKey, quote, read_schema, table_names
from queryforge.sql.execute import SqlTimeout, connect_readonly, deadline

MB = 1024 * 1024
MAX_SQLITE, MAX_CSV_TOTAL, MAX_CSV_FILES = 50 * MB, 20 * MB, 8
MAX_TABLES, MAX_COLUMNS = 40, 400
_MAGIC = b"SQLite format 3\x00"
_INT = re.compile(r"^-?(0|[1-9]\d{0,17})$")
_REAL = re.compile(r"^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$")
Files = Sequence[tuple[str, bytes]]


def _bad(message: str, code: str = "unsupported_file") -> ApiError:
    return ApiError(code, message, "Upload one SQLite file (50 MB) or up to 8 CSV files (20 MB).")


def safe_name(text: str, fallback: str) -> str:
    cleaned = re.sub(r"\W+", "_", text).strip("_")[:40]
    return cleaned or fallback


def _check_sqlite(path: Path) -> None:
    try:
        conn = connect_readonly(path)
        try:
            with deadline(conn, 20.0):
                ok = conn.execute("PRAGMA quick_check(1)").fetchone()[0] == "ok"
                virtual = conn.execute(
                    "SELECT count(*) FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL%'"
                ).fetchone()[0]
                tables = table_names(conn)
                columns = sum(len(conn.execute(f"PRAGMA table_info({quote(t)})").fetchall()) for t in tables)
        finally:
            conn.close()
    except (sqlite3.Error, SqlTimeout, UnicodeError) as error:
        raise _bad(f"SQLite cannot read this file: {error}") from error
    if not ok:
        raise _bad("The database fails SQLite's integrity check.")
    if virtual:
        raise _bad("Virtual tables are not accepted.")
    if not tables:
        raise _bad("The database has no tables.")
    if len(tables) > MAX_TABLES or columns > MAX_COLUMNS:
        raise _bad(f"Limit: {MAX_TABLES} tables and {MAX_COLUMNS} columns.", "too_many_tables")


def _kind(values: Sequence[str]) -> str:
    present = [v for v in values if v != ""]
    if present and all(_INT.match(v) for v in present):
        return "INTEGER"
    if present and all(_REAL.match(v) for v in present):
        return "REAL"
    return "TEXT"


def _read_csv(name: str, raw: bytes) -> tuple[list[str], list[list[str]]]:
    if b"\x00" in raw:
        raise _bad(f"{name} is not a text file.")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252", "replace")
    try:
        rows = [r for r in csv.reader(io.StringIO(text, newline="")) if r]
    except csv.Error as error:
        raise _bad(f"{name}: {error}") from error
    if len(rows) < 2:
        raise _bad(f"{name} needs a header row and at least one data row.")
    header: list[str] = []
    for number, column in enumerate(rows[0], 1):
        title = column.strip()[:60] or f"column_{number}"
        while title.lower() in {h.lower() for h in header}:
            title += "_2"
        header.append(title)
    width = len(header)
    return header, [(r + [""] * width)[:width] for r in rows[1:]]


def _build_from_csv(path: Path, files: Files, warnings: list[str]) -> None:
    conn = sqlite3.connect(path)
    used: set[str] = set()
    total = 0
    try:
        for number, (name, raw) in enumerate(files, 1):
            header, rows = _read_csv(name, raw)
            total += len(header)
            if total > MAX_COLUMNS:
                raise _bad(f"Limit: {MAX_COLUMNS} columns.", "too_many_tables")
            table = safe_name(Path(name).stem, f"table_{number}")
            while table.lower() in used or table.lower().startswith("sqlite_"):
                table = f"t_{table}_{number}"
            used.add(table.lower())
            kinds = [_kind([r[i] for r in rows]) for i in range(len(header))]
            columns = ", ".join(f"{quote(h)} {k}" for h, k in zip(header, kinds))
            conn.execute(f"CREATE TABLE {quote(table)} ({columns})")
            marks = ",".join("?" * len(header))
            conn.executemany(
                f"INSERT INTO {quote(table)} VALUES ({marks})",
                ([v if v != "" else None for v in row] for row in rows),
            )
        conn.commit()
    finally:
        conn.close()


def infer_keys(path: Path) -> tuple[ForeignKey, ...]:
    """A column that shares its name with another table's unique column, with 95% of values found."""
    schema = read_schema(path, max_examples=0)
    conn = connect_readonly(path)
    found: list[ForeignKey] = []
    try:
        with deadline(conn, 10.0):
            unique = []
            for t in schema.tables:
                for c in t.columns:
                    sql = f"SELECT count(*), count({quote(c.name)}), count(DISTINCT {quote(c.name)}) FROM {quote(t.name)}"
                    total, present, distinct = conn.execute(sql).fetchone()
                    if total > 1 and total == present == distinct:
                        unique.append((t.name, c.name))
            declared = {(k.table, k.columns) for k in schema.foreign_keys}
            for t in schema.tables:
                for c in t.columns:
                    for ref_table, ref in unique:
                        if ref_table == t.name or ref.lower() != c.name.lower() or (t.name, (c.name,)) in declared:
                            continue
                        if (t.name, c.name) in unique and any(f.table == ref_table for f in found):
                            continue
                        sql = (
                            f"SELECT count(*), sum({quote(c.name)} IN (SELECT {quote(ref)} FROM {quote(ref_table)})) "
                            f"FROM {quote(t.name)} WHERE {quote(c.name)} IS NOT NULL"
                        )
                        total, inside = conn.execute(sql).fetchone()
                        if total and inside >= 0.95 * total:
                            found.append(ForeignKey(t.name, (c.name,), ref_table, (ref,)))
                            break
    except (SqlTimeout, sqlite3.Error):
        pass
    finally:
        conn.close()
    return tuple(found)


def create_upload(root: Path, files: Files) -> Database:
    if not files:
        raise _bad("No file was sent.", "bad_request")
    names = [name.lower() for name, _ in files]
    is_csv = all(n.endswith(".csv") for n in names)
    if not is_csv and len(files) != 1:
        raise _bad("Send one SQLite file, or only CSV files.")
    size = sum(len(raw) for _, raw in files)
    if size > (MAX_CSV_TOTAL if is_csv else MAX_SQLITE):
        raise _bad("The upload is too large.", "too_large")
    if is_csv and len(files) > MAX_CSV_FILES:
        raise _bad(f"At most {MAX_CSV_FILES} CSV files.", "bad_request")
    if not is_csv and not files[0][1].startswith(_MAGIC):
        raise _bad("This is not a SQLite database.")
    key = uuid.uuid4().hex[:12]
    folder = root / key
    folder.mkdir(parents=True)
    path = folder / "database.sqlite"
    warnings: list[str] = []
    try:
        if is_csv:
            _build_from_csv(path, files, warnings)
        else:
            path.write_bytes(files[0][1])
        _check_sqlite(path)
        schema = read_schema(path, max_examples=0)
        inferred = () if schema.foreign_keys else infer_keys(path)
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    if inferred:
        warnings.append(f"{len(inferred)} foreign keys were inferred from column names and values.")
    title = safe_name(Path(files[0][0]).stem, "upload").replace("_", " ")
    return Database(f"upload-{key}", title, "upload", path, inferred=inferred, warnings=warnings)
