# CellGemma in Ligandry: what it is, how it is wired, what was never run

Written 2026-12-05 for branch `feat/cellgemma-engine` (from release 0.3.7 plus the NA-TZ guard and the library de-dup). The engine is
**prepared, not verified**: nothing here was run with the real weights, the component is `verified = false`, the card says "Not verified"
and prints no time. Section 9 is the checklist for the first real run.

## 1. What CellGemma is, and what it is not

Google DeepMind's CellGemma (`google/cellgemma-e4b`, Apache 2.0, not gated; model card https://huggingface.co/google/cellgemma-e4b,
product page https://deepmind.google/models/gemma/cellgemma/) predicts how the gene expression of a human cell changes under a
perturbation. It is **not a docking engine**: it never sees a protein, a box or a 3D structure, it makes no pose, and its score is not a
binding score. The card cites no paper, so the reference Ligandry prints is the model card itself (nothing was invented).

Two stages (card):

1. **The language model** (Gemma 4 E4B, `Gemma4ForCausalLM`, 42 layers, hidden size 2560, 7.73 B parameters in bf16 = 15.46 GB in three
   safetensors shards, effective 4.5 B because the per-layer embedding tables are lookups). Its vocabulary has about 20,000 human gene
   symbols as single tokens. A text prompt holds the perturbation, the baseline cell as its 1,000 most expressed genes (`Source:`) and the
   dataset-wide mean response as a ranked list (`Mean Global prediction:`); it writes a ranked list of residual differentially expressed
   genes, `+GENE` (up) and `-GENE` (down).
2. **The ExpressionDecoder**, a 4-layer MLP of one dataset (12 inputs plus the control value, three hidden layers of 32, 12 KB of weights)
   that turns the ranked list and the baseline into predicted expression and log-fold change for every gene.

Datasets with a decoder in the repository: small molecules `tahoe, l1000, emeraldbay, sciplex`; CRISPR `hepg2, jurkat, k562, rpe1, vcc,
norman`; cytokines and clinical `parse, dong, tisch`. **Ligandry builds prompts for small molecules only**; the other builders
(`genetic_perturbation_text`, `cytokine_perturbation_text`, `clinical_perturbation_text`) raise `NotImplementedError` with a clear message,
and the component does not download their decoders or `kg_sentences.json` (regenerate the manifest with `--datasets all` when they exist).

## 2. Where everything is

