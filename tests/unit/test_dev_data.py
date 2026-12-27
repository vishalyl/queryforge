import json
from pathlib import Path

import pytest

from queryforge.config import data_dir
from queryforge.data.bird import database_path, load_questions
from queryforge.data.schema import read_schema
from queryforge.evaluate.metric import Item, score_all

DEV = data_dir() / "dev"
WRONG = json.loads((Path(__file__).parents[1] / "fixtures" / "wrong_dev.json").read_text(encoding="utf-8"))
pytestmark = [pytest.mark.dev_data, pytest.mark.skipif(not DEV.is_dir(), reason="BIRD dev not present")]


def test_dev_has_the_published_size() -> None:
    questions = load_questions(DEV / "dev.json", "dev")
    levels = [q.difficulty for q in questions]
    assert [levels.count(d) for d in ("simple", "moderate", "challenging")] == [925, 464, 145]
    assert len({q.db_id for q in questions}) == 11


def test_handmade_wrong_queries_fail_on_real_databases() -> None:
    gold = {q.id: q for q in load_questions(DEV / "dev.json", "dev")}
    pairs = [(gold[f"dev-{w['question_id']}"], w["sql"]) for w in WRONG]
    items = [
        Item(q.id, database_path(DEV / "dev_databases", q.db_id), q.gold_sql, wrong) for q, wrong in pairs
    ]
    verdicts = score_all(items, timeout_s=30, workers=2)
    assert {v.id: v.status for v in verdicts} == {i.id: "wrong" for i in items}


@pytest.mark.parametrize("db", sorted(p.name for p in (DEV / "dev_databases").glob("*") if p.is_dir()))
def test_every_dev_schema_reads(db: str) -> None:
    schema = read_schema(database_path(DEV / "dev_databases", db), max_examples=0)
    assert schema.tables and any(c.description for t in schema.tables for c in t.columns)
