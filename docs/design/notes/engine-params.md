# Engine parameters, presets, inputs/outputs and UI warnings

Research notes for the Ligandry interface designers. Written 2026-10-13 against the uncommitted working tree in
`/home/aleff/vs/Ligandry`. No code was changed; every experiment ran in a scratch directory with the real engines in
`~/.ligandry` used read-only.

The two owner directives that drive everything below:

1. The interface must need no documentation. Every control carries a plain label, a one-sentence help, a unit and a
   safe default, and the interface says in plain words what it is about to do.
2. A small molecule must never be docked as a rigid body unless the user chose that, knowingly. The user must see,
   per ligand and per engine, how many torsions are free, which bonds were frozen and why, and whether the receptor
   moves.

## Twelve things the design must respect

1. **Flexibility is a visible, per-ligand fact, never a hidden default.** AutoDock-GPU, Vina-GPU and GNINA all search the
   ligand's free torsions; Ligandry's Meeko preparation keeps them (the torsion count in the PDBQT matched the count
   AutoDock-GPU reported for the same ligand: 5 and 13 torsions in two test molecules [V]). The interface shows "N of M rotatable bonds free, K frozen (why)" for every ligand and blocks or loudly
   flags any ligand that would be docked with 0 torsions despite having rotatable bonds, including PDBQT files supplied
   by the user (section 2.3.1).
2. **The torsion count predicts both cost and reliability for AutoDock-GPU, far more than any slider.** Drug-like
   ligands (up to 8 torsions) take 0.3-2 s and agree between seeds; 16-26 torsions (a tetrapeptide already has 23) take
   6-120 s; scores moved 0.3-2.3 kcal/mol between seeds at 20 runs and still 0.5-1.9 at 100 runs [V]. Presets must scale effort with
   torsions, and the interface must show a convergence badge per ligand (section 3.1).
3. **The hard limit is 57 torsions and 256 atoms in this build, not 32** [S][V]. The quality limit is about 25.
4. **The protein is rigid in AutoDock-GPU, Vina-GPU and GNINA unless flexible residues are set up, and setting them up
   does not work end to end yet** (section 5, item 12). Say "The protein is rigid" in every run summary for those
   engines. DynamicBind moves the protein by default; Boltz-2 predicts it.
5. **Box size is a decision with a price and engine-specific ceilings**: AutoDock-GPU about 95 A, Vina-GPU 100 A or
   70 A, GNINA none found. A 90 A box took 203 s and 711 MB of maps on the real receptor and gave energies 0.7 kcal/mol
   better than the pocket box because ligands found other sites [V]. Never rank across box sizes silently.
6. **Boltz-2 and DynamicBind do not use the box.** The interface must check their poses against the user's pocket after
   the fact and say so.
7. **Scores are not one scale.** Each engine's score has its own unit and direction (section 1); GNINA reports four
   numbers and Ligandry currently picks the pose by Vina score, not by GNINA's own ranking.
8. **Time estimates exist for AutoDock-GPU and GNINA from measurements; the other three are guesses.** Label every
   estimate with its evidence tag and replace guesses with the first real batch's rate.
9. **Slow modes need a price tag, not a hiding place.** GNINA `refinement` was 64 times slower than the default here
   (upstream says 10 times); show the multiplier and a projected duration before the user ticks it.
10. **This host cannot run Vina-GPU at all (no OpenCL on WSL2), and DynamicBind's old PyTorch is not expected to run on
    Blackwell.** The interface needs an honest "unavailable here, run it on another machine" path and a one-second
    self-test per engine, because file presence and `--version` prove nothing about kernels.
11. **Five defects will break the interface's promises unless fixed** (section 5): the GNINA CNN menu, macrocycles
    crashing the AutoDock-GPU grid, AutoDock-GPU's exit code 0 on failure, the positive-energy parser, and the
    `lsmet`/heuristics clash.
12. **Basic means one preset, one effort control, one box, one receptor, one library.** Everything else is Advanced;
    anything Ligandry decides itself (maps file, output formats, interpreter paths) is Managed and shown read-only in the
    "what will happen" summary.

## 0. How to read these notes

**Evidence tags** (used on every non-obvious statement):

| Tag | Meaning |
|---|---|
| **[V]** | Verified by running it on this host. The numbers are in Appendix A. |
| **[S]** | Read from the installed binary's `--help`, or from the AutoDock-GPU v1.6 source that was built into `~/.ligandry/components/autodock-gpu/src`, or from Ligandry's own code. |
| **[U]** | Read from upstream documentation or source fetched from GitHub on 2026-10-13 (Vina-GPU-2.1 README, Boltz `docs/prediction.md` and `src/boltz/main.py`, DynamicBind `run_single_protein_inference.py` and README, GNINA README). Not run here. |
| **[I]** | Inferred or recalled from general knowledge. Not checked. Treat it as a hypothesis to calibrate on a real install before showing it to a user as fact. |

**Level** column in parameter tables: **B** = Basic (visible by default), **A** = Advanced (behind an "Advanced"
disclosure), **M** = Managed (Ligandry sets it; never ask the user, but show it read-only in the "what will happen"
summary so nothing is hidden).

**Host used for every [V] number**: WSL2, Ubuntu 24.04, RTX 5070 Laptop GPU (8 GB, compute capability 12.0, Blackwell),
24 CPUs, 20 GB RAM. Two receptors: the 81-atom `tests/data/receptor_fragment.pdbqt` (fast, not a real pocket) and the
real trypanothione reductase `VS_UI/sample_data/tr.pdb` (14,938 atoms, 9,138 in the PDBQT), thesis box centre
(58.99, 58.47, 49.19), size 30 x 26.25 x 26.25 A. Timings are wall-clock for the whole process (start-up included),
one run per setting, GPU otherwise idle, so treat them as plus or minus 15 percent.

