# Development handoff — 2026-10-26

Update: the later [pipeline assimilation](PIPELINE_ASSIMILATION_2026-10-26.md) and [requirement index](PIPELINE_RULE_INDEX.md) supersede the implementation inventory and test baseline below. This file retains the earlier review as history.

This is a map of the working checkout and a freshly measured baseline for continuing development. It records an assimilation pass, not a completed implementation or release review. Production code was not changed during this pass.

## Checkout and sources of truth

- Workdir: `/home/aleff/vs/Ligandry` (Ubuntu WSL); Windows: `\\wsl.localhost\Ubuntu\home\aleff\vs\Ligandry`.
- Package: `ligandry`, version `0.1.0`.
- Branch: `wip/previous-session-snapshot`, HEAD `5a3a609`. `main` is `687c01a`.
- Before this document was added, `git status --porcelain` contained 98 modified tracked files and 74 untracked entries (some entries are whole directories). Much of the current product exists only in the working tree. Preserve it.
- The previous [resume brief](design/RESUME_BRIEF_2026-10-25.md) explicitly says not to commit, push, or switch branches. No such action was taken.
- [API_CONTRACT.md](API_CONTRACT.md) and [UX_SPEC.md](UX_SPEC.md) define the intended behavior. Their descriptions of what existed when they were written are historical, not a current implementation inventory.
- [PLAN.md](PLAN.md) gives the broader vision. UX_SPEC section 12 gives the current M0–M6 build order.
- [Backend integration notes](design/INTEGRATION_NOTES.md), [web integration notes](../apps/web/INTEGRATION_NOTES.md), and [PINS.md](../apps/web/PINS.md) contain useful history. Some listed defects are already fixed; verify before acting.
- The first-edition research notes under `docs/design/notes/` are the evidence the specifications cite. The second editions are parked separately under `docs/design/second-edition-2026-10-25/`.

The local-agents workflow was attempted, but its API remained unreachable after the prescribed tunnel restart. No local-model output contributed to this assessment.

## Product rules to preserve

Ligandry combines molecular docking and co-folding engines behind a modular Ubuntu/WSL installer and a browser interface. The two owner directives are an interface usable without outside documentation, including installation, and full scientific control without silently docking flexible molecules as rigid bodies.

Consequences for implementation:

1. The server computes scientific validity, defaults, limits, estimates, and Decisions; the browser renders them. `POST /api/plan` is intended to be the one authority.
2. A scientific choice must be explicit, recorded, and included in the sealed Record. Required unanswered Decisions block Start.
3. The flexibility audit must describe the same Meeko preparation that writes the PDBQT. Count written `BRANCH` records; do not substitute `TORSDOF` or an RDKit estimate for that count.
4. Preparation failure must remain a failure. No rigid fallback, silent trimming, map substitution, or automatic chemistry repair.
5. Preserve score units, direction, missing-value states, and provenance. Missing, zero, invalid, pending, and not applicable have different meanings. Engine-confirmed facts and estimates must remain distinguishable.
6. Seeds are concrete and recorded; approval seals the Plan; observations and Receipts record what actually happened.
7. User-visible messages originate in `ligandry/messages/*.json`. `apps/web/messages/*.json` is generated; never maintain a second hand-edited copy.
8. Capability flags describe working functionality. Unsupported controls explain why they are unavailable. A passing mock screen is not proof of working backend integration.
9. Use temporary prefixes/data folders for tests. The installed engines under `~/.ligandry` are not a disposable test installation.

## Architecture and entry points

The source inventory was approximately 38,000 Python lines in `ligandry/`, 9,100 TypeScript/TSX lines in the web source (including generated source), and 8,200 Python test lines.

