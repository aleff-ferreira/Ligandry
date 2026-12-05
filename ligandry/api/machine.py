"""`GET /api/system` (API_CONTRACT 4.3) and `GET /api/status` (4.4): the computer, and the polled strip.

`/api/system` is `ligandry.system.detect()` (B2's detection, every existing field kept) shaped into the contract's
document: each added fact names its source, the capability flags of UX_SPEC 11.5 travel as `features` (contract
1.7; `capabilities` stays the host token list the manifests consume), and detection is cached for 60 s unless
`?refresh=1`. `/api/status` is cheap on purpose: it never detects, it reads GPU samples cached for a few seconds,
the engines' stored records, the install lock and journal, and the run store. Nothing in either document is typed
in: a value the platform does not expose is `null` with the reason beside it (L6, L8).

The GPU sampler lives here until B2 moves it into `ligandry.system` (`sample_gpus()`, contract 4.4 Files).
"""

from __future__ import annotations

import os
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Tuple

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict, Field

from .. import __version__
from .. import settings as _settings
from ..engines import REGISTRY
from ..engines.describe import ORDER as ENGINE_ORDER
from ..engines.describe import Readiness, readiness
from ..engines.selftest import has_selftest
from ..installer import Prefix, fingerprint_changes, host_fingerprint, read_journal, summarize_journal
from ..messages import load as _catalogue
from ..paths import get_cache, get_data, get_home, prefix_holds_data
from ..system import SystemInfo, detect, localhost_proxied, mount_info
from . import capabilities
from .errors import ErrorBody

router = APIRouter(prefix="/api", tags=["machine"])

DETECT_TTL_S = 60.0
SAMPLE_TTL_S = 2.0
DISK_WARN_BYTES = 10 * 1024 ** 3
DISK_WARN_FRACTION = 0.10
TESTED_UBUNTU = ("20.04", "22.04", "24.04")
STARTED_AT = time.time()
STARTED_MONOTONIC = time.monotonic()          # uptime is measured on this one: a wall clock that is stepped back (WSL2 does) must not give a negative uptime
NA = {"[N/A]", "N/A", "[Not Supported]", "[Unknown Error]", ""}
SMI_FIELDS = "index,uuid,name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw"

EngineState = Literal["ready", "check_again", "needs_repair", "needs_rebuild", "not_installed", "not_available",
                      "update_available", "installing"]


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# ---- cached detection -------------------------------------------------------------------------------------------------------------
@dataclass
class Detected:
    info: SystemInfo
    at: float
    seconds: float


_detect_lock = threading.Lock()
_detected: Optional[Detected] = None


def cached_system(refresh: bool = False, max_age: float = DETECT_TTL_S) -> Detected:
    """`detect()` at most once per `max_age` seconds (contract 4.3: cached 60 s; `refresh=1` forces it).
    The cache is keyed on the prefix too, so tests that point LIGANDRY_HOME elsewhere never see another host's facts."""
    global _detected
    prefix = get_home()
    with _detect_lock:
        now = time.time()
        if (not refresh and _detected is not None and now - _detected.at < max_age
                and Path(_detected.info.mounts.get("prefix", {}).get("path", "")) == prefix):
            return _detected
        started = time.monotonic()
        info = detect(prefix)
        _detected = Detected(info=info, at=time.time(), seconds=round(time.monotonic() - started, 3))
        return _detected


def forget_cache() -> None:
    global _detected, _sample
    with _detect_lock:
        _detected = None
    with _sample_lock:
        _sample = None


# ---- GPU samples ------------------------------------------------------------------------------------------------------------------
class GpuSample(BaseModel):
    """One `nvidia-smi` row (contract 4.4 `gpus[]`): a value the platform does not expose is null, with the reason."""
    id: str = Field(description="stable: gpu-<index>-<uuid8>, or gpu-<index> when the uuid is unknown")
    index: int
    name: str
    uuid: Optional[str] = None
    memory_used_mb: Optional[int] = None
    memory_total_mb: int
    utilisation_pct: Optional[float] = None
    temperature_c: Optional[float] = None
    power_w: Optional[float] = None
    unavailable_reason: Optional[str] = None
    sampled_at: str
    source: str = "nvidia-smi"


