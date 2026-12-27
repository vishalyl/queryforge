import random
import sqlite3
from pathlib import Path

import pytest

from queryforge.evaluate.metric import Item, score_all, score_item, summarise

CASES = [
    # gold, predicted, expected verdict
    ("SELECT City FROM customers", "SELECT City FROM customers ORDER BY City DESC", True),  # order
    ("SELECT City FROM customers", "SELECT DISTINCT City FROM customers", True),  # duplicates
    ("SELECT City, Segment FROM customers", "SELECT Segment, City FROM customers", False),  # column order
    ("SELECT 2", "SELECT 2.0", True),
    ("SELECT 2", "SELECT '2'", False),
    ("SELECT NULL", "SELECT NULL", True),
    ("SELECT 1 WHERE 0", "SELECT 2 WHERE 0", True),  # both empty
    ("SELECT City FROM customers", "SELECT City FROM customers WHERE City <> 'Pune'", False),  # subset
    ("SELECT City FROM customers WHERE City = 'Pune'", "SELECT City FROM customers", False),  # superset
    ("SELECT 1", "SELEC 1", False),
    ("SELECT 1", "", False),
    ("SELECT 1", "SELECT 1; SELECT 1", False),
    ("SELECT 1", "DELETE FROM orders", False),
]


@pytest.mark.parametrize("gold,pred,expected", CASES)
def test_verdicts(shop: Path, gold: str, pred: str, expected: bool) -> None:
    assert score_item(Item("q", shop, gold, pred)).correct is expected


def official(path: Path, pred: str, gold: str) -> bool:
    """The body of execute_sql + calculate_ex in bird-bench/mini_dev."""
    conn = sqlite3.connect(path)
    try:
        cursor = conn.cursor()
        cursor.execute(pred)
        predicted_res = cursor.fetchall()
        cursor.execute(gold)
        return set(predicted_res) == set(cursor.fetchall())
    finally:
        conn.close()


def test_early_stop_agrees_with_the_official_function(shop: Path) -> None:
    rng = random.Random(3)
    columns = ["City", "Segment", "CustomerID", "City, Segment", "Segment, City", "CustomerID % 3"]
    filters = ["", " WHERE CustomerID > 5", " WHERE CustomerID < 3", " WHERE Segment = 'SME'", " WHERE 0"]

    def query() -> str:
        distinct = rng.choice(["", "DISTINCT "])
        return f"SELECT {distinct}{rng.choice(columns)} FROM customers{rng.choice(filters)}"

    pairs = [(query(), query()) for _ in range(200)]
    ours = [score_item(Item("q", shop, gold, pred)).correct for pred, gold in pairs]
    assert ours == [official(shop, pred, gold) for pred, gold in pairs]
    assert 10 < sum(ours) < 190


def test_gold_error_timeout_and_summary(shop: Path) -> None:
    endless = "WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM r) SELECT sum(x) FROM r"
    items = [
        Item("a", shop, "SELECT 1", "SELECT 1", "simple"),
        Item("b", shop, "SELECT 1", "SELECT 2", "simple"),
        Item("c", shop, "SELECT nope", "SELECT 1", "moderate"),
        Item("d", shop, "SELECT 1", endless, "challenging"),
    ]
    verdicts = score_all(items, timeout_s=0.5, workers=2)
    assert [v.status for v in verdicts] == ["ok", "wrong", "gold_error", "timeout"]
    summary = summarise(verdicts)
    assert summary["overall"] == {"n": 4, "correct": 1, "ex": 25.0}
    assert summary["by_difficulty"]["simple"] == {"n": 2, "correct": 1, "ex": 50.0}
    assert summary["by_difficulty"]["challenging"]["ex"] == 0.0
