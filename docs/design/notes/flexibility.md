# Ligand flexibility in Ligandry: how it works today, what was measured, and the model to build

Research notes for the designers and implementers of the Ligandry interface and prep layer. No code was changed to produce
them. Everything marked **[ran]** was executed on this host (WSL2, Ubuntu 24.04, RTX 5070 Laptop GPU, sm_120); **[src]** was
read in source; **[inf]** is inference that was not verified. Nothing under `~/.ligandry` was modified: experiments used
scratch copies, and the engines were run only on tiny jobs (a few seconds).

Owner directives this document serves (verbatim):

1. "The interface should be state of the art and user friendly to the point no documentation is necessary. Including the
   installation process (it should also be as modular and compatible as possible considering multiple machine configurations,
   and for now only linux ubuntu)."
2. "VS_UI docked small molecules as rigid bodies - this should never happen; the user must have full control and know what is
   happening."

This note is about directive 2 (and the parts of directive 1 that follow from it: no manual should be needed to learn that a
ligand was rigid, frozen at some bonds, or too big for an engine).

Versions in force: Meeko 0.8.0, RDKit 2026.09.1, AutoDock-GPU v1.6 (built here from source for sm_120), GNINA v1.3.3, Open
Babel 3.1.0. Vina-GPU, Boltz-2 and DynamicBind are **not installed** on this host, so nothing about them is measured.

---

## 0. Read this first

1. **The default path is flexible (Meeko torsion tree), but nobody can see or change what it did.** The worker calls
   `MoleculePreparation()` with no options (`prep/meeko_worker.py:111`). The torsion count it reports is computed and then
   dropped before it reaches the API (`prep/ligands.py:115` keeps it in `PrepResult.torsions`, `prep/stage.py` `Prepared` has
   no field for it).
2. **There are three different numbers per ligand and they disagree.** RDKit strict rotatable bonds, Meeko `TORSDOF`, and
   the number of `BRANCH` lines actually written. The engine moves and charges for the `BRANCH` count. `TORSDOF` is wrong as
   "the torsion count" for every macrocycle (muscone: `TORSDOF 0`, 14 `BRANCH` lines, AutoDock-GPU docks it with 14
   torsions and adds 4.18 kcal/mol of torsional penalty). The worker reports `TORSDOF` as `torsions`
   (`meeko_worker.py:117-118`). **[ran]**
3. **Bonds are frozen silently in five ways that matter,** all reproduced here: amides and amidines (by design, Meeko
   default), every ring of fewer than 7 atoms (so ring puckers and proline are fixed), macrocycles that Meeko cannot open
   (a 16-membered ring with no eligible C-C bond, and any ring larger than 33 atoms, both come out with 0 torsions and no
   warning), bonds that rotate nothing (terminal groups), and anything the user did not request but a supplied PDBQT already
   lacks. **[ran]**
4. **A rigid-body ligand can still reach an engine today** through a user-supplied PDBQT (for example one made by VS_UI's
   `obabel ... -xr`): `ligands.py` never regenerates it and nothing audits it. A sibling note reproduced this end to end
   (`vsui-audit.md` F-FLX-1, `api-map.md` 7.2 experiment 2). Resuming a run also re-adopts any `<name>.pdbqt` already in the
   run directory without checking how it was made (`stage.py` `_adopt_existing`). **[src]**
5. **AutoDock-GPU v1.6 (the installed build) accepts exactly 57 torsions and 256 atoms per ligand.** 57 and 256 ran, 58 and
   257 were rejected. The "32 torsions" figure in the brief is **not reproduced** on this build; the limit must be read from
   the installed engine, never hard-coded. **[ran, src]**
6. **An over-limit ligand does not fail the engine process.** AutoDock-GPU prints the real reason, skips that job, continues
   the batch and exits 0. Ligandry then reports "no DLG produced for <name>" (`autodock_gpu.py:148`), which hides the cause.
   **[ran, src]**
7. **An explicit rigid mode is easy and verified:** `rigidify_bonds_smarts=["[*]~[*]"], rigidify_bonds_indices=[[0,1]]` makes
   Meeko write 0 `BRANCH` lines for every molecule tried (including macrocycles), AutoDock-GPU docks it with "Number of
   rotatable bonds: 0" and GNINA keeps it rigid (internal RMSD 0.00 A in all 9 poses). **[ran]**
8. **User-chosen frozen bonds work and are honoured by both engines.** Freezing one bond by atom-index pair (via a small hook
   on Meeko's bond typer) or by SMARTS gave 5 -> 4 torsions; GNINA kept exactly that bond fixed (dihedral spread 0.1 deg
   across 9 poses) while the others moved 114-178 deg. **[ran]**
9. **Macrocycle flexibility exists only in AutoDock-GPU.** GNINA rejects the pseudo-atom types Meeko writes for an opened
   macrocycle ("CG0 is not a valid AutoDock type", exit 1), and when given an SDF it silently keeps every macrocycle ring
   rigid (muscone 0.000 A, erythromycin 14-ring 0.000 A in all poses). **[ran]**
10. **Flexibility changes the score.** AutoDock-GPU adds 0.2983 kcal/mol per written torsion to the reported free energy
    (9-mer peptide: +11.63; benznidazole: +1.49; rigid: +0.00). Rankings across ligands with different torsion counts are
    biased by this term unless it is shown or subtracted. **[ran]**

The model in section 6 turns these facts into: flexible by default, rigid only by explicit act, every bond audited with a
reason, limits checked before launch and again on the engine's output, and fifteen invariants (6.9) that make a silent
rigidification impossible to ship.

---

## 1. Evidence legend and how the experiments were done

- **[ran]** executed here; numbers in the tables are copied from real output.
- **[src]** read in the installed source (Meeko in `~/.ligandry/envs/rdkit-meeko/lib/python3.12/site-packages/meeko`;
  AutoDock-GPU in `~/.ligandry/components/autodock-gpu/src`, tag v1.6).
- **[inf]** inferred, not verified. Each one is repeated in section 8.

Method: molecules were embedded with the worker's own `embed()` (ETKDGv3, seed 42, MMFF94) so the geometry is what
production would use, then prepared with `MoleculePreparation` while capturing the bond table before and after Meeko's ring
and terminal-group logic, so every frozen bond could be given a reason. RDKit counts were taken on the heavy-atom graph
(see 4.2 for why). Engine runs used a copy of the cached AutoGrid maps (`adprobe/`) and the 10-residue test receptor
fragment for GNINA. Recipes are condensed in Appendix A.

---

## 2. How ligand flexibility is decided today (code map)

| Where | What it does | Consequence |
|---|---|---|
| `prep/meeko_worker.py:33-47` `embed` | `AddHs`, ETKDGv3 (seed from job, default 42), MMFF94 (UFF if no MMFF parameters), one conformer | Everything frozen later (rings, amides, double bonds, cis/trans) inherits this single conformer |
| `meeko_worker.py:65-99` `is_3d`, `build` | A 3D structure file keeps its coordinates and is never minimised; hydrogens are added only if the file has none | A user's own conformer is respected. A 3D file with polar hydrogens only (what GNINA writes) skips `AddHs`, and Meeko then raises "RDKit molecule has implicit Hs" **[ran: Meeko call; the worker path by reading]**, which the worker turns into a visible per-ligand error |
| `meeko_worker.py:111` | `MoleculePreparation().prepare(mol)`: no option is ever set | amides frozen, rings < 7 frozen, macrocycles opened when possible, polar-H rotors on, merged non-polar H |
| `meeko_worker.py:117-118` | `torsions = TORSDOF` | Wrong for macrocycles (see 4.1) |
| `meeko_worker.py:119-120` | The only flexibility "warning": more than one setup | Never fires without reactive SMARTS |
| `prep/ligands.py:34-36, 72` | A format already present on the ligand is left alone; "a PDBQT supplied by the user is never regenerated" | Unaudited user PDBQT reaches the engine |
| `prep/ligands.py:31, 115` | `PrepResult.torsions` | Not forwarded |
| `prep/stage.py` `Prepared` | no torsion, flag or audit field | Nothing reaches events, store or API |
| `prep/stage.py` `_adopt_existing` | any `<name>.pdbqt` in `prep/ligands/` is reused on a resumed run | Stale file survives a flexibility change |
| `engines/autodock_gpu.py:59` | reads PDBQT; `flexres` is applied to every ligand (line 73, 132) | Flexible residues also consume the 57-branch budget [src] |
| `engines/autodock_gpu.py:148` | missing DLG -> "no DLG produced for X" | Real reason (too many torsions or atoms) is lost |
| `engines/autodock_gpu.py:158` | `extras.rotatable_bonds` from the DLG header | The only post-run flexibility fact exposed today |
| `engines/gnina.py:29` | `ligand_formats = ("sdf", "mol2", "pdbqt", "pdb")`; `prepare_inputs` asks the worker for the first, so GNINA gets the **SDF** | GNINA does its own torsion perception: Ligandry's torsion count does not describe what GNINA moves |
| `engines/vina_gpu.py:24` | PDBQT | Same file as AutoDock-GPU |
| `engines/boltz2.py`, `engines/dynamicbind.py` | SMILES only | The engines decide flexibility internally; no torsion control exists |
| `dlg.py:24, 84` | parses `Number of rotatable bonds` | Comment says "0 means rigid body" but nothing acts on it |
| `export.py:115-153` | the exported script embeds the same worker and builds a job with `formats: ["pdbqt"]`, no flexibility fields | Any new flexibility option must be mirrored here or exported scripts silently diverge; the script also feeds every PDBQT to AutoDock-GPU with no limit check |
| `api/plan.py` | empty stub router ("filled in by the owner of this module") | Natural home for a pre-run flexibility preview |
| VS_UI `server/pipeline_runner.py:1023` | `obabel ... -opdbqt ... --partialcharge gasteiger -xr` for small molecules | Open Babel's `r` option writes a rigid molecule: no `BRANCH`, no `TORSDOF` **[ran]** (see section 4.7) |

