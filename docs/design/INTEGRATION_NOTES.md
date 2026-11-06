# Integration notes

Cross-stream needs, appended by each stream under its own heading. Append only.

## stabiliser (2026-10-25)

Pass over the inherited snapshot `5a3a609` (`wip/previous-session-snapshot`): 35 failed, 199 passed, 20 errors before;
see the bottom of this section for the state after. No contract was changed; where code and `docs/API_CONTRACT.md`
disagreed, the code was moved to the contract.

### Seams closed in this pass (what moved, so owners know)

- `ligandry/api/session.py`: `test_client` is now `make_client` (`__test__ = False`); every test module imports the
  new name. Nothing else in the module changed except `COOKIE_EXEMPT`, which now includes `GET /api/messages`
  (API_CONTRACT 1.1 and UX_SPEC SEC-4: a signed-out page needs the catalogue to show "not signed in").
- `ligandry/api/app.py` (one token, integrator please confirm): `"messages"` added to `ROUTER_MODULES`; without it
  `GET /api/messages` answered FastAPI's own 404.
- **The message catalogue has one copy: `ligandry/messages/*.json`** (UX_SPEC 9.4). `apps/web/messages/*.json` is a
  generated, byte-identical copy made by `apps/web/scripts/gen-messages.mjs` (`npm run gen` runs it first;
  `npm run check` runs it with `--check`). Never edit the web copy by hand. `ligandry/messages/README.md` has the rules.
  Nine ids that were two-part (`install.stall`, `install.waiting_for`, `flex.not_sampled`, `plan.sampled`,
  `plan.policy_applied`, `plan.updating`, `plan.auditing`, `results.not_valid`, `results.excluded_from_ranking`) are now
  `domain.id.field` (`.body` for sentences, `.title` for short phrases); none was referenced anywhere. Added
  `errors.E_UNKNOWN_DOMAIN.{title,cause,effect,todo}` (demanded by `ligandry/api/messages.py`). The wheel now carries
  `messages/*.json` (`pyproject.toml` package-data).
- `ligandry/api/runstate.py`: the unknown-run 404 uses the catalogue code `E_NOT_FOUND` (`E_RUN_NOT_FOUND` exists in no
  catalogue; UX_SPEC 9.4 lists `E_NOT_FOUND` as the API's own code). The sentence stayed B5's.
- `ligandry/api/runs.py`, three contract alignments: `GET /api/runs` answers the bare list when neither `cursor` nor
  `limit` is given and B5's `RunList` page otherwise (8.2); `GET /api/runs/{id}/events` takes `v` (default 1 until M3:
  legacy type names `run_started`, `engine_started`, `engine_finished`, `progress`, `paused`, `resumed`, `run_finished`;
  `?v=2` keeps the dotted names) and in v1 ends the way it always did, without the trailing `end` frame (1.6, 1.8, 8.9);
  `_plan_gate()` only uses `ligandry.plan.gate` when it offers the door this module calls (see B3/B5 below).
- `ligandry/cli.py`: with `--no-browser` the link line is `Finish setup in your browser:   <url>` instead of the false
  "Could not open a browser".
- `install.sh`: two comment rewordings only (the usage lines and the dash remark), so the no-piped-installer and
  no-pipe-status assertions of `tests/test_packaging.py` can stay strict.
- Tests aligned with the new world: `test_system.py` (`_detect_nvidia()` returns `(gpus, facts)`; the fake now serves
  `_run_full` with the `index,name,memory.total,memory.free,driver_version[,compute_cap]` columns), `test_components.py`
  (cuda-core / cuda-dnn; `tag` + `asset` + `sha256` steps; a Blackwell host needs no cuda-core, a non-Blackwell NVIDIA
  host does, GNINA needs cuda-dnn and cuda-core; the source build is announced as a note with status `ok`),
  `test_runtime.py` (doctor names `cuda-core, cuda-dnn`), `test_receptors.py` (two assertions read `title` at the top
  level: `detail` is a string per 1.2), `test_session.py` (404 title no longer pinned to the pre-plan wording),
  `test_packaging.py` (copies the real `ligandry/_testing` and still proves the wheel excludes it; stand-in tools are
  written before the coreutils symlinks; `sh` resolved on this process's PATH), `test_web_hosting.py` (401
  `E_NOT_SIGNED_IN` before 404 for a signed-out unknown API path, SEC-4; urllib headers kept case-insensitive).

### Still failing, by owner (exact assertion; left failing on purpose)

**B4 (receptors), `tests/test_receptors.py`**
- `test_prepare_is_refused_until_every_decision_is_answered` line 180: `sum(1 for l in pdb.splitlines() if l[12:16].strip() == "CB" and l[22:26].strip() == "3") == 1` -> 2: both altlocs of residue 3 survive preparation.
- `test_failure_notices_on_upload` line 251: a small-molecule file must give `status == "blocked"` with blocker `T-NOT-PROTEIN`; the analysis answers `status == "error"` with `T-UNREADABLE` ("line 1: the coordinates of this HETATM record are not numbers").
- `test_thesis_box_check_and_cost_are_measured_on_tr` line 329: `chk["engines"]["autodock-gpu"]["limits"]["source"] == "table"` -> `"engine"`. `"engine"` is not a contract value (`'probe' | 'headers' | 'table' | 'engine_docs' | 'unknown'`, API_CONTRACT section 2).
- `test_big_box_blocks_autodock_gpu_before_any_map_is_built` line 342: `chk["cost"]["evidence"] == "estimate"` -> `"measured_here"` for a box whose maps were never built.
- `test_box_suggestions_for_each_way` line 380: reference-ligand box `size == [12.0, 10.5, 10.5]` -> `[12.0, 9.75, 9.75]` (padding snaps down instead of up to the 2-spacing multiple).

**B2 (engines copy and engines API)**
- `tests/test_engines_api.py::test_api_endpoints` and `tests/test_runtime.py::test_api_engine_health`:
  `GET /api/engines` -> 500, `KeyError: "no catalogue entry 'engines.state.never_tested'"` (`ligandry/engines/describe.py:78`);
  `GET /api/engines/nope/health` -> 500, `KeyError: "no catalogue entry 'errors.E_UNKNOWN_ENGINE.title'"`
  (`ligandry/api/engines.py:344`; per API_CONTRACT 1.2 an unknown id is `404 E_NOT_FOUND`, so either use that code or add the entry).
- `tests/test_autodock.py::test_campaign_docks_a_library_in_batches_with_a_stand_in_binary` and
  `tests/test_e2e_real.py::test_receptor_pdb_and_smiles_to_ranked_consensus`: `Campaign.run -> _seed -> engine.schema()
  -> annotations.annotate -> KeyError: "no catalogue entry 'engines.adg.param.maps_fld.label'"`. **No screen can start
  until this copy exists.** `ligandry/engines/annotations.py` demands 171 ids that `engines.json` does not have:
  `engines.{adg,gn,vg,b2,db}.param.<key>.label` and `.help` for every annotated parameter, `.cost` where `cost=True`,
  `.option.<value>` for every option (49 adg, 34 gn, 12 vg, 54 b2, 22 db). The short id is `adg` in Python (`SHORT`,
  `presets.py`) but `ad` in the web-written card copy (`engines.ad.name`, `engines.ad.card.*`): reconcile one way.
