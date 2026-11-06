# VS_UI audit: what the previous web UI offered, what it got wrong, and what a biologist needs to see

Input for the Ligandry interface and installer designers. Written for people who have not seen the code.

- Subject: `/home/aleff/vs/VS_UI` (single commit `150618e`, "Peptide & Small-Molecule Virtual Screening Studio"). FastAPI back end (`server/*.py`, 6 181 lines) plus a vanilla-JS single page (`static/index.html` 2 163 lines, `static/js/*.js` 5 112 lines, `static/css/styles.css` 2 473 lines).
- Scope of this note: research only. No code was changed in VS_UI or Ligandry. A throw-away copy of VS_UI was served on a random localhost port from the session scratchpad to probe the UI and API, then stopped.
- Owner directives this audit serves:
  1. "The interface should be state of the art and user friendly to the point no documentation is necessary. Including the installation process (it should also be as modular and compatible as possible considering multiple machine configurations, and for now only linux ubuntu)."
  2. "VS_UI docked small molecules as rigid bodies - this should never happen; the user must have full control and know what is happening."
- Paths below are relative to `/home/aleff/vs/VS_UI` unless they start with `~` or `/`.
- Related notes in this folder, written for the same designers: `flexibility.md` (how Ligandry decides torsions today, measured engine limits, the flexibility model; its section 4.7 covers the VS_UI route), `engine-params.md` (every engine parameter, presets, the warnings the interface must raise), `install-map.md` (how installation works and breaks today), `api-map.md` (the Ligandry HTTP API and what a polished UI still needs). `docs/UX_SPEC.md` and `docs/API_CONTRACT.md` build on all of these. Where this note and those disagree, the measured value in the sibling note wins; the one known case (the AutoDock-GPU torsion ceiling) is corrected in F-FLX-5.
- Revision 2 (this pass): every file and line reference in sections 2, 4 and 6 was re-read against the current VS_UI tree; three line numbers were corrected (F-VWR-5, F-ENV-1, F-EXP-2); findings F-FBK-9, F-RUN-7, F-RUN-8 and F-VWR-7 were added; F-FLX-5, F-FBK-5 and F-RUN-3 were extended; Appendix B items on the b36mers ligands were resolved; Appendix A rows A14-A18 record the new checks.

**Evidence tags used throughout**

| Tag | Meaning |
|---|---|
| [V] | Verified by running something in this session (command and result in Appendix A). |
| [R] | Read in the source at the quoted file and line. Behaviour at runtime was not executed. |
| [I] | Inferred from code or domain knowledge. Not executed. Treat as a hypothesis to confirm. |

---

## 1. Summary for designers

1. VS_UI was a thesis workstation presented as a general platform. Its dashboard, defaults, labels, exports and even its 3D viewer are written around one case: Trypanothione Reductase (LbTR), a 9-mer-and-shorter peptide library, the control ligand T[S]2 (`ts2`, -8.39 kcal/mol) and a 80x70x70-point grid at (58.99, 58.47, 49.19).
2. It hid what it was doing. The most serious cases are verified: small molecules were written as rigid PDBQT (`obabel ... -xr`, `server/pipeline_runner.py:1023`); the "Free Energy Decomposition" panel showed invented numbers; the headline thesis values (-13.12 kcal/mol etc.) were literals in `server/app.py` that overrode the DLG files shipped next to them (which say -9.57); a failed receptor conversion or missing AutoGrid4 silently switched docking to the LbTR maps; a pose request for an unknown ligand returned the control's coordinates; "Docking converged" was printed even when the engine had stopped on its evaluation cap.
3. The thesis workflow users valued is real and should be preserved as a first-class project template: k-mer peptide libraries, the explicit grid box, a control docked next to every library, hits-beating-control as the headline metric, ΔG / ΔΔG / Ki / ligand efficiency, DLG ensemble statistics, checkpoint and resume, bash and SLURM export.
4. 55 concrete findings are catalogued in section 4 with file and line evidence. About a quarter make a displayed number, label or status untrue (severity S1); another quarter are silent fallbacks or dropped inputs; the rest are UX, accessibility, portability, installer and security problems. One correction to the brief: the AutoDock-GPU torsion ceiling is a compile-time constant and is 57 (not 32) in the v1.6 build installed on this host; the shipped sample DLGs with 33 torsions came from a locally modified v1.5.3 build (F-FLX-5). The design consequence is the same either way: limits must be read from the installed engine and shown per ligand.
5. Section 5 lists the controls and numbers a computational biologist needs to see. Section 6 lists what is worth salvaging. Section 7 turns the findings into testable requirements for Ligandry.

---

## 2. What VS_UI offered (inventory)

### 2.1 Shape of the application

- One HTML page with seven top-level tabs, six modals and a sticky bottom dock. No build step. 3Dmol.js (545 KB) and Chart.js 4.4.1 (205 KB) are bundled in `static/lib/`, so the page works offline (a strength). No web fonts are loaded; `Inter` falls back to the system font.
- One process-wide singleton `pipeline_runner` (`server/pipeline_runner.py:2203`) holds the run state, logs and "latest results" for every browser tab. Disk state lives under `workspace/` (`runs/`, `staged_ligands/`, `receptors/`, `exports/`, `grid_cache/`).
- Tabs: Dashboard, Campaign Setup, Pipeline Monitor, Results & 3D Viewer, Thesis Insights, DLG Analysis (dlg2csv), HPC & Scripts. Header: system-status pill, "Equations Guide" modal, "Checkpoints" modal. A recovery banner offers to resume unfinished runs (`index.html:70-93`, `static/js/app.js:2370-2406`).

### 2.2 Dashboard (`index.html:98-165`)

Hero text, two call-to-action buttons ("Configure New Screening Campaign", green "Run Thesis Demo / Benchmark"), four KPI cards, and a hardware and tool status grid (CPU card, one card per GPU, one per tool) rendered by `app.js:195-272`. The KPI cards ship with literal thesis values in the HTML (16,212 / -13.12 kcal/mol / -8.39 kcal/mol / 135, lines 123, 132, 139, 147) and are overwritten by `/api/results`.

### 2.3 Campaign Setup (`index.html:170-709`)

| Card | Controls | Notes |
|---|---|---|
| 1. Target receptor and grid | Receptor file explorer (server file system search, upload), reset to LbTR; grid centre X/Y/Z in Å; grid size nX/nY/nZ in points; control ligand (read-only text) | Spacing fixed at 0.375 Å, not editable (`app.js:1550`). A modal "Grid Manager" duplicates the same six fields. "View 3D" jumps to the Results tab. |
| 2. Ligand library intake | Molecule class (Peptides / Small Molecules / Pre-prepared PDBQT); four sources: drag-and-drop multi-file (SDF, MOL2, MOL, PDB, PDBQT, SMI, FASTA, ZIP), paste text, five preloaded sample cards, pre-generated PDBQT folders (server folder scan, custom path) | Min and max k-mer length inputs exist (`index.html:302,306`) but nothing reads them (F-FBK-6). Preview table shows the first 20 compounds. |
| 3. Computational resources and docking parameters | CPU workers (default 64), GPU choice (all or one), `--nrun` (5-100, default 20), `--nev`, `--ngen` (only for "Manual"), AutoStop on/off (0.15 kcal/mol), search mode (dynamic heuristics or manual), minimisation force field (GAFF / UFF / MMFF94) | Nothing else of AutoDock-GPU's 40+ options is exposed (section 5.4). |
| 3.5 Smart screening | Pruning on/off; strategy (adaptive / tiered / exhaustive); viability gate (+1.0, 0.0, -1.0, -2.0 kcal/mol); exploratory runs (default 8); work-stealing slice (default 50) | Carries claims such as "Thermodynamically Rigorous" and "without false-negative lead loss" (`index.html:489,492`). |
| 4. Review and launch | Four summary boxes; batch scope (50 / 250 / 1 000 / all); checkpoint interval; incremental docking; auto-compile leads; "Start In-House Screening Run" and "Run Thesis Demo Only" | The same two launch buttons are repeated in the sticky dock and, again, in the Monitor tab. |

### 2.4 Pipeline Monitor (`index.html:714-852`, `static/js/pipeline_monitor.js`)

- Seven-stage stepper. Three stage profiles (`server/pipeline_runner.py:130-154`):
  - peptide: FASTA and k-mer dedup, S4PRED, MODPEP 3D, Open Babel minimisation (GAFF), ligand PDBQT, receptor and grid maps, AutoDock-GPU;
  - small molecule: ingestion and splitting, 3D generation (`--gen3d`), protonation (pH 7.4), minimisation, PDBQT with Gasteiger charges, receptor and grid maps, AutoDock-GPU;
  - pre-prepared PDBQT: validation and manifest, receptor and grid maps, AutoDock-GPU (3 stages; stages 4-7 are hidden, `pipeline_monitor.js:240-251`).
- Live log over Server-Sent Events (`/api/pipeline/logs/stream`) plus a 3-second status poll (`pipeline_monitor.js:25`); coloured terminal, copy and clear buttons, 2 500 DOM-line cap; progress bar, elapsed timer, mode badge (live, demo, paused, idle).
- Pause, Resume, Stop. A "checkpoint strip" with run id, docked / total, rate, pruned, compute saved and ETA.
- "Inspect Leads Mid-Run" compiles intermediate results into the Results tab while the run continues.

### 2.5 Results & 3D Viewer (`index.html:857-1297`, `static/js/app.js`, `viewer3d.js`, `charts.js`)

- KPI cards. Ranking table with columns Rank, Ligand / Sequence, Length ("N aa"), ΔGbind, ΔΔG vs control, estimated Ki, LE, Status, 3D button. Filter chips (All, Leads Only, Beats Control, ΔG ≤ -9.0), affinity slider, text search. First 250 rows only (`app.js:1655`).
- Compound "dossier": four KPI tiles, a four-bar "Free Energy Decomposition (AutoDock-GPU)" (intermolecular, vdW + H-bond + solvation, electrostatic, torsional), pocket and interactions text, download PDBQT, copy sequence, recentre.
- 3Dmol.js viewer branded "ChimeraX Molecular Visualization Studio": six presets (Studio, Pocket Focus, Dual T[S]2 overlay, Cavity Surface, CPK Packing, Publication white); a five-tab drawer (Style, Surfaces, Contacts, Measure, Viewport); hover inspector, two-click distance tool, H-bond overlay, surface types (MS, SES, SAS, VDW) with "electrostatic" and "lipophilic" colouring, grid-box overlay, pocket residue labels, spin, fullscreen, PNG snapshot, keyboard shortcuts (R, H, F, space).
- Two charts: a six-bin ΔG histogram and a peptide-length vs ΔG scatter.
- Export Center modal: CSV, TSV, JSON, ZIP ("Docked Complexes": receptor, control, up to 30 docked PDBQTs, DLGs, summary CSV, PyMOL script, README). Files are written to `workspace/exports/` and the absolute server path is displayed with a copy button.

### 2.6 DLG Analysis (dlg2csv) (`index.html:1376-1573`, `static/js/dlg2csv.js`, `server/dlg2csv_engine.py`)

Re-implements the owner's `dlg2csv_rust`: per-DLG run energies, mean μ, σ, "MAGICK = μ + σ²", min, range, an energy-dispersion sparkline, a volcano plot (σ vs MAGICK), a line chart of the top five, a run-energy modal and CSV export in the `MOL,MAGICK,STD,MEAN,N1,N2,...` layout. Sources: campaign directory, uploaded DLG or ZIP, custom server path.

### 2.7 Thesis Insights and Equations Guide

