"""Pick GRPO prompts: questions whose sampled answers get different rewards under the SFT model.

`sample` needs the GPU; `select` runs SQL on the CPU after the lock is released.
"""

from __future__ import annotations

import argparse
import json
import random
import time
from dataclasses import asdict
from pathlib import Path
from typing import Any

from queryforge.config import data_dir, load_config
from queryforge.data.conversations import Prompter, SchemaStore, load_prompt
from queryforge.data.refusals import build_refusals
from queryforge.data.sets import load_set, read_examples
from queryforge.evaluate.generate import PREFILL_TOKENS, read_rows
from queryforge.runs import save_run, write_jsonl
from queryforge.train.settings import GrpoSettings
from queryforge.train.tasks import make_tasks

MINE_MINUTES = 5.0
BATCH = 4


def sample_splitting(
    model: Any, tokenizer: Any, prompts: list[list[int]], settings: GrpoSettings, ends: list[int]
) -> list[str]:
    """`num_generations` samples per prompt, in prompt order. Halves a batch that does not fit."""
    import torch

    width = max(map(len, prompts))
    pad = tokenizer.pad_token_id
    ids = [[pad] * (width - len(p)) + p for p in prompts]
    mask = [[0] * (width - len(p)) + [1] * len(p) for p in prompts]
    try:
        with torch.inference_mode():
            output = model.generate(
                input_ids=torch.tensor(ids, device=model.device),
                attention_mask=torch.tensor(mask, device=model.device),
                do_sample=True,
                temperature=settings.temperature,
                num_return_sequences=settings.num_generations,
                max_new_tokens=settings.max_completion_length,
                # long prompts are read in pieces, so that prefill memory stays small
                prefill_chunk_size=max(64, PREFILL_TOKENS // (len(prompts) * settings.num_generations)),
                eos_token_id=ends,
                pad_token_id=pad,
            )
        return list(tokenizer.batch_decode(output[:, width:], skip_special_tokens=True))
    except torch.cuda.OutOfMemoryError:
        if len(prompts) == 1:
            raise
    torch.cuda.empty_cache()
    half = len(prompts) // 2
    return sample_splitting(model, tokenizer, prompts[:half], settings, ends) + sample_splitting(
        model, tokenizer, prompts[half:], settings, ends
    )


def sample(settings: GrpoSettings, adapter: Path, out: Path) -> None:
    import torch

    from queryforge.train.model import load_for_generation, load_tokenizer

    torch.manual_seed(settings.seed)
    data = data_dir()
    tokenizer = load_tokenizer(settings.model)
    prompter = Prompter(tokenizer, load_prompt(), SchemaStore.bird(data))
    questions = load_set("train", data)
    questions = random.Random(settings.seed).sample(questions, min(len(questions), settings.mining_questions))
    model = load_for_generation(settings.model, adapter)
    done = {r["id"] for r in read_rows(out)}
    todo = [e for e in questions if e.id not in done]
    prompts = {e.id: prompter.ids(prompter.chat_text(prompter.messages(e))) for e in todo}
    todo = sorted((e for e in todo if len(prompts[e.id]) <= settings.max_prompt_length),
                  key=lambda e: (len(prompts[e.id]), e.id))
    ends = [tokenizer.eos_token_id, tokenizer.convert_tokens_to_ids("<|im_end|>")]
    random.Random(settings.seed).shuffle(todo)  # a time box must not keep only short prompts
    start = time.monotonic()
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("a", encoding="utf-8") as handle:
        for first in range(0, len(todo), BATCH):
            if time.monotonic() - start > MINE_MINUTES * 60:
                break
            batch = todo[first : first + BATCH]
            texts = sample_splitting(
                model, tokenizer, [prompts[e.id] for e in batch], settings, sorted(set(ends))
            )
            n = settings.num_generations
            for index, example in enumerate(batch):
                row = asdict(example) | {"samples": texts[index * n : (index + 1) * n]}
                handle.write(json.dumps(row, ensure_ascii=False) + "\n")
            handle.flush()


def select(settings: GrpoSettings, samples: Path) -> dict[str, Any]:
    from queryforge.train.rewards import RewardPool

    data = data_dir()
    store = SchemaStore.bird(data)
    rows = read_rows(samples)
    examples = read_examples(samples)
    tasks = make_tasks(examples, store, data, "train")
    pool = RewardPool(settings.rewards)
    jobs = [(tasks[r["id"]], text) for r in rows for text in r["samples"]]
    scored = iter(pool.score(jobs))
    pool.close()
    mixed, groups = [], []
    for example, row in zip(examples, rows):
        values = [next(scored).value for _ in row["samples"]]
        groups.append(values)
        if len(set(values)) > 1:
            mixed.append(example)
    share = settings.refusal_fraction
    count = round(len(mixed) * share / (1 - share))
    refusals = build_refusals(load_set("train", data), store, count, settings.seed + 1)
    chosen = mixed + refusals
    random.Random(settings.seed).shuffle(chosen)
    out = data / "processed" / "grpo_prompts.jsonl"
    write_jsonl(out, (asdict(e) for e in chosen))
    flat = [v for g in groups for v in g]
    return {
        "questions_sampled": len(groups),
        "mixed": len(mixed),
        "all_zero": sum(set(g) == {0.0} for g in groups),
        "all_one": sum(set(g) == {1.0} for g in groups),
        "mean_reward": sum(flat) / len(flat) if flat else None,
        "refusal_prompts": len(refusals),
        "prompts": str(out),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step", choices=["sample", "select"])
    parser.add_argument("--adapter", type=Path)
    parser.add_argument("--size", default="1p5b")
    args = parser.parse_args()
    settings = load_config(f"grpo_{args.size}", GrpoSettings)
    samples = data_dir() / "runs" / "mine" / "samples.jsonl"
    if args.step == "sample":
        sample(settings, args.adapter, samples)
        return
    result = select(settings, samples)
    save_run("grpo_mining", settings.model_dump(mode="json"), settings.seed, result)
    print(result)


if __name__ == "__main__":
    main()
