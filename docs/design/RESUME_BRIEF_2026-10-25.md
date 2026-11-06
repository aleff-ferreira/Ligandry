# Resume brief for the build streams (2026-10-25)

Verified state of the checkout before the streams resume. Read this before touching anything.

## Git
Branch `wip/previous-session-snapshot` at 5a3a609 (a safety snapshot of the first interrupted build) plus a large
uncommitted working tree on top: the stabiliser pass and the partial second pass of every stream, cut off by a usage
limit. `main` is 687c01a; nothing is pushed; the owner has reviewed none of this. Never commit, push or switch.

## Backend suite: 26 failed, 221 passed
Every failure is a seam between code that already moved to `docs/API_CONTRACT.md` and tests that still assert the
pre-contract shape, or a half-written file. The contract wins; tests follow it. Specifically:
- `POST /api/session` now answers **201** with `{ok, expires_at, lan_enabled}` + Set-Cookie (contract 4.1); tests in
  `tests/test_session.py` and `tests/test_web_hosting.py` still expect 200 and the old body. Update the tests.
- `GET /api/runs/{id}.counts` is `{done, failed, skipped}` (contract 8.3: `skipped` is always present);
  `tests/test_api_runs.py` and `tests/test_runner.py` assert `{done, failed}`. Update the tests.
- `Notice` has both `id` (instance) and `code` (stable id) (contract section 2). `ligandry/api/engines.py` builds
  notices with `code` only, so `GET /api/engines` fails response validation with 8 "id missing" errors. Add the
  instance id in the engines module (B6).
- `GET /api/engines/nope/health`: `KeyError 'errors.E_UNKNOWN_ENGINE.title'`; the contract says an unknown id is
  **404 `E_NOT_FOUND`**. Use that code (B6).
- Jobs: `tests/test_jobs.py` expects job status `done`; the code now says `finished`; SSE ids are being emitted as
  float timestamps (`id: 1792975890.0`) where `parse_position` expects ints, and a `cancel_requested` key is missing.
  B1's `ligandry/api/jobs.py` rewrite was cut mid-file: finish it against contract 4.15 (statuses
  `queued|running|done|failed|cancelled`; integer `seq`; `cancel_requested` in the document) and align the test.
- Seeds: `tests/test_runner.py::test_seeds_are_concrete_and_recorded_even_when_omitted` expects
  `{value, source: 'given'}`; the runner now records `{value, planned: [..]}`. Contract 8.x: keep `source`
  (`given|chosen`) AND `planned`. B5 owns `ligandry/runner.py` (its last write was cut mid-file; re-read it fully).
- Run reconcile: a run killed without a process must become `interrupted`, not `stopped`
  (`tests/test_run_reconcile.py`-style assertion in `tests/test_api_runs.py`); B5.
- `tests/test_receptors.py` (5 failures, B4): altloc B of residue 3 survives preparation; a small-molecule upload must
  be `blocked` with `T-NOT-PROTEIN`, not `error`/`T-UNREADABLE`; `limits.source` must be a contract value
  (`probe|headers|table|engine_docs|unknown`), not `engine`; the cost of a box whose maps were never built is
  `estimate`, not `measured_here`; a reference-ligand box snaps padding **up** to the 2-spacing multiple
  (`[12.0, 10.5, 10.5]`).
- `tests/test_engines_api.py` and `tests/test_runtime.py::test_api_engine_health`: the two engines items above.
- `tests/test_autodock.py` stand-in campaign and `tests/test_e2e_real.py`: they depend on the runner's half-written
  state; re-run after B5 finishes `runner.py`.

Files each stream was mid-way through when cut (re-read these first; they may be syntactically fine but incomplete):
B1 `ligandry/api/jobs.py`, `ligandry/api/session.py` (persist_to added), `ligandry/paths.py`, `ligandry/cli.py`;
B2 `ligandry/installer/` (now a package: download, engine, errors, messages, plan, probes, render, state, steps);
B3 `ligandry/plan/models.py` (922-line rewrite), `ligandry/prep/meeko_worker.py`; B4 `ligandry/targets.py`,
`ligandry/pocket.py`, `ligandry/prep/receptor_analysis.py`; B5 `ligandry/runner.py`, `ligandry/runstore.py`,
`ligandry/api/runs.py`, `ligandry/api/events.py` (EventJournal added); B6 `ligandry/messages/engines.json`.
Still stubs: `ligandry/api/install.py`, `plan.py`, `poses.py`, `samples.py` (190-200 bytes, 0 routes).