Defaults that are in force in Meeko 0.8.0 when nothing is passed: `flexible_amides=False`, `rigid_macrocycles=False`,
`min_ring_size=7`, `max_ring_size=33`, `merge_these_atom_types=("H",)`, `hydrate=False`, empty rigidify lists,
`charge_model="gasteiger"`. **[src, ran]**

---

## 3. How Meeko 0.8 decides which bonds rotate

### 3.1 The pipeline (in `preparation.py` `prepare()` and `calc_flex()`)

1. Build the setup from an RDKit molecule that must have explicit hydrogens (implicit Hs raise `ValueError`).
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
     nor breakable and end up rigid;
   - the cut bond becomes `CG0`-`CG0` plus two `G0` pseudo-atoms that AutoDock-GPU uses to keep the ring closed (verified
     closed in real runs: CG-CG 1.50-1.57 A, G to partner 0.00-0.04 A, 3 runs each for muscone and erythromycin **[ran]**);
   - `get_flexibility_model` builds the rigid-body tree; groups of **one atom** attached by a rotatable bond are merged into
     their parent (`merge_terminal_atoms`), so a bond that rotates nothing (CH3 with merged H, a terminal =O, N-H, O-) is
     no longer a torsion;
   - the writer emits one `BRANCH` per tree edge, then `TORSDOF`.
7. `TORSDOF` is `len(rigid_body_graph) - 1`, **except for opened macrocycles where it is `torsions_org`, the count of
   rotatable bonds that are not ring bonds** (`writer.py:626-635`). So `TORSDOF` excludes the ring torsions that are
   physically present as `BRANCH` lines. The PDBQT also carries `REMARK Flexibility Score` only in that case.

### 3.2 Meeko options and what they do (`MoleculePreparation(...)` and `mk_prepare_ligand.py`)

| Option (CLI flag) | Effect on flexibility | Checked here | Should the UI expose it? |
|---|---|---|---|
| `flexible_amides` (`-a`) | amide bonds become torsions; benznidazole 5 -> 6, 9-mer 39 -> 47, cyclo(GAGAGA) 11 -> 17. No warning from the API (CLI help says "which is bad") | [ran] | Yes, per ligand, labelled "non-planar amides are chemically wrong; use to explore lactam or rotamer questions only" |
| `rigid_macrocycles` (`--rigid_macrocycles`) | every ring bond frozen: muscone 14 -> 0, erythromycin 25 -> 12 | [ran] | Yes (default off) |
| `rigidify_bonds_smarts` + `rigidify_bonds_indices` (`-r`, `-b`) | freezes bonds matched by SMARTS; `[*]~[*]` with `[0,1]` freezes everything; a SMARTS that matches nothing is **accepted silently**; an index outside the match raises `IndexError: tuple index out of range` | [ran] | Yes, as the mechanism for rigid mode, polar-H, symmetric tops, esters and "freeze rule" |
| `min_ring_size` (`--min_ring_size`) | lowering it opens ordinary rings with pseudo-atoms: methylcyclohexane at 6 -> 5 torsions (+2 G atoms), estradiol at 5 -> 13 torsions (+6 G atoms). Physical validity not assessed | [ran] | Only as a clearly marked expert, AutoDock-GPU-only option |
| `max_ring_size` (not in CLI help) | 33 default; raising it to 50 opens a 40-membered ring (0 -> 39 torsions) | [ran] | Expert only; shown as the reason when a ring > 33 is rigid |
| `macrocycle_allow_A` (`--macrocycle_allow_A`) | lets aromatic-typed atoms be cut: the 16-ring tetrasalicylide goes 0 -> 11 torsions | [ran] | Yes, as the remedy offered when the audit says "macrocycle kept rigid" |
| `untyped_macrocycles` (not in CLI help) | any rotatable bond may be cut and **no closure pseudo-atoms are written** (tetrasalicylide: 11 torsions, 0 G atoms). The ring is then not held closed in docking | [ran] | **No.** Do not expose |
| `double_bond_penalty` (`--double_bond_penalty`) | **no effect in 0.8.0**: stored, never read (`macrocycle.py` `_score_bond` returns 100 for any eligible bond). muscone gives 14 torsions at 0, 50 and 500 | [ran, src] | No |
| `keep_chorded_rings`, `keep_equivalent_rings` | ring perception only | [src] | No |
| `merge_these_atom_types` (`--merge_these_atom_types`) | `("H",)` default folds non-polar H. Adding `HD` would also fold polar H (removing OH/NH rotors) but also the donor atoms the scoring needs | [src] | No: use the polar-H freeze rule instead |
| `hydrate` (`-w`) | adds explicit waters as extra rotor groups | [src] | Out of scope |
| `reactive_smarts`, covalent/tether options | reactive and covalent docking | [src] | Out of scope |
| `charge_model` and atom typing options | scoring, not flexibility | [src] | Out of scope here |
| `max_breaks` | fixed 4 in `FlexMacrocycle`; not reachable from `MoleculePreparation` | [src] | No |

### 3.3 What no engine samples (must be stated, not hidden)

- **Ring conformations** (chair/boat, sugar and proline puckers, steroid rings) are frozen at the input conformer in every
  AutoDock-family and GNINA run. Verified: all 12 ring bonds of adamantane, the 14 ring bonds of estradiol and the 6 ring
  bonds each of N-methylpiperazine and methylcyclohexane are reported as `ring bond`. **[ran]**
