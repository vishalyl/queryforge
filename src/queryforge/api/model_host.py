"""The served model: loaded on the first question, freed when idle, one generation at a time."""

from __future__ import annotations

import gc
import os
import queue
import sys
import threading
import time
from collections.abc import Generator, Iterator
from pathlib import Path
from typing import Any

from queryforge.api.errors import ApiError
from queryforge.api.schemas import ModelInfo
from queryforge.config import REPO, Strict, data_dir, load_config

_LOCK_BYTE = 1 << 20  # one agreed byte, so that only one job uses the GPU
_PING_SECONDS = 1.0


class ServeConfig(Strict):
    size: str = "1p5b"
    stage: str = "base"
    adapter: str | None = None
    idle_minutes: float = 10.0
    queue: int = 4
    max_new_tokens: int = 192
    wait_seconds: float = 60.0  # how long a question waits for its turn
    stall_seconds: float = 120.0  # silence after which the model counts as stuck
    load_seconds: float = 300.0  # the same while it is being loaded


def gpu_job_running(lock: Path = REPO.parent.parent / "tools" / ".gpu.lock") -> bool:
    """True while a training or evaluation job holds the machine-wide GPU lock."""
    if os.environ.get("LAB_GPU_LOCK_HELD"):  # this app was itself started under that lock
        return False
    if sys.platform != "win32" or not lock.is_file():  # the lock is only ever taken on Windows
        return False
    import msvcrt

    fd = os.open(lock, os.O_RDWR | os.O_BINARY)
    try:
        os.lseek(fd, _LOCK_BYTE, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
    except OSError:
        return True
    else:
        os.lseek(fd, _LOCK_BYTE, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        return False
    finally:
        os.close(fd)


class _Job:
    """One question in the hands of the worker thread."""

    def __init__(self) -> None:
        self.events: queue.SimpleQueue[tuple[str, Any]] = queue.SimpleQueue()
        self.cancelled = threading.Event()
        self.beat = time.monotonic()  # the last sign of life

    def put(self, kind: str, value: Any) -> None:
        self.beat = time.monotonic()
        self.events.put((kind, value))


class ModelHost:
    def __init__(self, config: ServeConfig | None = None) -> None:
        self.config = config or load_config("serve", ServeConfig)
        self.state = "cold"
        self.device: str | None = None
        self.precision: str | None = None
        self._model: Any = None
        self._prompter: Any = None
        self._lock = threading.Lock()  # held only by the worker thread that uses the model
        self._job: _Job | None = None
        self._slots = threading.BoundedSemaphore(self.config.queue)
        self._used = time.monotonic()
        threading.Thread(target=self._reap, daemon=True).start()

    def info(self) -> ModelInfo:
        from queryforge.train.settings import SftSettings

        name = load_config(f"sft_{self.config.size}", SftSettings).model.id
        return ModelInfo(
            name=name,
            stage=self.config.stage,  # type: ignore[arg-type]
            state="stuck" if self.stalled() else self.state,  # type: ignore[arg-type]
            busy=self._lock.locked(),
            device=self.device,  # type: ignore[arg-type]
            precision=self.precision,
        )

    def _reap(self) -> None:
        while True:
            time.sleep(20)
            idle = time.monotonic() - self._used > self.config.idle_minutes * 60
            if self._model is not None and (idle or gpu_job_running()) and self._lock.acquire(blocking=False):
                try:
                    self.unload()
                finally:
                    self._lock.release()

    def unload(self) -> None:
        self._model, self.state, self.device, self.precision = None, "cold", None, None
        gc.collect()
        if "torch" in sys.modules:
            sys.modules["torch"].cuda.empty_cache()

    def _refuse_during_gpu_job(self) -> None:
        """Checked before torch is imported: the import alone holds over 1 GB of memory."""
        if os.environ.get("QUERYFORGE_DEVICE") != "cpu" and gpu_job_running():
            raise ApiError(
                "model_unavailable",
                "The GPU is busy with another job.",
                "Saved examples still work. Try a live question later.",
            )

    def _choose_device(self) -> tuple[str, str]:
        import torch

        if os.environ.get("QUERYFORGE_DEVICE") == "cpu" or not torch.cuda.is_available():
            return "cpu", "fp32"
        free = torch.cuda.mem_get_info()[0] / 2**30
        if free >= 3.8:
            return "cuda", "bf16"
        if free >= 2.0:
            return "cuda", "nf4"
        raise ApiError("model_unavailable", "Not enough free GPU memory.", "Close other GPU programs.")

    def _load(self) -> None:
        self._refuse_during_gpu_job()
        from queryforge.data.conversations import Prompter, SchemaStore, load_prompt
        from queryforge.train.model import load_for_generation, load_tokenizer
        from queryforge.train.settings import SftSettings

        settings = load_config(f"sft_{self.config.size}", SftSettings).model
        device, precision = self._choose_device()
        self.state = "loading"
        try:
            tokenizer = load_tokenizer(settings)
            adapter = data_dir() / self.config.adapter if self.config.adapter else None
            self._model = load_for_generation(settings, adapter, precision, device)
            self._prompter = Prompter(tokenizer, load_prompt(), SchemaStore.bird())
        except Exception as error:
            self.state = "failed"
            raise ApiError("model_unavailable", f"The model could not be loaded: {error}") from error
        self.state, self.device, self.precision = "ready", device, precision

    def stalled(self) -> bool:
        """True when the running job has shown no sign of life for longer than it may take."""
        job = self._job
        if job is None:
            return False
        limit = self.config.load_seconds if self.state == "loading" else self.config.stall_seconds
        return time.monotonic() - job.beat > limit

    def _refuse_when_stalled(self) -> None:
        if self.stalled():
            raise ApiError(
                "model_unavailable",
                "The model has stopped responding.",
                "Restart the app to ask live questions. Saved examples still work.",
            )

    def generate(self, schema: Any, db_id: str, question: str, evidence: str) -> Generator[tuple[str, str]]:
        """Yields ("status", phase), ("token", text) and, about once a second while there is nothing
        to say, ("ping", ""): the server notices that a visitor has left only when it sends something.

        The model belongs to a worker thread, never to this generator. A visitor who leaves can suspend
        the generator for good, so it must not hold the lock.
        """
        self._refuse_when_stalled()
        if not self._slots.acquire(blocking=False):
            raise ApiError("busy", "The model is busy with other questions.", "Try again in a moment.")
        job = _Job()
        try:
            yield from self._wait_for_turn()
            self._start(job, schema, db_id, question, evidence)  # nothing may be yielded before this
            while True:
                try:
                    kind, value = job.events.get(timeout=_PING_SECONDS)
                except queue.Empty:
                    self._refuse_when_stalled()
                    yield "ping", ""
                    continue
                if isinstance(value, ApiError):
                    raise value
                if kind == "end":
                    return
                yield kind, value
        finally:
            job.cancelled.set()
            self._slots.release()

    def _wait_for_turn(self) -> Iterator[tuple[str, str]]:
        """Returns holding the lock."""
        if self._lock.acquire(blocking=False):
            return
        loading = self._model is None
        yield "status", "loading_model" if loading else "queued"
        deadline = time.monotonic() + self.config.wait_seconds
        while not self._lock.acquire(timeout=_PING_SECONDS):
            self._refuse_when_stalled()
            if time.monotonic() > deadline:
                raise ApiError(
                    "busy",
                    f"Other questions kept the model busy for {self.config.wait_seconds:.0f} seconds, "
                    "so yours was not answered.",
                    "Ask again in a moment. Saved examples work at once.",
                )
            if loading and self._model is not None:
                loading = False
                yield "status", "queued"
            else:
                yield "ping", ""

    def _start(self, job: _Job, *question: Any) -> None:
        """Hands the held lock to a worker thread, which always releases it."""
        self._job = job
        try:
            threading.Thread(target=self._work, args=(job, *question), daemon=True).start()
        except BaseException:
            self._job = None
            self._lock.release()
            raise

    def _work(self, job: _Job, schema: Any, db_id: str, question: str, evidence: str) -> None:
        try:
            if self._model is None:
                job.put("status", "loading_model")
                self._load()
            job.put("status", "generating")
            if not job.cancelled.is_set():
                self._write(job, schema, db_id, question, evidence)
            job.put("end", "")
        except ApiError as error:
            job.put("error", error)
        except BaseException as error:  # the visitor must hear of it, whatever it was
            text = str(error)[:200] or type(error).__name__
            job.put("error", ApiError("model_unavailable", f"The model failed while answering: {text}", "Ask again."))
            self.unload()  # after a failure on the GPU the next question starts from a clean model
        finally:
            self._used = time.monotonic()
            self._job = None
            self._lock.release()

    def _write(self, job: _Job, schema: Any, db_id: str, question: str, evidence: str) -> None:
        """Generates the answer, handing each piece of text to the job until it is cancelled."""
        import torch
        from transformers import StoppingCriteria, StoppingCriteriaList, TextStreamer

        from queryforge.data.schema_text import render, user_prompt

        prompter = self._prompter
        text = render(schema, prompter.prompt, prompter.count).text
        messages = [
            {"role": "system", "content": prompter.prompt.system},
            {"role": "user", "content": user_prompt(db_id, text, question, evidence)},
        ]
        tokenizer = prompter.tokenizer
        ids = torch.tensor([prompter.ids(prompter.chat_text(messages))], device=self._model.device)

        class Cancelled(StoppingCriteria):
            def __call__(self, input_ids: Any, scores: Any, **kwargs: Any) -> bool:
                job.beat = time.monotonic()
                return job.cancelled.is_set()

        class ToJob(TextStreamer):
            def on_finalized_text(self, text: str, stream_end: bool = False) -> None:
                if text:
                    job.put("token", text)

        ends = [tokenizer.eos_token_id, tokenizer.convert_tokens_to_ids("<|im_end|>")]
        with torch.inference_mode():
            self._model.generate(
                input_ids=ids,
                attention_mask=torch.ones_like(ids),
                max_new_tokens=self.config.max_new_tokens,
                do_sample=False,
                temperature=None,
                top_p=None,
                top_k=None,
                eos_token_id=sorted(set(ends)),
                pad_token_id=tokenizer.pad_token_id,
                streamer=ToJob(tokenizer, skip_prompt=True, skip_special_tokens=True),
                stopping_criteria=StoppingCriteriaList([Cancelled()]),
            )
