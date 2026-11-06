# Engine parameters, presets, inputs/outputs and UI warnings

Research notes for the Ligandry interface designers. First written 2026-10-13 against the uncommitted working tree in
`/home/aleff/vs/Ligandry`; **revised 2026-10-25** against the tree of that day (same host, same engines). No code was
changed in either pass; every experiment ran in a scratch directory with the real engines in `~/.ligandry` used
read-only, and every test run used a temporary `LIGANDRY_HOME` / `LIGANDRY_DATA`.

The two owner directives that drive everything below:

1. The interface must need no documentation. Every control carries a plain label, a one-sentence help, a unit and a
   safe default, and the interface says in plain words what it is about to do.
2. A small molecule must never be docked as a rigid body unless the user chose that, knowingly. The user must see,
   per ligand and per engine, how many torsions are free, which bonds were frozen and why, and whether the receptor
   moves.

**What changed between the two editions (read this if you knew the first one).** Section numbers, warning ids and the
measured tables are unchanged, because the code cites them (`engines/presets.py`, `rules.py`, `autodock_gpu.py`,
`gnina.py`, `pocket.py`, `plan/limits.py` all name sections of this file). What is new: section 0.1 maps every
statement here to the module that now consumes it; the parameter tables carry the exact `level` and `group` that
`ligandry/engines/annotations.py` ships, the engine default `Reset` restores, the rule ids each control takes part in,
and the catalogue id the label text must be stored under; GNINA's input-file rule (SDF by default, the audited PDBQT
when flexibility settings differ) is written down with its consequences; the per-engine "honours" matrix of UX_SPEC
5.8 is here; every warning table has a **Status** column (implemented where, or still open); section 5 keeps its 17
numbered defects with a status line each and adds the defects found on 2026-10-25, the largest being that the message
catalogue the annotations depend on has no parameter entries at all (5.18). Appendix A.7 is the 2026-10-25 log.

## Twelve things the design must respect

1. **Flexibility is a visible, per-ligand fact, never a hidden default.** AutoDock-GPU, Vina-GPU and GNINA all search the
   ligand's free torsions; Ligandry's Meeko preparation keeps them (the torsion count in the PDBQT matched the count
   AutoDock-GPU reported for the same ligand: 5 and 13 torsions in two test molecules [V]; the DLG header equalled the
   `BRANCH` count in all nine cases of flexibility.md 4.8). The interface shows "N of M rotatable bonds free, K frozen
   (why)" for every ligand and blocks any ligand that would be docked with 0 torsions despite having rotatable bonds,
   including PDBQT files supplied by the user (section 2.3.1). *2026-10-25: the audit exists (`prep/meeko_worker.py`),
   the intake audit of supplied files exists (`prep/ligands.py`), the `RIGID_BODY` flag is a blocking Decision in the
   planner [S].*
2. **The torsion count predicts both cost and reliability for AutoDock-GPU, far more than any slider.** Drug-like
   ligands (up to 8 torsions) take 0.3-2 s and agree between seeds; 16-26 torsions (a tetrapeptide already has 23) take
   6-120 s; scores moved 0.3-2.3 kcal/mol between seeds at 20 runs and still 0.5-1.9 at 100 runs [V]. Presets must scale
   effort with torsions, and the interface must show a convergence badge per ligand (section 3.1). *2026-10-25: presets
   expand into free-bond buckets (`engines/presets.py`), the runner batches by bucket, and the engine's budget warning
   becomes the per-ligand notice `ADG-BUDGET-CAP` (`autodock_gpu.BatchLog`) [S].*
3. **The hard limit is 57 torsions and 256 atoms in this build, not 32** [S][V]. The quality limit is about 25.
   *2026-10-25: the limit is no longer a constant anywhere: `plan/limits.py` probes the installed binary (N and N+1
   torsions and atoms, about a second), falls back to the source headers, then to a table marked unverified; the card
   shows the number with its date [S].*
4. **The protein is rigid in AutoDock-GPU, Vina-GPU and GNINA unless flexible residues are set up, and setting them up
   does not work end to end yet** (section 5, item 12). Say "The protein is held rigid" in every run summary for those
   engines. DynamicBind moves the protein by default; Boltz-2 predicts it. *2026-10-25: the flexible-residue controls are
   annotated `visible_if: capability receptor_flex` and stay hidden; the sentences are final copy in `plan/copy.py`.*
5. **Box size is a decision with a price and engine-specific ceilings**: AutoDock-GPU about 95 Å, Vina-GPU 100 Å or
   70 Å, GNINA none found. A 90 Å box took 203 s and 711 MB of maps on the real receptor and gave energies 0.7 kcal/mol
   better than the pocket box because ligands found other sites [V]. Never rank across box sizes silently. *2026-10-25:
   `pocket.py` turns the 2.2.1 table into a cost model and the box checks `ADG-BOX-MAX`, `ADG-BOX-BIG`, `ADG-SPACING`,
   `VG-BOX`, `BOX-BURIED`, `BOX-CENTRE`, `BOX-REF-IN`, `ADG-BOX-SMALL` [S].*
6. **Boltz-2 and DynamicBind do not use the box.** The interface must check their poses against the user's pocket after
   the fact and say so (`B2-NOT-DOCKING`, `DB-BLIND` are in the plan catalogue; the after-the-fact check is not written).
7. **Scores are not one scale.** Each engine's score has its own unit and direction (section 1); GNINA reports four
   numbers and Ligandry picks the pose by Vina score, not by GNINA's own ranking (`GN-RANK`, an always-on card notice).
8. **Time estimates exist for AutoDock-GPU and GNINA from measurements; the other three have none.** Every estimate
   carries an evidence tag (`measured_here`, `your_history`, `engine_docs`, `estimate`, `unverified`; `engines/evidence.py`);
   Vina-GPU, Boltz-2 and DynamicBind show "No estimate yet" and the chip `Not verified`, never a plausible number.
9. **Slow modes need a price tag, not a hiding place.** GNINA `refinement` was 64 times slower than the default here
   (upstream says 10 times); `rules.gn_cnn_slow` projects the duration for the library before the user ticks it.
10. **This host cannot run Vina-GPU at all (no OpenCL on WSL2), and DynamicBind's old PyTorch is blocked on
    Blackwell by owner decision OD5.** The interface needs an honest "unavailable here" path (`VG-NO-OPENCL`,
    `DB-BLACKWELL` are blockers in `rules.py`) and a real self-test per engine (`engines/selftest.py`: a docking of
    benznidazole, not `--version`), because file presence proves nothing about kernels.
11. **Of the five defects that would have broken the interface's promises, four are fixed and one is enforced by a
    rule** (section 5 items 1 to 5): the GNINA CNN menu now lists the real names; macrocycle glue types are kept out of
    the AutoGrid map list; the engine's `Error:` lines are captured per ligand; the DLG parser accepts `+0.71`; the
    `lsmet`/heuristics clash is a blocker with a one-click fix. **One new defect replaces them in severity: the message
    catalogue has no entry for any engine parameter, so `schema()` and `describe()` raise today (5.18) [V2].**
12. **Basic means one preset, one effort control, one box, one receptor, one library.** Everything else is Advanced;
    anything Ligandry decides itself (maps file, output formats, interpreter paths, kernel folder, Boltz alignment cache)
    is Managed and shown read-only in the "what will happen" summary.

## 0. How to read these notes

**Evidence tags** (used on every non-obvious statement):

| Tag | Meaning |
|---|---|
| **[V]** | Verified by running it on this host on 2026-10-13. The numbers are in Appendix A. |
| **[V2]** | Verified by running it on this host on 2026-10-25 (`autodock_gpu -h`, `gnina --help`, both `--version`s, the test suite, the catalogue probe). Appendix A.7. |
| **[S]** | Read from the installed binary's `--help`, from the AutoDock-GPU v1.6 source built into `~/.ligandry/components/autodock-gpu/src`, or from Ligandry's own code as of 2026-10-25. |
| **[U]** | Read from upstream documentation or source fetched from GitHub on 2026-10-13 (Vina-GPU-2.1 README, Boltz `docs/prediction.md` and `src/boltz/main.py`, DynamicBind `run_single_protein_inference.py` and README, GNINA README). Not run here. |
| **[I]** | Inferred or recalled from general knowledge. Not checked. Treat it as a hypothesis to calibrate on a real install before showing it to a user as fact. |

**Level** column in parameter tables: **B** = Basic (visible by default), **A** = Advanced (behind "Fine-tuning"),
**M** = Managed (Ligandry sets it; never ask the user, but show it read-only in the "what will happen" summary so
nothing is hidden). These are the three values `annotations.py` allows (`LEVELS`).

**Group** column: one of the seven groups of UX_SPEC 10.7 that `annotations.GROUPS` allows: Search effort, Search
region, Scoring, Protein, Hardware, Reproducibility, Results. (The first edition used finer groups such as "Inputs",
"Protein flexibility", "Affinity", "Mode"; the code collapsed them to seven and the tables below follow the code.)

**Host used for every [V]/[V2] number**: WSL2, Ubuntu 24.04, RTX 5070 Laptop GPU (8 GB, compute capability 12.0,
Blackwell), 24 CPUs, 20 GB RAM. Two receptors: the 81-atom `tests/data/receptor_fragment.pdbqt` (fast, not a real pocket)
and the real trypanothione reductase `VS_UI/sample_data/tr.pdb` (14,938 atoms, 9,138 in the PDBQT), thesis box centre
(58.99, 58.47, 49.19), size 30 x 26.25 x 26.25 Å. Timings are wall-clock for the whole process (start-up included),
one run per setting, GPU otherwise idle, so treat them as plus or minus 15 percent. Installed versions on 2026-10-25:
`AutoDock-GPU version: v1.6` reporting `Cuda device: NVIDIA GeForce RTX 5070 Laptop GPU`; `gnina v1.3.3 master:6fe1ce2
Built Jun 30 2026` [V2].

**Not runnable here, therefore [U]/[I] only**: Vina-GPU (this WSL2 host has no OpenCL runtime at all: no
`/etc/OpenCL/vendors`, no `libOpenCL`, no `clinfo`; NVIDIA's WSL2 driver exposes CUDA only [V]), Boltz-2 and DynamicBind
(not installed; `~/.ligandry/components` holds autodock-gpu, autogrid4, core, cuda-runtime, gnina, openbabel,
rdkit-meeko [V2]).

### 0.1 Where each kind of statement in these notes lands in the code (2026-10-25)

Designers do not need to read the modules; this table says which module owns which fact, so a change request goes to
the right place and so nobody copies a number into a page (law L2: no page holds an engine fact).

| Statement here | Owner in code | Served as |
|---|---|---|
| Parameter label, one-sentence help, unit, cost hint, option labels (3.x.1 tables) | the message catalogue, ids `engines.<short>.param.<key>.label`, `.help`, `.unit`, `.cost`, `.option.<value>`; `<short>` is `adg`, `gn`, `vg`, `b2`, `db` (`annotations.SHORT`) | `GET /api/engines/{id}/schema`, `x-ligandry` per property |
| Level, group, recommended band, engine default, cross-field rules, warning ids, `cost` flag, `ignored`, `index_base`, `slow_values`, `decision`, `visible_if` | `ligandry/engines/annotations.py` (`ANNOTATIONS`), one dict per engine; `annotate()` raises when a schema property has no entry | same |
| Default values and hard limits (`minimum`, `maximum`, `enum`) | each adapter's `schema()` (`autodock_gpu.py`, `gnina.py`, `vina_gpu.py`, `boltz2.py`, `dynamicbind.py`) | same (plain JSON Schema) |
| Presets and their buckets, time per molecule, evidence (3.x.2) | `ligandry/engines/presets.py` (`PRESETS`); a second, older copy in `ligandry/plan/presets.py` (see 5.19) | card `presets[]`, `x-ligandry.presets` per property |
| Rules on settings and the notices they raise (3.x.4, 4) | `ligandry/engines/rules.py` (`RULES`, `ALWAYS`), with sentences from the catalogue `plan.<code>.*` and `engines.<code>.*` | `POST /api/plan` notices; card `notices[]` |
| Box checks and the map cost model (2.2) | `ligandry/pocket.py` (`check_box`, `TR_MEASUREMENTS`, `FALLBACK_LIMITS`), `ligandry/plan/plan.py` | `POST /api/receptors/{id}/box/check`, plan notices |
| Torsion/atom/atom-type limits (3.1) | `ligandry/plan/limits.py` (probe, headers, table) stored under `<data>/engines/<id>/limits.json` | card `limits`, `POST /api/engines/{id}/probe-limits` |
| Card sentences ("The protein is held rigid", score definitions) | catalogue `engines.<short>.card.*`, `engines.<short>.score.<id>.*`; the plan's final copy in `ligandry/plan/copy.py` (`ENGINE_SENTENCES`, `NOT_SAMPLED`, `FLAGS`, `REASONS`) | `GET /api/engines`, plan `engines[].protein/molecules` |
| What an engine does with a flexibility request (honours matrix, section 1) | `Engine.HONOURS` in each adapter, `plan/plan.py` `HONOURS` by file read | card `honours`, plan `engines[].honours` |
| Which prepared file an engine reads | `Engine.input_file_for()` (GNINA overrides it), `prep/stage.engine_file_formats()` | card `reads_file`, plan `engines[].reads_file` and `count_basis` |
| Self-test, health, limits records | `engines/selftest.py`, `engines/health.py`, `engines/records.py` under `<data>/engines/<id>/` | card `state`, `selftest`, `health` |
| Engine stdout facts (refusals, budget warnings, per-job time) | `engines/adg_log.py` (patterns), `autodock_gpu.BatchLog` (incremental reader) | per-ligand error text, `ADG-BUDGET-CAP`, `engine.progress` events |

**State of that plumbing on 2026-10-25 [V2].** The catalogue loader `ligandry/messages/__init__.py` reads
`ligandry/messages/<domain>.json` for the seven domains; the only JSON catalogue files in the tree are in
`apps/web/messages/` (engines 4 KB, errors, flex, install, plan, results, ui), and `git ls-files ligandry/messages` lists
only `__init__.py`. `engines.json` holds 56 keys: five card blocks (`engines.ad.card.*`, note `ad` not `adg`, with
`description/protein/molecule/reads/score`, whereas `describe.card_copy` asks for `engines.adg.card.what/protein/molecule`),
names, states, and seven notice codes. **It holds no `engines.<short>.param.*`, `.honours.*`, `.score.*`,
`.preset.*`, `.devices` or `.reads_file.*` entries.** Consequently `REGISTRY["gnina"].schema()` and
`build_card(REGISTRY["autodock-gpu"], ...)` both raise `FileNotFoundError` today, and with the files in place they would
raise `KeyError` on the first parameter. Section 5.18 has the detail; Appendix B lists every id that needs text, and the
tables in section 3 are written so the text can be lifted into them.

---

## 1. The five engines at a glance

| | AutoDock-GPU 1.6 | Vina-GPU 2.1 | GNINA 1.3.3 | Boltz-2 | DynamicBind |
|---|---|---|---|---|---|
| What it is | Genetic-algorithm docking, AutoDock4 force field, maps precomputed | Vina empirical scoring, OpenCL GPU search | Vina-style docking plus CNN rescoring | Co-folding with a binding-affinity head (no docking) | Diffusion docking that also moves the protein |
| Ligand input (what Ligandry hands over) | PDBQT with torsion tree (Meeko) | PDBQT with torsion tree (Meeko) | 3D SDF with hydrogens by default; the audited PDBQT when flexibility settings differ from plain defaults, when a molecule has its own settings, or when the user asks (`reads_file`); the SDF again for a molecule whose large ring was opened, because GNINA rejects the glue atoms [S][V] | SMILES only | SMILES only (CSV column `ligand`) |
| Receptor input | AutoGrid4 maps built from the receptor PDBQT | Receptor PDBQT | PDB or PDBQT as given | Protein sequence of ONE chain plus an MSA | PDB (cleaned by the engine itself) |
| Box | Required (it defines the maps) | Required | Explicit box, or box from a reference ligand | None (optional soft pocket hint) | None (blind docking) |
| Primary score (`Result.score`) | Estimated free energy of binding, kcal/mol, lower is better; includes 0.2983 kcal/mol per free bond [V] | Vina score, kcal/mol, lower is better | `minimizedAffinity` kcal/mol (lower better); plus CNNscore (0-1), CNNaffinity (pK, higher better), CNN_VS, CNNaffinity_variance | Binder probability 0-1 (higher better) or log10 IC50 in µM (lower better) | Predicted affinity (pKd-like, higher better); pose confidence lDDT 0-1 |
| Ligand flexible? | Yes, free torsions from the PDBQT [V] | Yes, from the PDBQT [U] | Yes; from the SDF it decides its own rotors (amides and rings rigid) and prints no count; from the PDBQT it honours the tree [V] | Generated, not a setting | Generated, not a setting |
| Receptor flexible? | No (rigid), unless flexible residues are set up [S] | No | No, unless `flexdist`/`flexres` [V] | Predicted jointly | Yes by default [U] |
| Poses returned | Up to `nrun` poses, clustered; best saved as `<name>-best.pdbqt` [V] | Up to `num_modes` poses in `<name>_out.pdbqt` [U] | Up to `num_modes` poses in `<name>.sdf.gz` [V]; moved side chains in `<name>_flex.pdb` when flexible residues are on [S] | Complex `*_model_0.pdb` plus confidence and affinity JSON | None collected by the adapter (`DB-POSES-LOST`) [S] |
| Hardware | CUDA or OpenCL | OpenCL only | CUDA (CPU possible, 20-30x slower) | CUDA | CUDA with a pinned old PyTorch; blocked on Blackwell (OD5) |
| Time per ligand on this host | 0.3-2 s drug-like batch; 20-100+ s for 23-39 torsions [V] | none shown (never run) | 4-15 s [V] | none shown (never run) | none shown (never run) |
| Runs in Ligandry as | Batch (one process, maps loaded once), batches sized to about 3 min and grouped by free-bond bucket | One process per ligand | One process per ligand | One process per ligand | Batch (one process per batch) |
| Device index | `--devnum`, counts from 1; `all` spreads over every GPU [S] | n/a (OpenCL picks) | `--device`, from 0 | `--devices N` (a count, not an index) | `--device`, from 0 |
| Verified on a Ligandry host? | yes | **no** | yes | **no** | **no** |

### 1.1 What each engine does with a flexibility request (the honours matrix, UX_SPEC 5.8)

Values are the ones each adapter declares in `HONOURS` and the planner stores per (molecule, engine) pair [S].

| Request | AutoDock-GPU | GNINA given the PDBQT | GNINA given the SDF | Vina-GPU | Boltz-2 | DynamicBind |
|---|---|---|---|---|---|---|
| Free bonds from the prepared file | honoured (DLG header equals `BRANCH`, 9 of 9 cases [V]) | honoured (count basis "engine") | **changed**: GNINA chooses its own and prints no count; the audit's count is "estimated" | honoured [I] | not applicable | not applicable |
| Opened large ring | honoured (closure held) [V] | **changed**: GNINA rejects `CG0` (`"CG0" is not a valid AutoDock type`, exit 1) so Ligandry hands it the SDF, where the ring stays rigid [V] | changed (rigid ring) | changed [I] | not applicable | not applicable |
| Bonds you froze | honoured | honoured (a frozen bond moved 0.1 degree over 9 poses [V]) | changed | honoured [I] | not applicable | not applicable |
| Rigid body (your choice) | honoured | honoured (0.00 Å internal RMSD [V]) | changed | honoured [I] | not applicable | not applicable |
| Protein | rigid | rigid unless flexible side chains are set | rigid | rigid | predicted together with the molecule | moves (unless `rigid_protein`) |

Plain sentences the interface prints for each engine (final copy, `plan/copy.py` `ENGINE_SENTENCES` and the catalogue
`engines.*.card.*` [S]):

- AutoDock-GPU: "The protein is held rigid." / "The molecule's free bonds are searched." / "Reads: the prepared PDBQT file"
- Vina-GPU: "The protein is held rigid." / "The molecule's free bonds are searched." / "Reads: the prepared PDBQT file"
- GNINA: "The protein is held rigid (flexible side chains: none)." / "The molecule's rotatable bonds are searched; a
  neural network re-scores the poses. Given an SDF, GNINA decides which bonds rotate." / "Reads: the SDF (or the
  prepared PDBQT when settings differ from defaults)"
- Boltz-2: "The protein and the molecule are both predicted from sequence and structure." / "There is no box and no
  flexibility setting." / "Reads: SMILES"
- DynamicBind: "The protein is allowed to move." / "The molecule is placed anywhere on the protein (no box)." /
  "Reads: SMILES". With the rigid switch the protein line must read "The protein is held rigid." (not yet conditional in
  `copy.py`; see 5.10).

The sentence every docking plan also prints (`copy.NOT_SAMPLED`): "What these engines do not explore. One starting
shape per molecule. Ring shapes (chair or boat, sugar and proline puckers), cis or trans amides, E or Z double bonds,
stereocentres, tautomers and protonation stay exactly as built. The protein does not move (unless stated above). Docking
is random: the same molecule can move about 1 kcal/mol between seeds at 20 runs, and up to 2.3 was measured for a
26-bond peptide."

---

## 2. Preparation shared by the docking engines

These steps happen before any engine runs. Their settings change results as much as engine settings do. In the first
edition most were hard-wired; on 2026-10-25 the receptor has an analysis-and-Decisions flow (`targets.py`,
`prep/receptor_analysis.py`), the box has checks and a cost model (`pocket.py`), and ligand flexibility is a documented
object with an audit per molecule (`prep/meeko_worker.py`). The tables say what exists.

### 2.1 Receptor

| Key | Label | One-sentence help | Unit | Default | Recommended (hard limit) | Speed / accuracy | Level | Group |
|---|---|---|---|---|---|---|---|---|
| `receptor` | Protein structure | The .pdb, .pdbqt, .ent or .cif file of the target (gzip accepted). | file | none | `prepare_receptor` accepts `.pdb` or `.pdbqt` only; the analysis reads mmCIF through gemmi in the `rdkit-meeko` env [S] | none | B | Protein |
| `ph` | Protonation pH | The pH used to add hydrogens when your file has none. | pH | 7.4 | 6.0-8.0; the API accepts 0-14 [S] | No speed effect. Sets histidine, Asp, Glu, Lys states, so it changes electrostatics and hydrogen bonds. | A | Protein |
| `hydrogens` (derived) | Hydrogens | Whether the file already had hydrogens (kept as they are) or Ligandry added them. | text | auto | A file with under 20 percent hydrogen atoms counts as stripped and gets PDB2PQR/PROPKA (`--ff AMBER --titration-state-method propka --keep-chain --drop-water`), then Meeko `mk_prepare_receptor.py` [S] | none | B (read-only line) | Protein |
| `chains` | Chains to keep | Which protein chains are part of the target. | chain ids | all chains (`keep both chains` default verified by test) | Boltz-2 folds ONE chain whatever you keep (`B2-CHAINS`) | fewer atoms, faster maps | B | Protein |
| `waters` | Crystallographic waters | Keep or remove the waters in the file. | choice | remove (`T-WATER` info with a "Keep waters" fix) | remove for screening; keep only a known bridging water | none | A | Protein |
| `additives` | Crystallisation additives | Glycerol, sulfate, and other additives found in the file. | per group | remove (listed by name with a "Keep" fix each) | remove | none | A | Protein |
| `hetero` | Cofactors, ions and other groups | Each non-protein group found: keep it as part of the protein or remove it. | per group | **no default: a Decision per group** (`hetero_group:FAD`, `hetero_group:ZN`) | keep cofactors that shape the pocket (FAD, NADPH, metals); the option text says what each engine does with them: "AutoDock-GPU, GNINA, Vina-GPU: part of the receptor · DynamicBind: always removes them" [S] | none | B | Protein |
| `nonstandard` | Non-standard residues | A modified residue (for example MSE) is treated as its standard parent or removed. | per residue | **Decision** (`nonstandard_residue:MSE`: treat as MET, or remove) | treat | none | B | Protein |
| `altloc` | Alternate positions | Atoms with two positions use the more likely one. | choice | highest occupancy (`T-ALTLOC` info) | leave | none | A | Protein |
| `model` | NMR model | Which model of a multi-model file is used. | index | 1 (`T-NMR` info) | leave | none | A | Protein |
| `histidine` | Histidine states | Override the protonation of individual histidines. | per residue | PROPKA's choice | only with knowledge of the pocket | none | A | Protein |

What to display: "Hydrogens: found in your file, kept" or "Hydrogens were added." (`T-NOH-ADDED`), plus the
"What we changed" card the cleaner returns, for example "removed 3 waters and 3 additives and NDP x1 and chain B; kept
FAD x1, ZN x1; treated MSE x1 as MET" [S, from `tests/test_receptors.py`]. The analysis document lists chains (kind,
residues, sequence, CA-only), hetero groups with a role from a bundled lookup (cofactor / additive / ion / unknown, the
last tagged `guess`), waters, ions, alternate positions, models, numbering gaps, hydrogens, non-standard residues,
disulfides, atom counts and the bounding box [S]. Blocking states the upload can produce: `T-EMPTY`, `T-UNREADABLE`,
`T-TOO-BIG`, `T-NO-PROTEIN`, `T-NOT-PROTEIN` (a small molecule uploaded as a receptor), `T-CA-ONLY` (backbone only:
"Docking needs side chains") [S, `plan.json`].

