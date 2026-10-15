# Implementation plan (v2)

> Project and repo name: **Ligandry**. The installer command is `ligandry` and the user prefix is `~/.ligandry`.

## Unified Screening Platform

New repo combining VS_UI (AutoDock-GPU pipeline, FastAPI + vanilla JS) and DBSA (DynamicBind script), extended
with AutoDock-Vina-GPU, GNINA and Boltz-2, behind a brand-new front end.

**Design principle:** the platform is built for the full capability of every engine. Hardware is a deployment
detail, never a feature limit. This machine is one possible execution target among many.

I read "GMINA" as GNINA and "autodockvinaGPU" as Vina-GPU 2.1.

## 1. Engines (full feature coverage)

| Engine | Inputs | Outputs | Features exposed in the UI |
|---|---|---|---|
| AutoDock-GPU | PDBQT, AutoGrid4 maps | ΔG, Ki, DLG poses | LGA and ADADELTA, nrun, heuristics, autostop, flexible residues, multi-GPU batching |
| Vina-GPU 2.1 (AutoDock-Vina-GPU, QuickVina2-GPU, QuickVina-W-GPU variants) | PDBQT, box | ΔG, poses | thread, search_depth (auto heuristic or manual), exhaustiveness, ligand-directory batching, OpenCL binary cache |
| GNINA | Receptor PDB, ligand SDF, box, `--autobox_ligand` or `--autobox_add` | Vina score, CNNscore, CNNaffinity, CNNvariance | CNN ensembles, `--cnn_scoring` modes (rescore, refinement, all), exhaustiveness, flexible residues, minimize and score-only, covalent docking |
| Boltz-2 | YAML (protein, ligands, DNA/RNA, ions) | Co-folded complexes (mmCIF/PDB), confidence (pLDDT, pTM, ipTM, PAE), affinity_pred_value, affinity_probability_binary | MSA server or local MSA, templates, pocket and contact constraints, diffusion samples, recycling steps, affinity mode, steering potentials, multi-GPU data-parallel predict |
| DynamicBind (from DBSA) | Protein PDB, SMILES library | Affinity, LDDT, relaxed complexes | Full DBSA workflow plus configurable inference steps, poses per complex, relaxation, combined-score weights |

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
| SLURM / PBS | HPC clusters (extends VS_UI's SLURM export into real submission and monitoring) |
| Docker / Apptainer | Per-engine images, so each engine keeps its own CUDA, OpenCL and torch stack |
| Cloud | AWS, GCP, Azure or any GPU VM, as a worker pool |

A scheduler places jobs on available devices, runs multi-GPU in parallel, shards libraries, retries failures,
and checkpoints so runs resume on any backend. Different engines in one project can run on different backends.
For example, Boltz-2 on a remote A100 node and Vina-GPU on a native OpenCL host.

Consensus screening runs several engines on the same library, rank-normalises the scores and combines them with
user-set weights. DBSA's `0.5·(1−norm_affinity) + 0.5·norm_lddt` becomes one preset. Others include Vina plus
CNNaffinity, and Boltz-2 affinity plus docking.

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

## 4. Repo layout (new repo)

```
apps/web/            React + Vite + TypeScript front end
apps/api/            FastAPI back end
  engines/           autodock_gpu.py vina_gpu.py gnina.py boltz2.py dynamicbind.py
  backends/          local.py ssh.py slurm.py container.py cloud.py
  core/              scheduler.py jobs.py checkpoints.py consensus.py library.py receptor.py
  routers/           REST + SSE
packages/            OpenAPI-generated TypeScript client
infra/               per-engine Dockerfiles, Apptainer defs, compose, installers
docs/  tests/
```

VS_UI's parsers (`library_parser`, `dlg_parser`, `kmer_generator`, `script_generator`) are ported with tests.
Large binaries and weights are fetched by installers or pulled in container images rather than committed.

## 4b. Front end (award-level design)

Stack: React 18, Vite, TypeScript, Tailwind with a custom design-token layer, Radix primitives, Framer Motion,
Mol* for the 3D viewer, Apache ECharts or visx for charts, TanStack Table with virtualisation for 100k+ rows,
and OpenAPI-generated types.

Look and feel:

- Dark-first "lab instrument" aesthetic with a refined light theme. Graphite surfaces, one precise accent colour
  per engine, and subtle gradient and glass layers.
- Variable-font fluid typography, with monospace tabular numerals for data.
- Purposeful motion: animated pipeline graph, live device and throughput gauges, shared-element transitions from
  table row to 3D pose.
- Command palette (⌘K), keyboard-first navigation, responsive from tablet to ultrawide.
- WCAG AA, reduced-motion support, Lighthouse targets of 95 or above.
- A distinct brand identity: logo, icon set, illustrated empty states and a landing page.

Screens:

- **Command Center.** Engine and backend health, device map, queue, recent runs.
- **Project Setup.** A stepper that takes receptor, then pocket (draw the box in 3D, pick a reference ligand, or
  auto-detect), then ligand library, then engines and backends.
- **Engine Config.** Schema-driven forms with presets ("Fast triage", "Balanced", "Max accuracy") and cost and
  time estimates.
- **Live Run.** Pipeline graph, SSE log terminal, per-engine and per-device progress, ETA.
- **Results Explorer.** Virtualised table linked to histogram and scatter, 3D pose viewer with interaction
  contacts, pose compare, and a consensus view (UpSet, rank-correlation matrix, per-engine score radar).
- **Reports and Export.** CSV, PDBQT and SDF export, PDF or HTML report, and SLURM or bash export.

## 5. Milestones

1. **Foundation.** Create the repo, scaffold API and web, define the engine and backend interfaces and
   scheduler, port the VS_UI core, and wire AutoDock-GPU through the local backend end to end.
2. **Engines.** GNINA, then Boltz-2, then Vina-GPU, then DynamicBind. Each gets an adapter, a container recipe,
   tests, and a mock mode for CI.
3. **Backends and consensus.** SSH, SLURM and container backends, and the combined scoring layer.
4. **UI build-out.** Design system first, then the screens above.
5. **Polish.** Performance, accessibility, docs, packaging and release.

Each milestone ends with a runnable build and tests.

## 6. Decisions

1. Repo and platform name: **Ligandry** (decided by the owner). Visibility: private by default.
2. Local installs (conda envs and model weights needed to develop and test the engines on this machine): installed
   under the default prefix `~/.ligandry`.
3. Test data: VS_UI's `sample_data` (trypanothione reductase and peptides) is the reference case.