@dataclass
class Sample:
    gpus: List[GpuSample]
    at: float
    error: Optional[str]


_sample_lock = threading.Lock()
_sample: Optional[Sample] = None


def _num(text: str) -> Optional[float]:
    text = text.strip()
    if text in NA:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def _gpu_id(index: int, uuid: Optional[str]) -> str:
    if uuid:
        tail = uuid[4:] if uuid.startswith("GPU-") else uuid
        return f"gpu-{index}-{tail[:8]}"
    return f"gpu-{index}"


def parse_smi(text: str, sampled_at: str) -> List[GpuSample]:
    """Rows of `nvidia-smi --query-gpu=... --format=csv,noheader,nounits` into samples."""
    out: List[GpuSample] = []
    for line in text.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 8:
            continue
        index = int(_num(parts[0]) or 0)
        uuid = parts[1] if parts[1] not in NA else None
        used, total, util, temp, power = (_num(parts[i]) for i in (3, 4, 5, 6, 7))
        missing = [name for name, value in (("memory used", used), ("utilisation", util), ("temperature", temp),
                                             ("power", power)) if value is None]
        out.append(GpuSample(id=_gpu_id(index, uuid), index=index, name=parts[2], uuid=uuid,
                             memory_used_mb=int(used) if used is not None else None,
                             memory_total_mb=int(total or 0), utilisation_pct=util, temperature_c=temp, power_w=power,
                             unavailable_reason=(f"nvidia-smi reports [N/A] for {', '.join(missing)} on this platform"
                                                 if missing else None),
                             sampled_at=sampled_at))
    return out


def sample_gpus(max_age: float = SAMPLE_TTL_S) -> Sample:
    """GPU samples from `nvidia-smi`, cached for a few seconds (contract 4.4: cached samples, no detection)."""
    global _sample
    with _sample_lock:
        now = time.time()
        if _sample is not None and now - _sample.at < max_age:
            return _sample
        smi = shutil.which("nvidia-smi")
        if not smi:
            _sample = Sample(gpus=[], at=now, error="nvidia-smi is not installed")
            return _sample
        try:
            proc = subprocess.run([smi, f"--query-gpu={SMI_FIELDS}", "--format=csv,noheader,nounits"],
                                  capture_output=True, text=True, timeout=5)
        except (OSError, subprocess.SubprocessError) as exc:
            _sample = Sample(gpus=[], at=now, error=f"nvidia-smi did not answer: {exc.__class__.__name__}")
            return _sample
        if proc.returncode != 0:
            _sample = Sample(gpus=[], at=now, error=(proc.stderr or proc.stdout).strip()[-500:] or f"nvidia-smi exited {proc.returncode}")
            return _sample
        _sample = Sample(gpus=parse_smi(proc.stdout, _iso(now)), at=now, error=None)
        return _sample


# ---- the system document ----------------------------------------------------------------------------------------------------------
class Sourced(BaseModel):
    value: Optional[str] = None
    source: str


class GpuInfo(BaseModel):
    """Contract 2.8: the existing fields (`name`, `memory_mb`, `driver`, `compute_cap`) plus the sampled ones."""
    index: int
    id: str
    name: str
    memory_mb: int
    driver: str
    compute_cap: Optional[str] = None
    memory_free_mb: Optional[int] = None
    utilisation_pct: Optional[float] = None
    temperature_c: Optional[float] = None
    power_w: Optional[float] = None
    unavailable_reason: Optional[str] = None
    uuid: Optional[str] = None
    source: str


class Supported(BaseModel):
    status: Literal["supported", "supported_with_limits", "untested_derivative", "unsupported"]
    reason: Optional[str] = None
    state_id: Optional[str] = Field(None, description="installer state S00..S47 (UX_SPEC 3.7)")


class Memory(BaseModel):
    total_bytes: int
    available_bytes: int
    swap_bytes: int


class SourcedMemory(BaseModel):
    value: Memory
    source: str


class Cpu(BaseModel):
    count: int
    affinity: int
    cgroup_quota: Optional[float] = None
    build_jobs: int = Field(description="min(affinity, RAM / 2 GB) [I: the 2 GB per nvcc job is an estimate]")


