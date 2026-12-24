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


def reserve(gpu, reply, minimum=0, log=None):
    """Never hold the GPU lock while waiting for another application to release VRAM."""
    disconnected = select.poll()
    disconnected.register(reply, select.POLLRDHUP | select.POLLHUP | select.POLLERR)
    deadline = time.monotonic() + 900
    notice = 0.0
    while not disconnected.poll(0):
        if time.monotonic() >= deadline:
            if log:
                log.write(b"GPU queue timed out. No compute started. Try again later.\n")
            return False
        try:
            fcntl.flock(gpu, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if disconnected.poll(150):
                break
            continue
        if not minimum or available_mib() >= minimum:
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
    for name in ("LIGANDRY_GPU_FD", "LIGANDRY_GPU_CLIENT", "LIGANDRY_GPU_LOCK"):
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
    while True:
        # Only the native station has the peer. Never bind a listening port or parse
        # command data in the supervisor. One batch at a time on this station.
        packet, fds, _, _ = socket.recv_fds(control, 1, 2)
        if not packet:
            return
        if len(fds) != 2:
            for fd in fds:
                os.close(fd)
            continue
        # The supervisor holds the lock until it reaps the child, including on cancellation.
        # A paused screen holds no slot between batches. The example worker uses the same file.
        with socket.socket(fileno=fds[0]) as reply, os.fdopen(fds[1], "wb", buffering=0) as log, \
                open(os.environ["LIGANDRY_GPU_LOCK"], "rb") as gpu:
            if packet[0] >= len(TICKETS):
                continue
            engine_id = TICKETS[packet[0]]
            try:
                if not reserve(gpu, reply, MINIMUM[engine_id], log):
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
                    os.execve(argv[0], argv, env)
                except BaseException:
                    os._exit(126)
            log.close()
            deadline = time.monotonic() + 900
            while True:
                done, status = os.waitpid(pid, os.WNOHANG)
                if done:
                    break
                # A cancelled local command closes its private response socket.
                if time.monotonic() >= deadline or reply in select.select([reply], [], [], .1)[0] and not reply.recv(1, socket.MSG_PEEK):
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


def start(confine, ipc):
    supervisor, client = socket.socketpair(type=socket.SOCK_SEQPACKET)
    pid = os.fork()
    if pid == 0:
        client.close()
        try:
            serve(supervisor, confine, ipc)
        finally:
            os._exit(0)
    supervisor.close()
    os.environ["LIGANDRY_GPU_FD"] = str(client.detach())
    os.environ["LIGANDRY_GPU_CLIENT"] = str(Path(__file__).resolve())


if __name__ == "__main__":
    with socket.socket(fileno=int(os.environ["LIGANDRY_GPU_FD"])) as control:
        local, remote = socket.socketpair(type=socket.SOCK_SEQPACKET)
        with local, remote:
            path = Path(sys.argv[1])
            engine_id = next(key for key in TICKETS if key in path.parts)
            socket.send_fds(control, [bytes([TICKETS.index(engine_id)])], [remote.fileno(), 1])
            remote.close()
            local.sendall(json.dumps([os.getcwd(), sys.argv[1:]]).encode())
            result = local.recv(32)
            sys.exit(int(result) if result else 126)