**Not runnable here, therefore [U]/[I] only**: Vina-GPU (this WSL2 host has no OpenCL runtime at all: no
`/etc/OpenCL/vendors`, no `libOpenCL`, no `clinfo`; NVIDIA's WSL2 driver exposes CUDA only [V]), Boltz-2 and DynamicBind
(not installed).

---

## 1. The five engines at a glance

| | AutoDock-GPU 1.6 | Vina-GPU 2.1 | GNINA 1.3.3 | Boltz-2 | DynamicBind |
|---|---|---|---|---|---|
| What it is | Genetic-algorithm docking, AutoDock4 force field, maps precomputed | Vina empirical scoring, OpenCL GPU search | Vina-style docking plus CNN rescoring | Co-folding with a binding-affinity head (no docking) | Diffusion docking that also moves the protein |
| Ligand input | PDBQT with torsion tree (Meeko) | PDBQT with torsion tree (Meeko) | SDF (3D, with H); also mol2, PDBQT, PDB | SMILES only | SMILES only (CSV column `ligand`) |
| Receptor input | AutoGrid4 maps built from the receptor PDBQT | Receptor PDBQT | PDB or PDBQT as given | Protein sequence of ONE chain plus an MSA | PDB (cleaned automatically) |
| Box | Required (it defines the maps) | Required | Explicit box, or box from a reference ligand | None (optional soft pocket hint) | None (blind docking) |
| Primary score | Estimated free energy of binding, kcal/mol, lower is better | Vina score, kcal/mol, lower is better | `minimizedAffinity` kcal/mol (lower better); plus CNNscore, CNNaffinity (higher better) | Binder probability 0-1 (higher better) or log10 IC50 in uM (lower better) | Predicted affinity (pKd-like, higher better); pose confidence lDDT 0-1 |
| Ligand flexible? | Yes, free torsions from the PDBQT [V] | Yes, from the PDBQT [U] | Yes [V] | Generated, not a setting | Generated, not a setting |
| Receptor flexible? | No (rigid), unless flexible residues are set up [S] | No | No, unless `flexdist`/`flexres` [V] | Predicted jointly | Yes by default [U] |
| Poses returned | Up to `nrun` poses, clustered; best saved as PDBQT [V] | Up to `num_modes` poses in `<name>_out.pdbqt` [U] | Up to `num_modes` poses in `<name>.sdf.gz` [V] | Complex in PDB/mmCIF plus confidence JSON | Pose files exist upstream, but the adapter does not collect them [S] |
| Hardware | CUDA or OpenCL | OpenCL only | CUDA (CPU possible, slow) | CUDA | CUDA with a pinned old PyTorch |
| Time per ligand on this host | 0.3-2 s drug-like batch; 20-100+ s for 23-39 torsions [V] | Not measurable here; [I] 0.1-1 s on a desktop GPU | 4-15 s [V] | [I] tens of seconds to minutes | [I] tens of seconds to minutes |
| Runs in Ligandry as | Batch (one process, maps loaded once) | One process per ligand | One process per ligand | One process per ligand | Batch (one process per batch) |

Plain sentences the interface should be able to print for each engine (receptor flexibility is a directive-2 item):

- AutoDock-GPU: "The protein is held rigid. The ligand's N free torsions are searched."
- Vina-GPU: "The protein is held rigid. The ligand's N free torsions are searched."
- GNINA: "The protein is held rigid (flexible side chains: none / these M residues). The ligand's rotatable bonds are searched."
- Boltz-2: "The protein and ligand are both predicted from sequence and SMILES. There is no docking box and no flexibility setting."
- DynamicBind: "The ligand is placed anywhere on the protein (no box). The protein is allowed to move." or, with the rigid switch, "The protein is held rigid."

---

## 2. Preparation shared by the docking engines

These steps happen before any engine runs. Their settings change results as much as engine settings do, and today most
are hard-wired, so the interface must expose or at least display them.

### 2.1 Receptor

| Key | Label | One-sentence help | Unit | Default | Recommended (hard limit) | Speed / accuracy | Level | Group |
|---|---|---|---|---|---|---|---|---|
| `receptor` | Protein structure | The .pdb or .pdbqt file of the target. | file | none | `.pdb` or `.pdbqt` only; anything else raises "receptor must be a .pdb or .pdbqt file" [S] | none | B | Protein |
| `ph` | Protonation pH | The pH used to add hydrogens when your file has none. | pH | 7.4 | 6.0-8.0; API accepts 0-14 [S] | No speed effect. Sets histidine, Asp, Glu, Lys states, so it changes electrostatics and hydrogen bonds. | A | Protein |
| (derived) | Hydrogens | Whether the file already had hydrogens (kept as they are) or Ligandry added them. | text | auto | A file with under 20 percent hydrogen atoms counts as stripped and gets PDB2PQR/PROPKA [S] | none | B (read-only line) | Protein |

What to display: "Hydrogens: found in your file, kept" or "Hydrogens: added with PDB2PQR/PROPKA at pH 7.4, waters removed".
Unverified and worth testing before the UI promises anything: how cofactors and other HETATM groups (FAD, NADPH, metals)
are treated by PDB2PQR and Meeko. DynamicBind's own cleaning removes small molecules and waters [U], which would delete a
cofactor that shapes the pocket. The interface should list non-protein groups it finds and say what each engine does
with them.

### 2.2 Box

| Key | Label | One-sentence help | Unit | Default | Recommended (hard limit) | Speed / accuracy | Level | Group |
|---|---|---|---|---|---|---|---|---|
| `box.center` | Box centre | The middle of the region where ligands may sit. | A (x, y, z) | none | Pocket centroid, or centre of a reference ligand | none | B | Search region |
| `box.size` | Box size | How far the search extends along each axis. | A (x, y, z) | none | 20-30 A drug-like; 30-40 A peptides of 5+ residues; never less than the ligand's longest dimension plus 4 A. Hard maximum: AutoDock-GPU about 95 A at 0.375 A spacing [V]; Vina-GPU under 100 A (Vina variant) or 70 A (QuickVina variants) [U]; GNINA none found up to 60 A [V] | Bigger box: more search space, so slower and, for fixed effort, less thorough (see 2.2.1) | B | Search region |
| `grid_spacing` | Map resolution | The distance between grid points of the AutoDock maps. | A | 0.375 | 0.25-0.5; API accepts 0.05-2.0 but AutoDock-GPU rejects anything above 1.0 ("Grid spacing is larger than 1 A") [V] | Finer is slower to build and larger on disk; coarser loses accuracy | A | Search region |

Ways to define the box (all produce centre and size, and the UI should always show the resulting size in A and volume in
A^3): drag in 3D, "around this reference ligand" (GNINA does this natively with `autobox_ligand` plus 4 A padding),
"around these residues", auto-detected pocket, copy from an earlier run.

#### 2.2.1 What box size costs (measured)

Real receptor (trypanothione reductase, 9,138 receptor atoms), 31 ligands, 20 runs, AutoDock-GPU [V]:

| Box edge (cube) | AutoGrid4 time | Maps on disk | AutoDock-GPU per ligand | Mean best energy |
|---|---|---|---|---|
| 30 x 26.25 x 26.25 (thesis pocket) | 9 s | 36 MB | 0.92 s | -6.25 kcal/mol |
| 45 A | 34 s | 141 MB | 1.15 s | -6.99 |
| 60 A | 73 s | 289 MB | 1.52 s | -7.05 |
| 90 A | 203 s | 711 MB | 1.93 s | -6.91 |
| 96 A | n/a | n/a | rejected: "Each dimension of the grid must be below 256" | n/a |

Two lessons for the interface. First, grid building scales with the box volume and the receptor size (AutoGrid time is
about 15 times higher on the real protein than on the 81-atom fragment for the same box). Second, larger boxes found
lower energies than the pocket box (about 0.7 kcal/mol better on average): ligands found other sites. A score from a
90 A box and a score from the pocket box answer different questions, so the interface must not let them be ranked
together without saying so.

### 2.3 Ligand preparation and flexibility (directive 2)

Today `ligandry/prep/ligands.py` and `meeko_worker.py` prepare every ligand with RDKit ETKDGv3 plus MMFF94 and Meeko's
default `MoleculePreparation()`. None of these choices is visible or editable. The table lists what exists and what
the interface should expose. "Exists" means a parameter in the code today; everything else is a recommendation.

| Key (Meeko / RDKit name) | Label | One-sentence help | Unit | Default | Recommended (limits) | Effect on speed and accuracy | Level | Group | Exists? |
|---|---|---|---|---|---|---|---|---|---|
| (always on) | Ligand flexibility | "Flexible: the engine searches every free rotatable bond." The only mode offered by default. | text | Flexible | Do not offer a plain "rigid" switch. If ever offered, name it "Rigid body (no torsions): only for fragments or pre-placed poses", require a confirmation, and print a red banner on every result. | Rigid is fastest and least realistic (VS_UI's `obabel -opdbqt -xr` turned a 5-torsion molecule into 0 torsions [owner-verified, per the brief]) | B | Flexibility | n/a |
| `flexible_amides` | Amide bonds | Keep amide (peptide) bonds planar, or let them rotate. | choice | Keep planar | Keep planar. Meeko calls rotation "bad" because the force field does not penalise a twisted amide correctly [S: `mk_prepare_ligand.py --help`] | Allowing rotation adds one torsion per amide (a 9-mer gains 8) and lengthens the search a lot | A | Flexibility | No |
| `rigid_macrocycles` | Ring closures (macrocycles) | Let large rings flex (default) or freeze them in their starting shape. | choice | Flexible | Flexible for AutoDock-GPU. Freezing keeps one RDKit conformer of the ring, which is a silent approximation unless shown. | Flexible adds glue atoms (`CG0`, `G0`) and torsions. Currently crashes the AutoDock-GPU grid step (see section 5, item 2). | A | Flexibility | No |
| `min_ring_size` | Smallest ring to open | Rings at least this big are treated as macrocycles. | atoms | Meeko default (about 7) [I] | leave | none | A | Flexibility | No |
| `rigidify_bonds_smarts` | Freeze specific bonds | Bonds that match this pattern will not rotate. | SMARTS | none | Use to freeze a known-rigid bond, e.g. a conjugated linker | Fewer torsions, faster, more reliable search | A | Flexibility | No |
| `charge_model` | Partial charges | How atomic charges are assigned. | choice | Gasteiger | Gasteiger. Other Meeko options: espaloma, nagl, zero, read [S] | none on speed; changes electrostatic terms | A | Chemistry | No |
| `optimize` | Relax the starting 3D shape | Minimise the RDKit starting conformer with MMFF94 (UFF if MMFF lacks parameters). | on/off | on | on | Negligible time; avoids strained starting geometry | A | Chemistry | Yes (not in the API) |
| `seed` (prep) | Starting-shape seed | Seed for 3D embedding. | int | 42 | any | none | A | Chemistry | Yes (not in the API) |
| (as written) | Protonation and tautomer | The state written in the SMILES or file is what gets docked. | text | as written | Show the charged/neutral state next to each ligand; a drawn-neutral carboxylic acid or amine is docked neutral | Wrong states cost accuracy, not speed | B (read-only note) | Chemistry | n/a |

What the starting conformer does and does not decide (state this in the UI): AutoDock-GPU, Vina-GPU and GNINA randomise
the free torsions and orientation, so the starting torsion angles hardly matter. Everything that is not a free
torsion is frozen exactly as embedded: ring puckers (chair or boat), cis or trans amides, double-bond geometry,
stereochemistry, and any macrocycle you froze. One conformer is generated per ligand.

#### 2.3.1 The per-ligand flexibility audit (what the interface must be able to show)

Every ligand and engine pair gets these facts, visible in the ligand table and the ligand detail panel:

| Field | Source | Notes |
|---|---|---|
| Free torsions used by the engine | Meeko `TORSDOF` in the PDBQT (`PrepResult.torsions`) [S]; AutoDock-GPU echoes it as "Number of rotatable bonds" in the DLG (`extras.rotatable_bonds`) [V: 13 and 13 for the same ligand] | GNINA prints no torsion count [V], so show the RDKit rotatable-bond count and label it "estimated" |
| Rotatable bonds in the molecule | RDKit `CalcNumRotatableBonds` (not computed today) | Needed to detect "docked rigid by accident" |
| Frozen bonds and the reason | amide, macrocycle ring, user SMARTS, ring | e.g. "7 rotatable bonds frozen: 4 amide, 3 SMARTS rule" |
| Heavy atoms, total atoms, atom types | PDBQT | feeds the limit checks in 4.1 |
| Where the PDBQT came from | "prepared by Ligandry (Meeko)" or "supplied by you" | A supplied PDBQT is never regenerated, and its torsion count is not read today [S: `prepare_ligands` skips ligands that already have a format] |

Rules the audit must enforce (severity in brackets):

- Torsions equal 0 while RDKit finds one or more rotatable bonds: [error, needs explicit confirmation]
  "This molecule has N rotatable bonds but will be docked as a rigid body." This is the VS_UI failure and must never be
  silent, including for PDBQT files the user supplied.
- Any frozen bonds: [info] list them with the reason.
- All torsions free: [info] "N of N rotatable bonds are free."

### 2.4 Campaign-level knobs (API `EngineIn` and `RunIn`)

| Key | Label | One-sentence help | Unit | Default | Recommended (limits) | Speed / accuracy | Level | Group |
|---|---|---|---|---|---|---|---|---|
| `workers` | Ligands at once | How many ligands one per-ligand engine (GNINA, Vina-GPU, Boltz-2) processes in parallel. | count | 1 | GNINA 2-3 (then set its `cpu` to cores / workers); Vina-GPU 1; Boltz-2 1 [I]. Ignored by batch engines [S] | More workers use idle GPU and CPU time but fight for memory | A | Run |
| `batch_size` | Ligands per engine launch | How many ligands one AutoDock-GPU or DynamicBind process takes. | count | 500 | Choose so one batch lasts 2-5 minutes: `clamp(300 s / estimated s per ligand, 10, 1000)` [I]. Peptides at 60 s each make a 500-ligand batch last 8 hours with no progress, no pause and no partial result [S+V] | Small batches reload maps and models more often; large ones hide progress and lose everything if the process dies | A | Run |
| `timeout` | Time limit | Seconds one job or batch may take before it is stopped. | s | none | About 3 times the estimate; GNINA 600 s; Boltz-2 1800 s [I] | none | A | Run |
| `ph`, `grid_spacing` | see 2.1, 2.2 | | | | | | | |

Pause and stop act between batches or ligands (`Campaign._gate`), so the batch size also sets how long "Pause" takes to
bite for AutoDock-GPU and DynamicBind [S].

---

## 3. Engines

Parameter tables list every parameter in the engine's `schema()` today (key = the Ligandry parameter name, CLI flag in
the help column where it differs). "Hard limit" is what the engine itself enforces. After each engine: presets, time,
warnings and adapter issues found.

### 3.1 AutoDock-GPU 1.6 (`autodock-gpu`)

**Needs.** A PDBQT ligand with a torsion tree (Meeko makes it), AutoGrid4 maps of the receptor in the box (Ligandry
builds and caches them: `<prefix>/cache/grids/<key>/`, key = receptor + box + spacing + ligand atom types), and nothing
else. Ligand limits compiled into the v1.6 build here: at most 256 atoms, at most 57 torsions (`BRANCH` records,
counting flexible receptor residues too), at most 32 ligand atom types [S: `common/defines.h`]. Maps: at most 255
points per axis and spacing at most 1 A [V].

**Returns.** One DLG and one XML per ligand, plus `<name>-best.pdbqt` (the adapter always asks for it). Ligandry
extracts: best estimated free energy of binding in kcal/mol (the lowest-energy cluster; lower is better, negative is
favourable), Ki in uM computed as exp(dG/RT) at 298.15 K, number of poses (runs), number of clusters, size of the top
cluster, mean energy of the top cluster, and the torsion count the engine used. The DLG also holds an energy
breakdown (intermolecular, vdW plus H-bond plus desolvation, electrostatic, internal, torsional, unbound) that the
parser reads but does not pass on, so the UI could show it. Treat a Ki as a ranking aid only: AutoDock scores carry
about plus or minus 2 kcal/mol, a roughly 30-fold uncertainty on Ki [S: `dlg.py`].

**The search budget is set from the torsion count** [S: `performdocking.cpp`, formula reproduced exactly against five
observed runs]. With heuristics on, evaluations per run = max(500,000, 64,000 x 2^((0.5 - 0.2 n/(20+n)) n)) x 50/nrun,
then rolled off smoothly toward `heurmax`. This is why flexibility is the main driver of cost and reliability:

| Torsions n | Wanted evaluations per run (nrun 20) | Granted with default `heurmax` 12M | Fraction granted | At nrun 100 | With `heurmax` 50M |
|---|---|---|---|---|---|
| 0-5 | 1.25 M | 1.13 M | 91 % | 98 % | 98 % |
| 10 | 3.2 M | 2.5 M | 79 % | 95 % | 94 % |
| 13 | 7.1 M | 4.5 M | 63 % | 89 % | 88 % |
| 15 | 11.9 M | 6.0 M | 50 % | 83 % | 81 % |
| 17 | 19.6 M | 7.5 M | 38 % | 75 % | 72 % |
| 20 | 41 M | 9.3 M | 23 % | 59 % | 55 % |
| 23 | 84 M | 10.5 M | 12 % | 42 % | 37 % |
| 26 | 171 M | 11.2 M | 7 % | 26 % | 23 % |
| 30 | 432 M | 11.7 M | 3 % | 12 % | 10 % |
| 39 | about 3,300 M | 12.0 M | 0.4 % | about 2 % | 1.5 % |

The engine prints "Warning: The set number of evals is X% of the uncapped heuristics estimate ... this docking may
not be able to converge" when the fraction drops below 50 percent [V: appeared from 16 torsions upward at 20 runs].
The UI should parse that line and show it per ligand as a convergence badge. Note the 50/nrun factor: fewer runs give each run a larger budget, which is why 5 runs cost 0.45 s per ligand and 20 runs only 0.9 s [V].

#### 3.1.1 Parameters

| Key (CLI) | Label | One-sentence help | Unit | Default | Recommended (hard limit) | Speed / accuracy | Level | Group |
|---|---|---|---|---|---|---|---|---|
| `maps_fld` | Receptor maps | The AutoGrid4 maps AutoDock-GPU reads. Built for you from the protein and box. | file | automatic | Leave automatic; override only to reuse maps made elsewhere. Must sit next to its `.map` files [S] | Building takes 9-200 s depending on box (2.2.1); cached afterwards | M (A to override) | Inputs |
| `flexres` (`--flexres`) | Flexible protein residues | A PDBQT of side chains that may move; applied to every ligand. | file | none | Few residues (at most 5-8, at most about 15-20 extra torsions). Needs maps built from the protein WITHOUT these residues; Ligandry does not split the receptor today (section 5, item 12) | Each residue adds torsions: slower, and counts toward the 57 limit. More realistic if the pocket really moves | A | Inputs |
| `nrun` (`--nrun`) | Search repetitions | How many independent genetic-algorithm searches are run per ligand; each ends in one pose. | runs | 20 | Drug-like (up to 8 torsions): 20. 9-15 torsions: 50-100. 16 or more torsions: 100-300. (1-8192) | Time grows less than linearly for small ligands (5: 0.45 s, 20: 0.9, 50: 1.45, 100: 2.0 per ligand) and about 3x for 5x the runs for capped ones (21.7 s to 60.1 s, 5.8 s to 20.2 s, 35.8 s to 122.9 s) [V]. More runs find better poses and make seeds agree | B | Search effort |
| `heuristics` (`--heuristics`) | Automatic search budget | Let AutoDock-GPU choose the number of evaluations from the ligand's flexibility. | on/off | on | On. Works only with local search `ad` or `sw`; `sd`, `fire`, `adam` abort the whole batch with exit 255 ("LS method sd is not supported by heuristics") [V] | Off applies a fixed budget (`nev`) to every ligand, wasting time on rigid ones and starving flexible ones | A | Search effort |
| `heurmax` (`--heurmax`) | Budget ceiling | The most evaluations per run that the automatic budget may grant. | evaluations | 12,000,000 | Raise to 50,000,000 for ligands with 15 or more torsions (the upstream README advises raising it from about 15). (1 - 1,625,000,000) | Time grows in proportion to the granted evaluations for ligands that hit the ceiling; no effect on small ligands | A | Search effort |
| `nev` (`--nev`) | Hard evaluation limit | An absolute cap on evaluations per run. With heuristics on it can only lower the budget. | evaluations | none (engine default 2,500,000 applies with heuristics off) | Triage 500,000-1,000,000; otherwise leave empty. (0 - 2^31-1) | 500,000 cut batch time by 47 percent (0.90 to 0.48 s per ligand) for +0.03 kcal/mol mean loss [V fragment] | A | Search effort |
| `ngen` (`--ngen`) | Generation limit | The most genetic-algorithm generations per run. | generations | 42,000 (engine) | Leave. Never reached before the evaluation budget (a 28-torsion ligand used 420) [V]. (0 - 16,250,000) | none in practice | A | Search effort |
| `autostop` (`--autostop`) | Stop when converged | End a ligand's search early once the best energies stop changing. | on/off | on | On | Off made a batch 1.75x slower (0.90 to 1.58 s) and lowered mean energy by only 0.07 kcal/mol [V fragment] | A | Search effort |
| `asfreq` (`--asfreq`) | Convergence check interval | How often (in generations) to test for convergence. | generations | 5 | 5 (1-100) | Smaller checks more often, slightly more overhead | A | Search effort |
| `stopstd` (`--stopstd`) | Convergence tolerance | How tightly the best energies must agree before stopping. | kcal/mol | 0.15 | 0.05 (thorough) to 0.3 (quick). (0.01 - 2.0) | Smaller is stricter: longer, more reliable | A | Search effort |
| `psize` (`--psize`) | Population size | Number of candidate poses per run's genetic population. | poses | 150 | 150. (2 - 2048) | 300 cost 43 percent more time with no gain on drug-like ligands [V fragment] | A | Search effort |
| `lsit` (`--lsit`) | Local-search steps | Maximum refinement steps applied to each candidate pose. | steps | 300 | 100 for triage, 300 otherwise. (1 - 262,143) | 100 saved 29 percent of time (0.90 to 0.64 s) for +0.01 kcal/mol [V fragment]; large flexible ligands want more | A | Search effort |
| `lsmet` (`--lsmet`) | Local-search method | How each candidate pose is refined. | choice | `ad` | `ad` (ADADELTA, gradient-based, best). `sw` (Solis-Wets): 2.2x slower and slightly worse [V]. `sd` (steepest descent), `fire`: 6x faster but mean energy 2.5 kcal/mol worse (-1.76 and -1.87 against -4.34), so they are minimisers, not docking searches [V]. `adam` exists in the binary but not in Ligandry's list [S]. Offer `sd`/`fire`/`adam` only as "Refine existing poses (not for docking)" and switch heuristics off automatically | `ad` is the default for a reason | A | Search effort |
| `rmstol` (`--rmstol`) | Pose grouping distance | Poses closer than this RMSD are counted as the same binding mode. | A | 2.0 | 1.5-2.5. (greater than 0) | None on time or best energy; changes cluster counts and the "top cluster size" confidence number | A | Results |
| `gbest` (`--gbest`) | Save best pose file | Write the best pose as `<name>-best.pdbqt`. | on/off | on in Ligandry (engine default off) | On | none | M | Results |
| `xmloutput` (`--xmloutput`) | Save XML results | Write the machine-readable result file. | on/off | on | On (needed to reload populations and for contact analysis) | none | M | Results |
| `device` (`--devnum`) | GPU | Which graphics card to use. | index, 1-based | 1 | Show card names, store the index. NOTE: AutoDock-GPU counts from 1, GNINA and DynamicBind from 0. (1 - 65536; comma list "1,3" accepted by the binary [S]) | none | A | Hardware |
| `all_devices` (`--devnum all`) | Use all GPUs | Spread each batch over every GPU. | on/off | off | On for multi-GPU hosts | near-linear in GPU count [I] | A | Hardware |
| `seed` (`--seed`) | Random seed | Makes a run repeatable. | integer (up to 3 comma-separated allowed) | time and process id | Set one for reproducible reports; show it in the results header | none | A | Reproducibility |

**Not exposed today, worth knowing** [S: `autodock_gpu -h`]: `--contact_analysis 1` (per-pose contacts and hydrogen bonds,
useful for explanations), `--xraylfile` (a reference pose for RMSD, which gives a free redocking check),
`--output-cluster-poses`, `--npdb`, `--gfpop`, `--loadxml` (continue from earlier populations), `--import_dpf`,
`--ubmod`, `--smooth`, `--elecmindist`, `--derivtype`, `--modpair`, the genetic-algorithm rates (`--mrat`, `--crat`,
`--lsrat`, `--trat`, `--dmov`, `--dang`) and the Solis-Wets tuning flags. None belongs in Basic.

#### 3.1.2 Presets

Measured on the real receptor, 31 drug-like ligands (0-17 torsions, median 6), thesis box, one batch [V]:

| Preset | Values | Time per ligand | Mean energy vs "Max accuracy" | Worst ligand vs "Max" | Ligands more than 0.5 kcal/mol worse | Seed-to-seed spread (range of 3 seeds, mean) |
|---|---|---|---|---|---|---|
| **Fast triage** | `nrun` 10, `nev` 1,000,000, `lsit` 100, heuristics on, autostop on, `lsmet` ad | 0.33 s | +0.20 | +1.23 | 19 % | 0.25 kcal/mol (max 0.84) |
| **Balanced** | `nrun` 50, everything else default | 1.38 s | -0.03 | +0.69 | 3 % | 0.11 kcal/mol (max 0.68) |
| (engine default) | `nrun` 20, everything else default | 0.93 s | -0.02 | +0.31 | 0 % | 0.17 kcal/mol (max 0.99) |
| **Max accuracy** | `nrun` 200, `heurmax` 50,000,000, `stopstd` 0.05, autostop on | 2.17 s | reference | reference | reference | n/a |

On drug-like ligands the engine default (20 runs) already matches the heaviest setting, so "Balanced" mostly buys
repeatability. The real separation appears with flexibility, so the presets should scale effort with torsions (the
interface can bucket ligands into separate batches, because `nrun` is per process):

| Preset | up to 8 torsions | 9-15 torsions | 16-24 torsions | 25 or more |
|---|---|---|---|---|
| Fast triage | `nrun` 10, `nev` 1M, `lsit` 100 | same | same, and warn | same, and warn |
| Balanced | `nrun` 20 | `nrun` 50 | `nrun` 100, `heurmax` 50M | `nrun` 100, `heurmax` 50M, warn "unreliable" |
| Max accuracy | `nrun` 100, `stopstd` 0.05, `--heuristics 0 --nev 2500000` (runs to AutoStop; see below) | `nrun` 200, `heurmax` 50M | `nrun` 300, `heurmax` 50M | `nrun` 300, `heurmax` 50M, warn |

Max accuracy up to 8 torsions switches the ligand-based budget off and sets 2.5 million evaluations as a ceiling. The budget
(about 245,000 evaluations for 3 to 6 torsions) ended all 594 searches of the MMP-1 audit (25 to 26 November 2026) before AutoStop's
test was met, so those poses were whatever the search held at the limit: with the ceiling at ten times the budget, 593 of 594
searches ended by AutoStop (median 0.58 million evaluations, 2 to 3 s per molecule on a laptop GPU) and 55 of 594 top poses moved
by more than 2 Å. Balanced and Fast triage keep the budget on purpose; a finished screen counts the searches that ended at a limit.

The bucket boundaries come from the heuristic-budget table and the data in 3.1.3; the exact `nrun` values for 16 and
more torsions are [I] and need calibration on the user's own control ligand. Show every preset as the list of values it sets, and let the user change
any of them (then show "Custom").

#### 3.1.3 Time and reliability by flexibility [V]

Single ligand, 20 runs, wall-clock including about 0.5 s start-up, GPU idle:

| Ligand | Torsions | Receptor | Seconds | Note |
|---|---|---|---|---|
| benzene | 0 | fragment | 0.8 | |
| benznidazole-like amide | 5 | fragment | 1.5 | |
| N-(4-phenylbutyl)decanamide | 13 | fragment | 2.1 | |
| C20 alkane chain | 17 | fragment | 2.6 | engine warns: budget 38 % of estimate |
| GAVLI (pentapeptide) | 16 | TR pocket | 5.8 | mean of 3 seeds; seeds differ by 0.26 kcal/mol |
| KKFW (tetrapeptide) | 23 | TR pocket | 21.7 | mean of 3 seeds; seeds differ by 1.52 kcal/mol |
| MNVFFM (hexapeptide) | 26 | TR pocket | 35.8 | mean of 3 seeds; seeds differ by 2.29 kcal/mol |
| C30 alkane chain | 27 | fragment | 22.1 | budget 5 % |
| ACDEFGH (heptapeptide, 67 atoms) | 28 | fragment | 56.5 | all poses positive energy, budget 4 % |
| C40 alkane chain | 37 | fragment | 38.4 | budget 0.6 % |
| KLVFFAEDV (9-mer) | 39 | fragment | 102.5 | budget 0.4 % |
| C62 alkane chain | 59 | fragment | 0.6 | rejected: "Ligand includes too many rotatable bonds (more than 57)"; process exit code 0 |

Peptides on the real pocket, 3 seeds each [V]:

| Peptide (torsions) | 20 runs: energies, spread, time | 100 runs: energies, spread, time |
|---|---|---|
| GAVLI (16) | -6.07, -6.33, -6.20; 0.26; 5.8 s | -7.27, -7.00, -6.15; 1.12; 20.2 s |
| KKFW (23) | -6.55, -5.03, -5.63; 1.52; 21.7 s | -6.19, -6.37, -6.70; 0.51; 60.1 s |
| MNVFFM (26) | -6.66, -5.77, -8.06; 2.29; 35.8 s | -7.31, -8.07, -9.20; 1.89; 122.9 s |

Reading: for 16 or more torsions, 20 runs under-sample, 100 runs improve the best energy by about 1 to 2 kcal/mol, and
seeds still disagree by 0.5 to 1.9 kcal/mol. A tetrapeptide already has 23 torsions with Meeko's defaults (amide bonds
kept rigid), so the thesis-style peptide screen sits in the unreliable zone unless runs and `heurmax` are raised and
the result is reported with its seed spread. This matches the owner's earlier observation (a 14-torsion control moves
about 1 kcal/mol between seeds at 20 runs).

