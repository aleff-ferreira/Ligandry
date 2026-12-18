"""Build the CABS simulation engine for one system size, once, and keep it.

CABS-flex writes the size of the system into its Fortran source (`NDIM`, `NREPS`, `NMOLS`, `MAXRES` and `ESCAPEDISTANCE` are PARAMETERs),
compiles it into the job's own work folder and runs it from there. That cannot work on the hosted workstation: a confined process may
run only files the installation put in read-only places (apps/pilot/station.py), and a job that compiles for every run pays for the
compiler every time. This module compiles the very same source with the very same substitution into a folder named by everything the
binary depends on, seals it, and hands back the path. A second job of the same size runs the file that is already there.

On the hosted workstation the confined worker cannot write the folder, so it asks the station's supervisor to build: `request` sends the
five integers and the flags over a socket the supervisor listens on, and `serve` is what the supervisor runs. The supervisor takes the
compiler, the source and the folder from its own environment, never from the request, and accepts nothing but integers and the flags in
`FLAGS_ALLOWED`, so a request can only ever ask for a size.

Standard library only, and compatible with Python 3.10: the CABS environment and the supervisor both load this file by path.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

PARAMETERS = ("NDIM", "NREPS", "NMOLS", "MAXRES", "ESCAPEDISTANCE")
FLAGS_ALLOWED = ("-O1", "-O2", "-fno-trapping-math", "-mcmodel=medium")        # what CABS itself puts on a gfortran command line
LARGEST = 10_000_000                                                           # a size of this order is a mistake, not a system
SMALLEST = {"MAXRES": 0}                                                       # restraint partners per residue: none at all is a size (a peptide with no restraints)
ENV_BUILDS = "LIGANDRY_CABS_BUILDS"                                            # the folder of finished engines
ENV_COMPILER = "LIGANDRY_CABS_FORTRAN"                                         # the gfortran of the CABS toolchain
ENV_SOURCE = "LIGANDRY_CABS_SOURCE"                                            # CABS/data/data0.dat of the pinned checkout
ENV_SOCKET = "LIGANDRY_CABS_BUILD_FD"                                          # the descriptor of the supervisor's build socket (hosted)
ANSWER_BYTES = 65536
KEEP = 2000                                                                    # engines kept (about 90 KB each); the least recently used are removed first


class BuildError(RuntimeError):
    """The engine could not be built; `detail` is the compiler's own last words, for the log, never for a sentence of ours."""

    def __init__(self, message: str, detail: str = ""):
        super().__init__(message)
        self.detail = detail


def validate(params: Sequence[Any], flags: Sequence[Any]) -> Tuple[List[int], List[str]]:
    """The five sizes as integers and the flags, or a `BuildError` naming what is wrong. No other input ever reaches a compiler."""
    if len(params) != len(PARAMETERS):
        raise BuildError(f"expected {len(PARAMETERS)} sizes ({', '.join(PARAMETERS)}), got {len(params)}")
    sizes: List[int] = []
    for name, value in zip(PARAMETERS, params):
        low = SMALLEST.get(name, 1)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or int(value) != value or not low <= int(value) <= LARGEST:
            raise BuildError(f"{name} must be a whole number from {low} to {LARGEST}, not {value!r}")
        sizes.append(int(value))
    given = [str(f) for f in flags]
    for flag in given:
        if flag not in FLAGS_ALLOWED:
            raise BuildError(f"the compiler flag {flag!r} is not one CABS uses")
    return sizes, given


def render(source: str, params: Sequence[int]) -> str:
    """The Fortran source with the sizes written in, exactly as CABS's own `build_exe` does it (`NAME=digits` becomes `NAME=value` everywhere)."""
    for name, value in zip(PARAMETERS, params):
        source = re.sub(rf"{name}=\d+", f"{name}={int(value)}", source)
    return source


def compiler_id(compiler: Path) -> str:
    """What identifies a toolchain without running it: where it is and how big it is."""
    try:
        real = Path(compiler).resolve()
        return f"{real}:{real.stat().st_size}"
    except OSError:
        return str(compiler)


