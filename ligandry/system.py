"""Host facts, each with its source.

Detection is *advisory*: it describes what this machine offers so the installer and the interface can
recommend, warn or suggest a remote backend. It never forbids selecting a component. Every fact that the
Setup wizard shows carries a `source` ("from nvidia-smi", "/etc/os-release"), so nothing is a constant
(UX_SPEC I-8). `detect()` stays cheap (a few subprocess calls, well under a second); the slow probes
(network, cudart) are separate functions that the preflight calls on demand.
"""

from __future__ import annotations

import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

# Loader libraries that prebuilt wheels and binaries need from the system (install-map 4, verified with ELF NEEDED lists).
LOADER_LIBS = ("libgomp.so.1", "libX11.so.6", "libXext.so.6", "libXrender.so.1", "libOpenCL.so.1", "libcuda.so.1")
TOOL_NAMES = ["conda", "mamba", "micromamba", "docker", "podman", "apptainer", "singularity", "git", "make", "gcc",
              "g++", "nvcc", "sbatch", "ssh", "rsync", "clinfo", "node", "npm", "curl", "wget", "python3", "uv",
              "nvidia-smi", "sudo"]
PROXY_VARS = ("HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy")
LEAKY_VARS = ("LD_LIBRARY_PATH", "PYTHONPATH", "VIRTUAL_ENV", "CONDA_PREFIX", "PYTHONHOME")
NETWORK_FILESYSTEMS = {"9p", "drvfs", "ntfs", "ntfs3", "fuseblk", "nfs", "nfs4", "cifs", "smb3", "exfat", "vfat", "fat", "msdos"}