class PrefixDoc(BaseModel):
    """The install folder (a documented field of 4.3)."""
    path: str
    exists: bool
    state: Literal["absent", "ok", "corrupt", "restored"]
    components: int
    size_bytes: Optional[int] = Field(None, description="null: not measured in this answer (walking the prefix is slow)")
    holds_data: bool = Field(description="screens or molecule sets live in the prefix (an install from before the data folder, S39)")


class DataDirDoc(BaseModel):
    path: str
    same_as_prefix: bool


class Disk(BaseModel):
    path: str
    role: Literal["prefix", "data", "cache", "tmp"]
    fstype: str
    free_bytes: int
    total_bytes: int
    writable: bool
    noexec: bool
    warning: Optional[str] = None
    source: str


class Nvidia(BaseModel):
    smi: Optional[str] = None
    ok: Optional[bool] = None
    stderr: Optional[str] = None
    driver: Optional[str] = None
    cuda_driver_version: Optional[str] = None
    cuda_runtime_version: Optional[str] = Field(None, description="from the cudart probe (B2); null until it runs")
    source: str


class IcdFile(BaseModel):
    path: str
    library: str
    resolves: bool


class OpenCLDevice(BaseModel):
    platform: str
    name: str
    type: str


class OpenCL(BaseModel):
    loader: Optional[str] = None
    icd_files: List[IcdFile]
    platforms: List[str]
    devices: List[OpenCLDevice]
    source: str


class Fetchers(BaseModel):
    curl: Optional[str] = None
    wget: Optional[str] = None
    python3: Optional[str] = None
    ca_bundle: Optional[str] = None


class Proxy(BaseModel):
    https_proxy: Optional[str] = None
    http_proxy: Optional[str] = None
    no_proxy: Optional[str] = None
    ca_file: Optional[str] = None
    localhost_proxied: bool


class NetworkState(BaseModel):
    online: Optional[bool] = Field(None, description="null: no probe has run (the probe is GET /api/network, B2)")
    checked_at: Optional[str] = None
    work_offline: bool


class HostFingerprint(BaseModel):
    glibc: Optional[str] = None
    arch: str
    gpus: List[str]
    driver: Optional[str] = None
    prefix: str
    distro_version: Optional[str] = None


class MachineChanged(BaseModel):
    changed: List[str]
    text: str


class Simulated(BaseModel):
    fixture: str
    faults: List[str]


class SystemDoc(BaseModel):
    """Contract 4.3. Every field `detect()` returns today passes through unchanged (extra fields allowed)."""
    model_config = ConfigDict(extra="allow")
    os: str
    distro: str
    arch: str
    wsl: bool
    python: str
    cpu_count: int
    gpus: List[GpuInfo]
    tools: Dict[str, Optional[str]]
    capabilities: List[str] = Field(description="host capability tokens the manifests consume (os:linux, gpu:blackwell, ...)")
    distro_version: Sourced
    distro_like: List[str]
    supported: Supported
    kernel: str
    glibc: Sourced
    wsl_kind: Optional[Literal["wsl1", "wsl2"]] = None
    container: Optional[Literal["docker", "podman", "apptainer"]] = None
    root: bool
    sudo: Literal["passwordless", "password", "absent", "not_tested"] = Field(description="never tested by Ligandry (L10: no sudo, ever)")
    memory: SourcedMemory
    cpu: Cpu
    prefix: PrefixDoc
    data_dir: DataDirDoc
    disks: List[Disk]
    nvidia: Nvidia
    opencl: OpenCL
    fetchers: Fetchers
    proxy: Proxy
    network: NetworkState
    fingerprint: HostFingerprint
    fingerprint_at_install: Optional[HostFingerprint] = None
    machine_changed: Optional[MachineChanged] = None
    simulated: Optional[Simulated] = None
    features: Dict[str, bool] = Field(description="the capability flags of UX_SPEC 11.5 (contract 1.7, section 13)")
    version: str
    detected_at: str
    detect_seconds: float


