"""QLoRA supervised fine-tuning on shared-schema conversations, inside a time box, resumable."""

from __future__ import annotations

import argparse
import json
import math
import random
import time
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import Any

from queryforge.config import data_dir, load_config
from queryforge.data.conversations import (
    Example,
    Prompter,
    SchemaStore,
    group_turns,
    load_prompt,
    prompt_hash,
)
from queryforge.data.refusals import build_refusals
from queryforge.data.sets import load_set
from queryforge.runs import save_run, sha256_file
from queryforge.train.settings import SftSettings

KEEP_CHECKPOINTS = 3


def training_examples(settings: SftSettings, store: SchemaStore, data: Path) -> list[Example]:
    """Training questions plus constructed refusals (`refusal_fraction` of all turns)."""
    drop_file = data / "processed" / "drop_from_train.json"
    drop = set(json.loads(drop_file.read_text())) if drop_file.is_file() else set()
    answerable = [e for e in load_set("train", data) if e.id not in drop]
    share = settings.refusal_fraction
    count = round(len(answerable) * share / (1 - share))
    return answerable + build_refusals(answerable, store, count, settings.seed)


def sequences(
    examples: Sequence[Example], settings: SftSettings, epoch: int
) -> list[list[Example]]:
    """The conversation order of one epoch: deterministic, so a resumed run continues it."""
    rng = random.Random(f"{settings.seed}:{epoch}")
    return group_turns(examples, settings.max_turns, settings.single_turn_fraction, rng)


def stream(
    examples: Sequence[Example], prompter: Prompter, settings: SftSettings, epoch: int, position: int
) -> Iterator[tuple[int, int, list[int], list[int]]]:
    """Yield (epoch, next position, input ids, labels) for ever."""
    while True:
        turns = sequences(examples, settings, epoch)
        while position < len(turns):
            ids, labels = prompter.encode_turns(turns[position], settings.max_length)
            position += 1
            if ids:
                yield epoch, position, ids, labels
        epoch, position = epoch + 1, 0


def schedule(step: int, total: int, warmup: float) -> float:
    """Linear warm-up, then cosine down to zero."""
    warm = max(1, round(total * warmup))
    if step < warm:
        return (step + 1) / warm
    progress = min(1.0, (step - warm) / max(1, total - warm))
    return 0.5 * (1 + math.cos(math.pi * progress))


def assistant_loss(model: Any, ids: Sequence[int], labels: Sequence[int]) -> Any:
    """Cross-entropy on answer tokens only, computing logits just where they are needed.

    Full-sequence logits over a 150k vocabulary take over 1 GB at 2,048 tokens.
    """
    import torch

    keep = [i for i in range(len(ids) - 1) if labels[i + 1] != -100]
    device = model.device
    logits = model(
        input_ids=torch.tensor([ids], device=device),
        logits_to_keep=torch.tensor(keep, device=device),
        use_cache=False,
    ).logits[0]
    targets = torch.tensor([labels[i + 1] for i in keep], device=device)
    return torch.nn.functional.cross_entropy(logits.float(), targets)


def _checkpoint(model: Any, optimizer: Any, state: dict[str, Any], out: Path) -> Path:
    import shutil

    import torch

    folder = out / f"step-{state['step']:05d}"
    model.save_pretrained(str(folder))
    torch.save({"optimizer": optimizer.state_dict(), "state": state}, folder / "trainer.pt")
    old = sorted(out.glob("step-*"))[:-KEEP_CHECKPOINTS]
    for stale in old:
        shutil.rmtree(stale)
    return folder


def latest_checkpoint(out: Path) -> Path | None:
    done = [p for p in sorted(out.glob("step-*")) if (p / "trainer.pt").is_file()]
    return done[-1] if done else None


def train(settings: SftSettings, out: Path, steps: int) -> dict[str, Any]:
    import torch

    from queryforge.train.model import load_for_training, load_tokenizer

    torch.manual_seed(settings.seed)
    data = data_dir()
    store = SchemaStore.bird(data)
    tokenizer = load_tokenizer(settings.model)
    prompter = Prompter(tokenizer, load_prompt(), store)
    examples = training_examples(settings, store, data)
    resume = latest_checkpoint(out)
    model = load_for_training(settings.model, settings.lora, resume)
    optimizer = torch.optim.AdamW(
        (p for p in model.parameters() if p.requires_grad), lr=settings.learning_rate, weight_decay=0.01
    )
    state = {"step": 0, "epoch": 0, "position": 0, "seconds": 0.0, "tokens": 0, "questions": 0}
    if resume is not None:
        saved = torch.load(resume / "trainer.pt", map_location="cpu", weights_only=True)
        optimizer.load_state_dict(saved["optimizer"])
        state = saved["state"]
    out.mkdir(parents=True, exist_ok=True)
    log = (out / "log.jsonl").open("a", encoding="utf-8")
    feed = stream(examples, prompter, settings, state["epoch"], state["position"])
    model.train()
    last_save = began = time.monotonic()
    before = state["seconds"]
    box = settings.time_box_minutes * 60
    while state["step"] < steps and state["seconds"] < box:
        rate = settings.learning_rate * schedule(state["step"], steps, settings.warmup_fraction)
        for group in optimizer.param_groups:
            group["lr"] = rate
        total = 0.0
        for _ in range(settings.accumulation):
            epoch, position, ids, labels = next(feed)
            loss = assistant_loss(model, ids, labels)
            (loss / settings.accumulation).backward()
            total += float(loss.detach())
            state["tokens"] += len(ids)
            state["questions"] += sum(t == tokenizer.convert_tokens_to_ids("<|im_end|>") for t in labels)
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()
        optimizer.zero_grad(set_to_none=True)
        state.update(step=state["step"] + 1, epoch=epoch, position=position)
        state["seconds"] = before + time.monotonic() - began
        row = {
            "step": state["step"],
            "loss": total / settings.accumulation,
            "lr": rate,
            "tokens": state["tokens"],
            "seconds": round(state["seconds"], 1),
        }
        log.write(json.dumps(row) + "\n")
        log.flush()
        if state["step"] % 10 == 0:
            print(row, flush=True)
        if time.monotonic() - last_save > settings.save_minutes * 60:
            print("saved", _checkpoint(model, optimizer, state, out), flush=True)
            last_save = time.monotonic()
    final = _checkpoint(model, optimizer, state, out)
    return state | {
        "final": str(final),
        "planned_steps": steps,
        "examples": len(examples),
        "refusals": sum(not e.answerable for e in examples),
        "peak_gb": round(torch.cuda.max_memory_reserved() / 2**30, 2),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--size", default="1p5b")
    parser.add_argument("--name", default="sft")
    parser.add_argument("--steps", type=int, help="optimizer steps planned from the probe")
    args = parser.parse_args()
    settings = load_config(f"sft_{args.size}", SftSettings)
    steps = args.steps or settings.max_steps
    if not steps:
        parser.error("give --steps or max_steps in the config")
    data = data_dir()
    out = data / "runs" / args.name
    result = train(settings, out, steps)
    save_run(
        args.name,
        settings.model_dump(mode="json"),
        settings.seed,
        result
        | {
            "log": str(out / "log.jsonl"),
            "subset_sha256": sha256_file(data / "subset.json"),
            "prompt_hash": prompt_hash(),
        },
    )
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