For batches of ordinary drug-like molecules: 0.3-2 s per ligand at 20 runs depending on the torsion mix [V]. Expect
a batch of N ligands to take about N times the per-ligand figure plus 1-2 s of fixed start-up, plus the map build
(9-200 s, once per receptor/box/atom-type set).

Energy sanity: an estimated free energy above 0 means no favourable pose was found (all 20 poses of the 28-torsion
peptide on the fragment were +0.7 to +2.5 kcal/mol) [V].

#### 3.1.4 Warnings the interface should raise (AutoDock-GPU)

| ID | Trigger | Severity | Plain message | Suggested fix | Evidence |
|---|---|---|---|---|---|
| ADG-RIGID | torsions = 0 and RDKit rotatable bonds more than 0 | error (confirm) | "This molecule has N rotatable bonds but is being docked as one rigid piece." | Re-prepare with Meeko, or confirm | [V] |
| ADG-TORS-HARD | torsions above 57, atoms above 256, or atom types above 32 | block that ligand | "Too large for AutoDock-GPU (N torsions; the limit is 57)." Say it before launch: the engine's own failure leaves exit code 0 and only a log line [V] | Use GNINA or Boltz-2 for it | [V][S] |
| ADG-TORS-LEGACY | torsions above 32 | warn | "Older AutoDock-GPU builds stop at 32 torsions; this build accepts up to 57." Read the limit from the installed build rather than hard-coding it | | [S][V] (see section 5, item 7) |
| ADG-TORS-QUALITY | torsions 16-24 | warn | "N torsions: the search cannot test every shape in 20 runs. Use at least 100 runs and a higher budget; scores may move by 1 kcal/mol between seeds." | Apply the flexibility-scaled preset | [V] |
| ADG-TORS-UNRELIABLE | torsions 25 or more | strong warn | "Expect 20-100 s per ligand and scores that move 1-2 kcal/mol between seeds; the search gets under 7 percent of the evaluations it asks for." | Another engine; fewer free torsions; report with spread | [V] |
| ADG-RUNS-LOW | `nrun` below 50 and any ligand has 10 or more torsions | warn | "Too few runs for flexible ligands." | Raise runs | [V] |
| ADG-BUDGET-CAP | stdout contains "of the uncapped heuristics estimate" | per-ligand badge | "Search budget capped at X % of what this ligand needs." | Raise `heurmax` or runs | [V] |
| ADG-LS-HEUR | `lsmet` in sd, fire, adam while heuristics on | block | "This refinement-only method cannot be combined with the automatic budget." | Auto-switch heuristics off and set `nev` 2,500,000 | [V] |
| ADG-LS-NOT-DOCKING | `lsmet` in sd, fire | warn | "Refinement only: finds poses 2.5 kcal/mol worse on average than docking." | | [V] |
| ADG-BOX-BIG | any edge above 60 A | warn | "Large box: map building takes minutes and the maps use hundreds of MB. Scores are not comparable with a pocket-sized box." | Shrink or confirm blind docking | [V] |
| ADG-BOX-MAX | any edge above about 95 A at 0.375 spacing (more than 254 intervals) | block | "The maps would exceed AutoDock-GPU's 255-point limit." | Shrink or coarser spacing | [V] |
| ADG-BOX-SMALL | an edge smaller than the ligand's longest dimension plus 4 A | warn | "This box is smaller than the ligand; it cannot fit inside." | Enlarge | [I] |
| ADG-SPACING | spacing above 0.5 (warn) or above 1.0 (block) | warn / block | "Coarse maps lose accuracy / not supported." | | [V] |
| ADG-MACRO-GRID | a ligand has `CG0`/`G0` atom types (macrocycle) | block until fixed | The grid builder passes these types to AutoGrid4, which fails ("unknown ligand atom type CG0") and takes down AutoDock-GPU for the entire library [V]. AutoDock-GPU itself docks the ligand fine when the types are left out of the map list (CG uses the C map, G is ignored) [V] | Fix in code (section 5, item 2) | [V] |
| ADG-NO-POSE | best energy above 0 | per-ligand badge | "No favourable pose found." | | [V] |
| ADG-NOT-CONVERGED | top cluster holds 1 pose of N | per-ligand badge | "Low agreement between runs: the best pose was found once." | More runs | [S] (needs the parser fix in section 5, item 3) |
| ADG-RECEPTOR-RIGID | always | info | "The protein is rigid." | Flexible residues (advanced) | [S] |
| ADG-WRONG-ARCH | binary compiled for a different GPU generation than the installed card | block | The Blackwell build was compiled for compute capability 12.0 only (`TARGETS={cuda_targets}` in the manifest); on any other GPU it fails at the first kernel launch, and the `--version` health probe will not notice. | Run a one-second self-test docking in `doctor` and before a run | [S][I] |
| ADG-DEVICE-INDEX | UI device list vs engine | info | Convert UI card names to 1-based for this engine | | [S] |

