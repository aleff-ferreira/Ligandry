# Ligandry pipeline assimilation — updated checkout, 2026-10-26

This supersedes the implementation inventory and test baseline in [the earlier handoff](DEVELOPMENT_HANDOFF_2026-10-26.md). It is a development map of the updated working tree, not a release certification. It separates binding requirements, observed implementation, executed checks, and static findings. No production-code fixes were made during this review.

## Checkout, authority, and evidence

- Workdir: `/home/aleff/vs/Ligandry`; Windows/WSL: `\\wsl.localhost\Ubuntu\home\aleff\vs\Ligandry`.
- Branch: `wip/previous-session-snapshot`; HEAD: `5a3a609`. Much of the implementation remains uncommitted. Preserve the working tree; this review did not commit, push, switch branches, install components, or launch a real screening campaign.
- [UX_SPEC.md](UX_SPEC.md) and [API_CONTRACT.md](API_CONTRACT.md) define the intended behavior. Historical statements inside them about absent modules or previous defects are not a current source inventory.
- [PLAN.md](PLAN.md), [backend integration notes](design/INTEGRATION_NOTES.md), [web integration notes](../apps/web/INTEGRATION_NOTES.md), [PINS.md](../apps/web/PINS.md), and the research notes under `design/notes/` explain the design and evidence. Research measurements from one host are not universal engine guarantees.
- [PIPELINE_RULE_INDEX.md](PIPELINE_RULE_INDEX.md) indexes **272** named requirements, acceptance criteria, states, fixtures, and owner decisions, plus the API contract sections. It includes all 12 laws, 16 FX requirements, 15 molecular invariants, 14 interface rules, 11 installer principles, 10 security requirements, 22 honesty tests, 76 AC criteria, 48 installer states, 14 host fixtures, 20 design resolutions, and 14 owner decisions.
- The separate **22-row degrees-of-freedom matrix** in UX_SPEC §5.2 remains the checklist for what must be visible, changeable, and recorded. A populated screen or capability flag is not proof of completing that checklist.

Evidence vocabulary in this document: **executed** means a command or isolated helper check ran in this review; **static** means a concrete code path was inspected; **required** means a specification obligation that should not be mistaken for implemented behavior.

## The product model to preserve

The owner's directives are a usable Ubuntu/WSL installation and screening journey without outside documentation, and full scientific control with no silent rigid-body docking. Ligandry coordinates several different docking and co-folding models; it must explain their differences instead of implying that every engine performs the same experiment.

The intended lifecycle is:

```mermaid
flowchart LR
    H[Host facts and components] --> I[Reviewed install plan]
    I --> V[Verified tools]
    T[Target and pocket] --> D[Editable draft]
    M[Molecule set and selection] --> D
    V --> D
    D --> P[Plan, audits and Decisions]
    P --> G[Start gate and sealed inputs]
    G --> E[Preparation, maps and engines]
    E --> R[Results, observed facts and receipts]
    R --> X[Comparison, Record and exports]
    X --> D
```

The browser owns navigation and temporary interaction state. The server owns scientific defaults, validity, limits, counts, estimates, Decisions, and the Sentence describing the experiment. A draft is editable; a reviewed Plan identifies the inputs and effective choices; a run executes those choices; its Record adds observations and provenance. Changing the science after Start requires a new draft or an explicitly reviewed re-preparation path.

## Non-negotiable cross-cutting rules

| Concern | Rule to retain when developing |
|---|---|
| Review | Show a complete Plan before starting a screen, installation, or cleanup. Execute the reviewed object. |
| Decisions | Choices that change the science require explicit answers with consequences; no risky preselection. Required open Decisions block Start on the server. Named Policies are visible, recorded answers, not hidden defaults. |
| Numbers | Use the eight Figure states: value, zero, estimated, missing, not applicable, nonfinite, pending, failed. Preserve units, direction, uncertainty, and provenance. No blank or silently fabricated values. |
| Evidence | Distinguish measured, derived, estimated, engine-documented, and unverified facts. Do not convert an absent engine report into confirmation. |
| Reproducibility | Record concrete seeds, selected molecules, source/prepared hashes, tool versions, effective parameters, input formats, commands, acknowledgements, and Decisions. |
| User control | No silent target, library, map, pose, or chemistry substitution. No telemetry, unlisted network action, automatic chemistry repair, or rigid fallback. |
| Presentation | Guided/Workbench change control density, not scientific facts. Flexibility remains visible. Colour always has a word/glyph counterpart; reduced motion and keyboard access remain functional. |
| Unsupported work | Capability flags must describe working end-to-end behavior. Explain disabled controls. Keep unverified engine claims visibly unverified. |
| Copy and types | Python message catalogues are the source; web copies and API declarations are generated. Do not create a second scientific rule or copy catalogue in a page. |

