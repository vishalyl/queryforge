"""Greedy batched generation, saved batch by batch so that an interrupted run resumes."""

from __future__ import annotations

import argparse
import json
import re
import time
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from queryforge.config import REPO, data_dir, load_config
from queryforge.data.conversations import REFUSAL_PREFIX, Example, Prompter

_FENCE = re.compile(r"```(?:sql|sqlite)?\s*(.*?)(?:```|$)", re.IGNORECASE | re.DOTALL)
PREFILL_TOKENS = 8_000
_START = re.compile(r"\b(SELECT|WITH)\b", re.IGNORECASE)


@dataclass(frozen=True)
class Answer:
    sql: str  # empty when refused
    refused: bool
    missing: str | None = None


def parse_output(text: str) -> Answer:
    """Read the model's reply the same way for every stage."""
    reply = text.replace("<|im_end|>", "").replace("<|endoftext|>", "").strip()
    if reply.upper().startswith(REFUSAL_PREFIX):
        missing = reply[len(REFUSAL_PREFIX) :].strip().splitlines()
        return Answer("", True, missing[0].strip() if missing else None)
    fenced = _FENCE.search(reply)
    if fenced:
        reply = fenced.group(1).strip()
    start = _START.search(reply)
    if start and not reply.startswith("("):
        reply = reply[start.start() :]
    return Answer(_first_statement(reply), False)


def _first_statement(text: str) -> str:
    """Cut at the first semicolon or blank line that is not inside quotes."""
    quote = ""
    for index, char in enumerate(text):
        if quote:
            quote = "" if char == quote else quote
        elif char in "'\"`":
            quote = char
        elif char == ";" or text.startswith("\n\n", index):
            return text[:index].strip()
    return text.strip()