**Blackwell**: release binaries only carry kernels up to compute capability 9.0, so Ligandry builds from source with CUDA
12.9 for the installed GPU (done on this host; the build works: every number above came from it) [S][V].

#### 3.1.5 Adapter issues found in this engine

See section 5: items 2 (macrocycles break the grid), 3 (DLG cluster parser ignores positive energies), 4 (exit code 0 on
failure), 5 (`lsmet` and heuristics), 6 (spacing and box limits), 7 (32 versus 57 torsions), 8 (batch granularity).

### 3.2 GNINA 1.3.3 (`gnina`)

**Needs.** A receptor file (PDB or PDBQT; the adapter passes the file as given and GNINA types atoms itself), a ligand
file (the adapter prefers the 3D SDF with hydrogens that Ligandry writes, then mol2, PDBQT, PDB), and a search box:
either explicit centre and size, or `autobox_ligand` (box around a reference ligand file plus padding). Without either,
GNINA only runs in `minimize` or `score_only` mode [S]. CUDA 12 or newer is required for GPU CNN scoring [U]; the
CUDA libraries come from the `cuda-runtime` component through `LD_LIBRARY_PATH` [S].

**Returns.** `<name>.sdf.gz` with up to `num_modes` poses. Every pose carries five tags [V]: `minimizedAffinity` (a
Vina-style score in kcal/mol, lower is better), `CNNscore` (0 to 1, the network's probability that this is a good
pose, higher is better), `CNNaffinity` (predicted affinity as a pK-like number, higher is better; 3.8-5.4 for the
ligands tried here), `CNN_VS` (= CNNscore x CNNaffinity, the score GNINA suggests for screening [S: adapter comment]),
and `CNNaffinity_variance` (disagreement inside the 3-model ensemble, lower is more trustworthy). With
`cnn_scoring none` only `minimizedAffinity` is written [V].

Pose order: GNINA sorts by `CNNscore` by default (`--pose_sort_order`) [S]. In one test (benznidazole against the 81-atom
fragment) pose 1 had CNNscore 0.68 and Vina score -4.68, pose 2 had CNNscore 0.56 and Vina score -4.82 [V]. Ligandry reports the pose with the lowest Vina
score and the CNN values of that same pose [S: `Gnina.parse`], which is a different pose from GNINA's top-ranked one in
that case. The interface must say which pose a number belongs to, and should offer "rank by CNN_VS" or "CNNaffinity of
the best-CNN pose" as the default screening metric.

**Flexibility** [V]: GNINA treats the ligand as flexible (superimposed internal-geometry RMSD of docked poses against
the input conformer was 2.6-3.2 A, and the intramolecular energy column varies from pose to pose). It prints no torsion
count, so the audit uses the RDKit count and labels it "estimated". The receptor is rigid unless `flexdist` or
`flexres` is used.

#### 3.2.1 Parameters

| Key (CLI) | Label | One-sentence help | Unit | Default | Recommended (hard limit) | Speed / accuracy | Level | Group |
|---|---|---|---|---|---|---|---|---|
| `exhaustiveness` (`--exhaustiveness`) | Search thoroughness | How many independent Monte-Carlo searches start from random poses. | chains | 8 | Triage 4, standard 8, thorough 32-64; raise with box volume: 8 up to about 27,000 A^3 (30 A cube), 16 up to about 64,000 A^3 (40 A), 32 up to about 216,000 A^3 (60 A), 64 beyond (the upstream whole-protein example uses 64) [U][I]. (1 or more) | This 24-thread CPU runs up to 24 chains at once, so time is nearly flat from 8 to 64 chains (mean 5.2 s at 4, 9.8 s at 8, 16.5 s at 32, 12.2 s at 64 on the real receptor, noise about 40 percent). Best Vina energy improved by 0.5-0.9 kcal/mol for 2 of 3 ligands going from 8 to 64 [V]. On a machine with few cores it will be about proportional to chains [I] | B | Search effort |
| `num_modes` (`--num_modes`) | Poses kept per ligand | The most binding poses written for each ligand. | poses | 9 | 3-9; poses closer than 1 A to a better one are dropped anyway (`--min_rmsd_filter`) [S] | Small effect on time; larger files | A | Results |
| `cnn_scoring` (`--cnn_scoring`) | Neural-network scoring | When the neural network is used: not at all, to re-rank final poses, or inside the search. | choice | `rescore` | `none` (Vina-style only), `rescore` (default). The slow modes are `refinement`, `metrorescore`, `metrorefine`, `all`. | `rescore` adds about 2-3 s per ligand over `none` (3.0 vs 5.7 s on the fragment; 6.8 vs 9.8 s on the real receptor). `refinement` took 367 s for one ligand against 5.7 s (64x slower here; upstream says about 10x) [V][U]. `metrorescore` had not finished after 306 s [V]. `all` is described upstream as about 1000x slower and not recommended [U] | B (two choices); A (slow modes behind a warning) | Scoring |
| `autobox_ligand` (`--autobox_ligand`) | Box from a reference ligand | Search the region around a ligand file you already have, instead of typing a box. | file | none | A bound ligand or a previous top pose. When set it replaces the explicit box [S: adapter chooses it first] | none on speed (time is almost flat from 14 to 60 A boxes [V]); defines where it looks | B | Search region |
| `autobox_add` (`--autobox_add`) | Padding around the reference ligand | Extra space added on every side of the reference ligand's bounding box. | A | 4.0 | 3-8 [U] | Bigger is more search space | A | Search region |
| `flexdist_ligand` (`--flexdist_ligand`) | Reference ligand for flexible side chains | The ligand whose neighbours may move. | file | none | Needs `flexdist` too. The adapter silently ignores `flexdist` when this is empty [S]; validate both-or-neither | | A | Protein flexibility |
| `flexdist` (`--flexdist`) | Flexible side-chain distance | Every side chain within this distance of the reference ligand becomes flexible. | A | none | 3.0-4.0. GNINA lists the chosen residues in its log (e.g. "Flexible residues: B:18 B:109 B:110") [V]; show them. Upstream: "generally not recommended unless prior knowledge indicates pocket is highly flexible" [U] | 3 residues: 14.2 s; 9 residues (5 A): 64.4 s, against 9.8 s rigid [V] | A | Protein flexibility |
| `minimize` (`--minimize`) | Only relax the given pose | Do not search; just energy-minimise the ligand where it is. | on/off | off | For poses already placed by another engine. No box needed | Very fast | A | Mode |
| `score_only` (`--score_only`) | Only score the given pose | Do not move the ligand at all. | on/off | off | Same as above | Fastest | A | Mode |
| `cpu` (`--cpu`) | CPU threads per ligand process | How many processor threads one GNINA process may use. | threads | all cores | cores / `workers` when running several at once. 1 thread: 14.7 s, 4: 5.1 s, 24: about 3.7 s for the same job [V] | | A | Hardware |
| `device` (`--device`) | GPU | Which graphics card to use. | index, 0-based | 0 | Show names. NOTE: counts from 0 here, from 1 in AutoDock-GPU [S] | | A | Hardware |
| `seed` (`--seed`) | Random seed | Makes a run repeatable. | integer | random | Fix for reports | | A | Reproducibility |

**Not exposed today, recommended to expose** [S: `gnina --help`]:
`cnn` (which network: `fast` is one model and ran 28 percent quicker, 4.1 vs 5.7 s [V]; the default is an ensemble of three, `dense_1_3`, `dense_1_3_PT_KD_3`, `crossdock_default2018_KD_4` [U]) as a Basic "Fast / Standard" choice;
`out_flex` (writes the moved side chains; without it the receptor changes in a flexible run are thrown away [S]);
`flexres` (choose residues by name instead of by distance) with `flex_max` and `flex_limit` (cap the count);
`scoring` (`ad4_scoring`, `vina`, `vinardo`, `dkoes_*`; changes what `minimizedAffinity` means);
`pose_sort_order`; `min_rmsd_filter`; `cnn_rotation`; `covalent_*` (covalent docking);
`local_only`; `no_gpu`.

