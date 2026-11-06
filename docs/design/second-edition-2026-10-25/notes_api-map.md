# Ligandry API map: what exists, what a polished web UI still needs

Research notes for designers who have not seen the code. Written 2026-10-25 against the uncommitted working tree of
`/home/aleff/vs/Ligandry` (branch `wip/previous-session-snapshot`, version 0.1.0; `ligandry/api/results.py` is untracked,
`ligandry/api/jobs.py` and four test files are modified). Nothing in the repo was changed to produce this document; it
supersedes the 2026-10-13 version of this file, which described a tree where the receptor, engine, job and results routers
were still stubs.

**How to read the evidence tags.** Every claim that matters carries one of:

- **[ran]** observed by executing it. The API was exercised in-process (FastAPI `TestClient`, signed in the way the page
  signs in) against a scratch software prefix whose `components/`, `envs/`, `bin/` and `state.json` are symlinks into the
  real `~/.ligandry` (read only) and a scratch data folder (`LIGANDRY_DATA`). The real engines were AutoDock-GPU v1.6
  (source build, sm_120) and GNINA 1.3.3 on the RTX 5070 Laptop GPU; Vina-GPU, Boltz-2 and DynamicBind are not installed.
  The test suite was run once, whole: `.venv/bin/python -m pytest -q` gives **200 passed, 34 failed, 20 errors** in 55 s
  (section 12.1 explains every failure; the "153 tests pass" figure in the task brief is stale).
- **[ran, patched]** observed by executing it **after four in-process monkeypatches** that work around the two defects of
  section 1.1 (the probe never touched a file in the repo; section 12.2 lists the patches). Everything about runs, results,
  events and engine cards below carries this tag, because without the patches those endpoints answer 500.
- **[code]** read from the source, not executed.
- **[infer]** reasoning from the above, not verified.

Environment facts that matter: Python 3.14.6 in `.venv`, FastAPI 0.143.0, Starlette 1.7.0, pydantic 2.14.1 **[ran]**.

---

## 1. Summary for designers

### 1.1 Two defects make the server unusable for its two central jobs today

1. **`POST /api/runs` answers 500 for every body [ran].** `ligandry/api/runs.py` looks for `ligandry.plan.gate.check_startable`
   and, because the plan package exists, calls it as `check_startable(plan_id=...)` or `check_startable(legacy=config)`.
   The function's real signature is `check_startable(plan, prefix=None, private=None, library_doc=None)`, so every start
   raises `TypeError: check_startable() got an unexpected keyword argument 'legacy'` and the client sees
   `{code: "E_INTERNAL", title: "Something unexpected happened in Ligandry (code E_INTERNAL, id xxxx)."}`. Ten tests in
   `tests/test_api_runs.py` fail on exactly this. No screen can be started through the API as the tree stands.
2. **Every engine endpoint that needs a sentence answers 500 [ran].** `ligandry/messages/__init__.py` loads seven JSON
   files (`install`, `engines`, `plan`, `flex`, `results`, `errors`, `ui`) from `ligandry/messages/`. **None of them
   exists there.** The only copies are under `apps/web/messages/` and they are a different, partial catalogue (their
   `install.json` has ids like `install.stall` that the Python loader rejects as malformed, and `engines.state.never_tested`
   and the `engines.*.card.*` sentences are absent). Affected: `GET /api/engines`, `GET /api/engines/{id}`,
   `GET /api/engines/{id}/health`, `POST /api/engines/{id}/selftest`, `POST /api/engines/{id}/probe-limits`, the receptor
   box checks that build notices, the campaign runner (`tests/test_autodock.py`, `tests/test_e2e_real.py` fail with
   `FileNotFoundError: .../ligandry/messages/install.json`). `pyproject.toml` `package-data` does not list
   `messages/*.json` either, so even once the files are added, the wheel will not ship them unless that is changed [code].
   A third, independent defect sits behind the second: **`GET /api/engines` fails response validation even with a
   catalogue** because `NoticeOut` in `ligandry/api/engines.py` requires both `id` and `code`, while `messages.notice()`
   emits `code` only (`ResponseValidationError: 8 validation errors ... 'notices', 0, 'id' Field required` [ran, patched]).

   Also: `GET /api/messages` is implemented in `ligandry/api/messages.py` but **not mounted** (`ROUTER_MODULES` in
   `app.py` omits `messages`), so it answers `404 E_NOT_FOUND` [ran].

### 1.2 What works once those are patched [ran, patched]

The session model (one-time link token, HttpOnly cookie, Host and Origin allow-lists, the upload header, no CORS); host
facts; the installer catalogue; engine cards with limits, constraints, presets, honours table and quality bands; the
annotated parameter schema; health with a CUDA probe; receptor upload or PDB fetch, analysis report, choices, Decisions,
cleaned and prepared structure, box suggestion in five modes and the full box check, pocket scan, saved boxes; molecule
sets from uploads, server paths and peptide k-mers; starting a legacy-body run, the snapshot, the event stream with resume,
results as the legacy envelope and as a filtered, sorted, paged table of Figures, summary with a hit rule, chart
aggregates, a per-molecule document, the five-part explain text, the problems ledger, the persisted log, saved rankings,
CSV, delete preview, duplicate and follow-up drafts; the rigid supplied-PDBQT gate (a PDBQT with no `BRANCH` and no
`REMARK SMILES` is refused with `409 DECISIONS_OPEN` until `decisions.rigid_body_found` names a choice).

### 1.3 What a polished UI needs and the API does not have (section 9 has the detail)

No route serves a pose, the docking-frame receptor, an energy breakdown or contacts (the library code for all four exists
in `ligandry/poses.py` and `ligandry/results.py` but `ligandry/api/poses.py` is a 193-byte stub). No plan, draft, audit
ledger, record or receipts route (the `ligandry/plan` package computes all of it; `ligandry/api/plan.py` is a stub). No
install, preflight, doctor, settings, status or samples route (`install.py`, `samples.py` are stubs; the installer with its
journal exists). No per-ligand preparation report in a screen, no depictions, no flexibility options on `POST /api/runs`,
no library funnel or problem list, no job listing, no compare, no export job or report. The run event stream and the web
client's event schema disagree on several fields (section 5.4). Four of 28 capability flags that the UI gates on are true.

### 1.4 Directive 2 (never dock a small molecule as a rigid body silently) today

The preparation layer refuses to substitute a rigid file (`prep/meeko_worker.py` raises on an audit mismatch, FX-12), the
runner writes the `BRANCH` count and the engine-confirmed count into every result (`flex.free_bonds`,
`flex.engine_confirmed`), marks a disagreement `ENGINE_DISAGREES` and `valid: false` (the score is then excluded from
ranking and consensus), a supplied PDBQT is stamped `SUPPLIED_FILE_UNAUDITED` and, when it has no `BRANCH` line, needs an
explicit per-molecule Decision before the run starts [ran, patched; code]. What the API cannot do yet: take flexibility
settings (`RunIn` has no `flexibility`, `overrides` or `reads_file` field, although `prep.stage.prepare_inputs` accepts all
three), show the per-molecule audit (bond list, reasons, drawing) anywhere, or tell the user before the run how many free
bonds each molecule will have. Section 8 has the facts.

---

## 2. Runtime facts that constrain the UI

| Fact | Detail | Tag |
|---|---|---|
| One process, loopback only | `ligandry serve` runs uvicorn on `127.0.0.1:8000` (`--host` must be loopback or the CLI exits 2; `--port`; `--prefix`). `ligandry setup` / `open` start it detached in its own session, hand it the first token and a control key over stdin, write `<data>/server.json` (mode 0600: pid, port, control key, log path) and open `http://127.0.0.1:{port}/#t={token}` in a browser (WSL2: `wslview`, `explorer.exe`, `cmd.exe /c start`; else `xdg-open`). `ligandry stop` revokes through the registration. | [code]; launcher tests fail on this host (12.1) |
| The page | `/` serves `ligandry/web/` (a Vite build of `apps/web`) with an SPA fallback and `no-cache` on `index.html`, `immutable` on `assets/`. The checkout ships a 494-byte placeholder marked `<meta name="ligandry-placeholder">`; the server never serves it: `/` answers **503** "This install has no web interface. Reinstall Ligandry." and `/api/health` reports `web: "placeholder"`. `LIGANDRY_WEB_DIR` points a dev server at another build. `/docs`, `/redoc`, `/openapi.json` are open. | [ran] |
| Security model | Every `/api/*` request except `/api/health`, `/api/session`, `/api/session/links` needs the `ligandry_sid` cookie (30-day sliding; re-sent at most daily), a `Host` in `{127.0.0.1, localhost, [::1]}:{port}`, and, when mutating, an `Origin` equal to the server's own if one is sent, `application/json` or multipart bodies only, and `X-Ligandry-Upload: 1` on multipart. No `Access-Control-Allow-*` header is ever sent. `LIGANDRY_DEV=1` accepts the fixed token `dev` from loopback and the Vite origin `http://localhost:5173`. Tokens and sessions live in process memory: a restarted server needs a fresh link. | [ran] (tests pass) |
| Campaigns are threads | `POST /api/runs` starts a daemon thread inside the API process running `Campaign.run()`. Engines are subprocesses in their own session (`start_new_session=True`); cancel is SIGTERM then SIGKILL after 5 s. One `LAUNCH_LOCK` makes check-then-launch atomic. No queue, no device lock: two runs started together share the GPU. If the process dies, runs left `running`/`queued` are reconciled to `interrupted` (resumable) when the store next opens. | [code]; reconcile [ran] via tests |
| Engines run one after another | `Campaign.run` loops over the engines; inside one run they never overlap. Per-ligand engines (GNINA, Boltz-2, Vina-GPU) use `workers` threads; batch engines (AutoDock-GPU, DynamicBind) run one process per batch, batches bucketed by free-bond band `(8, 15, 24)` and sized so a batch lasts about 180 s (pilot batch of 10, then measured). | [code] |
| Two folders, partly separated | `ligandry.paths.get_home()` = `$LIGANDRY_HOME` or `~/.ligandry` (software prefix: `components/`, `envs/`, `bin/`, `state.json`, `.install/<id>.jsonl`). `ligandry.paths.get_data()` = `$LIGANDRY_DATA` or `$XDG_DATA_HOME/ligandry` (`~/.local/share/ligandry`). **Targets, engine records (`engines/<id>/{limits,selftest,health}.json`), drafts, plans, `server.json`, `logs/` and `tmp/` use the data folder; the run database `ligandry.db`, `runs/<id>/`, `libraries/<id>/` and `cache/grids/` still use the prefix** (`ligandry/api/runstate.py: data_dir() = get_home()`, `ligandry/api/libraries.py: _root() = get_home()/libraries`, `prep/stage.py` grid cache). `targets.run_configs()` reads both databases so `used_by` works either way. | [code] [ran] |
| Python split | The server environment has FastAPI, pydantic, numpy, pandas; **no RDKit, Meeko, gemmi**. Those live in the `rdkit-meeko` env and are driven as subprocesses: `prep/meeko_worker.py` (ligands), `prep/receptor_analysis.py` (`targets.WORKER`, structure analysis and mmCIF conversion), `pose_worker.py` (pose SDF conversion), `prep/depict_worker.py` (2D depictions, no route). Receptor analysis falls back to a pure-Python reader when the env is absent (`analysis_backend: "in-process"` vs `"worker"`). | [code] [ran: `analysis_backend: "worker"`] |
| Blocking handlers | Every handler except the two SSE generators is a plain `def` (FastAPI threadpool). Measured: `GET /api/engines/autodock-gpu/health` 0.4 s, `gnina/health` 0.6 s (each launches the binary and `ctypes`-loads `libcudart`), receptor upload of the 15,000-atom thesis protein through the worker a few seconds, `POST /api/receptors/{id}/prepare` is synchronous unless `?wait=false` (then it is the **only** caller of the generic job system). | [ran, patched] [code] |
| Timestamps | Epoch floats (`created`, `finished`, `updated`, event `ts`) **and** ISO-8601 UTC with milliseconds (`created_at`, `finished_at`, `updated_at`) side by side on runs; targets write `created_at` with `time.strftime("%Y-%m-%dT%H:%M:%S%z")` in **local time** (`2026-10-25T17:09:04-0400`); engine records use second-precision UTC ISO. | [ran, patched] |
| Ids | Runs, libraries, targets, drafts: 12 lowercase hex (`uuid4().hex[:12]`); result key: 16 hex of `sha1(run|engine|ligand)`; pose id `<key>-<n>`; jobs: 12 hex (`token_hex(6)`); plan id: content hash. Library and run ids are validated as strict lowercase hex (an uppercase id is a 404). | [code] [ran] |
| Redaction | `runstate.redact()` replaces the data folder with `<ligandry>` and `$HOME` with `<home>` in snapshot `commands`; `api/engines.redact()` replaces data, prefix and home with `<data>`, `<prefix>`, `~`. **The run snapshot's `config.receptor` and `config.ligands[].path` are not redacted** (`"receptor": "/tmp/ligandry-probe-.../rec.pdb"` came back verbatim), nor is the duplicate draft's `receptor`. | [ran, patched] |

