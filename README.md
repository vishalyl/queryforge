# QueryForge

By vishalyl

Ask a question about a database in plain English. QueryForge writes the SQL, runs it safely and shows how it reached the answer. The model is small enough to train and run on a laptop with a 6 GB graphics card.

![Asking a question and watching the answer being built](docs/demo.webp)

[Watch the full demo video](docs/demo.mp4)

## Results

The test is the public BIRD benchmark: 1,534 questions across 11 databases that were not used in training. The model gets the benchmark's own hints.

| Stage | Questions answered correctly | Impossible questions refused |
| --- | --- | --- |
| Before training | 24.8% | 0% |
| After supervised training | 31.9% | 58.0% |
| After reinforcement learning (used in the app) | 31.4% | 56.7% |

Supervised training made the difference. The reinforcement learning step was short and brought no measurable gain.

## What it does

* Trains Qwen2.5 Coder (1.5 billion parameters) in two steps, with QLoRA and then GRPO.
* Learns to say that a question cannot be answered from the data.
* Accepts only a single read only query, with limits on time and rows.
* Checks right answers on altered copies of the database, to catch those that were right by luck.
* Shows each step in a 3D scene: the tables used, the query and the result.

## How it is built

| Part | Tools |
| --- | --- |
| Training | PyTorch, Transformers, TRL, PEFT, bitsandbytes |
| SQL checks | sqlglot, SQLite |
| Service | FastAPI |
| Web app | React, TypeScript, Three.js |
| Checks | Pytest, mypy, Ruff, and the scoring code compared with published results |

## Run it

You need Python 3.12, Node 24 and [uv](https://docs.astral.sh/uv/). The app also needs the BIRD databases and the trained model, which are not in this repository. [DATA.md](DATA.md) explains where the data comes from. It goes into the `data` folder, which Git ignores.

```bash
uv sync --all-groups
cd web && npm ci && npm run build && cd ..
uv run python -m uvicorn queryforge.api.app:create_app --factory --port 8101
```

Then open http://127.0.0.1:8101. The first question loads the model and can take half a minute. Run the tests with `uv run python -m pytest`.

The training settings are in `configs`, and the saved answers and scores are in `reports`.

## Limits

* It still gets most questions wrong, so its answers need checking.
* Larger models score far higher on the same benchmark. The best published result listed in the detailed notes is 68.9%.
* The training data is about half of the official set, because the download stopped early.
* The model may have seen parts of the benchmark before I trained it. I cannot check that.
* The 40 extra test questions about refusing were written by an AI model.

[docs/RESULTS.md](docs/RESULTS.md) has every number and what went wrong.

## Related

[Which AI answers can you show unchecked?](https://vishalyl.github.io/ai-answer-trust/) is an interactive study of this model's answers.

Data: [BIRD benchmark](https://bird-bench.github.io/) by Li et al., 2023, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