| Area | Main files | Responsibility |
|---|---|---|
| Distribution and launcher | `install.sh`, `pyproject.toml`, `ligandry/cli.py` | Bootstrap, component commands, foreground `serve`, detached `setup`/`open`, server registration and `stop` |
| Host and components | `ligandry/system.py`, `components.py`, `components/*.toml` | Hardware facts, compatibility, dependencies, install steps, engine-specific environments |
| Installer | `ligandry/installer/{plan,engine,state,jobs,cli,steps,download,preflight}.py` | Reviewable plan and hash, execution, locks, journal, recovery, detached jobs, controls |
| HTTP composition | `ligandry/api/app.py`, `session.py`, `errors.py`, `problem.py` | Router discovery/order, session/Host/Origin guard, error envelope, SPA hosting |
| General jobs and streams | `ligandry/api/jobs.py`, `events.py` | Cooperative thread jobs, snapshots, event rings/journals, replay and framing |
| Targets and boxes | `ligandry/api/receptors.py`, `targets.py`, `pocket.py`, `prep/receptor_analysis.py` | Intake, choices, cleaning/preparation, structures, box suggestions/checks, geometric pocket scan |
| Molecule sets | `ligandry/api/libraries.py`, `library.py`, `libstore.py`, `peptides.py` | Format intake, safe archives, validation, selections, paging/filtering, depictions, peptide windows |
| Drafts and Plans | `ligandry/api/{drafts,plan}.py`, `plan/{models,plan,audit,gate,planner,store,decisions,policies}.py` | ETags, effective settings, audits, Decisions, policies, readiness, run configuration |
| Preparation | `ligandry/prep/{stage,ligands,meeko_worker,receptor,grid}.py` | Per-engine input selection, isolated chemistry worker, audited structures, receptor prep, cached AutoGrid maps |
| Engines and execution | `ligandry/engines/*`, `runner.py`, `backends/*` | Engine interface/adapters, commands and parsers, batching/workers, cancellation, progress and resume |
| Run persistence/API | `ligandry/runstore.py`, `api/{runs,runstate,results}.py` | SQLite run/result state, lifecycle, ledger, ranking, snapshots and SSE |
| Scientific outputs | `ligandry/{results,consensus,poses,record,report,exports,export}.py` | Figures and ranking, pose extraction, Record/Receipts, reports/ZIP exports, standalone Bash/SLURM scripts |
| Web | `apps/web/src/{app,routes,features,shared,entities}`, `packages/api-client` | React shell and pages, typed client, common UI, routing, server-state queries |

### Screening path

1. A target and molecule set are imported through their APIs, or supplied through the legacy run body. Drafts capture target, pocket, molecules, engines, flexibility, and decisions.
2. `plan.plan.compute_plan(Draft, PlanContext)` resolves inputs, effective settings, concrete seeds, engine limits and file choices. `plan.audit` coordinates preparation/audit work. The result includes a public Plan, a per-molecule ledger, and private paths/input data.
3. `PlanStore` saves those documents and the originating draft. `plan.gate.check_startable` can accept a stored plan, a plan document, or a legacy request. `plan.planner.run_config` translates the approved facts for execution.
4. `api.runs.start_run` currently goes through `_through_gate`, creates the SQLite run, seals a Record, and launches a daemon thread running `Campaign`. **This boundary is incompletely integrated:** it still has its own gate/configuration reconstruction; see the failures below.
5. `Campaign` prepares inputs through `prep.stage`, checks engines, then runs engines sequentially. Within an engine it uses batches or a worker pool as appropriate. It stores per-molecule results and emits progress. Stop preserves completed work where supported; restart skips finished work; abandoned running rows reconcile to `interrupted`.
6. `results`/`consensus` shape and rank stored outputs. `poses` extracts actual engine files. `record.finish` adds observations and hashes; Receipts compare planned facts with engine-reported facts. `exports.py` builds result archives, while singular `export.py` generates standalone pipeline scripts.

The chemistry worker executes in the separate `rdkit-meeko` environment, not the launcher/server environment. The component manifest pins Meeko 0.8.0 and uses Python 3.12 for that environment. Its pure helpers are also imported by server-side code; keep RDKit/Meeko imports out of that pure boundary.

### Installer path

`Catalog` + detected/simulated host -> preflight -> `installer.plan.build_plan` -> user reviews the plan hash -> `api.install` creates a job -> detached `python -m ligandry.installer --job ...` -> `Installer` executes manifest steps.

The prefix's `.install/<id>.jsonl` journal is the durable installer history. Controls are appended to a control file and polled by the detached job. `installer.jobs.state_from_events` reconstructs the API snapshot; the browser is not the job owner. `state.json` uses atomic writes and backup/recovery. The old integration note about never registering engine verifiers is superseded for detached jobs: `installer.cli.build_installer` now calls `_register_verifiers()` for real execution.

### Engine boundaries

