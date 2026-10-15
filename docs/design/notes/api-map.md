# Ligandry API map: what exists, what a polished web UI still needs

Research notes for designers who have not seen the code. Written 2026-10-13 against the uncommitted working tree of
`/home/aleff/vs/Ligandry` (version 0.1.0). Nothing in the repo was changed to produce this document.

**How to read the evidence tags.** Every claim that matters carries one of:

- **[ran]** observed by executing it: against a scratch API server (`uvicorn ligandry.api.app:app`) whose
  `LIGANDRY_HOME` was a temporary directory that symlinks the real engines (`components/`, `envs/`, `bin/`) of
  `~/.ligandry` and keeps its own database, libraries, runs and grid cache. The real prefix was only read. The engines were
  real (AutoDock-GPU 1.6 built for sm_120, GNINA 1.3.3, Meeko 0.8, AutoGrid4, PDB2PQR 3.7.1) on the RTX 5070 Laptop GPU.
- **[code]** read from the source, not executed.
- **[infer]** reasoning from the above, not verified.

Vina-GPU, Boltz-2 and DynamicBind are **not installed on this host**, so everything said about their results is
**[code]** only. Section 11 lists what was not verified.

**Snapshot warning.** Five routers (`install`, `plan`, `poses`, `receptors`, `samples`) are registered but are empty stubs in
this snapshot (each file says "filled in by the owner of this module"). Other work may have filled them since. Re-read
`GET /openapi.json` before designing against section 3.6.

---

## 1. Summary for designers

What works end to end today **[ran]**: upload or generate a ligand library, start a run from raw inputs (receptor PDB +
SMILES + box), watch it over SSE, get ranked results as JSON/CSV, export a standalone bash/SLURM script. A two-engine
campaign (AutoDock-GPU + GNINA, 4 ligands, one of them a deliberately broken SMILES) took 26 s wall time through the HTTP
API and produced correct per-ligand failures without collateral damage.

What the owner's two directives need and the API does not yet give:

1. **No flexibility transparency anywhere (directive 2).** The API has no field for ligand flexibility, torsion count,
   rotatable-bond list, receptor flexibility or what each engine does with them. Ligand preparation is hard-wired (Meeko
   defaults, one conformer, fixed seed 42). The torsion count that the Meeko worker computes is thrown away in
   `prep/stage.py`. A user-supplied PDBQT that is rigid goes through with `ligand_errors: 0`, `status: done`, and the only
   trace is `extras.rotatable_bonds = 0.0` after the fact **[ran]**. This is the VS_UI failure mode, still reachable
   through the "bring your own PDBQT" door. See section 7.
2. **The browser cannot give the program a receptor.** A receptor is a server-side path string. No upload, no analysis, no
   pocket or box help, no structure to display. The routers meant for this are empty.
3. **No run preview.** Parameters are not validated against the engine schemas, a box of `[-5, 0, 1e6]` is accepted with
   201 **[ran]**, and every problem surfaces later, per ligand, as a log line or a terse error string.
4. **No poses over HTTP.** `pose_path` is an absolute server path in the results JSON; nothing serves the file, the
   receptor, or per-pose scores.
5. **No install endpoints.** `GET /api/components` lists and rates components; there is no way to install, uninstall,
   follow progress or repair from the browser. The installer itself runs synchronous subprocesses with captured output, so
   it cannot stream a live log as written.
6. **First-run packaging defects** that break "install and open the browser" on a fresh machine **[ran]**: the wheel
   built from this tree contains no `ligandry/web/`, and the launcher env that `install.sh` builds has no `uvicorn`, so
   `ligandry serve` crashes. See section 9.5.
7. **Event stream and run state are in memory** and one SSE edge case hangs forever. See sections 4 and 9.

Everything below is detail for those seven points plus the secondary gaps.

---

## 2. Runtime facts that constrain the UI

| Fact | Detail | Tag |
|---|---|---|
| One process | `ligandry serve` runs uvicorn on `127.0.0.1:8000` (flags `--host`, `--port`, `--prefix`). It serves `/api/*`, FastAPI docs at `/docs`, `/redoc`, `/openapi.json`, and the prebuilt SPA from `ligandry/web/` mounted at `/` with an `index.html` fallback for unknown non-API paths (so client routes survive reload). Today `ligandry/web/` holds a 447-byte placeholder page. | [code][ran] |
| Campaigns are threads | `POST /api/runs` starts a daemon thread inside the API process that runs `Campaign.run()`. Engines are subprocesses started with `start_new_session=True` (own process group; cancel sends SIGTERM then SIGKILL after 5 s). If the API process dies, the thread dies; the child processes are in their own session and are not killed by that. | [code][infer for orphans] |
| Engines run one after another | `Campaign.run` loops `for er in self.engines`. Engines in one run never overlap. Per-ligand engines (GNINA) use `workers` threads (default 1); batch engines (AutoDock-GPU, DynamicBind) run one process per `batch_size` ligands (default 500). | [code] |
| One data directory for everything | `get_home()` = `$LIGANDRY_HOME` or `~/.ligandry` is simultaneously the **install prefix** (`components/`, `envs/`, `bin/`, `state.json`), the **run store** (`ligandry.db`), **libraries** (`libraries/<id>/`), **run work dirs** (`runs/<id>/`) and the **grid cache** (`cache/grids/<key>/`). | [code][ran] |
| Python split | The API env (`core`: fastapi, uvicorn, pydantic, python-multipart, numpy, pandas) has **no RDKit, no gemmi, no Meeko**. Those live in the `rdkit-meeko` env and are called as subprocesses (`prep/tools.py` `TOOLS` table, `prep/meeko_worker.py`). Open Babel and AutoGrid4 have their own envs. Anything chemical the UI needs (2D depiction, descriptors, SMILES validation, structure analysis) must either run in a worker in that env or in the browser. The manifest does list `gemmi` in `rdkit-meeko`, and the host env has gemmi 0.7.5. | [code][ran] |
| Auth / CORS | None. No auth, no `CORSMiddleware`. A Vite dev server on another port needs a proxy. | [code] |
| Server-side paths are trusted | `POST /api/libraries/paths`, `RunIn.receptor` and `RunIn.ligands[].path` read any file the server user can read. Fine on a local install, not for a shared host. | [code] |
| Blocking handlers | All handlers except `events` are plain `def` (FastAPI threadpool). `GET /api/system` took 0.56 s, `GET /api/engines/gnina/health` 1.25 s (it launches the binary; probe timeout 30 s). Nothing is cached. | [ran] |
| No run queue | `status: "queued"` is set at insert time but the thread starts immediately. Two runs started together both use GPU 1; there is no scheduler or resource lock. | [code] |
| Timestamps | Epoch seconds as floats everywhere (`created`, `finished`, `updated`). | [ran] |
| JSON NaN/inf | `NaN` and `Infinity` in `extras` come back from the results endpoint as `null`; the CSV endpoint writes `nan`/`inf` text. A UI cannot tell "missing" from "not finite". | [ran] |

On-disk layout of one run, as produced by the AutoDock-GPU + GNINA run **[ran]** (`<home>` is the data directory):

```
<home>/ligandry.db                                     SQLite: runs, results
<home>/libraries/<12 hex>/library.json                 ingested library (see 5.3)
<home>/libraries/<id>/uploads/<file>                   as uploaded
<home>/libraries/<id>/staged/<name>.sdf|.mol2|.pdb...  one file per compound for structure inputs
<home>/cache/grids/<20 hex>/meta.json + *.map + *.maps.fld   AutoGrid4 maps, content-addressed
<home>/runs/<run>/prep/receptor/<stem>_h.pdb, .pqr, .log, <stem>.pdbqt   re-made for every run
<home>/runs/<run>/prep/ligands/<name>.pdbqt, <name>.sdf, .jobs/chunk_*.json
<home>/runs/<run>/autodock-gpu/batch_00000/{filelist.txt, filelist.txt.timing, ligands/, maps/ (hard links),
                                            <name>.dlg, <name>.xml, <name>-best.pdbqt}
<home>/runs/<run>/gnina/<name>/<name>.sdf.gz           all poses with per-pose tags
```

---

## 3. Endpoint reference

### 3.0 Conventions

- JSON in and out unless stated. IDs: runs are 12 hex chars (`uuid4().hex[:12]`); libraries are 12 hex, **strictly lowercase**
  (`0123456789AB` is a 404).
- **Two error shapes.** Handler errors are `{"detail": "<string>"}`. Pydantic validation errors are
  `{"detail": [{"type","loc","msg","input"}, ...]}` (status 422). A client must handle both. Status codes used: 201 (created),
  202 (restart accepted), 400 (unsafe archive), 404 (unknown id/engine/library), 409 (run active / not active), 422 (validation).
- Errors carry no machine-readable code and no remedy hint; the only structure is the status code and the English string.
- No pagination except `GET /api/libraries/{id}` (`offset`, `limit` clamped to 1..1000).

### 3.1 Summary table

