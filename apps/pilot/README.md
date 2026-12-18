# Ligandry on AMAZONIA WORKS

Registered testers can use [the full six-engine workbench](https://ligandry.amazoniaworks.com/) or run a short AutoDock-GPU example on the same workstation at [the pilot](https://ligandry.amazoniaworks.com/ligandry/). The project card on the institutional site opens the same application at [AmazôniaWorks](https://amazoniaworks.com/ligandry/) after the site's existing login. Each origin has its own browser session. The tester account works on both.

The teaching target is the first biotin pocket of the biological tetramer in [PDB 1STP](https://www.rcsb.org/structure/1STP). The preparation script verifies the decompressed assembly's SHA-256, gives the four subunits distinct chain IDs, removes water and bound ligands, and uses Ligandry to protonate the protein at pH 7.4 and prepare PDBQT files. The box is 20.25 Å on each side, centered on the heavy-atom centroid of the experimental biotin. The fixed library contains D-biotin in its carboxylate form, caffeine and nicotinamide. Testers can also enter one small molecule in SMILES format.

Each submission uses Ligandry's preparation, grid builder, AutoDock-GPU adapter and result parser. It runs ten searches per molecule, reads the best completed pose, and saves scores, coordinates, seed, grid, engine version, device and input digests. CSV contains the ranking, PDBQT the best pose for each molecule, and JSON the full pilot record. The viewer draws heavy atoms and infers bonds by distance. Scores are model estimates in kcal/mol.

## Full workbench

[Open the full workbench](https://ligandry.amazoniaworks.com/). Sign in or register with the same Ligandry account. The workbench is in English. The account page and the short example support English and Portuguese. If you enter through the institutional domain, the dedicated host asks for its own sign-in.

Use non-confidential test data. Under **Targets**, upload a receptor. Under **Molecules**, upload an uncompressed ligand set. Choose **New screen**, select those inputs, choose an installed engine, set the search box when required and review the plan. **Screens** retains results, poses and exports. **CABS-flex** shows how a target moves, builds models of a peptide from its sequence and docks a flexible peptide onto a target (a study is submitted and approved like a screen; it needs the optional `cabs-flex` component in the runtime). The account icon returns to the example and sign-out page.

- Nothing limits what a person may ask for: the number of molecules, the size of the box, the search effort, replicates, workers per engine, and which of the six engines share a screen are the plan's own. A request is bounded by its size (16 MiB per upload including multipart framing, 1 MiB for JSON; `LIGANDRY_PILOT_MAX_UPLOAD_MIB` raises the first) and by what the web unit must never allow: a setting that names a program, a model folder or a file of the server, an alignment server, a device other than the workstation's GPU, or an engine that is not one of the six. The operator decides whether a job is worth its cost before it starts (see **Approving jobs**).
- Each account has one native process and a private data directory. Five workspaces can be active simultaneously (`LIGANDRY_PILOT_MAX_STATIONS`; each process holds memory). Idle processes exit after 15 minutes. The gateway refuses new writes while an account's folder holds 50 GiB (`LIGANDRY_PILOT_WORKSPACE_GIB`) or the disk has less than 20 GiB free; a running job may pass that threshold, and no single file may exceed 8 GiB (`LIGANDRY_PILOT_MAX_FILE_GIB`). Processes may use every thread but one (`LIGANDRY_PILOT_THREADS` sets the number). After 30 days of inactivity the gateway removes the workspace. Download results you need to keep.
- All six engines share a workstation lock with the example queue. A queued batch releases the lock when another application occupies too much VRAM. No deadline cuts a batch short unless the operator set one when approving the job (`LIGANDRY_GPU_WAIT_SECONDS` and `LIGANDRY_GPU_RUN_SECONDS` set a deadline for every batch of the station, and are unset by default). Paused screens release the GPU between batches. Native jobs can be interrupted by workstation shutdown. Installers, server paths, external lookups, remote backends and general scripting are disabled here. Local installations retain their native capabilities.
- One ASGI process validates the live Django session on every request, checks mutation origins, filters API routes and streams private events and results through account-specific Unix sockets. The site forwards no browser cookies to native processes. Never expose a native listener or the account data directory.
- The web unit requires Linux [Landlock](https://docs.kernel.org/userspace-api/landlock.html) ABI 5 or higher and libseccomp. Isolated processes use filesystem allowlists and block outgoing connections. CUDA needs to name its own threads in procfs, so the launcher applies each batch's restrictions in its own process before reading command data. No elevated privileges are needed. Keep the installed engine and deployment read-only. If confinement or GPU setup fails, diagnose it in a separate preflight service.

## Approving jobs

A tester's request to start a screen, a CABS-flex study or an example job does not start anything. The gateway asks the tester's own process what the job would take (`POST /api/runs/estimate`, `POST /api/cabs/estimate`: the same checks as the start, so a stale plan or a wrong field is refused at once, in the tester's own page), stores the request with that estimate, and answers `202 AWAITING_APPROVAL`. The tester finds it under **My submissions** (rail entry and page of the workbench) and can cancel it while it waits.

The operator is any account with Django's *staff* flag (`manage.py createsuperuser`, or `manage.py shell` and set `is_staff`). Staff accounts are never held: their own jobs start at once. The **Operator** entry in the rail (the page is titled *Operator's page*, with the number of waiting jobs on its badge) lists what waits, with, for each job, the time as a range and how sure it is (measured on this workstation, fitted to runs of it, or a rule of thumb), the GPU and its memory, the processor threads and core hours, host memory, disk and energy, beside what the workstation is doing now (GPU memory in use, load, free memory and disk). Keys `J` and `K` move through the queue, `A` approves and `R` rejects. **Approve** replays the stored request into the tester's own process exactly as it was sent and may set a time limit, which the gateway enforces by stopping the job when it is reached; **Reject** keeps the reason and starts nothing; **Stop** ends a job that has started; a job the gateway stopped (by hand or at its time limit) is shown as stopped. `LIGANDRY_PILOT_APPROVAL=0` turns the gate off, and then every job starts at once.

Money is shown only when the owner has priced something. Put the prices in the gateway's environment file (`pilot.env`): `LIGANDRY_COST_KWH` (what a kilowatt-hour costs), `LIGANDRY_COST_GPU_HOUR` and `LIGANDRY_COST_CORE_HOUR` (what an hour of the card or of one processor core is worth, for example its share of the machine's price), and `LIGANDRY_COST_CURRENCY` (a label). Energy uses a nominal draw of 9 W per busy core and 300 W for the card (`LIGANDRY_COST_CORE_WATTS`, `LIGANDRY_COST_GPU_WATTS`); it is an order of magnitude, not a reading. Prices apply to what the operator sees at the moment, including jobs already waiting; testers see hours and energy, not the operator's prices. Without prices the amount is `null`.

### The approval API

The gateway answers these routes itself (they are not in the native API's contract), after the same session and origin checks as every other route.

| Route | Who | Answer |
|---|---|---|
| `POST /api/runs`, `POST /api/cabs/studies` | a tester | `202 {"code": "AWAITING_APPROVAL", "submission": ...}` in place of the job; a refusal of the estimate (a stale plan, a wrong field) is passed through unchanged |
| `GET /api/hosted/session` | anyone signed in | `{account, username, operator, approval}`; the web build uses it to show the pages below |
| `GET /api/submissions?state=open\|all\|<state>&limit=` | the owner | `{submissions, counts}`, their own, newest first |
| `GET /api/submissions/{id}`, `POST /api/submissions/{id}/cancel` | the owner (404 for anyone else; the operator may read) | the submission; cancel only while `pending` (409 otherwise) |
| `GET /api/operator/overview` | an operator (403 otherwise) | `{hardware: {gpu, cpu, memory, disk}, queue: {pending, approved, started, pending_seconds}, accounts: {active, limit}}` |
| `GET /api/operator/submissions?state=&limit=` | an operator | `{submissions, counts}` of every account, with the estimate priced at today's prices |
| `POST /api/operator/submissions/{id}/approve` | an operator | body `{note?, deadline_seconds?}` (at least 60); the submission, now `approved` and started within seconds; 409 when it is no longer `pending` |
| `POST /api/operator/submissions/{id}/reject` | an operator | body `{note?}` |
| `POST /api/operator/submissions/{id}/stop` | an operator | stops a started job through its owner's process; 409 otherwise |

A submission is `{id, kind: screen \| cabs.flex \| cabs.peptide \| cabs.dock \| example, title, summary, state: pending \| approved \| starting \| started \| rejected \| cancelled \| failed, created_at, decided_at, decided_by, note, started_at, owner: {id, username}, estimate, result: {run_id \| study_id}, error: {code, title, cause}, limits: {deadline_seconds}, stopped, queue: {position, ahead_seconds}}`. `estimate` is the document of API_CONTRACT 8.18, made by the owner's own process when the job was sent. `stopped` is true when the gateway stopped a started job, by hand or at its time limit. `python apps/pilot/manage.py submissions list|show|approve|reject` does the same decisions from a shell.

## Example accounts and jobs

Django handles password hashing, sessions and CSRF protection. Registration takes a username and password. Results, submitted structures and downloads belong to the account that created them. The single GPU worker serializes jobs, restores an interrupted job to the queue, and removes results older than 30 days. A tester's example job waits for the operator's approval like any other job (see below); there is no limit on how many an account may submit or how many wait, and an operator's own jobs start at once.

## Choosing an engine

AutoDock-GPU, GNINA and Vina-GPU provide docking results. Boltz-2 and DynamicBind provide model predictions with their own score definitions and coordinate frames. Use **Skip the alignment** for Boltz-2 on this offline station. The service uses the upstream PyTorch path without optional compiled kernels. Upload a PDB structure for DynamicBind. Each account has its own embedding cache. CellGemma estimates a cellular expression response and produces no docking pose. It waits for 19 GiB of free VRAM to allow for the BF16 model and CUDA context. A full-length response took about eight minutes on the test station. Check the engine, units, reference frame and provenance on each result before comparing predictions.

The workbench queues one GPU batch at a time on device 0. The service checks available memory with the system NVIDIA utility. A memory reservation can change after the check. The queue is cancellable and a low-memory wait never holds the GPU lock. This is a single-host pilot and does not guarantee an uninterrupted GPU allocation. Check the run log if the workstation is occupied by another application.

## Workstation setup

Run these commands from the Ligandry checkout on the Linux station. The web service and GPU worker run from a separate checkout pinned to the deployed commit. The web process binds to loopback port 19460. A dedicated Cloudflare Tunnel connects that port to `ligandry.amazoniaworks.com`. Only the authenticated gateway is exposed. Django serves the example and account forms below /ligandry/. The gateway serves the web build and the limited native API at the dedicated host root.

```bash
umask 077
pilot_software="$HOME/.local/share/amazoniaworks-ligandry"
pilot_config="$HOME/.config/amazoniaworks-ligandry"
pilot_state="$HOME/.local/state/amazoniaworks-ligandry"
pilot_revision=$(git rev-parse HEAD)
pilot_source="$pilot_software/releases/$pilot_revision"
mkdir -p "$pilot_config" "$pilot_software/releases" "$pilot_state"
if [ ! -d "$pilot_source" ]; then
    git clone --no-local --no-checkout . "$pilot_source"
fi
git -C "$pilot_source" checkout --detach "$pilot_revision"
cd "$pilot_source"
if [ ! -x "$pilot_software/venv/bin/python" ]; then
    uv venv "$pilot_software/venv" --python python3.12
fi
uv pip install --python "$pilot_software/venv/bin/python" --reinstall-package ligandry . -r apps/pilot/requirements.txt
if [ ! -x "$pilot_software/bench-venv/bin/python" ]; then
    uv venv "$pilot_software/bench-venv" --python /usr/bin/python3.12
fi
uv pip install --python "$pilot_software/bench-venv/bin/python" --reinstall-package ligandry '.[server]' -r apps/pilot/requirements.txt
(cd apps/web && npm ci && VITE_LIGANDRY_HOSTED=1 LIGANDRY_WEB_OUT="$pilot_source/apps/pilot/workbench" npm run build)
```

Create the private environment file once. The exclusive creation mode protects an existing deployment's signing key.

```bash
"$pilot_software/venv/bin/python" - "$pilot_config/pilot.env" "$pilot_software/runtime" "$pilot_state" <<'PY'
import secrets
import sys
with open(sys.argv[1], "x") as output:
    print("LIGANDRY_PILOT_KEY=" + secrets.token_urlsafe(60), file=output)
    print("LIGANDRY_HOME=" + sys.argv[2], file=output)
    print("LIGANDRY_PILOT_STATE=" + sys.argv[3], file=output)
    print("LIGANDRY_DATA=" + sys.argv[3] + "/engine", file=output)
PY
set -a
. "$pilot_config/pilot.env"
set +a
"$pilot_software/venv/bin/ligandry" install --prefix "$LIGANDRY_HOME" --profile minimal --with autodock-gpu,rdkit-meeko -y
"$pilot_software/venv/bin/python" apps/pilot/prepare_example.py
"$pilot_software/venv/bin/python" apps/pilot/manage.py migrate
"$pilot_software/bench-venv/bin/python" apps/pilot/manage.py test pilot
```

### Installing the full workbench runtime

The short example can retain its own minimal runtime. For all workbench engines, create a second prefix at its final path. The installer uses pinned component manifests. Secure any necessary model licences and local access before installation. The runtime, model files and build cache occupied approximately 56 GiB during qualification on the Linux station.

```bash
export LIGANDRY_HOME="$pilot_software/runtime-spectrum"
export LIGANDRY_DATA="$pilot_software/qualification-spectrum"
export PYTHONPATH="$pilot_source"
"$pilot_software/bench-venv/bin/python" -m ligandry install --prefix "$LIGANDRY_HOME" --profile minimal --with autodock-gpu,rdkit-meeko,gnina,vina-gpu,boltz2,dynamicbind,cellgemma,cabs-flex -y
"$pilot_software/bench-venv/bin/python" -m ligandry doctor --prefix "$LIGANDRY_HOME"
```

Before promotion, run a staged signed-in upload through each adapter, verify exports and check that another account cannot access the result. Keep the model cache, installer logs, station state and credentials outside the served tree. Copy the qualified per-engine health records from the qualification directory into the pilot state's `engine/engines` directory. Write only the absolute `LIGANDRY_HOME` assignment for the second prefix to `$pilot_config/workbench.env` with permissions 0600. The web unit reads this after `pilot.env`. Both runtimes are mounted read-only. Keep an independent backup of the old web unit, health records and environment file. Check active native processes and the example queue before restarting. The original web unit can be restored independently of the worker and tunnel.

### CABS-flex on the workstation

`cabs-flex` is an optional component (Linux x86-64, about 3 GB in three environments: the simulation, the all-atom rebuild, and a compiler). Without it the CABS pages show an install message and everything else works. It runs in the confined per-account processes without a compiler of their own: CABS-flex builds its engine for each system size, and a confined process may not run a program it wrote. The unconfined GPU supervisor therefore builds the engine from the same source, with the same flags, into `$LIGANDRY_PILOT_STATE/cabs-builds` and the confined process may only read and run it there (it asks over a socket; the request carries sizes and a flag from a short list, never a path or a command). The Python interpreters of the component live inside the prefix, because the confined process may run programs only from `/usr`, the prefix and the Ligandry checkout. Cyclic peptides and disulfide bridges need MODELLER, which is licensed separately and not installed.

After installing the component, check that it runs inside the confinement of this workstation. The script starts one station as the gateway does, runs a peptide study of about half a minute through its socket and removes what it made (it uses account 0, which no user has):

```bash
set -a; . "$pilot_config/pilot.env"; set +a
"$pilot_software/venv/bin/python" apps/pilot/check_cabs.py
```

The web and worker service templates in `deploy/` use `@REPO_DIR@` for the pinned release checkout and `@PILOT_DIR@` for its `apps/pilot` directory. Install the rendered units in `~/.config/systemd/user/`. The gateway and per-account processes import Ligandry from the pinned checkout. Management commands use that same checkout even when the environment contains an older wheel. The worker has a read-only checkout and engine runtime, a writable private state directory, and local Unix sockets for GPU access. The local database and the signing key should be backed up together.

Place the official `cloudflared` binary in `$pilot_software/cloudflared` and the tunnel's run token in `$pilot_config/tunnel.token` with permissions 0600. Configure ingress to `http://127.0.0.1:19460` for the product hostname, followed by `http_status:404` as the catch-all. On the deployed workstation the user manager has lingering enabled, so the three units start independently of a desktop login.

```bash
pilot_units="$HOME/.config/systemd/user"
mkdir -p "$pilot_units"
for template in apps/pilot/deploy/*.service.in; do
    unit=$(basename "$template" .in)
    sed -e "s|@REPO_DIR@|$PWD|g" -e "s|@PILOT_DIR@|$PWD/apps/pilot|g" "$template" > "$pilot_units/$unit"
done
install -m 0644 apps/pilot/deploy/amazoniaworks-ligandry-tunnel.service "$pilot_units/"
systemctl --user daemon-reload
systemctl --user enable --now amazoniaworks-ligandry-{web,worker,tunnel}.service
systemctl --user is-active amazoniaworks-ligandry-{web,worker,tunnel}.service
```

For an update, prepare the selected release, install its package, apply its migrations and render its units. When the queue is idle, run `systemctl --user daemon-reload` and `systemctl --user restart amazoniaworks-ligandry-{web,worker}.service`.
