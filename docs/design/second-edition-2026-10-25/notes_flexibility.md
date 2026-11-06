# Ligand flexibility in Ligandry: how it works, what was measured, and the model to build

Research notes for the designers and implementers of the Ligandry interface and preparation layer. No code was changed to
produce them. Second pass, 2026-10-25: every Meeko and worker measurement was re-run on this host with the current code,
the AutoDock-GPU limits were re-probed with Ligandry's own probe, GNINA was given 67-, 127- and 200-torsion files, and the
implementation status of the model (sections 2 and 7) was re-read from the working tree.

Evidence tags, used on every claim:

- **[ran]** executed on 2026-10-25 on this host (WSL2, Ubuntu 24.04, RTX 5070 Laptop GPU, sm_120); numbers are copied from
  real output. Scripts in Appendix A.
- **[ran-1]** executed in the first pass (2026-10-13) and **not re-run** today (real dockings and Open Babel comparisons).
  Where the repository holds a fixture that corroborates the number it is marked **[fixture]** with the file.
- **[src]** read in source (Meeko in `~/.ligandry/envs/rdkit-meeko/lib/python3.12/site-packages/meeko`, AutoDock-GPU in
  `~/.ligandry/components/autodock-gpu/src`, Ligandry in `/home/aleff/vs/Ligandry/ligandry`).
- **[inf]** inferred, not verified; each one is repeated in section 8.

Nothing under `~/.ligandry` was modified: experiments used the scratchpad, `dry_run` worker jobs, and the engines were run
only on sub-second probes and score-only calls.

Owner directives this document serves (verbatim):

1. "The interface should be state of the art and user friendly to the point no documentation is necessary. Including the
   installation process (it should also be as modular and compatible as possible considering multiple machine configurations,
   and for now only linux ubuntu)."
2. "VS_UI docked small molecules as rigid bodies - this should never happen; the user must have full control and know what is
   happening."

This note is about directive 2 (and the parts of directive 1 that follow from it: nobody should need a manual to learn that
a ligand was rigid, frozen at some bonds, or too big for an engine).

Versions in force: Meeko 0.8.0, RDKit 2026.09.1, AutoDock-GPU v1.6 (built here from source for sm_120, shallow clone of one
commit), GNINA v1.3.3, Open Babel 3.1.0. Vina-GPU, Boltz-2 and DynamicBind are **not installed** on this host, so nothing
about them is measured.

Section numbers are load-bearing: `prep/meeko_worker.py`, `plan/limits.py`, `engines/gnina.py`, `engines/autodock_gpu.py`
and `docs/UX_SPEC.md` cite 3.2, 4.6, 4.8, 4.9, 6.3 to 6.9 and 7.2 to 7.4 by number. They were kept.

---

## 0. Read this first

1. **The default path is flexible and, since the first pass, audited.** `prep/meeko_worker.py` builds a per-bond ledger from
   the *same* Meeko setup that writes the PDBQT, parses the file back, and fails the molecule if the two disagree. Re-run
   today on 40 molecules: every count in the first pass's tables reproduced exactly (4.1, 4.4, 4.5). **[ran]**
2. **There are three different numbers per ligand and they disagree.** RDKit strict rotatable bonds, Meeko `TORSDOF`, and the
   number of `BRANCH` lines actually written. The engine moves and charges for the `BRANCH` count. `TORSDOF` is wrong as
   "the torsion count" for every opened macrocycle (muscone: `TORSDOF 0`, 14 `BRANCH`; erythromycin A: 12 against 25).
   The worker now reports `torsions = BRANCH count` and raises `TORSDOF_MISMATCH` as an informational flag. **[ran]**
3. **Bonds are frozen silently by Meeko in five ways,** all reproduced and all given a reason code by the audit: amides and
   amidines (Meeko default), every ring of fewer than 7 atoms (ring puckers and proline), macrocycles Meeko cannot open (a
   16-membered ring with no C-C single bond to cut, any ring larger than 33 atoms: 0 torsions and no warning from Meeko),
   bonds that rotate nothing (terminal groups), and whatever a supplied PDBQT already lacks. **[ran]**
4. **A rigid-body ligand can still arrive through a user-supplied PDBQT** (for example VS_UI's `obabel ... -xr`, which writes
   0 `BRANCH`, no `TORSDOF` and no `REMARK SMILES` **[ran]**). It is now audited at intake (`SUPPLIED_FILE_UNAUDITED`, and
   `RIGID_BODY` when the structure says bonds could twist), the legacy HTTP door refuses to start until a decision is
   recorded (`409 DECISIONS_OPEN`), and the runner compares the engine's own torsion count with what was written
   (`ENGINE_DISAGREES` invalidates the score). **[src]** But see item 11: the HTTP doors are currently broken.
5. **AutoDock-GPU v1.6 (the installed build) accepts exactly 57 torsions and 256 atoms per ligand.** Re-probed today with
   `ligandry.plan.limits.probe_autodock_gpu` in 0.7 s: 57 docked, 58 rejected, 256 docked, 257 rejected, with the engine's own
   messages. The "32 torsions" figure in the brief is **not reproduced** on this build; the source clone is a single-commit
   shallow checkout, so whether an older release carried 32 cannot be checked here; `plan/limits.py` lists it for "v1.5" as
   an unverified table row. The limit must be read from the installed engine, never hard-coded. **[ran, src]**
6. **An over-limit ligand does not fail the engine process.** AutoDock-GPU prints `Error: Ligand includes too many rotatable
   bonds (more than 57).`, skips that job, lists it under "The following jobs were not successful" and exits 0. The planner
   now raises an `OVER_LIMIT` decision before the run and `engines/adg_log.py` parses the engine's words after it.
   **[ran, fixture `tests/data/adg_batch_stdout.log`, src]**
7. **An explicit rigid mode exists and is audited.** `mode: rigid` maps to Meeko's `rigidify_bonds_smarts=["[*]~[*]"]`; the
   audit then lists every strict rotor as `frozen / user / rigid_mode` (benznidazole 5, erythromycin 7, 9-mer 34 such bonds)
   and raises no `UNEXPLAINED_FREEZE`. Engines honour a 0-`BRANCH` file (AutoDock-GPU "Number of rotatable bonds: 0", GNINA
   internal RMSD 0.00 A). **[ran; engine runs ran-1, fixture `tests/data/dlg/KKFW.dlg.gz`]**
8. **User-chosen frozen bonds work and are honoured.** A bond frozen by atom pair or by SMARTS gives benznidazole 5 -> 4 and
   is listed as `frozen / user / pair|smarts`; a request that changes nothing raises `FREEZE_NOOP` with the reason
   (`no_match`, `already_frozen` with the match count, `no_such_bond`). GNINA kept such a bond within 0.1 degrees across 9
   poses. **[ran; GNINA ran-1]**
9. **Macrocycle flexibility exists only in AutoDock-GPU.** GNINA rejects the `CG0`/`G0` closure atoms (`"CG0" is not a valid
   AutoDock type`, exit 1) and keeps rings rigid when given an SDF. The stage now hands GNINA the SDF for any molecule whose
   audit has a cut bond and the planner raises `ENGINE_CANNOT_HONOUR(gnina)`. **[ran-1, src]**
10. **Flexibility changes the score.** AutoDock-GPU adds 0.2983 kcal/mol per written `BRANCH` (9-mer +11.63, muscone +4.18,
    benznidazole +1.49, rigid +0.00); the adapter now reports the term and the score without it. **[fixture
    `tests/data/dlg/*.dlg.gz`, src]**
11. **The model is implemented server-side only, and the doors to it are not wired.** `ligandry/api/plan.py` is a 7-line
    router with no routes; `ligandry/web/index.html` is a placeholder page; the capability flags `flex_audit`, `bond_freeze`,
    `fixed_shape_mode`, `streaming_audit`, `plan_api` and `depictions` are all `False`; `api/runs.py` calls
    `gate.check_startable(plan_id=...)` and `check_startable(legacy=...)` but the gate's signature is
    `check_startable(plan, prefix, private, library_doc)`, so both HTTP ways to start a run raise `TypeError` (10 failing
    tests in `tests/test_api_runs.py`); no test imports `meeko_worker`, `prepare_ligands` or anything in `ligandry/plan/`;
    the exported script prepares with Meeko defaults regardless of the screen's options. **[ran: pytest 200 passed, 34
    failed, 20 errors on this working tree; src]**
12. **New findings of this pass** (details in 4.4, 4.6, 4.7, 4.9, 7.1): the `esters` freeze rule also freezes carboxylic-acid
    O-H rotors (benzoic acid 2 -> 1); an invalid freeze SMARTS fails the molecule with an unreadable RDKit `ArgumentError`
    instead of "invalid SMARTS"; the worker's `seconds` field is taken from `time.time()` and came out negative twice on this
    WSL2 host; GNINA parsed and scored files with 67, 127 and 200 torsions and 400 atoms (no ceiling found); the reason
    RDKit's strict count grows with explicit hydrogens is verified (methyl and O-H/N-H bonds stop being degree-1).

The model in section 6 remains: flexible by default, rigid only by explicit act, every bond audited with a reason, limits
checked before launch and again on the engine's output, and fifteen invariants (6.9) that make a silent rigidification
impossible to ship. Section 7 says which parts exist today and which do not.

---

## 1. Evidence legend and how the experiments were done

The instrument of this pass is the worker itself, run exactly as production runs it but with `"dry_run": true` (audit only,
nothing written):

```
~/.ligandry/envs/rdkit-meeko/bin/python ligandry/prep/meeko_worker.py JOB.json
```

Each record carries `torsions` (`BRANCH` lines), `torsdof`, and the full audit (`counts`, every bond with its state and
reason, `requested`, `flags`, `penalty_kcal`, `written`). Molecules were embedded by the worker's own `embed()` (ETKDGv3,
seed 42, MMFF94), so the geometry is what production uses. RDKit counts are `CalcNumRotatableBonds` on the heavy-atom
graph (see 4.2 for why). An independent cross-check used Meeko's public API alone (`MoleculePreparation`,
`PDBQTWriterLegacy`) and agreed with the worker on every `BRANCH`/`TORSDOF` pair **[ran]**. The AutoDock-GPU limit probe
is `ligandry.plan.limits.probe_autodock_gpu` on synthetic all-zero maps in the scratchpad. GNINA acceptance used
`--score_only --cnn_scoring none` against `tests/data/receptor_fragment.pdb`. Recipes are in Appendix A.

---

## 2. How ligand flexibility is decided today (code map, working tree of 2026-10-25)