@dataclass
class GPU:
    name: str
    memory_mb: int
    driver: str
    compute_cap: Optional[str] = None      # CUDA compute capability, e.g. "12.0"
    index: int = 0
    memory_free_mb: Optional[int] = None

    @property
    def cc_major(self) -> Optional[int]:
        try:
            return int((self.compute_cap or "").split(".")[0])
        except ValueError:
            return None

    @property
    def cc_tuple(self) -> Optional[Tuple[int, int]]:
        try:
            major, minor = (self.compute_cap or "").split(".")[:2]
            return int(major), int(minor)
        except ValueError:
            return None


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
    distro_version: str = ""                                   # Ubuntu VERSION_ID, "24.04"
    distro_like: str = ""                                      # ID_LIKE, for derivatives
    wsl_kind: str = "none"                                     # "1" | "2" | "none"
    kernel: str = ""
    glibc: str = ""                                            # "2.39"
    ram_mb: int = 0
    ram_available_mb: int = 0
    cpu_affinity: int = 0                                      # CPUs this process may use (cgroup/taskset aware)
    cgroup_cpu_limit: Optional[float] = None                   # cpu.max quota in CPUs
    cgroup_memory_limit_mb: Optional[int] = None
    nvidia_smi: Dict[str, Any] = field(default_factory=dict)   # present, ok, returncode, stderr, cuda_version, driver
    libs: Dict[str, Optional[str]] = field(default_factory=dict)   # loader library -> path (ldconfig -p)
    opencl: Dict[str, Any] = field(default_factory=dict)       # loader, icds[], platforms[]
    proxy: Dict[str, str] = field(default_factory=dict)        # proxy variables, credentials redacted
    leaky_env: List[str] = field(default_factory=list)         # variables that would leak into every subprocess
    mounts: Dict[str, Dict[str, Any]] = field(default_factory=dict)   # role (prefix, tmp) -> fstype, free_mb, ...
    root_user: bool = False
    container: bool = False
    jetson: bool = False
    sources: Dict[str, str] = field(default_factory=dict)      # fact -> how we know

    @property
    def capabilities(self) -> set:
        """Capability tokens that component manifests can require."""
        caps = {f"os:{self.os}", f"arch:{self.arch}"}
        if self.gpus:
            caps.add("gpu:nvidia")
        for gpu in self.gpus:
            if gpu.cc_tuple:                       # a capability nvidia-smi could not report is unknown, never a token (F131)
                caps.add(f"gpu:cc{gpu.compute_cap}")
            if (gpu.cc_major or 0) >= 10:       # releases built with CUDA <= 12.6 have no kernels for these
                caps.add("gpu:blackwell")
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
        if self.wsl:
            caps.add("wsl")
            caps.add(f"wsl:{self.wsl_kind}" if self.wsl_kind != "none" else "wsl:2")
        return caps

    @property
    def cuda_targets(self) -> str:
        """Space-separated compute targets of the installed GPUs ("86 120"), for source builds."""
        return " ".join(sorted({f"{g.cc_tuple[0]}{g.cc_tuple[1]}" for g in self.gpus if g.cc_tuple}, key=int))

    @property
    def opencl_available(self) -> bool:
        if self.opencl:
            return bool(self.opencl.get("platforms")) or bool(self.tools.get("clinfo_platform"))
        return bool(self.tools.get("clinfo_platform")) or os.path.isdir("/etc/OpenCL/vendors") and bool(
            os.listdir("/etc/OpenCL/vendors"))

    @property
    def driver_cuda_version(self) -> Optional[str]:
        """CUDA version the driver supports, from the nvidia-smi banner (the cudart probe refines it)."""
        return self.nvidia_smi.get("cuda_version") or None

    @property
    def build_jobs(self) -> int:
        """Parallel compile jobs: bounded by usable CPUs and by memory (about 2 GB per nvcc job, UX_SPEC S15)."""
        cpus = self.cpu_affinity or self.cpu_count or 1
        if self.cgroup_cpu_limit:
            cpus = min(cpus, max(1, int(self.cgroup_cpu_limit)))
        if self.ram_available_mb:
            cpus = min(cpus, max(1, self.ram_available_mb // 2048))
        return max(1, cpus)

    def to_dict(self) -> dict:
        d = asdict(self)
        d["capabilities"] = sorted(self.capabilities)
        d["cuda_targets"] = self.cuda_targets
        d["build_jobs"] = self.build_jobs
        return d

    @classmethod
    def from_dict(cls, data: dict) -> "SystemInfo":
        """Rebuild from `to_dict()` output (host fixtures); derived keys are ignored."""
        fields = {f for f in cls.__dataclass_fields__}
        kwargs = {k: v for k, v in data.items() if k in fields}
        kwargs["gpus"] = [GPU(**g) if isinstance(g, dict) else g for g in kwargs.get("gpus", [])]
        return cls(**kwargs)


def _run(cmd: List[str], timeout: int = 8) -> Optional[str]:
    """stdout of a successful command, else None (missing tool, failure, timeout)."""
    rc, out, _ = _run_full(cmd, timeout)
    return out.strip() if rc == 0 else None


def _run_full(cmd: List[str], timeout: int = 8) -> Tuple[Optional[int], str, str]:
    """(returncode, stdout, stderr); returncode None when the command could not run at all."""
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)
        return out.returncode, out.stdout, out.stderr
    except (OSError, subprocess.SubprocessError) as exc:
        return None, "", str(exc)


def _read_os_release() -> Dict[str, str]:
    data: Dict[str, str] = {}
    try:
        with open("/etc/os-release") as fh:
            for line in fh:
                if "=" in line and not line.startswith("#"):
                    key, value = line.strip().split("=", 1)
                    data[key] = value.strip('"')
    except OSError:
        pass
    return data


def _detect_os() -> Dict[str, Any]:
    sysname = platform.system().lower()
    if sysname == "darwin":
        return {"os": "macos", "distro": "macos", "wsl": False, "wsl_kind": "none"}
    if sysname == "windows":
        return {"os": "windows", "distro": "windows", "wsl": False, "wsl_kind": "none"}
    rel = _read_os_release()
    kernel = platform.release()
    wsl = "microsoft" in kernel.lower()
    kind = "none"
    if wsl:
        # WSL2 kernels end in "WSL2" and expose the interop binfmt; WSL1 reports a 4.4 "Microsoft" kernel. [N install-map row 7]
        kind = "2" if ("WSL2" in kernel or os.path.exists("/proc/sys/fs/binfmt_misc/WSLInterop")) else "1"
    return {"os": "linux", "distro": rel.get("ID", "linux"), "distro_version": rel.get("VERSION_ID", ""),
            "distro_like": rel.get("ID_LIKE", ""), "wsl": wsl, "wsl_kind": kind, "kernel": kernel}


_SMI_QUERY = "index,name,memory.total,memory.free,driver_version"
_COMPUTE_CAP = re.compile(r"^\d+\.\d+$")


def clean_compute_cap(text: Optional[str]) -> Optional[str]:
    """`12.0`, or None: where nvidia-smi cannot tell (a vGPU, a MIG slice, some drivers) it answers `[N/A]` or `[Not Supported]`, and that
    text must not be stored as if it were a capability (F131)."""
    text = (text or "").strip()
    return text if _COMPUTE_CAP.match(text) else None


def _detect_nvidia() -> Tuple[List[GPU], Dict[str, Any]]:
    """GPUs from nvidia-smi plus the tool's own state: absent, failing (stderr kept, S09) or ok, and the driver's CUDA version."""
    path = shutil.which("nvidia-smi")
    if not path:
        return [], {"present": False, "ok": False, "returncode": None, "stderr": "", "cuda_version": "", "driver": ""}
    # `compute_cap` needs a recent driver; older ones reject the whole query, so fall back without it.
    rc, out, err = _run_full(["nvidia-smi", f"--query-gpu={_SMI_QUERY},compute_cap", "--format=csv,noheader,nounits"])
    with_cc = rc == 0
    if rc != 0:
        rc, out, err = _run_full(["nvidia-smi", f"--query-gpu={_SMI_QUERY}", "--format=csv,noheader,nounits"])
    gpus: List[GPU] = []
    for line in (out or "").splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) in (5, 6):
            try:
                gpus.append(GPU(parts[1], int(float(parts[2])), parts[4], clean_compute_cap(parts[5]) if with_cc and len(parts) == 6 else None,
                                index=int(parts[0]), memory_free_mb=int(float(parts[3]))))
            except ValueError:
                continue
    info: Dict[str, Any] = {"present": True, "ok": rc == 0, "returncode": rc, "stderr": (err or "").strip()[-2000:],
                            "cuda_version": "", "driver": gpus[0].driver if gpus else ""}
    if rc == 0:
        banner = _run(["nvidia-smi"]) or ""
        m = re.search(r"CUDA Version:\s*([\d.]+)", banner)
        if m:
            info["cuda_version"] = m.group(1)
    return gpus, info


