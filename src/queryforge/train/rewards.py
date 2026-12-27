"""The GRPO reward: one scalar per completion, logged by component.

| outcome                                      | answerable        | unanswerable |
| correct on original and informative copies   | 1.0               | -            |
| correct on the original only (lucky)         | 0.3               | -            |
| runs, wrong result                           | 0.15 x Jaccard    | 0            |
| error, timeout, not one SELECT               | 0                 | 0            |
| CANNOT_ANSWER                                | 0                 | 1            |
"""

from __future__ import annotations

import queue
from collections.abc import Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

from queryforge.data.schema import Schema
from queryforge.evaluate.generate import parse_output
from queryforge.evaluate.lucky import score_lucky
from queryforge.evaluate.metric import Item, score_item
from queryforge.sql.guard import SqlRejected, check_select
from queryforge.sql.parse import used_names
from queryforge.sql.worker import Worker, WorkerCrashed, WorkerTimeout
from queryforge.train.settings import RewardSettings


@dataclass(frozen=True)
class Task:
    """What the reward needs to know about one prompt."""

    id: str
    answerable: bool
    gold_sql: str | None = None
    database: Path | None = None
    copies: Mapping[str, Path] = field(default_factory=dict)
    schema: Schema | None = None


@dataclass(frozen=True)
class Reward:
    value: float
    outcome: str  # correct | lucky | wrong | error | refused_right | refused_wrong | answered_unanswerable


def jaccard(gold_sql: str, pred_sql: str, schema: Schema) -> float:
    gold_tables, gold_columns = used_names(gold_sql, schema)
    tables, columns = used_names(pred_sql, schema)
    gold, pred = gold_tables | gold_columns, tables | columns
    return len(gold & pred) / len(gold | pred) if gold | pred else 0.0


def score_completion(task: Task, completion: str, settings: RewardSettings) -> Reward:
    """Runs in a worker process: it executes model-written SQL."""
    answer = parse_output(completion)
    if not task.answerable:
        if answer.refused:
            return Reward(settings.refusal_right, "refused_right")
        return Reward(0.0, "answered_unanswerable")
    if answer.refused:
        return Reward(0.0, "refused_wrong")
    assert task.gold_sql is not None and task.database is not None and task.schema is not None
    try:
        check_select(answer.sql)
    except SqlRejected:
        return Reward(0.0, "error")
    item = Item(task.id, task.database, task.gold_sql, answer.sql)
    verdict = score_item(item, settings.timeout_s)
    if verdict.status == "wrong":
        return Reward(settings.partial * jaccard(task.gold_sql, answer.sql, task.schema), "wrong")
    if not verdict.correct:
        return Reward(0.0, "error")
    lucky = score_lucky(task.database, task.copies, task.gold_sql, answer.sql, settings.timeout_s)
    if lucky.lucky:
        return Reward(settings.lucky, "lucky")
    return Reward(settings.correct, "correct")


class RewardPool:
    """A few persistent worker processes; a query that hangs kills only its worker."""

    def __init__(self, settings: RewardSettings) -> None:
        self.settings = settings
        self._workers = [Worker() for _ in range(settings.workers)]
        self._idle: queue.SimpleQueue[Worker] = queue.SimpleQueue()
        for worker in self._workers:
            self._idle.put(worker)

    def _one(self, job: tuple[Task, str]) -> Reward:
        task, completion = job
        worker = self._idle.get()
        try:
            # original twice plus up to three copies (gold twice and prediction once each)
            wait = self.settings.timeout_s * 4 + 5
            reward = worker.call(score_completion, (task, completion, self.settings), wait)
            assert isinstance(reward, Reward)
            return reward
        except (WorkerTimeout, WorkerCrashed):
            return Reward(0.0, "error")
        finally:
            self._idle.put(worker)

    def score(self, jobs: Sequence[tuple[Task, str]]) -> list[Reward]:
        with ThreadPoolExecutor(len(self._workers)) as threads:
            return list(threads.map(self._one, jobs))

    def close(self) -> None:
        for worker in self._workers:
            worker.kill()
