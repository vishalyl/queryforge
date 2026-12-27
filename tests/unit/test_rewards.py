"""One case per row of the reward table."""

from __future__ import annotations

from pathlib import Path

import pytest

from queryforge.data.schema import read_schema
from queryforge.evaluate.generate import parse_output
from queryforge.train.rewards import Task, score_completion
from queryforge.train.settings import RewardSettings

SETTINGS = RewardSettings(timeout_s=1.0)
GOLD = "SELECT City FROM customers WHERE Segment = 'SME'"


def task(shop: Path, copies: dict[str, Path] | None = None) -> Task:
    return Task("t", True, GOLD, shop, copies or {}, read_schema(shop))


@pytest.mark.parametrize(
    ("completion", "value", "outcome"),
    [
        (GOLD + ";", 1.0, "correct"),
        (f"```sql\n{GOLD}\n```", 1.0, "correct"),
        ("SELECT nothing FROM nowhere", 0.0, "error"),
        ("DELETE FROM customers", 0.0, "error"),
        ("CANNOT_ANSWER: city", 0.0, "refused_wrong"),
    ],
)
def test_answerable(shop: Path, completion: str, value: float, outcome: str) -> None:
    reward = score_completion(task(shop), completion, SETTINGS)
    assert (reward.value, reward.outcome) == (value, outcome)


def test_wrong_result_earns_schema_overlap_only(shop: Path) -> None:
    reward = score_completion(task(shop), "SELECT City FROM customers", SETTINGS)
    assert reward.outcome == "wrong"
    assert 0 < reward.value < 0.15


def test_endless_query_times_out(shop: Path) -> None:
    sql = "WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM r) SELECT count(*) FROM r"
    assert score_completion(task(shop), sql, SETTINGS).outcome == "error"


def test_unanswerable() -> None:
    impossible = Task("u", False)
    assert score_completion(impossible, "CANNOT_ANSWER: x", SETTINGS).value == 1.0
    assert score_completion(impossible, "SELECT 1", SETTINGS).value == 0.0


def test_output_parsing() -> None:
    assert parse_output("Here:\n```sql\nSELECT 1;\n```").sql == "SELECT 1"
    assert parse_output("SELECT ';' AS a; SELECT 2").sql == "SELECT ';' AS a"
    assert parse_output("SELECT 1\n\nThis query returns one.").sql == "SELECT 1"
    refusal = parse_output("CANNOT_ANSWER: customers.Age<|im_end|>")
    assert refusal.refused and refusal.missing == "customers.Age"
