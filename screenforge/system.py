"""Host capability detection.

Detection is *advisory*: it describes what this machine offers so the installer and UI can
recommend, warn or suggest a remote backend. It never forbids selecting a component.
"""

from __future__ import annotations

import os
import platform
import shutil
import subprocess
import sys
from dataclasses import asdict, dataclass, field
from typing import Dict, List, Optional


@dataclass
class GPU:
    name: str
    memory_mb: int
    driver: str


@dataclass
class SystemInfo:
    os: str                      # linux | macos | windows
    distro: str                  # e.g. ubuntu, fedora, macos
    arch: str                    # x86_64 | aarch64
    wsl: bool
    python: str
    cpu_count: int
    gpus: List[GPU] = field(default_factory=list)
    tools: Dict[str, Optional[str]] = field(default_factory=dict)  # tool -> path or None

    @property
    def capabilities(self) -> set:
        """Capability tokens that component manifests can require."""
        caps = {f"os:{self.os}", f"arch:{self.arch}"}
        if self.gpus:
            caps.add("gpu:nvidia")
        if self.tools.get("nvcc"):
            caps.add("cuda-toolkit")
        if self.opencl_available:
            caps.add("opencl")
        for t in ("conda", "mamba", "micromamba", "docker", "apptainer", "singularity",
                  "git", "make", "gcc", "sbatch", "ssh"):
            if self.tools.get(t):
                caps.add(t)
        if caps & {"conda", "mamba", "micromamba"}:
            caps.add("conda-like")
        if caps & {"apptainer", "singularity"}:
            caps.add("hpc-container")
        return caps

    @property
    def opencl_available(self) -> bool:
        return bool(self.tools.get("clinfo_platform")) or os.path.isdir("/etc/OpenCL/vendors") and bool(
            os.listdir("/etc/OpenCL/vendors"))

    def to_dict(self) -> dict:
        d = asdict(self)
        d["capabilities"] = sorted(self.capabilities)
        return d


def _run(cmd: List[str], timeout: int = 8) -> Optional[str]:
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return out.stdout.strip() if out.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


def _detect_os() -> tuple:
    sysname = platform.system().lower()
    if sysname == "darwin":
        return "macos", "macos", False
    if sysname == "windows":
        return "windows", "windows", False
    distro = "linux"
    try:
        with open("/etc/os-release") as fh:
            for line in fh:
                if line.startswith("ID="):
                    distro = line.strip().split("=", 1)[1].strip('"')
                    break
    except OSError:
        pass
    wsl = "microsoft" in platform.release().lower()
    return "linux", distro, wsl


def _detect_gpus() -> List[GPU]:
    if not shutil.which("nvidia-smi"):
        return []
    out = _run(["nvidia-smi", "--query-gpu=name,memory.total,driver_version",
                "--format=csv,noheader,nounits"])
    gpus: List[GPU] = []
    for line in (out or "").splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) == 3:
            try:
                gpus.append(GPU(parts[0], int(float(parts[1])), parts[2]))
            except ValueError:
                continue
    return gpus


def find_conda_like() -> Optional[str]:
    """Locate conda/mamba/micromamba even when they are not on PATH (common on shared machines)."""
    for name in ("mamba", "micromamba", "conda"):
        found = shutil.which(name)
        if found:
            return found
    exe = os.environ.get("CONDA_EXE") or os.environ.get("MAMBA_EXE")
    if exe and os.path.exists(exe):
        return exe
    home = os.path.expanduser("~")
    for root in ("anaconda3", "miniconda3", "miniforge3", "mambaforge", "micromamba", ".conda"):
        for tool in ("mamba", "micromamba", "conda"):
            cand = os.path.join(home, root, "bin", tool)
            if os.path.exists(cand):
                return cand
    for cand in ("/opt/conda/bin/conda", "/opt/miniconda3/bin/conda", "/usr/local/bin/micromamba"):
        if os.path.exists(cand):
            return cand
    return None


def detect() -> SystemInfo:
    os_name, distro, wsl = _detect_os()
    arch = platform.machine().lower()
    arch = {"amd64": "x86_64", "arm64": "aarch64"}.get(arch, arch)
    tool_names = ["conda", "mamba", "micromamba", "docker", "apptainer", "singularity", "git",
                  "make", "gcc", "nvcc", "sbatch", "ssh", "clinfo", "node", "npm"]
    tools = {t: shutil.which(t) for t in tool_names}
    tools["conda"] = tools["conda"] or tools["mamba"] or tools["micromamba"] or find_conda_like()
    if tools.get("clinfo"):
        tools["clinfo_platform"] = _run(["clinfo", "-l"])
    return SystemInfo(
        os=os_name, distro=distro, arch=arch, wsl=wsl,
        python=".".join(map(str, sys.version_info[:3])),
        cpu_count=os.cpu_count() or 1,
        gpus=_detect_gpus(), tools=tools,
    )