def supported(info: SystemInfo) -> Dict[str, Any]:
    """S00, S04, S05, S06, S14, S40, S41 of UX_SPEC 3.7, from the detected facts; the sentence is the catalogue's."""
    cat = _catalogue()

    def title(state: str) -> Optional[str]:
        key = f"install.{state}.title"
        return cat.text(key) if cat.has(key) else None

    if info.os != "linux":
        return {"status": "unsupported", "reason": title("S04"), "state_id": "S04"}
    if info.jetson:
        return {"status": "unsupported", "reason": title("S41") or "Jetson boards are not supported", "state_id": "S41"}
    like = (info.distro_like or "").split()
    if info.distro != "ubuntu":
        if "ubuntu" in like:
            return {"status": "untested_derivative",
                    "reason": f"This is based on Ubuntu, so Ligandry will try. It has not been tested on {info.distro}.",
                    "state_id": "S04"}
        if info.distro == "debian" or "debian" in like:
            return {"status": "untested_derivative",
                    "reason": f"This is based on Debian, so Ligandry will try. It has not been tested on {info.distro}.",
                    "state_id": "S04"}
        return {"status": "unsupported", "reason": title("S04"), "state_id": "S04"}
    if info.wsl and info.wsl_kind == "1":
        return {"status": "supported_with_limits", "reason": title("S06") or "WSL version 1 cannot use the graphics card",
                "state_id": "S06"}
    version = info.distro_version or ""
    if version == "20.04":
        return {"status": "supported_with_limits", "reason": title("S05"), "state_id": "S05"}
    if info.arch == "aarch64":
        return {"status": "supported_with_limits", "reason": title("S14"), "state_id": "S14"}
    if version in TESTED_UBUNTU:
        return {"status": "supported", "reason": None, "state_id": "S00"}
    try:
        newer = tuple(int(p) for p in version.split(".")[:2]) > (24, 4)
    except ValueError:
        newer = False
    if newer:
        return {"status": "supported_with_limits", "reason": title("S40"), "state_id": "S40"}
    return {"status": "supported_with_limits", "reason": f"Ubuntu {version or '(unknown version)'} was not tested.",
            "state_id": None}


def gpu_infos(info: SystemInfo) -> List[GpuInfo]:
    """`detect()`'s GPUs joined with the live samples by index (contract 2.8)."""
    samples = {s.index: s for s in sample_gpus().gpus}
    out = []
    for gpu in info.gpus:
        s = samples.get(gpu.index)
        out.append(GpuInfo(index=gpu.index, id=_gpu_id(gpu.index, s.uuid if s else None), name=gpu.name,
                           memory_mb=gpu.memory_mb, driver=gpu.driver, compute_cap=gpu.compute_cap,
                           memory_free_mb=gpu.memory_free_mb if gpu.memory_free_mb is not None else
                           (s.memory_total_mb - s.memory_used_mb if s and s.memory_used_mb is not None else None),
                           utilisation_pct=s.utilisation_pct if s else None, temperature_c=s.temperature_c if s else None,
                           power_w=s.power_w if s else None,
                           unavailable_reason=(s.unavailable_reason if s else "no sample from nvidia-smi yet"),
                           uuid=s.uuid if s else None, source=info.sources.get("gpus", "nvidia-smi")))
    return out


def _swap_bytes() -> int:
    try:
        with open("/proc/meminfo") as fh:
            for line in fh:
                if line.startswith("SwapTotal:"):
                    return int(line.split()[1]) * 1024
    except (OSError, ValueError, IndexError):
        pass
    return 0


def _disk(path: Path, role: str) -> Disk:
    mount = mount_info(path)
    probe = path
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    warning = None
    if mount.get("network_or_windows"):
        warning = "This folder is on a network or Windows filesystem: programs are slower there and some will not run."
    elif mount.get("noexec"):
        warning = "This filesystem is mounted noexec: programs cannot run from it."
    return Disk(path=str(path), role=role, fstype=mount.get("fstype") or "", free_bytes=int((mount.get("free_mb") or 0) * 1024 * 1024),
                total_bytes=int((mount.get("total_mb") or 0) * 1024 * 1024), writable=os.access(probe, os.W_OK),
                noexec=bool(mount.get("noexec")), warning=warning, source="findmnt -T and statvfs")