A static essay about the thesis (22 Bothrops toxins, 82 000 fragments filtered to 16 212 unique 3-to-9-mers, 135 top hits, four peptides synthesised, KKFW up to 45 % inhibition of LbTR, BthTX-I IC50 1.9 µM) and a modal that defines ΔG, ΔΔG, Ki, LE, the pruning criterion, compute savings and MAGICK (`index.html:1302-1334`, `1974-2154`).

### 2.8 HPC & Scripts (`index.html:1339-1371`)

One button, two read-only code boxes (bash, SLURM) with Copy buttons. See F-EXP-2.

### 2.9 API surface (`server/app.py`)

| Group | Endpoints |
|---|---|
| System | `GET /api/system/check` |
| Library | `POST /api/library/upload, parse_text, load_sample, set_class, scan_custom_folder, ingest_pdbqt_folder`; `GET /api/library/staged, pdbqt_folders, samples*` |
| Receptor | `POST /api/receptor/upload, reset, select_file`; `GET /api/receptor/browse_files, preloaded*` |
| Pipeline | `POST /api/pipeline/start, stop, pause, resume`; `GET /api/pipeline/status, logs*, logs/stream, optimization_stats*` |
| Checkpoints | `GET /api/checkpoints, /{id}, /{id}/export`; `POST /{id}/compile_results`; `DELETE /{id}` |
| Results | `GET /api/results`; `POST /api/results/export`; `GET /api/results/download/{f}, exports` |
| Structures | `GET /api/structure/receptor, control, hit/{name}` |
| DLG | `GET /api/dlg2csv/sources, export`; `POST /api/dlg2csv/process, upload` |
| Scripts, k-mers | `POST /api/generate_scripts`, `POST /api/generate_kmers*` |

\* Not referenced by any front-end JavaScript [V: grep]: `/api/library/samples`, `/api/receptor/preloaded`, `/api/pipeline/optimization_stats`, `/api/generate_kmers`, `/api/pipeline/logs`.

---

## 3. What users clearly valued (keep these)

There is no telemetry or usage log in VS_UI. "Valued" below is evidenced by (a) the owner's own statement of the thesis workflow, (b) how much of the UI and code is built around it, and (c) what the README leads with. Treat it as a list of things the new UI must not lose.

| What | Evidence in VS_UI | What to keep in Ligandry |
|---|---|---|
| **Peptide libraries from toxin sequences** | k-mer generator "3-to-9 mers" (`server/kmer_generator.py`), sample `b36mers.fasta`, full tetrapeptide library `tetrapeptideos.fasta` (160 000 = 20^4 sequences [V]), S4PRED + MODPEP route, thesis text "82 000 fragments filtered to 16 212" | A library builder: paste or upload proteins, choose k-mer range, deduplicate (first-header-wins is hidden today), preview counts at every step, keep provenance (source protein, start, end). |
| **Explicit grid box 80x70x70** | Fixed defaults everywhere; viewer draws the box; summary text "Box: 80x70x70 pts (30.0x26.3x26.3 Å)" (`app.js:294`) | Show the box in both points and Å (it is 30.0 x 26.25 x 26.25 Å, [V] from the DLG header "Grid size"), editable and draggable in 3D, with centre (58.99, 58.47, 49.19) for LbTR kept as a named preset. |
| **Control ligand ts2 docked beside every library** | `control_file` is copied into every run (`pipeline_runner.py:834-836, 1036-1038, 1420-1421, 1492-1494`); ΔΔG and "beats control" everywhere; "Dual T[S]2" viewer preset | Make the control (or several) a user-chosen part of the project, docked under identical preparation, flexibility and grid, shown as a reference line in tables and charts. |
| **Hits beating control** | Dashboard KPI "Hits Beating Control", chip "Beats Control", export scope "Leads Only", ZIP of leads | Keep as the headline view, but with a stated margin and uncertainty (F-NUM-7). |
| **ΔG, ΔΔG, Ki, LE** | Table columns, dossier, CSV, Equations Guide | Keep, with correct denominators and visible uncertainty (F-NUM-4, F-NUM-5). The thesis also compares predicted Ki with an experimental Km of 18.8 µM for T[S]2 (`app.py:700`, `checkpoint_manager.py:611`). |
| **DLG ensemble statistics** | Whole tab; MAGICK `μ + σ²` replicating `dlg2csv_rust`; per-run energy pills | Keep as a named, documented metric next to the primary ΔG; fix the σ definition mismatch (F-VWR-5). |
| **Checkpoint, resume, incremental docking** | Banner, modal, `scan_completed_ligands`, `is_dlg_valid` (`checkpoint_manager.py:24-45, 258-292`) | Keep: a ligand is "done" when a valid result file exists; resume should re-derive state from files, not from a synthesised record (F-RUN-4). |
| **Live log and stage view** | SSE terminal, stepper | Keep the idea, but report real counts per stage, failures included (F-FBK-8). |
| **Pruning for huge libraries** | Smart pruning, `pruned_dlgs/` audit folder, `prescreened.json` audit | Keep as an explicit, auditable strategy with the pruned list visible in the UI (F-NUM-9). |
| **Export bundle with PyMOL loader** | `create_complexes_zip` (`app.py:1053-1159`) | Keep the idea; make it use the actual receptor, grid, command lines and engine versions (F-EXP-1). |
| **bash and SLURM export** | HPC tab | Keep, generated from the run that was actually executed (F-EXP-2). |
| **Publication-grade images** | White background preset, PNG snapshot, pocket residue labels | Keep. |
| **Runs offline, no CDN** | Bundled libraries | Keep: Ligandry's UI must work with no internet after install. |
| **Drag-and-drop of many formats** | Dropzone, ZIP ingestion with zip-slip guard (`library_parser.py:226-231`) | Keep, with a per-file result report. |

Context that explains the defaults: the sample receptor `sample_data/tr.pdb` is a protein-only homodimer (chains A and B, 7 469 atoms each, 14 938 total, zero HETATM, so no FAD, NADPH or waters) [V]; the repo also ships three hand-prepared receptor files in `workspace/receptors/` (one with 160 HETATM: NDP 96, UMP 40, WRA 24; one with the cofactor converted to ATOM records) [V], which shows the owner prepares receptor variants by hand because the UI could not represent them.

---

## 4. Findings

Severity: **S1** a displayed number, label or status is untrue or invented; **S2** silent behaviour that can change or lose scientific results; **S3** friction, inconsistency or missing capability; **S4** portability, installer or security.

### 4.0 Index

| ID | Sev | One line | Tag |
|---|---|---|---|
| F-FLX-1 | S1 | Small molecules are converted with `obabel -xr`: rigid, no torsion tree | V |
| F-FLX-2 | S2 | Every small molecule is re-built by `--gen3d --fast`, discarding input 3D | V |
| F-FLX-3 | S1 | Shipped thesis peptide DLGs are rigid; the control is flexible (14 torsions) | V |
| F-FLX-4 | S1 | UI never says rigid or flexible and claims "rotatable bonds" are assigned | V |
| F-FLX-5 | S2 | No torsion count, no engine-limit check, receptor rigidity unstated | R |
| F-NUM-1 | S1 | Thesis numbers are literals that override the DLG files | V |
| F-NUM-2 | S1 | "Free Energy Decomposition" is synthesised | V |
| F-NUM-3 | S1 | Missing energy silently becomes -8.0 | V |
| F-NUM-4 | S1 | Hard-coded Ki strings are 10x off the app's own formula; no uncertainty shown | V |
| F-NUM-5 | S1 | Ligand efficiency and "N aa" are wrong for non-peptides | V |
| F-NUM-6 | S1 | "Validated In Vitro Lead" shown for any in-house hit; pocket and interaction text are templates | R |
| F-NUM-7 | S2 | Hard-coded thresholds and a control that is only meaningful for LbTR | R |
| F-NUM-8 | S2 | "Compute saved": three formulas, machine constants, dead UI fields | R |
| F-NUM-9 | S2 | Pruning does not behave as the UI describes | R |
| F-FBK-1 | S2 | Receptor and map fallbacks dock against the LbTR maps | R |
| F-FBK-2 | S2 | Library fallbacks and a fake "Ready to Screen" state | R, V |
| F-FBK-3 | S1 | Unknown ligand pose request returns the control's coordinates | V |
| F-FBK-4 | S1 | Viewer shows a different molecule than the selected row on first open | V |
| F-FBK-5 | S2 | Silent drops: dedup, prescreen, batch slicing, `*tr.pdbqt` | R, V |
| F-FBK-6 | S2 | k-mer controls are dead; the example FASTA is rejected; sample counts are wrong | V |
| F-FBK-7 | S2 | Ligand atom types are fixed to eight; halogens have no maps | R, I |
| F-FBK-8 | S2 | Engine failures are ignored; success banners are unconditional | R |
| F-FBK-9 | S1 | "PDBQT Validation & Manifest" opens no file; rigid or broken PDBQTs pass as validated | R, V |
| F-RUN-1 | S1 | "Docking converged" is printed whatever the stop reason | V |
| F-RUN-2 | S3 | Pause is advertised as clean but kills the running slice | R |
| F-RUN-3 | S2 | The "Thesis Demo" is a scripted simulation in the real monitor | R |
| F-RUN-4 | S2 | No seed, version or command provenance; synthesised checkpoints | V, R |
| F-RUN-5 | S3 | Global singleton state: one campaign, one "latest" result for everyone | R |
| F-RUN-6 | S3 | Monitor strip reads field names the back end never writes | R |
| F-RUN-7 | S3 | Ingestion, receptor conversion and the S4PRED stage block the server's event loop (no status, pause or stop meanwhile) | R |
| F-RUN-8 | S2 | GPU choice falls back silently; the hardware line names an RTX A4000 on any machine | R |
| F-RCP-1 | S2 | Grid is entered in points; README says Å; spacing is fixed | V |
| F-RCP-2 | S2 | No way to define a site; suggested centre is the whole-protein centroid | R |
| F-RCP-3 | S2 | Receptor preparation is opaque and its contents invisible | R, V |
| F-RCP-4 | S2 | Viewer is chain-A biased and highlights both chains' residues | R |
| F-RCP-5 | S3 | Control is hard-wired to ts2 and the viewer's control is the input file | R |
| F-VWR-1 | S3 | One pose per ligand; no clusters, run energies or RMSD in the viewer | R |
| F-VWR-2 | S1 | "H-bonds", "electrostatic potential" and "pocket" are heuristics presented as analysis | R |
| F-VWR-3 | S3 | Table limits, no sorting, one run at a time | R |
| F-VWR-4 | S3 | Charts are peptide-only, fixed bins, unlinked | R |
| F-VWR-5 | S3 | DLG tab: σ definition mismatch, second ranking, auto-loads sample data | R |
| F-VWR-6 | S3 | Branding claims that are untrue ("ChimeraX", "PyRx-benchmarked") | R |
| F-VWR-7 | S3 | Viewer craft bugs: advertised "R" key does nothing, global hotkeys, label wipe | R, V |
| F-EXP-1 | S2 | Export Center hard-codes LbTR and silently truncates | R |
| F-EXP-2 | S1 | "Generate Scripts with Current Settings" ignores the current settings | V |
| F-EXP-3 | S3 | Mislabelled and server-side-only outputs | R |
| F-UX-1 | S3 | Craft and accessibility metrics | V |
| F-UX-2 | S3 | Information architecture and cognitive load | R |
| F-UX-3 | S3 | Feedback model: 33 alerts, swallowed errors | R |
| F-UX-4 | S3 | First-run state is a thesis demo, not an empty project | V |
| F-ENV-1 | S4 | Machine and site constants everywhere | R |
| F-ENV-2 | S4 | Installer is not modular, hides errors, and ignores GPU architecture | R, I |
| F-ENV-3 | S4 | Open server: 0.0.0.0, CORS `*`, arbitrary file read | V |
| F-ENV-4 | S4 | Tool detection is misleading | R |
| F-ENV-5 | S3 | Smaller defects and mislabelled sample data | R, V |

