<div align="center">

# Ligandry

### **The Publication-Grade, Local-First Multi-Engine Virtual Screening Workbench**

**Physics-based GPU docking · 3D CNN rescoring · Biomolecular co-folding · Equivariant-diffusion flexible-receptor screening**  
Unified in one self-explanatory, zero-root scientific workbench with cryptographic provenance, symmetry-corrected 3D pose analytics, and 1-command setup.

[![Platform](https://img.shields.io/badge/platform-Ubuntu%2020.04--24.04%20%7C%20WSL2-0f172a?style=flat-square)](#1-command-quickstart)
[![Python](https://img.shields.io/badge/python-3.10%2B%20(3.12%20managed)-1e293b?style=flat-square)](#development)
[![Engines](https://img.shields.io/badge/engines-AutoDock--GPU%20%7C%20GNINA%20%7C%20Vina--GPU%20%7C%20Boltz--2%20%7C%20DynamicBind-2563eb?style=flat-square)](#five-engines-one-workbench)
[![Zero Root](https://img.shields.io/badge/install-isolated%20%7E%2F.ligandry%20%C2%B7%20no%20sudo-059669?style=flat-square)](#1-command-quickstart)
[![Scientific Rigor](https://img.shields.io/badge/rigor-SHA--256%20Sealed%20Record%20%7C%20BEDROC%E2%82%82%E2%82%80%20%7C%20Symmetry%20RMSD-7c3aed?style=flat-square)](#why-ligandry)

</div>

<br />

<p align="center">
  <img src="docs/screenshots/results-workbench.png" alt="Ligandry Multi-Engine Screening Results Workbench" width="100%" />
</p>

---

## Why Ligandry?

Virtual screening pipelines typically force researchers to stitch together fragile shell scripts, conflicting Conda/CUDA environments, silent receptor/ligand conversion scripts, and opaque CSV spreadsheets. **Ligandry** unifies and evolves the high-throughput screening pipeline of [VS_UI](https://github.com/aleff-ferreira/VS_UI) and the induced-fit diffusion workflow of [DBSA](https://github.com/aleff-ferreira/DBSA) into a single, publication-grade workstation & cluster workbench designed so that **external documentation is unnecessary**:

- **1-Command Setup from Zero to Browser** — Clone and run `./install.sh`. No `sudo`, no global Python or Conda conflicts, no manual frontend builds, and no shell-profile edits. Every runtime and weight file lives cleanly inside `~/.ligandry`.
- **Zero Silent Rigid-Body Docking** — Broken ligand prep quietly docks flexible molecules as rigid bricks in many workflows. Ligandry audits rotatable bonds across **RDKit**, **Meeko**, and the **engine's own post-run output receipt**, letting you inspect and freeze/release individual torsions in 2D before a single GPU cycle is spent.
- **Five Complementary Paradigms Under One Roof** — Compare classical Lamarckian genetic algorithms (**AutoDock-GPU**), empirical OpenCL docking (**AutoDock-Vina-GPU 2.1**), 3D convolutional neural rescoring (**GNINA**), biomolecular co-folding + affinity (**Boltz-2**), and flexible-protein diffusion docking (**DynamicBind**) on the exact same prepared pocket and ligand set.
- **Publication-Grade Metrics & Provenance** — Every number is a typed `Figure` carrying its physical unit, optimization direction, uncertainty bounds, and provenance basis:
  - **Symmetry-Corrected Heavy-Atom RMSD**: Weisfeiler–Leman (1-WL) core graph isomorphism + optimal terminal group matching ($-\text{COO}^-$, $-\text{NO}_2$, $-\text{CF}_3$, $180^\circ$ phenyl ring flips) both within engine clusters and **across engines** (`cross_engine_rmsd_A`).
  - **Early-Recognition Screening Metrics**: Automatic **$\text{ROC-AUC}$**, **$\text{BEDROC}_{20}$** ($\alpha = 20.0$), and **Enrichment Factors ($\text{EF}_{1\%}$, $\text{EF}_{5\%}$, $\text{EF}_{10\%}$)** when active controls are present, plus direction-aware cross-engine Spearman $\rho$ and permutation-invariant midrank consensus scoring.
- **Hardware-Aware GPU Runtimes (Including NVIDIA Blackwell)** — Official AutoDock-GPU release binaries stop at compute capability `sm_90`. When Ligandry detects an **RTX 50-series / B200 (Blackwell)** GPU, it automatically compiles AutoDock-GPU from source with CUDA 12.9 for your exact silicon, verifies shared libraries via `ligandry doctor`, and rolls back cleanly on any interrupted step.
- **Cluster-Ready Standalone Export** — Designed a campaign on your workstation and ready to scale to 100,000+ ligands? Export the exact pipeline as a **self-contained Bash or SLURM script** (embedding the Meeko torsion worker and DLG parser) that runs on HPC clusters **without Ligandry installed**.

---

## 1-Command Quickstart

On **Ubuntu 20.04 / 22.04 / 24.04** (native Linux or **WSL2** on Windows):

```bash
git clone https://github.com/aleff-ferreira/Ligandry.git
cd Ligandry
./install.sh
```

**That is the entire setup.** `./install.sh` inspects your hardware, bootstraps a SHA-256-verified [`uv`](https://github.com/astral-sh/uv) and isolated Python 3.12 launcher into `~/.ligandry`, builds the web interface automatically if needed, links `~/.local/bin/ligandry`, starts the local loopback server, and opens Ligandry in your browser.

### Everyday Usage

Once installed, you only ever need three commands:

```bash
ligandry          # Opens Ligandry in your browser (starts the background server if stopped)
ligandry doctor   # Live-probes every installed GPU engine, binary, and CUDA/cuDNN library
ligandry stop     # Stops the local background server
```

> **Private by default:** Ligandry binds strictly to `127.0.0.1` and authenticates browser sessions with one-time URL-fragment tokens (`#t=...` exchanged into an `HttpOnly` cookie and scrubbed from history). Nothing is exposed to your LAN unless explicitly enabled in Settings.

---

## Workbench Tour

### 1. Zero-Silent-Rigid Flexibility & 2D Torsion Audit
Every ligand's torsion tree is cross-checked between **RDKit**, **Meeko**, and the selected engines' hard torsion/atom ceilings. Click any molecule to inspect free, frozen, and macrocycle-cut bonds in 2D, see the exact torsional entropy penalty (`+0.2983 kcal/mol` per free bond in AutoDock 4), and override individual bonds when needed.

<p align="center">
  <img src="docs/screenshots/flexibility-audit.png" alt="2D Molecular Flexibility and Torsion Audit Drawer" width="100%" />
</p>

### 2. Plain-Language Campaign Planning & Measured GPU Presets
As you configure your target, binding box, library, and engines, Ligandry maintains a live **Scientific Sentence** summarizing the exact protocol — protein chains, box dimensions and center in Å, torsion policy, engine effort presets, measured per-molecule throughput on your GPU, and deterministic RNG seed.

<p align="center">
  <img src="docs/screenshots/engines-config.png" alt="Engine Selection, Effort Presets, and Live Scientific Sentence" width="100%" />
</p>

### 3. Interactive 3D Target, Pocket Contact Network & Binding-Box Geometry
Inspect multi-chain crystal structures interactively with depth-cued Cα ribbons, heteroatom-colored poses, 3D dashed pocket-to-ligand contact networks, clickable 3D box face handles with translucent face shading, and a live coordinate/distance hover HUD — reuse saved active-site pockets, or define search boxes around co-crystallized ligands, catalytic residues, or reference coordinates.

<p align="center">
  <img src="docs/screenshots/target-3d-pocket.png" alt="3D Protein Target Structure and Saved Binding Pocket" width="100%" />
</p>

### 4. Isolated Engine Hub & Live GPU Self-Tests
Install only the engines you want. Every engine and CUDA runtime (`cuda-core`, `cuda-dnn`) lives in its own isolated subdirectory under `~/.ligandry`, with real 1-ligand docking self-tests, disk accounting, and one-click repair or removal.

<p align="center">
  <img src="docs/screenshots/engines-hub.png" alt="Isolated GPU Engines and Runtime Self-Test Hub" width="100%" />
</p>

### 5. Cryptographically Sealed Scientific Record (`record.json`)
Every completed screen seals an immutable audit trail: SHA-256 digests of input structures and libraries, exact tool/engine versions, recorded RNG seeds, engine torsion receipts, and human protocol decisions — ready to archive alongside a manuscript or re-open as a new draft.

<p align="center">
  <img src="docs/screenshots/record-provenance.png" alt="Sealed Scientific Record and Input Hash Verification" width="100%" />
</p>

---

## Five Engines, One Workbench

| Engine | Component ID | Scoring / Paradigm | Runtime & Hardware Strategy |
|---|---|---|---|
| **AutoDock-GPU** | `autodock-gpu`, `autogrid4` | Physics-based Lamarckian GA + ADADELTA local search ($\Delta G$, kcal/mol) | Batch mode (maps loaded once per batch); prebuilt CUDA 12 / OpenCL binaries up to `sm_90`, **auto-compiled from source with CUDA 12.9 on NVIDIA Blackwell (`sm_120`)** |
| **GNINA** | `gnina` | 3D Convolutional Neural Network pose scoring & rescoring (`CNNscore`, `CNNaffinity`) | Official CUDA 12.8 binary wired to isolated `cuda-core` + `cuda-dnn` (cuDNN 9) runtimes |
| **AutoDock-Vina-GPU 2.1** | `vina-gpu` | OpenCL-accelerated empirical Vina / QuickVina2-GPU / QuickVina-W-GPU | Built from source in an isolated Conda C++/OpenCL toolchain |
| **Boltz-2** | `boltz2` | Biomolecular structure co-folding + binding affinity prediction | Isolated Python 3.12 + PyTorch CUDA environment |
| **DynamicBind** | `dynamicbind` | Equivariant-diffusion **flexible-protein** induced-fit docking ([DBSA](https://github.com/aleff-ferreira/DBSA) workflow) | Pinned inference + Amber relaxation environments with Zenodo v2 checkpoints |

> **Why `ligandry doctor` matters:** Having files on disk does not guarantee a prebuilt GPU binary will launch. `ligandry doctor` (and `GET /api/engines/{id}/health`) executes every installed engine before a campaign begins, pinpointing missing shared libraries (e.g., `libcudnn.so.9`) and the exact component that provides them — failing fast once instead of failing 10,000 times mid-screen.

---

## End-to-End Screening Pipeline

Start from raw structures and chemical tables — Ligandry orchestrates every preparation, caching, execution, and ranking stage automatically:

| Stage | Module / Isolated Tool | What Ligandry Does |
|---|---|---|
| **1. Library Intake** | `ligandry.library` | Ingests `.smi`, `.sdf`, `.mol2`, `.csv.gz`, FASTA peptides, `.pdb`/`.pdbqt`, and `.zip`/`.tar` archives (path-traversal guarded, deduplicated, hashed) |
| **2. Peptide Scanning** | `ligandry.peptides` | Generates sliding $k$-mer peptide windows (e.g., 3–9-mers) across source proteomes |
| **3. Receptor Prep** | `PDB2PQR` + `PROPKA` + `Meeko` | Protonates unprotonated PDBs at target pH (default `7.4`) and writes AutoDock-typed `.pdbqt` |
| **4. Grid Generation** | `AutoGrid4` | Computes & caches affinity/electrostatic/desolvation maps keyed by receptor, box, and **actual library atom types** (macrocycle glue pseudoatoms filtered, completion verified) |
| **5. Ligand & Torsion Prep** | `RDKit` (`ETKDG` + `MMFF94`) + `Meeko` | Generates 3D conformers, builds explicit **torsion trees**, and records bond-by-bond flexibility audits |
| **6. Multi-Engine Execution** | `ligandry.runner` | Runs selected engines in batch mode with resumable checkpoints; a malformed ligand fails only where required, never aborting the campaign |
| **7. Consensus, Enrichment & Export** | `ligandry.consensus`, `ligandry.poses`, `ligandry.export` | Midrank/minmax consensus normalization, symmetry-corrected RMSD, $\text{ROC-AUC}$ / $\text{BEDROC}_{20}$ / $\text{EF}$ enrichment, `record.json`, and standalone **Bash / SLURM** cluster scripts |

---

## Headless CLI, Python SDK & HTTP API

Everything the browser workbench does is backed by a typed local API and CLI — ideal for SSH workstations, automated pipelines, and custom notebooks.

### CLI Component Management

```bash
ligandry detect                              # Inspect host CPUs, GPUs, drivers, WSL2, and OpenCL/CUDA
ligandry list                                # Browse components, disk sizes, and host compatibility
ligandry install --profile starter -y        # Headless component installation (--json for CI/NDJSON)
ligandry install --with autodock-gpu,gnina --dry-run
ligandry status                              # List installed components in ~/.ligandry
ligandry doctor                              # Verify binaries, shared libraries, and engine health
```

### Python SDK

```python
from ligandry.engines import Box
from ligandry.library import ingest
from ligandry.runner import Campaign, EngineRun
from ligandry.runstore import RunStore

store = RunStore("runs")
lib = ingest(["drugs.smi"], "staging")
run = store.create_run("tr-screen", {})

Campaign(
    store,
    run,
    "receptor.pdb",
    lib.ligands,
    [EngineRun("autodock-gpu"), EngineRun("gnina")],
    prefix="~/.ligandry",
    work_dir="work",
    box=Box(center=(58.99, 58.47, 49.19), size=(30.0, 26.25, 26.25)),
).run()
```

### REST + Resumable SSE API (`ligandry serve`, OpenAPI docs at `/docs`)

| Endpoint Group | Purpose |
|---|---|
| `GET /api/health`, `/api/system`, `/api/components`, `/api/engines/{id}/health` | Liveness, hardware capabilities, installer catalog, JSON-Schema engine parameters, and startup probes |
| `POST /api/receptors`, `POST /api/libraries`, `POST /api/libraries/kmers` | Upload/index protein structures, chemical libraries, and sliding-window peptide libraries |
| `POST /api/drafts`, `POST /api/plan/audit` | Interactive screen planning, torsion-tree auditing, and pre-flight decision validation |
| `POST /api/runs`, `GET /api/runs/{id}/events`, `GET /api/runs/{id}/results` | Launch campaigns, stream real-time SSE progress (`Last-Event-ID` resumable), and query ranked hits |
| `POST /api/runs/{id}/pause`, `/resume`, `/stop`, `/restart` | Campaign lifecycle control (`restart` resumes cleanly from completed checkpoints) |
| `POST /api/export/script` | Generate standalone, shell-quoted **Bash** or **SLURM** scripts for HPC clusters (`standard` or `thesis` peptide flavor) |

> **Scientific note on stochasticity:** Molecular docking uses stochastic search. Ligands with high torsional freedom docked at low run counts can fluctuate by ~1 kcal/mol across seeds; always compare candidates against known controls and verify top hits across multiple seeds or higher exhaustiveness/run presets.

---

## Development

```bash
# Python backend & test suite
python3 -m venv .venv && .venv/bin/pip install -e ".[dev,server]"
.venv/bin/python -m pytest

# Launch directly from a source checkout (auto-builds apps/web on first run if Node 22+ is present)
.venv/bin/ligandry

# Web workbench checks (Vitest, TypeScript, ESLint, Stylelint, bundle size, WCAG contrast & palette gates)
cd apps/web && npm ci && npm run check
```

Component manifests live in [`ligandry/components/*.toml`](ligandry/components) with conditional host capability tokens (such as `gpu:blackwell`), and docking adapters implement [`ligandry.engines.base.Engine`](ligandry/engines/base.py). Architectural milestones are documented in [`docs/PLAN.md`](docs/PLAN.md).