def _prefix_doc(prefix: Prefix) -> PrefixDoc:
    exists = prefix.root.exists()
    state: str = "absent"
    components = 0
    if exists:
        installed = prefix.read_state()
        components = len(installed)
        state = "restored" if prefix.recovery else "ok"
        if prefix.state_file.exists() and not installed and not prefix.recovery:
            try:
                prefix.state_file.read_text()
            except OSError:
                state = "corrupt"
    return PrefixDoc(path=str(prefix.root), exists=exists, state=state, components=components, size_bytes=None,
                     holds_data=prefix_holds_data(prefix.root))


def _stored_fingerprint(prefix: Prefix) -> Optional[Dict[str, Any]]:
    for entry in prefix.read_state().values():
        host = entry.get("host") if isinstance(entry, dict) else None
        if isinstance(host, dict):
            return host
    return None


def _fingerprint(raw: Dict[str, Any], info: SystemInfo) -> HostFingerprint:
    return HostFingerprint(glibc=raw.get("glibc") or None, arch=raw.get("arch") or info.arch,
                           gpus=list(raw.get("gpu_names") or []), driver=raw.get("driver") or None,
                           prefix=str(raw.get("prefix") or ""), distro_version=raw.get("distro_version") or info.distro_version or None)


def system_document(refresh: bool = False) -> Dict[str, Any]:
    detected = cached_system(refresh=refresh)
    info = detected.info
    facts = info.to_dict()
    prefix = Prefix(get_home())
    data = get_data()
    smi = info.nvidia_smi or {}
    now_fp = host_fingerprint(info, prefix)
    stored_fp = _stored_fingerprint(prefix)
    changed = fingerprint_changes(stored_fp, now_fp) if stored_fp else []
    cat = _catalogue()
    text = None
    if changed:
        text = (cat.text("install.S42.title", old=", ".join(stored_fp.get("gpu_names") or []) or "another machine",
                         new=", ".join(now_fp.get("gpu_names") or []) or "this one")
                if "gpu" in changed and cat.has("install.S42.title") else f"This computer changed since the install: {', '.join(changed)}.")
    opencl = info.opencl or {}
    fixture = os.environ.get("LIGANDRY_SIMULATE_HOST")
    ca_bundle = os.environ.get("SSL_CERT_FILE") or next((p for p in ("/etc/ssl/certs/ca-certificates.crt",) if os.path.exists(p)), None)
    doc = {
        **facts,
        "gpus": [g.model_dump() for g in gpu_infos(info)],
        "capabilities": facts["capabilities"],
        "distro_version": Sourced(value=info.distro_version or None, source=info.sources.get("distro", "/etc/os-release")).model_dump(),
        "distro_like": (info.distro_like or "").split(),
        "supported": supported(info),
        "kernel": info.kernel,
        "glibc": Sourced(value=info.glibc or None, source=info.sources.get("glibc", "getconf GNU_LIBC_VERSION")).model_dump(),
        "wsl_kind": ({"1": "wsl1", "2": "wsl2"}.get(info.wsl_kind) if info.wsl else None),
        "container": "docker" if info.container else None,
        "root": bool(info.root_user),
        "sudo": "not_tested",
        "memory": {"value": {"total_bytes": int(info.ram_mb) * 1024 * 1024, "available_bytes": int(info.ram_available_mb) * 1024 * 1024,
                             "swap_bytes": _swap_bytes()}, "source": info.sources.get("ram", "/proc/meminfo")},
        "cpu": {"count": info.cpu_count, "affinity": info.cpu_affinity or info.cpu_count, "cgroup_quota": info.cgroup_cpu_limit,
                "build_jobs": info.build_jobs},
        "prefix": _prefix_doc(prefix).model_dump(),
        "data_dir": {"path": str(data), "same_as_prefix": data.resolve() == prefix.root.resolve()},
        "disks": [_disk(prefix.root, "prefix").model_dump(), _disk(data, "data").model_dump(), _disk(get_cache(), "cache").model_dump(),
                  _disk(Path(os.environ.get("TMPDIR", "/tmp")), "tmp").model_dump()],
        "nvidia": {"smi": info.tools.get("nvidia-smi"), "ok": smi.get("ok") if smi.get("present") else None,
                   "stderr": (smi.get("stderr") or None) if smi.get("present") else None,
                   "driver": smi.get("driver") or (info.gpus[0].driver if info.gpus else None),
                   "cuda_driver_version": smi.get("cuda_version") or None, "cuda_runtime_version": None,
                   "source": info.sources.get("gpus", "nvidia-smi")},
        "opencl": {"loader": opencl.get("loader"),
                   "icd_files": [{"path": str(i.get("path", "")), "library": str(i.get("library", "")), "resolves": bool(i.get("resolves"))}
                                 for i in (opencl.get("icds") or []) if isinstance(i, dict)],
                   "platforms": [str(p) for p in (opencl.get("platforms") or [])],
                   "devices": [{"platform": str(d.get("platform", "")), "name": str(d.get("name", "")), "type": str(d.get("type", ""))}
                               for d in (opencl.get("devices") or []) if isinstance(d, dict)],
                   "source": info.sources.get("opencl", "/etc/OpenCL/vendors and clinfo -l")},
        "fetchers": {"curl": info.tools.get("curl"), "wget": info.tools.get("wget"), "python3": info.tools.get("python3") or shutil.which("python3"),
                     "ca_bundle": ca_bundle},
        "proxy": {"https_proxy": info.proxy.get("HTTPS_PROXY") or info.proxy.get("https_proxy"),
                  "http_proxy": info.proxy.get("HTTP_PROXY") or info.proxy.get("http_proxy"),
                  "no_proxy": info.proxy.get("NO_PROXY") or info.proxy.get("no_proxy"),
                  "ca_file": os.environ.get("SSL_CERT_FILE"), "localhost_proxied": localhost_proxied()},
        "network": {"online": None, "checked_at": None, "work_offline": _settings.work_offline()},
        "fingerprint": _fingerprint(now_fp, info).model_dump(),
        "fingerprint_at_install": _fingerprint(stored_fp, info).model_dump() if stored_fp else None,
        "machine_changed": {"changed": changed, "text": text} if changed else None,
        "simulated": {"fixture": fixture, "faults": [f for f in os.environ.get("LIGANDRY_FAULTS", "").split(",") if f]} if fixture else None,
        "features": capabilities.flags(),
        "version": __version__,
        "detected_at": _iso(detected.at),
        "detect_seconds": detected.seconds,
    }
    return doc