On-disk layout, from the run started in the probe and the code **[ran, patched] [code]**:

```
<prefix>/ligandry.db                                  SQLite: runs, results, notices, rankings, exports
<prefix>/libraries/<id>/library.json                  molecule set document (6.4); uploads/, staged/
<prefix>/runs/<id>/log.jsonl                          persisted engine log (one JSON record per line)
<prefix>/runs/<id>/prep/receptor/<stem>.pdbqt (+ _h.pdb, .pqr, .log when PDB2PQR ran)
<prefix>/runs/<id>/prep/ligands/<safe>.pdbqt, <safe>.sdf, <safe>.flex.json   Meeko output + FlexAudit
<prefix>/runs/<id>/<engine>/<ligand>/...              per-ligand engines (GNINA: <name>.sdf.gz, <name>_flex.pdb)
<prefix>/runs/<id>/<engine>/batch_00000/{filelist.txt, ligands/, maps/, <name>.dlg, .xml, -best.pdbqt}
<prefix>/cache/grids/<key>/*.map, *.maps.fld, meta.json   AutoGrid4 maps, content-addressed (receptor sha, box, types)
<prefix>/.install/<id>.jsonl                          installer journal (no route reads it)
<data>/targets/<id>/{target.json, original.pdb[.gz], atoms.json, cleaned.pdb, prepared/<stem>.pdbqt, pockets.json}
<data>/engines/<id>/{limits,selftest,health}.json     engine records read by the card
<data>/drafts/<id>.json, <data>/plans/<plan_id>/{plan.json, ledger.json}   written by ligandry.plan (no route)
<data>/server.json, <data>/logs/server.log, <data>/tmp/
```

---

## 3. Conventions every endpoint follows (or does not)

- **Content.** JSON in and out; multipart only on `POST /api/libraries` and `POST /api/receptors` (file upload); `text/csv`
  for `results.csv`, `text/plain` for the script export, `chemical/x-pdb`, `chemical/x-mmcif`, `chemical/x-pdbqt` for
  structures, `text/event-stream` for the two streams. Any other request body type is refused with `415 E_CONTENT_TYPE`
  before routing [ran].
- **The one error object [ran].** Every failure, including validation and unexpected exceptions, is
  `{code, severity, title, cause, effect, fixes[], raw, subject, detail}`. `severity` is one of
  `info | heads_up | decision | blocker | failure | invalid` (400/415/422 → `invalid`; 401/403/409 → `blocker`; else
  `failure`; `DECISIONS_OPEN` → `decision`). `fixes[]` entries are `{id, label, kind: apply|navigate|command|link|recheck,
  patch?, to?, command?: {text, needs_root}, check_ids?}`. `subject` is `{kind: engine|ligand|target|box|plan|component|job|
  session|request|run, id}`. `detail` is the legacy FastAPI payload (string, or the validation array for 422) and is
  documented as going away. Unexpected exceptions become `500 E_INTERNAL` with a 4-hex id that also tags the server log;
  the exception name and any path never reach the client [ran]. Codes seen: `E_NOT_SIGNED_IN`, `E_TOKEN_INVALID`,
  `E_HOST_NOT_ALLOWED`, `E_ORIGIN_NOT_ALLOWED`, `E_UPLOAD_HEADER`, `E_CONTENT_TYPE`, `E_CONTROL_KEY`, `E_NOT_FOUND`
  (unknown path or job), `E_RUN_NOT_FOUND`, `E_RUN_ACTIVE`, `E_RUN_NOT_ACTIVE`, `E_RUN_NO_CONFIG`, `E_RECEPTOR_NOT_FOUND`,
  `E_ENGINE_UNKNOWN`, `E_UNKNOWN_ENGINE` (two spellings: runs vs engines router), `E_NO_LIGANDS`, `E_EMPTY_SELECTION`,
  `E_LIGAND_NOT_FOUND`, `E_PRESET`, `E_METHOD`, `E_WEIGHTS`, `E_CURSOR`, `E_FILTER`, `E_FIELD`, `E_HIT_RULE`,
  `E_JOB_FINISHED`, `E_JOB_FAILED`, `E_PLAN_API_MISSING` (501), `E_TARGETS_UNAVAILABLE`, `E_TARGET_UNKNOWN`,
  `E_TARGET_NOT_ANALYSED`, `E_TARGET_IN_USE`, `E_DECISIONS_OPEN`, `E_NOT_PREPARED`, `E_FORMAT_UNAVAILABLE` (501),
  `E_CONVERT_FAILED`, `E_NO_INPUT`, `E_BOX_UNKNOWN`, `E_LIMITS_PROBE_FAILED`, `E_UNKNOWN_DOMAIN`, `DECISIONS_OPEN`,
  `PLAN_STALE`, `PLAN_INVALID`, `AUDIT_PENDING`, `T-*` (targets), `BOX-*` (boxes), `E_INVALID`, `E_INTERNAL`.
  **Exception:** the libraries router still raises bare `HTTPException(400|404|422, "<string>")`, which the handler wraps
  into `{code: "E_BAD_REQUEST"|"E_NOT_FOUND"|"E_INVALID", title: "<string>"}` without a stable domain code [ran].
- **Capability flags [ran].** `GET /api/system.capabilities` is the exact list of UX_SPEC 11.5 as booleans. True today:
  `session_token`, `receptor_upload`, `box_suggest`, `pocket_scan`, `limits_probe`, `engine_progress_per_ligand`,
  `stop_keeps_partial`. False: `plan_api`, `install_api`, `samples`, `receptor_keep_hetero`, `receptor_flex`, `box_drag`,
  `redock_check`, `depictions`, `csv_gz_intake`, `flex_audit`, `streaming_audit`, `bond_freeze`, `fixed_shape_mode`,
  `replicate_runs`, `typed_contacts`, `pose_serving`, `receipts`, `consensus_custom`, `export_jobs`, `offline_bundle`,
  `remote_backends`. The flags are set at import time by the module that implements the feature (`capabilities.enable`),
  so they describe code presence, not whether the feature works (`limits_probe` is true while the endpoint 500s).
  Note `GET /api/runs/{id}.capabilities.pose_serving` is hard-coded `true` per run although no pose route exists.
- **Pagination.** Cursor + `limit` on `GET /api/runs` (`cursor` is an offset string, `next_cursor`), on the paged mode of
  `GET /api/runs/{id}/results` (opaque base64 cursor of the last ligand), `offset`/`limit` on `GET /api/libraries/{id}`
  (clamped 1..1000); everything else is unpaged (`GET /api/libraries`, `GET /api/receptors`, ledger rows, log is a range).
- **Response models.** Most routes have Pydantic models (the OpenAPI document lists 108 schemas). Still untyped (`object`):
  the five library routes, `GET /api/runs/{id}/results`, `/results/summary`, `/results/aggregates`, `/results/{ligand}`,
  `/results/{ligand}/explain`, `GET|POST /api/runs/{id}/ranking` [ran: route table]. `openapi-typescript` will type those
  as `unknown`.
- **Values.** Non-finite numbers are not specially encoded at the HTTP layer; the Figure layer turns NaN/inf into
  `state: "nonfinite"` only where a Figure is built (results table), not in the legacy `results[].extras` or the CSV
  (`repr(float)` writes `nan`) [code].

---

## 4. Endpoint reference

60 operations in the live OpenAPI document (49 paths) [ran]. Grouped by router. "Status" says what happened when it was
called in the probe.

### 4.1 Core and session (`app.py`, `session.py`)

| Method and path | Request | Response | Status |
|---|---|---|---|
| `GET /api/health` | none; no cookie needed | `{status: "ok", version: "0.1.0", web: "placeholder"\|"built"\|"missing"}` | works [ran] |
| `GET /api/session` | cookie optional | `{signed_in, expires_at: ISO\|null, version, stopping: false}` | works [ran] |
| `POST /api/session` | `{token}` (the `t` fragment of the link; 1..64 chars) | `SessionOut` + `Set-Cookie: ligandry_sid=...; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`; `401 E_TOKEN_INVALID` with a `command` fix `ligandry open` | works [ran] |
| `DELETE /api/session` | cookie | `{signed_in: false, stopping: true}`, clears the cookie, calls the launcher's quit hook (stops the server) | works [ran: tests] |
| `POST /api/session/links` | header `X-Ligandry-Control: <key>` (only the launcher has it) | `{url: "http://127.0.0.1:{port}/#t={token}", expires_at}` | works [ran: tests] |
| `GET /api/system` | | host facts (below) + `capability_tokens[]` + `capabilities{}` | works [ran] |
| `GET /api/components` | | `[{id, name, group: engine\|prep\|backend\|core\|..., description, size_mb, requires[], installed, status: ok\|caveats\|unavailable, reasons[], remote_possible}]` for 18 components | works [ran] |

`GET /api/system` keys [ran]: `os, distro, distro_like, distro_version, kernel, glibc, arch, wsl, wsl_kind, container,
jetson, root_user, python, cpu_count, cpu_affinity, cgroup_cpu_limit, cgroup_memory_limit_mb, ram_mb, ram_available_mb,
mounts[], gpus[{name, memory_mb, driver, compute_cap, index, memory_free_mb}], nvidia_smi, opencl{loader, icds[],
platforms[]}, libs{}, tools{conda, mamba, micromamba, docker, podman, apptainer, singularity, git, make, gcc, g++, nvcc,
sbatch, ssh, rsync, clinfo, node, npm, curl, wget, python3, uv, nvidia-smi, sudo}, proxy, leaky_env, sources, cuda_targets,
build_jobs, capability_tokens[], capabilities{}`. On this host: one GPU `NVIDIA GeForce RTX 5070 Laptop GPU`, 8151 MB,
driver 592.02, `compute_cap "12.0"`; tokens `arch:x86_64, conda, conda-like, gcc, git, gpu:blackwell, gpu:cc12.0,
gpu:nvidia, make, os:linux, ssh, wsl, wsl:2`. It runs `nvidia-smi` and probes tools on every call; nothing is cached
[code] (not timed in this session).

