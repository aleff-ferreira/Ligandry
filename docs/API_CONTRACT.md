# Ligandry API contract (v1)

Status: binding contract for every endpoint and event the interface specified in `docs/UX_SPEC.md` needs and the
current API does not provide or provides differently. Written 2026-10-14 against the uncommitted working tree of
`/home/aleff/vs/Ligandry` (version 0.1.0). Owner review pending. The application (version 0.3.8) serves every operation
below; the operations, status codes and response fields were reconciled with its OpenAPI document on 2026-12-05 and again
after the fixes of that day's third and fourth waves, CellGemma and the browser pass (section 0.1).

The product is called **Ligandry**. No earlier working name is used anywhere in the contract, in field names or in copy.

## 0. Status, scope and how to read this document

### 0.1 What was verified and what was not (honesty statement)

- **Nothing was executed to produce the first version of this contract** (2026-10-14) except directory listings, line
  counts and `git status`. No server was started, no engine was run, no endpoint was called.
- Every statement about **today's** API, data model and preparation layer comes from reading the working tree
  (`ligandry/api/*.py`, `ligandry/prep/*.py`, `ligandry/engines/*.py`, `runner.py`, `runstore.py`, `system.py`,
  `components.py`, `installer.py`, `runtime.py`, `dlg.py`, `library.py`, `peptides.py`, `consensus.py`, `export.py`,
  `cli.py`, the manifests and the tests). These are tagged **[code]**.
- Every measured number (torsion limits 57 and 256, the 0.2983 kcal/mol per torsion, box costs, install sizes, download
  speeds, preparation times) comes from the research notes in `docs/design/notes/`, which ran those probes on this host.
  These are tagged **[N]**. This contract never prints such a number as a constant the interface may rely on; it
  defines the field the number travels in.
- Shapes marked **[D]** are decisions of this contract where the specification left a detail open. Shapes marked **[I]**
  rest on an inference that must be checked during implementation.
- On 2026-10-14 the five routers `install`, `plan`, `poses`, `receptors`, `samples` were 190 to 205-byte stubs and `runs.py`,
  `libraries.py`, `exports.py`, `events.py` and `app.py` held the 23 operations the notes describe **[code, 2026-10-14]**.
  Every router is implemented now; Appendix A names the module that serves each operation.
- **Reconciliation, 2026-12-05.** The application's own OpenAPI document (`app.openapi()`; no server was started and no
  engine was run) and the route code were compared with this text: every operation of Appendix A is served, every served
  operation (172) is listed there, and status codes, error codes and the response fields the
  response models declare were brought in line **[code]**. Fields that a model does not declare (the audit, the record and
  the engine document carry more than their models list) were not compared with live payloads.
- **Second reconciliation, 2026-12-05 (late).** The fixes merged since (per-band engine values, the `salts` Decision, the
  upload guard, redacted Records, the installer's network settings, `GET /api/home/attention` and its reset, `not_applied` in the
  settings, CellGemma) were read in the code and written into the sections they belong to; the operations now number **174**
  (two were added, none removed). `packages/api-client/openapi.json` is kept equal to the served operations by
  `tests/test_contract_parity.py`; this text is for people and is not compared by a test **[code]**.

### 0.2 Scope

In scope: the contract (method, path, request, response, errors, owner module, files used) for

1. receptor (target) upload, analysis, preparation choices, structure serving, box suggestion and checking, pocket scan,
   re-docking trust check;
2. drafts, the run Plan (preview), the per-molecule preparation report with the flexibility audit, rule previews and
   what-if calculations, Decisions and Policies;
3. flexibility settings on runs (through the Plan and, for the legacy body, as an additive field), the audit gate;
4. runs: start by `plan_id`, honest run document, ledger, log, control semantics, events v2, paged results, per-molecule
   detail, ranking, compare, exports, report, record and receipts;
5. pose and receptor file serving for the 3D viewer, energy breakdown, contacts;
6. the installer: session model, system detection additions, preflight, profiles, components, install plan, install
   jobs with the structured event stream, pause/cancel/retry, repair, uninstall, lock, bundle, doctor, storage, network;
7. engine metadata with presets, units, groups and probed limits; self-tests; device listing with index bases;
8. samples (the Example and the rehearsal set);
9. the generic job model and the message catalogue.

Out of scope: remote backends and a scheduler (no endpoint exists and none is drawn in the interface, UX_SPEC 1.5), the
offline bundle's archive format (only its endpoint is reserved), and the SPA hosting rules of `app.py` (unchanged).

### 0.3 How to read a type

Types are written in a TypeScript-like notation because the specification already uses it (UX_SPEC 11.4) and because
the interface generates its client from the OpenAPI document. Rules:

- Every type here is implemented as a Pydantic **response model** (or request model) with **exactly** these field names;
  a field that is listed is always present in the JSON (with `null` when it has no value) unless marked `?` (then it may
  be absent). Additional undocumented fields are not sent.
- `number` is a JSON number that is finite. Non-finite values travel as `{"nonfinite": "nan" | "inf" | "-inf"}` in new
  fields; legacy fields keep today's behaviour (`null`, section 12).
- `Id` is 12 lowercase hex characters, `[0-9a-f]{12}` (the existing run and library ids **[code]**). Every new resource
  uses the same format: receptors, drafts, plans, installs, jobs, exports, policies.
- `Timestamp` is ISO-8601 UTC with millisecond precision and a `Z` suffix. Existing epoch-float fields (`created`,
  `finished`, `updated`) stay and get an `_at` sibling (section 1.3).
- Paths in the contract are complete (`/api/...`). Query parameters are listed under **Query**.

### 0.4 Owner modules

The task fixes six owner modules: `ligandry/api/{install,receptors,plan,poses,samples,runs}.py`. Every endpoint below
names one of them. Two facts of the working tree force explicit notes:

- `GET /api/system`, `GET /api/components`, `GET /api/engines`, `GET /api/engines/{id}/schema` and
  `GET /api/engines/{id}/health` are defined in `app.py` today **[code]**. Their changed versions are owned by
  **`install.py`** (same paths, additive fields); `app.py` keeps `GET /api/health` and the SPA mount and includes the
  routers. Moving a handler between files does not change the contract.
- The molecule-set endpoints exist in **`ligandry/api/libraries.py`** **[code]** and are changed, not created. Their
  owner stays `libraries.py` (section 6): moving them would break `tests/test_api_libraries.py` and
  `tests/test_api_runs.py` for no gain. This is the single documented exception to the six-module rule.

A module may export more than one `APIRouter` (for example `install.py` exports `/api/install` and the machine routes);
`app.py` includes every router a module exports. How many `APIRouter` objects a module uses is not part of the contract.

The application has since spread the handlers over more modules than the six: `session`, `machine`, `preflight`,
`engines`, `jobs`, `messages` and `settings` beside `install`; `drafts` beside `plan`; `results` and `rescore` beside
`runs`; and `campaigns`, `protonation`, `defaults`, `validity` and `cabs`, which have a section of their own below (`cabs`: 10A). The section
headings keep the specification's grouping; the "Owner module" column of Appendix A names the module that serves each
operation **[code]**.

---

## 1. Conventions binding on every endpoint

### 1.1 Security model (SEC-1 to SEC-10 of UX_SPEC 3.5)

| Rule | Contract |
|---|---|
| Bind | The server binds `127.0.0.1` and `::1` only unless Settings, Advanced enables LAN access. |
| Session | Every `/api/*` route except `GET /api/health`, `/api/session` (`GET`, `POST` and `DELETE`; a `DELETE` without a session is answered 401 by the route itself), `POST /api/session/links` (it needs the launcher's control key instead) and `GET /api/messages` requires the cookie `ligandry_sid` (HttpOnly, SameSite=Strict, Path=/, Max-Age 2592000 sliding). Missing or unknown cookie: **401** with error code `E_NOT_SIGNED_IN`. |
| Host and Origin | Every `/api/*` request except `GET /api/health`, and `GET /openapi.json`, requires `Host` in the allow-list (`127.0.0.1:{port}`, `localhost:{port}`, `[::1]:{port}`, plus this computer's own names when LAN access is enabled); a mutating route (POST, PUT, PATCH, DELETE) also requires, when an `Origin` header is present, `Origin` equal to the server's own origin. Otherwise **403** `E_ORIGIN`. The answer to a wrong `Host` quotes only that request's `Host` (cut at 80 characters), never the names the server answers to. |
| Content types | JSON routes require `Content-Type: application/json` (**415** `E_CONTENT_TYPE` otherwise). Multipart upload routes require the header `X-Ligandry-Upload: 1` (**403** `E_UPLOAD_HEADER` otherwise). |
| Body size | A request body that is not a multipart upload is limited to 32 MiB (the largest legitimate field is a proteome FASTA of about 13 MB): **413** `E_TOO_LARGE`, answered before the route reads it (a body without a length is counted as it arrives). A multipart upload keeps the limit of the route that takes it (64 MB for a target, 16 MB for a reference molecule, 2 GB for a molecule set), and the four routes that take one (`POST /api/libraries`, `POST /api/libraries/{id}/files`, `POST /api/receptors`, `POST /api/receptors/{id}/reference`) are guarded before the form is parsed (`ligandry/api/uploadlimit.py`, inside the session check): a declared length above the limit plus 1 MiB for the form's own lines is refused with the route's own 413 code (`E_UPLOAD_TOO_LARGE`, `T-TOO-BIG`, `E_TOO_LARGE`) before a byte is read, and a body that declares no length, or too small a one, is counted as it arrives and stopped past the limit, so nothing is written to disk. The routes keep their own checks for a file just over the limit inside that allowance. |
| Documentation pages | `/docs` and `/redoc` are not served (they load third-party scripts inside the origin whose cookie authorises the whole API). The schema is `GET /openapi.json`; it answers to the `Host` check and needs no cookie, for the tooling that diffs it. |
| CORS | No `Access-Control-Allow-*` header is ever sent. |
| Paths | No endpoint in this contract accepts a server file path from the client. Files are uploaded, or chosen through the sandboxed chooser rooted in folders listed in Settings, Storage (`GET /api/storage/browse`, section 4.13). `POST /api/libraries/paths` and the path fields of the legacy `POST /api/runs` body are deprecated (section 12) and refused when `settings.advanced.allow_server_paths` is false (default false once the session model ships; true until then so the existing tests pass). |
| Dev | `LIGANDRY_DEV=1` makes the server accept a fixed dev token on loopback (`POST /api/session` with `{token: "dev"}`). |

### 1.2 The error object

Every non-2xx response has this body. The legacy `detail` field is kept **unchanged** so existing clients and tests
keep working; the structured `error` object is added beside it, and until every client reads `error` the same fields
are also sent flattened at the top level (removed after M3). Every error response carries the header `X-Ligandry-Request-Id`.

```ts
interface ErrorBody extends LigandryError {        // the object's own fields, flattened at the top level
  detail: string | ValidationItem[]   // exactly what the API returns today: a string, or FastAPI's validation array
  error: LigandryError                // the structured object (without `detail`)
  current?: unknown                   // 409 and 412: the document as it is now
}
interface ValidationItem { type: string; loc: (string | number)[]; msg: string; input?: unknown }
interface LigandryError {
  code: string                          // stable id from the catalogue (E_*, ADG-*, GN-*, VG-*, B2-*, DB-*, X-*, T-*, BOX-*, PLAN_*, flexibility flags)
  severity: 'failure' | 'blocker' | 'invalid'
  title: string                         // one sentence, what happened
  cause: string | null                  // why (with the evidence)
  effect: string | null                 // what it affects
  fixes: Fix[]                          // may be empty only for E_INTERNAL
  raw: string | null                    // the engine's or tool's own words, verbatim, never rewritten
  subject: Subject | null
  request_id: string                    // 8 hex; also in the response header X-Ligandry-Request-Id and the server log
  fields?: ValidationItem[]             // present when code is E_VALIDATION: at most 50 items (below)
}
interface Subject { kind: 'engine' | 'ligand' | 'target' | 'box' | 'plan' | 'component' | 'run' | 'library' | 'draft' | 'install' | 'job'; id: string }
                                        // an error object's `kind` may also be 'session', 'request' or 'notice' (BLOCKING); a Notice's never is
interface Fix {
  id: string; label: string
  kind: 'apply' | 'navigate' | 'command' | 'link' | 'recheck' | 'install' | 'retry'
  patch?: JsonPatch[]                   // apply: RFC 6902 patch against the draft or the settings document
  to?: string                           // navigate, link: an interface route (below)
  command?: { text: string; needs_root: boolean }
  check_ids?: string[]                  // recheck: preflight ids to re-run
  component?: string                    // install: component id
}
```

The web client applies the `patch` of an `apply` fix to the draft and sends what changed as a merge patch (7.1), which deletes by `null` or by an empty
answer and never by absence: inside an object a key that an operation removed is sent as `null` (`remove /target/hetero/ZN` deletes that key and no other), a changed key as its new value, and its
siblings are not mentioned, so another tab's edit of a sibling is not written over; an array is sent whole, because a merge patch cannot address one element; a fix that changes nothing sends no request.
So a fix that clears an answer `replace`s it with `[]` or `null` (`retype_clear`, 5.9a), and a fix that adds names to a list appends them one `add` at a time
(`/molecules/exclude/-`, the `leave_out` fix of a `PREP_FAILED` group), which keeps what the list already holds **[code]**.

`to` of a `navigate` fix is an absolute interface route (`/screens/new`, `/settings/network`) or a bare name the interface
resolves: a wizard step (`overview`, `target`, `pocket`, `molecules`, `engines`, `flexibility`, `review`) or a section (`doctor`,
`setup`, `targets`). The bare name `engines` is the wizard's Engines step; the engines manager is the route `/engines`. The
interface follows nothing else for a `navigate` fix, so a file to download or an external address is not a route. A `link` fix may
also carry an absolute `http` or `https` address, which opens in a new tab (the `own_address` link of `E_ORIGIN`:
`http://127.0.0.1:{port}/`, sent to a page that reached the server under a wrong name), or a path under `/api/`, which the
browser downloads (the `download_problems` link of a set's problem list: `/api/libraries/{id}/problems?format=csv`); any other
scheme, a protocol-relative address and a name nobody knows are not followed. `tests/test_fx_f7_fix_routes.py` reads every fix the
message catalogue and the Python package can send and checks that its target is one the interface follows **[code]**.

`fields` lists at most 50 invalid fields (`cause` says "and N more"). The `input` of an item is the rejected value only when
it is short: a text is cut at 200 characters, a longer list or object is replaced by its size (`"[40 items]"`,
`"{3 fields}"`), and nothing is quoted (`null`) for a field whose path names a token, secret, password, credential,
authorisation, proxy address or API key. A `msg` is cut at 300 characters.

Status codes used: **400** unreadable input (unsafe archive, unreadable file), **401** no session, **403** origin, host or
upload-header failure, **404** unknown id (also for a malformed id: ids are never echoed back as "malformed"), **409**
state conflict (`RUN_ACTIVE`, `RUN_NOT_ACTIVE`, `E_LOCKED`, `E_RUN_ACTIVE`, `PLAN_STALE`, `PLAN_STARTED`, `DECISIONS_OPEN`,
`REFERENCED`, `NOT_INSTALLED`, `NOT_READY`, `BLOCKING`, `E_OFFLINE`), **412** `If-Match` mismatch (the response body carries
the current document under `current`), **413** upload or body above the limit (`T-TOO-BIG`, `E_UPLOAD_TOO_LARGE`, `E_TOO_LARGE`),
**415** unsupported media type or file format, **422** validation (`E_VALIDATION`, with `fields`; `E_CURSOR` for a cursor of
another view; `E_RUN_CONFIG_INVALID` for a stored screen whose settings cannot be read), **500** `E_INTERNAL`, **503**
`E_WORKER_UNAVAILABLE` (the RDKit worker or a tool environment is missing; `fixes` names the component to install),
`E_SHUTTING_DOWN` (the server was asked to stop: nothing new starts) and `E_DB_UNREADABLE` (the database of screens cannot
be read: any route that opens it answers this, naming the file and with a `retry` fix; the file is never moved or repaired).

Exception names (`ValueError: ...`) never appear in `title`, `cause` or `effect`; they may appear in `raw`.

### 1.3 Ids, time, units, values

- Ids: `Id` (section 0.3); `plan_hash`, `record_hash`, `draft_hash`, `sha256` fields are 64 lowercase hex (SHA-256 of
  canonical JSON: UTF-8, sorted keys, no whitespace, floats as shortest repr).
- Time: new fields are ISO-8601 (`created_at`, `started_at`, `finished_at`, `updated_at`, `checked_at`). Existing
  epoch floats (`created`, `finished`, `updated` on runs and results; `created` on libraries) are **kept** and the `_at`
  twin is added. Durations are seconds (`seconds`, `eta_s`, `duration_s`). Sizes are bytes in new fields (`*_bytes`);
  the existing `size_mb` stays as a static fallback and `download_bytes` / `disk_bytes` are added.
- Units are in field names (`_kcal_mol`, `_A` for angstrom, `_pct`, `_bytes`, `_s`) or in a `unit` field.
- Every score, estimate and derived number the interface renders is a `Figure` (section 2.2) with `basis`; every estimate
  carries `evidence`.
- `null` means missing. `0` is a value. Non-finite is `{"nonfinite": ...}` (new fields only).

### 1.4 Pagination

Any collection that can exceed 1,000 rows (results, ledgers, library ligands, receipts, logs, runs) uses cursor paging:

Query: `cursor` (opaque string from a previous page), `limit` (1..1000, default 200), `sort` (comma-separated
`field` or `-field`; sorting on a score field respects the field's `direction`, so `sort=score` means best first),
`filter` (the DSL of UX_SPEC 2.4: `v=1;` prefix optional; clauses `field op value` joined by `;`; ops `=`, `!=`, `<`,
`<=`, `>`, `>=`, `in`, `has`, `..` for ranges), `q` (free text), `fields` (comma-separated projection).

```ts
interface Page<T> { rows: T[]; next_cursor: string | null; total: number; total_is_estimate: boolean; applied: { sort: string; filter: string; q: string } }
```

A cursor is opaque and valid only for the view it was made for (the same `sort`, `filter`, search and, for results, the same
ranking); a cursor from another view returns **422** `E_CURSOR`, and so does a cursor whose molecule is no longer in the
view. A filter the server cannot read is **422** `E_VALIDATION` (`E_FILTER` for results).

### 1.5 Jobs

Any operation that may exceed 300 ms returns **202** with a `JobRef` and streams progress on its own event scope
(section 11). Long operations in this contract: library ingest and validation, plan audit, receptor preparation, pocket
scan, redock, self-tests and limit probes, doctor, exports, bundle, repair, uninstall, network tests.

```ts
interface JobRef { job_id: Id; kind: JobKind; status: JobStatus; events_url: string; result_url: string | null }
type JobKind = 'library.ingest' | 'library.validate' | 'plan.audit' | 'receptor.prepare' | 'receptor.pockets' | 'receptor.redock'
             | 'engine.selftest' | 'engine.probe_limits' | 'doctor' | 'export' | 'bundle' | 'component.repair' | 'component.remove' | 'network.test' | 'storage.clean'
type JobStatus = 'queued' | 'running' | 'finished' | 'failed' | 'cancelled'
interface Job extends JobRef {
  id: Id                                // legacy alias of job_id; removed after M3
  title: string
  created_at: Timestamp; started_at: Timestamp | null; finished_at: Timestamp | null
  progress: { phase: string | null; done: number | null; total: number | null; indeterminate: boolean; elapsed_s: number }
  result_ref: Subject | null            // what the job produced (a receptor, an export, a report)
  error: LigandryError | null
  last_event_seq: number; epoch: number // last_event_seq is -1 when the job has sent no event
  cancellable: boolean; cancel_requested: boolean
}
```

`kind` travels as a plain string. `library.ingest` and `bundle` are reserved: no operation starts a job of those kinds today
(a molecule set's check is `library.validate`, and the bundle endpoint answers 501, section 4.13) **[code]**.

`GET /api/jobs/{id}`, `GET /api/jobs/{id}/events`, `POST /api/jobs/{id}/cancel` are in section 4.15. A job's result is
also readable through the resource it produced (`result_ref`).

### 1.6 Server-sent event streams

One stream per page scope (install, run, job, plan audit). Framing, binding for v2 streams:

```
id: <epoch>.<seq>
event: <type>
data: {"seq": 41, "epoch": 3, "ts": "2026-10-14T12:31:07.412Z", "scope": "install", "v": 2, "type": "step.progress", ...}

: keepalive            (a comment line every 15 s while nothing else is sent)
```

- `seq` increases by one per event within a stream; `epoch` increases whenever numbering restarts (a server restart, a
  run restart). The `id:` field carries both so `Last-Event-ID` round-trips through `EventSource`.
- Resume: `Last-Event-ID: <epoch>.<seq>` or query `?after=<seq>&epoch=<epoch>`. When the epoch differs or the position
  was evicted from the buffer, the server sends `reset {as_of: <seq>}` first (the client refetches its snapshot and
  continues). When the position is at or past the last event of a finished stream, the server sends `end {}` and closes
  (this fixes the hang on `Last-Event-ID` equal to the last id **[N]**).
- Terminal events (`run.finished`, `install.finished`, `job.finished`, `plan.audit.finished`) are followed by the server
  closing the response. The client MUST NOT reconnect after a terminal event.
- `event:` names the type for every event so `addEventListener(type, ...)` works; `type` is repeated inside `data`.
- The run stream keeps a **v1** mode (today's framing: default `message` events, integer `id:`, legacy type names) and
  adds **v2** behind `?v=2` (section 8.9); every other stream is v2 only.

### 1.7 Capability flags

`GET /api/system` returns `features: Record<string, boolean>` (section 4.3). The specification calls this object
`capabilities` (UX_SPEC 11.5); this contract names it **`features`** because `capabilities` is already the host
capability-token list that manifests, the CLI and the resolver consume (`os:linux`, `gpu:blackwell`, ...) **[code]**
and renaming it would break them. The flag names are the specification's, unchanged. Section 13 maps every flag to the
endpoints it gates. A flag is `true` only when its endpoints are implemented **and** their prerequisites are installed.

### 1.8 Backward compatibility policy

- Existing paths, methods, status codes, response fields and query parameters keep their meaning. Changes are additive
  (new fields, new optional query parameters, new optional body fields) except where section 12 lists a deliberate
  break with the specification's clause that requires it.
- The run event stream keeps v1 as the default until milestone M3 ends; the interface uses v2 from the start.
- `POST /api/runs` accepts the legacy body and the new `{plan_id}` body; both pass the same audit gate (FX-7). The gate
  is a no-op when no selected engine reads a prepared ligand file, which keeps `tests/test_api_runs.py` passing.

### 1.9 Data directory [D]

New stores (targets, drafts, plans, records, journals, exports, logs, settings) live under `get_data_dir()`:
`$LIGANDRY_DATA` when set; otherwise the install prefix when it already holds `ligandry.db`, `libraries/` or `runs/`
(existing installs; state S39); otherwise `~/.local/share/ligandry` (UX_SPEC 3.14, OD6). Tests that set
`LIGANDRY_HOME` to a temporary directory therefore keep everything in one place. `GET /api/system` reports both paths.

What lives there, by the section that describes it: `ligandry.db` (the screens, 8), `runs/<id>/` (a screen's folder: record,
log, journal, prepared files, 7.11, 8.8, 8.9), `libraries/` (molecule sets, 6), `protonation/<key>/` (6.4), `targets/<id>/` (5), `drafts/<id>.json` and
`plans/<id>.json` (7.1, 7.3), `policies.json` (7.9), `notices.json` (the Home notices the person snoozed, 7.10),
`settings.json` (4.23), `sessions.json` (signed-in browsers, mode 0600, 4.1) and `engine-processes/` (a record of the
engine processes a screen started, so that a server that was killed can end the engines it left behind at its next
start). Jobs (4.15) are kept in memory only. A server that is asked to stop ends its screens' engines first.

---

## 2. Shared types

### 2.1 Enumerations

```ts
type Evidence  = 'measured_here' | 'your_history' | 'engine_docs' | 'estimate' | 'unverified'
type Severity  = 'info' | 'heads_up' | 'decision' | 'blocker' | 'failure' | 'invalid'
type Direction = 'lower_better' | 'higher_better'
type EngineId  = 'autodock-gpu' | 'gnina' | 'vina-gpu' | 'boltz2' | 'dynamicbind' | 'cellgemma' | string   // string: engines registered by tests
type ReadsFile = 'pdbqt' | 'sdf' | 'smiles' | 'pdb'
type Honour    = 'honoured' | 'changed' | 'n/a'
type Vec3      = [number, number, number]
interface Range { low: number; high: number }             // same unit as the field; low <= high
type Nonfinite = { nonfinite: 'nan' | 'inf' | '-inf' }
```

### 2.2 Figure (every rendered number)

```ts
interface Figure {
  state: 'value' | 'zero' | 'estimated' | 'missing' | 'not_applicable' | 'nonfinite' | 'pending' | 'failed'
  value: number | null          // set for value, zero, estimated; null otherwise
  unit: string | null           // 'kcal/mol', 'Å', 's', 'µM', '' (dimensionless), null when meaningless
  direction: Direction | null
  reason: string | null         // missing, not_applicable, pending, failed: catalogue id or the engine's text
  raw: string | null            // nonfinite: what the engine wrote; failed: the engine's own line
  code: string | null           // failed: the notice or flag id
  uncertainty: (Range & { kind?: string }) | null   // a score: the spread of the run energies of one docking, kind 'run energies (same seed)'
  evidence: Evidence | null     // estimated figures
  basis: string                 // provenance, never empty: 'dlg:<file>#<line>', 'engine:gnina:tag=CNNscore', 'derived:ki', 'plan:estimate', 'probe:2026-10-13'
  invalid?: true                // only on a score whose engine used another number of free bonds than Ligandry wrote: `reason` starts 'ENGINE_DISAGREES' (8.10)
}
```

### 2.3 Notices, fixes, decisions, acknowledgements

```ts
interface Notice {
  id: string                    // instance id, unique in its document
  code: string                  // stable id (ADG-BOX-BIG, X-REC-RIGID, OVER_LIMIT, T-NOT-PROTEIN, ...)
  severity: Severity
  title: string; cause: string | null; effect: string | null
  raw: string | null            // the engine's own words when the notice quotes one
  subject: Subject | null
  fixes: Fix[]
  evidence: Evidence | null
  persistent: boolean           // true for flags attached to a molecule: never dismissed for good (I13)
  group: string | null          // heads-ups are grouped by this key in Review (UX_SPEC 4.6)
  count?: number                // how many molecules (or items) this notice groups; default 1
  ligands?: string[]            // the first few of their names, so the page can open them; default []
}
type DecisionKind = 'over_limit' | 'rigid_ack' | 'rigid_body_found' | 'supplied_pdbqt' | 'engine_cannot_honour'
                  | 'hetero_group' | 'nonstandard_residue' | 'msa_server' | 'box_conflict' | 'over_limit_remainder'
                  | 'prep_failed' | 'metal_model' | 'salts'
interface DecisionOption { id: string; label: string; consequence: string; recommended: boolean; patch: JsonPatch[]; needs_ack: boolean; policy_answerable: boolean
                           available?: boolean; why_not?: string | null }   // an option that cannot be chosen says why ('needs a structure or SMILES'); default true, null
interface Decision {
  id: string; kind: DecisionKind; question: string; required: boolean
  options: DecisionOption[]     // 2 to 4; never a preselected risky option: the client renders no default
  affects: { ligands: number; engines: EngineId[]; ligand_names: string[] | null }   // names when 20 or fewer; ligands 0: the Decision is about the protein, an engine or the screen as a whole, not about molecules
  step: 'target' | 'pocket' | 'molecules' | 'engines' | 'flexibility' | 'review'
  answered_by: { option: string; at: Timestamp; policy: Id | null; reason: string | null } | null
  ligands?: string[]            // names of the molecules the question is about, when the page should list them; default []
  link?: Fix | null             // where to go instead of answering ('Change engines')
}
interface Ack { ack: 'user'; at: Timestamp; molecules: number; text_version: string; reason: string | null }
interface SentenceToken { text: string; status: 'default' | 'chosen' | 'decision' | null; ref: { step: 'target' | 'pocket' | 'molecules' | 'engines' | 'flexibility'; field: string } | null }
type JsonPatch = { op: 'add' | 'remove' | 'replace'; path: string; value?: unknown }
```

The `patch` of an option is rooted where the answer is stored. A Decision of the **plan** (`over_limit`, `engine_cannot_honour`,
`supplied_pdbqt`, ...) is answered on the draft: its patch adds `/decisions/<id>` (`{ option }`) to the draft (the id of a
molecule's Decision holds the name, escaped as one path segment). A **receptor** Decision (`hetero_group`,
`nonstandard_residue`: 5.2) carries paths rooted at the receptor's choices (`/hetero/ZN`, `/nonstandard/MSE`) and is answered
through `PATCH /api/receptors/{id}` (5.3); the plan's own fallback Decisions for the same questions are rooted at the draft
(`/target/hetero/ZN`). The receptor document's own Decisions are sent through the narrower response model of `ligandry/api/problem.py`, which
has no `available`, `why_not`, `ligands`, `link`, `step` or `affects.ligand_names` (nor `policy_answerable`) and so does not send them; the Plan's Decisions carry all of them **[code]**.

`affects.ligands` counts the molecules a Decision is about. **0 means it is about the protein, an engine or the screen as a whole** (`hetero_group`,
`nonstandard_residue`, `msa_server`, `box_conflict`, `metal_model`, `over_limit_remainder`), and a page says so ('Affects the whole screen') instead
of 'Affects 0 molecules'. `ligands` names the first 50 of the molecules for display; the answer is applied to every molecule the Decision is about
(the server keeps the complete list, which is neither published nor stored with the Plan), so an `over_limit` answer for 60 molecules reaches all 60.
`link` is where to go instead of answering (`over_limit`: 'Change engines', to `engines`; `salts`: 'Choose on the Molecules step', to `molecules`).

An answer under `decisions` is recorded only for an option that has an effect of its own. An option whose whole effect is the change its `patch` makes in the draft
(`metal_model` `leave_engine_out`, `rigid_ack` `keep_free`, `hetero_group` `keep` and `remove`) is not recorded as an answer: the Decision stays open and `E_DECISION_ANSWER`
says that it takes effect when the draft says so. The Decisions of a target that has its own (5.2) are receptor-owned: the target keeps their answers with its choices, so the
stored choice wins over an answer left in the draft, and an answer that differs from it, or answers a Decision the target has not answered, is named in the heads-up
`E_DECISION_ANSWER_IGNORED:<decision id>` (fix: the Target step), never as a second blocker beside the open Decision **[code: `plan/decisions.py`, `plan/plan.py`]**.

An option with `available: false` is listed with its reason in `why_not` and cannot be chosen now: an answer that names it is not recorded, the
Decision stays open and the blocker `E_DECISION_ANSWER` says why. Today these are `re_prepare` of `rigid_body_found` ('needs a structure or SMILES') and of
`supplied_pdbqt` ('N of these files carry no structure or SMILES') when the file holds none; and, for `msa_server` (Boltz-2's alignment), `colabfold` while
Work offline is on (the reason is the Network setting's) and `own_file` always, because an answer has no room for a file (its reason names the engine's `msa` setting, a path:
with that set, the question is not asked) **[code: `plan/decisions.py`]**. A page renders such an option as a disabled choice with the reason beside it and never preselects it.

Two Decisions are about molecules and are not answered through the draft. **`salts`** (step `molecules`) is open while a selected entry of several pieces has no
`salt_choice`; its options `keep_largest` and `reject` carry no `patch`, because the answer is the entry's own: `PATCH /api/libraries/{id}/ligands/{name}` with
`salt_choice: 'largest' | 'reject'` (6.3). An answer written under `decisions.salts` is refused like any answer the draft can only carry out
(`E_DECISION_ANSWER`, the Decision stays open), no Policy answers it (7.9), and it is open, so it blocks Start (`DECISIONS_OPEN`), until every selected entry has a choice.
**`over_limit_remainder`** (step `review`, `affects.ligands` 0) has the two answers `skip_and_list` and `fail_visibly` (7.1). **`prep_failed`** is one per molecule
(`prep_failed:<name>`, step `molecules`): `re_prepare` runs the worker again, `leave_out` takes the molecule out of every engine; there is no rigid fallback.

### 2.4 Box and grid

```ts
interface BoxIn  { center: Vec3; size: Vec3 }                              // angstrom; the existing BoxIn [code]
interface BoxDoc {
  center: Vec3; size: Vec3                     // as requested
  size_snapped: Vec3                           // even multiples of 2 x spacing (GridSpec.from_box [code])
  spacing: number                              // angstrom
  intervals: [number, number, number]          // AutoGrid npts
  points: [number, number, number]             // npts + 1 per axis
  volume_A3: number
  padding: number | null                       // when derived from a molecule or residues
  source: { way: 'ligand' | 'residues' | 'pocket' | 'reference_file' | 'coordinates' | 'blind' | 'sample' | 'edited'; detail: string | null }
  snapped_notes?: string[]                     // one sentence per edge that was snapped; default []
}
```

### 2.5 Limits and quality bands (read from the installed engine, never typed into the interface)

```ts
interface Limits {
  max_torsions: number | null; max_atoms: number | null; max_atom_types: number | null
  max_grid_points: number | null               // per axis (AutoDock-GPU: 255 [N]); null when not applicable
  max_edge_A: Record<string, number> | null    // per variant (Vina-GPU: 100 / 70 [N: upstream]); null otherwise
  source: 'probe' | 'headers' | 'table' | 'engine_docs' | 'unknown'
  engine_version: string | null
  checked_at: Timestamp | null
  evidence: Evidence
  verified?: boolean                           // true for numbers an installed binary gave (a probe or its headers); default false
  atom_types_source?: string | null            // the probe does not test atom types: where that number came from ('headers', 'table')
  notes?: string[]                             // default []
}
interface QualityBands { caution_torsions: number; unreliable_torsions: number; source: string; evidence: Evidence }   // 15 and 25 today [N]
```

### 2.6 Flexibility options (the run-level object; defaults are Meeko 0.8.0's, made visible)

```ts
interface FlexibilityOptions {
  mode: 'flexible' | 'custom' | 'rigid'                 // default 'flexible'; 'rigid' requires `ack`
  amides: 'frozen' | 'flexible'                         // default 'frozen'  (Meeko flexible_amides)
  macrocycles: 'open' | 'rigid'                         // default 'open'    (Meeko rigid_macrocycles)
  macrocycle_allow_aromatic_cut: boolean                // default false     (Meeko macrocycle_allow_A)
  polar_h_rotors: 'flexible' | 'frozen'                 // default 'flexible' (rule [!#1]-!@[#7,#8,#16;!H0;!$(*(-[!#1])~[!#1])])
  symmetric_tops: 'flexible' | 'frozen'                 // default 'flexible'
  esters: 'flexible' | 'frozen'                         // default 'flexible' (rule [OX2]-[CX3]=O)
  freeze: FreezeRule[]                                  // default []
  ring_opening: { min_ring_size: 5 | 6 } | null         // default null (expert; AutoDock-GPU only)
  gnina_input: 'auto' | 'pdbqt' | 'sdf'                 // default 'auto': PDBQT whenever settings differ from defaults (FX-16)
  ack: Ack | null                                       // required when mode is 'rigid' or any ligand override is 'rigid'
  ligands: Record<string, LigandFlexOverride>           // per-molecule overrides, keyed by ligand name; default {}
}
type FreezeRule =
  | { kind: 'named'; rule: 'polar_h' | 'symmetric_tops' | 'esters' }
  | { kind: 'smarts'; smarts: string; indices: [number, number]; scope: 'set' | 'ligand'; ligand: string | null; label: string | null }
  | { kind: 'pair'; ligand: string; a: number; b: number; input_sha: string }    // atom indices of the prepared molecule (heavy atoms in input order, H appended); needs feature bond_freeze
interface LigandFlexOverride {
  mode: 'flexible' | 'custom' | 'rigid' | null          // null = inherit
  freeze: FreezeRule[]
  engines: Record<EngineId, 'run_with_change' | 'exclude'>   // the user's answer to ENGINE_CANNOT_HONOUR per engine
  over_limit: Record<EngineId, 'skip' | 'fail_visibly'> | null
}
```

Precedence, lowest to highest: run default < set rule < ligand override < bond (pair) override. The effective options
of every ligand are stored in its audit (`FlexAudit.options`), so no consumer recomputes them.

### 2.7 The flexibility audit (one per ligand, produced by the worker from the same Meeko setup that writes the file)

```ts
interface FlexAudit {
  schema: 1
  ligand: string                                         // original name
  safe_name: string                                      // file-safe name used in paths and engine logs [code: runner.sanitize_ligand_names]
  source: { kind: 'smiles' | 'sequence' | 'structure_2d' | 'structure_3d' | 'supplied_pdbqt'; file: string | null; conformer: string; input_sha: string }
  //   conformer: 'ETKDGv3 seed 42, MMFF94' | 'ETKDGv3 seed 42, UFF' | 'your 3D file, used as is' | 'supplied PDBQT'
  options: FlexibilityOptions & { meeko: string; rdkit: string }   // effective, after precedence
  options_hash: string
  counts: {
    free: number                   // BRANCH lines parsed back from the written file (FX-3, I9)
    torsdof: number | null         // Meeko's TORSDOF line, secondary fact
    rdkit_strict: number | null; rdkit_nonstrict: number | null   // heavy-atom graph; null for supplied files without a structure
    skeleton: number; polar_h: number; symmetric_top: number; ester: number; released_amide: number; ring_torsions: number; other_extra: number
    frozen: number; cut: number; merged_h: number
    atoms: number; heavy_atoms: number; pseudo_atoms: number; atom_types: number
    strict_not_written: number     // must be 0 or fully explained (I3)
  }
  bonds: AuditBond[]               // every bond between kept atoms; merged-H bonds are counted, not listed
  drawing: Drawing | null          // 2D coordinates for MoleculeDrawing; null for supplied files without a structure
  limits: Record<EngineId, { free: number; max_torsions: number | null; atoms: number; max_atoms: number | null; atom_types: number; max_atom_types: number | null; ok: boolean | null; flexres_torsions: number }>
  engines: Record<EngineId, { honours: Honour; detail: string; reads_file: ReadsFile; basis: 'engine' | 'estimated' | 'n/a' }>
  flags: AuditFlag[]
  requested: { freeze_applied: FreezeRule[]; freeze_ignored: { rule: FreezeRule; reason: 'no_match' | 'already_frozen' }[] }
  penalty_kcal: { per_free_bond: number; total: number; engine: 'autodock-gpu' }      // 0.2983 x free [N], read from the engine description
  prep: { seconds: number; worker: string; warnings: string[]; ok: boolean; error: string | null }
  file: { format: 'pdbqt' | 'sdf' | null; sha256: string | null; head: string[] | null; audit_url: string }   // head: ROOT ... first BRANCH lines, TORSDOF
  engine_confirmed: Record<EngineId, { value: number | null; basis: 'engine' | 'estimated' | 'n/a'; source: string | null }> | null   // after the run
  frozen_verified: { ok: boolean; max_change_deg: number; poses: number; of: number; tolerance_deg: number
                     by_engine: Record<EngineId, { poses: number; of: number; ok: boolean | null; max_change_deg: number | null; moved: number[] }> }
                   | { state: 'not_verifiable'; reason: string } | null   // I11, after the run: measured over the molecule's poses (7.13)
}
interface AuditBond {
  a: number; b: number; atoms: string             // "N11-C12"
  order: 1 | 2 | 3 | 'aromatic'
  state: 'free' | 'frozen' | 'cut'
  reason: BondReason                               // free: skeleton | polar_h | symmetric_top | ester | released_amide | ring_opened ; frozen: order | ring | macro_rigid | amide | linear | terminal | user ; cut: cut
  sub: 'no_cc_bond' | 'rigid_macrocycles' | 'too_large' | null      // for macro_rigid
  ring_size: number | null
  overridable: string | null                       // the option that changes it: 'amides=flexible', 'polar_h_rotors=frozen', 'macrocycles=rigid', 'ring_opening', 'unfreeze', null = never
  trivial: boolean                                 // terminal: rotates nothing; collapsed by the interface
  moves_heavy_atoms: number | null                 // atoms on the smaller side (freeze assistant ordering)
  backbone: boolean                                // peptides: phi/psi bond; never suggested by the assistant
}
type BondReason = 'skeleton' | 'polar_h' | 'symmetric_top' | 'ester' | 'released_amide' | 'ring_opened' | 'cut'
                | 'order' | 'ring' | 'macro_rigid' | 'amide' | 'linear' | 'terminal' | 'user'
interface AuditFlag { code: AuditFlagCode; severity: 'block' | 'warn' | 'info' | 'invalid' | 'fail'; engine: EngineId | null; text: string; values: Record<string, number | string>; decision_id: string | null }
type AuditFlagCode = 'RIGID_BODY' | 'SUPPLIED_FILE_UNAUDITED' | 'OVER_LIMIT' | 'ENGINE_CANNOT_HONOUR' | 'MACRO_KEPT_RIGID' | 'TORSDOF_MISMATCH'
                   | 'AMIDES_FLEXIBLE' | 'FREEZE_NOOP' | 'HIGH_TORSIONS' | 'PENALTY' | 'UNEXPLAINED_FREEZE' | 'ENGINE_DISAGREES' | 'FROZEN_MOVED' | 'PREP_FAILED'
type ResultFlagCode = AuditFlagCode | 'ADG-NA-TZ-CAPTURE'     // the flags of a result row: the audit's, plus the capture flag of 5.9a that only a result can raise
interface Drawing {
  atoms: { i: number; el: string; x: number; y: number; charge: number; h: number }[]
  bonds: { a: number; b: number; order: 1 | 2 | 3 | 'aromatic'; state: 'free' | 'frozen' | 'cut' | 'plain'; reason: BondReason | null }[]
  viewBox: string
}
interface FlexSummary {                             // the badge on every result row and ledger row (FX-9)
  mode: 'flexible' | 'custom' | 'rigid' | 'chemistry_rigid' | 'engine_decides' | 'supplied'
  free: number | null; rdkit_strict: number | null; frozen_by_user: number
  engine_confirmed: number | null; basis: 'engine' | 'estimated' | 'n/a'
  flags: AuditFlagCode[]; options_hash: string | null
  label: string                                    // final copy: '14 free bonds', 'Rigid body (your choice)', 'No bond can rotate', '3 frozen by you', 'Large ring fixed in GNINA', 'The engine decides', 'Prepared elsewhere'
}
```

### 2.8 Host facts

```ts
interface Sourced<T> { value: T; source: string }                 // 'nvidia-smi', '/etc/os-release', 'getconf', 'cudart', '/proc/meminfo', 'findmnt', 'ldconfig -p', 'shutil.which', 'measured', 'manifest'
interface GpuInfo {
  index: number; id: string                                     // stable id 'gpu-<index>-<uuid8>' when the uuid is known, else 'gpu-<index>'
  name: string; memory_mb: number; driver: string; compute_cap: string | null      // the existing fields [code]
  memory_free_mb: number | null; utilisation_pct: number | null; temperature_c: number | null; power_w: number | null
  unavailable_reason: string | null                             // why a null above is null ('platform does not expose it')
  uuid: string | null; source: string
}
interface HostFingerprint { glibc: string | null; arch: string; gpus: string[]; driver: string | null; prefix: string; distro_version: string | null }
```

### 2.9 Preflight check

```ts
interface PreflightCheck {
  id: string                                  // 'P01' .. 'P17'
  group: 'computer' | 'gpu' | 'disk' | 'network' | 'tools' | 'permissions'
  status: 'ok' | 'note' | 'fix' | 'blocked' | 'pending' | 'skipped'
  title: string; detail: string               // the row's word and sentence
  measured: Record<string, string | number | boolean | null>
  how_we_know: string                         // the command or file read
  fixes: Fix[]
  blocks: string[]                            // component ids this check blocks when status is 'blocked' or 'fix'
  state_id: string | null                     // installer state S00..S47 the row maps to
  evidence: Evidence | null
  checked_at: Timestamp
}
```

---

## 3. Module map

| Owner module | Paths | Python files it uses (existing unless marked new) |
|---|---|---|
| `ligandry/api/install.py` | `/api/session`, `/api/system`, `/api/status`, `/api/preflight*`, `/api/profiles`, `/api/components*`, `/api/install*`, `/api/doctor*`, `/api/engines*`, `/api/devices`, `/api/network*`, `/api/settings` (not `/policies`), `/api/messages`, `/api/storage*`, `/api/jobs*` | `ligandry/system.py` (`detect`, `SystemInfo`, extended), `ligandry/components.py` (`Catalog`, `rate`, `PROFILES`, manifests with the new fields), `ligandry/installer.py` (`Prefix`, `install`, `uninstall`, `run_step`, `ensure_uv`, `component_paths`; streamed `_run`), `ligandry/runtime.py` (`probe`, broadened decoding; cudart probe), `ligandry/engines/base.py` (`Engine.describe()`, `limits()`, `selftest()`, `schema()` with `x-ligandry`), `ligandry/engines/*.py`, `ligandry/cli.py` (the terminal face as a consumer of the same events); new: `ligandry/api/session.py` (token, cookie, Origin/Host dependency), `ligandry/jobs.py` (job registry and event buffers, reusing `ligandry/api/events.py`), `ligandry/preflight.py` (checks P01 to P17), `ligandry/install_jobs.py` (detached job, journal, lock, atomic state), `ligandry/messages/*.json` and `ligandry/messages.py`, `ligandry/settings.py`, `ligandry/_testing/` (simulated hosts, fault injection; excluded from the wheel) |
| `ligandry/api/receptors.py` | `/api/receptors*` | `ligandry/prep/receptor.py` (`has_hydrogens`, `prepare_receptor`), `ligandry/seq.py` (`pdb_chain_sequences`), `ligandry/prep/grid.py` (`GridSpec.from_box` for intervals, points, cost), `ligandry/prep/tools.py` (`find_tool`, `run_tool`); new: `ligandry/prep/receptor_worker.py` (gemmi, in the `rdkit-meeko` env: chains, hetero groups, altlocs, models, gaps, hydrogens, disulfides, bounding box, cleaning), `ligandry/targets.py` (store under `<data>/targets/<id>/`), `ligandry/prep/pockets.py` (geometric scan), `ligandry/jobs.py` |
| `ligandry/api/libraries.py` (existing; exception, section 0.4) | `/api/libraries*` | `ligandry/library.py` (`ingest`, `detect_format`, readers; CSV and gzip added), `ligandry/peptides.py` (`generate_kmers`); new: `ligandry/prep/chem_worker.py` (long-lived RDKit worker: SMILES validation, canonical SMILES, descriptors, 2D depictions, PDBQT read-back), `ligandry/librarystore.py` (paged SQLite store replacing the re-read of `library.json`) |
| `ligandry/api/plan.py` | `/api/drafts*`, `/api/plan*`, `/api/home`, `/api/settings/policies*`, `/api/runs/{id}/record`, `/api/runs/{id}/receipts`, `/api/runs/{id}/results/{ligand}/flex` | `ligandry/prep/stage.py` (`prepare_inputs` split into plan and execute), `ligandry/prep/ligands.py` (`prepare_ligands` with the flexibility job fields), `ligandry/prep/meeko_worker.py` (extended: options, audit, parse-back), `ligandry/prep/grid.py`, `ligandry/engines/base.py` (`build_command`, `describe`, `limits`), `ligandry/runstore.py` (audit and record tables), `ligandry/dlg.py` (`parse_dlg` for receipts); new: `ligandry/plan/` (`drafts.py`, `planner.py`, `decisions.py`, `policies.py`, `sentence.py`, `estimates.py`), `ligandry/prep/audit.py` (the audit algorithm of flexibility.md 6.7), `ligandry/record.py` (sealing, hashes, receipts), `ligandry/jobs.py` |
| `ligandry/api/runs.py` | `/api/runs` and `/api/runs/{id}/*` except the paths owned by plan.py and poses.py; `/api/exports/{id}*`; `/api/compare`; `/api/consensus/presets`; `/api/export/script` (changed, stays in `exports.py`) | `ligandry/runner.py` (`Campaign`, `EngineRun`; reconcile, persisted log, per-ligand progress, bucketed batches, audit gate), `ligandry/runstore.py` (new tables: `ligands`, `poses`, `events`, `notices`, `runs` columns), `ligandry/api/events.py` (`EventBuffer`, with epoch), `ligandry/consensus.py` (`PRESETS`, `combine`, custom terms), `ligandry/export.py` (per-engine scripts), `ligandry/engines/*` (adapters: error-line capture, progress parsing); new: `ligandry/exports.py` (zip builder), `ligandry/report.py` (HTML report) |
| `ligandry/api/poses.py` | `/api/runs/{id}/poses/{pose_id}`, `/api/runs/{id}/receptor`, `/api/runs/{id}/results/{ligand}/poses`, `/energy`, `/contacts` | `ligandry/dlg.py` (`parse_dlg`, `extract_pose`, `estimate_ki`), `ligandry/engines/autodock_gpu.py` (`best_pose_pdbqt`), `ligandry/engines/gnina.py` (pose tags), `ligandry/runstore.py` (`poses` table); new: `ligandry/prep/chem_worker.py` (PDBQT to SDF with the template molecule; contacts by distance), `ligandry/poses.py` (pose ids, frames, superposition for Boltz-2) |
| `ligandry/api/samples.py` | `/api/samples*` | `ligandry/library.py`, `ligandry/api/libraries.py` (`save_library`), `ligandry/targets.py`, `ligandry/plan/store.py` (`DraftStore`); the `sample-data` component (`ligandry/components/sample-data.toml`, no install steps: 10); `ligandry/samples/` for the files (10) |
| `ligandry/api/cabs.py` | `/api/cabs*` | `ligandry/cabs.py` (plan, estimate, store), `ligandry/cabs_worker.py`, `ligandry/cabs_analysis.py`, `ligandry/cabs_build.py`, `ligandry/estimate.py`; the optional `cabs-flex` component (10A) |

The first column is the specification's grouping. The code has split several of these over further modules (0.4); Appendix A
names the module that serves each operation, and the `Files:` lines below point at the modules as they were planned.

---

## 4. `ligandry/api/install.py`: session, machine, components, installer, engines, doctor, jobs

Files used: section 3. Every endpoint here that mutates the prefix runs as a **detached job** in its own session and
process group (UX_SPEC I-5): closing the browser or the terminal never stops it.

### 4.1 `POST /api/session`, `GET /api/session`

Exchanges the one-time token minted by `ligandry setup` / `ligandry open` for the session cookie (SEC-2, SEC-3).

```ts
interface SessionDoc {
  ok: boolean; signed_in: boolean
  expires_at: string | null                // ISO-8601 UTC at second precision ('2026-12-05T20:00:00+00:00'), not the Timestamp form of 0.3; null when not signed in
  lan_enabled: boolean                     // Settings, Advanced: other computers may connect
  version: string; stopping: boolean       // stopping: after DELETE, the server is shutting down
}
```

Request (`application/json`): `{ token: string }` (the value of the `#t=` URL fragment; 1 to 64 characters).
Response **201**: `SessionDoc` (`signed_in: true`) with `Set-Cookie: ligandry_sid=...`.
Errors: **401** `E_TOKEN_INVALID` (unknown, used or expired token, whatever characters it holds; `fixes`: `{kind:'command', command:{text:'ligandry open', needs_root:false}}`),
**403** `E_ORIGIN`.
`GET /api/session` → **200** `SessionDoc`, with or without a cookie: whether this browser is signed in (`signed_in`; `expires_at` slides with every request). The page asks it first and shows the "not signed in" message otherwise.
Files: new `ligandry/api/session.py` (in-memory token store with 24 h expiry, sliding cookie store persisted under
`<data>/sessions.json` so a server restart keeps sessions), `ligandry/cli.py` (`setup`, `open` mint tokens).

### 4.2 `DELETE /api/session`, `POST /api/session/links`

Quit and sign out (SEC-7): revokes every session, clears the cookie and stops the server after the response is flushed.
Response **200**: `SessionDoc` (`signed_in: false`, `stopping: true`). Errors: **401** `E_NOT_SIGNED_IN` (no session), 403.

`POST /api/session/links` (no cookie; header `X-Ligandry-Control: <key>`) mints a new one-time link for `ligandry open` and the
terminal's Enter key. The key is the control key the launcher gave this server over a pipe; a browser page never has it.
Response **200** `{ url: string; expires_at: string }` (`url` is `http://127.0.0.1:{port}/#t=<token>`, valid 24 h or until used).
Errors: **403** `E_CONTROL_KEY` (the key is missing or wrong).

### 4.3 `GET /api/system` (changed, additive)

Host detection. Every field that exists today stays with the same name and type **[code]**: `os`, `distro`, `arch`,
`wsl`, `python`, `cpu_count`, `gpus[]` (`name`, `memory_mb`, `driver`, `compute_cap`), `tools{}`, `capabilities[]`.
Added fields:

```ts
interface SystemDoc {
  // existing
  os: 'linux' | 'macos' | 'windows'; distro: string; arch: string; wsl: boolean; python: string; cpu_count: number
  gpus: GpuInfo[]                              // existing fields kept; GpuInfo adds index, id, memory_free_mb, utilisation_pct, ... (2.8)
  tools: Record<string, string | null>         // existing; adds curl, wget, python3, g++, rsync, uv, tcsh
  capabilities: string[]                       // existing host capability tokens; adds 'wsl2', 'wsl1'
  // added
  distro_version: Sourced<string | null>       // VERSION_ID, '24.04'
  distro_like: string[]                        // ID_LIKE
  supported: { status: 'supported' | 'supported_with_limits' | 'untested_derivative' | 'unsupported'; reason: string | null; state_id: string | null }   // S04, S05, S40
  kernel: string; glibc: Sourced<string | null>; wsl_kind: 'wsl1' | 'wsl2' | null; container: 'docker' | 'podman' | 'apptainer' | null
  root: boolean; sudo: 'passwordless' | 'password' | 'absent' | 'not_tested'
  memory: Sourced<{ total_bytes: number; available_bytes: number; swap_bytes: number }>
  cpu: { count: number; affinity: number; cgroup_quota: number | null; build_jobs: number }   // build_jobs = min(affinity, RAM / 2 GB) [I: the 2 GB per nvcc job is an estimate]
  prefix: { path: string; exists: boolean; state: 'absent' | 'ok' | 'corrupt' | 'restored'; components: number; size_bytes: number | null; holds_data: boolean }   // S01, S34, S39
  data_dir: { path: string; same_as_prefix: boolean }
  disks: { path: string; role: 'prefix' | 'data' | 'cache' | 'tmp'; fstype: string; free_bytes: number; total_bytes: number; writable: boolean; noexec: boolean; warning: string | null; source: string }[]
  nvidia: { smi: string | null; ok: boolean | null; stderr: string | null; driver: string | null; cuda_driver_version: string | null; cuda_runtime_version: string | null; source: string }   // ok=false with stderr is S09; null = no nvidia-smi
  opencl: { loader: string | null; icd_files: { path: string; library: string; resolves: boolean }[]; platforms: string[]; devices: { platform: string; name: string; type: string }[]; source: string }
  fetchers: { curl: string | null; wget: string | null; python3: string | null; ca_bundle: string | null }
  proxy: { https_proxy: string | null; http_proxy: string | null; no_proxy: string | null; ca_file: string | null; localhost_proxied: boolean }
  network: { online: boolean | null; checked_at: Timestamp | null; work_offline: boolean }   // from the cached probe (4.11)
  fingerprint: HostFingerprint; fingerprint_at_install: HostFingerprint | null; machine_changed: { changed: string[]; text: string } | null   // S42; `text` says 'This install was made somewhere else. Parts may not work.' once, and one sentence for each part that names a cause
  simulated: { fixture: string; faults: string[] } | null                                     // only with --simulate-host (SEC-9)
  features: Record<string, boolean>            // capability flags (1.7, section 13)
  version: string                              // Ligandry version
  detected_at: Timestamp; detect_seconds: number
}
```

Query: `refresh=1` forces a new detection (otherwise cached 60 s; `nvidia-smi` and the cudart probe are cached 10 s).
Errors: none specific (detection never fails the request; a failed probe is a `null` with a `source` saying so).
Files: `ligandry/system.py` extended (VERSION_ID, ID_LIKE, `getconf GNU_LIBC_VERSION`, `uname -r` and
`/proc/sys/fs/binfmt_misc/WSLInterop` for the WSL kind, `/proc/meminfo`, `os.sched_getaffinity`, cgroup `cpu.max` and
`memory.max`, `shutil.disk_usage` and `findmnt -T`, `ldconfig -p`, `nvidia-smi` exit status and stderr, a `ctypes`
call into `libcudart.so.12` from the `cuda-runtime` env for driver and runtime CUDA versions and free VRAM **[N: verified
feasible]**, `/etc/OpenCL/vendors/*.icd` resolution, fetcher lookup, proxy variables).

`POST /api/system/update-check` (no body) asks GitHub Releases once for the latest release, and only when the person asks
(Settings, Privacy: `update_checks` is `'manual'`; nothing polls). Response **200**:
```ts
interface UpdateCheckDoc {
  current_version: string; latest_version: string | null; tag_name: string | null; update_available: boolean
  published_at: string | null; html_url: string; wheel_url: string | null; sha256_url: string | null
  checked_at: string; note: string | null      // note says so when no release is accessible (latest_version null, update_available false)
}
```
Errors: **409** `E_OFFLINE` (Work offline is on, or GitHub could not be reached), **503** `E_UNAVAILABLE` (GitHub answered an
error, or text that is not JSON). Files: `ligandry/updater.py`, `ligandry/api/machine.py`.

### 4.4 `GET /api/status`

The polled strip (every 5 s visible, 30 s hidden, 2 s during an install). Cheap: no detection, cached samples.

```ts
interface StatusDoc {
  api: { version: string; uptime_s: number; pid: number }
  gpus: { id: string; name: string; memory_used_mb: number | null; memory_total_mb: number; utilisation_pct: number | null; temperature_c: number | null; power_w: number | null; unavailable_reason: string | null; sampled_at: Timestamp }[]
  gpus_unavailable_reason?: string | null         // why `gpus` is empty (no nvidia-smi, or it failed)
  needs_you: number                               // open Decisions of the drafts' last Plans (no screen waits on a Decision in this version: 8.3)
  install: { id: Id; status: InstallStatus; component: string | null; fraction: number | null; indeterminate: boolean; needs_input: boolean } | null
  disk: { data_free_bytes: number; data_total_bytes: number; prefix_free_bytes: number; warning: string | null }   // warning below 10 GB or 10 % [UX_SPEC 2.2]
  engines: { id: EngineId; state: EngineState; selftest_age_s: number | null; has_selftest: boolean }[]   // the same state as GET /api/engines and GET /api/home; has_selftest is false for an engine that has no self-test at all (Vina-GPU today): its state stays `check_again` and there is nothing to run, so the top bar's amber dot and Home's stale-self-test items leave it out
  runs: { running: number; paused: number }
  attention: number                               // how many Needs-attention items are not snoozed: every item of GET /api/home/attention (7.10), including the one Home's card is about; the notices bell lists exactly these
  sampled_at: Timestamp
}
type EngineState = 'ready' | 'check_again' | 'needs_repair' | 'needs_rebuild' | 'not_installed' | 'not_available' | 'update_available' | 'installing'
```

Files: `ligandry/system.py` (`sample_gpus()` via `nvidia-smi --query-gpu=index,uuid,name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw`), `ligandry/install_jobs.py`, `ligandry/plan/drafts.py`, `ligandry/runstore.py`.

### 4.5 `GET /api/preflight` and `POST /api/preflight/recheck`

`GET` runs or returns the cached preflight (checks `P01` to `P17`, install-map 6.2). Query: `refresh=1`,
`for=<component ids, comma-separated, or all>` (restricts `blocks` evaluation and the System step card to a selection),
`prefix=<path>` (evaluate another install folder before changing it; S17, S18, S46).

```ts
interface PreflightDoc {
  checks: PreflightCheck[]                        // always 17 rows, in id order; a row that could not run has status 'skipped' with the reason in detail
  worst: 'ok' | 'note' | 'fix' | 'blocked'
  title: string                                   // 'This computer can run Ligandry' | 'Almost: one thing needs you' | 'Ligandry cannot run here yet, and here is why'
  system_step: SystemStep | null                  // root-only prerequisites for the selection (3.9)
  network_speed: { bytes_per_s: number | null; host: string | null; sample_bytes: number; evidence: Evidence } | null   // the 2 MB ranged probe
  prefix: { path: string; ok: boolean; problems: Notice[] }
  checked_at: Timestamp; seconds: number
  for?: string[]                                  // the components the rows were evaluated for
  states?: string[]                               // the installer states (S00..S47) the rows map to
}
interface SystemStep {
  id: string; title: string
  lines: { package: string; why: string; needed_by: string[] }[]
  command: { text: string; needs_root: true }     // one copy-paste block, only the lines the plan needs
  message_for_admin: string
  check_ids: string[]                             // what 'I ran it, check again' re-runs
  leave_out: { component: string; loses: string }[]
  wsl: boolean                                    // adds 'Run this in your Ubuntu terminal ...'
}
```

`POST /api/preflight/recheck` body `{ check_ids: string[]; for?: string[] }` re-runs only those checks and returns the same
`PreflightDoc` (within a second). Errors: **422** unknown check id.
Files: new `ligandry/preflight.py` (one function per check, each returning a `PreflightCheck`; the network probe uses a
ranged GET of at most 2 MB capped at 3 s against the nearest host of the component manifests' `hosts`).

### 4.6 `GET /api/profiles`

Goal cards, resolved for this host.

```ts
interface ProfileDoc {
  profiles: {
    id: 'starter' | 'minimal' | 'docking' | 'full' | 'hpc-worker' | 'example_only' | 'gnina' | 'boltz2' | 'dynamicbind' | 'cellgemma'
    title: string; body: string                   // final copy of the card
    preselected: boolean                          // the Starter on first visit
    available: boolean; reason: string | null; state_id: string | null       // blocked cards (S05 GNINA on 20.04, DynamicBind on Blackwell OD5)
    components: string[]                          // resolved ids in install order, unavailable ones removed
    excluded: { id: string; reason: string; remote_possible: boolean }[]
    added_because: { id: string; because: string }[]    // 'cuda-dnn added because GNINA cannot start without it'
    download_bytes: number; disk_bytes: number; peak_bytes: number
    seconds: Range | null; evidence: Evidence     // null until a speed probe ran and every size is known
    verified: boolean                             // false for cards that include an engine never run here
    engine: EngineId | null                       // the engine the card adds
  }[]
  cheapest_engine: { id: 'autodock-gpu' | null; variant: 'prebuilt_cuda' | 'source_build' | 'opencl' | 'none'; reason: string }   // the Starter's docking engine
}
```

The `cellgemma` card (title "Predict how cells respond to a molecule (CellGemma)") resolves to `core`, `rdkit-meeko` and `cellgemma`, adds `engine: 'cellgemma'` and has
`verified: false` (the component's manifest says nothing was run here). The component's manifest declares `download_mb` 19,870 (the model, its decoders
and the example cells, 15,570 MB, and about 4,300 MB of Python packages) and `disk_mb` 23,570; for the component alone the API sends `sizes.download_bytes` of about 19.87e9 and `sizes.disk_bytes` of about 23.57e9 (a size is
`megabytes × 1e6`; for a component that is still to be installed the sizes are the plan's: its steps' downloads, plus the small step that fetches uv where one is needed) and the interface prints `19 GB` and `22 GB` (it divides by 1024³ and writes GB). The card's own text says "about 20 GB" (`PROFILE_TITLES`), and the size line under it is the plan
total of the profile (`download_bytes` and `disk_bytes` of the card in `GET /api/profiles`): the component plus `core` and `rdkit-meeko` where they are not installed yet, which add 160 MB to download and
504 MB on disk, so at the manifest's numbers the line also reads `19 GB` and `22 GB`; it needs an NVIDIA GPU (a computer without one reads the component's caveat and is told to install it for orchestration and run it elsewhere).
The model is `google/cellgemma-e4b`; every file of it is pinned to one commit (`6212145`, version `e4b-6212145`) with its size and SHA-256, so the download is the same files everywhere.
`full` includes the component; `hpc-worker` does not **[code: `components.PROFILES`, `ligandry/components/cellgemma.toml`]**.

Files: `ligandry/components.py` (`PROFILES` gains `starter`; `resolve`, `rate`), `ligandry/system.py`, the preflight cache.

### 4.7 `GET /api/components` (changed, additive)

Every existing field stays: `id`, `name`, `group`, `description`, `size_mb`, `requires`, `installed`, `status`,
`reasons`, `remote_possible` **[code]**. `reasons` keeps today's merged list for compatibility; the split lists are added.

```ts
interface ComponentDoc {
  // existing
  id: string; name: string; group: 'core' | 'runtime' | 'engine' | 'prep' | 'backend' | 'extra'; description: string; size_mb: number
  requires: string[]; installed: boolean; status: 'ok' | 'caveats' | 'unavailable'; reasons: string[]; remote_possible: boolean
  // added
  title: string; why: string                                   // manifest title and why
  state: ComponentState                                        // the card state of UX_SPEC 7.1
  rating: { status: 'ok' | 'caveats' | 'unavailable'; notes: string[]; caveats: string[]; reason_codes: string[] }   // info never demotes a working engine
  dependencies: { id: string; when: string[]; unless: string[]; applies: boolean; because: string }[]   // conditional dependencies, evaluated for this host
  dependants: string[]                                         // installed components that require this one
  requirements: { min_glibc: string | null; cuda_min: string | null; driver_min: { cuda: string; driver: string; verified: boolean } | null; gpu_min_cc: string | null
                  needs_tools: string[]; needs_libs: { lib: string; apt: string }[]; needs_caps: string[]; os: string[]; arch: string[] }
  requirements_status: { met: boolean; missing: { kind: 'tool' | 'lib' | 'glibc' | 'cuda' | 'gpu' | 'os' | 'arch' | 'cap'; what: string; have: string | null; need: string | null; fix: Fix | null }[] }
  sizes: { download_bytes: number; disk_bytes: number; peak_bytes: number; measured_here: number | null; evidence: Evidence }
  time: { seconds: Range | null; evidence: Evidence }
  hosts: string[]
  relocatable: boolean; rebuild_on: string[]; hardware_bound: { targets: string; built_for: HostFingerprint | null } | null
  version: { installed: string | null; pinned: string | null; sha256: string | null; source: string | null; installed_at: Timestamp | null; update_available: string | null }
  health: { ok: boolean | null; code: string | null; message: string; checked_at: Timestamp | null; selftest: SmokeTest | null }   // null = never checked
  limits: Limits | null                                        // engines only
  size_on_disk_bytes: number | null
  variant: { chosen: string | null; why: string | null }       // which install branch applies here (prebuilt cuda12 / source build / opencl)
  engine_id: EngineId | null
  provided_by?: string | null                                  // the installed component that provides this one when this one is not installed itself; else null
}
type ComponentState = 'not_installed' | 'installing' | 'installed' | 'needs_repair' | 'needs_rebuild' | 'not_available' | 'update_available' | 'installed_not_working' | 'check_stale'
interface SmokeTest { id: string; title: string; status: 'ok' | 'failed' | 'not_run'; seconds: number | null; detail: string; limits: Limits | null; decoded: { code: string; library: string | null; need: string | null; have: string | null } | null; log_tail: string[]; at: Timestamp | null; gpu: string | null }
```

The `state` of an engine's component is what the engine says of itself, by the one readiness rule that `GET /api/engines`,
`GET /api/status` and `GET /api/home` also read: `ready` is `installed`; `check_again` (no passing self-test on record, one older
than 7 days, or another GPU than the one it ran on) is `check_stale`; `needs_repair`, `needs_rebuild` and `not_available` stay
as they are, and an engine that the installer has but the engine registry does not find is `needs_repair`. An engine whose install record says its program does not start
(`health.state: 'cannot_start'`, with its code and message) and that has recorded nothing itself (no health check and no self-test, as with Vina-GPU, which has no self-test) is `needs_repair` (`needs_rebuild`
for `E_WRONG_ARCH` and `E_EXEC_FORMAT`) on every surface, including those that read records only (Home, the status strip); a later health check or self-test of the engine wins, and `refresh` (Check again) starts
the program instead of reading the old verdict. Any other component is `check_stale` after 30 days without a passing self-test; an engine's 7 days apply when it gives no state of its own **[code: `engines/describe.py`
`readiness`, `api/install.py`]**.

`version.installed` is the version line the install recorded, made fit to show: an install made by an older Ligandry recorded the first line a tool printed, which for a tool that warns on start-up
(the ligand protonation program: `SyntaxWarning: invalid escape sequence`) was the warning, and a warning is never shown as a version (the banner when the text holds one, else `null`) **[code: `runtime.clean_version`]**.

Query: `group=<group>`; `refresh=1` re-reads manifests and state. Errors: **503** `E_STATE_CORRUPT` only when `state.json`
and its `.bak` are both unreadable (the server restores or rebuilds it first, S34, and then answers 200 with
`prefix.state = 'restored'` on `/api/system`).
Files: `ligandry/components.py` (`Component.from_toml` reads the new manifest fields of UX_SPEC 3.11), `ligandry/installer.py` (`Prefix.read_state` tolerant and atomic), `ligandry/runtime.py`, `ligandry/engines/base.py`.

### 4.8 `POST /api/install/plan`

Dry run: the complete, host-resolved plan the Review step renders. Pure (nothing is written).

Request:
```ts
interface InstallPlanIn {
  profile: string | null                    // one of GET /api/profiles ids
  with: string[]                            // component ids added
  without: string[]                         // component ids removed
  prefix: string | null                     // install folder (checked by preflight; default the current prefix)
  options: { link_command: boolean; app_menu: boolean; use_own_micromamba: boolean }   // defaults true, false, true (OD2)
  defer: string[]                           // components to leave for later (S23 'install the small parts now')
}
```

Response **200**:
```ts
interface InstallPlan {
  plan_hash: string                         // sha256 over the resolved steps, versions, sizes, prefix and host fingerprint
  created_at: Timestamp; prefix: string; host: HostFingerprint
  components: InstallPlanComponent[]        // in install order; includes already-installed ones with status 'installed' (0 steps)
  totals: { download_bytes: number; disk_bytes: number; peak_bytes: number; seconds: Range | null; evidence: Evidence; parts: number }
  hosts: { host: string; purpose: string; components: string[] }[]
  will_not_touch: string[]                  // final copy lines
  sites_offline: boolean                    // true for an offline bundle: hosts is []
  prerequisites: { system_step: SystemStep | null; blocking: PreflightCheck[]; notes: PreflightCheck[] }
  disk: { required_bytes: number; margin_pct: 15; by_mount: { path: string; required_bytes: number; free_bytes: number; ok: boolean }[]; options: Fix[] }   // S16
  network_speed: PreflightDoc['network_speed']
  slow_network: { component: string; seconds: number; fixes: Fix[] } | null     // S23
  excluded: { id: string; reason: string; state_id: string | null; remote_possible: boolean }[]
  can_start: boolean; blockers: Notice[]; notices: Notice[]
  equivalent_command: string                // 'ligandry install --profile starter --with ...'
  lock: object                              // the components.lock document this plan would produce
  selection: object                         // the request that made the plan (profile, with, without, defer, prefix, options): the install job and the terminal face re-plan from it
  states: string[]                          // the installer states (S00..S47) the plan touches
}
interface InstallPlanComponent {
  id: string; title: string; why: string; index: number
  status: 'planned' | 'installed' | 'excluded' | 'deferred'; reason: string | null; included_because: string[]
  download_bytes: number; disk_bytes: number; peak_bytes: number; seconds: Range | null; evidence: Evidence
  hardware_bound: { targets: string; facts: string[] } | null          // the four hard facts of a GPU-bound build (UX_SPEC 3.6 Review)
  steps: InstallPlanStep[]
  smoke_test: { id: string; title: string }
}
interface InstallPlanStep {
  index: number; count: number; type: 'venv' | 'conda_env' | 'download' | 'git' | 'github_release' | 'run' | 'copy' | 'copy_bundled' | 'micromamba' | 'python' | 'verify'   // the last three are synthetic steps the planner inserts: the private micromamba, a managed Python, the smoke test
  title: string; why: string
  applies: boolean; skipped_reason: string | null                        // when/unless tokens that excluded it
  download_bytes: number | null; disk_bytes: number | null
  seconds: Range | null; evidence: Evidence; indeterminate: boolean     // builds: no percentage
  phases: Phase[]
  command: string[] | null                                              // redacted argument list
  hosts: string[]
  resumable: boolean
}
type Phase = 'resolving' | 'downloading' | 'verifying' | 'extracting' | 'linking' | 'cloning' | 'compiling' | 'testing' | 'writing'
```

Errors: **422** unknown profile or component (`fields` names it); **422** `E_PREFIX_BAD` (the prefix fails S17/S18/S46 and no
override was given). Note: excluded components (rated `unavailable`, or blocked by a preflight row) are **absent from
`steps`** (AC-SETUP.CHOOSE-03).
Files: `ligandry/components.py` (`Catalog.resolve`, `rate`, new manifest fields), `ligandry/installer.py` (`step_applies`, `_subst`, sizes resolved from the GitHub asset `size`, PyPI JSON and micromamba `--dry-run --json` when online **[N]**), `ligandry/preflight.py`, remembered build durations in `state.json`.

### 4.9 `POST /api/install`

Starts the install described by a plan.

Request: `{ plan_hash: string; dry_run?: boolean; source?: 'browser' | 'terminal' }`.
Response **202**: `{ install_id: Id; events_url: '/api/install/{id}/events'; state_url: '/api/install/{id}'; notices?: Notice[] }`
(`notices` names a stale lock that was cleared, S33).
The install runs as its own process and follows Settings, Network (4.22, 4.23) **[code]**: the server tells it which data folder holds the
settings (`LIGANDRY_DATA`, which can differ from the prefix a person chose), its downloads and probes go through the proxy, the no-proxy list
and the certificate file, the programs it starts (uv, micromamba, git, curl) receive them as the standard variables, and with Work offline on a step
that needs a download fails with `E_OFFLINE` before any request is made (the component's `error`; the terminal face exits with its `network` code). A
verified file that is already in the cache needs no download. Per-tool command-line flags are not used, and `install.sh` reads the proxy variables of its own environment, not the settings.
Errors: **409** `E_LOCKED` `{ error.subject: {kind:'install', id}, current: InstallState }` (another install runs; a stale
lock with a dead pid is cleared automatically and reported as a notice), **409** `PLAN_STALE` (the host, prefix or
manifests changed since the plan: `error.fixes` has `recheck`; body `current: InstallPlan` holds the fresh plan),
**409** `E_SUDO_NEEDED` (the plan still has a System step card), **422** `E_DISK_FULL` (preflight below the margin).
Files: new `ligandry/installer/jobs.py` (spawns `python -m ligandry.installer --job <job file> --json` detached with
`start_new_session=True`; journal `<prefix>/.install/<id>.jsonl`; lock `<prefix>/.install.lock` with pid and id;
`state.json` written atomically with a `.bak`), `ligandry/installer.py` (streamed `_run` with `Popen`, process groups,
retries with backoff, `.part` downloads with Range resume and sha256 verification, per-step journal entries,
rollback only for corrupt results), `ligandry/cli.py` (the terminal face consumes the same journal).

### 4.10 `GET /api/install/current`, `GET /api/install/{id}`

```ts
interface InstallState {
  id: Id; plan_hash: string; status: InstallStatus; result: 'success' | 'partial' | 'failed' | 'cancelled' | null
  source: 'browser' | 'terminal'; pid: number | null; started_at: Timestamp; finished_at: Timestamp | null
  prefix: string; dry_run: boolean
  components: {
    id: string; title: string; status: 'waiting' | 'running' | 'installed' | 'installed_not_working' | 'failed' | 'rolled_back' | 'skipped' | 'not_attempted' | 'cancelled' | 'deferred' | 'paused'
    waiting_for: string | null                      // 'Waiting for AutoDock-GPU' (a dependency failed) instead of 'failed'
    step_index: number | null
    steps: { index: number; title: string; status: 'waiting' | 'running' | 'ok' | 'failed' | 'skipped' | 'cancelled' | 'retrying'; phase: Phase | null; started_at: Timestamp | null; finished_at: Timestamp | null; duration_s: number | null
             progress: { bytes_done: number | null; bytes_total: number | null; rate_bps: number | null; eta_s: number | null; indeterminate: boolean; elapsed_s: number; lines: number; last_line: string | null; attempt: number } }[]
    error: LigandryError | null; smoke_test: SmokeTest | null; duration_s: number | null
  }[]
  progress: { fraction: number | null; indeterminate: boolean; eta_s: number | null; label: string; weighted_by: 'bytes_and_duration' }
  needs_input: SystemStep | null
  stall: { since_s: number; attempt: number; max_attempts: number; next_retry_s: number } | null
  can_run_example: boolean                          // the Starter parts are installed and smoke-tested (UX_SPEC 'Start before the tail')
  last_event_seq: number; epoch: number; log_path: string
}
type InstallStatus = 'running' | 'paused' | 'needs_input' | 'cancelling' | 'finished' | 'interrupted'
```

`GET /api/install/current` returns `{ install: InstallState | null }`: the running install, else the last one when it is
`interrupted` (journal without `install.finished`, S32), else `null`. `GET /api/install/{id}`: **404** unknown.

`status` of an install that has not finished is read from the journal and the controls asked for, in this order: `cancelling` (a stop was asked),
then `paused` (a pause is answered by Resume, whatever else the install waits for; `needs_input` still names the open system step), then `needs_input`;
`interrupted` when the process is gone without `install.finished`. `stall` describes a step that is silent for no reason: a step that waits for
the person (a full disk) is not reported as stalled while it waits, and its silence is counted again from the end of the wait **[code: `jobs.state_from_events`]**.
Files: `ligandry/install_jobs.py` (state rebuilt from the journal; pid liveness check).

### 4.11 `GET /api/install/{id}/events`, `GET /api/install/{id}/log`

The install stream (v2 framing, 1.6). Query: `after`, `epoch`. Events: section 11.1. Log lines are not in the event
ring: `step.log` batches carry an `offset` into `<prefix>/logs/install-<id>.log`, which `GET /api/install/{id}/log`
serves (`?offset=&limit=&component=&stream=`, response `{ lines: string[]; offset: number; next_offset: number; total: number }`).
Secrets (tokens, proxy credentials) are redacted in both.

### 4.12 Install control

| Method and path | Body | Response | Errors |
|---|---|---|---|
| `POST /api/install/{id}/pause` | `{}` | 202 `{ ok: true, at: 'step_boundary', waiting_for: {component, step} }` (accepted while the install is `running` and while it is `needs_input`: it then reads `paused`, and the open system step stays in `needs_input`) | 404; 409 `NOT_RUNNING` (any other status) |
| `POST /api/install/{id}/resume` | `{}` | 202 `{ ok: true }` (also resumes an `interrupted` install from its journal, skipping finished steps; S32) | 404; 409 `NOT_PAUSED` (not `paused`, `needs_input` or `interrupted`) |
| `POST /api/install/{id}/cancel` | `{ mode: 'stop_and_clean' \| 'after_component' }` | 202 `{ ok: true, mode, will_keep: string[], will_remove: string[], downloads_kept: true }` | 404; 409 `NOT_RUNNING` |
| `POST /api/install/{id}/retry-step` | `{ component: string; step?: number; delay_s?: number }` | 202 `{ ok: true }` (re-runs only that step with the cache intact; a download resumes from its `.part`) | 404; 409 `STEP_NOT_FAILED`; 422 |
| `POST /api/install/{id}/skip` | `{ component: string }` | 202 `{ ok: true, not_attempted: string[] }` (S22 'Skip {component}') | 404; 409 |
| `POST /api/install/{id}/cleanup` | `{}` | 202 `{ ok: true, removed: string[] }` (S28, S32 'Clean up': removes partial directories, never data) | 404; 409 `RUNNING` |

Stop sends SIGTERM to the step's process group and SIGKILL after 5 s **[N: the engines' pattern]**.

### 4.13 Repair, uninstall, lock, bundle, storage

#### `POST /api/components/{id}/repair`

Body `{ mode: 'repair' | 'rebuild'; preview?: boolean }`. `repair` re-runs the
failing steps recorded in the journal, re-downloads files whose sha256 differs, restores `state.json`; `rebuild` is the
hardware-bound rebuild (S42). With `preview: true` → **200** `{ steps: InstallPlanStep[]; needs_root: SystemStep | null; environment_cause: string | null; running_screens: { id: Id; name: string }[] }`
(`environment_cause` set means 'Reinstalling will not fix this.'; `running_screens` names the screens running now that use the part, below). Otherwise **202** `JobRef` (`kind: 'component.repair'`; the job is an install job in disguise and also appears in `GET /api/install/current`). Errors: 404; 409 `E_LOCKED`; 409 `NOT_INSTALLED`; 409 `E_RUN_ACTIVE` (a running screen uses the part: a repair or rebuild would take its program away from the screen; stop the screen first).

#### `DELETE /api/components/{id}`

Query `force=0|1`, `preview=0|1`, `with_dependants=0|1`. Preview → **200**:
```ts
{ removes: { path: string; bytes: number }[]; keeps: string[]; dependants: { id: string; installed: boolean }[]; frees_bytes: number; data_untouched: true; also_remove_offer: { id: string; text: string } | null
  running_screens: { id: Id; name: string }[] }
```
Otherwise **202** `JobRef` (`kind: 'component.remove'`). Errors: 404; 409 `REFERENCED` (`dependants` installed and `force=0`);
409 `E_LOCKED` (an installation is running; a removal job that finds one started after the request ends `failed` with the same
code in `Job.error`); 409 `E_RUN_ACTIVE`. Uninstall never touches the data directory (I-9).

A part is **in use** by a running screen when it is an engine of that screen, something those engines need, or one of the two
preparation tools every screen starts with (`rdkit-meeko`, `autogrid4`); `running_screens` lists those screens in the previews and
`E_RUN_ACTIVE` refuses the repair, rebuild or removal while the list is not empty **[code]**.

#### `GET /api/components/lock`, `POST /api/components/lock`

`GET` → **200** `application/json` (`?format=toml` answers the same document as a TOML file, `application/toml`, to keep; no command
reads it back today: `ligandry install` takes a profile and `--with`/`--without`, and a lock is applied through `POST`):
`{ version: 1; created_at; host: HostFingerprint; components: { id; version; sha256 | null; source; variant }[]; ligandry: string }`.
`POST` body: the same document → **200** `InstallPlan` (what applying it would do; start with
`POST /api/install`). Errors: 422 unknown component or version.

#### `POST /api/components/bundle`

Body `{ with?: string[]; output?: 'download' }` →
**202** `JobRef`. Reserved behind `features.offline_bundle` (P2): while false the endpoint answers **501** `E_NOT_AVAILABLE`
before anything is planned, and no job exists. Nothing starts a `bundle` job today (1.5).

#### `GET /api/storage`, `POST /api/storage/clean`, `GET /api/storage/browse`, `POST /api/storage/pick`

`GET /api/storage` →
```ts
{ categories: { id: 'software' | 'caches' | 'maps' | 'molecule_sets' | 'targets' | 'screens' | 'logs' | 'exports'; bytes: number; path: string; actions: { id: string; label: string; frees_bytes: number; preview_url: string }[] }[]
  other_caches: { tool: 'uv' | 'pip' | 'conda'; path: string; bytes: number; note: 'not Ligandry's; shown for information only' }[]
  free_bytes: number; total_bytes: number; data_dir: string; prefix: string }
```
`POST /api/storage/clean` body `{ actions: string[]; preview?: boolean }` (`preview` defaults to true) → preview **200** `{ removes: {path, bytes, what}[]; frees_bytes }`,
else **202** `JobRef` (`kind: 'storage.clean'`). Only what Ligandry created is ever cleaned: its download cache and the tool caches
inside the prefix (`caches.downloads`, `caches.tools`), old install logs (`logs.install`) and scoring maps not looked up for 30 days
(`maps.unused`; a map folder counts as used when a screen reuses it); never another program's cache (I-11) and never a screen.
What something running is using is not offered: while an installation runs or is paused the download and tool caches and the
log of that installation stay, and while a screen runs `maps.unused` is not offered. An action that is not offered (unknown, or
in use) is **422** `E_VALIDATION`.
`GET /api/storage/browse` query `root=<id>&path=<relative>` → `{ roots: {id, path, label}[]; entries: {name, kind: 'file' | 'dir', bytes, modified_at}[] }`
(the sandboxed chooser of SEC-8; `..`, absolute paths and links that leave a root are refused with 422). It also hides, and
`POST /api/storage/pick` refuses, what Ligandry keeps for itself in the data folder (`settings.json`, `sessions.json`,
`server.json`, the `ligandry.db` files, and the folders `logs`, `doctor`, `tmp`, `web` and `cache`) and every name that starts
with a dot; the person's own files in the data folder stay choosable. `POST /api/storage/pick` body
`{ root: string; path: string; as: 'receptor' | 'library' }` → **201** the created receptor or library document (same
as an upload, refused the same way: **413** `T-TOO-BIG` or `E_UPLOAD_TOO_LARGE`, **415** `T-UNREADABLE`, **422** `E_NO_MOLECULES`, **503** `E_WORKER_UNAVAILABLE`; **404** when the root has no such file). Roots come from Settings, Storage.

Files: `ligandry/installer.py` (`uninstall`, `component_paths`), `ligandry/install_jobs.py`, new `ligandry/storage.py`.

### 4.14 Doctor: `POST /api/doctor`, `GET /api/doctor/report`

`POST /api/doctor` body `{ include_test_screen?: boolean; engines?: EngineId[] }` → **202** `JobRef` (`kind: 'doctor'`).
The job runs preflight, every installed engine's self-test (real, 1 to 4 s each **[N]**), the install-record check and,
when `include_test_screen` is true, a `test_screen` row. This version has no end-to-end test screen, so that row is a `note`
that says so (never `pending`) and, being a statement about the version and not a result, it leaves `worst` alone.
Events: `doctor.step` (section 11.3).

`GET /api/doctor/report` query `job_id?` → the latest (or that job's) report:
```ts
interface DoctorReport {
  job_id: Id; at: Timestamp; seconds: number
  rows: { id: string; group: 'computer' | 'gpu' | 'engine' | 'prep' | 'record' | 'test_screen'; status: 'ok' | 'note' | 'fix' | 'blocked' | 'pending'; title: string; detail: string; fixes: Fix[]; smoke_test: SmokeTest | null; preflight: PreflightCheck | null }[]
  worst: 'ok' | 'note' | 'fix' | 'blocked'
  support_report: string                 // plain text, home replaced by '~', no tokens; the exact text the Copy button copies
  raw: object                            // 'Show raw results'
}
```
Errors: 404 no report yet. Files: `ligandry/preflight.py`, `ligandry/engines/base.py` (`selftest`), `ligandry/installer.py`.

### 4.15 Jobs

| Method and path | Response | Errors |
|---|---|---|
| `GET /api/jobs/{id}` | `Job` (1.5) | 404 |
| `GET /api/jobs/{id}/events` | the job stream (section 11.3) | 404 |
| `POST /api/jobs/{id}/cancel` | 202 `{ ok: true, status: 'cancelling', job: Job }` | 404; 409 `NOT_CANCELLABLE` (finished, or a kind that cannot stop mid-way) |
| `GET /api/jobs` | `Page<Job>`; query `kind`, `status`, `cursor`, `limit` (1..1000, default 200); newest first, finished jobs beyond the newest 200 are dropped | |

Files: new `ligandry/api/jobs.py` (registry in memory only; an `EventBuffer` per job from `ligandry/api/events.py` with `epoch`).
Cancellation is cooperative: the job stops at its next safe point and ends `cancelled`.

### 4.16 `GET /api/engines` (changed, additive), `GET /api/engines/{id}`

Every existing field stays: `id`, `name`, `component`, `capabilities[]`, `installed`, `message` **[code]**. The
specification's `describe()` adds the fields below. `GET /api/engines/{id}` returns one `EngineDoc` (**404** unknown
engine) and is the detail page's source; `GET /api/engines` returns the list in the fixed order AutoDock-GPU, GNINA,
Vina-GPU, Boltz-2, DynamicBind, CellGemma (today's registry order **[code]**). CellGemma does not dock: it predicts how a cell's gene
expression responds to a molecule (docs/design/notes/cellgemma.md), so `needs_box` is `none`, `protein.treatment` is `not_used`,
`molecule.treatment` is `smiles_text` (the SMILES is written into a text prompt; no structure is built), `reads_file` is `smiles`,
`pose.format` is `none` with `collected: false`, and its results carry `receptor_mode: 'not_used'` and no pose.

```ts
interface EngineDoc {
  // existing
  id: EngineId; name: string; component: string; capabilities: string[]; installed: boolean; message: string
  // added
  version: string | null; state: EngineState                 // version: DynamicBind's is the commit its source folder is at (12 characters)
  health: EngineHealth                                       // 4.18
  selftest: SmokeTest | null; selftest_stale: boolean       // older than 7 days or environment changed
  usable: boolean                                            // the engine can be selected, subject to the Plan
  has_selftest: boolean                                      // false if no self-test exists, even with good health
  verified: boolean                                          // false for vina-gpu, boltz2, dynamicbind, cellgemma until measured here (every claim carries 'Not verified')
  blocked: { code: string; reason: string } | null           // DB-BLACKWELL (OD5), VG-NO-OPENCL
  runtime_model: 'per_ligand' | 'batch'
  ligand_formats: string[]; receptor_format: string | null   // from the class [code]
  reads_file: ReadsFile; reads_file_rule: string            // 'auto: PDBQT when settings differ from defaults' for GNINA
  needs_box: 'required' | 'box_or_reference' | 'optional_hint' | 'none'
  protein: { treatment: 'rigid' | 'rigid_unless_flexres' | 'predicted' | 'moves' | 'not_used'; sentence: string }   // not_used: the engine never reads the protein
  molecule: { treatment: 'free_bonds_from_file' | 'own_perception_or_file' | 'generated' | 'smiles_text'; sentence: string }   // smiles_text: no structure at all
  card: { what: string; protein: string; molecule: string; score: string; reads: string }   // the final copy of the engine card
  score: { primary: ScoreDef; extras: ScoreDef[] }
  limits: Limits; quality_bands: QualityBands | null
  torsional_term_kcal_per_bond: number | null                // 0.2983 for autodock-gpu [N]; null otherwise
  device_index_base: 0 | 1 | null; device_kind: 'index' | 'count' | 'none'
  devices: { id: string; index_for_engine: number | null }[]
  timing: { per_ligand_s: Range | null; evidence: Evidence; basis: string | null; measured_at: Timestamp | null }
  presets: PresetDoc[]                                       // also inside the schema's x-ligandry
  pose: { format: 'pdbqt' | 'sdf' | 'pdb' | 'none'; collected: boolean; frame: 'receptor' | 'prediction'; note: string | null }   // dynamicbind: collected=false (DB-POSES-LOST)
  notices: Notice[]                                          // always-on facts (X-REC-RIGID, B2-NOT-DOCKING, DB-BLIND, GN-RANK, and for CellGemma CG-NOT-DOCKING and CG-RESEARCH-ONLY, plus CG-SMALL-GPU when this computer's card has under 18 GB)
  citation: { text: string; bibtex: string; url: string }; licence: string
  schema_url: string
}
interface ScoreDef { key: string; label: string; unit: string; direction: Direction; description: string; typical: Range | null; uncertainty_note: string | null }
interface PresetDoc {
  id: 'fast_triage' | 'balanced' | 'max_accuracy'; title: string
  values: Record<string, unknown>
  by_free_bonds: { max_free_bonds: number | null; values: Record<string, unknown>; warn: string | null; evidence: Evidence }[] | null   // AutoDock-GPU buckets; null elsewhere
  per_ligand_s: Range | null; evidence: Evidence; basis: string | null
  accuracy_note: string | null                               // 'mean +0.20 kcal/mol against Max accuracy' [N]
}
```
In the buckets of AutoDock-GPU, those of every preset (`fast_triage`, `balanced` and `max_accuracy`) from 16 free bonds up are `evidence: 'unverified'` (no run
measured them: Fast triage was run on drug-like molecules only, up to 15 free bonds) and every other bucket is `estimate` **[code: `plan/presets.py` `ADG_BUCKETS`]**.

Query: `refresh=1`. Files: `ligandry/engines/base.py` (`Engine.describe(prefix) -> EngineDoc`, `Engine.limits(prefix)`
reading `<prefix>/components/<id>/limits.json` written by the probe, `Engine.selftest(prefix)`), each adapter, `ligandry/runtime.py`.

### 4.17 `GET /api/engines/{id}/schema` (changed)

The JSON Schema stays a JSON Schema (`type`, `properties`, `required`, `enum`, `default`, `minimum`, `maximum`,
`exclusiveMaximum`, `title`, `items`) so today's consumers keep working. The bounds of AutoDock-GPU's and Boltz-2's parameters
are in it, and the Plan enforces them (a value outside is the blocker `E_PARAM_INVALID`, 7.2). Binding changes and additions:

- `required` no longer lists `maps_fld` for `autodock-gpu` (the platform builds the maps; defect 6.1.1 **[N]**).
- `gnina.cnn_scoring.enum` is `["none","rescore","refinement","metrorescore","metrorefine","all"]` (GN-CNN-INVALID **[N]**).
- `vina-gpu.variant` carries `x-ligandry.honoured: false` until the adapter reads it.
- `dynamicbind.no_relax` and `num_workers` carry `x-ligandry.level: 'managed'` and `visible_if: "mode != 'hts'"` (no effect in screening mode **[N]**).
- `boltz2.msa` defaults to `empty`, Boltz's own "no alignment": the ColabFold server (`api.colabfold.com`) is asked, and the protein's sequence sent to it, only when `msa` is `server`; with no setting, or an
  empty one, nothing is sent, whatever door the screen came through. The other values are the path of an alignment file. The alignment question of a Plan (`msa_server`, 2.3) is answered into this setting
  (`colabfold` is `server`, `skip` is `empty`; `own_file` has no value of its own, because the file is the setting itself), and an alignment already found for a protein is reused for `server` without
  asking the server again **[code: `engines/boltz2.py`, `plan/presets.py` `msa_of_answer`]**.
- `cellgemma` has 15 properties: `dataset` (`tahoe`, `l1000`, `emeraldbay` or `sciplex`; default `tahoe`), `concentration` (µM, default 0.5), `cell_index`, `baseline_file`, `readout` (`response_strength` or
  `signature`), `up_genes` and `down_genes` (shown for `signature`), `n_samples` (default 1, recommended 1 to 5), `temperature` (0.7), `max_new_tokens` (8192), `seed`, `precision` (`auto`, `bf16`, `8bit`, `4bit`;
  `level: 'managed'`), `max_gpu_memory_gb`, `device` (0-based) and `save_expression`. Its two presets set only `n_samples`: `balanced` one sampled answer, `max_accuracy` five, both `unverified` with no
  time estimate **[code: `engines/cellgemma.py`, `engines/annotations.py`, `plan/presets.py` `CELLGEMMA_PRESETS`]**.
- Every property carries an `x-ligandry` object; the schema root carries one too:

```ts
interface XLigandryProperty {
  label: string; help: string; unit: string | null
  level: 'basic' | 'advanced' | 'managed' | 'expert'
  group: 'Inputs' | 'Search region' | 'Search effort' | 'Scoring' | 'Protein' | 'Protein flexibility' | 'Prediction' | 'Affinity' | 'Results' | 'Hardware' | 'Reproducibility' | 'Mode' | 'Algorithm'
  recommended: Range | null; engine_default: unknown
  requires: string[]; visible_if: string | null                       // tiny expression language: "heuristics == false", "flexdist_ligand != null"
  warnings: string[]                                                  // rule ids (ADG-RUNS-LOW, GN-FLEX-PAIR, ...)
  cost_hint: { kind: 'time' | 'disk' | 'vram' | 'accuracy'; text: string; evidence: Evidence } | null
  honoured: boolean                                                   // false when the adapter ignores the value today
  index_base: 0 | 1 | null                                            // device fields
  kind: 'file' | 'device' | 'seed' | 'number' | 'choice' | 'switch' | 'text' | 'residues'   // 'file' values are ids of uploaded files, never paths
  presets?: Record<string, unknown>                                   // the value the property takes in each preset (UX_SPEC 10.7)
  option_labels?: Record<string, string> | null                       // the text of each value of a choice control
  decision?: string | null                                            // the DecisionKind the property is answered through ('msa_server')
}
interface XLigandryRoot {
  presets: PresetDoc[]
  groups: { id: string; title: string; order: number }[]
  rules: { id: string; severity: Severity; fields: string[]; text: string; fix: Fix | null }[]   // ADG-LS-HEUR, ADG-LS-NOT-DOCKING, ADG-RUNS-LOW, ADG-BUDGET-CAP, GN-FLEX-PAIR, GN-CNN-INVALID, GN-CNN-SLOW, GN-CPU-OVERSUB, GN-EXH-BOX, GN-RANK, VG-NO-OPENCL, VG-BOX, B2-CHAINS, B2-LIG-SIZE, B2-MSA-OFFLINE, DB-NO-RELAX, DB-SCORE-DIR, CG-NO-SIGNATURE, CG-NOT-DOCKING, CG-RESEARCH-ONLY, CG-SMALL-GPU (the server enforces them in POST /api/plan, which puts the blockers among them in `plan.blockers`)
  managed: string[]                                                   // properties the platform sets (maps_fld, gbest, xmloutput, opencl_binary_path, python, relax_python, output_format, precision)
}
```
Errors: 404 unknown engine. Files: each adapter's `schema()` (annotations live beside the properties in code, never in the interface).

### 4.18 `GET /api/engines/{id}/health` (changed, additive)

Existing fields stay: `ok`, `message`, `missing_libs[]`, `version` **[code]**. Added:

```ts
interface EngineHealth {
  ok: boolean; message: string; missing_libs: string[]; version: string | null
  code: 'E_LIB_MISSING' | 'E_GLIBC_TOO_OLD' | 'E_WRONG_ARCH' | 'E_DRIVER_TOO_OLD' | 'E_EXEC_FORMAT' | 'E_NOT_INSTALLED' | 'E_PROBE_TIMEOUT' | null
  decoded: { need: string | null; have: string | null; library: string | null; provided_by: string | null } | null
  cuda: { initialised: boolean | null; driver_version: string | null; runtime_version: string | null; device_count: number | null } | null
  fixes: Fix[]; raw: string | null; checked_at: Timestamp; seconds: number
}
```
A glibc, GLIBCXX or exec-format loader message is `ok: false` (today it is reported healthy **[N]**). Files: `ligandry/runtime.py` (`probe` with broadened regexes and the cudart init), `ligandry/engines/base.py`.

### 4.19 `POST /api/engines/{id}/selftest`

Body `{ probe_limits?: boolean; device?: string }` → **202** `JobRef` (`kind: 'engine.selftest'`). The job docks the
bundled test molecule against the 81-atom fragment (`tests/data/receptor_fragment.pdbqt` shipped as package data) with the
real binary (about one second **[N]**), reads the output, and with `probe_limits` runs the N and N+1 torsion and atom
probes (about 0.5 s each **[N]**). Result (`GET /api/jobs/{id}` → `result_ref` → `GET /api/engines/{id}`): the new
`selftest: SmokeTest` and, when probed, `limits` (`probe_limits` is true by default for AutoDock-GPU, the engine that has a
probe). An engine that has no self-test (Vina-GPU today) ends the job `finished`, and its `selftest.result` event carries a
`SmokeTest` with `status: 'not_run'` and the reason in `detail`; nothing is recorded (a test that does not exist is not a
test that failed), so `EngineDoc.selftest` stays as it was **[code]**. Boltz-2, DynamicBind and CellGemma cannot be run for a test: theirs checks that the PyTorch of the engine's own environment carries
kernels for this GPU, which is what their first prediction would otherwise fail on **[code: `engines/selftest.py`]**.
Errors: 404; 409 `NOT_INSTALLED`; 409 `E_LOCKED` (an install is writing the prefix).
Files: `ligandry/engines/base.py` (`selftest`), each adapter (`selftest_job()`), `ligandry/dlg.py`, new `ligandry/engines/probes.py`
(hand-built PDBQT chains with N and N+1 `BRANCH` lines and 256/257 atoms; stores `<prefix>/components/<id>/limits.json`).

### 4.20 `POST /api/engines/{id}/probe-limits`

Body `{}` → **202** `JobRef` (`kind: 'engine.probe_limits'`); result: `Limits` with `source: 'probe'` and `checked_at`
now. Errors as 4.19. For engines without a probe (GNINA, Boltz-2, DynamicBind, Vina-GPU today) the job finishes with
`Limits.source = 'unknown'` and a notice, never a guessed number.

### 4.21 `GET /api/devices`

```ts
interface DevicesDoc {
  devices: (GpuInfo & { allowed: boolean; index_for: Record<EngineId, number | null> })[]
  index_base: Record<EngineId, 0 | 1 | null>          // autodock-gpu 1, gnina 0, dynamicbind 0, boltz2 null (a count), vina-gpu null (OpenCL, chosen by the runtime) [N]
  cpu: { threads: number; affinity: number; suggested_gnina_cpu: number }   // cores / workers
  sampled_at: Timestamp
}
```
Files: `ligandry/system.py`, each adapter (`device_index_base`).

### 4.22 `GET /api/network`, `POST /api/network/test`

`GET` → `{ online: boolean | null; checked_at: Timestamp | null; work_offline: boolean; proxy: SystemDoc['proxy']; hosts: HostProbe[]; speed: PreflightDoc['network_speed'] }`
with `HostProbe = { host: string; purpose: string; ok: boolean | null; ms: number | null; status: number | null; error: string | null; code: 'E_NET_HOST' | 'E_TLS' | 'E_LOCALHOST_PROXIED' | 'E_NET_UNREACHABLE' | null }`.
The probe result is cached 60 s. `POST /api/network/test` body `{ hosts?: string[]; settings?: NetworkSettings }` (test
proposed settings before saving) → **202** `JobRef` (`kind: 'network.test'`); result: the same document. The installer's own probes (the
hosts, the 2 MB speed probe, the GitHub quota) go through the proxy and the certificate file of Settings, Network too; with none set they use the
environment, as before **[code]**.
Files: `ligandry/preflight.py` (P08), `ligandry/settings.py`.

### 4.23 `GET /api/settings`, `PUT /api/settings`

```ts
interface SettingsDoc {
  appearance: { theme: 'auto' | 'dark' | 'light'; layout: 'guided' | 'workbench'; home: 'next_step' | 'bridge'; density: 'comfortable' | 'compact'; motion: 'auto' | 'reduce'; text_size_pct: number; patterns: boolean; more_contrast: boolean; single_key_shortcuts: boolean }
  computer: { gpus_allowed: string[]; cpu_thread_limit: number; detected: { gpus: GpuInfo[]; threads: number; source: string } }
  storage: { prefix: string; data_dir: string; cache_dir: string; upload_roots: { id: string; path: string; label: string }[] }
  network: NetworkSettings
  privacy: { pdb_fetch: boolean; msa_server: boolean; update_checks: 'manual'; model_downloads: boolean; compound_lookup: boolean; sends: { feature: string; what: string }[] }   // compound_lookup (default true): a compound name, CAS number or CID may be sent to PubChem when a molecule is looked up (6.3); sends: one entry per feature that contacts a host
  advanced: { expert_controls: boolean; lan_access: boolean; port: number; background_at_login: boolean; log_level: 'info' | 'debug'; allow_server_paths: boolean }
  about: { version: string; licences_url: string; citations: object[] }
  not_applied: Record<string, string>                      // the settings that are stored and shown but that nothing in this version reads: dotted path -> one plain sentence
  updated_at: Timestamp; etag: string
}
interface NetworkSettings { proxy_url: string | null; no_proxy: string | null; ca_file: string | null; mirrors: { github: string | null; pypi: string | null; conda: string | null; python: string | null }; github_token_set: boolean; proxy_auth_set: boolean; work_offline: boolean }
```
`PUT` body: a partial `SettingsDoc` (JSON merge patch; `github_token` is accepted write-only as `network.github_token`
and never returned). Response **200** the full document. Enabling `lan_access` returns `lan_token` **once** in the
response (`{ ...SettingsDoc, lan_token: string }`). Errors: 412 on `If-Match` mismatch; 422. Policies are at
`/api/settings/policies` (section 7.9, owned by `plan.py`). Files: new `ligandry/settings.py` (`<data>/settings.json`, atomic writes).

A proxy's credentials are write-only like the token: a `PUT` may carry them in the address (`http://user:password@host:3128`),
they are taken out and kept with the other secrets, and the address comes back without them (`proxy_auth_set` says they are stored;
a blank `proxy_url` or `null` clears the proxy and its credentials). `proxy_url` must be an `http://` or `https://` address of a
proxy: a host, no path or query, a port from 1 to 65535 when one is given. Anything else is **422** `E_VALIDATION`, and its
`fields` name the rule and never quote the text.

`not_applied` is always present (an empty object when every setting has a reader). It has one entry for each setting that is stored and returned but
read by nothing in this version, by its dotted path, with one plain sentence that says so (the message catalogue's
`ui.settings.not_applied.<path, with the dots written as underscores>`): today `computer.cpu_thread_limit`, `network.mirrors.github`,
`network.mirrors.pypi`, `network.mirrors.conda`, `network.mirrors.python`, `privacy.msa_server` (the Decision of each screen decides whether a sequence is
sent), `privacy.model_downloads` and `advanced.background_at_login`. It is in the `GET` answer, in the `PUT` answer and in the settings document that a
**412** carries as `current`. The Settings page keeps the controls of those settings disabled and prints the sentence beside each (UX_SPEC 0.6, 7.4; it has no field for `network.mirrors.python`); an entry
leaves the list in the change that gives its setting a reader **[code: `settings.NOT_APPLIED`; `tests/test_fx_b9_settings.py` reads the source to keep it true]**.

Where a setting takes effect in this version **[code: `settings.APPLIED`]**: `appearance.*` and `advanced.expert_controls` are read by the interface alone, and
`privacy.update_checks` is the constant `'manual'`. The proxy (with its stored credentials, unless the host is on the `no_proxy` list), `no_proxy`, the CA file and
`work_offline` apply to the update check, to the PDB, AlphaFold, UniProt and PubChem fetches and to the installer: its downloads and probes, and the programs it
starts (4.9). Every route that opens a connection to another computer asks `ligandry/api/outbound.py` first, so the refusal is the server's and not only the page's:
Work offline on, or the Privacy switch of the feature off (`pdb_fetch`, `compound_lookup`), is **409** `E_OFFLINE` before anything is sent.
`computer.gpus_allowed` sets the `allowed` flag of `GET /api/devices`; `storage.upload_roots` are the roots of the sandboxed chooser (4.13); `advanced.lan_access`
and `advanced.allow_server_paths` are read by the session guard and the path routes, and `advanced.port` and `advanced.log_level` by `ligandry serve`.

### 4.24 `GET /api/messages`

The message catalogue, so the browser, the CLI and exports share one set of sentences (UX_SPEC 9.4). Query:
`domain=install,plan,flex,results,engines,errors,ui` (default all), `since=<version>`.
Response: `{ version: string; domains: Record<string, Record<string, MessageEntry>> }` with
`MessageEntry = { title?: string; body?: string; cause?: string; effect?: string; fixes?: { id: string; label: string }[]; one?: string; other?: string }`.
Ids are `domain.id.field` (`install.S05.title`). A field is a sentence, a list (`fixes`) or a plural entry `{ one: string; other: string }`: a count `n` of 1 picks `one`, any other value `other`. The
server renders the `title`, `cause` and `effect` of a notice the same way when it is given the count as `n` (the cause of `ADG-RUNS-LOW` and `B2-LIG-SIZE`, the title of `X-LIG-DUPLICATES`), so such a notice about one
molecule reads in the singular.
A contract test fails when the server can emit a code with no entry.
Public (no cookie), read-only, `Cache-Control: max-age=300`. Files: `ligandry/messages/*.json`, new `ligandry/messages.py`.

### 4.25 `GET /api/defaults` (2026-11-21)

Every default the server applies, with its unit, its limits and the reason it is the default, so no page holds a default of its own (UX_SPEC 4.7, law L2).
The document is **derived, not typed twice**: values and limits are read from the same Pydantic models that validate a draft (`ligandry/plan/models.py`) and
a settings patch (`ligandry/api/settings.py`) and from `settings.DEFAULTS`, so what is shown and what is enforced cannot drift apart (`tests/test_defaults.py`
proves both directions: a fresh `Draft` starts with these values, and the server refuses exactly outside these limits). Sentences come from the message
catalogue (`plan.default.<setting>.reason` and `.basis`, with the dots of the setting id written as underscores).
```ts
interface DefaultsDoc { version: 1; draft: Record<string, SettingDefault>; settings: Record<string, SettingDefault> }
interface SettingDefault {
  id: string                                  // the dotted path: `pocket.spacing` in the Draft, `network.work_offline` in the settings document
  value: number | string | boolean | string[] | null   // the default; null means unset by default (a proxy, a mirror)
  unit: string | null                         // what a control prints beside the number: 'Å', '%', 'threads'
  minimum: number | null; exclusive_minimum: boolean; maximum: number | null   // the limits the server refuses outside of
  step: number | null                         // the step a control offers
  recommended: { min: number; max: number } | null    // the band Ligandry recommends inside the limits (grid spacing 0.25 to 0.5 Å)
  options: string[] | null                    // the values of an enumeration, in the order a control lists them
  reason: string | null                       // one sentence of why this is the default
  basis: string | null                        // where the number comes from ('AutoDock 4 default'), shown on request
}
```
`draft` carries the settings of a Draft that the Plan does not describe: `pocket.spacing` (0.375 Å, above 0.05 and at most 2.0), `pocket.padding` (4.0 Å, 0 to 20),
`molecules.shape` (`keep_file_3d`), `target.ph` (7.4, 0 to 14), `target.waters`, `target.additives` (`remove`), `target.hydrogens` (`auto`),
`trust_checks.redock` and `trust_checks.controls_first` (both off). An engine's defaults are **not** here: they arrive in its schema and presets
(`x-ligandry`, 10.7). `settings` carries every leaf of the settings document (`appearance.theme`, `computer.cpu_thread_limit` (the machine's threads minus
one, computed when read), `network.mirrors.github`, `privacy.msa_server`, `privacy.compound_lookup` (on), `advanced.port`, ...). **Reset** of a settings row is `PUT /api/settings` with
`null` for that leaf (RFC 7396, 4.23): the server removes the stored value and the default of this document applies. Errors: 401. Read-only, no ETag.
Files: new `ligandry/api/defaults.py`, `tests/test_defaults.py`.

---

## 5. `ligandry/api/receptors.py`: targets, preparation choices, structure, box, pockets, redock

A **receptor** (interface word: target) is the file the user gave, what Ligandry found in it, the choices made about it,
and the prepared result with its hash. It is reusable across screens and stored under `<data>/targets/<id>/`
(`original.<ext>`, `analysis.json`, `choices.json`, `prepared/<stem>.pdbqt`, `prepared/<stem>_prepared.pdb`, `prepared/<stem>_h.pdb`).
The analysis runs in the `rdkit-meeko` environment (gemmi is in its manifest **[code]**) through a worker; the API
environment has no chemistry toolkit **[N]**.

### 5.1 `POST /api/receptors`

Two request forms:

1. `multipart/form-data` with field `file` (one file: `.pdb`, `.ent`, `.cif`, `.mmcif`, `.pdbqt`, each optionally `.gz`, whatever
   the file is named) and optional field `name`; header `X-Ligandry-Upload: 1` required (1.1). Limit 64 MB (**413** `T-TOO-BIG`):
   refused before the file is parsed when the request declares more than 64 MB plus 1 MB, and when a gzip unpacks to more than
   512 MB; a file is read one byte past the limit and no further.
2. `application/json` `{ pdb_id: string; name?: string }`: a 4-character PDB id (case-insensitive), or an AlphaFold DB id or UniProt
   accession (`P28593`, `AF-P28593-F1`, `AF-P28593-F1-model_v4`; 4 to 28 characters). Needs the internet, `privacy.pdb_fetch` on and
   Work offline off; otherwise **409** `E_OFFLINE` with the fix 'Upload the file instead' (the server refuses, not only the page, and the
   fetch uses the proxy and CA file of Settings, 4.23). A PDB id sends exactly the 4-character id to
   `https://files.rcsb.org/download/{ID}.pdb` (the entry's `.cif` only when it has no PDB file) and an AlphaFold id its canonical
   `AF-<accession>-F<n>` to `https://alphafold.ebi.ac.uk/files/AF-<accession>-F<n>-model_v4.pdb`; nothing else goes out **[code]**.
   **404** `E_NOT_FOUND` when the source has no such entry.

Response **201**: `ReceptorDoc` (5.2). Analysis is synchronous (gemmi parses the 15,000-atom Example protein well under a
second **[I]**); the response is complete.

Errors (all `T-*` codes, blockers unless noted): **415** `T-UNREADABLE` (`cause` carries `line {n}: {reason}`; also a coordinate that is NaN or infinite, and a damaged gzip),
**422** `T-EMPTY`, **422** `T-NOT-PROTEIN` (small molecule: `fixes` navigates to the Molecules step), **422** `T-NO-PROTEIN`
(nucleic acid and hetero groups only), **422** `T-CA-ONLY`, **503** `E_WORKER_UNAVAILABLE` (`rdkit-meeko` not installed;
`fixes` installs it). `T-NOH-ADDED` is an info notice, not an error.
Files: new `ligandry/prep/receptor_worker.py`, new `ligandry/targets.py`, `ligandry/seq.py`.

### 5.2 `GET /api/receptors`, `GET /api/receptors/{id}`

`GET /api/receptors` → `Page<ReceptorSummary>` (newest first; query `cursor`, `limit` (1..1000, default 200), `q`, `sort`, default
`-created_at`; `ReceptorSummary` = the identity, `source`, atom counts, `chains` and `hetero` (without sequences and centroids),
`prepared`, `prepared_state`, `pockets`, `used_by`, `status`, `open_decisions` and `residues` of a `ReceptorDoc`).
`GET /api/receptors/{id}` → `ReceptorDoc`; **404** unknown.

```ts
interface ReceptorDoc {
  id: Id; name: string; filename: string; format: 'pdb' | 'cif' | 'pdbqt'; sha256: string; size_bytes: number
  created_at: Timestamp; updated_at: Timestamp; etag: string
  source: { kind: 'upload' | 'pdb_fetch' | 'sample' | 'picker'; pdb_id: string | null }
  is_example: boolean
  atoms: number; heavy_atoms: number; hydrogens: number; hydrogens_state: 'present' | 'absent' | 'partial'   // 'present' at >= 20 % of ATOM records [code: prep/receptor.py MIN_H_FRACTION]
  models: number; model_chosen: number
  chains: {
    id: string; kind: 'protein' | 'nucleic' | 'other'; residues: number; first_resnum: number | null; last_resnum: number | null
    sequence: string                              // one-letter, observed residues (seq.pdb_chain_sequences); 'X' for unknown
    gaps: { after: number; before: number; missing: number; source?: 'numbering' | 'chain_break'; ca_distance_angstrom?: number | null }[]
    keep: boolean                                 // the current choice (default: every protein chain, and every chain that holds no polymer: an ion, a cofactor or the waters in a chain id of their own)
    atoms: number; heavy_atoms: number; ca_only: boolean
    peptide?: boolean                             // a protein chain of 30 residues or fewer
    seqres_residues?: number | null; unmodelled?: number | null
  }[]
  altlocs: { atoms: number; policy: string; near_pocket: number | null; labels: string[] }   // policy: 'highest_occupancy' or one of `labels` (the alternate-location letters of the file)
  waters: { count: number; choice: 'remove' | 'keep' | 'selected' }   // count: the waters of the file; 'selected': the ones named in choices.selected_waters
  hetero: {
    key: string                                   // '{resname}' or '{resname}:{chain}:{resnum}' when choices differ per instance
    resname: string; chain: string | null; count: number; atoms: number; centroid: Vec3 | null
    category: 'additive' | 'cofactor' | 'ion' | 'metal' | 'ligand' | 'unknown'
    role_label: string | null; role_source: 'lookup' | 'guess' | null
    default: 'remove' | null                      // additives: 'remove' (the owner-reviewed list, OD14); everything else null = a Decision
    choice: 'keep' | 'remove' | null
    decision_id: string | null                    // the hetero_group Decision while unanswered
    per_engine: { engine: EngineId; treatment: 'part_of_receptor' | 'removed_by_engine' | 'ignored_sequence_only'; text: string }[]
  }[]
  nonstandard_residues: { resname: string; count: number; mapping: string | null; choice: 'map' | 'remove' | null; decision_id: string | null }[]
  disulfides: { a: string; b: string; distance_angstrom?: number | null; source?: string | null }[]   // 'A:CYS52'
  ph: number                                       // 7.4
  ph_used: boolean                                 // false when hydrogens are present
  ph_recommended: number[]                         // the band the interface recommends
  histidines: { id: string; near_pocket: boolean | null; from_file: 'HID' | 'HIE' | 'HIP' | null; propka: 'HID' | 'HIE' | 'HIP' | null; choice: 'HID' | 'HIE' | 'HIP' | null }[]
  bounding_box: { min: Vec3; max: Vec3; center: Vec3; size: Vec3 }
  center_of_mass: Vec3
  flexibility: { treatment: 'rigid'; text: string; available: false; reason: string }   // X-REC-RIGID; a control appears only with features.receptor_flex (U14)
  notices: Notice[]                                // T-NOH-ADDED, X-REC-NONPROTEIN, X-REC-CHAINS, X-REC-GAPS, X-REC-HYDROGENS, T-WATER (counts only the waters of kept chains), and one heads_up for each histidine that binds a kept metal, as the preparation recorded it (`prepared.metal_warnings`): T-HIS-METAL-FLIP (the ring was kept from flipping away from the metal), T-HIS-METAL-CLASH (the form was set so that the metal-binding nitrogen stays unprotonated) and T-HIS-METAL-OVERRIDE (a histidine form you chose puts a hydrogen on the ring nitrogen the metal binds; the choice is kept and reported)
  decisions: Decision[]                            // hetero_group, nonstandard_residue (unanswered ones block Start through the Plan); their patches are rooted at the choices (2.3)
  prepared: PreparedReceptor | null
  prepared_state: { state: 'none' | 'running' | 'done' | 'failed' | 'stale'; text: string | null; error: string | null; job_id: Id | null }   // 'stale': the choices changed after the preparation (`prepared` is then null)
  pockets: SavedPocket[]
  references: { reference_file_id: Id; atoms: number; extent: Vec3; centroid: Vec3; format: string; filename: string; sha256: string }[]   // 5.6
  redock?: RedockResult | null                     // the last trust check (5.9)
  used_by: { run_id: Id; name: string; status: string | null }[]
  prepare_job: JobRef | null                       // while preparation runs
  status: 'analysing' | 'ready' | 'needs_you' | 'blocked' | 'error'; open_decisions: number; residues: number
  analysis?: object | null                         // the full analysis report the fields above are derived from; analysis.waters.by_chain counts the waters of each chain
  choices?: object | null                          // the stored choices (the shape of 5.3, plus answered_at)
  analysis_backend?: string | null; gzipped?: boolean
  created: number                                  // epoch seconds, the legacy sibling of created_at
}
interface PreparedReceptor {
  at: Timestamp; sha256: string; options_hash: string           // choices + pH + tool versions
  actions: string[]                                             // final copy: 'removed 312 waters and 4 additives', 'kept FAD x2, NDP x2', 'kept your hydrogens'
  hydrogens: 'kept' | 'added'; ph: number | null; tool_versions: { pdb2pqr: string | null; propka: string | null; meeko: string }
  atoms: number; atom_types: string[]
  files: { pdbqt: string; pdb: string; pdb_h: string | null }   // URLs under /api/receptors/{id}/structure?view=...
  kept_hetero_verified: boolean                                 // features.receptor_keep_hetero; false shows the 'Not verified' chip
  log_tail: string[]
  text: string                                                  // the 'What we changed' sentence: what was removed and kept, non-standard residues treated as another ('treated SEP x1 as SER (dropped 4 extra atoms)'), chains renamed or renumbered to fit the PDB format, hydrogens added or kept, the histidine forms set and the ones that could not be
  polar_hydrogens?: number; histidines_applied?: Record<string, 'HID' | 'HIE' | 'HIP'>   // the forms that took effect
  seconds?: number | null; evidence?: Evidence                  // evidence defaults to 'measured_here'
}
interface SavedPocket { id: Id; name: string; box: BoxDoc; created_at: Timestamp }
```

### 5.3 `PATCH /api/receptors/{id}`

Choices (JSON merge patch; `If-Match: <etag>` required, **412** on mismatch with `current: ReceptorDoc`):
```ts
interface ReceptorChoices {
  name?: string
  chains?: string[]                            // ids to keep; at least one protein chain (422 `T-CHAINS-NONE` otherwise; `T-CHAIN-UNKNOWN` for an id the file lacks)
  model?: number                               // 1 to the file's model count (422 `T-MODEL`)
  altloc?: string                              // 'highest_occupancy' or one of altlocs.labels (422 `T-ALTLOC-UNKNOWN`)
  waters?: 'remove' | 'keep' | 'selected'      // 422 `T-WATER-CHOICE` for another word
  selected_waters?: string[]                   // the waters kept when waters is 'selected', as 'HOH:A:70' or 'A:70' (422 `T-WATER-UNKNOWN` for one the file lacks; checked only when the analysis lists every water)
  additives?: Record<string, 'keep' | 'remove'>   // the Keep switch of an additive group (default remove)
  hetero?: Record<string, 'keep' | 'remove'>   // by hetero key; answers the hetero_group Decision for that group (422 `T-GROUP-UNKNOWN`, `T-GROUP-CHOICE`)
  nonstandard?: Record<string, string>         // 'map' (or the residue name it maps to) or 'remove' (422 `T-RESIDUE-UNKNOWN`, `T-RESIDUE-CHOICE`)
  ph?: number                                  // 0..14 accepted (422 `T-PH` outside); recommended band comes from the engine description, not from here
  histidines?: Record<string, 'HID' | 'HIE' | 'HIP' | null>   // null forgets the choice (422 `T-HIS-UNKNOWN`, `T-HIS-STATE`)
}
```
Response **200** `ReceptorDoc` (choices applied; `prepared` becomes `null` and `prepared_state.state` `'stale'` when a choice changed the
preparation input; decisions re-evaluated). Errors: 404; 412; 422 (`fields` names the key; the `T-*` codes above); 409 `REFERENCED` when
the receptor is used by a started run and the patch would change the prepared file (reuse requires a new target: `fixes` offers
'Duplicate target'). The answer to a receptor Decision is this patch (2.3). A patch may keep more than 62 chains, but the PDB text format
names a chain with one of 62 characters, so any step that cleans the structure (the cleaned view of 5.4, 5.5, 5.12) then answers
**422** `T-CHAINS-TOO-MANY` until chains are deselected.
Files: `ligandry/targets.py`.

### 5.4 `GET /api/receptors/{id}/structure`

Query: `view=original|cleaned|prepared` (default `cleaned`: the chosen model and chains, waters and removed groups
dropped, altlocs resolved; `prepared` = the Meeko PDBQT or the prepared PDB), `format=pdb|cif|pdbqt` (default `pdb`;
`pdbqt` only for `view=prepared`), `download=1` for an attachment (`which=` is the legacy name of `view=`). Response **200** `chemical/x-pdb`, `chemical/x-mmcif`
or `chemical/x-pdbqt` with headers `X-Ligandry-Sha256`, `X-Ligandry-View`. Errors: 404; 409 `NOT_PREPARED` for
`view=prepared` before preparation (`fixes`: prepare), `E_TARGET_NOT_ANALYSED`; 422 `T-CHAINS-TOO-MANY` (5.3); 503 `E_WORKER_UNAVAILABLE`
(mmCIF output needs the `rdkit-meeko` environment). The cleaned structure is what the viewer loads (Mol* reads PDB and mmCIF; PDBQT only behind 'Show raw file' **[V in UX_SPEC 6.5]**).

### 5.5 `POST /api/receptors/{id}/prepare`

Body `{ force?: boolean }` (optional) → **202** `JobRef` (`kind: 'receptor.prepare'`), or **200** `ReceptorDoc` when `prepared` is
current for the choices (`options_hash` equal) and `force` is false, or when `?wait=1` ran the preparation inside the request. The job runs the cleaning worker, then
PDB2PQR/PROPKA only when `hydrogens_state` is not `present` (`prep/receptor.py` rule), then Meeko
(`mk_prepare_receptor.py` with `--default_altloc`, `-d` for deleted residues, `-n` for histidine templates **[N: options exist]**).
Errors: 404; 409 `DECISIONS_OPEN` (a hetero group or non-standard residue has no choice; `error.subject` lists the
decision ids and `current.decisions` the Decisions: preparation never applies a default), or the blocker the analysis found;
409 `REFERENCED` for `force: true` while a started screen uses the prepared protein (`current.used_by` names the screens: its files are what
those screens recorded); 422 `T-CHAINS-TOO-MANY` (5.3); 503 `E_WORKER_UNAVAILABLE`. A preparation that finishes after the choices changed again is
stored `stale`, never as current.
Result: the job's `result_ref` is the receptor; `ReceptorDoc.prepared` is filled. Failure: `job.error` with the tool's tail in `raw`.
Files: `ligandry/prep/receptor.py` (`prepare_receptor` extended with the choices), `ligandry/prep/tools.py`.

### 5.6 `POST /api/receptors/{id}/box/suggest`, `POST /api/receptors/{id}/reference`

Produces a box from one of the six ways (UX_SPEC 4.2). Pure.
```ts
interface BoxSuggestIn {
  mode: 'ligand' | 'residues' | 'pocket' | 'reference_file' | 'blind'
  hetero_key?: string                           // mode ligand
  residues?: string[]                           // mode residues: 'A:461', 'B:466', 'A:461A' (chain:resnum[icode], below)
  pocket_id?: Id                                // mode pocket (from 5.8, or a `p2rank-...` id from 5.8a)
  reference_file_id?: Id                        // mode reference_file: an uploaded SDF/PDB/MOL2 (POST /api/receptors/{id}/reference)
  padding?: number                              // default 4.0 Å (GNINA autobox_add default [N]); 0 to 20
  cube?: boolean                                // default false
  spacing?: number                              // default 0.375 Å, for the snapped size and points; above 0.05, at most 2.0
  engines?: EngineId[]                          // the engines the returned check is made for
}
```
`mode` also accepts `reference` as a legacy spelling of `reference_file`, and the request still takes the legacy names `group` (for
`hetero_key`), `chain`, `resseq`, `pocket_rank` (a pocket's rank instead of its id) and `reference` (the file inline).
A residue reference names one residue as the structure does, `chain:number` and its insertion code when it has one: `A:461` is residue 461 with no insertion code (not 461A or 461B) and `A:461A` is the
residue inserted after it, so an id the server returns (`A:THR461A`) selects exactly the residue it names when it comes back (box/check takes the `selection` of box/suggest). A range (`A:460-462`) takes every
residue numbered in it, insertion codes included; a code at its end (`A:460-461A`) stops the last number at that code (none, then A); a range written backwards with a code (`A:462-460B`) is refused with
`BOX-PICK-TEXT`, because the code would belong to the wrong end, and one written backwards without a code is read the other way round **[code: `pocket.parse_residue_selection`]**.
Response **200**: `{ box: BoxDoc; rationale: string; residues_inside: { count: number; names: string[] }; reference: { kind: string; atoms: number; extent: Vec3; reference_file_id?: Id } | null; check: BoxCheckDoc; mode: string; selection?: string[]; selection_atoms?: number; evidence: string; pocket?: object | null }`
(`selection`: the residues or group the box was built around).
Errors: 404; 422 with the code of what was wrong: `BOX-GROUP` (no molecule named, or none by that name in the structure), `BOX-PICK-TEXT`,
`BOX-PICK-EMPTY`, `BOX-PICK-MISSING` (the residues), `BOX-NO-POCKET` (no such pocket, or the scan found none), `BOX-REF-EMPTY`,
`BOX-REF-UNREADABLE` (the reference), `BOX-PADDING`, `BOX-MODE`, `BOX-NO-PROTEIN` **[code]**.
`POST /api/receptors/{id}/reference` (multipart `file`, `X-Ligandry-Upload: 1`) stores a reference molecule file in the
target's frame and returns `{ reference_file_id: Id; atoms: number; extent: Vec3; centroid: Vec3; format: string; filename: string; sha256: string }`
(**415** unreadable; **413** `E_TOO_LARGE` above 16 MB, before the file is read). It also serves as GNINA's `autobox_ligand` and the redock reference.
Files: `ligandry/targets.py`, `ligandry/prep/receptor_worker.py`, `ligandry/prep/grid.py` (`GridSpec.from_box`).

### 5.7 `POST /api/receptors/{id}/box/check`

Validates a box against the structure, the selected engines and, optionally, a molecule set. Pure; the server's
thresholds come from the engine descriptions (L2).
```ts
interface BoxCheckIn { box: BoxIn; spacing?: number; engines?: EngineId[]; library_id?: Id; reference_file_id?: Id; residues?: string[]
                       picked_group?: string; longest_molecule_angstrom?: number }   // box may be sent as the legacy `center` and `size`, residues as the text `picked_residues`, the reference inline as `reference`
interface BoxCheckDoc {
  box: BoxDoc
  readout: string; valid: boolean                          // the sentence the page prints, and whether no check blocks
  histidines_inside?: string[]; picked_inside_fraction?: number | null; reference_inside_fraction?: number | null; blocked_engines?: string[]
  checks: Notice[]                 // BOX-REF-IN, BOX-BURIED, BOX-CENTRE, ADG-BOX-SMALL (needs library_id), ADG-BOX-BIG, ADG-BOX-MAX, VG-BOX, ADG-SPACING, each with severity and the limit values in `values`
  residues_inside: { count: number; names: string[] }     // names capped at 400
  buried_fraction: number | null                           // fraction of box volume within 4 Å of protein atoms [I: threshold 15 % proposed, to be calibrated]
  per_engine: Record<EngineId, { status: 'ok' | 'warn' | 'blocked' | 'ignores_box'; notice_ids: string[]; limit: { max_points: number | null; max_edge_A: number | null } }>
  cost: { maps_bytes: number; autogrid_seconds: Range | null; evidence: Evidence; basis: string; cached: boolean; cache_key: string | null; receptor_atoms: number }
  longest_molecule: { name: string; length_A: number } | null   // when library_id was given (descriptors from the chem worker)
}
```
Errors: 404; 422 (`size` not three positive numbers: the API accepted `[-5, 0, 1e6]` today **[N]**; this endpoint and
`POST /api/plan` refuse it with `fields`, `BOX-SIZE`; so is a number that is not finite, or a centre beyond 100,000 Å, `E_VALIDATION`).
Files: `ligandry/prep/grid.py`, `ligandry/engines/base.py` (`limits`, `describe`), `ligandry/prep/receptor_worker.py`.

### 5.8 `POST /api/receptors/{id}/pockets`, `GET /api/receptors/{id}/pockets`

Geometric cavity scan (feature `pocket_scan`, P1; labelled `Not verified` in the response until a validation exists).
Body `{ max_pockets?: number }` (1 to 20, default 5; optional) → **202** `JobRef` (`kind: 'receptor.pockets'`), or **200** with the same document as `GET`
when `?wait=1` ran the scan inside the request. Result (`GET /api/receptors/{id}/pockets`; before any scan: no pockets, `scanned: false`, `at: null`):
```ts
{ pockets: { id: Id; rank: number; center: Vec3; size: Vec3; volume_A3: number; residues: string[]; score: number; method: string; verified: false; note: string; extent: Vec3; profile?: object | null }[]; method: string; seconds: number; at: Timestamp | null
  scanned: boolean; evidence?: 'unverified'; note?: string }
```
While the feature is false: **501** `E_NOT_AVAILABLE`. Files: new `ligandry/prep/pockets.py` (a grid-based buriedness scan in the chem worker; method name recorded in `method`).

### 5.8a `GET /api/receptors/{id}/pockets/p2rank`, `POST /api/receptors/{id}/pockets/p2rank`

The optional local P2Rank predictor (component `p2rank`, a CPU program) run on the protein coordinates of the cleaned structure only. Synchronous:
`POST` runs it (at most five minutes; a prediction for the same choices is returned from the cache) and `GET` reports availability and what was
predicted for this exact preparation of the target. Both answer **200**:
```ts
{ available: boolean; scanned: boolean; method: string; pockets: { id: string; rank: number; center: Vec3; residues: string[]; surface_atoms: number; probability: number; method: string }[] }
```
(`available`: the component is installed; `id` is `p2rank-<key>-<rank>` and can be sent as `pocket_id` to 5.6; `residues` carry the file's own chain ids and numbers;
`probability` is P2Rank's, 0 to 1; `method` is 'P2Rank 2.5.1'). Errors: 404; 422 `P2RANK-PREDICTION` (the component is not installed, the structure
has no protein coordinates, the predictor failed or exceeded five minutes). The predictions are forgotten when a cleaning choice changes.

### 5.9 `POST /api/receptors/{id}/redock`, `GET /api/receptors/{id}/redock`

`GET /api/receptors/{id}/redock` answers **200** the latest result of the check below (the same `RedockResult` the job produced, also in
`ReceptorDoc.redock`), or **404** `E_NOT_FOUND` when none has run on this target yet.

The trust check (feature `redock_check`, P1): re-dock a molecule already in the structure and report the RMSD.
Body `{ hetero_key?: string; reference_file_id?: Id; box: BoxIn; engine?: 'autodock-gpu'; preset?: 'balanced' | 'fast_triage'; maps_fld?: string; retype_na?: boolean }` →
**202** `JobRef` (`kind: 'receptor.redock'`). Result: `{ run_id: Id; pose_id: string; rmsd_A: Figure; threshold_A: { value: number; source: string }; pass: boolean | null; seconds: number; engine: EngineId; sentence: string; ... }`
with the fields of the two recoveries below.
The check is a normal, hidden one-molecule run (same code path, `is_trust_check: true` on the run); `pass` is null when
the engine failed. `maps_fld` docks into supplied AutoGrid maps (for example AutoDock4Zn maps that carry TZ pseudo-atoms) instead of maps built from the structure: an
absolute path, validated against `box` (**422** `E_SUPPLIED_MAPS`), refused with **403** `E_SERVER_PATHS_OFF` when Settings do not allow server paths; the result carries its
`maps_sha256`. `retype_na: true` retypes the reference's tertiary-amine and sulfonamide nitrogens from NA to N before docking (a diagnostic; `retyped` says it was done).
Errors: 404; 409 `NOT_INSTALLED` (engine); 422 no reference. Files: `ligandry/runner.py`, `ligandry/plan/planner.py`, `ligandry/prep/chem_worker.py` (symmetry-corrected RMSD), `ligandry/redock.py`.

**Two recoveries, not one number.** `rmsd_A` and `pass` are the **top-ranked** pose's (the pose the engine ranks first) and `pass` also needs the metal criterion below when it
applies; `pass_rmsd` is the RMSD verdict alone. The result adds
```ts
{ pass_rmsd: boolean | null
  top_ranked: Recovery | null; best_sampled: Recovery | null    // the lowest-RMSD pose of the whole pool (every run of the DLG); both with the RMSD as a Figure
  first_pass: { rank: number; run: number; energy_kcal_mol: number | null; rmsd_A: number; gap_kcal_mol: number | null } | null   // the first pose by energy that recovers the reference, and how far above rank 1 it is
  pool: { poses: number; measured: number; within_gate: number; metal_coordinated: number | null
          na_tz_near: number | null; na_tz_near_share: number | null; na_tz_captured: number | null }
  metal: { applicable: boolean; needed: number; reach_A: number; metal_atoms: number; criterion: string; reference: MetalCoordination | null } | null
  na_tz: { tz_atoms: number; capture_A: number; near_A: number; top_captured: boolean; top: NaTzPose | null } | null
  cause: 'na_tz_capture' | 'no_metal_coordination' | 'scoring' | 'sampling' | null
  maps_sha256: string | null; retyped: boolean }
type Recovery = { run: number; energy_kcal_mol: number | null; energy_rank: number | null; rmsd_A: Figure; pass_rmsd: boolean | null; pass: boolean | null
                  metal: MetalCoordination | null; na_tz: NaTzPose | null }
type MetalCoordination = { coordinated: boolean; n_oxygens: number; closest_A: number[]; metal_distance_A: number | null }
type NaTzPose = { min_distance_A: number | null; atom: number | null; n_na: number; captured: boolean; near: boolean }
```
*The metal criterion* applies when the structure holds a metal that the reference itself coordinates: **two oxygens within 2.6 Å of the metal** (a monodentate reference is held to one;
a metal the reference does not touch adds nothing). A pose has recovered the reference when it is within the 2.0 Å gate **and** meets it. `cause` names why a failed check failed
when the numbers show it: `na_tz_capture` (the top-ranked pose has an atom typed NA within 1.0 Å of a TZ pseudo-atom, see 5.9a), `no_metal_coordination` (in the gate, metal not
coordinated), `scoring` (a pose of the pool recovers the reference but is not ranked first: `first_pass` says where), `sampling` (none does). Retyping removes the capture and does
not by itself make the top-ranked pose right: the sentence says so and never offers the retype as a rescue.

### 5.9a The AutoDock4Zn NA-TZ artefact (`ligandry/natz.py`)

AutoDock4Zn's grid parameters carry `nbp_r_eps 0.25 23.2135 12 6 NA TZ` (about -3.9 kcal/mol per atom at its optimum with AutoDock's 0.1662 weight) against `nbp_r_eps 2.1 3.8453 12 6 OA Zn`
(about -0.64 kcal/mol), so a nitrogen typed `NA` on a TZ pseudo-atom beats an oxygen that coordinates the zinc. Meeko types aromatic ring nitrogens, tertiary-amine nitrogens and sulfonamide
nitrogens `NA`. Three places carry the guard, none of which retypes anything the person did not choose:

- **Planning.** When an AutoDock engine has supplied maps that carry TZ atoms (read from the maps' own parameter file: `receptor_types` with TZ and the `NA TZ` pair, then the receptor PDBQT the
  field names) and a prepared molecule has atoms typed NA, the Plan carries the notice `ADG-NA-TZ` (`heads_up`) and `plan.na_tz` (below). The notice offers `apply` fixes that patch
  `molecules.retype_rule = "recommended"` (fix `retype_na`) or `molecules.retype.<name> = [serial, ...]` (fix `retype_na:<name>`). `molecules.retype` (molecule name to PDBQT atom serials) and `molecules.retype_rule` are the draft's answer;
  the Plan resolves them, lists them (`ADG-NA-TZ-RETYPED`, `info`), seals their SHA-256 in `reproducibility.hashes.na_tz_retype` and names them in the Methods text. A serial that is not an NA atom of the
  prepared file is the blocker `E_NA_RETYPE_STALE`; maps with no map for type N make the retype the blocker `E_NA_RETYPE_NO_MAP`. `ADG-NA-TZ-RETYPED` and `E_NA_RETYPE_NO_MAP` offer the fix
  `retype_clear` (each answered molecule's atoms set to `[]` and the rule to `null`), `E_NA_RETYPE_NO_MAP` also the `navigate` fix `maps` (to `/screens/new/engines`), and `E_NA_RETYPE_STALE` offers
  `retype_stale:<name>` for each stale molecule (its atoms without the stale serials). The runner applies the retype to a copy of each molecule's PDBQT
  (`<run>/prep/retyped/`, with `retype.json`, and `meta.retype` in the run), and a serial that does not fit fails that molecule with `RETYPE_MISMATCH` instead of retyping another atom.
- **Results.** A result of such a run keeps `na_tz` (`{ tz_atoms; pool; pool_near; pool_captured; na_atoms; top_run; top: NaTzPose | null; retyped: number[]; capture_A: 1.0; near_A: 2.6 }`). A top pose with an
  NA atom within 1.0 Å of a TZ gets the row flag and notice `ADG-NA-TZ-CAPTURE`; `GET /api/runs/{id}/results/summary` carries `na_tz: { measured; with_na; top_captured; captured: string[];
  pool_poses; pool_near; retyped_molecules; capture_A; near_A; text }` (the number of poses of the pool with an NA atom within 2.6 Å of a TZ), `report.html` a callout, and
  `GET /api/runs/{id}/results/{ligand}/poses` an `na_tz` on every pose with an NA atom and on the engine entry. A run made before this check is measured on the fly when it has at most 100 results.
- **Redock.** 5.9: top-ranked and best-sampled recovery, the first passing rank, the metal criterion and the capture share, with `cause`.

Apart from the retype, an AutoDock engine that would score a kept zinc as a plain ion (it has no term for how a metal is coordinated) raises the Decision `metal_model:<engine>` when a
zinc lies in or within 3 Å of the box and no TZ atoms are in play: when Ligandry builds the maps, and also when the person supplied maps built without the AutoDock4Zn model (the question
says which). Its options are `leave_engine_out` (recommended; its patch switches the engine off in the draft, `replace /engines/<i>/use` with `false`, and it is **not** recorded as an answer:
it takes effect when the draft says so) and `dock_plain_ion` (recorded, and named in the Methods text and in a standing notice). No Policy can answer it (7.9). A receptor that carries
TZ atoms with no supplied maps is the blocker `E_ZINC_MAPS_REQUIRED`.

`plan.na_tz`: `{ engines: EngineId[]; zinc_model: { source; receptor; gpf; tz_atoms; na_tz: { r_A; epsilon_kcal_mol; well_kcal_mol } | null; oxygen_zn: ... | null }; checked; total; with_na; atoms;
molecules: { ligand: string; atoms: { serial; name; kind: 'sulfonamide' | 'tertiary_amine' | 'aromatic_ring' | 'imine_like' | 'nitrile' | 'other'; label; neighbours: string[]; recommended: boolean; retype: boolean }[] }[];
truncated: boolean; maps_have_n: boolean | null; retype: { molecules; atoms; rule: 'recommended' | null; sha256: string | null; entries: { ligand: string; atoms: number[] }[] } }`, present only when the check applies.

### 5.10 `DELETE /api/receptors/{id}`

Response **200** `{ ok: true; freed_bytes: number }`. Errors: 404; **409** `REFERENCED` with `error.subject` and
`current: { used_by: {run_id, name}[] }` (AC-LISTS-01: refuses while a screen references it and names the screens).

### 5.11 `POST /api/receptors/{id}/pockets/save`, `DELETE /api/receptors/{id}/pockets/{pocket_id}`

Save a named box for reuse: body `{ name: string; box: BoxIn; spacing?: number; source?: BoxDoc['source']['way']; note?: string }` (`name` 1 to 80 characters)
→ **201** `SavedPocket`. Delete → `{ ok: true }`.
Errors: 404; 422 duplicate name; 422 `BOX-SIZE` when an edge is outside 8 to 120 Å (a saved box must be one a screen can use).

### 5.12 `POST /api/receptors/{id}/variants`

Materialises and caches a water-treatment variant of the protein, which is what a campaign docks against once per treatment (8.16).
Body `{ waters?: 'remove' | 'keep' | 'selected'; selected_waters?: string[]; prepare_pdbqt?: boolean }` (defaults: `remove`, `[]`, true).
Response **200**:
```ts
{ target_id: Id; variant_id: string; waters: 'remove' | 'keep' | 'selected'; selected_waters?: string[]; waters_kept: number; waters_removed: number; has_pdbqt: boolean; cached: boolean }
```
A variant is keyed on the file, the cleaning choices with the water treatment and, for a protein that is prepared, the pH and the histidine forms:
changing either makes a new variant (`variant_id` changes), and a variant that is asked for again is `cached`. With `prepare_pdbqt` the protein
must be preparable the way 5.5 needs it. Errors: 404; 409 `DECISIONS_OPEN` (`prepare_pdbqt` is true and a group has no Keep or Remove answer yet;
`current.decisions` names them) or the blocker the analysis found; 422; 422 `T-CHAINS-TOO-MANY` (5.3); 500 `E_PREPARE_FAILED` (the preparation tools failed, their words in `error.cause`;
no variant without its PDBQT is made); 503 `E_WORKER_UNAVAILABLE` (`prepare_pdbqt` is true and `rdkit-meeko` is not installed; `fixes` installs it).
Files: `ligandry/targets.py`.

---

## 6. `ligandry/api/libraries.py` (existing module; changes): molecule sets

The existing endpoints keep every field and behaviour the tests assert **[code]**: `POST /api/libraries` (multipart
`files`, repeatable) answering **201** with the summary (`id`, `name`, `created`, `total`, `molecule_class`, `formats`,
`errors`, `n_errors`, `preview`), `POST /api/libraries/paths`, `POST /api/libraries/kmers` (plus `total_generated`,
`duplicates_removed`, `length_distribution`), `GET /api/libraries`, `GET /api/libraries/{id}?offset&limit`,
`DELETE /api/libraries/{id}`; 400 for an unsafe archive, 422 for nothing readable, 404 for unknown or malformed ids.

### 6.1 `POST /api/libraries` (changed, additive)

- Accepts `.csv` (and `.csv.gz`), `.smi.gz`, `.sdf.gz`, `.txt.gz` in addition to today's formats (feature `csv_gz_intake`;
  both are refused today **[N]**). A CSV whose structure column cannot be inferred (`smiles`, `SMILES`, `canonical_smiles`,
  `isomeric_smiles`, `smi` **[D: the inferred names]**) is accepted with `needs_mapping` set; the set stays empty until
  `POST /api/libraries/{id}/mapping` (6.3).
- Form fields added: `name` (optional), `mapping` (optional JSON `{ file: string; smiles_column: string; name_column: string | null }[]`).
- Every SMILES is validated at intake by the chem worker (today an invalid SMILES is accepted and fails later **[N]**).
  Invalid lines become problems with their line number; salts (multi-fragment entries) become a **choice**, never a silent cut: a Plan that
  uses a set holds a selected salt that has no `salt_choice` open as the Decision `salts` (2.3, 7.2).
- A file whose format cannot be told is a problem with the code `UNKNOWN_FORMAT`. Its text says what was seen ("the first line does not
  look like SMILES, SDF, MOL2, FASTA, PDB or PDBQT") and quotes no byte of the file: the upload's 422, the set's `errors`, the problems
  list and its CSV name the file and never print its content **[code: `library.detect_format`]**.
- Names that collapse after file-safe renaming (`[^A-Za-z0-9_.-]` becomes `_` **[code: runner.sanitize_ligand_names]**)
  are reported as `name_collisions` and the set cannot be used in a Plan until resolved (`PATCH .../ligands/{name}`).
- A molecule's name is all of the name its file gives it (a SMILES title, a name column, an SD title), made file-safe: runs of
  other characters become one `_` and the name is cut at 120 characters, so `Quercetin 3-glucoside` and `Quercetin 3-rhamnoside`
  stay two molecules (`LigandRow.name_as_given` keeps what was written). A FASTA record is named by the first word of its header,
  up to any `;`. A name that repeats an earlier one gets `__2`, `__3`.
- An uploaded part is stored under the last component of the name the client sent (a control character becomes `_`; an empty
  name, `.` and `..` become `upload`). A part whose name is taken, by an earlier part of the request or by a file the set
  already holds, is stored as `a__2.smi`, `a__3.smi`, and `source.renamed` of the set maps each stored name to the name sent;
  no part replaces another, and nothing stays behind when one part fails.
- A PDBQT file with several models is a docking result, not a prepared molecule: it is not read, and its problem has the code
  `MULTIPLE_MODELS` ("the file holds several models"); add one prepared molecule per file.
- Supplied PDBQT files are read back at intake (`BRANCH`, `TORSDOF`, atom count and types, `REMARK SMILES`) and flagged
  (`RIGID_BODY` when 0 `BRANCH` with candidate bonds known, else `SUPPLIED_FILE_UNAUDITED`) (I7).
- `funnel.duplicates` counts entries that repeat an earlier one, which is then kept (`ligands[].duplicate_of`). Entries that
  Ligandry prepares itself (SMILES, peptide sequences, structure files) repeat each other by canonical structure or sequence.
  A supplied PDBQT is docked as it is, so its content is the molecule (atom types, charges, coordinates and the torsion
  tree; line endings and trailing blanks aside): such files repeat only a file with the same content, never a file that
  merely shares its structure, and never an entry of another kind **[code: libstore.pdbqt_fingerprint]**. A Plan that
  uses the set carries the heads-up `X-LIG-DUPLICATES` (subject: the set; `count`; `ligands`: the first 50 names;
  `cause`: the first eight entries, each with the entry it repeats and why) so a left-out entry is never silent. The set
  records the rule that marked its repeats (`duplicates_rule`, 2 today); a set made before files were compared by content
  carries none and keeps its structure-only marks until files are added to it, and its heads-up says that its prepared
  files were matched by structure, not by content.
- Large uploads: the response is still **201** with the summary; validation, descriptors and depiction coordinates run
  as a job (`validation: JobRef`); `funnel.valid` and `funnel.unique` are `null` until it finishes. Below 2,000
  molecules the server completes validation before answering **[D]**.

Added response fields (the summary of today plus):
```ts
interface LibrarySummary {
  // existing: id, name, created, total, molecule_class, formats, errors, n_errors, preview
  created_at: Timestamp; sha256: string                      // sha256 over the staged content, the set's identity for Records
  files: { name: string; format: string; read: number; problems: number; bytes: number }[]
  funnel: { read: number; valid: number | null; unique: number | null; selected: number | null; problems: number; duplicates: number | null; salts: number }
  validation: JobRef | null
  validator: 'rdkit' | 'syntax' | 'pending'      // who checked the rows: 'pending' for any check that is not done (running, cancelled, failed, or stopped with the server), with null funnel counts; `POST .../validate` (6.3) runs what was never checked
  needs_mapping: { file: string; columns: string[]; suggested: { smiles: string | null; name: string | null } }[]
  name_collisions: { safe: string; names: string[] }[]
  supplied_pdbqt: { count: number; zero_free_bonds: number; with_remark_smiles: number } | null   // the intake banner (UX_SPEC 4.3)
  descriptors_ready: boolean
  used_by: { run_id: Id; name: string; status?: string | null }[]
  is_example: boolean
  derived_from?: { library_id: Id; kind: string; seed: number | null } | null   // a subset (6.3)
  selection?: SelectionDoc | null                 // what a Plan will use (6.3)
  source?: object                                 // where the set came from: { kind: 'upload', files, renamed? } and the like
}
```
Errors: existing ones unchanged; **413** `E_UPLOAD_TOO_LARGE` (limit 2 GB per request, also for a body that declares no length and is
counted as it is read; a larger set is uploaded in parts through `POST /api/libraries/{id}/files`, 6.3); **422** `E_NO_MOLECULES`
(nothing readable, including when the structure check rejects every row); **503** `E_WORKER_UNAVAILABLE` for validation (the set is still created;
`validation` carries the error and `funnel.valid` stays null). A check that was cancelled, failed or stopped with the server leaves
`validator: 'pending'`; it is run again by `POST /api/libraries/{id}/validate` (6.3).
Files: `ligandry/library.py` (`EXTENSIONS` gains `csv`; gzip transparent read; `read_csv`), new `ligandry/prep/chem_worker.py`,
new `ligandry/librarystore.py` (SQLite `ligands` table per set; `library.json` kept as an export of the same data for
compatibility with `load_ligands` **[code]**).

### 6.2 `GET /api/libraries/{id}` (changed, additive)

- `offset`/`limit` keep working exactly as today (`limit` clamped to 1..1000, default 100). New query: `cursor`, `sort`, `filter`,
  `q`, `fields`, `selection=all|selected|controls|problems`. When any of those is present the response is `Page<LigandRow>`
  (`limit` then defaults to 200); otherwise the legacy envelope (`...summary, offset, limit, ligands: LigandRow[], next_cursor: string | null,
  applied: { sort: 'seq'; filter: ''; q: '' }`). `next_cursor` continues right after the window in the plain view (by `seq`; null when the window
  reaches the end of the set, whatever the `offset`), so `limit` alone pages a set of any size: `?cursor=<next_cursor>&limit=N` answers the next
  `Page<LigandRow>`, and a cursor of this view is refused (**422** `E_CURSOR`) under another sort **[code]**.
- `LigandRow` keeps `name`, `smiles`, `sequence`, `files`, `is_3d` **[code]** and adds:
```ts
interface LigandRow {
  name: string; smiles: string | null; sequence: string | null; files: Record<string, string>; is_3d: boolean | null
  // added
  canonical_smiles: string | null                 // from the worker, also for SDF/MOL2 inputs
  source: { file: string; line: number | null; record: number | null; format: string }
  descriptors: { mw: number; heavy_atoms: number; atoms: number; rotatable_bonds_rdkit: number; hbd: number; hba: number; logp: number; charge: number; formula: string; longest_A: number | null } | null
  role: 'control_binder' | 'control_nonbinder' | null; tags: string[]
  selected: boolean
  prechecks: { code: 'NO_STRUCTURE' | 'SUPPLIED_PDBQT' | 'TOO_MANY_ATOMS' | 'ELEMENT' | 'ATOMTYPE_NO_MAP' | 'IONISABLE_DRAWN_NEUTRAL' | 'SALT' | 'NAME_COLLISION' | 'INVALID'; engine: EngineId | null; text: string; values: Record<string, string | number> }[]
  supplied: { format: 'pdbqt'; free: number; torsdof: number | null; atoms: number; atom_types: string[]; remark_smiles: string | null; candidate_bonds: number | null; flags: AuditFlagCode[] } | null
  shape: { kind: '3d_from_file' | 'will_be_built' | 'prepared_elsewhere' | 'none'; method: string | null; seed: number | null }
  thumbnail_ready: boolean
  name_as_given: string | null                    // the name as the file wrote it, when the stored name differs (6.1)
  duplicate_of: string | null                     // the earlier entry this one repeats; the repeat is kept, and unselected
  salt_choice: 'largest' | 'reject' | null        // the answer to the SALT check, 6.3 (null: not asked or not answered)
  provenance?: { source: string; start: number; end: number; length: number } | null   // peptide pieces: the protein and the window they come from
}
```
`descriptors.state` is `'done' | 'estimated' | 'pending' | 'unavailable' | 'failed'` (default `done`) and a peptide piece's
`descriptors.charge_ph7` is the estimate of `ligandry/peptides.py`.
Errors: 404; 422 `E_CURSOR`. Files: `ligandry/librarystore.py` (indexed, paged queries; descriptors stored once).

### 6.3 New molecule-set endpoints

| Method and path | Request | Response | Errors |
|---|---|---|---|
| `GET /api/libraries` (changed) | query 1.4 optional (`cursor`, `limit`, `q`) | as today: the summaries without `preview`, newest first (by when the set was last written) **[code]**, each with the added fields of 6.1; with `cursor`/`limit`: `Page<LibrarySummary>`, and only the sets of that page are summarised | 422 `E_CURSOR`, `E_VALIDATION` (a limit outside 1..1000) |
| `GET /api/libraries/{id}/funnel` | | `{ funnel: LibrarySummary['funnel']; by_reason: { code: string; count: number; text: string }[]; selection: SelectionDoc; validator: LibrarySummary['validator'] }` | 404 |
| `GET /api/libraries/{id}/problems` | query 1.4; `format=json\|csv` | `Page<{ file: string; line: number \| null; text: string; code: string; reason: string; choice: Fix[] }>` or a CSV attachment (`<id>-problems.csv`; the file name, the line's text and the reason are quoted like the cells of `results.csv`, 8.10, so an upload named `=f.smi` is not a formula) | 404 |
| `POST /api/libraries/{id}/mapping` | `{ file: string; smiles_column: string; name_column: string \| null }[]` | 200 `LibrarySummary` (ingest completes for those files) | 404; 422 unknown column |
| `POST /api/libraries/{id}/files` | multipart `files` (append more files to an existing set; resumable uploads send `Content-Range`) | 200 `LibrarySummary` | 404; 409 `REFERENCED` (used by a started run) |
| `POST /api/libraries/{id}/depictions` | `{ names: string[] }` (at most 50) | `{ depictions: Record<string, Drawing \| null> }` (2D coordinates and bond lists from a long-lived worker) | 404; 422 over 50 |
| `POST /api/libraries/{id}/subset` | `{ kind: 'random'; n: number; seed?: number } \| { kind: 'selection'; names: string[] } \| { kind: 'query'; filter: string; q?: string }` | 201 `LibrarySummary` of a **new** set with `derived_from: { library_id, kind, seed }` | 404; 422 |
| `POST /api/libraries/{id}/selection` | `{ kind: 'all' \| 'names' \| 'query' \| 'random'; names?: string[]; filter?: string; q?: string; n?: number; seed?: number }` | 200 `SelectionDoc` (what a Plan will use; never 'the first N'; written to the set's own `selected` flags: repeats and rejected salts never enter a selection) | 404; 409 `E_DESCRIPTORS_PENDING` (`kind: 'query'` on properties the set's check has not filled yet, below); 422 |
| `PATCH /api/libraries/{id}/ligands/{name}` | `{ role?: 'control_binder' \| 'control_nonbinder'; clear_role?: boolean; tags?: string[]; rename?: string; salt_choice?: 'largest' \| 'reject' }` (below) | 200 `LigandRow` | 404; 409 `REFERENCED`; 422 duplicate name; 422 for a salt choice on a one-piece molecule; 503 `E_WORKER_UNAVAILABLE` |
| `POST /api/libraries/{id}/filters/preview` | `{ filter: string; q?: string }` | `{ would_remove: number; would_keep: number; sample: string[] }` ('would remove N' before a filter is turned on: it counts the set's **selected** molecules; `sample` is at most 20 names) | 404; 409 `E_DESCRIPTORS_PENDING` (below); 422 |
| `POST /api/libraries/kmers` (changed) | existing body plus `preview?: boolean`, `source_names?: boolean` | `preview: true` → 200 `{ total_generated, unique, duplicates_removed, length_distribution, per_source: {source, windows}[] }` without creating a set; otherwise the existing 201 plus `provenance_ready: true` (each piece carries `source`, `start`, `end`, `mw`, `charge_ph7` in its `LigandRow.descriptors`/`source`) | existing 422s |
| `POST /api/libraries/{id}/flex-sample` (reserved) | `{ n?: number; seed?: number; engines?: EngineId[] }` | planned: 202 `JobRef` (`kind: 'plan.audit'`, 'Check free bonds on a sample'); result: `{ sampled: number; free_bonds: { min, median, max }; over_limit: Record<EngineId, number>; seed: number }`. Today: **501** `E_NOT_AVAILABLE`, after the set is found, and no job exists; the Plan's own audit (`POST /api/plan`, 7.2) is where every selected molecule is checked | 404; 501 |
| `POST /api/libraries/{id}/validate` | | 200 `LibrarySummary`: checks again the rows that were never checked, after a check that was cancelled, failed or stopped with the server (`validator: 'pending'`). It runs as the first check does: before the answer for a small set, as a job (`validation`) for a large one. While a check runs, and when every row has been checked, nothing starts and the summary comes back | 404; 503 `E_WORKER_UNAVAILABLE` |
| `POST /api/libraries/lookup` | `{ query: string }` (1 to 256 characters) | 200 `{ query: string; cid: number; name: string; smiles: string; inchikey: string \| null; formula: string \| null; mw: number \| null; source: 'pubchem' }`: a compound name, CAS number or PubChem CID resolved through PubChem PUG REST on the server (it sends the query text and nothing else) | 404 no compound; 409 `E_OFFLINE` (Work offline is on, or Settings, Privacy `compound_lookup` is off, or PubChem could not be reached); 422 |
| `DELETE /api/libraries/{id}` (changed) | | 200 `{ ok: true }` as today, but **409** `REFERENCED` with `current.used_by` when a stored run references the set (today it deletes and a later restart 404s **[N]**) | 404 |
| `POST /api/libraries/paths` (deprecated) | unchanged | unchanged; **403** `E_SERVER_PATHS_OFF` when `advanced.allow_server_paths` is false | |

```ts
interface SelectionDoc { kind: 'all' | 'names' | 'query' | 'random'; count: number; total: number; names: string[] | null; filter: string | null; q: string | null; n: number | null; seed: number | null; recorded: true }
```

`PATCH .../ligands/{name}`: `role: null` is the same as not sending `role`; `clear_role: true` removes a control's role. `salt_choice`
answers the SALT check of an entry with several pieces: `reject` leaves it out (it is unselected, and no selection or random subset draws it
again; a subset that asks for it by name or query copies it unselected); `largest` keeps its largest piece as the molecule: the
descriptors, pre-check flags and atom-ceiling flags are recomputed for that piece, and a molecule that came from a structure file gets
a one-piece SDF as its staged file in place of the whole-salt file (the upload itself stays). Both refuse a one-piece molecule (**422**), and
`largest` needs the RDKit worker (**503** otherwise). `rename` and `salt_choice` change the set's identity (`sha256`), follow the rename in the
set's recorded selection, and are refused (**409** `REFERENCED`) while a stored screen uses the set; a role or a tag changes neither. A rename is also
followed in the drafts that use the set, except those that started a screen: the molecules a draft selects or leaves out, its controls, its retype
answers, the answer about the molecule's own `rigid_body_found` Decision and its per-molecule flexibility overrides take the new name, so a Plan made
from the draft still finds the molecule **[code: `libraries._rename_in_drafts`]**.

**A filter before the properties exist.** A filter that reads a property the set's check fills (`mw`, `heavy_atoms`, `atoms`, `rotatable_bonds`, `hbd`,
`hba`, `logp`, `charge`, `longest_a`, `formula`, `fragments`, `described`, `flag`, `flags`, `precheck`, `prechecks`) is refused with **409**
`E_DESCRIPTORS_PENDING` by `POST .../filters/preview` and by `POST .../selection` with `kind: 'query'`, while the check of the set is not `done` or any row's
properties are still pending: a row without them would count as failing every clause, and "would remove all of them" or a selection of none would be computed from
nothing. The error's `current` is `{ state, pending, fields }` (the check's state, how many rows have no properties yet, the fields the filter reads), and nothing is
counted or selected. A filter on what the intake knows (name, role, tags, format, file) is answered as before **[code: `libraries._require_the_check`]**.

Files: `ligandry/librarystore.py`, `ligandry/prep/chem_worker.py`, `ligandry/peptides.py` (`Fragment.mw`, `charge_ph7` already exist **[code]**), `ligandry/prep/audit.py` (flex-sample).

### 6.4 Protonation analyses: `/api/protonation/*`

The distribution of one molecule's protonation states over a pH range, calculated on this computer by the optional `ligand-protonation`
component (a predictor; nothing is sent anywhere), and the molecule sets that can be saved from it. The source molecule set is read-only
throughout. Owner: `ligandry/api/protonation.py`; an analysis is stored under `<data>/protonation/<key>/`.

```ts
interface ProtonationAnalyzeIn {
  structure?: string                  // a SMILES or a molfile, at most 250,000 characters; needed unless library_id and ligand are given
  format?: 'smiles' | 'mol'           // default 'smiles'
  name?: string                       // at most 80 characters, default 'Ligand'
  library_id?: Id; ligand?: string    // instead of `structure`: a molecule of a set (the piece kept by a salt choice, when one was made)
  ph?: number                         // 0..14, default 7.4: the pH the answer is read at
  lower?: number; upper?: number      // the pH range, 0..14, defaults 0 and 14; lower < upper and ph inside it
  step?: 0.25 | 0.5 | 1               // default 0.5
  population_basis?: 'auto' | 'model' | 'titration25' | 'custom'   // default 'auto'
  conditional_ph?: number             // 0..14, default 7.5
  measured_pkas?: { from_charge: number; to_charge: number; pka: number; sd?: number | null }[]   // at most 20; each transition changes the charge by -1; 'custom' needs one
  measurement_conditions?: string; measurement_source?: string      // at most 300 and 500 characters
  site_order?: number[]               // at most 20 distinct 1-based atom indices
}
interface ProtonationAnalysis {
  id: string                          // 24 hex characters, a hash of the request: the same request is the same analysis
  name: string; ph: number; range: { lower: number; upper: number; step: number }
  parent_smiles: string; points: number[]       // the pH values calculated
  states: { id: string; smiles: string; charge: number; supplied: boolean; changes: object[]; populations: (number | null)[] }[]   // one fraction per point; `supplied`: the structure as given
  charge_totals: { charge: number; states: number; populations: (number | null)[] }[] | null
  coverage: number[]; rejected: number; state_cap: number
  method: object; reference: object | null; site_pkas: object[]; macro: object[]
  source: { library_id: Id; ligand: string } | null
}
```
(An analysis made by an earlier version of the predictor may carry more fields than these.)

| Method and path | Request | Response | Errors |
|---|---|---|---|
| `GET /api/protonation/status` | | `{ available: boolean; component: 'ligand-protonation'; version: string }` | |
| `GET /api/protonation/analyses` | | the eight most recent distinct analyses, newest first: `{ id, name, ph, states: number, parent: string, charge: number, range, source, basis: string, conditional_ph: number \| null, mixed_scale: boolean }[]` | |
| `POST /api/protonation/analyses` | `ProtonationAnalyzeIn` | 200 `ProtonationAnalysis` (a request that was answered before returns the stored analysis at once) | 409 `E_PROTONATION_INSTALL` (the component is not installed), `E_PROTONATION_BUSY` (one calculation runs at a time); 422 `E_PROTONATION_INPUT`, `E_PROTONATION_PH`, `E_PROTONATION_TIME` (over 150 s: narrow the range or raise the step) |
| `GET /api/protonation/analyses/{key}` | | 200 `ProtonationAnalysis` | 404 `E_PROTONATION_GONE` |
| `GET /api/protonation/analyses/{key}/populations.csv` | query `group=state\|charge` (default `state`) | `text/csv` attachment: one row per state (or per formal charge) and pH with the fraction, the model and its version, the population basis and the measurement fields; a text cell that a spreadsheet would run as a formula (it starts with `=`, `+`, `-`, `@`, a tab or a carriage return: a SMILES, a state id, the source or conditions the person typed) gets a leading quote, numbers and booleans are untouched (`ligandry/csvtext.py`) | 404 |
| `POST /api/protonation/analyses/{key}/sdf` | `{ ph: number; states: string[] }` (1 to 512 state ids; `ph` one of `points`) | `chemical/x-mdl-sdfile` attachment: one record per state with its SMILES, formal charge, pH, predicted fraction, predictor, population basis and measurement fields as one-line data fields | 404; 422 `E_PROTONATION_PH` (not a calculated pH), `E_PROTONATION_STATE` (a state the analysis lacks, or a repeat) |
| `GET /api/protonation/analyses/{key}/sites.png` | | `image/png`: the molecule with its ionisable sites | 404 |
| `GET /api/protonation/analyses/{key}/structures/{state}.png`, `.../{state}.mol` | | `image/png` or `chemical/x-mdl-molfile` of one state | 404 `E_PROTONATION_STATE` |
| `POST /api/protonation/analyses/{key}/libraries` | `{ ph: number; states: string[]; name: string; request_id: uuid }` (`name` 1 to 120 characters) | **201** `{ id: Id; name: string }`: a new molecule set (read it at `GET /api/libraries/{id}`) with one entry per chosen state and a receipt of the analysis (`source.kind` `protonation`). The same `request_id` always addresses the same set, also after a restart | 404; 409 `E_PROTONATION_SAVE` (that request id belongs to another selection); 422 `E_PROTONATION_PH`, `E_PROTONATION_STATE` |

A subset of such a set (6.3) keeps the receipt restricted to its own states, with `subset_of` naming the set it was taken from.

---

## 7. `ligandry/api/plan.py`: drafts, the Plan, the audit, Decisions, Policies, Record, Receipts

The Plan is the single authority on validity (L11): the browser validates syntax only. Everything in this section is a
view over data the server computed; the per-ligand audit is produced by the preparation worker from the same Meeko
setup that writes the PDBQT (FX-4, I14) and verified by reading the file back.

### 7.1 Drafts: `POST /api/drafts`, `GET /api/drafts`, `GET /api/drafts/{id}`, `PATCH /api/drafts/{id}`, `PUT /api/drafts/{id}`, `DELETE /api/drafts/{id}`

A draft is the wizard's server-side state. It is created lazily on the first edit (an untouched visit leaves nothing).

```ts
interface Draft {
  id: Id; name: string; created_at: Timestamp; updated_at: Timestamp; etag: string; draft_hash: string
  status: 'draft' | 'started'; run_id: Id | null; is_example: boolean; derived_from: { run_id: Id; kind: 'duplicate' | 'followup' | 'rerun' } | null
  target: { receptor_id: Id | null; chains?: string[] | null; waters?: 'remove' | 'keep' | 'selected'; selected_waters?: string[]; additives?: 'remove' | 'keep'
            hetero?: Record<string, 'keep' | 'remove'>; ph?: number; hydrogens?: 'auto' | 'keep' | 'add'; path?: string | null }   // the choices are the fallback of the plan's own Decisions (2.3); `path` is a server path: refused with 403 E_SERVER_PATHS_OFF while server paths are off (1.1)
  pocket: { box: BoxIn | null; spacing: number; padding: number | null; source: BoxDoc['source'] | null; pocket_id: Id | null; reference_file_id: Id | null
            center?: Vec3 | null; size?: Vec3 | null; way?: string | null; name?: string | null }   // center and size: the legacy spelling of box
  molecules: { library_id: Id | null; selection: SelectionDoc | null; controls: string[]; shape: 'keep_file_3d' | 'rebuild_all'; shape_seed: number
               retype?: Record<string, number[]> /* 5.9a */; retype_rule?: 'recommended' | null }   // shape_seed and conformer.seed are one setting: a patch that writes one sets the other
  engines: {
    id: EngineId; use: boolean
    preset: 'fast_triage' | 'balanced' | 'max_accuracy' | 'custom'
    params: Record<string, unknown>            // only values the user set; the Plan fills the rest and reports provenance
    workers: number | null; batch_size: number | null; timeout_s: number | null   // null = managed by the Plan
    device: string | null; seeds: number[]; replicates: 1 | 3 | 5
  }[]
  consensus: { mode: 'separate' | 'recipe' | 'custom'; recipe_id: string | null; terms: ConsensusTerm[] | null; method: 'minmax' | 'rank' }
  flexibility: Partial<FlexibilityOptions>     // only what the user changed; the Plan returns the effective object
  decisions: Record<string, { option: string; reason: string | null; at: Timestamp }>   // answers by decision id
  acks: Ack[]
  trust_checks: { redock: boolean; controls_first: boolean; pilot: { n: number; seed: number } | null }
  over_limit_remainder: 'skip_and_list' | 'fail_visibly' | null                         // the radio of UX_SPEC 4.6; null = unanswered
  plan: { plan_id: Id; plan_hash: string; at: Timestamp } | null                       // the last Plan computed for this draft
  needs_you: number                                                                    // the open Decisions of that Plan, computed when the draft is read
  audit?: { mode: 'auto' | 'full' | 'sample'; sample_size: number; seed: number }     // how much of the set is audited: 'auto' decides by size; sample_size at least 10, default 500; seed 7
  policies?: Id[]                                                                      // the named Policies (7.9) applied to this draft's Decisions
  created?: string | null; updated?: string | null; version?: number                  // legacy twins of created_at and updated_at
}
interface ConsensusTerm { source: string; weight: number; direction: Direction }        // source '<engine>.<field>' as in consensus.Term [code]
```

| Method | Request | Response | Errors |
|---|---|---|---|
| `POST /api/drafts` | `Partial<Draft>` (any subset; `{}` allowed) | **201** `Draft` | 403 `E_SERVER_PATHS_OFF` (the draft names a file by its path while server paths are off: nothing is stored); 422 (an unknown key, or a number that is not finite) |
| `GET /api/drafts` | query 1.4 (`cursor`, `limit` 1..1000 default 200, `q`); `status=draft\|started` | `Page<Draft>` (drafts first in lists, newest first) | |
| `GET /api/drafts/{id}` | | `Draft` with `ETag` header | 404 |
| `PATCH /api/drafts/{id}` | JSON merge patch (RFC 7396) of `Draft`; header `If-Match` required | **200** `Draft` | 403 `E_SERVER_PATHS_OFF`; 404; 412 `E_PRECONDITION` with `current: Draft` (also when `If-Match` is missing); 422; 409 `STARTED` (a started draft is read-only: FX-11) |
| `PUT /api/drafts/{id}` | full `Draft` | **200** `Draft` | as PATCH |
| `DELETE /api/drafts/{id}` | | `{ ok: true }` | 404; 409 `STARTED` |

Answering a Decision is a patch on `decisions`; choosing `rigid` is a patch on `flexibility.mode` that **must** carry an
`Ack` in `acks` (otherwise **422** `RIGID_ACK_REQUIRED`; I4). `over_limit_remainder` and `decisions.over_limit_remainder` are one answer
kept twice, and so are `molecules.shape_seed` and `molecules.conformer.seed`: a request that writes one replaces the other, and a draft
that holds two different values reads as the answer says. A draft accepts no key that `Draft` does not list (**422**).

**The unaudited remainder.** When the audit is a stratified sample (`flexibility.audit.method = 'stratified_sample'`, 14), the molecules it did not
reach are the remainder, and the Decision `over_limit_remainder` (the radio `over_limit_remainder`) says what happens to one of them that
is found over an engine's free-bond limit when it is prepared during the screen. It has two answers: `skip_and_list` (the molecule is
recorded as skipped for that engine, with the reason, and listed) and `fail_visibly` (it goes to the engine, and the engine's own refusal is
the row). Unanswered, it is treated as `fail_visibly` at run time; the Plan does not let a sampled audit start until the radio is answered (8.1).
No screen pauses to ask: there is no third answer, and a request that names the earlier `pause_and_ask` is refused (**422** `E_VALIDATION`). A stored
draft that still holds it reads as unanswered, and a stored Plan whose answer is not offered any more is `PLAN_STALE` when it is started (the diff
names `decisions.over_limit_remainder`). The run carries the answer out for an engine that reads the prepared PDBQT, against a free-bond limit the
program already knows (`Engine.limits`, else the stored or tabulated one), and only for molecules the Plan did not audit itself: the Plan's own
Decisions stand for those. A molecule skipped this way has status `skipped`, `code: 'SKIPPED_BY_CHOICE'` and a reason that names its free bonds and the limit **[code]**.
Files: new `ligandry/plan/drafts.py` (`<data>/drafts/<id>.json`, atomic; ETag = sha256 of the document).

### 7.2 `POST /api/plan`

Computes the Plan for a draft. Body: `{ draft_id: Id; draft_hash?: string }` (`draft_hash` lets the client drop stale
responses) or `{ draft: Draft }` (an inline draft for the CLI and tests; nothing is stored except the Plan). Either form takes `preview?: boolean`
(2026-11-21; what **Compare** in the settings asks): with `preview: true` the Plan is computed and returned but **nothing is stored, no job starts and no
draft is linked**, so the answer's `plan_id` names nothing (`GET /api/plan/{id}` is 404) and it can never be started. Audit facts already known for the same
molecules are read as usual; an audit that would have to run says `pending` and the estimates say what they lack.

Response **200** `Plan`. Set-level work (validation, estimates, Sentence, box checks, engine rules) completes within
the request; the per-molecule audit is a job attached to the Plan: `flexibility.audit.status` tells which state the
audit is in and `GET /api/plan/{id}/events` streams it. The Plan is **immutable** in its inputs (`plan_hash`); the audit
fills in. When the audit opens new Decisions, `can_start` turns false and `decisions` grows; the client re-reads
`GET /api/plan/{id}` on `plan.audit.finished`.

```ts
interface Plan {
  plan_id: Id; plan_hash: string; draft_id: Id | null; draft_hash: string; created_at: Timestamp
  created?: Timestamp; name?: string                               // created: the legacy twin of created_at
  valid: boolean; can_start: boolean; start_label: string         // final copy of the launch bar
  blockers: Notice[]; notices: Notice[]; decisions: Decision[]      // notices grouped by `group` for Heads-up
  sentence: SentenceToken[]; sentence_plain: string; sentence_past: string
  readiness: Record<'target' | 'pocket' | 'molecules' | 'engines' | 'flexibility' | 'disk' | 'gpu' | 'network', { status: 'ok' | 'note' | 'needs_you' | 'missing' | 'blocked'; text: string }>
  target: { receptor_id: Id; name: string; sha256: string; prepared: { sha256: string; state: 'done'; tool_versions?: { pdb2pqr?: string; propka?: string } } | null   // the Plan's own short form of PreparedReceptor (5.2): tool_versions only for the tools the preparation card names
            chains: string[]; hetero_actions: { key: string; action: 'keep' | 'remove'; by: 'default' | 'you' }[]; hydrogens: 'kept' | 'added' | 'auto'; ph: number | null; flexibility: 'rigid'; sentence: string } | null   // sentence: 'The protein is held rigid.', or 'The protein is not used.' when every engine ignores it
  box: BoxDoc | null; box_check: BoxCheckDoc | null
  molecules: { library_id: Id; name: string; sha256: string; total: number; selected: number; selection: SelectionDoc; controls: string[]; supplied_pdbqt: number; shape: Draft['molecules']['shape']; shape_seed: number; protonation_note: string; drawn_neutral: number } | null
  na_tz?: NaTzDoc   // 5.9a: present only when supplied TZ maps meet molecules with atoms typed NA
  engines: PlanEngine[]
  flexibility: PlanFlexibility
  steps: { id: 'prepare_receptor' | 'build_maps' | 'prepare_ligands' | 'dock' | 'rank'; engine: EngineId | null; title: string; seconds: Range | null; evidence: Evidence; reuse: string | null }[]
  estimates: { seconds: Range | null; disk_bytes: number; vram_bytes: number | null; evidence: Evidence; per_engine: Record<EngineId, { seconds: Range | null; per_ligand_s: Range | null; batches: number | null; evidence: Evidence }> }
  reuse: { maps: { cached: boolean; key: string | null }; prepared_ligands: number }
  reproducibility: { versions: Record<string, string>; limits: Record<EngineId, Limits>; hashes: { receptor: string; prepared_receptor: string | null; library: string; options: string; na_tz_retype?: string }; seeds: Record<EngineId, number[]>; device: { id: string; name: string } | null }
  inputs?: Record<string, { kind: 'receptor' | 'molecules'; id: Id | null; name: string | null; sha256: string | null; count: number | null }>   // the receptor and the molecules the Plan was made from
  seeds?: Record<EngineId, number[]>                                // the listed seeds of each engine: the first is the one its command gets
  audit: PlanFlexibility['audit']                                   // the audit's state, also under flexibility.audit
  policies_applied: { decision_id: string; policy_id: Id; policy_name: string; option: string }[]
  commands: { engine: EngineId; argv: string[]; cwd: string | null; env: string[]; sample_ligand: string }[]   // Engine.build_command on a sample ligand; paths relative to the run folder
  methods: string                                                   // the generated Methods paragraph
  trust_checks: { redock: { available: boolean; seconds: Range | null; reason: string | null }; controls: number; pilot: { n: number; seed: number; seconds: Range | null } | null }
  legacy: boolean                                                   // true when built from a legacy POST /api/runs body
}
interface PlanEngine {
  id: EngineId; name: string; use: boolean; installed: boolean
  status: 'ready' | 'needs_decision' | 'unhealthy' | 'not_installed' | 'blocked'; reason: string | null
  preset: { id: 'fast_triage' | 'balanced' | 'max_accuracy' | 'custom'; name: string; diff: { key: string; preset: unknown; value: unknown }[] }
  params: Record<string, unknown>                                   // the effective values, without the provenance that effective_params carries
  count_basis: 'engine' | 'estimated' | 'n/a'                       // where the engine's free-bond counts come from (as Honour: FlexAudit.engines[].basis)
  evidence?: Evidence; seconds_per_molecule?: Range | null          // evidence defaults to 'estimate'
  quality_bands?: QualityBands | null; seed?: number | null
  effective_params: Record<string, { value: unknown; provenance: 'default' | 'preset' | 'chosen' | 'managed' | 'derived' | 'policy'; label: string; unit: string | null; level: XLigandryProperty['level'] }>
  workers: number; batch_size: number; batch_rule: string; timeout_s: number | null
  buckets: { label: string; max_free_bonds: number | null; ligands: number; molecules: number; nrun: number | null; heurmax: number | null; warn: string | null; params: Record<string, unknown>; evidence: Evidence
             command: string[] | null }[] | null   // AutoDock-GPU batches grouped by free bonds (up to 8, 9 to 15, 16 to 24, 25 or more): each band's batches RUN with that band's `params`, and `command` is the command line of those batches, present only when the bands do not all run the same values
  command: string[]                                                 // built from `params`, which for a banded engine are the values of the band that holds the most molecules; what another band runs is in `buckets[]`
  honours: Record<'free_bonds' | 'opened_macrocycle' | 'frozen_bonds' | 'rigid_body', Honour>
  limits: Limits; reads_file: ReadsFile; reads_file_reason: string
  device: { id: string; index_for_engine: number | null; name: string }
  seeds: number[]; replicates: number
  protein: EngineDoc['protein']; molecule: EngineDoc['molecule']
  counts: { will_dock: number; skipped: number; excluded: number; changed: number; needs_decision: number }
  estimate: { seconds: Range | null; per_ligand_s: Range | null; evidence: Evidence; basis: string | null }
  rules: Notice[]                                                   // the rules of 4.17 (ADG-LS-HEUR, GN-FLEX-PAIR, ...) evaluated on effective_params, and the engine's own E_PARAM_INVALID blockers
}
interface PlanFlexibility {
  options: FlexibilityOptions                                       // effective, defaults filled
  changed_from_defaults: string[]
  headline: SentenceToken[]; headline_plain: string                 // identical on NEW.FLEX and Review (HT10)
  mode: 'flexible' | 'custom' | 'rigid'; ack: Ack | null
  stamp: 'rigid_body' | null
  histogram: { edges: number[]; counts: number[] }                  // free bonds per molecule
  median: number | null; max: number | null; rigid_bodies: number; chemistry_rigid: number; supplied: number; needs_decision: number; flagged: number
  quality_bands: QualityBands | null; limits: Record<EngineId, Limits>
  per_engine: Record<EngineId, { ok: number; caution: number; needs_you: number; changed: number; engine_decides: number; skipped: number; blocked: number; pending: number; failed: number; estimated: boolean }>
  not_sampled: string                                               // the fixed 'Not sampled' text
  audit: { status: 'pending' | 'running' | 'complete' | 'sampled' | 'failed'; job_id: Id | null; audited: number; of: number; method: 'full' | 'stratified_sample'; seed: number | null; remaining_policy: Draft['over_limit_remainder']; seconds: number | null; message: string | null; pending: number; failed: number }
  gnina_input: { effective: 'pdbqt' | 'sdf'; reason: string }
  rules_changed: number; frozen_by_user: number
  per_bond_kcal: number                                             // the torsional term per free bond, 0.2983 for AutoDock-GPU [N]
  conformer: string                                                 // a phrase naming the conformer rule (FlexAudit.source.conformer: 'ETKDGv3 seed 42, MMFF94', 'your 3D file, used as is')
}
```

Validation performed (all server-side, 422 only for malformed input; everything scientific is a Notice or a Decision):
engine ids and health; box present for engines that need one; box values finite and positive; spacing within the
engine's limit; `params` against the schema **and** the `x-ligandry.rules`; `workers`, `batch_size`, `timeout_s`
ranges; flexibility options; the receptor's open Decisions; the set's name collisions; supplied PDBQT flags; over-limit
molecules per engine; disk and VRAM estimates.

A value the engine's schema forbids is a blocker of the Plan, never a 422 (`can_start` is false): `E_PARAM_INVALID` (id
`E_PARAM_INVALID:<engine>:<field>`, one per parameter outside its type, range or enumeration, 4.17) and `E_SEED_RANGE` (id
`E_SEED_RANGE:<engine>`, a seed outside 0 to 4,294,967,295). The engine's own check (`ligandry/engines/params.py`) says a value first;
the Plan adds only the blockers that check did not say, so none appears twice. The rules of 4.17 are evaluated on the effective
parameters of every engine: their blockers are in `plan.blockers`, their heads-ups in `plan.notices`, and all of them in
`engines[].rules` (the blockers the Plan adds itself are in `blockers` only). An answer that does not fit its Decision is the blocker `E_DECISION_ANSWER` (id `E_DECISION_ANSWER:<decision id>`).
`estimates.evidence` is the weakest evidence of the pieces the estimate is made of, so it can be `unverified` (AutoDock-GPU
molecules of 16 or more free bonds under any preset are timed by an inference, 4.16); `start_label` then ends '(not verified)'.

**Settings an engine cannot run with.** An engine may check its own settings (`Engine.check_params`; CellGemma does today). Each problem it finds is the blocker `E_ENGINE_PARAMS` (id `E_ENGINE_PARAMS:<engine>:<n>`,
subject the engine, `title` the problem in one sentence, effect 'This engine cannot start with these settings.', fix 'Open engine settings' to `engines`). When a rule of the same engine already says it with its own
fix, the Plan keeps the rule and drops the duplicate (`Engine.rule_covers`): CellGemma's 'A signature readout needs at least one gene' is the rule `CG-NO-SIGNATURE`, whose fix goes back to `response_strength`.

**A screen of cell responses.** When every engine of a Plan predicts a cell's response (capability `cell_response`: CellGemma) nothing is docked and the protein is not used: the Sentence reads 'Predicting how cells
respond to N molecules with CellGemma (Balanced). The protein is not used.', `X-REC-RIGID` is not raised, `BOX-MISSING` cannot be (no such engine needs a box), `target.sentence` and the readiness of the target say that the
protein is not used, and `methods` says that each molecule was given to the model as its SMILES string and name, that no structure was built, and then, for each such engine, that it 'predicted how a cell's gene
expression responds to each molecule' with its settings and that 'the protein and the box were not used'. A Plan that mixes docking and CellGemma keeps each engine's own words; the protein is 'not used' only when
every engine ignores it. Every engine that was never run here, CellGemma included, raises the info notice `X-NOT-VERIFIED`.

**What the Plan says about its inputs.** `X-LIB-NOT-CHECKED` (heads-up; subject the molecule set; fix: the Molecules step) when the check of the set (syntax, properties, flags) is `pending`, `failed`, `cancelled`,
`interrupted` or still `running`: the Plan calls none of its molecules valid and blocks nothing, and the cause names the state in words. `X-CONTROL-NO-ROLE` (heads-up; subject the set; `count`, the first 50 `ligands`; fix:
the Molecules step) names the controls that carry no flag, which count as binders in the hit gate and the ROC AUC (the Record lists them, 7.11). `T-HIS-METAL-FLIP`, `T-HIS-METAL-CLASH` and `T-HIS-METAL-OVERRIDE` (heads-up,
persistent; one per histidine, id `<code>:<histidine id>`; subject the target) repeat what the preparation of the protein recorded about a histidine that binds a kept metal (5.2), only from a preparation that is `done`
(never from a stale one, nor for a PDBQT used as supplied). `methods` names PDB2PQR and PROPKA with their versions when `target.prepared.tool_versions` knows them (the Record's preparation block takes the versions the
Plan saw), and the names alone otherwise; for AutoDock-GPU it names the values of every band that holds molecules when the bands differ.

**The alignment of Boltz-2.** The answer to the alignment question (`msa_server`, 2.3) is part of the engine's effective parameters (`engines[].params.msa`, shown as chosen: `colabfold` is `server`, `skip` is `empty`;
the older `use_msa_server` setting is an explicit choice of the server), so the Plan's parameters, its planned command, the run's configuration and the sealed Record are one thing. A Plan stored before this is run with
its answer too. With Work offline on, `B2-MSA-OFFLINE` (blocker; fixes: skip the alignment, or give a file) says that nothing starts for Boltz-2 while its alignment would come from the server. The planned command of a batch
engine is described with the Plan's first molecule, and AutoDock-GPU's command leaves `--heurmax` out when the heuristics are off (`--heuristics 0`), where it has no effect **[code]**.

Errors: 404 unknown draft, receptor, library; 403 `E_SERVER_PATHS_OFF` (the draft names a file by its path while server paths are
off: nothing is read); 422 `E_VALIDATION` (also a number that is not finite); 503 `E_WORKER_UNAVAILABLE` (the Plan is still returned
with `flexibility.audit.status = 'failed'` and a blocker when the audit worker is missing).
Files: new `ligandry/plan/planner.py` (validation, estimates from the engine descriptions and `your_history`, Sentence
tokens through `ligandry/plan/sentence.py`), `ligandry/prep/stage.py` (`plan_inputs()`: what would be prepared and
reused, without preparing), `ligandry/prep/grid.py` (`grid_key` for the maps reuse check), `ligandry/engines/base.py`
(`build_command`, `describe`, `limits`), `ligandry/plan/decisions.py`, `ligandry/plan/policies.py`, `ligandry/plan/estimates.py`
(per-ligand rates from the run store's history), `ligandry/prep/audit.py`, `ligandry/jobs.py`.

### 7.3 `GET /api/plan/{id}`

Returns the `Plan` (with the audit's current state). **404** unknown. Plans are kept under `<data>/plans/<id>.json`
until the draft is deleted or the run's Record seals them.

### 7.4 `GET /api/plan/{id}/ligands`

The ledger (UX_SPEC 5.5): one row per selected molecule with one status cell per selected engine. Query: `status=all|needs_you|rigid|frozen_by_you|flags|failed`,
`engine=<id>`, `cursor`, `limit` (1..1000, default 200), `q` (a part of the name, any case), `sort` (`name`, the default, `free`, `rdkit_strict`, `atoms` or `prep_seconds`;
`-` in front for descending; a molecule with no figure for a numeric key comes after those that have one, in both directions) and `filter`.
`filter` keeps the molecules whose audited counts satisfy every clause: the language of 1.4 over `free`, `rdkit_strict`, `atoms`, `heavy_atoms` and `torsdof`, in any of
the spellings `free:3..4`, `free=3..4`, `free>=3;free<=4`, `atoms in 20,30` and `v=1;rdkit_strict!=0`. A molecule whose count is not known yet (not audited, or a supplied
file with no count) satisfies no numeric clause, not even `!=`, so a narrowed list never claims it and clearing the filter brings it back.
```ts
interface LedgerRow {
  name: string; safe_name: string
  source: FlexAudit['source']['kind']; atoms: number | null; heavy_atoms: number | null
  free: number | null; rdkit_strict: number | null; torsdof: number | null
  frozen: { count: number; top_reasons: { code: BondReason; n: number }[] } | null
  flags: AuditFlagCode[]; decision_ids: string[]
  engines: Record<EngineId, { status: CellStatus; text: string; estimated: boolean }>
  flex: FlexSummary | null
  prep: { seconds: number | null; ok: boolean | null; error: string | null; code: string | null }
  audited: boolean                        // false while the audit is pending or when the molecule was outside the sample
  audit_url: string
  state: 'audited' | 'pending' | 'failed' | 'supplied' | 'left_out'     // default 'pending'
  options_hash: string | null
  count_basis: Record<EngineId, string>
}
type CellStatus = 'ok' | 'ok_caution' | 'needs_you' | 'changed' | 'engine_decides' | 'skipped' | 'blocked' | 'failed' | 'excluded' | 'pending' | 'rigid_body' | 'supplied'
```
`Page<LedgerRow>` with `total` = the molecules that pass the status, engine, search and filter; `applied.filter` is `status=<status>`, then `;engine=<id>` and the
clauses as the server applied them, without the optional `v=1;`. The cursor is bound to the whole view (sort, status, engine, search and filter).
Errors: 404; 422 `E_CURSOR`; 422 `E_VALIDATION` (a `status` or `sort` that is not listed, or a filter clause the server cannot read: the message names it).

### 7.5 `GET /api/plan/{id}/ligands/{name}/audit`

The full `FlexAudit` (2.7) for one molecule, including `drawing`. Query: `drawing=0` to omit it. The answer also carries `row` (the
molecule's ledger row, 7.4) and `reasons` (`{ <BondReason>: { title, text, change } }`: the words for each reason code); a molecule
whose preparation failed answers a minimal audit with the flag `PREP_FAILED`. Errors: 404 (unknown
plan, a name not in the selection, or a plan in which no engine reads a prepared file: there is no audit to make); **202** `JobRef` when the molecule is not audited yet (the server audits it on
demand and returns the job; the client polls the job then re-requests).

### 7.6 `POST /api/plan/{id}/ligands/{name}/whatif`

The effect of a change before applying it (the drawer's what-if row and the freeze assistant). Pure.
Body: `{ changes: Partial<FlexibilityOptions>; freeze?: FreezeRule[]; unfreeze?: { a: number; b: number }[] }`.
Response **200**:
```ts
interface WhatIf {
  before: FlexAudit['counts']; after: FlexAudit['counts']; delta_free: number
  bonds_affected: { a: number; b: number; atoms: string; from: AuditBond['state']; to: AuditBond['state']; reason: BondReason }[]
  fits: Record<EngineId, { before: boolean | null; after: boolean | null; free_after: number; max: number | null }>
  penalty_kcal_after: number; penalty_delta_kcal: number
  flags_after: AuditFlagCode[]
  suggestions: { order: number; rule: FreezeRule; label: string; delta_free: number; free_after: number; fits: Record<EngineId, boolean>; applies: boolean; backbone: false }[]   // the assistant's ordered proposals: polar-H, symmetric tops, esters, bonds moving at most 3 heavy atoms, side chains by moved atoms; never backbone
  not_enough: { engine: EngineId; still_over_by: number; next_class: string } | null
  seconds: number
}
```
Errors: 404; 422; 503. Files: `ligandry/prep/audit.py` (re-runs Meeko on the cached starting conformer with the changed options), `ligandry/prep/chem_worker.py`.

### 7.7 `POST /api/plan/rules/preview`

Match counts for a rule across the whole set before it is applied (UX_SPEC 5.4 rules panel, FREEZE_NOOP before
applying). Body: `{ plan_id: Id; rule: FreezeRule | { kind: 'option'; option: keyof FlexibilityOptions; value: unknown }; sample?: number }` (`plan_id` is required: **422** without it; `sample`
is 1 to 2,000, default 200: the rule is tried on at most that many audited molecules, and a larger set is sampled with seed 7, which the answer says with `sampled` and `seed`).
Response **200**: `{ matches: { bonds: number; molecules: number }; noop_molecules: number; free_delta: { total: number; by_molecule_min: number; by_molecule_max: number }; over_limit_change: Record<EngineId, { before: number; after: number }>; sample: { name: string; delta_free: number }[]; valid_smarts: boolean; error: string | null; seconds: number; molecules?: number; sampled?: boolean; seed?: number | null; failures?: number; text?: string }`.
Errors: 404; 422 (`valid_smarts: false` is a 200 with `error` set, not a 422, so the interface can show it inline).

### 7.8 `GET /api/plan/{id}/events`

The audit stream for large sets (feature `streaming_audit`). Events (section 11.3): `plan.audit.started`,
`plan.audit.ligand`, `plan.audit.finished`, `job.progress`, `end`. Query: `after`, `epoch`. A plan with no audit job (nothing to audit, or the job is not in
this server process) answers `end` alone; unknown plan: 404.

### 7.9 Policies: `GET /api/settings/policies`, `POST /api/settings/policies`, `PUT /api/settings/policies/{id}`, `DELETE /api/settings/policies/{id}`

```ts
interface Policy { id: Id; name: string; class: 'over_limit' | 'supplied_pdbqt' | 'engine_cannot_honour'; answer: string; created_at: Timestamp; used_by: { run_id: Id; name: string }[]; description: string }
```
`answer` values: `over_limit`: `skip_and_list` | `fail_visibly` (the two answers of the `over_limit` and `over_limit_remainder` Decisions: the first
answers an `over_limit` Decision with `skip_engine` and the remainder Decision with `skip_and_list`; there is no third answer: a request that names
`pause_and_ask` is **422** `E_VALIDATION`, and a stored Policy that has it is not loaded);
`supplied_pdbqt`: `re_prepare_when_structure_else_ask`; `engine_cannot_honour`: `run_with_change` | `skip_for_engine`. A policy MUST NOT answer `rigid_ack`, `hetero_group`,
`msa_server`, `box_conflict`, `nonstandard_residue`, `metal_model` or `salts` (**422** `POLICY_CLASS` otherwise). `GET` → `{ policies: Policy[] }`;
`POST` **201** `Policy`; `PUT` **200**; `DELETE` **200** `{ ok: true }` (never changes a finished screen's Record).
Files: new `ligandry/plan/policies.py` (`<data>/policies.json`).

### 7.10 `GET /api/home`, `GET /api/home/attention`, `POST /api/home/attention/{id}/snooze`, `DELETE /api/home/attention/snoozes`

The next best action, computed on the server (AC-HOME-03): the page renders `rule_id` and the card and holds no rule of its own. The routes are
served by `ligandry/api/plan.py`; the computation is `ligandry/api/home.py`.
```ts
interface HomeDoc {
  rule_id: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
  card: { title: string; body: string; primary: Fix; secondary: Fix | null; values: Record<string, string | number> }
  attention: AttentionItem[]                          // at most 3 shown, not counting the item the card is already about; `attention_more` counts the rest
  attention_more: number
  computer: { line: string; details_url: '/api/system' }   // 'Ubuntu 24.04 (WSL2) – NVIDIA RTX 5070 Laptop, 8 GB – 444 GB free – 24 threads'; 'no graphics card' in place of the GPU part when none was found
  recent: { id: Id; name: string; status: string; finished_at: Timestamp | null; flags: number }[]   // the three newest screens; flags = failed + skipped, as GET /api/runs counts
  drafts: { id: Id; name: string; needs_you: number; updated_at: Timestamp }[]   // at most five
  engines: { id: EngineId; state: EngineState }[]   // in the fixed card order (4.16), with the state GET /api/status and GET /api/engines send
  bridge: { needs_you: Decision[]; running: { id: Id; name: string; status: string; paused: boolean; engine: EngineId | null; done: number; total: number }[]; devices: GpuInfo[]
            storage: { data_free_bytes: number; data_total_bytes: number; prefix_free_bytes: number; warning: string | null; path: string }; install: InstallState | null } | null   // only when settings.appearance.home is 'bridge'; needs_you: at most 25 open Decisions of the drafts' last Plans
}
```
The rules: 1 an install that stopped (the card links to `/setup/install/<id>`, `values` `{ component, percent? }`), 2 an install that runs or waits for you, 3 a screen that
runs, 4 a screen that stopped when the server stopped, 5 a draft with open Decisions, 6 no engine is installed and starts, 7 no screen yet, 8 none of those. An engine "is installed and
starts" when its state is `ready`, `check_again` or `update_available` (4.4). The screen or draft of rules 4 and 5 is not repeated as an attention item, and an install is only
ever the card (rules 1 and 2), never an item.

An attention item is an unresolved notice computed from what the server knows now; nothing is stored but the snoozes. Its `id` is `<code>:<subject>`: `S42:machine` (a build for another
machine: blocking), `<code>:<engine>` with the code of the engine's own record (`E_LIB_MISSING`, `E_WRONG_ARCH`, `E_EXEC_FORMAT`, `E_SELFTEST_FAILED`, `S35`: an engine that needs repair or a rebuild is blocking
only when no other engine is usable), `ENG-STALE:<engine>` (an engine that has a self-test and has no passing one on record, or one older than 7 days, or another GPU; an engine that has
no self-test at all, Vina-GPU today, is never listed: its state stays `check_again` and there is nothing to run), `DISK-LOW:data`, `DRAFT-DECISIONS:<draft id>` and
`RUN-STOPPED:<run id>`. A snoozed item is left out of `attention`, of `attention_more`, of `GET /api/home/attention`, of the notices bell and of `GET /api/status`.`attention` until its date, so
`snoozed_until` is always null in these lists. Timestamps of this document are ISO UTC with milliseconds and `Z` (`finished_at`, `drafts[].updated_at`).

```ts
interface AttentionItem { id: string; code: string; text: string; blocking: boolean; snoozed_until: Timestamp | null; fix: Fix }
```

`GET /api/home/attention` (`getAttention`) → **200** `{ items: AttentionItem[] }`: **every** item that is not snoozed, most pressing first (a build for another machine, engines that cannot
start, a low data disk, stale self-tests, drafts that wait for a person, screens interrupted when the server stopped), in the shape of Home's items and **including the one Home's card is about**, which Home
leaves out of its own three. It is the list the notices bell shows: its length is `GET /api/status`.`attention`, so the number on the bell and the list under it cannot disagree. No query, no body.

`POST /api/home/attention/{id}/snooze` body `{ days: 7 }` (7 is the only value) → **200** `{ ok: true, snoozed_until: string }`: the item is hidden for 7 days and comes back sooner only if it resolved and
happened again. Errors: **404** `E_NOT_FOUND` (no item has that id now: it may have resolved), **409** `BLOCKING` (the item blocks what the person came to do and cannot be snoozed; `fixes` names
what to do), 422. Snoozes are kept in `<data>/notices.json` (`{ snoozed: { <id>: { until, at } } }`).

`DELETE /api/home/attention/snoozes` (`clearAttentionSnoozes`; Settings, Advanced, "Reset snoozed notices") → **200** `{ ok: true, cleared: number }`: forgets every snooze (the file goes with them: nothing else
is in it), so each notice is listed again on Home, in the bell and in the status count. `cleared` is how many notices were still snoozed and are listed again; a snooze that had run out hid nothing and is not
counted, a damaged file is cleared too and counts none. A notice that resolved meanwhile is simply not there. The route has the guards of every mutating route (the session, `Host` and `Origin`, 1.1).
Files: `ligandry/api/home.py`, `ligandry/plan/store.py` (`open_decisions_of`), `ligandry/runstore.py`, `ligandry/system.py`.

### 7.11 `GET /api/runs/{id}/record`, `POST /api/runs/{id}/record/verify`, `PATCH /api/runs/{id}/record`

The sealed Record (UX_SPEC 6.8). Start seals the Plan; the Record grows with observations and gets its `record_hash`
when the run finishes.
```ts
interface RecordDoc {
  run_id: Id; plan_id: Id; plan_hash: string; record_hash: string | null; sealed_at: Timestamp; finished_at: Timestamp | null
  integrity: { stored: string | null; recomputed: string | null; matches: boolean | null } | null   // the Record's own check, below; null while the screen is not over
  is_example: boolean; is_trust_check: boolean; replicate_group: Id | null
  sentence: SentenceToken[]; sentence_plain: string                      // past tense
  plan: Plan                                                             // exactly as approved
  environment: { host: HostFingerprint & { os: string; distro_version: string | null; wsl_kind: string | null; gpus_detail: { index: number; name: string; memory_mb: number; driver: string; compute_cap: string | null }[] }   // gpus: the names; driver: the first GPU's
                 components: { id: string; version: string | null; sha256: string | null; source: string | null }[]; engines: { id: EngineId; version: string | null; limits: Limits }[]; components_lock: object }   // components also names pdb2pqr and propka when they added the protein's hydrogens
  inputs: { receptor: { id: Id; filename: string; sha256: string; prepared_sha256: string | null; atoms: number; retained: boolean; verify_url: string; preparation?: object }   // preparation: what the target preparation did (5.2 PreparedReceptor)
            library: { id: Id; name: string; sha256: string; total: number; selected: number; protonation?: object }; selection: SelectionDoc }   // protonation: the receipt of the analysis a protonation set was saved from (6.4)
  commands: { engine: EngineId; batch: string | null; argv: string[]; cwd: string; env_keys: string[] }[]   // redacted
  seeds: Record<EngineId, number[]>; effective_seeds: Record<EngineId, number[]>   // effective: what the engine reported (DLG 'Random seed')
  conformer_seed: number                                                 // the seed the molecules were prepared with: the screen's own, else the Plan's `molecules.shape_seed`, else 42; sealed with the Plan; the `CONFORMER_SEED` of an exported script (8.15)
  timeline: { stage: string; engine: EngineId | null; started_at: Timestamp; finished_at: Timestamp | null; seconds: number | null }[]
  receipts_summary: { confirmed: number; differs: number; not_verifiable: number; not_applicable: number; pending: number }
  decisions: Decision[]; acks: Ack[]; policies: { decision_id: string; policy: Policy }[]
  failures: { ligand: string; engine: EngineId; status: 'failed' | 'skipped' | 'not_attempted'; code: string | null; message: string }[]   // capped at 1,000; `failures_url` for the rest
  failures_url: string
  flexibility: PlanFlexibility & { audit_hash: string; engine_confirmed_summary: Record<EngineId, { confirmed: number; differs: number; not_verifiable: number }> }
  notes: { text: string; tags: string[]; updated_at: Timestamp | null }
  methods: string; citations: { engine: string; text: string; bibtex: string }[]   // also the citations of PDB2PQR and PROPKA when they prepared the protein
  hashes: { plan: string; result: string | null; audit: string }           // audit: the hash of the effective options and the stable part of the audit, so the same molecules audited with the same options give the same hash whichever job audited them (also flexibility.audit_hash)
  controls?: { names: string[]; roles: Record<string, 'control_binder' | 'control_nonbinder'>; no_role_counted_as_binder: string[]; read_from: string }   // the controls and roles the screen started with, so they are in its hash; absent for a screen without controls
  observed?: { status: string; started_at: Timestamp | null; finished_at: Timestamp; counts: object; active_s: number | null; funnel: object; summary: string; seeds: object; effective_seeds: object; versions: object
               host: object | null; devices: object | null; commands: Record<EngineId, string[]>; timeline: object[]; stopped_batch: object | null; epoch_reason: string | null
               failures: object[]; failures_total: number; molecules: number; prep_failed: number
               buckets?: Record<EngineId, Record<string, { max_free_bonds: number | null; params: Record<string, unknown>; command: string[] }>> }   // what the screen measured; active_s = the time it worked, on a monotonic clock, pauses and the days between sessions left out; buckets: for an engine whose Plan showed different values per band of free bonds, what each band's batches ran with (key: the band's number as text, 0 for the smallest; command redacted), absent for a screen from before the bands were applied
  schema: number; legacy: boolean; sealed_by: string                        // sealed_by 'ligandry.record.seal'
}
```
`record_hash` is the SHA-256 of the canonical JSON (1.3) of the Record without `notes`, `record_hash` and `integrity`; it exists once the screen has ended. The `controls`
block and the `audit` hash of a Record sealed before they existed are not recomputed: such a Record keeps the hash it had. **A read keeps the hash the Record was sealed with when its
screen finished and never replaces it**; `integrity` compares it with the hash of the Record as the stored results and the screen's meta make it now (`matches` is false when something a hash
covers changed after the seal), and is null while the screen is not over. A Record that was never hashed (a screen from before records were hashed) is sealed, once, by the first read.
A Record sealed before the host fingerprint of 2.8 was written keeps its old `environment.host` (GPU objects in `gpus`, `driver` null, the distribution's name in `distro_version`); readers accept both.

**Folders are redacted where a screen ends, and on every read.** What a screen observed (the commands as the engines ran them) is stored with the server's folders replaced (`<ligandry>` for the data
folder and the install prefix, `<home>` for the home folder; a folder that is the filesystem root, as a container's home can be, is never replaced), and the hash covers the document as it is stored, shown and
shipped. The API sends the Record through the same replacement for every field but `notes` (the person's own words), after `integrity` is computed from the content as sealed. A Record stored before this still
holds the real folders in `observed.commands` in the database and in `record.json` and keeps the hash it was sealed with, so `POST .../record/verify` still says it matches while the answer shows no folder
**[code: `record.public`, `runstore.finalize_record`]**. A screen that has its own copy of the protein (8.1) is verified against that copy: `receptor.sha256_now` is the hash of `<run>/receptor/<file>`, so
preparing or deleting the target changes neither the screen nor the verdict, and the check turns false only if the copy itself is altered.

`POST /api/runs/{id}/record/verify` → `{ receptor: { matches: boolean; sha256_now: string | null }; library: { matches: boolean | null }; record: { stored: string | null; recomputed: string | null; matches: boolean | null } }`
('Verify: the protein file on disk still matches', and the Record itself: `record.matches` is null while the screen is not over). `PATCH /api/runs/{id}/record` body `{ notes?: { text, tags } }` → the
notes only (everything else is sealed; **409** `SEALED` for any other key). Errors: 404. A legacy run started before plans existed has its
Record rebuilt from the stored config with `plan.legacy = true`; that is not an error.
Files: new `ligandry/record.py` (`<data>/runs/<id>/record.json`; canonical JSON hashing), `ligandry/runstore.py`.

### 7.12 `GET /api/runs/{id}/receipts`

Query 1.4 plus `verdict=`, `claim=`, `engine=`, `ligand=`.
```ts
interface Receipt {
  id: string
  claim: 'free_bonds' | 'box' | 'seed' | 'engine_version' | 'runs_and_stop_reason' | 'search_budget' | 'protein_used' | 'command' | 'frozen_bonds_held' | 'pose_inside_box' | 'files' | 'device'
  subject: { ligand: string | null; engine: EngineId | null; batch: string | null }
  planned: Figure | string | object; observed: Figure | string | object | null
  verdict: 'confirmed' | 'differs' | 'not_verifiable' | 'not_applicable' | 'pending'
  reason: string | null                                   // 'GNINA does not report this'
  source: { file: string | null; line: number | null; field: string | null }
  flag: 'ENGINE_DISAGREES' | 'FROZEN_MOVED' | 'POSE_OUTSIDE_BOX' | null   // a 'differs' receipt that invalidates a result
}
```
The `files` receipt of an engine (planned `{ expected }`, observed `{ complete, truncated }`) is `differs` when fewer outputs are `done` than were
expected (a molecule skipped by choice expects none), and its `reason` says how many are missing or incomplete and how many end before the closing line
(`ADG-DLG-TRUNCATED`); otherwise it is `confirmed`. In this version the `device`, `frozen_bonds_held` and `pose_inside_box` receipts are always `not_verifiable`: the engine log
is not parsed for the device, the Record holds no pose measurement (9.2 measures a molecule's poses when its page is opened), and pose centroids are not checked **[code]**.
For an engine whose Plan showed different values per band of free bonds (AutoDock-GPU's presets) the `command` receipt compares band by band: `planned` and `observed` are keyed by the band's label, each with the
command the Plan showed for that band (`buckets[].command`, 7.2) and the one the band's batches ran (`observed.buckets`, 7.11), and `differs` names the bands that differ beyond file paths; the
`runs_and_stop_reason` receipt names `nrun` per band when they differ. A screen from before the bands were applied is read as it always was **[code: `record.py`]**.

Response `Page<Receipt>` plus `summary: RecordDoc['receipts_summary']`. The free-bond receipt compares the written
`BRANCH` count with the DLG `Number of rotatable bonds` minus the flexible-residue count (I2) **[code: dlg.py parses the
total line only; the per-part lines are a parser change]**. Errors: 404.
Files: `ligandry/record.py`, `ligandry/dlg.py` (`parse_dlg` extended: `Random seed`, 'Number of ligand/flexres rotatable
bonds', stop reason as printed, the budget warning), `ligandry/engines/gnina.py` (log echo of the box when present).

### 7.13 `GET /api/runs/{id}/results/{ligand}/flex`

The molecule's `FlexAudit` after the run, with `engine_confirmed` and `frozen_verified` filled. `frozen_verified` is **measured** (I11):
every pose of every engine whose poses carry the audit's torsion tree (AutoDock-GPU, Vina-GPU, GNINA handed the PDBQT) is held to the
audit with the check of 9.2 (`frozen_check`), up to 200 poses per molecule. `ok` is true when no frozen bond of any measured pose changed
by more than `tolerance_deg` (1 degree); `poses` counts the poses measured and `of` those there were, so a pose that could not be measured
is visible; `by_engine` repeats it per engine (`ok: null` when none of that engine's poses could be measured; `moved` lists the pose numbers
with a frozen bond that moved). When nothing could be measured the field is `{ state: 'not_verifiable', reason }` with the reason in words,
never `ok`. Query: `drawing=0`. Errors: 404 (unknown run or a ligand not in the run: never another molecule's audit).
Files: `ligandry/prep/audit.py`, `ligandry/runstore.py` (`ligands` table), `ligandry/poses.py` (`frozen_verified`), `ligandry/frozen_check.py`.

---

## 8. `ligandry/api/runs.py`: screens (runs), results, ranking, comparison, exports

### 8.1 `POST /api/runs` (changed)

Two bodies are accepted; both go through the same audit and Decision gate (FX-7, MD18).

**New body** `{ plan_id: Id; name?: string }` (the legacy fields below are also read; `tags?: string[]` and `notes?: string` are kept on the screen) → **201** `{ id: Id; plan_id: Id; record_url: string; events_url: string; status: 'running'; gate: object }`
(`events_url` is the v2 stream, `/api/runs/{id}/events?v=2`; `status` and `gate`, the verdict of the audit and Decision gate, are the legacy extras).
The server re-verifies the Plan before starting: input hashes unchanged (receptor file, prepared receptor, library),
engines healthy, no open Decision, `over_limit_remainder` answered when the audit was sampled, an `Ack` present when
`mode` is `rigid`. The Plan keeps the flags of its controls (binder or non-binder) as it saw them; at Start they are read from the molecule set again and compared, and a
control flagged the other way, or un-flagged, since the Plan was reviewed is `PLAN_STALE`, with the change `control flags` (`path: 'molecules.controls'`; `before` and `after` map each
changed molecule to its role, the text names up to five). A molecule the Plan does not list is no change, and a Plan stored before it kept the flags has nothing to compare. The Plan is sealed into
the Record (with the controls and their roles, 7.11) and the draft becomes `started`.

**The screen keeps its own protein.** At the first Start the files the configuration names (the cleaned structure, the prepared PDBQT and the reference molecule an engine's box can name) are
copied into the screen's own folder (`<run>/receptor/`, the reference under `<run>/receptor/reference/`), and the stored configuration points at the copies (`receptor_kept: true`; `target_id`
stays as the provenance). The run document, the results, the receptor route (9.3), the Record's verification (7.11), a restart, a rescore and every export read the copy, so preparing the
target again, changing its choices or deleting it changes nothing about a screen that ran; a rescore of such a screen no longer stops when the target is gone. A screen started before this has no copy
and reads the path it has; a restart copies nothing, because the file may have changed since **[code: `runs._keep_the_receptor`]**.

Errors: **409** `PLAN_STALE` with `current: { plan: Plan; diff: PlanDiff }` (the fresh Plan and what changed, so the
Review shows 'Changed since you looked'; the diff can name the prepared protein, and a set whose control flags cannot be read is
also `PLAN_STALE`, as is a Plan whose remainder answer is not offered any more, 7.1); **409** `PLAN_STARTED` (the same `plan_id` already runs as a screen that has not ended: no second screen is
made; `fixes` opens the running screen; `current: { run_id, plan_id }`; a plan whose screen ended starts again as it always did);
**409** `DECISIONS_OPEN` with `current: { decisions: Decision[] }`; **409** `PLAN_INVALID` (the Plan has blockers, or its audit failed) and
`AUDIT_PENDING` (the molecules are still being checked); **409** `RIGID_ACK_REQUIRED`; **409** `ENGINE_UNHEALTHY` (`fixes`: repair);
**503** `E_SHUTTING_DOWN` (the server was asked to stop; a refused start leaves no screen behind); **403** `E_SERVER_PATHS_OFF`; **404** unknown plan; **422**.
```ts
interface PlanDiff { changes: { path: string; label: string; before: unknown; after: unknown; text: string }[]; comparable: boolean }
```

**Legacy body** (`RunIn` **[code]**: `name`, `receptor` path, `ligands[]` or `library_id`, `engines[]` with
`engine_id`, `params`, `workers`, `batch_size`, `timeout`, `box`, `ph`, `grid_spacing`) stays accepted with these
additive fields: `flexibility?: Partial<FlexibilityOptions>`, `receptor_id?: Id` (alternative to the path; `target_id` is the same thing under its older name), `seeds?: Record<EngineId, number[]>`,
`controls?: string[]`, `controls_first?: boolean` and `decisions?: Record<DecisionKind, Record<string, string>>` (the answers of a legacy caller: Decision kind, molecule name, option id).
The server builds an implicit draft and Plan (`Plan.legacy = true`), runs the gate and answers **201** `{ id, plan_id }`
as before, or **409** `DECISIONS_OPEN` / `RIGID_ACK_REQUIRED` with the Plan so the CLI can resolve them
(a CLI flag such as `ligandry run --answer over_limit=skip_and_list` **[D]**; today's CLI has no `run` command **[code]**). The gate is a no-op when no selected engine reads a prepared ligand
file (the test engines of `tests/test_api_runs.py` read none), so existing tests keep passing. Existing errors stay:
422 unknown engine, 422 missing receptor file, 422 empty library, 404 unknown library, 422 two ligand sources.
Server paths in the legacy body are refused with **403** `E_SERVER_PATHS_OFF` once `advanced.allow_server_paths` is false (1.1); `fields` names the fields that carried a path.

Files: `ligandry/runner.py` (`Campaign` takes a `Plan`; the audit gate sits in `_run_engine` before any file reaches an
engine: a ligand without an audit record is failed with `AUDIT_MISSING`, never docked), `ligandry/plan/planner.py`
(`plan_from_legacy(RunIn)`), `ligandry/record.py` (seal), `ligandry/runstore.py` (`runs` gains `plan_id`, `record_path`,
`stage`, `paused`, `is_example`, `is_trust_check`, `replicate_group`, `host`, `versions`, `created_at`, ...).

### 8.2 `GET /api/runs` (changed, additive)

Without paging parameters: the existing list (`id`, `name`, `status`, `created`, `finished`, newest first) **[code]**,
each row gaining `created_at`, `finished_at`, `stage`, `paused`, `target: { id, name } | null`, `molecules: number`,
`engines: EngineId[]`, `duration_s`, `flags: number`, `record_hash`, `is_example`, `tags`, `starred`, `plan_id`, `counts`, `total`. With `cursor` or
`limit`: `Page<RunRow>` (the rows are also under `runs`, the legacy alias) with query 1.4 plus `status=`, `tag=`, `starred=1`, `q=` and
`sort=created|-created|name|-name|status` (default `-created`).

`duration_s` is the time the screen worked, measured by the server with a monotonic clock, pauses and the days between sessions left out; it is null while the screen
runs, and for a screen from before this was measured it is finished minus started when the screen ended (that figure counts pauses). `target.name` is what the target
was called when the screen started: a later rename does not rewrite it. `flags` is failed plus skipped results.

### 8.3 `GET /api/runs/{id}` (changed, additive)

Existing fields stay: `id`, `name`, `status` (`queued|running|done|failed|stopped`, and `interrupted` for a screen found running after a restart), `config`, `created`, `finished`,
`counts` (`done`, `failed` over result rows), `active` **[code]**. `counts` gains `skipped`. Added:

```ts
interface RunDoc {
  // existing: id, name, status, config, created, finished, counts, active
  created_at: Timestamp; started_at: Timestamp | null; finished_at: Timestamp | null; updated_at: Timestamp   // finished_at: when the screen last ended; null while it is queued or running (a continued screen has no stale finish time); `finished` follows it
  elapsed_s: number | null              // the seconds the screen has worked, measured by the server on a monotonic clock, pauses and the days between sessions left out; live while it runs
  interrupted: boolean; resumable: boolean   // resumable: it stopped, failed or was interrupted and is not running, so it can be continued (POST .../restart)
  record_sealed: boolean; capabilities: Record<string, boolean>; starred: boolean; tags: string[]; notes: string | null
  script_unavailable_reason: string | null   // why no reproduction script can be made for this screen, in words; null when one can
  plan_id: Id | null; plan_hash: string | null; record_hash: string | null; draft_id: Id | null
  is_example: boolean; is_trust_check: boolean; replicate_group: Id | null
  stage: 'queued' | 'prep' | 'engine' | 'rank' | 'finished'; current_engine: EngineId | null
  paused: boolean; pausing: { waiting_for: string; eta_s: number | null } | null; stopping: boolean
  reconciled: { at: Timestamp; from: 'running'; to: 'stopped'; reason: string } | null   // a run found 'running' with no process after a restart [N]
  expected: { ligands: number; pairs: number; per_engine: Record<EngineId, number> }
  engines: {
    id: EngineId; status: 'waiting' | 'running' | 'done' | 'stopped' | 'failed' | 'skipped' | 'not_installed' | 'prep_failed' | 'unhealthy'
    expected: number; done: number; failed: number; skipped: number; pending: number
    batches: { done: number; total: number; current_started_at: Timestamp | null } | null
    rate_per_s: number | null; eta_s: number | null; eta_evidence: Evidence | null; source: 'engine_log' | 'batch' | 'per_ligand' | 'plan'
    message: string | null; seeds: number[]; version: string | null; device: string | null
  }[]
  funnel: { input: number; prepared: number; prep_failed: number; docked: number; failed: number; skipped: number; not_attempted: number }
  sentence: SentenceToken[]; sentence_plain: string
  banner: { protein: string; molecules: string; seed: string; skipped: string | null; policies: string[]; plan_short: string; stamp: 'rigid_body' | null; engine_changes: string[] }
  flexibility: { mode: 'flexible' | 'custom' | 'rigid'; ack: Ack | null; headline_plain: string; options_hash: string } | null
  versions: Record<string, string>; host: HostFingerprint | null; device: { id: string; name: string } | null
  notices: Notice[]                     // run-level notices (X-STOCHASTIC, engine warnings parsed so far): the newest 200
  notices_total: number                 // how many there are
  decisions_open: Decision[]            // always empty in this version: no Decision opens while a screen runs (8.6)
  problems: number                      // failed + skipped + invalid results + the pairs the screen never reached: the number the Problems page lists (8.7 counts.problems)
  last_event_seq: number; epoch: number; events_persisted: boolean
  urls: { events: string; results: string; ledger: string; log: string; record: string; receipts: string; report: string }
  summary: string | null                // the finished summary line: 'Finished: 1,193 of 1,198 molecules docked by AutoDock-GPU ... 7 have problems.'
  engines_by_id: Record<EngineId, object>; host_facts: object; devices: object; commands: Record<EngineId, string[]>   // legacy and detail: the lanes by engine id, the full detection document, the devices and the (redacted) commands
  seeds: object; effective_seeds: Record<EngineId, number[]>; gate: object; decisions: object; stopped_batch: object | null; prep: object; total: number | null; controls_first: object | null
}
```
`config` is the stored configuration with the server's folders redacted (`<ligandry>`, `<home>`) and without `overrides`, `ligand_dir`, `audited_by_plan` and `planned_ligand_names` (the
name of every molecule of a screen that took them from a set), which the run keeps and the document never shows. In `engines[]`, `expected` is what the engine is to dock (the molecules of
the screen less those skipped for it, planned or found over its limit), so `pending` is `expected` less what was docked or failed: a skipped row is not taken off twice, and a screen with
three skips and two molecules to dock does not read as finished while one is still running. A document that stored no `expected` falls back to the molecules of the whole set, and only
there do the skipped rows come off **[code: `runs._lane`]**.
`banner.protein` reads 'Protein held rigid', 'Protein predicted with the ligand', 'Protein can move', 'Protein treatment varies by engine' or, when every engine of the screen ignores the protein
(CellGemma), 'Protein not used'. The Sentence of such a screen says what it does ('Predicting how cells respond to 2 molecules with CellGemma (Balanced). The protein is not used.'; past tense once it
ended) and names no pocket, no box and no docking **[code: `plan/sentence.py`, `runs._plain_sentence`]**.
Errors: 404. Files: `ligandry/runstore.py`, `ligandry/runner.py` (per-ligand progress parsed from AutoDock-GPU `Job #N took`
lines **[N]**; reconcile on startup), `ligandry/plan/sentence.py`.

### 8.4 `PATCH /api/runs/{id}`, `DELETE /api/runs/{id}`

`PATCH` body `{ name?: string; notes?: string; tags?: string[]; starred?: boolean }` (`name` 1 to 200 characters, `notes` at most 20,000) → **200** `RunDoc`. `DELETE` answers one document in both forms:
```ts
{ ok: boolean; id: Id; deleted: boolean; frees_bytes: number; freed_bytes: number; keeps: string[]; files: number; bytes: number; results: number; message: string }
```
With `?preview=1` (or the legacy `confirm=0`) nothing is deleted: `deleted` is false, `freed_bytes` 0, `frees_bytes` what deleting would free, `keeps` what stays ('Molecule sets and targets they
used are kept', and the map cache), `files`, `bytes` and `results` what goes, `message` the sentence. Otherwise the screen, its results and its files are deleted (`deleted: true`,
`freed_bytes` = `frees_bytes`). Errors: 404; 409 `RUN_ACTIVE` (stop it first).

### 8.5 `POST /api/runs/{id}/duplicate`, `POST /api/runs/{id}/followup`

`duplicate` body `{ name?: string; changes?: JsonPatch[] }` (optional; RFC 6902 patches applied to the draft before it is stored) → **201** `DraftAnswer` built from the stored Plan (`draft.derived_from.kind = 'duplicate'`;
flexibility settings are editable again there: FX-11). `followup` body
`{ action: 'redock_max_accuracy' | 'repeat_3_seeds' | 'rescore_gnina_refinement' | 'check_boltz2' | 'save_molecule_set'; selection: { kind: 'names' | 'query'; names?: string[]; filter?: string; q?: string; top?: number }; replicates?: number; name?: string }`
(`replicates` 1 to 9, default 3, for `repeat_3_seeds`; the legacy spellings `repeat_seeds`, `rescore_gnina`, `save_set` and `duplicate` are still read, and so are `ligands` for `selection.names` and `top` for the top N of the main ranking)
→ **201** `DraftAnswer` prefilled from the finished plan:
```ts
interface DraftAnswer { draft_id: Id | null; stored: boolean; draft: Draft | object; library_id: Id | null; message: string; etag: string | null }
```
(`draft` is the Draft with its `id` when it was stored; for `save_molecule_set` nothing is drafted: `draft_id` is null, `stored` false, `library_id` names the new molecule set and `draft` is `{ library_id, ligands }`.)
Errors: 404; **422** `E_EMPTY_SELECTION` (the selection names no molecule). A screen from before plans existed is duplicated from its stored configuration; there is no error for it.

### 8.6 Control: `POST /api/runs/{id}/stop`, `POST /api/runs/{id}/pause`, `POST /api/runs/{id}/resume`, `POST /api/runs/{id}/restart` (changed semantics, same paths)

The three control answers share one document; `restart` answers like 8.1:
```ts
interface ControlDoc {
  ok: true; state: 'pausing' | 'paused' | 'running' | 'stopping'    // what the screen is doing now
  status: string; paused: boolean; stage: string | null; message: string      // the snapshot's, and a sentence for the page
  waiting_for?: string | null; eta_s?: number | null                          // pause: what it waits for
  discarding?: { engine: EngineId; batch: number | null; ligands: number } | null; keep_partial?: boolean | null   // stop
}
```

| Path | Body | Response | Semantics (binding; the interface prints these from `features`) |
|---|---|---|---|
| `/pause` | `{}` | 200 `ControlDoc` (`state: 'pausing'`, `waiting_for`, `eta_s`) | finish the molecule or batch in progress, then wait (today's `_gate` **[code]**); `paused` becomes true in `RunDoc` when the gate is reached; a screen that is ending answers `state: 'stopping'` |
| `/resume` | `{}` | 200 `ControlDoc` (`state: 'running'`) | continue; a screen that is ending answers `state: 'stopping'` and asks for a restart afterwards |
| `/stop` | `{ keep_partial?: boolean }` (default true) | 200 `ControlDoc` (`state: 'stopping'`, `discarding`, `keep_partial`) | ends now; the in-flight batch is discarded unless `features.stop_keeps_partial` and `keep_partial` (then finished DLGs of the batch are parsed and saved); `keep_partial` in the answer is what the stop does, not what this request asked: a second stop keeps the first one's choice |
| `/restart` | `{}` | 202 `{ id, plan_id, record_url, events_url, status, gate }` as 8.1 | continue from the **stored Plan** (not the receptor path **[N]**), skipping `done` and skipped pairs; check-then-launch is atomic (one lock per run id); the event `epoch` increments; a screen of a campaign is restarted the same way |

Errors: 404; 409 `RUN_NOT_ACTIVE` for pause/resume/stop on a finished run (unchanged); 409 `RUN_ACTIVE` for restart, also when the previous run of
the same screen has ended but its thread has not finished within 5 seconds; 409 `PLAN_STALE` for restart when the protein file is gone (restart refuses
instead of re-preparing silently; `fixes`: duplicate); 422 `E_RUN_NO_CONFIG` (nothing is stored to restart from) and `E_RUN_CONFIG_INVALID` (the stored settings cannot
be read: `cause` names the field; `fixes`: duplicate with the same choices; also for retry and the follow-up of 8.5); 503 `E_SHUTTING_DOWN` (the server is stopping).

No Decision opens while a screen runs in this version: there is no route that answers one, and `RunDoc.decisions_open` (8.3) is always empty. Every Decision is answered before
Start (7.1); a molecule of the unaudited remainder that the screen finds over an engine's free-bond limit is handled by the answer already given to
`over_limit_remainder`, and nothing is asked.

### 8.7 `GET /api/runs/{id}/ledger`, `POST /api/runs/{id}/retry`

The Problems page: every molecule-engine pair that did not produce a valid score, grouped by reason with the engine's own message kept, plus the pairs a screen that ended never reached
(no result row, and not skipped by choice): no failure is a count only. `GET` query 1.4 plus `status=`, `engine=`, `code=`, `q=` (a part of a name or of a message), `group=1` (grouped view).
```ts
interface LedgerDoc {
  counts: RunDoc['funnel'] & { by_engine: Record<EngineId, RunDoc['funnel']>; per_engine: Record<EngineId, { done: number; failed: number; skipped: number }>; funnel: RunDoc['funnel']
                               problems: number }   // problems: the rows of this ledger: the same number as RunDoc.problems
  groups: { code: string | null; title: string; engine: EngineId | null; count: number; raw: string | null; action: Fix; ligands_url: string; reason: string; ligands: string[] }[]   // 'Could not build the molecule' / "invalid SMILES" / 4
  rows: Page<{ ligand: string; engine: EngineId; status: 'failed' | 'skipped' | 'not_attempted' | 'prep_failed' | 'invalid'; scope: 'ligand' | 'engine' | 'run'; code: string | null; message: string; raw: string | null; flag: AuditFlagCode | null; retryable: boolean; decision_id: string | null }>
  total_rows: number
}
```
`counts.by_engine[engine].not_attempted` is what the engine was to dock (the molecules of the screen less those skipped for it) less what it docked or failed, so a skipped molecule is not taken off twice; a document that stored
no such count falls back to the molecules of the whole set **[code: `runs._lane`]**.
`POST /api/runs/{id}/retry` body `{ items: { ligand: string; engine: EngineId }[] | { group: string } | { all_retryable: true }; re_prepare?: boolean }` (the legacy `all_failed: true` and `codes: string[]`
are also read) → **202** `{ id: Id; retrying: number; retried: number; launched: boolean; message: string }` (`retrying` = `retried` = the pairs forgotten; `launched` is false when there was nothing to redo; the screen re-enters `running`
for those pairs and for the molecules never attempted; events continue in a new epoch). The failures are forgotten only once the relaunch is accepted: a retry that is refused leaves them, and their diagnosis, where
they were. Errors: 404; 409 `RUN_ACTIVE` (also when the previous run's thread has not finished within 5 seconds); 422 `E_RUN_CONFIG_INVALID` (8.6); 503 `E_SHUTTING_DOWN`.
Files: `ligandry/runstore.py` (`results.code`, `results.raw` columns; `status` gains `skipped`), `ligandry/runner.py`,
`ligandry/engines/autodock_gpu.py` (captures `Error:` lines per job **[N]**).

### 8.8 `GET /api/runs/{id}/log`

The persisted log (today logs vanish with the buffer **[N]**). Query: `offset` (line offset, default from the end),
`limit` (1..5000, default 500), `engine=`, `ligand=` (original or safe name), `stream=stdout|stderr|prep|all`, `q=`, `download=1`.
Response `{ lines: { n: number; ts: Timestamp; engine: string; ligand: string | null; stream: 'stdout' | 'stderr' | 'prep'; text: string; offset: number; line: string }[]; offset: number; next_offset: number | null; total: number; next: number; start: number }`
(`line` repeats `text`, `start` repeats `offset` and `next` is `next_offset` without the null: the legacy names, `start` is also read as a query) or a `text/plain` attachment of the filtered lines. Errors: 404. Files: `ligandry/runner.py` (`<data>/runs/<id>/log.jsonl`), `ligandry/runstore.py`.

### 8.9 `GET /api/runs/{id}/events` (changed)

Query: `v=1|2` (default 1 until M3 ends, then 2), `after`, `epoch`. v1 is today's stream unchanged (default `message`
events, integer ids, legacy type names and payloads **[code]**) with two fixes that are compatible with it: a request
for an id at or past the last event of a finished run gets `event: end` and a close (the hang **[N]**), and a
`: keepalive` comment every 15 s. v2 uses the envelope of 1.6 and the event types of section 11.2. After a server
restart, v2 replays non-log events from the persisted journal (`<data>/runs/<id>/events.jsonl`), in the order of their `seq`, so a finished run's
stream is complete; v1 keeps answering `end` when nothing is in memory **[code]**. Errors: 404.

### 8.10 Results: `GET /api/runs/{id}/results` (changed), `GET /api/runs/{id}/results.csv` (changed), `GET /api/runs/{id}/results.xlsx`, `GET /api/runs/{id}/results/summary`, `GET /api/runs/{id}/results/aggregates`

`GET /api/runs/{id}/results`: without `cursor`/`limit` the existing envelope `{ results: Row[], ranking?: Ranked[] }`
with `preset` and `method` query parameters **[code]** (unpaged, for compatibility; `include_failed=0` leaves out the rows that are not `done`). Every row keeps `run_id`, `ligand`,
`engine`, `status`, `score`, `direction`, `extras`, `pose_path`, `error`, `updated` **[code]** (`pose_path` stays but is
**deprecated**: it carries a placeholder, never a server path; use `poses_url`) and gains:
```ts
interface ResultRow {
  // existing: run_id, ligand, engine, status ('done' | 'failed' | 'skipped'), score (number | null), direction, extras (Record<string, number | null>), pose_path, error, updated
  updated_at: Timestamp
  score_figure: Figure; extras_figures: Record<string, Figure>    // the eight states; NaN and inf survive here [N: null today]
  code: string | null; raw: string | null                          // failure code and the engine's own line
  flex: FlexSummary | null
  notices: Notice[]                                                // ADG-BUDGET-CAP, ADG-NO-POSE, ADG-NOT-CONVERGED, GN-RANK, X-LIG-RIGID ...
  invalid: 'ENGINE_DISAGREES' | 'FROZEN_MOVED' | 'POSE_OUTSIDE_BOX' | null   // struck through and excluded from ranking
  pose: { best_pose_id: string | null; n_poses: number | null; engine_top_pose_id: string | null; in_box: boolean | null; format: string | null } | null
  poses_url: string | null
  seeds: number[] | null; replicate: number | null
  control: 'binder' | 'nonbinder' | null
  stop_reason: string | null                                       // as the engine printed it (HT11)
}
```
With `cursor` or `limit`: `Page<LigandResultRow>` keyed by **ligand** (one row per molecule with one cell per engine),
query 1.4 plus `engine=`, `preset=`, `method=`, `weights=`, `include_failed=1` (default 1; `0` leaves out, inside the paging, the molecules
with no finished result, and counts them in `hidden`):
```ts
interface LigandResultRow {
  ligand: string; rank: number | null; combined: Figure | null; complete: boolean | null
  thumbnail_url: string; control: 'binder' | 'nonbinder' | null; flags: ResultFlagCode[]; flex: FlexSummary | null
  is_hit: boolean | null                                          // a hit under the default hit rule of the summary (8.10 below), for the whole list; false while hit calls are withheld
  engines: Record<EngineId, { status: ResultRow['status']; score: Figure; extras: Record<string, Figure>; code: string | null; message: string | null; invalid: ResultRow['invalid']; best_pose_id: string | null; in_box: boolean | null; seeds: number[] | null; spread: Range | null; notices: string[]
                              ligand_efficiency?: Figure | null; lle?: Figure | null; receptor_mode?: string | null; cofactors_excluded?: boolean | null; excluded_cofactors?: string[] | null; waters_excluded?: boolean | null
                              na_tz?: object | null }>             // na_tz (5.9a): the AutoDock4Zn reading of a result whose maps carry TZ pseudo-atoms: `top`, `pool`, `pool_near`, `retyped`
  problems: number; status: string
  smiles?: string | null; heavy_atoms?: number | null; formal_charge?: number | null; protonation?: object | null
  ligand_efficiency?: Figure | null; lle?: Figure | null; chemotype?: object | null
}
```
The page also carries `columns` (one per engine: `{ id, engine, label, unit, direction, description, primary }`), `unfiltered` (the rows before the filters and `include_failed`) and `hidden` (what the
filters and `include_failed` took out together), and, **only when a ranking recipe is in force**, `ranking: { source: 'weights' | 'preset' | 'saved'; method; terms }`: `rank` is then the position in that
ranking (null for a molecule that lacks a term) and `combined` its score. Query `filter` may repeat and takes the clauses of 1.4; `sort` and `q` as in 1.4. The route has no `view` or `fields` parameter.
Ligand efficiency and LLE of a molecule are `ligand_efficiency` and `lle` (a `Figure` each, with the formula in 8.12); a ranking can use them as terms `<engine>.ligand_efficiency` and `<engine>.lle` (8.13).
`preset` accepts the existing ids (`dbsa`, `dbsa-legacy`, `vina+cnn` **[code]**, with `+` encoded) and the URL-safe ids
of `GET /api/consensus/presets` (`dbsa_legacy`, `vina_cnn`, `adg_gnina`, `boltz2_docking`, `efficiency_consensus`, ...); `weights=<json>` with
`method` (`minmax`, `rank` or `rrf`; **no default**: omitted, the method of the saved ranking, else `minmax`) gives a custom ranking. A `preset` named alone is ranked with the method its recipe declares in
`GET /api/consensus/presets` (`rrf` for `cofold_induced_fit` and `tri_paradigm`, whose terms have no common scale; `minmax` for the others, whichever spelling of the id), a `method` in the request still wins,
`weights` stay `minmax` unless a method is named, and a saved ranking keeps the method it was saved with; so `ranking.method` and the numbers of `/results`, `results.csv`, `results.xlsx` and the exports agree
**[code: `results._ranking_in_force`, `consensus.recipe_method`]**. A request that names no `preset` and no `weights` is ranked by the ranking saved for
the screen (8.13), else by the engines' own order. Errors: 404; 422 unknown preset or method (unchanged messages); 422 `E_CURSOR` (a cursor is opaque and bound to its view: sort, filters, search, failed rows and
ranking; a cursor of another view, or of a molecule that left the view, is refused); 422 `E_FILTER` (a filter the server cannot read).

`GET /api/runs/{id}/results.csv`: the existing columns and order stay (`ligand`, then `<engine>.score` and
`<engine>.<extra>` sorted) **[code]**; under a ranking (the request's `preset` or `weights`, else the one saved for the screen, 8.13) the columns are
`ligand,combined_score,complete`, one column per term of the recipe (`<engine>.<field>`, and `<engine>.ligand_efficiency` and `<engine>.lle`), and then the added columns. The added columns, after the
existing ones in this order: `status`, `error`, `code`, `state` (per row: `value|missing|not_applicable|nonfinite|failed|skipped`),
`flex_mode`, `flex_free_bonds`, `flex_rdkit`, `flex_frozen_by_user`, `flex_flags`, `flex_options_hash`,
`flex_engine_confirmed`, `flex_basis`, `torsional_term_kcal`, `seed`, `stop_reason`, `control_role`, `formal_charge`, `protonation_label`, `protonation_ph`,
`protonation_probability`, `receptor_mode`, `waters_excluded`, `validity_outcome`, `non_donor_metal_clash`, `record_hash`. Booleans are written lower-case
(today `True`/`False` **[N]**: a deliberate break, section 12), NaN as `NaN`, missing as empty. A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a
leading quote (a spreadsheet would run it as a formula; numbers are never touched, so `-8.0` stays a number). Query adds `header=1`
(`#` comment lines with the Sentence and provenance), `bom=1` (a UTF-8 byte-order mark for Excel) and the paging filters (`filter`, `q`, `sort`) so a filtered view exports exactly what is shown.
The answer is an attachment, `ligandry_<run id>.csv`.

`GET /api/runs/{id}/results.xlsx` is the publication workbook of the same view: a sheet `Results` with the units in its headers and a sheet `Units & Metadata`, ranked like the CSV
(query `preset`, `method`, `weights`, `filter`, `q`, `sort`; attachment `ligandry_<run id>.xlsx`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`). Text cells of a workbook are not
quoted: a workbook never reads them as formulas.

`GET /api/runs/{id}/results/summary` →
```ts
{ found: { text: string; hits: number; rule: HitRule; hit_names: string[]; hit_names_truncated: boolean; hit_gated: boolean; hit_gate: HitGate
           comparable: { protein: boolean; box: boolean; flexibility: boolean; engine_versions: boolean; seeds: boolean; text: string[]; not_comparable: string[] } }   // comparable is computed from the results: a flag is false only where the data show a difference
  control: { ligand: string; score: Figure; spread: Figure; kind: 'binder' | 'nonbinder'; chosen_by: string; n_binders: number; n_nonbinders: number } | null
  how_sure: { text: string; replicates: number; suggestion?: Fix | null }
  counts: { input: number; scored: number; with_problems: number; invalid: number; per_engine: Record<EngineId, { done: number; failed: number; skipped: number; pending: number; missing: number }> }
  per_engine: Record<EngineId, { docked: number; best: Figure; median: Figure; worst: Figure; receptor_mode: string | null; cofactors_excluded: boolean; excluded_cofactors: string[]; waters_excluded: boolean }>   // median: the statistical median of the engine's valid scores
  na_tz?: { measured: number; with_na: number; top_captured: number; captured: string[]; pool_poses: number; pool_near: number; retyped_molecules: number; capture_A: number; near_A: number; text: string } /* 5.9a */
  cofactor_warnings: { engine: EngineId; receptor_mode: string | null; cofactors_excluded: boolean; excluded_cofactors: string[]; waters_excluded: boolean }[]
  enrichment?: object | null; diversity?: object | null }
interface HitGate { gated: boolean; reason_code: string | null; reason: string | null; auc: number | null; auc_threshold: number
                    raw_hits: number; raw_hit_names: string[]; raw_hit_names_truncated: boolean   // what the rule would have called: raw_hit_names is a preview, raw_hits the count
                    failed_controls: string[]; failed_control_codes: Record<string, string> }       // control -> the code its engine gave for the failure (for example ADG-DLG-TRUNCATED)
type HitRule = { kind: 'beats_control'; text: string; applicable: boolean; margin?: Figure } | { kind: 'top_fraction'; fraction: number; n: number; small_set: boolean; effective_fraction: number; text: string; applicable: boolean }
             | { kind: 'top_n'; n: number; text: string; applicable: boolean } | { kind: 'score_threshold'; threshold: number; text: string; applicable: boolean }
```
The flat keys of the first API stay beside `found`: `rule`, `hits`, `hit_names`, `hit_names_truncated`, `hit_gated`, `hit_gate`, `not_comparable`, `engine`, `direction`, `unit`, `seeds`.
`?hit_rule=<kind[:arg]>` chooses the rule: `beats_control`, `top_fraction[:<fraction>]` (default 0.05), `top_n[:<n>]` (default 10) or `score_threshold:<number>`; `?control=<name>` names the control to compare with. The
default is server-computed (with a control that has a score: better than it by more than its spread between seeds, the weakest binder when several controls are binders; without: top 5 % by the main ranking) and
returned in `rule`; no threshold lives in the page (AC-RESULTS-03). The rule ranks by the main engine whatever ranking a request shows. A rule the server does not know is **422** `E_HIT_RULE`. Hit calls are **withheld**
(`hit_gated`; `hits` 0 and `hit_names` empty) when a designated positive control did not score, or when the controls' ROC AUC is at most 0.5 (`hit_gate.reason_code` `HIT_GATED_CONTROL_FAILED` or
`HIT_GATED_LOW_AUC`). `hit_names` lists at most 200 hits and `hit_names_truncated` says when there are more: whether one molecule is a hit is `is_hit` of its row or its page (the whole list).

`receptor_mode` says what an engine did with the protein: `holo` (the receptor as prepared), `sequence_only` (Boltz-2 reads the sequence), `protein_only` (DynamicBind removes the cofactors) or `not_used`
(CellGemma never reads the protein). An engine with `holo` or `not_used` strips nothing from the protein (`cofactors_excluded` and `waters_excluded` false, `excluded_cofactors` empty) and raises no entry in
`cofactor_warnings`; the other two always do **[code: `poses.engine_receptor_provenance`]**.

`GET /api/runs/{id}/results/aggregates` query `charts=distribution,size,agreement,matrix,overlap,profile,stability&top_n=20&bins=30` (a section that `charts` did not
name is absent; no `charts` means all; an unknown name is **422** `E_CHARTS`) → one shape (settled 2026-11-21 after the service and this text had drifted apart; the service
now emits exactly this, and `tests/test_aggregates.py` holds it):
```ts
interface Aggregates {
  engines: EngineId[]; n: number; top_n: number; row_cap: 20000
  distribution?: Record<EngineId, { edges: number[]; counts: number[]; n: number; unit: string | null; direction: 'lower_better' | 'higher_better' | null
                                    control: number | null; control_band: { low: number; high: number } | null }>   // one lane per engine; counts.length === edges.length - 1
  size?: Record<EngineId, { n: number; points: [number, number][] | null /* [free bonds, score] */; names: string[] | null /* one per point */
                            bins2d: object | null; slope_per_bond: { value: number; basis: string } | null }>      // AutoDock's torsional coefficient only on its own lane, with its source (L3)
  agreement?: { x: EngineId; y: EngineId; n: number; spearman: number | null; rank_points: [number, number][] | null; names: string[] | null; bins2d: object | null }[]
  matrix?: { engines: EngineId[]; spearman: (number | null)[][]; n: number[][] }          // full and symmetric; the diagonal is 1 (null under three molecules) and the engine's own count
  overlap?: { n: number; sets: Record<string, number>; members: Record<string, string[]> }  // key = engine ids sorted and joined with '&'; each molecule of the top-N lists is in EXACTLY one set
  profile?: {}; stability?: null                                                      // reserved: empty today, never an invented table
}
```
Points above `row_cap` (20,000) become `bins2d` and `points`, `names` and `rank_points` are null (UX_SPEC 6.3). `control_band` is null until replicates exist. Errors: 404; 422.
Files: `ligandry/results.py` (`aggregates`, `histogram`, `histogram2d`), `ligandry/api/results.py` (the `Aggregates` model and the route), `ligandry/consensus.py` (`combine` with custom `Term`s; Spearman), `ligandry/dlg.py`.

### 8.11 `GET /api/runs/{id}/results/{ligand}`

The molecule page's data (all engines). **404** for a name not in the run (never another molecule, HT22).
```ts
interface LigandDetail {
  ligand: string; smiles: string | null; rank: { position: number; of: number; top_pct: number } | null
  control: 'binder' | 'nonbinder' | null; flags: ResultFlagCode[]; flex: FlexSummary | null; status: string; problems: number
  is_hit: boolean; hit_gated: boolean; hit_gate: HitGate                                  // is_hit: under the default hit rule of 8.10, for the whole list
  engines: Record<EngineId, {                                                           // what the server sends of each engine (the cell of the results table)
    status: ResultRow['status']; score: Figure; score_value: number | null; direction: Direction | null; unit: string | null
    extras: Record<string, Figure>; ligand_efficiency: Figure | null; lle: Figure | null
    error: string | null; code: string | null; notices: string[]                         // notices: instance ids, '<code>:<ligand>', read from the results table
    flex: object; stop: { text: string; [k: string]: unknown } | null                    // stop: how the search ended, as the engine printed it (HT11)
    engine_version: string | null; seeds: unknown[] | null; key: string | null; batch: string | null
    has_pose: boolean; pose_id: string | null                                            // the pose the interface shows first (9.1)
    receptor_mode: string | null; cofactors_excluded: boolean; excluded_cofactors: string[]; waters_excluded: boolean
    na_tz: object | null                                                                // 5.9a
  }>                                                                                    // an invalid score is the Figure with `invalid: true` and its reason ('ENGINE_DISAGREES: ...'), and flex.valid false; there is no cell field for it
  provenance: { versions: Record<string, string>; seeds: object; box: BoxDoc | null; plan_id: Id | null }
  urls: { poses: string; flex: string; energy: string; contacts: string; log: string }
  heavy_atoms?: number; formal_charge?: number; protonation?: object; ligand_efficiency?: Figure; lle?: Figure; chemotype?: object   // when known
  medchem?: object                                                                      // estimates from the SMILES (not RDKit descriptors): MW, H-bond donors and acceptors, TPSA, logP labelled 'logP (estimate)', QED estimate
  sar_neighbors?: { ligand: string; smiles: string | null; rank: number | null; score: number | null; engine: EngineId; score_figure: Figure; delta_score?: number | null; delta_figure: Figure | null }[]
}
```
Not sent today, although earlier versions of this contract listed them: `safe_name`, `sequence`, `drawing`, `prep`, and per engine `spread`, `replicates`, `convergence`, `pose_choice`, `message`,
`raw`, `reads_file`, `command`, and a per-engine `invalid`. The molecule's drawing comes from the audit (7.5, 7.13) and its poses from 9.1; the range of the run energies of one docking is
`score.uncertainty` (`{ low, high, kind: 'run energies (same seed)' }`).
Files: `ligandry/runstore.py`, `ligandry/dlg.py`, `ligandry/prep/audit.py`.

### 8.12 `GET /api/runs/{id}/results/{ligand}/explain`

Query: `field=<engine>.<key>` (for example `autodock-gpu.score`, `gnina.cnn_affinity`, `autodock-gpu.ki_uM`, `autodock-gpu.ligand_efficiency`, `autodock-gpu.lle`).
Response **200**:
```ts
{ field: string; figure: Figure; what: string; how: string; how_sure: string; compare_with: string; source: string }
```
`source` is one sentence: the engine and its version, the seed, the plan, and what the engine confirmed of the free-bond count ('autodock-gpu <version>, seed 42, plan <plan id>, engine confirmed 14 free bonds').
Derived figures state their formula and constants in `how` (`Ki = exp(ΔG / RT)`, `R = 1.98719e-3`, `T = 298.15` **[code: dlg.estimate_ki]**); the `how_sure` of a Ki says what a ±2 kcal/mol score error does to it
(each end is a factor of about 29 from the middle, the two ends about 850-fold apart). A figure with no value has `state: 'missing'` and says that the engine did not report it.
Errors: 404; 422 `E_FIELD` (not `<engine>.<key>`, or an engine that did not score this molecule).

### 8.13 Ranking: `GET /api/runs/{id}/ranking`, `POST /api/runs/{id}/ranking`, `GET /api/consensus/presets`

`GET /api/consensus/presets` →
```ts
{ presets: { id: string; legacy_id: string | null; title: string; formula: string; terms: { source: string; weight: number; direction: Direction; label: string; unit: string }[]; method: 'minmax' | 'rank' | 'rrf'; compatibility: boolean; warning: string | null; engines: EngineId[] }[] }
```
with ids `adg_gnina`, `vina_cnn` (legacy `vina+cnn`), `boltz2_docking`, `cofold_induced_fit` and `tri_paradigm` (both `rrf`), `efficiency_consensus` (potency plus ligand efficiency: the AutoDock-GPU
score, the AutoDock-GPU `ligand_efficiency`, higher is better, and the GNINA `cnn_affinity`), `dbsa`, `dbsa_legacy` (legacy `dbsa-legacy`, `compatibility: true`, warning `DB-SCORE-DIR`).

`GET /api/runs/{id}/ranking` → `{ saved: { terms: ConsensusTerm[]; method; saved_at } | null; terms_available: { source, label, unit, direction, engine }[]; normalised: { ligands: string[]; columns: Record<string, (number | null)[]>; pareto: string[] | null }; ranking: { ligand: string; combined: number | null; complete: boolean; rank: number | null; pareto: boolean | null }[]; fingerprints: { groups: number; text: string | null } }`
(the normalised columns are what the browser's preview multiplies; the server's ranking is what exports use; AC-CONSENSUS-01). `terms_available` also lists `<engine>.ligand_efficiency`
(`kcal/(mol·atom)`) and `<engine>.lle` (`pKd − logP`, both higher is better) for the engines whose results have them.
`POST /api/runs/{id}/ranking` body `{ terms: { source: string; weight: number; direction?: Direction }[]; method: 'minmax' | 'rank' | 'rrf' }` (`method` defaults to `minmax`; a `direction` that is
left out is the one the server knows for the source) → **200** the same document (saved). Errors: 404; 422 `E_WEIGHTS` (no term, a weight negative or all zero, a `direction` that is not one of the two, or a source the server cannot place).

**The saved ranking is the screen's ranking.** Once a recipe is saved, a request that names no `preset` and no `weights` is ranked by it: the results table (rank, `combined`, `complete`, the default order),
the unpaged `ranking`, `results.csv` and `results.xlsx`, the top-n of an export, the molecule page's rank and the report's note. An explicit `preset` or `weights` still wins. The hit rule, enrichment and the
hit gating stay on the main engine, so a table's hit badges can differ from its rank column.
Files: `ligandry/consensus.py` (`PRESETS` keyed by the new ids with legacy aliases; `combine`), `ligandry/runstore.py` (`rankings` table).

### 8.14 `GET /api/compare`

Query: `a=<run id>&b=<run id>&mode=screens|engines|poses|replicates|molecules&x=<engine>&y=<engine>&ligands=<names>&cursor&limit`.
```ts
interface CompareDoc {
  a: { id: Id; name: string; engine: EngineId | null }; b: { id: Id; name: string; engine: EngineId | null }; mode: string
  available_engines: { a: EngineId[]; b: EngineId[] }
  plan_diff: PlanDiff
  comparable: { protein: boolean; box: boolean; flexibility: boolean; engine_versions: boolean; seeds: boolean; verdict: 'scores' | 'ranks_only'; banner: string | null }
  replicates: boolean                                   // same plan, different seeds
  rows: Page<{ ligand: string; score_a: Figure; score_b: Figure; delta: Figure | null; rank_a: number | null; rank_b: number | null; rank_change: number | null
               percentile_a: number | null; percentile_b: number | null; selectivity_class: string; pose_a: string | null; pose_b: string | null }>   // sorted by rank_a; rank_change = rank_b − rank_a: positive means the molecule ranks lower (a larger number) in b
  summary: { spearman: number | null; kendall_tau: number | null; n: number; top20_overlap: number; top20_jaccard: number | null; selective_a_count: number; selective_b_count: number; shared_top_count: number
             only_a: number; only_b: number; control: { name: string; a: Figure; b: Figure } | null }
  movers: { ligand: string; rank_change: number }[]    // the ten largest moves
}
```
Errors: 404; 422 (same id twice, unknown mode).

### 8.15 Exports: `POST /api/runs/{id}/exports`, `POST /api/runs/{id}/exports/preview`, `GET /api/exports/{id}`, `GET /api/exports/{id}/download`, `GET /api/runs/{id}/report`, `POST /api/export/script` (changed)

`POST /api/runs/{id}/exports`:
```ts
interface ExportIn {
  what: { kind: 'all' } | { kind: 'filter'; filter: string; q?: string } | { kind: 'selected'; names: string[] } | { kind: 'top'; n: number }   // 'top' follows the saved ranking (8.13)
  include: { table_csv: boolean; table_xlsx: boolean; table_parquet: boolean; best_pose_sdf: boolean; all_poses: { max: number } | null; pdbqt_poses: boolean; complexes_pdb: boolean; viewer_script: 'pymol' | 'chimerax' | null; figures: boolean; report_html: boolean; record_json: boolean; script: { format: 'bash' | 'slurm'; flavor: 'ligandry' | 'thesis' } | null; flex_audit_json: boolean; citations_bibtex: boolean; engine_outputs: boolean; maps: boolean }
  csv: { header_comments: boolean; bom: boolean }
}
```
The body is optional and every field has a default: `table_csv`, `table_xlsx`, `best_pose_sdf`, `complexes_pdb`, `report_html`, `record_json` and `flex_audit_json` are on; `table_parquet`,
`pdbqt_poses`, `figures`, `citations_bibtex`, `engine_outputs` and `maps` are off.
Response **202** `{ export_id: Id; job: JobRef; preview: ExportPreview; status_url: string }` with
```ts
interface ExportPreview { files: { path: string; bytes_estimate: number; count: number | null }[]; total_bytes_estimate: number; caps: { item: string; cap: number; of: number; text: string }[]; molecules: number }
```
(caps are shown before anything is produced: never silent). `POST /api/runs/{id}/exports/preview` takes the same body and answers **200** `ExportPreview` alone: nothing is written and no job starts.
`GET /api/exports/{id}` → `{ export_id: Id; run_id: Id; status: string; job: Job | null; files; bytes: number; ready: boolean; download_url: string | null; error: string | null; request: object }`;
an export that was cancelled reports `status: 'failed'` with an `error` text, and its download is 409 `NOT_READY`.
`GET /api/exports/{id}/download` → `application/zip` streamed, `Content-Disposition: attachment; filename="ligandry_<run name>_<short hash>.zip"`;
every non-CSV file embeds the plan hash and `record.json` is included whenever `record_json` is true (default true).
Errors: 404; 409 `NOT_READY` (the zip is still being built, or has no file; `error.cause` says which); 422 (`table_parquet` without the component: `fixes` installs it). Feature `export_jobs`.

The files of a zip, besides those named by `include`: `inputs/` (the molecules the script reads and the screen's own receptor file as `inputs/<receptor file name>`; when the receptor cannot be bundled, `inputs/RECEPTOR_NOT_BUNDLED.txt` says where
to put it), `engine_outputs/<engine>/<molecule>/...` (with `engine_outputs`), `ro-crate-metadata.json` and `MANIFEST.json` (the plan hash, the record hash, the run id, the time and the files); the preview lists them all. Poses of molecules whose names collapse to one file name
get a hash suffix, so none overwrites another. `figures/enrichment_roc.svg` is the ROC curve of the controls. Pose files (`best_pose_sdf`, `all_poses`, `pdbqt_poses`, `complexes_pdb`, the viewer script) are made only for results that have a pose: a screen of
CellGemma alone has none, so its zip holds the table, the workbook, the report, the Record and the rest without them, and its report says that the protein was not used **[code: `exports._done_cells`, `report.py`]**. The `record.json` of a zip is the sealed Record with the folders of the server replaced (UX_SPEC 11.1) and carries `export`:
```ts
interface ExportedRecord { exported_at: Timestamp; export: { hashes: { recipe: string; record_hash: string | null; content_hash: string; redacted: boolean; redacted_fields: string[] } } }
```
`recipe` says in words how a record hash is computed (7.11), `record_hash` is the sealed Record's hash (the one the Record page shows), `content_hash` the hash of the file as shipped by the same recipe (without `exported_at` and `export`),
and `redacted` is true, with the JSON pointers in `redacted_fields` (at most 100), when the export replaced folders the sealed Record still names: then the two hashes differ by design. `python -m ligandry.record record.json` prints whether a shipped file still matches its own
`content_hash` and whether it also matches the sealed `record_hash`.

`GET /api/runs/{id}/report` → `text/html` (print stylesheet; the Sentence, funnel, charts as inline SVG, top molecules
with pose images rendered server-side when available else their 2D drawings, flexibility summary, Methods, provenance; the top molecules follow the saved ranking and the report says so).
Query: `top=<n>` (1 to 500, default 20). Errors: 404.

`POST /api/export/script` (changed, `exports.py`): the existing body (`flavor`, `format`, `config`) keeps working
**[code]**; the body may instead carry `{ run_id: Id }` or `{ plan_id: Id }` (`flavor` and `format` optional; `library` names the molecule file the script reads, default `library.smi`, and `workdir` where it works,
default `./ligandry_run`), in which
case the script is generated from the stored Plan for **every** selected engine (not only AutoDock-GPU **[code]**) with
every effective parameter (I15, HT12), the flexibility options passed to the embedded worker, and the limits re-checked
in the script. The `RECEPTOR=` of a script is a file name inside the work folder. The AutoGrid and AutoDock stages are written only for a screen with AutoDock-GPU, with the flags the adapter uses, and each ligand is run with `--xmloutput 1`
as the runner does. Response `text/plain` as today. Errors: existing 422s, and 422 for a screen with flexible residues, for a GNINA run whose box comes from a reference ligand, and for a screen with no engine; 404 unknown run or plan. A screen for which no script
can be made says why in `RunDoc.script_unavailable_reason` (8.3).

A script has two seeds. `SEED` is AutoDock-GPU's alone (`--seed`; a screen without that engine has no `SEED`). `CONFORMER_SEED` is the RDKit ETKDG seed of the ligand preparation, the one
the screen prepared its molecules with: the screen's `conformer_seed`, else the stored Plan's `molecules.shape_seed`, else 42. The Plan door passes the Plan's own, the config door reads a `seed`
given the old way when no `conformer_seed` is given, and the Record names it (`conformer_seed`, sealed with the Plan), so a script run on another computer builds the conformers the screen built.
A `config` may carry `extra_stages`: a list of at most 20 lines, each one plain command of 1 to 200 letters, digits, spaces and `. _ / : = , + @ % -` (no quote, `$`, backtick, `;`, `&`, `|`, `<`, `>`,
parenthesis, backslash, `#`, wildcard, tab, new line or character outside ASCII), added one line each after the script's own stages; anything else is **422** `E_VALIDATION`, for either flavour, and the answer
does not repeat what was refused. The stages the server writes itself for a screen's other engines (GNINA) are never read from a config. The `thesis` flavour uses a receptor that is already a PDBQT as it is (the file the
zip carries) and prepares a PDB with MGLTools, as the thesis does. The `results.csv` the script writes is quoted like the screen's own (`ligandry/csvtext.py`, embedded in the script as the DLG parser is).

The `citations.bib` of a zip cites the engines the screen used (and AutoGrid4 beside AutoDock-GPU), then PDB2PQR and PROPKA when the Record says PDB2PQR added the protein's hydrogens (neither when it knows nothing of the
preparation: a supplied PDBQT, or a target prepared again since the plan), then Meeko and RDKit, so it names the same tools as the Record's own `citations` list. CellGemma is cited by its model card, which cites no paper
**[code: `exports.preparation_tools`, `exports._citations`, `record._citations`]**.
Files: new `ligandry/exports.py` (zip builder, CSV with the new columns, SDF properties), new `ligandry/report.py`,
`ligandry/export.py` (per-engine sections; `flexibility` in the embedded job), `ligandry/prep/meeko_worker.py` (shared with the export).

### 8.16 Campaigns: `GET /api/campaigns`, `POST /api/campaigns`, `POST /api/campaigns/preflight`, `GET /api/campaigns/{id}`, `DELETE /api/campaigns/{id}`

A campaign docks one molecule set against one target under several water treatments, with several engines and replicate seeds: a matrix of cells, each cell a set of screens (one per seed). Owner:
`ligandry/api/campaigns.py`. The campaign's screens are ordinary screens (8.1 to 8.15).
```ts
interface TreatmentIn { id: string; label?: string | null; waters?: 'remove' | 'keep' | 'selected'; selected_waters?: string[] }     // id 1 to 64 characters; the water treatment of 5.12
interface CampaignIn {
  name: string                                                    // 1 to 120 characters
  base_receptor_id: Id; library_id: Id
  treatments: TreatmentIn[]; engines: EngineId[]                  // at least one of each
  replicates?: 1 | 3 | 5                                          // default 3
  seed_base?: number                                              // default 42
  pocket?: { center: Vec3; size: Vec3 } | null                    // default: the target's first saved pocket, else its bounding box
  control_group?: string[]; controls_first?: boolean; notes?: string | null
  launch?: boolean                                                // default true: start the screens now
  decisions?: Record<DecisionKind, Record<string, string>>        // the answers of the start gate, as POST /api/runs takes them: Decision kind, molecule name, option id
}
interface CampaignPreflight {
  n_treatments: number; n_engines: number; replicates: number; n_ligands: number
  n_total_cells: number; n_active_cells: number; n_deduplicated_cells: number; n_runs_to_launch: number   // an engine that does not see the waters (Boltz-2: sequence only; DynamicBind: polymer only; CellGemma: the protein is not used) runs one cell, and its other treatments are deduplicated to it
  applicability?: object[]; warnings?: string[]
}
interface Campaign {
  id: Id; name: string; status: 'queued' | 'running' | 'done' | 'failed' | 'stopped' | 'interrupted' | 'partial'
  base_receptor_id: Id; library_id: Id; replicates: number; seed_base: number
  treatments: object[]; engines: object[]
  cells: { cell_id: string; treatment_id: string; engine_id: EngineId; active: boolean; deduplicated_to: string | null; run_ids: Id[]; status: string; n_runs: number
           summary: object; seed_runs: object[]; per_ligand: ReplicateStats[] }[]              // a deduplicated cell repeats the statistics of the cell it collapsed into; its status reads 'deduplicated (<status>)'
  matrix_rows: { treatment_id: string; treatment_label: string; waters: string | null; ligand: string
                 engines: Record<EngineId, { cell_id: string; active: boolean; deduplicated_to: string | null; status: string; unit: string; direction: Direction; stats: ReplicateStats | null }> }[]   // one engine's scale is never mixed with another's
  scale_warning?: string | null; created_at?: string | null; preflight?: CampaignPreflight | null
}
interface ReplicateStats {                                        // per molecule, over the seeds of a cell
  ligand: string; n_seeds: number; n_planned: number; n_succeeded: number; n_converged: number; n_convergence_unknown: number; convergence_rate: number | null
  mean: number | null; sd: number | null; median: number | null; min: number | null; max: number | null; iqr: number | null     // plus the cross-seed pose stability
}
```
A seed is converged only when the engine said its own convergence test ended the search; one that stopped at a limit is not, and one whose engine said nothing (every engine but AutoDock-GPU) is counted apart in
`n_convergence_unknown`, never as converged. `convergence_rate` is the converged seeds over the seeds that were planned (`n_planned`, else those observed), and null when no seed's stop was explained at all: a screen of
engines that say nothing never reads 100 %. The campaign's `status` is one word for its cells: `done` or `failed` when all are, `running` while any runs or waits next to others, the shared word when all share one
(`stopped`, `interrupted`, `queued`), else `partial`.

| Method and path | Request | Response | Errors |
|---|---|---|---|
| `GET /api/campaigns` | | `{ rows: { id, name, status, base_receptor_id, library_id, replicates, n_treatments, n_engines, n_active_cells, n_deduplicated_cells, n_runs, created_at }[] }` | |
| `POST /api/campaigns/preflight` | `{ base_receptor_id, library_id, treatments, engines, replicates? }` | 200 `CampaignPreflight`: the matrix before anything is created | 404 `E_NOT_FOUND` (set); the target's own errors; 422 `E_NO_LIGANDS` (empty set), `E_ENGINE_UNKNOWN` |
| `POST /api/campaigns` | `CampaignIn` | **201** `Campaign` (with `preflight`) | as the preflight; the start gate runs first, as for `POST /api/runs`: 409 `DECISIONS_OPEN` for a supplied PDBQT that would be docked as one rigid piece without a recorded answer in `decisions`; nothing is created when it refuses |
| `GET /api/campaigns/{id}` | | 200 `Campaign` | 404 `E_NOT_FOUND` |
| `DELETE /api/campaigns/{id}` | | 200 `{ ok: true; id: Id }`: removes the campaign's record; its screens stay | 404 `E_NOT_FOUND` |

Creation is atomic: when it fails after some screens were made, the screens already launched are stopped and waited for, then every screen row, its folder and the campaign are removed (a screen that does not stop in time keeps its
row and then its campaign too, so no screen is left without its campaign). A treatment's water choice, the pH and the histidine forms of the target pass through to each cell's variant (5.12), and the run configurations carry the
`histidines`. Screens a restart leaves `running` or `queued` read as `interrupted` once their process is gone (8.3).

### 8.17 Rescoring a saved pose: `POST /api/runs/{id}/rescore`, `GET /api/runs/{id}/rescores`

Fixed-geometry rescoring of a docked pose across receptor and water treatments, without re-docking: GNINA `--score_only` (or `--minimize` when asked) on the pose's own coordinates, once per treatment. Owner:
`ligandry/api/rescore.py`; records are kept in `<data>/runs/<id>/rescore/<rescore id>.json`.
```ts
interface RescoreIn {
  ligand: string; source_engine: EngineId; pose_rank?: number          // pose_rank default 1; it is the engine's own number of the pose (`n` of the pose list, 9.1: run 92 of an AutoDock-GPU search is 92), not a position in a ranking
  rescore_engine?: 'gnina'; cnn_scoring?: string                       // defaults 'gnina' and 'rescore'; any of the GNINA modes of 4.17
  minimize?: boolean                                                   // default false: the geometry stays fixed
  treatments: { id: string; label?: string | null; receptor_id?: Id | null; waters?: 'remove' | 'keep' | 'selected'; selected_waters?: string[] }[]   // at least one; id 1 to 64 characters
}
interface RescoreRecord {
  rescore_id: string; run_id: Id; ligand: string; source_engine: EngineId; rescore_engine: EngineId; pose_rank: number; pose_id: string; cnn_scoring: string; minimize: boolean; fixed_geometry: boolean; created_at: Timestamp
  treatments: { id: string; label: string | null; waters: string; selected_waters: string[]; status: 'done' | 'failed'; error: string | null
                vina_affinity: Figure; cnn_score: Figure; cnn_affinity: Figure; cnn_vs: Figure; delta_vina_kcal: number | null; delta_cnn_score: number | null; delta_cnn_affinity: number | null   // deltas from the first treatment
                water_contacts: WaterContacts; variant: object }[]
}
interface WaterContacts {
  water_count: number; min_water_dist_A: number | null; nearest_water_id: string | null; clash_count: number; hbond_candidate_count: number     // every count is of waters
  clash_cutoff_A: 2.4; clash_overlap_A: 0.4; hbond_window_A: [2.4, 3.5]; hbond_elements: ['N', 'O']
}
```
`POST` → **200** `RescoreRecord` (the record is stored); `GET` (query `ligand`) → `{ run_id: Id; rows: RescoreRecord[] }`, newest first. A water is a **clash** when a ligand heavy atom is closer than that atom allows: a ligand N or O closer than 2.4 Å (nearer than any
hydrogen bond), any other atom closer than the sum of its van der Waals radius and the water oxygen's (1.52 Å) minus 0.4 Å. A water is a **hydrogen-bond candidate** when the nearest ligand N or O (never a carbon) lies 2.4 to 3.5 Å from it;
`min_water_dist_A` and `nearest_water_id` still come from the nearest heavy atom of any element. Errors: 404 `E_NOT_FOUND` (no result of that molecule with that engine in the screen); 422 `E_NO_POSE` (the result has no saved pose),
`E_RESCORE_UNSUPPORTED` (a rescoring engine other than GNINA: AutoDock-GPU, Vina-GPU, Boltz-2, DynamicBind and CellGemma have no fixed-pose rescoring, and `cause` says why; CellGemma makes no pose, so a result of it is also `E_NO_POSE` as the source), `E_VALIDATION` (a `cnn_scoring` that is not a GNINA mode, or no treatment); 503
`ENGINE_NOT_INSTALLED` (GNINA is not installed). A treatment is built from the target's variant (5.12); when the target is gone, a screen that has its own copy of the
protein (8.1) has the water treatment applied to that copy, and any other screen is refused with the target's own error **[code: `rescore.py`]**.

### 8.18 `POST /api/runs/estimate`: what a screen would take, before it is started

The body is the one `POST /api/runs` takes (8.1): `{ plan_id: Id; name?: string }`, or the legacy fields. The server runs the same checks as Start (the Plan is re-verified, the gate is passed, the molecules are read) and **starts nothing**: the answer is the time and hardware the
screen would use, in the shared shape below, from the engines' own estimates for this molecule set (the Plan's `engines[].estimate`, 7.1) and the memory each engine holds on the GPU.

```ts
interface JobEstimate {                                             // one shape for every kind of job: screens (8.18), CABS-flex studies (10A.2), and what an operator sees before approving either
  kind: string                                                      // 'screen', 'cabs.flex', 'cabs.peptide', 'cabs.dock'
  title: string; summary: string                                    // 'Protein flexibility', '1,204 molecules with AutoDock-GPU and GNINA'
  seconds: { low: number; typical: number; high: number }           // wall-clock, one job alone on the machine
  evidence: 'measured' | 'calibrated' | 'estimated'                 // measured: this very job ran before; calibrated: a fit to runs on a machine of this kind; estimated: a rule of thumb
  stages: { id: string; label: string; seconds: number; resource: 'cpu' | 'gpu'; threads: number; vram_mib?: number }[]      // a stage on the GPU holds the card for its seconds; any other stage occupies `threads` cores
  hardware: { gpu: { needed: boolean; device: string | null; vram_mib: number | null; gpu_seconds: number }
              cpu: { threads: number; core_seconds: number }
              memory_mib: number | null; disk_mib: number | null }
  cost: { gpu_hours: number; cpu_core_hours: number; energy_kwh: number; money: { amount: number; currency: string; basis: string } | null }   // money only when the owner priced something (below); otherwise null, never a guess
  notes: string[]; warnings: string[]
}
```
`seconds.typical` is the sum of the stages when the job runs alone; when another job holds the GPU the job waits first, and the wait is not in the number. `low` is `typical x (1 - spread)` and `high` is `typical x (1 + 1.5 x spread)`: jobs run long more often than short.
`evidence` is the weakest of what stands behind the stages. A screen lists each engine as stages (`autodock-gpu`, `gnina`, ...), in order. **Cost.** `gpu_hours` and `cpu_core_hours` are the stages' seconds on the GPU and the cores they occupy; `energy_kwh` is those seconds times a nominal draw (9 W per busy core, 300 W for the card; an order of magnitude, not a reading). `money` is `null`
until the owner says what things cost, and then it adds what was priced: energy at a price per kWh, GPU hours at a rate, core hours at a rate, with `basis` naming what was added (`"0.2 per kWh + 1.5 per GPU hour"`). The rates are the environment variables `LIGANDRY_COST_KWH`, `LIGANDRY_COST_GPU_HOUR`,
`LIGANDRY_COST_CORE_HOUR`, `LIGANDRY_COST_CURRENCY` (a label up to 8 characters), and, for the nominal draw, `LIGANDRY_COST_CORE_WATTS` and `LIGANDRY_COST_GPU_WATTS`; a value that is not a non-negative number is ignored. They are read on every call. On the hosted service the operator's view
of a submission (`GET /api/operator/submissions`) prices the stored estimate again at the gateway's current rates, so a change of price applies to what is waiting; the tester's view shows hours and energy, not the operator's prices. Errors: those of `POST /api/runs` (404, 409, 422)
**[code: `ligandry/api/runs.py`, `ligandry/estimate.py`, `ligandry/estimate_run.py`]**.

---

## 9. `ligandry/api/poses.py`: pose and receptor files for the viewer, energy, contacts

Format decision (UX_SPEC 6.5, **[V there]**): ligand poses are served as **SDF** with bond orders from the template
molecule and hydrogens, the receptor as **PDB** in the docking frame; PDBQT only on request. Boltz-2 complexes are in
their own frame and are superposed on the receptor on the server (`frame: 'prediction'`). DynamicBind poses are not
collected by the adapter today **[code]**; until they are, its listing says so and serves nothing.

### 9.1 `GET /api/runs/{id}/results/{ligand}/poses`

Query: `engine=` (default all). **404** for a ligand not in the run (never another molecule).
```ts
interface PoseListDoc {
  ligand: string
  engines: Record<EngineId, {
    available: boolean; reason: string | null; code?: string | null   // 'This engine's poses are not saved yet.' (DB-POSES-LOST); CellGemma makes no pose: available false, native_format 'none', code 'VAL-NO-POSES', 'CellGemma predicts gene expression, not a position in the protein: there is no pose.'
    native_format: 'pdbqt' | 'sdf' | 'pdb' | 'none'; frame: 'receptor' | 'prediction'
    best_pose_id: string | null; engine_top_pose_id: string | null
    pose_choice?: { shown: 'best_vina'; pose: number; gnina_favourite: number; id: 'GN-RANK'; text: string }   // GNINA only: which pose the numbers are for, and which pose GNINA ranks first
    note?: string | null                                       // GNINA: 'RMSD to the best-Vina pose: heavy atoms in file order, no symmetry correction'
    clusters?: unknown; n_runs?: number | null; na_tz?: object; cross_engine_rmsd_A?: Record<EngineId, Figure>   // clusters of the DLG; na_tz (5.9a): the summary of the poses' NA-TZ readings
    poses: {
      pose_id: string; index: number; run: number | null       // AutoDock-GPU: LGA run number; GNINA: pose order in the SDF
      cluster: { rank: number; size: number; lowest_energy: number; mean_energy: number } | null
      scores: Record<string, Figure>                           // per pose: energy / minimizedAffinity, CNNscore, CNNaffinity, CNN_VS, variance, lddt, confidence
      rmsd_to_best_A: Figure; rmsd_to_reference_A: Figure | null; rmsd_to_control_A: Figure | null
      rmsd_symmetry_to_best_A: Figure                          // the RMSD to the best pose after the molecule's symmetry is taken into account
      is_best: boolean; is_engine_top: boolean; in_box: boolean | null; centroid: Vec3 | null
      na_tz?: { min_distance_A: number | null; atom: number | null; n_na: number; captured: boolean; near: boolean }   // 5.9a: only for a pose with an NA atom, on a TZ run
      atoms: number | null; checks_frame: string; checks: object | null   // the quick plausibility checks of the pose (never a filter: 9.6 is the diagnostic)
      backbone_rmsd_A?: Figure; pocket_backbone_rmsd_A?: Figure; plddt_mean?: number   // Boltz-2 and DynamicBind: how far the predicted protein is from the receptor
      protein_url?: string; complex_url?: string               // a prediction with its own protein: GET .../poses/{pose_id}?format=pdb&part=protein | complex
      url: string                                              // GET /api/runs/{id}/poses/{pose_id}
    }[]
  }>
}
```
`pose_id` is opaque and URL-safe (implementation: `urlsafe_b64(json([engine, safe_name, index]))` without padding, so no
table is needed; clients never decode it). Files: `ligandry/dlg.py` (`parse_dlg`: `energies`, `clusters`, `breakdown`
per run; the cluster parser accepting `+` energies is a required fix **[N]**), `ligandry/engines/gnina.py` (per-pose tags),
`ligandry/runstore.py` (`poses` cache table), new `ligandry/poses.py`.

### 9.2 `GET /api/runs/{id}/poses/{pose_id}`

Query: `format=sdf|pdb|pdbqt|cif` (default `sdf`; `cif` is accepted by the parameter but refused with **422**: mmCIF output is not available in this version),
`part=ligand|protein|complex` (default `ligand`; `protein` and `complex` serve the protein a prediction made and the two together, as PDB, for the poses that carry `protein_url`, 9.1),
`hydrogens=1|0` (default 1; `0` strips the hydrogens from an SDF or PDB), `meta=1` (JSON metadata instead of the
file), `download=1`, `validity=1` (below). Response **200** `chemical/x-mdl-sdfile`, `chemical/x-pdb` or `chemical/x-pdbqt`;
headers `X-Ligandry-Frame: receptor|prediction`, `X-Ligandry-Pose-Id`, `X-Ligandry-Ligand`, `X-Ligandry-Engine`, `X-Ligandry-Part`, `X-Ligandry-Sha256`,
`ETag`. SDF properties carry the pose scores, `flex_free_bonds`, `flex_options_hash`, `seed`, `plan_hash`.
`meta=1` → `{ pose_id; ligand; engine; index; format_native; frame; scores; atoms; sha256; source: { file: string; model: number | null };
moved_bonds: MovedBond[] | null; bond_roles: BondRoles; frozen_check: FrozenCheck; centroid; in_box; url }`.

`bond_roles` is **the audit's plan drawn on this pose, never a measurement of it** (`measured` is always `false`); what the engine
did with the plan is `frozen_check` and `moved_bonds`, below:

```ts
interface BondRoles {
  available: boolean
  measured: false
  basis: 'audit'
  reason: string | null                  // why not, in words (catalogue `results.pose_roles.*`), when `available` is false
  code: 'NO_AUDIT' | 'NO_DRAWING' | 'ENGINE_DECIDES' | 'ENGINE_CHOSE' | 'NO_SDF' | 'NO_POSE_GRAPH' | 'NO_MATCH' | 'TOO_SYMMETRIC' | null
  atoms: number | null                   // atoms of the SDF the indices below count (`format=sdf&hydrogens=1`, the default): a client refuses a file that differs
  bonds: { a: number; b: number; state: 'free' | 'frozen' | 'cut'; reason: BondReason | null }[]   // a < b, atom positions from 0 in that SDF; `reason: 'user'` = frozen by you
  ambiguous: number                      // bonds left out because an identical bond (a twin) has another role, so which is which is unknowable
  unmarked: number                       // bonds that cannot twist (double, aromatic, ring, one atom hanging off): not marked, the audit's list has them
  hydrogens: boolean | null              // whether the polar hydrogens took part in the match (false: the two files' hydrogens differ, only heavy atoms matched)
}
```
The audit numbers its atoms by the prepared molecule and a pose SDF follows the template SMILES (AutoDock-GPU, Vina-GPU) or the
input file (GNINA), so **no index is copied across**: `ligandry/atom_map.py` matches the molecule's graph in the audit's `drawing`
(heavy atoms and polar hydrogens; the heavy atoms alone when the files' hydrogens differ) to the pose's, certifies one explicit
isomorphism, and gives a pose bond a role only when every match agrees about it. The free bonds so placed equal, bond for bond,
the BRANCH bonds of AutoDock's own output on every real molecule tried (`tests/test_atom_map.py`, `tests/test_poses.py`).
Available for AutoDock-GPU, Vina-GPU and GNINA when GNINA was handed the prepared PDBQT (`input_file_for`: settings that differ
from plain defaults, a chosen PDBQT, no cut ring); `ENGINE_CHOSE` when GNINA read the SDF and chose its own bonds,
`ENGINE_DECIDES` for Boltz-2 and DynamicBind, `NO_AUDIT` for a molecule that came as a PDBQT. The roles are the same for every
pose of a molecule; the indices are per pose because the file is.
**`frozen_check` is the plan held to the pose, measured** (UX_SPEC I11):

```ts
interface FrozenCheck {
  state: 'verified' | 'violated' | 'not_measured'
  basis: 'measured'
  tolerance_deg: number                  // 1: three coordinate decimals are worth about a tenth of a degree on a bond; real runs hold frozen bonds to 0.11 degrees or less
  checked: number                        // frozen bonds whose angle could be read on both molecules
  max_change_deg: number | null          // the largest change among them
  moved_frozen: number                   // how many changed by more than the tolerance
  worst: { a: number; b: number; reason: BondReason | null; dihedral_change_deg: number } | null   // the frozen bond that changed most
  free: { checked: number; turned: number; max_change_deg: number | null }   // what the engine did with the bonds it was allowed to turn
  atoms: number | null                   // the atoms of the SDF the bond numbers of `moved_bonds` count (as `bond_roles.atoms`)
  code: 'NO_PREPARED' | 'PREPARED_CHANGED' | 'NO_TIE' | 'NO_FROZEN' | BondRoles['code'] | null   // why nothing was measured
  reason: string | null                  // in words (catalogue `results.frozen_check.*`, or the reason `bond_roles` gave), when `not_measured`
}
interface MovedBond { a: number; b: number; declared: 'free' | 'frozen'; reason: BondReason | null; dihedral_change_deg: number }
```
The dihedral angle around each bond declared free or frozen is read on the molecule the engine was handed (the prepared PDBQT, found
beside the audit and accepted only when its SHA-256 is the audit's `file.sha256`) and on the pose, over every pair of heavy neighbours
of its two ends, never through a bond the preparation cut (a macrocycle's opened ring bond joins atoms the torsion tree does not hold
together) or the audit could not give a role (an identical twin has another one). For a frozen bond this angle is unchanged by everything
an engine may do (the neighbours across a free bond lie on its axis), so any change is the engine not keeping to the plan. `violated` is a frozen bond that changed by more than `tolerance_deg`;
`verified` is none did **and at least one frozen bond could be read**; with none readable the answer is `not_measured` and says why,
never `verified`. The two files' atoms are tied by the engine's own record, never by a guess: AutoDock-GPU and Vina write the atoms
of the file they were handed in its order and keep its `REMARK` lines, and the pose SDF follows the template SMILES (`REMARK SMILES IDX`); GNINA handed the PDBQT
writes the PDBQT's atoms in its order. All were checked on real output (AutoDock-GPU, AutoDock Vina 1.2.7 on the CPU, Vina-GPU 2.1 on this host's RTX 5070 through PoCL's CUDA backend, GNINA). The tie is refused (`NO_TIE`) unless every tied atom is the same element in both files, so a file
that is not the one the pose was made from measures nothing instead of reporting a bond that moved. `moved_bonds` lists the bonds that
changed by more than the tolerance (the free bonds the engine turned, and any frozen bond it should not have): `null` when nothing was
measured, `[]` when nothing moved. Measured on real output: five AutoDock-GPU poses, nine GNINA poses (handed the PDBQT) and nine AutoDock Vina 1.2.7
poses keep every frozen bond to 0.11 degrees or less while every free bond turns by up to 179 degrees (`tests/test_frozen_check.py`, `tests/test_poses.py`).
The measurement is made when a pose's metadata or a molecule's audit is asked for; it is not run for every molecule of a screen.

Errors: **404** unknown run, pose id that decodes to nothing in this run, or a ligand not in the run: never another
molecule's pose (AC-MOLECULE-01); 409 `NOT_COLLECTED` (the engine's poses are not saved: DynamicBind) or `NOT_PREPARED` (the receptor is not prepared yet); 503 `E_WORKER_UNAVAILABLE` for a conversion that
needs the chem worker (PDBQT to SDF needs the template molecule from the prepared SDF or the SMILES; `format=pdbqt` stays available).
Files: `ligandry/dlg.py` (`extract_pose`), `ligandry/engines/autodock_gpu.py` (`best_pose_pdbqt`), `ligandry/prep/chem_worker.py` (PDBQT to SDF with the template; superposition), `ligandry/poses.py`.

The same URL always serves the same bytes. `validity=1` adds the stored physical-check result (9.6) to the SDF properties as `validity_outcome`, `validity_failed` and `validity_tool`, and only for a pose that was already checked; a download never runs the checks.

### 9.3 `GET /api/runs/{id}/receptor`

Query: `format=pdb|pdbqt|cif` (default `pdb`; `cif` is refused with **422** `E_VALIDATION`: mmCIF output is not available in this version), `view=prepared|cleaned` (default `prepared`: the receptor the engines
read, in the docking frame; hydrogens as prepared). Headers as 9.2 plus `X-Ligandry-Sha256` and `X-Ligandry-Source`. Errors: 404; 409 `NOT_PREPARED`.
Files: `ligandry/targets.py`, the run's `prep/receptor/` folder **[code: stage.py]**.

### 9.4 `GET /api/runs/{id}/results/{ligand}/energy`

Query: `engine=autodock-gpu` (the only engine with a parsed breakdown today **[code: dlg._BREAKDOWN]**), `pose_id=`.
```ts
{ available: true; engine: EngineId; pose_id: string; run: number
  terms: { intermolecular: Figure; vdw_hbond_desolv: Figure; electrostatic: Figure; internal: Figure; torsional: Figure; unbound: Figure }
  torsional_breakdown: { free_bonds: number; per_bond_kcal: number; total_kcal: number; text: string }   // '+4.18 = 14 × 0.2983'
  score_with_term: Figure; score_without_term: Figure
  source: { file: string; run: number } }
| { available: false; engine: EngineId; reason: string }      // 'not available: GNINA reports no energy terms'
```
The interface never synthesises a breakdown (the previous interface did **[N]**). Errors: 404; 422 unknown engine.

### 9.5 `GET /api/runs/{id}/results/{ligand}/contacts`

Query: `pose_id=` (default the best pose), `cutoff_A=` (default 4.5, above 0 and at most 12), `engine=`, `typed=1` (adds the typed candidates below).
```ts
{ method: 'distance_only' | 'typed'; cutoff_A: number; pose_id: string
  residues: { chain: string; resnum: number; icode: string | null; resname: string; min_distance_A: number; atoms_within: number; ligand_atoms: number[] }[]
  typed: { kind: 'hbond' | 'salt_bridge' | 'pi_stacking' | 'halogen_bond' | 'hydrophobic' | 'metal_coordination' | 'steric_clash'; chain: string; resnum: number; resname: string
           receptor_atom: string; ligand_atom: string; ligand_atom_index: number; distance_A: number; angle_deg: number | null }[] | null   // null unless typed=1
  checks?: object | null; pairs?: object[]                      // pairs: the atom pairs within the cut-off, nearest first, capped
  note: string }                                                // 'distance only: not a hydrogen-bond claim'
```
The typed rows are **geometric candidates**, not measured interactions. A receptor metal ion is judged on its own, whatever the flat cut-off says for other atoms (2.10 Å): a ligand donor (N, O, S, Se, P, As or a halogen) nearer than 0.9 of the sum
of the two covalent radii is a `steric_clash` and one up to 1.3 of it is `metal_coordination`. This holds for the transition metals (Zn, Fe, Mn, Co, Ni, Cu, Cd) and, for a donor, for magnesium and calcium, so a Mg-O bond of 2.05 Å is a
coordination and not a clash. An atom that cannot donate is a clash when it is closer than 2.8 Å to a transition metal, and keeps the flat 2.10 Å beside Mg and Ca, where no rule is calibrated **[code: `poses._metal_pair`]**. A `salt_bridge` needs a ligand atom that is
charged by its structure and an oppositely charged side-chain atom within 2.4 to 4.0 Å; for each residue the pair reported is the closest one (the first met of equal distances), whatever the order of the atoms, and the other contacts of
that residue are what they are besides. `pi_stacking` needs a flat ring on the ligand and the ring of an aromatic side chain (3.3 to 4.2 Å); a contact that is none of these falls through to the hydrogen bond.
Errors: 404; 409 `NOT_COLLECTED`; 503. Files: `ligandry/prep/chem_worker.py`, `ligandry/poses.py`.

### 9.6 `GET /api/runs/{id}/results/{ligand}/validity`, `GET /api/runs/{id}/poses/{pose_id}/validity`, `GET /api/validity/reference`

The published physical-plausibility checks (PoseBusters: Buttenschoen, Morris, Deane, *Chem Sci* 2024;15:3130, doi 10.1039/d3sc04185a) run on poses Ligandry already
serves. **A diagnostic, never a filter**: no rank, consensus, export column or result changes because of it, and the answer never says "valid pose" or "wrong pose".
Flag `pose_validity`: true while the optional `pose-validity` component (or `LIGANDRY_VALIDITY_PYTHON`) is present; evaluated on every read of `GET /api/system`.
Evidence and limits: `docs/design/UPGRADE_RECOMMENDATION_2026-11-20.md`. Passing is not correctness: for classical engines almost every pose passes whether or not it is near-native.

Query of the first route: `engine=`, `scope=top` (default: the engine's top pose and Ligandry's best pose) or `all`, `refresh=1` (ignore stored answers). The second route takes `refresh=` only.
An answer is computed on request, stored per pose under the run, and recomputed when the pose, the receptor the engines read, the planned molecule or the tool changes.
```ts
type CheckState = 'pass' | 'fail' | 'not_applicable' | 'not_evaluated'     // not_applicable: nothing to check (no aromatic ring, no cofactor, no planned molecule, no contact), never a pass
type Check = { id: string; group: 'chemistry' | 'intramolecular' | 'intermolecular'; state: CheckState; reason?: string
               detail?: Record<string, number | string>                      // the measured value behind the verdict, e.g. { closest_A, relative, ligand_atom, protein_atom } or { outliers, of }
               threshold?: Record<string, number | string> }                  // the limit the tool applied, read from the tool's own preset
type PoseValidity =
  | { state: 'value'; pose_id: string; index: number; is_best: boolean; is_engine_top: boolean; url: string
      outcome: 'passes' | 'fails' | 'incomplete'                             // over the 18 published checks; incomplete when the two protein checks had nothing to touch
      in_contact: boolean | null                                             // the pose lies within 5 A of the receptor (a check added after the paper)
      of: 18; passed: number; failed: number; not_applicable: number; not_evaluated: number; failed_checks: string[]
      failed_count: Figure                                                   // basis 'validity:posebusters-<version>', unit 'of 18 checks'
      checks: Check[]                                                        // the 18, in the paper's order: loaded, sanitization, molecular_formula, molecular_bonds, tetrahedral_chirality, double_bond_stereochemistry,
                                                                             // bond_lengths, bond_angles, aromatic_ring_flatness, double_bond_flatness, internal_steric_clash, internal_energy,
                                                                             // minimum_distance_to_protein, ..._organic_cofactors, ..._inorganic_cofactors, volume_overlap_with_protein, ..._organic_cofactors, ..._inorganic_cofactors
      added_checks: Check[]                                                  // checks the package added after the paper: reported, never part of 'passes'
                                                                             // and Ligandry's own: `metal_contact` (no atom that cannot coordinate a metal within 1.3 x the covalent-radii sum of one; the metals are Zn, Fe, Mn, Co, Ni, Cu and Cd: the worker does not read magnesium or calcium, which the typed contacts of 9.5 do judge; detail { closest_A, limit_A, relative, ligand_atom, ligand_element, metal_element, atoms_in_range, is_donor }, threshold { bond_factor, radii }) and `non_donor_metal_contact` (no atom that cannot coordinate a metal closer than 2.8 A to one of the same metals; detail { closest_A, limit_A, covalent_limit_A, ligand_atom, ligand_element, metal_element, atoms_in_range, is_donor }, threshold { cutoff_A })
      computed_at: string; cached: boolean; tool: { name: 'PoseBusters'; version: string; rdkit: string; preset: string }
      planned: { source: 'prepared_sdf' | 'prepared_pdbqt_smiles' | 'input_smiles' | null; how?: string; stereo?: object } | null
      inputs: { receptor_sha256: string; pose_sha256: string; receptor: string; cofactor_atoms: number } }
  | { state: 'failed'; pose_id: string; index: number; reason: string; code: string; cause?: string }
type ValidityDoc = {
  ligand: string; diagnostic: true; paper: { authors: string; title: string; journal: string; doi: string }
  tool: { name: string; version: string; rdkit: string; preset: string } | null
  thresholds: Record<string, Record<string, number | string>> | null
  planned: object | null; receptor: { source: string; frame: 'docking'; sha256: string; cofactor_atoms: number } | null
  reference_url: '/api/validity/reference'
  engines: Record<string, { state: 'value'; frame: 'receptor'; scope: 'top' | 'all'; poses: PoseValidity[]; computed: number; total_poses: number; best_pose_id: string | null }
                         | { state: 'not_applicable'; frame: string; reason: string; code: string; poses: [] }> }   // Boltz-2 'VAL-BOLTZ2-FRAME', DynamicBind 'DB-POSES-LOST', CellGemma 'VAL-NO-POSES', no result 'VAL-NO-RESULT'
```
`GET /api/validity/reference` answers the published numbers the interface quotes next to a flag: per method (AutoDock Vina, GOLD, five deep-learning methods, the crystal ligands) on the Astex
Diverse set (85) and the PoseBusters Benchmark (308), counts of correct poses (RMSD at most 2 A), poses that pass all 18 checks, both, and the two conditional rates `valid_given_correct` and
`valid_given_incorrect` as `[numerator, denominator]`; with `source` (Zenodo record 8278563, CC BY 4.0, md5 of both files) and `definitions`. It is generated from the authors' public data by
`docs/design/upgrade-validity/make_reference.py` and is never typed by hand. `{ available: false, reason }` when the file is absent.
Errors: 404 (unknown molecule or pose, never another molecule's); 422 (`engine` did not run this molecule; `scope` not `top` or `all`); 503 `E_VALIDITY_TOOL_MISSING` (the component is not installed; `fixes` installs `pose-validity`) or
`E_WORKER_UNAVAILABLE` (the RDKit worker that converts a PDBQT pose is missing); 504 `E_VALIDITY_TIMEOUT`; 500 `E_VALIDITY_FAILED`. Files: `ligandry/api/validity.py`, `ligandry/validity.py`, `ligandry/validity_worker.py`.

---

## 10. `ligandry/api/samples.py`: the Example and the rehearsal set

The three samples ship inside the package, under `ligandry/samples/`, with a `manifest.json` of byte sizes and sha256
values: the Example protein, the corrected drug set with one control, the rehearsal molecules and the cofactor fixture.
A sample is `installed` when each of its files is present and matches the manifest. The `sample-data` component
(`ligandry/components/sample-data.toml`) has no install steps: it only records that the Example is wanted **[code]**.

### 10.1 `GET /api/samples`

```ts
interface SampleDoc {
  id: 'example' | 'rehearsal' | 'cofactor_fixture'
  title: string; body: string
  installed: boolean; component: 'sample-data'; install_fix: Fix | null
  target: { name: string; atoms: number; chains: string[]; hetero: string[]; pocket: { name: string; center: Vec3 | []; size: Vec3 | []; source: 'sample' | 'ligand' } | null }
  molecules: { count: number; kinds: string[]; controls: number; triggers: { name: string; decision: DecisionKind | null; flag: AuditFlagCode | null; why: string }[] }
  engines_required: EngineId[]; engines_optional: EngineId[]; engines_ready: EngineId[]; runnable: boolean; reason: string | null
  duration: { seconds: Range; machines: number; evidence: 'measured_here' } | null      // null in this version: printed only once measured on two machines (promise policy)
  provenance: { text: string; files: { name: string; sha256: string | null }[] }
  last_run: { run_id: Id; finished_at: Timestamp | null; seconds: number | null } | null
}
```
Response `{ samples: SampleDoc[] }`. The list always has the three samples, in the order of `id` above: a sample whose files are
missing or differ from the manifest shows `installed: false` and `install_fix` (the `sample-data` component). `engines_ready` is the part of
`engines_required` and `engines_optional` that is installed on this computer; `runnable` is true when the sample is installed and a
required engine is ready, and `reason` says what is missing otherwise. The cofactor fixture's pocket is only named (`Around FAD`,
`source: 'ligand'`): `center` is the group's centroid and `size` is `[]`, because the box is computed when the sample is opened.
`last_run` is the newest `done` screen whose stored configuration has `sample_id` equal to this sample's id, with `seconds` never
negative; no start path writes that key, so it is `null` after a screen started from an opened sample **[code]**.

### 10.2 `POST /api/samples/{id}/open`

Body `{ name?: string; engines?: EngineId[] }` (`name` is the draft's name, default the sample's title) → **201**
`{ target_id: Id; library_id: Id; draft_id: Id; plan_id: Id | null; plan_url: string | null; draft_url: string; pocket_id: Id | null; engines: EngineId[]; plan_reason: string | null }`.
Creates the target (through `ligandry/targets.py`, same analysis as an upload), the molecule set (through
`libraries.py`'s `save_library`, same intake audit) and a draft with the named pocket and the ready engines (or the ones
`engines` names), each at the `balanced` preset, then computes its Plan through `POST /api/plan` itself, so the Plan can be
started like any other. `plan_id` is null when no engine is ready or when the planner refuses; `plan_reason` says which and the
draft still exists. `pocket_id` is null when no box could be made. The Example's draft sets `flexibility.macrocycles: 'rigid'`, so
its large rings stay as drawn and it raises no Decision (`triggers: []`). The target, the molecule set and the draft are
marked `is_example: true`. Errors: 404 unknown sample; 409 `NOT_INSTALLED` (`fixes` installs `sample-data`); 409 `NO_ENGINE`
only when `engines` names an engine that is not ready (`fixes` installs each one).
Files: `ligandry/api/samples.py`, `ligandry/samples/`, `ligandry/targets.py`, `ligandry/api/libraries.py` (`save_library`), `ligandry/plan/store.py` (`DraftStore`), `ligandry/api/plan.py` (`post_plan`).

---

## 10A. `ligandry/api/cabs.py`: CABS-flex studies: how a protein moves, what a peptide looks like, where a peptide binds

CABS-flex 3 (Nithin et al., *Bioinformatics* 42(12), btag876, 2026; CC BY 4.0) simulates a protein, a peptide or a protein with a peptide in a coarse-grained model (C-alpha, C-beta, side-chain centres and peptide-bond centres on a lattice) with replica-exchange
Monte Carlo, clusters the snapshots, and rebuilds all-atom models with cg2all and OpenMM. Ligandry runs it as an optional component, `cabs-flex` (three environments, about 3 GB, Linux x86-64): the interface and the API are present everywhere, the simulation runs where the
component is installed, and the same code serves the local program and the hosted service. A study is not a screen and has no ligands: it is stored under `<data>/cabs/<study id>/` and shown on its own pages.

| Kind | Needs | Answers |
|---|---|---|
| `flex` | a target (and the chains to use) | which residues move and how much (RMSF), the representative conformations, the contacts that hold or break |
| `peptide` | a sequence (and, optionally, its secondary structure) | the conformations a free peptide takes; no target |
| `dock` | a target and a peptide | where a flexible peptide binds a receptor that stays rigid (or flexible): the models, the interface of each, the receptor residues it keeps touching |

**Not offered in this version, and why.** Cyclic peptides and disulfide bridges need MODELLER (a licensed package CABS-flex imports and Ligandry cannot install for you): the request is refused with `E_CABS_NEEDS_MODELLER` and `GET /api/cabs/capabilities` says `cyclic: false`;
when a MODELLER licence is configured for the CABS-flex environment the same requests run.

### 10A.1 `GET /api/cabs/capabilities`

```ts
interface CabsCapabilities {
  installed: boolean; ready: boolean                                // installed: the component is there; ready: a probe imported CABS-flex, found the engine and the reconstruction
  reason: { code: string; title: string; cause?: string } | null    // why it is not ready
  fixes: Fix[]                                                      // an `install` fix for component `cabs-flex` when it is not installed
  engine: 'supervisor' | 'toolchain' | 'none'                       // how the simulation engine is built (see below)
  hosted: boolean
  kinds: ('flex' | 'peptide' | 'dock')[]; presets: ('quick' | 'standard' | 'thorough')[]; modes: ('flexible' | 'rigid' | 'plddt' | 'unleashed')[]
  citation: { authors: string; title: string; journal: string; doi: string }   // what to cite, shown on every study
  also_cite: { authors: string; title: string; journal: string; doi: string; for: string }[]   // cg2all (the all-atom rebuild) and OpenMM (the relaxation), each with what it was used for
  versions: { python: string; cabs: string; openmm: string; numpy: string; mdtraj: string } | null; modeller: boolean; cyclic: boolean
}
```
The simulation engine is a Fortran program that CABS-flex compiles for each system size (residues, replicas, snapshots, restraints). `toolchain`: the compiler of the component's `build` environment runs inside the study (the local program). `supervisor`: the hosted service's confined
processes cannot run a program they wrote, so the unconfined supervisor builds the engine from the same source with the same flags into a folder the confined process may only read and execute, and hands back its path (`ligandry/cabs_build.py`; the request carries sizes and a flag
from a short list, never a path or a command). `none`: neither is there. The flags `cabs_flex`, `cabs_peptide` and `cabs_dock` (13) follow `ready` on every read, so a component installed while the program runs shows up at once.

### 10A.2 `POST /api/cabs/estimate`

Body `CabsStudyIn` (10A.3) → **200** `JobEstimate` (8.18, `kind` `cabs.flex`, `cabs.peptide` or `cabs.dock`). Nothing is stored or started. The time is a fit to this program's own runs of CABS-flex on an AMD Threadripper 3970X, where the simulation uses one core:
sampling `5.0e-6 x residues^1.46 x steps x cycles x annealing x replicas` seconds; clustering `3 + 9.4e-8 x snapshots^2 x residues^1.27` seconds (snapshots capped at 1,000); rebuilding `3.8 + 0.021 x residues` seconds per model; 2 s to read the input, 3 s to
prepare the engine (0.5 s when it is cached) and 1 s to analyse. Measured, default settings (20 annealing cycles, 50 cycles, 50 steps, one replica, 10 models): ubiquitin, 76 residues, 130 s of sampling and 4 min 15 s in all; lysozyme, 129 residues, 5 min 26 s of sampling;
a 491-residue chain, 33 min 33 s of sampling and 40 min 28 s in all (`tests/data/cabs_timing.json` holds the runs and `tests/test_cabs.py` checks that the fit still reproduces them). `evidence` is `calibrated`; the range is plus or minus 30 % (50 % under 40 residues).
Memory is about 480 MiB + 0.9 MiB per residue. No GPU is used. The rebuild uses as many threads as `computer.cpu_thread_limit` of Settings allows. A machine slower or faster than the one the fit came from, or busy with other work, changes the numbers, and the notes say which machine the fit came from.
Errors: 422 `E_VALIDATION` (`error.fields[].loc` names the field), 422 `E_CABS_NEEDS_MODELLER`, 404 `E_NOT_FOUND` (the target).

### 10A.3 `POST /api/cabs/studies`, `GET /api/cabs/studies`, `GET /api/cabs/studies/{id}`

```ts
interface CabsStudyIn {                                             // unknown keys are refused (422)
  kind: 'flex' | 'peptide' | 'dock'; name?: string                  // name at most 120 characters
  target_id?: Id; chains?: string[]                                 // `flex`, `dock`; the protein chains of the target (all of them when absent); a target that is a prepared PDBQT is refused: use the structure it came from
  peptide?: { sequence: string; secondary_structure?: string; cyclic?: boolean; disulfides?: [number, number][] }   // `peptide`, `dock`; at least 2 of the 20 standard letters; the secondary structure has one of C H E T per residue
  preset?: 'quick' | 'standard' | 'thorough'                        // default standard; the sampling it stands for is written into the plan
  mode?: 'flexible' | 'rigid' | 'plddt' | 'unleashed'               // how tightly the receptor is held to its structure; default flexible for `flex`, rigid for `dock`
  sampling?: { annealing?: number; cycles?: number; steps?: number; replicas?: number; temperature?: [number, number] }   // overrides of the preset; each at least 1
  seed?: number; models?: number                                    // models at least 1, default 10; CABS-flex makes one for each snapshot it keeps at most, and the estimate warns when more are asked for
  minimize?: boolean                                                // OpenMM relaxation of the rebuilt models, default true
  restraints?: { a: string; b: string; distance?: number; weight?: number; kind?: 'ca' | 'sc' }[]   // residue:chain, a peptide is PEP1; distance above 0 in angstroms, weight 0 to 1
  site?: { residues: string[]; weight?: number }                    // `dock`: receptor residues the peptide should touch
  keep_raw?: boolean                                                // keep the replica trajectories and cluster files
}
interface CabsStudySummary {
  id: string; kind: 'flex' | 'peptide' | 'dock'; name: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted'; stage: string | null
  created_at: Timestamp; started_at: Timestamp | null; finished_at: Timestamp | null; job_id: string | null
  target: { id: Id; name: string } | null; chains: string[]; peptide: object | null; preset: string | null; sizes: { residues: number; mc_cycles: number; ... }
  estimate_seconds: number | null; total_seconds: number | null; error: ErrorDoc | null
  headline: object | null                                           // flex, peptide: { models, rmsf_median_A, rmsf_max_A, ca_rmsd_max_A }; dock: { models, hotspots: string[], interface_residues }
}
interface CabsStudyDoc extends CabsStudySummary { plan: object; estimate: JobEstimate | null; notes: string[]; notices: string[]; versions: object | null; timings: object | null; input: object | null }
```
`POST` stores the study (`plan` is the request with every default written in, so the study says what it ran), starts it as a job (`jobs.start`, kind `cabs.flex`, `cabs.peptide` or `cabs.dock`, cancellable) and answers **202** `{ job_id, kind, events_url, study_id, study }`; the job's progress is
0 to 1000 over the stages `setup`, `build` (the engine), `sampling`, `cluster`, `reconstruct` (cg2all and the relaxation, with `done` and `total` models), `analyse`. `GET /api/cabs/studies` takes `kind`, `status`, `target_id` and `limit` (1 to 1000, default 200) → `{ studies: CabsStudySummary[]; total: number }`, newest first.
A study that says `running` with no job behind it (the program was stopped while it ran) is shown as `interrupted` with `E_CABS_INTERRUPTED`. Errors: 422 `E_VALIDATION` with `error.fields`, 422 `E_CABS_NEEDS_MODELLER`, 422 `E_CABS_INPUT` (the target has no protein chain, or the structure cannot be read), 404 `E_NOT_FOUND`,
503 `E_CABS_TOOL_MISSING` (with the `install` fix for `cabs-flex`).

### 10A.4 `GET /api/cabs/studies/{id}/result`, `GET /api/cabs/studies/{id}/files/{name}`

```ts
interface CabsResult {
  schema: 1; kind: 'flex' | 'peptide' | 'dock'; versions: { cabs: string; cg2all: string | null; modeller: boolean; engine_prebuilt: boolean; ... }
  input: { sha256: string | null; residues: number | null; chains: string[] | null }; settings: object; command: string[]
  timings_s: Record<string, number>; total_s: number
  residues: { chain: string; number: number; icode: string; name: string; label: string; rmsf_A: number | null; ss?: string; peptide?: true }[]    // label is chain + number ('A12'); ss is DSSP of the input (flex)
  rmsf: { min: number | null; median: number | null; mean: number | null; max: number | null }
  models: { n: number; file: string; ca_rmsd_to_input_A?: number; ca_rmsd_to_first_A?: number; radius_of_gyration_A: number; cluster_size?: number; cluster_fraction?: number
            end_to_end_A?: number; interface_residues?: number; contacts?: number; closest_A?: number | null; peptide_rmsd_to_first_A?: number }[]
  contacts: { cutoff_A: number; models: number; min_separation: number; pairs: [number, number, number, 0 | 1][] } | null      // `flex` and `peptide`: residue indices i < j (positions in `residues`), the fraction of models in which they touch, whether they touch in the input
  docking: { peptide_chains: string[]; receptor_chains: string[]; per_model: { n: number; receptor_residues: string[]; pairs: [string, string, number][] }[]; hotspots: { label: string; fraction: number }[] } | null
  landscape?: DockingLandscape | null                               // `dock` only; null, with a notice, when the saved trajectory cannot be read
  files: { name: string; kind: 'model' | 'ensemble' | 'input' | 'rmsf' | 'table' | 'trajectory'; bytes: number }[]; notices: string[]
}
```
```ts
interface DockingLandscape {                                        // every snapshot of every replica, not just the models
  snapshots: number; replicas: number; unit: string                 // unit: 'CABS interaction energy, lower is tighter' (CABS-flex's own units, not kcal/mol)
  points: [number, number, number][]                                // [peptide C-alpha RMSD to the top model in angstroms, interaction energy, replica]; at most about 2,000, always the lowest energies, the rest evenly spread
  best: { energy: number; peptide_rmsd_A: number }                  // the lowest-energy snapshot
  funnel: { lowest: number; within_3A: number; within_5A: number; median_rmsd_A: number }    // of the `lowest` (100) lowest-energy snapshots, the fraction within 3 and 5 angstroms of the top model
  energy_range: [number, number]
  models: { n: number; peptide_rmsd_A: number; energy: number }[]   // each model on the same axes: its RMSD to the top model and the energy of the snapshot nearest to it
}
```
Each snapshot is fitted to the top model by its receptor alone (so a flexible receptor is followed) and its peptide is measured in that frame without a fit of its own: how far the pose is, not how well it could be rotated onto the other. It answers "do the low-energy
snapshots agree with the top model?" (a funnel: most of the lowest `within_3A`) or "does the simulation find several different poses?" (low energies at several RMSDs). It is not a comparison with an experimental complex: none is known here.

Models are in the frame of the input and keep its chain letters and residue numbers; all heavy atoms are present. The B-factor column of a `flex` or `peptide` model holds the residue's RMSF in angstroms (so any viewer can colour by it); a docking model holds the receptor and the peptide
(chain `P`). `ensemble.pdb` holds the models as `MODEL` records; `input_rmsf.pdb` is the input with the same B-factors; `rmsf.tsv` has `label`, `residue`, `rmsf_A`; `trajectory.cbs` is CABS-flex's own archive of the run. A file is served only under a name the result lists (`Cache-Control: private, max-age=3600`;
`chemical/x-pdb`, `text/tab-separated-values`, `application/octet-stream`; `?download=1` sends an attachment); any other name is 404. `result` of a study that is not `done` is 409 `E_CABS_NO_RESULT`.

### 10A.5 Control and use: `POST /api/cabs/studies/{id}/cancel`, `DELETE /api/cabs/studies/{id}`, `POST /api/cabs/studies/{id}/models/{n}/target`

`cancel` → **202** `{ state: 'stopping', message }` (409 `E_CONFLICT` when the study is not running); the simulation's process group is stopped and nothing of the unfinished run is kept. `DELETE` → **200** `{ deleted: true, freed_bytes }` (409 while the study runs). `models/{n}/target` (1-based; a `flex` study) → **201** `ReceptorDoc` (5.2): the model becomes a
target of its own with `source: { kind: 'cabs', study_id, model, parent_id }` and the saved boxes of the target the study ran on, because a model keeps the frame of its input; it holds the protein only (the cofactors, ions and waters of the parent are not in a CABS-flex model). The sources `upload`,
`pdb_fetch`, `sample` and `picker` are unchanged and do not carry the three extra keys.

Errors, by code: `E_CABS_TOOL_MISSING` (503), `E_CABS_NEEDS_MODELLER` (422), `E_VALIDATION` (422), `E_CABS_INPUT` (422), `E_CABS_NO_RESULT` (409), `E_CABS_FAILED` (the simulation stopped; the job and the study carry CABS-flex's own last lines), `E_CABS_INTERRUPTED`, and the internal `E_CABS_PROBE`, `E_CABS_IMPORT`, `E_CABS_RESULT`, `E_CABS_STATE`. Their words are in the message catalogue.
Files: `ligandry/api/cabs.py`, `ligandry/cabs.py` (plan, estimate, store, run), `ligandry/cabs_worker.py` (runs in the CABS-flex environment), `ligandry/cabs_analysis.py`, `ligandry/cabs_build.py` (the engine build), `ligandry/cabs_cg2all_shim.py`, `ligandry/estimate.py`, `ligandry/components/cabs-flex.toml`.


---

## 11. Event streams (binding schemas)

All streams use the v2 framing of 1.6 unless stated. Every event carries the envelope; the `type` column lists the
extra fields. Unknown types must be ignored by clients (forward compatibility).

```ts
interface Envelope { seq: number; epoch: number; ts: Timestamp; scope: 'install' | 'run' | 'job' | 'plan'; v: 2; type: string }
```

### 11.1 Install scope: `GET /api/install/{id}/events`

Every event also carries `install_id: Id`.

| `type` | Extra fields |
|---|---|
| `install.plan` | `plan: InstallPlan` (sent first, so a late subscriber has the plan) |
| `install.started` | `selected: string[]; dry_run: boolean; prefix: string; plan_hash: string; source: 'browser' \| 'terminal'; pid: number` |
| `component.started` | `component: string; index: number; count: number; title: string` |
| `step.started` | `component; step: number; count: number; step_type: InstallPlanStep['type']; title: string; why: string; command: string[] \| null; phases: Phase[]; indeterminate: boolean; est_seconds: Range \| null; evidence: Evidence` |
| `step.skipped` | `component; step; reason: string; token: string \| null` (the `when`/`unless` token that excluded it) |
| `step.progress` | `component; step; phase: Phase; bytes_done: number \| null; bytes_total: number \| null; items_done: number \| null; items_total: number \| null; rate_bps: number \| null; eta_s: number \| null; indeterminate: boolean; elapsed_s: number; lines: number; last_line: string \| null; fraction: number \| null` (at most 4 per second) |
| `step.log` | `component; step; stream: 'stdout' \| 'stderr'; lines: string[]; offset: number` (batched; the full text is in the log file) |
| `step.retrying` | `component; step; attempt: number; max_attempts: number; delay_s: number; error: LigandryError` |
| `step.stalled` | `component; step; since_s: number; attempt: number; next_retry_s: number` (no byte and no output line for 45 s; not sent while the step waits for the person, as a paused download on a full disk does: the silence is counted again from the end of the wait) |
| `step.finished` | `component; step; status: 'ok' \| 'failed' \| 'cancelled' \| 'skipped'; duration_s: number; bytes_transferred: number \| null; sha256: string \| null` |
| `component.verifying` | `component; test: string; title: string` |
| `component.finished` | `component; status: 'installed' \| 'installed_not_working' \| 'failed' \| 'rolled_back' \| 'skipped' \| 'cancelled' \| 'not_attempted'; version: string \| null; sha256: string \| null; smoke_test: SmokeTest \| null; error: LigandryError \| null; duration_s: number; waiting_for: string \| null` |
| `rollback.started` | `component; removes: string[]; keeps: string[]` |
| `rollback.finished` | `component; removed: string[]; kept: string[]` |
| `needs_input` | `component: string \| null; checks: string[]; system_step: SystemStep` |
| `install.paused` | `at: { component: string; step: number }` |
| `install.resumed` | `{}` |
| `install.progress` | `fraction: number \| null; indeterminate: boolean; eta_s: number \| null; label: string; can_run_example: boolean` (the weighted bar) |
| `error` | `component: string \| null; step: number \| null; error: LigandryError; raw_tail: string[]` (last 40 lines) |
| `install.finished` | `status: 'success' \| 'partial' \| 'failed' \| 'cancelled'; installed: string[]; failed: string[]; skipped: string[]; not_attempted: string[]; next: Fix[]; duration_s: number; log_path: string; lock_path: string` (terminal) |
| `reset` | `as_of: number` |
| `end` | `{}` |

The terminal face (`ligandry install --json`) prints exactly these objects, one per line (NDJSON), and the interactive
terminal renders them (I-4).

### 11.2 Run scope: `GET /api/runs/{id}/events?v=2`

Every event also carries `run_id: Id`. Ligand names in v2 events are the **original** names (v1 `log` events carry
sanitised names **[N]**); `safe_name` is added where a file name matters.

| `type` | Extra fields |
|---|---|
| `run.started` | `plan_id: Id \| null; engines: EngineId[]; total: number; expected: Record<EngineId, number>; epoch_reason: 'start' \| 'restart' \| 'retry'` |
| `run.stage` | `stage: 'prep' \| 'engine' \| 'rank' \| 'finished'; state: 'running' \| 'done' \| 'failed' \| 'skipped'; engine: EngineId \| null; counts: Partial<RunDoc['funnel']>` |
| `prep.started` | `ligands: number; receptor: boolean; maps: 'build' \| 'cached' \| 'none'` |
| `prep.ligand` | `name: string; safe_name: string; ok: boolean; free_bonds: number \| null; flags: AuditFlagCode[]; seconds: number; error: string \| null; source: FlexAudit['source']['kind']; chunk: number` |
| `prep.receptor` | `status: 'done' \| 'failed'; hydrogens: 'kept' \| 'added'; seconds: number; sha256: string \| null; error: string \| null` (`seconds` is measured on a monotonic clock around the work itself, also until it gave up; 0 for a file adopted from an earlier attempt) |
| `prep.maps` | `status: 'cached' \| 'built' \| 'failed'; key: string \| null; seconds: number; bytes: number \| null; error: string \| null` (`built` only when AutoGrid ran for them, `cached` when they were found in the cache; `seconds` as above) |
| `prep.finished` | `ligand_errors: number; engine_errors: Record<EngineId, string>; by_reason: { code: string; count: number }[]; flagged: number; rigid_bodies: number; seconds: number` |
| `engine.started` | `engine; total; pending; batches: number \| null; version: string \| null; device: string \| null; seeds: number[]` |
| `engine.progress` | `engine; done; total; failed; skipped; batch: { index: number; count: number; started_at: Timestamp } \| null; rate_per_s: number \| null; eta_s: number \| null; source: 'engine_log' \| 'batch' \| 'per_ligand'` (at most 4 per second) |
| `result` | `engine; ligand; status: 'done' \| 'failed' \| 'skipped'; score: number \| null; score_figure: Figure; error: string \| null; code: string \| null; flex: { free_bonds: number \| null; engine_confirmed: number \| null; basis: 'engine' \| 'estimated' \| 'n/a' } \| null; invalid: ResultRow['invalid']` |
| `notice` | `notice: Notice` (parsed engine warnings: ADG-BUDGET-CAP, ADG-NO-POSE, ADG-NOT-CONVERGED, GN-INIT-POSE is suppressed, ...) |
| `log.batch` | `engine: string; ligand: string \| null; stream: 'stdout' \| 'stderr' \| 'prep'; offset: number; lines: string[]` (batched per 100 ms; `offset` is the log offset of the group's first line; the full log is persisted) |
| `run.pausing` | `reason: 'user'; waiting_for: { engine: EngineId; batch: number \| null; ligand: string \| null }; eta_s: number \| null` (no Decision pauses a screen in this version: 8.6) |
| `run.paused` | `{}` |
| `run.resumed` | `{}` |
| `run.stopping` | `discarding: { engine: EngineId; batch: number \| null; ligands: number } \| null; keep_partial: boolean` |
| `engine.finished` | `engine; status: 'done' \| 'stopped' \| 'not_installed' \| 'prep_failed' \| 'unhealthy' \| 'skipped'; message: string \| null; seconds: number; counts: { done: number; failed: number; skipped: number }` |
| `run.finished` | `status: 'done' \| 'failed' \| 'stopped'; counts: RunDoc['funnel']; error: string \| null; record_hash: string \| null; summary: string` (terminal) |
| `reset` | `as_of: number` |
| `end` | `{}` |

v1 (default until M3 ends) is unchanged **[code]**: `run_started`, `prep_started`, `log`, `prep_finished`,
`engine_started`, `result`, `progress`, `paused`, `resumed`, `engine_finished`, `run_finished`, the named `end`.

### 11.3 Job scope: `GET /api/jobs/{id}/events` (also `GET /api/plan/{id}/events`)

Every event also carries `job_id: Id` and `kind: JobKind`.

| `type` | Extra fields | Kinds |
|---|---|---|
| `job.started` | `kind; started_at: Timestamp; cancellable: boolean` | all |
| `job.progress` | `phase: string \| null; done: number \| null; total: number \| null; indeterminate: boolean; elapsed_s: number; eta_s: number \| null; label: string` | all |
| `job.log` | `lines: string[]; offset: number` | selftest, probe_limits, repair, remove, prepare, redock |
| `job.finished` | `status: 'finished' \| 'failed' \| 'cancelled'; result_ref: Subject \| null; error: LigandryError \| null; duration_s: number` (terminal) | all |
| `plan.audit.started` | `plan_id: Id; of: number; method: 'full' \| 'stratified_sample'; seed: number \| null` | plan.audit |
| `plan.audit.ligand` | `plan_id: Id; name: string; ok: boolean; free_bonds: number \| null; flags: AuditFlagCode[]; prep_seconds: number; error: string \| null; decisions_opened: string[]` | plan.audit |
| `plan.audit.finished` | `plan_id: Id; audited: number; of: number; flags_by_code: Record<AuditFlagCode, number>; decisions_opened: number; can_start: boolean; seconds: number` | plan.audit |
| `library.ingest.progress` | `library_id: Id; read: number; valid: number; problems: number; duplicates: number; salts: number; file: string \| null` (reserved: no job emits it today; a molecule set's check streams `job.progress`) | library.ingest, library.validate |
| `doctor.step` | `id: string; group: DoctorReport['rows'][number]['group']; status: 'ok' \| 'note' \| 'fix' \| 'blocked'; title: string; detail: string; fixes: Fix[]` | doctor |
| `export.file` | `path: string; bytes: number; count: number \| null` | export |
| `selftest.result` | `engine: EngineId; smoke_test: SmokeTest; limits: Limits \| null` | engine.selftest, engine.probe_limits |
| `reset`, `end` | as 1.6 | all |

### 11.4 Polled, not streamed

`GET /api/status` (GPU samples, engine states, install state, open Decisions, disk) and `GET /api/home` are polled
(UX_SPEC MD16). No stream exists for them.

---

## 12. Backward compatibility: every existing operation and what changes

| Operation | Keeps | Changes | Deliberate breaks (with the clause that requires them) |
|---|---|---|---|
| `GET /api/health` | `{status, version}` | adds `web` (`built`, `placeholder` or `missing`: the page this process serves, decided once when the application is built), `uptime_s` (seconds, on a monotonic clock) and `features_url` (`/api/system`) | none; stays public (no cookie, and no `Host` check) |
| `GET /api/system` | every field | adds the fields of 4.3 | none. `capabilities` stays the token list; the UI flags are `features` (1.7) |
| `GET /api/components` | every field | adds the fields of 4.7 | none |
| `GET /api/engines` | every field | adds the fields of 4.16 | none |
| `GET /api/engines/{id}/schema` | JSON Schema keywords | `x-ligandry` annotations; `required` drops `maps_fld`; GNINA `cnn_scoring` enum corrected | the two enum changes: UX_SPEC 11.2 ("fix `maps_fld` marked required, the GNINA `cnn_scoring` enum") and GN-CNN-INVALID **[N]** (two values never worked) |
| `GET /api/engines/{id}/health` | `ok`, `message`, `missing_libs`, `version` | adds `code`, `decoded`, `cuda`, `fixes`; a glibc or exec-format loader error becomes `ok: false` | `ok` flips from true to false for a binary that cannot start: UX_SPEC 11.2 ("decode glibc, GLIBCXX and exec-format errors (reported healthy today)") |
| `POST /api/libraries` | multipart `files`, 201 summary, 400/422 | adds formats, validation, the fields of 6.1 | none |
| `POST /api/libraries/paths` | behaviour | deprecated | refused (403) when `advanced.allow_server_paths` is false; default stays true until the session model ships: SEC-8 |
| `POST /api/libraries/kmers` | body and response | adds `preview`, provenance fields | none |
| `GET /api/libraries` | list | adds summary fields | none |
| `GET /api/libraries/{id}` | `offset`, `limit`, envelope | adds cursor mode and row fields; the envelope gains `next_cursor` and `applied` | none |
| `DELETE /api/libraries/{id}` | `{ok: true}` | | **409** `REFERENCED` when a run uses it: UX_SPEC 11.2 ("refuse while a screen references it") |
| `POST /api/runs` | the legacy body, 201 `{id}`, its 404/422s | adds `{plan_id}`, `flexibility`, `receptor_id`, `seeds`; 409 `DECISIONS_OPEN` / `PLAN_STALE` / `RIGID_ACK_REQUIRED` | the gate can refuse a legacy body with open Decisions (409): FX-7, MD18, U7. Server paths refused (403) once `allow_server_paths` is false: SEC-8 |
| `POST /api/runs/{id}/restart` | 202 `{id}`, 404, 409 active | restarts from the stored Plan; answers like 8.1; 409 `PLAN_STALE`; epoch increments | a moved receptor now yields 409 `PLAN_STALE` instead of 422 "receptor file not found": UX_SPEC 6.1 ("resumes from the stored plan, the plan, not the receptor path") |
| `GET /api/runs` | the list | adds row fields; cursor mode | none |
| `GET /api/runs/{id}` | every field | adds the fields of 8.3; `counts.skipped` | none |
| `POST /api/runs/{id}/stop`, `POST /api/runs/{id}/pause`, `POST /api/runs/{id}/resume` | 200 `{ok: true}`, 404, 409 | response gains state fields; `stop` takes an optional body | none |
| `GET /api/runs/{id}/events` | v1 framing and types by default | `?v=2`; keep-alive; `end` on an id past the last event | the hang on `Last-Event-ID` = last id becomes `end` + close: UX_SPEC 10.6, 11.2 ("fix the hang") |
| `GET /api/runs/{id}/results` | `{results, ranking?}`, `preset`, `method`, 422 messages | adds row fields of 8.10; cursor mode; new preset ids and `weights`; a `preset` alone is ranked with the method its recipe declares (`rrf` for two recipes, not `minmax`) | none (`pose_path` deprecated, still sent) |
| `GET /api/runs/{id}/results.csv` | existing columns first, in their order; filename; 422s | appends the columns of 8.10 | `complete` written `true`/`false` instead of `True`/`False`: UX_SPEC 6.10 ("booleans lower-case"); failed rows carry `error` text (today empty cells **[N]**) |
| `POST /api/export/script` | `{flavor, format, config}`, `text/plain`, 422s | adds `{run_id}` / `{plan_id}` bodies; `config.extra_stages` is checked (at most 20 plain lines, 8.15); the script prepares molecules with `CONFORMER_SEED`, and `SEED` is AutoDock-GPU's alone | the preparation seed is no longer AutoDock-GPU's `seed` (the old script built other conformers than the screen did); an `extra_stages` that is not a list of plain lines is 422 |

Everything else in this document is new. No existing test in `tests/` needs to change for the "keeps" and "changes"
columns; the "deliberate breaks" column names the assertions that would change (`test_results_csv` for the boolean
case is the only existing test affected **[code]**; the ranked CSV in that test has no `complete` column written as
`True` because the preset's engines are absent, so even that assertion holds).

---

## 13. Capability flags and the endpoints they gate

| Flag (in `GET /api/system`.`features`) | True when | Gates |
|---|---|---|
| `session_token` | `POST /api/session` exists and the cookie is enforced | everything mutating |
| `install_api` | 4.5 to 4.14 implemented | `SETUP.*`, `ENGINES`, Install pill |
| `samples` | 10.x exists (the files ship with the package, 10) | `EXAMPLES`, Home rule 7 |
| `receptor_upload` | 5.1 to 5.5 | `NEW.TARGET` |
| `receptor_keep_hetero` | kept cofactors verified through receptor preparation (a real check, not a flag flip) | the 'Not verified' chip on kept groups |
| `receptor_flex` | flexible residues work end to end (maps from the rigid part; GNINA `--out_flex` collected) | the only flexible-receptor control; false in v1 (U14) |
| `box_suggest` | 5.6, 5.7 | `NEW.POCKET` ways and checks |
| `box_drag` | front-end spike S1 succeeded | the 3D handles (no backend) |
| `pocket_scan` | 5.8 | the 'Find pockets for me' card |
| `redock_check` | 5.9 | the trust check |
| `depictions` | `POST /api/libraries/{id}/depictions` and the long-lived chem worker | drawings and thumbnails |
| `csv_gz_intake` | 6.1 formats | `.csv` and `.gz` sources |
| `flex_audit` | 7.2 to 7.5 with the audit worker | `NEW.FLEX`, ledger, drawer |
| `streaming_audit` | 7.8 | sampled audits for large sets |
| `bond_freeze` | the Meeko bond-typer hook verified on the pinned Meeko | per-bond 'Freeze this bond' (rules remain without it) |
| `fixed_shape_mode` | `flex_audit` true **and** the acknowledgement path, stamps and record fields exist (they do: the flag is true in this version) | the third mode card |
| `limits_probe` | 4.19, 4.20 | 'Check limits again' |
| `engine_progress_per_ligand` | AutoDock-GPU log parsing in the runner | per-molecule counts for batch engines |
| `stop_keeps_partial` | the runner parses finished DLGs of a stopped batch | the Stop popover text |
| `replicate_runs` | seeds and replicate groups in the Plan and Record | the Replicates control |
| `typed_contacts` | an interaction analysis in the chem worker | typed rows in 9.5 |
| `pose_serving` | 9.1 to 9.3 | the Pose tab and the viewer |
| `pose_validity` | 9.6 and the optional `pose-validity` component installed (evaluated per read) | the physical-plausibility panel on a pose; false shows an install fix |
| `receipts` | 7.11, 7.12 | `RECEIPTS`, `RECORD` |
| `consensus_custom` | 8.13 | `CONSENSUS` |
| `export_jobs` | 8.15 | `EXPORT` |
| `offline_bundle` | `POST /api/components/bundle` | the bundle buttons |
| `remote_backends` | never in v1 | the 'Use another computer' cards |
| `plan_api` | 7.1 to 7.3, 8.1 with `plan_id` | `NEW.*`, Review, Start |
| `cabs_flex` | 10A and the optional `cabs-flex` component ready (evaluated per read) | the Motion card of a target, `CABS.NEW` of kind protein flexibility; false shows an install fix |
| `cabs_peptide` | the same | `CABS.NEW` of kind peptide model |
| `cabs_dock` | the same | `CABS.NEW` of kind peptide docking |

In this version `receptor_keep_hetero`, `receptor_flex`, `box_drag`, `offline_bundle` and `remote_backends` are false; `pose_validity`, `cabs_flex`, `cabs_peptide` and `cabs_dock` follow the machine (the optional components);
every other flag is true **[code: `ligandry/api/capabilities.py`, enabled by the module that implements the feature]**.

---

## 14. What this contract decides, and what it leaves open

Decisions taken here **[D]** (the owner may overrule any of them):

1. The UI capability flags live in `features`, not `capabilities` (1.7).
2. Run events get a `v=2` mode; v1 stays the default until M3 ends (8.9).
3. The data directory rule of 1.9 (existing installs keep their data in the prefix).
4. Molecule-set endpoints stay in `libraries.py` (0.4).
5. `POST /api/runs` answers 409 for a legacy body with open Decisions instead of refusing legacy bodies outright, so the
   CLI and the existing tests have a path through the gate (8.1).
6. `pose_id` is opaque and reversible without a table (9.1).
7. The CSV adds its new columns after the existing ones and changes only the boolean spelling (8.10).
8. Error bodies keep `detail` and add `error` (1.2).
9. `GET /api/messages` is public (no cookie) so the terminal face and a signed-out page can render copy (4.24).

Open items the implementation must settle (each is a line in `docs/CONTRACTS_CHANGELOG.md` when decided):

1. **Audit cost at scale.** The stratified-sample rule (full audit up to about 2,000 molecules or an estimated
   preparation under 2 minutes; otherwise a sample of 500) is the specification's; whether a cheaper embedding yields
   the same torsion tree is unverified **[N]**, so the audit uses the production embedding until measured.
2. **Per-bond freezing** relies on Meeko's private `_bond_typer` (verified on 0.8.0 only **[N]**); `bond_freeze` is
   false whenever the pinned Meeko is not the one installed.
3. **Frozen-bond verification (I11)** is built (2026-11-21): measured per pose (9.2 `frozen_check`) and per molecule (7.13
   `frozen_verified`) from the prepared PDBQT, tied to the pose by the engine's own record. What remains open: it is measured when a
   pose or a molecule's audit is asked for, not for every molecule of a screen, so the Record's `frozen_bonds_held` receipt is still
   `not_verifiable` (with that reason) and `FROZEN_MOVED` is not raised in the results table; and it was demonstrated on real
   AutoDock-GPU, AutoDock Vina 1.2.7 (CPU), Vina-GPU 2.1 and GNINA output.
4. **Boltz-2, DynamicBind and CellGemma** have never run on this host, and **Vina-GPU ran once** (2026-11-21, one small molecule on this host's RTX 5070 Laptop GPU
   through PoCL's CUDA backend: `tests/data/vina_gpu_benznidazole_out.README.md`). CellGemma's worker was written against stand-ins for torch and transformers and has
   never loaded the weights; it reads `Not installed` until its component (about 20 GB) is installed, and `docs/design/notes/cellgemma.md` lists what to check on the first
   real run. Their `EngineDoc.verified` is false, their timing fields are `null`
   with `evidence: 'unverified'`, and their limits have `source: 'unknown'` until a probe exists. Vina-GPU's output keeps the Meeko `REMARK` lines and the
   order of the atoms, as plain AutoDock Vina 1.2.7's does (run on the CPU the same day, `tests/data/vina_benznidazole_out.README.md`).
5. **The receptor worker's hetero-group lookup** (role labels, the additive list of OD14) is a bundled table the owner
   reviews; entries not in it are `role_source: 'guess'`.
6. **The PDB fetch URL** and the exact set of CSV column names inferred at intake are marked **[I]** above.
7. **Install sizes** are computed at plan time from asset metadata when online **[N: feasible]**; offline they fall
   back to the manifest's static numbers with `evidence: 'estimate'`.
8. **The minimum-driver table** is never printed; `E_DRIVER_TOO_OLD` compares the driver's CUDA version from the cudart
   probe with the manifest's `cuda_min` (S10).
9. **`GET /api/compare` across different flexibility fingerprints** returns `verdict: 'ranks_only'`; whether rank
   comparison is meaningful across torsion models is a scientific question the interface states, not answers.
10. **OD4 (ship the rigid-body mode)**: the contract carries the mode, the acknowledgement and the stamp; the flag
    `fixed_shape_mode` decides whether the interface offers it.
11. **No way back from a saved ranking.** `GET` and `POST /api/runs/{id}/ranking` are all there is (8.13); nothing takes a saved ranking back to the engines' own order, and
    on a screen docked with one engine the Consensus page says that consensus needs two or more engines while the ranking saved earlier keeps ordering the table. A
    `DELETE` would be the owner's decision.
12. **A control with no flag.** A control listed with no role counts as a binder in the hit gate and the ROC AUC (`results.control_kind`): the list held binders alone before controls
    could be flagged. The Plan says so before Start (`X-CONTROL-NO-ROLE`, 7.2) and the Record lists them (`controls.no_role_counted_as_binder`, 7.11). A fourth value, `unknown`, would have to
    be agreed by the Record's block, the runner and the results together.
13. **Timestamps that are not the contract's form.** The fields of 0.3 are `Timestamp`s. What the code still sends in another form is stored that way: the Record, plans, policies, limits and
    engine records on disk, the pocket scan's `at`, `Draft.plan.at`, `created` and `updated` beside `created_at` and `updated_at`, the `at` of a Decision's answer and of an acknowledgement (the
    client's own), and the other times of an engine record (limits, timing). The session, the result rows, the saved ranking, the molecule-set summaries, the Examples' last run, receptors, drafts and the
    health and self-test of an engine are converted where the response is made (`ligandry/timestamps.py`) **[code]**.


---

## Appendix A. Endpoint index (generated from the headings and tables of sections 4 to 10)

185 operations in this contract: 162 new, 23 changed. `GET /api/health` is described in section 12. The last column is the module that serves the operation **[code]**.

| Method | Path | Status | Section | Owner module |
|---|---|---|---|---|
| `GET` | `/api/health` | changed | 12 | `ligandry/api/app.py` |
| `POST` | `/api/session` | new | 4.1 | `ligandry/api/session.py` |
| `GET` | `/api/session` | new | 4.1 | `ligandry/api/session.py` |
| `DELETE` | `/api/session` | new | 4.2 | `ligandry/api/session.py` |
| `POST` | `/api/session/links` | new | 4.2 | `ligandry/api/session.py` |
| `GET` | `/api/system` | changed | 4.3 | `ligandry/api/machine.py` |
| `POST` | `/api/system/update-check` | new | 4.3 | `ligandry/api/machine.py` |
| `GET` | `/api/status` | new | 4.4 | `ligandry/api/machine.py` |
| `GET` | `/api/preflight` | new | 4.5 | `ligandry/api/preflight.py` |
| `POST` | `/api/preflight/recheck` | new | 4.5 | `ligandry/api/preflight.py` |
| `GET` | `/api/profiles` | new | 4.6 | `ligandry/api/install.py` |
| `GET` | `/api/components` | changed | 4.7 | `ligandry/api/install.py` |
| `POST` | `/api/install/plan` | new | 4.8 | `ligandry/api/install.py` |
| `POST` | `/api/install` | new | 4.9 | `ligandry/api/install.py` |
| `GET` | `/api/install/current` | new | 4.10 | `ligandry/api/install.py` |
| `GET` | `/api/install/{id}` | new | 4.10 | `ligandry/api/install.py` |
| `GET` | `/api/install/{id}/events` | new | 4.11 | `ligandry/api/install.py` |
| `GET` | `/api/install/{id}/log` | new | 4.11 | `ligandry/api/install.py` |
| `POST` | `/api/install/{id}/pause` | new | 4.12 | `ligandry/api/install.py` |
| `POST` | `/api/install/{id}/resume` | new | 4.12 | `ligandry/api/install.py` |
| `POST` | `/api/install/{id}/cancel` | new | 4.12 | `ligandry/api/install.py` |
| `POST` | `/api/install/{id}/retry-step` | new | 4.12 | `ligandry/api/install.py` |
| `POST` | `/api/install/{id}/skip` | new | 4.12 | `ligandry/api/install.py` |
| `POST` | `/api/install/{id}/cleanup` | new | 4.12 | `ligandry/api/install.py` |
| `POST` | `/api/components/{id}/repair` | new | 4.13 | `ligandry/api/install.py` |
| `DELETE` | `/api/components/{id}` | new | 4.13 | `ligandry/api/install.py` |
| `GET` | `/api/components/lock` | new | 4.13 | `ligandry/api/install.py` |
| `POST` | `/api/components/lock` | new | 4.13 | `ligandry/api/install.py` |
| `POST` | `/api/components/bundle` | new | 4.13 | `ligandry/api/install.py` |
| `GET` | `/api/storage` | new | 4.13 | `ligandry/api/install.py` |
| `POST` | `/api/storage/clean` | new | 4.13 | `ligandry/api/install.py` |
| `GET` | `/api/storage/browse` | new | 4.13 | `ligandry/api/install.py` |
| `POST` | `/api/storage/pick` | new | 4.13 | `ligandry/api/install.py` |
| `POST` | `/api/doctor` | new | 4.14 | `ligandry/api/install.py` |
| `GET` | `/api/doctor/report` | new | 4.14 | `ligandry/api/install.py` |
| `GET` | `/api/jobs/{id}` | new | 4.15 | `ligandry/api/jobs.py` |
| `GET` | `/api/jobs/{id}/events` | new | 4.15 | `ligandry/api/jobs.py` |
| `POST` | `/api/jobs/{id}/cancel` | new | 4.15 | `ligandry/api/jobs.py` |
| `GET` | `/api/jobs` | new | 4.15 | `ligandry/api/jobs.py` |
| `GET` | `/api/engines` | changed | 4.16 | `ligandry/api/engines.py` |
| `GET` | `/api/engines/{id}` | new | 4.16 | `ligandry/api/engines.py` |
| `GET` | `/api/engines/{id}/schema` | changed | 4.17 | `ligandry/api/engines.py` |
| `GET` | `/api/engines/{id}/health` | changed | 4.18 | `ligandry/api/engines.py` |
| `POST` | `/api/engines/{id}/selftest` | new | 4.19 | `ligandry/api/engines.py` |
| `POST` | `/api/engines/{id}/probe-limits` | new | 4.20 | `ligandry/api/engines.py` |
| `GET` | `/api/devices` | new | 4.21 | `ligandry/api/install.py` |
| `GET` | `/api/network` | new | 4.22 | `ligandry/api/install.py` |
| `POST` | `/api/network/test` | new | 4.22 | `ligandry/api/install.py` |
| `GET` | `/api/settings` | new | 4.23 | `ligandry/api/settings.py` |
| `PUT` | `/api/settings` | new | 4.23 | `ligandry/api/settings.py` |
| `GET` | `/api/messages` | new | 4.24 | `ligandry/api/messages.py` |
| `GET` | `/api/defaults` | new | 4.25 | `ligandry/api/defaults.py` |
| `POST` | `/api/receptors` | new | 5.1 | `ligandry/api/receptors.py` |
| `GET` | `/api/receptors` | new | 5.2 | `ligandry/api/receptors.py` |
| `GET` | `/api/receptors/{id}` | new | 5.2 | `ligandry/api/receptors.py` |
| `PATCH` | `/api/receptors/{id}` | new | 5.3 | `ligandry/api/receptors.py` |
| `GET` | `/api/receptors/{id}/structure` | new | 5.4 | `ligandry/api/receptors.py` |
| `POST` | `/api/receptors/{id}/prepare` | new | 5.5 | `ligandry/api/receptors.py` |
| `POST` | `/api/receptors/{id}/box/suggest` | new | 5.6 | `ligandry/api/receptors.py` |
| `POST` | `/api/receptors/{id}/reference` | new | 5.6 | `ligandry/api/receptors.py` |
| `POST` | `/api/receptors/{id}/box/check` | new | 5.7 | `ligandry/api/receptors.py` |
| `POST` | `/api/receptors/{id}/pockets` | new | 5.8 | `ligandry/api/receptors.py` |
| `GET` | `/api/receptors/{id}/pockets` | new | 5.8 | `ligandry/api/receptors.py` |
| `GET` | `/api/receptors/{id}/pockets/p2rank` | new | 5.8a | `ligandry/api/receptors.py` |
| `POST` | `/api/receptors/{id}/pockets/p2rank` | new | 5.8a | `ligandry/api/receptors.py` |
| `POST` | `/api/receptors/{id}/redock` | new | 5.9 | `ligandry/api/receptors.py` |
| `GET` | `/api/receptors/{id}/redock` | new | 5.9 | `ligandry/api/receptors.py` |
| `DELETE` | `/api/receptors/{id}` | new | 5.10 | `ligandry/api/receptors.py` |
| `POST` | `/api/receptors/{id}/pockets/save` | new | 5.11 | `ligandry/api/receptors.py` |
| `DELETE` | `/api/receptors/{id}/pockets/{pocket_id}` | new | 5.11 | `ligandry/api/receptors.py` |
| `POST` | `/api/receptors/{id}/variants` | new | 5.12 | `ligandry/api/receptors.py` |
| `POST` | `/api/libraries` | changed | 6.1 | `ligandry/api/libraries.py (existing)` |
| `GET` | `/api/libraries/{id}` | changed | 6.2 | `ligandry/api/libraries.py (existing)` |
| `GET` | `/api/libraries` | changed | 6.3 | `ligandry/api/libraries.py (existing)` |
| `GET` | `/api/libraries/{id}/funnel` | new | 6.3 | `ligandry/api/libraries.py (existing)` |
| `GET` | `/api/libraries/{id}/problems` | new | 6.3 | `ligandry/api/libraries.py (existing)` |
| `POST` | `/api/libraries/{id}/mapping` | new | 6.3 | `ligandry/api/libraries.py (existing)` |
| `POST` | `/api/libraries/{id}/files` | new | 6.3 | `ligandry/api/libraries.py (existing)` |
| `POST` | `/api/libraries/{id}/depictions` | new | 6.3 | `ligandry/api/libraries.py (existing)` |
| `POST` | `/api/libraries/{id}/subset` | new | 6.3 | `ligandry/api/libraries.py (existing)` |
| `POST` | `/api/libraries/{id}/selection` | new | 6.3 | `ligandry/api/libraries.py (existing)` |
| `PATCH` | `/api/libraries/{id}/ligands/{name}` | new | 6.3 | `ligandry/api/libraries.py (existing)` |
| `POST` | `/api/libraries/{id}/filters/preview` | new | 6.3 | `ligandry/api/libraries.py (existing)` |
| `POST` | `/api/libraries/kmers` | changed | 6.3 | `ligandry/api/libraries.py (existing)` |
| `POST` | `/api/libraries/{id}/flex-sample` | new | 6.3 | `ligandry/api/libraries.py (existing)` |
| `POST` | `/api/libraries/{id}/validate` | new | 6.3 | `ligandry/api/libraries.py (existing)` |
| `POST` | `/api/libraries/lookup` | new | 6.3 | `ligandry/api/libraries.py (existing)` |
| `DELETE` | `/api/libraries/{id}` | changed | 6.3 | `ligandry/api/libraries.py (existing)` |
| `POST` | `/api/libraries/paths` | changed | 6.3 | `ligandry/api/libraries.py (existing)` |
| `GET` | `/api/protonation/status` | new | 6.4 | `ligandry/api/protonation.py` |
| `GET` | `/api/protonation/analyses` | new | 6.4 | `ligandry/api/protonation.py` |
| `POST` | `/api/protonation/analyses` | new | 6.4 | `ligandry/api/protonation.py` |
| `GET` | `/api/protonation/analyses/{key}` | new | 6.4 | `ligandry/api/protonation.py` |
| `GET` | `/api/protonation/analyses/{key}/populations.csv` | new | 6.4 | `ligandry/api/protonation.py` |
| `POST` | `/api/protonation/analyses/{key}/sdf` | new | 6.4 | `ligandry/api/protonation.py` |
| `GET` | `/api/protonation/analyses/{key}/sites.png` | new | 6.4 | `ligandry/api/protonation.py` |
| `GET` | `/api/protonation/analyses/{key}/structures/{state}.png` | new | 6.4 | `ligandry/api/protonation.py` |
| `GET` | `/api/protonation/analyses/{key}/structures/{state}.mol` | new | 6.4 | `ligandry/api/protonation.py` |
| `POST` | `/api/protonation/analyses/{key}/libraries` | new | 6.4 | `ligandry/api/protonation.py` |
| `POST` | `/api/drafts` | new | 7.1 | `ligandry/api/drafts.py` |
| `GET` | `/api/drafts` | new | 7.1 | `ligandry/api/drafts.py` |
| `GET` | `/api/drafts/{id}` | new | 7.1 | `ligandry/api/drafts.py` |
| `PATCH` | `/api/drafts/{id}` | new | 7.1 | `ligandry/api/drafts.py` |
| `PUT` | `/api/drafts/{id}` | new | 7.1 | `ligandry/api/drafts.py` |
| `DELETE` | `/api/drafts/{id}` | new | 7.1 | `ligandry/api/drafts.py` |
| `POST` | `/api/plan` | new | 7.2 | `ligandry/api/plan.py` |
| `GET` | `/api/plan/{id}` | new | 7.3 | `ligandry/api/plan.py` |
| `GET` | `/api/plan/{id}/ligands` | new | 7.4 | `ligandry/api/plan.py` |
| `GET` | `/api/plan/{id}/ligands/{name}/audit` | new | 7.5 | `ligandry/api/plan.py` |
| `POST` | `/api/plan/{id}/ligands/{name}/whatif` | new | 7.6 | `ligandry/api/plan.py` |
| `POST` | `/api/plan/rules/preview` | new | 7.7 | `ligandry/api/plan.py` |
| `GET` | `/api/plan/{id}/events` | new | 7.8 | `ligandry/api/plan.py` |
| `GET` | `/api/settings/policies` | new | 7.9 | `ligandry/api/plan.py` |
| `POST` | `/api/settings/policies` | new | 7.9 | `ligandry/api/plan.py` |
| `PUT` | `/api/settings/policies/{id}` | new | 7.9 | `ligandry/api/plan.py` |
| `DELETE` | `/api/settings/policies/{id}` | new | 7.9 | `ligandry/api/plan.py` |
| `GET` | `/api/home` | new | 7.10 | `ligandry/api/plan.py` |
| `GET` | `/api/home/attention` | new | 7.10 | `ligandry/api/plan.py` |
| `POST` | `/api/home/attention/{id}/snooze` | new | 7.10 | `ligandry/api/plan.py` |
| `DELETE` | `/api/home/attention/snoozes` | new | 7.10 | `ligandry/api/plan.py` |
| `GET` | `/api/runs/{id}/record` | new | 7.11 | `ligandry/api/plan.py` |
| `POST` | `/api/runs/{id}/record/verify` | new | 7.11 | `ligandry/api/plan.py` |
| `PATCH` | `/api/runs/{id}/record` | new | 7.11 | `ligandry/api/plan.py` |
| `GET` | `/api/runs/{id}/receipts` | new | 7.12 | `ligandry/api/plan.py` |
| `GET` | `/api/runs/{id}/results/{ligand}/flex` | new | 7.13 | `ligandry/api/plan.py` |
| `POST` | `/api/runs` | changed | 8.1 | `ligandry/api/runs.py` |
| `GET` | `/api/runs` | changed | 8.2 | `ligandry/api/runs.py` |
| `GET` | `/api/runs/{id}` | changed | 8.3 | `ligandry/api/runs.py` |
| `PATCH` | `/api/runs/{id}` | new | 8.4 | `ligandry/api/runs.py` |
| `DELETE` | `/api/runs/{id}` | new | 8.4 | `ligandry/api/runs.py` |
| `POST` | `/api/runs/{id}/duplicate` | new | 8.5 | `ligandry/api/runs.py` |
| `POST` | `/api/runs/{id}/followup` | new | 8.5 | `ligandry/api/runs.py` |
| `POST` | `/api/runs/{id}/stop` | changed | 8.6 | `ligandry/api/runs.py` |
| `POST` | `/api/runs/{id}/pause` | changed | 8.6 | `ligandry/api/runs.py` |
| `POST` | `/api/runs/{id}/resume` | changed | 8.6 | `ligandry/api/runs.py` |
| `POST` | `/api/runs/{id}/restart` | changed | 8.6 | `ligandry/api/runs.py` |
| `GET` | `/api/runs/{id}/ledger` | new | 8.7 | `ligandry/api/runs.py` |
| `POST` | `/api/runs/{id}/retry` | new | 8.7 | `ligandry/api/runs.py` |
| `GET` | `/api/runs/{id}/log` | new | 8.8 | `ligandry/api/runs.py` |
| `GET` | `/api/runs/{id}/events` | changed | 8.9 | `ligandry/api/runs.py` |
| `GET` | `/api/runs/{id}/results` | changed | 8.10 | `ligandry/api/results.py` |
| `GET` | `/api/runs/{id}/results.csv` | changed | 8.10 | `ligandry/api/results.py` |
| `GET` | `/api/runs/{id}/results.xlsx` | new | 8.10 | `ligandry/api/results.py` |
| `GET` | `/api/runs/{id}/results/summary` | new | 8.10 | `ligandry/api/results.py` |
| `GET` | `/api/runs/{id}/results/aggregates` | new | 8.10 | `ligandry/api/results.py` |
| `GET` | `/api/runs/{id}/results/{ligand}` | new | 8.11 | `ligandry/api/results.py` |
| `GET` | `/api/runs/{id}/results/{ligand}/explain` | new | 8.12 | `ligandry/api/results.py` |
| `GET` | `/api/runs/{id}/ranking` | new | 8.13 | `ligandry/api/results.py` |
| `POST` | `/api/runs/{id}/ranking` | new | 8.13 | `ligandry/api/results.py` |
| `GET` | `/api/consensus/presets` | new | 8.13 | `ligandry/api/results.py` |
| `GET` | `/api/compare` | new | 8.14 | `ligandry/api/runs.py` |
| `POST` | `/api/runs/{id}/exports` | new | 8.15 | `ligandry/api/runs.py` |
| `POST` | `/api/runs/{id}/exports/preview` | new | 8.15 | `ligandry/api/runs.py` |
| `GET` | `/api/exports/{id}` | new | 8.15 | `ligandry/api/runs.py` |
| `GET` | `/api/exports/{id}/download` | new | 8.15 | `ligandry/api/runs.py` |
| `GET` | `/api/runs/{id}/report` | new | 8.15 | `ligandry/api/runs.py` |
| `POST` | `/api/export/script` | changed | 8.15 | `ligandry/api/exports.py` |
| `GET` | `/api/campaigns` | new | 8.16 | `ligandry/api/campaigns.py` |
| `POST` | `/api/campaigns` | new | 8.16 | `ligandry/api/campaigns.py` |
| `POST` | `/api/campaigns/preflight` | new | 8.16 | `ligandry/api/campaigns.py` |
| `GET` | `/api/campaigns/{id}` | new | 8.16 | `ligandry/api/campaigns.py` |
| `DELETE` | `/api/campaigns/{id}` | new | 8.16 | `ligandry/api/campaigns.py` |
| `POST` | `/api/runs/{id}/rescore` | new | 8.17 | `ligandry/api/rescore.py` |
| `GET` | `/api/runs/{id}/rescores` | new | 8.17 | `ligandry/api/rescore.py` |
| `GET` | `/api/runs/{id}/results/{ligand}/poses` | new | 9.1 | `ligandry/api/poses.py` |
| `GET` | `/api/runs/{id}/poses/{pose_id}` | new | 9.2 | `ligandry/api/poses.py` |
| `GET` | `/api/runs/{id}/receptor` | new | 9.3 | `ligandry/api/poses.py` |
| `GET` | `/api/runs/{id}/results/{ligand}/energy` | new | 9.4 | `ligandry/api/poses.py` |
| `GET` | `/api/runs/{id}/results/{ligand}/contacts` | new | 9.5 | `ligandry/api/poses.py` |
| `GET` | `/api/runs/{id}/results/{ligand}/validity` | new | 9.6 | `ligandry/api/validity.py` |
| `GET` | `/api/runs/{id}/poses/{pose_id}/validity` | new | 9.6 | `ligandry/api/validity.py` |
| `GET` | `/api/validity/reference` | new | 9.6 | `ligandry/api/validity.py` |
| `GET` | `/api/samples` | new | 10.1 | `ligandry/api/samples.py` |
| `POST` | `/api/samples/{id}/open` | new | 10.2 | `ligandry/api/samples.py` |
| `POST` | `/api/runs/estimate` | new | 8.18 | `ligandry/api/runs.py` |
| `GET` | `/api/cabs/capabilities` | new | 10A.1 | `ligandry/api/cabs.py` |
| `POST` | `/api/cabs/estimate` | new | 10A.2 | `ligandry/api/cabs.py` |
| `GET` | `/api/cabs/studies` | new | 10A.3 | `ligandry/api/cabs.py` |
| `POST` | `/api/cabs/studies` | new | 10A.3 | `ligandry/api/cabs.py` |
| `GET` | `/api/cabs/studies/{id}` | new | 10A.3 | `ligandry/api/cabs.py` |
| `GET` | `/api/cabs/studies/{id}/result` | new | 10A.4 | `ligandry/api/cabs.py` |
| `GET` | `/api/cabs/studies/{id}/files/{name}` | new | 10A.4 | `ligandry/api/cabs.py` |
| `POST` | `/api/cabs/studies/{id}/cancel` | new | 10A.5 | `ligandry/api/cabs.py` |
| `DELETE` | `/api/cabs/studies/{id}` | new | 10A.5 | `ligandry/api/cabs.py` |
| `POST` | `/api/cabs/studies/{id}/models/{n}/target` | new | 10A.5 | `ligandry/api/cabs.py` |