#### 3.2.2 Presets

| Preset | Values | Time per ligand, real receptor [V] | Notes |
|---|---|---|---|
| **Fast triage** | `exhaustiveness` 4, `num_modes` 3, `cnn_scoring` rescore, (`cnn` fast once exposed) | 5.2 s (4.3 s with `cnn fast`) | Fixed per-process cost dominates; see timing below |
| **Balanced** | `exhaustiveness` 8, `num_modes` 9, `cnn_scoring` rescore (the defaults) | 9.8 s (6.7-14.8) | The owner's "about 5 s" matches a smaller receptor or a faster start |
| **Max accuracy** | `exhaustiveness` 64, `num_modes` 9, `cnn_scoring` rescore | 12.2 s | Do not put `refinement` in a screening preset. Offer it as a separate "Refine the top hits" action on a few ligands; it costs minutes per ligand here |

Add "plus flexible side chains" only as an explicit, labelled option after the pocket is known to move.

#### 3.2.3 Time per ligand [V]

| Setting | Fragment (81-atom receptor) | Real receptor (14,938 atoms) |
|---|---|---|
| `none`, exhaustiveness 8 | 3.0 s | 6.8 s |
| `rescore`, exhaustiveness 8 (default) | 3.6-5.7 s (box size 14-60 A made no difference) | 9.8 s (6.7-14.8) |
| `rescore`, `cnn fast` | 4.1 s | 4.3 s at exhaustiveness 4 |
| exhaustiveness 32 | 12.7 s | 16.5 s |
| exhaustiveness 64 | | 12.2 s |
| `refinement` | 367 s | |
| `metrorescore` | more than 306 s (killed) | |
| five ligands in ONE process | 6.1 s each | 6.6 s each (33 percent less than one process per ligand) |
| fixed cost of one process (exhaustiveness 1, no CNN) | about 3 s | 4.8 s (reading and typing the 15k-atom PDB) |

GNINA accepts a multi-molecule SDF in one process, which amortises the receptor load; Ligandry starts one process per
ligand. For large receptors, batching about 20-50 ligands per process saves about a third of the time (section 5, item 13).
GPU memory use was under 1 GB.

#### 3.2.4 Warnings the interface should raise (GNINA)

| ID | Trigger | Severity | Plain message | Suggested fix | Evidence |
|---|---|---|---|---|---|
| GN-CNN-INVALID | the adapter's `metrics_rescore` or `metrics_refinement` | bug, blocks 2 of 6 menu entries | GNINA exits with "the argument for option '--cnn_scoring' is invalid". The real names are `metrorescore` and `metrorefine` | Fix the enum | [V] |
| GN-CNN-SLOW | `refinement`, `metrorescore`, `metrorefine`, `all` | strong warn with an estimate | "This mode is about N times slower; for 1,000 ligands expect H hours." | Run on the top 1 percent only | [V][U] |
| GN-NOBOX | no box, no `autobox_ligand`, not minimize/score-only | block | "GNINA needs to know where to look." | Draw a box or give a reference ligand | [S] |
| GN-AUTOBOX-WINS | `autobox_ligand` set and an explicit box also present | info | "The reference ligand defines the box; the box you drew is ignored." Show the resulting box | | [S] |
| GN-FLEX-PAIR | only one of `flexdist`, `flexdist_ligand` set | block | "Flexible side chains need both a distance and a reference ligand." | | [S] |
| GN-FLEX-COST | flexible residues above 5 | warn | "N flexible residues: this will take about Nx longer." Show the residue list | Cap with `flex_max` | [V] |
| GN-FLEX-LOST | flexible side chains requested, `out_flex` not requested | bug | The moved side chains are not saved, so the user cannot see what the receptor did | Pass `--out_flex` and display | [S] |
| GN-CPU-OVERSUB | `workers` x `cpu` above the core count | warn | "Processes will fight for cores." | Set `cpu` = cores / workers | [V] |
| GN-EXH-BOX | exhaustiveness below the volume rule in 3.2.1 | warn | "This box is large for 8 chains; raise thoroughness." | | [U][I] |
| GN-BIG-RECEPTOR | receptor above about 5,000 atoms and one ligand per process | info | "Loading the protein costs about 5 s per ligand; batching saves a third." | | [V] |
| GN-RANK | always | info | "Numbers shown are for pose P of N: the pose with the best Vina score. GNINA's own favourite is pose Q." | | [V] |
| GN-INIT-POSE | log line "initial pose not within box" | suppress | Harmless: the input conformer sits outside the box before docking | Do not show as an error | [V] |
| GN-CNN-GRID | ligand longer than about 24 A | info | "The network sees a cube of about 24 A; very long ligands (long peptides) are scored on a part." | | [I] |
| GN-RECEPTOR-RIGID | `flexdist` empty | info | "The protein is rigid." | | [V] |
| GN-NO-GPU | no NVIDIA GPU, or `--no_gpu` | warn | "GNINA works on CPU but is about 20-30 times slower (93.5 s against 3-4.4 s for the same ligand with 24 CPU threads)." | Remote GPU | [V] |
| GN-BLACKWELL | GPU compute capability 12.0 | info | GNINA's official CUDA 12.8 binary runs on the RTX 5070 and uses the GPU (memory rose by about 230 MB and utilisation reached 64 percent during a run) [V]. The 64-fold `refinement` slowdown, against 10-fold upstream, could be a Blackwell effect; not verified [I] | | [V][I] |

### 3.3 Vina-GPU 2.1 (`vina-gpu`)

Status here: **not runnable on this host** (no OpenCL) [V]. Everything below is [U] (upstream README fetched 2026-10-13)
or [S] (adapter code) or [I]. Calibrate on an OpenCL host (native Linux with an NVIDIA, AMD or Intel GPU and a working
ICD loader) before showing any time estimate.

**Needs.** Receptor PDBQT (Meeko, same file as for AutoDock-GPU), ligand PDBQT with a torsion tree, an explicit box, an
OpenCL runtime. Three variants ship in one repository [U]: `AutoDock-Vina-GPU-2.1` (the full algorithm, box under
100 x 100 x 100 A), `QuickVina2-GPU-2.1` and `QuickVina-W-GPU-2.1` (faster, heuristic variants, box under 70 x 70 x 70 A).
The box limit is tied to a compile switch (`-DSMALL_BOX` / `-DLARGE_BOX`) [U]; check what Ligandry's `make source`
produces. The GPU kernels are compiled the first time and cached as `Kernel1_Opt.bin` and `Kernel2_Opt.bin` in the
folder named by `opencl_binary_path`; "this would take some time at the first use" [U]. At least 8 MB of stack is
required [U]. The upstream tool also has a batch mode, `--ligand_directory`, which the adapter does not use [S][U]. It
has no flexible-receptor option.

**Returns.** `<ligand>_out.pdbqt` with up to `num_modes` poses; each has `REMARK VINA RESULT: <kcal/mol> <rmsd lb> <rmsd ub>`.
Ligandry takes the lowest score. Lower is better. Vina scores run roughly -3 to -12 kcal/mol and are not on the
AutoDock4 scale, so never mix them in one table without saying so.

#### 3.3.1 Parameters

| Key (CLI) | Label | One-sentence help | Unit | Default | Recommended (hard limit) | Speed / accuracy | Level | Group |
|---|---|---|---|---|---|---|---|---|
| `variant` | Algorithm | Which of the three GPU Vina programs to run. | choice | AutoDock-Vina-GPU-2.1 | Vina-GPU for accuracy; QuickVina2 for the fastest triage; QuickVina-W for very large boxes [I] | QuickVina variants are faster and slightly less thorough [I] | B | Algorithm |
| `thread` (`--thread`) | Parallel search lanes | How many searches run side by side on the GPU. | lanes | 8000 (upstream: 5000 for QuickVina2-GPU, 8000 for the others) | 4000 triage, 8000 standard, 10000 maximum ("preferably less than 10000" [U]). Use the variant's own default, not one number for all | More lanes: more thorough and better GPU use, a little slower per ligand | B | Search effort |
| `search_depth` (`--search_depth`) | Search depth | How many steps each lane takes. | steps | automatic per ligand ("heuristically determined" [U]) | Leave automatic. Manual: about half of the automatic value for triage, double for maximum [I]. The automatic number is not shown unless the program is built with `-DDISPLAY_ADDITION_INFO` [U] | Time grows in proportion to depth | A | Search effort |
| `num_modes` (`--num_modes`) | Poses kept per ligand | The most binding poses written for each ligand. | poses | 9 | 1-20 [I: inherited from Vina; the README does not list it, check `--help` on the build] | Small | A | Results |
| `opencl_binary_path` (`--opencl_binary_path`) | Kernel folder | The folder holding the compiled GPU kernels. | folder | blank in the adapter | Set it to the folder of the executable, automatically; upstream lists no default [U], so a blank value is probably an error [I] | The first run compiles kernels (slow); later runs reuse them | M | Hardware |

**Not exposed, worth knowing** [U]: `--rilc_bfgs 1` (the RILC-BFGS optimiser, on in the recommended configuration),
`--ligand_directory` (batch), `--output_directory`. A random seed and `--energy_range` may exist as in Vina [I].

#### 3.3.2 Presets (all [I], to calibrate on an OpenCL host)

| Preset | Values | Expected |
|---|---|---|
| **Fast triage** | variant QuickVina2-GPU-2.1, `thread` 4000, `search_depth` automatic, `num_modes` 3 | fastest; ranking of the top quartile only |
| **Balanced** | variant AutoDock-Vina-GPU-2.1, `thread` 8000, automatic depth, `num_modes` 9 | upstream's recommended configuration |
| **Max accuracy** | variant AutoDock-Vina-GPU-2.1, `thread` 10000, `search_depth` 2 x automatic (needs the value read back from the log), `num_modes` 9 | roughly twice the time of Balanced |

Time per ligand: not measured. Published speed-ups of Vina-GPU over CPU Vina are large (tens of times) but the README
gives no number [U]; plan for 0.1-1 s per drug-like ligand on a desktop GPU plus a first-run kernel compile [I]. The
adapter starts one process per ligand, which repeats OpenCL start-up (likely 1-3 s [I]); switch to `--ligand_directory`
batches before quoting a throughput.

#### 3.3.3 Warnings the interface should raise (Vina-GPU)

| ID | Trigger | Severity | Plain message | Suggested fix | Evidence |
|---|---|---|---|---|---|
| VG-NO-OPENCL | host has no OpenCL platform | block (engine unavailable here) | "This computer has no OpenCL driver, which Vina-GPU needs. On WSL2 the NVIDIA driver offers CUDA only." | Run it on a native Linux GPU host via a remote backend; a CPU OpenCL runtime (such as pocl) may run it very slowly [I] | [V] |
| VG-BOX | any edge at or above 100 A (Vina variant) or 70 A (QuickVina variants) | block | "Too large for this variant." | Shrink, or choose the Vina variant | [U] |
| VG-THREAD | `thread` above 10000, or QuickVina2 not at its own default | warn | "Upstream advises under 10000 lanes." | | [U] |
| VG-FIRST-RUN | no kernel binaries in the kernel folder | info | "First run on this GPU compiles the kernels; this takes a while." | | [U] |
| VG-NO-KERNEL-PATH | `opencl_binary_path` blank | warn | "Kernel folder not set." | Auto-fill | [U][I] |
| VG-ATOM-TYPES | ligand with B, Si or another element the Vina scoring function does not type | warn | "This element is scored differently or not at all by Vina; AutoDock-GPU handles boron and silicon through an extra parameter file that Ligandry writes only for its own maps." | Use AutoDock-GPU for this ligand | [S][I] |
| VG-MACROCYCLE | ligand with `CG0`/`G0` glue atoms | warn | "Macrocycle closure atoms may not be understood by this Vina version." | Rigid ring or another engine | [I] |
| VG-LIG-LIMIT | very large or very flexible ligand | warn | "Kernels use fixed-size arrays; the README states no ligand limit, so test before a big run." | | [U][I] |
| VG-RECEPTOR-RIGID | always | info | "The protein is rigid." | | [U] |
| VG-WSL | host is WSL2 | info | See VG-NO-OPENCL | | [V] |

