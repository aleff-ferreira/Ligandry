# Implementation plan (v2)

> Project and repo name: **Ligandry**. The installer command is `ligandry` and the user prefix is `~/.ligandry`.

## Unified Screening Platform

Unified multi-engine virtual screening workbench combining AutoDock-GPU, AutoDock-Vina-GPU 2.1, GNINA, Boltz-2,
and DynamicBind behind a local-first scientific interface.

**Design principle:** the platform is built for the full capability of every engine. Hardware is a deployment
detail, never a feature limit. This machine is one possible execution target among many.

## 1. Engines (full feature coverage)

| Engine | Inputs | Outputs | Features exposed in the UI |
|---|---|---|---|
| AutoDock-GPU | PDBQT, AutoGrid4 maps | ΔG, Ki, DLG poses | LGA and ADADELTA, nrun, heuristics, autostop, flexible residues, multi-GPU batching |
| Vina-GPU 2.1 (AutoDock-Vina-GPU, QuickVina2-GPU, QuickVina-W-GPU variants) | PDBQT, box | ΔG, poses | thread, search_depth (auto heuristic or manual), exhaustiveness, ligand-directory batching, OpenCL binary cache |
| GNINA | Receptor PDB, ligand SDF, box, `--autobox_ligand` or `--autobox_add` | Vina score, CNNscore, CNNaffinity, CNNvariance | CNN ensembles, `--cnn_scoring` modes (rescore, refinement, all), exhaustiveness, flexible residues, minimize and score-only, covalent docking |
| Boltz-2 | YAML (protein, ligands, DNA/RNA, ions) | Co-folded complexes (mmCIF/PDB), confidence (pLDDT, pTM, ipTM, PAE), affinity_pred_value, affinity_probability_binary | MSA server or local MSA, templates, pocket and contact constraints, diffusion samples, recycling steps, affinity mode, steering potentials, multi-GPU data-parallel predict |
| DynamicBind | Protein PDB, SMILES library | Affinity, LDDT, relaxed complexes | Batch `--hts` screening plus configurable inference steps, poses per complex, relaxation, combined-score weights |

A sixth engine, CellGemma, is of another kind: it predicts how a cell's gene expression responds to a molecule, reading
the molecule as text (its SMILES string and name; no protein, no box, no pose), so it does not dock and its score is
never combined with docking scores (UX_SPEC 4.4, API_CONTRACT 4.16).

### Engine plugin interface

```python
class Engine:
    id, name, version, capabilities     # needs_box, needs_pdbqt, returns_pose, co_folds, ...
    def detect() -> EngineStatus        # installed, version, available devices
    def schema() -> JSONSchema          # generates the settings form in the UI
    def prepare(job, ligand)            # format conversion and grid or YAML generation
    def run(job, ligand) -> Result      # argument lists only, never shell strings
    def parse(output) -> Result         # {score, pose_path, confidence, extras{...}}
```

`detect()` is advisory. It reports where an engine can run and never blocks configuring it.

## 2. Execution backends (hardware-independent)

Engines declare what they need. A backend decides where the job runs:

| Backend | Use |
|---|---|
| Local | Workstation or laptop, with any number of GPUs |
| SSH remote | A GPU server or a native-Linux box |
| SLURM / PBS | HPC clusters (standalone script export and cluster execution) |
| Docker / Apptainer | Per-engine images, so each engine keeps its own CUDA, OpenCL and torch stack |
| Cloud | AWS, GCP, Azure or any GPU VM, as a worker pool |

A scheduler places jobs on available devices, runs multi-GPU in parallel, shards libraries, retries failures,
and checkpoints so runs resume on any backend. Different engines in one project can run on different backends.
For example, Boltz-2 on a remote A100 node and Vina-GPU on a native OpenCL host.

Consensus screening runs several engines on the same library, rank-normalises the scores and combines them with
user-set weights. Presets include AutoDock-GPU plus GNINA CNNaffinity, Vina plus CNNaffinity, Boltz-2 affinity
plus docking, and DynamicBind affinity plus pose confidence (`0.5·norm_affinity + 0.5·norm_lddt`).

## 3. Portable, modular installation (core requirement)

The platform installs on any machine, and the user chooses which features get installed. Nothing is bundled
that wasn't selected.

**Component manifest.** Every feature is a component declared in `components/*.toml`: id, description, size
estimate, dependencies, supported OS and arch, install steps, health check, uninstall steps.

| Group | Components (examples) |
|---|---|
| Core | API server, web UI (prebuilt, so no Node is needed on the target), job scheduler |
| Engines | autodock-gpu, autogrid4, vina-gpu, gnina, boltz2, dynamicbind |
| Prep tools | rdkit-meeko, openbabel, modpep, s4pred, seqkit |
| Backends | ssh, slurm, container (Docker or Apptainer), cloud-worker |
| Extras | Model weights, sample datasets, report generator |

**Installer (`ligandry`).**

- `install`: an interactive checklist (TUI) that shows size, dependencies and compatibility for each component.
  Also available in the web UI as a Setup Wizard and Component Manager, where components can be added or removed
  later.