def generate_batch(
    model: Any,
    tokenizer: Any,
    prompts: Sequence[list[int]],
    max_new_tokens: int,
    return_tokens: bool = False,
) -> Any:
    import torch

    width = max(map(len, prompts))
    pad = tokenizer.pad_token_id
    ids = torch.tensor([[pad] * (width - len(p)) + p for p in prompts], device=model.device)
    mask = torch.tensor([[0] * (width - len(p)) + [1] * len(p) for p in prompts], device=model.device)
    ends = {tokenizer.eos_token_id, tokenizer.convert_tokens_to_ids("<|im_end|>")}
    with torch.inference_mode():
        out = model.generate(
            input_ids=ids,
            attention_mask=mask,
            max_new_tokens=max_new_tokens,
            do_sample=False,
            temperature=None,
            top_p=None,
            top_k=None,
            # a long left-padded batch is read in pieces, so that prefill memory stays small
            prefill_chunk_size=max(64, PREFILL_TOKENS // len(prompts)),
            eos_token_id=sorted(e for e in ends if e is not None),
            pad_token_id=pad,
        )
    new = out[:, width:].tolist()
    texts = tokenizer.batch_decode(new, skip_special_tokens=True)
    if not return_tokens:
        return texts
    return texts, sum(next((i + 1 for i, t in enumerate(row) if t in ends), len(row)) for row in new)


def token_batches(lengths: Sequence[int], budget: int, max_rows: int) -> list[list[int]]:
    """Group indices (given longest first) so that rows x longest length stays within `budget`."""
    batches: list[list[int]] = []
    current: list[int] = []
    width = 0
    for index, length in enumerate(lengths):
        longest = max(width, length)
        if current and (len(current) == max_rows or longest * (len(current) + 1) > budget):
            batches.append(current)
            current, longest = [], length
        current.append(index)
        width = longest
    if current:
        batches.append(current)
    return batches


def generate_splitting(
    model: Any, tokenizer: Any, prompts: Sequence[list[int]], max_new_tokens: int
) -> tuple[list[str], int]:
    """Greedy generation that halves a batch which does not fit in GPU memory."""
    import torch

    try:
        texts, tokens = generate_batch(model, tokenizer, prompts, max_new_tokens, return_tokens=True)
        return texts, tokens
    except torch.cuda.OutOfMemoryError:
        if len(prompts) == 1:
            raise
    torch.cuda.empty_cache()
    half = len(prompts) // 2
    first = generate_splitting(model, tokenizer, prompts[:half], max_new_tokens)
    second = generate_splitting(model, tokenizer, prompts[half:], max_new_tokens)
    return first[0] + second[0], first[1] + second[1]


def read_rows(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return rows


def generate_examples(
    model: Any,
    tokenizer: Any,
    prompter: Prompter,
    examples: Sequence[Example],
    out: Path,
    batch_tokens: int,
    max_rows: int,
    max_new_tokens: int,
) -> dict[str, Any]:
    """Append {id, output, ...} rows to `out`, skipping ids already there."""
    done = {row["id"] for row in read_rows(out)}
    todo = [e for e in examples if e.id not in done]
    prompts = {e.id: prompter.ids(prompter.chat_text(prompter.messages(e))) for e in todo}
    todo.sort(key=lambda e: (-len(prompts[e.id]), e.id))
    out.parent.mkdir(parents=True, exist_ok=True)
    start = time.perf_counter()
    tokens = 0
    with out.open("a", encoding="utf-8") as handle:
        finished = 0
        for indices in token_batches([len(prompts[e.id]) for e in todo], batch_tokens, max_rows):
            batch = [todo[i] for i in indices]
            texts, count = generate_splitting(model, tokenizer, [prompts[e.id] for e in batch], max_new_tokens)
            tokens += count
            for example, text in zip(batch, texts):
                trimmed = list(prompter.schema_text(example.db_id, example.hidden).dropped)
                row = asdict(example) | {
                    "output": text,
                    "prompt_tokens": len(prompts[example.id]),
                    "trimmed": trimmed,
                }
                handle.write(json.dumps(row, ensure_ascii=False) + "\n")
            handle.flush()
            finished += len(batch)
            elapsed = time.perf_counter() - start
            print(f"generated {finished}/{len(todo)} after {elapsed:.0f} s", flush=True)
    return {"generated": len(todo), "seconds": round(time.perf_counter() - start, 1), "new_tokens": tokens}


def main() -> None:
    from queryforge.data.conversations import SchemaStore, load_prompt, prompt_hash
    from queryforge.data.sets import load_set
    from queryforge.runs import save_run
    from queryforge.train.model import load_for_generation, load_tokenizer
    from queryforge.train.settings import GenerationSettings, SftSettings

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sets", nargs="+", required=True, help="e.g. val300 val_refusal dev")
    parser.add_argument("--stage", required=True, help="base | sft-<checkpoint> | grpo")
    parser.add_argument("--adapter", type=Path)
    parser.add_argument("--size", default="1p5b")
    parser.add_argument("--prompt", default="prompt", nargs="+", help="configs/<name>.yaml")
    args = parser.parse_args()
    settings = load_config(f"sft_{args.size}", SftSettings)
    generation = GenerationSettings()
    tokenizer = load_tokenizer(settings.model)
    store = SchemaStore.bird()
    names = [args.prompt] if isinstance(args.prompt, str) else args.prompt
    prompts = {n: load_prompt() if n == "prompt" else _named_prompt(n) for n in names}
    sets = {name: load_set(name, data_dir()) for name in args.sets}
    model = load_for_generation(settings.model, args.adapter, generation.precision)
    for name, examples in sets.items():
        for variant, prompt in prompts.items():
            stage = args.stage if variant == "prompt" else f"{args.stage}-{variant.split('_')[-1]}"
            run = f"{stage}_{name}"
            out = REPO / "reports" / "preds" / f"{run}.gen.jsonl"
            prompter = Prompter(tokenizer, prompt, store)
            stats = generate_examples(
                model,
                tokenizer,
                prompter,
                examples,
                out,
                generation.batch_tokens,
                generation.batch_size,
                generation.max_new_tokens,
            )
            if not stats["generated"] and (REPO / "reports" / "runs" / f"gen_{run}.json").is_file():
                continue  # nothing new: keep the record of the run that made the rows
            save_run(
                f"gen_{run}",
                generation.model_dump()
                | {"model": settings.model.model_dump(), "adapter": str(args.adapter or "")},
                settings.seed,
                stats
                | {
                    "outputs": str(out),
                    "n": len(examples),
                    "prompt_config": variant,
                    "prompt_hash": prompt_hash(variant),
                    "trimmed_prompts": sum(bool(r["trimmed"]) for r in read_rows(out)),
                },
            )


def _named_prompt(name: str) -> Any:
    from queryforge.data.schema_text import PromptConfig

    return load_config(name, PromptConfig)


if __name__ == "__main__":
    main()