## 1. Platform, installer, security, and storage

Module paths in the stage descriptions below are relative to `ligandry/` unless they start with `apps/` or `packages/`.

Primary modules: `cli.py`, `system.py`, `components.py`, `components/*.toml`, `installer/plan.py`, `installer/preflight.py`, `installer/engine.py`, `installer/jobs.py`, `installer/steps.py`, `installer/state.py`, `installer/download.py`, `installer/storage.py`, `runtime.py`, `paths.py`, `settings.py`, `api/install.py`, `api/session.py`, `api/capabilities.py`, and `api/jobs.py`. Repository `install.sh` owns bootstrap/distribution.

The platform detects host facts and preflight conditions, rates components against the machine, constructs an install plan, then executes component steps through a detached job with persisted state and events. Component manifests describe dependencies, installation steps, source/build choices, expected sizes, host constraints, and verification. Repair and cancellation must preserve independent completed work and all user data.

The binding installer principles are distinct from the chemistry invariants: **I-1–I-11** require no sudo, review before download, byte/disk accounting with margin, common terminal/browser events, detached recoverable jobs, real verification before claiming installation, failure isolation, measured host facts, reversibility, selected components only, and ownership-safe cleanup. S00–S47 specify compatibility and recovery; HF01–HF14 simulate those branches. Simulated success is not a real-machine compatibility result.

P01–P17 cover platform, glibc, WSL, paths/filesystems, space, CPU/RAM, download tools, network, GitHub access, private tool bootstrap, prerequisites, GPU/OpenCL, environment contamination, and permissions. State uses atomic replacement/backup, a PID-owned lock, and a journal; downloads use partial files, checksums and retry. Disk-full pauses rather than discarding completed work. The updated install event stream closes when paused, which avoids the old buffered-stream test hang but still needs scrutiny against nonterminal reconnect semantics. The bootstrap's default release URL still contains `OWNER`, so distribution readiness is separate from local-checkout usability.

Ubuntu 20.04/22.04/24.04 and WSL2 are the intended scope, x86_64 first. Newer Ubuntu, aarch64, driver, GPU-generation, filesystem, proxy, offline, and low-resource paths carry their own constraints and evidence labels. The source-build path and installed limits must come from the detected build. A version command alone is not an engine self-test. Offline bundle behavior remains capability-disabled.

Security uses loopback defaults, a one-time fragment token exchanged for an HttpOnly/SameSite session cookie, Host/Origin guards, JSON/upload content rules, and no CORS allowance. Session/link handling, sign-out, persistent sessions, and optional LAN access have separate rules. The simulator is excluded from distribution packaging. `GET /api/messages` is now correctly exempt from session authentication.

Storage intends a software prefix separate from user data. This migration is **incomplete**: targets/settings use the data path, while runs, libraries, plans, and records still have `get_home()` storage paths. Any uninstall, migration, repair, or cache work must account for this split and the historical prefix holding user data.

## 2. Molecule intake, sets, selection, and peptides

Primary modules: `library.py`, `libstore.py`, `peptides.py`, `seq.py`, `api/libraries.py`, `prep/depict.py`, `prep/depict_worker.py`, `prep/ligands.py`, `prep/meeko_worker.py`, and `plan/plan.py`.

Intake creates persistent molecule-set entries and preserves per-entry failures, input provenance, and selection information. It supports chemical structure/text inputs, peptide inputs and archives; CSV/gzip intake is now advertised. Archive boundaries, filenames, input size, duplicate identifiers, unsupported chemistry, and malformed records must remain explicit. Molecules are not silently discarded to make a library appear successful.

Salts/fragments, stereochemistry, supplied coordinates, and supplied PDBQT files are scientific choices. Ligand protonation and tautomers are taken as written; the product must state what it does not enumerate. Peptide generation and filtering must keep sequence, generated structure, exclusions, and reproducible selection visible.