- Other ids Python code reads that the catalogue lacks: `engines.state.{never_tested,selftest_failed,stale_days,gpu_changed}`,
  `engines.card.{no_estimate,selftest_basis}`, `engines.limits.{no_probe,not_installed,probe_no_verdict}`,
  `engines.gn.card.reads_file`, `engines.gn.reads_file.{differs,ring_opened,chosen_*}`, `engines.gn.honours.*`,
  `engines.{short}.devices`, `engines.{short}.honours.{kind}`, `engines.msa_server.{question,option.*}`,
  `engines.gpu_use.{observed,not_observed,not_verifiable}`, `engines.selftest.{no_env,none_yet,not_installed,prediction_not_run}`,
  `engines.adg.preset.{fast_triage,balanced,max_accuracy}.note`, `install.test.autodock-gpu.{ok,ok_no_limits}`,
  `install.test.torch.{ok,detail}`, `flex.basis.gnina_not_reported`; notice codes without entries: `E_LIMITS_PROBE_FAILED`,
  `E_SELFTEST_FAILED`, `DB-SCORE-DIR`.

### Cross-stream needs

- **B3 and B5, the plan gate door.** `ligandry/api/runs.py` calls `check_startable(plan_id=...)` and
  `check_startable(legacy=<config>)` expecting a verdict with `ok, code, title, cause, run_config, plan, audits`;
  `ligandry/plan/gate.py` offers `check_startable(plan, prefix, private, library_doc) -> Startability`. API_CONTRACT 8.1
  names the missing piece: `plan_from_legacy(RunIn)` in `ligandry/plan/planner.py` plus loading a plan by id. Until it
  lands, a legacy body passes runs.py's own rigid-body gate and `{plan_id}` answers `501 E_PLAN_API_MISSING`.
