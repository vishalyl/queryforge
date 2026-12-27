import json
import shutil
from pathlib import Path

import pytest

from queryforge.config import DataConfig, data_dir, load_config
from queryforge.data.bird import Question, load_questions
from queryforge.data.split import family, make_split
from queryforge.data.verify import arrived, logged_databases, record_arrivals
from tests.conftest import build_shop

CONFIG = load_config("data", DataConfig)


def questions(db: str, count: int) -> list[Question]:
    return [Question(f"{db}-{i}", db, "q", "", "SELECT 1", None) for i in range(count)]


def record(size: int, count: int, accepted: bool = True) -> dict[str, object]:
    return {"bytes": size, "questions": count, "accepted": accepted}


def test_split_is_by_database_and_excludes_dev() -> None:
    subset = {
        "databases": {
            "hockey": record(9, 207),
            "university": record(5, 150),
            "olympics": record(6, 169),
            "restaurant": record(1, 117),
            "toxicology": record(1, 50),
            "menu": record(2, 10, False),
        }
    }
    asked = [q for db, r in subset["databases"].items() for q in questions(db, int(str(r["questions"])))]
    split = make_split(subset, asked, ["toxicology"], CONFIG)
    assert split.val == ("hockey", "olympics", "university")
    assert split.train == ("restaurant",)
    assert not set(split.train) & set(split.val)
    assert len(split.val_sample) == 300 and split == make_split(subset, asked, ["toxicology"], CONFIG)
    assert {i.split("-")[0] for i in split.val_sample} == set(split.val)


def test_missing_val_databases_are_replaced_by_small_ones_without_siblings() -> None:
    subset = {
        "databases": {
            "olympics": record(9, 169),
            "movie": record(1, 46),
            "movie_3": record(2, 300),
            "restaurant": record(3, 117),
            "craftbeer": record(4, 6),
            "sales": record(5, 100),
            "genes": record(6, 23),
        }
    }
    split = make_split(subset, [], [], CONFIG)
    assert split.val == ("craftbeer", "olympics", "restaurant", "sales")
    assert {"movie", "movie_3", "genes"} <= set(split.train)
    assert family("movies_4") == family("movie_3") == "movie"


def test_only_complete_files_count_as_arrived(tmp_path: Path) -> None:
    for name, files in {
        "done": ["done.sqlite"],
        "half": ["half.sqlite.part"],
        "dropped": ["dropped.sqlite"],
    }.items():
        (tmp_path / name).mkdir()
        for file in files:
            (tmp_path / name / file).write_bytes(b"x")
    log = tmp_path / "log.jsonl"
    log.write_text('{"db": "dropped", "kept": false}\n{"progress": 0.5}\n{"db": "ha', encoding="utf-8")
    assert arrived(tmp_path, logged_databases(log)) == ["done"]


def test_record_arrivals_accepts_good_and_rejects_bad(tmp_path: Path) -> None:
    for name in ("good", "broken"):
        (tmp_path / "train_databases" / name).mkdir(parents=True)
    good = build_shop(tmp_path / "train_databases" / "good" / "good.sqlite")
    (tmp_path / "train_databases" / "broken" / "broken.sqlite").write_bytes(b"not a database" * 100)
    entry = {"db_id": "good", "table_names_original": ["orders"], "column_names_original": [[0, "Amount"]]}
    (tmp_path / "train_tables.json").write_text(json.dumps([entry]), encoding="utf-8")
    asked = questions("good", 3) + questions("broken", 1)
    subset = record_arrivals(tmp_path, asked, CONFIG)["databases"]
    assert subset["good"]["accepted"] and subset["good"]["gold_pass_rate"] == 1.0
    assert not subset["broken"]["accepted"]
    shutil.copy(good, tmp_path / "copy")
    assert record_arrivals(tmp_path, asked, CONFIG)["databases"] == subset


@pytest.mark.skipif(not (data_dir() / "processed" / "split.json").is_file(), reason="split not made yet")
def test_saved_split_has_no_overlap_and_no_dev_database() -> None:
    split = json.loads((data_dir() / "processed" / "split.json").read_text(encoding="utf-8"))
    dev = {q.db_id for q in load_questions(data_dir() / "dev" / "dev.json", "dev")}
    train, val = set(split["train"]), set(split["val"])
    assert train and val and not train & val
    assert len(dev) == 11 and not dev & (train | val)
