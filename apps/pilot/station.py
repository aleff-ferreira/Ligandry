"""One native Ligandry operator per isolated account, reachable only on its private socket."""
import errno
import os
import resource
import socket
import sys
from pathlib import Path

import pyseccomp as seccomp
from landlock import FSAccess as FS, Ruleset, landlock_abi_version


def confine(ipc: Path, *, cuda=False):
    """Fail closed before loading any user data. The restrictions follow all native subprocesses."""
    if landlock_abi_version() < 5:
        raise RuntimeError("Station requires Landlock ABI 5 or later")
    access = Ruleset()
    read = FS.READ_FILE | FS.READ_DIR
    write = read | FS.WRITE_FILE | FS.TRUNCATE | FS.MAKE_DIR | FS.MAKE_REG | FS.REMOVE_DIR | FS.REMOVE_FILE | FS.REFER
    access.allow("/usr", sys.prefix, os.environ["LIGANDRY_HOME"], rules=read | FS.EXECUTE)
    access.allow(Path(__file__).resolve().parents[2] / "ligandry", "/proc/self", "/proc/driver/nvidia",
                 "/sys/devices", "/sys/bus/pci", "/etc/alternatives", rules=read)
    access.allow("/etc/ld.so.cache", "/proc/meminfo", "/proc/cpuinfo", "/proc/stat", "/proc/version", "/proc/sys/vm/mmap_min_addr",
                 "/etc/os-release", os.environ["LIGANDRY_GPU_LOCK"], rules=FS.READ_FILE)
    access.allow(Path(__file__).with_name("compute.py"), rules=FS.READ_FILE)
    if os.environ.get("LIGANDRY_POOL_SOCKET"):
        access.allow(Path(__file__).with_name("compute_pool"), rules=read)
    if cuda:
        if Path("/etc/OpenCL/vendors").is_dir():
            access.allow("/etc/OpenCL/vendors", rules=read)
        access.allow("/proc/self/task", rules=FS.WRITE_FILE | FS.TRUNCATE)
    access.allow("/dev/null", "/dev/urandom", "/dev/random", "/dev/nvidiactl", "/dev/nvidia0",
                 "/dev/nvidia-uvm", "/dev/nvidia-uvm-tools", rules=FS.READ_FILE | FS.WRITE_FILE | FS.IOCTL_DEV)
    access.allow(os.environ["LIGANDRY_DATA"], rules=write)
    builds = os.environ.get("LIGANDRY_CABS_BUILDS")
    if builds and Path(builds).is_dir():
        # Simulation engines the supervisor built for CABS-flex: this process may read and run them, never write them, so nothing it
        # writes can be run (the data folder above is still write-only).
        access.allow(builds, rules=read | FS.EXECUTE)
    access.allow(ipc, rules=read | FS.MAKE_SOCK | FS.REMOVE_FILE)
    policy = seccomp.SyscallFilter(defaction=seccomp.ALLOW)
    deny = seccomp.ERRNO(errno.EPERM)
    policy.add_rule(deny, "socket", seccomp.Arg(0, seccomp.NE, socket.AF_UNIX))
    for syscall in ("connect", "ptrace", "process_vm_readv", "process_vm_writev", "pidfd_getfd", "io_uring_setup",
                    "mount", "unshare", "setns", "bpf", "keyctl", "perf_event_open"):
        policy.add_rule(deny, syscall)
    access.apply()
    policy.load()


ipc = Path(sys.argv[1])

resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
# A guard against a runaway write, not a limit on jobs: the largest single file a process may write, 8 GiB unless the operator says otherwise.
largest = int(float(os.environ.get("LIGANDRY_PILOT_MAX_FILE_GIB") or 8) * (1 << 30))
resource.setrlimit(resource.RLIMIT_FSIZE, (largest, largest))

import compute

compute.start(confine, ipc)
confine(ipc)

import uvicorn
from ligandry import settings
from ligandry.api import capabilities, jobs, session
from ligandry.api.app import app
from ligandry.api.runstate import active
from starlette.responses import JSONResponse

settings.DEFAULTS["network"]["work_offline"] = True
settings.DEFAULTS["advanced"]["allow_server_paths"] = False
settings.DEFAULTS["computer"].update(gpus_allowed=[])                    # the processor is not limited here: the unit's own quota is the limit
try:
    allowed_threads = int(os.environ.get("OMP_NUM_THREADS") or 0)          # what the gateway set from LIGANDRY_PILOT_THREADS (else every processor but one)
except ValueError:
    allowed_threads = 0
if allowed_threads > 0:
    settings.DEFAULTS["computer"]["cpu_thread_limit"] = allowed_threads     # the threads a CABS-flex study uses to rebuild its models
settings.DEFAULTS["privacy"].update(model_downloads=False, pdb_fetch=False, compound_lookup=False)
capabilities.disable("remote_backends", "install_api", "limits_probe", "offline_bundle", "csv_gz_intake")
sid = session.redeem(session.mint_token(), loopback=True)


async def station(scope, receive, send):
    if scope["type"] == "http":
        if scope["path"] == "/_busy":
            with jobs._lock:
                busy = any(job.status in ("running", "queued", "waiting") for job in jobs._jobs.values())
            return await JSONResponse(bool(active()) or busy)(scope, receive, send)
        # Preserve the desktop guard. The bridge authenticates Django sessions independently
        # and discards both directions of Cookie/Set-Cookie.
        scope = dict(scope, client=("127.0.0.1", 1), server=("127.0.0.1", 8000),
                     headers=[*scope["headers"], (b"cookie", f"{session.COOKIE}={sid}".encode())])
    await app(scope, receive, send)


if __name__ == "__main__":
    uvicorn.run(station, uds=str(ipc / "api.sock"), access_log=False, proxy_headers=False,
                ws="none", loop="asyncio", log_level="warning", timeout_graceful_shutdown=5)
