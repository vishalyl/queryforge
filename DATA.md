# QueryForge data

The databases and model weights are not in this repository. They go into `data`, which git ignores.
The files in `reports/preds` contain BIRD questions and reference SQL, shared under the same CC BY-SA 4.0 licence.

## Sources and licences

| Data | Source | Licence |
|---|---|---|
| BIRD dev (`dev_20240627`: 1,534 questions, 11 databases) | https://bird-bench.oss-cn-beijing.aliyuncs.com/dev.zip | CC BY-SA 4.0 |
| BIRD train databases, `train.json` (9,428 questions), `train_tables.json` | https://bird-bench.oss-cn-beijing.aliyuncs.com/train.zip (streamed) | CC BY-SA 4.0 |
| Training questions `birdsql/bird23-train-filtered`, revision `4068469807b255fcfc0816bdd520946fe460d256` (6,601 questions) | Hugging Face | CC BY-SA 4.0 |
| GPT-4 and GPT-3.5-turbo prediction files and BIRD mini-dev (500 questions), used only to check the metric | bird-bench/mini_dev repository | Not confirmed for the prediction files |
| Model `Qwen/Qwen2.5-Coder-1.5B-Instruct`, revision `2e1fd397ee46e1388853d2af2c993145b0f1098a` | Hugging Face | Apache 2.0 |

No unofficial mirrors were used. No GPT service was called.

**Credit:** BIRD benchmark, https://bird-bench.github.io/, CC BY-SA 4.0
(https://creativecommons.org/licenses/by-sa/4.0/). Paper: Li et al., "Can LLM Already Serve as A
Database Interface? A BIg Bench for Large-Scale Database Grounded Text-to-SQLs", NeurIPS 2023
(citation from memory, not re-checked). Changes made here: questions split by database,
refusal questions built from them, and altered copies of databases for testing. Anything adapted
from BIRD that is shared must keep CC BY-SA 4.0.

## Sizes on disk

| Item | Size |
|---|---|
| 40 training databases | 1.97 GB |
| Dev, unpacked | about 1.4 GB |
| Altered copies | 0.9 GB |
| Downloads kept (`dl/`) | 0.3 GB |
| Model cache | 2.9 GB |
| Training runs and adapters | 2.1 GB |

Measured on 26 December 2026.

## Splits

By database, never by question.

| Set | Databases | Questions | Used for |
|---|---|---|---|
| train | 35 | 3,168 | SFT and GRPO (refusals added on top) |
| val | 5: car_retails, hockey, mental_health_survey, olympics, university | 567 | choices; a fixed 300 of them (`val300`, seed 17) |
| val refusals | from val | 100 | choices |
| dev | 11 | 1,534 | final scores only |
| dev refusals | from dev | 150 | final scores only |
| handmade refusals | validation databases | 40 (20 impossible, 20 odd but answerable) | final check |
| demo | formula_1, from dev | 17 (`configs/demo_questions.jsonl`, fixed before any answer) | shown in the app, never scored |

What each stage really used: SFT, 3,600 examples of which 432 were refusals, 1,160 sequences, not
quite one pass (`reports/runs/sft.json`). GRPO, 73 prompts in 17 steps: the 62 of 108 sampled
training questions that the SFT model got right only sometimes, and 11 refusals (`grpo_mining.json`,
`grpo.json`). Dev took no part in any choice. The 11 questions of the app's before and after page come
from dev and were picked to show every outcome (`reports/replay.json`).

Records: `data/subset.json`, `reports/runs/databases_and_split.json`.

## Which training databases are here: not a random sample

The official archive is one compressed stream. It was read from the start, databases over 450 MB
were skipped, and the download was stopped when the server stalled at 48%. So the subset is **set
by archive order and a size cap, not by a random draw**.

- 40 databases arrived, holding 4,863 of the 9,428 original questions and 3,735 of the 6,601
  filtered ones (the ones used).
- Skipped for size: language_corpus, authors, bike_share_1, movie_platform, music_platform_2,
  retails.
- The other 23 of the 69 databases never arrived.

A database is accepted when `PRAGMA quick_check` is ok, every table and column listed in
`train_tables.json` exists, and at least 95% of its filtered gold queries run. None was rejected.

## Leakage checks

`reports/leakage.json`: between train, val and dev there is no shared database, database file,
overlapping set of table names (Jaccard over 0.5), identical or near-identical question (5-gram
Jaccard over 0.8), or identical gold SQL.

## Known problems

- The subset is not random (above).
- Qwen2.5-Coder may have seen BIRD during pre-training. This cannot be checked.
- Some BIRD gold queries are wrong. A later cleaned dev set exists; our scores use
  `dev_20240627`.
- Three dev gold queries timed out when scored against themselves
  (`reports/runs/gold_vs_gold_dev.json`).
- Refusal questions are constructed (a needed column or table is hidden, or the question comes from
  another database), so they may be easier than real unanswerable questions.
- The 40 extra refusal questions were written by an AI model, not by a person.