| Adapter | Current input/execution behavior | Important distinction |
|---|---|---|
| AutoDock-GPU | PDBQT + AutoGrid maps; batch process | Device indexes start at 1; parse DLG and per-molecule stdout, including errors despite process exit 0 |
| GNINA | SDF preferred; audited PDBQT when flexibility/file choice requires it | Device indexes start at 0; it does not report a torsion count; preserve that uncertainty |
| Vina-GPU | PDBQT receptor and ligands; OpenCL | Adapter exists; research evidence marks it unverified |
| Boltz-2 | SMILES/YAML prediction path | `devices` is a count, not the same selector as an indexed docking GPU |
| DynamicBind | SMILES/CSV batch path | pKd direction differs from docking energy; pose collection is currently false |

`Engine` provides schemas with `x-ligandry` annotations, health, descriptions, limits, evidence, input-file rules, and argument lists. `BatchEngine` extends it for whole-batch execution. Detection is advisory; installed and healthy are different states.

`LocalBackend` owns process groups and cancellation. `SSHBackend` exists as a lower-level implementation using SSH/rsync, but the API's `remote_backends` flag is false and the product flow is not wired. SLURM script export is not a submitted/monitored SLURM backend. Do not treat the larger PLAN.md backend roadmap as shipped functionality.

### Persistence and lifecycle

| Data | Current location/implementation |
|---|---|
| Software | `paths.get_home()` / `LIGANDRY_HOME`, default `~/.ligandry` |
| Intended data root | `paths.get_data()` / `LIGANDRY_DATA`, else legacy-prefix detection or XDG data directory |
| Runs/results | `api.runstate.data_dir()` still returns `get_home()`; `ligandry.db` and `runs/<id>/` |
| Molecule sets | `api.libraries._root()` still uses `get_home()/libraries`; per-set `set.sqlite` plus `library.json` |
| Drafts/plans/audits/policies | `plan.store.data_dir()` still returns `get_home()`; JSON stores and prepared audit files |
| Records | `record.run_dir()` still uses `get_home()/runs` |
| Targets | `targets.root()` uses `get_data()/targets` |
| Settings/session/server registration | The newer data-root path helpers |

The split between software and user data is therefore partial. An explicit `LIGANDRY_DATA` must be included in integration tests when completing the migration.

Generic jobs use `queued|running|finished|failed|cancelled`; run status uses `done`, not generic-job `finished`. Run v2 SSE uses `?v=2`, dotted event names, and epoch/sequence positions; legacy run streaming defaults to v1. Snapshots remain authoritative after reconnect/reset. Generic jobs and campaigns are process-local threads; installer jobs are detached processes.

## Frontend state

- React 18, TypeScript, Vite, Tailwind, Radix, TanStack Router/Query, Zustand, and an `openapi-fetch` client. Exact package pins are in `apps/web/package.json`.
- Production build goes to `ligandry/web/` and is served by FastAPI; installed users do not need Node.
- `app/session.ts` exchanges the URL-fragment token for a cookie and removes the fragment. `shared/api/client.ts` owns errors/headers; `shared/api/sse.ts` is the only EventSource constructor.
- `features` must not import other `features`; shared modules expose their public indexes. Scientific rules belong to Python, not components.
- Of 33 `*Page.tsx` feature files, **29 still render `ScreenPlaceholder`**. Home, Examples, Screens list, and Settings have implementation. Setup/Engines/Doctor, all new-screen steps, flexibility, live run/results, poses, record, comparison, and export still need their feature implementations.
- The route tree, shell, design-system primitives, catalogue, fake API, gallery, and QA infrastructure are substantially present. Mol*, ECharts, the large table wrapper, and the associated feature components are not implemented merely because their dependencies are installed.
- API types are generated from the local `packages/api-client/openapi.json` snapshot, not automatically from the current Python application. A passing typecheck therefore does not prove contract parity.
- A route audit found 142 route registrations and 141 distinct HTTP operations. `GET /api/consensus/presets` is duplicated by `api.results` and `api.engines`.
- After normalizing parameter names, the snapshot declares two absent operations: `PATCH /api/runs/{id}/decisions` and `POST /api/home/attention/{id}/snooze`. The server additionally exposes `GET /api/session` and `POST /api/session/links`.
- `gen-api.mjs --live` currently compares path sets only; it does not validate methods or response-schema equivalence.
- False capability flags include receptor hetero retention/flexibility, box dragging, redock checks, replicate runs, typed contacts, offline bundles, and remote backends. Do not enable them merely to reveal a screen.