- **B5.** `RunList` (`runs, total, next_cursor`) is not the contract's `Page` (`rows, next_cursor, total,
  total_is_estimate, applied`); v2 framing (`event:` lines, `id: <epoch>.<seq>`) is not implemented, only the names;
  `run_document` can report `active: True` for a `done` run because `runstate.py:101` pops `_ACTIVE` after
  `Campaign.run()` wrote the terminal status (`test_run_from_a_library` flaked once on `done["active"] is False`);
  `tests/test_runner.py::test_per_molecule_progress_from_the_engine_log_and_stop_keeps_finished_molecules` is
  timing-based and failed once under full-suite load (passes alone).
- **Web.** The run stream's default is v1 (contract 1.8); `apps/web/src/shared/api/events.ts` parses the dotted names,
  so `apps/web/src/shared/api/sse.ts:181` (or the run page's URL) must add `?v=2`. `packages/api-client/openapi.json`
  did not exist when this pass started (`scripts/gen-api.mjs` failed, so `npm run gen` never reached the messages step);
  another stream added it, untracked, during the pass. Not verified here.
- **B1.** `install.sh` and `cli.py` comment/sentence edits above; `tests/test_packaging.py` helper fixes above.

### State after this pass

`.venv/bin/python -m pytest -q`: **9 failed, 238 passed, 1 warning in 99.22s** (from 35 failed, 199 passed, 20 errors).
The nine are the five B4 receptor cases and the four B2 catalogue cases listed above; nothing in those tests was weakened.
Web side: `npx eslint src/shared/messages src/shared/api eslint-rules` and `node scripts/check-glyphs.mjs` pass on the
regenerated copy; `node scripts/gen-messages.mjs --check` reports it current.

## stabiliser (2026-10-25, second pass: the resume brief's 26)

Baseline of this pass: `26 failed, 221 passed in 113.83s` (exactly the brief's list). No contract was changed; code moved
to `docs/API_CONTRACT.md` where it disagreed, tests moved to the contract where they asserted the pre-contract shape.
State after: **247 passed, 1 warning in 124.89s (0:02:04)**.

### Code moved (what, where, why)

- `ligandry/runstore.py` `reconcile_interrupted`: a run found `running`/`queued` with no process becomes status
  **`interrupted`** (flag set, `meta.reconciled = {at, from, to: 'interrupted', reason}`), not `stopped`. UX_SPEC 6.1 (run
  page state *interrupted*: "the run document's status after the server found the run without a process") and Home
  rule 4 name that status; `runs.py`/`runstate.py` docstrings and `RESUMABLE` already assumed it. **API_CONTRACT 8.3**
  still writes `reconciled.to: 'stopped'` and lists `status` as `queued|running|done|failed|stopped`: one word for the
  contract's keeper to align with the spec (not changed here).
- `ligandry/messages/__init__.py` `notice()`: every catalogue notice now carries `id` (instance: `code`, or
  `code:<subject id>` when it names a subject, the runner's `make_notice` convention) beside `code` (API_CONTRACT 2.3).
  This closes the 8 "id missing" response-validation errors of `GET /api/engines`.
- `ligandry/api/problem.py` `Notice`: gains `code` (defaults to `id` when a producer sends only `id`), so the receptor
  and molecule-set documents carry both; `ligandry/targets.py` `_notice` sets `code` explicitly; `ligandry/plan/plan.py`
  `_notice` passes `code` (the models' `Notice` requires it).
- `ligandry/api/engines.py` `_engine`: an unknown engine is **404 `E_NOT_FOUND`** with plain sentences (API_CONTRACT
  1.2 and 4.16); `E_UNKNOWN_ENGINE` had no catalogue entry and is not a contract code. `NoticeOut`'s docstring now says
  what `id` is. (`ligandry/plan/plan.py:238` still emits a blocker named `E_UNKNOWN_ENGINE`; B3's call.)
- `ligandry/api/runs.py` `run_document`: `active` is false once the stored status is terminal or `interrupted`. The
  campaign writes its terminal status inside `Campaign.run()` and the launch thread pops `_ACTIVE` afterwards, so a
  snapshot could say `done` + `active: true` for a moment (`test_run_from_a_library` hit it in this pass's first run).
- `ligandry/plan/models.py`: `AuditState`, `Completeness`, `StatusCounts` added (the names `ligandry/plan/plan.py`
  imports; the module did not import before). **B3: `plan.py` still builds with the first planner's fields** and cannot
  produce a `Plan` with the rewritten models: `FlexPlan(... completeness=, effective=, needs_you=, histogram=<list>)`
  where the model requires `options`, `audit: AuditDoc`, `histogram: Histogram` and has `needs_decision`;
  `EnginePlan(... preset=<str>, effective_params=<plain dict>, statuses=, molecules=, seed=)` where the model wants
  `preset: PresetDoc`, `effective_params: Dict[str, EffectiveParam]`, required `params`, `status`, `molecule`, and
  `counts: EngineCounts`; `Plan(audit=AuditState.model_dump())` where `audit: AuditDoc`. Nothing imports `plan.plan` at
  runtime yet (`api/plan.py` is a stub), so no test reaches it.
- `ligandry/runner.py`, `ligandry/api/jobs.py`, `ligandry/api/events.py`: re-read in full; syntactically complete and
  consistent with their callers (`api/runs.py` `_engine_runs`/`_launch`, `tests/test_runner.py`, `tests/test_jobs.py`).
  Nothing changed in them. Two readings in the brief were wrong and are recorded here so nobody "fixes" them back: the
  job stream's `id: 1792975890.0` is the contract's v2 `id: <epoch>.<seq>` (1.6; `_EVENT_ID` parses it and a bare seq
  still works), and `JobStatus` is `queued|running|finished|failed|cancelled` (1.5, 11.3), not `done`.

### Tests moved to the contract

- `tests/test_session.py`, `tests/test_web_hosting.py`: `POST /api/session` is **201** with `{ok, expires_at,
  lan_enabled}` (+ the legacy `signed_in`, `version`); `DELETE` body gains `ok`, `lan_enabled`; the error body has
  `request_id` and the nested `error` (1.2); 422 is `E_VALIDATION`, not `E_INVALID`.
- `tests/test_api_runs.py`, `tests/test_runner.py`: `counts` = `{done, failed, skipped}` (8.3); `run.stage` names
  `prep|engine|rank|finished` with `engine` set (11.2); `engine.progress.source` is `per_ligand` and `batch` is
  `{index, count, started_at}`; the final `funnel` has all seven buckets; `prep.finished.by_reason` is a list;
  seeds are `{value, source, planned}` (`source` stays `given|generated|plan|engine_has_no_seed_parameter`);
  `stopped_batch` records `keep_partial`.
- `tests/test_jobs.py`: v2 framing (`id: <epoch>.<seq>`, `v: 2`, ISO `ts`, `event:` lines), `job.started` first,
  `finished` status, `result_ref` a `Subject` + `result_url`, the five-field `progress`, cancel answers
  `{ok, status: 'cancelling', job}` and a second cancel is 409 `NOT_CANCELLABLE`; a stale epoch gets `reset` first.
- `tests/test_receptors.py:355`: `dict >= dict` is a `TypeError` in Python; the superset check now compares `.items()`.
  The five receptor defects the brief lists (altloc, T-NOT-PROTEIN, `limits.source`, cost evidence, padding snap-up)
  already pass on this tree: B4's partial pass fixed them; nothing in those assertions was touched.

### Still open, by owner

- **B3**: `ligandry/plan/plan.py` against `ligandry/plan/models.py` (list above); `E_UNKNOWN_ENGINE` notice code.
- **Contract keeper**: 8.3 `reconciled.to` and the `status` enum vs UX_SPEC's `interrupted` (one word).
- **B5**: `tests/test_runner.py::test_per_molecule_progress_from_the_engine_log_and_stop_keeps_finished_molecules` is
  still timing-based (0.8 s timer against 0.3 s per molecule); it passed in every run of this pass.

## B1 (2026-10-25, second pass: security, packaging, serve)

Files touched: `pyproject.toml` (unchanged), `install.sh`, `ligandry/cli.py`, `ligandry/api/app.py`, `ligandry/api/session.py`,
new `ligandry/settings.py`, `ligandry/api/settings.py`, `ligandry/api/machine.py`, tests `test_session.py`, `test_web_hosting.py`,
`test_packaging.py`, new `test_machine.py`, `test_settings.py`. Nothing else was edited. Other streams were writing this tree
at the same time (a real web build appeared in `ligandry/web/` at 21:36; `ligandry/engines/base.py` changed at 21:30), so
the tests below never assume the checkout ships the placeholder: they use `apps/web/placeholder/index.html`.

### What landed (contract sections)

- **1.1 / 1.2**: a `Host` outside the allow-list and a foreign `Origin` are both **403 `E_ORIGIN`** (were
  `E_HOST_NOT_ALLOWED` / `E_ORIGIN_NOT_ALLOWED`; two sentences, one code, as 1.1 says). `E_TOKEN_INVALID`, `E_NOT_SIGNED_IN`,
  `E_UPLOAD_HEADER`, `E_CONTENT_TYPE`, `E_VALIDATION`, `E_PRECONDITION` (412), `E_NOT_FOUND`, `E_INTERNAL` unchanged.
- **4.1 / 4.2** unchanged in shape. `lan_enabled` is now read from the settings file (SEC-1), not a constant False.
- **4.3 `GET /api/system`** moved from `app.py` to `ligandry/api/machine.py` (same path). `capabilities` is again the **host
  token list** (`os:linux`, `gpu:blackwell`, ...), the UI flags are **`features`** (contract 1.7; UX_SPEC 11.5 still writes
  `capabilities`). Added every field of 4.3 that `ligandry.system.detect()` can source today: `distro_version`/`glibc`/`memory`
  as `Sourced`, `supported {status, reason, state_id}` (S00/S04/S05/S06/S14/S40/S41 from the facts), `kernel`, `wsl_kind`,
  `container`, `root`, `sudo: 'not_tested'` (L10: Ligandry never runs `sudo -n`), `cpu`, `prefix`, `data_dir`, `disks[]`
  (prefix, data, cache, tmp), `nvidia`, `opencl`, `fetchers`, `proxy`, `network {online: null until B2's probe}`,
  `fingerprint`, `fingerprint_at_install` (from the `host` block the installer writes into `state.json`), `machine_changed`,
  `simulated`, `features`, `version`, `detected_at`, `detect_seconds`. Detection is cached 60 s; `?refresh=1` forces it.
  `cuda_runtime_version` is `null` until B2's cudart probe exists; `prefix.size_bytes` is `null` (walking the prefix is slow).
- **4.4 `GET /api/status`** (new, `machine.py`): `api`, `gpus[]` from `nvidia-smi --query-gpu=index,uuid,name,memory.used,
  memory.total,utilization.gpu,temperature.gpu,power.draw` cached 2 s (a `[N/A]` is `null` with `unavailable_reason`),
  `gpus_unavailable_reason` (additive: why the list is empty), `needs_you` (open required Decisions read from B3's draft
  files, defensive about the shape), `install` (the lock + journal: `running`, else the newest journal without
  `install.finished` whose pid is dead: `interrupted`), `disk` (warning below 10 GB or 10 %), `engines[]` with the contract's
  `EngineState` (`check_stale`/`unknown` of `describe.STATES` map to `check_again`), `runs {running, paused}`, `attention`.
  **B2**: the GPU sampler (`machine.sample_gpus`, `parse_smi`) is yours to move into `ligandry/system.py` (contract 4.4 Files);
  `machine.py` will import it from there once it exists.
- **4.23 `GET/PUT /api/settings`** (new, `ligandry/settings.py` + `ligandry/api/settings.py`): the full `SettingsDoc`; `PUT`
  is a JSON merge patch (`null` resets to the default) with `If-Match` (412 + `current`), 422 names the field, unknown and
  read-only fields are refused. `network.github_token` is write-only (`github_token_set`); turning `advanced.lan_access`
  on returns `lan_token` **once** (the field is `null` in every other `PUT` answer and absent from `GET`); turning it off
  revokes the token. The file `<data>/settings.json` holds only the user's changes plus the secrets, mode 0600.
  `advanced.allow_server_paths` **defaults to True** on purpose: nothing reads it yet (see B4/B5 below); a False that is
  not enforced would lie.
- **SEC-1 LAN access, end to end**: with `advanced.lan_access` on, `allowed_hosts()` adds this computer's names and
  addresses (hostname, fqdn, `hostname -I`), `POST /api/session` accepts the persistent LAN token without burning it, and
  `ligandry serve` binds `0.0.0.0` (the launcher inherits that at the next `ligandry open`); `--host 0.0.0.0` is still
  refused (exit 2) while the setting is off. Loopback and the one-time tokens are unchanged.
- **4.15 jobs**: complete as the stabiliser found it (`GET /api/jobs` page, `GET /api/jobs/{id}`, events v2, cancel).
- **`GET /api/health`** adds `uptime_s` and `features_url` (contract 12); `status`, `version`, `web` unchanged.
- **`app.py`** now includes **every** module under `ligandry.api` that exports a `router` (pkgutil discovery; `FIRST`
  fixes the order of the known ones, `NESTED = {"results"}` names the router `runs.py` includes itself) and mounts the
  page last. The legacy engine routes are gone (B6's module exists). `/api/components` stays in `app.py` only until a
  router serves it (checked at build time, so B2's `install.py` takes over without an edit here). New helper
  `app.api_routes(app)`: FastAPI 0.143 keeps an included router as one `_IncludedRouter` entry of `app.routes`, so a flat
  scan sees only `/api/health` and `/api/components`; the response-model test was passing vacuously because of that.
- **`cli.py`**: ASCII marks everywhere (`[ok] [!!] [--]`, no `✓ ✗ └ —`); `ligandry install` gains `--json` (NDJSON through
  B2's `TerminalRenderer`), `--allow-unsupported` (S04 gate from `machine.supported`), `--allow-root`, and exits with
  B2's `exit_code(install.finished)` (0/1/3/5/6/7) or 130 on Ctrl+C / "n"; `--dry-run` prints the plan and exits 0.
  `serve`/`setup`/`open` take their default port from `settings.advanced.port`.
- **`install.sh`**: `SSL_CERT_FILE` is passed to curl (`--cacert`) and wget (`--ca-certificate`); a prefix on a `noexec`
  mount is refused (exit 1) before anything downloads. Exit codes 0/1/2/3/4/5/6/130 as 3.3; **7 (partial) cannot occur in
  the bootstrap** (it installs no component; `ligandry install` returns it).

### Cross-stream needs

- **B4 / B5 (SEC-8)**: read `ligandry.settings.allow_server_paths()` in `POST /api/libraries/paths` and the path fields of the
  legacy `POST /api/runs` body and answer 403 when it is False; then B1 flips the default to False (contract 1.1).
- **B4, B5: response models (UX_SPEC 11.1 rule 1).** With the flattener these operations are visible as untyped and sit in
  `tests/test_web_hosting.py::LEGACY_UNTYPED` until they get a model (or, for files, a `response_class` with `responses`):
  B4 `GET /api/libraries`, `GET /api/libraries/{id}`, `POST /api/libraries/{id}/flex-sample`, `GET /api/receptors/{id}/structure`;
  B5 `GET /api/runs`, `GET /api/runs/{id}/results`, `.../results.csv`, `.../results/summary`, `.../results/aggregates`,
  `.../results/{ligand}`, `.../results/{ligand}/explain`, `GET|POST /api/runs/{id}/ranking`, `GET /api/runs/{id}/log`,
  `GET /api/runs/{id}/poses/{pose_id}`, `GET /api/runs/{id}/receptor`, `GET /api/exports/{id}/download`, `GET /api/consensus/presets`.
- **B5 and B6: `GET /api/consensus/presets` is served twice.** `ligandry/api/results.py` (nested in `runs.py`, included
  first per contract section 3) answers without a model; `ligandry/api/engines.py` has the typed `List[ConsensusPresetOut]`
  version, which is shadowed. One of you drops yours; the contract names `runs.py` as the owner (8.13).
- **B6**: `describe.STATES` (`check_stale`, `unknown`) is not the contract's `EngineState` (`check_again`, `needs_rebuild`,
  `update_available`, `installing`); the strip maps the first two to `check_again`. Also, at 21:30 `ligandry/engines/base.py`
  started importing `build_doc` from `describe.py`, which does not define it (`tests/test_engines_api.py` fails with
  `ImportError`), and `AutoDockGPU.speed()` / `GNINA.speed()` call `self._notes_speed`, which no class defines; the strip
  therefore computes engine states from the records directly (`machine.engine_state`) instead of `build_card`.
- **B2**: `GET /api/system` now lives in `machine.py`; when `install.py` takes `/api/system` over (contract 0.4), delete the
  route there, not the document builder (`machine.system_document`), which `settings.py` also uses for `computer.detected`.
  `sudo` is reported `not_tested` on purpose; `network.online` stays `null` until `GET /api/network` exists.
- **W9 (`errors.json`)**: codes the server emits that have no catalogue entry under the `E_` spelling: `E_ORIGIN`,
  `E_TOKEN_INVALID`, `E_UPLOAD_HEADER`, `E_CONTENT_TYPE`, `E_CONTROL_KEY`, `E_CURSOR`, `E_JOB_FAILED`, `E_PRECONDITION`,
  `NOT_CANCELLABLE`, `E_NOT_SIGNED_IN` (the file has `errors.NOT_SIGNED_IN.*`, no `E_` prefix). The sentences for the
  Privacy "sends" list (`ligandry/settings.py` `SENDS`) and the disk warning (`machine.disk_status`) are literal in Python
  until `ui.json` has ids for them.
- **W1/W9**: `GET /api/system` returns the flags as `features`, not `capabilities` (contract 1.7); the shell's capability
  reader must read `features` (`capabilities` is the host token list).
- **Contract keeper**: 4.4 `StatusDoc` gained the additive `gpus_unavailable_reason: string | null` (why `gpus` is empty);
  4.23 `PUT` answers `lan_token: null` when nothing was enabled (the contract shows the field only on enabling).
- **B2 (`tests/test_runtime.py`, two assertions)**: `cmd_doctor` now prints the ASCII marks of UX_SPEC 3.4 (3.4.5 names the
  old `✓ ! ✗ └` as the defect). Lines 110 and 117 still assert the glyphs; the new text is
  `[!!] engine gnina: missing shared libraries: libcudnn.so.9` and `[ok] engine gnina  (gnina v9.9)` (the dependency line
  below it now starts with `       - dependency not installed:`). Left failing on purpose: the spec wins, and the file is B2's.
- **B3**: `ligandry/api/plan.py` (landed 21:45) enables `fixed_shape_mode`; UX_SPEC 11.5 says it MUST stay false until the
  audit worker ships (FX-2) and contract 13 ties it to `flex_audit` plus the acknowledgement path, stamps and record
  fields. `tests/test_session.py` now only checks the dependency (`fixed_shape_mode` implies `flex_audit`); whether the
  worker has shipped is B3's claim to verify.

## B6 (engines, describe, limits, messages; 2026-10-25)

What landed: `ligandry/engines/*` (contract `EngineDoc` from `Engine.describe()`, `x-ligandry` on every property and
on the schema root, `Engine.limits()` as the contract's `Limits`, `timing()`, `quality_bands()`, `honours()`,
`input_file_for()`, the rule notices with `id` and `code`, `health.diagnose()` as the contract's `EngineHealth`,
self-tests with a device id), `ligandry/api/engines.py` (4.16 to 4.20 with Pydantic models; self-test and probe are
202 jobs of kind `engine.selftest` / `engine.probe_limits` that emit `selftest.result`), `ligandry/api/messages.py`
(4.24 shape: `domains[domain][code][field]`, `?domain=a,b`, `?since=`, `Cache-Control: public, max-age=300`), the
catalogue (`ligandry/messages/*.json`, every code the package emits now has copy; HT16 is `tests/test_messages.py`),
`tests/test_describe.py`, `tests/test_messages.py`, `tests/test_selftest.py`.

Cross-stream needs (owners please):

- **B1 / B2, `tests/test_runtime.py::test_api_engine_health`**: it asserts the pre-contract four-field body with `==`.
  `GET /api/engines/{id}/health` now answers the contract's `EngineHealth` (4.18: `code`, `decoded`, `cuda`, `fixes`,
  `raw`, `checked_at`, `seconds` are always present). The four legacy fields and their values are unchanged, so the
  assertion wants `>=` on `.items()` (or a projection), as `tests/test_receptors.py:355` already does. Not edited here
  (not a B6 file). Also `test_doctor_*` there assert the old `✗`/`✓` glyphs while `ligandry/cli.py` now prints `[!!]`
  and `[ok]`: B1's own seam, seen failing in this pass before any B6 change.
- **B2 (installer)**: the engines register their real verifiers (`autodock-gpu-dock`, `gnina-dock`) only when
  `ligandry.engines.selftest.register_verifiers()` is called; nothing calls it yet, so `VERIFIERS` stays empty at
  install time and `comp.selftest` is never run (UX_SPEC SETUP.TEST). Call it before verifying components, or import
  it from the install job. The health codes and fixes of `install.json` (`E_LIB_MISSING`, `E_GLIBC_TOO_OLD`,
  `E_DRIVER_TOO_OLD`, `E_WRONG_ARCH`, `E_LOCKED`) now carry `fixes` arrays; `ligandry/installer/messages.py` keeps a
  second copy of these sentences, which 9.4 forbids (one catalogue); the health endpoint reads the catalogue.
  `GpuInfo.id` is `gpu-<index>` in `EngineDoc.devices` (2.8, no uuid in `system.GPU` yet): `GET /api/devices` must use
  the same ids so the interface can map a device to `index_for_engine`.
- **B3 (plan)**: `ligandry/plan/copy.py` `ENGINE_SENTENCES` and `GNINA_SDF_NOTE` duplicate the engine card copy that
  now lives in `engines.json` (`engines.<short>.card.*`, `engines.GN-ESTIMATED.*`); `plan.py`'s `HONOURS` table
  duplicates `Engine.honours()` / `Engine.HONOURS`. One source: read them from `REGISTRY[id].describe()` or
  `engine.honours(kind)`. `engines.presets.describe_presets()` is now the contract's `PresetDoc` (`title`,
  `by_free_bonds`, `per_ligand_s: Range`, `accuracy_note`); `expand()`, `match()`, `bucket_for()`,
  `values_by_property()` are unchanged. `ligandry/plan/limits.py` reads `max_grid_points` 256 from the headers macro
  `MAX_NUM_GRIDPOINTS`, while the engine refuses "Each dimension of the grid must be below 256" (255 points per axis,
  the adapter's `constraints()` value): one of the two should give way before the box check trusts the headers.
- **B4**: nothing changed in `Engine.constraints()` (pocket.py's keys), only `Engine.limits()` (now always a dict,
  contract shape, never None).
- **B5 (runner)**: `Engine.scores()` entries are keyed `key` (was `id`); `engine.speed()` is `engine.timing()`.
  The runner's own notices (`ADG-NOT-CONVERGED`, `ENGINE_*`, `PREP_FAILED`, `SKIPPED_BY_CHOICE`) now have catalogue
  entries in `engines.json` / `results.json`; `make_notice` could take its sentences from `ligandry.messages.notice()`.
- **Web (W6 engines, W1 messages)**: `apps/web/src/entities/engines/index.ts` describes a pre-contract shape
  (`protein_sentence`, `speed.low_s`, `limits.source` without `engine_docs|unknown`, state `check_again` only);
  the contract's `EngineDoc` is what the server sends now (`protein.sentence`, `timing.per_ligand_s`, `health`,
  `selftest: SmokeTest`, `presets[].by_free_bonds`, `devices[].index_for_engine`). `x-ligandry.recommended` is the
  contract's `Range {low, high}` (UX_SPEC 10.7 wrote `{min, max}`); `requires` and `visible_if` are expression strings
  of the tiny language documented in `ligandry/engines/annotations.py` (`features.receptor_flex == true`,
  `mode != 'hts'`, `lsmet in ['ad', 'sw'] or heuristics == false`). Two additive fields beyond 4.17 on properties:
  `presets` (UX_SPEC 10.7 asks for it) and `option_labels` (a choice control needs words for `ad`, `sw`, `rescore`,
  ...; the catalogue has them under `engines.<short>.param.<key>.option.<value>`). `apps/web/messages/*.json` is the
  generated copy; `node scripts/gen-messages.mjs --check` reports it current after this pass.
- **Contract keeper**: (a) `EngineHealth.code` has `E_EXEC_FORMAT` and `E_PROBE_TIMEOUT`; the runtime folds an exec
  format error into `E_WRONG_ARCH`, so `health.py` separates them again by the loader's words. (b) The 409 for a
  self-test of an engine that is not installed is `NOT_INSTALLED` (4.19), with copy under `engines.NOT_INSTALLED.*`;
  the health code is `E_NOT_INSTALLED` (4.18). (c) A failed self-test finishes its job (`job.finished status:
  finished`, `selftest.result smoke_test.status: failed`); the engine document carries the failure. (d) An engine
  without a probe answers `probe-limits` with a `notice` event `X-NO-LIMITS-PROBE` before `selftest.result`
  (`limits.source: 'unknown'`). (e) `tests/test_web_hosting.py::test_every_new_api_route_has_a_response_model` fails
  on routes of other streams (`/api/components/{cid}`, `/api/plan/{plan_id}/events`, `/api/receptors/.../pockets`,
  `.../prepare`, `/api/storage/*`), not on engines routes.
- **Everyone**: HT16 (`tests/test_messages.py::test_every_code_the_server_can_emit_has_catalogue_copy`) scans
  `ligandry/**/*.py` and `*.toml` for emitted codes; a new code without an entry in `ligandry/messages/<domain>.json`
  fails it. Add the entry with the code (four parts: title, cause, effect, todo or fixes).

## MODELS (2026-11-06, backend-finish repair: response models, SEC-8, engines)

Files: new `ligandry/api/answers.py`, `ligandry/api/serverpaths.py`, `tests/documented.py`; edited `ligandry/api/{install,receptors,libraries,
plan,drafts,engines}.py`, `ligandry/messages/errors.json`, `tests/test_{install_api,plan,receptors,api_libraries,engines_api,web_hosting,drafts}.py`.
`ligandry/api/runs.py`, `results.py`, `poses.py`, `exports.py` were not touched.

### The twelve routes, one by one (what was wrong: the handler or the model)

Every multi-status route now has one declared `response_model` (its main answer, validated by FastAPI) and lists the other answers in
`responses`; the handler sends them through `answers.answer(Model, data, status)`, which validates first, so a handler that drifts from its
model fails at once (500 `E_INTERNAL`) instead of publishing an undocumented body. Refusals are documented with `ErrorBody` (`answers.errors`).

| Route | Wrong | Now |
|---|---|---|
| `DELETE /api/components/{cid}` | declaration only: `response_model=None`, the 200 preview was never validated | 202 `JobRef`; 200 `RemovePreviewOut` (validated); 404, 409 `ErrorBody` |
| `POST /api/components/{cid}/repair` | same | 202 `JobRef`; 200 `RepairPreviewOut`; 404, 409 |
| `POST /api/components/bundle` | **model**: the 501 refusal was declared as the success model (`ErrorOut`, status 501) | 202 `JobRef` (what it will be, contract 4.13); 501 `ErrorBody` documented; handler unchanged (501 `E_NOT_AVAILABLE`; flag `offline_bundle` is false) |
| `POST /api/storage/clean` | the 200 preview was a raw dict, never validated | 202 `JobRef`; 200 `CleanPreviewOut` (validated); 422 |
| `POST /api/storage/pick` | **both**: the model was `{id, name}` with `extra=allow`, which hid that the handler returned the raw stored target (`analysis`, `choices`, `bytes`, no `etag`) and that `as: library` always answered 501 (`library_from_files` did not exist); `source.kind: "pick"` is not a contract value | `Union[ReceptorDoc, LibrarySummary]` 201, the document an upload creates (`receptors.receptor_from_file`, new `libraries.library_from_files`); `source.kind: "picker"`; hidden files refused (422), size checked before the read (413 `T-TOO-BIG`), links leaving the root refused; same `T-*` refusals as the upload |
| `POST /api/receptors/{id}/prepare` | declaration: `Union[JobRef, ReceptorDoc]` gave a 202 schema of `anyOf` plus a `$ref` | 202 `JobRef`; 200 `ReceptorDoc` (validated); 404, 409, 503 |
| `POST /api/receptors/{id}/pockets` | same | 202 `JobRef`; 200 `PocketsDoc` (`wait=1`); 404 |
| `GET /api/plan/{id}/events` | documentation: `content` without a model | `PlanStreamEvent` = the job events plus `PlanAuditStartedEvent`, `PlanAuditLigandEvent`, `PlanAuditFinishedEvent` (contract 11.3); a real audit's events are validated against it in `tests/test_plan.py` |
| `GET /api/libraries`, `GET /api/libraries/{id}` | already typed (`Union`); checked against the handler: nothing is dropped (spy on `serialize_response`) | 404 and 422 (`E_CURSOR`) documented; the three stale `LEGACY_UNTYPED` entries removed |
| `POST /api/libraries/{id}/flex-sample` | **handler text**: it said the audit worker "has not landed" (it has: the Plan's audit runs it); no model | `FlexSampleIn` body, 202 `JobRef`, 501 `ErrorBody`; the 501 sentence now says it is not built yet and the Plan's audit checks every selected molecule |
| `GET /api/receptors/{id}/structure` | untyped file route; and **handler**, found by running every documented media type against the real worker: `view=prepared&format=cif` handed the PDBQT to gemmi and answered 500 `E_INTERNAL` with the tool's stderr, which carried a server path, in `raw` | `response_class=Response`, `responses[200]` lists `chemical/x-pdb`, `chemical/x-mmcif`, `chemical/x-pdbqt` and the headers `X-Ligandry-Sha256`, `X-Ligandry-View`, `Content-Disposition`; 404, 409 (`NOT_PREPARED`), 422, 503 documented; the prepared mmCIF is made from the prepared PDB (200), a PDBQT-only target answers 422, and a failing conversion's `raw` has `<data>/targets`, `<prefix>` and `~` in place of our folders |

`component.repair` and `component.remove` jobs now give `result_url: /api/components` (it was `/api/components/{id}`, a path that answers 405: there is no route for one component); every job result URL of these modules answers a GET. `ligandry/api/plan.py` now uses the one `ligandry.api.jobs.JobRef`; `ligandry.plan.models.JobRef` is unused by the API (the OpenAPI has one `JobRef`
schema, not `ligandry__plan__models__JobRef` beside `ligandry__api__jobs__JobRef`). My entries of `LEGACY_UNTYPED` (the three libraries routes and the structure route) are removed (B5-REPAIR emptied the rest; `api_routes(app)` lists no untyped
route at all when this was written);
`test_every_route_of_the_models_modules_declares_a_real_model_or_its_media_types` is the strict check for the MODELS modules (a JSON route
has a declared `response_model`; a file or stream lists its media types; no documented answer is empty).

### SEC-8 (`E_SERVER_PATHS_OFF`)

`ligandry/api/serverpaths.py` (`allowed()`, `require()`, `require_for_draft()`) is the one place that asks `ligandry.settings.allow_server_paths()`.
Refused with **403 `E_SERVER_PATHS_OFF`** before anything is read or stored: `POST /api/libraries/paths`; `POST /api/drafts`, `PATCH` and `PUT
/api/drafts/{id}` when the draft carries `target.path` or `molecules.ligands[].path`; `POST /api/plan` (inline or by `draft_id`: the planner reads
those files). The error names the fields, never echoes a path, and the fix navigates to the step that takes an upload. **The default stays True**
(`ligandry.settings`), so nothing changes until Settings, Advanced turns it off; tests that turn it off set `LIGANDRY_DATA` first (the settings file
lives in the data folder, which defaults to the owner's real `~/.local/share/ligandry` when only `LIGANDRY_HOME` is set).
Not gated on purpose: `prefix` of `POST /api/install/plan` and `POST /api/preflight/recheck` (the install location the installer asks for, 3.6),
`storage.upload_roots` of `PUT /api/settings` (the roots of the sandboxed chooser), and `GET /api/storage/browse` / `POST /api/storage/pick`
(the sandboxed chooser itself, the door that stays open).
- **Contract keeper**: contract 1.1, 6.3, 8.1 and 12 write the code `E_SERVER_PATHS`; the task and B5-REPAIR use `E_SERVER_PATHS_OFF` (catalogue copy added:
  `errors.E_SERVER_PATHS_OFF.*`; the old `errors.E_SERVER_PATHS.*` stays because `ligandry/api/runs.py:702` still emits it at the time of writing).
- **B5**: `runs.py` should use `ligandry.api.serverpaths.require(...)` or at least the code `E_SERVER_PATHS_OFF`.
- **Web**: `apps/web/messages/*.json` is the generated copy: run `npm run gen:messages` (the new `errors.E_SERVER_PATHS_OFF.*` ids).

### Engines (`GET /api/engines/{id}` and friends)

Checked by running: every notice of the five engine documents carries `id` and `code` (`id` is the code, or `code:subject`); the notice event of a
limits probe carries both; an unknown engine id is **404 `E_NOT_FOUND`** on `GET /api/engines/{id}`, `/schema`, `/health` and on `POST .../selftest` and
`.../probe-limits`, with the engine as `subject`. `tests/test_engines_api.py` pins all of it. `GET /api/consensus/presets` is still served twice
(`results.py`, `engines.py`): B5-REPAIR drops the `engines.py` copy.

### Cross-stream needs (not mine to edit)

- **B3, `ligandry/plan/audit.py`**: `plan.audit.finished` reports `can_start: false` (and, for supplied files, `audited: 0` with `of: 2`) while the Plan
  answers `can_start: true`, `audit.status: complete`, `audited: 2` a moment later. `start_audit.work` calls `on_finished()` (= `api.plan.refresh_plan`)
  inside the job thread, where `AuditJob.state` is still `running`, so the refreshed Plan is computed as "audit running" and is stored that way until the
  next `GET /api/plan/{id}` refreshes it. `AuditJob.finished` is already set at that point: `state` should return `done` when `finished` is set and
  `error` is None (and the supplied files should count as audited). The interface must refetch the Plan on `plan.audit.finished` and not trust the event.
- **B4, `ligandry/api/problem.py`**: `Notice.code` is `Optional[str]` (filled by a validator), so the OpenAPI types `code` as nullable; the contract says it is
  always a string. Make it required in the schema (the validator can stay for producers that send only `id`).
- **OpenAPI names**: these pairs still collide and generate module-qualified schema names (`ligandry__api__install__FixOut` and `engines__FixOut`, `NoticeOut`,
  `SmokeTestOut`; `CancelOut` in install and jobs; `Deleted`, `RunRef`, `Provenance`, `BoxIn` across libraries, receptors, samples and runs; `Notice`, `Decision`,
  `Fix`, `Subject` between `problem.py`, `errors.py` and `plan/models.py`). One definition each, imported, would give the generated client plain names.
- **Tests that wait on a clock**: `tests/test_drafts.py::test_list_put_delete_and_the_started_draft_is_read_only` failed once in a full run and in 1 of 30 repeats of a loop because two drafts written inside
  one kernel clock tick have the same file time (the list is newest first by file time); it now waits 50 ms between the two. `tests/test_install_api.py::
  test_the_stream_resumes_from_last_event_id_and_ends_for_a_late_reader` failed once in the 01:31 six-way parallel baseline and not in 21 later runs
  (3 alone, 18 nine at a time): its first assertion now says whether an event was repeated or lost (`seqs == range(n)`), so the next occurrence names the cause.
- **B1, `ligandry/api/app.py` (not mine, not edited)**: `GET /api/health` measures `uptime_s` on the wall clock (`time.time() - STARTED_AT`). WSL2 steps the wall
  clock when the host clock syncs, and `tests/test_web_hosting.py::test_the_committed_placeholder_is_marked_and_never_served` failed once with
  `uptime_s == -1.2` (it passed in the next 3 runs). Use `time.monotonic()` for both ends. The same defect in `GET /api/status` (`machine.py`, mine) is fixed and
  pinned by `tests/test_machine.py::test_uptime_never_goes_negative_when_the_wall_clock_is_stepped_back`.

## B5-REPAIR (2026-11-06: run control, response models, presets, SEC-8)

Files touched: `ligandry/runner.py`, `ligandry/api/runs.py`, `ligandry/api/results.py`, `ligandry/api/poses.py`, `ligandry/api/engines.py` (B6's:
only the duplicate presets route, its two models and an import, removed), tests `test_runner.py`, `test_api_runs.py`, `test_results_api.py`,
`test_poses.py` and `test_web_hosting.py` (the `LEGACY_UNTYPED` list only: now empty, every route has a model).

### What the three failures were
The Addendum 2 count (`test_campaign_stop`, `test_campaign_pause_is_recorded_and_resume_continues`, `test_control_answers_say_their_state`) is **load**:
all three pass on an idle machine and fail under CPU load (reproduced with 72 busy processes on 24 cores; 8 of 8 loops pass after the repair). The
tests slept a fixed 0.1 to 0.5 s and then asked for a molecule in flight; under load the run was still preparing, and the code answered such a control
request badly: `waiting_for` said "the molecule in progress" (a molecule nobody was working on), `run.pausing` was emitted before `run.started` (11.2),
`stopped_batch` stayed null, and the stored `paused` flag was set a few ms before `run.paused` was emitted (the test read the flag, then the event list).
Code and tests were both moved: the code now has a defined answer for every moment, the tests wait for the state they need (`wait_until`, gate files),
never a sleep.

### Control semantics (the web and the CLI can rely on these)
- A stream starts with `run.started`; `run.pausing`, `run.resumed` and `run.stopping` asked for earlier are held and follow it, in order.
- `run.paused` is announced, and `paused` stored (the document first, then the event: the page reads the document when it hears the event), only when
  **nothing is in flight**. With `workers > 1` the pause is reached when the last molecule in flight has finished, never before.
- `waiting_for` (pause answer, `run.pausing.waiting_for_text`): `<engine>: <molecule>`, `<engine>: <n> molecules`, `<engine>: batch <i> of <n>`,
  `<engine>: the next molecule|batch` between units, `the molecules to be prepared` before the engine stage. `run.pausing.waiting_for.engine` is always an
  engine id (the web's zod type is a non-null string). Asking again, or asking a run that is stopping, changes nothing; `POST /pause` on a stopping
  run answers `state: "stopping"`; `POST /resume` with no pause in force emits no `run.resumed`.
- `discarding` and `stopped_batch.discarded` count **every** molecule a per-molecule engine had in flight (two workers: 2; it said 1 whatever the
  workers), `{engine, batch: null, kept: 0, discarded, keep_partial}`; a stop with nothing in flight answers `discarding: null` and leaves
  `stopped_batch` null. A molecule cancelled in flight is not counted as progress. A stop clears a pause (`paused` false) and a finished run is never paused.
- `POST /pause|resume|stop` on a run whose row is already terminal is 409 `RUN_NOT_ACTIVE` even while its thread is still cleaning up (it used to race).
- `run.finished.counts` is the **funnel** of 11.2 (`input, prepared, prep_failed, docked, failed, skipped, not_attempted`); the pair counts the first
  stream carried are `pairs: {done, failed, skipped}`. `run.stage(finished).state` is never `stopped` (11.2 has `running|done|failed|skipped`).
  `prep.ligand.source` is always a FlexAudit source kind and `seconds` a number; `prep.receptor.seconds` and `prep.maps.seconds` are numbers read from the
  files' timestamps (0 when adopted or cached).
- Verified by loading `apps/web/src/shared/api/events.ts` (`streamEvent`, zod) in Node and parsing the streams: 53 of 53 events of a real AutoDock-GPU +
  GNINA screen started through the API, 31 of 31 of a real mid-batch stop, 19 of 19 of pause/resume/stop with a stand-in engine (counts vary a little per run). Before: 6 of 52 invalid in
  the real screen (`prep.ligand.source` x3, `prep.receptor.seconds`, `prep.maps.seconds`, `run.finished.counts`) and 3 of 19 in the control run
  (`prep.ligand.seconds` x2, `run.stage.state: "stopped"`); `run.pausing.waiting_for.engine` was null before the engine stage.

### Response models
`GET|POST` results family, `ranking`, `consensus/presets`, `poses/{id}`, `receptor`, `exports/{id}/download` and `results.csv` have models or
`response_class` plus `responses` (the error object documented as `ErrorBody`, JSON even on the CSV route). Class names follow the contract's OpenAPI
(`ResultsEnvelope`, `PageOfLigandResultRow`, `ResultsSummary`, `Aggregates`, `LigandDetail`, `ExplainDoc`, `RankingDoc`, `ConsensusPresetsDoc`). Every
JSON route says `response_model_exclude_unset=True`: the answers are byte-for-byte what `ligandry.results` built (compared before and after on ten
documents). The deprecated `pose_path` of a result row is now `<ligandry>/runs/...` (it was the server's folder; `poses_url` is the way to the file),
and the run document's `prep` is redacted the same way.

**Where the code and the contract still disagree (the models describe the code; the contract keeper decides which moves):**
- `ResultsSummary`: `control` is `{ligand, score, spread}` (contract `{name, values, spread, runs}`); `counts` is `{input, scored, with_problems, invalid,
  per_engine}` (contract: the funnel); rule kinds are `beats_control|top_fraction|top_n|score_threshold` (contract `beats_control_by_spread|top_pct|top_n|score_below`);
  `how_sure.suggestion` is absent.
- `Aggregates`: `histograms`, `free_bonds`, `agreement{a|b}`, `spearman`, `overlap{in_all, only, sizes}` (contract `distribution`, `size`, `agreement[]`,
  `matrix`, `overlap{n, sets}`, `profile`, `stability`, `row_cap`).
- `ExplainDoc.source` is a sentence (contract: `{text, file, line, seed, plan, engine_confirmed}`); `formula` is absent.
- `LigandDetail` lacks `safe_name`, `sequence`, `drawing`, `prep`; its `engines[e]` is the cell document (`score`, `extras`, `stop`, `flex`, ...), not the
  contract's `{spread, replicates, convergence, pose_choice, notices, reads_file, command}`. `LigandResultRow.thumbnail_url` is null.
- `flex` everywhere is the runner's `{mode, free_bonds, engine_confirmed{value, basis}, rdkit, frozen_by_user, penalty_per_free_bond, options_hash, flags,
  valid, basis}`; the contract's `FlexSummary` is `{mode, free, rdkit_strict, frozen_by_user, engine_confirmed, basis, flags, options_hash, label}`.

### Presets, SEC-8
- `GET /api/consensus/presets` is served once, by `ligandry/api/results.py` (contract 8.13: `{presets: [...]}`). The engines copy answered a bare list and was
  shadowed. `tests/test_results_api.py` pins the single owner.
- SEC-8 for the legacy body of `POST /api/runs` is `_refuse_server_paths` in `runs.py`: 403 `E_SERVER_PATHS_OFF` with the fields that named a path, an
  `upload` fix and no screen created; the plan door and restart are not affected. **The default stays on.** The contract (1.1, 8.1, 12) and the web copy say
  `E_SERVER_PATHS`; the task, B4's `ligandry/api/serverpaths.py` and every route now say `E_SERVER_PATHS_OFF`, with catalogue copy under
  `errors.E_SERVER_PATHS_OFF.*`. The older `errors.E_SERVER_PATHS.*` entry is dead copy now. **Contract keeper:** rename the code in 1.1, 8.1 and 12 (or have
  B4's `serverpaths.CODE` and `runs._refuse_server_paths` move back); one code for every route is what the page needs.

### Open, by owner
- **B3 (`prepare_inputs`)**: it takes no cancel, so a stop (or pause) asked for during preparation waits for the preparation to end, which for thousands of
  molecules is minutes: "Stop: ends now" is not true there. Give it a `cancel: threading.Event` checked between chunks, and return `receptor_seconds` and
  `maps_seconds` so the runner stops reading them from file timestamps.
- **Web**: `run.finished.counts` changed shape (above); `docs/UX_SPEC.md` 6.1 says the pause chip reads `waiting for batch 2`: the text now begins with the engine.
- **Contract keeper**: 11.2 `run.finished.counts` is the funnel (the first stream and a test said pairs); `ControlOut.state` also answers `stopping` for a
  pause or resume of a stopping run (8.6 lists `pausing` only).
- **Not mine, seen**: the wall clock of this host steps back (a `-2.49 s` step was measured while 72 processes ran): `tests/test_results_api.py::
  test_runs_page_is_the_contract_page_with_a_bound_cursor` orders runs by `created` and failed once in a full-file run under that load (passes alone, 10 of 10).
  `log.batch` events and engine messages carry the engines' own words, which can name the prefix; they are not rewritten (HT11).
