"""Put the results table into docs/RESULTS.md from saved files. Stdlib only.

Run scripts/make_tables.py first: it writes reports/results.json. This script only formats it.
Usage: python docs/make_table.py
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
MISSING = "not run yet"
MODELS = (("Untrained", "Untrained (baseline)"), ("SFT", "SFT"), ("SFT + GRPO", "SFT + GRPO"))
COLUMNS = (
    ("dev EX", "Dev EX % [95% CI]"),
    ("robust EX", "Robust EX % [95% CI]"),
    ("lucky rate", "Lucky, % of correct"),
    ("lucky coverage", "Correct answers checkable %"),
    ("refusal recall", "Refusal recall %"),
    ("false refusals", "False refusals %"),
)


def load(path: str) -> Any:
    file = ROOT / path
    return json.loads(file.read_text(encoding="utf-8")) if file.is_file() else None


def row(cells: list[str]) -> str:
    return "| " + " | ".join(cells) + " |"


def results_block() -> str:
    results = load("reports/results.json") or {}
    ours = {r["model"]: r for r in results.get("main_table", [])}
    lines = [row(["Model", *(title for _, title in COLUMNS)]), row(["---"] * (len(COLUMNS) + 1))]
    for key, label in MODELS:
        found = ours.get(key, {})
        cells = [MISSING if found.get(c) is None else str(found[c]) for c, _ in COLUMNS]
        lines.append(row([label, *cells]))
    for ref in results.get("references", []):
        label = f"*{ref['model']}* (published: {ref['source']}; {ref['setup']})"
        lines.append(row([label, str(ref["dev EX"]), *["-"] * (len(COLUMNS) - 1)]))
    for diff in results.get("differences", []):
        low, high = diff["ci95"]
        lines.append(
            f"\nPaired difference, {diff['comparison']}: {diff['difference']:.1f} points "
            f"[{low:.1f}, {high:.1f}] on {diff['n']} questions: {diff['verdict']}."
        )
    return "\n".join(lines)


def run(name: str) -> Any:
    saved = load(f"reports/runs/{name}.json")
    return saved["results"] if saved else None


def shown(entry: dict[str, Any]) -> str:
    low, high = entry["ci95"]
    return f"{entry['value']:.1f}% [{low:.1f}, {high:.1f}]"


def untrained_block() -> str:
    """What the model does before any training, in plain words."""
    dev, coverage = run("score_base_dev"), run("coverage_base_dev")
    if not (dev and coverage):
        return f"Untrained model: {MISSING}."
    counts = coverage["base_dev"].values()
    correct, checked, lucky = (sum(c[k] for c in counts) for k in ("correct", "covered", "lucky"))
    lines = [
        f"**Before any training**, on all {dev['n']:,} dev questions (95% intervals in brackets):",
        "",
        f"- **EX {shown(dev['ex'])}:** the answer matches the reference answer.",
        f"- **Robust EX {shown(dev['robust_ex'])}:** it also matches on altered copies of the database.",
        f"- **Lucky answers:** right on the original but wrong on a copy. {lucky} of the {correct} correct "
        f"answers ({dev['lucky_rate']:.1f}%). The test could check {checked} of the {correct} "
        f"({dev['coverage']:.1f}%).",
        f"- **Runs at all:** {dev['executable']['value']:.0f}% of its SQL executes.",
    ]
    sets = (("val_refusal", "validation"), ("dev_refusal", "dev"), ("handmade_refusal", "hand-written"))
    found = [(label, r) for name, label in sets if (r := run(f"score_base_{name}"))]
    if len(found) == len(sets):
        parts = ", ".join(
            f"{r['refusal_recall']['value']:.0f}% of {r['unanswerable']} ({label})" for label, r in found
        )
        never = all(r["refusal_recall"]["value"] == 0 for _, r in found)
        opening = "**It never refuses.**" if never else "**Refusals.**"
        lines.append(f"- {opening} Refusal recall on unanswerable questions: {parts}.")
    return "\n".join(lines)


def grpo_block() -> str:
    """What the reinforcement learning run did, and why its model is served."""
    grpo, choice = run("grpo"), run("served_choice")
    results = load("reports/results.json") or {}
    diff = next((d for d in results.get("differences", []) if d["comparison"] == "grpo minus sft"), None)
    if not (grpo and choice and diff):
        return f"GRPO: {MISSING}."
    low, high = diff["ci95"]
    sft, rl = (choice["scores"][s]["robust_ex"] for s in ("sft", "grpo"))
    gain = "gave no measurable gain over SFT" if low <= 0 else "gave a measurable gain over SFT"
    name = "SFT + GRPO" if choice["served"] == "grpo" else "SFT"
    return (
        f"**The GRPO run was only {grpo['steps']} steps ({grpo['seconds'] / 60:.0f} minutes) and {gain}:** "
        f"{diff['difference']:+.1f} points on dev, 95% interval [{low:+.1f}, {high:+.1f}].\n\n"
        f"The app still serves {name}, because a rule fixed before any trained score existed picks the "
        f"higher robust EX on {rl['n']} validation questions: {shown(rl)} with GRPO, {shown(sft)} without "
        "(`reports/runs/served_choice.json`). The intervals overlap almost completely, so this does not "
        "show that it is the better model."
    )


def prompt_block() -> str:
    choice = run("prompt_choice")
    if not choice:
        return f"Prompt choice: {MISSING}."
    with_, without = (choice["scores"][k]["ex"] for k in ("prompt", "prompt_noexamples"))
    chosen = "without" if choice["chosen"] == "prompt_noexamples" else "with"
    overlap = with_["ci95"][1] >= without["ci95"][0] and without["ci95"][1] >= with_["ci95"][0]
    note = (
        " The intervals overlap, so this does not show that examples hurt."
        if overlap
        else ""
    )
    return (
        f"The prompt was chosen with the untrained model on {without['n']} validation questions, by a "
        "rule written beforehand (higher EX wins). EX without example values in the schema: "
        f"{shown(without)}; with them: {shown(with_)}. We use the prompt {chosen} examples.{note}"
    )


def check_block() -> str:
    check = load("reports/metric_check.json")
    if not check:
        return f"Metric check: {MISSING}."
    lines = [
        row(["Gold SQL version", "Prediction file", "Our EX %", "Published EX %", "Timeouts"]),
        row(["---"] * 5),
    ]
    for version, models in check["scores"].items():
        for model, s in models.items():
            lines.append(row([version, model, str(s["ex"]), str(s["published"]), str(s["timeouts"])]))
    verdict = "passed" if check["passed"] else "failed"
    lines.append(
        f"\nResult: {verdict} (tolerance {check['tolerance']} point, both models, gold version "
        f"{', '.join(check['passing_gold_versions']) or 'none'})."
    )
    gold = load("reports/runs/gold_vs_gold_dev.json")
    if gold:
        r = gold["results"]["overall"]
        lines.append(
            f"Gold scored against gold on dev: {r['correct']} of {r['n']} correct "
            f"(the rest: {gold['results']['statuses'].get('timeout', 0)} timeouts)."
        )
    return "\n".join(lines)


def put(text: str, name: str, body: str) -> str:
    start, end = f"<!-- {name}:start -->", f"<!-- {name}:end -->"
    head, rest = text.split(start, 1)
    tail = rest.split(end, 1)[1]
    return f"{head}{start}\n{body}\n{end}{tail}"


def main() -> None:
    readme = ROOT / "docs/RESULTS.md"
    text = readme.read_text(encoding="utf-8")
    blocks = {
        "untrained": untrained_block(),
        "results": results_block(),
        "grpo": grpo_block(),
        "prompt": prompt_block(),
        "check": check_block(),
    }
    for name, body in blocks.items():
        text = put(text, name, body)
    readme.write_text(text, encoding="utf-8", newline="\n")
    print("updated", readme)


if __name__ == "__main__":
    main()
