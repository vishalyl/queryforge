"""Examples, prompts and the shared-schema conversations used for SFT.

The first turn has exactly the shape used at inference. Later turns reuse the schema and carry only
the hint and the question, so the same schema tokens train several questions.
"""

from __future__ import annotations

import json
import random
from collections import defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Protocol

from queryforge.config import REPO, data_dir, load_config
from queryforge.data.bird import Question, database_path
from queryforge.data.schema import Schema, bird_foreign_keys, read_schema
from queryforge.data.schema_text import PromptConfig, SchemaText, render, user_prompt
from queryforge.runs import sha256_file

REFUSAL_PREFIX = "CANNOT_ANSWER:"


@dataclass(frozen=True)
class Example:
    id: str
    db_id: str
    question: str
    evidence: str = ""
    gold_sql: str | None = None
    answerable: bool = True
    refusal_kind: str | None = None  # missing_column | missing_table | wrong_database
    missing: str | None = None
    hidden: tuple[str, ...] = ()  # "table" or "table.column" removed from the prompt schema
    difficulty: str | None = None
    source: str = "bird"


def from_question(question: Question) -> Example:
    return Example(
        question.id,
        question.db_id,
        question.question,
        question.evidence,
        question.gold_sql,
        difficulty=question.difficulty,
    )


def target_text(example: Example) -> str:
    """What the model should write."""
    if not example.answerable:
        return f"{REFUSAL_PREFIX} {example.missing}"
    assert example.gold_sql is not None
    return " ".join(example.gold_sql.split())


def hide(schema: Schema, hidden: Sequence[str]) -> Schema:
    """Remove tables or columns, and every foreign key that mentions them."""
    if not hidden:
        return schema
    gone_tables = {h.lower() for h in hidden if "." not in h}
    gone_columns = {tuple(h.lower().split(".", 1)) for h in hidden if "." in h}

    def kept(table: str, columns: Sequence[str]) -> bool:
        name = table.lower()
        return name not in gone_tables and not any((name, c.lower()) in gone_columns for c in columns)

    tables = tuple(
        replace(
            t, columns=tuple(c for c in t.columns if (t.name.lower(), c.name.lower()) not in gone_columns)
        )
        for t in schema.tables
        if t.name.lower() not in gone_tables
    )
    keys = tuple(
        k for k in schema.foreign_keys if kept(k.table, k.columns) and kept(k.ref_table, k.ref_columns)
    )
    return replace(schema, tables=tables, foreign_keys=keys)


class Tokenizer(Protocol):
    def encode(self, text: str, add_special_tokens: bool = ...) -> list[int]: ...

    def apply_chat_template(self, conversation: Any, **kwargs: Any) -> Any: ...


def load_prompt() -> PromptConfig:
    return load_config("prompt", PromptConfig)


def prompt_hash(name: str = "prompt") -> str:
    return sha256_file(REPO / "configs" / f"{name}.yaml")


@dataclass
class SchemaStore:
    """Schemas of the BIRD databases, read once. Official foreign keys are added."""

    roots: tuple[Path, ...]
    entries: dict[str, Any]
    _cache: dict[str, Schema] = field(default_factory=dict)

    @classmethod
    def bird(cls, data: Path | None = None) -> SchemaStore:
        data = data or data_dir()
        entries: dict[str, Any] = {}
        for tables in (data / "train_tables.json", data / "dev" / "dev_tables.json"):
            if tables.is_file():
                entries.update({e["db_id"]: e for e in json.loads(tables.read_text(encoding="utf-8"))})
        return cls((data / "train_databases", data / "dev" / "dev_databases"), entries)

    def path(self, db_id: str) -> Path:
        for root in self.roots:
            path = database_path(root, db_id)
            if path.is_file():
                return path
        raise FileNotFoundError(db_id)

    def get(self, db_id: str) -> Schema:
        if db_id not in self._cache:
            entry = self.entries.get(db_id)
            keys = bird_foreign_keys(entry) if entry else []
            self._cache[db_id] = read_schema(self.path(db_id), db_id, extra_foreign_keys=keys)
        return self._cache[db_id]


class Prompter:
    """Builds the token ids for one question, with the schema trimmed by the real tokenizer."""

    def __init__(self, tokenizer: Tokenizer, prompt: PromptConfig, store: SchemaStore) -> None:
        self.tokenizer, self.prompt, self.store = tokenizer, prompt, store
        self._texts: dict[tuple[str, tuple[str, ...]], SchemaText] = {}

    def count(self, text: str) -> int:
        return len(self.tokenizer.encode(text, add_special_tokens=False))

    def schema_text(self, db_id: str, hidden: tuple[str, ...] = ()) -> SchemaText:
        key = (db_id, hidden)
        if key not in self._texts:
            self._texts[key] = render(hide(self.store.get(db_id), hidden), self.prompt, self.count)
        return self._texts[key]

    def messages(self, example: Example) -> list[dict[str, str]]:
        schema = self.schema_text(example.db_id, example.hidden).text
        user = user_prompt(example.db_id, schema, example.question, example.evidence)
        return [{"role": "system", "content": self.prompt.system}, {"role": "user", "content": user}]

    def chat_text(self, messages: list[dict[str, str]]) -> str:
        text = self.tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        assert isinstance(text, str)
        return text

    def ids(self, text: str) -> list[int]:
        return self.tokenizer.encode(text, add_special_tokens=False)

    def encode_turns(self, turns: Sequence[Example], max_length: int) -> tuple[list[int], list[int]]:
        """input ids and labels (-100 outside the answers). Turns that do not fit are left out."""
        messages = self.messages(turns[0])
        ids: list[int] = []
        labels: list[int] = []
        for index, example in enumerate(turns):
            if index:
                hint = f"Hint: {example.evidence}\n" if example.evidence.strip() else ""
                messages.append({"role": "user", "content": f"{hint}Question: {example.question}"})
            prefix = self.ids(self.chat_text(messages))
            answer = self.ids(target_text(example) + "<|im_end|>")
            if len(prefix) + len(answer) > max_length:
                break
            labels += [-100] * (len(prefix) - len(ids)) + answer
            ids = prefix + answer
            messages.append({"role": "assistant", "content": target_text(example)})
        return ids, labels


def group_turns(
    examples: Sequence[Example], max_turns: int, single_fraction: float, rng: random.Random
) -> list[list[Example]]:
    """Shuffle questions into conversations that share one schema (same database, same hidden set)."""
    groups: dict[tuple[str, tuple[str, ...]], list[Example]] = defaultdict(list)
    for example in examples:
        groups[(example.db_id, example.hidden)].append(example)
    conversations: list[list[Example]] = []
    for key in sorted(groups):
        rows = rng.sample(groups[key], len(groups[key]))
        start = 0
        while start < len(rows):
            size = 1 if rng.random() < single_fraction else max_turns
            conversations.append(rows[start : start + size])
            start += size
    rng.shuffle(conversations)
    return conversations


EncodeFn = Callable[[Sequence[Example], int], tuple[list[int], list[int]]]
