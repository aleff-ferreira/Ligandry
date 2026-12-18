"""Account-local CUDA launcher.

Landlock grants access to a concrete /proc/<pid>/task directory. CUDA names its
worker threads there, so the engine needs its *own* ruleset applied after fork.
Keep the API and the engine equally confined. No process gets global proc access.
"""
import fcntl
import json
import os
import select
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path


# Conservative admission thresholds, in MiB. No allocation is guaranteed once
# another independent application starts using the device.
MINIMUM = {"autodock-gpu": 512, "gnina": 640, "vina-gpu": 2560,
           "boltz2": 12288, "dynamicbind": 9216, "cellgemma": 19456}
TICKETS = tuple(MINIMUM)


def seconds(name):
    """Return a positive configured deadline or None for an unset limit."""
    try:
        value = float(os.environ.get(name) or 0)
    except ValueError:
        return None
    return value if value > 0 else None


def available_mib():
    """Fixed query in the supervisor. No arguments or environment from the request."""
    try:
        value = subprocess.check_output(
            ["/usr/bin/nvidia-smi", "-i", "0", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=4,
            env={"PATH": "/usr/bin:/bin", "LANG": "C"})
        return int(value.strip())
    except (OSError, ValueError, subprocess.SubprocessError):
        return 0


def reserve(gpu, reply, minimum=0, log=None, remote=None, *, wait=None, remote_only=False, local_check=None):
    """Never hold the GPU lock while waiting for another application to release VRAM."""
    disconnected = select.poll()
    disconnected.register(reply, select.POLLRDHUP | select.POLLHUP | select.POLLERR)
    deadline = time.monotonic() + wait if wait else None
    notice = next_remote = 0.0
    while not disconnected.poll(0):
        if deadline is not None and time.monotonic() >= deadline:
            if log:
                log.write(b"GPU queue timed out. No compute started. Try again later.\n")
            return False
        if remote is not None and time.monotonic() >= next_remote:
            assignment = remote()
            if assignment:
                return assignment
            next_remote = time.monotonic() + 8
        if remote_only:
            if log and time.monotonic() >= notice:
                log.write(b"Waiting for the selected worker. No fallback is permitted. You can cancel while queued.\n")
                notice = time.monotonic() + 60
            if disconnected.poll(500):
                break
            continue
        try:
            fcntl.flock(gpu, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if disconnected.poll(150):
                break
            continue
        ready = local_check() if local_check else (not minimum or available_mib() >= minimum)
        if ready:
            return True
        fcntl.flock(gpu, fcntl.LOCK_UN)
        if log and time.monotonic() >= notice:
            log.write(b"Waiting for free GPU memory. You can cancel while queued.\n")
            notice = time.monotonic() + 60
        if disconnected.poll(4000):
            break
    return False


def commands(prefix):
    """All executables and worker scripts are resolved from read-only installations."""
    from ligandry.engines import REGISTRY
    programs = {}
    for key, engine in REGISTRY.items():
        if key not in {"autodock-gpu", "gnina", "vina-gpu", "boltz2", "cellgemma", "dynamicbind"}:
            continue
        status = engine.detect(prefix)
        if not status.installed or not status.executable:
            continue
        exe = status.executable
        if key == "dynamicbind":
            exe = prefix / "envs/dynamicbind/bin/python"
        programs[str(exe)] = (key, engine.environment(prefix))
    return programs


def launch_spec(programs, prefix, root, folder, argv):
    """Verify the command shape again after entering the account sandbox."""
    job = Path(folder).resolve(strict=True)
    if not job.is_relative_to(root.resolve()) or job == root or not job.is_dir():
        raise ValueError("job")
    exe, *args = argv
    key, extra = programs[exe]
    cwd = job
    scripts = Path(__file__).resolve().parents[2] / "ligandry/engines"
    env = {**os.environ, **extra, "HF_HUB_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1",
           "TRANSFORMERS_OFFLINE": "1", "TOKENIZERS_PARALLELISM": "false", "MKL_NUM_THREADS": "2",
           "PYTHONDONTWRITEBYTECODE": "1", "PYTHONSAFEPATH": "1", "NVIDIA_TF32_OVERRIDE": "0"}
    env.update(USER="ligandry", LOGNAME="ligandry", TORCHINDUCTOR_CACHE_DIR=str(Path(env["TMPDIR"]) / "inductor"),
               TRITON_CACHE_DIR=str(Path(env["TMPDIR"]) / "triton"))
    # No inherited access to the queue, user-supplied Python program or shell.
    for name in ("LIGANDRY_GPU_FD", "LIGANDRY_GPU_CLIENT", "LIGANDRY_GPU_LOCK", "LIGANDRY_POOL_SOCKET", "LIGANDRY_JOB_PLACEMENT"):
        env.pop(name, None)
    if key == "vina-gpu" and Path("/etc/OpenCL/vendors/nvidia.icd").is_file():
        # Prefer the installed NVIDIA driver. PoCL writes into the read-only
        # installation and cannot build its kernel cache in this sandbox.
        env["OCL_ICD_VENDORS"] = "/etc/OpenCL/vendors"
        env.pop("POCL_CACHE_DIR", None)
    if key == "autodock-gpu":
        valid = args[:2] == ["--filelist", "filelist.txt"]
    elif key in ("gnina", "vina-gpu"):
        flags = ["-r", "-l", "-o"] if key == "gnina" else ["--receptor", "--ligand", "--out"]
        valid = (len(args) >= 6 and args[:6:2] == flags and Path(args[5]).resolve().parent == job
                 and "--opencl_binary_path" not in args and "--config" not in args)
    elif key == "boltz2":
        cache = str(prefix / "components/boltz2/models")
        valid = (args[0] == "predict" and args[2:4] == ["--out_dir", str(job)]
                 and Path(args[1]).resolve().is_relative_to(job)
                 and args.count("--cache") == 1 and args[args.index("--cache")+1] == cache
                 and "--use_msa_server" not in args)
    elif key == "cellgemma":
        valid = (len(args) == 7 and args[:2] == [str(scripts / "cellgemma_worker.py"), "--request"]
                 and Path(args[2]).resolve().parent == job
                 and args[3:] == ["--workdir", str(job), "--model-dir", str(prefix / "components/cellgemma/model")])
    elif key == "dynamicbind":
        cwd = prefix / "components/dynamicbind/DynamicBind"
        valid = (args[:3] == [str(scripts / "dynamicbind_worker.py"), "--source", str(cwd)]
                 and args[3] == "--receptor" and args[5:11] == ["--ligands", str(job / "ligands.csv"),
                     "--workdir", str(job), "--esm", str(cwd.parent / "models/esm2_t33_650M_UR50D.pt")]
                 and args.count("--source") == args.count("--workdir") == args.count("--esm") == 1)
    else:
        valid = False
    if not valid:
        raise ValueError("command")
    return cwd, env


def serve(control, confine, ipc):
    prefix = Path(os.environ["LIGANDRY_HOME"])
    programs = commands(prefix)
    from compute_pool import client, inventory, placement
    pool = os.environ.get("LIGANDRY_POOL_SOCKET")
    if pool:
        if client.TICKETS != TICKETS:
            raise RuntimeError("Compute pool protocol mismatch")
    wait_limit, run_limit = seconds("LIGANDRY_GPU_WAIT_SECONDS"), seconds("LIGANDRY_GPU_RUN_SECONDS")
    while True:
        # Only the native station has the peer. Never bind a listening port or parse
        # command data in the supervisor. Each dispatcher owns at most one lease.
        packet, fds, flags, _ = socket.recv_fds(control, placement.MAX_PACKET, 2)
        if not packet:
            return
        if len(fds) != 2 or flags & (socket.MSG_CTRUNC | socket.MSG_TRUNC):
            for fd in fds:
                os.close(fd)
            continue
        # The supervisor holds the lock until it reaps the child, including on cancellation.
        # A paused screen holds no slot between batches. The example worker uses the same file.
        with socket.socket(fileno=fds[0]) as reply, os.fdopen(fds[1], "wb", buffering=0) as log, \
                open(os.environ["LIGANDRY_GPU_LOCK"], "rb") as gpu:
            ticket = packet[0] & 0x7f
            if ticket >= len(TICKETS):
                continue
            engine_id = TICKETS[ticket]
            try:
                pin = placement.parse(packet[1:].decode("ascii"))
            except ValueError:
                continue
            remote_only = bool(pin.node and pin.node != "coordinator")
            local_only = pin.node == "coordinator"
            dispatch = None
            if pool and not local_only and not packet[0] & 0x80:
                dispatch = lambda: client.lease(pool, engine_id, pin.token)
            if remote_only and dispatch is None:
                log.write(b"The selected worker cannot accept this batch. No alternate device was used.\n")
                continue
            local_facts = {}

            def local_ready():
                try:
                    card = inventory.coordinator_card()
                    if not card or not inventory.eligible(card, engine_id):
                        return False
                    if not pin.accepts("coordinator", inventory.public_gpu(card)):
                        return False
                    local_facts.update({k: card[k] for k in ("index", "name", "memory_mib", "driver", "capability")})
                    return True
                except (OSError, KeyError, ValueError, subprocess.SubprocessError):
                    return False

            try:
                assignment = reserve(gpu, reply, MINIMUM[engine_id], log, dispatch,
                                     wait=wait_limit or (900 if pin.node else None), remote_only=remote_only,
                                     local_check=local_ready if pool or local_only else None)
                if not assignment:
                    continue
            except (BrokenPipeError, ConnectionResetError):
                continue
            pid = os.fork()
            if pid == 0:
                try:
                    os.setsid()
                    control.close()
                    os.dup2(log.fileno(), 1)
                    os.dup2(log.fileno(), 2)
                    log.close()
                    confine(ipc, cuda=True)
                    folder, argv = json.loads(reply.recv(32768))
                    root = Path(os.environ["LIGANDRY_DATA"]) / "runs"
                    if programs[argv[0]][0] != engine_id:
                        os._exit(126)
                    cwd, env = launch_spec(programs, prefix, root, folder, argv)
                    os.chdir(cwd)
                    reply.close()
                    if assignment is not True:
                        os._exit(client.execute(assignment, engine_id, folder, argv, pin.label))
                    if pool or local_only:
                        client.receipt(Path(folder), {"node": "coordinator", "engine": engine_id,
                                                       "requested": pin.label, "gpu": local_facts,
                                                       "state": "assigned", "command": argv})
                        os.write(1, b"Processing on the local workstation.\n")
                    os.execve(argv[0], argv, env)
                except BaseException:
                    if assignment is not True:
                        os.write(1, b"Worker connection interrupted or output rejected. The batch was not retried.\n")
                    os._exit(126)
            if assignment is not True:
                # The confined child must be the sole remaining owner. Closing its
                # stream on cancellation tells ssh to release the worker as well.
                assignment[0].close()
            log.close()
            deadline = time.monotonic() + run_limit if run_limit else None
            while True:
                done, status = os.waitpid(pid, os.WNOHANG)
                if done:
                    break
                # A cancelled local command closes its private response socket.
                if (deadline is not None and time.monotonic() >= deadline) or reply in select.select([reply], [], [], .1)[0] and not reply.recv(1, socket.MSG_PEEK):
                    try:
                        os.killpg(pid, signal.SIGKILL)  # include model subprocesses
                    except ProcessLookupError:
                        os.kill(pid, signal.SIGKILL)
                    _, status = os.waitpid(pid, 0)
                    break
                time.sleep(.02)
            try:
                reply.sendall(str(os.waitstatus_to_exitcode(status)).encode())
            except OSError:
                pass


def build_configuration():
    """Where CABS-flex's simulation engine is built for a confined process: the compiler, the Fortran source and the folder of finished engines, all
    from the environment the gateway started this station with. None when CABS-flex is not installed here."""
    builds, compiler, source = (os.environ.get(name) for name in ("LIGANDRY_CABS_BUILDS", "LIGANDRY_CABS_FORTRAN", "LIGANDRY_CABS_SOURCE"))
    if builds and compiler and source and Path(compiler).is_file() and Path(source).is_file():
        return {"builds": Path(builds), "compiler": Path(compiler), "data0": Path(source)}
    return None


def serve_builds(control):
    """Build engines for the confined process on request, in a thread of the supervisor. The supervisor is not confined; the process that asks is.
    It can ask for nothing but a size (cabs_build.serve takes the compiler, the source and the folder from here, never from a request)."""
    settings = build_configuration()
    if settings is None:
        control.close()
        return
    from ligandry import cabs_build
    import threading
    threading.Thread(target=cabs_build.serve, kwargs=dict(control=control, workers=2, **settings), daemon=True, name="cabs-build").start()


def start(confine, ipc):
    supervisor, client = socket.socketpair(type=socket.SOCK_SEQPACKET)
    # Keep compilation separate. The GPU supervisors fork a confined process
    # for each ticket and must remain single-threaded.
    wanted = build_configuration() is not None
    if wanted:
        from ligandry import cabs_build
        builder, requester = socket.socketpair(type=socket.SOCK_SEQPACKET)
        if os.fork() == 0:
            client.close()
            supervisor.close()
            requester.close()
            try:
                cabs_build.serve(control=builder, workers=2, **build_configuration())
            finally:
                os._exit(0)
        builder.close()
    # Two concurrent dispatches per account, one local lock across all accounts.
    for _ in range(2 if os.environ.get("LIGANDRY_POOL_SOCKET") else 1):
        if os.fork() == 0:
            client.close()
            if wanted:
                requester.close()
            try:
                serve(supervisor, confine, ipc)
            finally:
                os._exit(0)
    supervisor.close()
    if wanted:
        os.environ["LIGANDRY_CABS_BUILD_FD"] = str(requester.detach())
    os.environ["LIGANDRY_GPU_FD"] = str(client.detach())
    os.environ["LIGANDRY_GPU_CLIENT"] = str(Path(__file__).resolve())


if __name__ == "__main__":
    with socket.socket(fileno=int(os.environ["LIGANDRY_GPU_FD"])) as control:
        local, remote = socket.socketpair(type=socket.SOCK_SEQPACKET)
        with local, remote:
            path = Path(sys.argv[1])
            engine_id = next(key for key in TICKETS if key in path.parts)
            ticket = TICKETS.index(engine_id)
            if os.environ.get("LIGANDRY_POOL_SOCKET"):
                # The isolated launcher may read this package, but cannot list
                # its parent (which also contains the gateway and settings).
                import importlib.util
                init = Path(__file__).resolve().with_name("compute_pool") / "__init__.py"
                spec = importlib.util.spec_from_file_location("compute_pool", init)
                module = importlib.util.module_from_spec(spec)
                sys.modules["compute_pool"] = module
                spec.loader.exec_module(module)
                from compute_pool.client import eligible
                if not eligible(engine_id, os.getcwd(), sys.argv[1:]):
                    ticket |= 0x80
            selector = os.environ.get("LIGANDRY_JOB_PLACEMENT", "").encode("ascii")
            socket.send_fds(control, [bytes([ticket]) + selector], [remote.fileno(), 1])
            remote.close()
            local.sendall(json.dumps([os.getcwd(), sys.argv[1:]]).encode())
            result = local.recv(32)
            sys.exit(int(result) if result else 126)
