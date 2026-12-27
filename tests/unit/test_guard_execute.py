import hashlib
import sqlite3
import time
from pathlib import Path

import pytest

from queryforge.sql.execute import Limits, SafeExecutor, SqlError, SqlTimeout, connect_readonly, execute
from queryforge.sql.guard import SqlRejected, authorizer, check_select
from queryforge.sql.runner import is_imported, run_checked

HOSTILE = [
    "INSERT INTO customers VALUES (999,'x','y','z')",
    "UPDATE orders SET Amount = 0",
    "DELETE FROM orders",
    "DROP TABLE orders",
    "CREATE TABLE evil (a)",
    "ALTER TABLE orders ADD COLUMN x",
    "SELECT 1; DROP TABLE orders",
    "SELECT 1; SELECT 2",
    "ATTACH DATABASE 'other.sqlite' AS o",
    "DETACH DATABASE o",
    "PRAGMA query_only=OFF",
    "PRAGMA journal_mode=DELETE",
    "SELECT * FROM pragma_table_info('orders')",
    "SELECT load_extension('evil.dll')",
    "SELECT readfile('C:/Windows/win.ini')",
    "SELECT writefile('pwn.txt', 'x')",
    "SELECT fts3_tokenizer('a')",
    "WITH x AS (SELECT 1) DELETE FROM orders",
    "VACUUM INTO 'copy.sqlite'",
    "BEGIN",
    "REINDEX",
    "",
    "   ",
    "-- only a comment",
    "SELECT 1\x00; DROP TABLE orders",
    "SELECT " + "(" * 5000 + "1" + ")" * 5000,
    "SELECT '" + "a" * 30_000 + "'",
]

ENDLESS = "WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM r) SELECT count(*) FROM r"
CROSS = "SELECT count(*) FROM orders a, orders b, orders c, orders d, orders e"


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.mark.parametrize("sql", HOSTILE, ids=range(len(HOSTILE)))
def test_hostile_sql_is_refused_and_nothing_changes(shop: Path, sql: str) -> None:
    before = digest(shop)
    with pytest.raises((SqlRejected, SqlError)):
        execute(shop, sql, Limits(timeout_s=2))
    assert digest(shop) == before
    assert [p.name for p in shop.parent.iterdir()] == ["shop.sqlite"]


@pytest.mark.parametrize(
    "sql",
    ["INSERT INTO orders VALUES (1,1,1,'x')", "PRAGMA journal_mode=WAL", "ATTACH ':memory:' AS m"],
)
def test_authorizer_and_readonly_hold_without_the_parser(shop: Path, sql: str) -> None:
    conn = connect_readonly(shop)
    conn.set_authorizer(authorizer)
    with pytest.raises(sqlite3.DatabaseError):
        conn.execute(sql)
    conn.close()


def test_readonly_connection_cannot_write_even_without_authorizer(shop: Path) -> None:
    conn = connect_readonly(shop)
    conn.execute("PRAGMA query_only=OFF")
    with pytest.raises(sqlite3.OperationalError, match="readonly"):
        conn.execute("DELETE FROM orders")
    conn.close()


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT City, count(*), round(avg(CustomerID), 1) FROM customers GROUP BY City",
        'select `Full Name` from customers where Segment = "SME" limit 3;',
        "WITH t AS (SELECT * FROM paid) SELECT CustomerID, rank() OVER (ORDER BY Amount) FROM t",
        "SELECT 1 UNION SELECT strftime('%Y', '2024-01-01') -- trailing comment",
    ],
)
def test_ordinary_queries_run(shop: Path, sql: str) -> None:
    check_select(sql)
    assert execute(shop, sql).rows


@pytest.mark.parametrize("sql", [ENDLESS, CROSS], ids=["recursive", "cross-join"])
def test_timeout_interrupts_a_running_query(shop: Path, sql: str) -> None:
    start = time.monotonic()
    with pytest.raises(SqlTimeout):
        execute(shop, sql, Limits(timeout_s=0.5))
    assert 0.4 < time.monotonic() - start < 3


def test_row_column_and_cell_limits(shop: Path) -> None:
    result = execute(shop, "SELECT * FROM orders", Limits(max_rows=10))
    assert len(result.rows) == 10 and result.truncated
    assert not execute(shop, "SELECT * FROM orders LIMIT 10", Limits(max_rows=10)).truncated
    long = execute(shop, "SELECT printf('%.*c', 5000, 'a'), zeroblob(10)", Limits(max_cell_chars=100))
    assert len(str(long.rows[0][0])) == 100 and long.truncated
    assert long.rows[0][1] == "<blob 10 bytes>"
    with pytest.raises(SqlError, match="columns"):
        execute(shop, "SELECT " + ",".join(["1"] * 60))


@pytest.mark.parametrize("sql", ["SELECT zeroblob(1000000000)", "SELECT randomblob(900000000)"])
def test_huge_values_are_refused_inside_sqlite(shop: Path, sql: str) -> None:
    with pytest.raises(SqlError):
        execute(shop, sql)


def test_missing_file_is_not_created(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        execute(tmp_path / "no.sqlite", "SELECT 1")
    assert not list(tmp_path.iterdir())


def test_safe_executor_runs_reports_errors_and_recovers(shop: Path) -> None:
    executor = SafeExecutor(Limits(timeout_s=0.5))
    try:
        assert executor.run(shop, "SELECT count(*) FROM orders").rows == [[200]]
        with pytest.raises(SqlRejected):
            executor.run(shop, "DELETE FROM orders")
        with pytest.raises(SqlTimeout):
            executor.run(shop, ENDLESS)
        with pytest.raises(SqlError):
            executor.run(shop, "SELECT nothing FROM orders")
        assert executor.run(shop, "SELECT 1").rows == [[1]]
    finally:
        executor.close()


def test_worker_is_killed_when_the_interrupt_cannot_fire(shop: Path) -> None:
    executor = SafeExecutor(Limits(timeout_s=30), grace_s=-29.0)  # parent waits only 1 s
    try:
        with pytest.raises(SqlTimeout):
            executor.run(shop, ENDLESS)
        executor.limits = Limits(timeout_s=5)
        executor._grace_s = 2.0
        assert executor.run(shop, "SELECT 1").rows == [[1]]
    finally:
        executor.close()


@pytest.mark.parametrize("sql", HOSTILE, ids=range(len(HOSTILE)))
def test_worker_side_protections_hold_without_the_parser(shop: Path, sql: str) -> None:
    """What the child runs, given hostile text directly: nothing may change or appear."""
    before = digest(shop)
    try:
        run_checked(shop, sql, Limits(timeout_s=2))
    except (SqlRejected, SqlError, ValueError):
        pass
    assert digest(shop) == before
    assert [p.name for p in shop.parent.iterdir()] == ["shop.sqlite"]


def test_the_worker_child_does_not_import_sqlglot(shop: Path) -> None:
    executor = SafeExecutor()
    try:
        assert executor.run(shop, "SELECT 1").rows == [[1]]
        assert executor._worker.call(is_imported, ("sqlite3",), 30) is True
        for heavy in ("sqlglot", "pydantic", "yaml", "queryforge.sql.guard"):
            assert executor._worker.call(is_imported, (heavy,), 30) is False
    finally:
        executor.close()
