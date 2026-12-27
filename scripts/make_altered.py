"""Build altered copies under data/queryforge/altered/<split>/<db>/; originals are only read."""

from __future__ import annotations

import argparse
import json
import time

from queryforge.config import AlteredConfig, data_dir, load_config
from queryforge.data.bird import database_path
from queryforge.data.schema import bird_foreign_keys
from queryforge.runs import save_run
from queryforge.sql.altered import DiskBudgetExceeded, make_within_budget, total_bytes


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("split", choices=("train", "val", "dev"))
    parser.add_argument("--db", action="append", help="only these databases")
    args = parser.parse_args()
    data, config = data_dir(), load_config("altered", AlteredConfig)
    if args.split == "dev":
        root, tables = data / "dev" / "dev_databases", data / "dev" / "dev_tables.json"
        names = sorted(p.name for p in root.iterdir() if p.is_dir())
    else:
        root, tables = data / "train_databases", data / "train_tables.json"
        split = json.loads((data / "processed" / "split.json").read_text(encoding="utf-8"))
        names = split[args.split]
    keys = {e["db_id"]: bird_foreign_keys(e) for e in json.loads(tables.read_text(encoding="utf-8"))}
    out = data / "altered" / args.split
    built: dict[str, dict[str, object]] = {}
    failed: dict[str, str] = {}
    for name in args.db or names:
        start = time.monotonic()
        try:
            copies, cap = make_within_budget(database_path(root, name), out, config, keys.get(name, ()))
        except DiskBudgetExceeded as error:
            failed[name] = str(error)
            continue  # a smaller database may still fit
        except Exception as error:  # noqa: BLE001  one odd database must not stop the rest
            failed[name] = f"{type(error).__name__}: {error}"
            continue
        size = {kind: path.stat().st_size for kind, path in copies.items()}
        built[name] = {"leaf_row_cap": cap, "bytes": size}
        sizes = {k: f"{v / 1e6:.1f} MB" for k, v in size.items()}
        print(name, f"leaf_row_cap={cap}", sizes, f"{time.monotonic() - start:.0f}s", flush=True)
    path = save_run(
        f"altered_{args.split}",
        config.model_dump(mode="json"),
        config.seed,
        {"built": built, "failed": failed, "total_bytes": total_bytes(data / "altered"), "out": str(out)},
    )
    print(f"failed: {failed}\ntotal {total_bytes(data / 'altered') / 1e6:.0f} MB; run file: {path}")


if __name__ == "__main__":
    main()