| Where | What it does | Consequence |
|---|---|---|
| `prep/meeko_worker.py:51-56` `DEFAULT_FLEXIBILITY`, `_VALUES` | the flexibility object: `mode` (flexible/custom/rigid), `amides`, `macrocycles`, `macrocycle_allow_aromatic_cut`, `polar_h_rotors`, `symmetric_tops`, `esters`, `freeze` (pairs or SMARTS), `ring_opening` | one schema for API, worker, plan and hash |
| `meeko_worker.py:79-101` `effective_flexibility` | run default < per-ligand override; unknown key or value raises `ValueError` (a misspelt option can never mean "default"); `mode` becomes `custom` as soon as any rule or freeze is set | verified: `amides: "loose"` and key `amide` both fail the molecule with a clear message **[ran]** |
| `meeko_worker.py:129-150` `meeko_options` | maps the object to `MoleculePreparation(...)`: `flexible_amides`, `rigid_macrocycles`, `macrocycle_allow_A`, `min_ring_size`, and the rule SMARTS (`RIGID_SMARTS "[*]~[*]"`, polar-H, symmetric tops, esters, user SMARTS) as `rigidify_bonds_smarts` | rigid mode and every rule go through Meeko's own mechanism |
| `meeko_worker.py:304-355` `Prepared` | wraps the instance's private `_bond_typer` and `calc_flex` to snapshot bond states (`chem`, `typed`, `final`, `cut`); applies atom-pair freezes by setting `bond_info[pair].rotatable = False`; writes the PDBQT string and parses it back | the audit comes from the same setup as the file (I14); a Meeko without these hooks fails every molecule rather than guessing |
| `meeko_worker.py:411-525` `classify` | every bond of the RDKit molecule is exactly one of `free` (with class), `frozen` (with reason and `overridable`), `cut`, or merged H; counts; `strict_not_written`; `unexplained_bonds` | I1 and I3 |
| `meeko_worker.py:578-592` `flags_for` | `RIGID_BODY`, `MACRO_KEPT_RIGID`, `TORSDOF_MISMATCH`, `AMIDES_FLEXIBLE`, `FREEZE_NOOP`, `UNEXPLAINED_FREEZE` | the plan adds `OVER_LIMIT(engine)`, `ENGINE_CANNOT_HONOUR(engine)`, `HIGH_TORSIONS`, `ADG-TORS-UNRELIABLE`, `PENALTY` |
| `meeko_worker.py:595-627` `audit_molecule` | three consistency checks (BRANCH = free, bond accounting, glue atoms = 2 x cut), `AuditMismatch` and `Unexplained` fail the molecule | verified by fault injection `LIGANDRY_FAULT=mismatch` -> `AUDIT_MISMATCH`, `=meeko_raise` -> `PREP_FAILED`, no file either time **[ran]** |
| `meeko_worker.py:647-697` `prepare` | `options_hash` = options + Meeko/RDKit versions + seed + optimize + source sha; reuse only on a matching hash and a matching `BRANCH` count; writes `<name>.pdbqt`, `<name>.sdf`, `<name>.flex.json`; re-reads the file on disk | verified: same job reused; changed options, changed seed or a tampered file (one `BRANCH` removed by hand) re-prepared **[ran]** |
| `meeko_worker.py:700-713` `main` | one JSON record per ligand, streamed as soon as it is done; a failure is a record with `ok: false`, `code`, `error` | a long peptide is not a hang; no failure becomes a rigid file (FX-12) |
| `prep/ligands.py:192-313` `prepare_ligands` | splits the library in chunks of 100, runs workers in parallel with `Popen` and reads records as they arrive, collects audits/flags/errors; name collisions after file-safe renaming fail both ligands | streaming is real now (the first pass found `subprocess.run`) |
| `ligands.py:100-123` `adopt_prepared` | re-adopts an earlier `<name>.pdbqt` only when `<name>.flex.json` carries the expected `options_hash` and the file's `BRANCH` count matches | I8; replaces the first pass's `_adopt_existing` |
| `ligands.py:126-145` `supplied_audit` | intake audit of a user PDBQT: `BRANCH`, `TORSDOF`, atoms, types, `REMARK SMILES`; flags `SUPPLIED_FILE_UNAUDITED` and `RIGID_BODY` when the structure has candidate rotors | I7 |
| `prep/stage.py:66-79` `engine_file_formats` | GNINA is handed the audited PDBQT when the effective settings differ from plain defaults, any ligand has an override, or the user chose `reads_file: pdbqt`; else the SDF | the rigid and freeze requests reach GNINA through the torsion tree (4.9) |
| `stage.py:131-143` | every molecule an engine docks gets an audit even when no file is missing ("unaudited"); audits, flags, prep seconds and reuse travel in `Prepared` | FX-7 |
| `stage.py:186-191` | a molecule with a cut (opened ring) is handed to GNINA as SDF even when GNINA reads PDBQT otherwise | the closure atoms GNINA rejects never reach it |
| `runner.py:304-316` `_collect_audits` | audits from the plan, from the stage, or from `<name>.flex.json` on disk | |
| `runner.py:331-376` `_flex`, `_save` | per result: `free_bonds` (written), `engine_confirmed` (`ligand_rotatable_bonds` from the DLG, `basis: engine`; or `estimated` with "<engine> does not report this"; or `not_applicable`), `rdkit`, `frozen_by_user`, `torsional_term_kcal`, `options_hash`, `flags`, `valid`; `ENGINE_DISAGREES` sets `valid: false` and emits a notice | I2 after the run, I12 |
| `engines/autodock_gpu.py:37, 354-357` | `TORSIONAL_TERM_KCAL = 0.2983`; `extras.rotatable_bonds`, `ligand_rotatable_bonds`, `torsional_term_kcal`, `score_without_torsional_term` | the DLG header is the engine-confirmed count |
| `engines/adg_log.py` | regexes for `Error: Ligand includes too many rotatable bonds (more than N)`, `Maximum number of atoms is N`, the "not successful" job list | the engine's own words, not "no DLG produced" |
| `engines/base.py:98, 184-194` | `HONOURS` per engine (`free_bonds`, `opened_ring`, `frozen_bonds`, `rigid_body`, `protein` -> honoured/changed/not_applicable) and `input_file_for` | I10's vocabulary |
| `engines/gnina.py:37-50, 105-117` | `HONOURS = {free_bonds: honoured, opened_ring: changed, frozen_bonds: honoured, rigid_body: honoured}`; `input_file_for` picks SDF for cut rings, the chosen file, or PDBQT when the audit differs from defaults | `_differs_from_defaults` reads `audit.mode`, `options.flexible_amides`, `options.rigidify_bonds_smarts`, `counts.user_frozen`: keys the worker never writes. Harmless today (only `describe.py` calls it, with `audit=None`; the stage decides from the flexibility object), but it would under-report if ever fed a real audit |
| `plan/limits.py` | `Limits` with `source` (probe / headers / table), version, date; `probe_autodock_gpu` (chain of 200 torsions and 400 atoms first, then N and N+1); `headers_limits` from `common/defines.h`; `TABLE` (v1.6: 57/256/32; v1.5: 32, unverified); `QUALITY_BANDS` (caution 15, unreliable 25); stored at `<data>/engines/<id>/limits.json` | 6.6 and 7.4 are built; no `limits.json` was found under `~/.ligandry`, so no probe has been stored on this host |
| `plan/plan.py:370-470` | per (ligand, engine) ledger cells: `ok`, `ok (caution)`, `needs you`, `rigid body (your choice)`, `ok (prepared elsewhere)`, `the engine decides`, `blocked`; flags `OVER_LIMIT`, `ENGINE_CANNOT_HONOUR`, `HIGH_TORSIONS`, `ADG-TORS-UNRELIABLE`, `PENALTY` (> 3 kcal/mol); decisions `rigid_body_found`, `supplied_pdbqt`, `over_limit`, `engine_cannot_honour_*`, `over_limit_remainder` | 6.6 and 6.8 server side |
| `plan/decisions.py:31-92` | `rigid_body_found`: re_prepare (recommended) / dock_rigid (needs ack) / leave_out; `over_limit`: skip_engine / skip_all / freeze_to_fit (non-resolving: opens an assistant that does not exist yet) / fail_visibly | 6.6 policies, with final copy |
| `plan/policies.py` | stored answers for `over_limit` (skip_engine, skip_all, fail_visibly, pause_and_ask), `supplied_pdbqt`, `engine_cannot_honour`; never `rigid_ack` | a Policy can never make a ligand rigid |
| `plan/audit.py` | audit cache under `<data>/audits/<set>/<options>/`, background job, stratified sample above 2,000 molecules | the plan can show counts for a sample and must say so |
| `plan/copy.py:40-75` | final flag copy and the rigid acknowledgement dialog (`RIGID_ACK`, versioned text) | 6.4 |
| `plan/gate.py:27` `check_startable(plan, prefix, private, library_doc)` | refuses an invalid plan or open blockers | **called with `plan_id=` and `legacy=` from `api/runs.py:377, 390`: `TypeError`** |
| `api/runs.py:335-366` `legacy_gate` | a supplied PDBQT with no `BRANCH` and no `REMARK SMILES` needs a recorded choice (`dock_as_supplied` with ack, or `leave_out`) | reached only when `ligandry.plan` is not importable |
| `api/results.py` | `flex` on every result row, `engine_confirmed` per engine, `ENGINE_DISAGREES` reason | I12 over HTTP |
| `api/capabilities.py` | `flex_audit`, `streaming_audit`, `bond_freeze`, `fixed_shape_mode`, `plan_api`, `depictions`, `limits_probe`... start `False`; enabled today: `limits_probe`, `receptor_upload`, `box_suggest`, `pocket_scan`, `session_token`, `stop_keeps_partial`, `engine_progress_per_ligand` | an interface built on the flags would show every flexibility control disabled |
| `api/plan.py` | `router = APIRouter(prefix="/api/plan")` and nothing else (7 lines) | the plan, ledger, drawer, what-if and decisions have no HTTP surface |
| `web/index.html` | "The web interface has not been built yet" | directive 2's visible half does not exist |
| `export.py:153` | the exported script builds the worker job as `{"outdir", "seed", "optimize": true, "formats": ["pdbqt"], "items"}`: no `flexibility`, no overrides, no limit check | I15 unmet: a screen run with rigid mode or freezes exports a script that prepares everything flexible |
| `tests/` | `test_runner.py` covers `_flex`, `engine_confirmed`, `ENGINE_DISAGREES` with a stand-in engine; `test_autodock.py` covers the torsional term; nothing imports `meeko_worker`, `prepare_ligands`, `adopt_prepared`, `supplied_audit` or `ligandry.plan.*` | the golden fixtures of 6.9 do not exist; a Meeko upgrade would not be caught |
| VS_UI `server/pipeline_runner.py:1023` | `obabel ... -opdbqt ... --partialcharge gasteiger -xr` for small molecules | Open Babel's `r` option writes a rigid molecule: 0 `BRANCH`, no `TORSDOF`, no `REMARK SMILES` **[ran]** |

Defaults in force in Meeko 0.8.0 when nothing is passed (read from `MoleculePreparation.get_defaults_dict()`):
`flexible_amides=False`, `rigid_macrocycles=False`, `untyped_macrocycles=False`, `min_ring_size=7`, `max_ring_size=33`,
`double_bond_penalty=50`, `macrocycle_allow_A=False`, `merge_these_atom_types=("H",)`, `hydrate=False`, empty rigidify
lists, `keep_chorded_rings=False`, `keep_equivalent_rings=False`, `charge_model="gasteiger"`. **[ran]**

---

## 3. How Meeko 0.8 decides which bonds rotate

### 3.1 The pipeline (in `preparation.py` `prepare()` and `calc_flex()`) [src]

1. Build the setup from an RDKit molecule that must have explicit hydrogens (implicit Hs raise `ValueError: RDKit molecule
   has implicit Hs. Need explicit Hs.` **[ran]**).
2. Atom typing and charges.
3. `setup.merge_terminal_atoms({"H"})`: non-polar hydrogens are folded into their heavy atom (type `H`). **Polar hydrogens
   (type `HD`) stay as atoms.** This is why a hydroxyl or amine can be a rotor: the group {O, H} has two atoms.
4. `BondTyperLegacy` (`bondtyper.py`) sets `rotatable` on every bond. A bond is rotatable iff it is a SINGLE bond, then:
   - frozen if in `[NX3]-[CX3]=[O,N,S]` (amides, thioamides, ureas, amidines, guanidines), unless `flexible_amides`;
   - **exception:** a tertiary amide whose two N substituents are not symmetry-equivalent is released and stays rotatable
     (this is how X-Pro peptide bonds rotate, cis/trans included);
   - frozen if one of the two single bonds flanking a triple bond (`[*]-[*]#[*]-[*]`) or the single bond to a nitrile
     (`[*]-[*]#[*X1]`); the triple bond itself is then set **rotatable** (diphenylacetylene gets 1 torsion);
   - frozen if matched by a user rule (`rigidify_bonds_smarts` + `rigidify_bonds_indices`, 0-based indices into the match).
   Esters are **not** treated like amides: the C(=O)-O bond rotates.
5. Optional hydration (off).
6. `calc_flex()`:
   - rings: with `rigid_macrocycles=True` every ring bond is frozen; otherwise `FlexMacrocycle.search_macrocycle`:
     rings smaller than `min_ring_size` (7) are rigid; rings between 7 and `max_ring_size` (33) are "breakable"; a ring
     is opened by cutting a bond whose **both atoms are typed `C`** (aromatic `A` excluded unless `macrocycle_allow_A`),
     which is single and rotatable; up to `max_breaks=4` cuts (not exposed); rings larger than 33 are neither rigid-listed
     nor breakable and end up rigid; `_score_bond` returns 100 for every eligible bond, so `double_bond_penalty` is never
     consulted;
   - the cut bond becomes `CG0`-`CG0` plus two `G0` pseudo-atoms that AutoDock-GPU uses to keep the ring closed (verified
     closed in real runs: CG-CG 1.50-1.57 A, G to partner 0.00-0.04 A, 3 runs each for muscone and erythromycin **[ran-1]**);
   - `get_flexibility_model` builds the rigid-body tree; groups of **one atom** attached by a rotatable bond are merged into
     their parent (`merge_terminal_atoms`), so a bond that rotates nothing (CH3 with merged H, a terminal =O, N-H, O-) is
     no longer a torsion;
   - the writer emits one `BRANCH` per tree edge, then `TORSDOF`.
