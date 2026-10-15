"""Can an installed engine start, and if not, why, in the words the installer's catalogue knows.

`runtime.probe_report` runs the engine's start-up command and decodes what the loader printed into a stable code
(E_LIB_MISSING, E_GLIBC_TOO_OLD, E_WRONG_ARCH, E_DRIVER_TOO_OLD). `diagnose()` turns that into the one error object
with the catalogue's sentences, names the component that provides a missing library, and, for CUDA engines,
initialises CUDA through the runtime library the engine itself loads (`runtime.cudart_probe`), which is the only
way to see a driver that is too old before the first docking fails (install-map 1.7).
"""

from __future__ import annotations

import platform
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from ..messages import notice
from ..runtime import LoaderProblem, cudart_probe, decode_loader_output, probe_report
from .records import now, write_record

if TYPE_CHECKING:                                     # pragma: no cover
    from .base import Engine

_CUDA_LIBS = ("libcudart", "libcudnn", "libcublas", "libcufft", "libcurand", "libcusparse", "libcusolver", "libnvrtc",
              "libnvJitLink")
_SYSTEM_LIBS = {"libgomp.so.1": "libgomp1", "libOpenCL.so.1": "ocl-icd-libopencl1", "libX11.so.6": "libx11-6",
                "libXext.so.6": "libxext6", "libXrender.so.1": "libxrender1"}
_CUDA_PROVIDER = {"libcudnn": "cuda-dnn", "libcublas": "cuda-dnn", "libcufft": "cuda-dnn", "libcusparse": "cuda-dnn",
                  "libcusolver": "cuda-dnn"}           # the rest (cudart, curand) come with cuda-core


@dataclass
class EngineHealth:
    """`runtime.Health` plus the decoded cause and the CUDA probe. The first four fields are the legacy shape."""
    ok: bool
    message: str = ""
    missing_libs: List[str] = field(default_factory=list)
    version: Optional[str] = None
    error: Optional[Dict[str, Any]] = None            # the one error object, when the engine cannot start
    cuda: Optional[Dict[str, Any]] = None             # the cudart probe, for CUDA engines with the runtime installed
    checked_at: str = field(default_factory=now)
    engine_version: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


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


def error_object(problem: LoaderProblem, engine: "Engine", raw: Optional[str] = None) -> Dict[str, Any]:
    """The catalogue's error object for a decoded loader problem."""
    subject = {"kind": "engine", "id": engine.id}
    if problem.code == "E_LIB_MISSING":
        provider = provider_of(problem.library or "")
        fix = "install_component" if provider["kind"] == "component" else "system_step"
        return notice("E_LIB_MISSING", "failure", subject=subject, raw=raw, only=[fix], engine=engine.name,
                      library=problem.library or "a shared library", component=provider["component"])
    if problem.code == "E_GLIBC_TOO_OLD":
        cxx = (problem.library or "").startswith("libstdc++")
        return notice("E_GLIBC_TOO_OLD", "failure", subject=subject, raw=raw, engine=engine.name,
                      need=problem.need or "a newer version", have=problem.have or installed_glibc() or "an older version",
                      runtime="the C++ runtime" if cxx else "glibc")
    if problem.code == "E_DRIVER_TOO_OLD":
        return notice("E_DRIVER_TOO_OLD", "failure", subject=subject, raw=raw, engine=engine.name,
                      have=problem.have or "unknown", need=problem.need or "unknown")
    return notice("E_WRONG_ARCH", "failure", subject=subject, raw=raw, engine=engine.name, detail=problem.detail)


def diagnose(engine: "Engine", prefix: Path, executable: Optional[Path] = None, cuda: bool = True,
             record: bool = False, data_dir: Optional[Path] = None) -> EngineHealth:
    """Run the engine's start-up probe and decode what it printed; optionally record the result for `describe()`."""
    status = engine.detect(prefix)
    exe = executable or status.executable
    if exe is None:
        return EngineHealth(False, "component not installed")
    report = probe_report(engine.probe_command(exe), engine.environment(prefix), have_glibc=installed_glibc())
    base = report.health
    health = EngineHealth(ok=base.ok, message=base.message, missing_libs=list(base.missing_libs), version=base.version)
    if report.problem:
        health.ok, health.error = False, error_object(report.problem, engine, raw=report.tail or None)
        health.message = health.error["title"]
    if cuda and health.ok and getattr(engine, "uses_cuda", False):
        probe = cudart_probe(prefix)
        health.cuda = asdict(probe)
        problem = decode_loader_output(probe.error) if not probe.ok and probe.error else None
        if problem:                                   # the driver refused the runtime the engine was built against
            health.ok, health.error = False, error_object(LoaderProblem(problem.code, problem.detail, need=probe.runtime_cuda,
                                                                        have=probe.driver_cuda), engine, raw=probe.error)
            health.message = health.error["title"]
    if record and status.installed:
        write_record(engine.id, "health", health.to_dict(), data_dir)
    return health
