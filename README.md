<div align="center">

# Ligandry

**Local-first, multi-engine molecular docking and virtual screening workbench.**

Physics-based GPU docking, 3D CNN rescoring, biomolecular co-folding, and flexible-receptor diffusion screening in a single auditable interface, with zero root access and a one-command install.

[![Platform](https://img.shields.io/badge/platform-Ubuntu%2020.04--24.04%20%7C%20WSL2-0f172a?style=flat-square)](#1-command-quickstart)
[![Python](https://img.shields.io/badge/python-3.10%2B%20(3.12%20managed)-1e293b?style=flat-square)](#development)
[![Engines](https://img.shields.io/badge/engines-AutoDock--GPU%20%7C%20GNINA%20%7C%20Vina--GPU%20%7C%20Boltz--2%20%7C%20DynamicBind-2563eb?style=flat-square)](#five-engines-one-workbench)
[![Provenance](https://img.shields.io/badge/archival-W3C%20RO--Crate%201.1%20%C2%B7%20SHA--256-059669?style=flat-square)](#7-cryptographically-sealed-scientific-record--ro-crate-archival)

</div>

<br />

<p align="center">
  <img src="docs/screenshots/results-workbench.png" alt="Ligandry Multi-Engine Screening Results and ROC Enrichment Workbench" width="100%" />
</p>

---

## Why Ligandry?

Virtual screening workflows often require stitching together fragile shell scripts, conflicting Conda/CUDA environments, silent receptor/ligand conversion steps, and disconnected CSV spreadsheets. **Ligandry** brings receptor preparation, torsion auditing, multi-engine GPU execution, 3D pose inspection, and consensus ranking into a single local workbench:

- **One Command from Zero to Browser** — Clone and run `./install.sh`. No `sudo`, no global Python or Conda conflicts, no manual frontend builds, and no shell-profile edits. Every runtime and weight file lives cleanly inside `~/.ligandry`.
- **Zero Silent Rigid-Body or 2D Docking** — Broken ligand preparation can quietly dock flexible molecules as rigid bodies or pass flat 2D depictions straight into an engine. Ligandry detects 2D SDF inputs automatically for 3D embedding, resolves receptor `altLoc` conformers coherently per residue, and cross-checks rotatable bonds across **RDKit**, **Meeko**, and the **engine's post-run output receipt**, letting you freeze or release individual torsions in 2D before spending GPU cycles.
- **Five Complementary Paradigms in a Unified 3D Frame** — Run classical Lamarckian genetic algorithms (**AutoDock-GPU**), empirical OpenCL docking (**AutoDock-Vina-GPU 2.1**), 3D convolutional neural rescoring (**GNINA**), biomolecular co-folding + affinity (**Boltz-2**), and flexible-protein diffusion docking (**DynamicBind**) on the same prepared pocket and ligand set. Co-folded (**Boltz-2**) and induced-fit (**DynamicBind**) complexes are automatically **Kabsch-superposed** onto the reference receptor Cα frame so rigid and flexible-receptor poses can be overlaid directly in 3D and compared via `cross_engine_rmsd_A`, whole-backbone RMSD (`backbone_rmsd_A`), 8 Å active-site pocket Cα RMSD (`pocket_backbone_rmsd_A`), and mean pLDDT (`plddt_mean`).
- **Provenance-Backed Metrics, Typed Interactions & Pose Plausibility** — Every score carries its unit, optimization direction, uncertainty bounds, and provenance basis, with non-finite (`NaN`/`±inf`) engine outputs explicitly quarantined:
  - **Chirality- & Salt-Aware Symmetry-Corrected RMSD**: Graph-automorphism heavy-atom matching (`-COO⁻`, `-NO₂`, `-CF₃`, 180° phenyl flips) enforcing signed tetrahedral chiral volume parity (so *R*/*S* enantiomers never collapse) and largest-fragment counterion isolation for multi-component salts, both within an engine and across all five engines (`cross_engine_rmsd_A`).
  - **Geometry-Aware Typed Interactions, 2D Pocket Pharmacophore Map & Pose Plausibility**: Distance- and angle-aware classification of **H-bond candidates** ($\angle \ge 100^\circ$), **salt bridges**, **halogen bonds** ($\angle \ge 135^\circ$), **aromatic stacking**, **hydrophobic contacts**, and **steric clashes** ($< 2.10\text{ Å}$), interactive **2D radial pocket pharmacophore maps** with redundant non-hue stroke/glyph encoding and publication-ready `.svg` export, cross-engine **Protein–Ligand Interaction Fingerprints (PLIF / IFP)** with pairwise Tanimoto similarity and conserved pocket residues, and non-blocking PoseBusters-inspired geometry checks (covalent bond lengths, intramolecular 1,4+ clashes, intermolecular clashes, and pocket containment).
  - **Multiparameter Medicinal Chemistry (`QED`, `LE`, `LLE`), Non-Blocking Structural Motifs & `SALI` Score Cliffs**: Automatic computation of **Ligand Efficiency** ($\text{LE} = -\Delta G / N_{\text{heavy}}$), **Lipophilic Ligand Efficiency** ($\text{LLE} = \text{p}K_d - \text{cLogP}$), Ertl **TPSA**, **$\text{Fsp}^3$**, **Lipinski / Veber** compliance, Bickerton-inspired **QED desirability**, non-blocking structural motif notices, **Structure–Activity Landscape Index (SALI)** score-cliff detection across nearest analogs, Morgan-like circular fingerprints ($R \le 2$), greedy **Butina–Taylor leader clustering** (`Tanimoto >= 0.45`), and one-click **Diverse hits (1 per cluster)** filtering.
  - **Reciprocal Rank Fusion (RRF), Pareto Optimal Front, Enrichment & Selectivity Concordance**: Mann–Whitney midrank **ROC-AUC**, tie-averaged Boltzmann **BEDROC₂₀**, tie-interpolated **Enrichment Factors (EF 1%, 5%, 10%)**, **Reciprocal Rank Fusion** ($\sum w_i / (k + \text{rank}_i)$), **Pareto non-dominated front** identification (`pareto: true`), live client-side consensus re-weighting previews, and cross-screen / intra-screen engine comparison with **Spearman $\rho$**, tie-corrected **Kendall $\tau_b$**, **Top-20 Jaccard**, and target/mutant **selectivity classification** (`Selective for A`, `Selective for B`, `Shared top leads`).
- **AlphaFold DB / UniProt Target Intake & Pocket Druggability Profiling** — Fetch targets directly by 4-character RCSB PDB code (`1BZL`) or **AlphaFold DB / UniProt accession** (`AF-P28593-F1`, `P28593`), and inspect lining-residue physicochemical composition (hydrophobic, polar, aromatic, charged counts & fractions) and heuristic enclosure/druggability scores during cavity scanning.
- **Deterministic Reproducibility & W3C RO-Crate Archival** — Seeds propagate end-to-end across RDKit `ETKDGv3` conformer generation, GPU docking runs, and exported cluster scripts. Completed screens seal SHA-256 digests of raw inputs and engine binaries, component lockfiles, full BibTeX citations (`citations.bib`), and **W3C RO-Crate 1.1** (`ro-crate-metadata.json`) archival bundles with a read-only **pre-build archive manifest preview**.
- **Hardware-Aware GPU Runtimes (Including NVIDIA Blackwell)** — Official AutoDock-GPU release binaries stop at compute capability `sm_90`. When Ligandry detects an **RTX 50-series / B200 (Blackwell)** GPU, it automatically compiles AutoDock-GPU from source with CUDA 12.9 for your silicon, verifies shared libraries via `ligandry doctor`, and rolls back cleanly on any interrupted step.
- **Desktop Structural Biology (`PyMOL` / `ChimeraX`) & Cluster-Ready `Bash` / `SLURM` Export** — Export Kabsch-aligned receptor–ligand `.pdb` complexes with ready-to-open **PyMOL (`load.pml`)** or **ChimeraX (`load.cxc`)** session scripts, or generate **self-contained Bash (`run.sh`) or HPC SLURM (`run.sbatch`) scripts** (with pinned RNG seeds, embedded Meeko torsion worker, and DLG parser) that run on cluster nodes without requiring Ligandry.

---

## 1-Command Quickstart

Runs on **Ubuntu 20.04 / 22.04 / 24.04**, **Debian 12**, and **Windows 10/11 via WSL2** — zero `sudo`, zero global Python/Conda conflicts, and zero shell-profile edits:

### Option A — Download & Run (Works on Both Private & Public Repos)
1. Download **[`ligandry-installer.sh`](https://github.com/aleff-ferreira/Ligandry/releases/latest)** from the latest GitHub Release (a single self-contained file with the compiled web UI and SHA-256-verified wheel embedded inside).
2. Run one command:
   ```bash
   # Native Linux:
   sh ~/Downloads/ligandry-installer.sh

   # Windows 10/11 (inside WSL2 terminal, after downloading in Chrome/Edge):
   sh /mnt/c/Users/*/Downloads/ligandry-installer.sh
   ```
   > On Windows, download **`Ligandry-desktop-installer.zip`**, extract it, and double-click **`Install-Ligandry-WSL.cmd`** in File Explorer. [GitHub Releases](https://github.com/aleff-ferreira/Ligandry/releases/latest)

### Option B — Terminal One-Liner
```bash
# Public repository (unauthenticated curl):
curl -fsSL https://github.com/aleff-ferreira/Ligandry/releases/latest/download/ligandry-installer.sh | sh

# Private OR Public repository (with GitHub CLI `gh` signed in):
gh release download -R aleff-ferreira/Ligandry -p ligandry-installer.sh -O - | sh
```

### Option C — From a Local Git Checkout
```bash
git clone https://github.com/aleff-ferreira/Ligandry.git
cd Ligandry
./install.sh
```

The installer verifies SHA-256 digests, sets up an isolated [`uv`](https://github.com/astral-sh/uv) + Python 3.12 launcher inside `~/.ligandry`, and links `~/.local/bin/ligandry`. It opens Ligandry in your browser and adds a **Ligandry** icon to the Windows desktop (via WSL2) or the Linux desktop when one is available. Rerun the installer to add the icon to an existing installation.

### Everyday Usage

Double-click **Ligandry** on your desktop to open the workbench in your browser. The shortcut starts the local server if needed. Ligandry also appears in the Linux applications menu. If your desktop asks you to trust the shortcut, right-click it and select **Allow Launching**.

The same controls are available from the terminal.

```bash
ligandry          # Opens Ligandry in your browser (starts the background server if stopped)
ligandry doctor   # Live-probes every installed GPU engine, binary, and CUDA/cuDNN library
ligandry update   # Checks GitHub Releases manually (add --yes to verify SHA-256 & upgrade)
ligandry stop     # Stops the local background server
```

> **Private by default:** Ligandry binds strictly to `127.0.0.1` and authenticates browser sessions with one-time URL-fragment tokens (`#t=...` exchanged into an `HttpOnly` cookie and scrubbed from history). Nothing is exposed to your LAN unless explicitly enabled in Settings.

---

## Registered workbench on AmazôniaWorks

[Open Ligandry](https://ligandry.amazoniaworks.com/) and create a tester account to upload a receptor and ligands, plan a screen and submit it for operator approval. Use **My submissions** to follow the request and **Screens** to inspect poses, rankings and downloads. For a short first run, try the [prepared 1STP example](https://ligandry.amazoniaworks.com/ligandry/).

The hosted workbench has six docking engines. A superuser can choose automatic routing, a machine or an individual GPU when approving a job or starting a screen. Use non-confidential test data. See [workbench scope and operations](apps/pilot/README.md) and the [WebGPU and WebGL 2 rendering checks](docs/WEBGPU.md).

## Workbench Tour

### 1. Zero-Silent-Rigid Flexibility & 2D Torsion Audit
Every ligand's torsion tree is cross-checked between **RDKit**, **Meeko**, and the selected engines' hard torsion and atom ceilings. Click any molecule to inspect free, frozen, and macrocycle-cut bonds in 2D, see the torsional entropy penalty (`+0.2983 kcal/mol` per free bond in AutoDock 4), and override individual bonds when needed. On a docked pose the same roles can be switched on in 3D (free, frozen, fixed-by-you and cut bonds, each a shape of its own): they are the audit's plan placed on the pose's atoms, checked against the bonds AutoDock's own output lists as turning, and never a measurement of the pose. The plan is then held to what the engine did: under the viewer a chip reports whether every bond the audit declared frozen kept its dihedral angle within 1° between the molecule the engine was handed and the pose it returned (a bond that moved is named, with its angle); when the two files cannot be tied atom for atom the chip says `not measured` and why, never `verified`. It is measured on real **AutoDock-GPU**, **GNINA** (handed the PDBQT) and **Vina-GPU 2.1** output, for the pose or the molecule you open, not for a whole screen at once.

<p align="center">
  <img src="docs/screenshots/flexibility-audit.png" alt="2D Molecular Flexibility and Torsion Audit Drawer" width="100%" />
</p>

### 2. Plain-Language Campaign Planning, Filter Presets & Measured GPU Presets
Apply one-click physicochemical library filters (**Lipinski drug-like**, **Congreve fragment**, **Teague lead-like**), generate k-mer peptide scans, and re-fit pocket padding inline. Ligandry maintains a live **Scientific Sentence** summarizing the exact protocol: protein chains, box dimensions and center in Å, torsion policy, engine effort presets, measured per-molecule GPU throughput, and deterministic RNG seeds.

<p align="center">
  <img src="docs/screenshots/engines-config.png" alt="Engine Selection, Effort Presets, and Live Scientific Sentence" width="100%" />
</p>

### 3. Unified 3D Pose Overlays, Induced-Fit Backbones & Typed Pocket Contacts
Step directly through ranked candidates (`j` / `k` or `← Previous` / `Next →`) while inspecting heteroatom-colored docked poses, multi-engine 3D pose overlays (`comparePoseId`), Kabsch-aligned **Boltz-2 / DynamicBind** induced-fit Cα backbone traces (with pocket Cα RMSD and pLDDT telemetry), interactive distance cutoffs (`3.5 Å` / `4.0 Å` / `4.5 Å`), geometry-typed non-covalent interactions (`H-bond`, `Salt bridge`, `Halogen bond`, `Aromatic`, `Hydrophobic`, `Clash`), and non-blocking PoseBusters-inspired geometry checks.

A docking search rarely has one clear winner, so the **Saved poses** panel says how decisive rank 1 is: it counts the poses that sit more than 2.0 Å from rank 1 yet score within 1.0 kcal/mol of it (*Rank 1 is one of several*, with the numbers and a small plot) and stays quiet when rank 1 stands apart. A Ki derived from an AutoDock score is shown with two significant digits and the range for the usual docking error, never as a bare point.

<p align="center">
  <img src="docs/screenshots/pose-3d-contacts.png" alt="3D Docked Ligand Pose, Pocket Contacts, and Ranked Hit Stepper" width="100%" />
</p>

<p align="center">
  <img src="docs/screenshots/target-3d-pocket.png" alt="3D Protein Target Structure and Saved Active-Site Pocket" width="100%" />
</p>

### 4. Isolated Engine Hub & Live GPU Self-Tests
Install only the engines you need. Every engine and CUDA runtime (`cuda-core`, `cuda-dnn`) lives in its own isolated subdirectory under `~/.ligandry`, with real 1-ligand docking self-tests, disk accounting, and one-click repair or removal.

<p align="center">
  <img src="docs/screenshots/engines-hub.png" alt="Isolated GPU Engines and Runtime Self-Test Hub" width="100%" />
</p>

### 5. Live Pipeline Telemetry & Fault-Tolerant Checkpointing
Track campaigns in real time across a 5-stage pipeline strip (`Queued` → `Preparation` → `Docking` → `Ranking` → `Sealed record`), segmented molecule accounting funnel, live leading-molecules stream, per-engine batch throughput, and searchable SSE logs. SQLite WAL checkpoints and `parse_partial` batch salvage recover completed molecules cleanly even after a power loss or process interruption.

<p align="center">
  <img src="docs/screenshots/live-telemetry.png" alt="Live 5-Stage Pipeline Telemetry and Per-Engine Batch Progress" width="100%" />
</p>

### 6. Replicate & Protocol Rank Concordance
Audit stochastic sensitivity across seeds, flexibility rules, or engines with interactive rank-concordance scatter plots, Spearman rank correlation, `Swap A ↔ B`, protocol diff tables, and `Δ Rank (B − A)` shifts.

<p align="center">
  <img src="docs/screenshots/compare-concordance.png" alt="Cross-Screen Rank Concordance Scatter Plot and Spearman Correlation" width="100%" />
</p>

### 7. Cryptographically Sealed Scientific Record & RO-Crate Archival
Every completed screen seals an immutable audit trail (`record.json`) with SHA-256 digests of raw input structures, libraries, and engine executables, installed component lockfiles, recorded RNG seeds, engine torsion receipts, and protocol decisions — exportable as a self-contained **W3C RO-Crate 1.1** bundle (`ro-crate-metadata.json`, SHA-256 `MANIFEST.json`, and `citations.bib`) ready to deposit alongside a manuscript.

The record names the Ligandry build that sealed it (the version, and the git commit and whether tracked files were modified when it runs from a checkout), and the **Record** page shows the sealed **Methods text** and the citations (with BibTeX) beside copy buttons. The Methods text prints the search box exactly as the engine received it, and the page says so when the text still names two ways the molecules may have been built, because a Methods section cannot say "A, or B".

<p align="center">
  <img src="docs/screenshots/record-provenance.png" alt="Sealed Scientific Record and Input Hash Verification" width="100%" />
</p>

### 6. Physical-Plausibility Checks on Every Pose (optional)
Open a molecule's **Physical checks** tab to run the 18 published [PoseBusters](https://doi.org/10.1039/d3sc04185a) checks on its docked poses: bond lengths and angles, planar rings, internal clashes, strain, clashes and overlap with the protein, and whether the pose is still the molecule you docked. Each check shows its verdict, the limit the tool applied and what was measured; the checks added after the paper are listed apart.

It is a **diagnostic, never a filter**: no ranking, score or export changes, and a pose that passes is not thereby correct (for classical engines the published data show almost every pose passes whether or not it is near-native). The published numbers sit beside the verdict, recomputed from the authors' public data. Boltz-2 poses (their own prediction frame) and DynamicBind poses (not saved) are reported as not applicable, with the reason. Evidence, limits and acceptance checks: [`docs/design/UPGRADE_RECOMMENDATION_2026-11-20.md`](docs/design/UPGRADE_RECOMMENDATION_2026-11-20.md).

The checks live in their own optional component, so nothing else changes if you skip it:

```bash
ligandry install --with p2rank            # Local protein-only pocket prediction with a private Java runtime (Linux x86-64)
ligandry install --with pose-validity     # RDKit + PoseBusters 0.6.5 in an isolated environment under ~/.ligandry
```

### 8. How a Protein Moves, What a Peptide Looks Like, Where a Peptide Binds (optional)
**CABS-flex** ([Nithin et al., *Bioinformatics* 2026](https://doi.org/10.1093/bioinformatics/btag876)) is a coarse-grained Monte Carlo simulation that Ligandry runs as a **study** beside your screens, in three kinds: **protein flexibility** (which residues move and how much, as RMSF, with the representative conformations and the contacts that hold or break), **peptide model** (the conformations a free peptide takes from its sequence) and **peptide docking** (where a flexible peptide binds a receptor, with the interface of every model, the receptor residues it keeps touching and the energy landscape of every snapshot). Models are rebuilt to all atoms with [cg2all](https://doi.org/10.1016/j.str.2023.10.013) and relaxed with [OpenMM](https://doi.org/10.1021/acs.jpcb.3c06662), keep your chain letters and residue numbers, and carry the RMSF in the B-factor column. Any model of a flexibility study can become a target of its own (with the boxes you saved on the original), so a screen can dock against a conformation the protein actually visits.

Before you start one, Ligandry tells you what it will cost from fits to its own runs (a 76-residue protein at the default setting took about four minutes on a Threadripper 3970X; a 491-residue chain about forty): the time as a range and how sure that is, the cores, memory, disk and energy. Nothing limits how large a study may be; on the hosted workstation the operator sees the same numbers and approves each job before it starts. Cyclic peptides and disulfide bridges need MODELLER, which is licensed separately and is not installed.

```bash
ligandry install --with cabs-flex         # three isolated environments under ~/.ligandry (about 3 GB, Linux x86-64)
```

<p align="center">
  <img src="docs/screenshots/cabs-new-study.png" alt="A new CABS-flex study with the estimate of its time and hardware beside the form" width="100%" />
</p>
<p align="center">
  <img src="docs/screenshots/cabs-flex-study.png" alt="A finished protein-flexibility study: the models, the fluctuation of each residue and the structure coloured by it" width="100%" />
</p>
<p align="center">
  <img src="docs/screenshots/cabs-docking-landscape.png" alt="The binding landscape of a peptide docking: the energy and the distance to the top model of every snapshot, with the numbered models" width="100%" />
</p>

---

## Five Engines, One Workbench

| Engine | Component ID | Scoring / Paradigm | Runtime & Hardware Strategy |
|---|---|---|---|
| **AutoDock-GPU** | `autodock-gpu`, `autogrid4` | Physics-based Lamarckian GA + ADADELTA local search (ΔG, kcal/mol) | Batch mode (maps loaded once per batch); prebuilt CUDA 12 / OpenCL binaries up to `sm_90`, **auto-compiled from source with CUDA 12.9 on NVIDIA Blackwell (`sm_120`)** |
| **GNINA** | `gnina` | 3D Convolutional Neural Network pose scoring & rescoring (`CNNscore`, `CNNaffinity`) | Official CUDA 12.8 binary wired to isolated `cuda-core` + `cuda-dnn` (cuDNN 9) runtimes |
| **AutoDock-Vina-GPU 2.1** | `vina-gpu` | OpenCL-accelerated empirical Vina / QuickVina2-GPU / QuickVina-W-GPU | Built from source in an isolated Conda C++/OpenCL toolchain with deterministic `--seed` support; on an NVIDIA card with no OpenCL runtime (WSL2) the build adds PoCL, which runs it on the card through CUDA |
| **Boltz-2** | `boltz2` | Biomolecular structure co-folding + binding affinity prediction (`*_model_*.pdb` superposed to receptor frame) | Isolated Python 3.12 + PyTorch CUDA environment with Kabsch Cα alignment, pocket RMSD, and mean pLDDT extraction |
| **DynamicBind** | `dynamicbind` | Equivariant-diffusion **flexible-protein** induced-fit docking (`rank*_ligand*.sdf` + `rank*_receptor*.pdb` superposed to receptor frame) | Pinned inference + Amber relaxation environments with Zenodo v2 checkpoints and Kabsch Cα alignment |

**And one engine that does not dock: CellGemma** (`cellgemma`, Google DeepMind's Gemma 4 E4B model with dataset-specific decoders, Apache 2.0). It predicts how the gene expression of a human cell responds to a small molecule: it reads the SMILES, ignores the protein and the box, returns no pose, and scores a readout of the predicted change (response strength, or the match to a gene signature you name) in log-fold change units, which is not a binding score. Install it from Setup as the goal card "Predict how cells respond to a molecule" (about 20 GB: the model is 15.6 GB, the Python environment 4.3 GB); on a graphics card under 18 GB the worker loads it in 4-bit, with the large per-layer embedding tables kept on the processor. It is **prepared, not verified**: it has never been run with the real weights, its card says "Not verified" and prints no time, and every prediction needs laboratory validation (research use only). Design, parameters and the first-run checklist are in [docs/design/notes/cellgemma.md](docs/design/notes/cellgemma.md).

> **Why `ligandry doctor` matters:** Having files on disk does not guarantee a prebuilt GPU binary will launch. `ligandry doctor` (and `GET /api/engines/{id}/health`) executes every installed engine before a campaign begins, pinpointing missing shared libraries (e.g., `libcudnn.so.9`) and the exact component that provides them — failing fast once instead of failing 10,000 times mid-screen.

---

## End-to-End Screening Pipeline

Start from raw structures and chemical tables — Ligandry orchestrates every preparation, caching, execution, and ranking stage automatically:

| Stage | Module / Isolated Tool | What Ligandry Does |
|---|---|---|
| **1. Library Intake** | `ligandry.library` | Ingests `.smi`, `.sdf`, `.mol2`, `.csv.gz`, FASTA peptides, `.pdb`/`.pdbqt`, and `.zip`/`.tar` archives (path-traversal guarded, deduplicated, hashed) |
| **2. Peptide Scanning** | `ligandry.peptides` | Generates sliding k-mer peptide windows (e.g., 3–9-mers) across source proteomes |
| **3. Receptor Prep** | `PDB2PQR` + `PROPKA` + `Meeko` | Resolves `altLoc` conformers coherently by residue occupancy, protonates at target pH (default `7.4`), and writes AutoDock-typed `.pdbqt` |
| **4. Grid Generation** | `AutoGrid4` | Computes & caches affinity/electrostatic/desolvation maps keyed by receptor, box, and **actual library atom types** (macrocycle glue pseudoatoms filtered, completion verified) |
| **5. Ligand & Torsion Prep** | `RDKit` (`ETKDGv3` + `MMFF94`) + `Meeko` | Detects 2D SDFs automatically, embeds seeded 3D conformers, builds explicit **torsion trees**, and records bond-by-bond flexibility audits |
| **6. Multi-Engine Execution** | `ligandry.runner`, `ligandry.runstore` | Runs selected engines in batch mode with SQLite WAL checkpoints, non-finite score rejection, and crash-interrupted batch salvage |
| **7. Unified 3D Frame, Consensus, Enrichment & Archival** | `ligandry.consensus`, `ligandry.poses`, `ligandry.exports` | Kabsch Cα superposition of co-folded/induced-fit complexes, chirality/salt-safe symmetry RMSD, geometry-typed interactions, PoseBusters-inspired plausibility checks, tie-exact ROC-AUC / BEDROC₂₀ / EF, W3C RO-Crate 1.1 bundles, and standalone **Bash / SLURM** scripts |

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
    conformer_seed=8415,
).run()
```

### REST + Resumable SSE API (`ligandry serve`, OpenAPI docs at `/docs`)

| Endpoint Group | Purpose |
|---|---|
| `GET /api/health`, `/api/system`, `/api/components`, `/api/engines/{id}/health` | Liveness, hardware capabilities, installer catalog, JSON-Schema engine parameters, and startup probes |
| `POST /api/receptors`, `POST /api/libraries`, `POST /api/libraries/kmers` | Upload/index protein structures, chemical libraries, and sliding-window peptide libraries |
| `POST /api/drafts`, `POST /api/plan/audit` | Interactive screen planning, torsion-tree auditing, and pre-flight decision validation |
| `POST /api/runs`, `GET /api/runs/{id}/events`, `GET /api/runs/{id}/results` | Launch campaigns, stream real-time SSE progress (`Last-Event-ID` resumable), and query ranked hits |
| `POST /api/runs/{id}/pause`, `/resume`, `/stop`, `/restart` | Campaign lifecycle control (`restart` salvages partial batches and resumes cleanly from settled checkpoints) |
| `POST /api/runs/{id}/exports`, `POST /api/export/script` | Build archival **W3C RO-Crate 1.1** bundles (`MANIFEST.json`, `citations.bib`) or standalone **Bash / SLURM** cluster scripts |

> **Scientific note on stochasticity:** Molecular docking uses stochastic search. Ligands with high torsional freedom docked at low run counts can fluctuate by ~1 kcal/mol across seeds; always compare candidates against known controls (`/compare`) and verify top hits across multiple seeds or higher exhaustiveness/run presets.

---

## Development

```bash
# Python backend & test suite
python3 -m venv .venv && .venv/bin/pip install -e ".[dev,server]"
.venv/bin/python -m pytest
# the tests that use what is installed in ~/.ligandry (the engines, which dock on the GPU, and the RDKit/Meeko/PDB2PQR/AutoGrid4 environments)
# are skipped unless you ask for them; CI skips them too, and scripts/check_skip_budget.py keeps that set from growing
LIGANDRY_TEST_REAL=1 .venv/bin/python -m pytest

# Launch directly from a source checkout (auto-builds apps/web on first run if Node 22+ is present)
.venv/bin/ligandry

# Web workbench checks (Vitest, TypeScript, ESLint, Stylelint, bundle size, WCAG contrast & palette gates)
cd apps/web && npm ci && npm run check

# Screenshots of any route in both colour schemes against the built-in fake API (no GPU, engines or real data needed;
# needs a Chromium: the Playwright cache, or LIGANDRY_CHROMIUM=/path/to/chrome)
npm run build && node fake-api/server.mjs --port 8441 --static ../../ligandry/web &
npm run shoot -- --base http://127.0.0.1:8441 --out /tmp/shots --scheme both --routes / /screens/run-finished/results

# From WSL2: measure the 3D view in the Windows Chrome, on its real graphics card (needs the fake API above; prints one JSON object;
# add -Headed to show the window, -Chrome msedge.exe for Edge)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w scripts/gpu-check-windows.ps1)" -Discrete
```

The look of the interface (the "Spectral bench" identity, the 3D viewer, the charts and the settings pattern) is specified in [`docs/UX_SPEC.md`](docs/UX_SPEC.md) section 8 and recorded, with before and after screenshots, in [`docs/design/GUI_REDESIGN_2026-11-21.md`](docs/design/GUI_REDESIGN_2026-11-21.md).

Component manifests live in [`ligandry/components/*.toml`](ligandry/components) with conditional host capability tokens (such as `gpu:blackwell`), and docking adapters implement [`ligandry.engines.base.Engine`](ligandry/engines/base.py). Architectural specifications are documented in [`docs/PLAN.md`](docs/PLAN.md), [`docs/API_CONTRACT.md`](docs/API_CONTRACT.md), and [`docs/UX_SPEC.md`](docs/UX_SPEC.md).
