# Results in detail

Ask a question in English about a database and get the SQL, run it, and see how the answer was
built. A small open coding model (Qwen2.5-Coder-1.5B-Instruct) learns this in three measured
steps: untrained, supervised fine-tuning (SFT), then a short reinforcement learning run (GRPO)
rewarded by what the query returns.

Commit ids in the run files refer to the private history this project was built in.

## Results

BIRD dev, 1,534 questions, one greedy answer per question. The model gets the benchmark's own hint
("evidence") with each question that has one, so these are scores **with hints**; the app shows the
hint under every example question that uses one (1,386 of the 1,534 have one). **EX** is execution accuracy: the
query returns the same set of rows as the reference query. **Robust EX** also requires that it
still does so on altered copies of the database. **Lucky** means right on the original, wrong on a
copy. Rows in italics are other people's published numbers with much larger setups.

<!-- untrained:start -->
**Before any training**, on all 1,534 dev questions (95% intervals in brackets):

- **EX 24.8% [22.7, 27.0]:** the answer matches the reference answer.
- **Robust EX 22.4% [20.3, 24.4]:** it also matches on altered copies of the database.
- **Lucky answers:** right on the original but wrong on a copy. 38 of the 381 correct answers (10.0%). The test could check 342 of the 381 (89.8%).
- **Runs at all:** 50% of its SQL executes.
- **It never refuses.** Refusal recall on unanswerable questions: 0% of 100 (validation), 0% of 150 (dev), 0% of 20 (hand-written).
<!-- untrained:end -->