### 4.2 Engines and consensus (`engines.py`; the legacy routes in `app.py` are not used because this router exists)

| Method and path | Response | Status |
|---|---|---|
| `GET /api/engines` | `EngineCard[]` in the fixed order autodock-gpu, gnina, vina-gpu, boltz2, dynamicbind | **500** today (1.1); works patched |
| `GET /api/engines/{id}` | one `EngineCard`; `404 E_UNKNOWN_ENGINE` | same |
| `GET /api/engines/{id}/schema` | `{type: "object", properties: {name: JSON-Schema + "x-ligandry": {...}}, required: []}` | works [ran] (no catalogue sentence is rendered; labels come back as `<engines.adg.param.nrun.label>` placeholders under the probe) |
| `GET /api/engines/{id}/health` | `{ok, message, missing_libs[], version, error?: Notice, cuda?: {ok, driver_cuda, runtime_cuda, devices[{index, compute_cap, free_mb, total_mb}], error, source}}`; writes `<data>/engines/<id>/health.json` | **500** today (catalogue); works patched: AutoDock-GPU `ok, version "AutoDock-GPU version: v1.6"`, driver CUDA 13.1, runtime 12.9, 6999 MB free |
| `POST /api/engines/{id}/selftest?probe_limits=true` | `SelfTestOut {engine, ok, started_at, finished_at, seconds, engine_version, device, sentence, scope: docking\|kernels, error?, log_tail[], docking?, gpu_use?, limits?, limits_error?}`; 200 even on failure; records `selftest.json` | not run (a real docking; the catalogue defect applies) [code] |
| `POST /api/engines/{id}/probe-limits` | `{ok, limits?: Limits, error?: Notice}`; AutoDock-GPU only (others get `E_LIMITS_PROBE_FAILED`) | not run [code] |
| `GET /api/consensus/presets` | **two handlers are registered for this path.** The OpenAPI document shows the engines router's `List[ConsensusPresetOut]`; at runtime the results router (mounted earlier, under `runs`) answers with `{presets: [...]}` whose items are `{id, name, formula, method, terms[{source, label, unit, weight, direction}], engines[], legacy, legacy_id, note, compatibility, compatibility_notice}` | works [ran]; shape contradicts the OpenAPI document |

The `EngineCard` [ran, patched; sentences missing because of 1.1]:

```jsonc
{ "id": "autodock-gpu", "name": "AutoDock-GPU", "short": "adg", "monogram": "AD", "component": "autodock-gpu",
  "capabilities": ["batch","flexible_residues","multi_gpu","needs_grid_maps","needs_pdbqt","returns_pose"],
  "installed": true, "message": "",
  "state": "unknown",                       // ready | check_stale | needs_repair | not_installed | not_available | unknown
  "state_reason": "<engines.state.never_tested>",   // "unknown" until a self-test record exists; stale after 7 days or a GPU change
  "verified": true, "chip": null,           // false + "Not verified" chip for vina-gpu, boltz2, dynamicbind
  "version": {"value": null, "source": null},       // from the selftest/health/limits records; null until one exists
  "card": {"what": "...", "protein": "...", "molecule": "...", "ids": {...}, "reads_file_note": null},
  "reads_file": {"default": "pdbqt", "basis": "engine", "reason": "...", "options": ["pdbqt"]},
  "needs": {"box": true, "box_or_reference": false, "smiles": false, "pdbqt": true},
  "scores": [{"id": "score", "label": "...", "unit": "kcal/mol", "direction": "lower_better", "definition": "...", "primary": true,
              "torsional_term_kcal_per_free_bond": 0.2983}, {"id": "ki_uM", "unit": "µM", ...}, {"id": "top_cluster_size", "unit": "poses", "direction": "higher_better"}],
  "limits": {"max_torsions": 57, "max_atoms": 256, "max_atom_types": 32, "source": "headers", "engine_version": "v1.6",
             "checked_at": "2026-10-25T21:09:00+00:00", "verified": true, "evidence": "engine_docs", "max_grid_points": 256,
             "atom_types_source": "headers", "notes": ["read from <prefix>/components/autodock-gpu/src/common/defines.h"]},
  "constraints": [{"id": "grid_points_per_axis", "max": 255, "unit": "points", "source": "engine_message", "evidence": "estimate", "basis": "..."},
                  {"id": "grid_spacing_A", "max": 1.0, "warn_above": 0.5}, {"id": "box_edge_A", "warn_above": 60.0},
                  {"id": "torsional_term_kcal_per_free_bond", "value": 0.2983}],
  "quality_bands": {"caution_above": 15, "unreliable_from": 25, "bands": [{"id": "drug_like", "min_free_bonds": 0, "max_free_bonds": 8, "warning": null},
                    {"id": "caution", 9, 15}, {"id": "quality", 16, 24, "warning": "ADG-TORS-QUALITY"}, {"id": "unreliable", 25, null, "warning": "ADG-TORS-UNRELIABLE"}],
                    "evidence": "estimate", "basis": "..."},
  "speed": {"seconds_per_molecule": {"low": 0.3, "high": 2.0}, "evidence": "estimate", "basis": "...", "measured_here": null},
  "presets": [{"id": "fast_triage", "name": "Fast triage", "values": {"nrun": 10, "nev": 1000000, "lsit": 100},
               "seconds_per_molecule": {"value": 0.33, "evidence": "estimate", "basis": "..."},
               "buckets": [{"min_free_bonds": 0, "max_free_bonds": 8, "label": "up to 8 free bonds", "values": {...}, "warnings": [], "evidence": "estimate"}, ...],
               "notes": ["engines.adg.preset.fast_triage.note"], "recommended": false},
              {"id": "balanced", "values": {"nrun": 50}, "buckets": [nrun 20 | 50 | 100+heurmax 5e7 | 100+heurmax 5e7], "recommended": true},
              {"id": "max_accuracy", "values": {"nrun": 200, "heurmax": 50000000, "stopstd": 0.05}}],
  "devices": {"param": "device", "index_base": 1, "note": "..."},           // GNINA and DynamicBind: index_base 0
  "honours": {"free_bonds": {"status": "honoured", "text": "...", "evidence": "...", "basis": "engine"}, "opened_ring": ..., "frozen_bonds": ..., "rigid_body": ..., "protein": ...},
  "notices": [Notice],                       // standing host notices: GN-RANK, VG-NO-OPENCL, DB-BLACKWELL, DB-POSES-LOST, DB-NO-RELAX, DB-SCORE-DIR
  "availability": {"status": "available"|"blocked", "notice": Notice|null},
  "selftest": null | {"ok", "at", "seconds", "sentence", "age_days", "stale", "error"},
  "health": null | {"ok", "at", "message", "error", "cuda"} }
```

On this host [ran, patched]: autodock-gpu and gnina `installed: true, state: "unknown"` (never self-tested in the scratch
data folder); vina-gpu `not_available` ("Vina-GPU needs OpenCL", blocker `VG-NO-OPENCL`); boltz2 `not_installed`;
dynamicbind `not_available` ("DynamicBind is blocked on this graphics card", `DB-BLACKWELL`, `evidence: unverified`).
GNINA's `limits` is `null` (it has no torsion ceiling); its `honours.free_bonds.basis` is `"estimated"` because by default
it reads the SDF and perceives its own rotatable bonds.

The `x-ligandry` block on every schema property [ran]: `{label, help, unit, level: basic|advanced|managed, group: "Search
effort"|"Search region"|"Scoring"|"Protein"|"Hardware"|"Reproducibility"|"Results", recommended: {min, max}|null,
engine_default, requires[{field, equals?, if_value?}], visible_if: {capability}|{field, equals}|null, presets: {preset id:
value}, warnings[codes], cost_hint, ignored: bool, option_labels, index_base?}`. `required` is `[]` for every engine
(`maps_fld` is managed, built by the run). Section 7.2 lists the parameters.

### 4.3 Jobs (`jobs.py`) [ran: tests pass]

A generic cooperative job runner: a thread, an `EventBuffer`, cancel at safe points, 200 finished jobs kept in memory.

| Method and path | Response |
|---|---|
| `GET /api/jobs/{id}` | `{id, kind, title, status: queued\|running\|done\|failed\|cancelled, created_at, started_at, finished_at, progress: {phase, done, total\|null}\|null, result_ref: "/api/..."\|null, error: ApiError\|null, cancel_requested, last_event_seq, epoch}`; `404 E_NOT_FOUND` |
| `POST /api/jobs/{id}/cancel` | 202 with the job; `409 E_JOB_FINISHED` |
| `GET /api/jobs/{id}/events` | SSE (5.2) |

**Only one caller exists**: `POST /api/receptors/{id}/prepare?wait=false` (kind `receptor.prepare`). There is no
`GET /api/jobs` list, and jobs do not survive a restart [code].

### 4.4 Receptors (`receptors.py`, data in `ligandry/targets.py`, geometry in `ligandry/pocket.py`) [ran]