| Method | Path | Purpose | Status |
|---|---|---|---|
| GET | `/api/health` | liveness + version | works |
| GET | `/api/system` | host detection (OS, GPUs, tools, capability tokens) | works |
| GET | `/api/components` | installer catalogue with install state and compatibility rating | works |
| GET | `/api/engines` | engine registry with install state and capability tokens | works |
| GET | `/api/engines/{id}/schema` | JSON-Schema of engine parameters | works (see section 6 for defects) |
| GET | `/api/engines/{id}/health` | starts the binary to check it loads | works |
| POST | `/api/libraries` | multipart upload of one or more library files | works |
| POST | `/api/libraries/paths` | ingest server-side files | works |
| POST | `/api/libraries/kmers` | sliding-window peptide library from FASTA | works |
| GET | `/api/libraries` | list libraries (no ligands) | works |
| GET | `/api/libraries/{id}` | one library with a page of ligands | works |
| DELETE | `/api/libraries/{id}` | delete library and files | works (no check for runs that use it) |
| POST | `/api/runs` | start a run | works |
| POST | `/api/runs/{id}/restart` | continue from stored config, skipping finished pairs | works |
| GET | `/api/runs` | list runs (no config) | works (unpaged) |
| GET | `/api/runs/{id}` | run + status counts + `active` | works |
| POST | `/api/runs/{id}/stop`, `/pause`, `/resume` | control an active run | works (semantics in 9.3) |
| GET | `/api/runs/{id}/events` | SSE stream | works (defects in section 4) |
| GET | `/api/runs/{id}/results` | all result rows, optional consensus ranking | works (unpaged) |
| GET | `/api/runs/{id}/results.csv` | wide CSV, optional ranking | works |
| POST | `/api/export/script` | standalone bash/SLURM script | works |
| any | `/api/install`, `/api/plan`, `/api/poses`, `/api/receptors`, `/api/samples` | routers registered, **no routes** | stubs |

There is no `DELETE /api/runs/{id}`, no run rename, no `/api/presets`, no `/api/devices`, no file browser, no receptor,
pose or structure endpoint, no install/uninstall endpoint.

### 3.2 System and catalogue

**`GET /api/health`** -> `{"status": "ok", "version": "0.1.0"}`

**`GET /api/system`** -> `SystemInfo.to_dict()` **[ran]**:

```json
{"os": "linux", "distro": "ubuntu", "arch": "x86_64", "wsl": true, "python": "3.14.6", "cpu_count": 24,
 "gpus": [{"name": "NVIDIA GeForce RTX 5070 Laptop GPU", "memory_mb": 8151, "driver": "592.02", "compute_cap": "12.0"}],
 "tools": {"conda": "/home/aleff/anaconda3/condabin/conda", "mamba": null, "micromamba": null, "docker": null,
           "apptainer": null, "singularity": null, "git": "/usr/bin/git", "make": "/usr/bin/make", "gcc": "/usr/bin/gcc",
           "nvcc": null, "sbatch": null, "ssh": "/usr/bin/ssh", "clinfo": null, "node": "...", "npm": "..."},
 "capabilities": ["arch:x86_64", "conda", "conda-like", "gcc", "git", "gpu:blackwell", "gpu:cc12.0", "gpu:nvidia",
                  "make", "os:linux", "ssh"]}
```

- `python` is the **API process's** interpreter (3.14.6 here), not a machine fact.
- `distro` is the `ID=` of `/etc/os-release` only: **no version** (24.04 is not reported), no kernel, no glibc.
- `wsl` is `"microsoft" in platform.release()`.
- `capabilities` is the vocabulary component manifests use: `os:linux`, `arch:x86_64|aarch64`, `gpu:nvidia`,
  `gpu:cc<major.minor>`, `gpu:blackwell` (compute capability major >= 10), `cuda-toolkit` (nvcc present), `opencl`
  (clinfo platform or `/etc/OpenCL/vendors`), `conda`, `mamba`, `micromamba`, `docker`, `apptainer`, `singularity`,
  `git`, `make`, `gcc`, `sbatch`, `ssh`, `conda-like`, `hpc-container`.
- **Not reported** (needed for an installer that adapts to many machines): RAM, free disk at the install prefix and whether
  it is writable, per-GPU index/free memory/utilisation, CUDA version the driver supports, OpenCL platform list,
  container/sandbox detection, network reachability/proxy, sudo, whether `uv` is present, the prefix path itself.

**`GET /api/components`** -> list **[ran]** (16 components on this host):

```json
{"id": "gnina", "name": "GNINA", "group": "engine", "description": "...", "size_mb": 1960,
 "requires": ["core", "cuda-runtime"], "installed": true, "status": "ok", "reasons": [], "remote_possible": false}
```

- `group` in `core | runtime | engine | prep | backend | extra`. `status` in `ok | caveats | unavailable`.
- `installed` = the id is a key in `<prefix>/state.json` (`{"<id>": {"name","group"}}`). It is not verified against files or
  health. The state records no version, timestamp or log.