<!-- results:start -->
| Model | Dev EX % [95% CI] | Robust EX % [95% CI] | Lucky, % of correct | Correct answers checkable % | Refusal recall % | False refusals % |
| --- | --- | --- | --- | --- | --- | --- |
| Untrained (baseline) | 24.8 [22.7, 27.0] | 22.4 [20.3, 24.4] | 10.0 | 89.8 | 0.0 | 0.0 |
| SFT | 31.9 [29.5, 34.2] | 29.1 [26.8, 31.4] | 8.8 | 91.4 | 58.0 | 5.3 |
| SFT + GRPO | 31.4 [29.0, 33.6] | 28.5 [26.2, 30.7] | 9.1 | 91.7 | 56.7 | 4.2 |
| *Qwen2.5-3B, untrained* (published: birdsql/bird23-train-filtered card; other people's run) | 31.88 | - | - | - | - | - |
| *Qwen2.5-3B, SFT on the same filtered data* (published: birdsql/bird23-train-filtered card; other people's run, full data) | 50.0 | - | - | - | - | - |
| *SLM-SQL, Qwen2.5-Coder-1.5B* (published: arXiv 2507.22478; far more data, four 80 GB GPUs, many samples per question) | 67.08 | - | - | - | - | - |
| *SQL-R1 3B* (published: arXiv 2504.08600; 8 candidates per question, eight 80 GB GPUs) | 54.6 | - | - | - | - | - |
| *Arctic-Text2SQL 7B* (published: arXiv 2505.20315; 7B model) | 68.9 | - | - | - | - | - |

Paired difference, sft minus base: 7.0 points [4.7, 9.4] on 1534 questions: measurable.

Paired difference, grpo minus sft: -0.5 points [-1.2, 0.1] on 1534 questions: no measurable difference.
<!-- results:end -->

<!-- grpo:start -->
**The GRPO run was only 17 steps (15 minutes) and gave no measurable gain over SFT:** -0.5 points on dev, 95% interval [-1.2, +0.1].

The app still serves SFT + GRPO, because a rule fixed before any trained score existed picks the higher robust EX on 300 validation questions: 27.0% [22.0, 32.0] with GRPO, 26.3% [21.3, 31.3] without (`reports/runs/served_choice.json`). The intervals overlap almost completely, so this does not show that it is the better model.
<!-- grpo:end -->

Supervised fine-tuning made the whole difference. The model stays far below the published rows,
which come from bigger models or far more data and computing.

The figures and tables between the markers in this file are written by `docs/make_table.py` from
saved runs (`reports/runs/score_*.json`); no score is typed by hand.

### Which prompt

<!-- prompt:start -->
The prompt was chosen with the untrained model on 300 validation questions, by a rule written beforehand (higher EX wins). EX without example values in the schema: 25.0% [20.0, 30.0]; with them: 21.3% [16.7, 26.0]. We use the prompt without examples. The intervals overlap, so this does not show that examples hurt.
<!-- prompt:end -->

### Is the metric right?

We score prediction files that the benchmark's authors published for GPT-4 and GPT-3.5-turbo (500
questions of BIRD mini-dev) and compare with their published scores. **No GPT service was called.**
These are a check of our scoring code, not results of this project.

<!-- check:start -->
| Gold SQL version | Prediction file | Our EX % | Published EX % | Timeouts |
| --- | --- | --- | --- | --- |
| mini_dev_2025-07-04 | gpt-4 | 47.6 | 47.8 | 2 |
| mini_dev_2025-07-04 | gpt-35-turbo | 37.6 | 38.0 | 3 |
| dev_20240627 | gpt-4 | 46.6 | 47.8 | 2 |
| dev_20240627 | gpt-35-turbo | 37.4 | 38.0 | 3 |

Result: passed (tolerance 1.0 point, both models, gold version mini_dev_2025-07-04).
Gold scored against gold on dev: 1531 of 1534 correct (the rest: 3 timeouts).
<!-- check:end -->

The older gold file (`dev_20240627`, the one our main scores use) is outside the tolerance for
GPT-4; the check passes only with the 2025-07-04 gold. The published table may follow later gold
fixes, but we have not confirmed that.

## Training data: not a random sample

- The official training archive is one compressed stream. The download slowed to under 1 KB/s at
  48% and was stopped.
- **40 databases** arrived. They hold **4,863 of the 9,428** original training questions.
- We train on the authors' filtered question file (6,601 questions). 3,735 of them belong to
  these 40 databases: 3,168 for training and 567 for validation (5 databases). Questions that
  should be refused are added on top.
- Which databases arrived follows the archive's order, with a 450 MB cap per database.

Details and licences: [DATA.md](../DATA.md).

## How it works

```mermaid
flowchart LR
  subgraph train [Training]
    D[BIRD train<br/>40 databases] --> P[Prompt: schema<br/>and question]
    P --> S[SFT with QLoRA]
    S --> G[GRPO]
    A[Altered database copies] --> G
  end
  subgraph test [Evaluation]
    Dev[BIRD dev] --> E[EX, robust EX,<br/>refusals]
    A --> E
  end
  subgraph app [App, 127.0.0.1:8101]
    Q[Question] --> M[Model] --> C[One read-only SELECT<br/>time and row limits] --> T[Trace and chart] --> W[3D foundry]
  end
  S --> E
  G --> E
  G --> M
  S --> M
```

The app serves SFT + GRPO (see above for why) and says so beside every answer. Its **Before and
after training** page shows the saved answers of all three stages to the same 11 questions,
mistakes included. The 11 were chosen to show every outcome, so they are not a score.

## Limits

- A 1.5B model with little training: 35 minutes of SFT (145 steps, not quite one pass over the
  data) and 15 minutes of GRPO, on a 6 GB laptop GPU (`reports/runs/sft.json`, `grpo.json`).
- Not a random sample of databases (above), so this says nothing about training on the full set.
- Qwen2.5-Coder may have seen BIRD before its release. We cannot check this.
- The altered-copy test is a heuristic. It cannot prove two queries equal, and a fault in the
  reference SQL can mark a good query as lucky. Some answers have no informative copy; the coverage
  column says how many do.
- The 40 extra refusal questions were written by an AI model, not by a person.
- The same question can get a slightly different answer in another batch, even without sampling. The
  app's saved answers were generated apart from the test, so a few differ from it. No score uses them.
- A query that takes over 30 s counts as wrong, so scores can shift a little between machines.

## What failed

- Until 26 December one visitor who left in the middle of an answer could block every later live
  question: the abandoned stream kept the model's lock. Fixed, with tests (`tests/api/test_abandoned.py`).
- The training download stalled at 48%. One planned validation database (superstore) never arrived.
- The metric check does not pass on the older gold file (table above).
- Windows ran background jobs in power-saving mode, several times slower. Timings from before the
  fix were thrown away.
- **GRPO brought nothing measurable.** 70 steps were allowed, but its 15-minute limit ended it after
  17. At first it did not fit in 6 GB of GPU memory at all; it now takes one sequence at a time.
- **Made-up column names are still the most common mistake.** They sink 457 of the 1,534 dev answers
  of SFT + GRPO, against 667 before training (`reports/failures.json`).
- **Hard questions did not improve:** 17.9% before training, 15.9% now, on the 145 that BIRD calls
  challenging.
- **It sometimes refuses too easily:** 5 of the 20 odd but answerable hand-written questions. And when
  it refuses rightly on dev, it names the missing item correctly only 39% of the time.