def _detect_glibc() -> str:
    out = _run(["getconf", "GNU_LIBC_VERSION"])
    if out and out.startswith("glibc"):
        return out.split()[-1]
    try:
        return platform.libc_ver()[1]
    except Exception:  # pragma: no cover - platform quirk
        return ""


def _detect_memory() -> Tuple[int, int]:
    total = available = 0
    try:
        with open("/proc/meminfo") as fh:
            for line in fh:
                if line.startswith("MemTotal:"):
                    total = int(line.split()[1]) // 1024
                elif line.startswith("MemAvailable:"):
                    available = int(line.split()[1]) // 1024
    except (OSError, ValueError):
        pass
    return total, available


def _detect_cgroup() -> Tuple[Optional[float], Optional[int]]:
    cpu = mem = None
    try:
        parts = Path("/sys/fs/cgroup/cpu.max").read_text().split()
        if parts and parts[0] != "max":
            cpu = int(parts[0]) / int(parts[1])
    except (OSError, ValueError, IndexError):
        pass
    try:
        raw = Path("/sys/fs/cgroup/memory.max").read_text().strip()
        if raw != "max":
            mem = int(raw) // (1024 * 1024)
    except (OSError, ValueError):
        pass
    return cpu, mem


def _ldconfig() -> str:
    return _run(["ldconfig", "-p"]) or ""