Still unverified and worth testing before the UI promises anything: how a kept cofactor survives PDB2PQR (which may
drop HETATM groups it has no parameters for) and Meeko's receptor typing. The cofactor flow is covered by a synthetic
fixture (`tests/data/cofactor_fixture.pdb`: FAD, NDP, GOL, SO4, ZN, HOH, MSE, altloc) through analysis and cleaning,
not through PDB2PQR and AutoGrid [S]; the thesis receptor has no hetero groups, so the full pipeline has never been
exercised on one. DynamicBind's own cleaning removes small molecules and waters [U].

### 2.2 Box

| Key | Label | One-sentence help | Unit | Default | Recommended (hard limit) | Speed / accuracy | Level | Group |
|---|---|---|---|---|---|---|---|---|
| `box.center` | Box centre | The middle of the region where ligands may sit. | Å (x, y, z) | none | Pocket centroid, or centre of a reference ligand | none | B | Search region |
| `box.size` | Box size | How far the search extends along each axis. | Å (x, y, z) | none | 20-30 Å drug-like; 30-40 Å peptides of 5+ residues; never less than the ligand's longest dimension plus 4 Å. Control range 8-120 Å (`BOX-SIZE` invalid outside) [S]. Hard maximum: AutoDock-GPU 255 grid points per side, about 95 Å at 0.375 Å spacing [V]; Vina-GPU under 100 Å (Vina variant) or 70 Å (QuickVina variants) [U]; GNINA none found up to 60 Å [V] | Bigger box: more search space, so slower and, for fixed effort, less thorough (see 2.2.1) | B | Search region |
| `spacing` (`grid_spacing`) | Map resolution | The distance between grid points of the AutoDock maps. | Å | 0.375 | 0.25-0.5 (warn above 0.5: "Coarse maps lose accuracy."); the control accepts 0.05-2.0 but AutoDock-GPU refuses anything above 1.0 ("Grid spacing is larger than 1 A") [V]; `plan/limits.MAX_SPACING` and `pocket.FALLBACK_LIMITS` carry 0.5 / 1.0 | Finer is slower to build and larger on disk; coarser loses accuracy | A | Search region |
| `padding` | Padding | Extra space on every side of a reference molecule or residue selection. | Å | 4.0 (GNINA's own `autobox_add` default) | 0-20 (`BOX-PADDING` invalid outside) | | A | Search region |

Ways to define the box, all producing centre and size (`POST /api/receptors/{id}/box/suggest`, modes in `pocket.py`
[S]): around a reference molecule file (`BOX-REF-*` errors when unreadable or empty), around a group in the structure
("Around FAD: its extent plus 2 Å on every side"), around picked residues (`A:461`, `A:10-20`; `BOX-PICK-*`), the
geometric pocket scan (labelled not verified; `BOX-NO-POCKET` when nothing buried is found), the whole protein, or a
saved box. The UI always shows the resulting size in Å and volume in Å³, and the check result
(`POST /api/receptors/{id}/box/check`): `BOX-PICK-IN`, `BOX-REF-IN` ("Part of your reference molecule is outside the
box. [Grow box]"), `BOX-BURIED` ("Only N% of the box is near the protein. Most of it is empty solvent.", threshold 15 %
to calibrate [I]), `BOX-CENTRE` ("The box is mostly outside the protein."), `ADG-BOX-SMALL`, `ADG-BOX-MAX`, `ADG-BOX-BIG`,
`ADG-SPACING`, `VG-BOX`, each with the engine it concerns and an evidence tag [S].

#### 2.2.1 What box size costs (measured)

Real receptor (trypanothione reductase, 9,138 receptor atoms), 31 ligands, 20 runs, AutoDock-GPU [V]:

| Box edge (cube) | AutoGrid4 time | Maps on disk | AutoDock-GPU per ligand | Mean best energy |
|---|---|---|---|---|
| 30 x 26.25 x 26.25 (thesis pocket) | 9 s | 36 MB | 0.92 s | -6.25 kcal/mol |
| 45 Å | 34 s | 141 MB | 1.15 s | -6.99 |
| 60 Å | 73 s | 289 MB | 1.52 s | -7.05 |
| 90 Å | 203 s | 711 MB | 1.93 s | -6.91 |
| 96 Å | n/a | n/a | rejected: "Each dimension of the grid must be below 256" | n/a |

Two lessons for the interface. First, grid building scales with the box volume and the receptor size (AutoGrid time is
about 15 times higher on the real protein than on the 81-atom fragment for the same box). Second, larger boxes found
lower energies than the pocket box (about 0.7 kcal/mol better on average): ligands found other sites. A score from a
90 Å box and a score from the pocket box answer different questions, so the interface must not let them be ranked
together without saying so.

How the code uses this table [S]: `pocket.TR_MEASUREMENTS` holds the four rows keyed by total grid points, scales
AutoGrid time by receptor size with an exponent fitted between the 81-atom fragment (0.6 s at 30 Å) and the TR protein
(9 s), and reports "the first build only, then cached" with the evidence `measured_here` and the date 2026-10-13; maps
are estimated at 8 bytes per grid point per map (text files); `plan.py` adds the map time and disk to the plan's
estimate and reuses cached maps when the key (receptor bytes + centre + intervals + spacing + atom types) matches.
AutoGrid's `npts` counts intervals, rounded up to an even number per axis, so a requested 30 Å edge becomes 80
intervals = 30.0 Å at 0.375 Å and the UI should show the rounded size.

### 2.3 Ligand preparation and flexibility (directive 2)

`ligandry/prep/ligands.py` and `meeko_worker.py` prepare every ligand with RDKit ETKDGv3 (seed 42) plus MMFF94 (UFF when
MMFF has no parameters) and Meeko 0.8 `MoleculePreparation(...)` built from a **flexibility object** that the screen sets
and a molecule can override. All of it is visible and editable now; the audit is built from the same Meeko setup that
writes the file, parsed back, and must agree or the molecule fails (never a silent rigid file, FX-12) [S].

| Key (flexibility object) | Label (final copy, `plan/copy.py`) | One-sentence help | Values | Default | Recommended | Effect on speed and accuracy | Level | Exists? |
|---|---|---|---|---|---|---|---|---|
| `mode` | How may the molecules move? | `flexible`: "Let every free bond move: every bond that can twist may twist, except those chemistry keeps still (double, aromatic, ring and amide bonds)". `custom`: "Keep some bonds fixed: start flexible, then freeze the bonds you choose". `rigid`: "Rigid body (your choice): not recommended for screening". | flexible / custom / rigid | flexible (`custom` is set automatically once any rule or freeze is active) | flexible. `rigid` needs the acknowledgement dialog (`RIGID_ACK`: "Dock {n} molecules as rigid bodies?", a checkbox "I understand that scores from this screen are not comparable with flexible screens", an optional reason saved with the screen) and stamps every result "Rigid body (your choice)" | Rigid is fastest and least realistic (VS_UI's `obabel -opdbqt -xr` turned a 5-torsion molecule into 0 torsions [owner-verified]) | B | yes |
| `amides` | Amide bonds | Keep amide (and thioamide, urea, amidine, guanidine) bonds planar, or let them rotate. | frozen / flexible | frozen | frozen; Meeko calls rotation "bad" because the force field does not penalise a twisted amide [S: `mk_prepare_ligand.py --help`]. Tertiary amides with two different substituents are released by Meeko anyway ("Proline-like amide") | One torsion per amide (a 9-mer gains 8); flag `AMIDES_FLEXIBLE` "Real amides are planar." | A | yes |
| `macrocycles` | Large rings | Open rings of 7 or more atoms so they can flex (two glue atoms keep the ring closed), or keep them fixed. | open / rigid | open | open for AutoDock-GPU (the only engine that reads the glue atoms); GNINA gets the SDF with the ring rigid (`GN-MACRO-FIXED`) | Each opened ring adds its ring torsions and the AutoDock torsional term (muscone: 0 `TORSDOF` but 14 `BRANCH` and +4.18 kcal/mol) [V]; rings above 33 atoms stay rigid (Meeko ceiling); at most four rings per molecule are opened ("max_breaks") | A | yes |
| `macrocycle_allow_aromatic_cut` | Allow cutting aromatic bonds | Let Meeko cut an aromatic bond when no carbon-carbon single bond in a large ring can be cut. | on/off | off | off; offered as the fix of `MACRO_KEPT_RIGID` | none | A | yes |
| `polar_h_rotors` | OH, NH, SH hydrogens | Let hydroxyl, amine and thiol hydrogens turn (no heavy atom moves). | flexible / frozen | flexible | frozen for triage of large libraries: each costs search time and 0.2983 kcal/mol in AutoDock-GPU with no heavy-atom motion | fewer torsions, faster | A | yes |
| `symmetric_tops` | Symmetric groups | Spin CF3, CCl3, CBr3 and tert-butyl groups, which changes nothing physical. | flexible / frozen | flexible | frozen (it only costs a free bond) | fewer torsions | A | yes |
| `esters` | Esters | Let ester C-O bonds turn. | flexible / frozen | flexible | leave | | A | yes |
| `freeze` | Freeze specific bonds | Bonds matching a SMARTS, or one bond named by its two atom indices, will not rotate. | list of `{smarts}` or `{atoms: [i, j]}` | empty | a known-rigid conjugated linker | fewer torsions, faster, more reliable; flag `FREEZE_NOOP` when nothing matched or it was already frozen | A | yes |
| `ring_opening` | Open ordinary rings (expert) | Treat rings of this size or more as openable (Meeko default 7). | `{min_ring_size}` or off | off | off; physically unvalidated below 7 | | A (expert) | yes |
| `optimize` | Relax the starting 3D shape | Minimise the RDKit starting conformer with MMFF94 (UFF if MMFF lacks parameters). | on/off | on | on | negligible time; avoids strained starting geometry | A | yes (`prepare_ligands(optimize=)`) |
| `seed` (prep) | Starting-shape seed | Seed for 3D embedding; part of the file's identity (`options_hash`). | int | 42 | any | none | A | yes |
| (as written) | Protonation and tautomer | The state written in the SMILES or file is what gets docked. | text | as written | Show the charged/neutral state next to each ligand (`X-LIG-PROTONATION`: "{n} molecules have an acid or amine drawn neutral. They will be docked neutral.") | Wrong states cost accuracy, not speed | B (read-only note) | notice exists; no pH tool for ligands |
| `charge_model` | Partial charges | How atomic charges are assigned. | choice | Gasteiger (Meeko default) | leave; Meeko also offers espaloma, nagl, zero, read [S] | none on speed; changes electrostatic terms | A | **no** (not plumbed) |

Inputs the worker accepts: a SMILES, a one-letter peptide sequence (L-amino acids, neutral termini, 20 standard
residues), or a structure file (SDF/MOL/SD, MOL2, PDB); a 3D file keeps its coordinates (hydrogens added with
coordinates when missing), a flat one is rebuilt [S]. One conformer is generated per ligand. What the starting
conformer does and does not decide is the `NOT_SAMPLED` sentence of section 1.1. A PDBQT the user brings is never
regenerated and never used unaudited (2.3.1).

Peptides: the brief's 32-torsion worry is really a quality worry. With Meeko's defaults (amides frozen) a tetrapeptide
has 23 free bonds, a 9-mer 39 [V]; the budget table in 3.1 says what that costs. The "freeze to fit" helper the
flexibility notes propose (freeze polar-H rotors and symmetric tops first) is the right first offer for peptides.

#### 2.3.1 The per-ligand flexibility audit (what the interface must be able to show)

Every prepared molecule has a `FlexAudit` (`<name>.flex.json`, schema 1) built from the same Meeko setup that wrote its
PDBQT [S]. Fields the interface renders:

| Field | Source | Notes |
|---|---|---|
| `counts.free` | `BRANCH` lines of the written file (never `TORSDOF`) | "N free bonds": the number AutoDock-GPU will move; the DLG header must equal it (`ENGINE_DISAGREES` otherwise, score invalid) |
| `counts.rdkit_strict`, `counts.rdkit_nonstrict`, `counts.candidates` | RDKit `CalcNumRotatableBonds`; `candidates` = free bonds under plain defaults | "of M rotatable bonds"; the basis of the `RIGID_BODY` check |
| `counts.frozen`, `frozen_by_reason`, `by_class` | the bond table | "K frozen: 4 amide, 3 fixed by you" |
| `counts.cut`, `counts.pseudo_atoms`, `ring_torsions` | Meeko ring closure | opened rings and their glue atoms (2 per cut) |
| `counts.atoms`, `heavy_atoms`, `atom_types` | written file | feeds the limit checks (57 / 256 / 32 for AutoDock-GPU; 128 atoms for Boltz-2 affinity) |
| `counts.torsdof` | Meeko | shown only when it differs (`TORSDOF_MISMATCH` info: "Meeko's older figure ignores ring bonds") |
| `bonds[]` | every bond: `state` free / frozen / cut, `reason`, `sub`, `overridable`, `strict`, `ring` | the drawer's bond list and the 2D drawing (`drawing` holds 2D coordinates of heavy atoms and polar hydrogens) |
| `penalty_kcal` | 0.2983 x free bonds | "AutoDock adds +{total} kcal/mol for these {n} free bonds" (`PENALTY` flag above 3.0 kcal/mol) |
| `source`, `options`, `options_hash` | provenance | "your 3D file, used as is" / "ETKDGv3 seed 42, MMFF94"; the hash decides whether an earlier file may be reused (I8) |
| `flags[]` | see below | |
| `requested.freeze_applied / freeze_ignored` | the user's freezes against what changed | `FREEZE_NOOP` |

Reason codes and their final copy (`copy.REASONS`): `rotatable` "Free bond", `polar_h` "OH, NH or SH hydrogen",
`symmetric_top` "Symmetric group", `ester`, `released_amide` "Proline-like amide", `ring_opened` "Opened ring bond",
`cut` "Cut bond", `order` "Double, triple or aromatic bond", `ring` "Small ring: rings of fewer than 7 atoms keep their
shape", `macro_rigid/*` "Large ring kept fixed" (with the sub-cause and its remedy), `amide`, `linear` "Next to a
triple bond", `terminal` "Rotates nothing", `user` "Fixed by you", `user/rigid_mode` "Rigid body (your choice)".

Flags and severities (`copy.FLAGS`, [S]):

| Flag | Severity | Trigger | Final text |
|---|---|---|---|
| `RIGID_BODY` | block (a Decision: re-prepare from structure, dock as supplied, leave out) | 0 free bonds while the structure has candidates and mode is not `rigid` | "This molecule has {n} bonds that could twist, but its prepared file lets none of them move. It would be docked as one rigid piece. This usually means the file was made with a converter set to rigid." |
| `SUPPLIED_FILE_UNAUDITED` | warn | any user-supplied PDBQT | "This file was prepared elsewhere, so Ligandry can only read what is in it: {n} free bonds." plus "Your structure suggests {m} can twist." or "A rigid molecule and a naturally rigid one look the same here." |
| `OVER_LIMIT` (free bonds / atoms / atom types) | block (Decision per engine) | above the probed limit | "{n} free bonds is more than {engine} accepts on this computer ({limit}, checked {date})." |
| `ENGINE_CANNOT_HONOUR/rings` | block (Decision) | opened ring and GNINA selected | "{engine} cannot open large rings: this ring will be fixed in {engine}." |
| `ENGINE_CANNOT_HONOUR/internal` | block (Decision) | rigid body or frozen bonds requested with Boltz-2 or DynamicBind | "{engine} decides how the molecule moves; a rigid body or frozen bonds cannot be requested." |
| `MACRO_KEPT_RIGID` | warn | a large ring with no cuttable C-C single bond, or above 33 atoms | "This {n}-atom ring has no carbon-carbon single bond to cut, so it stays fixed." |
| `TORSDOF_MISMATCH` | info | `TORSDOF` differs from `BRANCH` | "Ligandry counts {n} free bonds, the number the engine will read. Meeko's older figure, {m}, ignores ring bonds." |
| `AMIDES_FLEXIBLE` | warn | amides released and at least one amide free | "Amide rotation is on for this molecule. Real amides are planar." |
| `FREEZE_NOOP` | warn | a freeze matched nothing / was already frozen | "Your freeze rule matched no bond in this molecule." |
| `HIGH_TORSIONS` | warn (heads-up, grouped) | above the caution band (15 free bonds) | "More than {caution} free bonds: scores can move more than 1 kcal/mol between seeds." |
| `ADG-TORS-UNRELIABLE` | warn (grouped) | at or above 25 free bonds | "Expect 20 to 100 s per molecule; the search gets under 7% of the evaluations it asks for." |
| `PENALTY` | info | torsional term above 3.0 kcal/mol | "AutoDock adds +{total} kcal/mol for these {n} free bonds." |
| `UNEXPLAINED_FREEZE` | fail (molecule not prepared) | an RDKit-strict rotor frozen with no known reason (Meeko changed behaviour) | "A rotatable bond was left fixed and no rule explains it. This molecule was not prepared, rather than prepared with a hidden constraint." |
| `ENGINE_DISAGREES` | invalid (score not valid) | DLG header differs from `BRANCH` | "The engine used {engine_count} free bonds; Ligandry wrote {written}. This score is not valid." |
| `FROZEN_MOVED` | invalid | a declared-frozen bond moved across poses (I11; verification on poses not yet written, 5.14) | "A bond declared frozen changed by {degrees} degrees across poses. This score is not valid." |

Preparation failures never become rigid files: a bad SMILES, an embedding failure, a worker crash or a timeout is a
per-ligand error with a code (`PREP_FAILED`, `NO_STRUCTURE`, `NAME_COLLISION`, `TIMEOUT`, `WORKER_CRASHED`,
`PREP_ENV_MISSING`, `AUDIT_MISMATCH`, `UNEXPLAINED_FREEZE`) and the rest of the library continues [S][V: e2e test
with a broken SMILES].

### 2.4 Campaign-level knobs (`EngineRun` and the plan)

| Key | Label | One-sentence help | Unit | Default | Recommended (limits) | Speed / accuracy | Level | Group |
|---|---|---|---|---|---|---|---|---|
| `workers` | Ligands at once | How many ligands one per-ligand engine (GNINA, Vina-GPU, Boltz-2) processes in parallel. | count | 1 | GNINA 2-3 (then set its `cpu` to cores / workers, `GN-CPU-OVERSUB`); Vina-GPU 1; Boltz-2 1 [I]. Ignored by batch engines [S] | More workers use idle GPU and CPU time but fight for memory | A | Hardware |
| `batch_seconds` | Batch length | How long one AutoDock-GPU or DynamicBind batch should last; progress, pause and stop act between batches. | s | 180 (`DEFAULT_BATCH_SECONDS`) | 120-300; batches are 10 to 1,000 ligands (`MIN_BATCH`, `MAX_BATCH`); without an estimate the first batch is a pilot of 10 ligands whose measured rate sizes the rest (`BatchPlanner`) [S] | Small batches reload maps more often; large ones hide progress and lose work if the process dies | M | Hardware |
| `batch_size` | Ligands per engine launch | A fixed number of ligands per batch, overriding the time-based size. | count | none (sized by time) | leave empty | | A | Hardware |
| `timeout` | Time limit | Seconds one job or batch may take before it is stopped. | s | none | About 3 times the estimate; GNINA 600 s; Boltz-2 1800 s [I] | none | A | Hardware |
| `replicates` | Replicates | Run the whole engine 1, 3 or 5 times with consecutive seeds to see how much the answer moves. | count | 1 | 3 for a final ranking; the card shows the cost multiplier | linear in count | B | Reproducibility |
| `seed` | Random seed | Makes a run repeatable; chosen for you and recorded when you do not type one. | int | drawn from `SystemRandom` per engine, stored as `{value, source: generated / given}` [S] | fix it for reports | none | B | Reproducibility |
| `ph`, `spacing` | see 2.1, 2.2 | | | | | | | |

Pause and stop act between batches or ligands (`Campaign._gate`); a stopped AutoDock-GPU batch keeps the ligands whose
DLG is complete and redoes the rest on resume (`stop_keeps_partial`, `parse_partial`) [S]. Per-ligand progress inside
an AutoDock-GPU batch comes from its own `Job #N took X sec` lines (`BatchLog`), so the progress bar moves per molecule
even though results land per batch [S].

---

## 3. Engines

Parameter tables list every parameter in the engine's `schema()` on 2026-10-25 (key = the Ligandry parameter name,
CLI flag in the first column where it differs), with the **Level** and **Group** exactly as `annotations.py` ships
them, the **Engine default** that `Reset` restores (`engine_default`), the **Recommended** band drawn on the control
(`recommended`) separately from the hard limit (the schema's `minimum`/`maximum`/`enum`), the rule ids the control takes
part in (`warnings`), and whether the annotation marks it as costing time (`cost`, which makes the form show a price
tag from the catalogue's `.cost` sentence). The **Label** and **Help** columns are the proposed text for the catalogue
ids `engines.<short>.param.<key>.label` and `.help`; a `.unit` and `.cost` sentence are proposed where the annotation
needs them, and `.option.<value>` labels for choices. After each engine: presets, time, warnings (with status) and the
adapter issues found.

### 3.1 AutoDock-GPU 1.6 (`autodock-gpu`, short `adg`)

**Needs.** A PDBQT ligand with a torsion tree (Meeko makes it), AutoGrid4 maps of the receptor in the box (Ligandry
builds and caches them: `<prefix>/cache/grids/<key>/`, key = receptor bytes + centre + intervals + spacing + the
library's atom types; Meeko's glue types `CG0`, `G0` are left out of the map list because AutoGrid rejects them and
AutoDock-GPU scores `CG` with the `C` map and ignores `G` [V][S]), and nothing else. Boron and silicon get an extra
parameter file written next to the GPF [S]. Ligand limits compiled into the v1.6 build here: at most 256 atoms, 57
torsions (`BRANCH` records, flexible receptor residues counted too), 32 ligand atom types, 256 grid points per axis
(`common/defines.h`: `MAX_NUM_OF_ATOMS 256`, `MAX_NUM_OF_ATYPES 32`, `MAX_NUM_OF_ROTBONDS 57`, `MAX_NUM_GRIDPOINTS 256`
[S, re-read 2026-10-25]); the limits probe reads them off the installed binary by docking N and N+1 synthetic chains
against all-zero maps in about a second [S]. Maps: spacing at most 1 Å [V].

**Command built** [S]: `autodock_gpu --filelist filelist.txt --nrun N --lsmet ad --devnum 1|all --heuristics 0|1
--autostop 0|1 --gbest 0|1 --xmloutput 0|1 [--flexres F] [--heurmax --nev --ngen --asfreq --stopstd --psize --lsit
--rmstol --seed]`, plus `--nev 2500000` whenever heuristics are off and no `nev` was given. The batch work directory is
self-contained (`maps/`, `ligands/`, `filelist.txt`, then `<name>.dlg`, `<name>.xml`, `<name>-best.pdbqt`) so it can be
copied to another host unchanged.

**Returns.** One DLG and one XML per ligand, plus `<name>-best.pdbqt`. Ligandry's `Result` carries: `score` = best
estimated free energy of binding in kcal/mol (the lowest-energy cluster; lower is better; it **includes** the torsional
term of 0.2983 kcal/mol per free bond, so rigid and flexible scores are not comparable without showing it [V]), and
extras `ki_uM` (exp(dG/RT) at 298.15 K, a ranking aid only: AutoDock scores carry about plus or minus 2 kcal/mol, a
roughly 30-fold uncertainty on Ki), `n_poses` (= runs), `n_clusters`, `top_cluster_size`, `mean_energy` of the top
cluster, `rotatable_bonds` (the DLG header; must equal the audit's free bonds), `ligand_rotatable_bonds` and
`flexres_rotatable_bonds` when flexible residues are on, `torsional_term_kcal` and `score_without_torsional_term`,
`evals_set`, `evals_performed`, `run_energy_min`/`max`, and a `_details` block with the engine version, seeds, the stop
reason (autostop or budget), grid centre and size, run time, best run and the per-ligand notices (`ADG-BUDGET-CAP`)
[S]. The energy breakdown (intermolecular, vdW+Hbond+desolvation, electrostatic, internal, torsional, unbound) is parsed
and the torsional part surfaced; the rest could be shown in the molecule page.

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
`BatchLog` turns that line into the per-ligand notice `ADG-BUDGET-CAP` ("search budget capped at X% of what this
molecule needs") with the uncapped estimate and the "AutoStop will not stop before" continuation [S]. Note the 50/nrun
factor: fewer runs give each run a larger budget, which is why 5 runs cost 0.45 s per ligand and 20 runs only 0.9 s [V].

#### 3.1.1 Parameters

| Key (CLI) | Label | One-sentence help | Unit | Ligandry default | Engine default (Reset) | Recommended band (hard limit) | Speed / accuracy (the `.cost` sentence where `cost` is set) | Level | Group | Rules |
|---|---|---|---|---|---|---|---|---|---|---|
| `maps_fld` (`--ffile`) | Receptor maps | The AutoGrid4 maps AutoDock-GPU reads; built for you from the protein and box. | file | automatic (built and cached) | none | Leave automatic; override only to reuse maps made elsewhere. Must sit next to its `.map` files [S] | Building takes 9-200 s depending on box (2.2.1), once; cached afterwards (`cost`) | M | Search region | |
| `flexres` (`--flexres`) | Flexible protein residues | A PDBQT of side chains that may move; applied to every ligand. | file | none | none | Few residues (at most 5-8, about 15-20 extra torsions). Needs maps built from the protein WITHOUT these residues; Ligandry does not split the receptor today (5.12), so the control is hidden until the capability `receptor_flex` exists (`visible_if`) | Each residue adds torsions: slower, and counts toward the 57 limit | A | Protein | |
| `nrun` (`--nrun`) | Search repetitions | How many independent searches are run for each molecule; each ends in one pose. | runs | 20 | 20 | **20-100** (1-8192). Drug-like (up to 8 torsions): 20. 9-15: 50-100. 16 or more: 100-300 | Time grows less than linearly for small ligands (5 runs: 0.45 s, 20: 0.9, 50: 1.45, 100: 2.0 per ligand) and about 3x for 5x the runs on capped ligands (21.7 to 60.1 s, 5.8 to 20.2 s, 35.8 to 122.9 s) [V]. More runs find better poses and make seeds agree (`cost`) | **B** | Search effort | `ADG-RUNS-LOW` |
| `heuristics` (`--heuristics`) | Automatic search budget | Let AutoDock-GPU choose the number of evaluations from each molecule's flexibility. | on/off | on | on | On. Works only with local search `ad` or `sw` | Off applies one fixed budget (`nev`) to every ligand: wasted time on rigid ones, starved flexible ones | A | Search effort | `ADG-LS-HEUR` |
| `heurmax` (`--heurmax`) | Budget ceiling | The most evaluations per run the automatic budget may grant. | evaluations | 12,000,000 | 12,000,000 | **12,000,000-50,000,000** (1-1,625,000,000). Raise to 50M for 15 or more torsions (the upstream README advises raising it from about 15) | Time grows with the granted evaluations for ligands that hit the ceiling; no effect on small ligands (`cost`) | A | Search effort | `ADG-BUDGET-CAP` |
| `nev` (`--nev`) | Hard evaluation limit | An absolute cap on evaluations per run; with the automatic budget on it can only lower the budget. | evaluations | none (engine applies 2,500,000 with heuristics off; Ligandry passes that explicitly) | none | **500,000-1,000,000** for triage; otherwise empty (0-2^31-1) | 500,000 cut batch time by 47 percent (0.90 to 0.48 s per ligand) for +0.03 kcal/mol mean loss [V fragment] (`cost`) | A | Search effort | |
| `ngen` (`--ngen`) | Generation limit | The most genetic-algorithm generations per run. | generations | none | 42,000 | Leave. Never reached before the evaluation budget (a 28-torsion ligand used 420) [V] (0-16,250,000) | none in practice | A | Search effort | |
| `autostop` (`--autostop`) | Stop when converged | End a molecule's search early once the best energies stop changing. | on/off | on | on | On | Off made a batch 1.75x slower (0.90 to 1.58 s) and lowered mean energy by only 0.07 kcal/mol [V fragment] (`cost`) | A | Search effort | |
| `asfreq` (`--asfreq`) | Convergence check interval | How often, in generations, the search tests for convergence. | generations | 5 | 5 | **5** (1-100) | Smaller checks more often, slightly more overhead | A | Search effort | |
| `stopstd` (`--stopstd`) | Convergence tolerance | How tightly the best energies must agree before the search stops. | kcal/mol | 0.15 | 0.15 | **0.05-0.3** (0.01-2.0) | Smaller is stricter: longer, more reliable | A | Search effort | |
| `psize` (`--psize`) | Population size | Number of candidate poses in each search's genetic population. | poses | 150 | 150 | **150** (2-2048) | 300 cost 43 percent more time with no gain on drug-like ligands [V fragment] (`cost`) | A | Search effort | |
| `lsit` (`--lsit`) | Local-search steps | Maximum refinement steps applied to each candidate pose. | steps | 300 | 300 | **100-300** (1-262,143). 100 for triage | 100 saved 29 percent of time (0.90 to 0.64 s) for +0.01 kcal/mol [V fragment]; large flexible ligands want more (`cost`) | A | Search effort | |
| `lsmet` (`--lsmet`) | Local-search method | How each candidate pose is refined. Options: `ad` "ADADELTA (gradient, default)", `sw` "Solis-Wets", `sd` "Steepest descent (refine only)", `fire` "FIRE (refine only)". | choice | `ad` | `ad` | `ad`. `sw`: 2.2x slower and slightly worse [V]. `sd`, `fire`: 6x faster but mean energy 2.5 kcal/mol worse (-1.76 and -1.87 against -4.34), so they are minimisers, not docking searches [V]. `adam` exists in the binary but not in Ligandry's list [S] | `ad` is the default for a reason | A | Search effort | `ADG-LS-HEUR` (blocker: `sd`/`fire` need heuristics off; fix sets `heuristics` false and `nev` 2,500,000), `ADG-LS-NOT-DOCKING` |
| `rmstol` (`--rmstol`) | Pose grouping distance | Poses closer than this RMSD count as the same binding mode. | Å | 2.0 | 2.0 | **1.5-2.5** (greater than 0) | None on time or best energy; changes cluster counts and the "top cluster size" confidence number | A | Results | |
| `gbest` (`--gbest`) | Save the best pose file | Write the best pose as `<name>-best.pdbqt`. | on/off | on | **off** (engine) | On | none | M | Results | |
| `xmloutput` (`--xmloutput`) | Save XML results | Write the machine-readable result file. | on/off | on | on | On (needed to reload populations and for contact analysis) | none | M | Results | |
| `device` (`--devnum`) | Graphics card | Which graphics card to use. | index (engine counts from 1; the interface stores a 0-based id and converts, `index_base: 1`) | 1 | 1 | Show card names and free memory, store the index. The binary also accepts a comma list (`1,3`) and `auto` [S: `main.cpp`] (1-65536) | none | A | Hardware | |
| `all_devices` (`--devnum all`) | Use every graphics card | Spread each batch over all GPUs. | on/off | off | off | On for multi-GPU hosts; `all` is parsed by the binary and fills the device pool from `get_gpu_pool()` [S: `main.cpp:158`] | near-linear in GPU count [I] | A | Hardware | |
| `seed` (`--seed`) | Random seed | Makes a run repeatable; up to three comma-separated integers are accepted. | integer | chosen for you and recorded | time and process id | Fix one for reports; show it in the results header | none | **B** | Reproducibility | |

**Not exposed today, worth knowing** [S: `autodock_gpu -h`, re-read 2026-10-25]: `--contact_analysis 1` (per-pose
contacts and hydrogen bonds, useful for explanations), `--xraylfile` (a reference pose for RMSD, which gives a free
redocking check), `--output-cluster-poses`, `--npdb`, `--gfpop`, `--loadxml` (continue from earlier populations),
`--import_dpf`, `--dlgoutput`, `--dlg2stdout`, `--clustering`, `--hsym` (symmetry-aware RMSD, on), `--rlige`, `--ubmod`
(unbound model 0 bound / 1 extended / 2 compact), `--smooth` (0.5 Å), `--elecmindist` (0.01 Å), `--modqp`,
`--derivtype`, `--modpair`, the genetic-algorithm rates (`--mrat` 2 %, `--crat` 80 %, `--lsrat` 100 %, `--trat` 60 %,
`--dmov` 6 Å, `--dang` 90 degrees) and the Solis-Wets tuning flags (`--rholb` 0.01, `--lsmov` 2 Å, `--lsang` 75 degrees,
`--cslim` 4, `--initswgens` 0). None belongs in Basic.

#### 3.1.2 Presets

Measured on the real receptor, 31 drug-like ligands (0-17 torsions, median 6), thesis box, one batch [V]. These are the
values of `engines/presets.py` [S]:

| Preset | Values | Time per ligand | Mean energy vs "Max accuracy" | Worst ligand vs "Max" | Ligands more than 0.5 kcal/mol worse | Seed-to-seed spread (range of 3 seeds, mean) |
|---|---|---|---|---|---|---|
| **Fast triage** | `nrun` 10, `nev` 1,000,000, `lsit` 100, heuristics on, autostop on, `lsmet` ad | 0.33 s | +0.20 | +1.23 | 19 % | 0.25 kcal/mol (max 0.84) |
| **Balanced** (default) | `nrun` 50, everything else default | 1.38 s | -0.03 | +0.69 | 3 % | 0.11 kcal/mol (max 0.68) |
| (engine default) | `nrun` 20, everything else default | 0.93 s | -0.02 | +0.31 | 0 % | 0.17 kcal/mol (max 0.99) |
| **Max accuracy** | `nrun` 200, `heurmax` 50,000,000, `stopstd` 0.05, autostop on | 2.17 s | reference | reference | reference | n/a |

On drug-like ligands the engine default (20 runs) already matches the heaviest setting, so "Balanced" mostly buys
repeatability. The real separation appears with flexibility, so the presets scale effort with torsions: each preset
expands into free-bond buckets, the planner counts the library's molecules per bucket, and the runner docks each bucket
as its own batch, because `nrun` is per process (`presets.Bucket`, `runner._bucket`) [S]:

| Preset | up to 8 free bonds | 9-15 | 16-24 | 25 or more |
|---|---|---|---|---|
| Fast triage | `nrun` 10, `nev` 1M, `lsit` 100 | same | same, warn `ADG-TORS-QUALITY` | same, warn `ADG-TORS-UNRELIABLE` |
| Balanced | `nrun` 20 | `nrun` 50 | `nrun` 100, `heurmax` 50M, warn | `nrun` 100, `heurmax` 50M, warn "unreliable" |
| Max accuracy | `nrun` 100, `stopstd` 0.05 | `nrun` 200, `heurmax` 50M | `nrun` 300, `heurmax` 50M, warn | `nrun` 300, `heurmax` 50M, warn |

The bucket boundaries come from the heuristic-budget table and the data in 3.1.3; the exact `nrun` values for 16 and
more torsions are [I] and labelled `Estimate` until a control has been re-docked on the user's own protein. The card
says "Balanced uses 20 runs for rigid-ish molecules and 50 to 100 for floppy ones. Ligandry groups them automatically."
and the Plan reports the grouping with counts. Every preset is shown as the list of values it sets; changing any value
turns the chip to Custom with a diff (`presets.match`).

Rates the plan quotes before the first batch (`plan/presets.RATES`, seconds per molecule, evidence `estimate`): Fast
0.3-0.5, Balanced 1.0-2.0, Max 1.8-3.0, Custom 1.0-3.0 [S]. The first real batch replaces them (`BatchPlanner.observe`).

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
about 1 kcal/mol between seeds at 20 runs). The quality bands the code uses: caution above 15, unreliable from 25
(`plan/limits.QUALITY_BANDS`, `describe.quality_bands`) [S].

For batches of ordinary drug-like molecules: 0.3-2 s per ligand at 20 runs depending on the torsion mix [V]. Expect
a batch of N ligands to take about N times the per-ligand figure plus 1-2 s of fixed start-up, plus the map build
(9-200 s, once per receptor/box/atom-type set). The self-test (benznidazole, 5 free bonds, 21 atoms, 99-atom fragment,
14 Å box, `nrun 3 nev 50,000 heuristics off autostop off seed 7`) takes a fraction of a second and is what the card's
"Measured here" time comes from [S].

Energy sanity: an estimated free energy above 0 means no favourable pose was found (all 20 poses of the 28-torsion
peptide on the fragment were +0.7 to +2.5 kcal/mol) [V]; the parser now reads `+` signs (5.3).

#### 3.1.4 Warnings the interface should raise (AutoDock-GPU)

| ID | Trigger | Severity | Plain message | Suggested fix | Evidence | Status 2026-10-25 |
|---|---|---|---|---|---|---|
| ADG-RIGID / `RIGID_BODY` | free bonds = 0 and the structure has candidate rotatable bonds | block (Decision) | "This molecule has N bonds that could twist, but its prepared file lets none of them move. It would be docked as one rigid piece." | Re-prepare from structure (recommended), dock as supplied, leave out | [V] | **implemented** as the flag `RIGID_BODY` and the Decision `rigid_body_found` / `supplied_pdbqt` (`plan.py`) |
| ADG-TORS-HARD / `OVER_LIMIT` | free bonds, atoms or atom types above the probed limit | block that ligand (Decision per engine) | "Too large for AutoDock-GPU: N free bonds; this build accepts up to 57 (checked 13 Oct)." Said before launch, because the engine's own failure leaves exit code 0 and only a log line [V] | Use GNINA or Boltz-2 for it; freeze bonds | [V][S] | **implemented** (`plan/limits.py` probe, Decision `over_limit`; the engine's refusal is also quoted verbatim per ligand, `ADG-REFUSED`) |
| ADG-TORS-LEGACY | torsions above 32 | warn | "Older AutoDock-GPU builds stop at 32 torsions; this build accepts up to 57." | | [S][V] | superseded: the limit is probed per build (v1.5 table row carries 32) |
| ADG-TORS-QUALITY / `HIGH_TORSIONS` | free bonds 16-24 | warn (grouped heads-up) | "N molecules have 16+ free bonds: scores may move 1 kcal/mol between seeds." | Apply the flexibility-scaled preset | [V] | **implemented** (`HIGH_TORSIONS`, `X-HIGH-TORSIONS` in `plan.json`) |
| ADG-TORS-UNRELIABLE | free bonds 25 or more | strong warn (grouped) | "Expect 20 to 100 s per molecule; the search gets under 7% of the evaluations it asks for." | Another engine; fewer free torsions; report with spread | [V] | **implemented** (flag and bucket warning) |
| ADG-RUNS-LOW | `nrun` below 50 and any ligand has 10 or more free bonds | heads-up with fix | "Fewer than 50 runs with molecules of 10+ free bonds." | Raise runs to 50 (one-click patch) | [V] | **implemented** (`rules.adg_runs_low`) |
| ADG-BUDGET-CAP | stdout "of the uncapped heuristics estimate" | per-ligand badge | "Search budget capped at X % of what this molecule needs." | Raise `heurmax` or runs | [V] | **implemented** (`BatchLog`) |
| ADG-LS-HEUR | `lsmet` in sd, fire, adam while heuristics on | blocker with fix | "Refinement-only local search is blocked while the automatic budget is on." | "Switch the automatic budget off and set 2,500,000 evaluations" | [V] | **implemented** (`rules.adg_ls_heur`) |
| ADG-LS-NOT-DOCKING | `lsmet` in sd, fire | heads-up | "Refinement only: finds poses about 2.5 kcal/mol worse on average than docking." | | [V] | **implemented** |
| ADG-BOX-BIG | any edge above 60 Å | heads-up | "Large box: building maps takes minutes and uses hundreds of MB. Scores from a large box are not comparable with scores from a pocket box." | Shrink or confirm blind docking | [V] | **implemented** (`pocket.check_box`, `plan.py`) |
| ADG-BOX-MAX | more than 255 grid points per side (about 95 Å at 0.375 Å) | block | "This box is {edge} Å wide. AutoDock-GPU supports at most 255 grid points per side, which is {max} Å at {spacing} Å spacing." | Shrink or coarser spacing | [V] | **implemented** (blocks before any map is built; the test for it fails today for the catalogue reason, 5.18) |
| ADG-BOX-SMALL | an edge smaller than the longest molecule plus 4 Å | warn | "{n} of {total} molecules are longer than this box." | Enlarge | [I] | **implemented** (checked once the library is known) |
| ADG-SPACING | spacing above 0.5 (warn) or above 1.0 (block) | heads-up / blocker | "Coarse maps lose accuracy." / "AutoDock-GPU does not support spacing above 1.0 Å." | | [V] | **implemented** |
| ADG-MACRO-GRID | a ligand has `CG0`/`G0` glue atoms | was: block until fixed | AutoGrid4 failed on the glue types and took down the whole library | | [V] | **fixed**: `grid.map_types` drops glue types; AutoDock-GPU docks the opened ring (5.2) |
| ADG-NO-POSE | best energy above 0 | per-ligand badge | "No favourable pose found." | | [V] | not written (the value is parsed; no badge) |
| ADG-NOT-CONVERGED | top cluster holds 1 pose of N | per-ligand badge | "Low agreement between runs: the best pose was found once." | More runs | [S] | not written (`top_cluster_size` is in extras) |
| ADG-RECEPTOR-RIGID / `X-REC-RIGID` | always | info | "The protein is held still for AutoDock-GPU, Vina-GPU and GNINA. Flexible side chains are not available yet." | | [S] | **implemented** (`targets.py`, `plan.py` `X-PROTEIN-RIGID`) |
| ADG-WRONG-ARCH | binary compiled for another GPU generation | block | The Blackwell build is compiled for compute capability 12.0 only (`TARGETS={cuda_targets}`); on another card it fails at the first kernel launch, which `--version` does not show | A real self-test docking; `rebuild_on = ["gpu", ...]` in the manifest | [S][I] | **implemented**: `selftest.py` docks benznidazole; `health.diagnose` decodes `E_WRONG_ARCH`, `E_DRIVER_TOO_OLD` through the cudart probe; the card state goes `check_stale` when the GPU name changed |
| ADG-DEVICE-INDEX | UI device list vs engine | info | Convert the stored 0-based id to 1-based for this engine; show the conversion in "Show command" | | [S] | **implemented** (`device_index_base`, `to_engine_index`) |
| ADG-DLG-TRUNCATED | a batch stopped mid-ligand | per-ligand error | "the DLG is incomplete: the engine did not finish this molecule" (redone on resume) | | [S] | **implemented** |

**Blackwell**: release binaries only carry kernels up to compute capability 9.0, so Ligandry builds from source with
CUDA 12.9 for the installed GPU (done on this host; the build works: every number above came from it) [S][V]. The
manifest keeps the 1.5 GB build environment because the binary links to it, and marks the component
`rebuild_on = ["gpu", "prefix_moved", "glibc"]` [S].

#### 3.1.5 Adapter issues found in this engine

See section 5: items 2 (macrocycles broke the grid: fixed), 3 (DLG parser and positive energies: fixed), 4 (exit code
0 on failure: captured), 5 (`lsmet` and heuristics: rule), 6 (spacing and box limits: validated), 7 (32 versus 57
torsions: probed), 8 (batch granularity: time-sized batches), 12 (flexible residues: still hidden), 19 (two preset
tables disagree on Fast triage).

### 3.2 GNINA 1.3.3 (`gnina`, short `gn`)

**Needs.** A receptor file (PDB or PDBQT; the adapter passes the file as given and GNINA types atoms itself), a ligand
file, and a search box: either explicit centre and size, or `autobox_ligand` (box around a reference ligand file plus
padding; `--autobox_extend` is on by default upstream, so the box grows until the input conformer can rotate freely
inside it [V2: `--help`]). Without either, GNINA only runs in `minimize` or `score_only` mode [S]. The CUDA 12.8
static binary still loads cuDNN, cuBLAS and friends from the `cuda-runtime` env through `LD_LIBRARY_PATH`
(`runtime.cuda_environment`) [S][V2].

**Which ligand file GNINA reads (the file rule, UX_SPEC 5.8)** [S: `gnina.input_file_for`, `stage.engine_file_formats`]:

| Situation | File handed to GNINA | Count basis shown | Reason text |
|---|---|---|---|
| plain default flexibility, no per-molecule settings, no user choice | the 3D SDF with hydrogens (Ligandry writes it) | **estimated** ("GNINA decides its own rotatable bonds and prints no count") | `GN-ESTIMATED` info with the fix "Use the prepared PDBQT for GNINA" |
| effective settings differ from defaults (rigid body, amides released, bonds frozen, custom), or any molecule has an override, or the user chose `reads_file: pdbqt` | the audited PDBQT | **engine** (what the audit says is what GNINA moves; frozen bond moved 0.1 degree, rigid body 0.00 Å [V]) | "differs: rigid body (your choice) / amides released / bonds frozen by you / custom flexibility" |
| the molecule's large ring was opened (`counts.cut` > 0) and the user did not force the SDF | the SDF, for that molecule only | estimated; flag `ENGINE_CANNOT_HONOUR/rings`, plan notice `GN-MACRO-FIXED` "GNINA will treat {n} large rings as rigid" | GNINA rejects the glue atoms: `"CG0" is not a valid AutoDock type`, exit 1 [V] |
| user chose `reads_file: sdf` | the SDF | estimated | "your choice" |

Making the PDBQT the unconditional input needs a docking-quality comparison nobody has run (scoring the same
coordinates as SDF or PDBQT agreed within 0.0007 [V], the search was not compared); until then the plan always says
which file GNINA read and the Record stores it.

**Command built** [S]: `gnina -r <receptor> -l <ligand> -o <name>.sdf.gz` then `--autobox_ligand F --autobox_add 4.0`
or `--center_x/y/z --size_x/y/z`, then `--cnn_scoring M --exhaustiveness N --num_modes K`, then
`--flexdist_ligand F --flexdist D --out_flex <name>_flex.pdb` when both are set, `--minimize` / `--score_only` when
asked, and `--cpu`, `--device`, `--seed` when given. One process per ligand.

**Returns.** `<name>.sdf.gz` with up to `num_modes` poses. Every pose carries five tags [V]: `minimizedAffinity` (a
Vina-style score in kcal/mol, lower is better), `CNNscore` (0 to 1, the network's probability that this is a good
pose, higher is better), `CNNaffinity` (predicted affinity as a pK-like number, higher is better; 3.8-5.4 for the
ligands tried here), `CNN_VS` (= CNNscore x CNNaffinity, the score GNINA suggests for screening [S]), and
`CNNaffinity_variance` (disagreement inside the 3-model ensemble, lower is more trustworthy). With `cnn_scoring none`
only `minimizedAffinity` is written [V]. Ligandry's `Result`: `score` = the lowest `minimizedAffinity` over the poses,
extras `cnn_score`, `cnn_affinity`, `cnn_vs`, `cnn_variance` **of that same pose**, `n_poses` [S].

Pose order: GNINA sorts by `CNNscore` by default (`--pose_sort_order`, options CNNscore, CNNaffinity, Energy [V2]).
In one test (benznidazole against the 81-atom fragment) pose 1 had CNNscore 0.68 and Vina score -4.68, pose 2 had
CNNscore 0.56 and Vina score -4.82 [V]. Ligandry reports the pose with the lowest Vina score, which is a different pose
from GNINA's top-ranked one in that case; the card carries the always-on notice `GN-RANK` "The pose shown is the one
with the best Vina score, not GNINA's own favourite." [S]. The interface must say which pose a number belongs to, and
should offer "rank by CNN_VS" or "CNNaffinity of the best-CNN pose" as a screening metric (the consensus recipes
`vina_cnn` 0.4 Vina + 0.6 CNNaffinity and `adg_gnina` use `cnn_affinity` of the reported pose).

**Flexibility** [V]: GNINA treats the ligand as flexible (superimposed internal-geometry RMSD of docked poses against
the input conformer was 0.93-3.2 Å; the intramolecular energy column varies from pose to pose). From an SDF it keeps
amides and all rings rigid (muscone: 0.00 Å in every pose; erythromycin: side groups move, the 14-ring stays at
0.000 Å) and prints no torsion count. The receptor is rigid unless `flexdist` or `flexres` is used.

#### 3.2.1 Parameters

| Key (CLI) | Label | One-sentence help | Unit | Ligandry default | Engine default (Reset) | Recommended band (hard limit) | Speed / accuracy (`.cost` sentence where `cost` is set) | Level | Group | Rules |
|---|---|---|---|---|---|---|---|---|---|---|
| `exhaustiveness` (`--exhaustiveness`) | Search thoroughness | How many independent searches start from random poses; roughly proportional to time on a small machine. | searches | 8 | 8 | **4-64** (1 or more). Triage 4, standard 8, thorough 32-64; raise with box volume: 8 up to about 27,000 Å³ (30 Å cube), 16 up to 64,000 Å³ (40 Å), 32 up to 216,000 Å³ (60 Å), 64 beyond (`rules.GNINA_EXHAUSTIVENESS_BY_VOLUME`) [U][I] | This 24-thread CPU runs up to 24 searches at once, so time is nearly flat from 8 to 64 (mean 5.2 s at 4, 9.8 s at 8, 16.5 s at 32, 12.2 s at 64 on the real receptor, noise about 40 percent). Best Vina energy improved by 0.5-0.9 kcal/mol for 2 of 3 ligands going from 8 to 64 [V]. On a machine with few cores it will be about proportional [I] (`cost`) | **B** | Search effort | `GN-EXH-BOX` |
| `num_modes` (`--num_modes`) | Poses kept per molecule | The most binding poses written for each molecule. | poses | 9 | 9 | **3-9** (1 or more); poses closer than 1 Å to a better one are dropped anyway (`--min_rmsd_filter` 1) [V2] | Small effect on time; larger files | A | Results | |
| `cnn_scoring` (`--cnn_scoring`) | Neural-network scoring | When the neural network is used: not at all, to re-score final poses, or inside the search. Options: `none` "Vina-style only", `rescore` "Re-score the final poses (default)", `refinement` "Refine poses with the network (about 64x slower)", `metrorescore` "Metropolis sampling + re-score (very slow)", `metrorefine` "Metropolis sampling + refine (very slow)", `all` "Network everywhere (about 1000x slower)". | choice | `rescore` | `rescore` | `none` or `rescore`. The slow values (`slow_values` annotation) are `refinement`, `metrorescore`, `metrorefine`, `all` | `rescore` adds about 2-3 s per ligand over `none` (3.0 vs 5.7 s on the fragment; 6.8 vs 9.8 s on the real receptor). `refinement` took 367 s for one ligand against 5.7 s (64x slower here; upstream says about 10x) [V][U]. `metrorescore` had not finished after 306 s [V]. `all` is described upstream as about 1000x slower (`cost`) | **B** (two choices; slow modes behind the warning) | Scoring | `GN-CNN-SLOW` |
| `autobox_ligand` (`--autobox_ligand`) | Box from a reference molecule | Search the region around a molecule file you already have, instead of typing a box. | file | none | none | A bound ligand or a previous top pose. When set it replaces the explicit box [S: adapter chooses it first]; a multi-molecule file still defines one box [V2] | none on speed (time is almost flat from 14 to 60 Å boxes [V]); defines where it looks | M (the pocket step makes the box; the file is an id, never a path) | Search region | |
| `autobox_add` (`--autobox_add`) | Padding around the reference | Extra space added on every side of the reference molecule's bounding box. | Å | 4.0 | 4.0 | **3-8** [U] | Bigger is more search space | A | Search region | |
| `flexdist_ligand` (`--flexdist_ligand`) | Reference molecule for flexible side chains | The molecule whose neighbouring side chains may move. | file | none | none | Needs `flexdist` too (`requires`); hidden until the capability `receptor_flex` exists (`visible_if`) | | A | Protein | `GN-FLEX-PAIR` |
| `flexdist` (`--flexdist`) | Flexible side-chain distance | Every side chain within this distance of the reference molecule becomes flexible. | Å | none | none | **3.0-4.0**. GNINA lists the chosen residues in its log (for example "Flexible residues: B:18 B:109 B:110") [V]; show them. Upstream: "generally not recommended unless prior knowledge indicates pocket is highly flexible" [U]. Hidden until `receptor_flex` | 3 residues: 14.2 s; 9 residues (5 Å): 64.4 s, against 9.8 s rigid [V] (`cost`) | A | Protein | `GN-FLEX-PAIR` |
| `minimize` (`--minimize`) | Only relax the given pose | Do not search; just energy-minimise the molecule where it is. | on/off | off | off | For poses already placed by another engine. No box needed | Very fast | A | Scoring | |
| `score_only` (`--score_only`) | Only score the given pose | Do not move the molecule at all. | on/off | off | off | Same as above | Fastest | A | Scoring | |
| `cpu` (`--cpu`) | Processor threads | How many processor threads one GNINA process may use. | threads | all cores | all cores (detected) | cores / `workers` when running several at once. 1 thread: 14.7 s, 4: 5.1 s, 24: about 3.7 s for the same job [V] (`cost`) | | A | Hardware | `GN-CPU-OVERSUB` |
| `device` (`--device`) | Graphics card | Which graphics card to use. | index (counts from 0, `index_base: 0`) | 0 | 0 | Show names; the interface stores one id for all engines and converts | | A | Hardware | |
| `seed` (`--seed`) | Random seed | Makes a run repeatable. | integer | chosen for you and recorded | random | Fix for reports | | **B** | Reproducibility | |
| `reads_file` (Ligandry only, not a GNINA flag) | File GNINA reads | Hand GNINA the SDF (it decides which bonds rotate) or the prepared PDBQT (it moves exactly the audited bonds). | `auto` / `pdbqt` / `sdf` | auto (the file rule above) | n/a | `pdbqt` when you need the count to be exact | not compared | A | Protein (or Search effort) | `GN-ESTIMATED` |

**Not exposed today, recommended to expose** [S: `gnina --help`, re-read 2026-10-25]: `cnn` (which network; `fast` is
one model and ran 28 percent quicker, 4.1 vs 5.7 s [V]; the default is an ensemble of three, `dense_1_3`,
`dense_1_3_PT_KD_3`, `crossdock_default2018_KD_4` [U]; the binary lists about 70 models plus `PREFIX_ensemble`) as a
Basic "Fast / Standard" choice; `flexres` (residues by `chain:resid` instead of by distance) with `flex_max` (keep the
closest N) and `flex_limit` (hard cap); `full_flex_output`; `scoring` (`ad4_scoring`, `default`, `dkoes_fast`,
`dkoes_scoring`, `dkoes_scoring_old`, `vina`, `vinardo`; changes what `minimizedAffinity` means); `pose_sort_order`;
`min_rmsd_filter`; `cnn_rotation` (up to 24 rotations); `cnn_center_x/y/z`; `atom_terms` and `atom_term_data`
(per-atom contributions, useful for explanations); `addH` (on by default: GNINA adds ligand hydrogens itself);
`stripH`; `covalent_*` (covalent docking); `local_only`; `randomize_only`; `num_mc_steps`, `max_mc_steps`,
`num_mc_saved`, `temperature`; `no_gpu`; `--config`.

#### 3.2.2 Presets

Values of `engines/presets.py` [S]; times measured on the real receptor [V]:

| Preset | Values | Time per ligand | Notes |
|---|---|---|---|
| **Fast triage** | `exhaustiveness` 4, `num_modes` 3, `cnn_scoring` rescore (`cnn fast` once exposed) | 5.2 s (4.3 s with `cnn fast`) | Fixed per-process cost dominates; see 3.2.3 |
| **Balanced** (default) | `exhaustiveness` 8, `num_modes` 9, `cnn_scoring` rescore (the engine defaults) | 9.8 s (6.7-14.8) | The owner's "about 5 s" matches a smaller receptor or a faster start |
| **Max accuracy** | `exhaustiveness` 64, `num_modes` 9, `cnn_scoring` rescore | 12.2 s | CNN refinement modes are not in presets (card note). Offer `refinement` as a separate "Refine the top hits" action on a few ligands; it costs minutes per ligand here |

Rates the plan quotes before the first molecule (`plan/presets.RATES`): Fast 4.5-6.5, Balanced 8.5-12, Max 11-15,
Custom 5-15 s per molecule, evidence `estimate` [S]. When GNINA is the slowest selected engine the plan says so
(`GN-SLOW-PART`: "GNINA is the slow part: about {seconds} s per molecule on this protein").

Add "plus flexible side chains" only as an explicit, labelled option after the pocket is known to move, and only once
the `receptor_flex` capability exists.

#### 3.2.3 Time per ligand [V]

| Setting | Fragment (81-atom receptor) | Real receptor (14,938 atoms) |
|---|---|---|
| `none`, exhaustiveness 8 | 3.0 s | 6.8 s |
| `rescore`, exhaustiveness 8 (default) | 3.6-5.7 s (box size 14-60 Å made no difference) | 9.8 s (6.7-14.8) |
| `rescore`, `cnn fast` | 4.1 s | 4.3 s at exhaustiveness 4 |
| exhaustiveness 32 | 12.7 s | 16.5 s |
| exhaustiveness 64 | | 12.2 s |
| `refinement` | 367 s | |
| `metrorescore` | more than 306 s (killed) | |
| five ligands in ONE process | 6.1 s each | 6.6 s each (33 percent less than one process per ligand) |
| fixed cost of one process (exhaustiveness 1, no CNN) | about 3 s | 4.8 s (reading and typing the 15k-atom PDB) |
| `--no_gpu` (CPU only, 24 threads) | 93.5 s | |

GNINA accepts a multi-molecule SDF in one process, which amortises the receptor load; Ligandry starts one process per
ligand. For large receptors, batching about 20-50 ligands per process saves about a third of the time (5.13, still
open). GPU memory use was under 1 GB; the self-test samples `nvidia-smi` during the docking because GNINA never says
which device it used (memory rose by about 230 MB and utilisation reached 64 percent) [V][S].

#### 3.2.4 Warnings the interface should raise (GNINA)

| ID | Trigger | Severity | Plain message | Suggested fix | Evidence | Status 2026-10-25 |
|---|---|---|---|---|---|---|
| GN-CNN-INVALID | the adapter's old `metrics_rescore` / `metrics_refinement` | was a bug | GNINA exits with "the argument for option '--cnn_scoring' is invalid" | Fix the enum | [V] | **fixed**: `CNN_MODES = none, rescore, refinement, metrorescore, metrorefine, all` |
| GN-CNN-SLOW | `refinement`, `metrorescore`, `metrorefine`, `all` | heads-up with an estimate | "about 64 times slower here: {n} molecules would take about {days} days. Better: run it on the top 1% from the results page" (for the two unmeasured modes: "its speed could not be measured: one molecule had not finished after 5 minutes") | Run on the top 1 percent only | [V][U] | **implemented** (`rules.gn_cnn_slow`: 64x measured for refinement, 1000x from docs for `all`, base 9.8 s) |
| GN-NOBOX | no box, no `autobox_ligand`, not minimize/score-only | block | "GNINA needs to know where to look." (`BOX-MISSING` in the plan: "{engine} needs a pocket.") | Draw a box or give a reference ligand | [S] | **implemented** (`build_command` raises; plan `BOX-MISSING`) |
| GN-AUTOBOX-WINS | `autobox_ligand` set and an explicit box also present | info | "The reference ligand defines the box; the box you drew is ignored." Show the resulting box | | [S] | not written (the pocket step produces one box, so the case does not arise through the UI) |
| GN-FLEX-PAIR | only one of `flexdist`, `flexdist_ligand` set | blocker | "flexdist needs a reference molecule, and the reverse." | set both | [S] | **implemented** (`rules.gn_flex_pair`) |
| GN-FLEX-COST | flexible residues above 5 | warn | "N flexible residues: this will take about Nx longer." Show the residue list from the log | Cap with `flex_max` | [V] | not written (controls hidden) |
| GN-FLEX-LOST | flexible side chains requested, `out_flex` not requested | was a bug | The moved side chains were discarded | Pass `--out_flex` and display | [S] | **fixed**: `--out_flex <name>_flex.pdb` is passed whenever flexdist is used |
| GN-CPU-OVERSUB | `workers` x `cpu` above the core count | heads-up with fix | "Suggested CPU threads: cores / workers." | set `cpu` = cores / workers (patch) | [V] | **implemented** |
| GN-EXH-BOX | exhaustiveness below the volume rule in 3.2.1 | heads-up with fix | "A large box with low exhaustiveness is under-searched." | raise exhaustiveness to the rule's value | [U][I] | **implemented** (evidence `unverified`) |
| GN-BIG-RECEPTOR | receptor above about 5,000 atoms and one ligand per process | info | "Loading the protein costs about 5 s per ligand; batching saves a third." | | [V] | not written; `GN-SLOW-PART` covers the user-facing effect |
| GN-RANK | always | info (card) | "The pose shown is the one with the best Vina score, not GNINA's own favourite." | | [V] | **implemented** (`ALWAYS`) |
| GN-ESTIMATED | GNINA reads the SDF | info with fix | "GNINA reads the SDF and decides its own rotatable bonds, so its count here is an estimate. Use the prepared PDBQT for GNINA makes its free bonds equal this audit." | "Use the prepared PDBQT for GNINA" (patch `reads_file`) | [V] | **implemented** (`plan.py`) |
| GN-MACRO-FIXED / `ENGINE_CANNOT_HONOUR/rings` | a molecule with an opened ring and GNINA selected | Decision + heads-up | "GNINA will treat {n} large rings as rigid" | accept, or leave those molecules out for GNINA | [V] | **implemented** |
| GN-INIT-POSE | log line "initial pose not within box" | suppress | Harmless: the input conformer sits outside the box before docking | Do not show as an error | [V] | not written (log lines are streamed raw) |
| GN-CNN-GRID | ligand longer than about 24 Å | info | "The network sees a cube of about 24 Å; very long ligands (long peptides) are scored on a part." | | [I] | constant `CNN_CUBE_A` exists as a card constraint (evidence `unverified`); no per-molecule check |
| GN-RECEPTOR-RIGID | `flexdist` empty | info | "The protein is held rigid (flexible side chains: none)." | | [V] | **implemented** (card sentence) |
| GN-NO-GPU | no NVIDIA GPU, or `--no_gpu` | warn | "GNINA works on CPU but is about 20-30 times slower (93.5 s against 3-4.4 s for the same ligand with 24 CPU threads)." | Remote GPU | [V] | manifest caveat text exists ("about 93 s instead of 3 to 4 s per molecule here"); no runtime rule |
| GN-BLACKWELL | GPU compute capability 12.0 | info | GNINA's official CUDA 12.8 binary runs on the RTX 5070 and uses the GPU [V]. The 64-fold `refinement` slowdown, against 10-fold upstream, could be a Blackwell effect; not verified [I] | | [V][I] | self-test confirms GPU use per host |

### 3.3 Vina-GPU 2.1 (`vina-gpu`, short `vg`)

Status here: **not runnable on this host** (no OpenCL) [V], and never run on any Ligandry host, so the card shows the
chip `Not verified`, no time, and every claim below is [U] (upstream README fetched 2026-10-13), [S] (adapter code) or
[I]. Calibrate on an OpenCL host (native Linux with an NVIDIA, AMD or Intel GPU and a working ICD loader) before showing
any time estimate; the plan prints `X-NOT-VERIFIED:vina-gpu` ("Vina-GPU was never run on this computer: no time
estimate and every claim about it is marked Not verified") [S].

**Needs.** Receptor PDBQT (Meeko, the same file as for AutoDock-GPU: `receptor_format = "pdbqt"`), ligand PDBQT with a
torsion tree, an explicit box, an OpenCL runtime. Three variants ship in one repository [U]: `AutoDock-Vina-GPU-2.1`
(the full algorithm, box under 100 x 100 x 100 Å), `QuickVina2-GPU-2.1` and `QuickVina-W-GPU-2.1` (faster, heuristic
variants, box under 70 x 70 x 70 Å). The box limit is tied to a compile switch (`-DSMALL_BOX` / `-DLARGE_BOX`) [U];
check what Ligandry's `make source` produces. The GPU kernels are compiled the first time and cached as
`Kernel1_Opt.bin` and `Kernel2_Opt.bin` in the folder named by `opencl_binary_path` ("this would take some time at the
first use" [U]). At least 8 MB of stack is required [U]. The upstream tool also has a batch mode, `--ligand_directory`,
which the adapter does not use [S][U]. It has no flexible-receptor option. `detect()` takes the first variant folder
that exists, in the order Vina-GPU, QuickVina2, QuickVina-W, and runs that one whatever `variant` says [S].

**Command built** [S]: `<variant binary> --receptor R --ligand L --output_directory W --center_x/y/z --size_x/y/z
--thread 8000 --num_modes 9 [--search_depth D] [--opencl_binary_path P]`. One process per ligand.

**Returns.** `<ligand>_out.pdbqt` with up to `num_modes` poses; each has `REMARK VINA RESULT: <kcal/mol> <rmsd lb>
<rmsd ub>`. Ligandry takes the lowest score (`score`, lower is better) and `n_poses`. Vina scores run roughly -3 to
-12 kcal/mol and are not on the AutoDock4 scale, so never mix them in one table without saying so.

#### 3.3.1 Parameters

| Key (CLI) | Label | One-sentence help | Unit | Ligandry default | Engine default (Reset) | Recommended band (hard limit) | Speed / accuracy | Level | Group | Rules |
|---|---|---|---|---|---|---|---|---|---|---|
| `variant` | Algorithm | Which of the three GPU Vina programs runs; today Ligandry runs the one it finds installed, so this value is shown but not honoured (`ignored: true`). Options: "AutoDock-Vina-GPU 2.1 (full algorithm)", "QuickVina2-GPU 2.1 (faster, box under 70 Å)", "QuickVina-W-GPU 2.1 (wide boxes, under 70 Å)". | choice | AutoDock-Vina-GPU-2.1 | same | Vina-GPU for accuracy; QuickVina2 for the fastest triage; QuickVina-W for large boxes [I] | QuickVina variants are faster and slightly less thorough [I] | M (read-only, "ignored") | Search effort | `VG-BOX` (the ceiling depends on it) |
| `thread` (`--thread`) | Parallel search lanes | How many searches run side by side on the GPU. | lanes | 8000 | 8000 (Vina-GPU and QuickVina-W), 5000 (QuickVina2) [U] (`THREAD_DEFAULT`) | **4000-10000** (1-10000; upstream: "preferably less than 10000") | More lanes: more thorough and better GPU use, a little slower per ligand (`cost`) | **B** | Search effort | |
| `search_depth` (`--search_depth`) | Search depth | How many steps each lane takes; blank lets the program choose per molecule. | steps | automatic ("heuristically determined" [U]) | automatic | Leave automatic. Manual: about half of the automatic value for triage, double for maximum [I]. The automatic number is not shown unless the program is built with `-DDISPLAY_ADDITION_INFO` [U] | Time grows in proportion to depth (`cost`) | A | Search effort | |
| `num_modes` (`--num_modes`) | Poses kept per molecule | The most binding poses written for each molecule. | poses | 9 | 9 | 1-20 [I: inherited from Vina; the README does not list it, check `--help` on the build] | Small | A | Results | |
| `opencl_binary_path` (`--opencl_binary_path`) | Kernel folder | The folder holding the compiled GPU kernels. | folder | blank in the adapter | none listed upstream | Set it to the folder of the executable, automatically; a blank value is probably an error [I] (5.11) | The first run compiles kernels (slow); later runs reuse them | M | Hardware | |

**Not exposed, worth knowing** [U]: `--rilc_bfgs 1` (the RILC-BFGS optimiser, on in the recommended configuration),
`--ligand_directory` (batch), `--output_directory`. A random seed and `--energy_range` may exist as in Vina [I]; the
schema has no `seed`, so the plan's seed is not passed to Vina-GPU and a run is not repeatable (5.11).

#### 3.3.2 Presets (all unverified; `engines/presets.py` values [S])

| Preset | Values | Expected |
|---|---|---|
| **Fast triage** | `thread` 4000, `num_modes` 3 (variant unchanged: the adapter cannot switch it) | fastest; ranking of the top quartile only |
| **Balanced** | `thread` 8000, `num_modes` 9 | upstream's recommended configuration |
| **Max accuracy** | `thread` 10000, `num_modes` 9 (`search_depth` 2 x automatic once the automatic value can be read back) | roughly twice the time of Balanced [I] |

Time per ligand: not measured and not shown. Published speed-ups of Vina-GPU over CPU Vina are large (tens of times)
but the README gives no number [U]; a desktop GPU might do 0.1-1 s per drug-like ligand plus a first-run kernel compile
[I]. The adapter starts one process per ligand, which repeats OpenCL start-up (likely 1-3 s [I]); switch to
`--ligand_directory` batches before quoting a throughput.

#### 3.3.3 Warnings the interface should raise (Vina-GPU)

| ID | Trigger | Severity | Plain message | Suggested fix | Evidence | Status 2026-10-25 |
|---|---|---|---|---|---|---|
| VG-NO-OPENCL | host has no OpenCL platform | blocker (engine `not_available` on the card) | "Vina-GPU needs OpenCL. This computer has no OpenCL driver. On WSL2 the NVIDIA driver offers CUDA only." | Run it on a native Linux GPU host; a CPU OpenCL runtime (pocl) may run it very slowly [I] | [V] | **implemented** (`rules.vg_no_opencl`, manifest `needs = ["opencl"]`, WSL info text) |
| VG-BOX | any edge at or above 100 Å (Vina variant) or 70 Å (QuickVina variants) | blocker | "Vina-GPU stops at {n} Å for this algorithm." | Shrink, or choose the Vina variant | [U] | **implemented** (`rules.vg_box`, `pocket.check_box`), evidence `unverified` |
| VG-THREAD | `thread` above 10000, or QuickVina2 not at its own default | warn | "Upstream advises under 10000 lanes." | | [U] | schema `maximum` 10000; `THREAD_DEFAULT` per variant is in the card constraints; no rule |
| VG-FIRST-RUN | no kernel binaries in the kernel folder | info | "First run on this GPU compiles the kernels; this takes a while." | | [U] | not written |
| VG-NO-KERNEL-PATH | `opencl_binary_path` blank | warn | "Kernel folder not set." | Auto-fill | [U][I] | not written (5.11) |
| VG-ATOM-TYPES | ligand with B, Si or another element the Vina scoring function does not type | warn | "This element is scored differently or not at all by Vina; AutoDock-GPU handles boron and silicon through an extra parameter file that Ligandry writes only for its own maps." | Use AutoDock-GPU for this ligand | [S][I] | not written |
| VG-MACROCYCLE / `ENGINE_CANNOT_HONOUR/rings` | ligand with `CG0`/`G0` glue atoms | warn | "Macrocycle closure atoms may not be understood by this Vina version." | Rigid ring or another engine | [I] | honours table says `opened_ring: changed`; the planner raises the rings Decision only for GNINA today |
| VG-LIG-LIMIT | very large or very flexible ligand | warn | "Kernels use fixed-size arrays; the README states no ligand limit, so test before a big run." | | [U][I] | not written; quality bands (15 / 25) apply, evidence `unverified` |
| VG-RECEPTOR-RIGID | always | info | "The protein is held rigid." | | [U] | **implemented** (card sentence, `X-REC-RIGID`) |
| VG-WSL | host is WSL2 | info | See VG-NO-OPENCL | | [V] | **implemented** (sentence appended when `wsl`) |
| VG-VARIANT-IGNORED | always | info | "Ligandry runs the Vina-GPU variant it finds installed; the choice shown is not applied yet." | | [S] | `ignored: true` annotation; the form must render it read-only |

### 3.4 Boltz-2 (`boltz2`, short `b2`)

Status here: not installed, never run on a Ligandry host; card chip `Not verified`, no time. Everything is [S]
(adapter code), [U] (upstream `docs/prediction.md` and `main.py`, fetched 2026-10-13) or [I].

**What it is.** Boltz-2 does not dock. It predicts the complex of one protein sequence and one ligand from scratch
(co-folding) and adds an affinity head. The box, the torsions and the receptor's rigidity are not settings: both
partners are generated (every entry of its honours table is `not_applicable`; a rigid-body or frozen-bond request
raises `ENGINE_CANNOT_HONOUR/internal` [S]). The user's box is only usable as an optional soft hint.

**Needs.** The protein as a sequence (the adapter reads the CA atoms of ONE chain of the receptor PDB, first chain unless
chosen; residues missing from the file are dropped and unknown ones become `X` [S: `seq.py`]); a multiple sequence
alignment (MSA: `server` = ColabFold at `https://api.colabfold.com` by default [U], `empty`, or an `.a3m`/`.csv` file);
the ligand as a SMILES string. Weights and the CCD library download into `~/.boltz` on first use [U], several GB [I].
Accepts a single YAML file or a directory of YAML files in one process [U: `check_inputs`], which the adapter does not
use (one process per ligand). The alignment is a **Decision with no default** before Start (`msa_server`, UX_SPEC
4.4): "Boltz-2 needs an evolutionary alignment of your protein. Use the free ColabFold server (your protein's sequence
is sent to api.colabfold.com), choose your own alignment file, or skip it (less accurate)." The server option is
disabled offline [S: `rules.msa_server_decision`].

**Command built** [S]: `boltz predict <name>.yaml --out_dir W --accelerator gpu --devices 1 --diffusion_samples 1
--recycling_steps 3 --sampling_steps 200 --output_format pdb --override [--use_msa_server]
[--diffusion_samples_affinity 5 --sampling_steps_affinity 200 [--affinity_mw_correction]] [--use_potentials]
[--no_kernels] [--seed S]`. The YAML holds the sequence (chain `A`), the ligand SMILES (chain `B`), an optional pocket
constraint and the affinity property. `--use_msa_server` is only passed while no cached alignment exists for the
sequence: `msa_cache` looks the alignment up by the sequence's hash before the run and harvests it from
`boltz_results_*/msa/` afterwards, so the server is asked once per protein (written defensively, never run, P1 to
verify) [S].

**Returns** [U] (per ligand, under `<out>/predictions/<name>/`):

| File | Content |
|---|---|
| `<name>_model_0.pdb` (or `.cif`) | The predicted complex. Additional samples are `model_1...`, ordered by confidence, so `model_0` is the top one; the adapter reads only `model_0` |
| `confidence_<name>_model_0.json` | `confidence_score` (= 0.8 x complex pLDDT + 0.2 x ipTM, 0-1, higher is better), `ptm`, `iptm`, `ligand_iptm`, `protein_iptm`, `complex_plddt`, `complex_iplddt`, `complex_pde`, `complex_ipde`, `chains_ptm`, `pair_chains_iptm` |
| `affinity_<name>.json` | `affinity_probability_binary` (0-1, probability the ligand is a binder, higher is better), `affinity_pred_value` (log10 of IC50 in µM, lower is stronger), plus per-ensemble-member `..._value1/2` and `..._binary1/2` |

Ligandry's `Result`: `score` = `binder_probability` (higher better) or `affinity_value` (lower better) by
`primary_score`; every numeric field of both JSONs lands in extras; without affinity the score is `confidence_score`.

How to read them, in the engine authors' words [U]: the binder probability "should be used to detect binders from
decoys, for example in a hit-discovery stage"; the affinity value "should only be used when comparing different active
molecules, not inactives" and belongs in hit-to-lead work. On their scale -3 is a strong binder, 0 moderate, 2 a weak
binder or decoy. Conversion to an energy-like number: pIC50 in kcal/mol = (6 - y) x 1.364, with y the predicted value
[U]; to put it on a docking-style "more negative is better" axis use the negative of that (my convention, [I]).

**Limits.** The affinity ligand must have at most 128 atoms (heavy atoms plus the hydrogens RDKit keeps); the authors
advise against ligands "significantly larger than 56 atoms" (`B2-LIG-SIZE`: blocker above 128, heads-up above 56
[S]). One small-molecule binder per affinity request. Protein targets only; RNA, DNA or cofactor targets give
unreliable output [U].

#### 3.4.1 Parameters

| Key (CLI) | Label | One-sentence help | Unit | Ligandry default | Engine default (Reset) | Recommended band (hard limit) | Speed / accuracy | Level | Group | Rules |
|---|---|---|---|---|---|---|---|---|---|---|
| `protein_chain` | Protein chain | The one chain of your structure that is folded. | chain id | first chain | none | Choose explicitly. Only this chain is modelled, even if the target is a dimer | Folding a second chain doubles the size [I] | **B** | Protein | `B2-CHAINS` |
| `protein_sequence` | Sequence override | Use this sequence instead of the one read from the structure. | letters | from the file | none | Use when residues are missing in the file | | A | Protein | |
| `predict_affinity` | Predict binding affinity | Also estimate whether and how strongly the molecule binds. | on/off | on | on | On for screening. Off returns only the structure and `confidence_score` | Adds an affinity model run [I] (`cost`) | **B** | Scoring | `B2-LIG-SIZE` |
| `primary_score` | Rank by | Which affinity number orders the results. Options: `binder_probability` "Binder probability (finds binders among decoys)", `affinity_value` "Affinity value (ranks known actives only)". | choice | binder_probability | binder_probability | Probability to find binders; affinity value only among known actives [U] | none | **B** | Scoring | `B2-SCORE-MEANING` |
| `msa` (`--use_msa_server`, YAML `msa:`) | Protein alignment | Where the evolutionary information about your protein comes from. Options: `server` "ColabFold server (sends the sequence to api.colabfold.com)", `file` "Your own .a3m or .csv", `empty` "None (less accurate)". | choice | server (but a Decision: no default is applied silently, `decision: msa_server`) | server | Compute ONCE per protein and reuse (`msa_cache`). `server` sends your protein sequence over the internet; `empty` lowers accuracy [I] | The server adds seconds to minutes per request and a network dependency (`cost`) | **B** | Protein | `msa_server` Decision |
| `msa_cache` | Alignment cache | The folder where alignments already fetched are kept, one per protein. | folder | set by Ligandry | none | never ask | avoids one server request per molecule | M | Protein | |
| `pocket_residues` (YAML `constraints: pocket`) | Binding-site hint | Receptor residues the molecule should touch. | residue positions, 1-based in the folded sequence | none | none | 3-10 residues. These are positions in the folded sequence (1 = first residue observed in the file), NOT PDB residue numbers; the interface must convert and show both [S] | Steers the pose; a wrong hint produces a wrong pose with high confidence | A | Search region | `B2-NUMBERING` |
| `pocket_max_distance` | Hint distance | How close the molecule should get to those residues. | Å | 6 | 6 | **6-8** (4-20) | | A | Search region | |
| `pocket_force` | Enforce the hint | Apply a steering force so the hint is respected, not just suggested. | on/off | off | off | Off first; on only when the site is known [U] | Slightly slower [I] | A | Search region | |
| `diffusion_samples` (`--diffusion_samples`) | Structures sampled | How many candidate complexes are generated; the best by confidence is kept. | count | 1 | 1 | 1 triage, 3-5 thorough. Only `model_0` is read by the adapter [S] | Time grows about in proportion [I] (`cost`) | A | Search effort | |
| `recycling_steps` (`--recycling_steps`) | Refinement cycles | How many times the network re-reads its own prediction. | cycles | 3 | 3 | 1 triage, 3 standard, 5 thorough [I] | Time grows with cycles; gains flatten [I] (`cost`) | A | Search effort | |
| `sampling_steps` (`--sampling_steps`) | Structure noise steps | Steps of the generative process that draws the structure. | steps | 200 | 200 | 50-100 triage, 200 standard [I] | Time grows in proportion; fewer steps are blurrier [I] (`cost`) | A | Search effort | |
| `diffusion_samples_affinity` (`--diffusion_samples_affinity`) | Affinity samples | How many structures the affinity head averages over. | count | 5 | 5 | 1 triage, 5 standard [U] | Fewer is faster and noisier (`cost`) | A | Scoring | |
| `sampling_steps_affinity` (`--sampling_steps_affinity`) | Affinity noise steps | Steps used when sampling for the affinity estimate. | steps | 200 | 200 | 100-200 [I] | Time grows in proportion (`cost`) | A | Scoring | |
| `affinity_mw_correction` (`--affinity_mw_correction`) | Correct for molecular weight | Add a size correction to the affinity value. | on/off | off | off | Try when molecules differ greatly in size [U][I] | none | A | Scoring | |
| `use_potentials` (`--use_potentials`) | Physical plausibility steering | Apply inference-time potentials to avoid clashes and bad geometry. | on/off | off | off | Off for screening, on for final poses [U] | Slower [I] (`cost`) | A | Search effort | |
| `devices` (`--devices`) | Graphics cards | How many GPUs one prediction uses (a count, not an index). | count | 1 | 1 | 1 | | A | Hardware | |
| `accelerator` (`--accelerator`) | Processor type | Run on the GPU or the CPU. Options: `gpu` "Graphics card", `cpu` "Processor (very slow)". | choice | gpu | gpu | GPU. CPU is impractically slow [I] | | A | Hardware | |
| `no_kernels` (`--no_kernels`) | Compatibility mode | Turn off the custom CUDA kernels. | on/off | off | off | Switch on automatically if the first prediction fails with a `cuequivariance` or kernel error [U] | Slower and more memory [I] | A | Hardware | `B2-KERNELS` |
| `output_format` (`--output_format`) | Structure file type | PDB or mmCIF. | choice | pdb | **mmcif** (Boltz default) | Keep pdb: the adapter looks for `*_model_0.pdb` first, then `.cif` [S] | none | M | Results | |
| `seed` (`--seed`) | Random seed | Makes the sampling repeatable. | integer | chosen for you and recorded | none (unseeded) [U] | Fix for reports | | **B** | Reproducibility | |

**Not exposed, worth knowing** [U]: `step_scale` (default 1.5 for Boltz-2; lower gives more diverse samples),
`max_parallel_samples` (default 5), `msa_server_url` (point at a private mmseqs server), `msa_pairing_strategy`,
`max_msa_seqs`, `subsample_msa`, `num_subsampled_msa`, `num_workers`, `write_full_pae/pde`, `--cache` (weights folder, for
offline installs), `--checkpoint`, templates, covalent ligands, other chains (DNA, RNA, ions, cofactors by CCD code),
contact constraints.

#### 3.4.2 Presets (all unverified; `engines/presets.py` values [S]; no Boltz run was possible here)

| Preset | Values | Intent |
|---|---|---|
| **Fast triage** | `recycling_steps` 1, `sampling_steps` 100, `diffusion_samples` 1, `diffusion_samples_affinity` 1, `sampling_steps_affinity` 100, `use_potentials` off | ranks by binder probability only; expect extra noise in the probability |
| **Balanced** | the upstream defaults: `recycling_steps` 3, `sampling_steps` 200, `diffusion_samples` 1, `diffusion_samples_affinity` 5, `sampling_steps_affinity` 200, `use_potentials` off | the authors' reference configuration |
| **Max accuracy** | `recycling_steps` 5, `diffusion_samples` 5, `sampling_steps` 200, `diffusion_samples_affinity` 5, `sampling_steps_affinity` 200, `use_potentials` on | for the final shortlist, not for libraries |

Time per ligand: not measured and not shown. Plan for tens of seconds per complex on a data-centre GPU for a protein of
about 300 residues, several times longer on an 8 GB laptop GPU, and a real risk of running out of GPU memory above a
few hundred residues (the thesis target has 491 residues per chain) [I]. Each process also reloads the model, which
adds a fixed cost per ligand [I]. Calibrate on a real install and set the estimator from the measurement.

#### 3.4.3 Warnings the interface should raise (Boltz-2)

| ID | Trigger | Severity | Plain message | Suggested fix | Evidence | Status 2026-10-25 |
|---|---|---|---|---|---|---|
| B2-LIG-SIZE | atoms above 128 (blocker) or above 56 (heads-up) | blocker / heads-up | "Boltz-2's affinity module stops at 128 atoms." / not trained far above 56 | Skip affinity or use docking | [U] | **implemented** (`rules.b2_lig_size`) |
| B2-MSA-SERVER (`msa_server` Decision) | `msa` = server | Decision before Start, 409 `DECISIONS_OPEN` until answered | "Your protein's sequence is sent to api.colabfold.com." | Own MSA file, or a private server URL | [U] | **implemented** as a Decision with three options |
| B2-MSA-REPEAT | `msa` = server and more than 1 ligand | was a bug | The server was queried again for every ligand | Fetch once and pass the file | [S][U] | **fixed in code, unverified**: `msa_cache` (5.9) |
| B2-CHAINS | receptor PDB has more than 1 protein chain | heads-up | "Only chain A is modelled. If your pocket is between chains A and B the prediction will not contain it." | Fold both chains (needs a code change) or use docking | [S] | **implemented** (`rules.b2_chains`) |
| B2-NUMBERING | `pocket_residues` given | warn | "Residue numbers are positions in the modelled sequence, not PDB numbers." Show the mapping | Convert | [S] | not written |
| B2-UNKNOWN-RES | sequence contains `X` | warn | "Non-standard residues in the sequence were replaced by X." | Edit sequence | [S] | not written |
| B2-NOT-DOCKING | always | info | "Boltz-2 does not use this box. Ligandry will check where its poses landed and flag any that are outside it." | | [S] | sentence in `plan.json`; the after-the-fact pose check is **not written** |
| B2-SCORE-MEANING | `primary_score` = affinity value | info | "This number only ranks molecules that already bind. Use the binder probability to separate binders from non-binders." | | [U] | not written |
| B2-NONPROTEIN | target is RNA, DNA or a cofactor | warn | "Output is unreliable for non-protein targets." | | [U] | `T-NO-PROTEIN` blocks a DNA-only file at upload; no Boltz-specific rule |
| B2-GPU-MEM | protein length above the card's capacity | warn | "This protein may not fit in this GPU's memory." | Remote GPU | [I] | not written (manifest says `vram_min_mb = 8000` [I]) |
| B2-KERNELS | first run fails with a kernel or `cuequivariance` error | auto-retry | Retry with `no_kernels` and say so | | [U] | not written |
| B2-BLACKWELL | GPU compute capability 12.0 | warn until verified | The PyTorch installed with `boltz[cuda]` must carry `sm_120` kernels | Self-test after install | [I] | **implemented** as the "kernels" self-test scope (`torch.cuda.get_arch_list()` check) |
| B2-FIRST-RUN | no weights in the cache folder | info | "The first run downloads several GB of model files." | | [U][I] | manifest text only |
| B2-NO-FLEX-SETTING / `ENGINE_CANNOT_HONOUR/internal` | always; rigid or frozen request | info; Decision | "The model generates the molecule's shape itself." / "Boltz-2 decides how the molecule moves; a rigid body or frozen bonds cannot be requested." | | [S] | **implemented** |

### 3.5 DynamicBind (`dynamicbind`, short `db`)

Status here: not installed, never run on a Ligandry host, and **blocked on this GPU** (`DB-BLACKWELL`: "DynamicBind
is blocked on this graphics card. Its PyTorch stack predates this GPU generation. It stays blocked until it is
verified."; manifest `blocked_when gpu:blackwell`, owner decision OD5) [S]. [S] adapter, [U] upstream
`run_single_protein_inference.py` (downloaded and read in full) and README, [I] otherwise.

**What it is.** A diffusion model that places the ligand anywhere on the protein (blind docking) and lets the protein
move to accommodate it. There is no box. This is the engine behind DBSA.

**Needs.** A protein PDB (cleaned by the engine itself: "remove non-standard amino acids, water molecules, or small
molecules" [U], which deletes cofactors such as FAD or NADPH from the pocket; the receptor Decision text says so); a
CSV with a column named `ligand` holding SMILES (`ligands.csv`, row order defines the pose names `idx_N` [S]); a CUDA
GPU; two conda environments (inference and relax) and the model checkpoints (`workdir/`, about 9 GB with the
environments) [S: manifest]. The pinned stack is PyTorch 2.0 with CUDA 11.7 [S].

**Mode used by Ligandry: `--hts`.** In this high-throughput mode the script embeds the protein once with ESM2, then runs
`screening.py` in batches of 5 complexes and stops: "hts complete." There is **no relaxation step and no movie** in this
mode; those live in the other branch of the script [U: source read]. So `no_relax` and `num_workers` do nothing and
are now annotated `managed`, `ignored`, hidden unless `screening_mode` is false, and no longer passed on the command
line [S].

**Command built** [S]: `<inference python> run_single_protein_inference.py <receptor> ligands.csv --hts --header H
--results W/results --savings_per_complex 3 --samples_per_complex 10 --inference_steps 20 --device 0 --seed 42
--python <inference python> --relax_python <relax python> [--rigid_protein]`, run from the script's folder.

**Returns.** `affinity_prediction.csv` (one row per ligand: the official affinity, the lDDT-weighted mean over poses,
capped at 15) and `complete_affinity_prediction.csv` (one row per pose with `affinity` and `lddt`) in
`results/<header>/` [S][U]. `affinity` is a predicted pKd-like value (higher = stronger); `lddt` is a pose-confidence
between 0 and 1 (higher = better; about 0.5 usable and 0.7 high as a rule of thumb [I]). The adapter's `Result` carries
the official affinity as `score` (higher better), `lddt` (best pose), `lddt_mean`, `affinity_best_pose`, `n_poses`,
and no pose file, so the interface cannot show a DynamicBind pose today (`DB-POSES-LOST`, an always-on card notice) [S].

#### 3.5.1 Parameters

| Key (CLI) | Label | One-sentence help | Unit | Ligandry default | Engine default (Reset) | Recommended band (hard limit) | Speed / accuracy | Level | Group | Rules |
|---|---|---|---|---|---|---|---|---|---|---|
| `samples_per_complex` (`--samples_per_complex`) | Poses generated | How many candidate complexes the model draws per molecule. | count | 10 | 10 (script default [U]) | **5-40** | Time grows in proportion; more samples find better poses [I] (`cost`) | **B** | Search effort | |
| `savings_per_complex` (`--savings_per_complex`) | Poses saved | How many of those poses are written out. | count | 3 (the DBSA setting) | **10** (the script's own default; the README's docking example uses 40) [U] | 3 for screening, 10-40 for a single molecule | Output size; no relaxation cost in screening mode | A | Results | |
| `inference_steps` (`--inference_steps`) | Diffusion steps | How many coordinate updates the model takes (also the movie frames). | steps | 20 | 20 | **20**; both upstream examples use it [U] | Time grows in proportion; the model was trained for this value [I] (`cost`) | A | Search effort | |
| `rigid_protein` (`--rigid_protein`) | Keep the protein rigid | Do not let the protein move. | on/off | off (protein moves) | off | Off. Turning it on removes the point of this engine [U: the code then drops `--protein_dynamic`] | Possibly faster [I] | **B** | Protein | |
| `no_relax` (`--no_relax`) | Skip relaxation | Skip the final physics clean-up of the structures. | on/off | off | off | HIDDEN in screening mode: no effect with `--hts` [U] (`ignored`, `visible_if screening_mode == false`) | none (no-op) | M | Results | `DB-NO-RELAX` |
| `num_workers` (`--num_workers`) | Relaxation workers | Processes used for the final clean-up. | count | 4 | **20** (script) | HIDDEN in screening mode (`ignored`) | none (no-op) | M | Hardware | |
| `device` (`--device`) | Graphics card | Which graphics card to use. | index (counts from 0, `index_base: 0`) | 0 | 0 | Show names; sets `CUDA_VISIBLE_DEVICES` [U] | | A | Hardware | |
| `seed` (`--seed`) | Random seed | Makes the sampling repeatable. | integer | 42 | 42 | Fix and print | | **B** | Reproducibility | |
| `python`, `relax_python` | Environment interpreters | The interpreters of the two DynamicBind environments. | path | auto-detected in the prefix | none | Never ask | | M | Hardware | |

**Not exposed** [U]: `--movie` (not available with `--hts`), `--paper` (original paper model), `--model`, `-s` (SDF
ligand input), `--no_clean`, `--no_inference`.

#### 3.5.2 Presets (all unverified; `engines/presets.py` values [S])

| Preset | Values |
|---|---|
| **Fast triage** | `samples_per_complex` 5, `savings_per_complex` 1, `inference_steps` 20, protein flexible |
| **Balanced** | `samples_per_complex` 10, `savings_per_complex` 3, `inference_steps` 20, protein flexible (the DBSA configuration with the script's default sample count) |
| **Max accuracy** | `samples_per_complex` 40, `savings_per_complex` 10, `inference_steps` 20, protein flexible; for a shortlist |

Time per ligand: not measured and not shown; plan for seconds to about a minute per ligand in screening mode on a
supported GPU (`--hts` batches 5 complexes), minutes in the non-HTS docking-with-relaxation mode [I]. DBSA ran one
process per ligand and reloaded the model each time; Ligandry's batch call avoids that.

#### 3.5.3 Warnings the interface should raise (DynamicBind)

| ID | Trigger | Severity | Plain message | Suggested fix | Evidence | Status 2026-10-25 |
|---|---|---|---|---|---|---|
| DB-BLIND | always | info | "DynamicBind does not use this box. Ligandry will check where its poses landed and flag any that are outside it." | | [U] | sentence in `plan.json`; the pose check cannot exist until poses are collected |
| DB-FLEX-STATEMENT | always | info | "The protein is allowed to move." or, with the switch, "The protein is held rigid." | | [U] | card sentence exists; the rigid variant is **not conditional** yet (5.10) |
| DB-NO-RELAX | screening mode | info (card) | "No box is used. Poses are not relaxed in screening mode." | | [U] | **implemented** (`ALWAYS`) |
| DB-BLACKWELL | GPU compute capability 10.x or 12.x | blocker (card `not_available`) | "DynamicBind is blocked on this graphics card. Its PyTorch stack predates this GPU generation. It stays blocked until it is verified." | Remote GPU backend or the container image | [S] | **implemented** (`rules.db_blackwell`, OD5) |
| DB-CLEANING | receptor has waters, cofactors or ligands | warn | "DynamicBind removes waters and small molecules, including cofactors (FAD, NADPH) that shape the pocket." | | [U] | the receptor Decision option text says "DynamicBind: always removes them"; no run-time notice |
| DB-POSES-LOST | always today | info (card) | "This engine's poses are not saved yet" | Collect the pose SDF/PDB files | [S] | **implemented** as a notice; the defect stays (5.10) |
| DB-SCORE-DIR | consensus | info | "Higher affinity is better here (the opposite of docking energies)." The legacy `dbsa_legacy` recipe inverts it on purpose and ranks the weakest binders first | | [S] | **implemented** (`ALWAYS`, recipe note) |
| DB-BATCH | one process per batch | info | Progress and pause act per batch | time-sized batches | [S] | **implemented** (`BatchPlanner`; without an estimate the pilot batch is 10 molecules) |
| DB-GPU-MEM | protein size above the card's memory | warn | ESM2 (650M parameters) plus the diffusion model; calibrate | | [I] | not written (manifest `vram_min_mb = 8000` [I]) |
| DB-LIGAND-INPUT | ligand without SMILES | skip ligand | "DynamicBind needs a SMILES; none could be made." | | [S] | **implemented** (`prepare_batch` raises; the prep stage derives SMILES from structures and sequences) |
| DB-INTERNAL / `ENGINE_CANNOT_HONOUR/internal` | rigid or frozen request | Decision | "DynamicBind decides how the molecule moves; a rigid body or frozen bonds cannot be requested." | | [S] | **implemented** |

---

## 4. Cross-engine warnings

Engine-specific warnings are in 3.1.4, 3.2.4, 3.3.3, 3.4.3 and 3.5.3. These apply across engines. Every warning states
what is wrong, what it will cost, and gives a one-click fix where one exists (a JSON patch on the draft, `fixes[]`).

### 4.1 Ligand level

| ID | Trigger | Severity | Plain message | Evidence | Status 2026-10-25 |
|---|---|---|---|---|---|
| X-LIG-RIGID / `RIGID_BODY` | free bonds 0 but candidate rotatable bonds above 0, for a docking engine | block (Decision) | "This molecule has N bonds that could twist, but its prepared file lets none of them move. It would be docked as one rigid piece." Fires for user-supplied PDBQT files too (a VS_UI `obabel -xr` leftover) | [V by owner] | **implemented** (2.3.1) |
| X-LIG-FROZEN | any bond frozen by amide rule, macrocycle choice or SMARTS | info | "N rotatable bonds are frozen: 4 amide, 3 by your rule." | [S] | **implemented** (audit `frozen_by_reason`, drawer) |
| X-LIG-STARTING-SHAPE | always | info | "Ring shapes, cis or trans amides and stereochemistry stay as in the starting shape." | [S] | **implemented** (`plan.json`, `NOT_SAMPLED`) |
| X-LIG-PROTONATION | acid or basic amine drawn neutral | heads-up | "{n} molecules have an acid or amine drawn neutral. They will be docked neutral." | [S] | sentence in `plan.json`; the detector is not in the worker records read here (unverified whether it fires) |
| X-LIG-PREP-FAILED / `E_PREP_FAILED:<code>` | SMILES invalid or 3D failed | failure, grouped, with the fix "Leave them out" | "{n} molecules could not be prepared." + the worker's reason; "Not docked by any engine; listed as failed. No rigid file was made." | [S][V: e2e] | **implemented** |
| X-LIG-ATOMTYPE | atom types outside the default map set (halogens, P, B, Si) | info | "Extra maps are built for {elements} found in your molecules." (they are: the grid step adds the library's types; F verified by the e2e test) | [S][V] | sentence in `plan.json` |
| X-HIGH-TORSIONS / `HIGH_TORSIONS` | molecules above the caution band | heads-up, grouped | "{n} molecules have 16+ free bonds: scores may move 1 kcal/mol between seeds" | [V] | **implemented** |
| X-LIG-SIZE-B2 | see `B2-LIG-SIZE` | | | | |

### 4.2 Receptor level

| ID | Trigger | Severity | Plain message | Evidence | Status 2026-10-25 |
|---|---|---|---|---|---|
| X-REC-RIGID / X-PROTEIN-RIGID | AutoDock-GPU, Vina-GPU, GNINA without flexible residues | info, always visible in the run summary | "The protein is held still for AutoDock-GPU, Vina-GPU and GNINA. Flexible side chains are not available yet." | [S] | **implemented** (`targets.py` notice and plan notice) |
| X-REC-HYDROGENS / T-NOH-ADDED | no hydrogens in the file | info | "Hydrogens were added." (at pH 7.4 with PDB2PQR/PROPKA) | [S] | **implemented** |
| X-REC-NONPROTEIN / `hetero_group:*` | HETATM groups present | Decision per group (no default); additives and waters removed by default with "Keep" fixes | "FAD x1 found (flavin adenine dinucleotide). Cofactors shape many pockets. Keep it as part of the protein?" with per-engine consequences | [U][S] | **implemented** (`targets.refresh`) |
| X-REC-CHAINS / B2-CHAINS | more than 1 chain | info per engine | Boltz-2 models one chain only; the others use all kept chains | [S] | **implemented** |
| X-REC-GAPS | gaps in residue numbering near the box | warn | "Residues X-Y are missing in your file." | [I] | the analysis reports numbering gaps; no box-proximity rule |
| T-CA-ONLY, T-NMR, T-ALTLOC, T-NOT-PROTEIN, T-NO-PROTEIN, T-EMPTY, T-UNREADABLE, T-TOO-BIG | upload analysis | block / info | see 2.1 | [S] | **implemented** |

### 4.3 Run level

| ID | Trigger | Severity | Plain message | Evidence | Status 2026-10-25 |
|---|---|---|---|---|---|
| X-STOCHASTIC | any docking engine | info | "Docking is random. The same molecule can move about 1 kcal/mol between seeds at 20 runs (more for flexible ligands: up to 2.3 kcal/mol measured for a 26-torsion peptide)." Seed recorded; Replicates 1/3/5 show the spread | [V] | **implemented** (`NOT_SAMPLED` sentence, seed drawn and stored, replicates in the plan) |
| X-NO-CONTROL | no control ligand in the library | suggest | "No molecule to compare with. Add a known binder as a control in the Molecules step instead." Offer redocking of the co-crystal ligand first; a top pose within 2 Å RMSD means the box and effort are adequate [I: standard practice] | [I] | sentence in `plan.json`; the redock action is a stub (`test_saved_boxes_and_redock_stub`) |
| X-SCORES-NOT-COMPARABLE | consensus over engines | info | AutoDock4 (kcal/mol), Vina (kcal/mol), GNINA (kcal/mol, pK-like), Boltz-2 (probability, log10 IC50), DynamicBind (pKd-like) are different scales; consensus ranks after min-max normalising with the direction of every term shown (`describe_recipes().formula`) | [S] | **implemented** (recipes carry `direction` per term; `DB-SCORE-DIR` for the legacy recipe) |
| X-BOX-SEMANTICS / B2-NOT-DOCKING / DB-BLIND | Boltz-2 or DynamicBind in the run | info | They do not use the box; their poses are to be checked against it afterwards | [U] | sentences exist; the check is not written |
| X-ETA | before launch | info | Per-engine estimate from the preset rates, tagged `estimate` (AutoDock-GPU, GNINA) or "No estimate yet. The first batch will tell us." (the other three), plus map-building time and disk | [V][I] | **implemented** (`plan.py` steps and `Range` estimates; `BatchPlanner.observe` replaces the estimate with the measured rate) |
| X-BATCH-ETA | AutoDock-GPU or DynamicBind | info | Results land per batch of about 3 minutes; the progress bar moves per molecule for AutoDock-GPU from its log | [S][V] | **implemented** |
| X-ENGINE-HEALTH | engine installed but cannot start (missing library, glibc, wrong GPU generation, driver too old) | block that engine only, once | One decoded error object (`E_LIB_MISSING` naming the component or apt package that provides the library, `E_GLIBC_TOO_OLD`, `E_WRONG_ARCH`, `E_DRIVER_TOO_OLD`) instead of one failure per ligand | [S] | **implemented** (`health.diagnose`; the runner fails the engine once with the diagnosis) |
| X-NOT-VERIFIED:<engine> | Vina-GPU, Boltz-2 or DynamicBind selected | info | "{engine} was never run on this computer: no time estimate and every claim about it is marked Not verified." | [S] | **implemented** |
| X-SAMPLED-AUDIT | library audited on a stratified sample | info | "We checked a stratified sample of {audited} of {of} molecules (seed {seed}). The rest are checked as they are prepared." plus the Decision `over_limit_remainder` for molecules that turn out to exceed a limit | [S] | **implemented** |

### 4.4 Blackwell and host caveats, consolidated (RTX 5070 Laptop, compute capability 12.0, WSL2)

| Engine | What happens on this host | Evidence | How the interface learns it |
|---|---|---|---|
| AutoDock-GPU | Release binaries carry kernels up to sm_90 only, so the component is built from source with CUDA 12.9 for exactly `TARGETS={cuda_targets}` (1.5 GB of build tools stay installed). The build runs and produced every [V] number. A binary built for another card fails at the first kernel launch, not at `--version`. | [S][V][V2] | manifest `[info] gpu:blackwell`, `rebuild_on = ["gpu", ...]`; the self-test docks a molecule; `check_stale` when the GPU name changes |
| GNINA | The official CUDA 12.8 static binary runs on the card and uses it (memory +230 MB, 64 percent utilisation during a docking). The 64x `refinement` slowdown against 10x upstream is unexplained and may be a Blackwell effect [I]. | [V] | self-test with `nvidia-smi` sampling; `GN-CNN-SLOW` uses the measured 64x |
| Vina-GPU | Cannot run: NVIDIA's WSL2 driver exposes CUDA only, no OpenCL ICD. The build itself needs no GPU. | [V] | `VG-NO-OPENCL` blocker with the WSL sentence; card `not_available` |
| Boltz-2 | Needs a PyTorch wheel that carries `sm_120` kernels (`torch.cuda.get_arch_list()`); the manifest installs `boltz[cuda]` and the self-test checks the kernels before any prediction. Memory: 8 GB is the manifest's floor [I]; the 491-residue thesis chain may not fit. | [I][S] | self-test scope "kernels"; `B2-GPU-MEM` not written |
| DynamicBind | Blocked: its pinned PyTorch 2.0 / CUDA 11.7 stack has no kernels for compute capability 10.x or 12.x (owner decision OD5). | [S] | `DB-BLACKWELL` blocker; manifest `[blocked_when]` |
| Driver | `nvidia-smi` reports driver 592.02, CUDA 13.1; the engines load CUDA 12 runtimes from the `cuda-runtime` env (minor-version compatibility). The cudart probe is the authoritative comparison (`E_DRIVER_TOO_OLD`). | [V2: UX_SPEC B15, `runtime.cudart_probe`] | health record `cuda` block |

---

## 5. Gaps and defects found (ranked by how much they hurt a user)

Items 1 to 17 are the first edition's list, each with a **Status 2026-10-25** line (read from the code of that day,
and run where marked [V2]). Items 18 onward are new. Numbers are stable because the code cites them (`5, item 4`,
`5, item 9`, `5, item 16`, `5.6`, `5.12`).

1. **GNINA `cnn_scoring` menu is wrong.** `CNN_MODES` listed `metrics_rescore` and `metrics_refinement`; GNINA 1.3.3 accepts
   `metrorescore` and `metrorefine` [V]. *Status: fixed; `gnina.CNN_MODES` lists the six real names and `CNN_SLOW_MODES`
   the four slow ones [S].*
2. **Macrocycles take down the whole AutoDock-GPU engine.** Meeko's glue types `CG0`/`G0` were passed to AutoGrid4, which
   failed and marked AutoDock-GPU failed for every ligand [V]. *Status: fixed; `grid.map_types` drops `CG*`/`G*`
   (AutoDock-GPU uses the `C` map for `CG` and ignores `G`) [S]; GNINA still rejects the glue atoms and is handed the SDF
   for those molecules (3.2).*
3. **DLG parser misses positive energies.** *Status: fixed; `dlg._NUM = r"([+-]?\d+\.\d+)"` [S].*
4. **AutoDock-GPU reports setup failures with exit code 0.** *Status: fixed; `BatchLog` assigns `Error:` lines to the job
   named by `Error in setup of Job #N` and the closing "not successful" list; the per-ligand error quotes the engine
   verbatim (`ADG-REFUSED`) and the limits probe reads `more than 57` from the same lines [S].*
5. **`lsmet` and heuristics conflict.** *Status: enforced by the blocker `ADG-LS-HEUR` with a one-click fix; the adapter
   itself still builds the aborting command if a caller bypasses the rules (the legacy `POST /api/runs` body) [S].*
6. **Box and spacing limits are not validated up front.** *Status: fixed; `pocket.check_box` and `plan.py` block
   `ADG-BOX-MAX` and `ADG-SPACING` above 1.0 Å before any map is built, warn above 0.5 Å and 60 Å, and block `VG-BOX`
   per variant [S]; the API test for it currently fails for the catalogue reason (5.18) [V2].*
7. **The torsion limit is 57, not 32, in this build.** *Status: fixed; `plan/limits.py` probes the installed binary,
   reads `common/defines.h` of a source build, and keeps a version table (v1.6: 57/256/32/256; v1.5: 32) marked
   unverified; the card prints the number with its source and date [S].*
8. **Batch granularity hides progress.** *Status: fixed; `BatchPlanner` sizes batches to about 180 s from the plan's
   estimate or the measured rate (10-1,000 ligands, pilot of 10), batches are grouped by free-bond bucket, per-ligand
   progress comes from the engine's log, a stopped batch keeps finished DLGs [S].*
9. **Boltz-2 adapter.** *Status: partly fixed, unverified. The alignment is fetched once per protein through `msa_cache`
   (lookup by sequence hash, harvest after the run; never run, P1 to verify) [S]. Still one process per ligand (model
   reloaded every time; upstream accepts a directory of YAMLs); only one chain is folded (`B2-CHAINS` says so);
   `pocket_residues` are sequence positions, not PDB numbers (no conversion); `diffusion_samples` above 1 is read only
   as `model_0`.*
10. **DynamicBind adapter.** *Status: partly fixed. `no_relax` and `num_workers` are managed, ignored, hidden and no
    longer on the command line; `savings_per_complex` keeps Ligandry's 3 with the engine default 10 shown for Reset
    [S]. Still: no pose files are collected (`DB-POSES-LOST`), no box check after the fact, the card's protein sentence
    does not switch to "held rigid" when `rigid_protein` is on, and the engine is blocked on this host anyway.*
11. **Vina-GPU adapter.** *Status: made honest, not fixed. `variant` is annotated `ignored` (the adapter runs whichever
    variant is installed); `thread` defaults to 8000 for every variant while QuickVina2's own is 5000 (shown as a card
    constraint); `opencl_binary_path` is still blank by default; still one process per ligand; no `seed` parameter, so
    runs are not repeatable; nothing could be run (no OpenCL) [S].*
12. **Flexible receptors are not supported end to end.** *Status: unchanged for AutoDock-GPU (`prepare_receptor` never
    writes a rigid/flex split; `flexres` would be counted twice against maps of the full receptor); GNINA now passes
    `--out_flex` so moved side chains are saved [S]. The controls (`flexres`, `flexdist`, `flexdist_ligand`) are
    annotated `visible_if: capability receptor_flex` and stay hidden; every card says "The protein is held rigid."*
13. **GNINA overhead and pose choice.** *Status: unchanged. One process per ligand (about 5 s of fixed work on a
    15k-atom receptor; five ligands per process were 33 percent faster [V]); the reported pose is the best Vina score,
    now declared by `GN-RANK`; no torsion count from GNINA, now declared by `GN-ESTIMATED` with the PDBQT switch.*
14. **Flexibility settings are hard-wired and user PDBQT files are not audited.** *Status: fixed. The flexibility object
    (mode, amides, macrocycles, aromatic cut, polar-H rotors, symmetric tops, esters, freeze list, ring opening) is
    plumbed into Meeko through its bond-typer hook; every molecule gets an audit built from the same setup that writes
    the file, parsed back; supplied PDBQT files get an intake audit with `RIGID_BODY` and `SUPPLIED_FILE_UNAUDITED`;
    reuse is by `options_hash` [S]. Still open: verification on poses that frozen bonds stayed frozen (`FROZEN_MOVED`,
    I11) is copy only.*
15. **Engine log warnings are thrown away.** *Status: fixed; `ADG-BUDGET-CAP` per ligand with the uncapped estimate and
    the AutoStop continuation line [S].*
16. **Health probe cannot catch a wrong-generation GPU binary.** *Status: fixed; `engines/selftest.py` docks
    benznidazole with AutoDock-GPU (then probes limits) and with GNINA (sampling `nvidia-smi`), checks PyTorch kernels
    for Boltz-2 and DynamicBind, records the result with the engine, and the card state is `unknown` until a self-test
    exists, `check_stale` after 7 days or a GPU change, `needs_repair` on failure [S]. `health.diagnose` decodes loader
    output and initialises CUDA through the engine's own runtime library.*
17. **Ligand protonation and non-protein receptor groups.** *Status: partly addressed. Receptor hetero groups are
    Decisions with per-engine consequences and a synthetic cofactor fixture is tested through analysis and cleaning;
    PDB2PQR and AutoGrid behaviour on a kept cofactor is still unexercised. Ligands are still docked in the state
    written; `X-LIG-PROTONATION` is a sentence without a verified detector.*
18. **The message catalogue has no parameter entries, and the loader looks in the wrong folder** [V2]. `annotations.py`
    requires `engines.<short>.param.<key>.label` and `.help` for all 70 schema properties (and `.unit`, `.cost`,
    `.option.<v>` where annotated), `describe.py` requires `engines.<short>.card.what/protein/molecule`,
    `engines.<short>.score.<id>.label/definition`, `engines.<short>.honours.<kind>`, `engines.<short>.devices`,
    `engines.gn.reads_file.*`, `engines.gn.honours.free_bonds_pdbqt/sdf`, `engines.card.no_estimate/selftest_basis`,
    `engines.state.never_tested/selftest_failed/stale_days/gpu_changed`, `engines.*.preset.*.note`,
    `ui.evidence.unverified`. `apps/web/messages/engines.json` (56 keys) has none of them, uses `engines.ad.*` instead
    of `engines.adg.*`, and `description/reads/score` instead of `what`; and `ligandry/messages/__init__.py` reads
    `ligandry/messages/<domain>.json`, where no JSON file exists (`git ls-files` shows only `__init__.py`). Effect:
    `schema()` and `describe()` raise, `GET /api/engines` and `/schema` answer `E_INTERNAL`, and the suite stands at
    200 passed, 34 failed, 20 errors (the engine API, run API, receptor box checks, runtime health and session tests
    among the failures) instead of the 153 green the brief assumes. Appendix B lists every id; the label and help text
    for each is in the 3.x.1 tables of this note.
19. **Two preset tables disagree** [S]. `engines/presets.py` (the card and the `x-ligandry.presets` annotation) sets
    Fast triage to `nrun 10, nev 1,000,000, lsit 100`; `plan/presets.py` (what `effective_params` actually applies to
    the run) sets `nrun 10, heurmax 1,000,000, lsit 100`. `nev` caps every ligand's budget; `heurmax` only lowers the
    ceiling of the automatic budget (the measured 0.33 s figure was taken with `nev`). The plan copy also marks the
    16+ buckets `unverified` where the engine copy marks them `estimate`, and the plan applies the values of the
    dominant bucket to the whole engine while the runner batches per bucket. One table must own the values.
20. **Five parameters have a schema default that differs from the engine default and the form must say so**:
    `gbest` (on / engine off), `thread` (8000 for every variant / 5000 for QuickVina2), `savings_per_complex` (3 / 10),
    `num_workers` (4 / 20), `output_format` (pdb / mmcif). `engine_default` carries them; the "Reset" label must read
    "Reset to the engine's default" to avoid resetting Ligandry's deliberate choice unknowingly.
21. **A stub health record sits in the real data folder** [V2]. `~/.local/share/ligandry/engines/gnina/health.json`,
    written 2026-10-25T21:05:41Z, says `"version": "gnina v9.9"` with "no CUDA runtime installed in the prefix yet":
    a test with a stand-in binary wrote into the real `LIGANDRY_DATA`, not a scratch one. Tests that do not set
    `LIGANDRY_DATA` can pollute the user's engine records, and the card would show that record as the last health check.
22. **Honours for Vina-GPU opened rings is `changed` but no Decision is raised**: the planner raises
    `ENGINE_CANNOT_HONOUR/rings` only when the engine is GNINA (`plan.py`), so a Vina-GPU run with opened rings would
    pass glue atoms the engine probably cannot read [I][S].
23. **`B2-NOT-DOCKING` and `DB-BLIND` promise a pose-location check that does not exist**; the sentences say "Ligandry
    will check where its poses landed and flag any that are outside it". Either write the check (distance of the
    ligand centroid to the box) or soften the sentence before it ships.
24. **Groups in the API contract and in the code differ.** `docs/API_CONTRACT.md` 4.17 lists thirteen groups (Inputs,
    Protein flexibility, Prediction, Affinity, Mode, Algorithm, ...) and a level `expert`; `annotations.GROUPS` has seven
    and `LEVELS` three. The contract also promises `kind` (`file`, `device`, `seed`, ...) and `honoured` per property,
    and a schema-root `x-ligandry` block with `groups`, `rules` and `managed`; `annotate()` emits neither `kind` nor a
    root block. The form generator should be written against the code's seven groups and `ignored` (the inverse of
    `honoured`), or the code extended; the tables in section 3 use the code's groups.
25. **AutoDock-GPU `all_devices` and `device` can both be set**; the command takes `all` when `all_devices` is true and
    silently ignores `device`. A `requires`/`visible_if` rule (hide `device` when `all_devices`) is missing.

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

### A.1 AutoDock-GPU parameter sweep (81-atom fragment, 30 Å box, 31 ligands, seed 1, one batch each)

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

Fragment receptor (27 ligands with default atom types): box 14, 22.5, 30, 45, 60, 90 Å gave AutoGrid 0.3, 0.4, 0.6, 1.7,
3.7, 12.2 s, maps 4, 13, 24, 55, 114, 353 MB, AutoDock-GPU 0.40, 0.74, 0.83, 0.96, 1.00, 1.34 s per ligand. The real receptor
table is in 2.2.1. Limits probed: 96 Å and 100 Å at 0.375 refused by AutoDock-GPU; 60 Å at spacing 1.0 accepted; spacing 1.5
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

Fragment receptor, one ligand, box 14 Å unless stated: `none` 3.0 s; `rescore` 5.7 s (later repeats 3.6-4.4 s); `rescore` with
`cnn fast` 4.1 s; exhaustiveness 32 12.7 s; `refinement` 367 s (exit 0); `metrorescore` still running after 306 s;
`metrics_rescore` exit 1 after 0.9 s with a usage dump; box 14, 22, 30, 45, 60 Å all 3.6-4.4 s; `--cpu 1` 14.7 s, `--cpu 4`
5.1 s; `--no_gpu` 93.5 s (exit 0; 16-30 times slower than the GPU runs of the same job); GPU use confirmed with
`nvidia-smi` during a run (about 230 MB more memory, 64 percent utilisation); five ligands in one process 30.7 s. Real
receptor, three to five ligands, thesis box: defaults 9.8 s mean (6.7-14.8); `none` 6.8 s; exhaustiveness 4 with 3 modes
5.2 s; exhaustiveness 4 with `cnn fast` 4.3 s; exhaustiveness 32 16.5 s; exhaustiveness 64 12.2 s; five ligands in one
process 33.2 s in total; process overhead proxy (exhaustiveness 1, one mode, no CNN) 4.8 s; `flexdist` 3.5 Å with
reference ligand: 3 residues (B:18, B:109, B:110), 14.2 s; 5.0 Å: 9 residues, 64.4 s. Best Vina energies at
exhaustiveness 8 vs 64 for benznidazole, imipramine, donepezil: -6.29 vs -7.17, -6.06 vs -6.52, -7.40 vs -7.40.
Run-to-run timing noise is about 40 percent at these settings. Flexibility runs (SDF versus PDBQT, rigid body, frozen
bond, macrocycles) are in flexibility.md 4.9 and are the basis of the file rule in 3.2.

### A.6 Not measured (and why)

Vina-GPU (no OpenCL on this host), Boltz-2 and DynamicBind (not installed). All their times and several of their values
are [I]; the first task for whoever installs them is to run the measurements in 3.3-3.5 and replace the estimates. The
code already refuses to print a number for them (`evidence.VERIFIED_ENGINES = {autodock-gpu, gnina}`).

### A.7 Re-verification on 2026-10-25 [V2]

What was run, in a scratch directory, with `~/.ligandry` read-only and `LIGANDRY_HOME`, `LIGANDRY_DATA`,
`XDG_DATA_HOME` pointed at scratch folders:

| Run | Result |
|---|---|
| `~/.ligandry/components/autodock-gpu/autodock_gpu --version` | `AutoDock-GPU version: v1.6`, `Cuda device: NVIDIA GeForce RTX 5070 Laptop GPU` |
| `autodock_gpu -h` | the flag list of 3.1.1 and its "not exposed" paragraph, with the defaults quoted there (`--nev` 2,500,000, `--ngen` 42,000, `--heurmax` 12,000,000, `--gbest` 0, `--xmloutput` 1, `--rmstol` 2 Å, `--devnum` 1 "counting starts at 1", `--seed` "time, process id", up to three comma-separated) |
| `gnina --version` (with `runtime.cuda_environment`'s `LD_LIBRARY_PATH`) | `gnina v1.3.3 master:6fe1ce2   Built Jun 30 2026.` |
| `gnina --help` | the flag list of 3.2.1 and its "not exposed" paragraph; `--cnn_scoring (=1)` = rescore, `--exhaustiveness (=8)`, `--num_modes (=9)`, `--min_rmsd_filter (=1)`, `--autobox_extend (=1)`, `--pose_sort_order (=0)` = CNNscore, `--device (=0)`, `--cnn_rotation (=0)`, about 70 built-in CNN model names plus `PREFIX_ensemble` |
| `grep` of `common/defines.h` in the source build | `MAX_NUM_OF_ATOMS 256`, `MAX_NUM_OF_ATYPES 32`, `MAX_NUM_OF_ROTBONDS 57`, `MAX_NUM_GRIDPOINTS 256` |
| `grep` of `host/src/main.cpp` | `--devnum all` fills the device pool from `get_gpu_pool()`; `auto` and a comma list 1-65536 are also accepted |
| `python -c "REGISTRY['gnina'].schema()"` and `build_card(REGISTRY['autodock-gpu'], ...)` | both `FileNotFoundError: ligandry/messages/install.json` (5.18) |
| `apps/web/messages/engines.json` read as data | 56 keys; no `.param.`, `.honours.`, `.score.`, `.preset.` ids; card keys under `engines.ad.*` |
| `pytest -q` (whole suite, scratch home and data) | 200 passed, 34 failed, 20 errors in 57.8 s; `tests/test_adapters.py` alone 13 passed (it does not call `schema()`) |
| `~/.local/share/ligandry/engines/` (read only) | one record, `gnina/health.json` from a stub binary ("gnina v9.9"), written the same day by a test (5.21) |
| Nothing was docked on 2026-10-25 | the [V] timings of 2026-10-13 stand; the installed binaries and build are the same files (`autodock_gpu` dated Oct 12, `gnina` dated Oct 12) |

---

## Appendix B. Parameter checklist for the schema-driven form, and the catalogue ids that need text

The form generator reads JSON Schema plus the `x-ligandry` block `annotations.annotate()` adds to every property
(UX_SPEC 10.7) [S]:

| Annotation | Source | Meaning |
|---|---|---|
| `label`, `help`, `unit`, `cost_hint`, `option_labels` | catalogue `engines.<short>.param.<key>.label / .help / .unit / .cost / .option.<value>` | what the person reads; `label` and `help` are mandatory (`annotate()` raises without them) |
| `level` | `annotations.py` | `basic` (shown), `advanced` (behind Fine-tuning), `managed` (read-only in Review) |
| `group` | `annotations.py` | one of Search effort, Search region, Scoring, Protein, Hardware, Reproducibility, Results |
| `recommended: {min, max}` | `annotations.py` | the band drawn on the control, separate from the schema's hard limit |
| `engine_default` | `annotations.py` | what Reset restores; differs from Ligandry's default for `gbest`, `thread`, `savings_per_complex`, `num_workers`, `output_format` |
| `requires: [{field}, {if_value, field, equals}]`, `visible_if: {field, equals} / {capability}` | `annotations.py` | cross-field rules evaluated locally (`flexdist` needs `flexdist_ligand`; `sd`/`fire` need `heuristics` false; `no_relax` only when `screening_mode` is false; flexible-residue controls only with the `receptor_flex` capability) |
| `presets: {preset id: value}` | `presets.values_by_property` | the value each named preset sets for this property |
| `warnings: [rule id]` | `annotations.py` | rule ids the property takes part in (`ADG-RUNS-LOW`, `GN-FLEX-PAIR`, ...) |
| `ignored: bool` | `annotations.py` | the adapter does not apply the value today (`vina-gpu.variant`, `dynamicbind.num_workers`, `no_relax`); render read-only with the reason |
| `index_base`, `decision`, `slow_values`, `options` | `annotations.py` | device index conversion; the Decision a value triggers (`msa` -> `msa_server`); choice values that get the slow-mode price tag |

Not in the code (promised by `docs/API_CONTRACT.md` 4.17, see 5.24): `kind`, `honoured`, a root `x-ligandry` with
`groups`, `rules`, `managed`.

**Catalogue ids that need text, per engine** (every schema property; the proposed label, help, unit and cost sentence
are in the matching 3.x.1 table). `<short>` is `adg`, `gn`, `vg`, `b2`, `db`.

| Engine | `engines.<short>.param.<key>.label` and `.help` for | `.unit` where no annotation gives one | `.cost` (the `cost` flag is set) | `.option.<v>` |
|---|---|---|---|---|
| autodock-gpu (`adg`) | maps_fld, flexres, nrun, lsmet, heuristics, heurmax, nev, ngen, autostop, asfreq, stopstd, psize, lsit, rmstol, gbest, xmloutput, device, all_devices, seed | nrun, heurmax, nev, ngen, asfreq, psize, lsit (the annotation sets `unit` only for stopstd kcal/mol and rmstol Å) | maps_fld, nrun, heurmax, nev, autostop, psize, lsit | lsmet: ad, sw, sd, fire |
| gnina (`gn`) | exhaustiveness, num_modes, cnn_scoring, autobox_ligand, autobox_add, flexdist_ligand, flexdist, minimize, score_only, cpu, device, seed (and the Ligandry-only `reads_file` if it becomes a schema property) | exhaustiveness, num_modes, cpu (annotation sets Å for autobox_add and flexdist) | exhaustiveness, cnn_scoring, flexdist, cpu | cnn_scoring: none, rescore, refinement, metrorescore, metrorefine, all |
| vina-gpu (`vg`) | variant, thread, search_depth, num_modes, opencl_binary_path | thread, search_depth, num_modes | thread, search_depth | variant: AutoDock-Vina-GPU-2.1, QuickVina2-GPU-2.1, QuickVina-W-GPU-2.1 |
| boltz2 (`b2`) | protein_chain, protein_sequence, predict_affinity, primary_score, msa, msa_cache, pocket_residues, pocket_max_distance, pocket_force, diffusion_samples, recycling_steps, sampling_steps, diffusion_samples_affinity, sampling_steps_affinity, affinity_mw_correction, use_potentials, devices, accelerator, no_kernels, output_format, seed | diffusion_samples, recycling_steps, sampling_steps, diffusion_samples_affinity, sampling_steps_affinity, devices (annotation sets Å for pocket_max_distance) | predict_affinity, msa, diffusion_samples, recycling_steps, sampling_steps, diffusion_samples_affinity, sampling_steps_affinity, use_potentials | primary_score: binder_probability, affinity_value; accelerator: gpu, cpu |
| dynamicbind (`db`) | savings_per_complex, samples_per_complex, inference_steps, device, num_workers, no_relax, rigid_protein, seed, python, relax_python | savings_per_complex, samples_per_complex, inference_steps, num_workers | samples_per_complex, inference_steps | none |

Other ids `describe.py`, `base.py`, `gnina.py` and `presets.py` read from the `engines` domain and which the file lacks
[S][V2]: `engines.<short>.card.what`, `.card.protein`, `.card.molecule`, `.card.reads_file` (optional);
`engines.<short>.score.<id>.label` and `.definition` for every score id (`adg`: score, ki_uM, top_cluster_size; `gn`:
score, cnn_score, cnn_affinity, cnn_vs, cnn_variance; `vg`: score; `b2`: binder_probability, affinity_value,
confidence_score; `db`: score, lddt); `engines.<short>.honours.<kind>` for free_bonds, opened_ring, frozen_bonds,
rigid_body, protein (plus `engines.gn.honours.free_bonds_pdbqt` and `free_bonds_sdf`); `engines.<short>.devices`;
`engines.gn.reads_file.ring_opened`, `.chosen_pdbqt`, `.chosen_sdf`, `.differs` (with `{reason}`);
`engines.adg.preset.fast_triage.note`, `.balanced.note`, `.max_accuracy.note`, `engines.gn.preset.max_accuracy.note`;
`engines.card.no_estimate`, `engines.card.selftest_basis`; `engines.state.never_tested`, `.selftest_failed`,
`.stale_days` (`{days}`), `.gpu_changed` (`{old}`, `{new}`); `engines.limits.no_probe`, `.not_installed`,
`.probe_no_verdict`; `engines.msa_server.question`, `.option.server/file/empty.label` and `.consequence`,
`.option.server.offline`; `ui.evidence.unverified`. The rule notices `rules.py` raises must exist in `plan` or `engines`
with `title` (and `cause`, `effect`, `fixes[]` where the rule offers a fix): `ADG-LS-HEUR` (fix id `switch_budget_off`),
`ADG-LS-NOT-DOCKING`, `ADG-RUNS-LOW` (`raise_runs`), `GN-FLEX-PAIR` (`set_both`), `GN-CNN-SLOW`, `GN-CPU-OVERSUB`
(`set_cpu`), `GN-EXH-BOX` (`raise_exhaustiveness`), `GN-RANK`, `VG-NO-OPENCL`, `VG-BOX`, `B2-CHAINS`, `B2-LIG-SIZE`,
`DB-BLACKWELL`, `DB-POSES-LOST`, `DB-NO-RELAX`, `DB-SCORE-DIR`, and `E_LIMITS_PROBE_FAILED`, `E_LIB_MISSING`
(fixes `install_component`, `system_step`), `E_GLIBC_TOO_OLD`, `E_DRIVER_TOO_OLD`, `E_WRONG_ARCH` in `errors`.
`plan.json` already holds titles for most of the `plan` codes (2.2, 4), `engines.json` for the seven card notices; the
`fixes` entries with the ids above are not present in either and `notice(..., only=[...])` would then return no fix.
