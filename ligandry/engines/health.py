"""Can an installed engine start, and if not, why, in the words the catalogue knows (API_CONTRACT 4.18).

`runtime.probe_report` runs the engine's start-up command and decodes what the loader printed into a stable code
(E_LIB_MISSING, E_GLIBC_TOO_OLD for glibc and GLIBCXX, E_WRONG_ARCH, E_DRIVER_TOO_OLD). `diagnose()` turns that into
the contract's `EngineHealth`: the legacy four fields (`ok`, `message`, `missing_libs`, `version`) plus `code`
(E_EXEC_FORMAT for a binary the kernel refuses, E_NOT_INSTALLED, E_PROBE_TIMEOUT), the decoded cause (`need`,
`have`, `library`, `provided_by`), the cudart probe for CUDA engines (initialising CUDA through the runtime library
the engine itself loads is the only way to see a driver that is too old before the first docking fails,
install-map 1.7), the catalogue's fixes, the engine's own words and when it was checked. A glibc, GLIBCXX or
exec-format loader message is `ok: false`.
"""

from __future__ import annotations

import platform
import re
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from ..messages import notice
from ..runtime import LoaderProblem, cudart_probe, decode_loader_output, probe_report
from ..timestamps import iso_z
from .records import now, write_record

if TYPE_CHECKING:                                     # pragma: no cover
    from .base import Engine

HEALTH_CODES = ("E_LIB_MISSING", "E_GLIBC_TOO_OLD", "E_WRONG_ARCH", "E_DRIVER_TOO_OLD", "E_EXEC_FORMAT", "E_NOT_INSTALLED",
                "E_PROBE_TIMEOUT")
LOADER_CODES = ("E_LIB_MISSING", "E_GLIBC_TOO_OLD", "E_WRONG_ARCH", "E_DRIVER_TOO_OLD", "E_EXEC_FORMAT")
_CUDA_LIBS = ("libcudart", "libcudnn", "libcublas", "libcufft", "libcurand", "libcusparse", "libcusolver", "libnvrtc",
              "libnvJitLink")
_SYSTEM_LIBS = {"libgomp.so.1": "libgomp1", "libOpenCL.so.1": "ocl-icd-libopencl1", "libX11.so.6": "libx11-6",
                "libXext.so.6": "libxext6", "libXrender.so.1": "libxrender1"}
_CUDA_PROVIDER = {"libcudnn": "cuda-dnn", "libcublas": "cuda-dnn", "libcufft": "cuda-dnn", "libcusparse": "cuda-dnn",
                  "libcusolver": "cuda-dnn"}           # the rest (cudart, curand) come with cuda-core
_EXEC_FORMAT = re.compile(r"[Ee]xec format error|cannot execute binary file|different kind of processor")
_TIMED_OUT = re.compile(r"\btimed out\b")
PUBLIC_FIELDS = ("ok", "message", "missing_libs", "version", "code", "decoded", "cuda", "fixes", "raw", "checked_at", "seconds")


@dataclass
class EngineHealth:
    """`runtime.Health` plus the decoded cause and the CUDA probe (API_CONTRACT 4.18). The first four fields are the
    legacy shape; `error` and `engine_version` are kept in the record for the card, never sent as such."""
    ok: bool
    message: str = ""
    missing_libs: List[str] = field(default_factory=list)
    version: Optional[str] = None                     # the first line the probe printed (legacy)
    code: Optional[str] = None                        # one of HEALTH_CODES, or None when the engine starts
    decoded: Optional[Dict[str, Optional[str]]] = None   # need, have, library, provided_by
    cuda: Optional[Dict[str, Any]] = None             # initialised, driver_version, runtime_version, device_count
    fixes: List[Dict[str, Any]] = field(default_factory=list)
    raw: Optional[str] = None                         # the loader's or the runtime's own words
    checked_at: str = field(default_factory=now)
    seconds: float = 0.0
    error: Optional[Dict[str, Any]] = None            # the one notice object, when the engine cannot start
    engine_version: Optional[str] = None              # parsed by the adapter (`v1.6`, `v1.3.3`)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    def public(self) -> Dict[str, Any]:
        """Exactly the contract's fields (nothing undocumented is sent); the time of the check in the contract's form (the record keeps its own)."""
        out = {k: getattr(self, k) for k in PUBLIC_FIELDS}
        out["checked_at"] = iso_z(out["checked_at"]) or out["checked_at"]
        return out


def installed_glibc() -> Optional[str]:
    name, version = platform.libc_ver()
    return version or None if name == "glibc" else None


def provider_of(library: str) -> Dict[str, str]:
    """Which installable part provides a shared library: an installer component, an apt package, or unknown."""
    for stem, component in _CUDA_PROVIDER.items():
        if library.startswith(stem):
            return {"component": component, "kind": "component"}
    if any(library.startswith(stem) for stem in _CUDA_LIBS):
        return {"component": "cuda-core", "kind": "component"}
    if library in _SYSTEM_LIBS:
        return {"component": _SYSTEM_LIBS[library], "kind": "apt"}
    return {"component": "a system package", "kind": "unknown"}


def health_code(problem: LoaderProblem, raw: Optional[str]) -> str:
    """The contract's code for a decoded loader problem: the runtime folds every wrong-binary case into E_WRONG_ARCH;
    the card separates a binary the kernel refuses (E_EXEC_FORMAT) from one built for another GPU generation."""
    if problem.code == "E_WRONG_ARCH" and (_EXEC_FORMAT.search(problem.detail or "") or _EXEC_FORMAT.search(raw or "")):
        return "E_EXEC_FORMAT"
    return problem.code if problem.code in LOADER_CODES else "E_WRONG_ARCH"