def _detect_libs(cache: str) -> Dict[str, Optional[str]]:
    found: Dict[str, Optional[str]] = {lib: None for lib in LOADER_LIBS}
    for line in cache.splitlines():
        name = line.strip().split(" ", 1)[0]
        if name in found and "=>" in line:
            found[name] = line.rsplit("=>", 1)[1].strip()
    return found


def _detect_opencl(libs: Dict[str, Optional[str]], clinfo: Optional[str], cache: str) -> Dict[str, Any]:
    """Loader, ICD files (and whether their libraries resolve) and the platforms clinfo lists."""
    icds = []
    vendors = Path("/etc/OpenCL/vendors")
    if vendors.is_dir():
        for icd in sorted(vendors.glob("*.icd")):
            try:
                lib = icd.read_text().strip().splitlines()[0].strip() if icd.stat().st_size else ""
            except OSError:
                lib = ""
            resolves = bool(lib) and (os.path.exists(lib) if os.path.isabs(lib) else lib in cache)
            icds.append({"file": icd.name, "library": lib, "resolves": resolves})
    platforms: List[str] = []
    if clinfo:
        out = _run(["clinfo", "-l"]) or ""
        platforms = [ln.split(":", 1)[1].strip() for ln in out.splitlines() if ln.lower().startswith("platform")]
    return {"loader": libs.get("libOpenCL.so.1"), "icds": icds, "platforms": platforms}


def _redact_proxy(value: str) -> str:
    return re.sub(r"//([^/@:]+):([^/@]+)@", r"//\1:***@", value)


def mount_info(path: Path) -> Dict[str, Any]:
    """Filesystem type, options and free space of the mount holding `path` (its nearest existing ancestor)."""
    probe = Path(path)
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    info: Dict[str, Any] = {"path": str(path), "exists": Path(path).exists(), "fstype": "", "options": "", "target": ""}
    out = _run(["findmnt", "-T", str(probe), "-o", "TARGET,FSTYPE,OPTIONS", "-n"])
    if out:
        parts = out.split(None, 2)
        info["target"], info["fstype"] = parts[0], parts[1] if len(parts) > 1 else ""
        info["options"] = parts[2] if len(parts) > 2 else ""
    else:
        try:
            best = ("", "", "")
            with open("/proc/mounts") as fh:
                for line in fh:
                    dev, target, fstype, opts = line.split()[:4]
                    if str(probe).startswith(target) and len(target) > len(best[0]):
                        best = (target, fstype, opts)
            info["target"], info["fstype"], info["options"] = best
        except OSError:
            pass
    try:
        usage = shutil.disk_usage(probe)
        info["free_mb"], info["total_mb"] = usage.free // (1024 * 1024), usage.total // (1024 * 1024)
    except OSError:
        info["free_mb"] = info["total_mb"] = None
    info["noexec"] = "noexec" in info["options"].split(",")
    info["network_or_windows"] = info["fstype"] in NETWORK_FILESYSTEMS or str(path).startswith("/mnt/")
    return info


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


def default_prefix() -> Path:
    return Path(os.environ.get("LIGANDRY_HOME", Path.home() / ".ligandry"))


