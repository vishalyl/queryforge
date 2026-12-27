"""Compact prompt text for a schema, under a length cap. Never looks at gold SQL."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, replace

from queryforge.config import Strict
from queryforge.data.schema import Column, Schema, Table

TokenCounter = Callable[[str], int]


class PromptConfig(Strict):
    version: int
    system: str
    max_schema_tokens: int = 1400
    chars_per_token: float = 3.0
    examples: bool = True
    max_examples: int = 2
    example_chars: int = 24
    descriptions: bool = False
    description_chars: int = 60


@dataclass(frozen=True)
class SchemaText:
    text: str
    dropped: tuple[str, ...]  # empty when nothing was trimmed


@dataclass(frozen=True)
class _Show:
    descriptions: bool
    examples: bool
    types: bool


def estimate_tokens(chars_per_token: float) -> TokenCounter:
    """Stand-in used until a real tokenizer is passed in."""
    return lambda text: int(len(text) / chars_per_token) + 1


def render(schema: Schema, config: PromptConfig, count: TokenCounter | None = None) -> SchemaText:
    """Over the cap, drop in order: descriptions, example values, types, then non-key columns."""
    count = count or estimate_tokens(config.chars_per_token)
    show = _Show(config.descriptions, config.examples, True)
    dropped: list[str] = []
    text = _format(schema, show, config)
    for part in ("descriptions", "examples", "types"):
        if count(text) <= config.max_schema_tokens:
            break
        if getattr(show, part):
            show = replace(show, **{part: False})
            dropped.append(part)
            text = _format(schema, show, config)
    while count(text) > config.max_schema_tokens:
        smaller = _drop_column(schema)
        if smaller is None:
            break
        schema, name = smaller
        dropped.append(name)
        text = _format(schema, show, config)
    if count(text) > config.max_schema_tokens:
        text = _cut_lines(text, config.max_schema_tokens, count)
        dropped.append("lines")
    return SchemaText(text, tuple(dropped))


def _drop_column(schema: Schema) -> tuple[Schema, str] | None:
    """Remove the last column that is in no key from the widest table that has one."""
    keyed = {(k.table, c) for k in schema.foreign_keys for c in k.columns}
    keyed |= {(k.ref_table, c) for k in schema.foreign_keys for c in k.ref_columns}
    for table in sorted(schema.tables, key=lambda t: -len(t.columns)):
        free = [c for c in table.columns if not c.pk and (table.name, c.name) not in keyed]
        if not free:
            continue
        columns = tuple(c for c in table.columns if c.name != free[-1].name)
        tables = tuple(replace(t, columns=columns) if t.name == table.name else t for t in schema.tables)
        return replace(schema, tables=tables), f"{table.name}.{free[-1].name}"
    return None


def _cut_lines(text: str, limit: int, count: TokenCounter) -> str:
    lines = text.split("\n")
    while len(lines) > 1 and count("\n".join(lines)) > limit:
        lines.pop()
    return "\n".join(lines)


def _identifier(name: str) -> str:
    plain = name.isascii() and name.isidentifier()
    return name if plain else "`" + name.replace("`", "``") + "`"


def _column(column: Column, show: _Show, config: PromptConfig) -> str:
    text = "`" + column.name.replace("`", "``") + "`"
    if show.types and column.type:
        text += f" {column.type}"
    if column.pk:
        text += " PK"
    if show.examples and column.examples:
        values = column.examples[: config.max_examples]
        quoted = ("'" + v[: config.example_chars].replace("'", "''") + "'" for v in values)
        text += " [" + ",".join(quoted) + "]"
    if show.descriptions and column.description:
        text += f" -- {column.description[: config.description_chars].rstrip()}"
    return text


def _table(table: Table, show: _Show, config: PromptConfig) -> str:
    columns = ", ".join(_column(c, show, config) for c in table.columns)
    return f"{_identifier(table.name)}({columns})"


def _format(schema: Schema, show: _Show, config: PromptConfig) -> str:
    lines = [_table(t, show, config) for t in schema.tables]
    for key in schema.foreign_keys:
        pairs = " AND ".join(
            f"{_identifier(key.table)}.{_identifier(a)} = {_identifier(key.ref_table)}.{_identifier(b)}"
            for a, b in zip(key.columns, key.ref_columns, strict=True)
        )
        lines.append(f"FK: {pairs}")
    return "\n".join(lines)


def user_prompt(db_id: str, schema_text: str, question: str, evidence: str = "") -> str:
    hint = [f"Hint: {evidence}"] if evidence.strip() else []
    return "\n".join([f"Database: {db_id}", schema_text, *hint, f"Question: {question}"])