| What | File |
|---|---|
| Plain logic (prompt, parser, numpy decoder, readouts, file table, precision planning), no torch, numpy imported lazily | `ligandry/cellgemma.py` |
| The pinned file table of commit `6212145e0131d3744171739ea5232afc6aaa7c76` (path, size, SHA-256 of 49 files) | `ligandry/reference/cellgemma_files.json` |
| Component manifest (generated), generator | `ligandry/components/cellgemma.toml`, `scripts/gen_cellgemma_manifest.py` |
| Worker (runs under the engine's own Python; loads `cellgemma.py` by path) | `ligandry/engines/cellgemma_worker.py` |
| Adapter, card facts, schema, `check_params` | `ligandry/engines/cellgemma.py`, `annotations.py`, `presets.py`, `rules.py`, `describe.py` |
| Copy | `ligandry/messages/engines.json` (`engines.cg.*`, `engines.CG-*`, `engines.E_CELLGEMMA*`) |
| Tests | `tests/test_cellgemma_core.py`, `_worker.py`, `_manifest.py`, `_engine.py`, `tests/cellgemma_data.py` |

## 3. Parameters

| Key | Default | Level, group | Meaning |
|---|---|---|---|
| `dataset` | `tahoe` | basic, inputs | One of the four small-molecule datasets: its baseline cell, mean response and decoder. |
| `concentration` | 0.5 (µM) | basic, inputs | Written into the prompt as `Concentration: 0.5 uM` (a plain decimal with the unit, as in training). |
| `cell_index` | 0 | advanced, inputs | Which example control cell of `controls_sample.json` is the baseline. |
| `baseline_file` | none | advanced, inputs | CSV `gene,expression` (header optional; log1p of library-size normalised values; genes upper-cased; unknown genes ignored; missing genes zero). Replaces the example cell. |
| `readout` | `response_strength` | basic, results | The primary score: `response_strength` or `signature`. |
| `up_genes`, `down_genes` | none | basic, results (shown for `signature`) | HGNC symbols, separated by commas, semicolons or spaces. |
| `n_samples` | 1 | basic, search effort | Sampled answers per molecule; the predicted changes are averaged. Time grows linearly (never measured). |
| `temperature` | 0.7 | advanced | The card's evaluation setting. |
| `max_new_tokens` | 8192 | advanced | The card's setting; 16K context minus a prompt of about 2,200 tokens. |
| `seed` | planner's | basic, reproducibility | Each sample's seed is `sha256(seed, molecule, sample)`. |
| `precision` | `auto` | **managed**, hardware | `auto`, `bf16`, `8bit`, `4bit` (section 6). |
| `max_gpu_memory_gb` | none | advanced, hardware | A ceiling on the graphics memory the plan may use. |
| `device` | 0 | advanced, hardware | GPU index (0-based); the worker sets `CUDA_VISIBLE_DEVICES`. |
| `save_expression` | true | advanced, results | Write `predicted_lfc.csv` (about 1 MB per molecule). |

Presets: `balanced` = `n_samples 1` (the card's own call), `max_accuracy` = `n_samples 5`; no `fast_triage` (one sample is already the
cheapest). Both are unverified and carry no time. `ligandry/plan/presets.py` and `ligandry/engines/presets.py` both list them and a test
keeps them equal, so a preset posted through the API without values runs what the card says it is.

## 4. Fidelity to the card's pipeline

* **Prompt**: the preamble, the field labels, the blank lines and `Target: ` are byte for byte the card's (a test compares against the
  card's text). Turn format `<bos><|turn>user\n{prompt}<turn|>\n<|turn>model\n`, tokenised with `add_special_tokens=False`.
* **Ties in `top_genes`**: the card ranks with `np.argsort(v)[::-1]`, whose order among equal values is unspecified. Ligandry orders equal
  values like numpy's *stable* argsort reversed (the later gene first), so the same input gives the same prompt on every machine. The
  baseline is computed in float32 (`np.maximum(0, ctrl + mean)`), as the card does, so ties come out as they do there.
* **Generation**: `do_sample=True, temperature=0.7, max_new_tokens=8192, pad_token_id, eos_token_id=[eos, <turn|>]`, decode of the new
  tokens only. `top_k` and `top_p` are not passed: the card leaves them to the checkpoint's `generation_config.json`, which says
  `top_k 64, top_p 0.95`; the worker reports them in its `loaded` event.
* **Parser and reconstruction**: as the card; repeated genes are kept (a gene listed twice keeps the decoder's last value).
* **Decoder**: pure numpy float32 with BatchNorm in eval mode; the safetensors layout (`bn0.*` and `mlp.0.*` are the same module under
  two names, linear layers at `mlp.1, 3, 5, 7`) is read by Ligandry's own small reader, so neither torch nor the `safetensors` package is
  needed for scoring. **Checked against the card's torch class on all 13 real decoder files**: largest absolute difference 9.5e-6
  (float32 rounding), both branches of the output activation exercised (`tests/test_cellgemma_core.py`, with `LIGANDRY_TEST_TORCH_PYTHON`).

## 5. Readouts and what they are not

`predicted_lfc` is the mean over the sampled answers of (predicted expression minus the control cell) for every gene of the dataset.

* **`response_strength`** = root mean square of `predicted_lfc` over all genes (of the *mean* vector, not the mean of the per-sample
  strengths: averaging answers that disagree lowers it). A magnitude in either direction; it says nothing about which genes move.
* **`signature`** = mean `predicted_lfc` of the genes that should go up minus the mean of the genes that should go down (one list alone:
  the other term is left out). A gene the dataset lacks is left out; a list with no gene of the dataset, or two empty lists, is refused
  before anything is generated.

Both are higher-is-better and say nothing about binding. Extras stored with each result: `n_up`, `n_down` (means over the samples),
`response_strength`, `signature_score` (when lists were given), `n_samples`, `seconds` (monotonic clock), `precision_used` (a text, kept with
the result's details, as every non-numeric extra is). The details also record the dataset, concentration, baseline cell, seeds, finish
reason of each answer and the engine version `e4b-6212145`. An answer with no gene of the dataset in any sample is a failed result (the
card's pipeline would silently return the mean response alone).

## 6. Hardware strategy (all of it unverified)

Sizes from the checkpoint (`model.safetensors.index.json`, `config.json`): the 15.46 GB split into the per-layer embedding table
(`embed_tokens_per_layer`, 282,240 x 10,752 in bf16 = 6.07 GB, exactly shard 2), `embed_tokens` (1.45 GB, tied to the output layer) and
the 42 decoder layers (7.95 GB). The key-value cache of a 10,000-token run is about 0.3 GB (7 global layers with two heads of 512, 35
sliding layers of 512 tokens, 18 layers sharing keys). Estimated graphics memory, GiB: **15.4** all in bf16; **9.7** bf16 with the
per-layer table on the processor; **6.1** 8-bit; **4.3** 4-bit NF4, each with 1 GiB for the CUDA context, the cache and activations.

`precision auto` (the brief's rule, `plan_precision` in `cellgemma.py`): 18 GiB or more free: the whole model in bf16 on the card; less,
and bitsandbytes present: 4-bit NF4 of the linear layers (everything on the card if it fits, else the per-layer tables on the
processor); no bitsandbytes: bf16 with the per-layer tables on the processor and, below 9.7 GiB, layers spilled to RAM (slow). An explicit
`bf16`, `8bit` or `4bit` is honoured or refused with the numbers (which precision, how much is free, what to try); nothing is silently
downgraded. The owner's laptop (RTX 5070 Laptop, 8 GB, about 5 GB free with another program) takes the 4-bit path with the tables on
the processor. The planner shows a heads-up (`CG-SMALL-GPU`) on any card under 18 GB.

**The per-layer table on the processor.** With a `device_map` entry of `cpu`, accelerate does not keep the table there: it copies the
whole 6 GB table to the card at every forward. `keep_per_layer_embeddings_on_cpu` therefore takes the table from the offload hook's weight
map (`hook.weights_map["weight"]`), removes the hook, and registers a pre-hook that moves the token ids to the processor and a post-hook that
moves the answer to the card. It relies on accelerate's internals; if anything differs it emits a `warning` event (`CG-PLE-OFFLOADED`,
`CG-PLE-NOT-FOUND`, `CG-PLE-FAILED`) and leaves the model as loaded. 4-bit loading also needs `llm_int8_enable_fp32_cpu_offload=True`
whenever a module is on the processor.

## 7. Install

`ligandry/components/cellgemma.toml` (23 steps: one venv, 21 downloads, one check) is generated from the pinned table by
`scripts/gen_cellgemma_manifest.py` (`--check` fails when they differ; `--pin <commit>` rebuilds the table from the Hub's listing with the
Hub's LFS hashes and the SHA-256 of the small files it downloads, comparing the Hub's git blob id with what arrived; `--datasets all`
adds the other decoders). Nine model files (the three weight shards, index, config, generation config, tokenizer and its settings), the
example cells and four decoders of three files each: 15,569,445,125 bytes. Pins, read from PyPI on 2026-12-05:

| Package | Pin | Why |
|---|---|---|
| python | 3.12 | numpy 2.5 needs 3.12; uv creates it |
| torch | 2.10.0 | the newest release whose default Linux wheel is **CUDA 12.8** (kernels for sm_120 Blackwell, a 570-series driver is enough); 2.11 and later are CUDA 13 wheels that need a 580-series driver (`cuda_min = "12.8"`) |
| transformers | 5.26.0 | `gemma4` exists from 5.5.0 (the first stable release: `models/gemma4` is in v5.5.0 and not in v5.4.0); the checkpoint was saved with 5.18.0.dev0; 5.26.0 was the newest stable. Requires `huggingface-hub>=2.4,<3`, `tokenizers>=0.23.1`, `safetensors>=0.8.0` |
| accelerate 1.16.0, safetensors 0.8.0, huggingface_hub 2.6.0, numpy 2.5.5, bitsandbytes 0.50.2 | | each the newest stable and mutually compatible by their declared requirements (uv was not run) |

The venv is about 4.2 GB of wheels (torch 0.92 GB, cuDNN 0.71, cuBLAS 0.59, ...); `download_mb` 19,870, `disk_mb` 23,570. Models are read
from `components/cellgemma/model`; the worker runs offline (`HF_HUB_OFFLINE=1`): molecules never leave the computer.

## 8. What changed outside the engine

* Planner: a plan whose every engine predicts a cell's response says "Predicting how cells respond to N molecules with CellGemma. The
  protein is not used."; no held-rigid notice; target and readiness say "not used"; the Methods say the molecules were given as SMILES;
  the run banner reads "Protein not used". A mixed plan keeps each engine's own words. `Engine.check_params()` problems become
  `E_ENGINE_PARAMS` blockers. **The target is still required** (a screen needs one; a CellGemma-only screen simply does not use it).
* Results: receptor mode `not_used` (no cofactor warning), score label by readout, units for the extras, `NATIVE_FORMAT none`, a pose
  list that says there is no pose, rescoring refused with a reason, citations (model card), campaigns collapse water-only duplicates.
* Consensus: no recipe includes CellGemma; a person who combines its terms on purpose gets their labels.
* API contract: protein treatment `not_used`, molecule treatment `smiles_text`, engine id and goal card `cellgemma`.
* Web: catalogue key `cg`; the chip prints `CellGemma` / `CG` in the neutral ink, because a sixth accent colour must pass the
  colour-blind separation check of every pair (`scripts/check-palette.mjs`) and that is a design decision; the mock scenarios still list
  five engines (the e2e specs count five cards).

## 9. First real run: what to check

See the numbered list in the hand-over report; in short: install; `GET /api/engines/cellgemma/health`; one molecule (the card's
panobinostat example) through the worker by hand with `precision auto` while watching the `loading`, `loaded` and `warning` events
(graphics memory against 4.3 GiB, processor memory against 14 GB free, whether the per-layer table stays on the processor, tokens per second);
`prompt_tokens` (about 2,200: far more would mean gene symbols are split into pieces); `generation_defaults`; how many genes of each answer
the dataset knows (`parse`); then a three-molecule screen through the interface, a stop and a resume, and the timing that may finally
replace "no estimate".

## 10. Test mode

`LIGANDRY_CELLGEMMA_STUB=1` swaps the model for a deterministic generator seeded by the molecule's name (made-up `+GENE` and `-GENE`
lists, mixed, with a gene the dataset lacks) and, when the model folder lacks the dataset files, for a synthetic dataset and a hand-built
decoder of the right signs. Every file the worker writes says `"stub": true` and the result carries the notice `CG-STUB` ("Made in the
test mode: not a prediction"). The tests run the real adapter, command, worker process and runner in this mode.
