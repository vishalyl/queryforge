from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

SHOP = """
CREATE TABLE customers (CustomerID INTEGER PRIMARY KEY, Segment TEXT NOT NULL, City TEXT, "Full Name" TEXT);
CREATE TABLE orders (OrderID INTEGER PRIMARY KEY, CustomerID INTEGER NOT NULL REFERENCES customers,
                     Amount REAL, Status TEXT CHECK (length(Status) < 40));
CREATE TABLE items (OrderID INTEGER REFERENCES orders(OrderID), Line INTEGER, Product TEXT,
                    PRIMARY KEY (OrderID, Line)) WITHOUT ROWID;
CREATE INDEX orders_by_customer ON orders(CustomerID);
CREATE VIEW paid AS SELECT * FROM orders WHERE Status = 'paid';
"""


def build_shop(path: Path) -> Path:
    conn = sqlite3.connect(path)
    conn.executescript(SHOP)
    cities = ["Chennai", "Pune", "Delhi", "Kochi"]
    conn.executemany(
        "INSERT INTO customers VALUES (?,?,?,?)",
        [(i, "SME" if i % 2 else "LAM", cities[i % 4], f"Person {i}") for i in range(1, 41)],
    )
    conn.executemany(
        "INSERT INTO orders VALUES (?,?,?,?)",
        [(i, 1 + i % 40, 10.0 * i, "paid" if i % 3 else "open") for i in range(1, 201)],
    )
    conn.executemany(
        "INSERT INTO items VALUES (?,?,?)", [(i, n, f"P{(i + n) % 7}") for i in range(1, 201) for n in (1, 2)]
    )
    conn.commit()
    conn.close()
    return path


@pytest.fixture
def shop(tmp_path: Path) -> Path:
    folder = tmp_path / "shop"
    folder.mkdir()
    return build_shop(folder / "shop.sqlite")
