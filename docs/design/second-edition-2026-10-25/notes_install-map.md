# Install map: how Ligandry installs today, where it breaks, what it must do instead

Research notes for the people who design the GUI installer and harden the engine behind it. Second edition,
written 2026-10-25 against the uncommitted working tree of `/home/aleff/vs/Ligandry` (git HEAD `5a3a609`, the
"WIP snapshot" of 2026-10-15, plus whatever other workflow steps were landing while this was written: during the
research `ligandry/messages/*.json`, `pyproject.toml`, the comment header of `install.sh`, `ligandry/cli.py` (a
`--no-browser` link line only), `ligandry/api/*` and several tests changed on disk; the facts below name the state
they were checked in). Nothing in the repository was
changed by this research except this file. Scope: Ubuntu 20.04, 22.04, 24.04 and Ubuntu on WSL2, x86_64 and aarch64.
The product name is Ligandry.

This edition replaces the 2026-10-13 notes. `docs/UX_SPEC.md` and `docs/API_CONTRACT.md` cite the old edition as
`[N]` and by section number (`install-map 1.4`, `6.2`, `7.5`); the section skeleton is kept so those references
still land, and section 0.1 says what became of each old finding.

Sibling notes: `api-map.md`, `vsui-audit.md`, `flexibility.md`, `engine-params.md`.

## 0. How to read the evidence

| Tag | Meaning |
|---|---|
| **[V]** | Verified by running something on this machine on 2026-10-25 (WSL2, Ubuntu 24.04.1, RTX 5070 Laptop, driver 592.02, glibc 2.39, no root, `sudo -n` needs a password). The command is in Appendix A. |
| **[V-sim]** | The real resolver, `rate()` and `build_plan()` run on a synthetic `SystemInfo` (Appendix B). The code's decision is real; the host is imagined. Nothing was downloaded. |
| **[V-13]** | Verified on this machine on 2026-10-13 (previous edition) and not re-run. |
| **[R]** | Read from the code or manifests (file named). Not executed. |
| **[I]** | Inferred from upstream documentation or general knowledge. Treat as a hypothesis until checked on a real machine. |

Everything that ran used scratch prefixes under the session scratchpad. `~/.ligandry` was only read. One real network
install was made (SeqKit, 8.8 MB, into a scratch prefix) and one real bootstrap (`install.sh` into a scratch prefix,
stopped by the script itself at the web-interface check); both are described where they matter.

### 0.1 What became of the 2026-10-13 findings

| Old finding (cited as `[N]` elsewhere) | State on 2026-10-25 |
|---|---|
| 1.1 The documented path produced no runnable interface (launcher without uvicorn, wheel without `ligandry/web/`) | **Fixed in the bootstrap** [V]: `install.sh` installs `ligandry[server]` into `<prefix>/envs/launcher` and checks `import ligandry, uvicorn` and `ligandry/web/index.html`. **Still true in practice**: the checkout's `ligandry/web/index.html` is the 494-byte placeholder, so a bootstrap from the checkout stops with `this Ligandry package has no web interface` (exit 1) [V], and the release wheel URL is a placeholder (`github.com/OWNER/ligandry`, owner decision OD1) [R `install.sh:24`]. |
| 1.2 `install.sh` was not a bootstrap (needed a checkout, masked download failures, no curl fallback) | **Fixed** [V]: pinned uv with its published `.sha256`, three fetchers (curl, wget, Python `urllib` with a working CA store), every download checked, exit codes 0 to 6 and 130, a local wheel, a release wheel or a checkout build. Building from a checkout still writes `build/` into the source tree [V]. |
| 1.3 Detection advisory, installation ignores it | **Half fixed**: `build_plan()` excludes components rated `unavailable` and names why [V-sim]. **But nothing in the product calls `build_plan()`** (no API, and the CLI does not use it) [V grep]; `ligandry install` and `Installer.run()` still resolve by `requires` alone, so `--profile full` on this Blackwell host attempts DynamicBind, which `rate()` marks unavailable (OD5) [V dry run]. |
| 1.4 Failures late, uneven, tracebacks; `state.json` torn by a kill | **Fixed in the engine** [V]: per-component continuation, stable codes, atomic `state.json` with `.bak` and recovery. The CLI still exits 1 for every failure instead of the 3.3 codes [V]. |
| 1.5 No progress, cancel, log or integrity check | **Fixed in the engine** [V]: streamed downloads with Range resume, progress events four times a second, sha256 on every pinned download, journal, log file, pause/stop/cancel-after. **The terminal shows none of it**: `ligandry install` printed nothing for the 36 s SeqKit download [V]; the browser cannot see it because the install API is a 7-line stub [V]. |
| 1.6 Missing gates (glibc, driver, Python, torch) | Manifests carry `min_glibc`, `cuda_min`, `gpu_min_cc`, `needs_tools`, `needs_libs`, `python = "3.12"` on every venv step [R]; `rate()` blocks on OS, arch, glibc, compute capability, WSL1 [V-sim]; `cuda_min` is a caveat at plan time and a hard `E_DRIVER_TOO_OLD` after install (cudart probe) [R `engine.verify_component`]. `torch` is still unpinned in `s4pred` and `boltz2` [R]. |
| 1.7 Health probe called a glibc failure healthy; `doctor` checked only directories | **Probe fixed** [R `runtime.decode_loader_output`, tests]: glibc, GLIBCXX, exec-format, no-kernel-image and driver errors are decoded. **`doctor` regressed**: on a fresh new-layout prefix it reports `core: files missing` because `core` has no component directory by design [V]; it still never runs a prep component's `check` [R `cli.cmd_doctor`]. |
| 1.8 Sizes unreliable, no disk check | Two numbers per component in every manifest, mostly measured [R]; the plan sums them with a 15 percent margin against the prefix filesystem and blocks with `E_DISK_FULL` [V-sim]. The CLI prints the legacy `size_mb` sum [V]. |
| 1.9 Root-free building blocks (uv, micromamba, cudart probe, GitHub digests) | All adopted: pinned uv 0.13.1 and micromamba 2.9.0 with sha256 and sizes [R `download.py`], cudart probe in a child process [V ran], GitHub asset `sha256` in every `github_release` step [R]. |
| 1.10 Prefix is both software and user data | `LIGANDRY_DATA` (default `~/.local/share/ligandry`) exists and holds the server registration [R `paths.py`, `cli.py`]; removal previews list legacy data paths as kept [R `engine.removal_preview`]. Whether screens and libraries moved out of the prefix is outside these notes (`api-map.md`). |
| 1.11 PLAN.md promises absent (bundle, `--offline`, lock, update, repair, wizard, install API) | Still absent, except `lock_document()` exists without a caller [V grep]. The capability flags `plan_api` and `install_api` are `False` [R `api/capabilities.py`]. |
| 1.12 Zenodo 504; `VERSION_ID` not read; GNINA needs 3.5 GB to start; zero-step components | Zenodo answered 200 today [V]; `distro_version` is read [V]; GNINA's dependency is now `cuda-core` + `cuda-dnn` (2.4 GB download) and the old combined `cuda-runtime` is hidden and `provides` both [R]; `sample-data` and the `backend-*` manifests still have zero steps and are "ready" the moment they are selected [V dry run]. |

---

## 1. What matters most (read this first)

### 1.1 There are two installers, and the product uses the older one **[V]**

`ligandry/installer/` is a new engine: a dry-run planner (`plan.py`), a job with a structured event stream, journal,
lock, retries, pause/stop, rollback policy and post-install verification (`engine.py`, `state.py`, `download.py`,
`steps.py`), a message catalogue (`messages.py`), a terminal renderer (`render.py`) and slow probes (`probes.py`).
The product's only entry points are `install.sh` and `ligandry/cli.py`, and `cli.cmd_install` wires the job directly
(`catalog.resolve` + `install()`), skipping the planner: no preflight, no disk check, no root-only prerequisite card,
no exclusion of components that cannot run here, the legacy `size_mb` sum as "plan", no progress line, no `--json`,
exit code 1 for every failure, and a `--dry-run` that prints `[ok] <id> ready` for every component including the
ones that would be refused. Nothing in `ligandry/` calls `build_plan`, `plan_text`, `TerminalRenderer`, `exit_code`,
`summarize_journal`, `follow_journal`, `rebuild_reason` or `pending_recovery` [V grep].

### 1.2 There is no GUI installer yet, and no way for one to talk to the engine **[V]**

`ligandry/api/install.py` and `ligandry/api/plan.py` are 7-line routers with no routes; the `preflight` and
`drafts` router modules named in `app.py` do not exist; every capability flag in `GET /api/system` is `False`;
`apps/web/src/features/` and `apps/web/src/routes/` are empty directories; `apps/web/e2e/fixtures/hosts/` is empty;
the host simulator (`ligandry/_testing/simulate.py`) is complete but its fixture directory has never been generated
(`python -m ligandry._testing.make_fixtures` would write 30 fixtures, HF01 to HF14 with variants).

### 1.3 The bootstrap works up to the point where the product is missing **[V]**

Run from the checkout into a scratch prefix (with `HOME` untouched; see Appendix A for why it ran at all), `sh
install.sh --no-browser` printed the terminal face of UX_SPEC 3.4.1, downloaded uv 0.13.1 (16.7 MB tarball, checked
against the published `.sha256`), built the wheel from the checkout, created `envs/launcher` with Python 3.12.3 (the
system one; no managed download was needed) and the `server` extra (141 MB), then stopped: `this Ligandry package
has no web interface ... Nothing was started. (exit 1)`. Elapsed about 3 min 30 s at the 0.22 to 0.24 MB/s measured
today (uv tarball and launcher environment about 58 s; wheel build plus the server extra with a cold in-prefix cache
about 2 min 30 s). The same would happen on the owner's own prefix: `state.json` is found (7 parts), the launcher is
missing, uv 0.13.0 already there is reused, and the run ends at the placeholder check [R `install.sh` sections 2 to
4]. The only ways to a working product are `cd apps/web && npm run build` before the bootstrap (Node 22.12 or newer)
or a release wheel at a URL that does not exist yet.

### 1.4 The engine does work for real, once wired **[V]**

`ligandry --prefix <scratch> install --with seqkit -y` (the smallest component, one `github_release` step) ran the
whole new path: `core` verified in 0.2 s; the 8,847,827-byte asset streamed with 29 `step.progress` events (bytes,
rate, ETA), sha256 checked, extracted, `seqkit version` run as the check, `state.json` written with version, host
fingerprint, health and step record, `.install/<id>.jsonl` with 46 events, `.install/durations.json`, a log file, the
lock taken and released. 35.9 s for 8.8 MB. What the terminal showed during those 36 s: one line, `Downloading ...`.

### 1.5 With no network the CLI needs 47 s and 15 attempts to give up, and says `{hosts}` **[V]**

Pointing every proxy variable at a closed port: the `github_release` step ran the Downloader's 5 attempts (delays
1, 2, 4, 8 s), the engine retried the whole step 3 times (delays 1, 2 s), printed 14 `attempt n of m` lines, then
`[!!] E_NET_UNREACHABLE: This computer cannot reach the internet. We tried {hosts}; none answered.` (an unfilled
placeholder), `[done] partial: 1 ready, 1 failed`, `Install failed: ...` on stderr, exit code 1 (the 3.3 table says
5). No rollback (correct for a network failure), an empty `components/seqkit/` left behind, `core` recorded as
installed. No preflight ran first, so no `S19` card and no mention of a bundle.

### 1.6 Eleven of the 48 host states exist in the plan; the rest are detected and dropped **[V-sim, R]**

`build_plan()` can emit S02, S05, S06, S10, S11, S12, S14, S16, S23, S25 and S44. `detect()` already measures what
S07, S09, S13, S15, S17, S18, S37, S39, S40, S41, S45 and S46 need (`wsl_kind`, `nvidia_smi.stderr`, per-GPU
compute capabilities, RAM and `build_jobs`, mount type and `noexec`, `root_user`, `container`, `jetson`,
`distro_version`), and `probes.py` measures S19 to S21 and `E_LOCALHOST_PROXIED`, but no code turns them into a
state, a blocker or a sentence. Concretely [V-sim]: a prefix on `/mnt/c` (drvfs) plans with `can_start: true`; a
root user is not warned; `nvidia-smi` failing with `Driver/library version mismatch` is planned as a host without a
GPU and gets the OpenCL AutoDock-GPU binary (S09 says this must never happen silently); a mixed RTX 3090 + RTX 5090
host silently builds for `TARGETS="86 120"` (never tried); a 4 GB host compiles with one job and nobody says so;
states of components a profile drops (S05 GNINA on 20.04, S06 on WSL1, S12 on Kepler) are lost because
`resolve_profile` drops them before they are rated inside the plan loop.

### 1.7 The tests are red, and the new engine has none **[V]**

`.venv/bin/python -m pytest -q` on 2026-10-25: 200 passed, 34 failed, 20 errors (the tree was being edited by
other steps at the same time, so this is a snapshot, not a verdict on any one change). The installer-related part:
`tests/test_components.py` expects the pre-split `cuda-runtime`, an `asset_glob` field and a "built from source"
caveat (6 failures: the manifests moved on 2026-10-14, the tests did not); `tests/test_system.py` patches
`_detect_gpus`, renamed `_detect_nvidia` (2); `tests/test_runtime.py` expects `dependency not installed:
cuda-runtime` (1) and fails on the message catalogue (1, see 1.8); `tests/test_packaging.py` cannot build its wheel
fixture because `shutil.copytree` now copies the real `ligandry/_testing/` and then `mkdir()` collides (13 errors),
and its POSIX test asserts the word `pipefail` is absent while the script's comment contained it (a concurrent edit
changed that comment to `cannot fail a pipeline` while these notes were written). There is no test for
`installer/plan.py`, `download.py`, `state.py`, `engine.py`, `probes.py`, `render.py`, `messages.py` or
`_testing/simulate.py`.