Selections can be whole sets, named subsets, queries, or seeded samples. Controls and hit margins are experiment metadata, not arbitrary score thresholds invented by a page. A sampled audit requires a visible policy for the unaudited remainder; no preselected skip-or-rigid fallback is allowed.

Static gaps to remember: largest-fragment selection updates SMILES without consistently replacing source structure files; preparation prefers those files when present. Named/query selection paths do not apply the same rejected-salt guard as all/random selection paths. The execution input must match the approved chemical choice.

Peptide fragmentation defaults to lengths 3–9 and step 1, deduplicates exact sequences, and retains 1-based source positions. Mass and simple charge estimates are not a protonation model. Sequence extraction uses observed residues, with no reconstruction of unresolved regions. Chemical validation uses a separate RDKit worker; a fallback syntax check must not be labelled chemical validation.

## 3. Target preparation and pocket geometry

Primary modules: `targets.py`, `prep/receptor_analysis.py`, `prep/receptor.py`, `pocket.py`, `prep/grid.py`, `api/receptors.py`, and `plan/plan.py`.

Target intake separates original, analysed, cleaned, and prepared structures. It reports chains, waters, additives, hetero groups, nonstandard residues, alternate locations, hydrogens, sequence, and structural issues. Water and the specified crystallisation additives default to removal; other hetero groups require a Keep/Remove Decision. Chain, altloc, protonation/pH, histidine, cofactor, and residue choices must propagate to the actual prepared target and Record.

The pocket has **no default scientific box**. Numeric, reference-ligand, residue, whole-protein, and suggested-pocket workflows must resolve to explicit centre/size/spacing values and engine-specific grid geometry. Suggest/check/scan endpoints exist; a suggested geometric pocket is not a validated biological binding site. AutoGrid map geometry, atom types, receptor identity, and cache keys must agree before reuse.

`receptor_flex` and `receptor_keep_hetero` remain false. Classical docking must state that the receptor is rigid; flexible-residue parameters must be refused until maps and moved receptor coordinates work end to end. Cofactor preservation must not be advertised as verified.

Static limitations: supplied receptor PDBQT is copied as-is despite target choices; protonation paths use `--drop-water`, so Keep waters is not reliably preserved when hydrogens are added. Nonstandard-residue handling largely renames residues, with a special MSE atom conversion, rather than reconstructing arbitrary chemistry. The plan's full pocket check is not integrated (`box_check=None`). The saved-target resolver can pair the cleaned-file path with the original upload hash, producing another potential false-stale path beyond the inline-input bug that was fixed.

## 4. Drafts, Plans, Decisions, audits, and the start gate

Primary modules: `plan/models.py`, `plan/store.py`, `plan/plan.py`, `plan/planner.py`, `plan/gate.py`, `plan/decisions.py`, `plan/policies.py`, `plan/limits.py`, `plan/presets.py`, `plan/sentence.py`, `plan/audit.py`, `api/drafts.py`, and `api/plan.py`.

Drafts use server persistence, ETags/If-Match, merge patch, validation, and read-only status after Start. Plans combine resolved inputs, selections, engine parameters, seed choices, audits, notices, Decisions, estimates, commands, reuse information, and the Sentence. Private paths are kept separately from public responses. The ledger records each molecule's preparation state and each engine's interpretation of it.

Preparation/auditing may be full or sampled and may run asynchronously. A Plan can be incomplete, auditing, blocked, or ready. Decision answers and Policies affect the effective execution set and per-engine cells. A freeze-to-fit proposal is not itself a resolving answer: the approved changed preparation must actually fit.

The shared gate is intended to reject open Decisions, missing acknowledgements, changed inputs, incomplete/failed audits, invalid Plans, and unhealthy engines, then return the exact execution configuration and audits. **Current callers do not yet uniformly use that contract.** `api/runs.py` retains a local legacy gate/config translation, the shared legacy gate uses `strict=False`, and restart launches from stored configuration without the full hash/Decision/audit check. The legacy no-prepared-file path can bypass preparation auditing altogether.

The updated inline-molecule path no longer invents a missing library document when checking staleness. The refusal response now includes a cause. These fixes do not establish that every source path and restart path is correct.

### Flexibility accounting and control