- **Amide and ester geometry** (cis/trans) is whatever ETKDG produced, except X-Pro-like tertiary amides, which rotate.
- **Double-bond geometry (E/Z), stereocentres, tautomers and protonation** are fixed by the input SMILES ("protonation is
  taken as written", `meeko_worker.py` docstring).
- **The receptor** is rigid in AutoDock-GPU, Vina-GPU and GNINA unless flexible residues are set up (`flexres`,
  `flexdist*`); flexible residues add `BRANCH` lines to the same 57-torsion budget in AutoDock-GPU
  (`processligand.cpp:1259-1261` "Ligand and flexible residue(s) include too many rotatable bonds"). DynamicBind has a
  `rigid_protein` option; Boltz-2 co-folds. **[src]**

---

## 4. Measurements

### 4.1 Table A: the four required cases plus controls (Meeko 0.8.0, defaults)

RDKit counts are `CalcNumRotatableBonds` on the heavy-atom molecule (`Strict`, `NonStrict`). "Written" is the number of
`BRANCH` lines in the PDBQT. The next four columns split the written torsions: those that are RDKit-strict skeleton
rotors, polar-hydrogen rotors (O-H, N-H2, ... on a terminal heavy atom), other extras, and macrocycle ring torsions.
"Strict not written" is how many RDKit-strict rotors Meeko did not write (0 everywhere here). **[ran]**

| ligand | heavy | max ring | RDKit strict | RDKit non-strict | Meeko TORSDOF | **written (BRANCH)** | = strict skeleton | + polar-H rotors | + other extras | + macrocycle ring torsions | strict not written | PDBQT atoms (of which G) | `flexible_amides` written | `rigid_macrocycles` written |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **benznidazole** | 19 | 6 | 5 | 6 | 5 | **5** | 5 | 0 | 0 | 0 | 0 | 20 (0) | 6 | 5 |
| **muscone** (15-ring carbocycle) | 17 | 15 | 0 | 0 | **0** | **14** | 0 | 0 | 0 | 14 | 0 | 19 (2) | 14 | 0 |
| 18-crown-6 | 18 | 18 | 0 | 0 | **0** | **17** | 0 | 0 | 0 | 17 | 0 | 20 (2) | 17 | 0 |
| cyclo(GAGAGA) | 27 | 18 | 0 | 0 | **0** | **11** | 0 | 0 | 0 | 11 | 0 | 35 (2) | 17 | 0 |
| **erythromycin A** (14-ring macrolide) | 51 | 14 | 7 | 7 | **12** | **25** | 7 | 5 | 0 | 13 | 0 | 58 (2) | 25 | 12 |
| **9-mer KLVFFAEDV** (MolFromSequence) | 76 | 6 | 34 | 42 | 39 | **39** | 34 | 5 | 0 | 0 | 0 | 91 (0) | 47 | 39 |
| 9-mer GGGGGGGGG | 37 | - | 17 | 25 | 19 | **19** | 17 | 2 | 0 | 0 | 0 | 48 (0) | 27 | 19 |
| 9-mer RGDSPASSK | 63 | 5 | 29 | 38 | 37 | **37** | 29 | 7 | 1 (Ser-Pro bond) | 0 | 0 | 83 (0) | 46 | 37 |
| **estradiol** (steroid core) | 20 | 6 | 0 | 0 | 2 | **2** | 0 | 2 | 0 | 0 | 0 | 22 (0) | 2 | 2 |
| **adamantane** (rigid cage) | 10 | 6 | 0 | 0 | 0 | **0** | 0 | 0 | 0 | 0 | 0 | 10 (0) | 0 | 0 |
| **coronene** (rigid fused aromatic) | 24 | 6 | 0 | 0 | 0 | **0** | 0 | 0 | 0 | 0 | 0 | 24 (0) | 0 | 0 |
| naphthalene | 10 | 6 | 0 | 0 | 0 | **0** | 0 | 0 | 0 | 0 | 0 | 10 (0) | 0 | 0 |

Same `BRANCH` count for all three 9-mer seeds tried (1, 42, 7: 39 each): the torsion tree does not depend on the embedding
seed. **[ran]**

### 4.2 What Table A shows

- **TORSDOF is not the torsion count.** For the three pure macrocycles it is 0 while 11-17 torsions are written; for
  erythromycin it is 12 against 25 written. AutoDock-GPU ignores the `TORSDOF` line and uses the `BRANCH` count for its
  limit, its torsional free-energy term and the DLG header (`processresult.cpp:623, 696`; no parser of `TORSDOF` exists
  outside the DPF reader) **[src]**, confirmed by docking (4.8).
- **RDKit strict is a lower bound for non-ring rotors, and a useless baseline for rings.** Every RDKit-strict rotor was
  written in all twelve molecules. RDKit never counts ring bonds, so macrocycles show 0 against 11-17 real torsions.
- **Meeko adds polar-H rotors** (the 9-mer has 5: N-terminal NH2, Lys NZ, Asp OH, Glu OH, C-terminal OH). They move no
  heavy atom but are real degrees of freedom for the donor hydrogens, and each costs a search dimension and 0.2983
  kcal/mol of penalty in AutoDock scoring.
- **Meeko keeps symmetric tops and esters rotatable** that RDKit strict excludes: benzotrifluoride (CF3) and
  tert-butylbenzene each get 1 torsion (RDKit 0), ethyl benzoate 3 against 2 (the ester O-C(=O) bond rotates).
- **RDKit with explicit hydrogens is a different, larger number** (erythromycin 12, 9-mer 36, estradiol 2 against strict
  7, 34, 0 on the heavy-atom graph), presumably because the strict pattern's "degree 1" test then sees the hydrogens
  **[inf]**. The audit must always use the heavy-atom graph for the RDKit baseline and say so.
- **The tertiary-amide release shows up as an "extra":** Ser-Pro in RGDSPASSK is written as a torsion and is not in the
  RDKit strict set. A designer should label it "X-Pro peptide bond (cis/trans allowed)".
- **Rings are always fixed:** estradiol has 14 frozen ring bonds and 6 aromatic ones; its only torsions are its two OH
  rotors. Adamantane, coronene and naphthalene have 0 torsions by chemistry, not by any flaw: a rigid ring system is
  rigid, and the audit must say "rigid because it has no rotatable bond", not "rigid body" as a warning.

### 4.3 What froze each bond (reasons, per ligand, default options)

Counts of ledger bonds (every bond between kept atoms; bonds to merged non-polar H are excluded, they are not degrees of
freedom). **[ran]**

| ligand | torsion | cut (closure) | frozen: double/aromatic bond order | frozen: amide | frozen: ring | frozen: macrocycle kept rigid | frozen: terminal (rotates nothing) |
|---|---|---|---|---|---|---|---|
| benznidazole | 5 | 0 | 13 (11 aromatic, 2 double) | 1 | 0 | 0 | 2 (amide N-H, nitro O-) |
| muscone | 14 | 1 | 1 (C=O) | 0 | 0 | 0 | 1 (methyl) |
| 18-crown-6 | 17 | 1 | 0 | 0 | 0 | 0 | 0 |
| cyclo(GAGAGA) | 11 | 1 | 6 | 6 | 0 | 0 | 9 (3 methyl, 6 amide N-H) |
| erythromycin A | 25 | 1 | 2 | 0 | 12 (6-rings of the sugars) | 0 | 18 |
| 9-mer KLVFFAEDV | 39 | 0 | 23 (11 double, 12 aromatic) | 8 | 0 | 0 | 22 |
| estradiol | 2 | 0 | 6 aromatic | 0 | 14 (9 six-ring, 5 five-ring) | 0 | 3 |
| adamantane | 0 | 0 | 0 | 0 | 12 | 0 | 0 |
| coronene / naphthalene | 0 | 0 | 30 / 11 aromatic | 0 | 0 | 0 | 0 |

Sample audit ledger, benznidazole (all 21 bonds between kept atoms; 20 heavy-atom bonds plus the polar N11-H23 bond;
11 further bonds to merged non-polar H are folded away; 32 bonds in the RDKit molecule). **[ran]**

```
O0-N1    frozen  rotation moves no atom (terminal O-)        N11-C12  TORSION  (CH2-NH)
N1-O2    frozen  bond order double                            C12-C13  TORSION  (CH2-Ph)
N1-C3    TORSION (nitro-imidazole)                            C13..C18 frozen   aromatic (6 bonds)
C3-N4, N4-C5, C5-C6, C6-N7, C3-N7   frozen  aromatic           N11-H23  frozen   rotation moves no atom (polar H)
N7-C8    TORSION (imidazole N-CH2)
C8-C9    TORSION (CH2-C=O)
C9-O10   frozen  bond order double
C9-N11   frozen  AMIDE (planar partial double bond)           -> 5 torsions = RDKit strict 5
```

### 4.4 Probe molecules: which chemical groups freeze or rotate

RDKit strict, Meeko written torsions, and the torsion bonds (atom symbol + index). **[ran]**

| molecule | strict | written | with `flexible_amides` | note |
|---|---|---|---|---|
| N-ethyl-N-methylacetamide | 1 | 2 | 2 | tertiary amide with non-identical substituents is released |
| N,N-dimethylacetamide | 0 | 0 | 1 | symmetric tertiary amide frozen |
| acetanilide | 1 | 1 | 2 | secondary amide frozen |
| ethyl benzoate | 2 | 3 | 3 | ester bond rotates in Meeko, not in RDKit strict; freeze rule `[OX2]-[CX3]=O` gives 2 |
| benzotrifluoride | 0 | 1 | 1 | CF3 top rotates (spurious); rule below gives 0 |
| tert-butylbenzene | 0 | 1 | 1 | same |
| phenol | 0 | 1 | 1 | O-H rotor (polar H) |
| benzonitrile | 0 | 0 | 0 | single bond to nitrile frozen |
| diphenylacetylene | 0 | 1 | 1 | triple bond is the torsion; both single bonds frozen |
| biphenyl | 1 | 1 | 1 | |
| (E)-stilbene | 2 | 2 | 2 | the two aryl-vinyl single bonds; C=C frozen |
| benzoic acid / benzoate | 1 / 1 | 2 / 1 | 2 / 1 | acid O-H rotor; anion has none |
| N-phenylmethanesulfonamide | 2 | 2 | 2 | S-N rotates (not an amide) |
| propylguanidinium | 2 | 2 | 4 | guanidinium C-N bonds frozen (matched as amidine) |
| propylammonium | 1 | 2 | 2 | C-NH3+ rotor counts |
| 1,3-dimethylurea | 0 | 0 | 2 | both N-C(=O) frozen |
| N-methylthioacetamide | 0 | 0 | 1 | thioamide frozen |
| N-methylpiperazine, methylcyclohexane | 0 | 0 | 0 | ring flips never sampled |
| nitrobenzene | 1 | 1 | 1 | |
| hexane | 3 | 3 | 3 | |
| N-acetylproline N-methylamide | 1 | 2 | 3 | X-Pro bond rotates; ring frozen |
| tetrasalicylide (16-ring, aryl-ester linkages) | 0 | **0** | 0 | **macrocycle kept rigid silently**: 12 ring bonds report "kept rigid"; no C-C single bond to cut |
| cyclotetracontane (40-ring) | 0 | **0** | 0 | **40-ring kept rigid silently** (> `max_ring_size` 33) |
| cyclotriacontane (30-ring) | 0 | 29 | 29 | opens |

### 4.5 Length scan: where limits are crossed (peptides from sequence, repeating `KLVFFAEDVRGSPWYQNHIMTC`)

Embedding cost is real: ETKDG + MMFF of the 25-mer took 56 s and the 30-mer 130 s (one core, one ligand). **[ran]**

| residues | sequence tail | heavy atoms | RDKit strict | written torsions | PDBQT atoms | embed time (s) | vs AutoDock-GPU v1.6 limits (57 torsions, 256 atoms) |
|---|---|---|---|---|---|---|---|
| 3 | KLV | 25 | 12 | 15 | 32 | 0.2 | ok |
| 5 | KLVFF | 47 | 20 | 23 | 56 | 0.6 | ok |
| 7 | KLVFFAE | 61 | 27 | 31 | 73 | 1.1 | ok (below the brief's 32) |
| 9 | ...EDV | 76 | 34 | 39 | 91 | 1.3 | ok; above 32 |
| 10 | ...DVR | 87 | 40 | 45 | 107 | 2.8 | ok |
| 11 | ...VRG | 91 | 42 | 47 | 112 | 3.0 | ok |
| 12 | ...RGS | 97 | 45 | 51 | 120 | 2.4 | ok |
| 13 | ...GSP | 104 | 46 | 53 | 127 | 3.2 | ok |
| 14 | ...SPW | 118 | 50 | 57 | 143 | 5.0 | at the limit (57 accepted) |
| 15 | ...PWY | 130 | 54 | 62 | 157 | 7.0 | **over (62 > 57)** |
| 16 | ...WYQ | 139 | 59 | 67 | 169 | 13.1 | over |
| 18 | ...QNH | 157 | 67 | 75 | 192 | 16.8 | over |
| 20 | ...IM | 173 | 76 | 84 | 210 | 18.5 | over |
| 22 | ...TC | 186 | 82 | 92 | 227 | 46.8 | over |
| 25 | ...KLV | 210 | 95 | 106 | 256 | 56.0 | torsions over; atoms exactly at 256 |
| 30 | ...AED | 254 | 114 | 127 | 307 | 129.9 | torsions and atoms over (307 > 256) |

Meeko wrote a valid PDBQT with `ok=True`, no warning, for every row including 307 atoms and 127 torsions: **Meeko does
not know any engine's limits.** Torsion count depends on composition, not just length (3 residues gave 15; the
sibling note's 6-mer KKFWKK gave 37 torsions). The 14-mer lands on 57 by coincidence of this sequence.

AutoDock-GPU's own README advises raising `--heurmax` "for molecules with many rotatable bonds (e.g. about 15 or more)"
[src], and a 14-torsion control moves about 1 kcal/mol between seeds at 20 runs (owner's measurement). So "within the hard
limit" is not "reliable": the interface should say both.

### 4.6 Torsion budget of the 9-mer, by class (input to the "freeze to fit" helper)

39 written torsions: **5 polar-H rotors**, 34 heavy-atom torsions (of which **18 backbone phi/psi** and 16 side-chain).
Heavy-atom torsions grouped by how many heavy atoms sit on the smaller side of the bond (a measure of how much of the
molecule the rotation moves): 2 atoms: 1; 3: 7; 4: 4; 5: 2; 6: 2; 7: 4; 10: 2; 15: 2; 18: 2; 22: 1; 24: 1; 25: 1; 27: 1;
29: 1; 32: 1; 33: 1; 36: 1. **[ran]**

Validated freeze rules (Meeko `rigidify_bonds_smarts`, atom indices `[0, 1]`, evaluated on the explicit-hydrogen graph that
Meeko uses): **[ran]**

| rule | SMARTS | effect measured |
|---|---|---|
| polar-H rotors | `[!#1]-!@[#7,#8,#16;!H0;!$(*(-[!#1])~[!#1])]` | 9-mer 39 -> 34, RGDSPASSK 37 -> 30, erythromycin 25 -> 20, estradiol 2 -> 0, phenol 1 -> 0, benzoic acid 2 -> 1 |
| symmetric tops (CF3, CCl3, CBr3, tBu) | `[C;$(C(F)(F)F),$(C(Cl)(Cl)Cl),$(C(Br)(Br)Br),$(C([CH3])([CH3])[CH3])]-!@[!#1]` | benzotrifluoride 1 -> 0, tert-butylbenzene 1 -> 0, trichlorotoluene 1 -> 0, ethylbenzene control stays 1 |
| esters | `[OX2]-[CX3]=O` | ethyl benzoate 3 -> 2 |
| everything | `[*]~[*]` | 0 for all molecules tried |

### 4.7 Rigid mode, user-chosen frozen bonds, and the VS_UI route

- **Explicit rigid** (`[*]~[*]`): benznidazole 5 -> 0, 9-mer 39 -> 0, muscone 14 -> 0, erythromycin 25 -> 0, estradiol 2 -> 0;
  valid PDBQT, `ROOT ... ENDROOT TORSDOF 0`, no G atoms. `rigid_macrocycles` alone only freezes ring bonds. **[ran]**
- **User-chosen freeze by atom pair** (benznidazole CH2-NH, atoms 12-11): 5 -> 4; the audit ledger shows that bond as
  `frozen / user-frozen bond`. By SMARTS `[CH2;R0]-[NH]`: same 4. Note that a SMARTS freezes **every** match, so a
  single-bond request needs the atom-pair route (a hook on Meeko's bond typer, see 7.2). **[ran]**
- **A freeze request that matches nothing is silent** (`[Cl]-[Cl]` on benznidazole: still 5, no warning). The audit must
  compare "requested" with "applied". **[ran]**
- **Open Babel**: for the same five molecules the default `obabel -opdbqt` writes 4 (benznidazole; Meeko 5), 39 (9-mer,
  same), 0 (muscone: Open Babel never opens macrocycles), 12 (erythromycin = Meeko's TORSDOF) and 2 (estradiol, same);
  `-xr` writes 0 `BRANCH` lines and no `TORSDOF` line for all of them. For benznidazole the one bond Open Babel freezes
  and Meeko rotates is the nitro-imidazole C-N bond (its amide sits in the ROOT, frozen, as in Meeko). GNINA's own
  perception on the same molecule moves that nitro bond (169 deg spread in the stored fixture, 4.9), so Open Babel's CLI
  conversion is **not** a faithful stand-in for what GNINA does internally. **[ran]**

### 4.8 AutoDock-GPU v1.6, real runs

Source limits (`common/defines.h`): `MAX_NUM_OF_ATOMS 256`, `MAX_NUM_OF_ATYPES 32`, `MAX_NUM_OF_ROTBONDS 57` (the comment
reads "57+6 (+1 for eventual angle) = 63 or 64"). Ligand and flexible-residue branches are counted together. **[src]**

Probes (3-ligand batches: a benznidazole, the probe, an estradiol; `--nrun 2 --nev 20000 --heuristics 0 --autostop 0`):
**[ran]**

| probe | atoms | `BRANCH` | outcome |
|---|---|---|---|
| 60-carbon chain | 60 | 57 | docked; DLG "Number of rotatable bonds: 57" |
| 61-carbon chain | 61 | 58 | `Error: Ligand includes too many rotatable bonds (more than 57).` `Error in parse_liganddata, stopped job.` No DLG for that ligand; the other two ran; final line `Warning: The following jobs were not successful: Job 1: ligands/alk58.pdbqt`; **exit code 0** |
| 256 rigid atoms | 256 | 0 | docked |
| 257 rigid atoms | 257 | 0 | `Error: System consists of too many atoms. Maximum number of atoms is 256.` same batch behaviour, exit 0 |

The limit is therefore a property of the build. The brief's 32 matches older AutoDock-GPU constants as far as I recall
**[inf]**; v1.6 in this prefix does not have it. The sibling note saw 37 torsions accepted and 67 rejected with the same
message. Probing takes about 0.5 s per batch, so the limit can be discovered at install time (7.4).

Torsional term and DLG header on real runs (`--nrun 3 --nev 50000`; the plain benznidazole row comes from the 2-run
probe batch above): **[ran]**

| ligand | Meeko `TORSDOF` | written (`BRANCH`) | DLG "Number of rotatable bonds" | DLG "Torsional Free Energy" (kcal/mol) |
|---|---|---|---|---|
| benznidazole | 5 | 5 | 5 | +1.49 |
| benznidazole, `flexible_amides` | 6 | 6 | 6 | +1.79 |
| benznidazole, rigid | 0 | 0 | 0 | +0.00 |
| muscone, default | **0** | 14 | 14 | **+4.18** |
| muscone, `rigid_macrocycles` | 0 | 0 | 0 | +0.00 |
| erythromycin, default | **12** | 25 | 25 | **+7.46** |
| erythromycin, `rigid_macrocycles` | 12 | 12 | 12 | +3.58 |
| 9-mer KLVFFAEDV | 39 | 39 | 39 | **+11.63** |
| 9-mer, rigid | 0 | 0 | 0 | +0.00 |

The coefficient is 0.2983 per `BRANCH` (11.63/39, 4.18/14, 7.46/25, 3.58/12). So:

- The header line equals the `BRANCH` count in every case: it is a reliable post-run check of what was docked.
- A macrocycle opened by Meeko is penalised as if it had its ring torsions, although Meeko's own `TORSDOF` says 0.
- Rigid and flexible ΔG values are not comparable without showing this term (the thesis-era peptide DLGs reported 0
  rotatable bonds and +0.00 while the control had 14 and +4.18: `vsui-audit.md` F-FLX-3).

With flexible residues present the DLG prints three lines: "Number of ligand rotatable bonds", "Number of flexres rotatable
bonds" and the total "Number of rotatable bonds" (`processresult.cpp:176-181`). `dlg.py` reads only the total. **[src]**

### 4.9 GNINA v1.3.3, real runs (10-residue test receptor fragment, 20 A box, `--cnn_scoring none`, seed 11)

"Internal RMSD" is the heavy-atom RMSD between each docked pose and the input conformer after optimal alignment (0.00 means
the ligand did not change shape). **[ran]**

| input | result |
|---|---|
| benznidazole SDF (RDKit) | flexible: internal RMSD 0.93-1.79 A over 9 poses |
| benznidazole Meeko PDBQT (5 torsions) | flexible: 1.19-1.98 A |
| benznidazole Meeko PDBQT, rigid-all | **0.00 A in all 9 poses**; the intramolecular energy column is 0.00 |
| benznidazole PDBQT with one user-frozen bond (CH2-NH) | that bond's dihedral spread **0.1 deg**, the amide **0.0 deg**, the four other rotors **114-178 deg** |
| benznidazole, real GNINA output stored in `tests/data/gnina_benznidazole_out.sdf.gz` (9 poses) | amide dihedral spread 0.0 deg; the other five single bonds vary 122-169 deg: GNINA treats the SDF as 5 torsions with a rigid amide |
| muscone SDF | **0.00 A in all poses**: the macrocycle is rigid, GNINA prints nothing about it |
| muscone Meeko PDBQT (opened macrocycle) | **fails**: `Parse error ... "CG0" is not a valid AutoDock type`, exit 1 |
| erythromycin SDF | flexible side groups (whole-molecule RMSD 1.45-2.48 A) but the **14-ring atoms stay at 0.000 A** in all 9 poses |
| erythromycin Meeko PDBQT, rigid-all | 0.00 A |

Two consequences. First, GNINA honours the torsion tree of a PDBQT it is given (rigid and frozen-bond requests both work),
which is the only way to make "what the audit says" and "what GNINA moves" the same thing; when it is given an SDF it does
its own torsion perception and Ligandry has no record of it. Second, for scoring the file format does not matter: for four
benznidazole poses, scoring the same coordinates as SDF and as a Meeko PDBQT with `--score_only --cnn_scoring rescore` gave
Vina affinity within 0.0003 kcal/mol, CNNscore within 0.0002 and CNNaffinity within 0.0007. The effect of the PDBQT
input on **docking search quality** and on larger molecules was not measured. **[ran]**

### 4.10 What was not measured

Vina-GPU (not installed), Boltz-2 and DynamicBind (not installed; SMILES only), GNINA torsion or atom ceilings (none was
reached; none is documented in its output), `flexres` with flexible residues (read only), docking-quality degradation as
a function of torsion count (only the engine README's statement and the sibling note's observation exist), any scoring or
ranking validation, and the physical validity of ring opening with `min_ring_size` < 7.

---

## 5. Engine facts (what each engine does with ligand flexibility)

| | AutoDock-GPU v1.6 | GNINA v1.3.3 | Vina-GPU 2.1 | Boltz-2 | DynamicBind |
|---|---|---|---|---|---|
| ligand input | PDBQT with torsion tree | SDF/MOL2/PDB (own perception) or PDBQT (tree honoured) | PDBQT [src: adapter] | SMILES | SMILES |
| torsions moved | `BRANCH` tree; honoured exactly (DLG header = `BRANCH`) | SDF: own rule (amide rigid, nitro and CH2 rotors move, macrocycles and rings rigid); PDBQT: the tree | PDBQT tree [inf] | generative, not torsion-based [inf] | generative; torsion-style sampling [inf] |
| max torsions | **57** (probed) | not reached | unknown on this host | n/a | n/a |
| max atoms | **256** (probed) | not reached | unknown | 128 for the affinity head (sibling note `api-map.md`, not re-checked) | n/a |
| rigid ligand possible | yes (0 `BRANCH`; run) | yes via PDBQT (run) | yes via PDBQT [inf] | no | no |
| user-frozen bonds | yes (run) | yes via PDBQT (run) | yes via PDBQT [inf] | no | no |
| opened macrocycle | yes (CG/G0 pseudo-atoms; ring closure held; run) | **no**: PDBQT rejected, SDF rigid (run) | unknown [inf: likely not] | internal | internal |
| failure signalling | exit 0, message in log, job skipped | exit 1 with parse message | unknown | - | - |
| torsional penalty in score | 0.2983 x `BRANCH`, included in ΔG (run) | Vina-type score; torsion dependence not measured | [inf] | none | none |
| receptor flexibility | `flexres` (adds to torsion budget) | `flexdist`/`flexdist_ligand` | none | co-folded | flexible by default, `rigid_protein` option |

---

## 6. The flexibility model (specification)

### 6.1 Principles

- **P1. Flexible by default; rigid only by explicit act.** No code path may lower the number of torsions without a recorded
  cause, including error fallbacks.
- **P2. Every bond has a visible status and a reason.** Torsion, frozen (with reason), cut (macrocycle closure) or merged
  hydrogen. The sum covers every bond of the molecule.
- **P3. Say what the engine will actually do, not what the preparation hoped.** The count used everywhere is the `BRANCH`
  count; `TORSDOF` is shown only as a secondary fact.
- **P4. Limits and capabilities are checked before the run and again on the engine's own output,** because engines do not fail
  loudly.
- **P5. The user decides, the tool proposes.** Suggestions (which bonds to freeze to fit a limit, which engine can take a
  macrocycle) are never applied automatically.
- **P6. Flexibility is part of the result's identity.** It travels with every score, export and comparison.

### 6.2 Vocabulary

- **Torsion**: a bond written as a `BRANCH` in the prepared file; a degree of freedom for the engine.
- **Frozen bond**: a bond that is not a torsion although it could rotate in principle (every single bond, ring bonds of
  macrocycles included, and polar-H bonds). It has a reason code.
- **Candidate bond**: any single bond whose two ends are kept atoms, plus polar-H bonds. The audit universe.
- **Cut bond**: the bond Meeko removes to open a macrocycle; replaced by the CG/G0 closure.
- **Written / audited / engine-confirmed torsions**: the three counts that must agree (invariant I2).
- **Rigid body**: a ligand with 0 torsions although at least one candidate bond exists and the user did not choose rigid.
  A ligand with no candidate bond (adamantane) is **rigid by chemistry**, a different, harmless state.

### 6.3 Modes and options

One object per run (defaults for all ligands) with optional overrides by ligand and by bond. All values shown with
their Meeko mapping so the implementation is mechanical.

| setting | values (default first) | meaning | Meeko mapping | engines that can honour it |
|---|---|---|---|---|
| `mode` | `flexible`, `rigid`, `custom` | `flexible`: every bond rotates except those chemistry freezes. `rigid`: nothing rotates (requires explicit acknowledgement, 6.4). `custom`: flexible plus listed changes (the UI shows "Flexible, 3 frozen by you") | `rigid`: `rigidify_bonds_smarts=["[*]~[*]"], indices=[[0,1]]` | AutoDock-GPU, GNINA (via PDBQT), Vina-GPU [inf]; not Boltz-2/DynamicBind |
| `amides` | `frozen`, `flexible` | planar partial double bond kept or released | `flexible_amides` | PDBQT engines |
| `macrocycles` | `open`, `rigid` | `open` cuts one bond per eligible ring and keeps closure | `rigid_macrocycles` | `open` only in AutoDock-GPU; others get `rigid` and the UI says so |
| `macrocycle_allow_aromatic_cut` | `false`, `true` | remedy when the audit says "kept rigid: no eligible C-C bond" | `macrocycle_allow_A` | AutoDock-GPU |
| `polar_h_rotors` | `flexible`, `frozen` | O-H, N-H, S-H rotors | rule `[!#1]-!@[#7,#8,#16;!H0;!$(*(-[!#1])~[!#1])]` | PDBQT engines |
| `symmetric_tops` | `flexible`, `frozen` | CF3, CCl3, CBr3, t-Bu rotors | rule in 4.6 | PDBQT engines |
| `esters` | `flexible`, `frozen` | ester O-C(=O) bond | rule `[OX2]-[CX3]=O` | PDBQT engines |
| `freeze` | list | extra bonds frozen by the user: atom-index pairs (per ligand) or SMARTS (rule for a library; shows how many bonds it matched in total) | hook on the bond typer / `rigidify_bonds_smarts` | PDBQT engines |
| `ring_opening` | off, `{min_ring_size: 6 or 5}` | expert: open ordinary rings; physical validity not assessed | `min_ring_size` | AutoDock-GPU only |
| `over_limit` | `block`, `skip_visibly`, `assist` | what happens to ligands exceeding an engine limit (6.6) | n/a | all |

Never exposed: `untyped_macrocycles` (no closure, broken rings), `double_bond_penalty` (no effect), `max_breaks`,
`merge_these_atom_types`.

### 6.4 Scope, precedence and acknowledgement

Precedence, lowest to highest: **run default < library rule < ligand override < bond override.** The effective setting of
each ligand is stored in its audit (6.7), so the UI never recomputes it.

- `rigid` cannot be the run default silently. Choosing it opens a short confirmation that states the consequences in one
  paragraph ("each ligand is docked in one fixed conformer; scores are not comparable with flexible runs; the AutoDock
  torsional term is zero") and records `{ack: user, at: time, ligands: n}` in the run config. A per-ligand rigid override
  needs the same acknowledgement once per run.
- A mode that an engine cannot honour is never adapted silently. For each (ligand, engine) the planner returns one of
  `honoured`, `honoured with change` (for example "macrocycle will be rigid in GNINA") or `not applicable` (Boltz-2 and
  DynamicBind decide flexibility internally). The user chooses: run the engine with the stated change, or exclude it for
  that ligand. The chosen outcome is stored per (ligand, engine).
- GNINA should receive the **prepared PDBQT** whenever the effective settings differ from plain defaults (rigid, frozen
  bonds, released amides), because that is the only way its torsions equal the audited ones (4.9). For plain defaults the
  same rule would make the audit exact too; the 4-pose scoring comparison suggests CNN scores do not depend on the file
  format, but search quality was not compared, so making PDBQT the unconditional GNINA default needs that check first (8.3).

### 6.5 Starting conformer is part of the model

Frozen rings, amides, double bonds and cis/trans arrangements are whatever the one starting conformer holds. The UI must
state its provenance per ligand: "your 3D file, used as is" or "ETKDGv3 seed 42, MMFF94-minimised", and for a frozen
ring or an X-Pro bond that the pucker or isomer is fixed. Multi-conformer or ring-pucker enumeration is not built; an
honest "not sampled" statement is the minimum.

### 6.6 Limits and what happens above them

**Where limits come from.** Each engine adapter exposes `limits() -> {max_torsions, max_atoms, max_atom_types, source,
checked_at}`. Sources, in order of trust: (1) a probe run at install or on demand (a PDBQT with N and N+1 torsions, or
N and N+1 atoms, run for about 0.5 s; this is how 57/58 and 256/257 were found); (2) the engine's headers, if the source
tree is present (`common/defines.h`); (3) a table keyed by engine version, marked "unverified". Never a constant in the UI
copy.

**What is checked.** For each ligand and engine: written torsions (+ flexible-residue torsions) against `max_torsions`,
PDBQT atoms (including G pseudo-atoms, 2 per cut bond) against `max_atoms`, distinct atom types against
`max_atom_types`, and the SMILES-only engines' own constraints. The check happens in the planner (pre-run), in
`_run_engine` (the same place the existing "needs a SMILES / needs a structure" per-ligand filter lives), and on the
engine's output (the log lines "too many rotatable bonds" and "too many atoms" and the missing output).

**Policies for a ligand above a limit** (a per-run choice, defaulting to `block`; the decision is stored per ligand):

1. **block / fail visibly (default).** The run cannot start until each over-limit ligand has a decision. The panel
   lists them with torsions against the limit and the options below. If the user starts anyway ("Start and fail these 3
   ligands for AutoDock-GPU"), they get result rows with status `failed`, reason "62 torsions > 57 (AutoDock-GPU v1.6,
   probed)", never "no DLG produced".
2. **skip visibly.** Same, with status `skipped (by your choice)`; counts in the run header ("1,204 docked, 3 skipped");
   skipped ligands still appear in result tables and exports.
3. **assist: freeze bonds to fit.** The user picks bonds (click on the 2D depiction, or a rule: SMARTS, or one of the named
   rules in 4.6). A counter shows "62 -> 55 / 57" live. The assistant may *propose* a set, ordered by least impact:
   (a) polar-H rotors, (b) symmetric tops, (c) esters, (d) torsions that move at most 3 heavy atoms, (e) side-chain
   torsions by increasing moved-atom count; **never backbone**; every proposal is shown as a diff and needs one click to
   accept. Applied bonds become `user-frozen` in the audit. Measured: the 15-mer KLVFFAEDVRGSPWY (62 torsions) drops to
   55 with the polar-H rule alone and fits 57; the 16-mer (67) drops to 60 and is still 3 over, so the helper must say
   "polar-H rotors are not enough, 3 more needed" and offer the next class, not stop or reach further on its own.
4. **reroute.** Run this ligand only on engines that can take it (GNINA, Boltz-2, DynamicBind) and mark it not docked by
   AutoDock-GPU.

Forbidden: any automatic choice among these, including "if too many torsions, make it rigid".

### 6.7 The audit

**Definition.** For each ligand the prep worker produces, from the *same* `MoleculeSetup` object that writes the PDBQT, a
record that classifies every bond of the RDKit molecule, compares Meeko's result with the RDKit strict baseline, and is
then re-checked against the text of the written file.

**Algorithm (reference implementation, validated on the 12 + 26 molecules above):**

1. Prepare with the effective options; capture `typed[bond]` right after `BondTyperLegacy` and `final[bond]` right after
   `calc_flex`; capture `bonds_removed` (cut bonds) and `setup.rings`.
2. For each bond with both atoms kept (not merged-H):
   - `cut` if in `bonds_removed`;
   - `torsion` if `final` is true (`reason`: `rotatable`, or `macrocycle bond opened (n-ring)` when it lies in a ring);
   - else `frozen`, with the reason from: bond order (double, triple, aromatic) -> user rule / `user-frozen` -> amide or
     amidine -> linear alkyne/nitrile neighbour -> (if `typed` was true) ring bond (n < 7) or `macrocycle kept rigid (n)`
     with the sub-cause (no eligible C-C single bond, ring > `max_ring_size`, `rigid_macrocycles`) -> `rotation moves no
     atom` (terminal group);
   - bonds to merged non-polar H are counted once as `merged H` and not listed.
3. Compute: `rdkit_strict` (heavy-atom graph, with its bond set), `rdkit_nonstrict`, `branches` (count `BRANCH` lines of
   the text), `torsdof` (from the text), atoms, G atoms, atom types.
4. Derive the explanation of the difference:
   `branches = strict skeleton + polar-H rotors + symmetric tops + esters/other extras + released tertiary amides + ring
   torsions - (strict rotors not written)`. Every strict rotor not written must carry a reason; "unexplained" means
   Meeko changed behaviour and fails the ligand's preparation.
5. Raise flags (below). Save `<name>.flex.json` next to the PDBQT and send it with the ligand's record.

**Record (example for benznidazole, abbreviated):**

```json
{
  "schema": 1,
  "ligand": "benznidazole",
  "source": {"kind": "smiles", "conformer": "ETKDGv3 seed 42, MMFF94", "input_sha": "..."},
  "options": {"mode": "flexible", "amides": "frozen", "macrocycles": "open", "freeze": [], "meeko": "0.8.0", "rdkit": "2026.09.1"},
  "options_hash": "…",
  "counts": {"rdkit_strict": 5, "rdkit_nonstrict": 6, "torsions": 5, "torsdof": 5, "polar_h_rotors": 0,
              "ring_torsions": 0, "frozen": 16, "cut": 0, "merged_h": 11, "atoms": 20, "pseudo_atoms": 0},
  "bonds": [
    {"a": 1,  "b": 3,  "atoms": "N1-C3",   "state": "torsion", "class": "skeleton"},
    {"a": 9,  "b": 11, "atoms": "C9-N11",  "state": "frozen",  "reason": "amide", "overridable": "amides=flexible"},
    {"a": 11, "b": 23, "atoms": "N11-H23", "state": "frozen",  "reason": "terminal", "trivial": true}
  ],
  "requested": {"freeze_applied": [], "freeze_ignored": []},
  "limits": {"autodock-gpu": {"torsions": 5, "max": 57, "atoms": 20, "max_atoms": 256, "ok": true}},
  "flags": [],
  "penalty_estimate": {"autodock_torsional_kcal": 1.49, "per_torsion": 0.2983}
}
```

**Reason codes** (stable identifiers for the UI; `overridable` says what the user can do about it):

| code | meaning | overridable by |
|---|---|---|
| `order` | double, triple or aromatic bond | never |
| `ring` | bond in a ring smaller than 7 | `ring_opening` (expert) |
| `macro_rigid` | ring of 7-33 atoms that could not be opened: sub-causes `no_cc_bond`, `rigid_macrocycles`, `too_large` (> 33) | `macrocycles=open`, `macrocycle_allow_aromatic_cut`, `max_ring_size` (expert) |
| `amide` | amide, thioamide, urea, amidine, guanidine | `amides=flexible` |
| `linear` | single bond next to a triple bond or nitrile | never |
| `terminal` | rotation moves no atom; informational, collapsed in the UI | never |
| `user` | frozen by the user (bond or rule) | un-freeze |
| `polar_h`, `symmetric_top`, `ester` | torsion classes written by Meeko that RDKit strict does not count; may be frozen by rule | the matching setting |
| `released_amide` | tertiary amide with non-identical substituents (X-Pro): written as a torsion | none (shown for transparency) |
| `ring_opened` | a macrocycle bond that became a torsion because another bond was cut | `macrocycles=rigid` |
| `cut` | the bond removed to open the ring (replaced by CG/G0) | `macrocycles=rigid` |

**Flags** (severity: **block** needs a decision before start; **warn** shows everywhere the ligand appears; **info**):

| flag | severity | condition |
|---|---|---|
| `RIGID_BODY` | block | written = 0, candidate bonds > 0, mode not rigid (the VS_UI situation; also a supplied PDBQT) |
| `MACRO_KEPT_RIGID` | warn | ring 7-33 not opened, or ring > 33 (names the cause and the remedy) |
| `OVER_LIMIT(engine)` | block | torsions, atoms or atom types exceed the engine's limit |
| `ENGINE_CANNOT_HONOUR(engine)` | block until chosen | opened macrocycle for GNINA; any rigid/freeze request for Boltz-2/DynamicBind |
| `TORSDOF_MISMATCH` | info | `torsdof != branches` (opened macrocycle); states which one the engine uses and the penalty it implies |
| `AMIDES_FLEXIBLE` | warn | user released amides |
| `FREEZE_NOOP` | warn | a requested freeze matched nothing or was already frozen |
| `UNEXPLAINED_FREEZE` | fail | a strict rotor is not written and no reason applies |
| `HIGH_TORSIONS` | warn | written > 15 (engine README caution; large run-to-run spread) |
| `PENALTY` | info | AutoDock torsional term estimate when it exceeds, say, 3 kcal/mol |
| `SUPPLIED_FILE_UNAUDITED` | warn | PDBQT supplied by the user: only `BRANCH`/`TORSDOF`/`REMARK SMILES` can be read back; offer "re-prepare from structure" |
| `ENGINE_DISAGREES` | invalidates the result | post-run engine count differs from written |
| `FROZEN_MOVED` | invalidates the result | a bond declared frozen changed dihedral across poses (6.9, I11) |

### 6.8 What must be visible, and when

**Before the run** (a "Flexibility" review step between ligands and engines; also reachable from every ligand row):

1. One-sentence headline, always present: "1,204 ligands: all flexible (median 7 torsions, max 31); 0 rigid; 3 need your
   decision. Receptor: rigid (no flexible residues). Conformer: ETKDGv3 seed 42, MMFF94; rings and amides keep it."
2. Distribution of written torsions per ligand, with vertical rules at each selected engine's limit and at 15.
3. A virtualised table: ligand, source, atoms, written torsions, RDKit strict, frozen count with its top reasons, flags,
   and one status cell per selected engine (`ok`, `needs decision`, `will be rigid in GNINA`, `engine decides`).
4. A ligand drawer: 2D depiction with torsions in one colour and frozen bonds in grey, hover/click showing the reason
   code in plain words and its remedy; bond-level freeze/unfreeze with live counters against the limits; "RDKit says N,
   Meeko wrote M, because ..." (the difference classes in 4.2); the head of the torsion tree; conformer provenance;
   penalty estimate ("AutoDock adds +4.2 kcal/mol for these 14 torsions").
5. Mode controls at the library level (with the rigid acknowledgement) and per-ligand override chips.
6. An engine capability panel: for each selected engine, what it honours, what it changes, what it decides itself.
7. A supplied-PDBQT banner when applicable: "this file has 0 torsions; your structure suggests 7 rotatable bonds. Dock as
   is / re-prepare from structure / cancel".
8. The **Start** button states the consequences: "Start (3 ligands will be skipped for AutoDock-GPU)", and is disabled
   while a block-level flag is unresolved.

**During the run:**

1. Per-ligand preparation events carry the audit summary (`torsions`, `flags`), so the review can be opened live; embedding
   cost is shown (a 25-mer took 56 s) and long preparations are not mistaken for hangs. Today the worker's records are
   read only after the whole chunk of up to 100 ligands finishes (`ligands.py` `subprocess.run`), so a streaming read is
   needed for this to be honest.
2. Per (ligand, engine): "docking with 14 torsions" and, when the engine reports it, "engine confirmed 14".
3. Engine rejections show the engine's own message, not "no DLG produced".
4. A persistent run banner when any ligand is rigid by choice or any engine changed a request.
5. Flexibility settings are read-only while the run exists; changing them means a new run (or an explicit resume that
   re-prepares and shows the diff).

**In results:**

1. A `Flexibility` cell on every row of every table: `14 torsions`, `rigid (your choice)`, `3 frozen by you`,
   `macrocycle rigid in this engine`, with flags; click opens the audit.
2. Columns: written torsions, RDKit strict, frozen by user, torsional-term kcal/mol, and ΔG **with and without** that term
   (the DLG breakdown already has it).
3. Consensus and comparison views group or warn by flexibility fingerprint ("scores from different torsion models are
   not comparable").
4. Pose viewer: torsions vs frozen bonds drawn on the pose, reason on click, and the I11 verification result.
5. Exports (CSV, SDF properties, PDBQT remarks, report, script) include the flexibility fields and the audit JSON; the
   script export reproduces the options, not only the defaults.
6. Provenance: Meeko/RDKit versions, effective options, seed, audit hash, engine command and engine-confirmed torsions.

### 6.9 Invariants (what makes a silent rigidification impossible)

| # | invariant | enforced by |
|---|---|---|
| I1 | **Complete accounting.** Every bond of the RDKit molecule is exactly one of torsion, frozen+reason, cut, merged-H; the four counts sum to `mol.GetNumBonds()` | worker; failure = ligand preparation error, not a warning |
| I2 | **Declared = written = engine-run.** audit torsions = `BRANCH` lines parsed back from the staged PDBQT = engine-reported count (AutoDock-GPU DLG header minus flexres) | worker (parse-back), runner (before launch), engine adapter (after) |
| I3 | **Explained reduction.** Every RDKit-strict rotor missing from the written torsions has a reason code; `UNEXPLAINED_FREEZE` fails the ligand | worker |
| I4 | **Rigid only on request.** The run config must contain an explicit `flexibility` object (defaults filled in and shown); the rigid path requires the acknowledgement record; no function substitutes rigid for a failure | schema validation; code review rule; test below |
| I5 | **No silent zero.** written = 0 with candidate bonds > 0 and mode not rigid raises `RIGID_BODY` (block) | planner and worker |
| I6 | **Limits before launch, and again after.** Torsions, atoms and atom types are checked against probed engine limits before the run; engine log lines about limits and missing outputs are parsed into the ligand's result | planner, `_run_engine`, adapters |
| I7 | **Supplied files are audited.** A user PDBQT (or any pre-prepared file) is parsed (`BRANCH`, `TORSDOF`, `REMARK SMILES`) and flagged; it is neither silently regenerated nor silently used | `prep/ligands.py`, library import |
| I8 | **No stale reuse.** A prepared file is reused only when its `options_hash` (options + Meeko/RDKit versions + seed + source hash) matches; a resumed run with different flexibility settings re-prepares or refuses | `_adopt_existing`, store |
| I9 | **Torsions are counted from `BRANCH`, never from `TORSDOF`,** and both are shown for macrocycles | worker, UI |
| I10 | **Engines never adapt quietly.** If an engine cannot honour a request, the planner returns `honoured with change` or `not applicable`, the user chooses, the choice is stored per (ligand, engine) | planner |
| I11 | **Frozen is measured.** For each docked pose, every bond declared frozen keeps its dihedral within a tolerance (default 1 deg) relative to the input conformer; otherwise `FROZEN_MOVED` invalidates the result. Feasible: GNINA showed 0.0-0.1 deg on frozen bonds, 114-178 deg on free ones | result post-processing (RDKit on the pose SDF; PDBQT poses need the atom map) |
| I12 | **Flexibility travels with the score** in the store, API, CSV/SDF, reports, consensus grouping | schema |
| I13 | **Flags cannot be dismissed for good.** They remain on the ligand in results and exports | UI and store |
| I14 | **One code path.** The audit is built from the same setup that writes the file, then verified by reading the file back | worker |
| I15 | **Reproducible export.** An exported script run on the same input gives the same `BRANCH` counts; the export carries the options, and the engine limits are re-checked there too | `export.py` |

**Tests these imply** (use Table A and 4.4 as golden fixtures, keyed to Meeko 0.8.0 / RDKit 2026.09.1 so an upgrade that
changes a count fails loudly and is reviewed): (a) panel counts as in 4.1 and 4.4; (b) fault injection: make Meeko raise,
assert no PDBQT, no `-xr`, no rigid fallback; (c) static check that the strings `-xr` and `--rigid` appear nowhere in ligand
preparation; (d) the VS_UI scenario: a `-xr` PDBQT in a library gives `RIGID_BODY` and a decision; (e) over-limit
scenario with the real binary (58 branches, 257 atoms) gives the engine's message in the result, not "no DLG"; (f)
macrocycle scenario: `TORSDOF` 0 with `BRANCH` 14 reports 14 and the +4.18 estimate; (g) `FREEZE_NOOP`; (h) resume with
changed options re-prepares; (i) I11 on a real GNINA run.

---

## 7. Notes for implementers

### 7.1 Worker and job schema

- Add `job["flexibility"]` (run default) and `item["flex"]` (per-ligand override) to the worker's JSON. The worker builds
  `MoleculePreparation(**opts)` from them and emits `audit` and corrected counts (`torsions = BRANCH count`, plus
  `torsdof`) on each result line. `export.py` embeds the worker, so the job builder there must set the same fields.
- Streaming: `_run_chunk` uses `subprocess.run(capture_output=True)`; records are parsed only after a chunk finishes. Use
  `Popen` and read lines as they arrive if live progress or per-ligand audit events are wanted.
- Embedding cost grows quickly (1 s for 9 residues, 2 minutes for 30); give long peptides their own timeout and show it.
- Polar-hydrogen-only 3D inputs (as GNINA writes) fail with "RDKit molecule has implicit Hs"; call `Chem.AddHs(mol,
  addCoords=True)` also when hydrogens are partial (visible failure today, not silent).

### 7.2 Freezing a specific bond

Meeko's public API freezes by SMARTS, which hits every match. For a single user-chosen bond the verified approach is to
wrap the instance's bond typer (private attribute `_bond_typer`, tested on 0.8.0): call the original, then set
`setup.bond_info[(min(i,j), max(i,j))].rotatable = False` for each requested pair, before `calc_flex` runs. Record
requested pairs and compare with the applied set (`FREEZE_NOOP`). Pin the Meeko version and let the golden tests catch an
upgrade that moves the attribute. The alternative that stays on public API is to generate a SMARTS from the bond's
environment, widen it until it matches only that bond (or its symmetry equivalents), and show the user the equivalents.
Atom indices refer to the prepared molecule (heavy atoms keep the input order, hydrogens are appended), so a freeze request
must be stored with the exact input string or file hash it refers to.

### 7.3 Where the facts should be stored and served

- `Prepared` (stage) gets `audits: Dict[str, dict]`; `prepare_inputs` forwards them; the `prep_finished` event carries
  counts of flags, and a per-ligand event carries the summary.
- `RunStore`: a table keyed by (run, ligand) holding the audit JSON and options hash; result `extras` gain
  `torsions_written` and `torsions_engine` (AutoDock-GPU already has `rotatable_bonds`).
- The `plan` router (currently an empty stub) is the natural home for a pre-run call that takes (library, engines,
  flexibility settings) and returns the per-ligand audit, per-engine status and the list of decisions still required, so
  the review step is computed server-side and the page has no rules of its own.

### 7.4 Limit discovery

Probe at install and on demand: write a PDBQT with N and N+1 torsions (and one with N and N+1 atoms), run a 3-ligand batch
for about 0.5 s with `--nrun 1 --nev 1000`, and read the engine's messages. The probes here were built with Meeko on
alkane chains; RDKit embedding of a 60-carbon chain took minutes, so generate the probe PDBQT directly (a hand-built
chain is untested on AutoDock-GPU). Store `{max_torsions, max_atoms, source: "probe", engine_version, at}` with the
component.

### 7.5 Supplied PDBQT

The audit can read back only `BRANCH` count, `TORSDOF`, atom count and types, and the Meeko `REMARK SMILES` when present
(Open Babel's PDBQT has none). With a SMILES it can say "0 torsions; the structure has 7 candidate rotatable bonds". Without
one it can only say "0 torsions", and a rigid ligand and a genuinely rigid molecule are then indistinguishable; the UI should
say so and offer re-preparation from a structure.

---

## 8. Open questions and gaps

1. **Vina-GPU, Boltz-2 and DynamicBind were not run.** Their limits, macrocycle support and exact flexibility behaviour are
   inferred. Whether Vina-GPU's own torsion/atom ceilings are lower than AutoDock-GPU's is unknown here.
2. **The brief's "32 torsions per ligand" is not reproduced.** It may describe an older release or a differently built
   binary; v1.6 here is 57. The probe-based limit makes the question moot but the documentation should not repeat 32.
3. **GNINA with PDBQT input:** scoring agrees on identical coordinates (4 poses, one molecule), but docking search quality,
   speed and larger molecules were not compared with the SDF route. GNINA's own torsion/atom ceilings were not reached.
4. **Ring opening with `min_ring_size` < 7:** the mechanism works (counts and G atoms) but the physical validity of opening
   steroid or sugar rings was not assessed; keep it expert-only until it is.
5. **Ring puckers, amide cis/trans and E/Z** are never sampled; multi-conformer docking is not built. The model only
   states this.
6. **Torsion count and result quality:** only the engine README ("about 15 or more", raise `--heurmax`) and the owner's
   1 kcal/mol seed spread inform the caution threshold of 15; no calibration was done.
7. **The hook on `_bond_typer` uses a private attribute.** Version-pinning plus golden tests are the mitigation.
8. **Interaction with flexible residues:** receptor torsions share AutoDock-GPU's 57-torsion budget; the planner must add
   them to the ligand's count. Not run here.
9. **Positive-energy DLG clusters** (sibling note) and the `Number of rotatable bonds` line with flexres are parser
   matters outside this note, but they affect the post-run check I2.
10. **Pose-level frozen-bond verification (I11)** was demonstrated by hand on GNINA SDF output; for AutoDock-GPU PDBQT poses it
    needs the atom map from the prepared file's `REMARK` lines and was not implemented or run.
11. **Naming collisions:** the worker sanitises names (`[^A-Za-z0-9_.-]` -> `_`), so two ligands can share a file name and, with
    `_adopt_existing`, a stale prepared file. Outside flexibility proper, but it undermines I8.

---

## Appendix A. Recipes (condensed from the scripts used)

Environment: `~/.ligandry/envs/rdkit-meeko/bin/python`. Scratch outputs only.

**Capture bond states while preparing**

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
the same SMARTS used by RDKit (`[!$(*#*)&!D1&!$(C(F)(F)F)&...]-,:;!@[...]`) reproduces the bond set and its count.

**Explicit rigid:** `MoleculePreparation(rigidify_bonds_smarts=["[*]~[*]"], rigidify_bonds_indices=[[0, 1]])`.

**AutoDock-GPU probe** (scratch dir with a copy of a map set, `maps/x.maps.fld`):

```
printf 'maps/x.maps.fld\nligands/ok.pdbqt\nok\nligands/probe.pdbqt\nprobe\nligands/ok2.pdbqt\nok2\n' > fl.txt
autodock_gpu --filelist fl.txt --nrun 2 --nev 20000 --heuristics 0 --autostop 0 --seed 7
# 58 torsions: "Error: Ligand includes too many rotatable bonds (more than 57)." exit 0, no DLG for that job
```

**GNINA internal-RMSD test:** dock with `--center_* / --size_*`, `--exhaustiveness 4 --num_modes 9 --cnn_scoring none --seed 11`,
then for each output pose compute `rdMolAlign.GetBestRMS(RemoveHs(pose), RemoveHs(input))`; for a frozen bond take the dihedral
over four atoms matched by substructure and report the maximum deviation from pose 1.

**Where the numbers are re-derivable:** Meeko `preparation.py` (`prepare`, `calc_flex`), `bondtyper.py`, `macrocycle.py`,
`flexibility.py`, `writer.py:626-635`; AutoDock-GPU `common/defines.h:83-95`, `host/src/processligand.cpp:1179-1181,
1256-1262`, `host/src/processresult.cpp:176-181, 623, 696`.