def detect(prefix: Optional[Path] = None) -> SystemInfo:
    base = _detect_os()
    arch = platform.machine().lower()
    arch = {"amd64": "x86_64", "arm64": "aarch64"}.get(arch, arch)
    tools = {t: shutil.which(t) for t in TOOL_NAMES}
    tools["conda"] = tools["conda"] or tools["mamba"] or tools["micromamba"] or find_conda_like()
    if tools.get("clinfo"):
        tools["clinfo_platform"] = _run(["clinfo", "-l"])
    gpus, smi = _detect_nvidia()
    cache = _ldconfig()
    libs = _detect_libs(cache)
    ram, ram_available = _detect_memory()
    cgroup_cpu, cgroup_mem = _detect_cgroup()
    try:
        affinity = len(os.sched_getaffinity(0))
    except (AttributeError, OSError):
        affinity = os.cpu_count() or 1
    prefix = Path(prefix) if prefix else default_prefix()
    tmp = Path(os.environ.get("TMPDIR", "/tmp"))
    sources = {
        "distro": "/etc/os-release", "kernel": "uname -r", "wsl_kind": "uname -r and /proc/sys/fs/binfmt_misc/WSLInterop",
        "glibc": "getconf GNU_LIBC_VERSION", "ram": "/proc/meminfo", "cpu_affinity": "sched_getaffinity",
        "cgroup": "/sys/fs/cgroup/cpu.max and memory.max", "gpus": f"nvidia-smi --query-gpu={_SMI_QUERY},compute_cap",
        "nvidia_smi.cuda_version": "nvidia-smi banner", "libs": "ldconfig -p", "opencl": "/etc/OpenCL/vendors and clinfo -l",
        "mounts": "findmnt -T and statvfs", "tools": "PATH lookup", "proxy": "environment variables",
        "root_user": "id -u", "container": "/.dockerenv", "jetson": "/etc/nv_tegra_release",
    }
    return SystemInfo(
        os=base["os"], distro=base["distro"], arch=arch, wsl=base["wsl"],
        python=".".join(map(str, sys.version_info[:3])),
        cpu_count=os.cpu_count() or 1, gpus=gpus, tools=tools,
        distro_version=base.get("distro_version", ""), distro_like=base.get("distro_like", ""),
        wsl_kind=base.get("wsl_kind", "none"), kernel=base.get("kernel", ""), glibc=_detect_glibc(),
        ram_mb=ram, ram_available_mb=ram_available, cpu_affinity=affinity,
        cgroup_cpu_limit=cgroup_cpu, cgroup_memory_limit_mb=cgroup_mem, nvidia_smi=smi, libs=libs,
        opencl=_detect_opencl(libs, tools.get("clinfo"), cache),
        proxy={k: _redact_proxy(v) for k, v in os.environ.items() if k in PROXY_VARS},
        leaky_env=[k for k in LEAKY_VARS if os.environ.get(k)],
        mounts={"prefix": mount_info(prefix), "tmp": mount_info(tmp)},
        root_user=(os.getuid() == 0) if hasattr(os, "getuid") else False,
        container=os.path.exists("/.dockerenv"), jetson=os.path.exists("/etc/nv_tegra_release"),
        sources=sources,
    )


def current_system(prefix: Optional[Path] = None) -> SystemInfo:
    """The host the server should believe in: the real one, or a fixture when `LIGANDRY_SIMULATE_HOST` names one.

    The simulator lives in `ligandry._testing` (excluded from the wheel) and is imported only when the variable is set.
    """
    fixture = os.environ.get("LIGANDRY_SIMULATE_HOST")
    if fixture:
        from ._testing.simulate import simulated_system   # noqa: WPS433 - deliberate lazy import (UX_SPEC SEC-9)
        return simulated_system(fixture, prefix)
    return detect(prefix)