- Default mode is flexible. Meeko chemistry rules, custom rules, per-molecule overrides, and explicit frozen bonds have recorded precedence and reasons. A preparation error remains a visible error.
- RDKit-strict rotors, Meeko TORSDOF, and written PDBQT BRANCH count are different facts. **Written BRANCH count is the operational free-bond count.** Macrocycles can make TORSDOF differ; preserve both and explain why.
- The audit comes from the same Meeko setup that writes the file, with parse-back verification. Every bond is accounted for and every reduced rotor has a reason. Tool versions, source hash, seed, and effective settings contribute to reuse identity; filename equality is insufficient.
- Rigid body needs an explicit acknowledgement containing `ack`, time, molecule count, text version, and optional reason. It must remain stamped on the run, rows, Record, and exports. Naturally rigid chemistry and chosen rigid-body docking are different states.
- Limits are build-specific, sourced and dated, and checked before launch and against engine output. Do not move host-observed values into frontend constants.
- Engine inability to honour requested freedom produces a per-molecule/per-engine Decision. The answer either explicitly accepts the stated change or excludes that pair.
- GNINA normally reads SDF; its count is estimated because it does not report a matching count. Nondefault flexibility should select audited PDBQT. Macrocycle glue types and fixed-ring behavior require explicit treatment. Never label an estimate as engine-confirmed.
- Frozen-bond verification is a post-run measurement; unsupported pose formats must say not measured. `ENGINE_DISAGREES` and `FROZEN_MOVED` invalidate ranking eligibility while preserving evidence and the raw score.
- The 22 degrees of freedom include conformers, ligand charge state, target choices, box, engine effort/parameters, seeds/replicates, device, input format, consensus, controls, selection, versions, Policies, and alignment/privacy choices, in addition to bond freedom.

Current default auditing is full through 2,000 molecules, otherwise a stratified 500-molecule sample with a recorded seed. Those are server defaults, not constants to copy into pages. The model uses one starting conformer and does not provide general protonation, tautomer, stereoisomer, E/Z, ring-chair, sugar-pucker, or proline-pucker ensembles. The user-facing “not sampled” facts remain part of the experiment.

Static Plan gaps include ignored `flexibility.gnina_input` unless an engine input override is supplied, incomplete conformer method/rebuild propagation, the custom-flexibility decision path being bypassed for engines that consume only SMILES, empty engine-rule results, and deferred disk/GPU checks. Capability flags and populated model fields are not proof that those values influence execution.

## 5. Preparation, maps, engine execution, and recovery

Primary modules: `prep/stage.py`, `prep/ligands.py`, `prep/grid.py`, `runner.py`, `runstore.py`, `runtime.py`, `backends/`, `engines/`, `dlg.py`, `api/runs.py`, `api/runstate.py`, and `api/events.py`.

The campaign stages receptor/ligand files and maps, schedules per-engine work, persists per-molecule results and progress, parses engine outputs, and reconciles run status. Prepared artifacts should only be adopted when their hashes/options match. Failed preparations and skipped pairs remain visible in the funnel. Engine-reported stop reasons, torsion counts, seeds, timings, and convergence evidence must survive parsing.

Engines execute serially; individual-engine work can parallelize molecules or use batches. Active campaigns are daemon threads within the server process, unlike detached installer workers. A lost server process leaves persisted evidence and is reconciled as interrupted, not silently continued. SQLite result identity is run/molecule/engine, without a replicate dimension; only the first planned seed currently executes, and `replicate_runs` remains false. Prepared-file adoption and map caching are not equivalent to full byte-integrity checks: some reuse paths check options/counts or metadata existence without revalidating every artifact.

| Engine | Execution/scientific distinctions to preserve |
|---|---|
| AutoDock-GPU | Prepared PDBQT and AutoGrid maps; docking search and DLG observations; separate BRANCH count, TORSDOF/torsional term, evaluation-cap and convergence facts. The installed build determines limits. |
| GNINA | SDF or audited PDBQT according to effective choices; Vina-style energy and CNN outputs have different units/directions; pose-choice criterion and input format must be recorded. Default SDF freedom is estimated. |
| Vina-GPU | Prepared PDBQT and box/search configuration; this host's broader capability claims remain unverified. |
| Boltz-2 | Prediction/co-folding rather than classical boxed docking; sequence/ligand input, alignment/network choice, affinity/probability outputs, and prediction coordinate frame need distinct treatment. |
| DynamicBind | Ligand/protein prediction with receptor motion controlled by its own setting; predicted affinity and confidence are not classical docking energy. Host/build claims remain unverified. |