- Non-interactive: `install --with gnina,boltz2 --without dynamicbind`, or `--profile minimal|docking|full|hpc-worker`,
  or `--from components.lock` to reproduce a setup.
- Each engine gets an isolated environment (conda, venv or container), so conflicting CUDA, torch and OpenCL
  stacks never collide.
- Auto-detects OS (Linux distros, macOS, WSL2), CPU arch, GPUs, drivers, CUDA and OpenCL, and package manager.
  It marks each component as compatible, compatible with caveats, or unavailable here, and a component can
  always be selected for a remote backend instead.
- No root needed. Everything installs to a user prefix (`~/.ligandry` or a chosen path), with pip, conda or
  prebuilt binaries as the strategy.
- Offline and air-gapped: `bundle --with ...` creates a portable archive containing the selected components and
  weights, with checksums. `install --offline bundle.tar.zst` installs it.
- Distribution channels: one-line bootstrap script, Docker and Apptainer images per component set, and a
  pip-installable launcher.
- `doctor` diagnoses and repairs a broken install, and `update` upgrades components independently.
- The UI only shows features whose components are installed. Missing ones appear as "Install this engine" cards,
  so nothing breaks when a feature is absent.

## 4. Repo layout

```
apps/web/            React + Vite + TypeScript front end
ligandry/            FastAPI back end, CLI, installer, prep & execution pipeline
  engines/           autodock_gpu.py vina_gpu.py gnina.py boltz2.py dynamicbind.py
  prep/              receptor_analysis.py grid.py ligands.py meeko_worker.py stage.py
  plan/              models.py planner.py store.py
  api/               REST + resumable SSE routers
packages/            OpenAPI-generated TypeScript client
docs/  tests/
```

Library intake, DLG parsing, k-mer peptide generation, and standalone cluster script export are pure Python with
dedicated unit test suites. Large binaries and weights are fetched into `~/.ligandry` on demand rather than committed.

## 4b. Front end (design system & workbench)

Stack: React, Vite, TypeScript, Tailwind with a custom design-token layer, Radix primitives, Motion,
interactive 3D receptor/pose viewer, accessible SVG scientific charts, virtualised data grid for 100k+ rows,
and OpenAPI-generated types.

Look and feel:

- Dark-first "lab instrument" aesthetic with a refined light theme. Graphite surfaces, one precise accent colour
  for each of the five structure-based engines (CellGemma, which uses no structure, has none yet and takes the
  neutral ink), and high-contrast accessible tokens.
- Variable-font fluid typography, with monospace tabular numerals for data.
- Purposeful motion: live 5-stage pipeline telemetry, molecule accounting funnel, live leading-hits stream, and
  keyboard-first transitions from table row to 3D pose.
- Command palette (`Ctrl+K`), keyboard-first navigation (`j`/`k`/`Enter`), responsive down to `360 px`.
- WCAG AA contrast gates, colour-blind safe five-engine palette, and reduced-motion support.

Screens:

- **Home & Engine Hub.** Engine and runtime health, self-tests, disk accounting, and recent screens.
- **Screen Planning Wizard.** Stepper covering Target, Molecules (with physicochemical filter presets and k-mer generator), Flexibility (2D RDKit/Meeko torsion audit), Pocket (3D box geometry & padding), Engines, and Review.
- **Live Run Telemetry.** 5-stage pipeline strip, molecule funnel bar, live leading-molecules stream, per-engine progress, and searchable SSE logs.
- **Results, Compare & Consensus.** Virtualised ranking table with empirical enrichment recall curves (`ROC-AUC`, `BEDROC₂₀`, `EF`), 3D pose viewer with pocket contacts and ranked hit stepper, rank-concordance scatter comparison, and weighted consensus recipes.
- **Sealed Record & Archival Export.** Cryptographically sealed `record.json`, W3C RO-Crate 1.1 (`ro-crate-metadata.json`), SHA-256 `MANIFEST.json`, `citations.bib`, and standalone Bash or SLURM scripts.

## 5. Milestones

1. **Foundation.** Core CLI, modular `~/.ligandry` installer, engine and runstore interfaces, library intake, and AutoDock-GPU batch execution.
2. **Engines.** GNINA, Boltz-2, AutoDock-Vina-GPU 2.1, and DynamicBind adapters with health probes and deterministic seeding.
3. **Scientific Rigor & Provenance.** 2D/3D conformer validation, Meeko torsion auditing, chirality-preserving symmetry RMSD, tie-exact enrichment metrics, and W3C RO-Crate 1.1 archival.
4. **UI Workbench.** Token-driven React workbench, 3D pocket/pose viewer, live telemetry, consensus & run comparison.
5. **Verification.** End-to-end Playwright smoke/honesty gates, WCAG contrast/palette checks, and packaging verification.

Each milestone ends with a runnable build and automated tests.

## 6. Decisions

1. Repo and platform name: **Ligandry**. Loopback-only (`127.0.0.1`) by default.
2. Local installs (conda envs, CUDA runtimes, and model weights): isolated under `~/.ligandry` with zero root access.
3. Reference benchmark dataset: *Trypanosoma cruzi* trypanothione reductase (`tr.pdb`) with trypanocidal small molecules and peptide fragments.
