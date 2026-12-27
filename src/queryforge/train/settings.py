"""Training configs. Model names and memory sizes live in configs/, never in code."""

from __future__ import annotations

from typing import Literal

from queryforge.config import Strict


class ModelSettings(Strict):
    id: str
    revision: str
    quantization: Literal["nf4", "none"] = "nf4"
    attn_implementation: str = "sdpa"


class LoraSettings(Strict):
    r: int = 32
    alpha: int = 64
    dropout: float = 0.05
    target_modules: tuple[str, ...] = (
        "q_proj",
        "k_proj",
        "v_proj",
        "o_proj",
        "gate_proj",
        "up_proj",
        "down_proj",
    )


class SftSettings(Strict):
    model: ModelSettings
    lora: LoraSettings = LoraSettings()
    seed: int = 17
    learning_rate: float = 2e-4
    warmup_fraction: float = 0.03
    accumulation: int = 8  # sequences per optimizer step, one at a time
    max_length: int = 2048
    max_turns: int = 4
    single_turn_fraction: float = 0.25
    refusal_fraction: float = 0.12
    time_box_minutes: float = 40.0
    save_minutes: float = 9.0
    max_steps: int | None = None


class RewardSettings(Strict):
    correct: float = 1.0
    lucky: float = 0.3
    partial: float = 0.15
    refusal_right: float = 1.0
    timeout_s: float = 5.0
    workers: int = 2


class GrpoSettings(Strict):
    model: ModelSettings
    lora: LoraSettings = LoraSettings()
    rewards: RewardSettings = RewardSettings()
    seed: int = 17
    learning_rate: float = 2e-6
    num_generations: int = 4
    prompts_per_step: int = 4
    micro_batch: int = 2
    max_prompt_length: int = 1800
    max_completion_length: int = 192
    temperature: float = 0.8
    refusal_fraction: float = 0.15
    mining_questions: int = 400
    time_box_minutes: float = 36.0
    save_steps: int = 10
    max_steps: int = 70
    use_vllm: bool = False


class GenerationSettings(Strict):
    precision: Literal["bf16", "nf4"] = "bf16"
    batch_size: int = 32  # most rows per batch
    batch_tokens: int = 36_000  # rows x longest prompt
    max_new_tokens: int = 192
