# Operating the Ligandry compute pool

The [hosted workbench](../README.md) runs on one coordinator. Registered accounts keep their sessions, projects and results there. The coordinator calls workers over SSH. No remote HTTP listener, public compute endpoint, shared home directory or interactive service login is needed.

## Check service health

From the pinned checkout on the coordinator, run the following as the service owner.

```bash
systemctl --user is-active amazoniaworks-ligandry-{web,worker,pool,tunnel}.service
journalctl --user -u amazoniaworks-ligandry-pool.service -n 20 --no-pager
cd apps/pilot
python3 -B -m compute_pool.doctor
python3 -B -m compute_pool.doctor --verify-idle
```

The first check reads capacity without submitting work. The second briefly leases each idle card in turn. Inside the engine sandbox, it verifies isolation, one visible CUDA device, a 1 MiB device-memory round trip and matching CUDA and OpenCL UUIDs. It never starts a model. A missing engine, a failed probe or an unreachable or mismatched worker gives a nonzero exit. Skipped and busy cards are untested. Check the reported GPU count against the expected inventory after hardware changes.

Home reads an authenticated, private snapshot. It omits addresses, UUIDs, processes and paths. The broker refreshes at about 27-second intervals and on assignments and releases. After 75 seconds without an update the UI treats remote capacity as unknown. A browser refresh cannot start SSH.

## Scheduling and recovery

- A station can request up to two batches concurrently. The broker rotates among configured workers. Each worker chooses the smallest qualifying card and takes an exclusive file lock by UUID. Multiple stations and the example queue contend for the same locks. Affinity, RAM and free disk are checked on the worker.
- Remote admission skips active compute applications, loads above 25%, temperatures at or above 82 °C, free scratch below 10 GiB and available RAM below 8 GiB. Engine-specific free VRAM floors are in [contract.py](../compute_pool/contract.py). A zero-memory desktop helper is handled separately. A GPU previously in use becomes eligible when it clears these checks. Other applications can still start after admission.
- Before any input transfer, the first assignment tests the card. The result expires after 24 hours, or on reboot, driver change, GPU device mapping change or worker release change. The worker exposes only the matched device minor to the engine. The broker checks the pinned host key, release ID and lease metadata before handing the stream to a confined process.
- In automatic mode a station can try another worker or the coordinator when a worker is offline, incompatible or busy. Unsupported command shapes stay local. A machine selection restricts each dispatched batch to that machine. A GPU selection also binds its device identity. There is no failover outside the choice. A busy device can become available during the admission period. An expired selection or an incompatible assignment fails closed.
- For a device choice, use a matched worker and broker release. Rebuild the signed-off worker manifests after changes to the worker code, check each release ID and pin the matching fingerprint on the coordinator. The worker validates the index and device tag before taking inputs. The browser receives a short opaque revision for each slot, never the UUID or worker configuration. No job is sent twice by the broker. After handoff, a disconnect cancels the remote work and causes the batch to fail. Check the run log before submitting another run. A hard host crash can leave a temporary job directory until the next exclusive lease of that same card.
- The full workbench waits for GPU admission without a deadline, for a machine selection as for automatic routing, unless `LIGANDRY_GPU_WAIT_SECONDS` is set; a queued batch can be cancelled at any time. On the coordinator's own GPU a batch is stopped only at the limit the operator set (`LIGANDRY_GPU_RUN_SECONDS`, or the time limit given when approving the job). A worker stops a run only when its engine ends or when the coordinator closes the ssh stream (Stop, or the time limit given when approving the job): end of file on the stream is cancellation and the worker kills the engine. It has no wall-clock or CPU-time limit of its own, except that a diagnostic which hangs is still cut off by its own deadlines. A worker that runs a bundle from before this change keeps its old 15-minute and one-hour limits until it is updated (see Update or roll back). It checks file names, byte counts and SHA-256 digests before promoting returned files. Worker files are temporary. Account retention applies on the coordinator.
- `observed.execution_nodes` in a sealed record distinguishes the coordinator from each assigned device. Remote entries include the worker command, runtime fingerprint, driver, card identity, verification time and, if returned, the exit status. A fingerprint identifies the installed release and its group digests. It is not a live attestation of every model byte.

## Prepare a worker

Use the site's approved SSH administration channel. Keep provisioning accounts separate from compute identities. Use a Linux host with NVIDIA CUDA and OpenCL, SSH, Python 3.10 or later, bubblewrap, libseccomp and working unprivileged user namespaces. Check mount space, existing workloads and driver compatibility first. No service changes to GPU drivers, power limits or clocks are needed.

