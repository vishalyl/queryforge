from __future__ import annotations

from pathlib import Path

from queryforge.data.conversations import Example, SchemaStore, group_turns, hide, target_text
from queryforge.data.refusals import build_refusals, hide_needed
from queryforge.data.schema_text import PromptConfig, render
from queryforge.data.leakage import SplitData, check, training_drop_list
from queryforge.evaluate.generate import token_batches

import random

QUESTION = Example(
    "q1", "shop", "Which segment has most orders?", "", "SELECT Segment FROM customers WHERE City = 'Pune'"
)


def store_for(shop: Path) -> SchemaStore:
    return SchemaStore((shop.parent.parent,), {})


def test_hidden_column_is_absent_from_the_prompt(shop: Path) -> None:
    store = store_for(shop)
    made = hide_needed(QUESTION, store, "missing_column", random.Random(1))
    assert made is not None and not made.answerable and made.missing
    column = made.missing.split(".")[1]
    text = render(hide(store.get("shop"), made.hidden), PromptConfig(version=1, system="s")).text
    assert f"`{column}`" not in text
    assert target_text(made) == f"CANNOT_ANSWER: {made.missing}"


def test_hidden_table_takes_its_foreign_keys_with_it(shop: Path) -> None:
    store = store_for(shop)
    schema = hide(store.get("shop"), ("customers",))
    assert [t.name for t in schema.tables] == ["orders", "items"]
    assert all("customers" not in (k.table, k.ref_table) for k in schema.foreign_keys)


def test_a_hint_that_names_the_item_blocks_it(shop: Path) -> None:
    told = Example("q2", "shop", "?", "City means town; Segment is the class", QUESTION.gold_sql)
    assert hide_needed(told, store_for(shop), "missing_column", random.Random(1)) is None


def test_refusals_are_deterministic(shop: Path) -> None:
    store = store_for(shop)
    first = build_refusals([QUESTION], store, 1, seed=17)
    assert first == build_refusals([QUESTION], store, 1, seed=17)
    assert len(first) == 1


def test_turns_share_a_schema_and_keep_every_question() -> None:
    examples = [Example(str(i), "a" if i % 2 else "b", "q", "", "SELECT 1") for i in range(30)]
    turns = group_turns(examples, 4, 0.25, random.Random(3))
    assert sorted(e.id for t in turns for e in t) == sorted(e.id for e in examples)
    assert all(len({e.db_id for e in t}) == 1 and len(t) <= 4 for t in turns)


def test_leakage_finds_near_duplicate_questions() -> None:
    def split(db: str, ident: str, text: str) -> SplitData:
        return SplitData({db: frozenset({"t"})}, [Example(ident, db, text, "", "SELECT 1")], {db: db})

    report = check(
        {
            "train": split("a", "t1", "How many schools are there in Fresno county?"),
            "dev": split("b", "d1", "How many schools are there in Fresno County"),
        }
    )
    assert report["train|dev"]["shared_databases"] == []
    assert training_drop_list(report) == ["t1"]


def test_token_batches_respect_the_budget_and_keep_every_row() -> None:
    lengths = [900, 800, 700, 100, 100, 100, 100]
    batches = token_batches(lengths, budget=1800, max_rows=3)
    assert [i for b in batches for i in b] == list(range(7))
    assert all(len(b) <= 3 and max(lengths[i] for i in b) * len(b) <= 1800 for b in batches)