### 4.1 Flexibility: the "rigid ligand" problem (owner directive 2)

**F-FLX-1 [S1, V] Small molecules were written as rigid PDBQT.**
`server/pipeline_runner.py:1023`:
`cmd = ["obabel", in_path, "-opdbqt", "-O", out_path, "--partialcharge", "gasteiger", "-xr"]`.
Open Babel 3.1.0's own help for the PDBQT writer says: "`r` Output as a rigid molecule (i.e. no branches or torsion tree)" and "the torsion tree is [written] by default". I ran both forms on the five sample "drugs" (`sample_data/trypanocidal_drugs.smi`) after `--gen3d --fast`: the default output carries 4, 2, 5, 3 and 5 torsions (`BRANCH` lines plus a `TORSDOF` line); the `-xr` output has 0 `BRANCH` lines and no `TORSDOF` line at all. The owner's earlier finding (a 5-torsion molecule became 0 torsions) is reproduced.
The same flag is in `scratch/dock_thesis_leads.py:38` (the script that produced the shipped peptide DLGs, see F-FLX-3) and in the receptor conversion `pipeline_runner.py:473` (where rigid is correct).

**F-FLX-2 [S2, V] Each small molecule is re-built from topology, then docked rigid.**
Stage 2 runs `obabel <file> --gen3d --fast` on every staged compound (`pipeline_runner.py:915-925`), including SDF, MOL2 and PDB inputs that already contain 3D coordinates, while the preview table tells the user "✓ 3D Conf" for them (`app.js:1425`). Test: an SDF whose C-C-C-C and C-C-C-C(ar) torsions were set to 120.0° and 75.0° came out of `--gen3d --fast` at 61.1° and 63.1°, same atom count [V]. Combined with F-FLX-1, the "pose" is the rigid-body placement of one fast-built conformer, with no ensemble, no stereo or tautomer enumeration, and no option to keep the user's own conformer.

**F-FLX-3 [S1, V] The shipped thesis peptide results are rigid, while the control is flexible.**
All nine thesis-peptide DLGs in `sample_data/results/` (CRPSMIQRW, KKFW, FLTCTKKFW, TCTKKFW, SRFIYYPNH, PPLPPKKAH, SRAARRIKF, STTSNPKRV, KLK) report `Number of rotatable bonds: 0` and `Torsional Free Energy = +0.00`; the XML sibling of CRPSMIQRW carries `<ndihe>0</ndihe>` in every run. `ts2.dlg` reports 14 rotatable bonds (`TORSDOF 12`, torsional term +4.18 for the best run), and `b36mers_1..10.dlg` report 22 to 33 [V]. So the rigid peptide ΔG values are compared against a flexible 14-torsion control. The original thesis script used MGLTools `prepare_ligand4.py ... -A bonds_hydrogens -U nphs_lps` (`complete.bash:115`), which writes a torsion tree [R]; the rigid files therefore come from a different protocol than the thesis [I], which likely explains why the DLGs and the hard-coded thesis table disagree (F-NUM-1).

