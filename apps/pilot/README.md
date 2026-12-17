# Ligandry on AMAZONIA WORKS

Registered testers can use [the full six-engine workbench](https://ligandry.amazoniaworks.com/) or run a short AutoDock-GPU example through the same queue at [the pilot](https://ligandry.amazoniaworks.com/ligandry/). The project card on the institutional site opens the same application at [AmazôniaWorks](https://amazoniaworks.com/ligandry/) after the site's existing login. Each origin has its own browser session. The tester account works on both.

The teaching target is the first biotin pocket of the biological tetramer in [PDB 1STP](https://www.rcsb.org/structure/1STP). The preparation script verifies the decompressed assembly's SHA-256, gives the four subunits distinct chain IDs, removes water and bound ligands, and uses Ligandry to protonate the protein at pH 7.4 and prepare PDBQT files. The box is 20.25 Å on each side, centered on the heavy-atom centroid of the experimental biotin. The fixed library contains D-biotin in its carboxylate form, caffeine and nicotinamide. Testers can also enter one small molecule in SMILES format.

Each submission uses Ligandry's preparation, grid builder, AutoDock-GPU adapter and result parser. It runs ten searches per molecule, reads the best completed pose, and saves scores, coordinates, seed, grid, engine version, device and input digests. CSV contains the ranking, PDBQT the best pose for each molecule, and JSON the full pilot record. The viewer draws heavy atoms and infers bonds by distance. Scores are model estimates in kcal/mol.

## Full workbench

[Open the full workbench](https://ligandry.amazoniaworks.com/). Sign in or register with the same Ligandry account. The workbench is in English. The account page and the short example support English and Portuguese. If you enter through the institutional domain, the dedicated host asks for its own sign-in.

Use non-confidential test data. The coordinator may send the inputs for a batch to a compute workstation over an encrypted connection. Under **Targets**, upload a receptor. Under **Molecules**, upload an uncompressed ligand set. Choose **New screen**, select those inputs, choose an installed engine, set the search box when required and review the plan. **Screens** retains results, poses and exports. The account icon returns to the example and sign-out page.

- Maximum request sizes are 16 MiB including multipart framing and 1 MiB for JSON. Use up to 32 ligands with AutoDock-GPU, GNINA and Vina-GPU. A screen including Boltz-2, DynamicBind or CellGemma accepts up to two molecules. The maximum box edge is 45 Å. Choose one replicate, up to 50 LGA runs and at most two workers per engine. Start with the balanced preset. The server rejects out-of-range plans without changing their parameters.
- Each account has one native process and a private data directory. Up to seven workspaces can be active when the pool is enabled, or five on a standalone station. Idle processes exit after 15 minutes. The gateway checks for a 2 GiB workspace before accepting writes. A running job can temporarily exceed that threshold. After 30 days of inactivity the gateway removes the workspace. Download results you need to keep.
- All six engines share GPU reservations with the example queue. The coordinator first tries a compatible, available remote GPU, then its own GPU under the original lock. A queued local batch releases its lock if free VRAM falls below the engine threshold. The wait and the computation each have a 15-minute deadline. Paused screens release the GPU between batches. Native jobs can be interrupted by workstation shutdown. Installers, server paths, external lookups, user-configured backends, general scripting and unbounded batch operations are disabled here. Local installations retain their native capabilities.
- One ASGI process validates the live Django session on every request, checks mutation origins, filters API routes and streams private events and results through account-specific Unix sockets. The site forwards no browser cookies to native processes. Never expose a native listener or the account data directory.
- The web unit requires Linux [Landlock](https://docs.kernel.org/userspace-api/landlock.html) ABI 5 or higher and libseccomp. Isolated processes use filesystem allowlists and block outgoing connections. CUDA needs to name its own threads in procfs, so the launcher applies each batch's restrictions in its own process before reading command data. No elevated privileges are needed. Keep the installed engine and deployment read-only. If confinement or GPU setup fails, diagnose it in a separate preflight service.

## Example accounts and jobs

Django handles password hashing, sessions and CSRF protection. Registration takes a username and password. Results, submitted structures and downloads belong to the account that created them. One example worker processes these jobs in order, restores an interrupted example to the queue on restart and removes results older than 30 days. The web service accepts one active job per account, up to twelve submissions in a rolling 24-hour period and twenty waiting jobs in total.

## Choosing an engine

AutoDock-GPU, GNINA and Vina-GPU provide docking results. Boltz-2 and DynamicBind provide model predictions with their own score definitions and coordinate frames. Use **Skip the alignment** for Boltz-2 on this offline station. The service uses the upstream PyTorch path without optional compiled kernels. Upload a PDB structure for DynamicBind. Each account has its own embedding cache. CellGemma estimates a cellular expression response and produces no docking pose. It waits for 19 GiB of free VRAM to allow for the BF16 model and CUDA context. Each molecule gets a separate 15-minute batch. A full-length response took about eight minutes on the test station. Check the engine, units, reference frame and provenance on each result before comparing predictions.

## Where a batch runs

Expand **Shared test workbench** on Home to check remote workstation capacity. The GPU readout in the top bar describes the coordinator. Remote readiness is a recent observation. Device availability and free memory can change after the check. Each batch uses one GPU and different batches can run on different workstations.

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
"$pilot_software/bench-venv/bin/python" -m ligandry install --prefix "$LIGANDRY_HOME" --profile minimal --with autodock-gpu,rdkit-meeko,gnina,vina-gpu,boltz2,dynamicbind,cellgemma -y
"$pilot_software/bench-venv/bin/python" -m ligandry doctor --prefix "$LIGANDRY_HOME"
```

Before promotion, run a staged signed-in upload through each adapter, verify exports and check that another account cannot access the result. Keep the model cache, installer logs, station state and credentials outside the served tree. Copy the qualified per-engine health records from the qualification directory into the pilot state's `engine/engines` directory. Write only the absolute `LIGANDRY_HOME` assignment for the second prefix to `$pilot_config/workbench.env` with permissions 0600. The web unit reads this after `pilot.env`. Both runtimes are mounted read-only. Keep an independent backup of the old web unit, health records and environment file. Check active native processes and the example queue before restarting. The original web unit can be restored independently of the worker and tunnel.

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