def error_object(problem: LoaderProblem, engine: "Engine", raw: Optional[str] = None) -> Dict[str, Any]:
    """The catalogue's error object for a decoded loader problem."""
    subject = {"kind": "engine", "id": engine.id}
    code = health_code(problem, raw)
    if code == "E_LIB_MISSING":
        provider = provider_of(problem.library or "")
        fix = "install_component" if provider["kind"] == "component" else "system_step"
        extra = {"install_component": {"component": provider["component"]}} if fix == "install_component" else None
        return notice("E_LIB_MISSING", "failure", subject=subject, raw=raw, only=[fix], fixes=extra, engine=engine.name,
                      library=problem.library or "a shared library", component=provider["component"])
    if code == "E_GLIBC_TOO_OLD":
        cxx = (problem.library or "").startswith("libstdc++")
        return notice("E_GLIBC_TOO_OLD", "failure", subject=subject, raw=raw, engine=engine.name,
                      need=problem.need or "a newer version", have=problem.have or installed_glibc() or "an older version",
                      runtime="the C++ runtime" if cxx else "glibc")
    if code == "E_DRIVER_TOO_OLD":
        return notice("E_DRIVER_TOO_OLD", "failure", subject=subject, raw=raw, engine=engine.name,
                      have=problem.have or "unknown", need=problem.need or "unknown")
    if code == "E_EXEC_FORMAT":
        return notice("E_EXEC_FORMAT", "failure", subject=subject, raw=raw, engine=engine.name, arch=platform.machine())
    return notice("E_WRONG_ARCH", "failure", subject=subject, raw=raw, engine=engine.name, detail=problem.detail,
                  fixes={"rebuild": {"component": engine.component}})


def decoded_of(problem: Optional[LoaderProblem]) -> Optional[Dict[str, Optional[str]]]:
    if problem is None:
        return None
    provider = provider_of(problem.library) if problem.library else None
    return {"need": problem.need, "have": problem.have, "library": problem.library,
            "provided_by": provider["component"] if provider and provider["kind"] != "unknown" else None}


def cuda_of(probe: Any) -> Dict[str, Any]:
    """The contract's `cuda` object from a `runtime.CudaProbe`."""
    return {"initialised": bool(probe.ok) if probe.driver_cuda or probe.ok else (False if probe.error else None),
            "driver_version": probe.driver_cuda, "runtime_version": probe.runtime_cuda,
            "device_count": len(probe.devices) if probe.ok else None}


def not_installed(engine: "Engine", status_message: str = "") -> EngineHealth:
    """`ok: false`, `code: E_NOT_INSTALLED`, the install fix; no probe is run."""
    err = notice("E_NOT_INSTALLED", "failure", subject={"kind": "engine", "id": engine.id}, engine=engine.name,
                 component=engine.component, fixes={"install_engine": {"component": engine.component}})
    return EngineHealth(False, status_message or "component not installed", [], None,
                        code="E_NOT_INSTALLED", fixes=err["fixes"], error=err, seconds=0.0)


def diagnose(engine: "Engine", prefix: Path, executable: Optional[Path] = None, cuda: bool = True,
             record: bool = False, data_dir: Optional[Path] = None, timeout: float = 30.0) -> EngineHealth:
    """Run the engine's start-up probe and decode what it printed; optionally record the result for `describe()`."""
    status = engine.detect(prefix)
    exe = executable or status.executable
    if exe is None:
        return not_installed(engine, status.message)
    t0 = time.monotonic()
    report = probe_report(engine.probe_command(exe), engine.environment(prefix), timeout=timeout, have_glibc=installed_glibc())
    base = report.health
    health = EngineHealth(ok=base.ok, message=base.message, missing_libs=list(base.missing_libs), version=base.version)
    if report.problem:
        health.ok, health.error = False, error_object(report.problem, engine, raw=report.tail or None)
        health.code, health.decoded, health.fixes = health_code(report.problem, report.tail), decoded_of(report.problem), health.error["fixes"]
        health.message, health.raw = health.error["title"], report.tail or None
    elif base.ok and _TIMED_OUT.search(base.message or ""):
        health.code, health.raw = "E_PROBE_TIMEOUT", report.tail or None
        health.fixes = notice("E_PROBE_TIMEOUT", "heads_up", subject={"kind": "engine", "id": engine.id}, engine=engine.name,
                              seconds=f"{timeout:.0f}")["fixes"]
    else:
        health.engine_version = engine.parse_version(base.version)
    if cuda and health.ok and getattr(engine, "uses_cuda", False):
        probe = cudart_probe(prefix)
        health.cuda = cuda_of(probe)
        problem = decode_loader_output(probe.error) if not probe.ok and probe.error else None
        if problem:                                   # the driver refused the runtime the engine was built against
            decoded = LoaderProblem(problem.code, problem.detail, need=probe.runtime_cuda, have=probe.driver_cuda)
            health.ok, health.error = False, error_object(decoded, engine, raw=probe.error)
            health.code, health.decoded, health.fixes = health_code(decoded, probe.error), decoded_of(decoded), health.error["fixes"]
            health.message, health.raw = health.error["title"], probe.error
    health.seconds = round(time.monotonic() - t0, 3)
    if record and status.installed:
        write_record(engine.id, "health", health.to_dict(), data_dir)
    return health


def from_record(doc: Dict[str, Any]) -> EngineHealth:
    """A recorded health document as `EngineHealth`; older records lacking the contract fields get their defaults."""
    known = {f for f in EngineHealth.__dataclass_fields__}
    return EngineHealth(**{k: v for k, v in doc.items() if k in known})
