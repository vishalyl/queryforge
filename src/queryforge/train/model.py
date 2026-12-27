"""Load the tokenizer and model for training or generation (torch imported lazily)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from queryforge.config import data_dir
from queryforge.train.settings import LoraSettings, ModelSettings

TRAIN_GPU_GIB, GENERATE_GPU_GIB = 5.2, 4.8


def source(settings: ModelSettings) -> tuple[str, str | None]:
    """A complete local copy under data/queryforge/models, else the Hub at the pinned revision."""
    local = data_dir() / "models" / settings.id.split("/")[-1]
    if (local / "model.safetensors").is_file():
        return str(local), None
    return settings.id, settings.revision


def load_tokenizer(settings: ModelSettings) -> Any:
    from transformers import AutoTokenizer

    name, revision = source(settings)
    tokenizer = AutoTokenizer.from_pretrained(name, revision=revision)
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token
    return tokenizer


def cap_gpu(gib: float) -> None:
    """Fail loudly instead of spilling into shared memory, which is many times slower on Windows."""
    import torch

    total = torch.cuda.get_device_properties(0).total_memory
    torch.cuda.set_per_process_memory_fraction(min(1.0, gib * 2**30 / total), 0)


def load_base(settings: ModelSettings, quantize: bool, device: str = "cuda") -> Any:
    """Weights go straight to the device: the PC has little free RAM."""
    import torch
    from transformers import AutoModelForCausalLM, BitsAndBytesConfig

    name, revision = source(settings)
    kwargs: dict[str, Any] = {
        "revision": revision,
        "dtype": torch.bfloat16 if device == "cuda" else torch.float32,
        "attn_implementation": settings.attn_implementation,
        "low_cpu_mem_usage": True,
        "device_map": {"": 0 if device == "cuda" else "cpu"},
    }
    if quantize and device == "cuda":
        kwargs["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=torch.bfloat16,
        )
    return AutoModelForCausalLM.from_pretrained(name, **kwargs)


def load_for_training(settings: ModelSettings, lora: LoraSettings, adapter: Path | None = None) -> Any:
    """4-bit base with a trainable LoRA adapter (new, or continued from `adapter`)."""
    from peft import LoraConfig, PeftModel, get_peft_model

    quantize = settings.quantization == "nf4"
    cap_gpu(TRAIN_GPU_GIB)
    model = load_base(settings, quantize)
    # Not peft's prepare_model_for_kbit_training: it casts the embeddings to float32 (about 0.9 GB).
    for parameter in model.parameters():
        parameter.requires_grad_(False)
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    model.enable_input_require_grads()
    model.config.use_cache = False
    if adapter is not None:
        return PeftModel.from_pretrained(model, str(adapter), is_trainable=True)
    config = LoraConfig(
        r=lora.r,
        lora_alpha=lora.alpha,
        lora_dropout=lora.dropout,
        target_modules=list(lora.target_modules),
        task_type="CAUSAL_LM",
    )
    return get_peft_model(model, config)


def load_for_generation(
    settings: ModelSettings, adapter: Path | None = None, precision: str = "bf16", device: str = "cuda"
) -> Any:
    from peft import PeftModel

    quantize = precision == "nf4"
    if device == "cuda":
        cap_gpu(GENERATE_GPU_GIB)
    model = load_base(settings, quantize, device)
    if adapter is not None:
        model = PeftModel.from_pretrained(model, str(adapter))
        if not quantize:
            model = model.merge_and_unload()
    model.config.use_cache = True
    model.eval()
    return model