@router.get("/system", response_model=SystemDoc)
def system(refresh: int = Query(0, description="1 forces a new detection (otherwise cached 60 s)")) -> Dict[str, Any]:
    """Host detection (contract 4.3): every existing field, the added facts with their sources, and `features`."""
    return system_document(refresh=bool(refresh))


# ---- the status strip -------------------------------------------------------------------------------------------------------------
InstallStatus = Literal["running", "paused", "needs_input", "cancelling", "finished", "interrupted"]


class ApiStatus(BaseModel):
    version: str
    uptime_s: float
    pid: int


class InstallPill(BaseModel):
    id: str
    status: InstallStatus
    component: Optional[str] = None
    fraction: Optional[float] = None
    indeterminate: bool
    needs_input: bool


class DiskStatus(BaseModel):
    data_free_bytes: int
    data_total_bytes: int
    prefix_free_bytes: int
    warning: Optional[str] = Field(None, description="set below 10 GB or 10 percent free on the data folder (UX_SPEC 2.2)")


class EngineStatus(BaseModel):
    id: str
    state: EngineState
    selftest_age_s: Optional[float] = None
    has_selftest: bool = Field(True, description="false for an engine that has no self-test at all (Vina-GPU): its state stays `check_again` and there is nothing to run again, "
                                                 "so the top bar does not warn about it (Home leaves it out of its stale-self-test items the same way)")


class RunsStatus(BaseModel):
    running: int
    paused: int