| Method and path | Request | Response |
|---|---|---|
| `POST /api/receptors` | multipart `file` (`.pdb .ent .cif .mmcif .pdbqt`, optionally `.gz`, 64 MB cap) + optional `name`; **or** JSON `{pdb_id: "1BZL", name?}` fetched from `https://files.rcsb.org/download/` (online only: `503 T-FETCH-OFFLINE`, `404 T-FETCH-UNKNOWN`) | 201 `TargetDoc` (below). Unreadable files are still 201 with `status: "error"` and one `T-UNREADABLE` blocker; too big is `413 T-TOO-BIG` |
| `GET /api/receptors` | | `TargetSummary[]`: `{id, name, created, created_at, format: pdb\|pdbqt\|cif, sha256, bytes, source: {kind: upload\|pdb_id\|sample, filename, pdb_id, sample_id}, chains, residues, atoms, status: analysing\|ready\|needs_you\|blocked\|error, prepared, open_decisions, saved_boxes, used_by: [{id, name, status}]}` |
| `GET /api/receptors/{id}` | | `TargetDoc` |
| `PATCH /api/receptors/{id}` | `{name?, chains?, model?, altloc?, waters?: remove\|keep, additives?: {resname: keep\|remove}, hetero?: {resname: keep\|remove}, nonstandard?: {resname: MET\|...\|remove}, ph?, histidines?: {"A:461": HID\|HIE\|HIP}}` (every Decision option's `patch` is a JSON patch onto this document) | `TargetDoc`; `422 T-CHAIN-UNKNOWN`, `T-CHAINS-NONE`, `T-PH`, `T-HIS-UNKNOWN`; changing a choice sets `prepared_card.state: "stale"` |
| `GET /api/receptors/{id}/structure?format=pdb\|cif&which=original\|cleaned\|prepared` | | the file (`chemical/x-pdb`, `chemical/x-mmcif`, `chemical/x-pdbqt` as attachment); mmCIF conversion needs the worker env (`501 E_FORMAT_UNAVAILABLE`); `409 E_NOT_PREPARED` |
| `POST /api/receptors/{id}/prepare?wait=true` | | `TargetDoc` with `prepared_card`; `409 E_DECISIONS_OPEN` (`severity: decision`) while a hetero group or non-standard residue is unanswered; 409 with the blocker's id when blocked; `wait=false` returns at once with `prepared_card: {state: "running", job_id}` |
| `POST /api/receptors/{id}/box/suggest` | `{mode: ligand\|residues\|pocket\|reference\|blind, group?, chain?, resseq?, residues?: "A:461, B:466", reference?: {filename, text}, padding: 4, spacing: 0.375, cube: false, pocket_rank: 1, engines: ["autodock-gpu","gnina"]}` | `SuggestionDoc {mode, center[3], size[3], rationale, padding, selection_atoms, selection[], snapped_notes[], evidence, pocket?, check: BoxCheckDoc}`; `422 BOX-PICK-TEXT`, `BOX-GROUP`, ... |
| `POST /api/receptors/{id}/box/check` | `{center, size, spacing, engines, picked_residues?, picked_group?, reference?, longest_molecule_angstrom?}` | `BoxCheckDoc` (below) |
| `POST /api/receptors/{id}/pockets` | | `{pockets: [{rank, center, extent, volume_angstrom3, buriedness, residues[], evidence: "unverified", note}], evidence: "unverified", note, seconds}`; cached in `pockets.json` |
| `POST /api/receptors/{id}/boxes` | `{name, center, size, spacing, source, note?}` | 201 `SavedBox {id, name, center, size (snapped), spacing, source, note, evidence, created_at}` |
| `DELETE /api/receptors/{id}/boxes/{box_id}` | | `{ok, id}`; `404 E_BOX_UNKNOWN` |
| `POST /api/receptors/{id}/redock` | | `{capability: "redock_check", available: false, reason: "Not available yet in this version"}` (a stub by design) |
| `DELETE /api/receptors/{id}` | | `{ok, id}`; `409 E_TARGET_IN_USE` naming the screens |

`TargetDoc` = `TargetSummary` + `{filename, gzipped, analysis, choices, decisions[], notices[], prepared_card, saved_boxes_list[],
analysis_backend: worker|in-process, ph_recommended: [6.0, 8.0]}`.

`analysis` [ran]: `{models, model_used, chains: [{id, kind: protein|peptide|nucleic|other, residues, sequence, first, last,
atoms, heavy_atoms, ca_only, hetero_groups, seqres_residues, unmodelled}], atoms: {total, heavy, hydrogens, ...},
hydrogens: {present, count, fraction, rule}, waters: {count, ...}, ions: [HeteroGroup], hetero_groups: [{resname, chain,
count, atoms, heavy_atoms_each, centroid[3], instances: [{id, resseq, centroid}], role: {label, kind: cofactor|nucleotide|
ion|unknown|..., guess}, additive, element}], altlocs: {atoms, residues, labels[]}, gaps: [{chain, after, before, missing,
source: numbering|chain_break, ca_distance_angstrom}], nonstandard_residues: [{resname, count, treat_as}], disulfides:
[{a, b}], histidines: [{id, chain, resseq, resname, state_in_file}], residues, bounding_box: {min, max, center, size},
protein_chains[], ca_only, additive_list: [{resname, label}]}`.

`choices` defaults [ran]: `{chains: <protein chains>, model: 1, altloc: "highest_occupancy", waters: "remove", additives:
{GOL: "remove", ...}, hetero: {FAD: null, ...}, nonstandard: {MSE: null}, ph: 7.4, histidines: {}, as_is: <pdbqt>,
answered_at: {}}`. A `null` hetero or nonstandard entry is an open Decision (`status: "needs_you"`).

`decisions[]` (kind `hetero_group` or `nonstandard_residue`) carry `question`, two `options` with `consequence` and a JSON
`patch`, `affects: {ligands: 0, engines: [autodock-gpu, gnina, vina-gpu]}`, `answered_by: {option, at}|null`. Notices seen
[ran]: `T-HYDROGENS` (found or "will be added at pH 7.4 with PDB2PQR and PROPKA"), `X-REC-RIGID` ("The protein is held
still for AutoDock-GPU, Vina-GPU and GNINA. Flexible side chains are not available yet.", persistent), `T-WATER`,
`T-ADDITIVES`, `T-ADDITIVES-KEPT`, `T-ALTLOC`, `T-NMR`, `T-GAPS`, `T-PDBQT-AS-IS`, `T-HIS-OVERRIDE`, `T-NUCLEIC`,
`T-HETERO-KEEP-UNVERIFIED`, `T-NOH-ADDED`, blockers `T-EMPTY`, `T-NOT-PROTEIN`, `T-NO-PROTEIN`, `T-CA-ONLY`, `T-CHAINS-NONE`,
`T-UNREADABLE`.

`prepared_card` [ran: tests]: `{state: running|done|failed|stale, job_id?, sha256, atoms, atom_types[], polar_hydrogens,
hydrogens_added, ph_used, histidines_applied, changes{}, seconds, text: "What we changed: ...", error, started_at,
finished_at, evidence}`.

`BoxCheckDoc` [ran]: `{center, size (snapped to multiples of 2 spacings), size_as_given, snapped_notes[], spacing,
intervals[3], points[3], readout: "54 x 54 x 54 intervals = 55 x 55 x 55 grid points", volume_angstrom3, residues_inside:
{count, ids[], truncated}, histidines_inside[], picked_inside_fraction, reference_inside_fraction, near_protein_fraction,
lattice_points, centre_outside_angstrom, checks: [{id, level: ok|info|warn|block, text, engine, fix, evidence}],
blocked_engines[], engines: {id: {status: ok|blocked|not_used, limits: {...}}}, cost: {grid_points, maps, maps_mb,
autogrid_seconds, evidence, basis}, valid}`. Check ids seen: `BOX-BURIED`, `BOX-CENTRE`, `BOX-SIZE`, `BOX-PICK-IN`,
`BOX-REF-IN`, `ADG-BOX-MAX` (block at >255 points/axis), `ADG-BOX-BIG` (warn >60 Å), `ADG-BOX-SMALL`, `ADG-SPACING`,
`VG-BOX`.

### 4.5 Libraries (molecule sets) (`libraries.py`, intake in `ligandry/library.py`, `ligandry/peptides.py`) [ran]

| Method and path | Request | Response |
|---|---|---|
| `POST /api/libraries` | multipart `files[]` (SMILES, SDF, MOL2, FASTA, PDB, PDBQT, zip/tar; path-traversal-safe) | 201 summary: `{id, name, created, total, molecule_class: small_molecule\|peptide\|pre_prepared, formats[], errors[] (first 50), n_errors, preview: [row x20]}`; `400` hostile archive, `422` "No ligands found" |
| `POST /api/libraries/paths` | `{paths: ["/abs/file.smi"], name?}` (server-side files; any readable path) | same; `422 File not found` |
| `POST /api/libraries/kmers` | `{fasta, min_len: 3, max_len: 9, step: 1, remove_duplicates: true, name?}` | summary + `{total_generated, duplicates_removed, length_distribution: {"3": 10, ...}}` |
| `GET /api/libraries` | | `[summary without preview]`, newest first |
| `GET /api/libraries/{id}?offset=0&limit=100` | | summary + `{offset, limit, ligands: [row]}` |
| `DELETE /api/libraries/{id}` | | `{ok: true}`; **no check for runs that use it** [code] |

A ligand row: `{name, smiles, sequence, files: {fmt: relative path}, is_3d}`. No descriptors, no depiction, no per-molecule
problem list, no role/tag, no sort or search [code].

### 4.6 Runs (screens) (`runs.py`, `runstate.py`) [ran, patched]

**`POST /api/runs`** → 201 `{id, status: "running", plan_id, gate: {checked, by, rigid_body_suspects[], stamps{}}}`.

Body (`RunIn`): either `{plan_id}` (answers `501 E_PLAN_API_MISSING` when no gate module; with the gate present it 500s
today), or the legacy body:

```jsonc
{ "name": "screen", "receptor": "/abs/path.pdb|pdbqt"  /* or */ "target_id": "<receptor id>",
  "ligands": [{"name", "smiles"?, "sequence"?, "path"?}]  /* or */ "library_id": "<id>",
  "engines": [{"engine_id", "params": {}, "workers": 1, "batch_size"?, "timeout"?, "seconds_per_ligand"?, "skip": {"name": "reason"}}],
  "box": {"center": [x,y,z], "size": [sx,sy,sz]}?, "ph": 7.4, "grid_spacing": 0.375,
  "controls": ["name"], "decisions": {"rigid_body_found": {"name": "dock_as_supplied"|"leave_out"}}, "tags": [], "notes"? }
```

Validation [ran, patched]: `name`, a receptor source and `engines` are required; exactly one of `ligands`/`library_id`;
unknown engine `422 E_ENGINE_UNKNOWN`; missing file `422 E_RECEPTOR_NOT_FOUND`; empty set `422 E_NO_LIGANDS`; a supplied
PDBQT with no `BRANCH` and no `REMARK SMILES` and no decision → `409 DECISIONS_OPEN` whose `raw` holds the Decision
document (`{id: "rigid_body_found", kind, required, question, options: [{id: "dock_as_supplied", label, consequence,
needs_ack: true}, {id: "leave_out", ...}], affects: {ligands, engines}, ligands: [names]}`). Engine `params` are **not**
validated against the schema; a box of any size is accepted (the box checks live only on the receptor router) [code].
`target_id` resolves to the target's cleaned PDB (choices applied) but **not** to its prepared PDBQT: the run prepares the
receptor again under `runs/<id>/prep/receptor/` [code].

**`GET /api/runs?status=&tag=&q=&limit=50&cursor=`** → `{runs: [{id, name, status, stage, paused, created, finished,
created_at, tags, plan_id, counts: {done, failed, skipped?}, total, engines[]}], total, total_is_estimate, next_cursor}`.

**`GET /api/runs/{id}`** (the snapshot the live page rebuilds from) [ran, patched]:

```jsonc
{ "id", "name", "status": "queued|running|done|failed|stopped|interrupted", "stage": "prepare|dock:<engine>|stopping|done|failed|...",
  "paused", "interrupted", "resumable", "active", "created", "finished", "created_at", "finished_at", "updated_at",
  "plan_id": null, "plan_hash": "<sha256 of the sealed record>", "tags": [], "notes": null,
  "config": { ...the RunIn as stored, server paths included... },
  "counts": {"done": 2, "failed": 0}, "problems": 0, "total": 2, "expected": {"<engine>": 2},
  "engines": {"<engine>": {"state": "waiting|running|done|stopped|not_installed|prep_failed|unhealthy", "done", "failed", "skipped", "expected", "pending",
                           "progress": {"done", "total", "rate", "eta_s", "elapsed_s"}, "batches"?: {"done", "planned", "buckets": {"0": n}}, "message"?}},
  "funnel": {"input": 2, "prepared": 2, "prep_failed": 0},
  "seeds": {"<engine>": {"value": 1129473343, "source": "generated|given|engine_has_no_seed_parameter"}},
  "versions": {"tools": {"meeko": "0.8.0", "rdkit": "2026.09.1"}, "<engine>": "<--version line>", "autogrid"?: {...}},
  "host": {"os", "distro", "arch", "wsl", "cpu_count", "python", "gpus": [{"index", "name", "memory_mb", "driver", "compute_cap"}]},
  "devices": {"<engine>": {"index", "all", "index_base"}},
  "commands": {"<engine>": ["<home>/...", "-c", "..."]},            // first argv per engine, redacted
  "stopped_batch": null | {"engine", "batch", "kept", "discarded"},
  "gate": {"checked": true, "by": "ligandry.api.runs.legacy_gate", "rigid_body_suspects": [], "stamps": {}},
  "decisions": {"<kind>": {"answers": {...}, "at": ISO}},
  "last_event_seq": 17, "epoch": 1792962542198, "record_sealed": true,
  "capabilities": {"stop_keeps_partial", "engine_progress_per_ligand", "pose_serving": true, "replicate_runs": false},
  "prep": {"seconds": 1.01, "engine_errors": {}} }
```

| Method and path | Request | Response | Status |
|---|---|---|---|
| `PATCH /api/runs/{id}` | `{name?, notes?, tags?}` | `RunOut` | works |
| `DELETE /api/runs/{id}?confirm=false` | | `{id, deleted: false, files, bytes, results, message}` preview; `confirm=true` deletes the folder and rows; `409 E_RUN_ACTIVE` | works |
| `POST /api/runs/{id}/stop` | | `{ok, status, paused, stage, message}`; the message says whether finished molecules of the batch in progress are kept (`stop_keeps_partial`: AutoDock-GPU only); `409 E_RUN_NOT_ACTIVE` | works (409 case) |
| `POST /api/runs/{id}/pause`, `/resume` | | `ControlOut`; pause waits for the molecule or batch in progress (`message: "Pausing: waiting for <engine> batch 2 (50 molecules)"`), stores `paused`; `409 E_RUN_NOT_ACTIVE` | [code]; tests cover |
| `POST /api/runs/{id}/restart` | | 202 `RunCreated`; relaunches from the stored config, skipping done and skipped pairs (failed pairs are retried); `409 E_RUN_ACTIVE`, `422 E_RUN_NO_CONFIG`, `422 E_RECEPTOR_NOT_FOUND` when the path is gone (a run is still tied to a receptor path, not a plan) | [code]; it does not call the plan gate, so it would work on a run that exists, but no run can be created today (1.1) |
| `GET /api/runs/{id}/ledger` | | `{counts: {input, funnel, per_engine: {engine: {done, failed, skipped}}, problems}, groups: [{reason, code, engine, count, action, ligands[]}], rows: [{ligand, engine, status: failed\|skipped\|invalid, scope: "molecule", message, code, flags[], action: retry\|fix\|fix_and_retry\|decide\|skipped\|skipped_by_choice}], total_rows}` | works |
| `POST /api/runs/{id}/retry` | `{items: [{ligand, engine}], all_failed: false, codes: []}` | 202 `{id, retried, launched, message}`; deletes the rows and relaunches | [code] |
| `GET /api/runs/{id}/log?start=0&limit=500&engine=&ligand=&q=&stream=` | | `{lines: [{offset, ts, engine, ligand, stream, line}], next, total, start}` from `log.jsonl` | works |
| `POST /api/runs/{id}/duplicate` | `{name?}` | 201 `{draft_id: null, stored: false, draft: {...}, library_id, message: "The plan package is not installed; the prefilled draft is returned inline."}` (it looks for `ligandry.plan.drafts`, which does not exist; `ligandry.plan.store.DraftStore` does) | works, never stored |
| `POST /api/runs/{id}/followup` | `{action: redock_max_accuracy\|repeat_seeds\|rescore_gnina\|check_boltz2\|save_set\|duplicate, ligands?: [], top?: N, replicates: 3, name?}` | `DraftOut`; `save_set` writes a new library (structure files copied into it) and returns `library_id` | works |
| `GET /api/runs/{id}/events?after=` | header `Last-Event-ID` | SSE (section 5) | works |

### 4.7 Results (`results.py`, data layer `ligandry/results.py`, `ligandry/consensus.py`) [ran, patched]

**`GET /api/runs/{id}/results`** has two shapes:

1. Without `cursor` or `limit` (the original envelope): `{results: [row], ranking?: [...]}` where `row` is the stored
   result plus Figure fields: `{run_id, ligand, engine, status: done|failed|skipped, score, direction, extras: {numeric},
   pose_path: "<server path>"|null, error, updated, code, flex: {...}, updated_at, score_figure: Figure, extras_figures:
   {key: Figure}, raw, stop_reason, seeds, poses_url: null}`. `?engine=` filters, `?include_failed=0` drops failures,
   `?preset=`/`?weights=` + `?method=minmax|rank` add `ranking: [{ligand, combined_score, complete, <term sources>...} |
   {ligand, combined_score: null, complete: false, missing: [sources]}]`. `pose_path` is an absolute server path (the only
   path leak in results).
2. With `cursor` or `limit` (max 1000, default 200): a page of **one row per molecule with a cell per engine**:
   `{rows: [{ligand, rank, combined: Figure|null, complete, control: "binder"|null, flags[], flex, smiles, status:
   done|partial|pending|skipped|failed, problems, thumbnail_url: null, engines: {id: {status, score: Figure, extras:
   {key: Figure}, code, message, notices[], seeds, best_pose_id, in_box: null, spread: null, invalid: null}}}],
   next_cursor, total, total_is_estimate, unfiltered, hidden, applied: {sort, filter, q}}`. `sort` =
   `field[:asc|desc|best|worst],...` (default best by the main engine), `filter` = `field:op:value` repeated
   (`eq ne lt le gt ge in has between`), `q` searches name, SMILES and tags. Fields: `ligand`, `rank`, `status`,
   `problems`, `control`, `has_pose`, `smiles`, `flags`, `flex.<key>`, `<engine>.score`, `<engine>.<extra>`,
   `<engine>.status`, `<engine>.notices`.

A `Figure` [ran]: `{state: value|zero|estimated|missing|not_applicable|nonfinite|pending|failed, value?, unit?, direction?,
reason?, basis, uncertainty?: {low, high, kind}, invalid?: true, code?}`.

| Method and path | Response |
|---|---|
| `GET /api/runs/{id}/results.csv?preset=&method=&weights=` | `ligand,<engine>.<key>,...` sorted columns, or `ligand,combined_score,complete,<terms>` with a preset; booleans lower-case; filename `ligandry_<id>.csv`; failed rows have empty cells (no error column) |
| `GET /api/runs/{id}/results/summary?hit_rule=top_n:10&control=` | `{engine, direction, counts: {input, scored, with_problems, invalid, per_engine: {e: {done, failed, skipped, pending, missing}}}, control: null \| {ligand, score: Figure, spread: Figure}, rule: {kind: beats_control\|top_fraction\|top_n\|score_threshold, text, applicable, ...}, hits, hit_names[≤200], seeds, how_sure: {replicates: 1, text}}` |
| `GET /api/runs/{id}/results/aggregates?top_n=20` | `{engines[], n, top_n, histograms: {e: {edges[], counts[], n, unit, direction, control}}, free_bonds: {e: {points: [[free, score]], n, reference_slope_kcal_per_bond}}, agreement: {"a\|b": {points: [{ligand, x, y}], n}}, spearman: {"a\|b": r}, overlap: {in_all[], only: {e: []}, sizes}}` |
| `GET /api/runs/{id}/results/{ligand}` | `{ligand, smiles, rank: {position, of, top_pct}\|null, control, flags, flex, status, problems, engines: {e: cell + {score_value, direction, unit, flex, stop, engine_version, seeds, key, batch, has_pose, pose_id}}, provenance: {versions, seeds, box: null, plan_id}, urls: {poses, flex, energy, contacts, log}}`. **`urls.poses`, `urls.flex`, `urls.energy`, `urls.contacts` point at routes that do not exist (404)** [ran]. `404 E_LIGAND_NOT_FOUND`, never another molecule. A molecule literally named `summary` or `aggregates` is shadowed by those routes [code] |
| `GET /api/runs/{id}/results/{ligand}/explain?field=<engine>.<key>` | `{field, what, how, how_sure, compare_with, source, figure}` (AutoDock-GPU: ±2 kcal/mol, Ki range, run-energy range, stop reason; others: "No calibrated uncertainty is available") |
| `GET /api/runs/{id}/ranking` | `{saved: {terms, method, saved_at}\|null, terms_available: [{source, label, engine, unit, direction}], normalised: {ligands[], columns: {source: [0..1]}}, ranking: [{ligand, combined, complete, rank}]}` |
| `POST /api/runs/{id}/ranking` | `{terms: [{source, weight, direction}], method}` → the same document; `422 E_WEIGHTS` |

### 4.8 Export (`exports.py`) [ran]

`POST /api/export/script` `{flavor: ligandry|thesis, format: bash|slurm, config: {workdir, receptor, library, grid_center:
"x,y,z", grid_size|grid_npts, grid_spacing, nrun, nev, ngen, lsmet, heuristics, device, seed, ph, cpu_threads, memory,
control, nummod, ligand_types}}` → `text/plain` script. Takes raw paths and AutoDock-GPU-only parameters; it does not
take a `run_id` or `plan_id` and does not know GNINA or the other engines [code].

### 4.9 Stubs (routers registered with no routes) [ran: route table]

`ligandry/api/install.py` (`/api/install`), `plan.py` (`/api/plan`), `poses.py` (`/api/poses`), `samples.py`
(`/api/samples`): each is a 190-byte `APIRouter` with no operations. `preflight` and `drafts` are named in
`ROUTER_MODULES` but have no module, so they are skipped. `messages.py` has a route but is not in `ROUTER_MODULES`.

---

## 5. The event streams

### 5.1 Framing (both scopes) [ran, patched]

`text/event-stream`, `Cache-Control: no-cache`, `X-Accel-Buffering: no`. Every kept event is one frame
`id: <seq>\ndata: <json>\n\n`; synthetic `reset` and `end` frames carry no `id:`. `: keepalive\n\n` every 15 s of silence.
Envelope: `{seq, epoch, ts (epoch float), scope: "run"|"job", v: 1, type, run_id|job_id, ...payload}`. Resume with
`Last-Event-ID` (the `seq` last seen) or `?after=<seq>` (runs only); `after=-1` replays everything the ring holds. The ring
keeps the last 20,000 events of a run in memory; a client asking for an evicted position first gets
`reset {as_of: ISO}` at `first_available`. `epoch` is a millisecond timestamp assigned when a run is (re)started (jobs: the
server start second); a client that holds a cursor from another epoch must refetch the snapshot. The run stream ends with
`run.finished` then `end`; a request at or past the terminal event gets `end` at once; a run whose ring is not in this
process (server restarted) gets `end {reason: "no event buffer for this screen in this server process"}` at once.
Log lines are **not** in the ring: they go to `runs/<id>/log.jsonl` and the ring sees `log.batch` with an `offset`.

### 5.2 Run scope, types and fields as the runner emits them [ran, patched; code]

| `type` | Payload beyond the envelope and `run_id` | Emitted when |
|---|---|---|
| `run.started` | `plan_id, engines[], total, expected: {engine: n}` | first |
| `run.stage` | `stage: "prepare" \| "<engine id>" \| "rank", state: running\|done\|failed\|stopped\|not_installed\|prep_failed\|unhealthy, counts: {...}` | around every stage |
| `prep.ligand` | `name, free_bonds: int\|null, flags[], seconds: null, ok, error` | once per molecule after preparation (not streamed while preparing; `seconds` is always null here) |
| `prep.finished` | `by_reason: {reason: n}, ligand_errors: n, engine_errors: {engine: msg}` | |
| `engine.started` | `engine, total, pending, seed: {value, source}` | |
| `log.batch` | `engine, ligand (molecule name or "batch_00000" or "" for prep), offset, lines[]` | every 50 lines or 0.5 s, and before any non-log event |
| `engine.progress` | `engine, source: molecule\|batch\|engine_log, done, total, rate, eta_s, elapsed_s, batches?: {done, planned, buckets}, batch?: idx` | per molecule, per batch, or per DLG line parsed |
| `result` | `engine, ligand, status: done\|failed\|skipped, score: number\|null, error, code, flex: {free_bonds, engine_confirmed: {value?, basis: engine\|estimated\|not_applicable, reason?}, flags[]}` | per (molecule, engine) |
| `notice` | `id, severity, subject: {kind: "ligand", id}, text, raw, engine` | engine warnings parsed from the log (`ADG-*`), and `ENGINE_DISAGREES` |
| `run.pausing` | `waiting_for: "<engine>: <ligand>" \| "<engine> batch 2 (50 molecules)"` | on pause request |
| `run.paused`, `run.resumed` | none | |
| `run.stopping` | `waiting_for` | on stop request |
| `engine.finished` | `engine, status: done\|stopped\|not_installed\|prep_failed\|unhealthy, message` | |
| `run.finished` | `status: done\|failed\|stopped, counts, error?` | terminal |
| `reset` | `as_of` | synthetic |
| `end` | `reason?` | synthetic |

Observed order for a two-molecule, one-engine run: `run.started, run.stage, prep.ligand ×2, prep.finished, run.stage ×2,
engine.started, log.batch, result, engine.progress, log.batch, result, engine.progress, run.stage, engine.finished,
run.stage, run.finished, end` (18 kept events).

Not emitted although named in the contract: `prep.started`, `prep.receptor`, `prep.maps`, `decision.opened`,
`decision.answered` (a run never pauses for a decision; decisions are only checked before start) [code].

### 5.3 Job scope [ran: tests]

`job.progress {phase, done, total|null}`, any custom type the job emits (`library.ingest.progress`, `doctor.step` are
validated loosely), `job.finished {status, result_ref, error: ApiError|null}`, then `end`. `reset` on eviction.

### 5.4 What the web client expects, versus what is sent [code]

`apps/web/src/shared/api/events.ts` parses every frame with a zod union and **drops any event that does not match**
(`parseEvent` → `safeParse` → `console.warn('[sse] ignored an event ...')`). Comparing its schema with the emitter:

| Field | Client schema | Server sends | Effect |
|---|---|---|---|
| envelope `ts` | `z.string().optional()` | epoch float | every event fails to parse |
| `run.started.plan_id` | `z.string()` | `null` for legacy runs | dropped |
| `result.score` | Figure-like object | a number | dropped |
| `result.error`, `prep.ligand.seconds`, `prep.ligand.error` | `.optional()` (undefined only) | `null` | dropped |
| `notice.subject` | `z.string()` | `{kind, id}` | dropped |
| `engine.progress.source` | `enum ['engine_log', 'batch']` | also `"molecule"` | per-ligand engines' progress dropped |
| `decision.opened.decision_id` | expected | never emitted | n/a |

The committed TypeScript twins (`packages/api-client/schema.d.ts`, `openapi.json`, `events.d.ts`) **do not exist** in the
tree (`packages/api-client/` holds only `fixtures/codes.json`), so `apps/web` cannot build its typed client from the repo as
it stands [ran: `ls`]. The API_CONTRACT's `v: 2` envelope and `?v=2` switch are not implemented; the server sends `v: 1`
and ignores a `v` parameter [code].

---

## 6. Data model

### 6.1 SQLite (`ligandry/runstore.py`, `<prefix>/ligandry.db`) [code]

```
runs     (id PK, name, status, config JSON, created, finished, plan_id, plan_hash, record JSON, notes, tags JSON,
          paused INT, stage, epoch INT, meta JSON, updated, interrupted INT)
results  (run_id, ligand, engine, status, score REAL, direction, extras JSON{numeric}, pose_path, error, updated,
          meta JSON{engine details: seeds, stop, notices, engine_version, best_run, n_atoms, grid_center, ...},
          key (16 hex), code, batch INT, flex JSON; PK (run_id, ligand, engine))
notices  (run_id, seq, id, severity, subject_kind, subject_id, engine, title, body JSON, created)
rankings (run_id PK, spec JSON{terms, method}, updated)
exports  (id PK, run_id, status, request JSON, result JSON, created, finished)     -- no route writes or reads it
```

Columns are added in place to older databases. `status` of a result: `done` (score present, no error), `failed`, `skipped`
(`mark_skipped`, code `SKIPPED_BY_CHOICE` or `SKIPPED`). `score_table()` feeds consensus and **treats `flex.valid ==
false` as missing**, so an `ENGINE_DISAGREES` score never ranks [code].

### 6.2 The run `meta` document (what the snapshot is built from) [ran, patched]

`names` (safe name → original), `plan_id`, `started`, `finished`, `host`, `expected`, `total`, `engines` (per-engine state
doc), `funnel`, `seeds`, `versions`, `devices`, `commands`, `stopped_batch`, `gate`, `decisions`, `last_event_seq`,
`epoch`, `prep`. `update_meta` merges two levels deep.

### 6.3 The `flex` object on every result [ran, patched; code]

```jsonc
{ "mode": "flexible|custom|rigid|as_supplied",      // from the audit's options; "flexible" when there is no audit
  "free_bonds": 5,                                     // BRANCH lines of the PDBQT Ligandry wrote (null: no PDBQT)
  "engine_confirmed": {"value": 5, "basis": "engine"}  // AutoDock-GPU prints it; {"value": n, "basis": "estimated", "reason": "<engine> does not report this"}; {"basis": "not_applicable", "reason": "this engine decides how the molecule moves"}
  "rdkit": 6,                                          // RDKit strict rotatable bonds from the audit, else null
  "frozen_by_user": 0, "torsional_term_kcal": 1.49, "penalty_per_free_bond": 0.2983, "options_hash": "...",
  "flags": ["SUPPLIED_FILE_UNAUDITED", "RIGID_BODY", "ENGINE_DISAGREES", ...],
  "valid": true,                                        // false only for ENGINE_DISAGREES
  "basis": "audit|file|engine" }
```

In the paged results, per-molecule `flex.engine_confirmed` becomes `{engine: {...}}` and `flags` the union over engines.

### 6.4 Documents on disk [code] [ran]

- **Library** `library.json`: `{id, name, created, molecule_class, formats[], errors[], ligands: [{name, smiles, sequence,
  files: {fmt: relpath}, is_3d}]}`; files under `uploads/` (as uploaded) and `staged/` (one file per compound for SDF,
  MOL2, PDB inputs). Re-read from disk on every request; no index.
- **Target** `target.json`: the `TargetDoc` of 4.4 plus `prepared.file`, `pockets`, with `original.<fmt>[.gz]`,
  `atoms.json` (the atom table), `cleaned.pdb`, `prepared/<stem>.pdbqt`, `pockets.json` next to it.
- **FlexAudit** `runs/<id>/prep/ligands/<safe>.flex.json` (written by `prep/meeko_worker.py`, re-read by the runner):
  `{schema, ligand, source: {kind: smiles|sdf|sequence|supplied_pdbqt, conformer, input_sha}, options: {mode, amides,
  macrocycles, macrocycle_allow_aromatic_cut, polar_h_rotors, symmetric_tops, esters, freeze[], ring_opening, meeko, rdkit,
  seed, optimize}, options_hash, counts: {free, rdkit_strict, rdkit_nonstrict, torsdof, polar_h, ring_torsions, frozen,
  cut, merged_h, atoms, pseudo_atoms, heavy_atoms, bonds, by_class, frozen_by_reason, candidates, ...}, bonds: [{a, b,
  atoms, state: free|frozen|cut, reason, sub, overridable, trivial}], requested: {freeze_applied[], freeze_ignored[]},
  flags[], penalty_kcal: {per_free_bond, total}, drawing: {atoms: [{i, el, x, y}], viewBox}|null, written: {branches,
  torsdof, atoms, pseudo_atoms, types, smiles}, limits: {}, prep_seconds}`. A supplied PDBQT gets a reduced audit with
  `options.mode: "as_supplied"`, `bonds: []`, `drawing: null`, flags `RIGID_BODY` (when `BRANCH` count is 0 and the molecule
  has candidates) and `SUPPLIED_FILE_UNAUDITED`. **No route serves this document; only the `flex` summary of 6.3 and the
  `prep.ligand` event reach the client.**
- **Engine records** `<data>/engines/<id>/limits.json | selftest.json | health.json` (atomic writes; the card reads them).
- **Drafts and plans** `<data>/drafts/<id>.json` (ETag = content hash, merge patch, version counter),
  `<data>/plans/<plan_id>/{plan.json, ledger.json}` (immutable; id = content hash): written by `ligandry.plan.store`,
  **no route**.
- **Installer journal** `<prefix>/.install/<id>.jsonl`: every install event, resumable (`state.follow_journal`), **no route**.

### 6.5 The plan package (exists, unreachable) [code]

`ligandry/plan/models.py` defines the `Draft` the wizard would edit (`target {receptor_id, chains, waters, additives,
hetero, ph, hydrogens}`, `pocket {center, size, spacing, padding, way}`, `molecules {library_id, ligands, exclude, sample,
conformer, controls}`, `engines [{id, preset: fast|balanced|max|custom, params, seed, replicates: 1|3|5, device,
reads_file: pdbqt|sdf}]`, `flexibility {mode, amides, macrocycles, polar_h_rotors, symmetric_tops, esters, freeze[],
ring_opening, ack, per_ligand}`, `audit {mode: auto|full|sample, sample_size, seed}`, `decisions`, `policies`,
`consensus`) and the `Plan` it computes (`plan_id, plan_hash, valid, can_start, start_label, sentence[], notices[],
decisions[], steps[], estimates, engines: [{effective_params, command[], honours, limits, reads_file, count_basis, seed,
device, statuses, buckets, seconds_per_molecule, quality_bands}], flexibility: {headline, mode, ack, histogram, median,
max, completeness, ...}, inputs, audit: {state, job_id}, methods, box, seeds`), a `LedgerRow` per molecule, `Startability`,
`WhatIfOut`, `RulePreviewOut`, `AuditOut`. `plan/plan.py: compute_plan(draft, ctx)` builds it (51 KB of logic),
`plan/gate.py: check_startable(plan, ...)` is the door, `plan/limits.py` probes engine ceilings. Nothing under
`ligandry/api/` calls `compute_plan`.

---

## 7. Engine metadata as exposed today

### 7.1 The registry (`ligandry/engines/*.py`) [code]

| Engine | id | Kind | Capabilities | Reads | Receptor | Device param (base) | Scores (primary first) | Honours (free bonds / opened ring / frozen / rigid / protein) |
|---|---|---|---|---|---|---|---|---|
| AutoDock-GPU | `autodock-gpu` | batch | `needs_pdbqt, needs_grid_maps, returns_pose, batch, multi_gpu, flexible_residues` | pdbqt | pdbqt + AutoGrid4 maps | `device` (1) | `score` kcal/mol ↓, `ki_uM` ↓, `top_cluster_size` ↑; extras `n_poses, n_clusters, mean_energy, rotatable_bonds, ligand_rotatable_bonds, torsional_term_kcal, score_without_torsional_term, evals_performed, evals_set, run_energy_min/max` | honoured ×5 |
| GNINA | `gnina` | per ligand | `needs_box_or_reference, returns_pose, cnn_scoring, flexible_residues` | sdf, mol2, pdbqt, pdb (pdbqt when settings differ from defaults or `reads_file: pdbqt`) | PDB as given | `device` (0) | `score` kcal/mol ↓ (minimizedAffinity of the best Vina pose; `GN-RANK` notice), `cnn_score` ↑, `cnn_affinity` pK ↑, `cnn_vs` ↑, `cnn_variance` ↓, `n_poses` | honoured / changed / honoured / honoured / honoured |
| Vina-GPU 2.1 | `vina-gpu` | per ligand | `needs_box, needs_pdbqt, returns_pose, opencl` | pdbqt | pdbqt | none | `score` ↓, `n_poses` | honoured / changed / honoured / honoured / honoured; **unverified** |
| Boltz-2 | `boltz2` | per ligand | `co_folds, returns_pose, predicts_affinity, needs_smiles, constraints` | SMILES | sequence from the PDB (one chain) | `devices` count | `binder_probability` ↑ (primary), `affinity_value` log10 µM ↓, `confidence_score` ↑ | not_applicable ×5; **unverified** |
| DynamicBind | `dynamicbind` | batch | `flexible_protein, returns_pose, needs_smiles, batch, predicts_pkd` | SMILES | PDB | `device` (0) | `score` pK ↑, `lddt` ↑, `lddt_mean`, `affinity_best_pose`, `n_poses`; poses not collected (`DB-POSES-LOST`) | not_applicable ×5; **unverified**, blocked on Blackwell |

Every receptor is rigid for AutoDock-GPU, Vina-GPU and GNINA (the `X-REC-RIGID` notice on every target says so; `flexres`
and `flexdist*` parameters exist in the schemas but are `visible_if: {capability: "receptor_flex"}`, which is false) [code].

### 7.2 Parameters (`schema()`), with their `x-ligandry` level and group [code] [ran]

- **autodock-gpu**: `maps_fld` (managed), `flexres` (advanced, Protein, hidden), `nrun` 20 [basic, Search effort, band 20..100,
  presets 10/50/200], `lsmet` ad|sw|sd|fire, `heuristics` true, `heurmax` 12e6, `nev`, `ngen`, `autostop` true, `asfreq` 5,
  `stopstd` 0.15, `psize` 150, `lsit` 300, `rmstol` 2.0, `gbest` true (managed), `xmloutput` true (managed), `device` 1
  (advanced, Hardware, 1-based), `all_devices` false, `seed` [basic, Reproducibility].
- **gnina**: `exhaustiveness` 8 [basic, band 4..64], `num_modes` 9, `cnn_scoring` rescore|none|refinement|metrorescore|
  metrorefine|all [basic, Scoring, slow values flagged `GN-CNN-SLOW`], `autobox_ligand` (managed), `autobox_add` 4.0,
  `flexdist_ligand`, `flexdist` (hidden), `minimize`, `score_only`, `cpu`, `device` (0-based), `seed`.
- **vina-gpu**: `variant` (managed, **ignored**: `detect()` decides), `thread` 8000 [basic, ≤10000], `search_depth`,
  `num_modes` 9, `opencl_binary_path` (managed).
- **boltz2**: `protein_chain`, `protein_sequence`, `predict_affinity` true, `primary_score`, `msa` server|empty|path
  (decision `msa_server`), `msa_cache`, `pocket_residues[]`, `pocket_max_distance` 6, `pocket_force`, `diffusion_samples` 1,
  `recycling_steps` 3, `sampling_steps` 200, `diffusion_samples_affinity` 5, `sampling_steps_affinity` 200,
  `affinity_mw_correction`, `use_potentials`, `devices` 1, `accelerator` gpu|cpu, `no_kernels`, `output_format` pdb|mmcif,
  `seed`.
- **dynamicbind**: `savings_per_complex` 3, `samples_per_complex` 10 [basic], `inference_steps` 20, `device` 0,
  `num_workers` 4 (ignored in screening mode), `no_relax` (ignored), `rigid_protein` false [basic, Protein], `seed` 42,
  `python`, `relax_python` (managed).

The runner always records a concrete seed: a random one is generated when `seed` is absent and the engine has a `seed`
property (`seeds.<engine>.source: "generated"`); Vina-GPU has none (`engine_has_no_seed_parameter`) [ran, patched].

### 7.3 Consensus recipes [ran]

`adg_gnina` (0.5 AutoDock-GPU score ↓ + 0.5 GNINA CNNaffinity ↑), `vina_cnn` (0.4 GNINA score ↓ + 0.6 CNNaffinity ↑; legacy
id `vina+cnn`), `boltz2_docking`, `dbsa` (DynamicBind pK ↑ + lDDT ↑), `dbsa_legacy` (marked `legacy`/`compatibility` with
notice `DB-SCORE-DIR`). Methods `minmax` (constant input → 0.5) and `rank`. Custom weights through `?weights=<json>` or the
saved ranking.

---

## 8. Ligand and receptor flexibility: what the platform decides today

| Question | Answer | Tag |
|---|---|---|
| How is a ligand prepared? | RDKit ETKDG (seed 42) + MMFF94 optimisation, then Meeko 0.8 with the "effective flexibility" object (`mode flexible, amides frozen, macrocycles open, polar_h_rotors flexible, symmetric_tops flexible, esters flexible, freeze []`). The worker audits the same molecule it writes: `BRANCH` count must equal the audited free count or the file is deleted and the molecule fails (`AuditMismatch`); an unexplained frozen bond fails it (`Unexplained`); a rigid substitute is never written (FX-12). Earlier files are adopted only when `options_hash` matches. | [code] |
| Can the user change any of that through the API? | **No.** `prepare_inputs()` accepts `flexibility`, `overrides` (per ligand) and `reads_file` (per engine), but `Campaign._prepare` does not pass them and `RunIn` has no such fields. The audit's `flags`, `counts`, `bonds`, `drawing` exist on disk and only `flags` + `counts.free` + `counts.rdkit_strict` reach the client through `flex`. | [code] |
| Does the user see the torsion count before the run? | No: `prep.ligand` events arrive after preparation inside the run; there is no dry run or plan ledger route. | [code] |
| What about a PDBQT the user brings? | Its `BRANCH` count is read (`count_branches`); the run-level gate refuses a 0-`BRANCH` file without `REMARK SMILES` until `decisions.rigid_body_found[name]` is `dock_as_supplied` (stamped `RIGID_BODY_ACK` in `gate.stamps`) or `leave_out` (skipped with reason). Results carry `SUPPLIED_FILE_UNAUDITED` and, from the intake audit, `RIGID_BODY`. A pre-prepared library (`molecule_class: pre_prepared`) goes through the same gate. | [ran, patched] |
| What does each engine confirm? | AutoDock-GPU prints the number of rotatable bonds (DLG) → `engine_confirmed.basis: "engine"`; GNINA from SDF perceives its own and prints nothing → `"estimated"`; GNINA from the audited PDBQT honours the tree (handed over when settings differ from defaults, when a molecule has overrides, or on request); Boltz-2 and DynamicBind decide themselves → `"not_applicable"`. A disagreement between the written and confirmed counts marks the score invalid. | [code] [ran: flex shapes] |
| Torsion ceiling | AutoDock-GPU 57 torsions / 256 atoms / 32 atom types read from the source build's headers (`limits.source: "headers"`); the task brief's "32 torsions" is the release-binary figure, this build's header says 57. The engine's own refusal (`Error: Ligand includes too many rotatable bonds (more than 57)`) is captured per molecule as code `ADG-REFUSED` with the engine's words. Nothing checks the count against the limit before the run. | [ran, patched: card] [code] |
| Receptor | Rigid for the three docking engines; PDB2PQR/PROPKA at the chosen pH only when the file has no hydrogens (`MIN_H_FRACTION` rule); histidine forms can be chosen per residue; kept cofactors are "Not verified" (`T-HETERO-KEEP-UNVERIFIED`). | [ran] |

---

## 9. What a polished web UI needs that does not exist yet

Grouped by the journey of UX_SPEC 4 to 7. "Library exists" means the computation is in the package and only the route is
missing.

**Setup and installation**
1. Install, preflight, profiles, doctor, repair, uninstall, lock and storage routes (API_CONTRACT 4.5 to 4.14): none exist.
   The installer (`ligandry/installer/engine.py`) already streams events, journals every step to
   `<prefix>/.install/<id>.jsonl`, supports pause and cancel, rollback and verifiers; `ligandry/_testing/simulate.py` can
   fake a host for UI work. Needed: `POST /api/install/plan`, `POST /api/install`, `GET /api/install/{id}` + `/events` +
   `/log`, the control routes, `GET /api/preflight`, `GET /api/profiles`, `POST /api/doctor`.
2. `GET /api/status` (polled strip: GPU free memory, engine states, install state, open decisions, disk) and `GET /api/home`.
3. `GET /api/settings`, `GET /api/devices`, `GET /api/network`.
4. `GET /api/messages` mounted, and the catalogue files present in the package (1.1).
5. Engine self-test on demand works in code but cannot be reached until the catalogue exists; the card's `state` stays
   `unknown` until a self-test has run (a fresh install shows every engine as "never tested").

**Target**
6. Everything in 4.4 exists. Missing: the trust check (`redock` is a declared stub), flexible residues (`receptor_flex`
   false), per-target saved pockets, a `GET /api/receptors/{id}/pockets` (only POST), and a cleaned structure in the
   docking frame of a *run* (see 11).

**Pocket**
7. Exists server side. Missing: a way to carry the chosen box into a run other than copying numbers into `RunIn.box`
   (there is no `box_id`), and the longest-molecule check needs the molecule set's longest extent, which no library route
   computes.

**Molecules**
8. Library intake has no CSV, no `.gz`, no per-line SMILES validation report, no funnel (`read, valid, unique, selected`),
   no descriptors (MW, heavy atoms, rotatable bonds, HBD/HBA, logP, charge), no `smiles` for SDF inputs, no search or sort,
   no subset or random sample, no control/role marking (`controls` is a list of names on `RunIn`), no tags, no
   depictions (`prep/depict.py` and `depict_worker.py` exist; `depictions` flag false), no "refuse delete while referenced".
   `GET /api/libraries/{id}` re-reads and slices the whole `library.json` on every page.

**Engines and flexibility (the plan)**
9. No draft or plan routes: `POST /api/drafts`, `PATCH /api/drafts/{id}` (ETag), `POST /api/plan`, `GET /api/plan/{id}`,
   `GET /api/plan/{id}/ligands` (the per-molecule audit ledger), `GET /api/plan/{id}/ligands/{name}/audit` (bond list,
   reasons, drawing), `POST .../whatif`, `POST /api/plan/rules/preview`, `GET /api/plan/{id}/events` (streamed audit of a
   large set). The package computes all of it; the audit worker runs inside a campaign only.
10. `POST /api/runs` must take `flexibility`, per-ligand `overrides`, per-engine `reads_file`, `replicates`, `device` by
    stable id, a `box_id`, a `target_id` that reuses the prepared PDBQT, and validate `params` against the schema and the
    box against the engine ceilings before launching. Today it starts a thread first and lets the engines fail later.
11. Presets are described on the card but `EngineIn` has no `preset`/`effort` field; the follow-up action writes
    `effort: "max_accuracy"` into `params` as a plain key [code].
12. The `plan_id` door (`POST /api/runs {plan_id}`) needs the gate call fixed and `ligandry.plan.gate.check_startable` to
    load the plan by id; `ligandry.record.seal` does not exist (a minimal record with `plan_hash` is sealed instead).

**Live run**
13. The event stream disagrees with the client schema (5.4); `prep.ligand` has no `seconds`; no `prep.receptor`,
    `prep.maps`, `prep.started`; no per-batch `started_at`; no `decision.opened`. The snapshot has no `eta_s` at run level,
    no GPU samples, no `summary` sentence.
14. Runs cannot be queued: a second `POST /api/runs` starts a second thread on the same GPU.

**Results**
15. **Poses**: no `GET /api/runs/{id}/results/{ligand}/poses`, `GET /api/runs/{id}/poses/{pose_id}` (SDF/PDB/PDBQT),
    `GET /api/runs/{id}/receptor` (docking frame), `/energy`, `/contacts`. `ligandry/poses.py` implements listing
    (AutoDock-GPU runs and clusters with per-pose energies and RMSD, GNINA per-pose tags, Vina-GPU models, Boltz-2 single
    model, DynamicBind "not saved"), pose text in three formats with a cached SDF conversion through the worker, and the
    receptor as PDB; `ligandry/results.py` implements distance contacts. The per-molecule document already advertises the
    four URLs. `pose_serving` must stay false until they exist.
16. Per-molecule `flex` route (`/results/{ligand}/flex`: the full audit plus the engine-confirmed count), record
    (`/record`), receipts (`/receipts`), `PATCH /runs/{id}/decisions` for mid-run decisions.
17. `GET /api/compare?a=&b=`, export jobs (`POST /api/runs/{id}/exports`, zip download), the HTML report,
    `POST /api/export/script {run_id|plan_id}` covering every engine.
18. `thumbnail_url`, `in_box`, `spread`, `invalid` on page rows are always `null` placeholders; `combined` needs a preset
    or saved ranking; the CSV has no error column and no flexibility columns.

**Samples**
19. `GET /api/samples`, `POST /api/samples/{id}/open`: `ligandry/samples/tr.pdb` (the thesis receptor) ships in the
    package and `samples/rehearsal/` is an empty folder; no route and no molecule set for the Example.

**Cross-cutting**
20. A `GET /api/jobs` list; jobs that survive a restart; ingest, plan audit, doctor and export as jobs (only receptor
    preparation uses the job runner).
21. Server paths out of the contract: `RunIn.receptor`, `LigandIn.path`, `POST /api/libraries/paths`, `config.receptor` in
    the snapshot and drafts, `pose_path` in results, `maps_fld`/`autobox_ligand`/`flexres`/`msa` file parameters.
22. One timestamp format (targets use local time with `%z`, runs UTC with milliseconds, records UTC seconds).

---

## 10. API and architecture weaknesses

### 10.1 Breakage and contract drift [ran]

- `POST /api/runs` 500 (gate signature); engine endpoints 500 (missing catalogue); `GET /api/engines` fails response
  validation (`NoticeOut.id`); `GET /api/messages` unmounted (1.1).
- Two handlers for `GET /api/consensus/presets` with different shapes; the OpenAPI document describes the one that does not
  answer (4.2).
- Tests encode the previous wording and codes in places: `tests/test_session.py` expects `"Unknown run 'nope'"` /
  `E_NOT_FOUND` where the server now says `"That screen does not exist."` / `E_RUN_NOT_FOUND`;
  `tests/test_api_runs.py` expects `run_started`/`engine_started` event names where the server emits `run.started`;
  `tests/test_web_hosting.py` expects `/api/nope` to be 404 on an unauthenticated client (it is 401 by design of the
  guard); `test_components.py` expects manifest keys (`asset_glob`) and a dependency order the manifests no longer have;
  `test_system.py` patches `_detect_gpus`, which was renamed; `test_receptors.py` expects `limits.source == "table"`
  where the box check now says `"engine"`, expects `T-NOT-PROTEIN` for a file the analyser now calls unreadable, and the
  `pdb_id` fetch test fails with `TypeError: string indices must be integers` (the `cause` field is built from
  `exc.reason` wrongly when `urlopen` is patched); `test_packaging.py` fails on `FileExistsError` when building the
  placeholder wheel twice in one session and asserts `set -eu`/`pipefail` wording. The helper `session.test_client` is
  imported into test modules under a name pytest collects as a test (6 "fixture 'app' not found" errors).
- The committed TypeScript client and `openapi.json` do not exist; `apps/web/src/shared/api/client.ts` imports
  `packages/api-client/schema` [ran: `ls`].

### 10.2 Coupling and persistence [code]

- Runs, the database, libraries and the grid cache live in the software prefix (`runstate.data_dir() = get_home()`,
  `libraries._root()`), while targets, engine records, drafts and plans live in the data folder. Uninstalling or
  re-installing the prefix removes screens and molecule sets; `targets.run_configs()` papers over it by reading both
  databases. The documented rule (`paths.py`: "Repair, update and uninstall work on the prefix and never touch the data
  folder") is only half true.
- The event ring, the active-campaign table, the `LogStore` handles, the results-table cache, the token and session
  tables, the control key and every job are process memory. A restart drops them; a reconnecting client gets `end` with a
  reason and must refetch; jobs vanish.
- One `RunStore` connection per database with `check_same_thread=False` and a re-entrant lock; every query is a full
  `SELECT *` (e.g. `list_runs` loads every run to filter in Python; `run_document` loads every result to count invalid
  rows; `results_version` is the cache key).
- A run is tied to a receptor **path** (`config.receptor`): a moved file makes restart fail with `E_RECEPTOR_NOT_FOUND`;
  a target chosen by id is resolved to its cleaned PDB at start and re-prepared inside the run rather than reusing the
  target's prepared PDBQT.
- `legacy_gate` reads every supplied PDBQT in the request thread before answering; no size limit on inline `ligands`.

### 10.3 Semantics that mislead [code] [ran, patched]

- `GET /api/runs/{id}.capabilities.pose_serving` is `true`; the global flag is `false`; the pose URLs 404.
- `GET /api/runs/{id}/results/{ligand}.urls` names four routes that do not exist.
- `DraftOut.message` says "The plan package is not installed" although `ligandry.plan` is installed (it looks for a
  `drafts` module that is not there); drafts are therefore never stored.
- `prep.ligand.seconds` is always `null`; `prep.finished.by_reason` keys are free-text reasons, not codes.
- `EngineIn.workers` is ignored by batch engines; `batch_size` applies to batch engines only; nothing says which.
- `GET /api/system.capabilities` is code presence, not working features (`limits_probe` true while 500).
- `results.csv` with a preset omits every ligand that lacks a term (only `complete` rows are written) and writes nothing
  for failures.

### 10.4 Security and robustness [code]

- `POST /api/libraries/paths`, `RunIn.receptor`, `LigandIn.path`, `maps_fld`, `autobox_ligand`, `flexres`, `msa` read any
  file the server user can read; the session model makes this a local-user concern only.
- Engine `params` go to `build_command` unvalidated (the adapters raise `ValueError` for bad enums at run time, per batch,
  as `ENGINE_EXCEPTION`).
- `GET /api/runs/{id}/log` and the ledger are unbounded in the number of rows they consider (the ledger loads every result).
- `EventBuffer` holds up to 20,000 events per run in memory for as long as the process lives; `forget()` runs only on
  delete.

---

## 11. Contract versus implementation (UX_SPEC 11.2 / API_CONTRACT appendix A)

| Area | Contract operations | Implemented | Stub router, no routes | Missing |
|---|---|---|---|---|
| Session, system, messages, jobs | 13 | `GET/POST/DELETE /api/session`, `POST /api/session/links`, `GET /api/health`, `GET /api/system`, jobs (3) | | `GET /api/status`, `/home`, `/devices`, `/network`, `/settings`, policies, `/storage`, `GET /api/jobs`; `GET /api/messages` written but unmounted |
| Preflight, install, components, doctor | 22 | `GET /api/components` (old shape) | `install` | everything else |
| Engines, consensus | 7 | all 7 (5 of them 500 today) | | |
| Targets | 15 | 14 (+`/boxes` which the contract does not list) | | `POST .../reference`, `GET .../pockets`, pockets save/delete |
| Molecule sets | 16 | 6 (old shapes) | | funnel, problems, mapping, files, depictions, subset, selection, ligand patch, filters preview, flex-sample |
| Drafts and plans | 25 | 0 | `plan` | all (package exists) |
| Runs | 22 | 17 | | `PATCH .../decisions`, `/record`, `/record/verify`, `/receipts`, `/results/{ligand}/flex`, `GET /api/compare`, exports (3), `/report` |
| Poses | 5 | 0 | `poses` | all (library exists) |
| Samples | 2 | 0 | `samples` | all |

---

## 12. Experiments log and what was not verified

### 12.1 The test suite [ran]

`cd /home/aleff/vs/Ligandry && .venv/bin/python -m pytest -q` → 200 passed, 34 failed, 20 errors (55 s). Failure families:
10 × `POST /api/runs` TypeError (gate); 3 × missing `ligandry/messages/install.json` (`test_autodock`, `test_e2e_real`,
`test_engines_api`, `test_runtime::test_api_engine_health`); 6 × `test_components` (manifest drift: `asset_glob`,
dependency order, `caveats` vs `ok`); 6 × `test_receptors` (one is the catalogue, the rest assertion drift listed in 10.1);
2 × `test_system` (`_detect_gpus` renamed); 1 × `test_session` (wording); 3 × `test_web_hosting` (401 vs 404 on
`/api/nope`; two launcher tests: the helper's `headers['Set-Cookie']` lookup raised `KeyError` after `POST /api/session` against
the detached server; whether the cookie was missing or the header name was lower-cased by Python 3.14's `urllib` was not
investigated); 1 × `test_packaging` (bootstrap wording); 1 × `test_runtime`
doctor wording (`cuda-runtime` vs `cuda-core, cuda-dnn`); 20 errors = 6 × the `test_client` name collision + 13 ×
`FileExistsError` in the packaging fixture + 1 × `test_e2e_real` setup. The e2e real-engine campaign therefore did **not**
run in this session; the "campaign in ~45 s" claim in the task brief was not re-verified here.

### 12.2 The probe [ran, patched]

Script: `/tmp/claude-1000/-home-aleff-vs/c2d1587f-a3e1-4196-be25-81935aedc67c/scratchpad/probe_api5.py`, output
`probe5_out.txt` (2,988 lines) in the same folder. Scratch prefix `/tmp/ligandry-probe-*/home` with symlinks to
`~/.ligandry/{components,envs,bin,state.json}`, scratch data `/tmp/ligandry-probe-*/data`. In-process patches, none of which
touched the repo: (1) `ligandry.messages._DIR` → `apps/web/messages`; (2) a lenient catalogue reader that skips malformed
ids and echoes a missing id as `<id>`; (3) `messages.notice()` wrapped to add `id = code` in every module that imported it;
(4) `ligandry.api.runs._plan_gate` → `None`, which routes `POST /api/runs` through the built-in `legacy_gate`. A fake
engine (`probefake`, a Python one-liner printing a score) stood in for a real docking so the run, event, results, ledger,
log, ranking, CSV, duplicate and follow-up shapes could be captured; AutoDock-GPU and GNINA were exercised only through
`detect`, `health` (real binaries, real CUDA probe), `schema` and `describe`.

### 12.3 Not verified

- Any real docking through the HTTP API in this session (blocked by 1.1); the shapes of AutoDock-GPU and GNINA result
  rows, batch progress events, `stopped_batch`, pause/resume timing and the `ADG-REFUSED` path are from the code and the
  tests, not from a run.
- Self-test, probe-limits, the `?wait=false` preparation job, PDB fetch (network), mmCIF conversion, the launcher on this
  host (its tests fail, see 12.1), and the web build (`apps/web` was not built or started; the event-schema comparison in
  5.4 is a reading of `events.ts`).
- Vina-GPU, Boltz-2 and DynamicBind: not installed; everything about them is [code].