def build_key(source: str, flags: Sequence[str], toolchain: str) -> str:
    digest = hashlib.sha256()
    for part in (source, " ".join(flags), toolchain, sys.platform):
        digest.update(part.encode("utf-8", "replace"))
        digest.update(b"\x00")
    return digest.hexdigest()[:20]


def engine_path(builds: Path, key: str) -> Path:
    return Path(builds) / key / "cabs"


def ensure(builds: Path, data0: Path, compiler: Path, params: Sequence[Any], flags: Sequence[Any], *, timeout: float = 1800.0) -> Path:
    """The path of the engine for these sizes: the file that is already built, or the one built now into `builds/<key>/cabs`.

    A race between two builders of one size ends with one folder and one winner; the loser's copy is discarded. The finished folder and file are
    read-only. Raises `BuildError` when the sizes are not sizes or the compiler fails."""
    sizes, given = validate(params, flags)
    source = render(Path(data0).read_text(encoding="utf-8"), sizes)
    key = build_key(source, given, compiler_id(compiler))
    exe = engine_path(builds, key)
    if exe.is_file() and os.access(exe, os.X_OK):
        try:
            os.utime(builds_dir_of(exe))                                       # used just now: the last to be pruned
        except OSError:
            pass
        return exe
    Path(builds).mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix=f".{key}-", dir=str(builds)))
    try:
        out = stage / "cabs"
        command = [str(compiler), *given, "-o", str(out), "-x", "f77", "-"]
        env = {"PATH": f"{Path(compiler).parent}:/usr/bin:/bin", "LANG": "C", "TMPDIR": str(stage)}
        try:
            proc = subprocess.run(command, input=source.encode("utf-8"), capture_output=True, timeout=timeout, env=env, cwd=str(stage))
        except FileNotFoundError as exc:
            raise BuildError("the Fortran compiler is not where the installation put it", str(exc)) from exc
        except subprocess.TimeoutExpired as exc:
            raise BuildError(f"the compiler did not finish within {timeout:.0f} s", "") from exc
        if proc.returncode != 0 or not out.is_file():
            raise BuildError("the compiler refused the CABS source", proc.stderr.decode("utf-8", "replace")[-1500:])
        if sys.platform == "darwin":                                          # a binary built here must be signed to run here
            subprocess.run(["codesign", "-s", "-", "-f", str(out)], check=True, capture_output=True)
        (stage / "build.json").write_text(json.dumps({"key": key, "sizes": dict(zip(PARAMETERS, sizes)), "flags": given,
                                                       "toolchain": compiler_id(compiler)}), encoding="utf-8")
        out.chmod(0o555)
        try:
            os.replace(stage, builds_dir_of(exe))
        except OSError:
            if not exe.is_file():                                              # not a lost race: a real failure
                raise
            shutil.rmtree(stage, ignore_errors=True)
        else:
            builds_dir_of(exe).chmod(0o555)
        prune(builds, spare=builds_dir_of(exe))
        return exe
    except BaseException:
        shutil.rmtree(stage, ignore_errors=True)
        raise


def builds_dir_of(exe: Path) -> Path:
    return Path(exe).parent


def prune(builds: Path, keep: int = KEEP, spare: Optional[Path] = None) -> int:
    """Remove the least recently used engines beyond `keep`, never `spare`. Engines are small and cheap to build again, so this is housekeeping
    (a server that builds for many sizes over many months would otherwise fill its folder), not a limit on what may be built. A job that is
    running an engine that is removed keeps running it; the next job of that size builds it again. Returns how many were removed."""
    entries = []
    try:
        for entry in os.scandir(builds):
            if entry.is_dir(follow_symlinks=False) and not entry.name.startswith("."):
                entries.append((entry.stat(follow_symlinks=False).st_mtime, entry.path))
    except OSError:
        return 0
    removed = 0
    for _, path in sorted(entries)[:max(0, len(entries) - keep)]:
        if spare is not None and Path(path) == Path(spare):
            continue
        try:
            os.chmod(path, 0o755)
            shutil.rmtree(path)
            removed += 1
        except OSError:
            continue
    return removed