### 3.4 Boltz-2 (`boltz2`)

Status here: not installed, so everything is [S] (adapter code), [U] (upstream `docs/prediction.md` and `main.py`,
fetched 2026-10-13) or [I].

**What it is.** Boltz-2 does not dock. It predicts the complex of one protein sequence and one ligand from scratch
(co-folding) and adds an affinity head. The box, the torsions and the receptor's rigidity are not settings: both
partners are generated. The user's box is only usable as an optional soft hint.

**Needs.** The protein as a sequence (the adapter reads the CA atoms of ONE chain of the receptor PDB, first chain unless
chosen; residues missing from the file are dropped and unknown ones become `X` [S: `seq.py`]); a multiple sequence
alignment (MSA: `server` = ColabFold at `https://api.colabfold.com` by default [U], `empty`, or an `.a3m`/`.csv` file); the
ligand as a SMILES string. Weights and the CCD library download into `~/.boltz` on first use [U], several GB [I].
Accepts a single YAML file or a directory of YAML files in one process [U: `check_inputs`], which the adapter does not
use (one process per ligand).

**Returns** [U] (per ligand, under `<out>/predictions/<name>/`):

| File | Content |
|---|---|
| `<name>_model_0.pdb` (or `.cif`) | The predicted complex. Additional samples are `model_1...`, ordered by confidence, so `model_0` is the top one |
| `confidence_<name>_model_0.json` | `confidence_score` (= 0.8 x complex pLDDT + 0.2 x ipTM, 0-1, higher is better), `ptm`, `iptm`, `ligand_iptm`, `protein_iptm`, `complex_plddt`, `complex_iplddt`, `complex_pde`, `complex_ipde`, `chains_ptm`, `pair_chains_iptm` |
| `affinity_<name>.json` | `affinity_probability_binary` (0-1, probability the ligand is a binder, higher is better), `affinity_pred_value` (log10 of IC50 in uM, lower is stronger), plus per-ensemble-member `..._value1/2` and `..._binary1/2` |

How to read them, in the engine authors' words [U]: the binder probability "should be used to detect binders from
decoys, for example in a hit-discovery stage"; the affinity value "should only be used when comparing different active
molecules, not inactives" and belongs in hit-to-lead work. On their scale -3 is a strong binder, 0 moderate, 2 a weak
binder or decoy. Conversion to an energy-like number: pIC50 in kcal/mol = (6 - y) x 1.364, with y the predicted value
[U]. That quantity grows with potency; to put it on a docking-style "more negative is better" axis, use the negative of it
(my convention, [I]).

**Limits.** The affinity ligand must have at most 128 atoms (heavy atoms plus the hydrogens RDKit keeps); the authors
advise against ligands "significantly larger than 56 atoms". One small-molecule binder per affinity request. Protein
targets only; RNA, DNA or cofactor targets give unreliable output [U].

#### 3.4.1 Parameters

| Key (CLI) | Label | One-sentence help | Unit | Default | Recommended (hard limit) | Speed / accuracy | Level | Group |
|---|---|---|---|---|---|---|---|---|
| `protein_chain` | Protein chain | The one chain of your structure that is folded. | chain id | first chain | Choose explicitly. Only this chain is modelled, even if the target is a dimer | Folding a second chain doubles the size [I] | B | Protein |
| `protein_sequence` | Sequence override | Use this sequence instead of the one read from the structure. | letters | from the file | Use when residues are missing in the file | | A | Protein |
| `predict_affinity` | Predict binding affinity | Also estimate whether and how strongly the ligand binds. | on/off | on | On for screening. Off returns only the structure and `confidence_score` | Adds an affinity model run [I] | B | Prediction |
| `primary_score` | Rank by | Which affinity number orders the results. | choice | binder probability | Probability to find binders; affinity value only among known actives [U] | none | B | Prediction |
| `msa` (`--use_msa_server`, YAML `msa:`) | Protein alignment | Where evolutionary information comes from. | choice | server | Compute ONCE per protein and reuse (see below). `server` sends your protein sequence over the internet; `empty` runs without alignment, which lowers accuracy [I] | The server adds seconds to minutes per request and a network dependency; the adapter repeats it for every ligand | B | Prediction |
| `pocket_residues` (YAML `constraints: pocket`) | Binding-site hint | Receptor residues the ligand should touch. | residue positions, 1-based | none | 3-10 residues. These are positions in the folded sequence (1 = first residue observed in the file), NOT PDB residue numbers. The interface must convert from PDB numbering and show both [S] | Steers the pose; a wrong hint produces a wrong pose with high confidence | A | Prediction |
| `pocket_max_distance` | Hint distance | How close the ligand should get to those residues. | A | 6 | 4-20 supported [U]; 6-8 typical | | A | Prediction |
| `pocket_force` | Enforce the hint | Apply a steering force so the hint is respected, not just suggested. | on/off | off | Off first; on only when the site is known [U] | Slightly slower [I] | A | Prediction |
| `diffusion_samples` (`--diffusion_samples`) | Structures sampled | How many candidate complexes are generated; the best by confidence is kept. | count | 1 | 1 triage, 3-5 for thorough. Only `model_0` is read by the adapter [S] | Time grows about in proportion [I] | A | Search effort |
| `recycling_steps` (`--recycling_steps`) | Refinement cycles | How many times the network re-reads its own prediction. | cycles | 3 | 1 triage, 3 standard, 5 thorough [I] | Time grows with cycles; gains flatten [I] | A | Search effort |
| `sampling_steps` (`--sampling_steps`) | Structure noise steps | Steps of the generative process that draws the structure. | steps | 200 | 50-100 triage, 200 standard [I] (any positive integer) | Time grows in proportion; fewer steps are blurrier [I] | A | Search effort |
| `diffusion_samples_affinity` (`--diffusion_samples_affinity`) | Affinity samples | How many structures the affinity head averages over. | count | 5 | 1 triage, 5 standard [U] | Fewer is faster and noisier | A | Affinity |
| `sampling_steps_affinity` (`--sampling_steps_affinity`) | Affinity noise steps | Steps used when sampling for the affinity estimate. | steps | 200 | 100-200 [I] | Time grows in proportion | A | Affinity |
| `affinity_mw_correction` (`--affinity_mw_correction`) | Correct for molecular weight | Add a size correction to the affinity value. | on/off | off | Try when ligands differ greatly in size [U][I] | none | A | Affinity |
| `use_potentials` (`--use_potentials`) | Physical plausibility steering | Apply inference-time potentials to avoid clashes and bad geometry. | on/off | off | Off for screening, on for final poses [U] | Slower [I] | A | Search effort |
| `devices` (`--devices`) | GPUs | How many GPUs one prediction uses. | count | 1 | 1 | | A | Hardware |
| `accelerator` (`--accelerator`) | Processor type | Run on GPU or CPU. | choice | gpu | GPU. CPU is impractically slow [I] | | A | Hardware |
| `no_kernels` (`--no_kernels`) | Compatibility mode | Turn off the custom CUDA kernels. | on/off | off | Switch on automatically if the first prediction fails with a `cuequivariance` or kernel error [U: "Use on older NVIDIA GPUs with cuequivariance errors"] | Slower and more memory [I] | A | Hardware |
| `output_format` (`--output_format`) | Structure file type | PDB or mmCIF. | choice | pdb (Boltz default is mmCIF) | Keep pdb: the adapter only looks for `*_model_0.pdb` or `.cif` [S] | none | M | Results |
| `seed` (`--seed`) | Random seed | Makes the sampling repeatable. | integer | none (unseeded) [U: `main.py`] | Fix for reports | | A | Reproducibility |

**Not exposed, worth knowing** [U]: `step_scale` (default 1.5 for Boltz-2; lower gives more diverse samples),
`max_parallel_samples` (default 5), `msa_server_url` (point at a private mmseqs server), `msa_pairing_strategy`,
`max_msa_seqs`, `subsample_msa`, `num_subsampled_msa`, `num_workers`, `write_full_pae/pde`, `--cache` (weights folder, for
offline installs), `--checkpoint`, templates, covalent ligands, other chains (DNA, RNA, ions, cofactors by CCD code),
contact constraints.

#### 3.4.2 Presets (all [I]; no Boltz run was possible here)

| Preset | Values | Intent |
|---|---|---|
| **Fast triage** | `recycling_steps` 1, `sampling_steps` 100, `diffusion_samples` 1, `diffusion_samples_affinity` 1, `sampling_steps_affinity` 100, precomputed MSA, `use_potentials` off | ranks by binder probability only; expect extra noise in the probability |
| **Balanced** | all upstream defaults: `recycling_steps` 3, `sampling_steps` 200, `diffusion_samples` 1, `diffusion_samples_affinity` 5, `sampling_steps_affinity` 200 | the authors' reference configuration |
| **Max accuracy** | `recycling_steps` 5, `diffusion_samples` 5, `sampling_steps` 200, `diffusion_samples_affinity` 5, `use_potentials` on | for the final shortlist, not for libraries |

Time per ligand: not measured. Plan for tens of seconds per complex on a data-centre GPU for a protein of about 300
residues, several times longer on an 8 GB laptop GPU, and a real risk of running out of GPU memory above a few hundred
residues (the thesis target has 491 residues per chain) [I]. Each process also reloads the model, which adds a fixed cost
per ligand [I]. Calibrate on a real install and set the estimator from the measurement.

#### 3.4.3 Warnings the interface should raise (Boltz-2)

| ID | Trigger | Severity | Plain message | Suggested fix | Evidence |
|---|---|---|---|---|---|
| B2-LIG-SIZE | atoms above 128 (block) or above 56 (warn) | block / warn | "Boltz-2 cannot score affinity above 128 atoms; it is not trained above about 56." | Skip affinity or use docking | [U] |
| B2-MSA-SERVER | `msa` = server | warn, once per run | "Your protein's sequence will be sent to api.colabfold.com. Do not use this for confidential targets." | Own MSA file, or a private server URL | [U] |
| B2-MSA-REPEAT | `msa` = server and more than 1 ligand | bug | The adapter writes each ligand to its own output folder, and Boltz keeps the MSA inside that folder, so the server is queried again for every ligand [S][U] | Fetch once and pass the file | [S][U] |
| B2-CHAINS | receptor PDB has more than 1 protein chain | warn | "Only one chain (the first, or the one you chose) is modelled. If the pocket is formed by two chains (thesis target: two chains of 491 residues), the prediction will not contain it." | Fold both chains (needs a code change) or use docking | [S] |
| B2-NUMBERING | `pocket_residues` given | warn | "Residue numbers are positions in the modelled sequence, not PDB numbers." Show the mapping | Convert | [S] |
| B2-UNKNOWN-RES | sequence contains `X` | warn | "Non-standard residues in the sequence were replaced by X." | Edit sequence | [S] |
| B2-NOT-DOCKING | always | info | "Boltz-2 predicts the complex from scratch. Your box is not used. Check where the ligand landed." Compute the ligand's distance to the box centre and flag poses outside | | [S] |
| B2-SCORE-MEANING | `primary_score` = affinity value | info | "This number only ranks molecules that already bind. Use the binder probability to separate binders from non-binders." | | [U] |
| B2-NONPROTEIN | target is RNA, DNA or a cofactor | warn | "Output is unreliable for non-protein targets." | | [U] |
| B2-GPU-MEM | protein length above the card's capacity (calibrate; 8 GB cards may fail near 500 residues) | warn | "This protein may not fit in this GPU's memory." | Remote GPU backend | [I] |
| B2-KERNELS | first run fails with a kernel or `cuequivariance` error | auto-retry | Retry with `no_kernels` and say so | | [U] |
| B2-BLACKWELL | GPU compute capability 12.0 | warn until verified | The PyTorch build installed with `boltz[cuda]` must include kernels for compute capability 12.0 (check `torch.cuda.get_arch_list()` for `sm_120`); otherwise reinstall a CUDA 12.8 build | Self-test after install | [I] |
| B2-FIRST-RUN | no weights in the cache folder | info | "The first run downloads several GB of model files." | | [U][I] |
| B2-NO-FLEX-SETTING | always | info | "Both protein and ligand are predicted; there is no rigid or flexible switch." | | [S] |

### 3.5 DynamicBind (`dynamicbind`)

