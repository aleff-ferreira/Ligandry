# Ligandry upgrade recommendation

Date 2026-11-20 · Reviewed `main` @ `1149984` (2026-11-07), package `0.1.0` · Status: recommendation and measurements; the feature was then built on the owner's authorisation (section 12). Nothing committed

Evidence tags used below: **FT** full text read (verbatim part; truncation noted) · **AB** abstract or bibliographic record only ·
**RC** recomputed by me from the authors' public data · **ME** measured by me on this host on 2026-11-20 ·
**PP** preprint, not peer-reviewed as far as I could verify · **NV** not verified.
Section 9 lists everything I could not verify. Numbers without a tag are counts from the repository.

---

## 1. Verdict

1. **Recommended: a per-pose physical-validity report.** Run the 18 published PoseBusters checks [1] on the poses Ligandry already serves,
   show the result beside each pose, and keep it with the run. It is a *diagnostic*: it never reorders a ranking, never filters unless the
   researcher asks, and its wording is "inspect this pose", never "this pose is wrong".
2. **Not recommended: cross-engine pose-agreement consensus.** Its claimed benefit (better enrichment) rests on one retrospective study run by
   the method's own authors, on other engines, never independently replicated [5]. The one independent full-text study I could read found no
   exploitable relationship between pose accuracy and screening performance [10].
3. **Where the evidence falls short, for both candidates.** No study I could verify shows that either feature improves enrichment or hit rate
   under conditions like Ligandry's. If "improves a virtual screen" has to mean *better hit-finding*, neither candidate qualifies and I would build
   neither on that justification. The validity report is recommended only because its claim is smaller and *is* established:
   the checks identify physically implausible poses that an RMSD criterion does not, and classical engines mostly pass them.