# ---- the supervisor's side of a request ------------------------------------------------------------------------------
def request(params: Sequence[Any], flags: Sequence[Any], *, descriptor: Optional[int] = None, timeout: float = 1800.0) -> Path:
    """Ask the station's supervisor for the engine of these sizes and wait for the path. For a confined process that cannot compile."""
    sizes, given = validate(params, flags)
    fd = descriptor if descriptor is not None else int(os.environ[ENV_SOCKET])
    control = socket.socket(fileno=os.dup(fd))
    local, remote = socket.socketpair(type=socket.SOCK_SEQPACKET)
    try:
        with control, local, remote:
            socket.send_fds(control, [json.dumps({"sizes": sizes, "flags": given}).encode()], [remote.fileno()])
            remote.close()
            local.settimeout(timeout)
            try:
                answer = json.loads(local.recv(ANSWER_BYTES) or b"{}")
            except (socket.timeout, ValueError) as exc:
                raise BuildError("the supervisor gave no usable answer to the build request") from exc
    except OSError as exc:
        raise BuildError("the build socket is not available", str(exc)) from exc
    if not answer.get("ok"):
        raise BuildError(str(answer.get("error") or "the supervisor could not build the engine"), str(answer.get("detail") or ""))
    return Path(answer["path"])


def serve(control: socket.socket, *, builds: Path, data0: Path, compiler: Path, workers: int = 2, on_event=None) -> None:
    """Answer build requests on `control` until it closes. Run it in a thread of the supervisor. Every answer is JSON: `{"ok": true, "path"}`
    or `{"ok": false, "error", "detail"}`. A build that is already running for a size is not started twice."""
    pool = ThreadPoolExecutor(max_workers=max(1, workers), thread_name_prefix="cabs-build")
    guard = threading.Lock()
    running: Dict[str, threading.Lock] = {}

    def say(text: str) -> None:
        if on_event:
            on_event(text)

    def handle(packet: bytes, reply: socket.socket) -> None:
        with reply:
            try:
                ask = json.loads(packet.decode("utf-8"))
                sizes, given = validate(ask.get("sizes", []), ask.get("flags", []))
                with guard:
                    lock = running.setdefault(json.dumps([sizes, given]), threading.Lock())
                with lock:
                    exe = ensure(builds, data0, compiler, sizes, given)
                say(f"engine ready for {dict(zip(PARAMETERS, sizes))}")
                answer: Dict[str, Any] = {"ok": True, "path": str(exe)}
            except BuildError as exc:
                say(f"engine build refused: {exc}")
                answer = {"ok": False, "error": str(exc), "detail": exc.detail}
            except (ValueError, UnicodeDecodeError, AttributeError, TypeError):
                answer = {"ok": False, "error": "the request was not understood", "detail": ""}
            except Exception as exc:                                           # noqa: BLE001  a build must never end the listener
                answer = {"ok": False, "error": "the engine could not be built", "detail": repr(exc)}
            try:
                reply.send(json.dumps(answer).encode())
            except OSError:
                pass

    while True:
        try:
            packet, fds, _, _ = socket.recv_fds(control, ANSWER_BYTES, 1)
        except OSError:
            break
        if not packet and not fds:
            break
        if len(fds) != 1:
            for fd in fds:
                os.close(fd)
            continue
        try:
            reply = socket.socket(fileno=fds[0])
        except OSError:                                                        # a descriptor that is not a socket: nothing to answer on, nothing to build
            os.close(fds[0])
            continue
        pool.submit(handle, packet, reply)
    pool.shutdown(wait=False)


def from_environment(params: Sequence[Any], flags: Sequence[Any], data0: Path) -> Path:
    """The engine for a job, by the means this process has: the supervisor when hosted, the toolchain's own gfortran otherwise."""
    if os.environ.get(ENV_SOCKET):
        return request(params, flags)
    compiler, builds = os.environ.get(ENV_COMPILER), os.environ.get(ENV_BUILDS)
    if not compiler or not builds:
        raise BuildError("no Fortran toolchain is configured for this job", f"{ENV_COMPILER} and {ENV_BUILDS} are not set")
    return ensure(Path(builds), data0, Path(compiler), params, flags)
