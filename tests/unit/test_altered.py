import hashlib
import sqlite3
from pathlib import Path

import pytest

from queryforge.config import AlteredConfig
from queryforge.evaluate.lucky import informative_gold, score_lucky, summarise_lucky
from queryforge.sql import altered
from queryforge.sql.altered import DiskBudgetExceeded, make_copies, make_within_budget

GOLD = "SELECT count(*) FROM orders WHERE Status = 'paid'"
# Right on the original only because every paid order happens to have an id not divisible by 3.
LUCKY = "SELECT count(*) FROM orders WHERE OrderID % 3 <> 0"
EQUIVALENT = "SELECT sum(CASE WHEN Status = 'paid' THEN 1 ELSE 0 END) FROM orders"


@pytest.fixture
def copies(shop: Path, tmp_path: Path) -> dict[str, Path]:
    return make_copies(shop, tmp_path / "altered" / "shop", AlteredConfig())


def rows(path: Path, sql: str) -> list[tuple[object, ...]]:
    conn = sqlite3.connect(path)
    try:
        return conn.execute(sql).fetchall()
    finally:
        conn.close()


def test_lucky_query_is_caught(shop: Path, copies: dict[str, Path]) -> None:
    verdict = score_lucky(shop, copies, GOLD, LUCKY)
    assert verdict.correct and verdict.lucky and not verdict.robust
    assert "nearmiss" in verdict.failed  # thin and shuffle keep the counts, changed values do not


def test_equivalent_rewrite_is_not_lucky(shop: Path, copies: dict[str, Path]) -> None:
    verdict = score_lucky(shop, copies, GOLD, EQUIVALENT)
    assert verdict.robust and set(verdict.informative) == {"thin", "shuffle", "nearmiss"}


def test_wrong_query_is_not_called_lucky(shop: Path, copies: dict[str, Path]) -> None:
    verdict = score_lucky(shop, copies, GOLD, "SELECT 1")
    assert not verdict.correct and not verdict.lucky


def test_ties_empty_and_null_results_are_not_informative(shop: Path) -> None:
    assert informative_gold(shop, "SELECT CustomerID FROM orders GROUP BY Status LIMIT 1", 5) is not None
    assert informative_gold(shop, "SELECT OrderID FROM orders LIMIT 1", 5) is None
    assert informative_gold(shop, "SELECT OrderID FROM orders WHERE 0", 5) is None
    assert informative_gold(shop, "SELECT max(Amount) FROM orders WHERE 0", 5) is None
    assert informative_gold(shop, "SELECT nope", 5) is None


def test_copies_respect_keys_and_leave_the_original(shop: Path, tmp_path: Path) -> None:
    before = hashlib.sha256(shop.read_bytes()).hexdigest()
    made = make_copies(shop, tmp_path / "out", AlteredConfig())
    assert hashlib.sha256(shop.read_bytes()).hexdigest() == before
    for path in made.values():
        assert rows(path, "PRAGMA foreign_key_check") == []
        assert rows(path, "PRAGMA integrity_check") == [("ok",)]
        assert rows(path, "SELECT count(*) FROM paid")
    thin = rows(made["thin"], "SELECT count(*) FROM customers")[0][0]
    assert thin == 24
    assert rows(made["shuffle"], "SELECT count(*) FROM orders") == [(200,)]
    keys = "SELECT OrderID, CustomerID FROM orders ORDER BY OrderID"
    assert rows(made["shuffle"], keys) == rows(shop, keys)
    assert rows(made["shuffle"], "SELECT Status FROM orders") != rows(shop, "SELECT Status FROM orders")
    assert rows(made["nearmiss"], "SELECT count(*) FROM orders")[0][0] > 200
    assert rows(made["nearmiss"], "SELECT count(*) FROM orders WHERE Amount IS NULL")[0][0] > 0


def test_row_cap(shop: Path, tmp_path: Path) -> None:
    made = make_copies(shop, tmp_path / "out", AlteredConfig(row_cap=50, kinds=("shuffle",)))
    assert rows(made["shuffle"], "SELECT count(*) FROM orders") == [(50,)]
    assert rows(made["shuffle"], "PRAGMA foreign_key_check") == []


