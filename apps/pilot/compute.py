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
import sys
import time
from pathlib import Path


def reserve(gpu, reply):
    """Wait for a batch slot without consuming its compute deadline or reading command data."""
    disconnected = select.poll()
    disconnected.register(reply, select.POLLRDHUP | select.POLLHUP | select.POLLERR)
    while not disconnected.poll(0):
        try:
            fcntl.flock(gpu, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except BlockingIOError:
            if disconnected.poll(100):
                break
    return False


def serve(control, confine, ipc):
    from ligandry.runtime import cuda_environment
    prefix = Path(os.environ["LIGANDRY_HOME"])
    exe = str(prefix / "components/autodock-gpu/autodock_gpu")
    env = {**os.environ, **cuda_environment(prefix)}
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
            if not reserve(gpu, reply):
                continue
            pid = os.fork()
            if pid == 0:
                try:
                    control.close()
                    os.dup2(log.fileno(), 1)
                    os.dup2(log.fileno(), 2)
                    log.close()
                    confine(ipc, cuda=True)
                    folder, args = json.loads(reply.recv(16384))
                    root = Path(os.environ["LIGANDRY_DATA"]) / "runs"
                    if not Path(folder).resolve().is_relative_to(root) or args[:2] != ["--filelist", "filelist.txt"]:
                        os._exit(126)
                    os.chdir(folder)
                    reply.close()
                    os.execve(exe, [exe, *args], env)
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
            socket.send_fds(control, [b"1"], [remote.fileno(), 1])
            remote.close()
            local.sendall(json.dumps([os.getcwd(), sys.argv[1:]]).encode())
            result = local.recv(32)
            sys.exit(int(result) if result else 126)
