# Ligandry

Unified, multi-engine virtual screening platform. Combines the pipeline of
[VS_UI](https://github.com/aleff-ferreira/VS_UI) and the DynamicBind workflow of
[DBSA](https://github.com/aleff-ferreira/DBSA) and adds more engines behind one UI.

| Engine | Component | Notes |
|---|---|---|
| AutoDock-GPU | `autodock-gpu`, `autogrid4` | batch mode; prebuilt CUDA/OpenCL binaries, built from source on Blackwell GPUs |
| AutoDock-Vina-GPU 2.1 | `vina-gpu` | built from source (OpenCL) |
| GNINA | `gnina` | CNN-scored docking, prebuilt CUDA binary (its cuDNN/cuBLAS come from `cuda-runtime`) |
| Boltz-2 | `boltz2` | co-folding + affinity |
| DynamicBind | `dynamicbind` | DBSA workflow, flexible-protein docking |

## Portable, pick-what-you-install

Nothing is installed that you did not select. No root, no system Python packages: the installer
bootstraps [uv](https://github.com/astral-sh/uv) into the prefix (default `~/.ligandry`) and gives every
engine its own isolated environment.

```bash
./install.sh                          # interactive checklist
./install.sh --profile docking        # presets: minimal | docking | full | hpc-worker
./install.sh --with gnina,boltz2 --without dynamicbind
ligandry list                      # components, sizes, compatibility with this host
ligandry install --with gnina --dry-run
ligandry status | doctor | uninstall <id>
```

Compatibility ratings are advisory (`✓` ok, `!` caveats, `✗` unavailable here). Engines that the local
hardware cannot run well can be configured for a remote backend instead.

Files being present does not mean an engine runs (prebuilt CUDA binaries load libraries from the host).
`ligandry doctor` starts every installed engine and names what is missing, e.g. `missing shared libraries:
libcudnn.so.9` with the component that provides it; campaigns run the same check first and fail once with
the reason instead of once per ligand. The same probe is `GET /api/engines/{id}/health`.

GPU generations matter: the AutoDock-GPU release binaries only carry kernels up to compute capability 9.0, so on
a Blackwell GPU (RTX 50-series, B200) the installer builds AutoDock-GPU from source with CUDA 12.9 for exactly the
installed GPUs (`ligandry install --with autodock-gpu` shows the plan and says so). Install steps that fail are
rolled back, so a retry starts clean.

## Running a screen

A campaign starts from raw inputs (a receptor PDB or PDBQT, a ligand library and a box) and prepares what each
selected engine needs, then runs the engines and ranks the results:

| Step | Tool (own env in the prefix) | Notes |
|---|---|---|
| Library intake | `ligandry.library` | SMILES, SDF, MOL2, FASTA peptides, PDB/PDBQT, zip/tar archives (path-traversal safe) |
| Peptide fragments | `ligandry.peptides` | the thesis' sliding 3-9-mer windows of source proteins |
| Receptor | PDB2PQR/PROPKA (pH 7.4, only if the PDB has no hydrogens) + Meeko | PDBQT with AutoDock types and charges |
| Grid maps | AutoGrid4 | cached per receptor, box and ligand atom types; atom types come from the library, so halogens or P do not break the grid |
| Ligands | RDKit (ETKDG + MMFF94) + Meeko | 3D SDF and PDBQT **with torsion trees**; peptides straight from sequences |
| Docking | AutoDock-GPU in batch mode, GNINA, ... | one process per batch; the maps are loaded once |
| Ranking | `ligandry.consensus` | per-engine score normalisation and weighted combination |

```python
from ligandry.engines import Box
from ligandry.library import ingest
from ligandry.runner import Campaign, EngineRun
from ligandry.runstore import RunStore

lib = ingest(["drugs.smi"], "staging")
run = store.create_run("screen", {})
Campaign(store, run, "receptor.pdb", lib.ligands, [EngineRun("autodock-gpu"), EngineRun("gnina")],
         prefix, "work", box=Box((58.99, 58.47, 49.19), (30, 26.25, 26.25))).run()
```

A ligand that cannot be prepared fails only for the engines that need the missing file; a broken receptor or grid
fails that engine alone, and a run where nothing succeeded is reported as `failed`.

### HTTP API (`ligandry serve`, interactive docs at `/docs`)

| Endpoint | Purpose |
|---|---|
| `GET /api/system`, `/api/components`, `/api/engines`, `/api/engines/{id}/schema`, `/api/engines/{id}/health` | host, installer catalog, engine forms (JSON Schema) and start-up checks |
| `POST /api/libraries` (multipart), `/api/libraries/paths`, `/api/libraries/kmers`; `GET/DELETE /api/libraries/{id}` | ingest uploads or server-side files, generate the sliding-window peptide library, page through ligands |
| `POST /api/runs` | start a screen from `library_id` (or inline `ligands`), a receptor, engines with their parameters and a box |
| `GET /api/runs/{id}`, `/events`, `/results`, `/results.csv?preset=` | status and counts, SSE stream (resumable with `Last-Event-ID`), results with optional consensus ranking, CSV export |
| `POST /api/runs/{id}/stop`, `/pause`, `/resume`, `/restart` | control; `restart` continues from the stored configuration, skipping finished work (also after a server restart) |
| `POST /api/export/script` | the pipeline as a standalone bash or SLURM script |

`ligandry --prefix DIR serve` serves the engines, libraries and runs under `DIR` (default `~/.ligandry`).

`ligandry.export` writes the pipeline as a standalone bash or SLURM script (`generate_bash_script`,
`generate_slurm_script`) for clusters without Ligandry: it embeds the same Meeko worker and DLG parser, takes tool
locations from environment variables and is shell-quoted throughout. `flavor="thesis"` writes the original
seven-stage peptide pipeline (seqkit, S4PRED, MODPEP, Open Babel, MGLTools) for sites that have those tools.

Docking scores are stochastic. A ligand with many torsions docked in 20 runs can move by about 1 kcal/mol between
seeds, so compare against a control with more runs or several seeds before calling something a hit.

## Development

```bash
python -m venv .venv && .venv/bin/pip install -e ".[dev,server]"
.venv/bin/python -m pytest
.venv/bin/ligandry serve        # API on http://127.0.0.1:8000/docs
```

Components are declared in `ligandry/components/*.toml` (steps can be limited to hosts with `when`/`unless`
capability tokens such as `gpu:blackwell`, and dependencies can be conditional); engines implement
`ligandry.engines.base.Engine`. The implementation plan and its milestones are in [docs/PLAN.md](docs/PLAN.md).

Most tests use stand-in executables; `tests/test_e2e_real.py` runs the real engines installed in `~/.ligandry`
(skipped when they are absent).