class StatusDoc(BaseModel):
    """Contract 4.4: polled every 5 s visible, 30 s hidden, 2 s during an install. No detection runs for it."""
    api: ApiStatus
    gpus: List[GpuSample]
    gpus_unavailable_reason: Optional[str] = Field(None, description="why `gpus` is empty (no nvidia-smi, or it failed)")
    needs_you: int = Field(description="open Decisions across drafts, plus paused screens waiting on one")
    install: Optional[InstallPill] = None
    disk: DiskStatus
    engines: List[EngineStatus]
    runs: RunsStatus
    attention: int = Field(description="how many Needs-attention items are not snoozed: the list `GET /api/home` sends and the notices "
                                       "bell shows (engines that cannot start or whose self-test is stale, a build for another machine, "
                                       "a low data disk, drafts that wait for a Decision, screens that stopped)")
    sampled_at: str


def _free(path: Path) -> tuple:
    probe = path
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    try:
        usage = shutil.disk_usage(probe)
        return usage.free, usage.total
    except OSError:
        return 0, 0


def disk_status() -> DiskStatus:
    data_free, data_total = _free(get_data())
    prefix_free, _ = _free(get_home())
    warning = None
    if data_total and (data_free < DISK_WARN_BYTES or data_free < DISK_WARN_FRACTION * data_total):
        warning = f"Disk is getting low: {data_free / 1024 ** 3:.1f} GB free on the data folder"
    return DiskStatus(data_free_bytes=data_free, data_total_bytes=data_total, prefix_free_bytes=prefix_free, warning=warning)


def install_pill() -> Optional[InstallPill]:
    """The running install from the lock and its journal, else the newest interrupted one (S32), else None."""
    prefix = Prefix(get_home())
    lock = prefix.read_lock()
    if lock and not lock.stale and lock.install_id:
        summary = summarize_journal(read_journal(prefix.journal_file(lock.install_id)))
        last = summary.get("last_component")
        return InstallPill(id=lock.install_id, status="running", component=last, fraction=None, indeterminate=True,
                           needs_input=False)
    journals = sorted(prefix.journals(), key=lambda p: p.stat().st_mtime, reverse=True) if prefix.install_dir.is_dir() else []
    for path in journals[:3]:
        summary = summarize_journal(read_journal(path))
        if summary.get("started_at") and not summary.get("finished"):
            if summary.get("pid") and _pid_alive(int(summary["pid"])):
                continue
            return InstallPill(id=summary.get("install_id") or path.stem, status="interrupted",
                               component=summary.get("last_component"), fraction=None, indeterminate=True, needs_input=False)
    return None


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def engine_state(engine: Any, info: Optional[SystemInfo], prefix: Path, data: Path) -> Dict[str, Any]:
    """The strip's state of one engine: `describe.readiness`, the one function that decides it (R10: the Engines page,
    Home, this strip and the component card all ask it), from the stored records only (a poll starts nothing), plus the
    age of the last self-test."""
    ready = readiness(engine, prefix, info, data, probe=False)
    return {"id": engine.id, "state": ready.state, "selftest_age_s": ready.selftest_age_s, "has_selftest": has_selftest(engine.id)}


def engine_readiness(info: Optional[SystemInfo]) -> List[Tuple[Any, Readiness]]:
    """Every engine with what decides its state, in the fixed card order (API_CONTRACT 4.4)."""
    prefix, data = get_home(), get_data()
    order = [e for e in ENGINE_ORDER if e in REGISTRY] + [e for e in REGISTRY if e not in ENGINE_ORDER]
    return [(REGISTRY[engine_id], readiness(REGISTRY[engine_id], prefix, info, data, probe=False)) for engine_id in order]


def engine_states(info: Optional[SystemInfo]) -> List[EngineStatus]:
    return [EngineStatus(id=engine.id, state=ready.state, selftest_age_s=ready.selftest_age_s, has_selftest=has_selftest(engine.id)) for engine, ready in engine_readiness(info)]


