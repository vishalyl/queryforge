"""The databases the app can show: BIRD dev, BIRD validation and the user's uploads."""

from __future__ import annotations

import json
import shutil
import sqlite3
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

from queryforge.api.errors import ApiError
from queryforge.api.schemas import ColumnInfo, DatabaseInfo, Edge, SchemaInfo, TableInfo, TableRows
from queryforge.data.schema import ForeignKey, Schema, bird_foreign_keys, quote, read_schema
from queryforge.sql.execute import SqlTimeout, _cell, connect_readonly, deadline
from queryforge.sql.parse import edge_id

UPLOAD_MINUTES = 60
_COUNT_TIMEOUT_S = 3.0


@dataclass
class Database:
    id: str
    title: str
    source: str  # bird-dev | bird-val | upload
    path: Path
    expires: float | None = None
    inferred: tuple[ForeignKey, ...] = ()
    warnings: list[str] = field(default_factory=list)
    _schema: Schema | None = None
    _counts: dict[str, int] | None = None


def title_of(db_id: str) -> str:
    return db_id.replace("_", " ").strip().capitalize()


class Catalog:
    def __init__(self, data: Path) -> None:
        self.data = data
        self.uploads = data / "uploads"
        self._lock = threading.RLock()
        self._items: dict[str, Database] = {}
        self._keys: dict[str, list[ForeignKey]] = {}
        shutil.rmtree(self.uploads, ignore_errors=True)  # uploads do not outlive the server
        self._scan()

    def _scan(self) -> None:
        for tables in (self.data / "train_tables.json", self.data / "dev" / "dev_tables.json"):
            if tables.is_file():
                for entry in json.loads(tables.read_text(encoding="utf-8")):
                    self._keys[entry["db_id"]] = bird_foreign_keys(entry)
        split = self.data / "processed" / "split.json"
        val = json.loads(split.read_text(encoding="utf-8"))["val"] if split.is_file() else []
        roots = (("bird-dev", self.data / "dev" / "dev_databases"), ("bird-val", self.data / "train_databases"))
        for source, root in roots:
            names = sorted(p.name for p in root.iterdir() if p.is_dir()) if root.is_dir() else []
            for name in names:
                path = root / name / f"{name}.sqlite"
                if path.is_file() and (source == "bird-dev" or name in val):
                    self._items[name] = Database(name, title_of(name), source, path)

    def add(self, item: Database) -> None:
        with self._lock:
            item.expires = time.time() + UPLOAD_MINUTES * 60
            self._items[item.id] = item

    def expire(self) -> None:
        with self._lock:
            for item in list(self._items.values()):
                if item.expires is not None and item.expires < time.time():
                    self._drop(item)

    def _drop(self, item: Database) -> None:
        del self._items[item.id]
        shutil.rmtree(item.path.parent, ignore_errors=True)

    def delete(self, db_id: str) -> None:
        with self._lock:
            item = self.get(db_id)
            if item.source != "upload":
                raise ApiError("bad_request", "Only uploaded databases can be deleted.")
            self._drop(item)

    def get(self, db_id: str) -> Database:
        self.expire()
        item = self._items.get(db_id)
        if item is None:
            raise ApiError("not_found", f"No database called {db_id!r}.", "Pick one from the list.")
        return item

    def schema(self, db_id: str) -> Schema:
        item = self.get(db_id)
        if item._schema is None:
            keys = list(item.inferred) if item.source == "upload" else self._keys.get(db_id, [])
            item._schema = read_schema(item.path, db_id, extra_foreign_keys=keys)
        return item._schema

    def counts(self, db_id: str) -> dict[str, int]:
        item = self.get(db_id)
        if item._counts is None:
            counts: dict[str, int] = {}
            conn = connect_readonly(item.path)
            try:
                for table in self.schema(db_id).tables:
                    try:
                        with deadline(conn, _COUNT_TIMEOUT_S):
                            found = conn.execute(f"SELECT count(*) FROM {quote(table.name)}").fetchone()
                        counts[table.name] = found[0]
                    except (SqlTimeout, sqlite3.Error):
                        counts[table.name] = 0
            finally:
                conn.close()
            item._counts = counts
        return item._counts

    def info(self, item: Database) -> DatabaseInfo:
        expires = None
        if item.expires is not None:
            left = timedelta(seconds=item.expires - time.time())
            expires = (datetime.now().astimezone() + left).isoformat(timespec="seconds")
        return DatabaseInfo(
            id=item.id,
            title=item.title,
            source=item.source,  # type: ignore[arg-type]
            tables=len(self.schema(item.id).tables),
            rows=sum(self.counts(item.id).values()),
            bytes=item.path.stat().st_size,
            expires_at=expires,
        )

    def list(self) -> list[DatabaseInfo]:
        self.expire()
        order = {"upload": 0, "bird-dev": 1, "bird-val": 2}
        items = sorted(self._items.values(), key=lambda d: (order[d.source], d.id))
        return [self.info(d) for d in items]

    def schema_info(self, db_id: str) -> SchemaInfo:
        item, schema, counts = self.get(db_id), self.schema(db_id), self.counts(db_id)
        foreign = {(k.table, c) for k in schema.foreign_keys for c in k.columns}
        inferred = {(k.table, k.columns, k.ref_table) for k in item.inferred}
        tables = [
            TableInfo(
                name=t.name,
                rows=counts[t.name],
                columns=[
                    ColumnInfo(
                        name=c.name,
                        type=c.type,
                        pk=bool(c.pk),
                        fk=(t.name, c.name) in foreign,
                        examples=list(c.examples),
                    )
                    for c in t.columns
                ],
            )
            for t in schema.tables
        ]
        edges = [
            Edge(
                id=edge_id(i),
                from_table=k.table,
                from_columns=list(k.columns),
                to_table=k.ref_table,
                to_columns=list(k.ref_columns),
                inferred=(k.table, k.columns, k.ref_table) in inferred,
            )
            for i, k in enumerate(schema.foreign_keys)
        ]
        return SchemaInfo(id=item.id, title=item.title, tables=tables, edges=edges)

    def rows(self, db_id: str, table: str, limit: int) -> TableRows:
        item = self.get(db_id)
        if table not in {t.name for t in self.schema(db_id).tables}:
            raise ApiError("not_found", f"No table called {table!r}.")
        conn = connect_readonly(item.path)
        try:
            conn.text_factory = lambda raw: raw.decode("utf-8", "replace")
            with deadline(conn, _COUNT_TIMEOUT_S):
                cursor = conn.execute(f"SELECT * FROM {quote(table)} LIMIT ?", (limit,))
                rows = [[_cell(v, 200)[0] for v in row] for row in cursor]
            return TableRows(columns=[d[0] for d in cursor.description], rows=rows)
        finally:
            conn.close()