# ---- slow probes (not part of detect) -------------------------------------------------------------------------------
def probe_hosts(hosts: List[str], timeout: float = 3.0, *, proxy: Optional[str] = None, ca_file: Optional[str] = None,
                no_proxy: Optional[str] = None) -> Dict[str, Dict[str, Any]]:
    """One HTTPS request per host: reachable or not, how long it took, and the error class when it failed.

    With `proxy` or `ca_file` the request uses those instead of the environment (the Network panel's 'Test connection'
    before saving, UX_SPEC S20); `no_proxy` names hosts that bypass the proxy.
    """
    import ssl

    opener = None
    if proxy or ca_file:
        handlers: list = []
        if proxy:
            handlers.append(urllib.request.ProxyHandler({"https": proxy, "http": proxy}))
        else:
            handlers.append(urllib.request.ProxyHandler())
        if ca_file:
            try:
                context = ssl.create_default_context(cafile=ca_file)
            except (OSError, ssl.SSLError):
                context = ssl.create_default_context()
            handlers.append(urllib.request.HTTPSHandler(context=context))
        opener = urllib.request.build_opener(*handlers)
    bypass = {h.strip() for h in (no_proxy or "").split(",") if h.strip()}
    results: Dict[str, Dict[str, Any]] = {}
    for host in hosts:
        t0 = time.monotonic()
        entry: Dict[str, Any] = {"ok": False, "ms": None, "status": None, "error": ""}
        use = opener if opener is not None and host not in bypass else None
        try:
            req = urllib.request.Request(f"https://{host}/", method="HEAD", headers={"User-Agent": "ligandry"})
            with (use.open(req, timeout=timeout) if use is not None else urllib.request.urlopen(req, timeout=timeout)) as resp:
                entry.update(ok=True, status=resp.status)
        except urllib.error.HTTPError as exc:          # 404/405 for HEAD still prove the host answers
            entry.update(ok=True, status=exc.code)
        except urllib.error.URLError as exc:
            reason = exc.reason
            entry["error"] = _classify_url_error(reason)
            entry["detail"] = str(reason)
        except (socket.timeout, TimeoutError):
            entry["error"] = "timeout"
        except (OSError, ValueError) as exc:
            entry["error"], entry["detail"] = "error", str(exc)
        entry["ms"] = int((time.monotonic() - t0) * 1000)
        results[host] = entry
    return results


def _classify_url_error(reason: Any) -> str:
    text = str(reason).lower()
    if "certificate" in text or "ssl" in text or "tls" in text:
        return "tls"
    if "name or service not known" in text or "nodename" in text or "temporary failure in name resolution" in text or "getaddrinfo" in text:
        return "dns"
    if "timed out" in text or "timeout" in text:
        return "timeout"
    if "refused" in text:
        return "refused"
    return "error"


def measure_speed(url: str, max_bytes: int = 2 * 1024 * 1024, max_seconds: float = 3.0) -> Optional[float]:
    """Bytes per second of a ranged download of at most `max_bytes`, capped at `max_seconds`; None when it fails."""
    from . import settings                              # the proxy and the certificate file of Settings, Network apply to this request too

    req = urllib.request.Request(url, headers={"User-Agent": "ligandry", "Range": f"bytes=0-{max_bytes - 1}"})
    t0 = time.monotonic()
    got = 0
    try:
        handlers = settings.network_handlers(url)
        with (urllib.request.build_opener(*handlers).open(req, timeout=max_seconds) if handlers else urllib.request.urlopen(req, timeout=max_seconds)) as resp:
            while got < max_bytes and time.monotonic() - t0 < max_seconds:
                chunk = resp.read(64 * 1024)
                if not chunk:
                    break
                got += len(chunk)
    except (OSError, ValueError):
        return None
    elapsed = time.monotonic() - t0
    return got / elapsed if got and elapsed > 0 else None


def localhost_proxied() -> bool:
    """A proxy is configured and `no_proxy` does not exempt 127.0.0.1/localhost (UX_SPEC S20, E_LOCALHOST_PROXIED)."""
    proxy = any(os.environ.get(k) for k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"))
    if not proxy:
        return False
    exempt = (os.environ.get("NO_PROXY") or os.environ.get("no_proxy") or "").replace(" ", "").split(",")
    return not ({"127.0.0.1", "localhost", "*"} & set(exempt))


def sudo_state() -> str:
    """`none` (no sudo), `passwordless`, `password` (needs a prompt) - informational only; Ligandry never calls sudo."""
    if not shutil.which("sudo"):
        return "none"
    rc, _, _ = _run_full(["sudo", "-n", "true"], timeout=5)
    return "passwordless" if rc == 0 else "password"


def display_path(path: Path) -> str:
    """A path for people: the home directory becomes `~` (no usernames in reports)."""
    text = str(path)
    home = str(Path.home())
    return "~" + text[len(home):] if text == home or text.startswith(home + os.sep) else text
