# Ligandry on AMAZONIA WORKS

Registered testers can run AutoDock-GPU on the workstation at [the pilot](https://ligandry.amazoniaworks.com/ligandry/). The project card on the institutional site opens the same application at [AmazôniaWorks](https://amazoniaworks.com/ligandry/) after the site's existing login. Each origin has its own browser session. The tester account works on both.

The teaching target is the first biotin pocket of the biological tetramer in [PDB 1STP](https://www.rcsb.org/structure/1STP). The preparation script verifies the decompressed assembly's SHA-256, gives the four subunits distinct chain IDs, removes water and bound ligands, and uses Ligandry to protonate the protein at pH 7.4 and prepare PDBQT files. The box is 20.25 Å on each side, centered on the heavy-atom centroid of the experimental biotin. The fixed library contains D-biotin in its carboxylate form, caffeine and nicotinamide. Testers can also enter one small molecule in SMILES format.

Each submission uses Ligandry's preparation, grid builder, AutoDock-GPU adapter and result parser. It runs ten searches per molecule, reads the best completed pose, and saves scores, coordinates, seed, grid, engine version, device and input digests. CSV contains the ranking, PDBQT the best pose for each molecule, and JSON the full pilot record. The viewer draws heavy atoms and infers bonds by distance. Scores are model estimates in kcal/mol.

## Accounts and jobs

Django handles password hashing, sessions and CSRF protection. Registration takes a username and password. Results, submitted structures and downloads belong to the account that created them. The single GPU worker serializes jobs, restores an interrupted job to the queue, and removes results older than 30 days. The web service accepts one active job per account, up to twelve submissions in a rolling 24-hour period and twenty waiting jobs in total.

## Workstation setup

Run these commands from the Ligandry checkout on the Linux station. The web service and GPU worker run from a separate checkout pinned to the deployed commit. The web process binds to loopback port 19460. A dedicated Cloudflare Tunnel connects that port to `ligandry.amazoniaworks.com`. Only this Django application is exposed. The native desktop server, installer, local file chooser, remote execution backends and account database are outside the HTTP interface.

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
"$pilot_software/venv/bin/python" apps/pilot/manage.py test pilot
```

The web and worker service templates in `deploy/` use `@REPO_DIR@` for the pinned release checkout and `@PILOT_DIR@` for its `apps/pilot` directory. Install the rendered units in `~/.config/systemd/user/`. The worker has a read-only checkout and engine runtime, a writable private state directory, and local Unix sockets for GPU access. The local database and the signing key should be backed up together.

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