1. Create a dedicated locked system account and group named `ligandry-node` with home `/var/lib/ligandry-node` and shell `/bin/sh` for the forced command. Give it no sudo access. Keep its home and SSH configuration root-owned. Never replace an operator's key file.
2. Choose a dedicated root-owned storage base on a mounted volume, mode 0711. Inside it create `jobs` owned by the worker, mode 0700, and a private staging directory on the same filesystem. Use a new versioned directory such as `runtime-v2` for each runtime update. Keep the previous runtime until all older leases have finished.
3. On the coordinator use a unique Ed25519 key for each worker under `~/.config/amazoniaworks-ligandry/compute/`. Set the directory mode to 0700 and private files to 0600. Verify the host key through the administrator and pin it in this directory's `known_hosts`. Send only the public service key to the worker. The service never uses the SSH agent or a password.
4. Select the files in `GROUPS` in [pool_runtime.py](pool_runtime.py) from a qualified installation. Include the standalone Python tree as `python312`. Preserve file modes and symlinks and exclude Git metadata and bytecode. Use a fresh staging tree containing only the selected components. Exclude workspaces, credentials, caches outside the selected groups and all user uploads. Ensure distribution and use are permitted by the relevant model licences.
5. Compute a source manifest with `python3 -IB pool_runtime.py ROOT native dynamicbind cellgemma boltz2 --standalone PYTHON_ROOT`. On a CUDA 12 worker use `--cuda12` at both ends and omit the Boltz-2 GPU packages selected by `gpu_package()` during transfer. This reuses the checked CUDA 12 libraries from the CellGemma environment. Install CellGemma before Boltz-2 in this case. For an older glibc, qualify the Boost filesystem library on the worker's OS and include that compatible library in the final native digest.
6. Verify the installer and manifest digests independently. In a trusted staging tree, run `python3 -IB pool_runtime.py STAGE native dynamicbind cellgemma boltz2 --install ABSOLUTE_RUNTIME --manifest MANIFEST` as root, adding the CUDA flag if applicable. Staging and destination must share a filesystem. The installer refuses an existing group. Save the printed post-install JSON summaries in a single object keyed by group. To recheck an installed runtime use `python3 -IB pool_runtime.py ABSOLUTE_RUNTIME native dynamicbind cellgemma boltz2` without exclusions. Compare these hashes before every promotion.
7. From the checkout, build a new bundle using `python3 apps/pilot/deploy/build_pool_bundle.py OUTPUT --name NODE --base ABSOLUTE_BASE --runtime runtime-v2 --installed INSTALLED_JSON --public-key PUBLIC_KEY`. The output directory must be new. Transfer to trusted staging, compare the SHA-256 of `SHA256SUMS` with the builder's output and run `sha256sum --check --status SHA256SUMS` before running `/bin/sh install-pool-node.sh` as root from that directory. The active link is `/opt/ligandry-node/current`. Keep the prior link target for rollback. Only an approved worker bundle should be installed with privileges.

A coordinator that disappears without closing the connection (a power cut, a cut network) is noticed by the worker's `sshd` only through TCP keepalive, which can take hours, and the engine keeps the card until then. To let a worker reclaim its card within about two minutes, give the account `ClientAliveInterval 30` and `ClientAliveCountMax 4` in a `Match User ligandry-node` block of `/etc/ssh/sshd_config.d/ligandry-node.conf` and reload `sshd`.

The worker account accepts one restricted key. Its fixed command handles status, a fixed diagnostic or an allowlisted engine ticket. Engine execution uses a new bubblewrap namespace without network access, read-only code and runtime, one writable job directory, isolated temporary storage, process limits and a syscall filter. No broker key is mounted there.

## Connect the coordinator

Use `nodes.json` in the private compute directory. The following is a placeholder example. Use an operator-verified address and the exact `runtime_id` from the local bundle's `config.json`. The node name must match the private key filename. Omitting `engines` selects all six.

```json
{
  "worker": {
    "address": "192.0.2.1",
    "runtime": "sha256:REPLACE_WITH_THE_64_HEX_DIGITS_FROM_THE_BUNDLE"
  }
}
```

Render the three service templates as described in the [workbench setup](../README.md). Use the same pinned checkout for the web service, example worker and broker. Create `~/.local/state/amazoniaworks-ligandry/pool` with mode 0700. Start the broker first and run the operator checks. Install [compute-pool.conf](compute-pool.conf) into both the web and worker service drop-in directories. The broker is a soft dependency. The web and worker processes remain usable when the broker is unavailable.

```bash
systemctl --user daemon-reload
systemctl --user enable --now amazoniaworks-ligandry-pool.service
for name in web worker; do
    dest="$HOME/.config/systemd/user/amazoniaworks-ligandry-$name.service.d"
    install -d -m 0700 "$dest"
    install -m 0644 apps/pilot/deploy/compute-pool.conf "$dest/compute-pool.conf"
done
systemctl --user daemon-reload
```

Before restarting, check the example queue and the private `/_busy` endpoint on every live station socket. When idle, restart the web and worker units. Check the service journal for the three filesystem isolation checks. Verify that a signed-out capacity request gets 401. Test a registered submission, verify its record and confirm a second account cannot fetch it. Inspect GPU assignments and service logs without copying session cookies, input data or operator credentials.

## Update or roll back

Keep a backup of rendered units, drop-ins and the private node configuration. When changing a node's bundle, update its release pin and restart the broker only after draining active work. The worker's `node.py` and `sandbox.py` are part of its fingerprint, so the release that removed the worker's wall-clock and CPU limits needs a new bundle on every worker: build it with step 7 above, install it on one worker at a time while no lease is active on it, pin its new runtime ID in `nodes.json` and restart the broker. Do the install and the pin together for each worker: between the two, the runtime the worker reports and its pin disagree, so the broker refuses it and its work runs locally. A worker that has not been updated keeps working with its old bundle and old pin, and keeps its old limits. A mismatched node is rejected. To revert a node, restore its previous root-owned release link and matching pin. Restore the corresponding key if it was rotated.

To return to local-only execution, drain work, remove only the two `compute-pool.conf` drop-ins, reload the user service manager and restart the web and example worker units. Disable and stop the broker. Restore the previous pinned units if the coordinator release itself must be reverted. No change to the Cloudflare tunnel, account database or GPU drivers is necessary. Revoke a retired worker by removing its dedicated authorized key and its broker entry.