The message catalogue's single source is `ligandry/messages/*.json`; `apps/web/messages/*.json` is a generated
byte-identical copy (`apps/web/scripts/gen-messages.mjs`). Never edit the web copy by hand.

## Web (apps/web)
The M0 skeleton agent reached `src/main.tsx` (119 tool calls) when cut. Present: `src/app/{App,providers,session,
keyboard,errors/RouteError,notices/NoticesBell,palette/CommandPalette,shell/{Rail,Shell,TopBar}}`,
`src/shared/shell/*`, `src/shared/ui/{Button,Figure,StateGlyph,chips,cn,feedback,inputs,misc,overlays,index}`,
`src/routes/{_shell,setup}` (partial), `e2e/{fixtures,helpers,specs/{honesty,smoke}}`, `fake-api/data` (no server
yet), `packages/api-client/{openapi.json,schema.d.ts,events.d.ts}`, `test/setup.ts`, `test/lint-fixtures/`.
Missing: the route tree root (`rootRouteNode must not be undefined`), `fake-api/server.mjs`, `gallery/`, README,
INTEGRATION_NOTES, PINS.md. Typecheck: 6 errors (App.tsx x2, shell/store.ts, api/sse.ts, api/errors.ts,
routeTree.gen.ts). Lint: 8 errors (copy-id-exists x2, no-redundant-roles x2, exhaustive-deps, no-deep-imports,
no-autofocus, anchor-has-content). Vitest: 2 of 20 fail (route tree). Build was never run.

## Documents
`docs/UX_SPEC.md` and `docs/API_CONTRACT.md` are binding. The research notes and proposals in `docs/design/` are the
first editions the spec cites (restored); second editions are parked in `docs/design/second-edition-2026-10-25/`.


---
## Addendum, 2026-10-26 03:40 UTC (third resume): the brief above is partly superseded

The second resume (workflows wf_009ee8a6-244 backend, wf_54bd7ebb-732 web) was cut by a model usage limit. What was
completed and what is still open, verified on disk:

- **Backend stabiliser and B1 finished** (247 passed after the stabiliser; B1 reports 63 + 14 passing in its own files).
  B2, B3, B4, B5, B6 were cut mid-work but had already written a lot: `ligandry/api/install.py` (28 routes),
  `plan.py` (17), `drafts.py` (6), `poses.py` (5), `samples.py` (2), `runs.py` (20), `results.py` (9),
  `libraries.py` (16), `receptors.py` (15), `engines.py` (7), `preflight.py`, `ligandry/installer/{cli,doctor,jobs,
  preflight,storage}.py`, `ligandry/plan/planner.py`, `ligandry/record.py`, `ligandry/report.py`, `ligandry/exports.py`,
  `ligandry/_testing/fixtures/hosts/HF*.json`, `ligandry/samples/*`. The suite has grown from 247 to about 414 tests.
  Treat these files as real work to finish and verify, not stubs.