def test_same_seed_gives_same_copies(shop: Path, tmp_path: Path) -> None:
    config = AlteredConfig()
    first, second = (make_copies(shop, tmp_path / name, config) for name in ("a", "b"))
    other = make_copies(shop, tmp_path / "c", AlteredConfig(seed=18))
    for kind in config.kinds:
        sql = "SELECT * FROM orders ORDER BY OrderID"
        assert rows(first[kind], sql) == rows(second[kind], sql)
        assert rows(first[kind], sql) != rows(other[kind], sql)


def test_disk_budget(shop: Path, tmp_path: Path) -> None:
    with pytest.raises(DiskBudgetExceeded):
        make_within_budget(shop, tmp_path / "altered" / "dev", AlteredConfig(max_total_mb=0))
    assert not list((tmp_path / "altered").rglob("*.sqlite"))


def test_oversized_copies_get_a_lower_row_cap(shop: Path, tmp_path: Path) -> None:
    pad = sqlite3.connect(shop)
    pad.execute("UPDATE customers SET City = City || hex(zeroblob(20000))")
    pad.commit()
    pad.close()
    config = AlteredConfig(max_copy_mb=1, row_cap=20_000)
    copies, cap = make_within_budget(shop, tmp_path / "altered" / "dev", config)
    assert set(copies) == set(config.kinds) and cap < 20_000
    assert all(p.stat().st_size <= 1024 * 1024 or cap == 1000 for p in copies.values())


def test_summary() -> None:
    from queryforge.evaluate.lucky import LuckyVerdict

    summary = summarise_lucky(
        [
            LuckyVerdict(True, True, ("thin",), ("thin",)),
            LuckyVerdict(True, False, (), ()),
            LuckyVerdict(False, False, (), ()),
        ]
    )
    assert (summary["lucky"], summary["robust_ex"], summary["coverage"]) == (1, 100 / 3, 50.0)


# Text keys without a unique index, a NOCASE parent, a dangling child and a self reference.
LOOSE = """
CREATE TABLE cards (uuid TEXT, code TEXT COLLATE NOCASE, name TEXT, power INTEGER);
CREATE TABLE rulings (card TEXT REFERENCES cards(uuid), code TEXT REFERENCES cards(code), note TEXT);
CREATE TABLE people (id INTEGER PRIMARY KEY, boss INTEGER REFERENCES people, name TEXT);
"""


def build_loose(path: Path) -> Path:
    conn = sqlite3.connect(path)
    conn.executescript(LOOSE)
    conn.executemany(
        "INSERT INTO cards VALUES (?,?,?,?)", [(f"u{i}", f"Ab{i}", f"n{i % 9}", i % 5) for i in range(90)]
    )
    conn.executemany(
        "INSERT INTO rulings VALUES (?,?,?)",
        [(f"u{i % 120}", f"aB{i % 90}", f"r{i}") for i in range(400)],
    )
    conn.executemany(
        "INSERT INTO people VALUES (?,?,?)", [(i, i // 2 or None, f"p{i}") for i in range(1, 60)]
    )
    conn.commit()
    conn.close()
    return path


def dump(path: Path) -> list[str]:
    conn = sqlite3.connect(path)
    try:
        lines = list(conn.iterdump())
        for table in ("cards", "rulings"):  # rowids must match too
            lines += map(str, conn.execute(f"SELECT rowid, * FROM {table} ORDER BY rowid"))
        return lines
    finally:
        conn.close()


def test_temporary_key_indexes_change_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    source = build_loose(tmp_path / "loose.sqlite")
    before = source.read_bytes()
    config = AlteredConfig(row_cap=60)
    indexed = make_copies(source, tmp_path / "indexed", config)
    monkeypatch.setattr(altered, "_index_keys", lambda *args: None)
    plain = make_copies(source, tmp_path / "plain", config)
    for kind in config.kinds:
        assert dump(indexed[kind]) == dump(plain[kind])
        assert not rows(indexed[kind], "SELECT name FROM sqlite_master WHERE type='index'")
    assert rows(indexed["thin"], "SELECT count(*) FROM rulings")[0][0] > 0
    assert source.read_bytes() == before
