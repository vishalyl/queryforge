"""Five-minute probe: memory, training and generation speed, one GRPO step.

The numbers only size the time boxes; they are not results about the model's quality.
"""

from __future__ import annotations

import argparse
import itertools
import random
import time
from typing import Any

from queryforge.config import data_dir, load_config
from queryforge.data.bird import load_questions
from queryforge.data.conversations import Prompter, SchemaStore, from_question, group_turns, load_prompt
from queryforge.runs import save_run
from queryforge.train.model import load_for_generation, load_for_training, load_tokenizer
from queryforge.train.settings import GenerationSettings, GrpoSettings, SftSettings


def _peak_gb() -> float:
    import torch

    return round(torch.cuda.max_memory_reserved() / 2**30, 2)


def _reset() -> None:
    import gc

    import torch

    gc.collect()
    torch.cuda.empty_cache()
    torch.cuda.reset_peak_memory_stats()


def probe_generation(settings: SftSettings, tokenizer: Any, prompts: list[list[int]]) -> dict[str, Any]:
    import torch

    from queryforge.evaluate.generate import generate_batch, token_batches

    _reset()
    model = load_for_generation(settings.model)
    generation = GenerationSettings()
    out: dict[str, Any] = {"precision": "bf16", "loaded_gb": _peak_gb()}
    ordered = sorted(prompts, key=len, reverse=True)
    generate_batch(model, tokenizer, ordered[:8], 8)  # warm-up, not timed
    for budget, rows in ((generation.batch_tokens, generation.batch_size), (8000, 8)):
        _reset()
        batches = token_batches([len(p) for p in ordered], budget, rows)
        torch.cuda.synchronize()
        start = time.perf_counter()
        tokens = 0
        for indices in batches:
            texts, count = generate_batch(
                model, tokenizer, [ordered[i] for i in indices], generation.max_new_tokens, return_tokens=True
            )
            tokens += count
        torch.cuda.synchronize()
        seconds = time.perf_counter() - start
        out[f"budget{budget}"] = {
            "questions": len(ordered),
            "batches": len(batches),
            "seconds": round(seconds, 2),
            "new_tokens": tokens,
            "prompt_tokens": sum(map(len, ordered)),
            "new_tokens_per_s": round(tokens / seconds, 1),
            "questions_per_s": round(len(ordered) / seconds, 3),
            "peak_gb": _peak_gb(),
        }
        out["sample_output"] = texts[0][:300]
        print(out, flush=True)
    del model
    return out


def probe_sft(model: Any, settings: SftSettings, rows: list[tuple[list[int], list[int]]]) -> dict[str, Any]:
    import torch

    from queryforge.train.sft import assistant_loss

    optimizer = torch.optim.AdamW((p for p in model.parameters() if p.requires_grad), lr=1e-4)
    model.train()

    def step(batch: list[tuple[list[int], list[int]]]) -> int:
        for ids, labels in batch:
            (assistant_loss(model, ids, labels) / len(batch)).backward()
        optimizer.step()
        optimizer.zero_grad(set_to_none=True)
        return sum(len(ids) for ids, _ in batch)

    longest = max(rows, key=lambda r: len(r[0]))
    step([longest] * 2)  # warm-up and the worst case for memory
    stream = itertools.cycle(rows)
    steps, tokens = 6, 0
    torch.cuda.synchronize()
    start = time.perf_counter()
    for _ in range(steps):
        tokens += step([next(stream) for _ in range(settings.accumulation)])
    torch.cuda.synchronize()
    seconds = time.perf_counter() - start
    return {
        "optimizer_steps": steps,
        "tokens": tokens,
        "seconds": round(seconds, 2),
        "tokens_per_s": round(tokens / seconds, 1),
        "seconds_per_step": round(seconds / steps, 2),
        "longest_sequence": len(longest[0]),
        "peak_gb": _peak_gb(),
    }


def probe_grpo(model: Any, settings: GrpoSettings, tokenizer: Any, prompts: list[str]) -> dict[str, Any]:
    from queryforge.train.grpo import build_trainer

    def reward(completions: list[str], **_: Any) -> list[float]:
        return [random.random() for _ in completions]

    trainer = build_trainer(model, tokenizer, settings, prompts, reward, data_dir() / "runs" / "probe", 3)
    before = {n: p.detach().clone() for n, p in model.named_parameters() if p.requires_grad}
    times: list[float] = []
    from transformers import TrainerCallback

    class Clock(TrainerCallback):  # type: ignore[misc]
        def on_step_end(self, *args: Any, **kwargs: Any) -> None:
            times.append(time.perf_counter())

    trainer.add_callback(Clock())
    start = time.perf_counter()
    trainer.train()
    changed = sum(
        bool((p.detach() != before[n]).any()) for n, p in model.named_parameters() if n in before
    )
    return {
        "steps": len(times),
        "first_step_s": round(times[0] - start, 1),
        "step_s": round((times[-1] - times[0]) / max(1, len(times) - 1), 1),
        "weights_changed": changed,
        "trainable_tensors": len(before),
        "peak_gb": _peak_gb(),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--size", default="1p5b")
    parser.add_argument("--parts", nargs="+", default=["generation", "sft", "grpo"])
    parser.add_argument("--run", default="probe")
    args = parser.parse_args()
    import torch

    started = time.time()
    sft = load_config(f"sft_{args.size}", SftSettings)
    grpo = load_config(f"grpo_{args.size}", GrpoSettings)
    tokenizer = load_tokenizer(sft.model)
    data = data_dir()
    prompter = Prompter(tokenizer, load_prompt(), SchemaStore.bird())
    arrived = {p.stem for p in (data / "train_databases").glob("*/*.sqlite")}
    questions = [q for q in load_questions(data / "train.json", "train") if q.db_id in arrived]
    examples = [from_question(q) for q in random.Random(17).sample(questions, 200)]
    turns = group_turns(examples, sft.max_turns, sft.single_turn_fraction, random.Random(17))
    rows = [prompter.encode_turns(t, sft.max_length) for t in turns]
    rows = [r for r in rows if r[0]]
    texts = [prompter.chat_text(prompter.messages(e)) for e in examples[:64]]
    prompts = [prompter.ids(t) for t in texts]
    results: dict[str, Any] = {
        "gpu": torch.cuda.get_device_name(0),
        "torch": torch.__version__,
        "databases_used": len(arrived),
        "mean_prompt_tokens": round(sum(map(len, prompts)) / len(prompts)),
        "mean_sequence_tokens": round(sum(len(r[0]) for r in rows) / len(rows)),
        "questions_per_sequence": round(len(examples) / len(turns), 2),
    }

    def save() -> None:
        results["wall_s"] = round(time.time() - started)
        path = save_run(f"{args.run}_{args.size}", sft.model_dump(mode="json"), sft.seed, results)
        print(results, "\n", path, flush=True)

    if "generation" in args.parts:
        results["generation"] = probe_generation(sft, tokenizer, prompts)
        save()
    if {"sft", "grpo"} & set(args.parts):
        _reset()
        model = load_for_training(sft.model, sft.lora)
        if "sft" in args.parts:
            results["sft"] = probe_sft(model, sft, rows)
            save()
        if "grpo" in args.parts:
            _reset()
            results["grpo"] = probe_grpo(model, grpo, tokenizer, texts)
            save()


if __name__ == "__main__":
    main()
