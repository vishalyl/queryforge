"""GRPO from the SFT adapter, rewarded by query results (train/rewards.py)."""

from __future__ import annotations

import argparse
import json
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from queryforge.config import data_dir, load_config
from queryforge.data.conversations import Prompter, SchemaStore, load_prompt, prompt_hash
from queryforge.data.sets import read_examples
from queryforge.evaluate.generate import PREFILL_TOKENS
from queryforge.runs import save_run, sha256_file
from queryforge.train.settings import GrpoSettings
from queryforge.train.tasks import make_tasks


def build_trainer(
    model: Any,
    tokenizer: Any,
    settings: GrpoSettings,
    prompts: Sequence[str],
    reward: Callable[..., list[float]],
    out: Path,
    max_steps: int,
    ids: Sequence[str] | None = None,
) -> Any:
    from datasets import Dataset
    from trl import GRPOConfig, GRPOTrainer

    columns = {"prompt": list(prompts), "example_id": list(ids or map(str, range(len(prompts))))}
    batch = settings.prompts_per_step * settings.num_generations
    config = GRPOConfig(
        output_dir=str(out),
        per_device_train_batch_size=settings.micro_batch,
        gradient_accumulation_steps=max(1, batch // settings.micro_batch),
        num_generations=settings.num_generations,
        generation_batch_size=batch,
        max_completion_length=settings.max_completion_length,
        temperature=settings.temperature,
        learning_rate=settings.learning_rate,
        max_steps=max_steps,
        beta=0.0,
        scale_rewards="group",
        loss_type="dapo",
        mask_truncated_completions=True,
        log_completions=False,
        logging_steps=1,
        save_steps=settings.save_steps,
        save_total_limit=2,
        gradient_checkpointing=True,
        bf16=True,
        report_to=[],
        seed=settings.seed,
        use_vllm=settings.use_vllm,
        # the training model has the cache switched off; long prompts are read in pieces to save memory
        generation_kwargs={"use_cache": True, "prefill_chunk_size": max(64, PREFILL_TOKENS // batch)},
        remove_unused_columns=False,
    )
    return GRPOTrainer(
        model=model,
        reward_funcs=reward,
        args=config,
        train_dataset=Dataset.from_dict(columns),
        processing_class=tokenizer,
    )


def train(settings: GrpoSettings, adapter: Path, prompts_file: Path, out: Path) -> dict[str, Any]:
    from transformers import TrainerCallback

    from queryforge.train.model import load_for_training, load_tokenizer
    from queryforge.train.rewards import RewardPool

    data = data_dir()
    store = SchemaStore.bird(data)
    tokenizer = load_tokenizer(settings.model)
    tokenizer.padding_side = "left"
    prompter = Prompter(tokenizer, load_prompt(), store)
    examples = read_examples(prompts_file)
    tasks = make_tasks(examples, store, data, "train")
    texts = [prompter.chat_text(prompter.messages(e)) for e in examples]
    keep = [i for i, t in enumerate(texts) if len(prompter.ids(t)) <= settings.max_prompt_length]
    out.mkdir(parents=True, exist_ok=True)
    log = (out / "rewards.jsonl").open("a", encoding="utf-8")
    pool = RewardPool(settings.rewards)
    elapsed_file = out / "elapsed.json"
    before = json.loads(elapsed_file.read_text())["seconds"] if elapsed_file.is_file() else 0.0
    began = time.monotonic()

    def reward(completions: list[str], example_id: list[str], **_: Any) -> list[float]:
        scored = pool.score([(tasks[i], c) for i, c in zip(example_id, completions)])
        outcomes = [r.outcome for r in scored]
        row = {
            "reward": sum(r.value for r in scored) / len(scored),
            "components": {o: outcomes.count(o) / len(outcomes) for o in sorted(set(outcomes))},
            "length": sum(len(tokenizer.encode(c)) for c in completions) / len(completions),
            "n": len(scored),
            "seconds": round(before + time.monotonic() - began, 1),
        }
        log.write(json.dumps(row) + "\n")
        log.flush()
        return [r.value for r in scored]

    class TimeBox(TrainerCallback):  # type: ignore[misc]
        def on_step_end(self, args: Any, state: Any, control: Any, **kwargs: Any) -> Any:
            seconds = before + time.monotonic() - began
            elapsed_file.write_text(json.dumps({"seconds": seconds, "step": state.global_step}))
            print(f"step {state.global_step} after {seconds:.0f} s", flush=True)
            if seconds > settings.time_box_minutes * 60:
                control.should_training_stop = True
                control.should_save = True
            return control

    model = load_for_training(settings.model, settings.lora, adapter)
    start_weights = {n: p.detach().cpu().clone() for n, p in model.named_parameters() if p.requires_grad}
    trainer = build_trainer(
        model,
        tokenizer,
        settings,
        [texts[i] for i in keep],
        reward,
        out,
        settings.max_steps,
        [examples[i].id for i in keep],
    )
    trainer.add_callback(TimeBox())
    resume = bool(list(out.glob("checkpoint-*")))
    trainer.train(resume_from_checkpoint=True if resume else None)
    changed = sum(
        bool((p.detach().cpu() != start_weights[n]).any())
        for n, p in model.named_parameters()
        if n in start_weights
    )
    model.save_pretrained(str(out / "final"))
    pool.close()
    return {
        "steps": trainer.state.global_step,
        "seconds": round(before + time.monotonic() - began, 1),
        "prompts": len(keep),
        "changed_tensors": changed,
        "trainable_tensors": len(start_weights),
        "final": str(out / "final"),
        "rewards_log": str(out / "rewards.jsonl"),
        "trainer_log": trainer.state.log_history,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--adapter", type=Path, required=True)
    parser.add_argument("--size", default="1p5b")
    parser.add_argument("--name", default="grpo")
    args = parser.parse_args()
    settings = load_config(f"grpo_{args.size}", GrpoSettings)
    data = data_dir()
    prompts = data / "processed" / "grpo_prompts.jsonl"
    result = train(settings, args.adapter, prompts, data / "runs" / args.name)
    save_run(
        args.name,
        settings.model_dump(mode="json"),
        settings.seed,
        result
        | {
            "adapter": str(args.adapter),
            "prompts_sha256": sha256_file(prompts),
            "prompt_hash": prompt_hash(),
        },
    )


if __name__ == "__main__":
    main()