Status here: not installed. [S] adapter, [U] upstream `run_single_protein_inference.py` (downloaded and read in full) and
README, [I] otherwise.

**What it is.** A diffusion model that places the ligand anywhere on the protein (blind docking) and lets the protein
move to accommodate it. There is no box. This is the engine behind DBSA.

**Needs.** A protein PDB (cleaned automatically: "remove non-standard amino acids, water molecules, or small molecules" [U],
which would delete cofactors such as FAD or NADPH from the pocket); a CSV with a column named `ligand` holding SMILES
(`ligands.csv`, row order defines the pose names `idx_N` [S]); a CUDA GPU; two conda environments (inference and relax)
and the model checkpoints (`workdir/`, about 9 GB with the environments) [S: manifest]. The pinned stack is PyTorch 2.0
with CUDA 11.7; the manifest warns it "predates the newest GPU architectures" [S]. Expect it NOT to run on this RTX 5070
(compute capability 12.0) [I].

**Mode used by Ligandry: `--hts`.** In this high-throughput mode the script embeds the protein once with ESM2, then runs
`screening.py` in batches of 5 complexes and stops: "hts complete." There is **no relaxation step and no movie** in this
mode; those live in the other branch of the script [U: source read]. So the adapter's `no_relax` and `num_workers`
parameters have no effect today, and the screening poses are un-relaxed.

**Returns.** `affinity_prediction.csv` (one row per ligand: the official affinity) and `complete_affinity_prediction.csv`
(one row per pose with `affinity` and `lddt`) in `results/<header>/` [S][U]. `affinity` is a predicted pKd-like value
(higher = stronger); `lddt` is a pose-confidence between 0 and 1 (higher = better; as a rule of thumb about 0.5 is
usable and 0.7 high [I]). The adapter's Result carries the official affinity as the score, `lddt` (best pose) and mean
lDDT as extras, and no pose file, so the interface cannot show a DynamicBind pose today [S].

#### 3.5.1 Parameters

| Key (CLI) | Label | One-sentence help | Unit | Default | Recommended (hard limit) | Speed / accuracy | Level | Group |
|---|---|---|---|---|---|---|---|---|
| `samples_per_complex` (`--samples_per_complex`) | Poses generated | How many candidate complexes the model draws per ligand. | count | 10 (script default [U]) | 5 triage, 10 standard, 20-40 thorough [I] | Time grows in proportion; more samples find better poses [I] | B | Search effort |
| `savings_per_complex` (`--savings_per_complex`) | Poses saved | How many of those poses are written out. | count | 3 in Ligandry (the DBSA setting); the script's own default is 10 and the README's docking example uses 40 [U] | 3 for screening, 10-40 for a single ligand | Output size; no relaxation cost in screening mode | A | Results |
| `inference_steps` (`--inference_steps`) | Diffusion steps | How many coordinate updates the model takes (also the movie frames). | steps | 20 | Keep 20; both upstream examples use it [U] | Time grows in proportion; the model was trained for this value [I] | A | Search effort |
| `rigid_protein` (`--rigid_protein`) | Keep the protein rigid | Do not let the protein move. | on/off | off (protein moves) | Off. Turning it on removes the point of this engine [U: the code then drops `--protein_dynamic`] | Possibly faster [I] | B | Protein flexibility |
| `no_relax` (`--no_relax`) | Skip relaxation | Skip the final physics clean-up of the structures. | on/off | off | HIDE in screening mode: it has no effect with `--hts` [U] | none (no-op) | M | Results |
| `num_workers` (`--num_workers`) | Relaxation workers | Processes used for the final clean-up. | count | 4 in Ligandry; 20 in the script | HIDE in screening mode: no effect with `--hts` [U] | none (no-op) | M | Hardware |
| `device` (`--device`) | GPU | Which graphics card to use. | index, 0-based | 0 | Show names; sets `CUDA_VISIBLE_DEVICES` [U] | | A | Hardware |
| `seed` (`--seed`) | Random seed | Makes the sampling repeatable. | integer | 42 | Fix and print | | A | Reproducibility |
| `python`, `relax_python` | Environment paths | The interpreters of the two DynamicBind environments. | path | auto-detected in the prefix | Never ask | | M | Hardware |

**Not exposed** [U]: `--movie` (not available with `--hts`), `--paper` (original paper model), `--model`, `-s` (SDF ligand input),
`--no_clean`, `--no_inference`.

#### 3.5.2 Presets (all [I])