- **Known open items from the streams' own notes** (docs/design/INTEGRATION_NOTES.md, B1 and B6 sections): 7 failures
  at B1's last full run (engines API/health `E_NOT_INSTALLED` catalogue entry missing in `ligandry/engines/health.py`;
  `test_failure_notices_on_upload` 422 `T-EMPTY`; target delete code `REFERENCED` vs the test's `E_TARGET_IN_USE`
  (the contract's `REFERENCED` wins); two doctor tests assert glyphs while the CLI now prints the ASCII marks the spec
  requires (update the tests); response-model gaps listed under B1's cross-stream needs; `GET /api/consensus/presets`
  served twice (keep `runs`/`results`, drop the `engines.py` copy).
- **A B2 test hangs the suite:** `tests/test_install_api.py::test_a_disk_full_pauses_and_continues_after_the_user_frees_space`
  pauses correctly (E_DISK_FULL, `install.paused`), but after `POST .../resume` the detached job sits in a
  `step.stalled` loop instead of retrying the step and finishing; the test then waits out its timeouts and the whole
  run takes 10+ minutes. Fix the resume path in `ligandry/installer/engine.py`/`jobs.py`, and give every wait in
  `tests/test_install_api.py` a hard, short timeout so a defect fails fast instead of stalling the suite.
- **Web:** the M0 skeleton finished and verified (typecheck, lint, 45 unit tests, build, size budgets 251.6 of 260 KB,
  contrast/palette/glyph checks, 52 Playwright tests incl. axe in both themes, fake API for every P0 endpoint). The six
  feature streams (W3 to W8) never ran; they are being run now. The web build is in `ligandry/web/`.
- **Model:** the workflows now run on Claude Sonnet 5.5 (the Fable limit was reached). Work conservatively: verify by
  running, and do not trust a previous agent's claim without checking the file.


---
## Addendum 2, 2026-11-06 (fourth resume): measured state, supersedes the failure lists above

Measured by running every test file on its own with a hard timeout (the suite as one run is slow, about 12 minutes):

- **Backend: 40 files, about 417 tests, 3 failing**, all in run control (stream B5):
  `tests/test_runner.py::test_campaign_stop` (`meta['stopped_batch']` is None after a stop),
  `tests/test_runner.py::test_campaign_pause_is_recorded_and_resume_continues` (`run.paused` never appears; `run.pausing` is
  emitted before `run.started`), `tests/test_results_api.py::test_control_answers_say_their_state` (the pause answer's
  `waiting_for` is 'the molecule in progress' where the test, and contract 8.6, expect the engine-prefixed form 'apislow: ...').
  Everything else passes: B1 through B6 had in fact finished most of their modules before the cut.
- **Two real defects were fixed in this pass** (do not redo): `ligandry/installer/jobs.py` `JournalTail.refresh()` took its
  read offset from a `stat()` made before the read, so lines the job appended in between were delivered twice (the install
  event stream repeated events about one run in three) and a torn last line was lost; it now advances by the bytes read
  (tests in `tests/test_journal_tail.py`, including a deterministic stale-size case that fails on the old logic).
  And `tests/test_install_api.py::test_a_disk_full_pauses_and_continues_after_the_user_frees_space` read a live SSE stream from
  a paused job through the test client, which cannot return; it now reads the job's journal. The disk-full pause and
  resume work end to end (S47). The earlier note that the installer "hangs after resume" was wrong: it was that test.
- **Still open for the backend:** the untyped routes (`tests/test_web_hosting.py::LEGACY_UNTYPED` and the eight routes
  without a response model: DELETE `/api/components/{cid}`, POST `/api/components/{cid}/repair`, POST
  `/api/components/bundle`, POST `/api/storage/clean`, POST `/api/storage/pick`, POST `/api/receptors/{id}/prepare`,
  POST `/api/receptors/{id}/pockets`, GET `/api/plan/{id}/events`); `GET /api/consensus/presets` served twice (keep
  runs/results, drop engines.py); SEC-8 default for `allow_server_paths`; the end-to-end run on real engines through the
  new API, the directive-2 probes and the installer probes (never run); `docs/BACKEND_STATUS.md` (not written).
- **Web:** typecheck, lint and 45 unit tests pass. The M0 skeleton is finished. Feature pages are partly written
  (`features/setup/*` has real Check, Choose, Review, Install, Test pages; `features/flexibility` has a page and
  `RigidAcknowledgement`; the rest are labelled placeholders). W3 to W8 are to be completed.

### Conventions for parallel agents (they share one checkout)

- **Private build and test ports.** Every agent sets its own `LIGANDRY_WEB_OUT` (a folder under the scratchpad, never
  `ligandry/web`), `FAKE_API_PORT` and `LIGANDRY_DEV_PORT`, for every `npm run build`, `npx playwright` and `npm run dev`
  command. The integrator alone builds into `ligandry/web`.
- **Do not run the whole test suites; run yours.** Backend: the files you own, one at a time, each with `timeout 400`.
  Web: `npm run typecheck`, `npx eslint <your folders>`, `npx vitest run <your tests>` and your Playwright specs.
- **Checkpoints keep the tree green.** After each screen or module run typecheck and lint, and fix what is yours before
  starting the next. If an error comes from a folder you do not own, wait a minute and run again; do not edit it.
- **Read only the line ranges named in your task**, not whole specification files (UX_SPEC.md is 3,500 lines).
- The agents now run on Claude Sonnet 5.5: verify every claim by running it.