7. `TORSDOF` is `len(rigid_body_graph) - 1`, **except for opened macrocycles where it is `torsions_org`, the count of
   rotatable bonds that are not ring bonds** (`writer.py:626-635`, comment: "torsdof is always going to be the one of the
   rigid, non-macrocyclic one"). So `TORSDOF` excludes the ring torsions that are physically present as `BRANCH` lines. The
   PDBQT also carries `REMARK Flexibility Score` only in that case (muscone: 48.900 **[ran]**).
8. Meeko prints or warns nothing about any of this: no "ring kept rigid", no "amide frozen", no "rule matched nothing".
   The only warnings in the flexibility path are a `RuntimeWarning` in an unused scoring display and the deprecation of
   `.setup`. **[src: grep of `warnings.warn` and `print` in the five modules]**

### 3.2 Meeko options and what they do (`MoleculePreparation(...)` and `mk_prepare_ligand.py`)

| Option (CLI flag) | Effect on flexibility | Checked | Should the UI expose it? |
|---|---|---|---|
| `flexible_amides` (`-a`) | amide bonds become torsions; benznidazole 5 -> 6, 9-mer 39 -> 47, cyclo(GAGAGA) 11 -> 17, G9 19 -> 27, RGDSPASSK 37 -> 46. No warning from the API (CLI help says "which is bad") | [ran] | Yes, per ligand, labelled "non-planar amides are chemically wrong; use to explore lactam or rotamer questions only" (`amides`) |
| `rigid_macrocycles` (`--rigid_macrocycles`) | every ring bond frozen: muscone 14 -> 0, 18-crown-6 17 -> 0, cyclo(GAGAGA) 11 -> 0, erythromycin 25 -> 12 | [ran] | Yes (`macrocycles: rigid`, default `open`). For a pure macrocycle it produces a rigid body and the audit says so (`RIGID_BODY`, 4.7) |
| `rigidify_bonds_smarts` + `rigidify_bonds_indices` (`-r`, `-b`) | freezes bonds matched by SMARTS; `[*]~[*]` with `[0,1]` freezes everything; a SMARTS that matches nothing is **accepted silently**; an index outside the match raises `IndexError: tuple index out of range`; an invalid SMARTS raises a Boost `ArgumentError` from `GetSubstructMatches(None)` | [ran] | Yes, as the mechanism for rigid mode, the three named rules and user SMARTS; the API must validate the SMARTS first (7.1) |
| `min_ring_size` (`--min_ring_size`) | lowering it opens ordinary rings with pseudo-atoms: methylcyclohexane at 6 -> 5 torsions (+2 G atoms), estradiol at 5 -> 13 torsions (+6 G atoms), `TORSDOF` stays 2 | [ran] | Only as a clearly marked expert, AutoDock-GPU-only option (`ring_opening`) |
| `max_ring_size` (not in CLI help) | 33 default; raising it to 50 opens a 40-membered ring (0 -> 39 torsions, 2 G atoms) | [ran] | Expert only; shown as the reason when a ring > 33 is rigid (`macro_rigid / too_large`) |
| `macrocycle_allow_A` (`--macrocycle_allow_A`) | lets aromatic-typed atoms be cut: the 16-ring tetrasalicylide goes 0 -> 11 torsions (38 atoms, 2 G) | [ran] | Yes, as the remedy offered when the audit says "macrocycle kept rigid: no C-C bond" (`macrocycle_allow_aromatic_cut`) |
| `untyped_macrocycles` (not in CLI help) | any rotatable bond may be cut and **no closure pseudo-atoms are written** (tetrasalicylide: 11 torsions, 0 G atoms). The ring is then not held closed in docking | [ran] | **No.** Do not expose |
| `double_bond_penalty` (`--double_bond_penalty`) | **no effect in 0.8.0**: stored, never read (`macrocycle.py` `_score_bond` returns 100 for any eligible bond). muscone gives 14 torsions at 0, 50 and 500 | [ran, src] | No |
| `keep_chorded_rings`, `keep_equivalent_rings` | ring perception only | [src] | No |
| `merge_these_atom_types` (`--merge_these_atom_types`) | `("H",)` default folds non-polar H. Adding `HD` folds polar H too: 9-mer 39 -> 34 torsions and 91 -> 76 atoms, benznidazole 20 -> 19 atoms; the donor hydrogens the scoring needs disappear | [ran] | No: use the polar-H freeze rule instead, which keeps the atoms |
| `hydrate` (`-w`) | adds explicit waters as extra rotor groups | [src] | Out of scope |
| `reactive_smarts`, covalent/tether options | reactive and covalent docking | [src] | Out of scope |
| `charge_model` and atom typing options | scoring, not flexibility | [src] | Out of scope here |
| `max_breaks` | fixed 4 in `FlexMacrocycle`; not reachable from `MoleculePreparation` | [src] | No; the audit names it as the sub-cause `max_breaks` when a cuttable bond existed and the budget ran out |

### 3.3 What no engine samples (must be stated, not hidden)

- **Ring conformations** (chair/boat, sugar and proline puckers, steroid rings) are frozen at the input conformer in every
  AutoDock-family and GNINA run. Verified: all 12 ring bonds of adamantane, the 14 ring bonds of estradiol, the 12 sugar
  ring bonds of erythromycin and the 5 proline ring bonds of RGDSPASSK are reported as `frozen / ring`. **[ran]**
- **Amide and ester geometry** (cis/trans) is whatever ETKDG produced, except X-Pro-like tertiary amides, which rotate.
- **Double-bond geometry (E/Z), stereocentres, tautomers and protonation** are fixed by the input SMILES ("protonation is
  taken as written", `meeko_worker.py` docstring).
- **The receptor** is rigid in AutoDock-GPU, Vina-GPU and GNINA unless flexible residues are set up (`flexres`,
  `flexdist*`); flexible residues add `BRANCH` lines to the same 57-torsion budget in AutoDock-GPU
  (`processligand.cpp:1256-1261` "Ligand and flexible residue(s) include too many rotatable bonds"). DynamicBind has a
  `rigid_protein` option; Boltz-2 co-folds. **[src]**

---

## 4. Measurements

### 4.1 Table A: the required cases plus controls (Meeko 0.8.0, worker defaults) [ran]

RDKit counts are `CalcNumRotatableBonds` on the heavy-atom molecule (`Strict`, `NonStrict`). "Written" is the number of
`BRANCH` lines in the PDBQT, parsed back from the text. The next columns split the written torsions by the audit's classes:
RDKit-strict skeleton rotors, polar-hydrogen rotors (O-H, N-H2, ... on a terminal heavy atom), other extras (released
X-Pro amides), and macrocycle ring torsions. "Strict not written" is how many RDKit-strict rotors Meeko did not write
(0 everywhere under defaults). The last column is AutoDock's torsional term (0.2983 x written).

| ligand | heavy | largest ring | RDKit strict | RDKit non-strict | Meeko `TORSDOF` | **written (`BRANCH`)** | skeleton | polar-H | extras | ring torsions | strict not written | PDBQT atoms (of which G) | worker flags | AD4 term (kcal/mol) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **benznidazole** | 19 | 6 | 5 | 6 | 5 | **5** | 5 | 0 | 0 | 0 | 0 | 20 (0) | - | +1.49 |
| **muscone** (15-ring ketone) | 17 | 15 | 0 | 0 | **0** | **14** | 0 | 0 | 0 | 14 | 0 | 19 (2) | `TORSDOF_MISMATCH` | +4.18 |
| 18-crown-6 | 18 | 18 | 0 | 0 | **0** | **17** | 0 | 0 | 0 | 17 | 0 | 20 (2) | `TORSDOF_MISMATCH` | +5.07 |
| cyclo(GAGAGA) | 27 | 18 | 0 | 0 | **0** | **11** | 0 | 0 | 0 | 11 | 0 | 35 (2) | `TORSDOF_MISMATCH` | +3.28 |
| **erythromycin A** (14-ring macrolide) | 51 | 14 | 7 | 7 | **12** | **25** | 7 | 5 | 0 | 13 | 0 | 58 (2) | `TORSDOF_MISMATCH` | +7.46 |
| **9-mer KLVFFAEDV** (`MolFromSequence`) | 76 | 6 | 34 | 42 | 39 | **39** | 34 | 5 | 0 | 0 | 0 | 91 (0) | - | +11.63 |
| 9-mer GGGGGGGGG | 37 | - | 17 | 25 | 19 | **19** | 17 | 2 | 0 | 0 | 0 | 48 (0) | - | +5.67 |
| 9-mer RGDSPASSK | 63 | 5 | 29 | 38 | 37 | **37** | 29 | 7 | 1 (Ser-Pro) | 0 | 0 | 83 (0) | - | +11.04 |
| **estradiol** (steroid core) | 20 | 6 | 0 | 0 | 2 | **2** | 0 | 2 | 0 | 0 | 0 | 22 (0) | - | +0.60 |
| **adamantane** (rigid cage) | 10 | 6 | 0 | 0 | 0 | **0** | 0 | 0 | 0 | 0 | 0 | 10 (0) | - (rigid by chemistry, no flag) | +0.00 |
| **coronene** (fused aromatic) | 24 | 6 | 0 | 0 | 0 | **0** | 0 | 0 | 0 | 0 | 0 | 24 (0) | - | +0.00 |
| naphthalene | 10 | 6 | 0 | 0 | 0 | **0** | 0 | 0 | 0 | 0 | 0 | 10 (0) | - | +0.00 |
| tetrasalicylide (16-ring, aryl esters) | 36 | 16 | 0 | 0 | 0 | **0** | 0 | 0 | 0 | 0 | 0 | 36 (0) | `MACRO_KEPT_RIGID` (no C-C bond) | +0.00 |
| cyclotriacontane (30-ring) | 30 | 30 | 0 | 0 | **0** | **29** | 0 | 0 | 0 | 29 | 0 | 32 (2) | `TORSDOF_MISMATCH` | +8.65 |
| cyclotetracontane (40-ring) | 40 | 40 | 0 | 0 | 0 | **0** | 0 | 0 | 0 | 0 | 0 | 40 (0) | `MACRO_KEPT_RIGID` (too large) | +0.00 |

Same `BRANCH` count for all three 9-mer embedding seeds tried (1, 7, 42: 39 each): the torsion tree does not depend on
the conformer. **[ran]**

The same molecules under the user-facing options (written `BRANCH`, flags): **[ran]**

| ligand | `amides: flexible` | `macrocycles: rigid` | `mode: rigid` | `polar_h_rotors: frozen` | `macrocycle_allow_aromatic_cut` |
|---|---|---|---|---|---|
| benznidazole | 6 `AMIDES_FLEXIBLE` | 5 | 0 (5 bonds `user / rigid_mode`) | 5 | 5 |
| muscone | 14 | **0 `RIGID_BODY`** | 0 | 14 | 14 |
| 18-crown-6 | 17 | **0 `RIGID_BODY`** | 0 | 17 | 17 |
| cyclo(GAGAGA) | 17 `AMIDES_FLEXIBLE` | **0 `RIGID_BODY`** | 0 | 11 | 11 |
| erythromycin A | 25 | 12 | 0 | 20 (`TORSDOF` 7) | 25 |
| 9-mer KLVFFAEDV | 47 `AMIDES_FLEXIBLE` | 39 | 0 | 34 | 39 |
| 9-mer RGDSPASSK | 46 `AMIDES_FLEXIBLE` | 37 | 0 | 30 | 37 |
| estradiol | 2 | 2 | 0 | **0 `RIGID_BODY`** | 2 |
| adamantane / coronene / naphthalene | 0 | 0 | 0 | 0 | 0 (no flag: nothing could twist) |
| tetrasalicylide | 0 `MACRO_KEPT_RIGID` | 0 | 0 `MACRO_KEPT_RIGID` | 0 | **11** (38 atoms, 2 G) |
| cyclotriacontane | 29 | **0 `RIGID_BODY`** | 0 | 29 | 29 |
| cyclotetracontane | 0 `MACRO_KEPT_RIGID` | 0 | 0 | 0 | 0 `MACRO_KEPT_RIGID` |

Two things the second table shows that the first pass only specified: a *rule* that happens to freeze every candidate bond
of a molecule (`macrocycles: rigid` on a pure macrocycle, `polar_h_rotors: frozen` on estradiol, `symmetric_tops: frozen` on
benzotrifluoride) raises `RIGID_BODY`, because the mode is `custom`, not `rigid` (I5); and `mode: rigid` raises no flag
and no `UNEXPLAINED_FREEZE`, because every missing rotor carries the reason `user / rigid_mode`.

### 4.2 What Table A shows

- **`TORSDOF` is not the torsion count.** For the four pure macrocycles it is 0 while 11-29 torsions are written; for
  erythromycin it is 12 against 25. AutoDock-GPU ignores the `TORSDOF` line and uses the `BRANCH` count for its limit, its
  torsional free-energy term and the DLG header (`processresult.cpp:623, 696`; no parser of `TORSDOF` exists outside the
  DPF reader) **[src]**, confirmed by docking (4.8).
- **RDKit strict is a lower bound for non-ring rotors, and a useless baseline for rings.** Every RDKit-strict rotor was
  written in all fifteen molecules. RDKit never counts ring bonds, so macrocycles show 0 against 11-29 real torsions.
- **Meeko adds polar-H rotors** (the 9-mer has 5: N-terminal NH2, Lys NZ, Asp OH, Glu OH, C-terminal OH). They move no
  heavy atom but are real degrees of freedom for the donor hydrogens, and each costs a search dimension and 0.2983
  kcal/mol of penalty in AutoDock scoring.
- **Meeko keeps symmetric tops and esters rotatable** that RDKit strict excludes: benzotrifluoride (CF3), trichloromethyl-
  benzene and tert-butylbenzene each get 1 torsion (RDKit 0), ethyl benzoate 3 against 2 (the ester O-C(=O) bond rotates).
- **RDKit with explicit hydrogens is a different, larger number** (erythromycin 12, 9-mer 36, estradiol 2 against strict
  7, 34, 0 on the heavy-atom graph). Verified mechanism: RDKit's strict SMARTS requires both atoms to be `!D1`; with
  explicit hydrogens a methyl carbon, a hydroxyl oxygen or an ammonium nitrogen is no longer degree 1, so C-CH3, C-OH and
  C-NH3+ bonds start to match (estradiol gains C0-C1, C9-O10, C17-O19; ethanol gains both of its bonds). **[ran]** The audit
  therefore always takes the RDKit baseline on the heavy-atom graph and says so.
- **The tertiary-amide release shows up as an "extra":** Ser-Pro in RGDSPASSK is written as a torsion (`released_amide`)
  and is not in the RDKit strict set. The interface should label it "X-Pro peptide bond (cis/trans allowed)".
- **Rings are always fixed:** estradiol has 14 frozen ring bonds and 6 aromatic ones; its only torsions are its two OH
  rotors. Adamantane, coronene and naphthalene have 0 torsions by chemistry, not by any flaw: a rigid ring system is
  rigid, and the audit says "rigid because no bond can rotate" (no flag), not `RIGID_BODY`.

### 4.3 What froze each bond (reasons, per ligand, default options) [ran]

Counts of ledger bonds (every bond between kept atoms; bonds to merged non-polar H are counted once as "merged H" and
not listed, they are not degrees of freedom). The audit's accounting identity, checked for every molecule:
free + frozen + cut + merged H = bonds of the RDKit molecule.

| ligand | free | cut (closure) | frozen: double/aromatic order | frozen: amide | frozen: ring (< 7) | frozen: macrocycle kept rigid | frozen: terminal (rotates nothing) | merged H | RDKit bonds |
|---|---|---|---|---|---|---|---|---|---|
| benznidazole | 5 | 0 | 13 (11 aromatic, 2 double) | 1 | 0 | 0 | 2 (amide N-H, nitro O-) | 11 | 32 |
| muscone | 14 | 1 | 1 (C=O) | 0 | 0 | 0 | 1 (methyl) | 30 | 47 |
| 18-crown-6 | 17 | 1 | 0 | 0 | 0 | 0 | 0 | 24 | 42 |
| cyclo(GAGAGA) | 11 | 1 | 6 | 6 | 0 | 0 | 9 (3 methyl, 6 amide N-H) | 18 | 51 |
| erythromycin A | 25 | 1 | 2 | 0 | 12 (sugar rings) | 0 | 18 | 62 | 120 |
| 9-mer KLVFFAEDV | 39 | 0 | 23 (11 double, 12 aromatic) | 8 | 0 | 0 | 22 | 63 | 155 |
| 9-mer GGGGGGGGG | 19 | 0 | 9 | 8 | 0 | 0 | 11 | 18 | 65 |
| 9-mer RGDSPASSK | 37 | 0 | 11 | 9 | 5 (proline) | 0 | 21 | 41 | 124 |
| estradiol | 2 | 0 | 6 aromatic | 0 | 14 (9 six-ring, 5 five-ring) | 0 | 3 | 22 | 47 |
| adamantane | 0 | 0 | 0 | 0 | 12 | 0 | 0 | 16 | 28 |
| coronene / naphthalene | 0 | 0 | 30 / 11 aromatic | 0 | 0 | 0 | 0 | 12 / 8 | 42 / 19 |
| tetrasalicylide | 0 | 0 | 28 | 0 | 0 | 12 (`no_cc_bond`) | 0 | 16 | 56 |
| cyclotetracontane | 0 | 0 | 0 | 0 | 0 | 40 (`too_large`) | 0 | 80 | 120 |

Sample audit ledger, benznidazole, as the worker emits it (all 21 bonds between kept atoms; 11 further bonds to merged
non-polar H are folded away). `strict` is "in RDKit's strict set"; the arrow is the `overridable` field. **[ran]**

```
O0-N1    order=2.0  frozen  order/double                     N6-C8    order=1.0 strict  FREE  rotatable/skeleton -> freeze
N1-O2    order=1.0  frozen  terminal (trivial: nitro O-)     C8-C9    order=1.0 strict  FREE  rotatable/skeleton -> freeze
N1-C3    order=1.0 strict  FREE  rotatable/skeleton -> freeze  C9-O10 order=2.0  frozen  order/double
C3-N4, N4-C5, C5-N6, N6-C7, C3-C7 (ring 5)  frozen  order/aromatic   C9-N11  order=1.0  frozen  amide -> amides=flexible
C13..C18 (ring 6, 6 bonds)                 frozen  order/aromatic   N11-C12 order=1.0 strict  FREE  rotatable/skeleton -> freeze
                                                                      C12-C13 order=1.0 strict  FREE  rotatable/skeleton -> freeze
                                                                      N11-H23 order=1.0  frozen  terminal (trivial: polar H)
counts: free 5 = rdkit_strict 5, torsdof 5, frozen 16 (order 13, terminal 2, amide 1), merged_h 11, bonds 32,
        atoms 20, atom_types 6 (A C HD N NA OA), candidates 5, strict_not_written 0, penalty 1.49 kcal/mol, flags []
```

### 4.4 Probe molecules: which chemical groups freeze or rotate [ran]

RDKit strict, Meeko written torsions, and the torsion bonds as the audit labels them.

| molecule | strict | written | with `amides: flexible` | audit classes of the torsions / note |
|---|---|---|---|---|
| N-ethyl-N-methylacetamide | 1 | 2 | 2 | skeleton + `released_amide` (tertiary amide with non-identical substituents is released) |
| N,N-dimethylacetamide | 0 | 0 | 1 | symmetric tertiary amide frozen (`amide`) |
| acetanilide | 1 | 1 | 2 | secondary amide frozen |
| ethyl benzoate | 2 | 3 | 3 | skeleton x2 + `ester` (the O-C(=O) bond rotates in Meeko, not in RDKit strict) |
| benzotrifluoride | 0 | 1 | 1 | `symmetric_top` (CF3 rotates: spurious) |
| trichloromethylbenzene | 0 | 1 | 1 | `symmetric_top` |
| tert-butylbenzene | 0 | 1 | 1 | `symmetric_top` |
| ethylbenzene (control) | 1 | 1 | 1 | skeleton |
| phenol | 0 | 1 | 1 | `polar_h` (O-H rotor) |
| benzonitrile | 0 | 0 | 0 | single bond to nitrile frozen (`linear`) |
| diphenylacetylene | 0 | 1 | 1 | `rotatable / triple_bond_axis`: the triple bond is the torsion; both single bonds frozen `linear` |
| biphenyl | 1 | 1 | 1 | skeleton |
| (E)-stilbene | 2 | 2 | 2 | the two aryl-vinyl single bonds; C=C frozen `order` |
| benzoic acid / benzoate | 1 / 1 | 2 / 1 | 2 / 1 | acid: skeleton + `polar_h`; the anion has no O-H |
| N-phenylmethanesulfonamide | 2 | 2 | 2 | S-N rotates (not an amide) |
| propylguanidinium | 2 | 2 | 4 | guanidinium C-N bonds frozen (matched as amidine) |
| propylammonium | 1 | 2 | 2 | skeleton + `polar_h` (C-NH3+) |
| 1,3-dimethylurea | 0 | 0 | 2 | both N-C(=O) frozen |
| N-methylthioacetamide | 0 | 0 | 1 | thioamide frozen |
| N-methylpiperazine, methylcyclohexane | 0 | 0 | 0 | ring flips never sampled |
| nitrobenzene | 1 | 1 | 1 | skeleton |
| hexane | 3 | 3 | 3 | skeleton |
| N-acetylproline N-methylamide | 1 | 2 | 3 | `released_amide` (X-Pro) + skeleton; proline ring frozen `ring/5` |
| tetrasalicylide (16-ring, aryl esters) | 0 | **0** | 0 | **macrocycle kept rigid**: 12 ring bonds `macro_rigid / no_cc_bond`; flag `MACRO_KEPT_RIGID` |
| cyclotetracontane (40-ring) | 0 | **0** | 0 | 40 bonds `macro_rigid / too_large` (> `max_ring_size` 33); flag `MACRO_KEPT_RIGID` |
| cyclotriacontane (30-ring) | 0 | 29 | 29 | opens |

### 4.5 Length scan: where limits are crossed (peptides from sequence, repeating `KLVFFAEDVRGSPWYQNHIMTC`) [ran]

Embedding cost is real and grows fast; today's host was faster than in the first pass (25-mer 22.5 s against 56 s, 30-mer
42.6 s against 130 s: same code, lighter load), so the interface must measure, never assume. The last column is the
written count with the polar-H rule (`polar_h_rotors: frozen`), the first step of the freeze-to-fit assistant.

| residues | sequence tail | heavy atoms | RDKit strict | written torsions | of which polar-H | PDBQT atoms | atom types | prep time (s) | vs AutoDock-GPU v1.6 (57 torsions, 256 atoms) | with polar-H frozen |
|---|---|---|---|---|---|---|---|---|---|---|
| 3 | KLV | 25 | 12 | 15 | 3 | 32 | 5 | 0.1 | ok | 12 |
| 5 | KLVFF | 47 | 20 | 23 | 3 | 56 | 6 | 0.4 | ok | 20 |
| 7 | KLVFFAE | 61 | 27 | 31 | 4 | 73 | 6 | 0.7 | ok (below the brief's 32) | 27 |
| 9 | ...EDV | 76 | 34 | 39 | 5 | 91 | 6 | 0.9 | ok; above 32 | 34 |
| 10 | ...DVR | 87 | 40 | 45 | 5 | 107 | 6 | 2.0 | ok | 40 |
| 11 | ...VRG | 91 | 42 | 47 | 5 | 112 | 6 | 2.0 | ok | 42 |
| 12 | ...RGS | 97 | 45 | 51 | 6 | 120 | 6 | 2.0 | ok | 45 |
| 13 | ...GSP | 104 | 46 | 53 | 6 | 127 | 6 | 3.1 | ok | 47 |
| 14 | ...SPW | 118 | 50 | 57 | 6 | 143 | 6 | 4.5 | **at the limit** (57 accepted) | 51 |
| 15 | ...PWY | 130 | 54 | 62 | 7 | 157 | 6 | 5.9 | **over (62 > 57)** | **55 (fits)** |
| 16 | ...WYQ | 139 | 59 | 67 | 7 | 169 | 6 | 6.4 | over | 60 (still 3 over) |
| 18 | ...QNH | 157 | 67 | 75 | 7 | 192 | 6 | 7.2 | over | 68 |
| 20 | ...IM | 173 | 76 | 84 | 7 | 210 | 7 | 10.6 | over | 77 |
| 22 | ...TC | 186 | 82 | 92 | 9 | 227 | 7 | 22.4 | over | 83 |
| 25 | ...KLV | 210 | 95 | 106 | 10 | 256 | 7 | 22.5 | torsions over; atoms exactly at 256 | 96 |
| 30 | ...AED | 254 | 114 | 127 | 12 | 307 | 7 | 42.6 | torsions and atoms over (307 > 256) | 115 |

Meeko wrote a valid PDBQT with `ok: true`, no warning, for every row including 307 atoms and 127 torsions: **Meeko does
not know any engine's limits.** Torsion count depends on composition, not just length (3 residues gave 15; the sibling
note's 6-mer KKFWKK gave 37 torsions). The 14-mer lands on 57 by coincidence of this sequence.

AutoDock-GPU's own README advises raising `--heurmax` "for molecules with many rotatable bonds (e.g. about 15 or more)"
**[src]**, and a 14-torsion control moves about 1 kcal/mol between seeds at 20 runs (owner's measurement). So "within the
hard limit" is not "reliable": the interface says both (`plan/limits.py` `QUALITY_BANDS`: caution 15, unreliable 25).

### 4.6 Torsion budget of the 9-mer, by class (input to the "freeze to fit" assistant) [ran]

39 written torsions: **5 polar-H rotors**, 34 heavy-atom torsions (of which **18 backbone phi/psi** and 16 side-chain).
Heavy-atom torsions grouped by how many heavy atoms sit on the smaller side of the bond (a measure of how much of the
molecule the rotation moves): 2 atoms: 1; 3: 7; 4: 4; 5: 2; 6: 2; 7: 4; 10: 2; 15: 2; 18: 2; 22: 1; 24: 1; 25: 1; 27: 1;
29: 1; 32: 1; 33: 1; 36: 1. Seven side-chain torsions move 3 heavy atoms or fewer (Lys and Leu chain ends, Val and
Phe-CB bonds). These two per-bond facts (`moves_heavy_atoms`, `backbone`) are what the assistant orders by; **the worker
does not compute them yet** although `API_CONTRACT.md` 2.7 lists them on `AuditBond` (7.1).

Validated freeze rules (Meeko `rigidify_bonds_smarts`, atom indices `[0, 1]`, evaluated on the explicit-hydrogen graph that
Meeko uses; these are the exact strings in `meeko_worker.py` `RULE_SMARTS`): **[ran]**

| rule (setting) | SMARTS | effect measured |
|---|---|---|
| polar-H rotors (`polar_h_rotors: frozen`) | `[!#1]-!@[#7,#8,#16;!H0;!$(*(-[!#1])~[!#1])]` | 9-mer 39 -> 34, RGDSPASSK 37 -> 30, G9 19 -> 17, erythromycin 25 -> 20, estradiol 2 -> 0 (`RIGID_BODY`), phenol 1 -> 0 (`RIGID_BODY`), benzoic acid 2 -> 1, propylammonium 2 -> 1; peptides of 3-30 residues lose 3-12 (4.5) |
| symmetric tops (`symmetric_tops: frozen`) | `[C;$(C(F)(F)F),$(C(Cl)(Cl)Cl),$(C(Br)(Br)Br),$(C([CH3])([CH3])[CH3])]-!@[!#1]` | benzotrifluoride 1 -> 0, trichloromethylbenzene 1 -> 0, tert-butylbenzene 1 -> 0 (each `RIGID_BODY`), ethylbenzene control stays 1 |
| esters (`esters: frozen`) | `[OX2]-[CX3]=O` | ethyl benzoate 3 -> 2; **also benzoic acid 2 -> 1**: the pattern matches a carboxylic acid's C-OH bond, so the rule freezes acid O-H rotors as a side effect. The audit still accounts for it (reason `ester`), but the label is wrong for an acid; narrow the SMARTS to `[OX2;!$([OH])]-[CX3]=O` or label the class "esters and acids" (8.12) |
| everything (`mode: rigid`) | `[*]~[*]` | 0 for all molecules tried, polar hydrogens included |

### 4.7 Rigid mode, user-chosen frozen bonds, overrides, reuse, and the VS_UI route

- **Explicit rigid** (`mode: rigid`): benznidazole 5 -> 0, 9-mer 39 -> 0, muscone 14 -> 0, erythromycin 25 -> 0, estradiol
  2 -> 0; valid PDBQT, `ROOT ... ENDROOT TORSDOF 0`, no G atoms (17 atoms for muscone instead of 19). Every strict rotor is
  listed `frozen / user / rigid_mode -> mode=flexible`; a terminal methyl stays `terminal`, not "fixed by you" (the baseline
  comparison in `classify`). `macrocycles: rigid` alone only freezes ring bonds. **[ran]**
- **User-chosen freeze by atom pair** (benznidazole N11-C12, the CH2-NH bond): 5 -> 4, ledger `frozen / user / pair ->
  unfreeze`, `requested.freeze_applied = [{atoms: [11, 12]}]`. By SMARTS `[CH2;R0]-[NH]`: same 4, `freeze_applied =
  [{smarts, bonds: [[11, 12]]}]`. A SMARTS freezes **every** match, so a single-bond request needs the atom-pair route
  (7.2). Atom indices are the prepared molecule's (heavy atoms in input order, hydrogens appended). **[ran]**
- **A freeze request that changes nothing is reported, not swallowed** (`FREEZE_NOOP`): `[Cl]-[Cl]` -> `no_match`; the
  already-frozen amide pair [9, 11] -> `already_frozen`; `c:c` -> `already_frozen, matched: 7`; pair [0, 99] ->
  `no_such_bond`. Meeko itself is silent in every one of these cases. **[ran]**
- **Precedence**: run `amides: flexible` with a per-ligand `amides: frozen` override gives that ligand 5 torsions and
  `mode: flexible` in its audit; a per-ligand `mode: rigid` beside an untouched sibling gives 0 and 5. **[ran]**
- **Invalid settings fail the molecule, never default silently**: `amides: "loose"` -> `PREP_FAILED: flexibility.amides
  must be one of ('frozen', 'flexible')`; key `amide` -> `unknown flexibility option 'amide'`; an invalid SMARTS `[C` ->
  `PREP_FAILED` but with RDKit's Boost `ArgumentError` text (unreadable; 7.1). **[ran]**
- **Reuse (I8)**: a second identical job reports `reused: true`; changing `amides`, changing the seed, or deleting one
  `BRANCH` line from the file by hand each re-prepares (the tampered file's `BRANCH` count no longer matches the audit).
  A 3D SDF input is used as is (`conformer: "your 3D file, used as is"`) and carries a different `input_sha` from the SMILES
  it was built from. **[ran]**
- **Open Babel** (`~/.ligandry/envs/openbabel/bin/obabel`): on the worker's benznidazole SDF the default `-opdbqt` writes 5
  `BRANCH` and `TORSDOF 5`; with `-xr` it writes 0 `BRANCH`, no `TORSDOF` line and no `REMARK SMILES`. **[ran]** (The first
  pass reported 4 for the default conversion from a different input file; the exact perception differs by input, the
  `-xr` result does not.) For the first pass's five molecules `-xr` gave 0 everywhere, and the default conversion never
  opened a macrocycle (muscone 0, erythromycin 12 = Meeko's `TORSDOF`). **[ran-1]** GNINA's own perception moves the
  nitro-imidazole bond that Open Babel froze (169 degree spread in `tests/data/gnina_benznidazole_out.sdf.gz`), so an Open
  Babel conversion is **not** a faithful stand-in for what GNINA does internally. **[ran-1, fixture]**

### 4.8 AutoDock-GPU v1.6, real runs

Source limits (`common/defines.h:83-91`): `MAX_NUM_OF_ATOMS 256`, `MAX_NUM_OF_ATYPES 32`, `MAX_NUM_OF_ROTBONDS 57` (the
comment reads "57+6 (+1 for eventual angle) = 63 or 64"), `MAX_NUM_GRIDPOINTS 256`. Ligand and flexible-residue branches
are counted together (`processligand.cpp:1256-1261`). The clone has one commit (`git rev-list --count HEAD` = 1, shallow),
so the history of the constant cannot be read here. **[src, ran]**

**Limit probe, today** (`ligandry.plan.limits.probe_autodock_gpu`, synthetic all-zero maps, `--nrun 1 --nev 1000`, 0.7 s for
both batches): the oversized batch (200-torsion chain, 400-atom rigid probe) made the engine name its limits; the N/N+1
batch confirmed them. Result: `max_torsions 57, max_atoms 256, source probe, engine_version v1.6, verified true`, notes
"57 torsions docked", "58 torsions rejected", "256 atoms docked", "257 atoms rejected", and the engine's words `Error:
Ligand includes too many rotatable bonds (more than 57).`, `Error: System consists of too many atoms.'`, `Maximum number
of atoms is 256.` **[ran]**

First-pass probes with Meeko-built alkane chains (3-ligand batches, `--nrun 2 --nev 20000`): **[ran-1]**

| probe | atoms | `BRANCH` | outcome |
|---|---|---|---|
| 60-carbon chain | 60 | 57 | docked; DLG "Number of rotatable bonds: 57" |
| 61-carbon chain | 61 | 58 | `Error: Ligand includes too many rotatable bonds (more than 57).` `Error in parse_liganddata, stopped job.` No DLG for that ligand; the other two ran; final line `Warning: The following jobs were not successful: Job 1: ...`; **exit code 0** |
| 256 rigid atoms | 256 | 0 | docked |
| 257 rigid atoms | 257 | 0 | `Error: System consists of too many atoms. Maximum number of atoms is 256.` same batch behaviour, exit 0 |

The repository keeps a real batch log with exactly this behaviour (`tests/data/adg_batch_stdout.log`: line 21 the error,
line 534-535 "The following jobs were not successful: Job 2: ligands/pep15.pdbqt"). **[fixture]** The limit is therefore a
property of the build and must be discovered, which 7.4 and `plan/limits.py` now do.

Torsional term and DLG header on real runs (`--nrun 3 --nev 50000`): **[ran-1; the four starred rows are also stored
DLG fixtures in `tests/data/dlg/`, re-read today]**

| ligand | Meeko `TORSDOF` | written (`BRANCH`) | DLG "Number of rotatable bonds" | DLG "Torsional Free Energy" (kcal/mol) |
|---|---|---|---|---|
| benznidazole * (`benznidazole_v16.dlg.gz`) | 5 | 5 | 5 | +1.49 |
| benznidazole, `flexible_amides` | 6 | 6 | 6 | +1.79 |
| benznidazole, rigid | 0 | 0 | 0 | +0.00 |
| muscone, default * (`ts2.dlg.gz`) | **0** | 14 | 14 | **+4.18** |
| muscone, `rigid_macrocycles` | 0 | 0 | 0 | +0.00 |
| erythromycin, default | **12** | 25 | 25 | **+7.46** |
| erythromycin, `rigid_macrocycles` | 12 | 12 | 12 | +3.58 |
| 9-mer KLVFFAEDV * (`pep9_capped.dlg.gz`) | 39 | 39 | 39 | **+11.63** |
| 9-mer, rigid (KKFW rigid control) * (`KKFW.dlg.gz`) | 0 | 0 | 0 | +0.00 |

The coefficient is 0.2983 per `BRANCH` (11.63/39, 4.18/14, 7.46/25, 3.58/12); `engines/autodock_gpu.py` carries it as
`TORSIONAL_TERM_KCAL` and reports `score_without_torsional_term`. So:

- The header line equals the `BRANCH` count in every case: it is a reliable post-run check of what was docked (I2), and the
  runner uses it (`ligand_rotatable_bonds`).
- A macrocycle opened by Meeko is penalised as if it had its ring torsions, although Meeko's own `TORSDOF` says 0.
- Rigid and flexible ΔG values are not comparable without showing this term (the thesis-era peptide DLGs reported 0
  rotatable bonds and +0.00 while the control had 14 and +4.18: `vsui-audit.md` F-FLX-3).

With flexible residues present the DLG prints three lines: "Number of ligand rotatable bonds", "Number of flexres rotatable
bonds" and the total "Number of rotatable bonds" (`processresult.cpp:176-181`); the adapter now exposes
`flexres_rotatable_bonds` and the runner compares the ligand-only count. **[src]**

### 4.9 GNINA v1.3.3, real runs (10-residue test receptor fragment, 20 A box, `--cnn_scoring none`, seed 11)

"Internal RMSD" is the heavy-atom RMSD between each docked pose and the input conformer after optimal alignment (0.00 means
the ligand did not change shape). **[ran-1]**

| input | result |
|---|---|
| benznidazole SDF (RDKit) | flexible: internal RMSD 0.93-1.79 A over 9 poses |
| benznidazole Meeko PDBQT (5 torsions) | flexible: 1.19-1.98 A |
| benznidazole Meeko PDBQT, rigid-all | **0.00 A in all 9 poses**; the intramolecular energy column is 0.00 |
| benznidazole PDBQT with one user-frozen bond (CH2-NH) | that bond's dihedral spread **0.1 deg**, the amide **0.0 deg**, the four other rotors **114-178 deg** |
| benznidazole, real GNINA output stored in `tests/data/gnina_benznidazole_out.sdf.gz` (9 poses) **[fixture]** | amide dihedral spread 0.0 deg; the other five single bonds vary 122-169 deg: GNINA treats the SDF as 5 torsions with a rigid amide |
| muscone SDF | **0.00 A in all poses**: the macrocycle is rigid, GNINA prints nothing about it |
| muscone Meeko PDBQT (opened macrocycle) | **fails**: `Parse error ... "CG0" is not a valid AutoDock type`, exit 1 |
| erythromycin SDF | flexible side groups (whole-molecule RMSD 1.45-2.48 A) but the **14-ring atoms stay at 0.000 A** in all 9 poses |
| erythromycin Meeko PDBQT, rigid-all | 0.00 A |

**Ceilings, today** (`--score_only --cnn_scoring none`, the only question being whether GNINA accepts the file): the
16-mer PDBQT (67 `BRANCH`, 169 atoms), the 30-mer PDBQT (127 `BRANCH`, 307 atoms) and SDF, the synthetic 58- and
200-torsion chains and the 400-atom rigid probe from `plan/limits.py` were all parsed and scored, exit 0 (affinity 0.00
because the probe coordinates do not touch the receptor fragment; acceptance is the point). **No torsion or atom ceiling
was found in GNINA up to 200 torsions and 400 atoms.** Whether docking (not scoring) such molecules is useful was not
measured. **[ran]**

Two consequences. First, GNINA honours the torsion tree of a PDBQT it is given (rigid and frozen-bond requests both work),
which is the only way to make "what the audit says" and "what GNINA moves" the same thing; when it is given an SDF it does
its own torsion perception and Ligandry has no record of it, so the count is labelled `estimated` (`runner._flex`,
`engines/gnina.py`). Second, for scoring the file format does not matter: for four benznidazole poses, scoring the same
coordinates as SDF and as a Meeko PDBQT with `--score_only --cnn_scoring rescore` gave Vina affinity within 0.0003
kcal/mol, CNNscore within 0.0002 and CNNaffinity within 0.0007 **[ran-1]**. The effect of the PDBQT input on **docking
search quality** and on larger molecules was not measured (8.3).

### 4.10 What was not measured

Vina-GPU (not installed), Boltz-2 and DynamicBind (not installed; SMILES only), GNINA *docking* quality above 57 torsions
(only parsing and scoring were checked), `flexres` with flexible residues (read only), docking-quality degradation as a
function of torsion count (only the engine README's statement and the owner's observation exist), any scoring or ranking
validation, the physical validity of ring opening with `min_ring_size` < 7, and whether a cheaper embedding than ETKDG +
MMFF gives the same torsion tree for long peptides (the three seeds did, which suggests yes **[inf]**).

---

## 5. Engine facts (what each engine does with ligand flexibility)

| | AutoDock-GPU v1.6 | GNINA v1.3.3 | Vina-GPU 2.1 | Boltz-2 | DynamicBind |
|---|---|---|---|---|---|
| ligand input | PDBQT with torsion tree | SDF/MOL2/PDB (own perception) or PDBQT (tree honoured); Ligandry hands the PDBQT when settings differ from defaults, the SDF for opened rings | PDBQT [src: adapter] | SMILES | SMILES |
| torsions moved | `BRANCH` tree; honoured exactly (DLG header = `BRANCH`) | SDF: own rule (amide rigid, nitro and CH2 rotors move, macrocycles and rings rigid), prints no count; PDBQT: the tree | PDBQT tree [inf] | generative, not torsion-based [inf] | generative; torsion-style sampling [inf] |
| max torsions | **57** (probed today) | none found up to 200 (parsed and scored) | unknown on this host | n/a | n/a |
| max atoms | **256** (probed today) | none found up to 400 | unknown | 128 for the affinity head (sibling note `api-map.md`, not re-checked) | n/a |
| rigid ligand possible | yes (0 `BRANCH`; run) | yes via PDBQT (run) | yes via PDBQT [inf] | no | no |
| user-frozen bonds | yes (run) | yes via PDBQT (run) | yes via PDBQT [inf] | no | no |
| opened macrocycle | yes (CG/G0 pseudo-atoms; ring closure held; run) | **no**: PDBQT rejected, SDF rigid (run); Ligandry sends the SDF and flags `ENGINE_CANNOT_HONOUR` | unknown [inf: likely not] | internal | internal |
| failure signalling | exit 0, `Error:` lines in the log, job skipped, "not successful" list | exit 1 with parse message | unknown | - | - |
| torsional penalty in score | 0.2983 x `BRANCH`, included in ΔG (run); reported separately by the adapter | Vina-type score; torsion dependence not measured | [inf] | none | none |
| receptor flexibility | `flexres` (adds to the 57 budget) | `flexdist`/`flexdist_ligand` | none | co-folded | flexible by default, `rigid_protein` option |
| `HONOURS` in code | all honoured | `opened_ring: changed`, rest honoured | `engines/vina_gpu.py` [src, not read for this pass] | not applicable | not applicable |

---

## 6. The flexibility model (specification)

### 6.1 Principles

- **P1. Flexible by default; rigid only by explicit act.** No code path may lower the number of torsions without a recorded
  cause, including error fallbacks.
- **P2. Every bond has a visible status and a reason.** Free, frozen (with reason), cut (macrocycle closure) or merged
  hydrogen. The sum covers every bond of the molecule.
- **P3. Say what the engine will actually do, not what the preparation hoped.** The count used everywhere is the `BRANCH`
  count; `TORSDOF` is shown only as a secondary fact.
- **P4. Limits and capabilities are checked before the run and again on the engine's own output,** because engines do not fail
  loudly.
- **P5. The user decides, the tool proposes.** Suggestions (which bonds to freeze to fit a limit, which engine can take a
  macrocycle) are never applied automatically.
- **P6. Flexibility is part of the result's identity.** It travels with every score, export and comparison.

### 6.2 Vocabulary

- **Free bond / torsion**: a bond written as a `BRANCH` in the prepared file; a degree of freedom for the engine. The
  interface says "free bond"; the code says `free`.
- **Frozen bond**: a bond that is not a torsion although it could rotate in principle (every single bond, ring bonds of
  macrocycles included, and polar-H bonds). It has a reason code.
- **Candidate bond**: a bond that is free when the molecule is prepared with plain defaults (`counts.candidates`). The
  denominator of "could twist".
- **Cut bond**: the bond Meeko removes to open a macrocycle; replaced by the CG/G0 closure.
- **Written / audited / engine-confirmed torsions**: the three counts that must agree (invariant I2).
- **Rigid body**: a ligand with 0 torsions although at least one candidate bond exists and the mode is not `rigid`
  (`RIGID_BODY`). A ligand with no candidate bond (adamantane) is **rigid by chemistry**, a different, harmless state.
- **Mode**: `flexible` (plain defaults), `custom` (defaults plus at least one rule or freeze; derived, never chosen),
  `rigid` (explicit, acknowledged).

### 6.3 Modes and options

One object per run (defaults for all ligands) with optional overrides by ligand and by bond. All values shown with
their Meeko mapping so the implementation is mechanical; this is the object `meeko_worker.py` validates today.

| setting | values (default first) | meaning | Meeko mapping | engines that can honour it |
|---|---|---|---|---|
| `mode` | `flexible`, `rigid`, `custom` | `flexible`: every bond rotates except those chemistry freezes. `rigid`: nothing rotates (requires explicit acknowledgement, 6.4). `custom`: derived automatically as soon as any rule below or any `freeze` is set; the UI shows "Flexible, 3 frozen by you" | `rigid`: `rigidify_bonds_smarts=["[*]~[*]"], indices=[[0,1]]` | AutoDock-GPU, GNINA (via PDBQT), Vina-GPU [inf]; not Boltz-2/DynamicBind |
| `amides` | `frozen`, `flexible` | planar partial double bond kept or released | `flexible_amides` | PDBQT engines |
| `macrocycles` | `open`, `rigid` | `open` cuts one bond per eligible ring and keeps closure | `rigid_macrocycles` | `open` only in AutoDock-GPU; GNINA gets the SDF and the UI says the ring is fixed there |
| `macrocycle_allow_aromatic_cut` | `false`, `true` | remedy when the audit says "kept rigid: no eligible C-C bond" | `macrocycle_allow_A` | AutoDock-GPU |
| `polar_h_rotors` | `flexible`, `frozen` | O-H, N-H, S-H rotors | rule in 4.6 | PDBQT engines |
| `symmetric_tops` | `flexible`, `frozen` | CF3, CCl3, CBr3, t-Bu rotors | rule in 4.6 | PDBQT engines |
| `esters` | `flexible`, `frozen` | ester O-C(=O) bond (and, as measured, acid C-OH: 4.6) | rule `[OX2]-[CX3]=O` | PDBQT engines |
| `freeze` | list of `{atoms: [i, j]}` or `{smarts}` | extra bonds frozen by the user: atom-index pairs (per ligand) or SMARTS (rule for a library; the audit reports how many bonds it matched) | hook on the bond typer / `rigidify_bonds_smarts` | PDBQT engines |
| `ring_opening` | `null`, `{min_ring_size: 6 or 5}` | expert: open ordinary rings; physical validity not assessed | `min_ring_size` | AutoDock-GPU only |
| per-run policy (not in the object) | `over_limit`: block / skip_engine / skip_all / fail_visibly / freeze_to_fit / pause_and_ask | what happens to ligands exceeding an engine limit (6.6) | n/a | all |

Never exposed: `untyped_macrocycles` (no closure, broken rings), `double_bond_penalty` (no effect), `max_breaks`,
`merge_these_atom_types` (drops donor hydrogens), `max_ring_size` (expert at most, as the stated reason for `too_large`).

Validation (implemented, verified 4.7): an unknown key or value fails the ligand with the exact complaint; a SMARTS must be
validated by the API before launch, because Meeko's failure text is unreadable.

### 6.4 Scope, precedence and acknowledgement

Precedence, lowest to highest: **run default < library rule < ligand override < bond override.** The effective setting of
each ligand is stored in its audit (`options`, 6.7), so the UI never recomputes it (verified: a per-ligand override is what
the audit records, 4.7).

- `rigid` cannot be the run default silently. Choosing it opens a short confirmation that states the consequences ("each
  molecule will be docked as one fixed piece, in the shape it has in the starting 3D; nothing bends during the search;
  AutoDock's torsional term will be 0; scores cannot be compared with screens where molecules can bend; every result carries
  the tag Rigid body (your choice)") and records `{ack: user, at, text_version, ligands: n, reason?}` in the run config
  (`plan/copy.py` `RIGID_ACK`, `plan/decisions.py` `needs_ack`, checked against `RIGID_ACK_TEXT_VERSION`). A per-ligand
  rigid override needs the same acknowledgement once per run. A stored Policy can never answer it.
- A mode that an engine cannot honour is never adapted silently. For each (ligand, engine) the planner returns one of
  `honoured`, `honoured with change` (for example "macrocycle will be rigid in GNINA") or `not applicable` (Boltz-2 and
  DynamicBind decide flexibility internally). The user chooses: run the engine with the stated change, or exclude it for
  that ligand. The chosen outcome is stored per (ligand, engine).
- GNINA receives the **prepared PDBQT** whenever the effective settings differ from plain defaults (rigid, frozen bonds,
  released amides, any per-ligand override) or the user asks for it (`reads_file: pdbqt`), because that is the only way its
  torsions equal the audited ones (4.9); `prep/stage.py` `engine_file_formats` implements exactly this. For plain defaults it
  reads the SDF and the count is `estimated`. Making the PDBQT the unconditional GNINA default needs the search-quality
  comparison first (8.3).

### 6.5 Starting conformer is part of the model

Frozen rings, amides, double bonds and cis/trans arrangements are whatever the one starting conformer holds. The UI must
state its provenance per ligand, which the audit records in `source.conformer`: "ETKDGv3 seed 42, MMFF94", "ETKDGv3 seed
42, UFF (no MMFF94 parameters)", "ETKDGv3 seed 42, not minimised", "your 3D file, used as is", "your 3D file, with
hydrogens added", "your prepared file, used as is". For a frozen ring or an X-Pro bond it must add that the pucker or
isomer is fixed. Multi-conformer or ring-pucker enumeration is not built; an honest "not sampled" statement is the minimum
(`plan/copy.py` `NOT_SAMPLED`).

### 6.6 Limits and what happens above them

**Where limits come from** (built: `plan/limits.py`). Each engine's `Limits` carries `max_torsions`, `max_atoms`,
`max_atom_types`, `source`, `engine_version`, `checked_at`, `verified`. Sources, in order of trust: (1) a probe run at
install, in the Doctor, or by the engine self-test (`api/engines.py` `engine_selftest`, `probe_limits=True`; the
`/probe-limits` route its docstring names has no handler yet) (a chain of 200 torsions and a 400-atom rigid probe make
the engine name its own limits, then N and N+1 are confirmed; 0.7 s today); (2) the engine's headers when the source tree
is present (`common/defines.h`, marked verified); (3) a table keyed by engine version, marked unverified. Never a constant
in interface copy (UX_SPEC U12). No `limits.json` exists under `~/.ligandry` yet: the probe has never been stored on this
host, so a plan today would print the headers' numbers (source "headers").

**What is checked** (built: `plan/plan.py:400-409`). For each ligand and engine: written torsions (`counts.free`; flexible-
residue torsions must be added when receptor flexibility lands) against `max_torsions`, PDBQT atoms including G pseudo-
atoms (`counts.atoms`) against `max_atoms`, distinct atom types against `max_atom_types`. The check happens in the planner
(pre-run) and on the engine's output (`adg_log.py` quotes the engine's `Error:` lines; the DLG header is compared).

**Policies for a ligand above a limit** (a decision per (engine, what); never auto-applied; the stored answer travels with
the run; implemented as `plan/decisions.py` `over_limit` with `plan/policies.py` for remembered answers):

1. **block / fail visibly (`fail_visibly`).** The run cannot start until each over-limit decision is answered. If the user
   starts anyway, those ligands get result rows with status `failed`, reason "62 free bonds > 57" and the engine's own
   message, never "no DLG produced".
2. **skip visibly (`skip_engine`, `skip_all`).** Status `skipped (by your choice)`, counted in the run header; skipped ligands
   still appear in result tables and exports.
3. **assist: freeze bonds to fit (`freeze_to_fit`, non-resolving).** The user picks bonds (click on the 2D depiction, or a
   rule: SMARTS, or one of the named rules in 4.6). A counter shows "62 -> 55 / 57" live. The assistant may *propose* a set,
   ordered by least impact: (a) polar-H rotors, (b) symmetric tops, (c) esters, (d) torsions that move at most 3 heavy atoms,
   (e) side-chain torsions by increasing moved-atom count; **never backbone**; every proposal is shown as a diff and needs
   one click to accept. Applied bonds become `user` in the audit. Measured: the 15-mer (62) drops to 55 with the polar-H rule
   alone and fits 57; the 16-mer (67) drops to 60 and is still 3 over, so the helper must say "polar-H rotors are not
   enough, 3 more needed" and offer the next class, not stop or reach further on its own. **Not built**: the decision
   option exists, the proposal endpoint and the per-bond `moves_heavy_atoms`/`backbone` facts do not (7.8).
4. **reroute.** Run this ligand only on engines that can take it (GNINA parsed 200 torsions today; Boltz-2, DynamicBind) and
   mark it not docked by AutoDock-GPU: this is `skip_engine`.
5. **pause and ask (`pause_and_ask`, policy only).** For sets audited on a sample (`plan/audit.py`, above 2,000 molecules),
   what to do when a molecule outside the sample turns out to be over the limit during preparation.

Forbidden: any automatic choice among these, including "if too many torsions, make it rigid".

### 6.7 The audit

**Definition.** For each ligand the prep worker produces, from the *same* `MoleculeSetup` object that writes the PDBQT, a
record that classifies every bond of the RDKit molecule, compares Meeko's result with the RDKit strict baseline, and is
then re-checked against the text of the written file. Built: `meeko_worker.py` `Prepared`, `classify`, `flags_for`,
`audit_molecule`; stored as `<name>.flex.json` beside the PDBQT and returned on the worker's record.

**Algorithm (as implemented, validated on the 15 + 25 molecules above):**

1. Prepare with the effective options; capture bond states right after the bond typer without rules (`chem`), after the
   rules and pair freezes (`typed`), after `calc_flex` (`final`); capture `bonds_removed` (cut bonds) and `setup.rings`.
   When the options are not plain defaults, prepare the molecule a second time with plain defaults as the baseline (so a
   terminal methyl in rigid mode is "rotates nothing", not "fixed by you", and `candidates` is the baseline's free count).
2. For each bond with both atoms kept (not merged-H):
   - `cut` if in `bonds_removed` (`overridable: macrocycles=rigid`);
   - `free` if `final` is true, with the class: `ring_opened`, `released_amide`, `amide` (released by `amides=flexible`),
     `polar_h`, `symmetric_top`, `ester`, or `rotatable` with sub-class `skeleton` (in the RDKit strict set), `extra`,
     `triple_bond_axis`;
   - else `frozen`, with the reason from: bond `order` (sub `double`, `triple`, `aromatic`) -> frozen by chemistry before any
     rule (`amide`, `linear`, or `order/meeko` for an unmodelled typer rule) -> turned off by a rule or the user (`user` with
     sub `rigid_mode`, `pair` or `smarts`; or the rule class with sub `rule`) -> ring bond (`ring` with the ring size, for
     rings below `min_ring_size`; `ring/kept` for a bond of a ring that was opened elsewhere) -> `macro_rigid` with the
     sub-cause `no_cc_bond`, `rigid_macrocycles`, `too_large` or `max_breaks` and its remedy -> `terminal` (`trivial: true`).
   - bonds to merged non-polar H are counted once as `merged_h` and not listed.
3. Compute: `rdkit_strict` and `rdkit_nonstrict` (heavy-atom graph), `free`, `torsdof`, `atoms`, `pseudo_atoms`,
   `atom_types`, `heavy_atoms`, `bonds`, `by_class`, `frozen_by_reason`, `strict_not_written`, `unexplained_bonds`,
   `candidates`.
4. Consistency: `BRANCH` lines of the written text = `free`; `frozen + free + cut + merged_h = bonds`; `pseudo_atoms = 2 x
   cut`; after writing, the file on disk is re-read and must match. Any failure raises `AuditMismatch` (`AUDIT_MISMATCH`).
   Every strict rotor not written must carry a reason other than `terminal`; otherwise `Unexplained` (`UNEXPLAINED_FREEZE`)
   fails the molecule: Meeko changed behaviour.
5. Raise the worker flags (below); the planner adds the engine-dependent ones.

**Record (benznidazole, as the worker writes it today, abbreviated):**

```json
{
  "schema": 1, "ligand": "benznidazole",
  "source": {"kind": "smiles", "conformer": "ETKDGv3 seed 42, MMFF94", "input_sha": "a076db..."},
  "options": {"mode": "flexible", "amides": "frozen", "macrocycles": "open", "macrocycle_allow_aromatic_cut": false,
              "polar_h_rotors": "flexible", "symmetric_tops": "flexible", "esters": "flexible", "freeze": [],
              "ring_opening": null, "meeko": "0.8.0", "rdkit": "2026.09.1", "seed": 42, "optimize": true},
  "options_hash": "…",
  "counts": {"free": 5, "rdkit_strict": 5, "rdkit_nonstrict": 6, "torsdof": 5, "polar_h": 0, "ring_torsions": 0,
             "frozen": 16, "cut": 0, "merged_h": 11, "atoms": 20, "pseudo_atoms": 0, "atom_types": 6, "heavy_atoms": 19,
             "bonds": 32, "by_class": {"skeleton": 5}, "frozen_by_reason": {"order": 13, "terminal": 2, "amide": 1},
             "strict_not_written": 0, "unexplained_bonds": [], "candidates": 5},
  "bonds": [
    {"a": 1,  "b": 3,  "atoms": "N1-C3",   "order": 1.0, "aromatic": false, "ring": 0, "strict": true,
     "state": "free",   "reason": "rotatable", "sub": "skeleton", "overridable": "freeze"},
    {"a": 9,  "b": 11, "atoms": "C9-N11",  "order": 1.0, "aromatic": false, "ring": 0, "strict": false,
     "state": "frozen", "reason": "amide", "overridable": "amides=flexible"},
    {"a": 11, "b": 23, "atoms": "N11-H23", "order": 1.0, "aromatic": false, "ring": 0, "strict": false,
     "state": "frozen", "reason": "terminal", "trivial": true}
  ],
  "requested": {"freeze_applied": [], "freeze_ignored": []},
  "flags": [],
  "penalty_kcal": {"per_free_bond": 0.2983, "total": 1.49},
  "drawing": {"atoms": [{"i": 0, "el": "O", "x": …, "y": …, "charge": -1, "h": 0}, …], "viewBox": "…"},
  "written": {"branches": 5, "torsdof": 5, "atoms": 20, "pseudo_atoms": 0, "types": ["A","C","HD","N","NA","OA"],
              "smiles": "O=C(Cn1cnc([N+](=O)[O-])c1)NCc1ccccc1"},
  "limits": {}, "prep_seconds": 0.033
}
```

**Where the worker's record and `API_CONTRACT.md` 2.7 `FlexAudit` differ** (someone has to fill the gap, and nothing does
today): the contract has `safe_name`, `source.file`, flat class counts (`skeleton`, `symmetric_top`, ... instead of
`by_class`), `limits` per engine (the worker leaves `{}`; the plan computes limits but into its own ledger rows), `engines`
per engine (`honours`, `reads_file`, `basis`), flags as objects with `severity`, `text`, `decision_id` (the worker emits
strings; `plan/copy.py` holds the texts), `requested.freeze_ignored[].rule/reason` (worker: `why`), `prep`, `file` (format,
sha, head lines), `engine_confirmed` and `frozen_verified` (after the run; the runner computes `engine_confirmed` on the
result row, not in the audit), `AuditBond.ring_size` (worker: `ring`), `AuditBond.moves_heavy_atoms` and
`AuditBond.backbone` (not computed anywhere), `Drawing.bonds` with a state per bond (the worker's drawing has atoms and a
viewBox only).

**Reason codes** (stable identifiers for the UI; `overridable` says what the user can do about it):

| code | meaning | overridable by |
|---|---|---|
| `order` | double, triple or aromatic bond (`sub`: `double`, `triple`, `aromatic`, `meeko`) | never |
| `ring` | bond in a ring smaller than `min_ring_size` (`sub` = ring size), or `kept` for a ring that was opened at another bond | `ring_opening` (expert) |
| `macro_rigid` | ring of 7-33 atoms that could not be opened or ring above 33: sub-causes `no_cc_bond`, `rigid_macrocycles`, `too_large`, `max_breaks` | `macrocycle_allow_aromatic_cut`, `macrocycles=open`, expert |
| `amide` | amide, thioamide, urea, amidine, guanidine | `amides=flexible` |
| `linear` | single bond next to a triple bond or nitrile | never |
| `terminal` | rotation moves no atom; informational, collapsed in the UI (`trivial: true`) | never |
| `user` | frozen by the user: `sub` `pair`, `smarts`, or `rigid_mode` | `unfreeze` / `mode=flexible` |
| `polar_h`, `symmetric_top`, `ester` | torsion classes written by Meeko that RDKit strict does not count; may be frozen by rule (then `sub: rule`) | the matching setting |
| `released_amide` | tertiary amide with non-identical substituents (X-Pro): written as a torsion | none (shown for transparency) |
| `rotatable` | an ordinary torsion: `sub` `skeleton` (RDKit strict), `extra`, `triple_bond_axis` | `freeze` |
| `ring_opened` | a macrocycle bond that became a torsion because another bond was cut | `macrocycles=rigid` |
| `cut` | the bond removed to open the ring (replaced by CG/G0) | `macrocycles=rigid` |

**Flags** (severity: **block** needs a decision before start; **warn** shows everywhere the ligand appears; **info**;
**invalid** marks a result untrustworthy; **fail** means not prepared). Final copy lives in `plan/copy.py` and UX_SPEC 5.7.

| flag | severity | raised by | condition |
|---|---|---|---|
| `RIGID_BODY` | block | worker, intake, planner | written = 0, candidate bonds > 0, mode not `rigid` (the VS_UI situation; a supplied PDBQT; a rule that froze everything) |
| `MACRO_KEPT_RIGID` | warn | worker | ring 7-33 not opened, or ring > 33 (names the cause and the remedy); not raised when the user chose `macrocycles: rigid` |
| `OVER_LIMIT(engine)` | block | planner | torsions, atoms or atom types exceed the engine's limit |
| `ENGINE_CANNOT_HONOUR(engine)` | block until chosen | planner | opened macrocycle for GNINA; any non-default request for Boltz-2/DynamicBind |
| `TORSDOF_MISMATCH` | info | worker | `torsdof != free` (opened macrocycle); states which one the engine uses |
| `AMIDES_FLEXIBLE` | warn | worker | user released amides and the molecule has one |
| `FREEZE_NOOP` | warn | worker | a requested freeze matched nothing, was already frozen, or named no bond |
| `UNEXPLAINED_FREEZE` | fail | worker | a strict rotor is not written and no reason applies |
| `AUDIT_MISMATCH` (error code) | fail | worker | the audit and the written file disagree |
| `PREP_FAILED` (error code) | fail | worker | any other preparation error, in the worker's words |
| `HIGH_TORSIONS`, `ADG-TORS-UNRELIABLE` | warn | planner | written > caution band (15) / unreliable band (25) |
| `PENALTY` | info | planner | AutoDock torsional term above 3 kcal/mol |
| `SUPPLIED_FILE_UNAUDITED` | warn | intake | PDBQT supplied by the user: only `BRANCH`/`TORSDOF`/`REMARK SMILES` can be read back; offer "re-prepare from structure" |
| `ENGINE_DISAGREES` | invalid | runner | post-run engine count differs from written |
| `FROZEN_MOVED` | invalid | post-processing (not built) | a bond declared frozen changed dihedral across poses (I11) |

### 6.8 What must be visible, and when

**Before the run** (a "Flexibility" review step between molecules and engines; also reachable from every ligand row; the
server side exists in `plan/plan.py`, the HTTP and page sides do not):

1. One-sentence headline, always present: "1,204 molecules: all free to bend (median 7 free bonds, longest 31); 0 rigid;
   3 need your decision. Protein: held rigid. Starting 3D: ETKDGv3 seed 42, MMFF94; rings and amides keep that shape."
2. Distribution of written torsions per ligand, with vertical rules at each selected engine's limit (with source and
   date) and at the caution band.
3. A virtualised table (the planner's `LedgerRow`): ligand, source, atoms, free bonds, RDKit strict, frozen count with its
   top three reasons, flags, prep seconds, and one status cell per selected engine (`ok`, `ok (caution)`, `needs you`,
   `rigid body (your choice)`, `ok (prepared elsewhere)`, `the engine decides`, `blocked`).
4. A ligand drawer: 2D depiction with free bonds in one colour and frozen bonds in grey, hover/click showing the reason in
   plain words and its remedy; bond-level freeze/unfreeze with live counters against the limits; "RDKit says N, Meeko wrote
   M, because ..." (the classes of 4.2); conformer provenance; penalty estimate ("AutoDock adds +4.2 kcal/mol for these 14
   free bonds"); the head of the written file (`ROOT`, first `BRANCH` lines, `TORSDOF`).
5. Mode controls at the library level (with the rigid acknowledgement) and per-ligand override chips.
6. An engine capability panel: for each selected engine, what it honours, what it changes, what it decides itself, and
   which file it will read (`reads_file`, `basis: engine | estimated`).
7. A supplied-PDBQT banner when applicable: "this file has 0 free bonds; your structure suggests 7 could twist. Dock as is
   / re-prepare from structure / leave out".
8. For a set audited on a sample: "audited 400 of 12,000 (stratified sample); the rest are audited as they are prepared;
   policy for a late over-limit molecule: ...".
9. The **Start** button states the consequences ("Start (3 molecules will be skipped for AutoDock-GPU)") and is disabled
   while a block-level flag is unresolved; the server refuses the same with `409 DECISIONS_OPEN`.

**During the run:**

1. Per-ligand preparation events carry the audit summary (`torsions`, `flags`, `seconds`): the worker streams one record
   per molecule and `prepare_ligands` forwards it (`on_ligand`), so a 30-mer's 43 s is visible as progress, not a hang.
2. Per (ligand, engine): "docking with 14 free bonds" and, when the engine reports it, "engine confirmed 14"; for GNINA on
   an SDF, "estimated 14; GNINA does not report this".
3. Engine rejections show the engine's own message (`adg_log.error_lines`), not "no DLG produced".
4. A persistent run banner when any ligand is rigid by choice or any engine changed a request.
5. Flexibility settings are read-only while the run exists; changing them means a new run (or an explicit resume that
   re-prepares, which `adopt_prepared` forces, and shows the diff).

**In results:**

1. A `Flexibility` cell on every row of every table (`runner._flex` provides `mode`, `free_bonds`, `engine_confirmed`,
   `rdkit`, `frozen_by_user`, `torsional_term_kcal`, `options_hash`, `flags`, `valid`, `basis`): `14 free bonds`, `Rigid
   body (your choice)`, `No bond can rotate`, `3 frozen by you`, `Large ring fixed in GNINA`, `The engine decides`,
   `Prepared elsewhere`; click opens the audit.
2. Columns: free bonds (engine-confirmed where available), RDKit strict, frozen by user, torsional term kcal/mol, and the
   score **with and without** that term (`score_without_torsional_term`).
3. Consensus and comparison views group or warn by flexibility fingerprint (`options_hash` + engine model): "scores from
   different flexibility settings are not comparable".
4. Pose viewer: free vs frozen bonds drawn on the pose, reason on click, and the I11 verification chip (or "not measured
   for this engine" until I11 is built).
5. Exports (CSV, SDF properties, PDBQT remarks, report, script) include the flexibility fields and the audit JSON; the
   script export reproduces the options, not only the defaults (I15; not built).
6. Provenance: Meeko/RDKit versions, effective options, seed, audit hash, engine command and engine-confirmed torsions.

### 6.9 Invariants (what makes a silent rigidification impossible)

| # | invariant | enforced by | status 2026-10-25 |
|---|---|---|---|
| I1 | **Complete accounting.** Every bond of the RDKit molecule is exactly one of free, frozen+reason, cut, merged-H; the four counts sum to `mol.GetNumBonds()` | worker; failure = ligand preparation error, not a warning | built and checked on 40 molecules [ran]; no automated test |
| I2 | **Declared = written = engine-run.** audit torsions = `BRANCH` lines parsed back from the staged PDBQT = engine-reported count (AutoDock-GPU DLG header, ligand part) | worker (parse-back), runner (`ENGINE_DISAGREES`) | built; `test_runner.py` covers the runner half with a stand-in engine; the pre-launch re-count of the staged file is not a separate step |
| I3 | **Explained reduction.** Every RDKit-strict rotor missing from the written torsions has a reason code; `UNEXPLAINED_FREEZE` fails the ligand | worker | built [ran]; no test |
| I4 | **Rigid only on request.** The run config carries an explicit `flexibility` object (defaults filled in and shown); the rigid path requires the acknowledgement record; no function substitutes rigid for a failure | schema validation; `RIGID_ACK_TEXT_VERSION`; FX-12 in the worker | worker and plan built; no lint or test for "no rigid fallback" (the `-xr`/`--rigid` static scan of UX_SPEC U4 does not exist) |
| I5 | **No silent zero.** written = 0 with candidate bonds > 0 and mode not rigid raises `RIGID_BODY` (block) | worker, intake, planner | built [ran: muscone with `macrocycles: rigid`, estradiol with polar-H frozen, benzotrifluoride with symmetric tops frozen] |
| I6 | **Limits before launch, and again after.** Torsions, atoms and atom types are checked against probed engine limits before the run; engine log lines about limits and missing outputs are parsed into the ligand's result | planner, adapters | planner and `adg_log` built; the probe works [ran]; no stored probe on this host; no test with the real 58-`BRANCH` file |
| I7 | **Supplied files are audited.** A user PDBQT is parsed (`BRANCH`, `TORSDOF`, `REMARK SMILES`) and flagged; it is neither silently regenerated nor silently used | `prep/ligands.py` `supplied_audit`, `api/runs.py` `legacy_gate` | built; the HTTP gate is unreachable (gate signature mismatch) |
| I8 | **No stale reuse.** A prepared file is reused only when its `options_hash` matches; a resumed run with different flexibility settings re-prepares or refuses | `adopt_prepared`, worker `_reuse` | built [ran: options, seed and tampering all re-prepare] |
| I9 | **Torsions are counted from `BRANCH`, never from `TORSDOF`,** and both are shown for macrocycles | worker (`torsions`), `TORSDOF_MISMATCH` | built [ran] |
| I10 | **Engines never adapt quietly.** If an engine cannot honour a request, the planner returns `honoured with change` or `not applicable`, the user chooses, the choice is stored per (ligand, engine) | planner, `HONOURS`, `engine_file_formats` | built server side; no HTTP, no page |
| I11 | **Frozen is measured.** For each docked pose, every bond declared frozen keeps its dihedral within a tolerance (default 1 deg) relative to the input conformer; otherwise `FROZEN_MOVED` invalidates the result | result post-processing | **not built** (only the copy string exists); feasible: GNINA showed 0.0-0.1 deg on frozen bonds [ran-1] |
| I12 | **Flexibility travels with the score** in the store, API, CSV/SDF, reports, consensus grouping | schema | store and `GET .../results` built; CSV export has only the DLG `rotatable_bonds` column; consensus grouping by fingerprint not built |
| I13 | **Flags cannot be dismissed for good.** They remain on the ligand in results and exports | UI and store | store built; no UI |
| I14 | **One code path.** The audit is built from the same setup that writes the file, then verified by reading the file back | worker | built [ran] |
| I15 | **Reproducible export.** An exported script run on the same input gives the same `BRANCH` counts; the export carries the options, and the engine limits are re-checked there too | `export.py` | **not built**: the script's job has no `flexibility` field and no limit check |

**Tests these imply** (use Table A and 4.4 as golden fixtures, keyed to Meeko 0.8.0 / RDKit 2026.09.1 so an upgrade that
changes a count fails loudly and is reviewed): (a) panel counts as in 4.1 and 4.4; (b) fault injection: make Meeko raise,
assert no PDBQT, no `-xr`, no rigid fallback (the hooks `LIGANDRY_FAULT=meeko_raise|mismatch` exist and work [ran]); (c)
static check that the strings `-xr` and `--rigid` appear nowhere in ligand preparation; (d) the VS_UI scenario: a `-xr`
PDBQT in a library gives `RIGID_BODY` and a decision; (e) over-limit scenario with the real binary (58 branches, 257 atoms)
gives the engine's message in the result, not "no DLG"; (f) macrocycle scenario: `TORSDOF` 0 with `BRANCH` 14 reports 14
and the +4.18 estimate; (g) `FREEZE_NOOP` with each of its three reasons; (h) resume with changed options re-prepares; (i)
I11 on a real GNINA run. **None of (a)-(i) exists in `tests/` today** except the runner-level half of (e)'s message plumbing
and the torsional-term arithmetic.

---

## 7. Implementation status and notes for implementers

### 7.1 Worker and job schema (built; four fixes needed)

Built as specified: `job["flexibility"]` and `item["flex"]`, `dry_run`, `reuse`, `audit_only` (intake), `formats`
including the `smiles` pseudo-format, streaming records, `options_hash`, parse-back, `<name>.flex.json`. The embedding cost
is visible per record (`seconds`), and a polar-hydrogen-only 3D input gets its missing hydrogens added with coordinates
(`build()`), so GNINA's own output files can be re-prepared. Remaining:

1. `seconds` uses `time.time()`; on this WSL2 host it came out negative twice in one scan (`-1.161`, `-0.807`) because the
   wall clock was stepped. Use `time.monotonic()`.
2. Validate every `freeze.smarts` with `Chem.MolFromSmarts` in `_check_freeze` (which the API imports) so an invalid pattern
   is refused at request time with "invalid SMARTS", instead of failing every molecule with a Boost `ArgumentError`.
3. Add `moves_heavy_atoms` (heavy atoms on the smaller side of the bond, 4.6) and `backbone` (phi/psi of a peptide) to each
   free bond, and a per-bond `state` list to `drawing`, as `API_CONTRACT.md` 2.7 expects; the assistant cannot be built
   without them.
4. Narrow the `esters` rule or rename its class so an acid's O-H is not reported as an "ester" freeze (4.6).

### 7.2 Freezing a specific bond (built as designed)

Meeko's public API freezes by SMARTS, which hits every match. For a single user-chosen bond the verified approach, now in
`Prepared.__init__`, wraps the instance's bond typer (private attribute `_bond_typer`, tested on 0.8.0): call the original,
then set `setup.bond_info[(min(i,j), max(i,j))].rotatable = False` for each requested pair, before `calc_flex` runs. The
worker records requested pairs and compares them with the applied set (`FREEZE_NOOP`). The Meeko version is pinned
(`meeko==0.8.0` in the `rdkit-meeko` manifest) and the worker refuses to run if the attribute disappears; the golden tests
that should catch an upgrade do not exist yet (7.7). The alternative that stays on public API is to generate a SMARTS from
the bond's environment and widen it until it matches only that bond (or its symmetry equivalents). Atom indices refer to the
prepared molecule (heavy atoms keep the input order, hydrogens are appended), so a freeze request is stored with the exact
input string or file hash it refers to (`source.input_sha`).

### 7.3 Where the facts are stored and served (half built)

- Built: `Prepared.audits/flags/prep_seconds/reused` in the stage; the runner's `_flex` on every result row; `ENGINE_DISAGREES`
  as a notice and `valid: false`; `GET /api/runs/{id}/results` with `flex` and `engine_confirmed`; the plan package
  (`plan/plan.py` ledger, decisions, policies, audit cache with sampling, final copy).
- Not built: **every HTTP route of the plan** (`api/plan.py` is an empty router: no drafts, no plan, no ledger, no per-ligand
  audit, no what-if, no rule preview, no decisions); the **web page** (`web/index.html` placeholder); the capability flags
  `plan_api`, `flex_audit`, `streaming_audit`, `bond_freeze`, `fixed_shape_mode`, `depictions` (all `False`, so a page built
  on them would disable every flexibility control); the plan-door and legacy-door calls in `api/runs.py` (`check_startable`
  signature mismatch, 10 failing tests); CSV export of the flexibility columns; consensus grouping by fingerprint.

### 7.4 Limit discovery (built, verified today)

`plan/limits.py` does what the first pass asked: hand-built PDBQT chains (no RDKit embedding), an oversized first batch so
the engine names its own limits, an N/N+1 confirmation, `Limits` with source and date, stored under
`<data>/engines/<id>/limits.json`. The probe took 0.7 s today and returned 57/256 with the engine's messages. Nothing has
stored it on this host yet (install-time or Doctor hook not run), so a plan would currently report the headers' numbers.

### 7.5 Supplied PDBQT (built)

`supplied_audit` reads back `BRANCH` count, `TORSDOF`, atoms, types and the Meeko `REMARK SMILES`; with a SMILES (from the
file or the library) the intake audit reports the candidate count ("0 free bonds; the structure has 7 bonds that can
twist"); without one it can only say "0 free bonds" and flags that a rigid ligand and a rigid molecule look the same.
Verified by the `audit_only` worker path [ran] and read in `legacy_gate`.

### 7.6 The exported script (not built)

`export.py:153` builds the worker job without `flexibility`, overrides, `reuse`, `dry_run` or seed from the screen, and runs
every PDBQT through AutoDock-GPU without a limit check. A screen docked in rigid mode exports a script that docks everything
flexible, with no mention of it. The script must embed the run's effective flexibility object and overrides (they are in
every audit's `options`), write and compare `<name>.flex.json`, and quote the engine's limits (`limits.json` or the
headers) before launching.

### 7.7 Tests (not built)

No test imports `meeko_worker`, `prepare_ligands`, `adopt_prepared`, `supplied_audit`, `plan.limits`, `plan.plan`,
`plan.decisions`, `plan.gate` or `plan.audit`. The golden numbers are in 4.1, 4.4, 4.5 and 4.6 and the recipe in Appendix A
produces them in under 10 s (the real environment is required: the only test that touches the worker path,
`tests/test_export.py`, points `LIGANDRY_MEEKO_PYTHON` at a stand-in, which cannot catch a Meeko change). Today's full
suite on this working tree: 200 passed, 34 failed, 20 errors; the
failures unrelated to flexibility are a packaging `FileExistsError`, missing `ligandry/messages/install.json`, a missing
`app` fixture and a catalogue lookup in `engines/annotations.py` that breaks the real end-to-end test.

### 7.8 The freeze-to-fit assistant (not built)

Needs: the per-bond facts of 7.1 item 3; an endpoint that takes (ligand, engine limit, accepted classes) and returns a
proposal as a diff with the resulting count (the dry-run worker job already answers "what would the count be with these
options" in a second); the scope choice "this molecule / every molecule matching this rule" (a SMARTS rule in the run's
`freeze` list vs an atom pair in the ligand's override); and the rule that backbone bonds are never proposed.

---

## 8. Open questions and gaps

1. **Vina-GPU, Boltz-2 and DynamicBind were not run.** Their limits, macrocycle support and exact flexibility behaviour are
   inferred. Whether Vina-GPU's own torsion/atom ceilings are lower than AutoDock-GPU's is unknown here.
2. **The brief's "32 torsions per ligand" is not reproduced** and cannot be traced here (single-commit clone). It may describe
   an older release or `MAX_NUM_OF_ATYPES`. The probe-based limit makes the question moot for the product; documentation
   should not repeat 32, and `plan/limits.py` `TABLE["autodock-gpu"]["v1.5"]` should stay marked unverified.
3. **GNINA with PDBQT input:** scoring agrees on identical coordinates (4 poses, one molecule), and GNINA parses up to 200
   torsions, but docking search quality, speed and larger molecules were not compared with the SDF route.
4. **Ring opening with `min_ring_size` < 7:** the mechanism works (counts and G atoms) but the physical validity of opening
   steroid or sugar rings was not assessed; keep it expert-only until it is.
5. **Ring puckers, amide cis/trans and E/Z** are never sampled; multi-conformer docking is not built. The model only
   states this.
6. **Torsion count and result quality:** only the engine README ("about 15 or more", raise `--heurmax`) and the owner's
   1 kcal/mol seed spread inform the caution threshold of 15; no calibration was done.
7. **The hook on `_bond_typer` uses a private attribute.** Version-pinning plus golden tests are the mitigation; the tests
   do not exist.
8. **Interaction with flexible residues:** receptor torsions share AutoDock-GPU's 57-torsion budget; the planner's check adds
   nothing for them yet (`flexres_torsions` is in the contract, not in the code).
9. **Pose-level frozen-bond verification (I11)** was demonstrated by hand on GNINA SDF output; for AutoDock-GPU PDBQT poses it
   needs the atom map from the prepared file's `REMARK SMILES IDX` lines and was not implemented or run.
10. **Audit at scale:** a 30-mer took 43 s today and 130 s in the first pass on the same host; the plan audits a stratified
    sample above 2,000 molecules and a declared policy covers the rest. Whether a cheaper embedding preserves the torsion
    tree is unverified (three seeds gave the same count, which suggests yes [inf]).
11. **The doors are closed.** With `ligandry.plan` importable, both `POST /api/runs` paths raise `TypeError` on
    `check_startable`; without it, the legacy gate blocks a rigid supplied file but no plan exists. Until the signatures
    agree and `api/plan.py` has routes, nothing of sections 6.6-6.8 is reachable over HTTP, and the web page is a placeholder.
12. **Rule side effects:** the `esters` SMARTS also freezes carboxylic-acid O-H rotors (benzoic acid 2 -> 1). The `polar_h`
    rule freezes C-NH3+ as intended (propylammonium 2 -> 1). No other cross-class effect was found in the 25 probes.
13. **`gnina._differs_from_defaults`** reads keys the audit does not have (`audit.mode`, `options.flexible_amides`,
    `options.rigidify_bonds_smarts`, `counts.user_frozen`). Dead today (called only with `audit=None`); it should read
    `options.mode`, `options.amides`, `requested.freeze_applied` before anyone relies on it.
14. **The exported script ignores flexibility** (7.6), so I15 is unmet and the script is a silent-rigidification-in-reverse:
    it cannot reproduce a rigid or frozen screen either.
15. **Naming collisions** after file-safe renaming now fail both ligands (`NAME_COLLISION`), which closes the first pass's
    stale-file hole; the user still has to rename by hand.
16. **No stored limits on this host.** `limits.json` does not exist under `~/.ligandry`; the install or Doctor step that runs
    the probe has not been exercised here.

---

## Appendix A. Recipes (condensed from the scripts used)

Environment: `~/.ligandry/envs/rdkit-meeko/bin/python`. Scratch outputs only.

**The worker as instrument (audit only, nothing written):**

```json
{"outdir": "/tmp/x", "seed": 42, "optimize": true, "formats": ["pdbqt"], "dry_run": true, "reuse": false,
 "flexibility": {"polar_h_rotors": "frozen"},
 "items": [{"name": "benznidazole", "smiles": "O=[N+]([O-])c1ncn(c1)CC(=O)NCc1ccccc1"},
           {"name": "pep9", "sequence": "KLVFFAEDV", "flex": {"mode": "rigid"}},
           {"name": "supplied", "smiles": "...", "audit_only": true}]}
```

```
~/.ligandry/envs/rdkit-meeko/bin/python ligandry/prep/meeko_worker.py job.json
# one JSON record per item: torsions (BRANCH), torsdof, audit.counts, audit.bonds[*].{state,reason,sub,overridable},
# audit.requested, audit.flags, audit.penalty_kcal, audit.written; or {"ok": false, "code", "error"}
# LIGANDRY_FAULT=meeko_raise | mismatch   fault injection (no file is written either way)
```

**Capture bond states with Meeko alone** (what `Prepared` does):

```python
mk = MoleculePreparation(**opts)
snap = {}
orig = mk._bond_typer
def typer(setup, flexible_amides, smarts, idx):
    orig(setup, flexible_amides, smarts, idx)
    for a, b in extra_freeze:                       # optional explicit user freezes
        setup.bond_info[(min(a, b), max(a, b))].rotatable = False
    snap["typed"] = {b: bi.rotatable for b, bi in setup.bond_info.items()}
mk._bond_typer = typer
orig_cf = mk.calc_flex
def calc(setup, *a, **k):
    r = orig_cf(setup, *a, **k)
    snap["final"] = {b: bi.rotatable for b, bi in setup.bond_info.items()}
    snap["cut"] = [tuple(sorted(x)) for x in setup.ring_closure_info.bonds_removed]
    return r
mk.calc_flex = calc
setup = mk.prepare(mol_with_Hs)[0]
pdbqt, ok, err = PDBQTWriterLegacy.write_string(setup)
branches = sum(l.startswith("BRANCH") for l in pdbqt.splitlines())
torsdof = int(re.search(r"^TORSDOF\s+(\d+)", pdbqt, re.M).group(1))
```

**RDKit baseline** (heavy-atom graph only): `rdMolDescriptors.CalcNumRotatableBonds(Chem.RemoveHs(mol), NumRotatableBondsOptions.Strict)`;
the SMARTS in `meeko_worker.RDKIT_STRICT_SMARTS` (RDKit's own) reproduces the bond set and its count; run it on the
explicit-H molecule to see which methyl, O-H and N-H bonds join the set (4.2).

**Explicit rigid:** `MoleculePreparation(rigidify_bonds_smarts=["[*]~[*]"], rigidify_bonds_indices=[[0, 1]])`.

**AutoDock-GPU limit probe** (Ligandry's own, nothing stored):

```python
from ligandry.engines import REGISTRY; from ligandry.plan import limits as L
e = REGISTRY["autodock-gpu"]; exe = e.detect(prefix).executable
L.probe_autodock_gpu(exe, e.environment(prefix), scratch_dir, atom_types=(32, "headers"))   # 0.7 s: 57/58, 256/257
```

**GNINA acceptance:** `gnina -r tests/data/receptor_fragment.pdb -l big.pdbqt --score_only --cnn_scoring none` with
`LD_LIBRARY_PATH` from `REGISTRY["gnina"].environment(prefix)`; exit 0 and an `Affinity:` line mean the file parsed.

**GNINA internal-RMSD test (first pass):** dock with `--center_* / --size_*`, `--exhaustiveness 4 --num_modes 9 --cnn_scoring
none --seed 11`, then for each output pose compute `rdMolAlign.GetBestRMS(RemoveHs(pose), RemoveHs(input))`; for a frozen
bond take the dihedral over four atoms matched by substructure and report the maximum deviation from pose 1.

**Where the numbers are re-derivable:** Meeko `preparation.py` (`prepare`, `calc_flex`), `bondtyper.py`, `macrocycle.py`
(`_score_bond`, `collect_rings`, `DEFAULT_*`), `flexibility.py` (`merge_terminal_atoms`), `writer.py:626-635, 702-703`;
AutoDock-GPU `common/defines.h:83-95`, `host/src/processligand.cpp:1179-1183, 1256-1262`, `host/src/main.cpp:553-561`,
`host/src/processresult.cpp:176-181, 623, 696`; Ligandry `prep/meeko_worker.py`, `prep/ligands.py`, `prep/stage.py`,
`runner.py:304-376`, `engines/adg_log.py`, `plan/limits.py`, `plan/plan.py:370-470`, `plan/decisions.py`, `plan/copy.py`;
fixtures `tests/data/dlg/*.dlg.gz`, `tests/data/adg_batch_stdout.log`, `tests/data/gnina_benznidazole_out.sdf.gz`.