| Preset | Values |
|---|---|
| **Fast triage** | `samples_per_complex` 5, `savings_per_complex` 1, `inference_steps` 20, protein flexible |
| **Balanced** | `samples_per_complex` 10, `savings_per_complex` 3, `inference_steps` 20, protein flexible (the DBSA configuration with the script's default sample count) |
| **Max accuracy** | `samples_per_complex` 40, `savings_per_complex` 10, `inference_steps` 20, protein flexible; for a shortlist |

Time per ligand: not measured; plan for seconds to about a minute per ligand in screening mode on a supported GPU
(`--hts` batches 5 complexes), minutes in the non-HTS docking-with-relaxation mode [I]. DBSA ran one process per ligand
and reloaded the model each time; Ligandry's batch call avoids that.

#### 3.5.3 Warnings the interface should raise (DynamicBind)

| ID | Trigger | Severity | Plain message | Suggested fix | Evidence |
|---|---|---|---|---|---|
| DB-BLIND | always | info | "No box: DynamicBind searches the whole protein. Your box is not used. Check that poses landed in your pocket." Compute each pose's distance to the box centre | | [U] |
| DB-FLEX-STATEMENT | always | info | "The protein is allowed to move" or, with the switch, "The protein is rigid." | | [U] |
| DB-NO-RELAX | screening mode | info | "Poses are not relaxed in screening mode." Do not show relaxation controls | | [U] |
| DB-BLACKWELL | GPU compute capability above 9.0 | block until verified | "DynamicBind's PyTorch 2.0 / CUDA 11.7 stack has no kernels for this GPU generation." | Remote GPU backend or the container image | [S] |
| DB-CLEANING | receptor has waters, cofactors or ligands | warn | "DynamicBind removes waters and small molecules, including cofactors (FAD, NADPH) that shape the pocket." List what will be removed | | [U] |
| DB-POSES-LOST | always today | bug | The adapter returns scores but no pose files; the viewer has nothing to show | Collect the pose SDF/PDB files | [S] |
| DB-SCORE-DIR | consensus | info | "Higher affinity is better here (the opposite of docking energies)." The old `dbsa-legacy` preset inverts it on purpose and ranks the weakest binders first | | [S] |
| DB-BATCH | `batch_size` 500 | warn | One process per batch: no progress and no pause for the whole batch | Smaller batches | [S] |
| DB-GPU-MEM | protein size above the card's memory | warn | ESM2 (650M parameters) plus the diffusion model; calibrate | | [I] |
| DB-LIGAND-INPUT | ligand without SMILES | skip ligand | "DynamicBind needs a SMILES; none could be made." | | [S] |

---

## 4. Cross-engine warnings

Engine-specific warnings are in 3.1.4, 3.2.4, 3.3.3, 3.4.3 and 3.5.3. These apply across engines. Every warning should
state what is wrong, what it will cost, and give a one-click fix where one exists.

### 4.1 Ligand level

| ID | Trigger | Severity | Plain message | Evidence |
|---|---|---|---|---|
| X-LIG-RIGID | torsions 0 but RDKit rotatable bonds above 0, for a docking engine | error, needs confirmation | "Docked as a rigid body although it has N rotatable bonds." Must also fire for user-supplied PDBQT files (a VS_UI `obabel -xr` leftover) | [V by owner] |
| X-LIG-FROZEN | any bond frozen by amide rule, macrocycle choice or SMARTS | info | "N rotatable bonds are frozen: 4 amide, 3 by your rule." | [S] |
| X-LIG-STARTING-SHAPE | always | info | "Ring shapes, cis/trans amides and stereochemistry stay as in the starting 3D shape." | [S] |
| X-LIG-PROTONATION | acid or basic amine drawn neutral | warn | "Docked in the charge state you gave: neutral." | [S] |
| X-LIG-PREP-FAILED | SMILES invalid or 3D failed | per-ligand error, only for engines that need the file | "Could not build this molecule: invalid SMILES." One bad ligand never stops the run [V: e2e test] | [S] |
| X-LIG-ATOMTYPE | atom types outside the default map set (halogens, B, Si) | info | "Extra maps are built for F, Cl, Br, B..." (they are: the grid step adds the library's types) | [S] |

### 4.2 Receptor level

| ID | Trigger | Severity | Plain message | Evidence |
|---|---|---|---|---|
| X-REC-RIGID | AutoDock-GPU, Vina-GPU, GNINA without flexible residues | info, always visible in the run summary | "The protein is held rigid at this one structure." | [S] |
| X-REC-HYDROGENS | no hydrogens in the file | info | "Hydrogens added at pH 7.4 (PDB2PQR/PROPKA)." | [S] |
| X-REC-NONPROTEIN | HETATM groups or waters present | warn | List them and what each engine does (DynamicBind removes them, section 3.5) | [U][I] |
| X-REC-CHAINS | more than 1 chain | info per engine | Boltz-2 models one chain only; the others use all chains | [S] |
| X-REC-GAPS | gaps in residue numbering near the box | warn | "Residues X-Y are missing in your file." | [I] |

### 4.3 Run level

| ID | Trigger | Severity | Plain message | Evidence |
|---|---|---|---|---|
| X-STOCHASTIC | any docking engine | info | "Docking is random. The same ligand can move about 1 kcal/mol between seeds at 20 runs (more for flexible ligands: up to 2.3 kcal/mol measured for a 26-torsion peptide)." Show a seed spread where available | [V] |
| X-NO-CONTROL | no control ligand in the library | suggest | "Add a known binder or a known decoy to judge the scores." Offer redocking of the co-crystal ligand first; a top pose within 2 A RMSD means the box and effort are adequate [I: standard practice] | [I] |
| X-SCORES-NOT-COMPARABLE | consensus over engines | info | AutoDock4 (kcal/mol), Vina (kcal/mol), GNINA (kcal/mol, pK-like), Boltz-2 (probability, log10 IC50), DynamicBind (pKd-like) are different scales; consensus ranks after normalising | [S: `consensus.py`] |
| X-BOX-SEMANTICS | Boltz-2 or DynamicBind in the run | info | They do not use the box; their poses are checked against it afterwards | [U] |
| X-ETA | before launch | info | Show an estimate per engine from the tables above, marked "estimate" until the first batch reports a real rate | [V][I] |
| X-BATCH-ETA | AutoDock-GPU or DynamicBind | info | Progress moves per batch, not per ligand; choose batches of 2-5 minutes | [S][V] |
| X-ENGINE-HEALTH | engine installed but cannot start (missing library, wrong GPU generation) | block that engine only | One message with the reason instead of one failure per ligand (this exists today as the health probe) | [S] |

---

## 5. Gaps and defects found (ranked by how much they hurt a user)

Each item was found by reading code and, where marked [V], reproducing it with the real engines. None was fixed here.

1. **GNINA `cnn_scoring` menu is wrong.** `CNN_MODES` lists `metrics_rescore` and `metrics_refinement`; GNINA 1.3.3 accepts
   `metrorescore` and `metrorefine` and exits with "the argument for option '--cnn_scoring' is invalid" for the others
   [V]. Two of the six menu entries can never work. (`ligandry/engines/gnina.py`)
2. **Macrocycles take down the whole AutoDock-GPU engine.** Meeko opens large rings with glue atoms typed `CG0` and
   `G0`; `pdbqt_atom_types` hands those to AutoGrid4 as ligand types, which fails with "unknown ligand atom type CG0",
   so `prepare_inputs` marks AutoDock-GPU as failed for every ligand in the library [V: a 9-membered cyclic tripeptide
   in a 31-ligand batch]. AutoDock-GPU itself docks the same ligand (11 torsions, best -3.33 kcal/mol) when `CG*` and `G*`
   are left out of the map list: it uses the `C` map for `CG` and ignores `G` [V]. (`ligandry/prep/grid.py`,
   `stage.py`)
3. **DLG parser misses positive energies.** The cluster-row pattern `(-?\d+\.\d+)` does not accept the `+` sign AutoDock
   prints (`+0.71`), so a ligand whose best energy is above 0 gets zero clusters, `n_clusters` 0 and `top_cluster_size`
   1 [V]. The best energy is still right (it falls back to the per-run energies). (`ligandry/dlg.py`)
4. **AutoDock-GPU reports setup failures with exit code 0.** A 59-torsion ligand printed "Error: Ligand includes too many
   rotatable bonds (more than 57)" and exited 0 [V]; the adapter then reports only "no DLG produced for X". Capture the
   `Error:` lines of the log into the per-ligand error. (`ligandry/engines/autodock_gpu.py`)
5. **`lsmet` and heuristics conflict.** `sd`, `fire` (and `adam`, which is not in the list) with heuristics on abort the whole
   batch with exit 255 [V]. Switch heuristics off and set `nev` automatically, and label these "refine only".
6. **Box and spacing limits are not validated up front.** The API accepts `grid_spacing` up to 2.0; AutoDock-GPU refuses
   above 1.0 [V]. A box above about 95 A at 0.375 spacing builds maps (minutes) that AutoDock-GPU then rejects ("Each
   dimension of the grid must be below 256") [V]. Vina-GPU limits (100 or 70 A) are likewise unchecked [U].
7. **The torsion limit is 57, not 32, in this build.** The owner's brief says AutoDock-GPU stops at 32 torsions. The v1.6
   source built here sets `MAX_NUM_OF_ROTBONDS` to 57 and `MAX_NUM_OF_ATOMS` to 256; a 37- and a 39-torsion ligand ran,
   and a 59-torsion one was refused with "more than 57" [S][V]. 32 is the limit of the v1.5 line [I]. Read the limit
   from the installed build (or the manifest) instead of hard-coding either number. The practical quality limit is much
   lower (see 3.1).
8. **Batch granularity hides progress.** `batch_size` is 500 for batch engines, and results, progress, pause and stop
   resolve only between batches. At 60 s per peptide a batch is 8 hours [V timing][S]. Size batches by estimated duration.
9. **Boltz-2 adapter.** One process per ligand (model reloaded every time; upstream accepts a directory of YAML files in
   one process); the MSA server is queried again for every ligand because each ligand has its own output folder; only one
   chain is folded; `pocket_residues` are sequence positions, not PDB numbers; `diffusion_samples` above 1 is read only
   as `model_0`. [S][U]
10. **DynamicBind adapter.** `no_relax` and `num_workers` do nothing in `--hts` mode; default `savings_per_complex` is 3 (DBSA) while
    the script's is 10 and the README's docking example 40; `num_workers` default 4 vs the script's 20; no pose files are
    collected; no box is used and the result is not checked against the user's pocket. [S][U]
11. **Vina-GPU adapter.** `opencl_binary_path` is blank by default although upstream gives no default; `thread` defaults to 8000
    for all variants while QuickVina2-GPU's own default is 5000; one process per ligand although `--ligand_directory`
    batching exists; no OpenCL on this host, so nothing about it could be run. [S][U][V]
12. **Flexible receptors are not supported end to end.** `prepare_receptor` never calls Meeko's `-f/--flexres` (it writes
    `<name>_rigid.pdbqt` and `<name>_flex.pdbqt`; `mk_prepare_receptor.py --help` [V]); the AutoDock-GPU `flexres` parameter
    takes a file path but the maps are built from the full receptor, so a user-supplied flexible-residue file would be
    counted twice. GNINA's `flexdist` works [V] but `--out_flex` is not passed, so the moved side chains are discarded.
    The interface cannot honestly offer "flexible residues" until both are fixed; until then it must say "rigid".
13. **GNINA overhead and pose choice.** One process per ligand costs about 5 s of fixed work on a 15k-atom receptor; five
    ligands in one process were 33 percent faster [V]. The reported pose is the best Vina score, not GNINA's top
    CNN pose [V]. No torsion count is available from GNINA [V].
14. **Flexibility settings are hard-wired and user PDBQT files are not audited.** Meeko runs with defaults only; the RDKit rotatable-bond
    count needed for the "docked rigid" check is not computed; `PrepResult.torsions` is filled only for ligands Ligandry
    prepared, so a library of PDBQT files with 0 torsions would dock silently as rigid bodies. [S]
15. **Engine log warnings are thrown away.** AutoDock-GPU's "set number of evals is X% of the uncapped heuristics
    estimate" and "AutoStop will not stop before ..." lines are the best per-ligand convergence signal and are not
    surfaced [V].
16. **Health probe cannot catch a wrong-generation GPU binary.** `--version` starts fine on a binary compiled for a
    different compute capability; the failure appears at the first kernel launch. Add a one-second self-test docking to
    `doctor` and to the install step [I].
17. **Ligand protonation and non-protein receptor groups.** Ligands are docked in the state written; no pH-based
    protonation exists for them; how cofactors and metals in the receptor survive PDB2PQR and Meeko is untested. [S][I]

---

## Appendix A. Measurement log

All runs on the host in section 0. Ligand set "31 drug-like": aspirin, ibuprofen, caffeine, paracetamol, imipramine,
melatonin, propranolol, salicylic acid, tolbutamide, procainamide, donepezil, salbutamol, a hydroxyzine-like amine,
sildenafil, an aminoantipyrine, a sulfonamide benzamide, a thiazole acid, a theophylline analogue, a nifedipine analogue,
an amide acid, nicotinamide, bortezomib, an imatinib-like amide, a trimethoxybenzoyl piperidine, a morpholine amide,
serotonin, palmitic acid, palmitoylethanolamide, a cyclic tripeptide, nicotine, butylparaben. Torsions sorted: 0, 0, 1, 1,
2, 2, 3, 4, 4, 4, 4, 4, 5, 5, 5, 6, 6, 6, 6, 7, 7, 7, 7, 7, 8, 8, 8, 9, 11, 15, 17. Prepared with Ligandry's own
`prepare_ligands` (Meeko 0.8, RDKit ETKDGv3 + MMFF94); AutoDock-GPU driven through Ligandry's own
`prepare_batch` / `build_batch_command`; scratch files only, `~/.ligandry` used read-only.

### A.1 AutoDock-GPU parameter sweep (81-atom fragment, 30 A box, 31 ligands, seed 1, one batch each)

Reference for accuracy: `nrun` 100. "Worse" counts ligands whose best energy is more than 0.5 kcal/mol above the reference.

| Setting | s/ligand | Mean energy minus reference | Ligands worse | Worst ligand |
|---|---|---|---|---|
| `nrun` 5 | 0.45 | +0.11 | 10 % | +0.95 |
| `nrun` 20 (default) | 0.90 | +0.07 | 13 % | +0.80 |
| `nrun` 50 | 1.45 | +0.04 | 6 % | +0.73 |
| `nrun` 100 (reference) | 1.99 | 0 | | |
| `nrun` 20, `lsmet` sw | 1.94 | +0.18 | 10 % | +0.74 |
| `nrun` 20, autostop off | 1.58 | +0.00 | 6 % | +0.65 |
| `nrun` 20, heuristics off, `nev` 2.5M | 1.02 | +0.03 | 6 % | +0.75 |
| `nrun` 20, `nev` 500,000 | 0.48 | +0.10 | 10 % | +0.83 |
| `nrun` 20, `psize` 300 | 1.29 | +0.06 | 6 % | +0.67 |
| `nrun` 20, `lsit` 100 | 0.64 | +0.08 | 6 % | +0.83 |
| `nrun` 20, `lsmet` sd, heuristics off | 0.15 | mean energy -1.76 vs -4.41 | | |
| `nrun` 20, `lsmet` fire, heuristics off | 0.14 | mean energy -1.87 vs -4.41 | | |

Seed spread (range over 3 seeds, mean over ligands): `nrun` 20: 0.15 (max 1.03), 0.45 for ligands with 9 or more
torsions; `nrun` 5: 0.20 (max 1.08), 0.71 for 9 or more torsions.

### A.2 Maps and box size

Fragment receptor (27 ligands with default atom types): box 14, 22.5, 30, 45, 60, 90 A gave AutoGrid 0.3, 0.4, 0.6, 1.7,
3.7, 12.2 s, maps 4, 13, 24, 55, 114, 353 MB, AutoDock-GPU 0.40, 0.74, 0.83, 0.96, 1.00, 1.34 s per ligand. The real receptor
table is in 2.2.1. Limits probed: 96 A and 100 A at 0.375 refused by AutoDock-GPU; 60 A at spacing 1.0 accepted; spacing 1.5
refused ("Grid spacing is larger than 1 A").

### A.3 Presets on the real receptor (31 drug-like ligands, thesis box, seeds 1-3)

| Preset | s/ligand | Mean energy | Mean difference vs Max | Seed-to-seed spread (mean, max) |
|---|---|---|---|---|
| Fast triage (`nrun` 10, `nev` 1M, `lsit` 100) | 0.33-0.36 | -6.05 / -6.19 / -6.14 (seeds 1-3) | +0.20 | 0.25, 0.84 |
| Balanced (`nrun` 50) | 1.38-1.50 | -6.28 / -6.31 / -6.31 | -0.03 | 0.11, 0.68 |
| Engine default (`nrun` 20) | 0.93-0.95 | -6.27 / -6.26 / -6.28 | -0.02 | 0.17, 0.99 |
| Max (`nrun` 200, `heurmax` 50M, `stopstd` 0.05), seed 1 | 2.17 | -6.24 | reference | n/a |

### A.4 Single ligands and peptides: see 3.1.3. Heuristic budget formula: reproduced exactly for 5, 13, 17, 27 and 37 torsions
(1,132,076; 4,468,667; 7,445,389; 11,368,059; 11,932,588 evaluations per run at 20 runs), which is why the table in
3.1 is [S] and not an extrapolation.

### A.5 GNINA

Fragment receptor, one ligand, box 14 A unless stated: `none` 3.0 s; `rescore` 5.7 s (later repeats 3.6-4.4 s); `rescore` with
`cnn fast` 4.1 s; exhaustiveness 32 12.7 s; `refinement` 367 s (exit 0); `metrorescore` still running after 306 s;
`metrics_rescore` exit 1 after 0.9 s with a usage dump; box 14, 22, 30, 45, 60 A all 3.6-4.4 s; `--cpu 1` 14.7 s, `--cpu 4`
5.1 s; `--no_gpu` 93.5 s (exit 0; 16-30 times slower than the GPU runs of the same job); GPU use confirmed with
`nvidia-smi` during a run (about 230 MB more memory, 64 percent utilisation); five ligands in one process 30.7 s. Real receptor, three to five ligands, thesis box: defaults 9.8 s mean (6.7-14.8);
`none` 6.8 s; exhaustiveness 4 with 3 modes 5.2 s; exhaustiveness 4 with `cnn fast` 4.3 s; exhaustiveness 32 16.5 s;
exhaustiveness 64 12.2 s; five ligands in one process 33.2 s in total; process overhead proxy (exhaustiveness 1, one mode,
no CNN) 4.8 s; `flexdist` 3.5 A with reference ligand: 3 residues (B:18, B:109, B:110), 14.2 s; 5.0 A: 9 residues, 64.4 s.
Best Vina energies at exhaustiveness 8 vs 64 for benznidazole, imipramine, donepezil: -6.29 vs -7.17, -6.06 vs -6.52,
-7.40 vs -7.40. Run-to-run timing noise is about 40 percent at these settings.

### A.6 Not measured (and why)

Vina-GPU (no OpenCL on this host), Boltz-2 and DynamicBind (not installed). All their times and several of their values
are [I]; the first task for whoever installs them is to run the measurements in 3.3-3.5 and replace the estimates.

---

## Appendix B. Parameter checklist for the schema-driven form

Fields the form generator needs beyond JSON Schema's `type/default/minimum/maximum`, so that no documentation is
needed: `label`, `help` (one sentence), `unit`, `level` (basic, advanced, managed), `group`, `presets` (a map from
preset name to values, with a measured or estimated time per ligand and an evidence tag), `recommended` (a range shown
as a marker on the control, separate from the hard limit), `warnings` (rules over the whole parameter set and the
ligand audit, with the IDs used in this document), `requires` (for example `flexdist` needs `flexdist_ligand`; `sd`
needs heuristics off), and `engine_default` (so "reset" restores the engine's own value, which can differ from
Ligandry's: `gbest`, `thread`, `savings_per_complex`, `num_workers`).