Stop keeps completed/partial evidence; pause and resume must accurately describe what current workers do. Restart must not silently change options, regenerate an unreviewed seed, or adopt stale preparation. Events carry replay identity/epoch and are reconciled with persisted snapshots; reconnecting should not invent completion. Selective retry must rerun only the selected failure set.

Static recovery limitations include restart bypassing the full gate, selective retry retaining other failed rows that the campaign also considers pending, and pause being cooperative rather than a barrier across all active engine workers. Remote adapters exist, but `remote_backends` remains false; do not offer them as a finished browser workflow.

## 6. Results, scores, poses, comparison, and consensus

Primary modules: `results.py`, `consensus.py`, `poses.py`, `pose_worker.py`, `report.py`, `api/results.py`, `api/poses.py`, and result/compare routes in `api/runs.py`.

Results shape raw observations into states, engine columns, per-molecule rows, flexibility metadata, failures, aggregates, and provenance. Missing or failed cells do not become zero. Main score and extra scores keep their own units and direction: classical energies are lower-is-better; GNINA CNN affinity and DynamicBind pKd/confidence are higher-is-better; Boltz affinity and probability must remain distinguishable.

Consensus uses explicit terms, weights, normalization, directions, and complete/incomplete status. Compatibility recipes retain their historical formula with a visible reason. Scores from different flexibility fingerprints must be grouped rather than jointly ranked. Comparison must use the selected engines' actual rankings and compatible experiment settings.

Pose identity is strict: an unknown pose is a 404, not a fallback molecule. Structure formats, hydrogen handling, atom maps, receptor frame, score ownership, and energy availability remain explicit. Distance contacts are not typed chemical interactions. Prediction-frame coordinates cannot be combined with the original receptor without a valid transform.

Current static gaps: fingerprint counts are reported while the ranking calculation still combines the full table; Boltz score presentation/aggregation can assume probability direction even when the adapter returns affinity; compare can use the main-engine rank despite another selected axis. Boltz poses explicitly lack superposition, but contacts/complex export paths can still use the original receptor. SDF hydrogen removal is not consistently honoured.

GNINA's parser chooses the best energy pose correctly, but a generic result-cell pose ID can still default to pose 1 while that score belongs to another SDF entry. Pose RMSD is a file-order coordinate comparison without alignment/symmetry matching, and in-box checks use the centroid rather than complete containment. Existing pose-conversion caches can survive replaced docking output. These boundaries matter before adding scientific conclusions to viewer labels.

Executed helper checks found that NaN can enter consensus as a complete row and receive a finite normalized score, and that neither `boltz_docking` nor advertised `boltz2_docking` resolves through `recipe_terms`. These checks did not execute a docking engine or exercise every result endpoint.

## 7. Record, Receipts, reports, and export

Primary modules: `record.py`, `report.py`, `export.py`, `exports.py`, `api/exports.py`, and Record/Receipt routes.

The Record preserves the reviewed Plan, exact choices, preparation/tool provenance, generated methods/citations, observations, acknowledgements, and Decisions. Receipts compare planned claims against observed facts and distinguish confirmed, differs, not verifiable, and not applicable. A result is not confirmed merely because the intended value was copied into its metadata.

Exports may include tables, structures, audits, Record, methods, citations, and scripts. Flexibility mode/count/reasons/options hash/input basis and invalidity must travel with scores in every applicable output. Export selection and the consensus actually used must be preserved. Export scripts must reproduce edited settings and pass the same audit and limits rules.

Static limitations: top-level `effective_seeds` in the Record is populated from requested/generated metadata, while reported seeds live separately in observations. Scripts remain centred on AutoDock-GPU with a GNINA addition; Vina-GPU, Boltz-2, and DynamicBind do not have complete generated execution paths. Some GNINA parameter and per-ligand file choices are not reproduced. Export selection does not consistently use saved consensus.

Component binary hashes/lock data in the Record are not fully populated, and the result hash does not cover every coordinate or extra score. A Receipt's claimed scope must match what it actually checked; version/seed/command observations are partial for some engines. Do not describe the current Record as sufficient for byte-identical replay.

An executed helper check confirmed that adding the current export metadata to a sealed Record changes `hash_of(record)` while the exported `record_hash` stays unchanged. The archive construction path was inspected; this was not an end-to-end downloaded-archive verification.