4. **The limits it must show** (RC from the authors' public CSV): passing is not correctness. For AutoDock Vina on the 308-complex benchmark,
   97.3 % of correct poses (RMSD ≤ 2 Å) pass all checks and so do 97.6 % of incorrect ones; of its 8 flagged poses, 5 were within 2 Å of the crystal pose.
   For DiffDock the same two numbers are 33.3 % and 14.7 %: for deep-learning engines the checks carry information, for classical engines almost none.
5. **Measured today (ME).** The current PoseBusters release (0.6.5, RDKit 2026.09.2) reproduces the published per-check results on the 513 public crystal
   ligands: 1 disagreement in 9,234 check values, none on the 393 complexes the paper reports on and none in 3 repeated runs. The Meeko conversion Ligandry
   uses (same calls and Meeko version as `pose_worker.py`; Ligandry's code itself was not run) preserved molecular identity (formula, bonds, stereochemistry)
   for 513 of 513 and left all 18 outcomes unchanged for 511 of 513.

## 2. The current release

`README.md` and the code at `1149984` describe five engines (AutoDock-GPU, Vina-GPU, GNINA, Boltz-2, DynamicBind), a sealed Record with hashes and
Receipts (planned claim, observed value, verdict), a flexibility audit, Figure states for every number, a score-level consensus and Bash/SLURM export.
Commits after my last work (3 commits on 2026-11-07) touch the web layer, README, installer and CLI; the backend modules cited here are unchanged
(`git diff --stat 5c74ded..HEAD -- ligandry`, leaving out the message catalogues and built web assets, lists only `cli.py`).

| A researcher wants to… | Today | Anchor |
|---|---|---|
| see how an engine scored a pose | per-pose scores as `Figure`s with basis and state | `ligandry/poses.py:411-478`, `ligandry/results.py:23-90` |
| combine engines | weighted rank aggregation of scores; a ligand missing any term is left out | `ligandry/consensus.py:25-146` |
| re-run and verify a run | sealed Record; Receipts for planned versus observed | `ligandry/record.py:128-261` |
| ask "is this pose physically plausible?" | **nothing checks it** (grep for PoseBusters, validity, steric clash: 0 hits in code, web and spec) | — |
| ask "do engines agree on the pose?" | **not computed** (only RMSD to the best pose within one engine) | `ligandry/poses.py:467-473` |
| repeat with other seeds | Plan accepts 1, 3 or 5 replicates; the capability `replicate_runs` is `False` | `ligandry/plan/models.py:254`, `ligandry/api/runs.py:875` |
| check the setup by re-docking | the endpoint answers "Not available yet" | `ligandry/api/receptors.py:1304-1307` |
| enrichment, BEDROC, AUC | **absent** (0 hits) | — |
| see DynamicBind poses | not saved (`DB-POSES-LOST`) | `ligandry/poses.py:231-232` |
| see Boltz-2 poses on the receptor | served in the prediction frame, not superposed | `ligandry/poses.py:34, 226-230` |

Engine lineage matters for any agreement-based idea: AutoDock-GPU uses the AutoDock4 scoring function, Vina-GPU and GNINA descend from AutoDock Vina
(upstream project descriptions as I know them; not re-checked today). Boltz-2 and DynamicBind are deep-learning engines.

## 3. The two candidates and the claim each makes

| | Claim that would have to hold | What would be built |
|---|---|---|
| **A. Pose-agreement consensus** | Combining scores only for poses on which two or more engines agree (≤ 2 Å) recovers more actives, or more correct poses, than single engines or plain score consensus | pairwise pose RMSD across engines, an agreement gate in front of `combine`, a new consensus preset |
| **V. Physical-validity report** | The published checks identify physically implausible poses that an RMSD criterion misses; classical engines mostly pass; deep-learning engines often do not | a validity worker, an API route, a per-pose result field, export columns, a results and molecule-page panel |

Screened and set aside before this comparison are in section 8 (replicate seeds, re-dock/control gate, enrichment metrics).

## 4. The evidence

### 4.1 Candidate A: pose-agreement consensus

| Source | Tests | Result | Peer review, access, tag |
|---|---|---|---|
| Houston & Walkinshaw, *J Chem Inf Model* 2013;53:384 [6] | pose prediction with several programs | single programs 55 % (AutoDock), 58 % (DOCK), 64 % (Vina); "82 % or more" with more than one program. The abstract *argues* that such poses "can be preferentially advanced … to improve hit rates"; it does not measure hit rates | MEDLINE journal; full text closed; **AB** |
| Tuccinardi et al., *J Chem Inf Model* 2014;54:2980 [7] | ten docking procedures; cross-docking; three DUD targets | better pose prediction than single programs; for screening "performs as well as the best available methods found in the literature" (not better) | MEDLINE journal; closed; **AB** |
| Poli, Martinelli, Tuccinardi, *J Enzyme Inhib Med Chem* 2016;31(sup2):167 [8] | DUD, refined pose consensus | same conclusion, "as well as the best available methods" | MEDLINE journal; closed; **AB** |
| Preto & Gentile, *J Comput Aided Mol Des* 2019;33:817 [9] | score-based consensus docking (DockBox) | better pose success; "enhanced enrichment factors … higher hit rates than standard consensus docking" | MEDLINE journal; closed; **AB** |
| **Scardino, Bollini, Cavasotto, *RSC Adv* 2021;11:35383 [5]** | the combined workflow: pose agreement (≤ 2 Å, 2 to 4 of 4 programs) then rank consensus (ECR); 34 targets; ICM, AutoDock 4, rDock, PLANTS (Vina replacing ICM in a free-software variant) | average EF1 ICM 23.5, rDock 10.5, AutoDock 4 5.8, PLANTS 9.9; PRC average EF 26.1 and hit rate 0.50 (Tables 2 to 5). Table 6: ECR beats PRC on FA7 (34.5 v 34.3), ESR1 (35.1 v 32.8), ADRB2 (24.5 v 23.4), LKHA4 (15.2 v 14.7). Table 5: PRC retains fewer actives than its rank filter alone (HMDH 25→14, ADRB2 53→35, PTN1 31→24, HSP90a 11→8), not discussed as a limitation | MEDLINE journal; **FT partial** (PMC mirror, about half verbatim; publisher page 403). The reader found the text ("best in almost every target … except NRAM") disagrees with Table 6 (NRAM 4.5 ECR v 13.8 PRC); I did not re-read that table. Average ECR EF: **NV**. No wet-lab data ("future prospective campaign") |
| Chaput & Mouawad, *J Cheminform* 2017;9:37 [10] | independent; DUD-E, 100 targets; Glide, Surflex, Gold, FlexX | union consensus of the four programs puts a correct pose in the top four for 87 targets against 75 for the best single program (Glidescore). Screening: "no exploitable relationship" between docking and screening performance; example pur2: BEDROC near 1.0 with a pose RMSD of 8.3 Å | **FT** (about 70 %); semi-rigid docking only, as the authors state |
| Chaput et al., *J Cheminform* 2016;8:56 [11] | DUD-E bias | Glide succeeded (BEDROC > 0.5) on 30 targets overall; with biased targets removed (47 remain) on 5, Gold on 4, FlexX and Surflex on 2 | MEDLINE journal; **AB** |

Against the criteria:

- **Specific benefit, comparable conditions.** Pose-prediction gains from consensus are reported by several groups (Houston & Walkinshaw, Tuccinardi and Poli, Preto & Gentile at abstract
  level because their full texts are closed; Chaput & Mouawad at full-text level, with a union rule). The *screening* gain of the combined workflow rests on [5] alone. Its engines
  (ICM, AutoDock 4, rDock, PLANTS) are not Ligandry's; no study cited for A includes a deep-learning engine; three of Ligandry's five engines share AutoDock/Vina lineage, so "agreement"
  among them is less independent than among the programs tested.
- **Independent replication.** None found for the screening benefit. The independent full-text study [10] improves *pose ranking* with a union rule and reports that pose
  accuracy and screening performance are unrelated, which undercuts the premise that agreeing poses select better screening hits.
- **Combined workflow.** Two established methods (pose agreement, ECR) are combined; the combination was evaluated once, by its authors.
- **Wet-lab.** None.
- **Verdict: falls short** for the claim that matters (better screens).

### 4.2 Candidate V: physical-validity report

| Source | Tests | Result | Peer review, access, tag |
|---|---|---|---|
| **Buttenschoen, Morris, Deane, *Chem Sci* 2024;15:3130 [1]** | 18 checks (Table 4) on redocked poses: Astex Diverse set (85) and PoseBusters Benchmark (308); five deep-learning methods, AutoDock Vina, GOLD | on Astex, RMSD ≤ 2 Å alone versus RMSD ≤ 2 Å and PB-valid: DiffDock 72 → 47 %, TankBind 59 → 5.9 % (50 → 5 of 85), Gold 67 → 64 %, Vina 58 → 56 %, Uni-Mol 45 → 12 %, DeepDock → 11 %. "Even the poses produced by the classical methods Gold and AutoDock Vina do not always pass all the checks" | MEDLINE journal, open access; **FT** (first half verbatim: abstract, checks, Astex results, limits); the PoseBusters Benchmark percentages and the Methods were not in the verbatim text, so I recomputed them (below) |
| Authors' public data, Zenodo 8278563, CC BY 4.0 [2] | per-check booleans for 7 methods × 2 post-processing × 513 complexes, plus crystal references | the CSV reproduces every Astex figure quoted from the text above to rounding (**RC**); 308-benchmark values in the table below | checksums verified (**ME**); the zip holds inputs only, **not** the predicted poses |
| Gu et al., *Nat Mach Intell* 2025;7:509 [13] | independent group; four AI-powered and four physics-based tools, two AI rescoring methods; virtual-screening benchmark | "all physics-based tools notably outperformed AI-based methods in structural rationality"; the best AI tool's low plausibility "mainly stems from insufficient intermolecular validity" | peer-reviewed; full text behind a login; **AB**. Whether the PoseBusters package was the instrument, and which eight tools, are **NV** |
| PoseBench (arXiv 2405.14108); TRIDS (arXiv 2510.24186) | later uses of the checks | per-method numbers unread; abstract only | **PP**; not used as evidence |

Recomputed from the authors' CSV (**RC**, post-processing "none", 95 % Wilson intervals in `results/published_rates_recomputed_from_zenodo_csv.json`):

| PoseBusters Benchmark, 308 complexes | RMSD ≤ 2 Å | all 18 checks pass | both | correct poses that pass | incorrect poses that pass |
|---|---|---|---|---|---|
| AutoDock Vina | 59.7 % | 97.4 % (300) | 58.1 % | 97.3 % (179 of 184) | 97.6 % (121 of 124) |
| GOLD | 58.1 % | 93.5 % (288) | 54.5 % | 93.9 % (168 of 179) | 93.0 % (120 of 129) |
| DiffDock | 38.0 % | 21.8 % | 12.7 % | 33.3 % | 14.7 % |
| TankBind | 15.9 % | 5.2 % | 3.2 % | 20.4 % | 2.3 % |
| crystal ligands | 100 % | 99.7 % (307) | 99.7 % | | |

On Astex (85): Vina 57.6 / 98.8 / 56.5 %, GOLD 67.1 / 96.5 / 63.5 %, crystal ligands 97.6 % pass.

Against the criteria:

- **Claim tested directly.** Yes, for the narrow claim: [1] measures validity with and without RMSD success on two public sets, with open data and code. The *claimed benefit* is detection of implausible
  poses; it is not a claim about affinity, ranking or hit rate.
- **Conditions comparable.** Partly. The checks are per-pose rules that do not need the true pose (the identity checks need the planned molecule, which Ligandry has), so they transfer.
  The *rates* do not: [1] re-docked cognate ligands into holo structures with AutoDock Vina and GOLD; Ligandry will check unknown ligands in prepared receptors with other engines.
- **Independent replication.** The direction (physics-based engines yield more plausible structures than AI engines) is replicated at abstract level by an independent group [13].
  The numbers are not independently replicated. I re-ran the checker on the public crystal references (section 7, AC-1).
- **Combined workflow.** The workflow Ligandry would run (Meeko conversion, then the checks) was never published. I measured its first link (AC-2).
- **Wet-lab.** Not applicable to a rule-based diagnostic; none is claimed.
- **What is missing, stated plainly.** No study I found tests whether showing validity flags changes what researchers select or how well those selections perform. No verified source gives the
  validity of GNINA, AutoDock-GPU, Vina-GPU, Boltz-2 or DynamicBind poses. Nothing covers covalent, metal-binding, peptide or macrocyclic ligands.
- **Verdict: established for the narrow use** (per-pose diagnostic with the limits in section 7, AC-4); **not established** for any screening-level benefit.

### 4.3 Side by side

| Criterion | A: pose agreement | V: validity report |
|---|---|---|
| Peer-reviewed test of the claimed benefit | pose success: abstract level; screening: one study by the authors | detection claim: yes, with public data and code |
| Conditions like Ligandry's | other engines, none deep-learning | other engines; per-pose checks transfer, rates do not |
| Independent replication | none for screening; independent study contradicts the premise | direction replicated (abstract); checker reproduced by me on public references |
| Combined-workflow evidence | one study | first link measured by me; not published |
| Screening-outcome benefit | not established | not established, and not claimed |
| Reproducible with public, non-sensitive data | partly (retrospective sets with known decoy bias [11]) | yes, exactly (AC-1, AC-2) |
| **Outcome** | **falls short** | **established for a narrow use** |

## 5. Recommendation and scope

Build the **pose-validity report**, with these boundaries:

- **Diagnostic only.** No reordering, no automatic filtering, no change to consensus. A filter, if the researcher builds one, is theirs and is recorded as theirs.
- **Wording.** "Passes the published checks" and "check this pose: it fails 2 of 18 (protein clash, volume overlap)". Never "valid pose", "good pose" or "wrong pose". Next to every flag, the published
  fact that near-native classical poses are also flagged.
- **Default scope.** The engine's top pose and Ligandry's best pose per molecule; every pose on request. Measured cost 0.4 to 0.8 s per pose (ME).
- **Engines.** AutoDock-GPU, Vina-GPU, GNINA: receptor frame, all checks. Boltz-2: checks run on the predicted complex or are marked not applicable with the reason. DynamicBind: "not applicable until its poses are saved".
- **No claim** about affinity, hit probability or enrichment, anywhere in the interface or the exports.

## 6. Why it is worth building, and what it reuses

Why, given that classical engines will flag only about 2 to 7 % of poses (Vina 2.6 %, GOLD 6.5 % on the 308 set, RC):

1. It is the only candidate whose basis is established *and reproduced*, with public data and a pinned open-source implementation.
2. It turns "looks implausible" into a recorded, versioned property. Visual inspection is the routine alternative and guidance for it is thin [15] (AB).
3. Its four identity checks (formula, bonds, tetrahedral and double-bond stereochemistry against the *planned* molecule) are Receipts in the existing sense: a claim the Plan made, checked against the output.
   Measured: Meeko's PDBQT round trip kept identity for 513 of 513 ligands.
4. It is where deep-learning engines can be interpreted: the published gap between RMSD success and physical validity is largest there. Ligandry has two such engines, with no published reference for either, so
   their rates are reported as observed, never as calibrated.
5. It is additive. No engine, interface or export changes, which is what "preserve working engines, interfaces and exports" requires.
6. It serves the owner's directive that the user must know what is happening, without inventing a new design language.

Reuse map (anchors verified at `1149984`):

| Existing piece | Anchor | Used for |
|---|---|---|
| Worker contract (job file in, one JSON line out, runs in the `rdkit-meeko` env) | `ligandry/pose_worker.py:18-49` | a sibling validity worker |
| Pose conversion, cache beside the DLG, `PoseError` codes | `ligandry/poses.py:275-316` | the SDF the checks run on: explicit hydrogens, bond orders from Meeko's `REMARK SMILES` |
| Per-engine pose text; receptor PDB; frame | `ligandry/poses.py:236-272, 347, 34` | inputs and the rule for which checks apply |
| Per-pose document | `ligandry/poses.py:411-478, 519-532` | one more field per pose |
| Figure states and the `invalid` flag | `ligandry/results.py:23-90, 123` | `not_applicable`, `pending`, `failed` for DynamicBind and failures; no blank cells |
| CSV added columns; SDF properties | `ligandry/results.py:693-802`, `ligandry/poses.py:496-516` | export the flags without touching existing columns |
| Receipts and Record | `ligandry/record.py:128-261` | identity checks as Receipts; the rest as a hashed sidecar so sealed hashes of old runs do not change |
| Routes and capability flags | `ligandry/api/poses.py:144-246`, `ligandry/api/capabilities.py:14-16`, `ligandry/api/runs.py:875` | a `/validity` route and a `pose_validity` flag, `False` with a reason when the component is missing |
| Installer components and doctor | `ligandry/installer/doctor.py:26`, `ligandry/installer/engine.py:47` | an optional component and a probe |
| Message catalogue (single source) | `ligandry/messages/*.json` | every sentence |
| Results and molecule pages | `apps/web/src/features/results/ResultsPage.tsx`, `features/molecule/MoleculePage.tsx`, `shared/ui/Figure.tsx` | the panel |

New: the validity worker; `posebusters` (with `pandas` and `pyyaml`) in the `rdkit-meeko` env (Meeko 0.8.0 also imports `scipy`, which its metadata does not declare; that env already holds `scipy` and `gemmi`);
one route; one capability; one result field; the acceptance harness. Pin PoseBusters 0.6.5 and record it with RDKit's version in every result. Licence: the wheel ships an MIT `LICENSE`; the PyPI classifier says BSD.
Confirm before vendoring anything. The data are CC BY 4.0 (attribution); download them checksum-pinned instead of bundling.

Risks: the prepared receptor may have lost cofactors, so the cofactor checks only see what survived preparation; hydrogens (see AC-2); runtime for very large screens (hence the default scope); thresholds are the authors' defaults.

## 7. Acceptance checks (public, non-sensitive data only)

Data: Zenodo 8278563 (CC BY 4.0; `posebusters_paper_results.csv` md5 `a7cbe725e86e412fdfeb3c3e35c566dd`, `posebusters_paper_data.zip` md5 `f004ac7c4e68317b5348497d2bb6bee6`) and the 308-ID list from the PoseBusters repository.
The zip holds receptor, crystal ligand and an ETKDGv3+UFF start conformer for each of 85 + 428 complexes. It does **not** hold any method's predicted poses, so published poses cannot be re-checked one by one; the CSV holds their per-check results.

| ID | Check | Procedure | Pass criterion and why that tolerance | Status |
|---|---|---|---|---|
| **AC-1** | Checker conformance (gate) | run the validity worker on each of 513 crystal ligands (as prediction and as truth) with its protein; compare the 18 booleans with the CSV's `crystal_structures` rows | **0 disagreements on the 393 headline complexes** (Astex 85 + benchmark 308). On the other 120: only the recorded golden list. The checks are deterministic rules with fixed thresholds, so the tolerance is zero; a version bump re-baselines the golden list after review | **ME: passes with Ligandry's own worker** (`tests/bench`, section 12); the upstream package passed first. 9,233 of 9,234 values agree (upper 95 % bound of the miss rate 0.06 %); the one miss is 7T0U_E3I, energy ratio, outside the 308; 0 flips in 3 repeats of 120 complexes |
| **AC-2** | Conversion invariance (gate) | the same 513 ligands through Ligandry's Meeko path (prepare, PDBQT, `pose_worker` rebuild), then the checks; compare with AC-1 | identity checks unchanged for **513 of 513**; all 18 outcomes unchanged for **393 of 393** headline; on the rest only the golden list; heavy-atom RMSD to the input ≤ 0.01 Å. This link is not in the published workflow, so it is tested rather than assumed; a version bump may add up to 1.5 % changed outcomes (the upper 95 % bound of 2 of 513 is 1.4 %) but never an identity change | **ME: passes with Ligandry's own `pose_worker.py` in the real `rdkit-meeko` environment** (Meeko 0.8.0, RDKit 2026.9.1; `tests/bench`). 2 of 513 changed (7P4J_5JK double-bond planarity, 7T0U_E3I energy ratio), both in checks that involve hydrogens (cause not tested); RMSD 0.0 Å |
| **AC-3** | Class-level reproduction with Ligandry's engines (gates the numbers shown, not the release) | dock the 308 + 85 complexes (receptor, start conformer, box from the crystal ligand) with AutoDock-GPU, Vina-GPU and GNINA through the normal Plan and run path; take the top pose; compute valid rate, RMSD ≤ 2 Å rate, both, and valid rate among incorrect poses | **valid rate at or above the lower edge of the published classical range**: ≥ 89.6 % on the 308 (GOLD 93.5 % − 3.9 pp) and ≥ 91.0 % on Astex (GOLD 96.5 % − 5.5 pp), where the margin is the two-sample sampling noise 1.96·√(2p(1−p)/n). Vina-GPU, which shares Vina's scoring function, should sit at 97.4 % ± 2.5 pp (308) or 98.8 % ± 3.2 pp (85). The success rate is reported against Vina's 59.7 % ± 7.7 pp (308) and 57.6 % ± 14.9 pp (85) **without gating**: I did not read the paper's docking protocol (box, exhaustiveness) and these are not stock Vina. A shortfall is treated as a preparation or conversion fault until shown otherwise. Boltz-2 and DynamicBind: report, label "no published reference", never gate | **ME: run** with AutoDock-GPU and GNINA through Ligandry's own pipeline on the Astex set (85) and every fifth complex of the 308 (62); both engines meet the bound; see section 12 |
| **AC-4** | The same limits are reported | snapshot and unit tests on the message catalogue, the panel, CSV, SDF and Record | all of: (1) the 18 checks with Table 4 thresholds (bounds 0.75 to 1.25, planarity 0.25 Å, internal clash 0.7, energy ratio 100, contact 0.75 of van der Waals, volume overlap 7.5 %), tool and RDKit versions; (2) "passing is not correctness" with the published numbers above; (3) the crystal baseline: 0.3 % (308) and 2.4 % (Astex) of crystal ligands fail a check, plus the authors' note that crystal structures contain clashes; (4) scope: redocking of drug-like ligands into holo structures; covalent, metal-binding, peptide and macrocyclic ligands untested (my addition, the paper does not discuss it); (5) cofactor checks see only cofactors that survived preparation; (6) no claim on affinity or hit rate. The numbers displayed must equal `results/published_rates_recomputed_from_zenodo_csv.json`, not hand-typed text. A flag never changes a rank | **implemented**: `tests/test_validity.py::test_ac4_*` and the catalogue, `tests/bench` (the reference file regenerated from the checksummed data) |
| **AC-5** | Preservation | existing backend and web suites; the five engines' commands and outputs; existing CSV columns and order; SDF properties; Bash/SLURM export; the Record hash of any run that did not use the feature | all unchanged; new fields additive; `pose_validity` is `False` with a reason when the component is absent | **implemented**: tests that the report changes nothing a researcher ranks or exports and that a download keeps its bytes, plus the existing backend and web suites |
| **AC-6** | Honest states | DynamicBind (no poses), Boltz-2 (prediction frame), conversion failure, missing component | `not_applicable`, `pending`, `failed` with a reason; never a "valid" by default and never a blank cell | **implemented**: tests for DynamicBind, Boltz-2, an absent component, a failing tool and a pose with nothing to touch |

AC-1 and AC-2 gate the release and now run against Ligandry's own worker and its own conversion; AC-3 to AC-6 were implemented with the feature (section 12).
What would change this recommendation: a study showing that filtering or reporting by validity improves enrichment or hit rate (it would then also justify a filter), or an independent replication of [5] with
engines like Ligandry's (it would reopen A).

## 8. Screened and set aside

| Candidate | Why not carried forward |
|---|---|
| **B. Replicate seeds with rank-stability statistics** (`replicate_runs`) | I found no peer-reviewed test that reporting the spread across seeds improves interpretation. Sensible practice, not an established benefit |
| **R. Re-dock or control gate** (`redock_check`) | Protocol guidance with one exemplar target, no controlled test of the claim [14] (AB); retrospective enrichment depends strongly on decoy construction [11]; the independent study finds pose accuracy unrelated to screening [10]. The wording in `docs/UX_SPEC.md:1381` ("the box and effort are adequate") and `:1418` ("how far the engines can be trusted for this protein") claims more than a one-ligand re-dock shows; suggest "reproduced this molecule's pose" |
| **E. Enrichment metrics (AUC, BEDROC, EF) with intervals** | Needs known actives and decoys; the sets carry measured bias [11]; no verified source ties a retrospective number to prospective success |
| **Interaction fingerprints** | Not evaluated in this review |

## 9. What I could not verify

- **Closed full texts, abstract only:** Houston 2013, Tuccinardi 2014, Poli 2016, Preto & Gentile 2019, Cross 2009 [12].
- **Scardino 2021:** the publisher page returned 403; the PMC mirror was about half verbatim. The NRAM mismatch, the average ECR EF (a summary gave 20.3, unverified) and "28 of 34 targets improved" are unconfirmed.
- **Gu 2025:** full text behind a login; abstract only; eight tools, the instrument for "structural rationality" and any filtering experiment unknown.
- **PoseBusters paper:** the PoseBusters Benchmark percentages and the Methods (Vina and GOLD protocols) were not in the verbatim text. I recomputed rates from the authors' CSV; it matches every Astex figure in the text.
- **No verified source** for the validity of GNINA, AutoDock-GPU, Vina-GPU, Boltz-2 or DynamicBind poses (PoseBench, TRIDS are preprints, numbers unread). **CASF-2016** docking-power definition, **DUD-E** counts and **LIT-PCBA** primary numbers were not verified and are not used.
- **Not run:** the cause of the two round-trip changes; AC-3 on the full 308 (a deterministic fifth was run); Boltz-2 and DynamicBind (no published reference, not applicable).
- **PoseBusters 0.6.5 has more checks than the paper's 18** (InChI, connectivity, radicals, non-flatness, waters); only the 18 were compared.

## 10. Reproduce my numbers

Scripts and saved summaries are in `docs/design/upgrade-validity/`. Everything runs from a scratch folder; the data are downloaded, checksum-verified and only read.

```bash
bash docs/design/upgrade-validity/fetch_reference_data.sh /path/to/work
```

```bash
pip install --target /path/to/work/site posebusters==0.6.5 meeko==0.8.0 scipy gemmi
```

```bash
python3 -I docs/design/upgrade-validity/published_rates.py --work /path/to/work --out rates.json
```

```bash
python3 -I docs/design/upgrade-validity/crystal_conformance.py --work /path/to/work --site /path/to/work/site --out conformance.json
```

```bash
python3 -I docs/design/upgrade-validity/meeko_roundtrip.py --work /path/to/work --site /path/to/work/site --out roundtrip.json
```

```bash
python3 -I docs/design/upgrade-validity/verify_citations.py --abstracts
```

Host for the measurements: WSL2, Python 3.12.3, 24 logical cores; PoseBusters 0.6.5, RDKit 2026.09.2, Meeko 0.8.0 (Ligandry's own env holds RDKit 2026.9.1 and Meeko 0.8.0).
513 conformance checks took 397 s with other jobs running.

## 11. References

Bibliographic details were looked up by DOI in Europe PMC (`verify_citations.py`) unless noted.

1. Buttenschoen M, Morris GM, Deane CM. PoseBusters: AI-based docking methods fail to generate physically valid poses or generalise to novel sequences. *Chem Sci* 2024;15(9):3130-3139. doi:10.1039/d3sc04185a
2. Buttenschoen M, Morris GM, Deane CM. Data for [1]. Zenodo record 8278563, 2023, CC BY 4.0. https://zenodo.org/records/8278563 (checksums verified)
3. `posebusters` 0.6.5, https://github.com/maabuu/posebusters (PyPI; `requires_dist`: rdkit ≥ 2024.9, pandas, numpy, pyyaml)
4. Hartshorn MJ et al. Diverse, high-quality test set for the validation of protein-ligand docking performance. *J Med Chem* 2007;50(4):726-741. doi:10.1021/jm061277y
5. Scardino V, Bollini M, Cavasotto CN. Combination of pose and rank consensus in docking-based virtual screening: the best of both worlds. *RSC Adv* 2021;11(56):35383-35391. doi:10.1039/d1ra05785e
6. Houston DR, Walkinshaw MD. Consensus docking: improving the reliability of docking in a virtual screening context. *J Chem Inf Model* 2013;53(2):384-390. doi:10.1021/ci300399w
7. Tuccinardi T, Poli G, Romboli V, Giordano A, Martinelli A. Extensive consensus docking evaluation for ligand pose prediction and virtual screening studies. *J Chem Inf Model* 2014;54(10):2980-2986. doi:10.1021/ci500424n
8. Poli G, Martinelli A, Tuccinardi T. Reliability analysis and optimization of the consensus docking approach for the development of virtual screening studies. *J Enzyme Inhib Med Chem* 2016;31(sup2):167-173. doi:10.1080/14756366.2016.1193736
9. Preto J, Gentile F. Assessing and improving the performance of consensus docking strategies using the DockBox package. *J Comput Aided Mol Des* 2019;33(9):817-829. doi:10.1007/s10822-019-00227-7
10. Chaput L, Mouawad L. Efficient conformational sampling and weak scoring in docking programs? Strategy of the wisdom of crowds. *J Cheminform* 2017;9:37. doi:10.1186/s13321-017-0227-x
11. Chaput L, Martinez-Sanz J, Saettel N, Mouawad L. Benchmark of four popular virtual screening programs: construction of the active/decoy dataset remains a major determinant of measured performance. *J Cheminform* 2016;8:56. doi:10.1186/s13321-016-0167-x
12. Cross JB, Thompson DC, Rai BK, Baber JC, Fan KY, Hu Y, Humblet C. Comparison of several molecular docking programs: pose prediction and virtual screening accuracy. *J Chem Inf Model* 2009;49(6):1455-1474. doi:10.1021/ci900056c
13. Gu S, Shen C, Zhang X, Sun H, Cai H, Luo H, Zhao H, Liu B, Du H, Zhao Y, Fu C, Zhai S, Deng Y, Liu H, Hou T, Kang Y. Benchmarking AI-powered docking methods from the perspective of virtual screening. *Nat Mach Intell* 2025;7(3):509-520. doi:10.1038/s42256-025-00993-0 (details from the Macao Polytechnic University research portal; not in Europe PMC)
14. Bender BJ, Gahbauer S, Luttens A, Lyu J, Webb CM, Stein RM, Fink EA, Balius TE, Carlsson J, Irwin JJ, Shoichet BK. A practical guide to large-scale docking. *Nat Protoc* 2021;16(10):4799-4832. doi:10.1038/s41596-021-00597-z
15. Fischer A, Smieško M, Sellner M, Lill MA. Decision making in structure-based drug discovery: visual inspection of docking results. *J Med Chem* 2021;64(5):2489-2500. doi:10.1021/acs.jmedchem.0c02227
16. Not used as evidence (preprints): Morehead A et al., PoseBench, arXiv:2405.14108; Liu X et al., TRIDS, arXiv:2510.24186.

## 12. Built on the owner's authorisation (2026-11-20, later)

The owner then wrote "proceed with recommended implementations, you have full authorization". The report's recommendation exists in the working tree, **uncommitted**:
the per-pose validity report as a diagnostic (worker, service, three routes, an optional `pose-validity` component with its own environment, a "Physical checks" tab, the
published reference numbers beside the verdict), with the trust-check wording fixed in the spec and the catalogue. `docs/design/upgrade-validity/BUILD_NOTES.md` lists the
files, the findings on the way and the three places where the build differs from sections 5 to 7: the sealed Record and Receipts are **not** extended (validity is
computed on demand, and a sealed Record must not change with whether someone looked), there is **no** run-wide bulk job or CSV yet, and Boltz-2 stays "not applicable".

**AC-1, AC-2, AC-4, AC-5, AC-6 (ME).** Pass with Ligandry's own worker and its own conversion (`tests/bench`, `tests/test_validity.py`; statuses in section 7).

**AC-3 (ME): Ligandry's AutoDock-GPU and GNINA, through Ligandry's own pipeline, on the paper's sets.** For each complex: Ligandry's receptor cleaning (water and every hetero group
removed; modified residues treated as the analysis suggests), PDB2PQR and Meeko receptor preparation, AutoGrid4 maps, Meeko ligand preparation from the paper's ETKDGv3+UFF
start conformer, the real engines (AutoDock-GPU 20 runs, GNINA exhaustiveness 8, seed 1), a box of the crystal ligand's extent plus 8 Å (16 Å at least), the best pose of each engine,
Ligandry's validity worker with the crystal ligand as reference. The protocol is Ligandry's, not the paper's, and the engines are not AutoDock Vina or GOLD, so this compares
classes and reproduces no number. The rule of section 7 is applied by `bench_engines_summary.py`; counts, not only percentages, are in `results/*.summary.json`.

| set | engine | poses of attempted | RMSD ≤ 2 Å of poses | pass all 18 (95 % Wilson) | passing given correct / given incorrect | AC-3 bound | verdict |
|---|---|---|---|---|---|---|---|
| Astex Diverse set, 85 complexes | AutoDock-GPU | 56 of 85 | 32 of 56 (57.1 %) | 55 of 56 = 98.2 % [90.6, 99.7] | 31 of 32 / 24 of 24 | ≥ 90.2 % | pass |
| | GNINA | 85 of 85 | 57 of 85 (67.1 %) | 85 of 85 = 100.0 % [95.7, 100.0] | 57 of 57 / 28 of 28 | ≥ 90.9 % | pass |
| PoseBusters Benchmark, 62 of the 308 (every fifth, sorted by id) | AutoDock-GPU | 38 of 62 | 20 of 38 (52.6 %) | 36 of 38 = 94.7 % [82.7, 98.5] | 19 of 20 / 17 of 18 | ≥ 85.2 % | pass |
| | GNINA | 62 of 62 | 40 of 62 (64.5 %) | 61 of 62 = 98.4 % [91.4, 99.7] | 39 of 40 / 22 of 22 | ≥ 86.8 % | pass |

Published classical engines on the same sets (RC): Astex, AutoDock Vina 49 of 85 correct, 84 of 85 pass; GOLD 57 of 85 correct, 82 of 85 pass. PoseBusters Benchmark (308), Vina 184 of 308 correct,
300 of 308 pass; GOLD 179 of 308 correct, 288 of 308 pass.

What it shows, and what it does not:

- Both engines' pass rates sit at or above the lower edge of the published classical range, so the first link of the combined workflow (these engines, Ligandry's preparation and conversion, then the checks)
  behaves as the paper's classical engines did. This answers, for these two engines and these sets only, the gap named in section 4.2 (no verified source for the validity of their poses).
- **The checks again say almost nothing about correctness for a classical-lineage engine**: the pass rate among incorrect poses is as high as among correct ones (24 of 24, 17 of 18, 28 of 28, 22 of 22 against 31 of 32, 19 of 20, 57 of 57, 39 of 40).
  Of the four poses that failed a check across both sets, three were within 2 Å of the crystal pose (1GKC_NFH 1.70 Å, 7PL1_SFG 1.16 Å, 7ULC_56B 1.57 Å); one was not (7THI_PGA, 6.42 Å). A flag is weak evidence of a wrong pose, as section 1 says.
- The 308 result is a deterministic fifth (62 complexes), so its intervals are wide; the Astex set is complete. It does not test Boltz-2 or DynamicBind.
- **A finding about the product, not about validity: AutoDock-GPU received no pose for 29 of 85 Astex complexes (21 `mk_prepare_receptor.py` failures, 8 `pdb2pqr` failures) and for 24 of 62 in the subset (23 `mk_prepare_receptor.py`, 1 unfinished DLG)**,
  even after Ligandry's own receptor cleaning. GNINA, which reads the cleaned PDB directly, prepared every one. The recurring Meeko message is "No template matched for residue" (seen on a C-terminal histidine carrying its `OXT` in 1G9V, and with "excess inter-residue bond" lines in 1GPK; I did not trace the other cases);
  the failing ids are in `results/bench_engines_*.jsonl`. This limits how many crystal structures the AutoDock-GPU path can take unaided and deserves its own investigation. The benchmark cannot say whether the guided screen flow, which asks the user about gaps and hetero groups, would have prepared them.

To repeat it (about 25 s per complex with the engines installed here):

```bash
LIGANDRY_VALIDITY_PYTHON=/path/to/python-with-posebusters .venv/bin/python docs/design/upgrade-validity/bench_engines.py --bench /path/to/bench --out results.jsonl
```

```bash
python3 -I docs/design/upgrade-validity/bench_engines_summary.py results.jsonl --set astex85
```

