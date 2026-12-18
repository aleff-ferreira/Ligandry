# Ligandry on AMAZONIA WORKS

Registered testers can use [the full six-engine workbench](https://ligandry.amazoniaworks.com/) or run a short AutoDock-GPU example through the same queue at [the pilot](https://ligandry.amazoniaworks.com/ligandry/). The [AmazôniaWorks project card](https://amazoniaworks.com/) links to the full workbench and offers the 1STP example separately. The institutional site keeps its own access gate. The [legacy example route](https://amazoniaworks.com/ligandry/) uses the same tester accounts with a separate browser session.

The teaching target is the first biotin pocket of the biological tetramer in [PDB 1STP](https://www.rcsb.org/structure/1STP). The preparation script verifies the decompressed assembly's SHA-256, gives the four subunits distinct chain IDs, removes water and bound ligands, and uses Ligandry to protonate the protein at pH 7.4 and prepare PDBQT files. The box is 20.25 Å on each side, centered on the heavy-atom centroid of the experimental biotin. The fixed library contains D-biotin in its carboxylate form, caffeine and nicotinamide. Testers can also enter one small molecule in SMILES format.

Each submission uses Ligandry's preparation, grid builder, AutoDock-GPU adapter and result parser. It runs ten searches per molecule, reads the best completed pose, and saves scores, coordinates, seed, grid, engine version, device and input digests. CSV contains the ranking, PDBQT the best pose for each molecule, and JSON the full pilot record. The viewer draws heavy atoms and infers bonds by distance. Scores are model estimates in kcal/mol.

## Public entry and reference diagram

Sign-in, registration and the teaching example follow the device's light or dark preference. The small SVG projection preserves the reference frame, displays a scale in ångströms and rotates the view with a drag or the two arrow buttons. The diagram uses heavy atoms and inferred connections. These lines do not establish bond orders or interactions. The diagram sorts vector objects by depth. For precise per-sample visibility, open the [full WebGPU viewer](../../docs/WEBGPU.md).

The access pages have no dependency on the private application bundle. From `apps/web`, run `npm run gen:tokens` to regenerate both palettes and the small, decorative Home contour asset. Check the generated files with `node --experimental-strip-types scripts/pilot-theme.mjs --check`. The public templates append a content digest to their stylesheet, icon and script URLs. Keep the checkout immutable for the life of the gateway. On a new release, verify the URLs in the sign-in HTML and compare their bytes to `apps/pilot/pilot/static`.

## Full workbench

[Open the full workbench](https://ligandry.amazoniaworks.com/). Sign in or register with the same Ligandry account. The workbench is in English. The account page and the short example support English and Portuguese. If you enter through the institutional domain, the dedicated host asks for its own sign-in.

Use non-confidential test data. The coordinator may send the inputs for a batch to a compute workstation over an encrypted connection. Under **Targets**, upload a receptor. Under **Molecules**, upload an uncompressed ligand set. Choose **New screen**, select those inputs, choose an installed engine, set the search box when required and review the plan. **Screens** retains results, poses and exports. **CABS-flex** shows how a target moves, builds models of a peptide from its sequence and docks a flexible peptide onto a target (a study is submitted and approved like a screen; it needs the optional `cabs-flex` component in the runtime). The account icon returns to the example and sign-out page.

- The operator reviews the estimated resource use of a screen. The default request limits are 16 MiB for multipart uploads and 1 MiB for JSON. Only the six installed docking engines can receive tickets. Server paths, installer commands, online alignment services and user-defined executables remain disabled.
- Each account has a private workspace and process. The pool drop-in sets `LIGANDRY_PILOT_MAX_STATIONS=9` and `LIGANDRY_PILOT_OPERATOR_SLOT=1` for eight tester workspaces plus a superuser. Without these overrides the default is seven active workspaces with a pool or five without one. Cold starts for separate accounts run concurrently. The gateway reclaims idle processes after 15 minutes, or after five minutes at capacity, only when the process reports no active work and no request is using it. Workspaces expire after 30 days of inactivity. The gateway rejects new writes at the workspace quota (50 GiB unless `LIGANDRY_PILOT_WORKSPACE_GIB` says otherwise) or below 20 GiB of free space.
- The web and example queues share GPU reservations. Automatic routing tries an eligible remote worker then the local GPU. Other valid work stays local if the worker contract cannot represent it. A manual choice restricts routing to that machine or GPU. The production drop-in sets no deadline for waiting or running a batch (a job ends when it finishes, when its owner stops it, or at the time limit the operator set when approving it) and gives each process four CPU threads; `LIGANDRY_GPU_WAIT_SECONDS` and `LIGANDRY_GPU_RUN_SECONDS` add a service-wide deadline if a deployment wants one. See the [operator guide](deploy/COMPUTE_POOL.md) for the production configuration.
- One ASGI process validates the live Django session on every request, checks mutation origins, filters API routes and streams private events and results through account-specific Unix sockets. The site forwards no browser cookies to native processes. Never expose a native listener or the account data directory.
- The web unit requires Linux [Landlock](https://docs.kernel.org/userspace-api/landlock.html) ABI 5 or higher and the system [libseccomp 2](https://github.com/seccomp/libseccomp/blob/main/include/seccomp.h.in) runtime on the standard library path. Isolated processes use filesystem allowlists and block outgoing connections. CUDA needs to name its own threads in procfs, so the launcher applies each batch's restrictions in its own process before reading command data. No elevated privileges are needed. Keep the installed engine and deployment read-only. If confinement or GPU setup fails, diagnose it in a separate preflight service.

## Approving jobs

A tester's request to start a screen, a CABS-flex study or an example job does not start anything. The gateway asks the tester's own process what the job would take (`POST /api/runs/estimate`, `POST /api/cabs/estimate`: the same checks as the start, so a stale plan or a wrong field is refused at once, in the tester's own page), stores the request with that estimate, and answers `202 AWAITING_APPROVAL`. The tester finds it under **My submissions** (rail entry and page of the workbench) and can cancel it while it waits.

An active staff account can review submissions on **Operator**, see the estimates and decide what to run. Staff jobs start directly. Use `J` and `K` to move, `A` to review approval and `R` to reject. **Approve** submits the saved request to its owner's workstation. An optional time limit stops the whole job alongside the service's per-batch limits. **Reject** shares a reason with the requester. **Stop** requests cancellation from the native process and the job record tracks the outcome. Setting `LIGANDRY_PILOT_APPROVAL=0` disables approval.

Money is shown only when the owner has priced something. Put the prices in the gateway's environment file (`pilot.env`): `LIGANDRY_COST_KWH` (what a kilowatt-hour costs), `LIGANDRY_COST_GPU_HOUR` and `LIGANDRY_COST_CORE_HOUR` (what an hour of the card or of one processor core is worth, for example its share of the machine's price), and `LIGANDRY_COST_CURRENCY` (a label). Energy uses a nominal draw of 9 W per busy core and 300 W for the card (`LIGANDRY_COST_CORE_WATTS`, `LIGANDRY_COST_GPU_WATTS`); it is an order of magnitude, not a reading. Prices apply to what the operator sees at the moment, including jobs already waiting; testers see hours and energy, not the operator's prices. Without prices the amount is `null`.

### The approval API

The gateway answers these routes itself (they are not in the native API's contract), after the same session and origin checks as every other route.

| Route | Who | Answer |
|---|---|---|
| `POST /api/runs`, `POST /api/cabs/studies` | a tester | `202 {"code": "AWAITING_APPROVAL", "submission": ...}` in place of the job; a refusal of the estimate (a stale plan, a wrong field) is passed through unchanged |
| `GET /api/hosted/session` | anyone signed in | `{account, username, operator, approval, placement?}`; the web build uses it to show the pages below |
| `GET /api/submissions?state=open\|all\|<state>&limit=` | the owner | `{submissions, counts}`, their own, newest first |
| `GET /api/submissions/{id}`, `POST /api/submissions/{id}/cancel` | the owner (404 for anyone else; the operator may read) | the submission; cancel only while `pending` (409 otherwise) |
| `GET /api/operator/overview` | an operator (403 otherwise) | `{hardware: {gpu, cpu, memory, disk}, queue: {pending, approved, started, pending_seconds}, accounts: {active, limit}}` |
| `GET /api/operator/submissions?state=&limit=` | an operator | `{submissions, counts}` of every account, with the estimate priced at today's prices |
| `GET /api/operator/devices` | active staff superuser | recent GPU status, engine support, minimum memory and opaque slot revisions |
| `POST /api/operator/submissions/{id}/approve` | an operator | optional `note`, `deadline_seconds` (60 to 31536000) and superuser-only `target`. Returns 409 if the item has already been decided |
| `POST /api/operator/submissions/{id}/reject` | an operator | body `{note?}` |
| `POST /api/operator/submissions/{id}/stop` | an operator | stops a started job through its owner's process; 409 otherwise |

A submission is `{id, kind: screen \| cabs.flex \| cabs.peptide \| cabs.dock \| example, title, summary, state: pending \| approved \| starting \| started \| finished \| rejected \| cancelled \| failed, created_at, decided_at, decided_by, note, started_at, owner: {id, username}, estimate, placement, result: {run_id \| study_id \| screen_id, outcome?}, error: {code, title, cause}, limits: {deadline_seconds}, stopped, queue: {position, ahead_seconds}}`. `estimate` is the document of API_CONTRACT 8.18, made by the owner's own process when the job was sent. `stopped` is true when the gateway stopped a started job, by hand or at its time limit. `python apps/pilot/manage.py submissions list|show|approve|reject` does the same decisions from a shell.

## Example accounts and jobs

Django handles password hashing, sessions and CSRF protection. Registration takes a username and password. Results, submitted structures and downloads belong to the account that created them. One example worker processes these jobs in order, marks interrupted runs as failed on restart to avoid double execution and removes results older than 30 days. The short example also waits for operator approval for non-staff accounts.

## Choosing an engine

AutoDock-GPU, GNINA and Vina-GPU provide docking results. Boltz-2 and DynamicBind provide model predictions with their own score definitions and coordinate frames. Use **Skip the alignment** for Boltz-2 on this offline station. The service uses the upstream PyTorch path without optional compiled kernels. Upload a PDB structure for DynamicBind. Each account has its own embedding cache. CellGemma estimates a cellular expression response and produces no docking pose. It waits for 19 GiB of free VRAM to allow for the BF16 model and CUDA context. A full-length response took about eight minutes on the test station. Check the engine, units, reference frame and provenance on each result before comparing predictions.

## Cold starts after host updates

When a tester opens a workspace, a fresh native process must establish its own Landlock and syscall restrictions. The service allows individual files under `/etc`. A package update can atomically replace the loader cache, leaving the original service unable to read the new file. The station loads `libseccomp.so.2` by its ABI name without launching [library discovery tools](https://docs.python.org/3.12/library/ctypes.html#finding-shared-libraries). A missing library or failed rule aborts startup. Never broaden the service's filesystem rules to work around a failure.

Run `python manage.py test pilot.test_station_filter` on a Linux deployment host. The test installs the real filter in a disposable process with an unreadable cache. To check a release, open a **fresh** test account and fetch `/api/system` and `/api/runs`. The login screen and `/api/hosted/session` can both work while station startup fails. Review the gateway journal on a 503 before attributing it to GPU load.

## Where a batch runs

Expand **Shared test workbench** on Home to check remote workstation capacity. The GPU readout in the top bar describes the coordinator. Remote readiness is a recent observation. Device availability and free memory can change after the check. Each batch uses one GPU. In Automatic mode, successive batches can use different workstations.

Active staff superusers can choose a target on **Operator** for the next approval, in the approval dialog, or in **Review** for their own screen. They can also choose an available device on the short example form. The account role grants no operating system privileges.

| Choice | Effect |
|---|---|
| Automatic | Select an eligible device for each batch. |
| Best fit | Pin the smallest ready GPU that fits every requested engine's memory floor. Lower load and temperature break ties. |
| Most free | Pin the ready GPU with the most free memory at selection time. |
| Any GPU | Keep every GPU batch on one machine. |
| GPU row | Pin the checked physical device on its machine. |

The graticule shows free memory. The vertical mark is the admission minimum for the most demanding sequential stage. Actual memory use, power and completion time vary. The recommendation shortcuts pin a card once. Refreshes never change a manual choice. The workbench waits if a compatible pinned GPU is busy and refuses an offline, changed or incompatible device. A worker that cannot represent the requested command fails that batch without switching machines.

The gateway accepts a public `target` on approval or `X-Ligandry-Target` on a direct screen. The browser includes the opaque revision for an exact GPU. The command `manage.py submissions approve ID --by USER --target workstation:0` resolves the current inventory under the same role checks. Native assignment headers are created by the gateway only. The broker and the chosen worker both recheck the device before handing over any job files.

Open **Sealed Record** to see the workstation assigned to each batch. For a remote GPU, expand **Worker runtime fingerprint** to see its driver, hardware check time and SHA-256 identifier. The coordinator fingerprint describes the host that prepared the run. An assignment alone does not mean a batch completed. Check the results and run log for its outcome. If a connection is lost after handoff, the workbench reports the interruption without silently repeating the batch.

See the [compute pool operations guide](deploy/COMPUTE_POOL.md) to configure, test or disable remote execution. Standalone installations do not need SSH or the broker.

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
"$pilot_software/bench-venv/bin/python" -IB apps/pilot/deploy/stamp_release.py "$pilot_revision"
```

The last command checks the release directory, tracked files and package contents against the requested commit. It writes `ligandry/_build_info.json` inside the read-only release. A station verifies the package SHA-256 before using the full revision in new screen records. It has no access to Git metadata. A missing or mismatched stamp cannot establish the revision. Existing records keep their original provenance.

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
"$pilot_software/bench-venv/bin/python" apps/pilot/manage.py migrate
"$pilot_software/bench-venv/bin/python" apps/pilot/manage.py test pilot
```

### Installing the full workbench runtime

The short example can retain its own minimal runtime. For all workbench engines, create a second prefix at its final path. The installer uses pinned component manifests. Secure any necessary model licences and local access before installation. Allow space for the model files, build cache and CPU tools in addition to the six engines. The initial engine installation alone occupied approximately 56 GiB on the Linux station.

```bash
export LIGANDRY_HOME="$pilot_software/runtime-spectrum"
export LIGANDRY_DATA="$pilot_software/qualification-spectrum"
export PYTHONPATH="$pilot_source"
"$pilot_software/bench-venv/bin/python" -m ligandry install --prefix "$LIGANDRY_HOME" --profile minimal --with autodock-gpu,rdkit-meeko,gnina,vina-gpu,boltz2,dynamicbind,cellgemma,cabs-flex,pose-validity,ligand-protonation,p2rank -y
"$pilot_software/bench-venv/bin/python" -m ligandry doctor --prefix "$LIGANDRY_HOME"
```

Before promotion, run a staged signed-in upload through each adapter, verify exports and check that another account cannot access the result. Keep the model cache, installer logs, station state and credentials outside the served tree. Copy the qualified per-engine health records from the qualification directory into the pilot state's `engine/engines` directory. Write only the absolute `LIGANDRY_HOME` assignment for the second prefix to `$pilot_config/workbench.env` with permissions 0600. The web unit reads this after `pilot.env`. Both runtimes are mounted read-only. Keep an independent backup of the old web unit, health records and environment file. Check active native processes and the example queue before restarting. The original web unit can be restored independently of the worker and tunnel.

### CPU tools and isolation checks

The full prefix includes PoseBusters checks, ligand protonation, P2Rank and CABS-flex. These tools run on the coordinator. P2Rank extracts its JVM helper in a private temporary job folder. The hosted CABS-flex probe writes its cache inside each account's own workspace. A station cannot modify the engine installation or run an executable from an upload.

CABS-flex is optional on Linux x86-64. It uses three environments for simulation, all-atom reconstruction and compilation. The supervisor accepts only validated dimensions and flags over a local socket, then builds from the installed source in `$LIGANDRY_PILOT_STATE/cabs-builds`. Both layers of filesystem isolation must allow the station to execute these builds. Only the supervisor side can write to that directory. Restart the web service after adding this component so its outer policy includes the build directory. Hosted studies still require operator approval. Cyclic peptides and disulfide bridges require the separately licensed MODELLER component, which this installation omits.

Run the following check with the pinned checkout and a fresh private state directory. The short local check exercises both filesystem policies and verifies the origin of the compiled engine. It does not read live account state or contact the production dispatcher. Use a short path for the Unix sockets.

```bash
(
  set -eu
  umask 077
  bench="$pilot_software/bench-venv/bin/python"
  pilot="$pilot_source/apps/pilot"
  export PYTHONPATH="$pilot_source:$pilot"
  export LIGANDRY_HOME="$pilot_software/runtime-spectrum"
  export LIGANDRY_WEB_DIR="$pilot/workbench"
  export LIGANDRY_PILOT_THREADS=4 LIGANDRY_PILOT_APPROVAL=1
  export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
  scratch=$(mktemp -d "$pilot_state/preflight.XXXXXXXX")
  trap 'rm -rf -- "$scratch"' EXIT
  export LIGANDRY_PILOT_STATE="$scratch" LIGANDRY_DATA="$scratch/engine"
  export LIGANDRY_POOL_SOCKET="$scratch/pool/broker.sock"
  export LIGANDRY_PILOT_KEY
  LIGANDRY_PILOT_KEY=$("$bench" -c 'import secrets; print(secrets.token_urlsafe(60))')
  mkdir "$scratch/pool" "$scratch/engine"
  "$bench" -B "$pilot/manage.py" migrate --noinput
  "$bench" -IB "$pilot/deploy/isolate.py" web "$bench" -B "$pilot/check_cabs.py"
)
```

Before opening the service, use two staged accounts to verify the CPU actions, exports and separation of saved results. Approve a study through the staging queue and verify that only its owner can read the completed models.

The web and worker service templates in `deploy/` use `@REPO_DIR@` for the pinned release checkout and `@PILOT_DIR@` for its `apps/pilot` directory. Install the rendered units in `~/.config/systemd/user/`. The gateway and per-account processes import Ligandry from the pinned checkout. Management commands use that same checkout even when the environment contains an older wheel. Both services use the checked bench environment because the queue imports the gateway’s HTTP client. The example keeps its separate minimal engine prefix. The worker has a read-only checkout and engine runtime, a writable private state directory, and local Unix sockets for GPU access. The local database and the signing key should be backed up together.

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
