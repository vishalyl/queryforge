"""Link each clause of a query to the tables, columns and foreign keys it touches.

Spans come from the token stream, so offsets refer to the SQL text exactly as written.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError
from sqlglot.optimizer.qualify import qualify
from sqlglot.optimizer.scope import traverse_scope
from sqlglot.tokenizer_core import Token, TokenType

from queryforge.data.schema import Schema

_STARTS = {
    TokenType.SELECT: "select",
    TokenType.FROM: "from",
    TokenType.WHERE: "where",
    TokenType.GROUP_BY: "group",
    TokenType.HAVING: "having",
    TokenType.ORDER_BY: "order",
    TokenType.LIMIT: "limit",
    TokenType.UNION: "set",
    TokenType.INTERSECT: "set",
    TokenType.EXCEPT: "set",
    TokenType.WITH: "cte",
}
_JOIN_PREFIX = {"LEFT", "RIGHT", "INNER", "OUTER", "CROSS", "NATURAL", "FULL"}
_NAMES = {TokenType.VAR, TokenType.IDENTIFIER}


@dataclass
class Clause:
    id: str
    kind: str
    start: int
    end: int
    scope: int
    tables: list[str] = field(default_factory=list)
    columns: list[str] = field(default_factory=list)
    edge_ids: list[str] = field(default_factory=list)


def edge_id(index: int) -> str:
    return f"e{index}"


class _Names:
    """Case-insensitive lookup of the schema's real table and column spellings."""

    def __init__(self, schema: Schema) -> None:
        self.tables = {t.name.lower(): t.name for t in schema.tables}
        self.columns = {t.name: {c.name.lower(): c.name for c in t.columns} for t in schema.tables}


def _tokens(sql: str) -> list[Token]:
    try:
        return sqlglot.Dialect.get_or_raise("sqlite").tokenize(sql)
    except SqlglotError:
        return []


def _spans(tokens: list[Token]) -> list[tuple[str, int, int, int]]:
    """(kind, first token, last token, scope) for every clause, in order of appearance."""
    found: list[list[Any]] = []
    open_clauses: dict[int, list[Any]] = {}  # paren depth -> clause still growing
    scopes: dict[int, int] = {}
    depth = next_scope = 0

    def close(level: int, last: int) -> None:
        clause = open_clauses.pop(level, None)
        if clause is not None:
            clause[2] = last

    for index, token in enumerate(tokens):
        if token.token_type == TokenType.L_PAREN:
            depth += 1
        elif token.token_type == TokenType.R_PAREN:
            close(depth, index - 1)
            scopes.pop(depth, None)
            depth -= 1
        elif token.token_type == TokenType.SEMICOLON:
            close(depth, index - 1)
        else:
            kind = _STARTS.get(token.token_type)
            first = index
            if token.token_type == TokenType.JOIN:
                kind = "join"
                while first and tokens[first - 1].text.upper().split()[0] in _JOIN_PREFIX:
                    first -= 1
            if kind is None:
                continue
            if depth not in scopes:
                scopes[depth] = next_scope
                next_scope += 1
            close(depth, first - 1)
            clause = [kind, first, len(tokens) - 1, scopes[depth]]
            found.append(clause)
            open_clauses[depth] = clause
    return [(k, a, b, s) for k, a, b, s in found]


def _aliases(
    tokens: list[Token], spans: list[tuple[str, int, int, int]], names: _Names
) -> dict[int, dict[str, str]]:
    """scope -> {alias or table name in lower case: real table name}."""
    result: dict[int, dict[str, str]] = {}
    for kind, first, last, scope in spans:
        if kind not in ("from", "join"):
            continue
        found = result.setdefault(scope, {})
        for i in range(first, last + 1):
            table = names.tables.get(tokens[i].text.lower())
            if table is None or (i and tokens[i - 1].token_type == TokenType.DOT):
                continue
            if i < last and tokens[i + 1].token_type == TokenType.DOT:
                continue
            found[table.lower()] = table
            j = i + 1
            if j <= last and tokens[j].token_type == TokenType.ALIAS:
                j += 1
            if j <= last and tokens[j].token_type in _NAMES:
                found[tokens[j].text.lower()] = table
    return result


def _link(
    clause: Clause,
    tokens: list[Token],
    span: tuple[int, int],
    aliases: dict[int, dict[str, str]],
    names: _Names,
) -> None:
    local = aliases.get(clause.scope, {})
    everywhere = {a: t for scope in aliases.values() for a, t in scope.items()}
    visible = {**everywhere, **local}
    order = list(dict.fromkeys([*local.values(), *everywhere.values()]))
    tables: dict[str, None] = {}
    columns: dict[str, None] = {}
    i, last = span
    while i <= last:
        text = tokens[i].text.lower()
        if i + 2 <= last and tokens[i + 1].token_type == TokenType.DOT and text in visible:
            table = visible[text]
            column = names.columns[table].get(tokens[i + 2].text.lower())
            tables[table] = None
            if column:
                columns[f"{table}.{column}"] = None
            i += 3
            continue
        if clause.kind in ("from", "join") and text in names.tables and names.tables[text] in order:
            tables[names.tables[text]] = None
        elif tokens[i].token_type in _NAMES or text in {c for t in order for c in names.columns[t]}:
            owner = next((t for t in order if text in names.columns[t]), None)
            is_alias = i and tokens[i - 1].token_type == TokenType.ALIAS
            if owner and not is_alias and tokens[i].token_type != TokenType.STRING:
                columns[f"{owner}.{names.columns[owner][text]}"] = None
                tables[owner] = None
        i += 1
    clause.tables, clause.columns = list(tables), list(columns)


def clauses(sql: str, schema: Schema) -> list[Clause]:
    tokens = _tokens(sql)
    names = _Names(schema)
    spans = _spans(tokens)
    aliases = _aliases(tokens, spans, names)
    result = []
    for number, (kind, first, last, scope) in enumerate(spans):
        clause = Clause(f"c{number}", kind, tokens[first].start, tokens[last].end + 1, scope)
        _link(clause, tokens, (first, last), aliases, names)
        used = set(clause.columns)
        for index, key in enumerate(schema.foreign_keys):
            ends = [f"{key.table}.{c}" for c in key.columns] + [
                f"{key.ref_table}.{c}" for c in key.ref_columns
            ]
            if kind in ("join", "where") and used.issuperset(ends):
                clause.edge_ids.append(edge_id(index))
        result.append(clause)
    return result


def used_names(sql: str, schema: Schema) -> tuple[set[str], set[str]]:
    """Lower-case (tables, "table.column") that the query reads. Empty sets if it cannot be parsed."""
    mapping = {t.name.lower(): {c.name.lower(): c.type or "text" for c in t.columns} for t in schema.tables}
    tables: set[str] = set()
    columns: set[str] = set()
    try:
        tree = sqlglot.parse_one(sql, read="sqlite")
        for node in tree.find_all(exp.Identifier):
            node.set("this", node.this.lower())
        tree = qualify(
            tree,
            schema=dict(mapping),
            dialect="sqlite",
            validate_qualify_columns=False,
            quote_identifiers=False,
            identify=False,
        )
        for scope in traverse_scope(tree):
            sources = {a: s.name for a, s in scope.sources.items() if isinstance(s, exp.Table)}
            tables.update(t for t in sources.values() if t in mapping)
            for column in scope.columns:
                table = sources.get(column.table)
                if table in mapping and column.name in mapping[table]:
                    columns.add(f"{table}.{column.name}")
    except (SqlglotError, RecursionError, KeyError, ValueError, AttributeError):
        pass
    return tables, columns