**F-FLX-4 [S1, V] The UI never tells the user whether ligands are rigid and says the opposite in places.**
A search of `index.html`, `static/js`, `server/*.py` and `README.md` for `rigid|flexib|flexres|rotatable|torsion` finds no control, badge, column or log line that states flexibility. What it does say is wrong for the small-molecule route: stage 5 description "Assigning partial charges and rotatable bonds for docking" (`pipeline_runner.py:145`), and the log line "Assigning Gasteiger charges & rotatable bonds" (`:1428`). The only torsion text in the UI is a tooltip with the wrong coefficient ("ΔG_tor = N_tor * 0.27 kcal/mol", `index.html:1257`; the code uses 0.298, `app.py:474`; AutoDock 4's coefficient is 0.2983). The CSV has an `Active_Torsions_TorSDOF` column, but its value is synthesised whenever the energy breakdown is missing or has zero intermolecular energy (F-NUM-2).

**F-FLX-5 [S2, R] No audit of torsions, engine limits or receptor flexibility.**
- There is no per-ligand report of rotatable bonds, no comparison with the engine's ceiling, and no list of ligands that exceed it. The ceiling is a compile-time constant, `MAX_NUM_OF_ROTBONDS` in `common/defines.h`: 57 in the v1.6 source built for this host (`~/.ligandry/components/autodock-gpu/src/common/defines.h:86`, next to `MAX_NUM_OF_ATOMS 256` and `MAX_NUM_OF_ATYPES 32`) [V, source read-only]; the "32" in the brief is the older v1.5 line [I; `flexibility.md` 4.8 and `engine-params.md` item 7 measured 57 accepted and 58 refused on this build]. The shipped `b36mers_5.dlg` and `b36mers_6.dlg` carry 33 rotatable bonds and were written by a build stamped `v1.5.3-30-g081141aa...-dirty` (DLG line 1) [V], so the owner's own data had already crossed the documented 32 under a locally modified build [I]. When a ligand is over the limit, AutoDock-GPU prints "Error: Ligand includes too many rotatable bonds (more than N)" for that ligand, skips it and still exits 0 (`host/src/processligand.cpp:1255-1262` [V, source]; exit code measured in `flexibility.md` 4.8). VS_UI discards the slice's return value and never reads that line (F-FBK-8), so such ligands simply vanish from the results. The UI could not say which build was running, what its ceiling was, or which ligands it refused.
- The peptide route leaves the torsion tree on (`-xh` is "Preserve hydrogens", [V] from `obabel -L pdbqt`), so longer peptides can silently approach the limit [I].
- The viewer strips `ROOT`, `BRANCH`, `TORSDOF` lines before display (`viewer3d.js:164-185`), so even the docked pose cannot show which bonds were free.
- The receptor is rigid in every route. AutoDock-GPU supports flexible residues (`--flexres`, present in the binary's help [V]); VS_UI never exposes it and never states that the receptor is rigid.

### 4.2 Numbers and labels that are not measurements

**F-NUM-1 [S1, V] The thesis table is hard-coded and overrides the DLG files next to it.**
`server/app.py:543-679` is a literal list of nine hits with ΔG, ΔΔG, Ki, cluster size, pocket and "key_interactions" text; `:684-688` merges it first, so parsed DLG values for the same names are discarded; `:695` and `:705` set `"total_screened": 16212` and `"hits_beating_control": 135`; `:703-704` set best -13.12 and mean -7.84. Parsing the shipped DLGs with the app's own parser gives:

| Peptide | Hard-coded ΔG | ΔG parsed from the shipped DLG |
|---|---|---|
| CRPSMIQRW | -13.12 | -9.57 |
| KKFW | -13.00 | -10.66 |
| FLTCTKKFW | -12.80 | -10.07 |
| TCTKKFW | -12.40 | -10.08 |
| SRFIYYPNH | -11.73 | -10.03 |
| PPLPPKKAH | -11.71 | -10.95 |
| SRAARRIKF | -11.29 | -10.26 |
| STTSNPKRV | -11.22 | -10.95 |
| KLK | -10.00 | -7.84 |

Served by the copy: `/api/results` reports 16,212 screened and 135 hits beating control, but returns 19 rows of which 9 beat the control; the filter chips (computed client-side) say 9 [V, browser]. The viewer draws the pose from the DLG (ΔG -9.57) while the title says -13.12. Nothing labels the thesis table as literature values.

**F-NUM-2 [S1, V] The energy decomposition is synthesised.**
`app.py:470-486`: if the breakdown is missing or `intermolecular == 0.0`, the server invents `torsdof = max(3, int(length*2.8))`, `torsional = torsdof*0.298`, an electrostatic share of 0.32 (peptides with R, K, H, D, E) or 0.18, and splits the rest. The client adds a second layer of defaults (-12.0, -9.0, -3.0, +2.5, `app.js:1804-1807`). Two consequences, both reproduced:
- CRPSMIQRW shows ΔGinter -20.57, vdW -13.99, electrostatic -6.58, torsional +7.45 (TORSDOF 25) in the panel titled "Free Energy Decomposition (AutoDock-GPU)" (`index.html:1232`), while its DLG says 0 rotatable bonds and +0.00.
- A genuine zero from a rigid docking is indistinguishable from "missing" because of the `== 0.0` test, and is overwritten by invented numbers (tested with a synthetic record shaped like a parsed rigid small-molecule result: all four terms 0.0 became -10.38, -8.51, -1.87 and +3.28 with TORSDOF 11).

**F-NUM-3 [S1, V] No energy becomes -8.0.** `app.py:458-460`: `if energy is None ...: energy = -8.0`, after which ΔΔG and "beats control" are computed from it.

**F-NUM-4 [S1, V] Ki is inconsistent and shown with false precision.**
The nine hard-coded Ki strings are about 10x higher than the app's own `calc_ki()` (`dlg_parser.py:17-42`, `Ki = exp(ΔG*1000/(R*T))`, T = 298.15 K, which matches AutoDock's definition) for eight of them: -13.12 gives 241.5 pM by formula but "2.44 nM" is shown (dashboard `index.html:132`, table, export); -13.00 gives 295.7 pM vs "2.99 nM"; -11.73 gives 2.52 nM vs "25.20 nM". Only KLK (-10.00, 46.2 nM) is consistent. Further: the docstring knows about the "+/- 2 kcal/mol (~30x Ki)" error band and the UI never shows it; values are shown to two decimals ("2.44 nM"); ΔG ≥ 0 is reported as "> 1 mM" although exp(0) is 1 M.
Reference for designers: Ki changes 10-fold per 1.364 kcal/mol at 298.15 K; the ±2 kcal/mol band is a factor of 29; the 1 kcal/mol seed-to-seed spread seen on a 14-torsion control at 20 runs is a factor of 5.4.

**F-NUM-5 [S1, V] Ligand efficiency and "N aa" are wrong for non-peptides.**
`app.py:438-455`: if the "sequence" is not made only of amino-acid letters, heavy atoms are taken from the docked PDBQT; but `enrich_results` strips `docked_pdbqt` before enrichment (`app.py:515`), so the code falls to `max(4, int(length*7.5))` where `length` is the length of the compound's name (`checkpoint_manager.py:566-569`). Reproduced with the app's functions: Benznidazole "12 aa", 90 "heavy atoms", LE 0.078 (true heavy atoms in the file's SMILES: 20); Nifurtimox 75 vs 14; TR_Inhibitor_Lead1 135 vs 33. A compound named only with amino-acid letters would be treated as a peptide. The table prints "N aa" for every row (`app.js:1688`).

**F-NUM-6 [S1, R] Status, pocket and interaction text are templates.**
`checkpoint_manager.py:573-575, 582`: every in-house record gets `active_site_pocket = "Catalytic Disulfide Cavity"`, `key_interactions = "Docked in active site (<ΔG> kcal/mol)"` and, if it beats the control, `experimental_status = "Validated In-House Lead Candidate"`. The dossier turns any status containing "Validated" into a badge "Validated In Vitro Lead" (`app.js:1774-1775`) and the table into "In-House Lead" (`:1668-1669`). For records without text, the client prints "Anchored in Trypanothione Reductase active site cavity; engages catalytic dyad and hydrophobic clamp." (`app.js:1835-1836`). There is no interaction analysis anywhere in the back end.

**F-NUM-7 [S2, R] Magic thresholds and a control that is only meaningful for LbTR.**
"Leads" means beats-control and ΔG ≤ -10.0 (`app.js:1612`); the "high" chip is ≤ -9.0 (`:1614`); affinity colour classes at -11, -9, -8.39 (`:1660-1662`); histogram bins at -12, -10, -8.39, -6.5, -5 (`charts.js:31-49`). "Beats control" is ΔΔG < 0 at 0.01 kcal/mol resolution. The baseline falls back to -8.39 whenever the control was not docked or was pruned (`checkpoint_manager.py:521, 570, 578`; `dlg_parser.py:202`). The control `ts2` is docked in every run for every receptor (`pipeline_runner.py:686`) even though it is a substrate of LbTR only. Stochastic spread is ignored (a 14-torsion control moves about 1 kcal/mol between seeds at 20 runs).

**F-NUM-8 [S2, R] "Compute saved" is a model, with dead UI fields.**
Three formulas: `app.py:380` (`pruned * 45 * 0.025 / 3600`), `checkpoint_manager.py:341, 599` (0.35 s per run, defaults nrun 50 and exploratory 5 if the config is missing), `pipeline_runner.py:1964` (`pruned * (nrun - exploratory)`). The constant "0.35 s/run on RTX A4000" appears in the Equations Guide (`index.html:2122`). The Equations Guide also describes `k = 5` exploratory and `N = 50` refinement runs (`:2098, 2105`) while the setup defaults are 8 and 20 (`:530, 449`). The strip and checkpoint cards read `cp.hours_saved` (`pipeline_monitor.js:347`, `app.js:2508`), but the back end writes `compute_hours_saved` and `gpu_hours_saved` (`checkpoint_manager.py:350, 604`), so the gauge cannot move (see F-RUN-6).

**F-NUM-9 [S2, R] Pruning does not behave as the UI describes.**
- The setup card says the gate is 0.0 kcal/mol (`index.html:518-523`). After 200 exploratory samples the gate silently tightens to the 70th percentile of exploratory ΔG, floored at -4.0 kcal/mol (`pipeline_runner.py:86-104, 1877-1882`); it is announced only in the terminal log.
- Exploratory ΔG comes from 8 runs (default), whose spread the run log itself calls higher ("exploratory runs have higher score variance than full 50-run convergence", `:1615`), while the card claims "without false-negative lead loss" (`index.html:492`).
- Refinement re-docks from scratch (`:1981`), so the exploratory runs are discarded for survivors.
- Pruned ligands are excluded from `all_results` and from `total_screened` (`checkpoint_manager.py:558-559, 602`). `pruned_compounds` and the audit folder `ligands/pruned_dlgs/` have no UI consumer (`grep` finds none) [V].

### 4.3 Silent fallbacks and dropped inputs

**F-FBK-1 [S2, R] Receptor and grid-map fallbacks dock against the wrong protein.** All in `pipeline_runner.py`:
- `:401-425`: the pre-computed LbTR maps in `sample_data/receptor_maps/` are used whenever the grid numbers equal the defaults and `"tr" in os.path.basename(receptor_file).lower()`. Any file whose name contains "tr" ("trypsin.pdb", "str.pdb", "4tr1.pdb") with default numbers matches.
- `:480-484`: if PDB to PDBQT conversion fails, the LbTR `tr.pdbqt` is copied over and the run continues (warning in the log only).
- `:499-507`: if AutoGrid4 is not found, the LbTR maps are copied and the stage is marked done. `:562-570`: same when AutoGrid4 produces no output.
- `:430`: the grid cache key is file stem plus grid numbers, with no content hash, so a different protein with the same file name and box reuses stale maps.
In every case the stepper turns green ("Done").

**F-FBK-2 [S2, R and V] The library fallbacks, and a fake ready state.**
On a fresh workspace `/api/library/staged` returns `{"staged": false}` [V], yet the page shows "Ready to Screen", library "tetrapeptideos_fasta.fasta", "160,000 Peptides (FASTA)" and a hardware line "64 CPUs • 1x NVIDIA GeForce RTX 5070 Laptop GPU" on a 24-CPU host [V, browser]. Clicking Start sends a hard-coded path `/home/nexus/aleff/VS_UI/workspace/staged_ligands/tetrapeptideos_fasta.fasta` and `staged_count: 160000` (`app.js:1541-1544`); the server then takes the newest file in the staging folder or, failing that, `sample_data/b36mers.fasta` (`pipeline_runner.py:653-664`), and logs "(160000 total entries staged)" (`:782`).

**F-FBK-3 [S1, V] An unknown ligand returns the control's coordinates.**
`app.py:1010-1014`, "Fallback to control coordinates aligned in catalytic pocket": `GET /api/structure/hit/DOES_NOT_EXIST` returned a byte-identical copy of `ts2.pdbqt` [V]. The search order is newest run first, then `sample_data`, regardless of which run the table came from (`:965-1001`), so a ligand name present in two runs can display the wrong run's pose.

**F-FBK-4 [S1, V] First open of the Results tab shows a different molecule than the selected row.**
After a 2.5 s wait the card title read "CRPSMIQRW (Rank #1)" while the viewer HUD read "T[S]2 Substrate • Control Substrate • -8.50 kcal/mol". The table selects row 1 before the 3D viewer exists, and the viewer then loads the control by default (`viewer3d.js:146-147`) with a literal -8.5 (every other place uses -8.39).

**F-FBK-5 [S2, R, partly V] Inputs are dropped without a user-visible account.**
- Dedup by sequence keeps the first header and discards the others (`pipeline_runner.py:1083-1088`); the log line says "SeqKit rmdup (-P directional)" (`:1090`) although the live route deduplicates with a Python set and never calls SeqKit [R, grep].
- Prescreen rejects peptides longer than 15, with |charge| above 6, or over 80 % one residue (`:54-83, 1092-1131`); the only trace is one log line and `prescreened.json` on disk.
- "Pilot Batch (Top 50 Peptides)" (`index.html:611`) is the first 50 in file or alphabetical order (`pipeline_runner.py:1134, 1564`), not a ranking. It is also the default. The launch button reads "Executes on active library: <name>" and the summary box shows the library's full count (`app.js:1482-1486`), while `param-batch-size` is preselected at 50 (`index.html:611`), so a default click on a 160 000-peptide library docks 50 of them; only the terminal line "Screening Scope : 50 candidate sequences" (`pipeline_runner.py:783`) says so, and the final banner still reports the run as complete.
- Any `.pdbqt` whose name ends in `tr.pdbqt` is excluded as "the receptor" (`app.py:1550, 1601, 1641`); `is_ligand_pdbqt` also excludes names containing "receptor" or ending `_rec`, `_docking` (`pipeline_runner.py:688-696`).
- The small-molecule route screens every `.sdf .mol2 .mol .smi .pdb` file left in the shared staging folder (`pipeline_runner.py:864-867`), so earlier uploads accumulate [I].
- Completion is judged by `scan_completed_ligands`: any `.dlg` of at least 1 000 bytes counts as done (`checkpoint_manager.py:277-282`); the stricter `is_dlg_valid` exists (`:24-45`) but is not used there, so a truncated result can pass as finished [I].

**F-FBK-6 [S2, V] The thesis k-mer workflow is not reachable from the UI.**
`kmer-min-len` and `kmer-max-len` (`index.html:302, 306`) are never read by any JavaScript; `/api/generate_kmers` is never called [V, grep]. The "Bothrops FASTA" example button loads one 99-residue sequence (`app.js:1027-1029`); the prescreen function returns `too_long>15` for it [V], so it would be rejected before 3D modelling [I: whole flow not executed]. The sample card "PhD thesis overlapping 3-9 mers (657 peptides)" (`index.html:340`; `app.py:1409`) points to a file with 10 sequences [V].

**F-FBK-7 [S2, R and I] Ligand atom types are fixed.**
The GPF writer hard-codes `ligand_types = A C HD N NA OA SA S` (`pipeline_runner.py:524`; same default in `script_generator.py`). F, Cl, Br, I, P, B and metals have no maps. Ligands containing halogens, which are common in drug-like sets, would not be scorable, and VS_UI ignores the engine's return code (F-FBK-8) [I].

**F-FBK-8 [S2, R] Failures are ignored and success is announced unconditionally.**
- `run_adgpu_slice` returns a bool that is discarded at `pipeline_runner.py:1903, 1981, 1990`. A missing exploratory DLG is treated as "viable" (`:1915-1917`), sent to refinement, produces nothing again, and the ligand never appears. No failed-ligand list exists in the UI.
- Small-molecule stages ignore per-molecule results (`:915-1040`) and print "3D conformer coordinates generated for N compounds" (`:933`), "Energy minimization converged with MMFF94" (`:1004`), "PDBQT conversion complete: N docking-ready molecules" (`:1040`) using the input count. (The peptide route does count successes.)
- The final banner is "LIVE Virtual Screening Completed Successfully" (`:2081`) whatever happened.

**F-FBK-9 [S1, R and V] "PDBQT Validation & Manifest" validates nothing.**
The pre-prepared route's first stage is named "PDBQT Validation & Manifest" and described to the user as "Validating atom types, partial charges, and generating vslist.txt" (`pipeline_runner.py:150`; the stepper shows the name, the tooltip the description, `pipeline_monitor.js:232-236`). What runs (`pipeline_runner.py:800-839`) is a directory listing filtered by file name (`is_ligand_pdbqt`, `:688-696`), an alphabetical cut to the batch size, a symlink or copy of each file into the run folder, and the line "✓ [Stage 1/3] PDBQT Validation & Manifest complete: N ligands ready for docking." No file is opened: no check of `ROOT`, `BRANCH` or `TORSDOF`, atom types against the maps, charges, atom count or torsion count against the engine's limits. The folder scanner offers the shipped `sample_data/results/` as a "Benchmark Set" source (`app.py:1502-1505`); every ligand PDBQT in it is rigid (0 `BRANCH`, no `TORSDOF`) [V], and the scratch folders `scratch/thesis_dock/` and `scratch/test_drug*.pdbqt` are the same [V]. A user who stages any of these is told the files were validated and then gets rigid-body results with no mark. For directive 2 this route matters most, because the files come from outside the tool and only an audit at intake can catch them.

### 4.4 Run, monitor and provenance

**F-RUN-1 [S1, V] "Docking converged" is printed whatever the stop reason.**
Both `pipeline_runner.py:217-223` and `pipeline_monitor.js:147-153` delete AutoDock-GPU's "stopping automatically after either reaching ..." and "the best molecules of the last ..." lines and rewrite "Finished evaluation after reaching" to "Docking converged (AutoStop tolerance reached ≤ 0.15 kcal/mol)". The engine source (`~/.ligandry/components/autodock-gpu/src/host/inc/autostop.hpp:218-236`) prints "Finished evaluation after reaching" in two cases: converged (followed by "avg +/- std kcal/mol combined. N samples, best inter + intra ...") and not converged ("N evaluations. Best inter + intra ..."). The rewrite is therefore wrong for runs that hit the evaluation or generation cap, including runs with AutoStop disabled (`pipeline_runner.py:1780-1781`), and it throws away the real convergence numbers and the per-generation convergence table the engine prints.

**F-RUN-2 [S3, R] Pause is advertised as clean but kills the running slice.** The button title says "Pause screening cleanly after current checkpoint batch" (`index.html:773`) and the log says the checkpoint will be saved "at the end of the current batch" (`pipeline_runner.py:318`), but the monitor loop terminates running AutoDock-GPU processes at once (`:1999-2008`), so the slice in flight is lost.

**F-RUN-3 [S2, R] The "Thesis Demo" is a script, shown in the real monitor.**
`run_demo_simulation` (`pipeline_runner.py:2099-2201`) sleeps 0.7 s between canned lines, including "Executing autodock_gpu on NVIDIA RTX A4000" (`:2166`), "AutoDock-GPU finished with return code 0" (`:2169`) and "validated 135 thesis lead candidates" (`:2201`). It uses the same stepper and terminal as a real run and is the green hero button on the dashboard (`index.html:110`); only a small badge says "Thesis Benchmark Demo Active". The demo ends by setting `latest_results = None` ("Reset to use canonical thesis dataset", `:2197`) and logs "Results & 3D Viewer updated with the validated 135 thesis lead candidates" (`:2201`); but `get_latest_results()` (`:189-213`) then reloads the newest `results.json` from `workspace/runs/`, so once any real run exists on disk the Results tab keeps showing that run and the demo's closing claim is false [R]. In the other direction, running the demo throws away the in-memory results of the last live run and forces a re-read from disk.

**F-RUN-4 [S2, V and R] No reproducibility record.**
- AutoDock-GPU's default seed is "time, process id" [V, `--help`]; VS_UI passes no `--seed` (`pipeline_runner.py:1772-1786`). The DLG and XML record the seeds (sample: `Random seed: 1789858569, 1109582`; XML `<seed>`, `<arguments>`, `<heuristics>`, `<autostop>`) [V] but the UI shows none of it and never parses the XML.
- The exported JSON hard-codes `"screening_engine": "AutoDock-GPU v1.5.3"` (`app.py:1208`); the log says v1.6 (`pipeline_runner.py:790`) and the DLGs say v1.6.
- The resume signature hashes only receptor path, grid and force field (`pipeline_runner.py:722`), so changes to nrun, pruning or library on resume are not flagged.
- `synthesize_or_load_checkpoint` invents provenance for run folders without a checkpoint (`molecule_class: "peptide"`, `staged_file: "tetrapeptideos_fasta.fasta"` if more than 10 000 ligands, `receptor_name: "Trypanothione Reductase (tr.pdb)"`, `checkpoint_manager.py:446-480`) and writes it to disk (`:483`).
- Search parameters are partly misleading: "Manual Fixed" passes `--nev/--ngen` without `--heuristics 0` (`pipeline_runner.py:1785-1786`); whether AutoDock-GPU then honours them is not verified here [I]. The sample DLG shows the heuristic value actually used (`Number of energy evaluations: 1132076`), not the 2.5 M in the form.

**F-RUN-5 [S3, R] Global singleton state.** One `pipeline_runner` for all clients. `GET /api/results` returns whatever run is "latest" (`app.py:536-538`); "View Leads" in the checkpoint modal overwrites that global (`app.py:278-279`). There is no run list, no side-by-side comparison, no queue, no per-user state.

**F-RUN-6 [S3, R] The strip reads fields the back end never writes.** The front end reads `cp.throughput_per_sec`, `cp.eta_formatted`, `cp.hours_saved` (`pipeline_monitor.js:338, 347, 351`; `app.js:2508, 2511-2512`). Back-end names are `rate_per_sec`, `eta_human` (inside `stages["7"]`, `pipeline_runner.py:1705, 1707`) and `compute_hours_saved`. By code the strip shows "Calculating...", "Estimating..." and 0 hrs for ever [R; live behaviour not run]. The same numbers do appear in the log text. A grep of all of `server/` confirms no producer of `throughput_per_sec` or `eta_formatted` exists [V, A16].

**F-RUN-7 [S3, R] The server blocks itself.**
FastAPI runs `async def` handlers on one event loop; a synchronous call inside one stalls every other request. `upload_library_files` (`app.py:1316-1347`) and `parse_library_text` (`:1350-1377`) call `ingest_ligand_library` directly (`:1342, 1370`), which spawns one `obabel -oreport` process per compound with a 4-second timeout (`library_parser.py:71`, called at `:128, 151, 188, 253`), so a 10 000-compound SDF means 10 000 serial subprocesses on the loop. Inside the live-run coroutine the SDF split (`pipeline_runner.py:873`), the receptor conversion (`:465, 474`) and the whole S4PRED stage (`subprocess.Popen` followed by a blocking `for line in iter(proc.stdout.readline, "")`, `:1203-1242`) also run on the loop. While any of these is running the SSE stream, the 3-second status poll (`pipeline_monitor.js:25`), Pause and Stop are not served: the timer freezes and the user cannot interrupt until the stage ends [R; not executed]. AutoDock-GPU slices, Open Babel minimisation, MODPEP and PDBQT writing are correctly moved to threads (`:555, 930, 1312, 1386, 1469, 1903`). The run also empties the whole log buffer at start (`:627`), so the previous run's log disappears from the SSE backlog that new browser tabs receive (`app.py:407-408`).

**F-RUN-8 [S2, R] GPU selection falls back silently and the hardware line is a constant.**
Device numbers come from `nvidia-smi` with an index-plus-one shift, dropping any GPU with under 2 048 MiB free (`pipeline_runner.py:1527-1542`, one log line) and, if `CUDA_VISIBLE_DEVICES` is set, renumbered 1..N without reading names (`:1521-1525`). If the GPU picked in the form is not in that list the run uses the first available one (`:1553-1555`) with no message; if `nvidia-smi` fails the list is `[1]` (`:1546-1547`) and the run proceeds. The log then prints "Hardware Cluster: Nx NVIDIA RTX A4000 (GPU #...)" for any hardware (`:1604`), and the form's "All 5x NVIDIA RTX A4000" option text is only replaced when the system check succeeds (`app.js:141-171`). Nothing checks that the binary can run on the chosen device (compute capability), which on this host is the difference between docking and an immediate kernel failure (owner facts; see `install-map.md` 1.6).

### 4.5 Receptor and grid

**F-RCP-1 [S2, V] Units and spacing.**
`README.md:141` says "Displays the 80 x 70 x 70 Å docking grid bounding box". The numbers are points: at 0.375 Å this is 30.0 x 26.25 x 26.25 Å. The DLG header says `Grid size (x, y, z): 30.000000, 26.250000, 26.250000A`, `Number of grid points: 81, 71, 71`, and the viewer draws 30 Å (`viewer3d.js:1152-1156`) [V]. The input fields are points, the spacing is not editable (`app.js:1550`), and nothing checks evenness, an upper bound or the ligand's extent (a fully extended 9-mer is roughly 30 Å [I], i.e. the longest edge).

**F-RCP-2 [S2, R] No way to define a site.**
The LbTR centre (58.99, 58.47, 49.19) is a literal about 20 times across six files (`index.html` x4, `app.js` x6 including `:283-285, 348-353, 839-841, 1494-1496`, `pipeline_runner.py:362, 390, 697`, `app.py` x5 including `:759, 779, 815`, `viewer3d.js`, `script_generator.py`). For a new receptor the "suggested centre" is the mean of all ATOM and HETATM coordinates (`app.py:755-757, 811-813`), i.e. the centre of the whole molecule, including waters and ligands, with the default 30 Å box left in place. No pocket detection, no pick-residues, no pick-ligand, no draggable box, no "box contains reference ligand" check.

**F-RCP-3 [S2, R and V] Receptor preparation is opaque.**
Preparation is MGLTools `prepare_receptor4.py -A checkhydrogens -U nphs_lps` from a hard-coded `/home/obsidian/...` path, else `obabel -xr` (`pipeline_runner.py:458-478`). The UI reports only a name and an atom count after selection (`app.js:580-590`). It never shows chains, residue count, hetero groups, waters, alternate locations, missing residues, protonation state, charge method, or cofactors kept or removed. The sample receptor has two chains and no HETATM [V]; Trypanothione Reductase uses FAD and NADPH [I], neither is present.

**F-RCP-4 [S2, R and I] Chain handling in the viewer.**
H-bond detection is restricted to chain A (`viewer3d.js:876`). Pocket highlight and pocket surface select by residue number without chain (`:506-510, 811-813`), so the same residue numbers in chain B are highlighted too. The "catalytic residues" are hard-coded as chain A (`:83-93`). In the TR homodimer the active site is formed at the interface and includes residues from the other subunit (His461′) [I: domain knowledge, verify].

**F-RCP-5 [S3, R] The control is wired in.** `GET /api/structure/control` always returns the input `sample_data/ts2.pdbqt` (`app.py:948-955`), not the docked control pose of the current run, so the "Dual T[S]2" overlay can disagree with the ΔG shown. The control path is also a literal in the config (`app.js:1547`). The setup field is read-only text.

### 4.6 Viewer, tables, charts

**F-VWR-1 [S3, R] One pose per ligand.** `dlg_parser.py:84-86, 125-135` extracts only the best run of the lowest-energy cluster. The viewer has no cluster list, no run list, no per-run energies, no pose-to-pose RMSD, no RMSD to the control, no population of the best cluster in the viewer (it is parsed, `cluster_size`, but never displayed). The DLG tab can list run energies but cannot open the corresponding pose.

**F-VWR-2 [S1, R] Heuristics presented as analysis.**
- "H-bonds": any N, O or S pair closer than the slider value (2.5-4.5 Å), minimum 1.38 Å, no hydrogen, angle or donor-acceptor typing, S-S pairs included; the badge counts every contact but only 16 are drawn (`viewer3d.js:871-934`).
- "Electrostatic Potential (ESP)" surface: the receptor PDB has no charges, so each atom gets an invented element-based value (O -0.50, N +0.25, H +0.15, S -0.15, else 0) when 3Dmol cannot supply one (`viewer3d.js:646-669`). It is not an electrostatic potential. "Lipophilic" is Kyte-Doolittle by residue.
- "Pocket": all residues with any atom within 10 Å of the grid centre (labels: the first five found, in file order, `:479, 518`), or 14 Å for the surface (`:807`). The legend says "Catalytic Pocket Residues (His461, Glu466/467, Thr463)" for every receptor (`index.html:1179`).

**F-VWR-3 [S3, R] Table and data limits.** Server cap of 500 rows (`app.py:504, 514`), client cap of 250 (`app.js:1655`); result columns are not sortable (only the DLG table is); only the latest run can be viewed; search covers sequence, name, source and status only. Columns are clipped at 1 440 px (the Status badge text is cut off) [V, screenshot].

**F-VWR-4 [S3, R] Charts.** Six fixed bins (`charts.js:31-49`), dataset label "Peptides Count", x-axis fixed to 2-10 residues (`:150-154`); no brushing or link to the table; no ΔG vs LE or heavy-atom plot; no convergence or run-energy view in the Results tab.

**F-VWR-5 [S3, R] DLG tab.** σ is the population standard deviation (÷N, `dlg2csv_engine.py:64-67`) while the tooltip and the Equations Guide print N-1 (`index.html:1554, 2140`). "MAGICK = μ + σ²" adds kcal/mol to kcal²/mol² (keep it as a named legacy metric, not a primary score). The tab's ranking (by MAGICK) differs from the main ranking (by lowest ΔG) with no explanation. The tab auto-processes `sample_data/results` on first open (`dlg2csv.js:28`) under the label "Campaign Directory", and the line chart shows at most 20 runs (`:458`).

**F-VWR-6 [S3, R] Branding claims that are untrue.** The viewer is titled "ChimeraX Molecular Visualization Studio" (`index.html:929`) and exports `chimerax_<name>.png` (`app.js:2097`); it is 3Dmol.js. The ranking card says "PyRx-benchmarked" (`:865`); the smart-screening card says "Thermodynamically Rigorous" (`:489`). The terminal header says `bash complete.sh --live-execution-stream` (`:839`), which is not what runs.

**F-VWR-7 [S3, R and V] Viewer craft bugs.**
- The floating toolbar's recentre button is titled "Recenter Camera on Pocket (R)" (`index.html:1134`), but the key handler covers only Escape, f/F, h/H and space (`viewer3d.js:1124-1145`) [V, grep]; R does nothing.
- The handler is attached to `window` once the viewer exists, so f (fullscreen), h (H-bonds) and space (spin) fire on every tab of the application unless an input, textarea or select has focus (`:1125-1127`).
- Turning "Pocket Residues" off calls `viewer.removeAllLabels()` (`:1188`), which also deletes the H-bond distance labels and the measurement labels while their dashed lines stay on screen.
- Leaving measurement mode re-registers the hover inspector (`:973`), stacking one more hover callback each time [I].
- The control is loaded into the viewer with a literal `lowest_binding_energy: -8.5` (`:147`) against -8.39 everywhere else (F-FBK-4), and the "Pocket Focus" preset silently switches H-bond display on (`:327`) while the Contacts tab's toggle button shows no state.

### 4.7 Export and scripts

**F-EXP-1 [S2, R] Export Center.**
- Export uses `/api/results`, so "All Ranked Hits" is capped at 500 (`app.py:1172-1173`).
- The ZIP always contains `sample_data/tr.pdb` as the receptor (`:1056`), at most 30 poses (`:1080`), a PyMOL script that loads only 10 (`:1105`) and selects LbTR residues `461+466+467+463+398` (`:1118`).
- JSON metadata hard-codes the receptor name and engine version (`:1207-1208`).
- Nothing exports the grid parameter file, the maps' provenance, the exact command line, the seed, tool versions, or AutoDock-GPU's XML.
- Only the best pose per ligand is exported; no SDF, no merged receptor-ligand complex.

**F-EXP-2 [S1, V] "Generate Scripts with Current Settings" ignores the current settings.**
The click handler posts `{ config: {} }` (`app.js:2605-2608`). With the copy running I clicked it: the output contained `WORKING=/home/nexus/aleff/VS_UI/workspace/run1`, `RECEPTOR=/home/nexus/aleff/VS_UI/sample_data/tr.pdb`, `NRUN=20`, `GRID_CENTER=58.99,58.47,49.19`, regardless of what was on the form [V]. The generator is peptide-only (title "PEPTIDE VIRTUAL SCREENING PIPELINE"; `mol_class` is read at `script_generator.py:15` and never used), uses MGLTools and always `--nev --ngen` (no AutoStop, no pruning, not the `obabel` route the UI ran), so even with the right settings it would not reproduce the UI run. The tab has no form for the SLURM fields (partition `gpu`, `gres gpu:1`, 64 GB, 24 h are server defaults, `script_generator.py` bottom), and only a Copy button: no download.

**F-EXP-3 [S3, R] Mislabelled outputs.** The checkpoint card's "State JSON" button links to an endpoint that returns a CSV of leads (`app.js:2481` vs `app.py:308-338`). Exports are written to the server's disk and the UI shows the server's absolute path (`index.html:1900`), which is meaningless to a remote browser.

### 4.8 Interface craft, accessibility, cognitive load

**F-UX-1 [S3, V] Measured craft problems.**
- `index.html` has 2 163 lines, 449 inline `style=` attributes, 0 `aria-*`, 0 `role=`, 0 `<label for>`, 0 `alt`; about 105 emoji-prefixed spans serve as icons. In headless Chromium on this Ubuntu host the icons render as missing-glyph boxes (screenshots) because no emoji font is installed [V]; a minimal Ubuntu server or container will do the same.
- Dark theme only (no `prefers-color-scheme`); two breakpoints (1 024 and 640 px); no reduced-motion handling.
- Secondary text colour `#64748b` has contrast 4.08:1 on the page background and 3.73:1 on cards (below WCAG AA 4.5:1) and is used at 0.65-0.75 rem (10 declarations at 0.65-0.68 rem in CSS) [V computed].
- In the HPC tab, long script lines push the page into horizontal scroll [V, screenshot].

**F-UX-2 [S3, R] Information architecture.** Seven tabs mix workflow (Setup, Monitor, Results) with reference and analysis content (Thesis Insights, Equations Guide, DLG Analysis, HPC). Setup is one long page of about 30 controls with no presets, no validation, no estimate of time or cost, and no pre-flight summary of what will run and what is missing. The launch action appears in three places with demo twins beside each. Jargon appears undefined: "MAGICK", "work-stealing slice", "viability gate", "promise ordering". The status pill says "Partial Setup" if any of seven tools is missing, including S4PRED and MODPEP for a small-molecule-only user (`system_detector.py:274-276`).

**F-UX-3 [S3, R] Feedback model.** 33 `alert()` and 2 `confirm()` calls carry errors and successes (`app.js`, `pipeline_monitor.js`, `dlg2csv.js`); twelve `console.warn` calls are the only report of some failures (`app.js` x6, `viewer3d.js` x4, `pipeline_monitor.js` x1, `dlg2csv.js` x1; not all sit in `catch` blocks); long operations (library ingestion, export) have no progress; no undo; no toasts that persist.

**F-UX-4 [S3, V] The first-run state is a thesis demo, not an empty project.** KPI cards, receptor, grid, library name and count, hardware text, ts2 control, results table and 3D viewer are all pre-filled with thesis data, so a new user cannot tell what is theirs and what is sample data. "No documentation is necessary" requires the opposite: an honest empty state with a guided first step and an explicit "Open example project".

### 4.9 Environment, installation, security

**F-ENV-1 [S4, R] Machine and site constants.** Home directories of three other people and a lab server are baked in: `/home/nexus/aleff/VS_UI/...` (`app.js:16, 819, 874, 1541, 1545, 1547`; `script_generator.py:18-21, 37-43`; `dlg_parser.py:231`; the symlink `tetrapeptideos_fasta.fasta`; the `.desktop` file), `/home/obsidian/...` (`pipeline_runner.py:458-459, 763, 768-769, 1186`; `system_detector.py:109, 126, 175-181, 201, 239`), `/home/calderon/...` (`system_detector.py:127, 176, 202`), `/home/nexus/aleff/lorena/...` (`pipeline_runner.py:495`; `system_detector.py:84-86, 108`). Hardware is assumed: "64 Cores Available" (`index.html:432`, `max=64`), "All 5x NVIDIA RTX A4000" (`:438`), `NVIDIA RTX A4000` in run logs (`pipeline_runner.py:786, 1189, 1604, 2166`), S4PRED run inside a conda env named `diffdock` (`:1186-1189`). Every GPU card says "AutoDock-GPU Ready" without testing the binary (`app.js:243`); "AutoGrid 4.2.x" and "Meeko v0.5+" are literals (`system_detector.py:117, 158`).

**F-ENV-2 [S4, R and I] Installer.**
- Everything or nothing: virtual env, SeqKit, AutoDock-GPU, S4PRED clone and a PyTorch CPU wheel are installed together, with no component list, no `--without`, no dry run, no log file, no uninstall, no doctor.
- Errors are discarded: every package-manager line ends `>/dev/null 2>&1 || true` (`install.sh:52-77, 194`); step counters say "/7" but there are eight steps (`:234`).
- `curl -sL` is used without `--fail` for the binaries (`:134, 171`); an HTTP error page would be saved as `bin/autodock_gpu` and the script would print "Installed AutoDock-GPU" (`:173`) [I: curl semantics]. No checksum.
- The AutoDock-GPU build is chosen from the driver's "CUDA Version" only (`:158-165`), never from the GPU's compute capability. On this host (RTX 5070, compute capability 12.0) the release binaries lack kernels newer than sm_90 and a source build was needed (owner facts), so this installer would report success and then fail at docking [I].
- It runs `sudo -n apt-get install` when passwordless sudo exists, writes a Desktop shortcut and a menu entry, and `run_ui.sh` triggers all of it silently on first launch (`run_ui.sh:20-24`).
- Python dependencies are unpinned (`requirements.txt`: `>=`). `rdkit`, `meeko` and `gemmi` are required but the pipeline never calls Meeko (only `system_detector.py` looks for it) [V, grep].
- One script covers six package managers (apt, dnf, yum, pacman, zypper, brew) and a conda path, and the repo has no installer tests [R]; Ligandry's scope is Ubuntu only for now, so depth on Ubuntu 24.04 beats breadth.

**F-ENV-3 [S4, V] The server is open.** `run_ui.sh:10` and `app.py:1819` bind `0.0.0.0`; CORS allows every origin with credentials (`app.py:54-60`); there is no authentication. `GET /api/structure/receptor?file=<any path>` returns any readable file: `?file=/etc/hostname` returned this machine's host name [V]. `scan_custom_folder`, `select_file`, `dlg2csv/process` and `dlg2csv/export` accept arbitrary host paths. `POST /api/receptor/upload` overwrites an existing file of the same name (`app.py:733-739`).

**F-ENV-4 [S4, R] Detection.** GPU detection is `nvidia-smi` only: no compute capability, no driver or CUDA runtime check, no OpenCL (`system_detector.py:20-36`). The `all_critical_installed` flag is global rather than per workflow.

**F-ENV-5 [S3, R and V] Smaller defects.**
- `shutil` is never imported in `app.py`, but `shutil.rmtree` is called at `:1375`; the `NameError` is swallowed by `except Exception: pass` and pasted-text temp folders leak.
- Pre-prepared folder cards put the file size in the "Molecular Weight" column (`app.py:1666`).
- The "3D Status" column guesses from the first 50 lines whether the third whitespace field is non-zero (`library_parser.py:86-103`).
- `.txt` is treated as SMILES (`library_parser.py:21`).
- The sample "drugs" are mislabelled: the SMILES in `sample_data/trypanocidal_drugs.smi` give formulas C12H13N5O3 (labelled Benznidazole; literature C12H12N4O3), C7H11N3O3S (Nifurtimox; C10H13N3O5S), C17H15N3O3 (Fexinidazole; C12H13N3O4S), C24H24FN3O2 (Clomipramine; C19H23ClN2) [V computed with RDKit; the literature formulas are from memory, check them]. The same SMILES are baked into the "Drug SMILES" example (`app.js:1037-1040`).

---

## 5. What a computational biologist needs to see (controls and numbers)

Status column: **absent** = not in VS_UI; **fake** = shown but not measured; **hidden** = produced by the tools but discarded or not displayed; **partial** = shown, with caveats noted above.

### 5.1 Inputs and provenance

| Need | Why | VS_UI |
|---|---|---|
| Receptor identity: file hash, source (PDB id, model), chains, residue and atom counts, hetero groups, waters, altlocs, missing residues, protonation (pH, tool), partial charge method, cofactors kept or removed | A docking score is only as good as the prepared receptor; the thesis receptor has no cofactors | absent (atom count only) |
| Ligand identity per compound: id, canonical SMILES or sequence, stereo, protonation state and tool, tautomer, source file and line | Compounds named only by file stem cannot be traced | partial |
| Library funnel: parsed, duplicates removed (with which kept), rejected with reasons, prepared, docked, failed with reasons | Silent drops change what "hit rate" means | hidden |
| Exact input files used for the run (copied or hashed) | Re-running six months later | absent |

### 5.2 Flexibility (directive 2)

| Need | Why | VS_UI |
|---|---|---|
| Ligand flexibility policy as a visible, explicit run setting: flexible torsion tree (default) / rigid (opt-in, with the reason it is risky) / conformer ensemble; per-ligand override | Rigid docking of a flexible molecule answers a different question | absent; rigid by default for small molecules |
| Per-ligand rotatable-bond count and the list of torsions, shown before launch and in every result row; flag above the engine ceiling (AutoDock-GPU v1.6 as built here: 57 torsions, 256 atoms, 32 atom types; 32 torsions in older builds; the numbers must come from the installed engine, never be typed into the interface) and show what the user chose to do (skip, rigidify explicitly, split, switch engine) | Directive: "user must know what is happening" | absent |
| Fixed-versus-free summary on the launch screen and in every export: "ligands: flexible (median 7 torsions, max 31); receptor: rigid; waters: removed" | One sentence prevents most misreadings | absent |
| Receptor flexibility: stated as rigid by default; optional flexible side chains (`--flexres`) with a residue picker | The engine supports it | absent |
| Torsion tree visible in 3D (free bonds highlighted) | Lets users check the preparation | absent (stripped) |
| Control ligand prepared exactly like the library | Otherwise ΔΔG compares unlike things (rigid peptides vs 14-torsion ts2) | violated |

### 5.3 Search space

| Need | Why | VS_UI |
|---|---|---|
| Box centre and size in Å and in grid points, spacing, derived points (even, within AutoGrid limits) | Users think in Å; grids are in points | partial (points in, Å derived) |
| Box drawn in 3D, draggable and resizable; centre from reference ligand, from residues, from detected pocket | Defining the site is the main scientific decision | absent |
| Checks: box contains the reference ligand with margin; box covers the longest ligand extent; fraction of box inside the protein; box edge versus protein surface | Truncated boxes produce plausible but wrong scores | absent |
| Atom types present in the ligands versus maps generated; blocking warning on mismatch | Missing maps break or skew scoring | absent |

### 5.4 Engine parameters (AutoDock-GPU 1.6 as shipped; other engines have their own)

Exposed in VS_UI: `--nrun`, `--nev`, `--ngen`, `--autostop` (with fixed `--stopstd 0.15`), device, and a two-way "dynamic heuristics or manual" switch that never passes `--heuristics` explicitly. Hidden but needed (from the binary's `--help` [V]): `--seed` (default time and process id, so runs are not reproducible), `--heuristics` and `--heurmax` (the evaluation count actually used per ligand, e.g. 1 132 076 in the sample DLG), `--asfreq`, `--stopstd`, `--lsmet` (local search: `ad` default), `--lsit`, `--psize`, `--rmstol` (clustering tolerance, default 2 Å), `--hsym`, `--xraylfile` (reference ligand for RMSD), `--contact_analysis`, `--flexres`, `--npdb` and `--gfpop` (poses from all runs), `--output-cluster-poses`, `--smooth`, `--ubmod`, `--derivtype` and `--modpair` (custom atom types). Designers should show: presets ("fast triage", "balanced", "thorough") that expand into the exact flags, an "effective parameters" panel for each ligand, the seed (editable, recorded, with "replicate with N seeds"), and the exact command line.

### 5.5 During the run

| Need | VS_UI |
|---|---|
| Per-stage counts: input, done, skipped, failed, with reasons and a link to the failed items | hidden (logs only) |
| Per-ligand stop reason: converged (with the engine's std and sample count), evaluation cap, generation cap | falsified (F-RUN-1) |
| Measured throughput and ETA (from timestamps), GPU utilisation and memory, never from constants | dead fields (F-RUN-6) |
| A compatibility check of the engine binary against each GPU (compute capability) before the run | absent |
| The engine build actually in use (version, variant, source or prebuilt) and its compiled limits (torsions, atoms, atom types), stated before launch and stamped on the run | absent (log line names a constant engine version and a constant GPU, F-RUN-4, F-RUN-8) |
| Which device each ligand ran on, and what happened to ligands the engine refused (over-limit, missing map types, parse errors) | absent (F-FBK-8, F-FLX-5) |
| Pruned list with ΔG, reason, thresholds in force at the time; ability to un-prune a subset | hidden (folder on disk) |
| Honest pause and resume that state what is kept | misdescribed |
| The exact command lines, versions and environment that were launched | absent |

### 5.6 Results, per ligand

Show for each ligand, from the engine's output (the DLG has all of it; the default XML is easier to parse):
- best ΔG (kcal/mol) with its cluster population and the number of clusters; mean ± SD of the run energies; the run-energy list (VS_UI parsed this only in the DLG tab);
- inter and intra energy terms and the torsional term as parsed from the file; rotatable-bond count and TORSDOF; heavy-atom count from the actual structure (not from the name);
- ligand efficiency with the correct denominator; Ki as a range, for example "0.24 nM, plausible 8 pM to 7 nM" given ±2 kcal/mol, not "2.44 nM";
- pose browser: all clusters, all runs, with RMSD to the best pose and to a reference or control pose; clash flag; ligand strain if available;
- contacts: typed (H-bond with donor, acceptor, distance and angle; salt bridge; hydrophobic; π), per chain, as a table linked to the 3D view; buried fraction; residues list;
- comparison to the control under identical preparation, with an explicit margin and the control's own seed-to-seed spread, not a bare sign test;
- rank stability: how the rank changes across replicate seeds or between engines (Ligandry's consensus layer).

### 5.7 Validation and trust

- Redocking of the reference ligand with success defined as RMSD ≤ 2 Å (the clustering tolerance), shown before any screen is trusted.
- Replicate runs with different seeds and the resulting ΔG spread; for the 14-torsion control at 20 runs the spread is about 1 kcal/mol.
- Optional decoy or known-active enrichment (AUC, EF1 %), reported with the sample size.
- A visible "what this score does and does not mean" note that is short and in context, not in a modal.

### 5.8 Export and reproducibility

- CSV and Parquet with a header block (receptor hash, grid, engine and version, flags, seed, flexibility policy, library hash, date).
- Poses as SDF and PDBQT plus a merged receptor-ligand PDB; maps, GPF and grid files; the XML or DLG; a PyMOL or ChimeraX script that uses the actual receptor and residues.
- A run manifest (JSON) that can regenerate the run, and bash and SLURM scripts emitted from that manifest, not from defaults.

---

## 6. What is worth salvaging, and what is not

**Salvage (logic or ideas, re-implemented under tests):**

- DLG and XML knowledge. Clustering histogram and RMSD-table parsing (`dlg_parser.py`, `dlg2csv_engine.py`); the XML written by default contains `<arguments>`, `<seed>`, `<heuristics>`, `<autostop>`, and per-run `<ndihe>`, `<free_NRG_binding>`, `<torsonial_free_NRG>` [V], which is a better source than regex over ASCII art. `is_dlg_valid` (a DLG counts as finished only if its tail has the timing or clustering markers).
- Incremental docking by file existence plus checkpoint state derived from the file system (`checkpoint_manager.py`), with atomic writes and the `config_signature` idea (but hash everything that changes results).
- Audit artefacts for filtered ligands (`prescreened.json`, `pruned_dlgs/`), if surfaced in the UI.
- SSE log streaming with backlog replay on connect (`app.py:400-430`), a 2 500-line DOM cap, and a polling fallback.
- The grid box drawn from points and spacing in Å (`viewer3d.js:1147-1166`), pose-from-DLG extraction, the offline-bundled 3Dmol.js and Chart.js approach, zip-slip protection on archive ingestion (`library_parser.py:226-231`).
- Sample data as a clearly labelled "example project": `tr.pdb`, `ts2.pdbqt`, the nine thesis peptide DLG and XML pairs, `b36mers.fasta`, `tetrapeptideos.fasta`. Fix the mislabelled drug SMILES first.
- The k-mer generator, the charge estimate and the prescreen concept as optional, visible filters with user-set bounds.
- Content of the Equations Guide as in-context help next to each number, after fixing F-NUM-4, F-NUM-8 and F-VWR-5.

**Do not port:** the thesis table literals, every default and fallback listed in section 4.3, the energy-decomposition synthesis, the status templates, the `-xr` small-molecule conversion, the "converged" rewrite, the pose fallback, the hard-coded paths and hardware names, the demo simulation inside the live monitor, the open-network defaults, and the single global runner.

---

## 7. Requirements for Ligandry that follow from this audit

Each item is testable. IDs refer to findings.

**Honesty and control (owner directive 2)**

1. R-1 Flexibility is a first-class, per-run setting shown on the launch screen, in the run header, in each result row and in every export. Default is flexible (torsion tree kept). Rigid is an explicit opt-in with a short explanation and is stamped "RIGID" wherever its results appear. No converter flag may decide this implicitly. [FLX-1..5]
2. R-2 A per-ligand preparation table (atoms, heavy atoms, rotatable bonds, charges, atom types, warnings) is shown before launch. Ligands exceeding an engine limit or missing map atom types block the launch for those ligands until the user chooses skip, split or rigidify, and the choice is recorded. Limits are read from the installed engine build (for the AutoDock-GPU v1.6 build here: 57 torsions, 256 atoms, 32 atom types) and never hard-coded in the interface. The same audit runs on user-supplied PDBQT files, which today pass a stage called "validation" unopened. [FLX-5, FBK-7, FBK-9]
3. R-3 Input 3D coordinates are kept unless the user asks for re-embedding; if a conformer is generated, say which method and seed. [FLX-2]
4. R-4 No fallback may change the target, the maps, the library or the pose silently. A fallback is either refused with an actionable message or requires an explicit confirmation that is recorded in the run. [FBK-1..3]
5. R-5 The UI never invents a number or label. A missing value is shown as "not available" with the reason. Zero from the engine is a value. [NUM-2, NUM-3, NUM-5, NUM-6]
6. R-6 Literature or example values live in a separate, labelled example project built from real files by the same parsers as live data. [NUM-1, RUN-3, UX-4]
7. R-7 Every stage reports counts of input, done, skipped and failed with reasons; every failure is listable and retryable; a run that lost ligands says so in its final summary. The engine's own per-ligand refusals (AutoDock-GPU prints "Error: Ligand includes too many rotatable bonds" or "too many atoms", skips the ligand and still exits 0) are captured from its output and attributed to the ligand. The default scope of a run is the whole library; any sampling (such as "first 50") is a visible choice echoed in the run header and the final summary. [FBK-5, FBK-8, FLX-5]
8. R-8 Stop reasons and convergence statistics from the engine are shown as produced, never rewritten. [RUN-1]
9. R-9 Every run records and displays: engine and tool versions, exact command lines, seed(s), receptor and library hashes, grid, flexibility policy, and the host and GPU. All exports carry this header. [RUN-4, EXP-1]
10. R-10 Uncertainty is part of every affinity display: ΔG with replicate spread when available, Ki as a range, "beats control" with a stated margin. [NUM-4, NUM-7]

**Interface and installation (owner directive 1)**

11. R-11 Empty state first: a new project has no receptor, library or results, and offers a guided first step plus "Open example project". [UX-4]
12. R-12 Site definition is visual and numeric: box in Å and points, draggable in 3D, from reference ligand, residues or detected pocket, with fit checks. [RCP-1, RCP-2]
13. R-13 Receptor report after import (chains, hetero, waters, protonation, charges, cofactors) with explicit keep or remove choices. [RCP-3]
14. R-14 The results view supports a pose browser (clusters, runs, RMSD), typed contacts per chain, sortable and virtualised tables, run switching and comparison, and exports of what is on screen. [VWR-1..4]
15. R-15 Accessible by construction: semantic controls and labels, keyboard operation, AA contrast in both light and dark themes, no emoji-as-icon dependence, a responsive layout, no modal alerts for errors. [UX-1, UX-3]
16. R-16 Installation is a guided, component-based flow (Ubuntu first) that shows size, dependencies and compatibility per component; checks driver, CUDA runtime and GPU compute capability before offering a prebuilt engine and offers a source build otherwise; verifies checksums and each binary by running it; logs every step; supports resume and repair; shows the same state again in the web UI. Nothing is installed that was not selected. [ENV-2, ENV-4]
17. R-17 Local by default: bind to `127.0.0.1`, no arbitrary path endpoints (browse through a sandboxed root or the OS file picker), token authentication when exposed. [ENV-3]
18. R-18 No machine-specific constants; hardware and tool facts come from detection, with the detected value and its source shown. [ENV-1]

**Acceptance probes worth automating** (each fails on VS_UI today)

- Dock the five sample drugs with default settings: each result row must show the torsion count 4, 2, 5, 3, 5 (or the user's recorded override) and "flexible".
- Select a receptor named `trypsin.pdb` with default box numbers and break AutoGrid4: the run must fail at the grid stage, not dock against LbTR maps.
- Request a pose for a name that does not exist: HTTP 404, never another molecule.
- Feed a library with a 99-mer, a halogenated molecule and a molecule one torsion above the installed engine's limit (58 for the v1.6 build here): all three appear in the funnel with reasons, and the limit shown is the one read from the engine.
- Stage a folder of rigid PDBQTs (for example `sample_data/results/`): intake must report 0 torsions per file and label the results "rigid", not "validated".
- Start a run that blocks on a long preparation stage: the status endpoint, the event stream and Stop must keep answering.
- Run with AutoStop disabled: no row may claim convergence.
- Generate scripts after editing the form: every edited value appears in the script.

---

## Appendix A. What was run (verification log)

All commands were read-only with respect to VS_UI and `~/.ligandry`; temporary files lived in the session scratchpad.

| # | Check | Result |
|---|---|---|
| A1 | `obabel -L pdbqt` (Open Babel 3.1.0 from `~/.ligandry/envs/openbabel`) | Write option `r` = "rigid molecule (no branches or torsion tree)"; `h` = "Preserve hydrogens"; torsion tree on by default |
| A2 | `trypanocidal_drugs.smi` to `--gen3d --fast` mol2, then PDBQT with and without `-xr` | default: BRANCH 4, 2, 5, 3, 5; `-xr`: BRANCH 0 and no TORSDOF line, for all five |
| A3 | RDKit conformer with torsions set to 120.0 and 75.0, then `obabel --gen3d --fast` | torsions became 61.1 and 63.1 (input 3D discarded) |
| A4 | Parsed all `sample_data/results/*.dlg` with `server/dlg_parser.parse_dlg_file` and compared with the literals in `app.py` | table in F-NUM-1; all nine thesis-peptide DLGs: 0 rotatable bonds; ts2: 14 rotatable bonds, TORSDOF 12, best -8.39; b36mers: 22-33 rotatable bonds |
| A5 | `calc_ki` against the hard-coded Ki strings | 8 of 9 are 10x higher than the formula (e.g. -13.12 gives 241.5 pM, shown "2.44 nM") |
| A6 | Functions `estimate_heavy_atoms` and `enrich_item_metrics` extracted with `ast` and run on sample records | CRPSMIQRW gets inter -20.57, vdW -13.99, elec -6.58, tor +7.45, TORSDOF 25; missing energy becomes -8.0; real zeros overwritten; Benznidazole LE based on 90 "heavy atoms" |
| A7 | `prescreen_peptide_sequence` on the UI's example 99-mer and thesis peptides | 99-mer: `too_long>15`; KKFW, CRPSMIQRW, FLTCTKKFW pass; `KRKRKRKRKRK` fails on charge; `AAAAAAAA` fails as homopolymer |
| A8 | Counts: `grep -c "^>"` on sample FASTA files | `b36mers.fasta` 10 sequences (UI says 657); `tetrapeptideos.fasta` 160 000 |
| A9 | AutoDock-GPU 1.6 built for this host: `--help`; `strings`; source `host/inc/autostop.hpp:218-236` | `--seed` default "time, process id"; `--flexres`, `--xraylfile`, `--rmstol`, `--lsmet`, etc. exist; "Finished evaluation after reaching" printed for both converged and non-converged stops |
| A10 | Served a copy of `server/`, `static/`, `sample_data/`, `workspace/` with the Ligandry venv on a random localhost port; `curl` and Playwright Chromium 1.60 | `/api/library/staged` = not staged on a fresh workspace; setup page shows "Ready to Screen, tetrapeptideos_fasta.fasta, 160,000 Peptides, 64 CPUs"; `/api/results` = 16,212 / 135 but 19 rows, 9 beating control; `/api/structure/hit/DOES_NOT_EXIST` identical to `ts2.pdbqt`; `/api/structure/receptor?file=/etc/hostname` returned the host name; `generate_scripts` with `{}` gave `/home/nexus/...` paths; Results tab title vs HUD mismatch; icons render as missing-glyph boxes; no JavaScript errors in the console |
| A11 | RDKit formula and heavy-atom count of the sample SMILES | formulas listed in F-ENV-5; true heavy atoms 20, 14 and 33 for Benznidazole, Nifurtimox, TR_Inhibitor_Lead1 |
| A12 | Static counts on `index.html` and CSS; contrast ratios computed from the CSS variables | 449 inline styles; 0 aria, role, label-for, alt; `#64748b` is 4.08:1 on `#0a0d14` and 3.73:1 on `#121826` |
| A13 | Grep for flexibility words, k-mer inputs, unused endpoints, `hours_saved` and related field names across `server/` and `static/` | results quoted in F-FLX-4, F-FBK-6, section 2.9, F-NUM-8, F-RUN-6 |
| A14 (rev. 2) | Re-counted `BRANCH` and `TORSDOF` in every `sample_data/results/*.pdbqt`, `scratch/thesis_dock/*.pdbqt` and `scratch/test_drug*.pdbqt`, and `Number of rotatable bonds` in every `sample_data/results/*.dlg` | 18 + 9 + 5 PDBQTs: 0 `BRANCH`, no `TORSDOF`; nine thesis DLGs: 0; `ts2.dlg`: 14 (`ts2.pdbqt`: 14 `BRANCH`, `TORSDOF 12`); `b36mers_1..10`: 26, 25, 24, 26, 27, 33, 33, 27, 24, 22. `KKFW.dlg` header: written by `bin/autodock_gpu` v1.6 from `scratch/thesis_dock/KKFW.pdbqt` with `--nrun 20 --gbest`, 1 132 076 evaluations (heuristics), 44 atoms, 4 atom types; the input PDBQT starts `REMARK  Name = .../KKFW.pdb` (Open Babel header, no torsion tree). `scratch/dock_thesis_leads.py:38` is the `obabel ... -xr` call that made them |
| A15 (rev. 2) | `grep MAX_NUM_OF_ROTBONDS` in `~/.ligandry/components/autodock-gpu/src` (read-only) | `common/defines.h:86` `#define MAX_NUM_OF_ROTBONDS 57` (comment "57+6 (+1 ...) = 63 or 64"), `:83` `MAX_NUM_OF_ATOMS 256`, `:84` `MAX_NUM_OF_ATYPES 32`; `host/src/processligand.cpp:1255-1262` prints "Error: Ligand includes too many rotatable bonds (more than %d)." and returns 1 for that ligand; `BASE_VERSION` v1.6. All ten `b36mers_*.dlg` carry `AutoDock-GPU version: v1.5.3-30-g081141aa7f8b355ea0d55b7e47be0fb37ec63a41-dirty` on line 1 |
| A16 (rev. 2) | `grep` for `throughput_per_sec`, `eta_formatted`, `hours_saved`, `rate_per_sec`, `eta_human`, `compute_hours_saved`, `gpu_hours_saved` across `server/` and `static/js` | consumers only in `pipeline_monitor.js:338, 347, 351` and `app.js:2508, 2511-2512`; producers of the other names at `pipeline_runner.py:1705, 1707`, `checkpoint_manager.py:350, 604`, `app.py:389`; no producer of the consumed names anywhere in `server/` |
| A17 (rev. 2) | `grep 'e.key ==='` and `removeAllLabels` in `viewer3d.js`; `title=` texts of the floating toolbar in `index.html` | handlers at `:1128` (Escape), `:1136` (f/F), `:1138` (h/H), `:1140` (space) only; `removeAllLabels()` at `:1188`; toolbar title "Recenter Camera on Pocket (R)" at `index.html:1134` |
| A18 (rev. 2) | `b36mers.fasta` records; residue names in `b36mers_1.dlg` and `b36mers_5.dlg` input ligands | 10 records, sliding-window fragments of 4E0V (L-amino-acid oxidase) whose headers say `length=6`; the DLG ligands are peptides of at least 16 and 13 residues (consecutive duplicate residue names collapsed; the resSeq column is blank in these files), 73 atoms for `b36mers_5`. The sample DLGs are therefore not the sample FASTA's peptides and are not 3-to-9-mers |
| A19 (rev. 2) | Static counts re-run: `alert(`/`confirm(` per JS file; `style="` in `index.html`; `/home/` literals per file in `server/` and `static/` | app.js 20, pipeline_monitor.js 10, dlg2csv.js 5 (= 33 alerts + 2 confirms); 449 inline styles; `/home/` literals: system_detector.py 15, script_generator.py 11, pipeline_runner.py 7, app.js 6, dlg_parser.py 1 |

The temporary server was killed afterwards. `git status` of VS_UI is clean; the files already modified in the Ligandry working tree belong to other work and were not touched by this audit.

## Appendix B. Not verified, inferred, or deliberately left open

- No full live campaign was run (no VS_UI GPU run); everything about pipeline behaviour under load is from reading the code. In particular F-FBK-1, F-FBK-5 (staging accumulation), F-FBK-8, F-RUN-2, F-RUN-6 are code-reading findings.
- Whether `--nev` and `--ngen` override heuristics when `--heuristics` is not set to 0 was not tested (F-RUN-4).
- AutoGrid4's exact limits on grid points and the behaviour of AutoDock-GPU with ligand atom types absent from the maps were not tested (F-RCP-1, F-FBK-7).
- Resolved in revision 2: the `b36mers_*.dlg` ligands are peptides of 13 or more residues (A18), their DLGs were written by a locally modified `v1.5.3-...-dirty` build (A15), and 33 torsions is below the 57 compiled into the v1.6 source installed here; whether that v1.5.3 build also had a raised constant was not checked (the binary is not in the repo). The `b36mers.fasta` sample is 10 six-residue fragments and does not correspond to those DLGs.
- F-RUN-7 (event-loop blocking) and F-RUN-8 (GPU fallback) are code-reading findings; no stalled request was measured.
- The statement that Trypanothione Reductase's active site spans both subunits, and that FAD and NADPH matter for the thesis site, is domain knowledge, not checked against the structure (F-RCP-3, F-RCP-4).
- The literature formulas for the four named drugs in F-ENV-5 are from memory.
- "Valued by users" is inferred from the owner's brief and the code's emphasis; there is no usage data.
- `.ancilla/research/*/report.md` in VS_UI is a generic ML-pipeline reliability essay, unrelated to the UI's behaviour; it was skimmed and not used.

## Appendix C. Files read in full or in the relevant parts

`README.md`; `static/index.html`; `static/js/app.js`, `pipeline_monitor.js`, `viewer3d.js`, `charts.js`, `dlg2csv.js`; `static/css/styles.css` (variables, breakpoints, accessibility scan); `server/app.py`, `pipeline_runner.py`, `checkpoint_manager.py`, `dlg_parser.py`, `dlg2csv_engine.py`, `library_parser.py`, `system_detector.py`, `script_generator.py`, `kmer_generator.py` (first 60 lines); `install.sh`, `run_ui.sh`, `run_desktop.sh`, `Dockerfile`, `environment.yml`, `requirements.txt`, `config.json.example`, `complete.bash` (flags), `scratch/dock_thesis_leads.py` (flags), `tests/test_pipeline_perf.py` (head), sample data (`tr.pdb`, `receptor_maps/`, `results/*.dlg` including the `b36mers_*.dlg` headers, `results/CRPSMIQRW.xml`, `results/*.pdbqt`, `ts2.pdbqt`, `trypanocidal_drugs.smi`, FASTA files), `workspace/receptors/*.pdb`, `scratch/thesis_dock/*.pdbqt`, `scratch/test_drug*.pdbqt`. Read-only in the Ligandry install: `~/.ligandry/components/autodock-gpu/src/common/defines.h`, `host/src/processligand.cpp`, `host/inc/autostop.hpp`, `BASE_VERSION`. Also `/home/aleff/vs/Ligandry/docs/PLAN.md` for context, and the sibling notes `flexibility.md`, `engine-params.md`, `install-map.md`, `api-map.md` for the measured engine limits cited in F-FLX-5.
