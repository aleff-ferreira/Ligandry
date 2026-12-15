"""Runtime helpers for engines: can the binary start, which shared libraries it needs, what the GPU driver offers.

Prebuilt engine binaries are only partly self-contained (GNINA's "static" build still needs the CUDA 12 libraries on
the loader path). The installer puts those libraries in isolated envs inside the prefix (`cuda-core`, `cuda-dnn`; older
installs have the combined `cuda-runtime`); engines point the loader at them through `Engine.environment`, and `probe`
verifies the result. A loader failure is decoded into a stable code (E_LIB_MISSING, E_GLIBC_TOO_OLD, E_WRONG_ARCH),
because "the binary printed something and exited" is not health (install-map 1.7).
"""

from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

CUDA_ENV = "cuda-runtime"                        # the pre-split env name, still honoured
CUDA_ENVS = ("cuda-dnn", "cuda-core", CUDA_ENV)  # envs whose NVIDIA wheels go on the loader path, in search order

_MISSING_LIB = re.compile(r"error while loading shared libraries: ([^:\s]+)")
_GLIBC = re.compile(r"version [`'\"]?(GLIBC_(\d+\.\d+))[`'\"]? not found")
_GLIBCXX = re.compile(r"version [`'\"]?((?:GLIBCXX|CXXABI)_[\d.]+)[`'\"]? not found")
_EXEC_FORMAT = re.compile(r"[Ee]xec format error|cannot execute binary file")
_NO_KERNEL_IMAGE = re.compile(r"no kernel image is available for execution on the device|CUDA_ERROR_NO_BINARY_FOR_GPU|cudaErrorNoKernelImageForDevice")
_DRIVER_OLD = re.compile(r"driver version is insufficient for CUDA runtime version|CUDA_ERROR_SYSTEM_DRIVER_MISMATCH|cudaErrorInsufficientDriver")


@dataclass
class Health:
    """Whether an executable can start. `ok` means no evidence that it cannot (see `probe`)."""
    ok: bool
    message: str = ""
    missing_libs: List[str] = field(default_factory=list)
    version: Optional[str] = None                 # first line the probe printed


@dataclass
class LoaderProblem:
    """A start-up failure decoded from what the loader or the CUDA runtime printed."""
    code: str                                     # E_LIB_MISSING | E_GLIBC_TOO_OLD | E_WRONG_ARCH | E_DRIVER_TOO_OLD
    detail: str                                   # one plain sentence
    library: Optional[str] = None
    need: Optional[str] = None
    have: Optional[str] = None


@dataclass
class ProbeReport:
    health: Health
    problem: Optional[LoaderProblem] = None
    tail: str = ""                                # last lines the executable printed (for reports)


def decode_loader_output(text: str, have_glibc: Optional[str] = None) -> Optional[LoaderProblem]:
    """Map loader and CUDA start-up messages to a stable code; None when the output shows no such failure."""
    missing = sorted(set(_MISSING_LIB.findall(text)))
    if missing:
        return LoaderProblem("E_LIB_MISSING", "missing shared libraries: " + ", ".join(missing), library=missing[0])
    m = _GLIBC.search(text)
    if m:
        have = f"; this system has {have_glibc}" if have_glibc else ""
        return LoaderProblem("E_GLIBC_TOO_OLD", f"needs glibc {m.group(2)}{have}", library="libc.so.6",
                             need=m.group(2), have=have_glibc)
    m = _GLIBCXX.search(text)
    if m:
        return LoaderProblem("E_GLIBC_TOO_OLD", f"needs a newer C++ runtime ({m.group(1)} not found)",
                             library="libstdc++.so.6", need=m.group(1))
    if _EXEC_FORMAT.search(text):
        return LoaderProblem("E_WRONG_ARCH", "the program was built for a different kind of processor")
    if _NO_KERNEL_IMAGE.search(text):
        return LoaderProblem("E_WRONG_ARCH", "the program was built for a different GPU generation")
    if _DRIVER_OLD.search(text):
        return LoaderProblem("E_DRIVER_TOO_OLD", "the graphics driver is too old for this program's CUDA runtime")
    return None


_NOISE = re.compile(r"warning\b|^traceback \(most recent call last\)|^file \".*\", line \d+", re.I)


