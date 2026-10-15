# Install map: how Ligandry installs today, where it breaks, what it must do instead

Research notes for the people who will design the GUI installer and harden the installer behind it.
Nothing in the repository was changed to produce this file. Written 2026-10-13 against the uncommitted
working tree of `/home/aleff/vs/Ligandry` (git HEAD 687c01a plus the owner's pending changes).
Scope: Ubuntu 20.04 / 22.04 / 24.04 and WSL2 on Ubuntu, x86_64 and aarch64. The product name is Ligandry.

Sibling notes: `api-map.md` (HTTP API; it independently found the same launcher defects as section 1.1),
`vsui-audit.md`, `flexibility.md`.

## 0. How to read the evidence tags

Every factual claim carries one tag. Do not treat an `[I]` as a fact.

| Tag | Meaning |
|---|---|
| **[V]** | Verified by running something on this machine (WSL2, Ubuntu 24.04.1, RTX 5070 Laptop, driver 592.02, no root, `sudo -n` fails). The probe is named or listed in Appendix A. |
| **[V-sim]** | Verified by running the real resolver (`Catalog.resolve`, `rate`, `step_applies`) on a synthetic `SystemInfo`. The code's decision is real; the host is imagined. Nothing was installed. |
| **[R]** | Read from the code or manifests (file and line given). Not executed. |
| **[I]** | Inferred: upstream documentation or general knowledge, or an extrapolation. Could not be tested here. Treat as a hypothesis to check before hard-coding. |

Everything that ran used a temporary prefix or a scratch directory. `~/.ligandry` was only read.
The repo's tests that were run (installer, components, system, runtime: 34 tests) pass **[V]**.

---

## 1. What matters most (read this first)

### 1.1 The documented install path does not produce a runnable GUI **[V]**

`./install.sh` creates `<prefix>/envs/launcher` containing only the `ligandry` package and `tomli`.
Running `<prefix>/bin/ligandry serve` from that launcher crashes with `ModuleNotFoundError: No module named 'uvicorn'`.
The `core` component installs fastapi and uvicorn into a different env (`envs/core`) that does not contain `ligandry`.
In addition, the wheel that `install.sh` builds has no `ligandry/web/` at all (`pyproject.toml` package-data lists only
`components/*.toml`; the installed launcher has no `web` directory). So after a "successful" install on a fresh machine
there is no way to open the interface. On this host nothing ever noticed, because the owner runs from the repo `.venv`
(Python 3.14.6) and `~/.ligandry/envs/launcher` does not exist **[V]**. Also `$PREFIX/bin` is not put on `PATH`; install.sh only
prints a sentence asking the user to do it **[R install.sh:28]**.

### 1.2 `install.sh` is not a bootstrap script

- It needs a source checkout next to it (`SRC="$(cd "$(dirname "$0")" && pwd)"`, then `uv pip install "$SRC"`) **[R]**, so there is no one-line
  `curl ... | sh` install, although docs/PLAN.md promises one.
- Building the wheel writes `build/` and `ligandry.egg-info/` into the source tree **[V]**; a read-only checkout fails.
- A failed download is masked: `curl ... | sh` has no `pipefail` in dash, so the pipeline exits 0 with empty input **[V]**; the user then sees
  `install.sh: 24: <prefix>/bin/uv: not found` and exit 127, not "cannot reach astral.sh" **[V]**.
- With neither curl nor wget the output is `wget: not found` then `sh: not found`, exit 127 **[V]**. There is no Python fallback.

### 1.3 Detection is advisory and installation ignores it

`rate()` produces ok / caveats / unavailable, but `install()` never consults it. Planning GNINA (x86_64 only) on an aarch64
host proceeds to "Resolving latest release of gnina/gnina" **[V-sim]**, and by the code (one matching asset, no `when` on the step, no platform check in `install()`) would download the x86_64 binary and mark it installed **[R]**.
Nothing checks free disk, RAM, glibc, driver version, or the presence of git, make, gcc, curl or conda **[R, grep]**.
The ratings also lie in places: `dynamicbind` is rated "ok" on a Blackwell host although its own note says its torch 2.0 / cu117
stack predates the newest architectures (that note only shows when the GPU is missing) **[V-sim]**; `vina-gpu` says "NVIDIA WSL2 drivers expose CUDA only" on native Ubuntu hosts **[V-sim]**.

### 1.4 Failures are late, uneven and often tracebacks

- One failing component aborts the whole plan. The `docking` profile on a host without conda (dry run, with the conda finder patched to return nothing) reaches `core`,
  `rdkit-meeko`, dies at `openbabel`, and never attempts `autodock-gpu, autogrid4, vina-gpu, cuda-runtime, gnina` **[V]**.
- Only `InstallError` is caught by the CLI. A missing `git` or `make` raises `FileNotFoundError`; an unreachable network raises
  `urllib.error.URLError`; both end as a Python traceback (the rollback still runs first) **[V]**.
- A truncated `state.json` makes `ligandry status` (and every other command that reads state) crash with `JSONDecodeError` **[V]**.
  `write_state` is a plain `write_text` (truncate then write), so a kill or a full disk at the wrong moment can produce exactly that **[R installer.py:77-79]**.

### 1.5 No progress, no cancel, no log, no integrity check

Subprocess output is captured and thrown away on success; only the last 15 lines survive a failure **[R installer.py:143-152]**.
`download` and `github_release` use `urlretrieve` / `urlopen` with no timeout, no progress, no resume, no checksum, no retry **[R, grep]**.
On this very machine, within the same hour, GitHub-hosted downloads delivered 39 MB in 43 s and then 18 MB at 60 KB/s (5 min) **[V]**; at 60 KB/s the
2 GB GNINA download is about 9 hours with a silent terminal. There is no way for a GUI to cancel a running step **[R]**.

### 1.6 Compatibility gates that must exist but do not

- **glibc**: the GNINA release binary needs `GLIBC_2.35` and `GLIBCXX_3.4.30` **[V, ELF symbol versions]**. Ubuntu 20.04 has glibc 2.31, so GNINA
  can never start there; the installer would still download 2 GB and mark it installed, and `ligandry doctor` would print a green check
  (section 1.7).
- **NVIDIA driver version**: no code compares the driver with what the CUDA 12 wheels and binaries need **[R, grep]**. The only start-up probe is
  `<engine> --version`; `doctor` printed green for both engines **[V]**, and nothing in the probe initialises CUDA **[R]**, so a too-old driver would
  probably not be caught (not tested on an old driver **[I]**).
- **Python version per Ubuntu release**: `venv` steps without `python =` use whatever `python3` uv finds (3.12.3 here **[V]**, 3.8 on 20.04, 3.10 on
  22.04 **[I]**). Latest `numpy`/`scipy` require Python 3.12 or newer and `pandas` 3.11 or newer **[V, PyPI metadata]**, so the same manifest resolves
  different package sets per distro.
- **Unpinned torch**: `s4pred` (`torch`) and `boltz2` (`boltz[cuda]`, `torch>=2.2`) resolve whatever PyPI serves today. Today PyPI torch 2.14.1 depends on
  `nvidia-*-cu13` wheels (CUDA 13), about 555 MB of torch plus about 1.5 GB of NVIDIA libraries, while `s4pred` declares 450 MB **[V, PyPI metadata]**.

### 1.7 The health probe calls a glibc failure healthy **[V]**

`runtime.probe()` only recognises `error while loading shared libraries: X`. A message such as
`./gnina: /lib/x86_64-linux-gnu/libc.so.6: version 'GLIBC_2.34' not found` yields `Health(ok=True, version="<that error text>")`.
`doctor` would print `engine gnina  (<error text>)` under a check mark. Separately, `doctor` checks only that `<prefix>/components/<id>` exists:
a temp prefix with empty component directories and no envs at all reported `openbabel` and `rdkit-meeko` as healthy **[V]**. The manifest field `check`
is parsed but never executed and no manifest defines it **[V, grep]**.

### 1.8 Declared sizes are unreliable; there is no disk check

| Component | Declared (MB) | Measured on this host |
|---|---|---|
| `autodock-gpu` (Blackwell source build) | 15 | 69 MB component plus a 1.5 GB conda build env that must stay (the binary's RUNPATH points into it) **[V]** |
| `openbabel` | 200 | 349 MB **[V]** (conda dry-run: 51 packages, 91 MB download **[V]**) |
| `s4pred` | 450 | torch alone is about 2 GB to download today **[V, PyPI]** |
| `core` / `rdkit-meeko` / `cuda-runtime` / `gnina` | 120 / 450 / 3500 / 1960 | 133 MB / 371 MB / 3.6 GB / 2.0 GB **[V]** |

The plan prints the sum of declared sizes only **[R cli.py:96]**.

### 1.9 What is verified feasible without root (building blocks for the bootstrap) **[V]**

- A single-file `micromamba` 2.9.0 binary (18.3 MB, needs glibc 2.17 or newer) can be dropped into the prefix and created a conda-forge-only env
  for `autogrid` in 23 s with no conda on the machine, using `--override-channels -c conda-forge`.
- `micromamba create --dry-run --json` lists every package with its download `size` (openbabel: 51 packages, 91 MB). Real conda's JSON dry-run has no sizes.
- `conda-forge ocl-icd + pocl` creates a user-space OpenCL loader plus CPU device (517 MB, 4 min 29 s on this network); the AutoDock-GPU OpenCL
  release binary's loader dependencies all resolve with `LD_LIBRARY_PATH=<env>/lib` (loader-level only; no docking was run).
- A 10-line `ctypes` call into `libcudart.so.12` from the `cuda-runtime` wheel reports: driver CUDA version (13.1), runtime version (12.9),
  device count, compute capability (12.0) and free VRAM (6999 of 8150 MiB). That is a PATH-independent GPU probe and the right "driver too old" test.
- GitHub release assets expose `digest: sha256:...`; the installed GNINA binary matches it exactly. uv publishes a `.sha256` file next to its x86_64 asset (musl and aarch64 assets exist; their `.sha256` files were not checked).
- `uv python` can fetch managed Pythons (offline mode says so explicitly), and `uv` offers `--offline`, `--find-links`, `--no-index`, `--default-index`, `--native-tls`, `--link-mode`.

### 1.10 The prefix is both software and user data

`get_home()` is the install prefix (`components/`, `envs/`, `bin/`, `state.json`) and also holds `ligandry.db`, `libraries/`, `runs/<id>/` and
`cache/grids/` **[R api/runs.py:34,93-100; api/libraries.py:27; prep/stage.py:107; consistent with api-map.md]**. Wiping or "repairing" the prefix can destroy campaigns;
relocating it breaks the locally built AutoDock-GPU (absolute RUNPATH into `<prefix>/envs/autodock-gpu-build/...`, and SASS for sm_120 only) **[V, readelf and cubin scan]**.
Package caches sit outside the prefix: uv 4.1 GB, pip 2.7 GB, conda `pkgs` 3.8 GB on this host **[V]**.

### 1.11 What PLAN.md promises and the code does not have

`bundle`, `install --offline`, `--from components.lock`, `update`, `doctor` that repairs, a Setup Wizard / Component Manager in the web UI, one-line
bootstrap, container images, checksums **[R docs/PLAN.md section 3 vs cli.py subcommands: detect, list, install, uninstall, status, doctor, serve]**.
`ligandry/api/install.py` is an empty router **[V]**; there are no install endpoints.

### 1.12 Other facts worth knowing early

- DynamicBind's last step downloads weights from Zenodo. During this research `zenodo.org` timed out (20 s), then returned HTTP 504 on both the API URL and the record page **[V]**.
  Rollback after a late failure deletes about 8 GB of finished work; there is no resume **[R]**.
- `detect()` records `distro = "ubuntu"` but never the version (`VERSION_ID` is not read), so the code cannot tell 20.04 from 24.04 **[R system.py:100-105, V detect --json]**.
- `GNINA` needs `cuda-runtime` (3.5 GB) just to start, because its NEEDED list includes `libcudnn.so.9`, `libcudart.so.12`, `libcusparse.so.12`, `libcufft.so.11`, `libcublas.so.12`, `libcublasLt.so.12`, `libcusolver.so.11` **[V]**.
  On a host with no NVIDIA GPU the plan still pulls those 3.5 GB **[V-sim D, E]**.
- Installing `sample-data` or any `backend-*` component runs zero steps; it only writes a state entry **[V-sim]**.

---

## 2. How installation works today

### 2.1 Pieces

| Piece | File | Role |
|---|---|---|
| Bootstrap | `install.sh` (29 lines, POSIX sh) | fetch uv, make launcher venv, `exec ligandry install "$@"` |
| CLI | `ligandry/cli.py` | `detect`, `list`, `install`, `uninstall`, `status`, `doctor`, `serve`; global `--prefix` |
| Runner | `ligandry/installer.py` (335 lines) | `Prefix`, `ensure_uv`, `run_step`, `install`, `uninstall`, rollback |
| Detection | `ligandry/system.py` (166 lines) | `detect()` returns `SystemInfo`; capability tokens |
| Catalog | `ligandry/components.py` (141 lines) | `Component`, `Catalog.resolve`, `rate()`, `PROFILES` |
| Manifests | `ligandry/components/*.toml` (16 files) | what to install, per host variant |
| Health | `ligandry/runtime.py` | `probe()` (can the binary start), CUDA lib path helpers |
| API | `ligandry/api/app.py` | `GET /api/system`, `GET /api/components` only; `api/install.py` is an empty stub **[V]** |

### 2.2 `install.sh` step by step

1. `PREFIX=${LIGANDRY_HOME:-$HOME/.ligandry}`; `mkdir -p $PREFIX/bin`; `SRC` = directory of the script.
2. uv: `command -v uv`, else `$PREFIX/bin/uv`, else `curl -LsSf https://astral.sh/uv/install.sh` piped into `sh` with `UV_INSTALL_DIR=$PREFIX/bin UV_NO_MODIFY_PATH=1`
   (wget as the alternative fetcher). The script redirects to `releases.astral.sh` and installs `uv` and `uvx` **[V]**.
3. `uv venv --allow-existing --python 3.12 $PREFIX/envs/launcher`; `uv pip install --quiet --python <launcher python> $SRC`; symlink `$PREFIX/bin/ligandry`.
4. `exec $PREFIX/bin/ligandry --prefix $PREFIX install "$@"`.

Measured with an empty temp prefix on this host **[V]**: uv fetch 43 s (39 MB), launcher venv 0.04 s (reused the system Python 3.12.3, which has no `ensurepip`;
`python3 -m venv` itself fails here with the "install python3-venv" message, uv does not care), source install 2.3 s; resulting prefix 39 MB; total wall time 85 s.

### 2.3 `ligandry install` (cli.py:81-111)

1. `detect()`; selection = `--profile` + every `--with a,b` (repeatable) minus `--without`. If nothing is selected: interactive text picker when stdin is a TTY, otherwise exit 2
   ("Nothing selected"). If everything is excluded the list silently becomes `["core"]`.
2. `catalog.resolve(selected, caps)`: dependencies first, in selection order, conditional dependencies from host capabilities.
3. Prints the plan: one line per component with the rating icon and reasons, and the sum of declared `size_mb`.
4. `Proceed? [Y/n]` only if stdin is a TTY and neither `--yes` nor `--dry-run` was given. (A GUI-spawned process has no TTY, so it never gets the prompt.)
5. `install()`; only `InstallError` is caught (prints "Install failed: ..." and returns 1). Everything else is a traceback.

### 2.4 `install()` (installer.py:291-321)

For each resolved component: skip if its id is in `state.json` (never skipped in dry-run); log `[install] id — name`; run every step whose `when`/`unless` pass;
on any `BaseException` (including Ctrl-C) log `[rollback]`, delete the component directory and every env it owns (`component_paths`: env dirs named by `name =` fields and `{env:x}` tokens), re-raise.
On success write `state[id] = {name, group}` (the whole file, non-atomically). There is no post-install verification, no lock, no journal, no timing.

Placeholders available in step arguments **[R installer.py:126-140]**: `{prefix}`, `{component_dir}`, `{env_dir}`, `{env:<name>}`, `{python}` (the interpreter running the installer; used only by tests), `{cuda_targets}` (e.g. `120`, or `86 120` for mixed GPUs), `{cpus}` (`os.cpu_count()`).

### 2.5 Prefix layout (observed in `~/.ligandry`, read-only) **[V]**

```
~/.ligandry/                          7.9 GB in total
  bin/uv                              39 MB (uvx and the ligandry symlink exist only when install.sh was used; not on this host)
  envs/core                           133 MB   venv: fastapi, uvicorn, pydantic, numpy, pandas  (no ligandry package inside)
  envs/rdkit-meeko                    371 MB   venv: rdkit, meeko, gemmi, scipy, numpy (+ PDB2PQR)
  envs/openbabel, envs/autogrid4      349 MB, 28 MB   conda envs (conda-forge)
  envs/cuda-runtime                   3.6 GB   venv with NVIDIA cu12 wheels (cudart resolved to 12.9)
  envs/autodock-gpu-build             1.5 GB   conda env used to compile AutoDock-GPU for sm_120; must stay (RUNPATH)
  components/gnina/gnina              2.0 GB   single release binary
  components/autodock-gpu/            69 MB    autodock_gpu (built here) and src/
  state.json                          {"<id>": {"name": ..., "group": ...}}  and nothing else
  cache/grids/                        written by campaigns (user data)
  (ligandry.db, libraries/, runs/     appear here once `serve` or a campaign has run)
```

### 2.6 What `detect()` sees and what it does not

Capability tokens produced **[R system.py:44-67]**: `os:<os>`, `arch:<arch>`, `gpu:nvidia`, `gpu:cc<M.m>` (per GPU), `gpu:blackwell` (any GPU with compute-capability major 10 or higher),
`cuda-toolkit` (nvcc on PATH; no manifest uses it), `opencl`, then `conda`, `mamba`, `micromamba`, `docker`, `apptainer`, `singularity`, `git`, `make`, `gcc`, `sbatch`, `ssh`,
derived `conda-like` and `hpc-container`. GPU data comes only from `nvidia-smi --query-gpu=name,memory.total,driver_version,compute_cap` (with a fallback query without `compute_cap` for old drivers), 8 s timeout.
`opencl` is true when `clinfo -l` prints something or `/etc/OpenCL/vendors` is a non-empty directory.

Real output on this host **[V]**:

```
$ ligandry detect
OS: linux (ubuntu) [WSL2]  arch: x86_64  CPUs: 24  python: 3.14.6
GPU: NVIDIA GeForce RTX 5070 Laptop GPU  8151 MB  driver 592.02
Tools: conda, gcc, git, make, node, npm, ssh
$ ligandry detect --json   -> capabilities: arch:x86_64, conda, conda-like, gcc, git, gpu:blackwell, gpu:cc12.0, gpu:nvidia, make, os:linux, ssh
                              (GPU compute_cap 12.0 appears only in the JSON, not in the human output)
```

**Not detected at all [R, grep]**: Ubuntu `VERSION_ID`; glibc version; kernel; WSL1 versus WSL2 (`"microsoft" in platform.release().lower()` is true for both); a `wsl` capability token (the flag exists, no token);
RAM and swap; free disk; filesystem of the prefix (ext4 here **[V]**; `/mnt/c` is not detected); `curl`, `wget`, `tcsh`; whether `libOpenCL.so.1` exists (only ICD directory presence); whether ICD files point at real libraries;
the driver's CUDA version (the `nvidia-smi` banner says `CUDA Version: 13.1` here **[V]**, not parsed); free VRAM; Python interpreters other than the running one; proxies; reachability; sudo; user namespaces; PATH sanity.
`nvidia-smi` that exists but fails (typical after an apt driver upgrade without reboot: "Driver/library version mismatch") returns `None` from `_run`, stderr is dropped, and the host is treated as having no GPU **[R system.py:85-90,112-127]**.
`cpu_count` is `os.cpu_count()` (host CPUs, not cgroup quota or affinity), used for `make -j{cpus}` **[R]**. `detect()` takes about 0.1 to 0.2 s **[V]**.

### 2.7 Catalog (16 components)

| id | group | declared MB | requires (+ conditional) | platform / needs (advisory) | install steps (in order; conditions in brackets) | external hosts | host prerequisites beyond uv |
|---|---|---|---|---|---|---|---|
| `core` | core | 120 | | | venv: fastapi, uvicorn[standard], pydantic, python-multipart, numpy, pandas | PyPI | none; does **not** contain `ligandry` or the web UI **[V]** |
| `rdkit-meeko` | prep | 450 | core | | venv: rdkit, meeko, gemmi, scipy, numpy | PyPI | system libs: libX11, libXext, libXrender (+ libxcb, libXau, libXdmcp, libbsd, libmd, libexpat, zlib) **[V]** |
| `openbabel` | prep | 200 | core | needs conda-like | conda_env: openbabel | conda-forge | conda-like |
| `autogrid4` | prep | 60 | core | os linux/macos; needs conda-like | conda_env: autogrid | conda-forge | conda-like |
| `autodock-gpu` | engine | 15 | core; cuda-runtime when `gpu:nvidia` and not `gpu:blackwell` | os linux; needs gpu:nvidia | (a) github_release cuda12 asset [x86_64, nvidia, not blackwell]; (b) github_release OpenCL x64 asset [x86_64, no nvidia]; (c) github_release OpenCL aarch64 asset [aarch64]; (d) Blackwell, x86_64 only: conda_env `build` (cuda-version 12.9, cuda-nvcc, cuda-cudart-dev, cuda-driver-dev, libcurand-dev), git clone tag v1.6, run `make DEVICE=CUDA NUMWI=128 TARGETS=<cc> -j<cpus>` with `PATH={env:build}/bin:/usr/local/bin:/usr/bin:/bin`, copy binary | GitHub (API, releases, repo) , conda-forge | variants a-c: `libgomp1`; (b),(c): `libOpenCL.so.1` and an ICD; (d): conda-like, git, make, a system `g++` (nvcc host compiler, taken from `/usr/bin`) **[V ELF for libs; R for the rest]** |
| `vina-gpu` | engine | 900 | core | os linux; needs conda-like, opencl | conda_env (cxx-compiler, make, ocl-icd, opencl-headers), git clone (no ref), download Boost 1.84 tarball, `bootstrap.sh`, `b2 stage ... -j4`, `make source` | conda-forge, GitHub, archives.boost.io | conda-like, git, an OpenCL runtime to run; never exercised on this host |
| `gnina` | engine | 1960 | core, cuda-runtime | os linux, arch x86_64; needs gpu:nvidia | github_release `gnina*` (single asset `gnina.cuda12.8.static`, 1960.9 MB) | GitHub | glibc 2.35+, GLIBCXX_3.4.30 **[V ELF]** |
| `cuda-runtime` | runtime | 3500 | core | os linux; needs gpu:nvidia | venv: nvidia-cuda-runtime/cublas/cufft/curand/cusparse/cusolver/cudnn, all `-cu12` with bounds (cudnn wheel alone is 766 MB **[V PyPI]**) | PyPI | NVIDIA driver recent enough for CUDA 12.8+ **[I]** |
| `boltz2` | engine | 6000 | core | needs gpu:nvidia | venv (Python 3.12 pinned; boltz needs below 3.13 **[V PyPI]**): `boltz[cuda]` | PyPI; weights come from Hugging Face at first run **[I]**; `huggingface.co` is reachable **[V]** | CUDA GPU; torch pulled today is CUDA 13 build **[V PyPI]** while the `cuda` extra pulls cu12 cuequivariance **[V PyPI]** |
| `dynamicbind` | engine | 9000 | core | os linux; needs conda-like, gpu:nvidia | git clone (no ref), conda_env from the repo's `environment.yml`, conda_env `relax` (python 3.8, openmm, ambertools=22, ...), download `workdir.zip` from Zenodo (checkpoints) | GitHub, conda-forge, Zenodo (504 during test **[V]**) | conda-like, git |
| `s4pred` | prep | 450 | core | | git clone (no ref), venv: torch, numpy | GitHub, PyPI | git |
| `seqkit` | prep | 20 | core | os linux | github_release by arch (amd64 or arm64), extract; nothing adds it to PATH | GitHub | none |
| `sample-data` | extra | 40 | core | | **no steps** | | |
| `backend-ssh`, `backend-slurm`, `backend-container` | backend | 1 each | core | needs ssh / sbatch / apptainer-or-singularity | **no steps** (markers) | | |

Profiles **[R components.py:19-27]**: `minimal` = core; `docking` = core, rdkit-meeko, openbabel, autodock-gpu, autogrid4, vina-gpu, gnina; `full` = 15 entries (all engines, prep, backends, sample-data); `hpc-worker` = 9 entries.
Resolved with host capabilities, declared totals are 7205 MB for `docking` and 22718 MB for `full` **[V-sim]**.
The `docking` profile contains `vina-gpu` (900 MB source build that needs OpenCL) which this NVIDIA-only host cannot run; it is rated "caveats" and would be built anyway **[V-sim A]**.

Conditional logic is expressed with `when` / `unless` token lists on steps and `[[dependency]]` tables **[R]**. Step types used by manifests: conda_env 6, github_release 6, venv 5, git 4, run 4, download 2, copy 1;
`copy_bundled` exists in the runner but no manifest uses it **[V grep]**; `[uninstall]` steps and `check` appear in no manifest **[V grep]**.

### 2.8 Step types (runner behaviour)

| Type | What it executes | Notes |
|---|---|---|
| `venv` | `uv venv --allow-existing <env> [--python P]`, then `uv pip install --python <env>/bin/python [--index-url] pkgs` | `ensure_uv`: any `uv` on PATH is accepted (any version), else `<prefix>/bin/uv`, else downloads `releases/latest/download/uv-<triple>.tar.gz` with `urlretrieve`, no checksum. Only 1 of the 5 venv steps pins a Python (`boltz2`: 3.12) **[R, grep]**; the others take whatever uv finds. |
| `conda_env` | `<tool> create -y -p <env> -c conda-forge [python=X] pkgs`, or `env create -f` / `micromamba create -f`; optional `pip_packages` via the env's `python -m pip` | tool = first of mamba, micromamba, conda on PATH, else `CONDA_EXE`/`MAMBA_EXE`, else a list of home directories (`anaconda3`, `miniconda3`, `miniforge3`, `mambaforge`, `micromamba`, `.conda`) and `/opt/conda` **[R]**. No `--override-channels`, no `--json`/`--quiet`; the user's `.condarc` is merged in. Missing tool: `InstallError("conda/mamba/micromamba is required for this component")`, raised even in dry-run **[V]**. |
| `download` | `urllib.request.urlretrieve(url, dest/name)`, optional zip or tar extraction, then deletes the archive | tar extraction uses `filter="data"` only on Python 3.12+; older Pythons extract unfiltered **[R]**. |
| `git` | `git clone --depth 1 [--branch ref] url dest`, or `git pull --ff-only` if `dest` exists | 3 of 4 clones have no `ref` (s4pred, dynamicbind, vina-gpu). Only AutoDock-GPU is pinned (`v1.6`). |
| `github_release` | unauthenticated `GET api.github.com/repos/<repo>/releases/latest`, first asset matching the glob, `urlretrieve`, chmod +x or extract | rate limit is 60 requests per hour per IP **[V /rate_limit]**; asset order decides the match; `latest` is unpinned for gnina, seqkit and the AutoDock-GPU assets; GitHub provides each asset's `digest` **[V]** but it is unused. |
| `run` | `subprocess.run(cmd, cwd, env, capture_output=True)`; argument list, never a shell string | no timeout, no streaming, not cancellable; `FileNotFoundError` if the executable is missing **[V]**. |
| `copy`, `copy_bundled` | file or tree copy; optional chmod | trivial. |

### 2.9 State, rollback, uninstall, status, doctor

- `state.json`: id to `{name, group}`; no version, no source URL, no checksum, no timestamp, no host fingerprint, no prefix path.
- Rollback: whole component directory plus its envs, per component. Earlier components of the same plan stay installed **[R, and tests/test_installer.py]**. Package caches are untouched.
- `uninstall`: refuses if an installed component requires it (unless `--force`), runs `uninstall` steps (none exist), deletes dirs and state entry. Leaves uv, pip and conda caches.
- `status`: lists state keys. `doctor`: for each state key checks only that `components/<id>` exists **[V]**, then for each registered engine whose component is installed runs `engine.health()` = start the binary with `--version` (or the equivalent) under the engine's environment (`LD_LIBRARY_PATH` pointing at the cuda-runtime wheels).
  On this host: all green, `AutoDock-GPU version: v1.6`, `gnina v1.3.3 master:6fe1ce2 Built Jun 30 2026.` **[V]**.

### 2.10 What `ligandry list` says on this host (condensed) **[V]**

```
[ ] ! backend-container   [ ] ! backend-slurm   [ ] ✓ backend-ssh   [x] ✓ core
[x] ! autodock-gpu  (Blackwell: built from source, about 1.5 GB of compiler env, needs conda)
[ ] ✓ boltz2   [ ] ✓ dynamicbind   [x] ✓ gnina
[ ] ! vina-gpu (no OpenCL runtime; "NVIDIA WSL2 drivers expose CUDA only")
[ ] ✓ sample-data   [x] ✓ autogrid4   [x] ✓ openbabel   [x] ✓ rdkit-meeko   [ ] ✓ s4pred   [ ] ✓ seqkit   [x] ✓ cuda-runtime
```

Note that the installed and working `autodock-gpu` is rated "caveats" because informational text lives in the same list as warnings (api-map.md makes the same point).

### 2.11 Network hosts the installer talks to (reachability measured 2026-10-13 from this host) **[V]**

`astral.sh` and `releases.astral.sh` (uv installer), `github.com` and `release-assets.githubusercontent.com` (uv, micromamba, GNINA, AutoDock-GPU, seqkit, clones), `api.github.com`, `pypi.org`, `files.pythonhosted.org`,
`conda.anaconda.org` (conda-forge), `repo.anaconda.com` (only when `defaults` is in the user's channels), `archives.boost.io`, `zenodo.org` (**504 / timeout**), `huggingface.co`, `download.pytorch.org` (if a pinned torch index is introduced),
`micro.mamba.pm` (answers 405 to HEAD; use the GitHub single-binary release instead). All the others were reachable within 0.2 to 5 s (HTTP 200; 404 for the bare `files.pythonhosted.org` root; 405 to HEAD on two endpoints).

---

## 3. Compatibility matrix

### 3.1 What the code selects for imagined hosts **[V-sim]**

Synthetic `SystemInfo` objects run through the real `resolve`, `rate` and `step_applies`; profile `docking` unless stated. "First hard failure" is what the first real run would hit, derived from the step list and the verified failure behaviour in section 5.

| # | Host | Tokens that matter | AutoDock-GPU step chosen | GNINA / cuda-runtime | First hard failure today |
|---|---|---|---|---|---|
| A | 24.04 WSL2, RTX 5070 (cc 12.0, drv 592), conda | gpu:blackwell, gpu:cc12.0, conda-like | source build: conda_env `build`, git, make, copy (`TARGETS=120`) | gnina + cuda-runtime (hard require) | none for the installed parts **[V real]**; `vina-gpu` (rated caveats) is also planned and was never exercised |
| B | 22.04 native, RTX 3090 (8.6, drv 550), conda | gpu:cc8.6 | release `..._cuda12_128wi` + cuda-runtime dependency | yes / yes | none expected **[I]** |
| C | 20.04 native, RTX 2080 (7.5), driver 470 (no `compute_cap` query), no conda | gpu:nvidia only | release cuda12 | planned; **cannot start on 20.04 (glibc 2.31)** | `openbabel` (no conda): aborts, 5 components never attempted **[V]** |
| D | 22.04 no GPU, no conda | none | release OpenCL x64 | gnina and **3.5 GB cuda-runtime still planned** | `openbabel` abort |
| E | 22.04 AMD GPU with OpenCL (clinfo platform), conda | opencl, conda-like | release OpenCL x64 (rated ok) | gnina + cuda-runtime planned; vina-gpu rated ok | none until runtime: `libOpenCL.so.1` needed, ICD must be valid |
| F | 24.04 aarch64, no GPU, no conda | arch:aarch64 | release `linux_aarch64_ocl` | `gnina` rated unavailable but **still in the plan** **[V]** | `openbabel` abort |
| G | 22.04 aarch64 + A100 (8.0) sbsa, conda | arch:aarch64, gpu:nvidia | the **OpenCL** aarch64 asset (not CUDA) rated ok | gnina unavailable but planned; cuda-runtime pulled (3.5 GB, unused) | none at install; x86_64 gnina binary downloaded onto aarch64 |
| H | 22.04 container, no git/curl/gcc/make/conda, RTX 4090 | gpu:cc8.9 | release cuda12 | yes / yes | install.sh dies at fetching uv (no curl, no wget) **[V]** |
| I | 22.04 Pascal GTX 1080 (6.1), conda | gpu:cc6.1 | release cuda12 | yes / yes | none expected; see 3.2 row 13 |
| J | 24.04 B200 (10.0), micromamba | gpu:blackwell | source build, `TARGETS=100` | yes / yes | none expected **[I]** |
| K | 24.04 mixed RTX 3090 + RTX 5090, conda | gpu:blackwell, cc8.6, cc12.0 | source build, `TARGETS="86 120"` | yes / yes | multi-target build never tried **[I]** |

### 3.2 Configuration by configuration: today versus what the installer must do

Columns: what happens today, with evidence; what the installer (and its GUI) must do instead.

#### Ubuntu release

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 1 | **24.04** (glibc 2.39, system Python 3.12.3, gcc 13) | The reference host (as WSL2). All installed components work **[V]**. `python3-venv` is not installed and not needed **[V]**. | Baseline. Record `VERSION_ID`. |
| 2 | **22.04** (glibc 2.35, Python 3.10, gcc 11 **[I]**) | GNINA's floor is exactly glibc 2.35 **[V ELF]**, so it should load. Unpinned `venv` steps inherit Python 3.10, so `numpy`/`scipy` (3.12+) and `pandas` (3.11+) resolve to older releases than on 24.04 **[V PyPI + I]**. | Pin `python = "3.12"` on every venv step and let uv fetch a managed Python when the system one differs. Add per-component `min_glibc` to manifests and check it. |
| 3 | **20.04** (glibc 2.31, Python 3.8, standard support ended May 2025 **[I]**) | GNINA is downloaded (2 GB), marked installed and cannot start: needs `GLIBC_2.35` and `GLIBCXX_3.4.30` **[V ELF]**; `doctor` prints success with the loader error as the "version" **[V probe]**. AutoDock-GPU release binaries are fine (glibc 2.17 for CUDA builds, 2.14 OpenCL x64, 2.29 OpenCL aarch64 **[V ELF]**). The 3.8 system Python would be picked for unpinned venvs **[I]**. | Refuse GNINA with "needs glibc 2.35 or newer, this system has 2.31" and offer: remote GPU backend, container backend, or a documented source build (unverified). Mark 20.04 "supported with limits". |
| 4 | **Newer than 24.04** (26.04: Python 3.14, gcc 15 **[I]**) | Unpinned venvs would use Python 3.14 (boltz2 is pinned to 3.12 **[V PyPI]** because boltz needs below 3.13); the Blackwell build uses the system `g++` as nvcc host compiler and CUDA 12.9 supports only older GCC **[I]**. The repo's own dev `.venv` is already Python 3.14.6 **[V]**. | Pin Python; use conda-forge compilers (`gxx_linux-64`, `make`) and pass `-ccbin` for nvcc so the system toolchain version is irrelevant **[I]**. |

#### WSL

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 5 | **WSL2 + Windows NVIDIA driver** (this host) | Works. `nvidia-smi` is at `/usr/lib/wsl/lib` and on PATH; `libcuda.so.1` comes from `/usr/lib/wsl/lib`; no OpenCL anywhere **[V]**. | Add a `wsl` capability token. Say "the GPU driver lives in Windows; do not install a Linux NVIDIA driver here **[I]**". Read the driver's CUDA version (13.1 here) and compare. Check prefix filesystem (see 33) and that WSL has enough RAM for builds (20 GB here **[V]**). |
| 6 | **WSL2 without GPU passthrough** (old Windows driver, no NVIDIA) | `nvidia-smi` missing or failing, so "no GPU"; installs the OpenCL AutoDock-GPU asset, which cannot start without `libOpenCL.so.1` **[V loader listing]**. | Distinguish "nvidia-smi absent" from "nvidia-smi present but failing" and show its stderr. Suggest updating the Windows driver and `wsl --update` **[I]**. |
| 7 | **WSL1** | `wsl=True` (kernel string contains "Microsoft") but no CUDA is possible; treated like a normal Linux **[R]**. | Detect WSL version (`uname -r` suffix `WSL2`, `/proc/sys/fs/binfmt_misc/WSLInterop`, `WSL_INTEROP`). Refuse GPU components on WSL1 and recommend WSL2. |
| 8 | **WSL2 mirrored/NAT networking, VPN DNS problems** | Surfaces as the network failures in rows 41 to 46. | Run the connectivity test (section 6.2, P08) before the plan is accepted. |

#### NVIDIA GPU and driver

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 9 | New driver, Turing to Hopper/Ada (cc 7.5 to 9.0), x86_64, native | Designed path: release cuda12 AutoDock-GPU + cuda-runtime + GNINA **[R]**. Not run natively here. The cuda12 release binary carries SASS for sm_50 to sm_90 (50, 52, 53, 60, 61, 62, 70, 72, 75, 80, 86, 87, 89, 90) and no PTX **[V cubin scan]**. | Keep. After install run the cudart probe (device count, cc, free VRAM) and a tiny real dock as a smoke test. |
| 10 | **Blackwell** (cc 10 or higher): consumer 12.0 (here), datacenter 10.0 | AutoDock-GPU is compiled locally for exactly the installed cc (`TARGETS=120`): 1.5 GB conda env + clone + `make -j24`, worked **[V]**. The built binary holds a single cubin, sm_120 **[V]**, needs `GLIBC_2.38` **[V]** (it was built on this 24.04 host, so it will not load on 22.04 or 20.04), and its RUNPATH names `<prefix>/envs/autodock-gpu-build/targets/x86_64-linux/lib` **[V]**. GNINA 1.3.3 already contains sm_100/101/120 SASS and `compute_100/120` PTX **[V cubin scan]**, so it needs no build. | Keep the source-build path but: state time, 1.5 GB and the prerequisites (git, make, host g++) before starting; cap `-j` by RAM and affinity; cache the built binary keyed by (AutoDock-GPU version, targets, glibc); flag the binary as GPU-bound and non-relocatable; prefer conda compilers to the system g++. |
| 11 | **Old driver** (below what CUDA 12.8 wheels and binaries need) | No driver check anywhere **[R grep]**. cuda-runtime (3.6 GB) and the CUDA 12 binaries install; the first CUDA call fails ("driver too old" class of errors **[I]**). `doctor` only runs `--version` on each engine **[R]**; whether that initialises CUDA was not tested, so a too-old driver may well stay green **[I]**. Old drivers also reject the `compute_cap` query; that case is handled (falls back) **[V tests]**. | Read `cudaDriverGetVersion` through the cuda-runtime wheel (13.1 here **[V]**) or parse the `nvidia-smi` banner **[V]**. Keep a table of minimum drivers per component (likely 525 for CUDA 12 minor-version compatibility, about 570 for 12.8 and Blackwell, about 575 for 12.9, about 580 for CUDA 13 **[I]**; verify against NVIDIA's release notes). If too old: block GPU components, show the exact `apt` driver command (section 4), or select the `cuda11` AutoDock-GPU asset (exists, 11.6 MB, SASS sm_50 to sm_86 **[V]**). |
| 12 | **Kepler or older** (cc below 5.0) | No kernel in the AutoDock-GPU release (lowest SASS is sm_50 **[V]**); CUDA 12 itself dropped them **[I]**. | Mark unsupported. |
| 13 | **Pascal / Maxwell** (cc 5.x, 6.x) | Release AutoDock-GPU has SASS from sm_50 **[V]**; GNINA has SASS from sm_35 up **[V cubin scan]**. cuDNN 9 support for these cards is unverified **[I]**. Today's PyPI torch is the CUDA 13 build **[V metadata]** and CUDA 13 dropped Maxwell/Pascal/Volta **[I]**, so `boltz2` and `s4pred` GPU use would fail silently or fall back to CPU. | Per-component `gpu_min_cc` and per-torch-index pinning (use a cu126/cu128 index for older GPUs). |
| 14 | **Mixed GPU generations** | `cuda_targets` = "86 120", release binaries rejected for the whole host if any GPU is Blackwell **[V-sim, tests]**; a multi-target `make` was never run **[I]**. | Show a per-GPU table; let the user choose which GPUs are used; test the multi-target build once. |
| 15 | `nvidia-smi` present but failing (driver/library mismatch before reboot, container without device) | Treated as "no GPU", stderr discarded **[R]**; the plan switches to OpenCL variants. | Surface stderr verbatim and offer "reboot, then re-check". |
| 16 | **VRAM** | Detected (8151 MB here) but unused in ratings **[R, V]**; cudart reports 6999 MiB free because Windows uses the rest **[V]**. | Show free VRAM and per-engine minimum; warn for Boltz-2 and DynamicBind. |

#### No NVIDIA GPU, other GPUs, other CPUs

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 17 | **x86_64, no GPU** | AutoDock-GPU OpenCL release asset is installed **[V-sim]**, but `libOpenCL.so.1` is absent on stock machines (absent here **[V]**, `ocl-icd-libopencl1` provides it) so the binary dies at load **[V loader listing]**. GNINA and the 3.5 GB cuda-runtime are still planned **[V-sim D]**. | Offer an honest "CPU only" plan: user-space OpenCL (`ocl-icd` + `pocl` from conda-forge, 517 MB **[V loader-level]**) or the apt packages (section 4); do not pull cuda-runtime for GNINA unless the user chooses it (GNINA needs those libraries to start **[V]**; whether it then runs on CPU is unverified **[I]**); recommend a remote backend for anything heavy. |
| 18 | **AMD or Intel GPU with OpenCL** | `opencl` is true when `clinfo -l` prints something or `/etc/OpenCL/vendors` is non-empty; stale `.icd` files give false positives **[R]**. The OpenCL release asset installs; `vina-gpu` is rated ok **[V-sim E]**. Not testable here. | Probe for real: loader present (`ldconfig -p`), each ICD file's library resolvable, platforms and devices enumerated (`clinfo -l` or `clGetPlatformIDs` via ctypes). Show device names in the GUI. Root is needed for vendor runtimes (section 4). |
| 19 | **aarch64, no GPU** | uv aarch64 build and the AutoDock-GPU `linux_aarch64_ocl` asset (2.0 MB, needs glibc 2.29 and libOpenCL **[V ELF]**) exist; GNINA is rated unavailable but still planned and would be downloaded **[V]**. Python wheels for rdkit, gemmi, scipy, numpy, pandas, torch have aarch64 manylinux builds **[V PyPI]**. | Drop components that are `unavailable` from the executable plan before anything starts; show them as "use a remote backend". |
| 20 | **aarch64 + NVIDIA** (GH200, A100 sbsa) | AutoDock-GPU gets the **OpenCL** aarch64 asset; the Blackwell source-build variants hard-code `arch:x86_64` and `targets/x86_64-linux` paths **[R]**; cuda-runtime is installed although nothing can use it (cudnn has aarch64 wheels **[V PyPI]**). | Add an aarch64 CUDA build path (conda-forge CUDA packages for `linux-aarch64`, **[I]**) or mark AutoDock-GPU CUDA unavailable; skip cuda-runtime when no installed component needs it. |
| 21 | **Jetson / L4T** | `nvidia-smi` is normally absent **[I]**, so "no GPU". | Out of scope; detect and say so. |

#### Missing tools

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 22 | **No conda, mamba or micromamba** | `InstallError` at the first `conda_env` step; the run stops there (docking profile: stops at `openbabel`, five components untouched) **[V]**. Rating says only "caveats". | Bootstrap `micromamba` into `<prefix>/bin` on demand (verified in section 7) and use `--override-channels -c conda-forge`. No question needed; say "adds 18 MB". |
| 23 | **conda exists but the user's channels differ** (`defaults`, internal mirrors, ToS) | The installer passes `-c conda-forge` but not `--override-channels`, so `.condarc` channels are merged **[R]**. conda 26.5 here has the ToS plugin: channels with a Terms of Service must be accepted before use **[V help text]**; conda-forge shows no ToS **[V table]**. A non-interactive create against an unaccepted `defaults` channel is a likely failure **[I]**. | Prefer the installer's own micromamba with `--override-channels`; if the user's conda is used, add `--override-channels`. |
| 24 | **No git** | `FileNotFoundError: 'git'` traceback **[V]** (s4pred, dynamicbind, vina-gpu, Blackwell AutoDock-GPU). | Preflight check per selected component. Fallback to GitHub archive tarballs through the `download` step (pinned commit, sha256), which removes the dependency; otherwise show the apt command. |
| 25 | **No curl and no wget** | `install.sh` dies with `wget: not found`, `sh: not found`, rc 127 **[V]**. | Try curl, then wget, then `python3 -c urllib` if python3 exists; if none, say exactly which apt command to run (section 4) or offer an offline bundle. Perl cannot do HTTPS without non-core modules **[I]**. |
| 26 | **No gcc / make** | `FileNotFoundError: 'make'` for a bare run step **[V]**; for nvcc the failure is a compiler error after the 1.5 GB env and the clone **[I]**. Only the Blackwell AutoDock-GPU path needs system compilers. | Preflight; prefer conda compilers so nothing system-level is required. |
| 27 | **No usable system Python** (or Python without `ensurepip`) | uv does not care **[V]**. `install.sh` pins `--python 3.12`; without a matching interpreter uv downloads a managed one from GitHub, and in `--offline` mode says so explicitly **[V]**. | Same, plus show "downloading Python 3.12 (about 30 MB)" as a visible step **[I size]**. |
| 28 | **Missing runtime libraries for wheels and binaries** (`libgomp1`, X11 client libs) | All present here. RDKit's extension modules resolve `libX11.so.6`, `libXext.so.6`, `libXrender.so.1` (+ libxcb, libXau, libXdmcp, libbsd, libmd, libexpat, zlib) from the system **[V]**; AutoDock-GPU binaries need `libgomp.so.1` **[V ELF]**. On slim server or container images these are often missing and `import rdkit` fails **[I]**. `doctor` does not test prep envs at all **[V]**. | Post-install smoke test per component (import rdkit, run `autogrid4`, start each engine) with decoded loader errors mapped to apt packages. Prefer conda-forge rdkit when conda-like exists (self-contained) **[I]**. |

#### Privileges and filesystem

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 29 | **No sudo or password-only sudo** | `sudo -n true` answers "a password is required" here **[V]**. The installer never calls sudo **[R, grep]**; missing system packages simply fail later. | Classify prerequisites as root-needed, show copy-paste commands (section 4), offer "Re-check". Never prompt for a password inside the GUI. |
| 30 | **Running as root** (Docker) | Works in principle; prefix becomes `/root/.ligandry` **[I]**. | Warn; the server should not run as root. |
| 31 | **Read-only or shared source checkout** | `uv pip install $SRC` writes `build/` and `ligandry.egg-info/` into it **[V]**. | Build a wheel into a temp dir, or ship a prebuilt wheel. |
| 32 | **`noexec` or small `/tmp`, HOME on NFS with quota** | `ensure_uv` uses the system temp dir; conda and nvcc also write temp executables **[R, I]**. | Set `TMPDIR=<prefix>/tmp`; check mount options of prefix and temp. |
| 33 | **Prefix on `/mnt/c` (WSL), NFS or exFAT** | Not detected. AutoDock-GPU staging falls back from hard links to copies **[R engines/autodock_gpu.py stage()]**; exec bits and speed are unreliable **[I]**. Here the prefix is ext4 **[V]**. | Detect filesystem type of the prefix, warn or refuse for 9p/drvfs/ntfs/nfs/cifs. |
| 34 | **Prefix path with spaces or non-ASCII** | Not checked. conda and script shebangs break on spaces **[I]**. | Refuse such paths for the prefix. |
| 35 | **Moving or copying the prefix** (hpc-worker, rsync, bundle) | Venvs have absolute shebangs **[I]**; the local AutoDock-GPU build has an absolute RUNPATH into the build env and runs only on sm_120 **[V]**. | Record the absolute prefix and host fingerprint in `state.json`; refuse silently-broken copies; offer "rebuild for this machine". |
| 36 | **Concurrent installs or a double click** | No lock. `install()` reads state once at the start and writes the whole dict after each component, so two runs lose each other's updates **[R installer.py:301-319]**. | Prefix lock with PID and install id; a second request gets 409 with the running install's id. |
| 37 | **Interrupted install** | Ctrl-C triggers rollback **[R]**. SIGHUP, SIGKILL, terminal closed, power loss: no rollback; children started with `subprocess.run` are not in their own session so a GUI-initiated cancel cannot reach them **[R]**; partial dirs remain while `state.json` lacks the component **[I]**. | Run the installer as a detached job in its own process group, keep a journal (`<prefix>/.install/journal.jsonl`), and on next start offer resume or clean-up. |
| 38 | **CPU and RAM limits** | `-j{cpus}` uses host CPU count; RAM not detected **[R]**; nvcc builds of AutoDock-GPU are memory hungry **[I]**. | Use `os.sched_getaffinity`, cgroup `cpu.max` and `memory.max`, and about 2 GB per compile job. |

#### Disk

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 39 | **Low disk** | No check anywhere **[V grep]**. Failures surface as uv or conda stderr ("No space left on device") inside `InstallError`, or as an `OSError` traceback from `urlretrieve`; rollback then frees space. A full disk during `write_state` can truncate `state.json`, which then crashes every command **[R + V truncated-file case]**. | Preflight with real numbers (section 8.2), 10 to 15 percent margin, separate lines for the prefix and the cache filesystem (uv and conda hard-link from caches only on the same filesystem **[I]**; uv has `--link-mode` **[V]**), "clean caches" action (`uv cache clean`, conda `clean`), and an atomic `state.json` (write temp, fsync, rename). |
| 40 | **Peak versus final** | Final prefix 7.9 GB on this host plus caches outside (uv 4.1 GB, pip 2.7 GB, conda pkgs 3.8 GB, shared with other uses) **[V]**. Conda envs hard-link into `pkgs`; moving the prefix to another filesystem turns links into copies **[I]**. | Keep caches inside the prefix by default (`UV_CACHE_DIR`, `MAMBA_ROOT_PREFIX`/`CONDA_PKGS_DIRS`, `HF_HOME`) so "uninstall" and "disk used" are honest. |

#### Network

| # | Configuration | Today | Must do instead |
|---|---|---|---|
| 41 | **Slow network** | 60 KB/s to 0.9 MB/s observed for GitHub-hosted files within the same hour **[V]**; urllib has no timeout, progress or resume **[R]**; uv has its own timeouts and retries **[I]**. ETAs: GNINA 1.96 GB is 36 min at 0.9 MB/s and 9 h at 60 KB/s; cuda-runtime 3.5 GB about 78 min at 0.75 MB/s (numpy 16 MB took 21 s **[V]**). | Streamed downloads with connect and stall timeouts, `.part` files with HTTP Range resume in a persistent download cache, EWMA rate and ETA, retry with backoff, "pause and resume later". |
| 42 | **HTTP(S) proxy** | `urllib` honours `https_proxy` **[V]** (connection to the proxy port was refused); uv honours it and fails in 5.6 s with a readable chain **[V]**; curl honours it **[I]**; conda needs `proxy_servers` or the env vars, git honours env or `http.proxy` **[I]**. | A Network panel (proxy URL, no_proxy, CA bundle, mirrors) applied identically to every subprocess environment, plus a test button that probes each host in 2.11. |
| 43 | **TLS-intercepting proxy** (company CA) | Python urllib uses the system store; uv bundles its own roots unless `--native-tls`/`UV_NATIVE_TLS` or `SSL_CERT_FILE`; conda needs `ssl_verify`; git needs `http.sslCAInfo` **[I]**. | Ask for the CA file once; set `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `UV_NATIVE_TLS=1`, `GIT_SSL_CAINFO`, conda `ssl_verify` consistently. |
| 44 | **GitHub API rate limit** | Unauthenticated, 60 per hour per IP (59 left after my first call) **[V]**; `github_release` calls the API every time (2 calls for the docking profile); exhaustion raises `HTTPError` traceback **[R]**. | Pin versions and download `https://github.com/<repo>/releases/download/<tag>/<asset>` directly (no API); keep the sha256 in the manifest or read `digest` when the API is used; honour `GITHUB_TOKEN`. |
| 45 | **Offline / air-gapped** | `install.sh` fails at uv; urllib `URLError` traceback **[V]**; `uv --offline` works from cache only and says "was not found in the cache" **[V]**. `bundle` / `--offline` from PLAN.md do not exist **[R]**. | Offline bundle format (section 7.6); `ligandry install --offline <bundle>`; detect offline early and say so. |
| 46 | **A host fails late** (Zenodo 504 **[V]**) | DynamicBind fails at its last step after about 8 GB; rollback discards everything; retry starts from zero **[R]**. | Per-step checkpointing and a persistent download cache; roll back only for corrupt or incompatible results, not for network failures; offer "retry this step". |

---

## 4. Prerequisites that cannot be installed without root

The installer must never call `sudo`. It shows the exact commands, waits, and re-checks. Package names below were looked up with `apt-cache policy` on this Ubuntu 24.04 host **[V]** (versions are the candidates today). For 22.04 and 20.04 the names are expected to be the same except where noted **[I]**.

| Need | Used by | Why root | How to detect | Command to show | Root-free alternative (status) |
|---|---|---|---|---|---|
| CA certificates + a fetcher | bootstrap, every download | system packages | `command -v curl wget python3`; `/etc/ssl/certs/ca-certificates.crt` | `sudo apt-get update && sudo apt-get install -y ca-certificates curl` | None for the first fetch. Python `urllib` if python3 exists **[I]**; otherwise the user brings an offline bundle. |
| `git` | s4pred, dynamicbind, vina-gpu, Blackwell AutoDock-GPU build | system package | `command -v git` | `sudo apt-get install -y git` (2.43.0 **[V]**) | GitHub archive tarballs through `download` (pin commit, sha256) **[I]**; conda-forge `git` through micromamba **[I]**. |
| C/C++ toolchain, make | Blackwell AutoDock-GPU build (nvcc needs a host compiler) | system package | `command -v gcc g++ make` | `sudo apt-get install -y build-essential` (gcc 13.2, make 4.3 **[V]**) | conda-forge `gxx_linux-64` + `make` and `-ccbin` **[I]**. Vina-GPU already uses conda compilers **[R]**. |
| `libgomp1` | all AutoDock-GPU binaries (NEEDED) **[V ELF]** | system package | `ldconfig -p` has `libgomp.so.1` | `sudo apt-get install -y libgomp1` (14.2.0 **[V]**) | conda-forge `libgomp` plus `LD_LIBRARY_PATH` (resolved in the OpenCL env test **[V]**). |
| X11 client libs | RDKit wheels **[V]** | system packages | `ldconfig -p` has `libX11.so.6`, `libXext.so.6`, `libXrender.so.1` | `sudo apt-get install -y libx11-6 libxext6 libxrender1` (others come as dependencies **[V candidates]**) | conda-forge rdkit **[I]**. |
| NVIDIA driver, native Linux | every CUDA component | kernel module, reboot | `nvidia-smi`; cudart probe | `sudo apt-get install -y nvidia-driver-580` then reboot (570, 575 and 580 exist for noble **[V]**), or `sudo ubuntu-drivers install` after `sudo apt-get install -y ubuntu-drivers-common` (absent on this WSL host **[V]**) | None. Which version: see row 11 (minimums are **[I]**). |
| NVIDIA driver, WSL2 | every CUDA component | lives in Windows | `nvidia-smi` inside WSL; `/usr/lib/wsl/lib/libcuda.so.1` **[V]** | none inside Ubuntu: update the Windows NVIDIA driver and run `wsl --update` in Windows **[I]** | None. Do not `apt install` a Linux driver in WSL **[I]**. |
| OpenCL loader and diagnostics | AutoDock-GPU OpenCL asset, Vina-GPU | system packages | `ldconfig -p` has `libOpenCL.so.1`; `clinfo -l` | `sudo apt-get install -y ocl-icd-libopencl1 clinfo` (2.3.2, 3.0.23 **[V]**) | conda-forge `ocl-icd` (loader) **[V loader-level]**. |
| OpenCL vendor runtime | the same | system packages / vendor repos | an `.icd` file whose library resolves | Intel GPU: `sudo apt-get install -y intel-opencl-icd` (23.43 on noble **[V]**); AMD or Intel via Mesa: `sudo apt-get install -y mesa-opencl-icd` (25.2.8 **[V]**); AMD ROCm: from AMD's repository **[I]**; NVIDIA: shipped with the driver **[I]**; CPU only: `sudo apt-get install -y pocl-opencl-icd` (5.0 **[V]**) | CPU only: conda-forge `ocl-icd` + `pocl` (517 MB, loader-level verified **[V]**; docking on it was not run). |
| Container runtimes (container backend) | `backend-container` | daemon or user namespaces | `command -v docker podman apptainer` | `sudo apt-get install -y podman uidmap` (4.9.3 **[V]**) or `sudo apt-get install -y docker.io` (29.1.3 **[V]**) then `sudo usermod -aG docker "$USER"` and re-login; Apptainer is **not** in the noble archive **[V]**, use the project's PPA or release `.deb` **[I]** | Rootless podman/apptainer need unprivileged user namespaces, which Ubuntu 24.04 can restrict by AppArmor **[I]** (the sysctl does not exist on this WSL kernel **[V]**). |
| `ssh`, `rsync` | `backend-ssh` | system packages | `command -v ssh rsync` | `sudo apt-get install -y openssh-client rsync` (9.6p1, 3.2.7 **[V]**) | none. |
| **Not needed** | | | | `python3-venv`, `tcsh`, `unzip`, `bzip2`, `zstd` | uv replaces venv **[V]**; AutoGrid comes from conda-forge; zip and tar are handled by Python's stdlib. |

Consolidated, copy-paste blocks to show (shown only for what the selected plan needs):

```bash
# 1. Base (every machine; ca-certificates and curl only if the machine has no way to download)
sudo apt-get update
sudo apt-get install -y --no-install-recommends ca-certificates curl libgomp1 libx11-6 libxext6 libxrender1

# 2. Only when a selected engine clones from git or builds from source
sudo apt-get install -y --no-install-recommends git build-essential

# 3. OpenCL (AMD, Intel or CPU-only machines). Pick the vendor line that matches.
sudo apt-get install -y ocl-icd-libopencl1 clinfo
sudo apt-get install -y mesa-opencl-icd        # AMD / Intel GPU through Mesa
#   or: sudo apt-get install -y intel-opencl-icd   # Intel GPU
#   or: sudo apt-get install -y pocl-opencl-icd    # CPU only

# 4. NVIDIA driver on native Ubuntu (not WSL). Reboot afterwards.
sudo apt-get install -y nvidia-driver-580

# 5. Container backend
sudo apt-get install -y podman uidmap
```

`sudo -n` is unavailable here, so none of this can be run by the installer **[V]**. The GUI should present each block with a copy button, state why it is needed in one sentence, and offer a "Check again" button that re-runs only the relevant preflight checks.

---

## 5. Failure modes per step type (verified where possible)

| Step type | Failure | What happens today | What it should do (suggested stable error code) |
|---|---|---|---|
| bootstrap (`install.sh`) | no curl or wget | rc 127, `wget: not found`, `sh: not found` **[V]** | preflight message with apt command (`E_NO_FETCHER`) |
| bootstrap | download fails (DNS, proxy, 5xx) | pipe masks the failure; later `uv: not found`, rc 127 **[V]** | check fetch exit status; say which host failed (`E_NET_UNREACHABLE`) |
| bootstrap | source tree read-only | `uv pip install $SRC` cannot write `build/` **[V writes there]** | build in a temp dir or install a prebuilt wheel (`E_PREFIX_UNUSABLE`) |
| bootstrap | install succeeded | `ligandry serve` fails: no uvicorn, no web assets **[V]** | launcher env must include server deps and the UI (`E_PACKAGING`, a bug, not a user error) |
| `ensure_uv` | no network, wrong arch | `urlretrieve` raises `URLError`, traceback; for unsupported triples `InstallError` **[R]** | `E_NET_*`, `E_ARCH_UNSUPPORTED`; verify sha256 from the published `.sha256` **[V exists]** |
| `venv` | uv cannot resolve or reach PyPI | `InstallError` with uv's last 15 lines; unreachable proxy fails in 5.6 s, offline says "was not found in the cache" **[V]** | map uv messages to `E_NET_UNREACHABLE` / `E_OFFLINE_CACHE_MISS` / `E_RESOLVE_FAILED` |
| `venv` | Python too old or too new for wheels | silently resolves older package sets **[I]** | pin Python per step (`E_PYTHON_UNAVAILABLE` if it cannot be fetched) |
| `venv` | ENOSPC | uv stderr in `InstallError`, rollback frees space **[R]** | `E_DISK_FULL` from preflight, before starting |
| `conda_env` | no conda-like | `InstallError` even in dry-run **[V]** | bootstrap micromamba (`E_NO_CONDA` only if that fails) |
| `conda_env` | `.condarc` / ToS / defaults channel | not handled **[I]** | `--override-channels`, own micromamba, `E_CONDA_TOS` only when the user's conda is forced |
| `conda_env` | env already exists (interrupted run) | `create -y` behaviour on an existing non-empty prefix is not controlled **[I]** | remove or reuse explicitly; journal |
| `conda_env` | solver failure (DynamicBind's `ambertools=22` with python 3.8 etc.) | `InstallError` with stderr tail **[R]**; DynamicBind never installed here **[I]** | `E_CONDA_SOLVE_FAILED` with the unsatisfiable spec and a "use container/remote" suggestion |
| `download` | any network error | `URLError` / `HTTPError` / `OSError` traceback (not `InstallError`) **[V]** | catch, classify, retry with backoff, resume |
| `download` | truncated or wrong file | archive extraction fails with `tarfile.ReadError` / `BadZipFile` **[R]**; no checksum | sha256 mandatory in manifest (`E_CHECKSUM_MISMATCH`) |
| `download` | Zenodo 504 | traceback after 8 GB of earlier work, rollback loses it **[V host, R]** | per-step cache; retry just this step |
| `git` | git missing | `FileNotFoundError` traceback **[V]** | preflight `E_MISSING_TOOL(git)` or tarball fallback |
| `git` | repository moved or tag removed; no `ref` pinned | floating HEAD for 3 of 4 clones **[R]** | pin commit ids |
| `git` | `dest` exists | `git pull --ff-only` may fail on a half-clone **[R]** | clean first |
| `github_release` | rate limit, network | `HTTPError` / `URLError` traceback **[R, V]** | direct download URLs, token, retry |
| `github_release` | asset naming changes | first glob match wins; none matches gives `InstallError` **[R]** | exact names plus digest |
| `github_release` | wrong arch or libc for the machine | installed without a check **[V-sim, V ELF]** | `E_ARCH_UNSUPPORTED`, `E_GLIBC_TOO_OLD` in preflight |
| `run` (make, b2, bootstrap.sh) | tool missing | `FileNotFoundError` **[V]** | preflight |
| `run` | compiler or nvcc error | `InstallError` with last 15 lines **[R]** | keep full log file, show the tail, `E_BUILD_FAILED` |
| `run` | long, silent, uncancellable | no output until finished **[R]** | stream lines, heartbeat, cancel by process group |
| `copy` | missing source | `FileNotFoundError` traceback **[R]** | catch, `E_BUILD_FAILED` |
| any | Ctrl-C | rollback then `KeyboardInterrupt` traceback **[R]** | `E_CANCELLED`, clean message |
| state | partial `state.json` | every command crashes **[V]** | atomic write, tolerate and repair (`E_STATE_CORRUPT`) |
| state | parallel installs | lost update **[R]** | lock |
| post-install | binary installed but cannot start | `doctor` catches missing libraries but calls glibc errors healthy **[V]**; never checks prep envs **[V]**, and never initialises CUDA **[R]** | decode all loader messages (`E_LIB_MISSING`, `E_GLIBC_TOO_OLD`), run `check` per component, run a tiny real job as a smoke test |
| post-install | driver too old | probably passes the `--version` probe (not tested on an old driver **[I]**) | cudart probe (`E_DRIVER_TOO_OLD`) |

---

## 6. Structured progress events a GUI installer needs

### 6.1 What exists

`install(..., log: Callable[[str], None])` receives plain strings: `[install] id — name`, `[skip] id already installed`, `$ <command>`, `Downloading <url>`, `Resolving latest release of ...`,
`Downloading <asset> (<n> MB)`, `[rollback] removing the partial install of <id>`, `[removed] id`. Subprocess stdout and stderr are captured (`capture_output=True`) and dropped on success.
Nothing is persisted. The API has an SSE pattern for runs, `api/events.py` (`EventBuffer`: sequence numbers, bounded ring of 20 000, `Last-Event-ID` resume) **[R]**, which can carry install events unchanged.

### 6.2 Preflight (before any download) as a structured result

Return a list of checks with a stable id, severity (`ok`, `warn`, `block`), what was measured, and fix actions (command text, whether it needs root, link). Minimum catalogue:

| Id | Check | How | Blocks |
|---|---|---|---|
| P01 | OS, version, arch | `/etc/os-release` ID and VERSION_ID; `platform.machine()` | unsupported distro or arch |
| P02 | glibc | `getconf GNU_LIBC_VERSION` | components with `min_glibc` |
| P03 | WSL kind | `uname -r`, `WSL_DISTRO_NAME`, `/proc/sys/fs/binfmt_misc/WSLInterop` | GPU on WSL1 |
| P04 | Prefix | writable, filesystem type (`findmnt -T`), path characters, not on `/mnt/*` | bad filesystem |
| P05 | Disk | `shutil.disk_usage` for prefix, cache, tmp, using section 8.2 numbers | insufficient space |
| P06 | CPU and RAM | affinity, cgroup, `/proc/meminfo` | build parallelism, large engines |
| P07 | Fetcher | curl, wget, python3 | bootstrap |
| P08 | Network | HEAD/GET each host in 2.11 with timing; proxy env; custom CA | any download |
| P09 | GitHub quota | `GET /rate_limit` (documented as not counted against the quota; consistent with what I saw **[V]**) | github_release steps without pins |
| P10 | uv | present, version | none (can be bootstrapped) |
| P11 | conda-like | own micromamba, else user's conda | none (can be bootstrapped) |
| P12 | git, make, g++ | `command -v` | only for selected components that need them |
| P13 | Loader libraries | `ldconfig -p`: `libgomp.so.1`, `libX11.so.6`, `libXrender.so.1`, `libOpenCL.so.1` | per component |
| P14 | NVIDIA | `nvidia-smi` exit status and stderr; driver; banner CUDA version; later cudart probe: driver CUDA, device count, cc, free VRAM | GPU components |
| P15 | OpenCL | loader, each ICD library resolves, platforms and devices | OpenCL components |
| P16 | Conflicting environment | `LD_LIBRARY_PATH`, `PYTHONPATH`, `VIRTUAL_ENV`, `CONDA_PREFIX` leak into subprocesses today (`_run` merges the whole `os.environ`) **[R]** | warn; sanitise |
| P17 | Sudo | `sudo -n true` (informational only) | none |

### 6.3 Event stream during install

One SSE stream per install id, with monotonically increasing sequence numbers. Suggested envelope and events:

```json
{"seq": 41, "ts": "2026-10-13T12:31:07.412Z", "install_id": "i-7f3a", "type": "step.progress", "component": "cuda-runtime", "step": 1,
 "phase": "downloading", "bytes_done": 812345678, "bytes_total": 3670000000, "rate_bps": 745000, "eta_s": 3840}
```

| Type | Payload (besides the envelope) |
|---|---|
| `install.plan` | host snapshot; components in order with reasons for inclusion; per step: human title, why, type, estimated download bytes, estimated disk bytes, estimated seconds; prerequisites status; totals |
| `install.started` | selected, dry_run, prefix |
| `component.started` | id, index, count, human name |
| `step.started` | component, step index and count, type, title, redacted command, phase list |
| `step.skipped` | component, step, reason (which `when`/`unless` token caused it) |
| `step.progress` | phase (`resolving`, `downloading`, `extracting`, `linking`, `compiling`, `verifying`), bytes done and total or null, items done and total, rate, ETA, indeterminate flag |
| `step.log` | stream (stdout, stderr), line; batched and rate-limited; the full text goes to `<prefix>/logs/install-<id>.log` |
| `step.retrying` | attempt, delay, classified error |
| `step.finished` | status (`ok`, `failed`, `cancelled`), duration, bytes transferred |
| `component.verifying` / `component.finished` | smoke-test result (version string, probe outcome, tiny job result), status (`installed`, `failed`, `rolled_back`, `skipped`) |
| `rollback.started` / `rollback.finished` | what is removed, what is kept (caches) |
| `needs_input` | blocked on a root-only prerequisite: check ids, commands; resumes when re-checked |
| `error` | stable code (section 5), human message, raw tail (last 40 lines), remediation list: `{label, kind: command or link or button, command, needs_root}` |
| `install.finished` | status (`success`, `partial`, `failed`, `cancelled`), installed, failed, skipped, not attempted, next actions |

Requests the GUI must be able to make: `POST /api/install/plan` (dry run, returns `install.plan`), `POST /api/install` (start, returns id; 409 if a lock is held), `GET /api/install/{id}/events` (SSE with `Last-Event-ID`), `POST /api/install/{id}/cancel`,
`POST /api/install/{id}/retry-step`, `GET /api/preflight`, `POST /api/preflight/recheck`, `POST /api/components/{id}/repair`, `DELETE /api/components/{id}`. The interactive `Proceed? [Y/n]` prompt has no equivalent: the plan is an explicit step in the UI.

### 6.4 Where determinate progress can come from, per step type

| Step | Source of numbers | Verified output |
|---|---|---|
| `venv` (uv) | uv prints line events even without a TTY | `Resolved 1 package in 1.04s`, `Downloading numpy (16.0MiB)`, ` Downloaded numpy`, `Prepared 1 package in 21.45s`, `Installed 1 package in 26ms`, ` + numpy==2.5.4` **[V]**. Totals before starting: PyPI JSON gives wheel sizes (torch, cudnn etc. **[V]**). |
| `conda_env` (micromamba) | `create --dry-run --json` first: every package with `size`, `url`, `sha256` **[V]**; the real run prints progress lines only to the console (final JSON only at the end) | openbabel: 51 packages, 91 MB **[V]**. conda's own dry-run JSON lacks sizes **[V]**. |
| `download`, `github_release`, uv bootstrap | own streaming loop: `Content-Length` or API `size` **[V]**; resume with Range | exact bytes and rate |
| `git` | `git clone --progress` prints "Receiving objects" to stderr even without a TTY **[I]**; or tarball download (exact bytes) | percent |
| `run` (make, b2, bootstrap.sh) | none; use heartbeat, line counter, elapsed, and the duration remembered from the last build on this machine (stored in `state.json`) | indeterminate |
| `copy` | instant | none |

Overall progress should be weighted by estimated bytes for transfer steps and by remembered duration for builds; label a bar as an estimate when any part is indeterminate.

### 6.5 Control and robustness

- Process model: spawn each step with `start_new_session=True` (as `runtime.probe` already does **[R runtime.py:41]**) so cancel can `killpg`; stream output line by line instead of `capture_output`.
- Cancellation: `cancel` terminates the process group, then rollback of the current component; completed components stay.
- Journal and resume: append events to `<prefix>/.install/<id>.jsonl`; on server restart, report the last install's state and offer resume (skip finished steps) or clean up.
- Lock: `<prefix>/.install.lock` containing PID and install id; stale-lock detection by PID liveness.
- Atomic state: write `state.json.tmp`, fsync, rename; keep `state.json.bak`; richer entries (version, source URL, sha256, installed_at, prefix path, host fingerprint of glibc, arch, driver, cc, duration).
- Security: redact tokens and proxy credentials from commands and logs; never offer to run `sudo`.
- Verbosity: the GUI shows titles and progress; "show details" reveals the command and log tail. No documentation should be needed to understand why a step is running, so every step in the manifest needs a plain-language `title` and `why`.

### 6.6 Hook points in the current code

`installer.install` (291-321): component lifecycle and rollback; `installer.run_step` (179-265): step lifecycle per branch; `installer._run` (143-152): switch to `Popen` with line streaming, session, cancel;
`installer._github_release` (155-176) and the `download` branch (219-234): streaming with callbacks; `installer.ensure_uv` (96-122); `Prefix.write_state` (77-79): atomic write;
`cli.cmd_install` (81-111): make the CLI just another consumer of the same events (human text renderer); `system.detect`: extend with the fields in 2.6; `runtime.probe` (regex `_MISSING_LIB`): broaden to decode glibc, GLIBCXX and exec-format errors.

---

## 7. Bootstrapping when nothing but a shell exists

### 7.1 Ladder (what needs what)

| Stage | Needs | Gives | Verified |
|---|---|---|---|
| 0. shell | POSIX sh, coreutils, tar, gzip | decide fetcher, read `/etc/os-release`, `getconf GNU_LIBC_VERSION`, `df` | `/bin/sh` is dash here; no `pipefail` **[V]** |
| 1. a way to fetch over HTTPS | curl, or wget, or python3 with working CA store | everything below | without curl and wget the current script fails **[V]** |
| 2. uv | one file, glibc 2.17 or newer **[V ELF]**; asset per triple (x86_64 gnu has a `.sha256` file **[V]**; musl and aarch64 assets exist **[V]**, their `.sha256` files are assumed **[I]**) | managed Pythons, venvs, pip installs; installs into `<prefix>/bin` without touching PATH | astral installer ran fine with `UV_INSTALL_DIR` and `UV_NO_MODIFY_PATH` **[V]**; 39 MB in 43 s |
| 3. Python 3.12 | system `python3.12` or `uv python install 3.12` (GitHub python-build-standalone) | pinned interpreter for launcher and envs | system 3.12.3 reused here without `ensurepip` **[V]**; uv offline reports that a managed download is available but disabled **[V]** |
| 4. ligandry itself | a wheel (server extra plus web assets) from a release asset, a local file or a bundle | the launcher env | **missing today** (section 1.1); `uv pip install` of a source tree works but needs write access **[V]** |
| 5. micromamba (on demand) | `micromamba-linux-64` single binary, 18.3 MB, glibc 2.17 or newer **[V]**, from `github.com/mamba-org/micromamba-releases/releases/latest/download/` | conda-forge envs without any conda installed | `--version` 2.9.0; autogrid env created in 23 s with `MAMBA_ROOT_PREFIX` inside scratch **[V]**; aarch64 asset not tested **[I]** |
| 6. components | the steps in the manifests | engines | see sections 2 to 5 |

### 7.2 Recommended algorithm

1. Create `<prefix>` and `<prefix>/{bin,cache,logs,tmp}`; set `TMPDIR`, `UV_CACHE_DIR=<prefix>/cache/uv`, `MAMBA_ROOT_PREFIX=<prefix>/mamba`, `CONDA_PKGS_DIRS=<prefix>/cache/conda`, `HF_HOME=<prefix>/cache/hf` for every child process.
2. Pick a fetcher (curl, wget, python3). If none: print block 1 of section 4 and stop (exit code reserved for "needs system package").
3. Download a pinned `uv-<triple>.tar.gz` and its `.sha256` from the release URL (not the astral script, so the version and hash are known); verify; extract `uv` to `<prefix>/bin`.
4. `uv venv --python 3.12 <prefix>/envs/launcher` (uv fetches a managed Python if the system lacks 3.12).
5. `uv pip install` the pinned Ligandry wheel with the server extra from a release URL, a local file, or a bundled wheelhouse (`--no-index --find-links` offline **[V flags exist]**).
6. Start the server on localhost and open the browser at a setup page (the GUI performs preflight, plan, install). A headless variant prints the URL. This replaces "read the README".
7. When a selected component has a `conda_env` step: fetch micromamba the same way (pinned URL plus checksum), always use `--override-channels -c conda-forge`.
8. Write `state.json` entries with versions and checksums; run each component's `check`.

Decision for the owner: use the installer's own micromamba even when the user has conda. Reasons for: reproducible channels, no `.condarc` or ToS surprises, no dependence on conda's version; reasons against: duplicates a package cache and the user's conda is already there. The tests above show micromamba's solver and install path work for the manifests' simple `create` calls **[V autogrid, openbabel dry-run]**; DynamicBind's `environment.yml` and `relax` env were not tried **[I]**.

### 7.3 Integrity, mirrors, proxies, CA

- Checksums: uv `.sha256` files **[V]**; GitHub `digest` for each release asset **[V]** (GNINA's matches the installed file: `3340c1f4...72172`); PyPI JSON exposes hashes **[I]**; micromamba dry-run JSON exposes `sha256` per package **[V]**. Store expected hashes in the manifest or read them at plan time; never skip verification.
- Mirrors: uv installer honours `UV_INSTALLER_GITHUB_BASE_URL`, `UV_DOWNLOAD_URL`; uv itself has `--default-index`, `UV_PYTHON_INSTALL_MIRROR` (the `uv python install --mirror` flag exists **[V]**); conda has `channel_alias`; GitHub assets need an internal mirror path: make every base URL a manifest variable overridable from the Network panel.
- Proxies and CA: see rows 42 and 43.

### 7.4 What must be separate from the bootstrap

The bootstrap must not need a git checkout, must not write into the source, must not edit shell profiles, and must leave a launcher that works (section 1.1). The desktop experience also wants `<prefix>/bin/ligandry` reachable: create `~/.local/bin/ligandry` (on PATH for most Ubuntu sessions **[I]**) or a `.desktop` entry, rather than asking the user to edit PATH.

### 7.5 Verified micromamba facts

Binary 18,292,808 bytes; `micromamba --version` 2.9.0; max glibc symbol 2.17; `create -y -p <env> --override-channels -c conda-forge autogrid` completed in 23.3 s (solve plus download plus link; 28 MB env, 13 MB package cache) and produced a working `autogrid4`; `create --dry-run --json` returned `actions.LINK` entries with keys including `size`, `sha256`, `url`, `md5`, `depends`; the plain-text mode prints one line per phase and a transaction table, final JSON only with `--json` **[V]**. The same binary took 5 min to download at 60 KB/s during this session (a first attempt with a 120 s limit was cut off at 6.2 MB and left a truncated, unusable file) **[V]**, which is why section 6 insists on resume, progress and verification.

### 7.6 Offline bundle (promised by PLAN.md, not implemented)

Suggested contents: pinned `uv`, `micromamba`, a python-build-standalone archive for 3.12, a wheelhouse for every `venv` step, a conda package cache or local channel for every `conda_env` step, release assets (GNINA, AutoDock-GPU), source tarballs (AutoDock-GPU v1.6, Boost 1.84), model weights, a manifest of sha256 values, and the Ligandry wheel. Use `.tar.xz` or `.tar.gz`: Python's `tarfile` has no zstd before 3.14 **[I]**, so `.tar.zst` as written in PLAN.md would need a bundled `zstd`. Binary artefacts built for sm_120 or against a given glibc are not portable between machines **[V]**, so a bundle holds source or prebuilt-for-listed-hosts variants, not the owner's local build.

---

## 8. Budgets

### 8.1 Time and speed measured on this host **[V]**

| Operation | Result |
|---|---|
| `curl` reachability of 13 hosts | 0.2 to 5 s each (Zenodo failed) |
| uv standalone via astral installer | 43 s, 39 MB |
| launcher venv with system Python 3.12 | 0.04 s |
| `uv pip install` of the Ligandry source | 2.3 s |
| numpy 2.5.4 wheel (16 MB) with a cold uv cache | 21.5 s |
| micromamba download (18.3 MB) | 305 s at 60 KB/s |
| micromamba `create` autogrid (28 MB env) | 23 s |
| micromamba `create` ocl-icd + pocl (517 MB env) | 4 min 29 s |
| conda `create --dry-run --json` for openbabel | 7 s |
| `detect()` | 0.11 to 0.17 s |
| campaign from raw inputs (owner's earlier run, not re-run here) | about 45 s |

### 8.2 Sizes to use for the disk check

Replace `size_mb` with two numbers per component, `download_mb` and `disk_mb`, ideally computed at plan time:
GitHub asset `size` (GNINA 1960.9 MB, AutoDock-GPU cuda12 11.9 MB, OpenCL x64 11.0 MB, OpenCL aarch64 2.0 MB, cuda11 11.6 MB, seqkit linux amd64 8.4 MB, linux arm64 7.8 MB **[V]**);
PyPI wheel sizes (torch 555 MB x86_64 or 454 MB aarch64, nvidia-cudnn-cu12 766 MB or 773 MB aarch64, nvidia-cudnn-cu13 553 MB, nvidia-cublas 439 MB, nccl 216 MB, cusparselt 170 MB, nvshmem 60 MB, nvrtc 53 MB **[V]**);
micromamba dry-run JSON (openbabel 91 MB **[V]**). Measured final sizes on disk are in 1.8 and 2.5. Add the Blackwell build env (1.5 GB) and 20 percent for temporary extraction.
Required free space = sum of `disk_mb` + (sum of `download_mb` when the cache is on a different filesystem) + margin, and the check must be repeated for the cache and `tmp` filesystems.

---

## 9. Requirements derived for the designers and engineers (ordered)

1. Make the bootstrap produce a launcher that can start the server and serve the UI; end the bootstrap by opening the setup page (1.1, 7.2).
2. Introduce a read-only preflight that returns the structured checks in 6.2, and an executable plan that excludes unavailable components and stops before the first download if a blocking check fails.
3. Add per-component, per-step requirements to the manifests: `min_glibc`, driver CUDA minimum, `gpu_min_cc`, required tools, required system libraries with their apt package, `download_mb`, `disk_mb`, `title`, `why`, pinned versions and sha256, and a `check`.
4. Pin Python (3.12) and torch index per step; pin git commits or use tarballs; use direct release URLs.
5. Replace `urlretrieve` and the GitHub API call with a downloader that streams, times out, retries, resumes and verifies.
6. Run steps in their own process groups with streamed output, cancellation and a persistent log; emit the event types in 6.3 and reuse `EventBuffer`.
7. Make failures per component, not per plan: install what can be installed, report what could not, with codes, and offer retry of a single step. Keep rollback for corrupt results only.
8. Atomic, locked, richer `state.json`; separate software prefix from user data (`~/.local/share/ligandry`) or at least never touch data on repair or uninstall.
9. Bootstrap micromamba on demand; always `--override-channels -c conda-forge`.
10. Post-install verification per component, including a CUDA init probe and a tiny real job; broaden `runtime.probe` to glibc, GLIBCXX and exec-format errors.
11. Extend `detect()` with the fields in 2.6 (Ubuntu version, glibc, WSL kind and token, RAM, disk, driver CUDA version, nvidia-smi stderr, filesystem, loader libraries, OpenCL devices, fetchers, affinity).
12. Fix the rating text: `info` messages must not demote an engine that works; the WSL2 OpenCL note must be WSL-only; `dynamicbind` on Blackwell must not be "ok".
13. Network panel (proxy, CA, mirrors, test button), GitHub token option.
14. Offline bundle and `--offline` install, a `components.lock`, `update` and `repair`, as promised in PLAN.md.
15. Add tests for the paths that have none: install.sh (in a temp dir), `ensure_uv`, `github_release`/`download` with a local HTTP server, missing-tool and offline errors, state corruption and concurrency, glibc and driver gating, the packaging of `ligandry/web`.

### 9.1 Questions for the owner

- Is the installer's own micromamba always preferred over a user's conda (7.2)?
- Is Ubuntu 20.04 supported with a reduced component set, or refused (GNINA cannot run there)?
- Should DynamicBind be offered on Blackwell GPUs at all, given its torch 2.0 / cu117 stack, or only through the container/remote backend?
- Where do caches and user data live: inside the prefix (simple, relocatable accounting) or XDG directories (standard)?
- Is a root-free CPU OpenCL (pocl, 517 MB) a supported path for AutoDock-GPU, given nobody ran a docking on it?

### 9.2 Not verified on this machine (treat as open)

Native Ubuntu 20.04 and 22.04 installs; old NVIDIA drivers and old GPUs (only inspected binaries and metadata); any AMD/Intel OpenCL device; aarch64 installs; `vina-gpu` build; DynamicBind environment creation and weights; Boltz-2 install and first-run weight download; conda ToS failure path; TLS-intercepting proxies for conda and git; multi-target nvcc build; GNINA starting without any NVIDIA driver; AutoDock-GPU OpenCL docking on pocl; Python 3.8 and 3.10 venv outcomes; the minimum driver table in row 11 (taken from memory of NVIDIA's documentation); cuDNN 9 on Pascal; `git clone --progress` output without a TTY.

---

## Appendix A. Evidence log (what was run)

All on 2026-10-13, repo venv Python 3.14.6, temp prefixes and scratch directories only. Helper scripts live in the session scratchpad, outside the repo, and are not part of the deliverable; the logic is reproduced in Appendix B.

| Probe | Result summary |
|---|---|
| `ligandry detect`, `detect --json`, `list`, `status`, `doctor` against `~/.ligandry` | section 2.6, 2.10, 2.9 |
| `uname -r`, `/etc/os-release`, `ldd --version`, `df`, `du` per directory, `findmnt`, `free`, `nproc`, `sudo -n true`, `python3 -m venv`, `command -v` of 30 tools | 24.04.1, glibc 2.39, WSL2 6.6.114.1, ext4, 444 GB free, 21 GB RAM; sudo needs a password; ensurepip missing |
| `curl -I` to 13 hosts; `api.github.com/rate_limit`; Zenodo twice | all 200 except Zenodo (timeout, then 504 twice); 60 requests per hour unauthenticated |
| GitHub release asset listings for gnina, AutoDock-GPU, seqkit | sizes in 8.2; gnina has one asset; `digest` field present |
| Downloads into isolated scratch dirs, parsed with `readelf`, `objdump -T`, `ld.so --list` (never executed): AutoDock-GPU cuda12, cuda11, OpenCL x64, OpenCL aarch64 assets; installed `gnina` and `autodock_gpu` | glibc and library needs in 2.7 and rows 3, 10, 17; cubin architectures via a header scan (EM_CUDA ELF flags decoded: old format low byte is the SM number, new format byte 1) |
| `sha256sum` of installed GNINA versus GitHub digest | identical |
| `install.sh` run from a scratch copy of the repo with a temp prefix (`--profile minimal --dry-run`); then `ligandry serve` from its launcher; then with a failing `curl` shim; then with a PATH lacking curl and wget | sections 1.1, 1.2, 2.2, 5 |
| Python harness on a temp prefix: git and make missing; `https_proxy` pointing to a closed port for `github_release`, `download`, and the CLI; truncated `state.json`; gnina planned on an aarch64 `SystemInfo`; docking profile without conda (finder patched) | tracebacks and abort behaviour in sections 1.4, 3.2, 5 |
| `runtime.probe()` on stub scripts printing a glibc error and a missing-library error | glibc case returns `ok=True` |
| `ligandry doctor` on a temp prefix with empty component dirs | prep components reported healthy |
| Synthetic `SystemInfo` hosts A to K through `resolve`, `rate`, `step_applies` for profiles `docking` and `full` | table 3.1 |
| `uv` with a fresh cache: install numpy; unreachable proxy; `--offline`; `uv venv --python 3.13 --offline`; flag listings | 6.4, rows 27, 41, 42, 45 |
| `micromamba` download, `--version`, `create` autogrid, `create --dry-run --json` openbabel, `create` ocl-icd + pocl, `ld.so --list` on the OpenCL asset with `LD_LIBRARY_PATH=<env>/lib` | 1.9, 7.5 |
| conda 26.5.3: `conda tos`, `create --dry-run --json` | ToS plugin present; no sizes in JSON |
| `ctypes` into `libcudart.so.12` from the cuda-runtime wheel | driver 13.1, runtime 12.9, 1 device, cc 12.0, 6999 of 8150 MiB free |
| PyPI JSON for torch, boltz, rdkit, meeko, gemmi, scipy, numpy, pandas, fastapi, uvicorn, pydantic, nvidia-cudnn-cu12 | Python floors, manylinux tags, CUDA 13 dependencies, wheel sizes |
| `apt-cache policy` for about 40 package names | section 4 versions; `apptainer` absent |
| `pytest -p no:cacheprovider tests/test_installer.py tests/test_components.py tests/test_system.py tests/test_runtime.py` | 34 passed |

## Appendix B. Reproducing the host simulation (no side effects)

```python
# run with: cd /home/aleff/vs/Ligandry && .venv/bin/python -I this_file.py
import sys; sys.path.insert(0, "/home/aleff/vs/Ligandry")
from ligandry.components import PROFILES, Catalog, rate
from ligandry.installer import step_applies
from ligandry.system import GPU, SystemInfo

cat = Catalog.load()
tools = {k: None for k in ["conda","mamba","micromamba","docker","apptainer","singularity","git","make","gcc","nvcc","sbatch","ssh","clinfo"]}
host = SystemInfo(os="linux", distro="ubuntu", arch="x86_64", wsl=False, python="3.12.3", cpu_count=8,
                  gpus=[GPU("RTX 2080", 8192, "470.82", None)], tools={**tools, "git": "/usr/bin/git"})   # scenario C without conda
caps = host.capabilities
for c in cat.resolve(PROFILES["docking"], caps):
    steps = [s["type"] for s in c.install if step_applies(s, caps)]
    print(c.id, rate(c, host).status, steps)
```

To see the failure behaviour, call `ligandry.installer.install(cat, ids, Prefix(<temp dir>), log=print, dry_run=True, system=host)` with `ligandry.installer.find_conda_like` patched to return `None`; the `InstallError` appears at the first `conda_env` step even in dry-run.

## Appendix C. Verified raw facts used above

- GNINA 1.3.3 binary: 2,056,131,000 bytes; NEEDED `libcudnn.so.9 libcudart.so.12 libcusparse.so.12 libcufft.so.11 libcublas.so.12 libcublasLt.so.12 libcusolver.so.11 libstdc++.so.6 libm.so.6 libgcc_s.so.1 libc.so.6`; RPATH `/usr/local/lib:/usr/local/cuda/lib64:`; maximum symbol versions `GLIBC_2.35`, `GLIBCXX_3.4.30`; SASS sm_35 to sm_90 plus entries decoded as sm_100, 101 and 120 (also variants with a different flag byte, probably the architecture-specific "a" targets; decoding is a heuristic over the cubin ELF flags); PTX `.target` strings 20, 35, 50, 60, 70, 80, 90, 100, 120; `ld.so --list` without wheels fails on `libcudnn.so.9`, with the cuda-runtime wheel directories it resolves completely.
- AutoDock-GPU v1.6 assets (x86_64 cuda12: NEEDED `libcurand.so.10 libcudart.so.12 libgomp.so.1`, maximum `GLIBC_2.17`, RUNPATH `/opt/applications/cuda/12.4/lib64`; cuda11: `libcudart.so.11.0`; OpenCL x64: `libOpenCL.so.1`, `GLIBC_2.14`; OpenCL aarch64: `libOpenCL.so.1`, `GLIBC_2.29`).
- Locally built `autodock_gpu`: NEEDED `libcudart.so.12 libgomp.so.1`, RUNPATH `/home/aleff/.ligandry/envs/autodock-gpu-build/targets/x86_64-linux/lib`, maximum `GLIBC_2.38`, one cubin (sm_120).
- `nvidia-smi` banner: `NVIDIA-SMI 590.63  Driver Version: 592.02  CUDA Version: 13.1` (WSL: the Windows driver version is what the query returns).
- `/usr/lib/wsl/lib` provides `libcuda.so.1`, `libnvidia-ml.so.1`; no `/etc/OpenCL`; `ldconfig -p` shows no `libOpenCL`.
- GNINA SHA-256 `3340c1f49cd3c7c84d8699182a1c6af13c7fa2a22448d1204640446106f72172`, equal to GitHub's `digest`.