- `reasons` mixes real caveats with informational text: the **installed and working** `autodock-gpu` is rated `caveats`
  because its manifest has an `[info]` note ("Blackwell GPU ... built from source with CUDA 12.9 ... about 1.5 GB of compiler
  env and a few minutes") **[ran]**. A UI that shows `caveats` as a warning will mislabel it.
- `size_mb` is a static number per component. It does not follow the host: autodock-gpu says 15 MB while its Blackwell path
  needs a ~1.5 GB build env. Profile totals on this host (conditional dependencies included): minimal 120 MB, docking
  7,205 MB, full 22,718 MB, hpc-worker 22,205 MB **[ran]**.
- `requires` lists only unconditional dependencies. Conditional ones (`[[dependency]]` with `when`/`unless`, for example
  autodock-gpu needs `cuda-runtime` on NVIDIA unless Blackwell) are not exposed, nor are `os`, `arch`, `needs`, the raw
  `notes`, the `check` command, or the install steps. The profiles (`PROFILES` in `components.py`) are not exposed.
- Components on this host **[ran]**: core 120 MB, cuda-runtime 3500, rdkit-meeko 450, openbabel 200, autogrid4 60,
  autodock-gpu 15, gnina 1960 (installed); vina-gpu 900 (caveats: no OpenCL runtime detected; "NVIDIA WSL2 drivers expose CUDA
  only"), boltz2 6000, dynamicbind 9000, s4pred 450, seqkit 20, backend-ssh/slurm/container, sample-data 40 (not installed).
  The `sample-data` manifest has **no install steps** (installing it installs nothing).

**`GET /api/engines`** -> list **[ran]**:

```json
{"id": "autodock-gpu", "name": "AutoDock-GPU", "component": "autodock-gpu",
 "capabilities": ["batch", "flexible_residues", "multi_gpu", "needs_grid_maps", "needs_pdbqt", "returns_pose"],
 "installed": true, "message": ""}
```

`installed` is `Engine.detect(prefix).installed`: a file-exists check (DynamicBind also needs its `workdir/` checkpoints and
otherwise reports `installed: false, message: "model checkpoints (workdir/) missing"`). Not returned although the data
exists on the Python objects: `ligand_formats`, `receptor_format`, version, devices, `component` install state.

**`GET /api/engines/{id}/schema`** -> the engine's JSON Schema (full property lists in section 6). 404 for an unknown id.

**`GET /api/engines/{id}/health`** -> `{"ok": bool, "message": str, "missing_libs": [str], "version": str|null}` **[ran]**:

```json
{"ok": true, "message": "", "missing_libs": [], "version": "AutoDock-GPU version: v1.6"}
{"ok": false, "message": "component not installed", "missing_libs": [], "version": null}
```

Runs the probe command (`--version`; DynamicBind probes its env's `python --version`). 1.25 s for GNINA. `ok` means "no
evidence that it cannot start"; a probe that times out is reported `ok: true` with a note.

### 3.3 Libraries

A library is the unit a run consumes. `library.json` is described in 5.3.

**`POST /api/libraries`** (multipart, repeatable field `files`) -> 201 + summary. Accepts `.smi/.smiles/.txt` (SMILES, one per
line, `SMILES name`, whitespace/tab/comma separated, `#` comments, header row tolerated), `.sdf/.sd`, `.mol`, `.mol2`, `.pdb`, `.pdbqt`,
`.fasta/.fa/.fna/.pep`, and `.zip/.tar/.tgz` archives (path-traversal and 4 GiB guards, nested 3 deep). Summary **[ran]**:

```json
{"id": "80e922a4c92f", "name": "trypanocidal_drugs.sdf", "created": 1791908312.46, "total": 5,
 "molecule_class": "small_molecule", "formats": ["sdf"], "errors": [], "n_errors": 0,
 "preview": [{"name": "Benznidazole", "smiles": null, "sequence": null,
              "files": {"sdf": "staged/Benznidazole.sdf"}, "is_3d": true}]}
```

- `molecule_class`: `peptide` (all FASTA), `pre_prepared` (all PDBQT), else `small_molecule`.
- `preview` = first 20 ligands. `errors` = first 50 skip reasons as plain strings, `n_errors` = total.
- 422 `{"detail": "No ligands found: <first 3 errors>"}` when nothing was read. 400 for an unsafe archive (and nothing is left
  on disk **[ran in tests]**).
- **Rejected formats [ran]:** `.smi.gz` -> 422 "lib.smi.gz is not a zip or tar archive" (any single gzip file is treated as an
  archive); `.csv` -> 422 "cannot tell the format of lib.csv" (not in the extension table, content sniffing misses short
  SMILES). A `smiles,name` CSV renamed `.smi` works. Both gzip-ed SMILES/SDF and CSV are the usual shapes of commercial
  library downloads.
- **No SMILES validation at intake [ran]:** a library containing `C1CC((` is accepted with `errors: []`; the failure only
  appears when the run prepares it ("ValueError: invalid SMILES").
- SDF/MOL2 ligands have `smiles: null`; nothing renders them. `is_3d` is only computed for SDF (null for MOL2/PDB/PDBQT/SMILES).
- 100,000 SMILES: ingest 0.96 s, `library.json` 9.4 MB, one page request 0.16 s because the whole JSON is re-read per request
  **[ran]**.

**`POST /api/libraries/paths`** body `{"paths": ["/abs/file.smi", ...], "name": "optional"}` -> 201 + summary. 422 `File not found: <path>`
(only the first missing one).

**`POST /api/libraries/kmers`** body `{"fasta": "<text>", "min_len": 3, "max_len": 9, "step": 1, "remove_duplicates": true, "name": null}`
(`min_len`, `max_len` 1..50) -> 201 + summary plus `total_generated`, `duplicates_removed`, `length_distribution` (keys are strings,
`{"3": 10, "4": 9}`) **[ran]**. Names are `<source>_<start>_<sequence>_<end>` (`toxin_1_MNV_3`). `Fragment.mw` and
`charge_ph7` exist in `peptides.py` but are not returned.

**`GET /api/libraries`** -> list of summaries without `preview`, newest first by mtime.

**`GET /api/libraries/{id}?offset=0&limit=100`** -> summary (no preview) + `offset`, `limit`, `ligands: [ligand rows]`.

**`DELETE /api/libraries/{id}`** -> `{"ok": true}`. No check that a stored run config still points at it (a later restart would 404).

Ligand row: `{"name", "smiles": str|null, "sequence": str|null, "files": {"<fmt>": "<path relative to the library dir>"}, "is_3d": bool|null}`.
The `files` paths are server-internal; nothing serves them.

### 3.4 Runs

**`POST /api/runs`** body `RunIn` (OpenAPI-verified **[ran]**):

```json
{
  "name": "string (required)",
  "receptor": "server path to .pdb or .pdbqt (required; must exist, else 422)",
  "library_id": "12-hex id  XOR  ligands: [{name, smiles?, sequence?, path?}]   (exactly one, else 422)",
  "engines": [{"engine_id": "autodock-gpu", "params": {"nrun": 5, "seed": 1},
               "workers": 1, "batch_size": 500, "timeout": null}],
  "box": {"center": [x, y, z], "size": [sx, sy, sz]},
  "ph": 7.4,
  "grid_spacing": 0.375
}
```

- Response 201 `{"id": "b948487f96c9"}`. The thread is already running when the response returns.
- Validation actually done (`_validate`): engine ids exist (422 "Unknown engine(s): ..."), receptor file exists (422), library
  exists (404), library not empty (422 "The library has no ligands"), exactly-one-source rule (422, pydantic shape).
- **Not validated [ran, 201 returned]:** `params` against the engine schema (`{"exhaustiveness": "banana", "nonsense": 1}`
  accepted), `box` values (`size: [-5, 0, 1e6]` accepted), `box` present for engines that need it, `workers`/`batch_size` ranges,
  receptor suffix (checked later in prep), whether the engine is installed or healthy.
- `ph` (0..14) and `grid_spacing` (0.05..2.0 exclusive of 0.05) are run-wide. `ph` matters only when the receptor PDB has no
  hydrogens (threshold: hydrogens < 20 % of ATOM records, `prep/receptor.py`).
- `LigandIn.path` may be any structure file; its format is inferred from the suffix and registered as that format's file.
- The same ligand name twice in inline `ligands` gets safe names `x`, `x__1` internally but the same original name in the results
  table, so the second result would overwrite the first (primary key `(run_id, ligand, engine)`). **[infer]**

**`POST /api/runs/{id}/restart`** -> 202 `{"id"}`. Re-validates the stored config; 404 unknown run or library; 409 `Run is already active`;
422 if the receptor file moved. Pairs already `done` are skipped. Failed pairs are retried. The event buffer is replaced, so
event numbering restarts at 0 (a client holding an old `Last-Event-ID` will be confused). **[code]** The check-then-launch is not
atomic (two simultaneous restarts could both start a campaign). **[infer]**

**`GET /api/runs`** -> `[{"id","name","status","created","finished"}]`, newest first, no pagination, no config.

**`GET /api/runs/{id}`** -> **[ran]**:

```json
{"id": "b948487f96c9", "name": "runA", "status": "done",
 "config": {"name": "runA", "receptor": "/home/.../receptor_fragment.pdb", "ligands": [], "library_id": "374ba64f310d",
            "engines": [{"engine_id": "autodock-gpu", "params": {"nrun": 5, "seed": 1}, "workers": 1, "batch_size": 500, "timeout": null},
                        {"engine_id": "gnina", "params": {"exhaustiveness": 4, "seed": 1}, "workers": 1, "batch_size": 500, "timeout": null}],
            "box": {"center": [67.36, 82.44, 109.1], "size": [14.0, 14.0, 14.0]}, "ph": 7.4, "grid_spacing": 0.375},
 "created": 1791908334.78, "finished": 1791908361.08,
 "counts": {"done": 6, "failed": 2}, "active": false}
```

- `status` in `queued | running | done | failed | stopped`. `finished` is null until the run ends.
- `counts` counts **result rows (ligand x engine pairs)** by status, not ligands. The expected total (ligands x engines) is
  nowhere in this document: with `library_id` it needs a second call plus arithmetic.
- `active` = a campaign thread exists in this process. After a crash or restart, a run left `running` shows
  `status: "running", active: false` forever **[ran]**; nothing reconciles it.
- Whether the run is **paused** is not visible here (see 9.3).

**`POST /api/runs/{id}/stop|pause|resume`** -> `{"ok": true}`; 404 unknown; 409 `Run is not active`.

**`GET /api/runs/{id}/results?preset=<name>&method=minmax|rank`** -> **[ran]**:

```json
{"results": [
  {"run_id": "b948487f96c9", "ligand": "benznidazole", "engine": "autodock-gpu", "status": "done",
   "score": -5.6, "direction": "lower_better",
   "extras": {"ki_uM": 78.549, "n_poses": 5.0, "n_clusters": 4.0, "top_cluster_size": 1.0, "mean_energy": -5.6, "rotatable_bonds": 5.0},
   "pose_path": "/abs/server/path/.../benznidazole-best.pdbqt", "error": null, "updated": 1791908344.54},
  {"run_id": "b948487f96c9", "ligand": "broken", "engine": "gnina", "status": "failed", "score": null,
   "direction": "lower_better", "extras": {}, "pose_path": null,
   "error": "ligand preparation failed: ValueError: invalid SMILES", "updated": 1791908345.2}],
 "ranking": [{"ligand": "benznidazole", "combined_score": 1.0, "complete": true, "gnina.score": -5.08846, "gnina.cnn_affinity": 4.08},
             {"ligand": "broken", "combined_score": null, "complete": false}]}
```

- `ranking` only appears with `preset`. Presets: `dbsa`, `dbsa-legacy`, `vina+cnn` (**the `+` must be sent as `%2B`**: a raw
  `+` becomes a space and yields 422 "Unknown preset 'vina cnn'" **[ran]**). The preset list exists only in the 422 message;
  there is no listing endpoint and no way to send custom weights.
- Ranking is recomputed per request from the whole table. Min-max normalisation is relative to this run, so scores are not
  comparable across runs. Ligands missing any term are listed last with `complete: false` and `combined_score: null`.
- Results are unpaged, unsorted, unfiltered: the whole table for the run in one response.
- `direction` is per row and must drive ordering and colouring (`lower_better` for kcal/mol, `higher_better` for GNINA CNN,
  DynamicBind pKd and lDDT, Boltz-2 binder probability).

**`GET /api/runs/{id}/results.csv?preset=&method=`** -> `text/csv`, `Content-Disposition: attachment; filename="ligandry_<id>.csv"`. One
row per ligand; columns are `ligand` then every `<engine>.score` and `<engine>.<extra>` sorted alphabetically (with a preset:
`ligand,combined_score,complete,...`). `complete` is written as `True`/`False` (Python style). Failed ligands are rows of empty
cells; the error text is not in the CSV. **[ran]**

### 3.5 Export

**`POST /api/export/script`** body `{"flavor": "ligandry"|"thesis", "format": "bash"|"slurm", "config": {...}}` -> `text/plain`.
`config` keys (from `export.py`): `workdir`, `receptor`, `library` (all are **paths on the machine that will run the script**),
`grid_center` (or `center`) as `"x,y,z"` or a list, `grid_size` (angstrom) or `grid_npts`, `grid_spacing`, `nrun`, `device`
(`all` or an int), `seed`, `ph`, `heuristics`, `nev`, `ngen`, `lsmet`; SLURM adds `job_name`, `partition`, `gres`, `cpu_threads`,
`memory`, `time_limit`. 422 for an unknown flavor/format or a missing/invalid key. The script embeds the Meeko worker and the DLG
parser. It takes no run id: the UI has to rebuild `config` from the run's stored config, and it only covers AutoDock-GPU
(it knows nothing about GNINA, Vina-GPU, Boltz-2 or DynamicBind). **[code]**

### 3.6 Stub routers (no routes in this snapshot)

| Prefix | Intended use (from the file names and the plan) | What exists in the code that such an endpoint could wrap |
|---|---|---|
| `/api/receptors` | upload, analyse, store receptors | `prep/receptor.py` (`has_hydrogens`, `prepare_receptor`), `seq.py` (`pdb_chain_sequences`) |
| `/api/plan` | preflight / run preview | `Engine.build_command`, `prepare_inputs`, `GridSpec.from_box`, `Engine.health` |
| `/api/poses` | serve pose files to a 3D viewer | `dlg.extract_pose`, `engines/autodock_gpu.best_pose_pdbqt`, `Result.pose_path` |
| `/api/samples` | demo data | `tests/data/` (see section 8, G12) |
| `/api/install` | install jobs | `installer.install/uninstall`, `Catalog.resolve`, `PROFILES` |

---

## 4. The SSE event stream

`GET /api/runs/{id}/events` -> `text/event-stream; charset=utf-8`, headers `Cache-Control: no-cache`, `X-Accel-Buffering: no`.
Framing **[ran]** (the default `message` event type; the discriminator is `type` inside the JSON `data`):

```
id: 0
data: {"type": "run_started", "run_id": "b948487f96c9", "engines": ["autodock-gpu", "gnina"], "total": 4}

id: 1
data: {"type": "prep_started", "run_id": "b948487f96c9"}
```

`id` is a per-run sequence number from 0. The server polls its buffer every 100 ms. There are **no keep-alive comment lines**.

### 4.1 Event types

Every event also carries `type` and `run_id`. Fields below are the rest. **[ran]** for all types except `paused`/`resumed`
(also **[ran]**, in the pause probe) and `engine_finished` statuses other than `done` (**[code]**).

| `type` | Extra fields | Emitted | Notes |
|---|---|---|---|
| `run_started` | `engines: [id]`, `total: int` (number of ligands) | once, first | `total` is ligands, not pairs |
| `prep_started` | none | once | prep covers ligands, receptor, grids, in that order |
| `log` | `engine`, `ligand`, `line` | per output line | `engine` is `"prep"` or an engine id. `ligand` is `""` for prep, the **sanitised** ligand name for per-ligand engines (GNINA), and `"batch_00000"` for batch engines (AutoDock-GPU). Prep lines include the full `$ command ...` lines of the tools it runs. |
| `prep_finished` | `ligand_errors: int` (a count only), `engine_errors: {engine_id: message}` | once | which ligands failed to prepare, and why, is not in the event; it only reaches the user later as per-engine result errors |
| `engine_started` | `engine`, `total`, `pending` | per engine | `pending` < `total` on a resumed run |
| `result` | `engine`, `ligand` (**original** name), `score: float|null`, `error: str|null` | per result row saved | no extras, no pose, no direction; fetch `/results` for those. Batch engines emit all of a batch's results at the end of the batch. |
| `progress` | `engine`, `done`, `total` | after each ligand (per-ligand engines) or after each batch (batch engines) | with one batch of up to 500 ligands, progress goes 0 -> N in a single step **[ran]** (`done: 4, total: 4` after 2.3 s) |
| `paused`, `resumed` | none | on the control call | only these two say a run is paused |
| `engine_finished` | `engine`, `status`, optional `message` | per engine | `status` in `done`, `stopped`, `not_installed`, `prep_failed`, `unhealthy` (the last two with `message`) |
| `run_finished` | `status` in `done|failed|stopped`, optional `error` | once, last; the server then closes the stream | `failed` also when every pair failed ("no ligand succeeded") |

Not emitted: a "stopping" acknowledgement (stop shows up only as `run_finished: stopped`), per-ligand progress for batch engines,
ETA, throughput, GPU use, prep progress per ligand (only `prepared N/M ligands` log lines per chunk of 100), ligand-level prep
results, per-engine warnings.

Real sequence **[ran]**: 293 events for a 4-ligand, 2-engine run: 273 `log`, 8 `result`, 4 `progress`, 2 `engine_started`,
2 `engine_finished`, and one each of `run_started`, `prep_started`, `prep_finished`, `run_finished`. Timeline: prep done at 7.6 s,
AutoDock-GPU done at 10.0 s, GNINA done at 26.4 s (GNINA runs one process per ligand, about 5 s each including start-up).

### 4.2 Resume, buffering and the defects

- **Buffer.** `EventBuffer(maxlen=20000)` per run, in process memory (`_EVENTS` dict, never cleaned). It drops the oldest events and
  keeps numbering, so `Last-Event-ID` works until the id is evicted. A single AutoDock-GPU batch prints ~50-170 lines per ligand,
  so a few hundred ligands evict `run_started`, `prep_finished`, `engine_started` and early results. **The live view must be
  rebuilt from `GET /runs/{id}` + `GET /results`, not from events.** 175 of 185 events were `log` in a 3-ligand run **[ran]**.
- **Resume works** when the id is still buffered: `Last-Event-ID: 291` returns only `id: 292` and ends **[ran]**.
- **Hang [ran].** `Last-Event-ID: 292` (the id of `run_finished`, the last event) returns HTTP 200 and then **never sends data
  and never closes** (curl was still connected at its 6 s timeout). The generator only returns after it has *yielded* a
  `run_finished`; a client that already has it waits forever, polling every 100 ms. Browsers' `EventSource` reconnects
  automatically after the server closes the stream, and it sends the last id, so a client that does not call `close()` on
  `run_finished` creates exactly this hang on every reconnect.
- **Not in memory** (API restarted, or run never started in this process): the stream is `event: end` + `data: {}` (a *named*
  event, so a client must listen with `addEventListener("end", ...)`) and closes **[ran]**. There is no replay of what happened.
- **Logs are never persisted.** Once the buffer is gone, the engine log of a finished run is gone. The only durable per-ligand
  information is the result row and the files in the run work dir. **[code]**
- Poll cost is negligible: 0.67 ms per poll on a full 20,000-event buffer **[ran]**.

---

## 5. Data model

### 5.1 Python objects the API is built on (`engines/base.py`, `dlg.py`, `runtime.py`)

| Object | Fields |
|---|---|
| `Ligand` | `name`, `smiles?`, `path?`, `files: {fmt: Path}` (`pdbqt`, `sdf`, `mol2`, `pdb`; `path` registers under its suffix), `sequence?` |
| `Box` | `center (x,y,z)` angstrom, `size (x,y,z)` angstrom |
| `JobSpec` / `BatchSpec` | receptor, ligand(s), workdir, box, params |
| `Result` | `ligand`, `engine`, `score?`, `score_direction` (`lower_better` default), `pose_path?`, `extras: {str: float}`, `error?` |
| `EngineStatus` | `installed`, `version?`, `executable?`, `devices[]`, `message` (`version` and `devices` are never filled by any adapter) |
| `Health` | `ok`, `message`, `missing_libs[]`, `version?` |
| `DlgResult` (AutoDock-GPU) | `name`, `best_energy`, `best_run`, `n_runs`, `energies{run: kcal}`, `clusters[{rank, lowest_energy, run, mean_energy, size}]`, `breakdown{intermolecular, vdw_hbond_desolv, electrostatic, internal, torsional, unbound}`, `n_atoms`, `rotatable_bonds`, `run_time_s`, `grid_center`, `grid_size`. Only a subset reaches the API (see extras below). |

### 5.2 SQLite (`runstore.py`, `<home>/ligandry.db`)

```sql
runs    (id TEXT PRIMARY KEY, name TEXT, status TEXT, config TEXT /*JSON*/, created REAL, finished REAL)
results (run_id TEXT, ligand TEXT, engine TEXT, status TEXT /*done|failed*/, score REAL, direction TEXT,
         extras TEXT /*JSON*/, pose_path TEXT, error TEXT, updated REAL,  PRIMARY KEY (run_id, ligand, engine))
```

- One row per (run, ligand, engine). One `pose_path` per row; no pose table, no per-pose scores, no per-ligand table, no
  preparation table, no event/log table, no schema version or migrations.
- `status` is `failed` when `error` is set **or `score` is NULL**. Resume skips only `status = 'done'` pairs.
- One shared sqlite connection guarded by a lock (`check_same_thread=False`); every write commits. Fine for the 100k-ligand
  scale that the plan targets only if results are written in batches, which they are not (row-by-row commit). **[infer]**
- Ligand names in results are the **original** names (the runner maps its sanitised names back), but `pose_path` and `log`
  events use the sanitised ones.

### 5.3 Library on disk (`<home>/libraries/<id>/library.json`)

```json
{"id": "...", "name": "...", "created": 1791908312.46, "molecule_class": "small_molecule", "formats": ["sdf"],
 "errors": ["..."], "ligands": [{"name": "...", "smiles": null, "sequence": null,
                                 "files": {"sdf": "staged/Benznidazole.sdf"}, "is_3d": true}]}
```

Prepared files (3D SDF, PDBQT) are **not** written back to the library: every run prepares its ligands again under
`runs/<id>/prep/`. The receptor is likewise re-prepared per run (PDB2PQR + Meeko, about 5 s for the 10-residue fragment); only
the AutoGrid maps are cached across runs (key = SHA-256 of the receptor PDBQT bytes + centre, npts, spacing, ligand atom
types). **[ran]**

### 5.4 Result `extras` by engine

| Engine | `score` (direction) | `extras` keys | Evidence |
|---|---|---|---|
| autodock-gpu | best estimated free energy of binding, kcal/mol (`lower_better`) | `ki_uM`, `n_poses` (= number of LGA runs), `n_clusters`, `top_cluster_size`, `mean_energy` (only if clusters parsed), `rotatable_bonds` (torsions the engine actually used) | [ran] |
| gnina | Vina-style `minimizedAffinity` of the best-Vina pose, kcal/mol (`lower_better`) | `cnn_score` (0..1 pose confidence), `cnn_affinity` (predicted pK, higher better), `cnn_vs` (= score x affinity), `cnn_variance`, `n_poses` | [ran] |
| vina-gpu | min `VINA RESULT` kcal/mol (`lower_better`) | `n_poses` | [code] |
| boltz2 | `binder_probability` 0..1 (`higher_better`) by default; `affinity_value` = log10 IC50 in uM (`lower_better`) with `primary_score: affinity_value`; `confidence_score` (`higher_better`) when `predict_affinity` is false | every numeric field of `affinity_*.json` and `confidence_*_model_0.json`, plus `binder_probability`, `affinity_value` (NaN when absent) | [code] |
| dynamicbind | `affinity` pKd (`higher_better`) | `lddt` (max), `lddt_mean`, `affinity_best_pose`, `n_poses`. **No `pose_path`** (the adapter never sets one) | [code] |

`n_poses` means "LGA runs" for AutoDock-GPU and "poses written" for GNINA/Vina-GPU. The consensus layer reads the flat table
`score_table(run)` = `{ligand: {"<engine>.score": v, "<engine>.<extra>": v}}`.

---

## 6. Engine metadata as exposed today

`Engine.schema()` is the only machine-readable description of an engine's parameters. It is a hand-written JSON-Schema subset:
`type`, `enum`, `default`, `minimum`, `maximum`, `title`, `items`, `required`. There is **no `description`, no grouping, no
"advanced" flag, no units (except in a few titles), no visibility rule between fields, no presets, no cost hint**. Full property
lists **[ran]** (served by `GET /api/engines/{id}/schema`):

**autodock-gpu** (`required: ["maps_fld"]`): `maps_fld` (string), `flexres` (string path), `nrun` (int, 20, 1..8192), `lsmet` (enum
ad|sw|sd|fire, `ad`), `heuristics` (bool, true), `heurmax` (int, 12,000,000), `nev` (int), `ngen` (int), `autostop` (bool, true), `asfreq`
(int, 5), `stopstd` (number, 0.15), `psize` (int, 150), `lsit` (int, 300), `rmstol` (number, 2.0), `gbest` (bool, true), `xmloutput`
(bool, true), `device` (int, 1, min 1, "GPU (1-based)"), `all_devices` (bool), `seed` (int).

**gnina**: `exhaustiveness` (int, 8), `num_modes` (int, 9), `cnn_scoring` (enum none|rescore|refinement|metrics_rescore|
metrics_refinement|all, `rescore`), `autobox_ligand` (string path), `autobox_add` (number, 4.0), `flexdist_ligand` (path), `flexdist` (number),
`minimize` (bool), `score_only` (bool), `cpu` (int), `device` (int, "GPU device index", no base stated), `seed` (int).

**vina-gpu**: `variant` (enum of three), `thread` (int, 8000, 1..10000), `search_depth` (int), `num_modes` (int, 9),
`opencl_binary_path` (string).

**boltz2**: `protein_chain`, `protein_sequence`, `predict_affinity` (true), `primary_score` (enum), `msa` (string: `server`, `empty` or a path),
`pocket_residues` (int array, 1-based), `pocket_max_distance` (6, 4..20), `pocket_force`, `diffusion_samples` (1), `recycling_steps` (3),
`sampling_steps` (200), `diffusion_samples_affinity` (5), `sampling_steps_affinity` (200), `affinity_mw_correction`, `use_potentials`,
`devices` (1), `accelerator` (gpu|cpu), `no_kernels`, `output_format` (pdb|mmcif), `seed`.

**dynamicbind**: `savings_per_complex` (3), `samples_per_complex` (10), `inference_steps` (20), `device` (0), `num_workers` (4), `no_relax`,
`rigid_protein`, `seed` (42), `python`, `relax_python`.

### 6.1 Defects in what the schemas promise

1. **autodock-gpu marks `maps_fld` required**, yet a run builds the maps itself from the receptor and box unless `maps_fld` is
   given (`prep/stage.py`). A form generated from the schema would demand a file the user never has. **[ran]** (schema), **[code]** (behaviour).
2. **vina-gpu `variant` is ignored.** `build_command` never reads it; the executable is whichever variant `detect()` finds first.
   **[code]**
3. **Device indexing is inconsistent:** AutoDock-GPU `device` is explicitly 1-based (title and `minimum: 1`); GNINA `device` ("GPU device
   index", no base stated; the CUDA convention is 0-based **[infer]**) and DynamicBind `device` (default 0) look 0-based; Boltz-2 takes a
   device *count* (`devices`). No `/api/devices` exists to say which index is which GPU.
4. **Free-text file paths as parameters** (`flexres`, `autobox_ligand`, `flexdist_ligand`, `msa`, `opencl_binary_path`, `python`,
   `relax_python`) cannot be filled from a browser; they need a file picker, an upload, or to be derived by the platform.
5. **`flexres` plus grid maps is a scientific trap.** The maps are always built from the *full* receptor PDBQT, so a user-supplied
   `flexres` file would leave the same residues in the grid and as explicit flexible atoms. AutoDock's flexible-receptor workflow builds
   the maps from the rigid part only. **[code]** (the pipeline) plus domain knowledge (the rule).
6. **Boltz-2 does not use the receptor structure.** `render_yaml` reads only the receptor's amino-acid *sequence* (first chain or the
   `protein_chain`) and optional pocket residue indices; the 3D coordinates the user prepared and drew a box on are not input to Boltz-2. A UI
   that implies "docked into your receptor" would be wrong for this engine. **[code]**
7. `minimize` and `score_only` (GNINA) turn a docking search into a local optimisation or plain scoring; nothing in the schema says
   so, and nothing in the results flags it.

### 6.2 What each engine needs, from the code (no machine-readable form exists)

| Engine | Box | Ligand input | Receptor input | Flexibility notes |
|---|---|---|---|---|
| autodock-gpu | required (maps built from it) unless `maps_fld` | PDBQT with torsion tree (`ligand_formats = ("pdbqt",)`) | PDBQT -> AutoGrid4 maps (rigid) | ligand torsions from the PDBQT; receptor flexible only via `flexres`; observed engine ceiling for torsions in section 7 |
| gnina | box, or `autobox_ligand`, or `minimize`/`score_only` | SDF > MOL2 > PDBQT > PDB, whichever exists first | PDB as given (not the prepared PDBQT) | handles ligand torsions itself; flexible receptor residues via `flexdist_ligand` + `flexdist` |
| vina-gpu | required, checked per ligand | PDBQT | PDBQT (prepared) | like AutoDock; no flexible-residue support exposed |
| boltz2 | none (optional pocket residues) | SMILES only; affinity prediction limited to 128 ligand atoms (`MAX_AFFINITY_LIGAND_ATOMS`) | sequence only | co-folding: both sides are predicted |
| dynamicbind | none | SMILES only | PDB (whole file) | protein flexible by design; `rigid_protein` toggles it off |

Capability tokens in `capabilities` are free-form strings. The runner only branches on `needs_smiles`; prep on `needs_grid_maps` and
`needs_smiles`. Tokens like `needs_pdbqt`, `batch`, `multi_gpu`, `flexible_residues`, `opencl`, `constraints`, `predicts_pkd` are
informational and undocumented.

---

## 7. Ligand and receptor flexibility: what the platform decides today

This is the section the owner's second directive is about. Ligandry's default path is flexible (Meeko torsion trees). The problem is
that **nothing is visible, nothing is a choice, and one entry route bypasses the safeguard.**

### 7.1 Where flexibility is decided

| Route | What happens | User control | User visibility |
|---|---|---|---|
| SMILES, peptide sequence, or flat (2D) structure | RDKit ETKDGv3 embedding (seed 42), MMFF94 minimisation (UFF if MMFF has no parameters), then `MoleculePreparation()` with **Meeko defaults**, Gasteiger charges. Protonation is "as written". One conformer. | none (no field in `RunIn`; constants inside `prepare_ligands` and `meeko_worker.prepare`) | the worker returns `torsions` (TORSDOF) and `warnings`; `prepare_ligands` keeps `torsions` in `PrepResult`; **`prepare_inputs` drops both** (`Prepared` has no field for them). Result: not in the API. |
| 3D structure file (SDF, MOL2, PDB) | coordinates kept (`is_3d` check), hydrogens added if absent, then Meeko as above | none | `is_3d` flag in the library row (SDF only) |
| User PDBQT (library of `.pdbqt`, or `LigandIn.path`) | **used untouched**: "a PDBQT supplied by the user is never regenerated" (`prep/ligands.py`) | cannot ask for re-preparation from a structure | **nothing**: no torsion count, no warning [ran, below] |
| GNINA | takes the Meeko SDF (or the user's own SDF/MOL2/PDBQT) and decides torsions itself; a user PDBQT keeps its torsion tree | `minimize`/`score_only` switch the search off | not flagged |
| Receptor | rigid for AutoDock-GPU, Vina-GPU, GNINA unless flexible residues are set up. Boltz-2 and DynamicBind treat the protein differently (6.2) | `flexres` (path), `flexdist*` (GNINA), `rigid_protein` (DynamicBind) | never stated anywhere in the API |

Meeko defaults in force (introspected from the installed Meeko 0.8.0 **[ran]**): `flexible_amides=False` (amide bonds rigid),
`rigid_macrocycles=False`, `min_ring_size=7`, `max_ring_size=33`, `rigidify_bonds_smarts=[]`, `rigidify_bonds_indices=[]`,
`hydrate=False`, `charge_model='gasteiger'`. Meeko already offers the knobs a UI would expose: which bonds are rigid (SMARTS or atom
indices), amide flexibility, macrocycle handling, ring-size window, charge model. None is plumbed through.

`mk_prepare_receptor.py` (the receptor tool) offers, and Ligandry does not use: `-f/--flexres` (writes `_rigid.pdbqt` and `_flex.pdbqt`), `-n/--set_template`
(for example `A:5=HID`, histidine/cysteine states), `-d/--delete_residues`, `--default_altloc` / `--wanted_altloc`, `--box_center`/`--box_size`
(and `-g` to write a GPF), `--charge_model`. The call today is `--read_pdb <pdb> -o <stem> -p` with nothing else. **[ran]** (`--help`), **[code]** (the call).

### 7.2 What was observed running it

| # | Experiment | Result | Tag |
|---|---|---|---|
| 1 | 3 small drugs through SMILES -> Meeko -> AutoDock-GPU (nrun 5) | `extras.rotatable_bonds` = 5, 3, 3 (flexible, as docked) | ran |
| 2 | A **rigid** PDBQT made with `obabel --gen3d -xr` (18 atoms, no `TORSDOF` line at all), uploaded as a library, run on AutoDock-GPU | accepted: `molecule_class: pre_prepared`, `prep_finished.ligand_errors: 0`, log "preparing 0 ligand(s)", result `done`, score -5.6, `extras.rotatable_bonds: 0.0`. A flexible PDBQT of the same molecule has `TORSDOF 3`. **No warning anywhere before or after.** | ran |
| 3 | A 6-mer peptide (`KKFWKK`, 79 atoms, 37 torsions) | prepared and docked, result `done`, score **+1.72 kcal/mol**, `ki_uM` 1.8e7, `extras.n_clusters: 0`, `rotatable_bonds: 37`. The engine warned in its log only: "The set number of evals is 0.08% of the uncapped heuristics estimate of 14160656384 evals. This means this docking may not be able to converge." The DLG's torsional free-energy term alone is +11.04 kcal/mol. | ran |
| 4 | A 12-mer peptide (`KKFWKKFWKKFW`, 159 atoms, 67 torsions) in the same batch | AutoDock-GPU printed `Error: Ligand includes too many rotatable bonds (more than 57).` and skipped that one job; the batch continued (exit 0) and the other two ligands got results. The run result for the 12-mer is `failed` with the error **"no DLG produced for pep12_KKFW3"** - the real reason is only in the transient log. | ran |
| 5 | DLG cluster parsing on positive energies | The DLG histogram prints `+1.72`; `dlg.py`'s `_CLUSTER_ROW` regex only accepts `-?\d+\.\d+` so `n_clusters` came back 0 for a DLG that holds 3 clusters, and `mean_energy` is missing. | ran |

**Conflict with the brief.** The brief says AutoDock-GPU supports at most 32 torsions per ligand. This host's build accepted 37 and
rejected 67 with a message that says the limit is 57. Do not hard-code 32 in the UI: the limit should come from engine metadata
(and a verified probe), and it may differ by build. The honest, build-independent statement is "AutoDock-style scoring becomes
unreliable well before the hard limit" - observation 3 is the evidence from this run.

Docking stochasticity (owner's finding: a 14-torsion control moves about 1 kcal/mol between seeds at 20 runs) is not something the API
can tell the user: `seed` is optional, and when it is omitted the effective seed is not recorded in the stored config. **[code]**

### 7.3 What the API must be able to say (requirements, not a design)

For the UI to "give full control and make clear what is happening", the API needs these facts available *before* a run starts and
recorded with it:

- Per ligand: source (SMILES / 2D / 3D file / user PDBQT), how its 3D coordinates were obtained, torsion count, the list of rotatable
  bonds (atom indices or SMARTS match), the list of bonds treated as rigid and why (amide, ring, user-fixed), number of heavy atoms,
  charge model and total charge, protonation as given, warnings (including the ones Meeko returns), and the exact prepared file
  that each engine will read.
- Per ligand x engine compatibility: torsions against that engine's observed limit, atom count limits (Boltz-2 affinity: 128),
  missing SMILES for SMILES-only engines, missing atom types in the grid.
- Per engine, in the run record: whether the ligand is flexible, whether the receptor is rigid / has flexible residues / is
  predicted, what `minimize`/`score_only` do, and the effective command line.
- A way to choose, per library or per ligand: flexible (default), rigidify chosen bonds, or fully rigid **as an explicit labelled
  choice** that is recorded and shown on every result row. A user-supplied PDBQT needs the same audit and an offer to re-prepare.
- Per receptor: flexible-residue selection with the maps built from the rigid part only; chain, altloc, water, hetero-group and
  histidine-state choices.
- On results: `rotatable_bonds` (already available for AutoDock-GPU) compared with the prepared torsion count, surfaced as a
  per-row badge; engine warnings (convergence, clipped torsions) attached to the row instead of living in the log.

---

## 8. What a polished UI needs that does not exist yet

Priority: **P0** blocks the owner's directives or first-run use; **P1** needed for a credible product; **P2** later. "Today" is the
current state in this snapshot.

| # | Need | Today | Where the capability would come from | Pri |
|---|---|---|---|---|
| G1 | **Receptor upload and analysis.** `POST` multipart upload (plus optional fetch by PDB id); list/delete; an analysis document: chains (id, residue count, sequence, protein vs peptide vs nucleic), hetero groups (resname, chain, count, centroid), waters, ions/metals, altlocs, models, missing residues/atoms, hydrogens present, non-standard residues, disulfides, atom count and bounding box; the structure itself back to the viewer; user choices (chains to keep, waters/hetero to delete, altloc, histidine states, pH). Accept mmCIF (RCSB default) as well as PDB. | `RunIn.receptor` is a server path; only `is_file()` is checked at submit time. For engines that need the prepared receptor, a `.cif` fails later with "receptor must be a .pdb or .pdbqt file" **[code]**; nothing is analysed | gemmi (in the `rdkit-meeko` env) via a worker like `meeko_worker.py`; `seq.pdb_chain_sequences` is pure Python | P0 |
| G2 | **Pocket and box.** Box from: co-crystallised ligand, residue selection, drawn in the viewer, numeric entry, or a pocket predictor; "blind" docking over the whole protein; box validation (contains the intended residues, inside a sane size); the cost of the box (grid points = (size/spacing)+1 per axis, maps = that cubed x 4 bytes x (ligand types + e + d); arithmetic, not measured); reference ligand for GNINA autobox. | no pocket tool in any manifest; `BoxIn` accepts any three numbers (`[-5, 0, 1e6]` -> 201). AutoGrid4 accepted a 300-point axis in a probe **[ran]**; AutoDock-GPU's and the GPU's limits for big boxes were **not tested** | analysis worker (G1); a pocket predictor would be a new component | P0 |
| G3 | **Ligand preparation options and the per-ligand preparation report** (section 7.3): torsions, rotatable-bond list, rigid bonds with reasons, charges/protonation, 3D provenance, warnings, prepared-file availability per engine, failure reason; options mapped to Meeko's real knobs; a PDBQT audit | torsions computed, then dropped; `warnings` dropped; nothing is stored per ligand; PDBQT bypass | `prep/meeko_worker.py` already returns `torsions`, `warnings`, canonical `smiles`; `prepare_ligands` already returns `torsions`; needs a persisted table/JSON per run and the worker extended for bond lists | P0 |
| G4 | **Library intake quality.** Validate SMILES at upload and list the bad ones with line numbers; depictions (2D); descriptors (MW, heavy atoms, rotatable bonds, HBD/HBA, logP, charge); duplicate detection (by canonical SMILES, not by name); filters (size, torsion count per engine, PAINS); select a subset to run; rename/tag; merge libraries; `.csv` (with column mapping) and `.gz` (`.smi.gz`, `.sdf.gz`) input; per-ligand structure download; a pocket-independent "is this docking-ready" verdict | none of these. `.csv` and `.smi.gz` are rejected **[ran]**; SDF ligands have `smiles: null`; no depiction endpoint | RDKit worker in the `rdkit-meeko` env (the API env has no RDKit) or RDKit.js in the browser | P1 |
| G5 | **Run plan / preflight (`/api/plan`) and estimate.** One call that takes the would-be `RunIn` and returns: validated parameters per engine (schema + semantic rules), engine readiness (health), box and grid cost, ligand audit per engine (G3), warnings and blockers, what will be prepared and what will be reused, the effective command line per engine (call `Engine.build_command` on a sample ligand), disk and GPU-memory estimate, and a time estimate. | does not exist; the only checks are the five listed in 3.4 | `prepare_inputs` (split into plan and execute), `Engine.build_command`, `Engine.health`, `GridSpec.from_box`. Measured on this host for scale: AutoDock-GPU about 0.25-0.6 s per small ligand at nrun 5 in a 14 A box; GNINA about 5-12 s per ligand at `exhaustiveness 4` with one worker (one process per ligand; 5.5 s average in the 3-ligand run, about 12 s per ligand in a later run while another probe used the GPU) **[ran]**; peptides of 37 torsions took 15 s each in AutoDock-GPU at nrun 3 in a 40 A box | P0 |
| G6 | **Richer engine metadata**: per-parameter description, group, "advanced", unit, visibility rules, presets (the plan names "Fast triage / Balanced / Max accuracy"), recommended ranges, cost model; per-engine facts (needs box, ligand formats, ligand flexibility model, receptor treatment, observed limits, score definition with unit and direction, pose format, typical runtime, licence/citation); the capability tokens defined; device list with a stated index base; version | section 6 | extend `schema()` (e.g. `x-` annotations) and add a `describe()` on `Engine`; `ligand_formats` and `receptor_format` already exist on the class | P1 |
| G7 | **Live run view.** A run document with per-engine state and counts, expected totals, paused flag, current stage, per-ligand progress for batch engines (AutoDock-GPU logs `Job #N took X sec` and `Ligand file: ligands/<name>.pdbqt` lines **[ran]**, so progress can be parsed), ETA, throughput, GPU gauges (AutoDock-GPU prints "Available memory on device: 6999 MB (total: 8150 MB)" **[ran]**), warnings channel separate from the raw log, a persisted log, results streamed as they are produced. | section 4; results of a batch appear only after the batch process ends | runner changes plus a persisted event/log store | P1 |
| G8 | **Results explorer API.** Server-side paging, sorting, filtering, search; per-ligand detail (all engines, all poses, prep report, log excerpt, warnings); distribution/histogram data; consensus with user weights and a listing of presets; compare engines (rank correlation) and runs; selection and export of chosen ligands (CSV, SDF/PDBQT poses, bundle) | unpaged table; ranking only via three named presets (and the `+` in `vina+cnn` must be encoded); failed rows' errors absent from the CSV | `runstore` queries; `consensus.combine` already takes a `Term` list | P1 |
| G9 | **Poses and 3D.** Serve, per result: the pose list with per-pose scores and clusters; each pose as a file the viewer can read; the receptor in the same frame (and the box); contact/interaction data; superposition for Boltz-2 (its output is a complex in its own frame; AutoDock/GNINA/Vina poses are in the receptor frame). Pose sources today: AutoDock-GPU `<name>-best.pdbqt` (best run only, when `gbest` is true), `<name>.dlg` (every run; `dlg.extract_pose(dlg, run)` returns one run's PDBQT), `<name>.xml`; GNINA `<name>.sdf.gz` (all `num_modes` poses with `minimizedAffinity`, `CNNscore`, `CNNaffinity` tags; the adapter keeps the one with the best Vina score, which need not be GNINA's own top-ranked pose); Vina-GPU `<stem>_out.pdbqt` (multi-model); Boltz-2 `*_model_0.pdb|cif`; DynamicBind: **no pose recorded**. Receptors on disk per run: the user's file (path only, not copied), `<stem>_h.pdb` (protonated, only when the input had no hydrogens), `<stem>.pdbqt` (Meeko, merged non-polar hydrogens). PDBQT output carries united-atom hydrogens. | `pose_path` is an absolute server path in `/results`; no endpoint serves any of it | `dlg.extract_pose`, `best_pose_pdbqt`, `parse_dlg` (clusters, breakdown); an RDKit worker to convert PDBQT to SDF/PDB if the viewer cannot read PDBQT (not verified which viewer reads what; 3Dmol.js lists PDBQT, Mol* support was not checked) | P0 |
| G10 | **Install jobs** (`/api/install`): plan (resolved components including conditional dependencies, total size, per-component steps, ratings), start, progress, live log, cancel, result with rollback status; uninstall with dependent check and force; repair (`doctor`); profiles; update; offline bundle; disk-space and network pre-checks; a post-install health check for every engine. See section 9.5 for why the current installer cannot stream. | only `GET /api/components`; CLI has `list/install/uninstall/status/doctor` | `installer.install/uninstall`, `Catalog.resolve`, `PROFILES`, `Engine.health`; needs a streaming `_run`, a job model, and a lock on `state.json` | P0 |
| G11 | **System detail for compatibility decisions** (section 3.2 "Not reported") and an `/api/devices` list with an index base per engine | thin | `system.detect`, `nvidia-smi` | P1 |
| G12 | **Samples.** A one-click "try it" set: receptor, a sensible box, ligand libraries, expected results. | `/api/samples` empty; the `sample-data` component installs nothing. In-repo: `tests/data/receptor_fragment.pdb` (10 residues, **box is not a binding site**), `tests/data/library/` (`trypanocidal_drugs.smi|sdf|mol2`, 5 drugs; `b36mers.fasta`). The thesis receptor is in the sibling repo only: `/home/aleff/vs/VS_UI/sample_data/tr.pdb` (trypanothione reductase, chains A and B, 14,938 atoms of which 7,464 hydrogens, **no HETATM**, 1.2 MB) with the thesis box centre `58.99, 58.47, 49.19` and size `30 x 26.25 x 26.25` (README example) | P1 |
| G13 | **Run management.** delete, rename, notes/tags, duplicate-as-new, "re-run with changes", disk usage and cleanup of `runs/` and `cache/grids/`, archive, a reproducibility record (engine versions, receptor hash and copy, effective seeds, parameters, host info) | no delete; stored config holds the request only and refers to the receptor and library by path/id; moving the receptor breaks restart | `runstore`, run work dirs | P1 |
| G14 | **Targets/projects.** A reusable object holding receptor + box + analysis, so several runs share one prepared target. (The web test mounts SPA routes like `/screens/new/target`, so the planned flow seems to call a run a "screen"; the API calls it a run.) | each run has a bare receptor path and re-prepares it | new model | P1 |
| G15 | **Backends and devices.** Pick local / SSH / SLURM per engine; choose GPUs; queue runs | `SSHBackend` exists; `_launch` never passes a backend, so the API always runs locally | `backends/` | P2 |
| G16 | **Machine-readable errors and hints.** `code`, `message`, `hint`, `fix_action` (for example "engine not installed" -> offer the install job; "invalid SMILES" -> line and ligand; "too many rotatable bonds" -> the torsion count and the engine limit) | free-form strings; some leak Python class names (`ValueError: invalid SMILES`); the prefix `ligand preparation failed:` is added by the runner | `runner.py`, `engines/*` | P0 (needed for "no documentation") |
| G17 | **Reports and export from a run.** Script export from a run id and for every engine; HTML/PDF report; export of poses and the preparation report (`docs/PLAN.md` section 4b lists CSV, PDBQT, SDF, PDF/HTML and SLURM/bash export) | the script export takes a free-form config and covers AutoDock-GPU only | `export.py` | P2 |
| G18 | **Remote/multi-user safety.** File browser or upload instead of server paths, size limits on uploads, auth, CORS config | none | | P2 |

---

## 9. API and architecture weaknesses

Each item: what, evidence, consequence for the UI.

### 9.1 Coupling and persistence

1. **Install prefix and data directory are the same directory.** `get_home()` feeds `Prefix`, the run store, libraries, run work
   dirs and the grid cache; `runs.py` passes `prefix=home` and `workdir=home/"runs"/id`. There is no `LIGANDRY_DATA`. Consequences:
   data cannot live on a bigger disk than the prefix; an install prefix that is read-only or shared (HPC, multi-user) cannot host
   user data; a test or a second profile that wants separate data must copy or symlink the installed engines. The repo's own e2e test
   does exactly that (`linked_prefix` symlinks `components/`, `envs/`, `bin/`), and so did this research. **[code][ran]**
   `tests/test_engines_api.py::test_api_endpoints` sets no `LIGANDRY_HOME`, so it reads the real `~/.ligandry` (read-only calls).
2. **Events and run activity are in memory.** `_EVENTS`, `_ACTIVE` and `_STORES` are module dicts; `_EVENTS` is never pruned (up to
   20,000 events per run for the life of the process). After a restart a finished run has no events and an interrupted run is stuck
   at `running` with `active: false` (no start-up reconciliation). **[code][ran]**
3. **Logs are not persisted** (4.2). A failed batch error such as "exit 1: ..." keeps only the last three log lines.
4. **Per-run re-preparation.** Ligands and receptor are re-prepared for every run and never reused (only grids are cached); there is
   no ligand-prep cache keyed by (structure, options). **[ran]**
5. **`library.json` is re-read for every request** and holds every ligand (9.4 MB at 100k); a million-ligand library would be about
   94 MB and a second per page. **[ran for 100k][infer for 1M]**

### 9.2 Contracts that mislead

6. **Schemas are advisory, not enforced** (3.4) and have the defects in 6.1.
7. **IDs and names differ between channels:** `log.ligand` and `pose_path` carry sanitised names (`[A-Za-z0-9_.-]`, collisions suffixed
   `__n`); `result.ligand` and the table carry original names. The UI cannot join a log line to a result row for a name with spaces.
8. **Preset ids are not URL-safe** (`vina+cnn`). **[ran]**
9. **Two error body shapes** (3.0).
10. **`counts` has no denominator** (3.4), and `status: queued` is never observable in practice.
11. **`components[].status = caveats` includes informational notes** (3.2).
12. **`n_poses` means different things per engine** (5.4); `extras` keys are only documented in code.
13. **NaN/inf become `null` in JSON and text in CSV** (section 2), so "missing" and "not finite" collide.
14. **`Result.pose_path` is a server path** and for AutoDock-GPU may be the DLG when `gbest` is off.
15. **DLG parser misses clusters when energies are positive** (7.2, row 5).
16. **The reason a ligand failed inside a batch is lost** (7.2, row 4: "no DLG produced"); AutoDock-GPU exits 0 and prints the real error only to the log.

### 9.3 Run control semantics

17. **Pause does not suspend work.** `_gate()` is checked before a new per-ligand job or a new batch starts; running processes are not
    signalled. Probe **[ran]**: GNINA run, pause at 9.7 s; the in-flight ligand finished at 15.0 s; the next ligand did not start until resume
    (21.7 s) and finished at 34.2 s. For AutoDock-GPU with the default `batch_size` of 500 a run that is a single batch cannot be paused at all
    **[code]**. A "Pause" button must say what it does ("finish the current ligand/batch, then wait").
18. **The paused state is not queryable** (only the `paused`/`resumed` events, which can be evicted from the buffer).
19. **Stop discards the in-flight batch.** `CancelledError` returns without saving; AutoDock-GPU's `.dlg` files for ligands that had
    finished stay on disk but are never parsed, and a restart redoes the whole batch. **[code]**
20. **A run can only be restarted from stored config**, and the config stores paths; a moved receptor or a deleted library breaks it with 422/404.
21. **Engines run sequentially, device contention is unmanaged** (section 2); two simultaneous runs share GPU 1.
22. **No effective-seed record.** (7.2)

### 9.4 Security and robustness

23. Server-side file reads by path (section 2); no upload size limits; no auth; no CORS.
24. `DELETE /api/libraries/{id}` does not look at runs; there is no `DELETE /api/runs/{id}`.
25. The restart check-then-launch race (3.4).

### 9.5 Install and first-run (affects "no documentation needed")

26. **The web UI is not packaged.** `pyproject.toml` has `package-data = {ligandry = ["components/*.toml"]}`. A wheel built from a copy of
    this tree listed no `ligandry/web/` files, while `install.sh` installs the source non-editably (`uv pip install "$SRC"`). On a fresh
    install `WEB_DIR` would not exist and `/` would serve nothing. **[ran]** (wheel built in a scratch copy, `uv build --wheel`).
27. **`ligandry serve` fails from the launcher env that `install.sh` builds.** Replicating its steps (a venv plus a non-editable
    install of the source, no extras) and running `ligandry serve` gives `ModuleNotFoundError: No module named 'uvicorn'` at `cli.py:167`.
    The `core` component creates a *separate* `envs/core` with fastapi/uvicorn, which the launcher never uses. I replicated the steps in a
    scratch directory rather than running `install.sh`, to leave `~/.ligandry` untouched. **[ran]**
28. **Manifest drift:** the `rdkit-meeko` manifest installs `rdkit, meeko, gemmi, scipy, numpy`, but receptor preparation calls
    `pdb2pqr` (and PROPKA) from that env. The host env has `pdb2pqr 3.7.1` and `propka 3.5.1`, and `pip show` reports that nothing
    requires them (Meeko declares no dependencies), so a fresh install of the manifest would lack them and any receptor without hydrogens
    would fail with the misleading message "pdb2pqr not found: install it with `ligandry install --with rdkit-meeko`". **[ran]** (`pip show`),
    **[infer]** for the fresh-install outcome. (`find_tool` falls back to `pdb2pqr` on `PATH`.)
29. **Installer steps buffer their output.** `_run` uses `subprocess.run(capture_output=True)`, so a ten-minute `conda create` or `make`
    produces one `$ command` line and then silence until it exits; downloads (`urlretrieve`) have no progress callback; no step can be cancelled; no
    download is checksum-verified (the manifest schema has no hash field). `state.json` is read once per `install()` call and rewritten per
    component, so two concurrent installs could lose updates. **[code]**
30. **Catalogue metadata is static** (`size_mb`), and `installed` is a state-file key rather than a health fact.

---

## 10. Experiments log (what was actually run)

All against a scratch API server on `127.0.0.1:18765`, `LIGANDRY_HOME` = a temporary directory with symlinks to the real
`components/`, `envs/`, `bin/` and a copy of `state.json`. The scratch server was stopped afterwards; `~/.ligandry` was not written to.

| # | What | Outcome |
|---|---|---|
| E1 | `GET /api/system`, `/components`, `/engines`, each `/engines/{id}/schema` and `/health` | shapes in 3.2 and section 6; `system` 0.56 s, gnina health 1.25 s |
| E2 | `GET /openapi.json` | 23 operations, schemas `RunIn`, `EngineIn`, `BoxIn`, `LigandIn`, `PathsIn`, `KmerIn`, `ScriptIn`; the five stub routers contribute none |
| E3 | Library upload (SDF), k-mer generation, listing | shapes in 3.3 |
| E4 | Full run: SMILES file (3 good + 1 broken) + receptor fragment + 14 A box, AutoDock-GPU (nrun 5) + GNINA (exh. 4), via HTTP and SSE | 293 events, 26.4 s, 6 done and 2 failed rows; broken SMILES failed both engines with a readable message; consensus ranking, CSV, error shapes captured |
| E5 | SSE resume | `Last-Event-ID: 291` ends normally; `Last-Event-ID: 292` hangs with HTTP 200 until the client times out |
| E6 | Pause probe on a GNINA run | pause does not interrupt the in-flight ligand (4.2, 9.17) |
| E7 | Torsion probe: 3-torsion drug, 37-torsion hexapeptide, 67-torsion dodecapeptide, one AutoDock-GPU batch, 40 A box, nrun 3 | section 7.2, rows 3-5 |
| E8 | Rigid user PDBQT as a library | passes silently (7.2, row 2) |
| E9 | NaN/inf extras, stale `running` run, events after the buffer is gone, unvalidated params and box (in-process `TestClient`, temporary home) | `null` in JSON; `running`/`active:false`; `event: end`; 201 for `exhaustiveness: "banana"` and for a nonsense box |
| E10 | `.smi.gz`, `.csv` library uploads | both rejected with 422 |
| E11 | 100,000-SMILES library | ingest 0.96 s; page 0.16 s; `library.json` 9.4 MB |
| E12 | AutoGrid4 on a 300-point axis (receptor fragment, two ligand types) | accepted |
| E13 | `pip show meeko pdb2pqr` in the host env; Meeko `MoleculePreparation` defaults; `mk_prepare_receptor --help` | manifest drift (9.28); flexibility knobs (7.1) |
| E14 | wheel built from a scratch copy; launcher env replicated from `install.sh`'s steps | no `web/` in the wheel (9.26); `uvicorn` missing (9.27) |
| E15 | `pytest` on the five API test files | 23 passed in 8 s. Untested endpoints: pause, resume, `/api/system`, `/api/engines/{id}/health`, the content of `/api/components`, SSE resume past the last event, library deletion while a run uses it |

---

## 11. Not verified, and open questions

- **Vina-GPU, Boltz-2, DynamicBind** were not run (not installed here); section 5.4 and 6.2 for those engines are read from the adapters.
- **AutoDock-GPU's torsion limit.** Observed accept at 37, reject at 67, message says 57; the brief says 32. The exact limit of this build
  was not bisected. The UI should read it from metadata that someone verifies on each build.
- **Big boxes.** AutoGrid4 accepted a 300-point axis, but no big receptor + big box run was made, so AutoDock-GPU's and the 8 GB GPU's
  limits are unknown. The grid-size arithmetic in G2 is arithmetic.
- **Hetero groups.** What PDB2PQR and Meeko do to waters (`--drop-water` is passed), ligands, ions and cofactors in a receptor file was not tested;
  the thesis receptor `tr.pdb` has none, so the existing pipeline has never been exercised on one.
- **Large receptors.** Receptor preparation time for the 15,000-atom thesis dimer was not measured (the sample was a 10-residue fragment).
- **Which 3D viewer reads which format** (PDBQT in particular) was not checked.
- **Process orphaning on API crash** (section 2) is inferred from `start_new_session=True`, not tested.
- **Behaviour on a 100k-ligand run** (event volume, `results` size, commit rate of the run store) was not tested; only intake was.
- Whether the five stub routers have been filled since this snapshot.
