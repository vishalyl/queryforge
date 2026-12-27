from pathlib import Path

from queryforge.config import load_config
from queryforge.data.schema import ForeignKey, bird_foreign_keys, read_schema
from queryforge.data.schema_text import PromptConfig, render, user_prompt


def config(**changes: object) -> PromptConfig:
    return load_config("prompt", PromptConfig).model_copy(update=changes)


def add_descriptions(shop: Path) -> None:
    folder = shop.parent / "database_description"
    folder.mkdir()
    text = (
        "original_column_name,column_name,column_description,data_format,value_description\n"
        'Segment,segment,"size  of the\ncompany",text,SME or LAM \xe9\n'
    )
    (folder / "customers.csv").write_bytes(text.encode("cp1252"))


def test_reads_tables_keys_examples_and_descriptions(shop: Path) -> None:
    add_descriptions(shop)
    schema = read_schema(shop)
    tables = {t.name: t for t in schema.tables}
    assert list(tables) == ["customers", "orders", "items"]
    assert tables["items"].primary_key == ("OrderID", "Line")
    segment = tables["customers"].columns[1]
    assert (segment.type, segment.examples) == ("text", ("SME", "LAM"))
    assert segment.description == "size of the company; SME or LAM \xe9"
    assert ForeignKey("orders", ("CustomerID",), "customers", ("CustomerID",)) in schema.foreign_keys
    assert ForeignKey("items", ("OrderID",), "orders", ("OrderID",)) in schema.foreign_keys


def test_extra_keys_from_tables_json_are_merged_once(shop: Path) -> None:
    entry = {
        "table_names_original": ["Customers", "Orders"],
        "column_names_original": [[-1, "*"], [0, "customerid"], [1, "CUSTOMERID"]],
        "foreign_keys": [[2, 1]],
    }
    keys = read_schema(shop, extra_foreign_keys=bird_foreign_keys(entry)).foreign_keys
    assert len(keys) == 2


def test_prompt_text_is_deterministic_and_compact(shop: Path) -> None:
    first = render(read_schema(shop), config(examples=True))
    assert first == render(read_schema(shop), config(examples=True))
    assert "customers(`CustomerID` integer PK, `Segment` text ['SME','LAM']" in first.text
    assert "FK: orders.CustomerID = customers.CustomerID" in first.text
    assert first.dropped == () and "--" not in first.text


def test_trimming_order_and_keys_survive(shop: Path) -> None:
    add_descriptions(shop)
    schema = read_schema(shop)
    full = render(schema, config(descriptions=True))
    assert "-- size of the company" in full.text
    small = render(schema, config(descriptions=True, examples=True, max_schema_tokens=60), len)  # one token per char
    assert small.dropped[:3] == ("descriptions", "examples", "types")
    assert len(small.text) <= 60
    medium = render(schema, config(max_schema_tokens=200), len)
    assert "`CustomerID`" in medium.text and len(medium.text) <= 200
    assert "Full Name" not in medium.text


def test_user_prompt_omits_empty_hint() -> None:
    assert user_prompt("d", "t(`a`)", "why?") == "Database: d\nt(`a`)\nQuestion: why?"
    assert "Hint: x" in user_prompt("d", "t(`a`)", "why?", "x")