## 8. Browser implementation and API integration

Primary areas: `apps/web/src/app`, `routes`, `features`, `entities`, `shared/api`, `shared/ui`, `shared/shell`, `shared/viewer`, the fake API/fixtures, and `packages/api-client`.

The frontend uses pinned React/TypeScript/Vite, TanStack Router/Query/Table, shared formatting/messages, generated route/type artifacts, tokenized themes, and reusable Figure/Decision/flexibility components. The new checkout replaces the former placeholder pages with substantial screen components. Shell, component, mock-route, and design checks pass.

**The principal remaining integration gap is the real wizard flow.** Target, pocket, molecule, engine and flexibility controls use local state and example defaults; those edits are not persisted into the server draft or recomputed through `POST /api/plan`. Review selects `drafts[0]` and falls back to `pln-example`, then can start that stored Plan. Its Decision options are rendered as list items rather than answer mutations. A user-visible edited form is therefore not sufficient evidence of the experiment that will run.

Related static findings:

- `NewPocketPage` requests `tgt-tr` and has hardcoded example coordinates; engine selection defaults to AutoDock-GPU/GNINA with seed 8415. These conflict with server-owned defaults and explicit pocket selection.
- `RigidAcknowledgement` lacks the required molecule count in its acknowledgement object and the specified comparison checkbox; the current flexibility screen discards the object into a boolean.
- Setup begins with hardcoded component IDs, including `prep-tools`, which is not a component catalogue ID. Review sets `use_own_micromamba=false` despite executor bootstrap behavior; install can fall back to `inst01`. The reviewed choices and executed install need an integration pass.
- `ResultsPage` requests results without paging parameters, which invokes the real API's legacy shape, but expects a paged `{columns, rows, total}` object. Even the paged backend uses `row.engines`, while the page expects `row.scores`. Fake responses mask this mismatch.
- RunLive lacks the stream/poll updates needed for its live display. Compare hardcodes example run IDs. Export submits an empty request and does not complete job/download handling.

The code-generated TypeScript file is current **relative to its saved OpenAPI snapshot**. The actual application and saved snapshot differ: normalized path/method comparison found 141 operations in each, with session introspection/link minting only in the live app, and `PATCH /api/runs/{id}/decisions` plus `POST /api/home/attention/{id}/snooze` only in the snapshot. Schema objects also differ. The generator's live check compares path names only; it is not full response-schema conformance.

Across API work, retain structured error code/title/cause/effect/actions, UTC timestamps, explicit units/null states, cursor context, ETag conflicts, job identity, capability checks, and the epoch/sequence/reset/end event protocol. Snapshot data is authoritative; the browser should use one scoped stream, recover by refetch, and avoid optimistic scientific truth. Lists need server paging/filtering and bounded rendering. The infrastructure exists, but several new pages do not consume it.

## 9. Verification of this updated checkout

All logs and scratch artifacts are under `/tmp/ligandry-pipeline-review/`. These are local review evidence and may be cleaned by the operating system; the conclusions and reproduction commands are preserved here.

| Check | Executed result | Boundary |
|---|---|---|
| Python suite excluding `tests/test_e2e_real.py` | **421 passed, 1 failed**, 198.11 s | Includes installer tests and real-tool smoke cases; excludes the dedicated full-campaign e2e file. |
| Real-tool cases within that suite | Passed | Receptor fragment and thesis-protein preparation, AutoGrid maps, AutoDock-GPU limit/N+1 probes, and registered engine self-tests; JUnit records these as passed, not skipped. |
| Focused draft-file rerun | **4 passed** | The suite failure was newest-first ordering. Second-resolution timestamps and mtime ties make ordering unstable; rerun success does not erase the failure. |
| Frontend unit tests | **45 passed**, 6 files | Vitest. |
| Browser suite | **52 passed**, 49 s | Mock, reduced-motion, forced-colours, light, and gallery projects; fresh temporary production build. No real-backend wizard proof. |
| TypeScript, ESLint, CSS lint | Passed | ESLint emits boundary-plugin deprecation warnings. |
| Message/schema generation checks | Passed | Against saved source catalogues/OpenAPI snapshot; see live drift above. |
| Contrast, palette, glyph, license checks | Passed | 288 production packages checked; these do not replace manual accessibility. |
| Production build | Passed | Output only in `/tmp/ligandry-pipeline-review/web-build`; shipped `ligandry/web` was not rebuilt by this review. |
| Configured size limits | Passed | Shell JS 236.38 kB gzip; lazy route group 44.9 kB; CSS 9.57 kB; fonts within configured limits. |
| Grouped Decision helper | **75 affected → only 50 skipped**, 25 still need choice | `decisions._names` truncates to 50; `_apply_cells` uses that display list operationally. No engines launched. |
| Consensus/Record helpers | NaN accepted as complete; Boltz recipes unresolved; exported Record hash mismatch | Small isolated checks, not full scientific workflows. |