### 1.8 Three message catalogues **[V]**

`ligandry/installer/messages.py` (`CATALOGUE`, 23 codes and 48 states, used by the engine's `error` events),
`apps/web/messages/*.json` (the browser's copy, 156 install entries) and `ligandry/messages/*.json` (the server
copy that `GET /api/messages` and `ligandry.messages.notice()` read; four of its seven domain files appeared during
this research, and `load()` still fails on the missing `plan.json`, which is why every API error in the test run
rendered as `E_INTERNAL`). The installer's own catalogue renders `{hosts}` literally when a value is missing (1.5).

### 1.9 Root-only prerequisites are computed for six things only **[R]**

The plan's System step card covers what manifests declare in `needs_tools` and `needs_libs`: `git`, `make`, `g++`,
`libgomp.so.1`, `libX11.so.6`/`libXext.so.6`/`libXrender.so.1`, `libOpenCL.so.1`, with apt names from `DEFAULT_APT`
and the manifest's `apt` table. Not represented anywhere in code: the NVIDIA driver (native Ubuntu), the OpenCL
vendor runtime (Mesa, Intel, pocl), `clinfo`, `ca-certificates`/`curl`/`python3` (only `install.sh` handles the
fetcher), container runtimes (`backend-container` has an `apt` table but its need is a capability, which never
becomes a card). The card is one per apt package, without `apt-get update`, and the CLI never shows it (1.1).

### 1.10 Hardware-bound builds are recorded but never re-checked **[R, V grep]**

`state.json` entries carry `host` (glibc, arch, GPU compute capabilities and names, driver, prefix) and
`relocatable`/`rebuild_on`; `fingerprint_changes()` and `rebuild_reason()` implement S42; no caller exists, so a
moved prefix or a changed GPU is never reported. The locally built AutoDock-GPU on this host has `RUNPATH
/home/aleff/.ligandry/envs/autodock-gpu-build/targets/x86_64-linux/lib`, needs `GLIBC_2.38` and carries one cubin
(sm_120) [V readelf; V-13 cubin scan].

---

## 2. How installation works today

### 2.1 Pieces

| Piece | File (lines) | Role |
|---|---|---|
| Bootstrap | `install.sh` (306, POSIX sh) | look at the computer, fetch pinned uv, make the launcher env with the wheel's `server` extra, link `~/.local/bin/ligandry`, `exec ligandry setup` |
| CLI | `ligandry/cli.py` (578) | `detect`, `list`, `install`, `uninstall`, `status`, `doctor`, `serve`, `setup`, `open`, `stop` |
| Host facts | `ligandry/system.py` (509) | `detect()`, capability tokens, mount info, slow network/sudo helpers |
| Manifests | `ligandry/components.py` (352) + `ligandry/components/*.toml` (18) | load, validate, resolve, rate, profiles |
| Engine | `ligandry/installer/engine.py` (493) | the job, events, control, rollback, verification, uninstall |
| Steps | `ligandry/installer/steps.py` (446) | one runner per step type, sanitised child environment, process groups |
| Downloads | `ligandry/installer/download.py` (296) | streaming downloader (Range, sha256, retries), uv and micromamba bootstrap pins |
| State | `ligandry/installer/state.py` (391) | prefix layout, atomic `state.json`, lock, journal, durations, host fingerprint |
| Plan | `ligandry/installer/plan.py` (235) | the dry run, sizes, times, hosts, prerequisites, `plan_hash`, lock document |
| Errors and copy | `ligandry/installer/errors.py` (58), `messages.py` (202) | codes, retry/rollback classes, catalogue, the error object |
| Terminal face | `ligandry/installer/render.py` (182) | plain lines, in-place progress, NDJSON, exit codes (unused by the CLI) |
| Probes | `ligandry/installer/probes.py` (80), `ligandry/runtime.py` | network, speed, sudo, writable, GitHub quota, cudart; loader-error decoding |
| Simulator | `ligandry/_testing/simulate.py`, `make_fixtures.py` | synthetic hosts, fault injection, simulated executor (excluded from the wheel) |
| API | `ligandry/api/app.py`, `install.py` (stub), `plan.py` (stub), `capabilities.py`, `session.py` | `/api/system`, `/api/components`, `/api/engines*`, `/api/health`; no install routes |
| Web | `ligandry/web/index.html` (placeholder), `apps/web/` (Vite, React, Playwright; empty `features/` and `routes/`) | builds into `ligandry/web` with `npm run build` |
| Paths | `ligandry/paths.py` | `LIGANDRY_HOME` (software) and `LIGANDRY_DATA` (data) |

### 2.2 `install.sh` step by step **[R, V where marked]**

Options: `--no-browser --no-wait --port N` (passed to `setup`), `--prefix DIR`, `--allow-root`,
`--allow-unsupported`, `-h`. Environment: `LIGANDRY_HOME`, `LIGANDRY_WHEEL` (local wheel), `LIGANDRY_WHEEL_URL`,
`LIGANDRY_UV_VERSION`, `LIGANDRY_UV_BASE_URL`, `LIGANDRY_UV_SHA256` (extra pin), `LIGANDRY_MIN_FREE_MB` (default
600), `LIGANDRY_OS_RELEASE` (test hook), `HTTPS_PROXY`, `NO_PROXY`, `SSL_CERT_FILE`, `NO_COLOR`, `TERM=dumb`.

| Step | What it does | On failure (exit) | Verified |
|---|---|---|---|
| 1 Look | refuses `id -u` 0 without `--allow-root` (2); reads `ID`, `ID_LIKE`, `PRETTY_NAME`; accepts `ubuntu` or an `ID_LIKE` containing it (derivatives get `This is based on Ubuntu, so Ligandry will try`); `uname -m` must be x86_64 or aarch64; WSL kind from `/proc/version`; threads, memory; refuses a prefix with spaces (1) or under `/mnt/` on WSL (1); `df` on the nearest existing ancestor against `MIN_FREE_MB` (6) | 2, 4, 1, 6 | Fedora exit 4; Mint note; space exit 1; low disk exit 6 with `976562 GB are needed`; `/mnt/c` exit 1; `--bogus` exit 2; `NO_COLOR` plain [V] |
| 2 Existing install | `state.json` present: counts `"name"` occurrences as parts, prints S01, and if `envs/launcher/bin/ligandry` exists `exec`s `ligandry open` with the setup args and changes nothing; otherwise says only the launcher will be added | none | [R; `tests/test_packaging.py` covers both, but that file cannot run today, 1.7] |
| 3 Fetcher | `curl`, else `wget`, else `python3` whose default SSL context has certificates; none: exit 3 with the apt line | 3 | on 24.04 `/bin` is `/usr/bin`, so a `PATH=/bin` test still finds curl [V]; the covered test uses a coreutils-only PATH [R] |
| 4 uv | pinned `uv-<triple>.tar.gz` and `.sha256` from `UV_BASE_URL` (3 tries each, 15 s connect, 900 s max), checksum (optionally also `LIGANDRY_UV_SHA256`), a second download on mismatch, then give up (1); extracts to `<prefix>/bin/uv`, runs `--version`; an existing working `<prefix>/bin/uv` of any version is reused | 5 (unreachable or 404), 1 (checksum, unpack) | `uv 0.13.1 downloaded and checked (36 MB)` [V]; `~/.ligandry/bin/uv` is 0.13.0 and would be kept [V] |
| 5 Launcher | `UV_CACHE_DIR=<prefix>/cache/uv`, `UV_PYTHON_INSTALL_DIR=<prefix>/python`; `rm -rf envs/launcher`; `uv venv --python 3.12`; wheel from `LIGANDRY_WHEEL`, else `uv build --wheel` of the checkout next to the script, else `WHEEL_URL` + `.sha256`; `uv pip install "ligandry[server] @ file://..."`; a Python check imports `ligandry` and `uvicorn` and refuses a missing or placeholder `web/index.html` (3 -> exit 1) | 1 with the last 20 log lines | checkout build path ran; placeholder refused [V]; launcher 141 MB, Python 3.12.3 reused [V] |
| 6 Link | `ln -sfn` to `~/.local/bin/ligandry`; a sentence if `~/.local/bin` is not on `PATH` | warning | not reached here (stopped at 5) |
| 7 Hand over | `LIGANDRY_HOME=... LIGANDRY_BOOTSTRAP=1 exec ligandry setup` | `setup`'s exit codes | not reached here |

Not done by the script: no network probe before the first download (the `[ok] Internet` line is printed after uv
arrived), no OpenCL or GPU look (left to the wizard), no managed-Python announcement (uv downloads CPython 3.12 from
GitHub silently when the system lacks it [I]), a fixed 600 MB disk floor instead of a plan, and `uv build` writes
`build/` into a checkout.

### 2.3 The launcher: `ligandry setup`, `open`, `stop` **[R `cli.py`; tests in `test_web_hosting.py`]**

`_bring_up` refuses root without `--allow-root` (S37), refuses a missing or placeholder web build, reads the
registration `<LIGANDRY_DATA>/server.json` (mode 0600: pid, port, control key, log path), reuses a live server whose
`/api/health` answers, otherwise picks the first free port from 8000, starts `ligandry serve --launcher` detached
(`start_new_session`, output to `<data>/logs/server.log`, the one-time token and control key handed over stdin so
neither is in `ps` or on disk), waits up to 30 s for health, prints the link with the token in the URL fragment,
opens a browser (WSL: `wslview`, `explorer.exe`, `cmd.exe /c start`; else `xdg-open`; headless: print only; SSH:
also an `ssh -L` line), and waits for Enter to mint a fresh link (`/dev/tty` when started through `curl | sh`).
`stop` sends SIGTERM then SIGKILL. `serve` binds loopback only and ignores `LIGANDRY_NO_AUTH`. On this host the
data folder holds only `engines/`; no server was registered [V].

### 2.4 The catalogue **[R `components.py`, `components/*.toml`; `ligandry list` V]**

Eighteen manifests. `download_mb`/`disk_mb` are the manifest's numbers (the comment in each says whether measured);
`verified = false` means the project never ran it.

| id | group | title | download / disk MB | steps (type) | gates and needs | note |
|---|---|---|---|---|---|---|
| core | core | Ligandry core | 0 / 133 | none (the launcher is the component) | check `{python} -c "import ligandry, fastapi, uvicorn"` | `{python}` is the interpreter running the installer |
| rdkit-meeko | prep | Molecule preparation | 160 / 371 | venv (py 3.12: rdkit, meeko==0.8.0, gemmi, scipy, numpy, pdb2pqr==3.7.1, propka==3.5.1) | needs_libs X11, Xext, Xrender; selftest `prep-two-molecules` | |
| autogrid4 | prep | Scoring maps | 13 / 28 | conda_env (autogrid) | selftest `autogrid-fragment` | |
| openbabel | prep | Open Babel | 91 / 349 | conda_env (openbabel) | | |
| seqkit | prep | SeqKit | 9 / 25 | github_release x86_64 or aarch64 (pinned, sha256) | | installed for real here [V] |
| s4pred | prep | S4PRED | 2100 / 2500 | git (pinned commit), venv (torch, numpy) | verified = false | torch unpinned |
| cuda-core | runtime | GPU runtime (CUDA core) | 72 / 170 | venv (cudart 12.9.79, curand 10.3.10.19) | needs gpu:nvidia, cuda_min 12.0 | |
| cuda-dnn | runtime | GPU libraries for GNINA | 2345 / 3500 | venv (cudnn 9.27, cublas 12.9, cufft 11.4, cusparse 12.5, cusolver 11.7) | requires cuda-core; needs gpu:nvidia; cuda_min 12.0 | |
| cuda-runtime | runtime | older combined layout | 2417 / 3600 | none offered | hidden; provides cuda-core, cuda-dnn | what the owner's prefix has |
| autodock-gpu | engine | AutoDock-GPU | 12 / 15 (+700 / 1500 build env on Blackwell) | github_release cuda12 x86_64 (unless blackwell) / OpenCL x86_64 (unless nvidia) / OpenCL aarch64; Blackwell x86_64: conda_env `build` (cuda-nvcc 12.9), git (v1.6 pinned), run `make DEVICE=CUDA NUMWI=128 TARGETS={cuda_targets} -j{build_jobs}`, copy | min_glibc 2.17, cuda_min 12.0, gpu_min_cc 5.0, needs_libs libgomp; dependency cuda-core when gpu:nvidia unless gpu:blackwell; relocatable false; rebuild_on gpu, prefix_moved, glibc; selftest `autodock-gpu-dock` | OpenCL steps `verified = false` |
| gnina | engine | GNINA | 1961 / 1961 | github_release `gnina.cuda12.8.static` (sha256 equal to the installed binary [V]) | x86_64 only; min_glibc 2.35; cuda_min 12.0; gpu_min_cc 5.0; requires cuda-core, cuda-dnn; selftest `gnina-dock` | |
| vina-gpu | engine | Vina-GPU 2.1 | 200 / 900 | conda_env (cxx-compiler, make, ocl-icd, opencl-headers), git (pinned), download Boost 1.84 (sha256), run x3 | needs opencl, needs_libs libOpenCL; relocatable false; verified = false; info on `wsl` | |
| boltz2 | engine | Boltz-2 | 2500 / 6000 | venv (py 3.12: `boltz[cuda]`) | needs gpu:nvidia; gpu_min_cc 7.0; vram_min 8000; verified = false | torch unpinned |
| dynamicbind | engine | DynamicBind | 4000 / 9000 | git (pinned), conda_env from `environment.yml`, conda_env `relax` (py 3.8, ambertools 22 ...), download weights (Zenodo, `unverified = true`) | needs gpu:nvidia; blocked_when gpu:blackwell (OD5); relocatable false; verified = false | |
| sample-data | extra | Example data | 0 / 40 | none | | "ready" with zero steps |
| backend-ssh / -slurm / -container | backend | | 0 / 1 | none | needs ssh / sbatch / hpc-container | zero steps |

Rules that matter for a designer: `install` steps carry `when`/`unless` lists of capability tokens; `[[dependency]]`
entries are conditional the same way; `hidden` components are never offered but `provides` lets an old layout
satisfy new ids; validation (`validate_component`) rejects a `github_release` without `tag`, `asset`, `sha256`, a
`git` step without `commit`, a `download` without `sha256` unless `unverified = true`, a `venv` without `python`,
and any step without `title` and `why`. Profiles: `starter` (core, rdkit-meeko, autogrid4, autodock-gpu,
sample-data; AutoDock-GPU dropped to "prepare only" when the host has neither `gpu:nvidia` nor `opencl`), `minimal`
(core), `docking`, `full`, `hpc-worker`. `resolve_profile` drops components rated `unavailable`, or whose dependency
is, with the reason.

### 2.5 What `detect()` sees **[V `ligandry detect --json`; R `system.py`]**

| Fact | Source (as the code records it) | This host |
|---|---|---|
| os, distro, distro_version, distro_like | `/etc/os-release` | linux, ubuntu, 24.04, debian |
| arch | `platform.machine()` (amd64/arm64 normalised) | x86_64 |
| wsl, wsl_kind, kernel | `uname -r` and `/proc/sys/fs/binfmt_misc/WSLInterop` | true, 2, 6.6.114.1-microsoft-standard-WSL2 |
| glibc | `getconf GNU_LIBC_VERSION` | 2.39 |
| cpu_count, cpu_affinity, cgroup limits | `os.cpu_count`, `sched_getaffinity`, `/sys/fs/cgroup/cpu.max`, `memory.max` | 24, 24, none |
| ram_mb, ram_available_mb | `/proc/meminfo` | 21006, 17178 |
| gpus (name, memory, free, driver, compute_cap, index) | `nvidia-smi --query-gpu=index,name,memory.total,memory.free,driver_version,compute_cap` with a fallback without `compute_cap` for old drivers | RTX 5070 Laptop, 8151 MB, 7591 free, 592.02, 12.0 |
| nvidia_smi (present, ok, returncode, stderr, cuda_version, driver) | the tool's exit status, last 2000 chars of stderr, the banner's `CUDA Version` | present, ok, CUDA 13.1 |
| tools (24 names) | `shutil.which`; conda also via `CONDA_EXE`, `MAMBA_EXE`, `~/anaconda3` and friends | conda (`~/anaconda3/condabin/conda`), git, make, gcc, g++, ssh, rsync, node, npm, curl, wget, python3, nvidia-smi, sudo; no uv on PATH, no clinfo, no nvcc, no docker |
| libs (6 loader libraries) | `ldconfig -p` | libgomp, libX11, libXext, libXrender, libcuda present; libOpenCL absent |
| opencl (loader, icds with `resolves`, platforms) | `/etc/OpenCL/vendors`, `clinfo -l` | none |
| proxy (credentials redacted), leaky_env | environment | none |
| mounts.prefix, mounts.tmp (fstype, options, free_mb, total_mb, noexec, network_or_windows) | `findmnt -T`, `statvfs` | ext4, 436 GB free |
| root_user, container, jetson | `id -u`, `/.dockerenv`, `/etc/nv_tegra_release` | false |
| capabilities (derived) | | arch:x86_64, conda, conda-like, gcc, git, gpu:blackwell, gpu:cc12.0, gpu:nvidia, make, os:linux, ssh, wsl, wsl:2 |
| cuda_targets, build_jobs (derived) | `min(usable CPUs, cgroup quota, available RAM / 2 GB)` | 120, 8 |

Not detected: path characters of the prefix; free VRAM through CUDA (that is the cudart probe, run only when a
CUDA env is already in the prefix); OpenCL devices without `clinfo`; an NVIDIA PCI device when `nvidia-smi` is
absent; which Python versions uv could use; `/tmp` size; whether a fetcher exists (Python side); `sudo` (separate
`sudo_state()`, which the preflight would call). `current_system()` swaps in a fixture when `LIGANDRY_SIMULATE_HOST`
is set. `detect()` cost 0.11 to 0.17 s [V-13].

### 2.6 How a component is rated **[R `components.rate`; V-sim]**

In order: OS mismatch -> unavailable; arch mismatch -> unavailable (state S14 on aarch64); glibc below `min_glibc`
-> unavailable (S05); any `blocked_when` token present -> unavailable (DynamicBind on Blackwell); every known GPU
below `gpu_min_cc` -> unavailable (S12; an unknown capability never blocks); WSL1 and `needs gpu:nvidia` ->
unavailable (S06). Then caveats: driver CUDA below `cuda_min` (S10, text `Your driver supports CUDA 11.4; ... needs
CUDA 12.0`); each missing `needs` token with the manifest's `caveats` sentence. Notes: each present `info` token;
VRAM below `vram_min_mb` (S44). Engines are always `remote_possible`. `info` never demotes a working engine: the
Blackwell source build is `ok` with a note [V `ligandry list`].

### 2.7 The plan (`build_plan`) **[R `plan.py`; V-sim]**

Input: a selection (`profile`, `with`, `without`), the catalogue, the host, the prefix, optionally a measured speed.
Output, never written anywhere and never downloading: `components` in install order (status `install` or
`already_installed`; `added_because`; two sizes; `seconds` as a range with `evidence` from `your_history` (the
remembered duration of the same step on this machine), `measured_here` (size / measured speed), `engine_docs`,
`estimate` (`est_seconds` from the manifest) or `unverified`; `compatibility`; `hosts`; per-step title, why, type,
sizes, `indeterminate`, `resumable`, `verified`, `needs_tools`, `needs_libs`; `bound_to_this_machine`), `excluded`
with reasons, `bootstrap` pseudo-steps (uv when a venv step needs it and none is in the prefix or on PATH;
micromamba likewise, state S25), `totals`, `disk` (`required = (download + disk) * 1.15` against the prefix
filesystem's free space; `low` under 20 percent headroom), `hosts` with purposes, `will_not_touch` (six lines),
`never_sudo`, `prerequisites` and `needs_input` cards (one per apt package: items, components, command, WSL hint,
fixes `apt`, `recheck` (P12/P13) and `leave_out` as a JSON patch), `can_start`, `blockers`, `states`, `speed`,
`equivalent_command`, `capabilities`, `plan_hash` (sha256 over prefix, tokens, component ids and statuses, step
indices, types and titles, bootstrap tools; 16 hex chars). `lock_document()` writes a `components.lock` from
`state.json`. The temp filesystem is not checked, the cache is assumed to be on the prefix filesystem, nothing
inserts a managed-Python step, and nothing calls `probes.py` to feed `speed_bps`.

### 2.8 The job (`Installer`) **[R `engine.py`; V real and offline runs]**

Lifecycle: `acquire_lock` (`<prefix>/.install.lock` with pid, install id, time, face; a dead pid is cleared and
reported; a live one raises `E_LOCKED`), open journal `<prefix>/.install/<id>.jsonl` and log
`<prefix>/logs/install-<id>.log`, emit `install.started`, report a recovered `state.json` (`E_STATE_CORRUPT`),
then per component in `catalog.resolve` order: cancelled -> `not_attempted`; already installed (or provided by a
hidden layout) -> `skipped`; a dependency that failed -> `not_attempted` with `waiting_for`; else run every
applicable step (non-applicable ones emit `step.skipped` with the token that excluded them; on a resume, steps whose
signature matches a finished one are skipped), verify, record. Every step runs through `StepContext`: a sanitised
child environment (`LD_LIBRARY_PATH`, `PYTHONPATH`, `VIRTUAL_ENV`, `CONDA_PREFIX`, `PYTHONHOME` removed; `TMPDIR`,
`UV_CACHE_DIR`, `MAMBA_ROOT_PREFIX`, `CONDA_PKGS_DIRS`, `HF_HOME` inside the prefix; `GIT_TERMINAL_PROMPT=0`), its
own session so Stop can `killpg` (SIGTERM, SIGKILL after 5 s), stdout and stderr streamed line by line into
`step.log` events and the log file with tokens and proxy credentials redacted, a progress heartbeat every 20 lines
for builds, parsed progress for uv (`Downloading x (size)`, `Resolved/Prepared/Installed n packages`) and git
(`Receiving objects n%`).

Failure policy: a tool that is not installed -> `E_SUDO_NEEDED` with the apt command (`needs_input` event); a
non-zero exit is classified from its output (`E_DISK_FULL` pauses the job and waits for Continue/Stop; TLS ->
`E_TLS`; network words -> `E_NET_UNREACHABLE`; else `E_BUILD_FAILED` for run/copy steps, `E_ENV_FAILED` for
environment steps). `E_NET_UNREACHABLE`, `E_NET_HOST` and `E_TLS` are retried up to 3 times by the engine (on top of
the Downloader's 5 attempts) with visible `step.retrying` events; `E_CHECKSUM_MISMATCH`, `E_BUILD_FAILED`,
`E_ENV_FAILED` and a cancel roll the component's directory and envs back (`rollback.started/finished`, the download
cache kept); everything else keeps the files for a retry. The first failure is raised by the `install()` wrapper
after the whole plan ran (so the CLI reports it), and `install.finished` carries `status` success | partial |
failed | cancelled with the four id lists and `next` fixes.

Verification: the manifest `check` command runs under `probe_report` with the prefix's CUDA library path and a 120 s
timeout; the result is `verified` only when the command could be loaded and started (exit code is ignored; a
timeout counts as ok "not verified"), `cannot_start` with a decoded code otherwise; for components with `cuda_min`
on a GPU host the cudart probe then compares the driver's CUDA version (`E_DRIVER_TOO_OLD`); a `selftest` name is
looked up in `VERIFIERS`, which is empty, so the four self-tests named in manifests never run [V grep]. A failed
verification records the component as `installed_not_working` (S35), never "installed".

What is recorded per component in `state.json`: name, group, title, version (the check's first output line, else
the manifest's), `installed_at`, `install_id`, `duration_s`, `host` fingerprint, `steps` (index, type, title,
duration, sha256/url/commit/tag/asset), `health` (state, kind, message, code, checked_at), `relocatable`,
`rebuild_on`, `selftest`, `cudart` [V scratch install].

Control: `pause()` waits at the next step boundary (`install.paused`/`install.resumed`); `cancel()` kills the
running step and rolls that component back; `cancel(after_component=True)` stops cleanly after the current one.
These are methods on the object; the CLI installs no signal handler, so Ctrl+C is a `KeyboardInterrupt` that
escapes `run()` (the `finally` releases the lock and closes the files; the journal ends without
`install.finished`, which is the S32 shape) [R].

### 2.9 Step types **[R `steps.py`]**

| Type | Runs | Progress source | Cache / resume | Failure class |
|---|---|---|---|---|
| venv | `uv venv --allow-existing <env> --python 3.12`; `uv pip install --python <env>/bin/python [--index-url] <packages>` | uv lines parsed (item, size; resolved/prepared/installed counts) | `UV_CACHE_DIR` in the prefix; uv's own resume | E_ENV_FAILED / E_NET_* / E_DISK_FULL by output |
| conda_env | `micromamba create -y --no-rc --override-channels -p <env> [-f env.yml | -c conda-forge [python=X] <packages>]`, then `pip install` for `pip_packages` | heartbeat only (no parser for micromamba output) | `CONDA_PKGS_DIRS`, `MAMBA_ROOT_PREFIX` in the prefix | as above |
| download | streaming fetch to `cache/downloads/<sha12>-<name>` (`.part`, Range), sha256 (or size when `unverified`), hard link or copy into the component dir, optional extract (tar with `filter="data"` on 3.12+, or zip) | bytes, rate, ETA four times a second; `extracting` indeterminate | resumes from the byte reached; a verified cached file is reused | E_NET_HOST (HTTP status; 404 permanent), E_NET_UNREACHABLE, E_TLS, E_CHECKSUM_MISMATCH (twice), E_DISK_FULL (pause) |
| github_release | `https://github.com/<repo>/releases/download/<tag>/<asset>` through the same downloader, `rename`, `extract`, executable bit | same | same | same |
| git | `git init`, `remote add`, `fetch --depth 1 --progress origin <commit>`, `checkout --detach FETCH_HEAD`, HEAD verified equal to the pin; an existing clone at the pin is reused, anything else is deleted first; without git and with `source_archive`, a checked archive instead | `Receiving objects n%` | the clone directory | E_SUDO_NEEDED (no git), E_CHECKSUM_MISMATCH (wrong HEAD), network by output |
| run | argument list, `cwd` default the component dir, `env` merged; phase `compiling` for make/b2/ninja/cmake/nvcc | heartbeat (lines, elapsed, last line) | none | E_BUILD_FAILED (or network/disk by output), E_SUDO_NEEDED for a missing tool |
| copy | file or tree inside the prefix, optional executable bit | instant | none | E_BUILD_FAILED when the source is missing |
| copy_bundled | from inside the package | instant | none | |

Placeholders: `{prefix}`, `{component_dir}`, `{env_dir}`, `{env:<name>}`, `{python}` (the installer's own
interpreter), `{cuda_targets}`, `{cpus}`, `{build_jobs}`.

### 2.10 Bootstrap tools **[R `download.py`; V]**

uv 0.13.1 from `github.com/astral-sh/uv/releases/download/0.13.1/uv-<triple>.tar.gz`: x86_64 sha256
`eadd9d27...`, 16,738,706 bytes; aarch64 `9041c73c...`, 15,838,367 bytes. micromamba 2.9.0-0 from
`mamba-org/micromamba-releases`: linux-64 `366cd9cd...`, 18,292,808 bytes; linux-aarch64 `9f93b974...`, 22,020,296
bytes. `ensure_uv` accepts `<prefix>/bin/uv` **or any `uv` on PATH** (unpinned); `ensure_micromamba` always uses the
private one; the user's conda is detected and never used (S25, OD2). Python 3.12 comes from the system when present,
else uv fetches a managed CPython from GitHub (`UV_PYTHON_INSTALL_DIR=<prefix>/python` only in `install.sh`; the
engine's venv steps leave uv's default, `~/.local/share/uv/python`, outside the prefix [R `subprocess_env`]) [I for
the download itself].

### 2.11 The prefix on disk

Owner's real prefix (read only) [V]: `bin/uv` (0.13.0), `cache/` (32 MB), `components/{autodock-gpu (69 MB,
binary + src), autogrid4, core, cuda-runtime, gnina (2.0 GB), openbabel, rdkit-meeko}`, `envs/{autodock-gpu-build
1.5 GB, autogrid4 204 KB, core 133 MB (dead: the old second environment), cuda-runtime 3.6 GB, openbabel 317 MB,
rdkit-meeko 320 MB}`, `state.json` with the **old** minimal entries (`name`, `group` only), no `.install/`, no
`logs/`, no `envs/launcher`, no `~/.local/bin/ligandry`. About 8.0 GB. The new engine has never run on it.

New layout after the scratch install [V]: `state.json` + `state.json.bak`, `.install/<id>.jsonl`,
`.install/durations.json`, `logs/install-<id>.log`, `cache/downloads/<sha12>-<asset>`, `components/<id>/`,
`envs/<id>[-name]/`, `tmp/`; the lock file is removed at the end.

### 2.12 The CLI today **[R `cli.py`; V]**

`ligandry detect [--json]`, `list [--group] [--json]` (glyphs `✓ ! ✗ └`, not the ASCII marks of 3.4), `install
[--with ids] [--without ids] [--profile p] [--dry-run] [-y]` (interactive numbered checklist when no selection and a
TTY; `Proceed? [Y/n]`; prints `Install plan (<sum of size_mb> MB)` with ratings; runs the job in-process with
`log=print`; returns 1 on the first failure), `uninstall <ids> [--force]`, `status`, `doctor` (component directory
present, then each installed engine's `health`; names absent dependencies), `serve`, `setup`, `open`, `stop`.
Missing from 3.4.5: `--json`, `--text`, `--from components.lock`, `--offline`, `bundle`, `run`, `doctor --fix`,
`--allow-unsupported` on `install`, a root refusal on `install`, the 3.10.1 Ctrl+C dialog, the exit-code table.

### 2.13 The API and the web today **[R `api/app.py`; V]**

Routers that exist: `session`, `jobs`, `install` (empty), `plan` (empty), `receptors`, `samples`, `libraries`,
`runs`, `poses`, `exports`, `engines`, `messages`. `GET /api/system` returns `detect().to_dict()` plus
`capability_tokens` and the boolean flags (all `False`); `GET /api/components` the legacy shape (`size_mb`,
`status`, merged `reasons`, `remote_possible`); `GET /api/engines/{id}/health` the loader probe. A placeholder or
missing `ligandry/web` is served as a 503 page saying `This install has no web interface. Reinstall Ligandry.`
`LIGANDRY_WEB_DIR` points a dev server at a local build. `apps/web` has the toolchain (Vite, React 18, Radix,
Playwright, vitest, token generation, `npm run build` into `ligandry/web`, `ensure-web`), `shared/api/client.ts`,
`shared/messages`, and empty `features/`, `routes/`, `e2e/specs/`, `e2e/fixtures/hosts/`.

### 2.14 Tests **[V]**

Installer-related files and their state on 2026-10-25: `test_installer.py` (6 tests, old style: rollback, dry run,
uninstall of named envs, manifests well formed, copy step and host tokens; pass), `test_components.py` (11; 6 fail
on stale expectations), `test_system.py` (4; 2 fail on a renamed function), `test_runtime.py` (13; 2 fail),
`test_packaging.py` (13; the wheel fixture errors because `ligandry/_testing/` exists in the checkout it copies;
the POSIX test fails on the word `pipefail`), `test_web_hosting.py` (10; 3 fail; plus a `test_client` helper
imported from `session.py` that pytest collects as a test). Nothing exercises `build_plan`, the `Downloader`, the
journal, the lock, `Installer` events, the renderer, the probes or the simulator.

### 2.15 Observed on this host today **[V]**

- `ligandry detect`: `OS: linux (ubuntu) [WSL2] arch: x86_64 CPUs: 24 python: 3.14.6`, the RTX 5070 Laptop, tools
  as in 2.5.
- `ligandry list`: 7 installed; AutoDock-GPU `✓` with the Blackwell build note; DynamicBind `✗` (OD5); Vina-GPU `!`
  (no OpenCL; WSL note); backends `!`; Boltz-2 `✓` (6000 MB); hidden `cuda-runtime` shown because installed.
- `ligandry doctor` on the real prefix: all seven `✓`, `engine autodock-gpu (AutoDock-GPU version: v1.6)`, `engine
  gnina (gnina v1.3.3 master:6fe1ce2 Built Jun 30 2026.)`, exit 0. `ligandry status`: seven ids.
- Network: all nine hosts answered (github.com 1.1 s, release-assets 0.09 s, pypi 0.07 s, files.pythonhosted 0.08
  s, conda.anaconda.org 1.7 s (HTTP 403 on HEAD, counted as reachable), archives.boost.io 1.2 s, zenodo.org 1.1 s,
  huggingface.co 0.09 s, api.github.com 1.1 s); the 2 MB ranged probe of the uv asset measured 0.22 and 0.24 MB/s;
  GitHub unauthenticated quota 54 of 60 left; `sudo -n` needs a password; no proxy.
- cudart probe through `~/.ligandry/envs/cuda-runtime`: driver CUDA 13.1, runtime 12.9, one device, compute
  capability 12.0, 6999 of 8150 MiB free.
- ELF facts re-checked: `gnina` NEEDED `libcudnn.so.9 libcudart.so.12 libcusparse.so.12 libcufft.so.11
  libcublas.so.12 libcublasLt.so.12 libcusolver.so.11 libstdc++.so.6 libm libgcc_s libc ld-linux`, RPATH
  `/usr/local/lib:/usr/local/cuda/lib64:`, highest `GLIBC_2.35`, `GLIBCXX_3.4.30`, sha256
  `3340c1f4...72172` equal to the manifest; the built `autodock_gpu` NEEDED `libcudart.so.12 libgomp.so.1 ...`,
  RUNPATH into `envs/autodock-gpu-build`, highest `GLIBC_2.38`, 531 KB.

---

## 3. Compatibility matrix

### 3.1 What the plan decides for imagined hosts **[V-sim]**

Twenty synthetic hosts through the real `build_plan()` for `starter` and `docking` (Appendix B). "can start" is the
plan's own verdict; "needs root" is its System step card; every host had 400 GB free unless stated.

| Host | Tokens | starter | docking | What the plan gets wrong or misses |
|---|---|---|---|---|
| A this host: 24.04 WSL2, RTX 5070 (12.0), driver 592, conda | blackwell, cc12.0, nvidia, wsl:2, conda-like, git, make, gcc | source build (`TARGETS=120`, `-j6` at 16 GB), 923 MB / 2.1 GB, required 3.5 GB; states S11, S25 | 5.7 GB / 8.9 GB, required 16.8 GB; needs root `ocl-icd-libopencl1` for Vina-GPU; `can_start: false` | Vina-GPU is planned (6 steps, Boost build) on a host where its own note says it cannot use the GPU |
| B 22.04 native, RTX 3090 (8.6), CUDA 12.4 | nvidia, cc8.6 | prebuilt cuda12 + cuda-core, 293 MB / 757 MB | 5.0 GB / 7.4 GB; root for ocl-icd (Vina-GPU) | the designed path; nothing measured on real 22.04 |
| C 20.04 native, RTX 2080 (cc unknown: old driver), CUDA 11.4, no git | nvidia only | prebuilt cuda12 + cuda-core **planned with the S10 caveat**, `can_start: true` | GNINA excluded (glibc 2.31 < 2.35); root for `git` and ocl-icd | the driver is too old for everything CUDA 12 and the plan still starts; the user learns `E_DRIVER_TOO_OLD` after downloading; S05's "Python 3.12 will be downloaded" line does not exist |
| D 22.04, no GPU, no git/make, no libgomp | none | AutoDock-GPU dropped: "prepare only" (208 MB) | OpenCL AutoDock-GPU (caveats) **plus cuda-core, cuda-dnn and GNINA (4.95 GB) on a host without a GPU**; root for git, libgomp1, ocl-icd | S08 says GNINA is not offered here; the docking profile offers 2.4 GB of CUDA libraries nothing can use |
| E 22.04, AMD GPU, Mesa OpenCL (clinfo) | opencl, git, make | OpenCL AutoDock-GPU rated caveats (`No NVIDIA GPU detected here ... not verified`) | Vina-GPU `ok`; GNINA + CUDA libs planned (caveats); `can_start: true` | the OpenCL binary was never run on any device; the caveat text says "no NVIDIA" where the honest word is "OpenCL device, unverified" |
| F 24.04 aarch64, no GPU | arch:aarch64 | prepare only | OpenCL ARM asset (caveats), Vina-GPU; GNINA excluded (x86_64 only); root for ocl-icd | S14 is lost (dropped before rating) |
| G 22.04 aarch64 + A100 (8.0) | aarch64, nvidia, cc8.0 | **OpenCL ARM binary plus cuda-core (useless there)**; root for ocl-icd; `can_start: false` | same plus Vina-GPU; GNINA excluded | no CUDA build path on aarch64; cuda-core pulled by the conditional dependency although the chosen step is OpenCL |
| H WSL1 | wsl:1 | prepare only | AutoDock-GPU and GNINA excluded `WSL version 1 cannot use the graphics card`; Vina-GPU still planned | S06 lost from `states`; Vina-GPU note about WSL2 printed on WSL1 |
| I WSL2 without GPU passthrough (`nvidia-smi` absent) | wsl:2 | prepare only | like D: OpenCL binary, GNINA and 2.4 GB of CUDA libs | S07 (update the Windows driver, `wsl --update`) is never shown |
| J `nvidia-smi` present but failing (`Driver/library version mismatch`) | none | prepare only | like D | **S09 violated**: a failing driver is planned as "no GPU" with the OpenCL binary and no mention of the stderr |
| K Kepler GTX 780 (3.5), CUDA 11.4 | nvidia, cc3.5 | AutoDock-GPU excluded (`needs compute capability 5.0 or newer; this computer has 3.5`) | GNINA excluded likewise; Vina-GPU planned | S12 lost from `states`; no "processor plan" offered |
| L Pascal GTX 1050 (6.1), 4 GB, CUDA 12.2 | nvidia, cc6.1 | prebuilt cuda12 + cuda-core, `ok` | `ok` | S43 (Boltz-2 not offered on Pascal) only appears when boltz2 is selected (`full`); whether cuDNN 9 runs on Pascal is unverified [I] |
| M RTX 3090 (8.6) + RTX 5090 (12.0) | blackwell, cc8.6, cc12.0 | source build `TARGETS="86 120"` | same | S13 (choose cards, "never tried") absent; a multi-target build was never run |
| N B200 (10.0) | blackwell, cc10.0 | source build `TARGETS=100` | same | never run on a datacenter Blackwell |
| O 2 GB free, RTX 4090 (8.9) | nvidia, cc8.9 | fits (required 1.2 GB) | **blocked**: `E_DISK_FULL` `Installing this plan needs 13.9 GB and 2.0 GB is free`, S16 | the temp filesystem is not checked; no "smaller set" is computed, only offered as navigation |
| P root in a container, no tools, RTX 4090 | nvidia, cc8.9 | prebuilt path, `can_start: true` | root for `git` (Vina-GPU) | S37 absent: nothing warns that files will land in `/root` |
| Q prefix on `/mnt/c` (drvfs), WSL2, RTX 4090 | nvidia, wsl:2 | `can_start: true` | `can_start: false` only because of ocl-icd | **S17 absent**: `mounts.prefix.network_or_windows` is true and ignored; only `install.sh` refuses `/mnt/*` |
| R Jetson (L4T, aarch64, no nvidia-smi) | aarch64 | prepare only | OpenCL ARM + Vina-GPU | S41 absent: `jetson` is detected and ignored |
| S Ubuntu 26.04, RTX 4090 | nvidia, cc8.9 | prebuilt path | | S40 absent |
| T 4 GB RAM, RTX 5060 (12.0) | blackwell | source build with `-j1` | | S15 absent; nobody says the build will use one thread or how long it takes |

### 3.2 Configuration by configuration: today, and what the installer must do instead

Rows carry the state ids of UX_SPEC 3.7. "Today" is the behaviour of the current code paths (the CLI for an
install, the plan for what a GUI would get once wired).

#### Ubuntu release

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 1 | **24.04** (glibc 2.39, Python 3.12.3, gcc 13) | The reference host, as WSL2. Everything installed works [V]. The bootstrap reuses the system Python 3.12 [V]. | Baseline. Keep the host fingerprint (recorded) and start reporting S42 when it changes. |
| 2 | **22.04** (glibc 2.35, Python 3.10, gcc 11) | Every venv step pins `python = "3.12"`, so uv downloads a managed CPython (about 30 MB [I]) silently, outside the prefix (`~/.local/share/uv/python`) for engine steps [R `subprocess_env`]. GNINA's floor is exactly 2.35 [V ELF], so it should load [I]. Never run on 22.04. | Show the managed Python as a planned step with its size and host, set `UV_PYTHON_INSTALL_DIR` inside the prefix for every step, count it in the disk check. Verify once on a 22.04 VM. |
| 3 | **20.04** (glibc 2.31, Python 3.8; standard support ended) | GNINA excluded with `GNINA needs glibc 2.35 and this computer has 2.31` [V-sim]; the prebuilt AutoDock-GPU (glibc 2.17) is fine [V-13 ELF]; S05's sentence about Python is not produced; `install.sh` accepts 20.04 and uv fetches Python 3.12. The locally built AutoDock-GPU needs glibc 2.38 and must never be copied there [V ELF]. | Emit S05 ("supported, with limits") at Check, keep GNINA greyed on Choose with the reason, and say that Python 3.12 will be downloaded. |
| 4 | **Newer than 24.04** (26.04: Python 3.14, gcc 15 [I]) | No S40; `install.sh` accepts any `ID=ubuntu`; the Blackwell build uses the system `g++` as nvcc's host compiler, and CUDA 12.9 supports only GCC up to 14 [I]. | Emit S40 as a note; move the host compiler into the conda build env (`gxx_linux-64`, `-ccbin`) so the system toolchain is irrelevant [I]. |
| 5 | **Ubuntu derivatives** (Mint, Pop!_OS: `ID_LIKE` contains ubuntu) | Accepted with the note `This is based on Ubuntu, so Ligandry will try. It has not been tested on linuxmint` [V]. | Keep; carry the same note into Check. |
| 6 | **Not Ubuntu** (Fedora, Debian without `ID_LIKE=ubuntu`, macOS, Windows) | `install.sh` exits 4 with the S04 sentence [V]; `--allow-unsupported` continues; Python `detect()` has no gate at all (a Fedora host would plan normally) [R]. | The preflight must own S04 too (P01), with the derivative note and the macOS/Windows sentence. |

#### WSL

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 7 | **WSL2 + Windows NVIDIA driver** (this host) | Works; `nvidia-smi` from `/usr/lib/wsl/lib`, `libcuda.so.1` there too, no OpenCL anywhere [V]; tokens `wsl`, `wsl:2` [V]; the Vina-GPU note explains the OpenCL gap [V]. | Keep. Say once that the GPU driver lives in Windows and must not be installed inside Ubuntu (S10 Option A text exists in the catalogue, nothing emits it). |
| 8 | **WSL2 without GPU passthrough** (old Windows driver; `nvidia-smi` absent) | Treated as "no GPU": the OpenCL binary is planned, which needs `libOpenCL.so.1` and a device WSL does not have [V-sim I]. | Emit S07 (update the Windows driver, `wsl --update`, `wsl --shutdown`), never plan the OpenCL binary on WSL2 without an OpenCL platform. |
| 9 | **WSL1** | `wsl_kind` 1 detected; `rate()` excludes `needs gpu:nvidia` components with `WSL version 1 cannot use the graphics card` [V-sim]; the state id is lost when a profile drops them; Vina-GPU still planned. | Emit S06 with the `wsl --set-version` command [I]; block every GPU engine including Vina-GPU. |
| 10 | **WSL networking quirks** (mirrored/NAT, VPN DNS) | Appears as the network rows below. | The Check step's probe (P08) before any download. |
| 11 | **Prefix on the Windows drive** (`/mnt/c`, drvfs/9p) | `install.sh` refuses it (exit 1) [V]; `detect()` marks `network_or_windows` [R]; the plan ignores it [V-sim Q]. | S17 in the preflight (P04): refuse with the sentence, prefill `~/.ligandry`. |
| 12 | **Opening the browser** | `wslview`, `explorer.exe`, `cmd.exe /c start` in that order; `explorer.exe` returns 1 even on success, handled [R, test]. | Keep. Windows reaches the WSL port through localhost forwarding [I]. |

#### NVIDIA GPU and driver

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 13 | **Turing to Hopper/Ada (cc 7.5 to 9.0), current driver, native** | Prebuilt cuda12 AutoDock-GPU + cuda-core; GNINA + cuda-dnn [V-sim B]; the cuda12 release carries SASS sm_50 to sm_90 and no PTX [V-13]. Not run natively here. | Keep; after install run the cudart probe (done) and a real tiny dock (the `VERIFIERS` are empty). |
| 14 | **Blackwell consumer (12.0)** (this host) | Source build: 1.5 GB conda build env (kept), pinned clone, `make ... TARGETS=120 -j{build_jobs}`, copy; `-j` capped by RAM (8 here) [V]; the binary needs `GLIBC_2.38` and has an absolute RUNPATH [V]; GNINA needs no build (its binary has sm_120) [V-13]. The compile time has never been timed; the plan says `unverified` until the first build on this machine stores a duration [R]. | Keep; S11 is emitted. Add the four hard facts to the Review (the sentences exist in the manifest `info`); time the build once and show it as `measured here`. |
| 15 | **Blackwell datacenter (10.0)** | Same path with `TARGETS=100` [V-sim N]; never run. | Verify once. |
| 16 | **Mixed generations** | `cuda_targets` joins every card; `gpu:blackwell` when any card is 10 or newer; the whole host takes the source build [V-sim M]; no S13 table. | Per-GPU table with "use for docking" (plan input `gpu_targets`); test one multi-target build. |
| 17 | **Driver too old** (below CUDA 12.0 for the pinned wheels and binaries) | `cuda_min` compares the `nvidia-smi` banner's CUDA version: a caveat with the S10 sentence, `can_start: true` [V-sim C]; after install the cudart probe turns it into `E_DRIVER_TOO_OLD` and `installed_not_working` [R]. Minimum driver numbers are in `driver_min` with `verified = false` and are never shown [R]. No CUDA 11 asset step exists (S10 Option B). | Block CUDA components at Check (P14) with the S10 copy and the driver command (`sudo ubuntu-drivers install` native; Windows driver + `wsl --update` on WSL); add the pinned `adgpu-v1.6_linux_x64_cuda11_128wi` step with a `cuda_max` gate if Option B is wanted. |
| 18 | **`nvidia-smi` present but failing** (driver/library mismatch, container without device) | `nvidia_smi.ok = false` and the stderr are kept [V `detect`]; no `gpu:nvidia` token, so the plan proceeds as a host without a GPU and selects the OpenCL asset [V-sim J]. | S09: treat as "GPU state unknown", block `needs gpu:nvidia` components, never plan an `unless gpu:nvidia` step, show the stderr verbatim with **Check again** and **Continue without a GPU**. |
| 19 | **Kepler or older (below 5.0)** | AutoDock-GPU and GNINA excluded by `gpu_min_cc` with the sentence [V-sim K]; S12 lost; the OpenCL asset is not offered (the GPU is NVIDIA) and no processor plan is proposed. | Emit S12; offer the processor plan (prepare only, or OpenCL with `pocl`, unverified). |
| 20 | **Maxwell/Pascal (5.x, 6.x)** | Prebuilt path `ok` [V-sim L]; cuDNN 9 on these cards unverified [I]; `boltz2` has `gpu_min_cc = 7.0`, so S43 appears only when it is selected. Today's PyPI torch is a CUDA 13 build that dropped these generations [V-13 metadata, I]. | Keep the gate; pin a torch index per GPU generation for s4pred and boltz2. |
| 21 | **VRAM** | `vram_min_mb` is a note for Boltz-2 and DynamicBind only (S44) [R]; free VRAM from the cudart probe is recorded after install, not at Check. | Show free VRAM on the GPU row; keep S44 advisory. |
| 22 | **Driver changed, needs a restart** (S36) | Not detected. | Detect from `nvidia-smi` stderr patterns; persist the journal and say "restart, then open Ligandry again". |

#### No NVIDIA GPU, other GPUs, other CPUs

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 23 | **x86_64, no GPU, no OpenCL** | Starter becomes "prepare only" with the reason [V-sim D]; `docking` plans the OpenCL binary (needs `ocl-icd-libopencl1`, never run) **and** GNINA with 2.4 GB of CUDA libraries [V-sim D]; S08's three choices and the GNINA sentence are not produced. | S08 card with the three radio choices; drop GNINA and the CUDA libraries from any plan on a host without `gpu:nvidia` unless explicitly chosen for a remote prefix; mark processor OpenCL docking `Not verified`. |
| 24 | **AMD or Intel GPU with OpenCL** | `opencl` token when `clinfo -l` lists a platform or `/etc/OpenCL/vendors` is non-empty; each ICD's library is checked to resolve [R]; without `clinfo` installed there is no device enumeration; Vina-GPU `ok`, AutoDock-GPU OpenCL `caveats` with a misleading "No NVIDIA GPU" sentence [V-sim E]. Not testable here. | Enumerate platforms and devices without `clinfo` (ctypes into `libOpenCL.so.1`) and show device names; reword the OpenCL caveat; verify one AMD or Intel machine before any "works" claim. |
| 25 | **aarch64, no GPU** | uv and micromamba aarch64 pins exist [R]; the ARM OpenCL asset (needs glibc 2.29 and `libOpenCL`) is planned; GNINA excluded [V-sim F]; S14 lost. Python wheels for the prep env have aarch64 builds [V-13 PyPI]. Never run. | Emit S14; verify one ARM machine. |
| 26 | **aarch64 + NVIDIA** (GH200, A100 sbsa) | The OpenCL ARM asset is chosen and `cuda-core` is pulled by the conditional dependency although nothing uses it; the Blackwell build is x86_64-only [V-sim G]. | Either an aarch64 CUDA build path (conda-forge `linux-aarch64` CUDA packages [I]) or mark AutoDock-GPU CUDA unavailable there and skip cuda-core. |
| 27 | **Jetson / L4T** | `jetson` detected and ignored; planned as ARM without a GPU [V-sim R]. | S41: blocked, with the sentence. |

#### Missing tools

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 28 | **No conda** | Never needed: the private micromamba is bootstrapped on demand (S25 in the plan) [V-sim, R]. A user's conda is found even off PATH and never used. | Keep (OD2). The dry run should name the 18 MB once, not per component (the CLI printed `Bootstrapping micromamba` twice [V]). |
| 29 | **No git** | Plan: `needs_input` card `sudo apt-get install -y --no-install-recommends git` for the components that clone [V-sim C, D, P]; engine: `E_SUDO_NEEDED` at the step with the same command, component failed, files kept [R]. `source_archive` fallback exists in code; no manifest declares one [R]. | Pin a source archive with sha256 for the four cloning components so git is never required; keep the card for the rest. |
| 30 | **No compiler or make** | Only the Blackwell AutoDock-GPU path needs the system `make` and `g++` (`needs_tools`); the card says `build-essential` [R]; Vina-GPU brings its own compiler from conda-forge. | Move the host compiler into the conda env too (row 4); keep the card as a fallback. |
| 31 | **No curl and no wget** | `install.sh` falls back to `python3` with a CA store, then exits 3 with the apt line [R, test]; the Python engine never checks a fetcher (it is its own fetcher). | Keep. |
| 32 | **No usable system Python** | uv fetches a managed 3.12 [I]; not shown, not counted, outside the prefix for engine steps (row 2). | Row 2. |
| 33 | **Missing loader libraries** (slim images: `libgomp1`, X11 client libs) | `needs_libs` per component, `ldconfig -p` at detect, a card per apt package [V-sim D]; after install the probe decodes `error while loading shared libraries` into `E_LIB_MISSING` [R]. | Keep; add the OpenCL vendor ICD and `clinfo` lines to the card catalogue. |
| 34 | **A conflicting environment** (`LD_LIBRARY_PATH`, `PYTHONPATH`, `VIRTUAL_ENV`, `CONDA_PREFIX`) | Detected as `leaky_env`; stripped from every child [R]. | Show it as a note on Check (P16). |

#### Privileges and filesystem

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 35 | **No sudo, or password sudo** | Never called; `sudo_state()` exists for information [R]; the card tells the user what to paste; on WSL the hint says which terminal [R]. | Keep; add "Copy as message for my administrator". |
| 36 | **Running as root / container** | `install.sh`, `setup`, `open`, `serve` refuse without `--allow-root` [V test, R]; `ligandry install` and the plan do not [V-sim P]. | S37 in the preflight; `install` refuses too. |
| 37 | **Read-only or shared checkout** | `install.sh` builds a wheel with `uv build` (writes `build/` and `ligandry.egg-info` into the checkout) [V]. | Build in a temp copy, or ship a wheel. |
| 38 | **`noexec` or small `/tmp`** | `TMPDIR=<prefix>/tmp` for every child [R]; `mounts.tmp.noexec` detected and ignored; `/tmp` size not checked. | S45 note; include `tmp` in the disk check when it is another filesystem. |
| 39 | **Prefix with spaces or non-ASCII** | `install.sh` refuses spaces (exit 1) [V]; the Python side has no rule [R]. | S18 in P04. |
| 40 | **Prefix not writable** | `probes.writable()` exists, no caller; `install.sh` fails at `mkdir` with `Ligandry cannot write to <prefix>` [R]. | S46 in P04. |
| 41 | **Moving or copying the prefix** | Fingerprint recorded; `rebuild_reason()` never called; venvs have absolute shebangs [I]; the built AutoDock-GPU breaks (RUNPATH, sm_120 only) [V]. | S42 at start-up and on `/engines`; "Rebuild for this computer". |
| 42 | **Two installs at once** | Lock with pid; `E_LOCKED` names the running install; a stale lock is cleared and reported [R]. | Keep; the API must answer 409 with the running id. |
| 43 | **Interrupted** (kill, power loss, closed terminal) | Journal without `install.finished`; `summarize_journal` can rebuild the state; the engine accepts `resume=` and skips finished steps by signature; **nothing calls either** [V grep]; the CLI job dies with the terminal (not detached). | Detached job (the API spawns it), S32 at the next start with Resume and Clean up. |
| 44 | **Low memory** | `build_jobs` capped at about 2 GB per job [R]; no S15 sentence [V-sim T]. | Emit S15 with `{j} of {cpus}`. |

#### Disk

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 45 | **Low disk before install** | Plan: required = (download + disk) x 1.15 on the prefix filesystem; `E_DISK_FULL` blocker with fixes "Install a smaller set" (navigation) and "Install somewhere else" [V-sim O]; `install.sh` has a fixed 600 MB floor for the launcher [V]. The CLI checks nothing. | Compute the smaller set; check `tmp`; show the stacked bar; list other programs' caches for information only. |
| 46 | **Disk fills during install** | ENOSPC in a download or extraction -> `E_DISK_FULL` with `pause = true`: the job pauses at that step with Continue/Stop fixes, nothing rolled back [R]; from a tool's output the same code pauses too [R]. | Keep (S47); the browser needs the live free-space meter. |
| 47 | **Peak versus final** | Download cache inside the prefix (hard-linked into components); uv and micromamba caches inside the prefix; the owner's old prefix has none of that (its caches are in `~/.cache` and `~/anaconda3/pkgs`, 10.6 GB on 2026-10-13 [V-13]). | Keep; a "Clear download caches" action that lists exactly what goes. |

#### Network

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 48 | **Slow network** | Streaming with EWMA rate and ETA, `.part` resume, stall timeout 45 s, 5 attempts [R]; progress events four a second [V]; the plan can flag S23 under 1 MB/s **if** given a measured speed (nobody measures it) [R]. Today's 0.22 MB/s would make the 2.0 GB GNINA download about 2.5 h and the 2.3 GB cuDNN set about 3 h; the Starter on this host (0.9 GB) about 70 min. | Run the speed probe in Check and pass it to the plan; show "install the small parts now"; keep the `.part` cache. |
| 49 | **HTTP(S) proxy** | `urllib` honours the variables (the dead-proxy run proved it) [V]; uv, micromamba and git inherit the same environment [R]; `localhost_proxied()` exists, nothing emits `E_LOCALHOST_PROXIED` [R]. | A Network panel (proxy, no_proxy, CA, mirrors, test); S20 with per-host results. |
| 50 | **TLS-intercepting proxy** | TLS errors are classified `E_TLS` with the host [R]; `SSL_CERT_FILE` is honoured by Python and passed through to children; uv needs `UV_NATIVE_TLS` or `SSL_CERT_FILE`, micromamba `--ssl-verify`, git `GIT_SSL_CAINFO` [I]. | Ask for the CA file once and set all four. |
| 51 | **GitHub rate limit** | Not an issue: every release download is a direct URL; `github_rate_limit()` is informational [R, V 54/60]. | Keep S21 as a rare note. |
| 52 | **One host down mid-install** (Zenodo 504 on 2026-10-13; 200 today) | `E_NET_HOST` (status or stall) retried, then the component fails with files kept; the DynamicBind weights step is last, so its 8 GB of envs survive now [R]. No "retry this step" or "skip" entry point. | Retry-step and skip endpoints; the S22 card. |
| 53 | **Offline** | No preflight; the CLI needs 47 s and 15 attempts per step to fail, exit 1, `{hosts}` unfilled [V]; no bundle, no `--offline`, no `components.lock` consumer. | P08 first (`S19` with the bundle sentence), `E_NET_UNREACHABLE` rendered with the hosts tried, exit 5, and the bundle format of 7.6. |
| 54 | **Checksum mismatch** | Deleted and fetched again once, then `E_CHECKSUM_MISMATCH` with Retry and Copy report, rolled back [R]; `install.sh` does the same for uv and the wheel [R, V-13 test]. | Keep (S31). |

#### Existing installations

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 55 | **The owner's prefix** (old layout) | `install.sh` reads it, adds only a launcher (and stops at the placeholder) [R]; `satisfied()` honours `cuda-runtime` providing `cuda-core` and `cuda-dnn` [R]; `doctor` is green [V]; the old entries lack `health`, `host`, `steps`, so repair, rebuild and lock cannot describe them. | S01 on Check with **Verify it**; a one-time "adopt" that runs each component's check and rewrites the entries in the new shape without reinstalling. |
| 56 | **A fresh new-layout prefix** | `doctor` says `core: files missing` [V]. | Fix `doctor`: `core` is the launcher; use `verify_component` for every installed component. |

---

## 4. Prerequisites that cannot be installed without root

Ligandry never calls `sudo` (checked by `test_the_bootstrap_script_is_posix_and_never_sudo` and by reading every
module). What it shows today comes from `DEFAULT_APT` in `steps.py` and the manifests' `apt` tables, as one card per
apt package, only for components in the plan [R]. Package names were checked with `apt-cache policy` on 24.04 on
2026-10-13 [V-13]; 22.04 and 20.04 names are expected to match [I].

| Need | Used by | Why root | Detected by | Command the card shows (or should) | Root-free alternative |
|---|---|---|---|---|---|
| CA certificates and a fetcher | `install.sh` | system packages | `command -v curl wget python3` | `sudo apt-get update && sudo apt-get install -y --no-install-recommends ca-certificates curl` (shown, exit 3) [V test] | none for the first fetch; an offline bundle later |
| `git` | s4pred, dynamicbind, vina-gpu, Blackwell AutoDock-GPU | system package | `tools.git` | `sudo apt-get install -y --no-install-recommends git` (shown) [V-sim] | `source_archive` in the manifest (code ready, no manifest uses it) |
| `make`, `g++` | Blackwell AutoDock-GPU (host compiler for nvcc) | system package | `tools.make`, `tools.g++` | `... build-essential` (shown) | conda-forge `gxx_linux-64` + `-ccbin` [I] |
| `libgomp1` | every AutoDock-GPU binary | system library | `libs["libgomp.so.1"]` | `... libgomp1` (shown) | conda-forge `libgomp` on `LD_LIBRARY_PATH` [V-13 loader-level] |
| `libx11-6 libxext6 libxrender1` | RDKit wheels | system libraries | `libs[...]` | `... libx11-6` etc. (shown, one card each) | conda-forge rdkit [I] |
| `ocl-icd-libopencl1` | AutoDock-GPU OpenCL asset, Vina-GPU | system library | `libs["libOpenCL.so.1"]` | `... ocl-icd-libopencl1` (shown) | conda-forge `ocl-icd` (the Vina-GPU env already installs it; the AutoDock-GPU OpenCL step does not) |
| OpenCL vendor runtime | the same | system packages or vendor repos | an ICD whose library resolves; a platform listed | not shown anywhere today: `sudo apt-get install -y mesa-opencl-icd` (AMD/Intel via Mesa), `intel-opencl-icd`, `pocl-opencl-icd` (CPU), AMD ROCm from AMD's repository [I] | CPU only: conda-forge `pocl` (517 MB, loader-level only) [V-13] |
| `clinfo` | OpenCL diagnostics | system package | `tools.clinfo` | not shown: `sudo apt-get install -y clinfo` | ctypes enumeration (to write) |
| NVIDIA driver, native Ubuntu | every CUDA component | kernel module, restart | `nvidia_smi`, cudart probe | not shown: `sudo ubuntu-drivers install` (after `sudo apt-get install -y ubuntu-drivers-common`), or `sudo apt-get install -y nvidia-driver-580` (570, 575, 580 exist for noble [V-13]); restart | none |
| NVIDIA driver, WSL2 | every CUDA component | lives in Windows | `nvidia-smi` inside WSL | nothing inside Ubuntu: update the Windows driver, then `wsl --update` and `wsl --shutdown` in PowerShell [I] | none; never `apt install` a Linux driver in WSL |
| Container runtime | backend-container | daemon or user namespaces | `tools.docker/podman/apptainer` | manifest `apt = { podman = "podman uidmap", docker = "docker.io" }` exists but the need is a capability, so no card [R] | rootless podman needs unprivileged user namespaces, restricted on 24.04 by AppArmor [I] |
| `openssh-client rsync` | backend-ssh | system packages | `tools.ssh`, `tools.rsync` | `... openssh-client`, `... rsync` (would be shown) | none |
| Not needed | | | | `python3-venv`, `tcsh`, `unzip`, `bzip2`, `zstd` | uv, micromamba and Python's stdlib cover them |

Consolidated blocks (show only the lines the plan needs; the GUI pairs each with "Why", "Needed by", **Copy**,
**I ran it, check again** and **Leave out {component}**):

```bash
# 1. Base (ca-certificates and curl only when nothing can download; the libraries only when the plan needs them)
sudo apt-get update
sudo apt-get install -y --no-install-recommends ca-certificates curl libgomp1 libx11-6 libxext6 libxrender1

# 2. A selected engine clones source or compiles here
sudo apt-get install -y --no-install-recommends git build-essential

# 3. OpenCL (AMD, Intel or processor-only machines). One vendor line.
sudo apt-get install -y ocl-icd-libopencl1 clinfo
sudo apt-get install -y mesa-opencl-icd        # AMD or Intel through Mesa
#   or: sudo apt-get install -y intel-opencl-icd   # Intel GPU
#   or: sudo apt-get install -y pocl-opencl-icd    # processor only

# 4. NVIDIA driver on native Ubuntu (never inside WSL). Restart afterwards.
sudo apt-get install -y ubuntu-drivers-common && sudo ubuntu-drivers install

# 5. Container backend
sudo apt-get install -y podman uidmap
```

---

## 5. Failure modes per step type

"Today" is the engine's behaviour (code read, runs where marked); the CLI column is what a terminal user sees now.

| Step | Failure | Engine today | Code, retry, rollback | CLI today |
|---|---|---|---|---|
| bootstrap | no fetcher | exit 3 with the apt line [R, test] | | the sentence of 3.4.2 |
| bootstrap | uv host unreachable / 404 | 3 tries each, `could not reach <host> (no answer after 3 tries)` or `<host> answered, but the file is not there`, exit 5 [R, test] | | named |
| bootstrap | checksum mismatch | second download, then `does not match its published checksum`, file deleted, exit 1 [R, test] | | named |
| bootstrap | wheel without the interface | exit 1 `this Ligandry package has no web interface` [V] | | named |
| bootstrap | `uv venv` or `pip install` fails | exit 1 with the last 20 lines of `logs/bootstrap.log` [R] | | tail shown |
| ensure_uv / ensure_micromamba | network, checksum | the Downloader's policy; `E_UNSUPPORTED_OS` for an unknown triple [R] | retryable | plain lines |
| venv | PyPI unreachable, proxy refused | uv's own failure, output classified by words -> `E_NET_UNREACHABLE` -> 3 engine retries [R] | retry, no rollback | `attempt n of 3` lines, then `[!!] E_NET_UNREACHABLE` |
| venv | resolution impossible (Python pin, platform) | `E_ENV_FAILED` with the last 40 lines [R] | rollback | the tail is in the log file, not on the terminal |
| venv | ENOSPC | `E_DISK_FULL`, job pauses [R] | pause | `[..] paused (E_DISK_FULL)` and the job waits forever (nothing can press Continue) |
| conda_env | channel unreachable | same as venv [R] | | |
| conda_env | solver failure (DynamicBind's `ambertools=22` + Python 3.8, never tried) | `E_ENV_FAILED` [R, I] | rollback | |
| conda_env | env exists from an interrupted run | `micromamba create -y -p <existing>` behaviour not controlled [I] | | |
| download / github_release | DNS, refused, timeout, stall 45 s | `E_NET_UNREACHABLE` or `E_NET_HOST` (stall); 5 attempts (1, 2, 4, 8 s), then 3 engine retries (1, 2 s): 15 attempts, 47 s with everything refused [V] | retry, no rollback | 14 `attempt` lines, `{hosts}` unfilled, exit 1 |
| download / github_release | HTTP 404/403/410 | `E_NET_HOST` permanent, no retry [R] | | |
| download / github_release | wrong bytes | sha256 mismatch: deleted, one more download, then `E_CHECKSUM_MISMATCH` [R] | rollback | |
| download / github_release | server ignores Range | starts over from byte 0 [R] | | |
| download | `unverified = true` (DynamicBind weights) | a cached file of any content is reused; no size known [R] | | |
| git | git missing | `E_SUDO_NEEDED` with `sudo apt-get install ... git`, `needs_input` event [R] | files kept | `[!!] <id> needs a system package. Run: ...` |
| git | wrong commit after fetch | `E_CHECKSUM_MISMATCH` [R] | rollback | |
| run (make, b2, bootstrap.sh) | tool missing | `E_SUDO_NEEDED` [R] | | |
| run | compiler error | `E_BUILD_FAILED` with the tail and duration [R] | rollback | `[!!] <id> failed (E_BUILD_FAILED): make failed with exit code 2 after 130 s` |
| run | long, silent | heartbeat every 20 lines in `step.progress`; journal and log [R] | | nothing on the terminal |
| copy | source missing | `E_BUILD_FAILED` [R] | rollback | |
| any | Stop | `killpg`, `E_CANCELLED`, rollback of the running component, finished ones kept, downloads kept [R] | | no handler: Ctrl+C is a traceback |
| any | the verification fails | `installed_not_working` with the decoded code (`E_LIB_MISSING`, `E_GLIBC_TOO_OLD`, `E_WRONG_ARCH`, `E_DRIVER_TOO_OLD`) and fixes [R] | kept | `[!!] <id> installed but cannot start (<code>)` |
| state | torn `state.json` | restored from `.bak` or rebuilt from directories; `E_STATE_CORRUPT` event; `recovered.json` [R] | | one `[!!]` line |
| state | second install | `E_LOCKED` [R] | | `Install failed: Another installation is running` |

---

## 6. Structured progress events a GUI installer needs

### 6.1 What exists **[R `engine.py`; V journal]**

Envelope `{seq, epoch: 1, ts, install_id, type, ...}`, appended to the journal and handed to `on_event`. Types and
payloads as emitted today:

| Type | Payload |
|---|---|
| `install.started` | selected, components (ordered ids), dry_run, prefix, face, pid, plan_hash (null from the CLI), cleared_stale_lock, resumed_from |
| `component.started` | component, index, count, title, name |
| `step.skipped` | component, step, title, reason (`not for this computer (<tokens>)` or `finished before the interruption`) |
| `step.started` | component, step, n, of, type, title, why, command (redacted, run steps only), indeterminate, signature, hosts |
| `step.progress` | component, step, phase (`resolving`, `downloading`, `extracting`, `linking`, `compiling`, `running`), bytes_done, bytes_total, rate_bps, eta_s, indeterminate; or item, item_size; or items_done, items_total; or percent; or lines, elapsed_s, last_line |
| `step.log` | component, step, stream, lines (one line per event) |
| `step.retrying` | component, step, attempt, of, delay_s, error (the error object) |
| `step.finished` | component, step, status (ok, failed, cancelled), duration_s, bytes, signature, code |
| `component.verifying` | component, check (bool), selftest (name or null) |
| `component.finished` | component, status (installed, installed_not_working, failed, skipped, not_attempted, cancelled), version, duration_s, smoke_test {kind, ok, message}, code, message, reason, waiting_for, rolled_back, dry_run |
| `rollback.started` / `rollback.finished` | component, reason, removing / removed, kept (`downloaded files in the cache`) |
| `needs_input` | component, checks (`P12`), commands [{text, needs_root}] |
| `error` | code, severity, title, cause, effect, fixes [{id, label, kind, ...}], raw (tail), subject {kind, id} |
| `install.paused` / `install.resumed` | reason (`requested` or the pausing code), component, step |
| `install.finished` | status (success, partial, failed, cancelled), installed, failed, skipped, not_attempted, errors {id: {code, message, status}}, next (fixes), dry_run |

### 6.2 Preflight (before any download) as a structured result

The check catalogue the specs cite (P01 to P17). "Today" says which `detect()` or `probes.py` field already holds
the measurement; no code assembles a `PreflightCheck` or a `PreflightDoc` (API_CONTRACT 2.9, 4.5) yet.

| Id | Check | Today | Blocks |
|---|---|---|---|
| P01 | OS, version, arch, derivative, Jetson, container | `distro`, `distro_version`, `distro_like`, `arch`, `jetson`, `container` [V]; the gate lives only in `install.sh` | S04, S14, S40, S41 |
| P02 | glibc | `glibc` [V]; `rate()` uses `min_glibc` | S05 |
| P03 | WSL kind | `wsl_kind` [V]; `rate()` blocks GPU on WSL1 | S06, S07 |
| P04 | prefix: writable, filesystem, path characters, not `/mnt/*` | `mounts.prefix` (fstype, noexec, network_or_windows) [V]; `probes.writable()` [V]; no character rule; the plan ignores all of it | S17, S18, S46 |
| P05 | disk for prefix, cache, tmp | plan: prefix only, 15 percent [V-sim] | S16 |
| P06 | CPU, RAM, cgroup | `cpu_affinity`, `cgroup_*`, `ram_*`, `build_jobs` [V] | S15 (note) |
| P07 | fetcher | `install.sh` only | S03 |
| P08 | network: each host, timing, error class, measured speed, proxy, localhost proxied | `probe_hosts`, `measure_speed`, `localhost_proxied`, `proxy` [V]; no caller | S19, S20, S23, E_LOCALHOST_PROXIED |
| P09 | GitHub quota | `github_rate_limit()` [V]; no caller | S21 |
| P10 | uv | `uv_present` [R] | none (bootstrap pseudo-step) |
| P11 | micromamba | `micromamba_present` [R] | none (S25 note) |
| P12 | git, make, g++ for the selection | `tools` + `needs_input` [V-sim] | S02, S26, S27 |
| P13 | loader libraries for the selection | `libs` + `needs_input` [V-sim] | S02 |
| P14 | NVIDIA: tool state, driver, banner CUDA, cudart (driver CUDA, devices, cc, free VRAM) | `nvidia_smi`, `gpus`, `cudart_probe` (only with a CUDA env in the prefix) [V]; S09 not derived | S08 to S13, S43, S44 |
| P15 | OpenCL: loader, ICDs resolve, platforms, devices | `opencl`, `libs["libOpenCL.so.1"]` [V]; devices only through `clinfo` | OpenCL components |
| P16 | conflicting environment | `leaky_env` [V] | note |
| P17 | sudo | `sudo_state()` [V] | informational |

### 6.3 Delta between today's stream and API_CONTRACT 11.1

Missing event types: `install.plan` (the plan sent first), `step.stalled`, `install.progress` (the weighted bar:
`fraction`, `eta_s`, `label`, `can_run_example`), `reset`, `end`. Missing fields: `step.started.count`,
`est_seconds`, `evidence`, `phases`; `step.log.offset` into the log file (today one line per event, which the
contract moves out of the ring); `step.retrying.max_attempts`; `step.finished.bytes_transferred` (today `bytes`),
`sha256`; `component.finished.error` as a full error object and `smoke_test` as the contract's `SmokeTest`;
`needs_input.system_step`; `install.finished.duration_s`, `log_path`, `lock_path`; `install.started.source`
(today `face`). Naming differences to settle: `n`/`of` versus `count`; `type` versus `step_type`. Everything else
matches in spirit.

### 6.4 Where determinate progress comes from

| Step | Numbers | Status |
|---|---|---|
| download, github_release, bootstrap | own loop: Content-Length or manifest `size`; Range resume | done [V] |
| venv (uv) | item names and sizes, resolved/prepared/installed counts | parsed [R]; totals before start would need PyPI JSON sizes [V-13] |
| conda_env (micromamba) | `create --dry-run --json` gives every package's `size` and `sha256` [V-13] | not used; heartbeat only |
| git | `Receiving objects n%` | parsed [R] |
| run (make, b2) | none; lines, elapsed, last line; remembered duration from `.install/durations.json` | heartbeat and `your_history` evidence [R, V durations written] |
| verification | none | `component.verifying` only |

### 6.5 Control and robustness: status

Done in the engine: own process groups and `killpg`, streamed output, redaction, journal, lock with stale detection,
atomic state with backup and rebuild, retries with visible attempts, Range resume, rollback only for corrupt
results, pause on a full disk, per-component continuation, `not_attempted` with `waiting_for`. Missing: a detached
job owner (the API would spawn `ligandry install ... --json` with `start_new_session`; `install_jobs.py` of the
contract does not exist), `GET /api/install/current` rebuilt from the journal, resume from a journal, retry-step,
skip, cleanup, the Ctrl+C dialog, the `--json` NDJSON face, exit codes 3 to 7 and 130 from the CLI, S42, S34
reporting after the fact, and every endpoint of API_CONTRACT 4.5 to 4.14 (`/api/preflight`, `/api/profiles`,
`/api/install/plan`, `/api/install`, `/api/install/{id}`, `/events`, `/log`, `/pause`, `/resume`, `/cancel`,
`/retry-step`, `/skip`, `/cleanup`, `/api/components/{id}/repair`, `DELETE /api/components/{id}`,
`/api/components/lock`, `/api/storage*`, `/api/doctor`, `/api/network*`).

### 6.6 Hook points in the current code

`cli.cmd_install` -> replace with `build_plan` + `plan_text` + confirmation + `Installer(..., on_event=
TerminalRenderer(json_mode=args.json))` + `exit_code(finished)`; `cli.cmd_doctor` -> `verify_component` for every
installed id and `rebuild_reason` for the bound ones; `api/install.py` -> the contract's routes over `build_plan`,
`Installer` (in a thread or a detached process), `follow_journal`, `summarize_journal`, `removal_preview`,
`uninstall`, `lock_document`; a new `ligandry/preflight.py` over `detect()` + `probes.py` producing
`PreflightCheck`s and the `SystemStep`; `plan.build_plan` -> consume the preflight (S07, S09, S13, S15, S17, S18,
S37, S40, S41, S45, S46, speed) and keep the states of profile-dropped components; `messages` -> one catalogue
(`ligandry/messages/*.json`) read by `installer/messages.py` too, with `{hosts}` and friends always supplied.

---

## 7. Bootstrapping when nothing but a shell exists

### 7.1 The ladder as implemented

| Stage | Needs | Gives | Status |
|---|---|---|---|
| 0 shell | `/bin/sh` (dash), coreutils, `sed`, `tar`, `gzip`, `sha256sum`, `df`, `getconf`, `nproc` | the "Look" step | done [V] |
| 1 fetch over HTTPS | `curl`, `wget`, or `python3` with CA certificates | everything below | done; exit 3 otherwise [R, test] |
| 2 uv | pinned tarball + `.sha256`; glibc 2.17 or newer [V-13 ELF] | venvs, managed Pythons, wheel installs, `uv build` | done [V] |
| 3 Python 3.12 | system `python3.12`, else uv's managed CPython (GitHub, about 30 MB [I]) | the launcher interpreter and every venv | silent; outside the prefix for engine steps |
| 4 Ligandry wheel | `LIGANDRY_WHEEL`, a checkout next to the script, or `WHEEL_URL` + `.sha256` | the launcher env with `fastapi`, `uvicorn`, `pydantic`, `pandas`, `numpy`, `python-multipart` (141 MB) | done; **no release URL exists and the checkout's page is the placeholder** [V] |
| 5 link and hand over | `~/.local/bin` | `ligandry` on the next login; `ligandry setup` | done [R, test] |
| 6 micromamba on demand | pinned single binary, sha256 | conda-forge envs with `--no-rc --override-channels` | done [R] |
| 7 components | the manifests | engines | done for `github_release` [V]; the others by reading |

### 7.2 What the bootstrap still lacks

A published wheel and `INSTALL_URL` (OD1); the Node build of the interface inside the release process (the wheel's
`web/**` package data is only as good as the last `npm run build`; `tests/test_packaging.py` builds its own page for
the test); a network probe before the first download; the managed Python shown as a step and kept in the prefix;
`--prefix` must equal `LIGANDRY_HOME` in both the script and the launcher (it does: the script exports it before
`exec`); mirrors for GitHub, PyPI, conda-forge and python-build-standalone as one Network setting applied to
`install.sh` (`LIGANDRY_UV_BASE_URL`, `LIGANDRY_WHEEL_URL` exist), uv (`UV_DEFAULT_INDEX`,
`UV_PYTHON_INSTALL_MIRROR`), micromamba (`channel_alias`) and the manifests' URLs; `pipx install ligandry &&
ligandry setup` once the package is on an index [I].

### 7.3 Integrity, proxies, certificates

Every pinned artefact is checked by sha256 (uv, micromamba, the wheel, every `github_release` and `download` step
except DynamicBind's weights, every `git` commit); PyPI and conda-forge packages rely on their tools' own hash
checks [I]. Proxies: environment variables pass through to every child; `no_proxy` for the launcher's own loopback
calls is enforced by building an opener without proxies (`cli._http`) [R]. Certificates: `SSL_CERT_FILE` for
Python; nothing sets `UV_NATIVE_TLS`, `GIT_SSL_CAINFO` or micromamba's `ssl_verify` [R].

### 7.4 Offline bundle (promised, not implemented)

Contents a bundle needs: pinned `uv`, `micromamba`, a python-build-standalone 3.12 archive, a wheelhouse for every
`venv` step (`uv pip install --no-index --find-links`), a local conda channel or package cache for every `conda_env`
step, the release assets (GNINA 1.96 GB, AutoDock-GPU, SeqKit), source tarballs (AutoDock-GPU v1.6 at the pinned
commit, Vina-GPU, Boost 1.84), model weights, the Ligandry wheel, and a sha256 manifest. `.tar.xz`, not `.tar.zst`
(the stdlib has no zstd before 3.14). A GPU-bound build cannot be bundled: it holds the source and the builder for
the stated target. The plan must then report `sites_offline: true` and the hosts list empty.

### 7.5 Verified micromamba facts **[V-13]**

Binary 18,292,808 bytes (the pinned size), `--version` 2.9.0, max glibc 2.17; `create -y -p <env>
--override-channels -c conda-forge autogrid` in 23.3 s, 28 MB env, 13 MB cache; `create --dry-run --json` gives
`actions.LINK` entries with `size`, `sha256`, `url`.

---

## 8. Budgets

### 8.1 Measured on this host

| Operation | Result | When |
|---|---|---|
| HEAD to nine hosts | 0.07 to 1.7 s each, all reachable; 6.5 s total | [V] |
| 2 MB ranged probe of the uv asset | 0.22 and 0.24 MB/s | [V] |
| `install.sh` from the checkout to the placeholder stop | about 3 min 30 s: uv tarball + venv about 58 s; wheel build + server extra about 2 min 30 s; launcher 141 MB | [V] |
| SeqKit component (8.8 MB) through the engine | 35.9 s download at 0.25 MB/s; core check 0.2 s | [V] |
| Give up with every connection refused | 47 s, 15 attempts, one step | [V] |
| `detect()` | 0.11 to 0.17 s | [V-13] |
| uv via the astral installer (39 MB) | 43 s | [V-13] |
| micromamba (18.3 MB) at 60 KB/s | 305 s | [V-13] |
| autogrid env | 23 s | [V-13] |
| ocl-icd + pocl env (517 MB) | 4 min 29 s | [V-13] |

At today's 0.22 MB/s: Starter on this host (0.9 GB) about 70 min; the prebuilt Starter (0.3 GB) about 23 min; GNINA
2.0 GB about 2.5 h; cuDNN and friends 2.3 GB about 3 h; `docking` on this host (5.7 GB) about 7 h. At 100 Mbit/s
the same numbers divide by about 50. The Blackwell compile has still never been timed.

### 8.2 Sizes the plan uses

From the manifests (2.4) plus the bootstrap pseudo-steps (uv 16.7 MB, micromamba 18.3 MB). Plan totals on this
host [V-sim A]: Starter 923 MB download, 2,087 MB on disk, 3,461 MB required; `docking` 5,657 / 8,927 / 16,772 MB.
Prebuilt Starter [V-sim B]: 293 / 757 / 1,208 MB. Measured on disk here: launcher 133 to 141 MB, rdkit-meeko 320
MB, openbabel 317 MB, autogrid4 0.2 MB (its packages hard-link into the conda cache), cuda-runtime 3.6 GB, GNINA
2.0 GB, AutoDock-GPU 69 MB + 1.5 GB build env.

---

## 9. Requirements derived for the designers and engineers (ordered)

1. **Wire the plan**: `ligandry install` and the API must both start from `build_plan()`; unavailable components
   leave the executable plan; the System step card and the disk blocker gate Install; `plan_hash` is echoed (1.1).
2. **Build `ligandry/preflight.py`** over `detect()` and `probes.py`: P01 to P17 as `PreflightCheck`s, the
   `PreflightDoc` title, the speed probe, and the states that are detected but dropped today (1.6, 6.2).
3. **Ship the product**: a release wheel built after `npm run build`, at a real `INSTALL_URL`; until then the
   bootstrap from a checkout must build the interface or say in one line how (1.3).
4. **Install API and a detached job**: the endpoints of API_CONTRACT 4.5 to 4.14 over the existing engine;
   `install.plan`, `install.progress`, `step.stalled`, `end`; log offsets; resume from the journal; retry-step, skip,
   cleanup (6.3, 6.5).
5. **The terminal face**: `TerminalRenderer`, `plan_text`, `--json`, `exit_code`, the Ctrl+C dialog, `--text`.
6. **Fix `doctor`**: `core` is the launcher; run `verify_component` for every installed id; report S42 and S34.
7. **Register the self-tests** named in the manifests so "installed" means a real tiny job ran (I-6); add an
   aarch64 and an OpenCL verification before any "works" sentence.
8. **S09 and the no-GPU plans**: a failing `nvidia-smi` is "unknown", never "no GPU"; no CUDA libraries or GNINA on a
   host without `gpu:nvidia` unless chosen; no OpenCL binary on WSL2 without a platform.
9. **One message catalogue** for the engine, the API and the browser; placeholders always filled; add the missing
   domain files so `load()` works.
10. **Manifests**: `source_archive` for the four cloning components; a CUDA 11 AutoDock-GPU step with `cuda_max` if
    Option B of S10 is wanted; torch index pins for s4pred and boltz2; `apt` lines for OpenCL vendors, `clinfo`, the
    NVIDIA driver; the Vina-GPU WSL note only on WSL.
11. **Caches and Python inside the prefix** for engine steps (`UV_PYTHON_INSTALL_DIR`), the managed Python as a
    visible step, `tmp` in the disk check.
12. **Tests**: update `test_components.py`, `test_system.py`, `test_runtime.py` to the current manifests and
    names; fix `test_packaging.py`'s source copy to exclude `_testing` and its POSIX assertion; generate the host
    fixtures and add tests for `plan`, `download` (local HTTP server, Range, checksum), `state` (torn file, lock),
    `engine` (events, retries, rollback, pause, cancel) and the simulator's faults.
13. **Adopt the owner's prefix**: a verify-and-rewrite of old `state.json` entries, never a reinstall (row 55).

### 9.1 Questions for the owner

- Is the release channel a GitHub release of the wheel plus `install.sh` (OD1)? Who builds the interface before the
  wheel, and on which machine?
- Should a too-old driver block the CUDA components at Check (my recommendation) or stay a caveat that fails after
  the download, as today?
- On a host without an NVIDIA GPU, is GNINA ever offered (it needs 2.4 GB of CUDA libraries to start and was
  measured at about 93 s per molecule on 24 threads on 2026-10-13)?
- Is "prepare only" the right Starter for ARM, Jetson and GPU-less machines, or should processor OpenCL docking
  (unverified) be offered with its `Not verified` chip?
- May engine venvs keep uv's managed Python outside the prefix (`~/.local/share/uv/python`), or must everything
  live under `LIGANDRY_HOME`?

### 9.2 Not verified on this machine (treat as open)

Native 20.04, 22.04 and 26.04; any old driver; Maxwell/Pascal with cuDNN 9; a datacenter Blackwell; a multi-target
build; any AMD/Intel OpenCL device; aarch64 with or without a GPU; Jetson; the OpenCL AutoDock-GPU asset running at
all; Vina-GPU's build; DynamicBind and Boltz-2 installs; micromamba's `environment.yml` path; TLS-intercepting
proxies for uv, micromamba and git; uv's managed Python download and its size; the WSL commands in S06, S07 and S10;
the Blackwell compile time; `install.sh` on a machine that truly lacks curl and wget (the test covers it, the test
cannot run today).

---

## Appendix A. Evidence log (what was run on 2026-10-25)

All from `/home/aleff/vs/Ligandry` with `.venv/bin/python` (3.14.6) unless stated; scratch prefixes under the
session scratchpad only; `~/.ligandry` read only.

| Probe | Result |
|---|---|
| `python -m ligandry detect`, `detect --json`, `list`, `doctor`, `status` | 2.5, 2.15 |
| `getconf GNU_LIBC_VERSION`, `/etc/os-release`, `uname -r`, `ldconfig -p` for the six libraries, `/etc/OpenCL/vendors`, `sudo -n true`, `findmnt -T`, `df -h`, `nvidia-smi --query-gpu=...` and banner, `which uv micromamba conda python3`, `~/.ligandry/bin/uv --version` | 2.5, 2.11 |
| `objdump -T`, `readelf -d`, `sha256sum` on `~/.ligandry/components/gnina/gnina` and `components/autodock-gpu/autodock_gpu`; `du -sh` of the prefix | 2.15, 2.11 |
| `probe_hosts` on nine hosts, `measure_speed` twice, `sudo_state`, `localhost_proxied`, `HostProbes.github_rate_limit`, `writable`, `cudart_probe(~/.ligandry)` | 2.15 |
| `sh install.sh` with `LIGANDRY_OS_RELEASE` (Fedora; Mint), a prefix with a space, `LIGANDRY_MIN_FREE_MB=999999999`, `LIGANDRY_HOME=/mnt/c/ligandry`, `--bogus`, piped through `cat -A` | 2.2 |
| The Mint case was meant to also remove the fetcher with `PATH=/usr/bin/nothing:/bin`, but `/bin` is `/usr/bin` on 24.04, so curl was found and the script ran a real bootstrap into the scratch prefix (`HOME` untouched): uv 0.13.1 downloaded and checked, wheel built from the checkout, launcher created, stopped at the placeholder check with exit 1; no link, no server. The `build/` directory it created in the checkout was removed afterwards. | 1.3, 2.2, 8.1 |
| `python -m ligandry --prefix <scratch> install --profile starter --dry-run`, `--profile full --dry-run` | 1.1 (DynamicBind attempted; everything "ready"; nothing written) |
| `python -m ligandry --prefix <scratch> install --with seqkit -y`, then `status`, `doctor`, the journal, `state.json`, `durations.json`, the log | 1.4, 2.8, 2.11 |
| the same with `http_proxy`, `https_proxy`, `HTTPS_PROXY` at `http://127.0.0.1:9` | 1.5, 5 |
| `build_plan` on 20 synthetic hosts, `starter` and `docking` (Appendix B) | 3.1 |
| `python -m pytest -q` (whole suite) and the installer-related files alone; one traceback of `test_packaging.py` | 1.7, 2.14 |
| greps for callers of `build_plan`, `plan_text`, `TerminalRenderer`, `exit_code`, `summarize_journal`, `follow_journal`, `rebuild_reason`, `pending_recovery`, `VERIFIERS[`, `simulate`; `ls` of `ligandry/_testing/fixtures`, `apps/web/src/{features,routes}`, `apps/web/e2e/fixtures/hosts`, `ligandry/messages/`; `from ligandry.messages import load` | 1.1, 1.2, 1.8 |
| `git status`, `git diff` of `install.sh` and `pyproject.toml` during the research | the concurrent edits noted in the header |

## Appendix B. Reproducing the host simulation (no side effects)

The script used for 3.1 is at
`/tmp/claude-1000/-home-aleff-vs/c2d1587f-a3e1-4196-be25-81935aedc67c/scratchpad/sim/hosts_plan.py` (session
scratch, not part of the repository). Its core:

```python
# cd /home/aleff/vs/Ligandry && .venv/bin/python -I hosts_plan.py starter docking
import sys, tempfile; sys.path.insert(0, "/home/aleff/vs/Ligandry")
from pathlib import Path
from ligandry.components import Catalog
from ligandry.installer.plan import build_plan
from ligandry.installer.state import Prefix
from ligandry.system import GPU, SystemInfo

cat = Catalog.load()
host = SystemInfo(os="linux", distro="ubuntu", arch="x86_64", wsl=False, python="3.12.3", cpu_count=8,
                  gpus=[GPU("RTX 2080", 8192, "470.82", None)], tools={"curl": "/usr/bin/curl", "make": "/usr/bin/make", "g++": "/usr/bin/g++"},
                  distro_version="20.04", glibc="2.31", ram_mb=16000, ram_available_mb=14000, cpu_affinity=8,
                  nvidia_smi={"present": True, "ok": True, "returncode": 0, "stderr": "", "cuda_version": "11.4", "driver": "470.82"},
                  libs={"libgomp.so.1": "/lib/x", "libX11.so.6": "/lib/x", "libXext.so.6": "/lib/x", "libXrender.so.1": "/lib/x", "libOpenCL.so.1": None},
                  mounts={"prefix": {"fstype": "ext4", "free_mb": 400000}, "tmp": {"fstype": "ext4", "free_mb": 400000}})
with tempfile.TemporaryDirectory() as tmp:
    plan = build_plan(cat, host, Prefix(Path(tmp)), {"profile": "docking"})
for c in plan["components"]: print(c["id"], c["compatibility"]["status"], [s["title"] for s in c["steps"]])
for e in plan["excluded"]: print("excluded", e["id"], e["reason"])
for n in plan["needs_input"]: print("needs root", n["command"]["text"])
print(plan["can_start"], plan["states"], plan["totals"], plan["disk"])
```

The real simulator (`LIGANDRY_SIMULATE_HOST=HF08 ligandry serve`) needs `python -m ligandry._testing.make_fixtures`
first; it refuses to prepare `~/.ligandry` and must be pointed at a scratch `LIGANDRY_HOME`.

## Appendix C. Raw facts used above

- GNINA 1.3.3 binary: 2,056,131,000 bytes; sha256 `3340c1f49cd3c7c84d8699182a1c6af13c7fa2a22448d1204640446106f72172`
  (manifest and file agree) [V]; NEEDED and RPATH as in 2.15; highest `GLIBC_2.35`, `GLIBCXX_3.4.30` [V]; SASS sm_35
  to sm_90 plus sm_100/101/120 and PTX up to 120 [V-13].
- AutoDock-GPU v1.6 release assets: cuda12 x86_64 12,513,120 bytes (NEEDED `libcurand.so.10 libcudart.so.12
  libgomp.so.1`, `GLIBC_2.17`, RUNPATH `/opt/applications/cuda/12.4/lib64`, SASS sm_50 to sm_90, no PTX); OpenCL
  x86_64 11,495,720 bytes (`libOpenCL.so.1`, `GLIBC_2.14`); OpenCL aarch64 2,092,568 bytes (`libOpenCL.so.1`,
  `GLIBC_2.29`); cuda11 x86_64 11.6 MB (not in any manifest) [R manifest sizes; V-13 ELF].
- Local AutoDock-GPU build: 531,256 bytes, NEEDED `libcudart.so.12 libgomp.so.1 libstdc++ libm libgcc_s libc`,
  RUNPATH `/home/aleff/.ligandry/envs/autodock-gpu-build/targets/x86_64-linux/lib`, `GLIBC_2.38` [V], one cubin
  sm_120 [V-13].
- `nvidia-smi` banner on this host: `NVIDIA-SMI 590.63 Driver Version: 592.02 CUDA Version: 13.1` [V]; cudart
  probe: driver 13.1, runtime 12.9, cc 12.0, 6999 of 8150 MiB free [V].
- uv and micromamba pins and sizes: 2.10 [R `download.py`].
- The install-time retry arithmetic: Downloader `attempts = 5`, `RETRY_DELAYS = (1, 2, 4, 8, 15)`, `timeout = 30`,
  `stall_timeout = 45`; engine retries `attempt < 3` with the same delay table [R]; observed 15 attempts in 47 s [V].
