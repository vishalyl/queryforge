from __future__ import annotations

from pathlib import Path

from queryforge.data.schema import read_schema
from queryforge.sql.chart import choose
from queryforge.sql.parse import clauses, used_names
from queryforge.sql.plan import explain
from queryforge.sql.trace import trace

QUERY = (
    "SELECT c.Segment, COUNT(*) AS n FROM orders o INNER JOIN customers AS c ON o.CustomerID = c.CustomerID "
    "WHERE o.Status = 'paid' GROUP BY c.Segment HAVING n > 1 ORDER BY n DESC LIMIT 5"
)


def test_clauses_cover_the_text_and_link_the_join_to_its_edge(shop: Path) -> None:
    found = {c.kind: c for c in clauses(QUERY, read_schema(shop))}
    assert QUERY[found["where"].start : found["where"].end] == "WHERE o.Status = 'paid'"
    assert found["where"].columns == ["orders.Status"]
    assert QUERY[found["join"].start : found["join"].end].startswith("INNER JOIN customers")
    assert found["join"].edge_ids == ["e0"]


def test_used_names_resolves_aliases_and_bare_columns(shop: Path) -> None:
    schema = read_schema(shop)
    tables, columns = used_names("SELECT City FROM customers AS x WHERE x.Segment = 'SME'", schema)
    assert tables == {"customers"}
    assert columns == {"customers.city", "customers.segment"}
    assert used_names("this is not sql (", schema) == (set(), set())


def test_plan_names_real_tables(shop: Path) -> None:
    steps = explain(shop, QUERY)
    assert {s.table for s in steps if s.table} == {"orders", "customers"}


def test_trace_counts_are_exact(shop: Path) -> None:
    traced = trace(shop, QUERY, read_schema(shop))
    rows = {s["kind"]: (s["rows_in"], s["rows_out"]) for s in traced["stages"]}
    assert rows["join"] == (200, 200)
    assert rows["where"] == (200, 134)
    assert rows["group"] == (134, 2)
    assert traced["groups"] == {"count": 2, "sizes": [67, 67], "labels": ["SME", "LAM"]}
    assert traced["joins"][0]["edge_id"] == "e0"
    assert len(traced["joins"][0]["pairs"]) == 200
    assert len(traced["samples"]["orders"]) == 40


def test_trace_without_budget_reports_nothing_instead_of_guessing(shop: Path) -> None:
    traced = trace(shop, QUERY, read_schema(shop), budget_s=0.0)
    assert all(s["rows_out"] is None and not s["exact"] for s in traced["stages"])
    assert traced["groups"] is None


def test_trace_marks_subqueries_incomplete(shop: Path) -> None:
    sql = "SELECT City FROM customers WHERE CustomerID IN (SELECT CustomerID FROM orders)"
    assert trace(shop, sql, read_schema(shop))["complete"] is False


def test_chart_rules() -> None:
    assert choose(["n"], [[3]]).type == "number"
    assert choose(["year", "n"], [[2001, 1], [2002, 4]]).type == "line"
    assert choose(["city", "n"], [["a", 1], ["b", 2]]).type == "bar"
    assert choose(["x", "y"], [[i, i * 2] for i in range(12)]).type == "scatter"
    assert choose(["a", "b"], [["x", "y"]]).type == "table"