def banner_line(out: str) -> Optional[str]:
    """The line of a probe's output that says what the program is: the first one that is not a start-up warning or a traceback
    (a Python tool that warns on start-up prints the warning, and the source line under it, before its banner, and the first
    line of the merged output used to be recorded as the version). When every line is such noise, the first line, as before."""
    lines = [ln.strip() for ln in out.splitlines() if ln.strip()]
    quiet, after_noise = [], False
    for raw, line in zip([ln for ln in out.splitlines() if ln.strip()], lines):
        noisy = bool(_NOISE.search(line)) or (after_noise and raw[:1].isspace())     # the indented source line under a warning
        after_noise = noisy
        if not noisy:
            quiet.append(line)
    return quiet[0] if quiet else (lines[0] if lines else None)


def clean_version(text: Optional[str]) -> Optional[str]:
    """A version recorded from a probe's merged output, made fit to show. Installs made before `banner_line` skipped start-up warnings recorded the first
    line the probe printed, and a Python tool that warns on start-up (Ligand protonation: `svgutils/compose.py:379: SyntaxWarning: invalid escape
    sequence`) printed the warning first, so that line is what the card showed as the version. A warning is not a version: the banner when there is one,
    else None (not known), never the warning."""
    if not text or not text.strip():
        return None
    line = banner_line(text)
    return None if line is None or _NOISE.search(line) else line


def probe_report(cmd: List[str], env: Optional[Dict[str, str]] = None, timeout: float = 30.0,
                 have_glibc: Optional[str] = None) -> ProbeReport:
    """Run `cmd` and report whether it could be loaded and started, with the decoded problem when it could not.

    A Python -c smoke check must finish successfully. Native tools can also exit non-zero for
    `--version`, so the exit status alone proves nothing. A probe that merely runs long (a Python CLI importing torch)
    is reported as ok with a note rather than blocking a campaign.
    """
    strict = cmd[1:2] == ["-c"] and os.path.basename(cmd[0]).startswith("python")
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                text=True, errors="replace", env={**os.environ, **(env or {})},
                                start_new_session=True)            # own group, so a timeout can kill children too
    except OSError as exc:
        if getattr(exc, "errno", None) == 8:                       # ENOEXEC: the kernel refused the binary
            problem = LoaderProblem("E_WRONG_ARCH", "the program was built for a different kind of processor")
            return ProbeReport(Health(False, problem.detail), problem, str(exc))
        return ProbeReport(Health(False, f"cannot execute {cmd[0]}: {exc}"), None, str(exc))
    try:
        out, _ = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.communicate()
        return ProbeReport(Health(not strict, f"probe timed out after {timeout:.0f}s; start-up not verified"))
    out = (out or "").strip()
    tail = "\n".join(out.splitlines()[-40:])
    problem = decode_loader_output(out, have_glibc)
    if problem:
        libs = [problem.library] if problem.code == "E_LIB_MISSING" and problem.library else []
        if problem.code == "E_LIB_MISSING":
            libs = sorted(set(_MISSING_LIB.findall(out)))
        return ProbeReport(Health(False, problem.detail, libs), problem, tail)
    if strict and proc.returncode != 0:
        return ProbeReport(Health(False, f"Python check exited with status {proc.returncode}"), None, tail)
    return ProbeReport(Health(True, version=banner_line(out)), None, tail)


def probe(cmd: List[str], env: Optional[Dict[str, str]] = None, timeout: float = 30.0) -> Health:
    """Run `cmd` and report whether it could be loaded and started (see `probe_report` for the decoded cause)."""
    return probe_report(cmd, env, timeout).health


# ---- CUDA libraries from the prefix ---------------------------------------------------------------------------------
def nvidia_lib_dirs(prefix: Path, env_name: Optional[str] = None) -> List[str]:
    """`lib` directories of the NVIDIA wheels installed in the prefix's CUDA envs (one env when `env_name` is given)."""
    names = (env_name,) if env_name else CUDA_ENVS
    dirs: List[str] = []
    for name in names:
        root = Path(prefix) / "envs" / name
        dirs += sorted(str(p) for p in root.glob("lib/python*/site-packages/nvidia/*/lib") if p.is_dir())
    return list(dict.fromkeys(dirs))


def library_path_env(dirs: List[str]) -> Dict[str, str]:
    """`LD_LIBRARY_PATH` with `dirs` in front of whatever the caller already has set."""
    if not dirs:
        return {}
    current = os.environ.get("LD_LIBRARY_PATH")
    return {"LD_LIBRARY_PATH": os.pathsep.join(dirs + ([current] if current else []))}


def cuda_environment(prefix: Path) -> Dict[str, str]:
    """Environment that lets prebuilt CUDA binaries find the libraries of the `cuda-*` components."""
    return library_path_env(nvidia_lib_dirs(prefix))


def find_cudart(prefix: Path) -> Optional[Path]:
    for d in nvidia_lib_dirs(prefix):
        for cand in Path(d).glob("libcudart.so.*"):
            return cand
    return None