The Python failure was `test_list_put_delete_and_the_started_draft_is_read_only` in `tests/test_drafts.py:58`: expected `b,a`, observed `a,b`. `plan/store.py:39` removes timestamp microseconds; API sorting uses that timestamp and relies on store mtime order for ties. A deterministic tie-break/order key is needed.

Reproduce the main backend scope from the repository with:

```sh
.venv/bin/python -m pytest -q --ignore=tests/test_e2e_real.py --tb=short
```

The browser run used the five mock/gallery projects, two workers, isolated ports 18001/15173, and a scratch Playwright config pointing to the fresh temporary build. No production installation or real campaign was used as disposable test data.

Not established here: a separate full screening campaign, scientific calibration, docking quality of GNINA SDF versus PDBQT, every supported host/driver, real offline bundles, an actual end-to-end browser-to-server screening journey, every acceptance/HT requirement, manual NVDA/Narrator/Orca access, 100,000-row interaction performance, or the usability gates. Passing the real-tool smoke cases does not establish those broader claims. The release requirements in UX_SPEC §13.9 remain binding.

## 10. Continuation priorities and change ownership

1. **Join the real wizard to persisted drafts and Plans.** Carry the actual draft ID through every step, save with ETags, recompute the Plan, implement Decision answers and acknowledgement payloads, and start only the reviewed Plan. Integrate against the actual API rather than fake-only row shapes.
2. **Make approval and execution agree.** Unify Plan/legacy/CLI/restart/script gating; correct original/cleaned/prepared hash identities; preserve explicit input formats, conformer choices, skips, seeds, and acknowledgements. Fix the 50-name Decision truncation before broad library use.
3. **Protect scientific result meaning.** Enforce flexibility-grouped ranking, finite-only consensus inputs, engine-specific score direction, selected-engine comparison ranks, and coordinate-frame guards for contacts/complexes.
4. **Close provenance and reproducibility gaps.** Distinguish requested and observed seeds, preserve a valid Record hash in exports, reproduce all selected engine parameters/input formats, and honour saved ranking/selection.
5. **Finish installer/storage integration.** Build setup choices from the catalogue, review every bootstrap/download, use real job IDs and controls, and complete the data-prefix separation before cleanup/migration work.
6. **Expand evidence around those actual seams.** Fix the draft ordering flake; add focused real-API browser journeys and contract checks; then execute the specified scientific, host, performance, accessibility, and usability gates. Passing mock screens alone is insufficient.

For a future edit, start in the owning modules listed with each stage, then check the corresponding API contract and rule IDs in the index. Preserve the user's uncommitted work, existing scientific evidence labels, and the installed engine prefix. This review provides the working model for continuing development; it deliberately does not silently fix or bless the gaps it found.

## Review coverage and preservation

Parallel reviews covered chemistry/planning, execution/results/provenance, and platform/installer/frontend. Core preparation/planning, engine adapters, runner/store, result/pose/Record/export paths were read in depth; all 33 frontend Page components were inspected, with the newly implemented pages read in full. Some large API model/helper regions and test bodies were inventoried or read selectively rather than line by line. Existing research notebooks were used as dated context, not independently rerun scientific experiments.

Detailed review notes and coverage boundaries remain in `/tmp/ligandry-pipeline-review/{chemistry,execution,platform}.md`; command evidence includes `pytest.xml`, `pytest.log`, `browser.log`, `focused-probes.json`, `api-comparison.json`, and `inventory-diff.json`. The substantive rules, baseline, and continuation risks are preserved in this document and the requirement index.

The initial 504-file source/document inventory was checked by SHA-256 at the end. Among those existing files, only the earlier handoff changed, to point here. The two new files are this document and the rule index. Application source stayed unchanged; the temporary build was outside the repository. Relative documentation links resolve and `git diff --check` passed.