## Verification on this checkout

Runtime used: existing `.venv` with Python 3.14.6; Node 22.23.2; npm 10.9.8. No dependencies or engines were installed.

| Check | Observed result |
|---|---|
| Python suite excluding `test_install_api.py` and `test_e2e_real.py` | **372 passed, 13 failed**, 192.22 s |
| Installer API suite excluding the known-hanging disk-full streaming test | **33 passed, 3 failed, 1 deselected**, 29.05 s |
| Disk-full simulation through status polling in a fresh prefix | HF13 + `disk_full`: paused -> resume -> finished/success |
| Web typecheck | Passed |
| ESLint and stylelint | Passed; existing boundaries-configuration deprecation warnings |
| Vitest | **45 passed** |
| Generated messages and API-type freshness | Passed |
| Production Vite build to `/tmp/ligandry-assimilation-web` | Passed; repository's shipped web directory was not overwritten |
| Contrast, palette, glyph coverage, licence checks | Passed |
| Gzip inventory of the temporary build | Shell approximately 251 kB against 260 kB; CSS/fonts within configured budgets |
| Playwright mock, reduced-motion, forced-colors, light, and gallery projects | **52 passed**, 33.8 s, using the fresh temporary production build |

Thus the executed Python tests total **405 passed and 16 failed**. The dedicated two real-engine end-to-end tests were not run. Some included preparation/audit/probe tests do use installed scientific tools with temporary outputs. No fresh complete real-server browser screening journey, release installation, visual-baseline approval, or usability study was performed.

The disk-full test was excluded because its `stream_now()` helper reads an unfinished SSE response through TestClient before it sends resume. The successful polling reproduction means the previous brief's proposed resume defect is **not reproduced** here. Inspect the streaming helper/client buffering before changing the installer engine. This test still needs bounded, trustworthy coverage.

Logs from this pass are in `/tmp/ligandry-assimilation-{pytest,installer,typecheck,vitest,lint,build,playwright}.log`. These are temporary evidence; this document retains the substantive results.

## Verified failures and integration work

| Area | Observed failure or code finding | Where to resume |
|---|---|---|
| Approved Plan -> Run | Six `test_plan.py` failures and one `test_record.py` failure. Inline inputs produce false `PLAN_STALE`; the stale-protein refusal also loses its cause. | `api/runs.py::_plan_door`, `_config_from_plan`, `_through_gate`; `plan/gate.py`, `plan/planner.py` |
| Duplicate plan translation | `compute_plan` saves inline `private['ligands']`, but `_config_from_plan` tries only `_draft_ligands(plan['draft_id'])`. Inline plans can have no draft ID. The shared planner already knows how to translate these inputs. The run API also discards the gate's richer cause/diff and rebuilds them. | Integrate through the shared gate/translator and preserve Decisions, audits, skips, prepared receptor, seeds, and diagnostic details |
| Legacy start gate | Static finding: `_through_gate` calls `api.runs.legacy_gate`, not the full `plan.gate.check_startable(legacy=...)` path. Its checks are narrower than the documented single gate. | Regression coverage for legacy start, export, and restart using the same scientific rules |
| Box snapping | `tests/test_pocket.py::test_snapping_is_reported_and_never_silent` expects `[9.75, 10.5, 9.75]`; code gives `[9.75, 9.75, 9.75]`. | `pocket.snap_size` and the contract's rounding/suggestion rules |
| Export provenance | `test_export_job_previews_then_builds_the_zip` fails on the report's plan-hash metadata (`None` in the expected document). | Trace legacy Record sealing, report/ZIP metadata, and API snapshot consistency |
| Doctor/health expectations | Two tests expect old Unicode doctor glyphs; one requires exactly the old four-field engine-health body. The current contract calls for ASCII marks and additive health fields. | Align `tests/test_runtime.py` with the contract while keeping meaningful behavior assertions |
| Response models | `test_every_new_api_route_has_a_response_model` reports eight newly untyped operations: component remove/repair/bundle; plan events; receptor prepare/pocket scan; storage clean/pick. | Typed response models or explicit streaming/file response metadata, as appropriate |
| Installer checksum simulation | Expected `step.retrying` / `E_CHECKSUM_MISMATCH` event absent. | `tests/test_install_api.py`, `_testing/simulate.py`, installer step/event integration |
| Installer offline case | Test expects job creation; API refuses with preflight `409 E_NET_UNREACHABLE`. Returned cause still contains literal `{n}`. | Resolve intended preflight behavior against the contract; fix catalogue interpolation independently |
| Installer retry case | Test waits for running/paused after retry but sees finished. | Inspect persisted retry result and transition timing before concluding whether this is an implementation defect or a missed transient state |
| Storage split | Runs/libraries/plans/records still use the prefix while targets/settings use the data root. | Migrate callers together with legacy-data preservation; test distinct HOME/DATA |
| Server-path setting | Static finding: libraries imports nonexistent `settings.advanced_setting`, catches the error and permits paths. The real helper is `settings.allow_server_paths`. Legacy run handling does not read the setting. Default remains true. | Complete SEC-8 enforcement before changing the default to false |
| Contract parity | Duplicate consensus route; two absent operations; schema generation checked against a static snapshot. | Choose the contract owner, remove duplication, implement required operations, and validate live methods/shapes |