# ---- the cudart probe: asks the driver the same way the engines do ------------------------------------------------
@dataclass
class CudaProbe:
    ok: bool
    driver_cuda: Optional[str] = None             # "13.1": what the driver supports
    runtime_cuda: Optional[str] = None            # "12.9": the cudart that was loaded
    devices: List[Dict[str, Any]] = field(default_factory=list)   # index, compute_cap, free_mb, total_mb
    error: str = ""
    source: str = ""


_CUDART_SNIPPET = r"""
import ctypes, json, sys
lib = ctypes.CDLL(sys.argv[1])
def ver(v): return f"{v // 1000}.{(v % 1000) // 10}"
out = {"ok": True, "devices": []}
v = ctypes.c_int()
rc = lib.cudaDriverGetVersion(ctypes.byref(v)); out["driver_cuda"] = ver(v.value) if rc == 0 and v.value else None
rc = lib.cudaRuntimeGetVersion(ctypes.byref(v)); out["runtime_cuda"] = ver(v.value) if rc == 0 else None
lib.cudaGetErrorString.restype = ctypes.c_char_p
n = ctypes.c_int(); rc = lib.cudaGetDeviceCount(ctypes.byref(n))
if rc != 0:
    out["ok"] = False; out["error"] = lib.cudaGetErrorString(rc).decode()
for i in range(n.value if rc == 0 else 0):
    major, minor = ctypes.c_int(), ctypes.c_int()
    lib.cudaDeviceGetAttribute(ctypes.byref(major), 75, i); lib.cudaDeviceGetAttribute(ctypes.byref(minor), 76, i)
    dev = {"index": i, "compute_cap": f"{major.value}.{minor.value}", "free_mb": None, "total_mb": None}
    if lib.cudaSetDevice(i) == 0:
        free, total = ctypes.c_size_t(), ctypes.c_size_t()
        if lib.cudaMemGetInfo(ctypes.byref(free), ctypes.byref(total)) == 0:
            dev["free_mb"], dev["total_mb"] = free.value >> 20, total.value >> 20
    out["devices"].append(dev)
print(json.dumps(out))
"""


def cudart_probe(prefix: Path, timeout: float = 20.0) -> CudaProbe:
    """Driver CUDA version, runtime version, devices and free memory through libcudart from the prefix's CUDA env.

    Runs in a child process: a broken driver can hang or crash a CUDA call, and that must never take the server down.
    """
    lib = find_cudart(prefix)
    if lib is None:
        return CudaProbe(False, error="no CUDA runtime installed in the prefix yet", source="prefix envs")
    try:
        proc = subprocess.run([sys.executable, "-I", "-c", _CUDART_SNIPPET, str(lib)], capture_output=True, text=True,
                              timeout=timeout, stdin=subprocess.DEVNULL, start_new_session=True)
    except subprocess.SubprocessError as exc:
        return CudaProbe(False, error=f"cudart probe did not finish: {exc}", source=f"ctypes into {lib.name}")
    if proc.returncode != 0 or not proc.stdout.strip():
        return CudaProbe(False, error=(proc.stderr or proc.stdout).strip()[-500:] or "cudart probe failed",
                         source=f"ctypes into {lib.name}")
    data = json.loads(proc.stdout.strip().splitlines()[-1])
    return CudaProbe(data["ok"], data.get("driver_cuda"), data.get("runtime_cuda"), data.get("devices", []),
                     data.get("error", ""), source=f"ctypes into {lib.name} (cudaDriverGetVersion, cudaGetDeviceCount, cudaMemGetInfo)")


def version_tuple(text: str) -> Tuple[int, ...]:
    return tuple(int(p) for p in re.findall(r"\d+", text or "")) or (0,)


def version_at_least(have: Optional[str], need: Optional[str]) -> Optional[bool]:
    """None when either side is unknown: an unknown version is never reported as too old."""
    if not have or not need:
        return None
    return version_tuple(have) >= version_tuple(need)


def driver_too_old(have_cuda: Optional[str], cuda_min: Optional[str], subject: str = "this program") -> Optional[LoaderProblem]:
    """E_DRIVER_TOO_OLD when the driver's CUDA version (cudart probe or nvidia-smi banner) is below the component's `cuda_min`."""
    if version_at_least(have_cuda, cuda_min) is False:
        return LoaderProblem("E_DRIVER_TOO_OLD", f"the driver supports CUDA {have_cuda}; {subject} needs CUDA {cuda_min}",
                             need=cuda_min, have=have_cuda)
    return None