def open_drafts() -> List[Dict[str, Any]]:
    """The drafts still being made (a started draft became a screen), newest first: `{id, name, needs_you, updated}`.
    `needs_you` is the open required Decisions of the Plan last computed for the draft (`plan.store.open_decision_count`);
    a draft stores only its answers, never the Decisions. Home's draft rows, the Needs-you pill and Home's rule 5 all read
    this one list. A damaged draft file is the drafts API's problem and is left out here."""
    try:
        from ..plan.store import DraftStore, open_decision_count
    except Exception:                                   # noqa: BLE001  the plan package may be mid-rewrite
        return []
    data = get_data()
    store = DraftStore(data)
    if not store.root.is_dir():
        return []
    files = []
    for path in store.root.glob("*.json"):
        try:
            files.append((path.stat().st_mtime, path))
        except OSError:                                 # deleted while we looked
            continue
    rows = []
    for _, path in sorted(files, key=lambda f: f[0], reverse=True):
        try:
            doc, _etag = store.get(path.stem)
        except Exception:                               # noqa: BLE001  damaged or gone
            continue
        if doc.get("status", "draft") == "draft":
            rows.append({"id": doc.get("id") or path.stem, "name": doc.get("name", ""), "needs_you": open_decision_count(doc, data),
                         "updated": doc.get("updated")})
    return rows


def open_decisions() -> int:
    """Open, required Decisions across the drafts being made (the Needs-you pill)."""
    return sum(row["needs_you"] for row in open_drafts())


def _runs() -> List[Dict[str, Any]]:
    """Every run row, after the rows that claim to run without a process in this server were reconciled (B5's rule)."""
    from . import runstate
    return runstate.reconcile_running().list_runs()


def run_rows() -> List[Dict[str, Any]]:
    """Every screen row, newest first, reconciled (what Home and the strip both read)."""
    return _runs()


def run_counts(runs: List[Dict[str, Any]]) -> RunsStatus:
    running = sum(1 for r in runs if r["status"] in ("running", "queued") and not r["paused"])
    paused = sum(1 for r in runs if r["paused"] and r["status"] in ("running", "queued", "paused"))
    return RunsStatus(running=running, paused=paused)


def status_document() -> Dict[str, Any]:
    now = time.time()
    info = cached_system(max_age=float("inf")).info     # whatever /api/system cached; detected once per process at most
    sample = sample_gpus()
    readiness_rows = engine_readiness(info)
    engines = [EngineStatus(id=engine.id, state=ready.state, selftest_age_s=ready.selftest_age_s, has_selftest=has_selftest(engine.id)) for engine, ready in readiness_rows]
    disk = disk_status()
    runs = _runs()
    drafts = open_drafts()
    from . import home as _home                         # late: Home's module reads this one
    attention = _home.attention_count(info, readiness_rows, disk, runs, drafts)       # the same list Home and the bell show, minus the snoozed
    return {
        "api": {"version": __version__, "uptime_s": round(max(0.0, time.monotonic() - STARTED_MONOTONIC), 1), "pid": os.getpid()},
        "gpus": [g.model_dump() for g in sample.gpus],
        "gpus_unavailable_reason": sample.error,
        "needs_you": sum(d["needs_you"] for d in drafts),
        "install": install_pill(),
        "disk": disk,
        "engines": engines,
        "runs": run_counts(runs),
        "attention": attention,
        "sampled_at": _iso(now),
    }


@router.get("/status", response_model=StatusDoc)
def status() -> Dict[str, Any]:
    """The polled strip (contract 4.4): GPU samples, open Decisions, install state, disk, engine states, screens."""
    return status_document()


class UpdateCheckDoc(BaseModel):
    """Manual GitHub Releases check (UX_SPEC 7.4: update_checks == 'manual', never polled automatically)."""
    current_version: str
    latest_version: Optional[str] = None
    tag_name: Optional[str] = None
    update_available: bool
    published_at: Optional[str] = None
    html_url: str
    wheel_url: Optional[str] = None
    sha256_url: Optional[str] = None
    checked_at: str
    note: Optional[str] = None


@router.post(
    "/system/update-check",
    response_model=UpdateCheckDoc,
    responses={409: {"model": ErrorBody}, 503: {"model": ErrorBody}},
)
def check_updates() -> Dict[str, Any]:
    """Query GitHub Releases once when explicitly asked by the user."""
    from .. import updater
    from .problem import api_error

    try:
        return updater.check_latest_release()
    except updater.UpdateError as exc:
        raise api_error(exc.status, exc.code, exc.title, cause=exc.cause, effect="Nothing was downloaded or changed.")