Do not mechanically change tests to green. Some failures are old expectations; others expose a broken product boundary. The API contract decides the intended behavior.

## Suggested continuation order

1. **Restore the Plan-to-Run boundary.** Use the shared gate and translation, fix inline inputs and stale diagnostics, preserve the audit/Record/Decision data, and close legacy bypasses. Start with `test_plan.py`, `test_record.py`, `test_api_runs.py`, and `test_results_api.py`.
2. **Finish backend integration.** Resolve installer failures and the hanging SSE helper, box rounding, export metadata, response models, duplicate/missing endpoints, and directory/setting wiring. Establish a genuinely green backend baseline.
3. **Finish M1 setup and M2's thin slice.** Implement Setup/Engines/Doctor and Live/Results on the existing shell. Keep mock fixtures and the real API aligned. The shell has only about 9 kB of its initial JS budget left; plan the shared-UI/table/chart split before adding heavy imports.
4. **Connect the real journey.** Temporary-prefix setup -> bundled Example -> approved plan -> run -> results -> Record/Receipts, then target/molecule intake and the complete flexibility flow. Follow the UX_SPEC usability gates before treating M3/M4 as complete.
5. **Complete later capability-gated features and release proof.** Pose UI, consensus/comparison/export UI, large-library performance, installed-wheel assets, supported-host matrix, visual review, screen-reader/manual checks, and actual scientific-engine evidence.

## Working commands

Run in Ubuntu WSL from `/home/aleff/vs/Ligandry`; the Windows shell can invoke these through `wsl.exe -d Ubuntu -- bash -lc '...'`.

```bash
# The non-installer baseline measured above
.venv/bin/python -m pytest -q --ignore=tests/test_e2e_real.py --ignore=tests/test_install_api.py --tb=short

# Installer baseline while the streaming helper is being repaired
.venv/bin/python -m pytest tests/test_install_api.py -q \
  -k 'not a_disk_full_pauses_and_continues_after_the_user_frees_space' --tb=short

# Focused integration work
.venv/bin/python -m pytest tests/test_plan.py tests/test_record.py tests/test_api_runs.py tests/test_results_api.py

# Web, from apps/web
npm run typecheck
npm run test
npm run check
npm run test:e2e:all
```

`npm run check` regenerates files and writes the production build into `ligandry/web/`. For a read-only investigation of an already generated checkout, `npx vite build --mode production --outDir /tmp/<unique-build-dir>` avoids replacing that shipped build. Browser tests must point at the build actually being evaluated.

For a disposable real API session, set **both** `LIGANDRY_HOME` and `LIGANDRY_DATA`, and use `LIGANDRY_DEV=1` with the session token `dev` on loopback. Source-tree-only `LIGANDRY_SIMULATE_HOST` and `LIGANDRY_FAULT` exercise installer fixtures without real downloads; `_testing` is intentionally excluded from the wheel. The frontend uses the generated route tree, so generate routes before invoking TypeScript directly. Linux `rg` was unavailable in this environment; the Windows Codex-bundled `rg.exe` can search the UNC checkout.
