"""The installer's API (API_CONTRACT 4.6 to 4.14, 4.21, 4.22; UX_SPEC 3): profiles, components, the plan, the detached
install job with its stream and controls, repair and removal, the lock, storage, Doctor, devices and the network.

Every endpoint answers with a response model and fails with the one error object; ids are 12-hex; no server path
leaves this module except the display forms (`~/...`) the contract lists. The host is `ligandry.system.current_system`
(the real computer, or the fixture named by `LIGANDRY_SIMULATE_HOST`); the slow probes come from
`ligandry.installer.probes.current_probes`, so every state of UX_SPEC 3.7 is reachable on one machine (3.12).
`GET /api/preflight` and its recheck live in `ligandry.api.preflight` and share the caches defined here.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import threading
import time
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Tuple, Union

from fastapi import APIRouter, Header, Query
from fastapi.responses import PlainTextResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from .. import __version__
from ..components import PROFILE_ENGINE, PROFILE_TITLES, PROFILES, Catalog, Component, conditions_met, rate, resolve_profile
from ..installer import (Prefix, as_range, build_plan, contract_fingerprint, get_home, host_fingerprint, lock_document, lock_toml, normalise_selection,
                         removal_preview, uninstall, variant_of, with_ranges)
from ..installer.doctor import read_report, run_doctor
from ..installer.engine import smoke_test_for
from ..installer.errors import InstallError
from ..installer.jobs import RUNNING_STATES, InstallJobs
from ..installer.preflight import machine_changed, run_preflight
from ..installer.probes import HostProbes, current_probes
from ..installer.state import now_iso, rebuild_reason
from ..installer.storage import browse, clean_apply, clean_preview, default_roots, dir_bytes, resolve_inside, storage_doc
from ..installer.steps import DEFAULT_APT, component_paths
from ..paths import get_data
from ..runtime import clean_version, version_at_least
from ..system import SystemInfo, current_system, display_path, localhost_proxied, probe_hosts
from . import answers, capabilities
from . import jobs as jobapi
from .errors import Fix, LigandryError, Subject
from .libraries import LibrarySummary, library_from_files
from .receptors import ReceptorDoc, receptor_from_file

router = APIRouter(prefix="/api", tags=["install"])

DETECT_TTL_S = 60.0
NETWORK_TTL_S = 60.0
SIZE_TTL_S = 60.0
MAX_PLANS = 32
KEEPALIVE_S = 15.0
POLL_S = 0.1
STALE_SELFTEST_DAYS = 30
_ID = re.compile(r"^[0-9a-f]{12}$")
_EVENT_ID = re.compile(r"^(?:(\d+)\.)?(\d+)$")

Evidence = Literal["measured_here", "your_history", "engine_docs", "estimate", "unverified"]
Severity = Literal["info", "heads_up", "decision", "blocker", "failure", "invalid"]
InstallStatus = Literal["running", "paused", "needs_input", "cancelling", "finished", "interrupted"]
ComponentState = Literal["not_installed", "installing", "installed", "needs_repair", "needs_rebuild", "not_available", "update_available",
                         "installed_not_working", "check_stale"]
EngineIds = ("autodock-gpu", "gnina", "vina-gpu", "boltz2", "dynamicbind", "cellgemma")


# ---- shared state: the host, the probes, the caches -----------------------------------------------------------------------------------
_lock = threading.RLock()
_system_cache: Dict[str, Tuple[float, SystemInfo]] = {}
_jobs_cache: Dict[str, InstallJobs] = {}
_preflight_cache: Dict[str, dict] = {}
_plans: "OrderedDict[str, dict]" = OrderedDict()
_network_cache: Dict[str, Any] = {}
_size_cache: Dict[str, Tuple[float, int]] = {}


def _prefix() -> Prefix:
    return Prefix(get_home())


def _catalog() -> Catalog:
    return Catalog.load()


def _system(refresh: bool = False) -> SystemInfo:
    key = f"{get_home()}|{os.environ.get('LIGANDRY_SIMULATE_HOST', '')}|{os.environ.get('LIGANDRY_FAULT', '')}"
    with _lock:
        hit = _system_cache.get(key)
        if hit and not refresh and time.monotonic() - hit[0] < DETECT_TTL_S:
            return hit[1]
        info = current_system(get_home())
        _system_cache[key] = (time.monotonic(), info)
        return info


class RecordingProbes:
    """The probes, with the network answers kept for `GET /api/network`."""

    def __init__(self, inner: HostProbes):
        self.inner = inner

    def network(self, hosts: List[str], timeout: float = 3.0) -> Dict[str, Dict[str, Any]]:
        out = self.inner.network(hosts, timeout)
        _network_cache.update(hosts=out, checked_at=now_iso(), at=time.monotonic())
        return out

    def speed(self) -> Optional[float]:
        bps = self.inner.speed()
        _network_cache["speed"] = bps
        return bps

    def __getattr__(self, name: str) -> Any:
        return getattr(self.inner, name)


def _probes(system: SystemInfo) -> RecordingProbes:
    return RecordingProbes(current_probes(system))


def _jobs() -> InstallJobs:
    _system()                                             # a simulated host prepares its scratch prefix first (lock, journal, state)
    key = str(get_home())
    with _lock:
        if key not in _jobs_cache:
            _jobs_cache[key] = InstallJobs(Prefix(get_home()))
        return _jobs_cache[key]


def forget_caches() -> None:
    """Tests: forget the detected host, the preflight, the plans and the network answers."""
    with _lock:
        _system_cache.clear()
        _jobs_cache.clear()
        _preflight_cache.clear()
        _plans.clear()
        _network_cache.clear()
        _size_cache.clear()


def forget_host() -> None:
    """Tests: forget the detected host and the preflight (the machine changed), keep the remembered plans."""
    with _lock:
        _system_cache.clear()
        _preflight_cache.clear()
        _network_cache.clear()


def _work_offline() -> bool:
    try:
        from .. import settings
        return bool(settings.work_offline())
    except Exception:        # noqa: BLE001  without the settings module nothing is offline
        return False


def _preflight_key(for_ids: Optional[List[str]], prefix_path: Optional[str]) -> str:
    return json.dumps({"prefix": str(get_home()), "for": for_ids, "path": prefix_path, "sim": os.environ.get("LIGANDRY_SIMULATE_HOST", "")})


def preflight_doc(*, refresh: bool = False, for_ids: Optional[List[str]] = None, prefix_path: Optional[str] = None,
                  only: Optional[List[str]] = None) -> dict:
    """The cached preflight for a selection (or the host's Starter), run when missing, refreshed on demand."""
    key = _preflight_key(for_ids, prefix_path)
    with _lock:
        previous = _preflight_cache.get(key)
        if previous and not refresh and not only:
            return previous
    system = _system(refresh)
    doc = run_preflight(system, _probes(system), _prefix(), _catalog(), for_ids=for_ids, only=only, previous=previous if only else None,
                        prefix_path=Path(prefix_path).expanduser() if prefix_path else None, work_offline=_work_offline())
    with _lock:
        _preflight_cache[key] = doc
    return doc


def cached_preflight() -> Optional[dict]:
    with _lock:
        for key, doc in _preflight_cache.items():
            if json.loads(key)["prefix"] == str(get_home()):
                return doc
    return None


def _remember_plan(plan: dict) -> None:
    with _lock:
        _plans[plan["plan_hash"]] = plan
        _plans.move_to_end(plan["plan_hash"])
        while len(_plans) > MAX_PLANS:
            _plans.popitem(last=False)


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _error(status: int, code: str, title: str, *, cause: Optional[str] = None, effect: Optional[str] = None, fixes: Optional[List[dict]] = None,
           subject: Optional[dict] = None, raw: Optional[str] = None, current: Any = None, severity: Optional[str] = None) -> LigandryError:
    return LigandryError(status, code, title, cause=cause, effect=effect or "Nothing was changed.", raw=raw,
                         fixes=[Fix(**f) for f in (fixes or []) if f.get("kind") in ("apply", "navigate", "command", "link", "recheck", "install", "retry")],
                         subject=Subject(**subject) if subject else None, current=current, severity=severity)


def _from_install_error(err: InstallError, status: int = 409) -> LigandryError:
    from ..installer.messages import error_object
    doc = error_object(err.code, raw=err.raw_tail, subject=err.subject, fixes=err.fixes, **{k: v for k, v in err.data.items() if isinstance(v, (str, int, float))})
    return _error(status, err.code, doc["title"], cause=doc.get("cause") or str(err), effect=doc.get("effect"), fixes=doc.get("fixes"), subject=err.subject,
                  raw=err.raw_tail or None, severity=doc.get("severity"))


# ---- models --------------------------------------------------------------------------------------------------------------------------
class FixOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    label: str
    kind: str


class NoticeOut(BaseModel):
    """The Notice of API_CONTRACT 2.3: `id` is the instance, `code` the stable id."""
    model_config = ConfigDict(extra="allow")
    id: str
    code: str
    severity: Severity
    title: str
    cause: Optional[str] = None
    effect: Optional[str] = None
    raw: Optional[str] = None
    subject: Optional[Dict[str, Any]] = None
    fixes: List[FixOut] = Field(default_factory=list)
    evidence: Optional[Evidence] = None
    persistent: bool = False
    group: Optional[str] = None


class ErrorOut(BaseModel):
    """A LigandryError as the installer's events carry it (`request_id` is the API's; events have none)."""
    model_config = ConfigDict(extra="allow")
    code: str
    severity: Severity
    title: str
    cause: Optional[str] = None
    effect: Optional[str] = None
    fixes: List[FixOut] = Field(default_factory=list)
    raw: Optional[str] = None
    subject: Optional[Dict[str, Any]] = None


class RangeOut(BaseModel):
    low: float
    high: float


class HostFingerprintOut(BaseModel):
    glibc: Optional[str] = None
    arch: str
    gpus: List[str]
    driver: Optional[str] = None
    prefix: str
    distro_version: Optional[str] = None


class PreflightCheckOut(BaseModel):
    id: str
    group: Literal["computer", "gpu", "disk", "network", "tools", "permissions"]
    status: Literal["ok", "note", "fix", "blocked", "pending", "skipped"]
    title: str
    detail: str
    measured: Dict[str, Any]
    how_we_know: str
    fixes: List[FixOut]
    blocks: List[str]
    state_id: Optional[str] = None
    evidence: Optional[Evidence] = None
    checked_at: str


class SystemStepLine(BaseModel):
    package: str
    why: str
    needed_by: List[str]


class CommandOut(BaseModel):
    text: str
    needs_root: bool = True


class LeaveOut(BaseModel):
    component: str
    loses: str


class SystemStepOut(BaseModel):
    id: str
    title: str
    lines: List[SystemStepLine]
    command: CommandOut
    message_for_admin: str
    check_ids: List[str]
    leave_out: List[LeaveOut]
    wsl: bool


class NetworkSpeedOut(BaseModel):
    bytes_per_s: Optional[float] = None
    host: Optional[str] = None
    sample_bytes: int = 2 * 1024 * 1024
    evidence: Evidence = "unverified"


class ProfileOut(BaseModel):
    id: str
    title: str
    body: str
    preselected: bool
    available: bool
    reason: Optional[str] = None
    state_id: Optional[str] = None
    components: List[str]
    excluded: List[Dict[str, Any]]
    added_because: List[Dict[str, str]]
    download_bytes: int
    disk_bytes: int
    peak_bytes: int
    seconds: Optional[RangeOut] = Field(None, description="{low, high} seconds; null until a speed probe ran and every size is known")
    evidence: Evidence
    verified: bool
    engine: Optional[str] = None


class CheapestEngine(BaseModel):
    id: Optional[str] = None
    variant: Literal["prebuilt_cuda", "source_build", "opencl", "none"]
    reason: str


class ProfilesOut(BaseModel):
    profiles: List[ProfileOut]
    cheapest_engine: CheapestEngine


class RatingOut(BaseModel):
    status: Literal["ok", "caveats", "unavailable"]
    notes: List[str]
    caveats: List[str]
    reason_codes: List[str]


class DependencyOut(BaseModel):
    id: str
    when: List[str]
    unless: List[str]
    applies: bool
    because: str


class DriverMin(BaseModel):
    cuda: str
    driver: str
    verified: bool


class NeedsLib(BaseModel):
    lib: str
    apt: str


class RequirementsOut(BaseModel):
    min_glibc: Optional[str] = None
    cuda_min: Optional[str] = None
    driver_min: Optional[DriverMin] = None
    gpu_min_cc: Optional[str] = None
    needs_tools: List[str]
    needs_libs: List[NeedsLib]
    needs_caps: List[str]
    os: List[str]
    arch: List[str]


class MissingOut(BaseModel):
    kind: Literal["tool", "lib", "glibc", "cuda", "gpu", "os", "arch", "cap"]
    what: str
    have: Optional[str] = None
    need: Optional[str] = None
    fix: Optional[FixOut] = None


class RequirementsStatus(BaseModel):
    met: bool
    missing: List[MissingOut]


class SizesOut(BaseModel):
    download_bytes: int
    disk_bytes: int
    peak_bytes: int
    measured_here: Optional[int] = None
    evidence: Evidence


class TimeOut(BaseModel):
    seconds: Optional[RangeOut] = None
    evidence: Evidence


class HardwareBoundOut(BaseModel):
    targets: str
    built_for: Optional[HostFingerprintOut] = None


class VersionOut(BaseModel):
    installed: Optional[str] = None
    pinned: Optional[str] = None
    sha256: Optional[str] = None
    source: Optional[str] = None
    installed_at: Optional[str] = None
    update_available: Optional[str] = None


class SmokeTestOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    title: str
    status: Literal["ok", "failed", "not_run"]
    seconds: Optional[float] = None
    detail: str = ""
    limits: Optional[Dict[str, Any]] = None
    decoded: Optional[Dict[str, Any]] = None
    log_tail: List[str] = Field(default_factory=list)
    at: Optional[str] = None
    gpu: Optional[str] = None


class HealthOut(BaseModel):
    ok: Optional[bool] = None
    code: Optional[str] = None
    message: str = ""
    checked_at: Optional[str] = None
    selftest: Optional[SmokeTestOut] = None


class VariantOut(BaseModel):
    chosen: Optional[str] = None
    why: Optional[str] = None


class ComponentDoc(BaseModel):
    """API_CONTRACT 4.7: every existing field, plus the card's facts."""
    model_config = ConfigDict(extra="allow")
    id: str
    name: str
    group: str
    description: str
    size_mb: int
    requires: List[str]
    installed: bool
    status: Literal["ok", "caveats", "unavailable"]
    reasons: List[str]
    remote_possible: bool
    title: str
    why: str
    state: ComponentState
    rating: RatingOut
    dependencies: List[DependencyOut]
    dependants: List[str]
    requirements: RequirementsOut
    requirements_status: RequirementsStatus
    sizes: SizesOut
    time: TimeOut
    hosts: List[str]
    relocatable: bool
    rebuild_on: List[str]
    hardware_bound: Optional[HardwareBoundOut] = None
    version: VersionOut
    health: HealthOut
    limits: Optional[Dict[str, Any]] = None
    size_on_disk_bytes: Optional[int] = None
    variant: VariantOut
    engine_id: Optional[str] = None
    provided_by: Optional[str] = None


class PlanOptions(BaseModel):
    link_command: bool = True
    app_menu: bool = False
    use_own_micromamba: bool = True
    assume_no_gpu: bool = Field(False, description="the user chose 'Continue without a GPU' (S06, S07, S09, S12): plan the processor path")
    gpu_targets: Optional[List[str]] = Field(None, description="S13: the compute capabilities to build for (all when null)")


class InstallPlanIn(BaseModel):
    profile: Optional[str] = None
    with_: List[str] = Field(default_factory=list, alias="with")
    without: List[str] = Field(default_factory=list)
    prefix: Optional[str] = None
    options: PlanOptions = Field(default_factory=PlanOptions)
    defer: List[str] = Field(default_factory=list)
    model_config = ConfigDict(populate_by_name=True)


class InstallPlanStepOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    index: int
    count: int
    type: str
    title: str
    why: str
    applies: bool
    skipped_reason: Optional[str] = None
    download_bytes: Optional[int] = None
    disk_bytes: Optional[int] = None
    seconds: Optional[RangeOut] = None
    evidence: Evidence
    indeterminate: bool
    phases: List[str]
    command: Optional[List[str]] = None
    hosts: List[str]
    resumable: bool


class SmokeRef(BaseModel):
    id: str
    title: str


class HardwareBoundPlan(BaseModel):
    targets: str
    facts: List[str]


class InstallPlanComponentOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    title: str
    why: str
    index: int
    status: Literal["planned", "installed", "excluded", "deferred"]
    reason: Optional[str] = None
    included_because: List[str]
    download_bytes: int
    disk_bytes: int
    peak_bytes: int
    seconds: Optional[RangeOut] = None
    evidence: Evidence
    hardware_bound: Optional[HardwareBoundPlan] = None
    steps: List[InstallPlanStepOut]
    smoke_test: SmokeRef


class TotalsOut(BaseModel):
    download_bytes: int
    disk_bytes: int
    peak_bytes: int
    seconds: Optional[RangeOut] = None
    evidence: Evidence
    parts: int


class HostRow(BaseModel):
    host: str
    purpose: str
    components: List[str]


class PrerequisitesOut(BaseModel):
    system_step: Optional[SystemStepOut] = None
    blocking: List[PreflightCheckOut]
    notes: List[PreflightCheckOut]


class ByMount(BaseModel):
    path: str
    required_bytes: int
    free_bytes: int
    ok: bool


class DiskOut(BaseModel):
    required_bytes: int
    margin_pct: int
    by_mount: List[ByMount]
    options: List[FixOut]


class SlowNetworkOut(BaseModel):
    component: str
    seconds: float
    fixes: List[FixOut]


class ExcludedOut(BaseModel):
    id: str
    reason: str
    state_id: Optional[str] = None
    remote_possible: bool


class LockEntry(BaseModel):
    id: str
    version: Optional[str] = None
    sha256: Optional[str] = None
    source: Optional[str] = None
    variant: Optional[str] = None


class LockDoc(BaseModel):
    version: int = 1
    created_at: str
    host: HostFingerprintOut
    components: List[LockEntry]
    ligandry: str


class InstallPlanOut(BaseModel):
    """API_CONTRACT 4.8. `selection`, `states` and `capabilities` are the plan's own inputs, kept so the terminal face
    and the install job work from the same document; `prefix_path` is omitted from public answers."""
    model_config = ConfigDict(extra="allow")
    plan_hash: str
    created_at: str
    prefix: str
    host: HostFingerprintOut
    components: List[InstallPlanComponentOut]
    totals: TotalsOut
    hosts: List[HostRow]
    will_not_touch: List[str]
    sites_offline: bool
    prerequisites: PrerequisitesOut
    disk: DiskOut
    network_speed: Optional[NetworkSpeedOut] = None
    slow_network: Optional[SlowNetworkOut] = None
    excluded: List[ExcludedOut]
    can_start: bool
    blockers: List[NoticeOut]
    notices: List[NoticeOut]
    equivalent_command: str
    lock: LockDoc
    selection: Dict[str, Any]
    states: List[str]


class InstallStartIn(BaseModel):
    plan_hash: str
    dry_run: bool = False
    source: Literal["browser", "terminal"] = "browser"


class InstallStartOut(BaseModel):
    install_id: str
    events_url: str
    state_url: str
    notices: List[NoticeOut] = Field(default_factory=list, description="a stale lock that was cleared (S33)")


class StepProgressOut(BaseModel):
    bytes_done: Optional[int] = None
    bytes_total: Optional[int] = None
    rate_bps: Optional[float] = None
    eta_s: Optional[float] = None
    indeterminate: bool = False
    elapsed_s: float = 0.0
    lines: int = 0
    last_line: Optional[str] = None
    attempt: int = 1


class InstallStepOut(BaseModel):
    index: int
    title: str
    status: Literal["waiting", "running", "ok", "failed", "skipped", "cancelled", "retrying"]
    phase: Optional[str] = None
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    duration_s: Optional[float] = None
    progress: StepProgressOut


class InstallComponentOut(BaseModel):
    id: str
    title: str
    status: Literal["waiting", "running", "installed", "installed_not_working", "failed", "rolled_back", "skipped", "not_attempted", "cancelled",
                    "deferred", "paused"]
    waiting_for: Optional[str] = None
    step_index: Optional[int] = None
    steps: List[InstallStepOut]
    error: Optional[ErrorOut] = None
    smoke_test: Optional[SmokeTestOut] = None
    duration_s: Optional[float] = None


class InstallProgressOut(BaseModel):
    fraction: Optional[float] = None
    indeterminate: bool
    eta_s: Optional[float] = None
    label: str
    weighted_by: Literal["bytes_and_duration"] = "bytes_and_duration"


class StallOut(BaseModel):
    since_s: float
    attempt: int
    max_attempts: int
    next_retry_s: float


class InstallStateOut(BaseModel):
    """API_CONTRACT 4.10."""
    id: str
    plan_hash: Optional[str] = None
    status: InstallStatus
    result: Optional[Literal["success", "partial", "failed", "cancelled"]] = None
    source: Literal["browser", "terminal"]
    pid: Optional[int] = None
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    prefix: str
    dry_run: bool
    components: List[InstallComponentOut]
    progress: InstallProgressOut
    needs_input: Optional[SystemStepOut] = None
    stall: Optional[StallOut] = None
    can_run_example: bool
    last_event_seq: int
    epoch: int
    log_path: str


class CurrentOut(BaseModel):
    install: Optional[InstallStateOut] = None


class LogOut(BaseModel):
    lines: List[str]
    offset: int
    next_offset: int
    total: int


class WaitingFor(BaseModel):
    component: Optional[str] = None
    step: Optional[int] = None


class PauseOut(BaseModel):
    ok: bool = True
    at: Literal["step_boundary"] = "step_boundary"
    waiting_for: WaitingFor


class OkOut(BaseModel):
    ok: bool = True


class CancelIn(BaseModel):
    mode: Literal["stop_and_clean", "after_component"] = "stop_and_clean"


class CancelOut(BaseModel):
    ok: bool = True
    mode: Literal["stop_and_clean", "after_component"]
    will_keep: List[str]
    will_remove: List[str]
    downloads_kept: Literal[True] = True


class RetryStepIn(BaseModel):
    component: str
    step: Optional[int] = None
    delay_s: Optional[float] = Field(None, ge=0, le=86400)


class SkipIn(BaseModel):
    component: str


class SkipOut(BaseModel):
    ok: bool = True
    not_attempted: List[str]


class CleanupOut(BaseModel):
    ok: bool = True
    removed: List[str]


class RepairIn(BaseModel):
    mode: Literal["repair", "rebuild"] = "repair"
    preview: bool = False


class RunningScreenOut(BaseModel):
    id: str
    name: str


class RepairPreviewOut(BaseModel):
    steps: List[InstallPlanStepOut]
    needs_root: Optional[SystemStepOut] = None
    environment_cause: Optional[str] = None
    running_screens: List[RunningScreenOut] = Field(default_factory=list, description="screens running now that use this part: it cannot be repaired or rebuilt under them (409 `E_RUN_ACTIVE`)")


class RemovePath(BaseModel):
    path: str
    bytes: int


class Dependant(BaseModel):
    id: str
    installed: bool


class AlsoRemove(BaseModel):
    id: str
    text: str


class RemovePreviewOut(BaseModel):
    removes: List[RemovePath]
    keeps: List[str]
    dependants: List[Dependant]
    frees_bytes: int
    data_untouched: Literal[True] = True
    also_remove_offer: Optional[AlsoRemove] = None
    running_screens: List[RunningScreenOut] = Field(default_factory=list, description="screens running now that use this part: it cannot be removed under them (409 `E_RUN_ACTIVE`)")


class InstallEvent(BaseModel):
    """The envelope of API_CONTRACT 1.6 and 11.1; the type's own fields follow (`install_id` on every event)."""
    model_config = ConfigDict(extra="allow")
    seq: int
    epoch: int
    ts: str
    scope: Literal["install"] = "install"
    v: Literal[2] = 2
    type: str
    install_id: str


class StorageAction(BaseModel):
    id: str
    label: str
    frees_bytes: int
    preview_url: str


class StorageCategory(BaseModel):
    id: Literal["software", "caches", "maps", "molecule_sets", "targets", "screens", "logs", "exports"]
    bytes: int
    path: str
    actions: List[StorageAction]


class OtherCache(BaseModel):
    tool: Literal["uv", "pip", "conda"]
    path: str
    bytes: int
    note: str


class StorageOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    categories: List[StorageCategory]
    other_caches: List[OtherCache]
    free_bytes: int
    total_bytes: int
    data_dir: str
    prefix: str


class CleanIn(BaseModel):
    actions: List[str]
    preview: bool = True


class CleanRemove(BaseModel):
    path: str
    bytes: int
    what: str


class CleanPreviewOut(BaseModel):
    removes: List[CleanRemove]
    frees_bytes: int


class BrowseRoot(BaseModel):
    id: str
    path: str
    label: str


class BrowseEntry(BaseModel):
    name: str
    kind: Literal["file", "dir"]
    bytes: int
    modified_at: str


class BrowseOut(BaseModel):
    roots: List[BrowseRoot]
    entries: List[BrowseEntry]


class PickIn(BaseModel):
    root: str
    path: str
    as_: Literal["receptor", "library"] = Field(alias="as")
    model_config = ConfigDict(populate_by_name=True)


class DoctorIn(BaseModel):
    include_test_screen: bool = False
    engines: Optional[List[str]] = None


class DoctorRow(BaseModel):
    id: str
    group: Literal["computer", "gpu", "engine", "prep", "record", "test_screen"]
    status: Literal["ok", "note", "fix", "blocked", "pending"]
    title: str
    detail: str
    fixes: List[FixOut]
    smoke_test: Optional[SmokeTestOut] = None
    preflight: Optional[PreflightCheckOut] = None


class DoctorReportOut(BaseModel):
    job_id: str
    at: str
    seconds: float
    rows: List[DoctorRow]
    worst: Literal["ok", "note", "fix", "blocked"]
    support_report: str
    raw: Dict[str, Any]


class GpuInfoOut(BaseModel):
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


class DeviceOut(GpuInfoOut):
    allowed: bool
    index_for: Dict[str, Optional[int]]


class CpuOut(BaseModel):
    threads: int
    affinity: int
    suggested_gnina_cpu: int


class DevicesOut(BaseModel):
    devices: List[DeviceOut]
    index_base: Dict[str, Optional[int]]
    cpu: CpuOut
    sampled_at: str


class ProxyOut(BaseModel):
    https_proxy: Optional[str] = None
    http_proxy: Optional[str] = None
    no_proxy: Optional[str] = None
    ca_file: Optional[str] = None
    localhost_proxied: bool = False


class HostProbeOut(BaseModel):
    host: str
    purpose: str
    ok: Optional[bool] = None
    ms: Optional[int] = None
    status: Optional[int] = None
    error: Optional[str] = None
    code: Optional[Literal["E_NET_HOST", "E_TLS", "E_LOCALHOST_PROXIED", "E_NET_UNREACHABLE"]] = None


class NetworkOut(BaseModel):
    online: Optional[bool] = None
    checked_at: Optional[str] = None
    work_offline: bool
    proxy: ProxyOut
    hosts: List[HostProbeOut]
    speed: Optional[NetworkSpeedOut] = None


class NetworkSettingsIn(BaseModel):
    model_config = ConfigDict(extra="ignore")
    proxy_url: Optional[str] = None
    no_proxy: Optional[str] = None
    ca_file: Optional[str] = None
    work_offline: Optional[bool] = None


class NetworkTestIn(BaseModel):
    hosts: Optional[List[str]] = None
    settings: Optional[NetworkSettingsIn] = None


class BundleIn(BaseModel):
    model_config = ConfigDict(extra="allow")
    with_: List[str] = Field(default_factory=list, alias="with")
    output: Literal["download"] = "download"


# ---- profiles (4.6) -------------------------------------------------------------------------------------------------------------------
def _cheapest_engine(catalog: Catalog, system: SystemInfo) -> dict:
    resolved = resolve_profile("starter", catalog, system)
    if "autodock-gpu" not in resolved.components:
        reason = next((d["reason"] for d in resolved.dropped if d["id"] == "autodock-gpu"), "docking cannot run on this computer")
        return {"id": None, "variant": "none", "reason": reason}
    variant = variant_of(catalog.get("autodock-gpu"), system.capabilities)
    chosen = variant["chosen"] or "none"
    return {"id": "autodock-gpu", "variant": chosen if chosen in ("prebuilt_cuda", "source_build", "opencl") else "none",
            "reason": variant["why"] or "AutoDock-GPU is the smallest docking engine that works here"}


def profiles_doc() -> dict:
    catalog, system, prefix = _catalog(), _system(), _prefix()
    preflight = cached_preflight()
    out = []
    for pid in PROFILES:
        title, body = PROFILE_TITLES.get(pid, (pid, ""))
        resolved = resolve_profile(pid, catalog, system)
        engine = PROFILE_ENGINE.get(pid)
        dropped_engine = next((d for d in resolved.dropped if d["id"] == engine), None) if engine else None
        try:
            plan = build_plan(catalog, system, prefix, {"profile": pid}, preflight=preflight, work_offline=_work_offline())
        except KeyError:
            continue
        planned = [c for c in plan["components"] if c["status"] in ("planned", "installed")]
        excluded = [{"id": e["id"], "reason": e["reason"], "remote_possible": e["remote_possible"]} for e in plan["excluded"]]
        excluded_engine = next((e for e in plan["excluded"] if e["id"] == engine), None) if engine else None
        unavailable = dropped_engine or excluded_engine
        added = []
        for c in plan["components"]:
            for because in c.get("included_because") or []:
                added.append({"id": c["id"], "because": because})
        comps = [c["id"] for c in planned]
        verified = all(catalog.get(c).verified for c in comps if c in catalog.components)
        out.append({"id": pid, "title": title, "body": body, "preselected": pid == "starter", "available": unavailable is None,
                    "reason": unavailable["reason"] if unavailable else None, "state_id": (unavailable or {}).get("state_id"),
                    "components": comps, "excluded": excluded, "added_because": added,
                    "download_bytes": plan["totals"]["download_bytes"], "disk_bytes": plan["totals"]["disk_bytes"], "peak_bytes": plan["totals"]["peak_bytes"],
                    "seconds": as_range(plan["totals"]["seconds"]), "evidence": plan["totals"]["evidence"], "verified": verified, "engine": engine})
    return {"profiles": out, "cheapest_engine": _cheapest_engine(catalog, system)}


@router.get("/profiles", response_model=ProfilesOut)
def profiles() -> Dict[str, Any]:
    """Goal cards, resolved for this host (UX_SPEC SETUP.CHOOSE): sizes in bytes, times with their evidence, what was left out and why."""
    return profiles_doc()


# ---- components (4.7) -----------------------------------------------------------------------------------------------------------------
def _size_on_disk(prefix: Prefix, comp: Component) -> Optional[int]:
    paths = [p for p in component_paths(prefix, comp) if p.exists()]
    if not paths:
        return None
    key = f"{prefix.root}|{comp.id}"
    with _lock:
        hit = _size_cache.get(key)
        if hit and time.monotonic() - hit[0] < SIZE_TTL_S:
            return hit[1]
    total = sum(dir_bytes(p) for p in paths)
    with _lock:
        _size_cache[key] = (time.monotonic(), total)
    return total


def _requirements_status(comp: Component, system: SystemInfo, caps: set, compat) -> dict:
    missing: List[dict] = []
    if comp.os and system.os not in comp.os:
        missing.append({"kind": "os", "what": ", ".join(comp.os), "have": system.os, "need": ", ".join(comp.os), "fix": None})
    if comp.arch and system.arch not in comp.arch:
        missing.append({"kind": "arch", "what": ", ".join(comp.arch), "have": system.arch, "need": ", ".join(comp.arch), "fix": None})
    if version_at_least(system.glibc, comp.min_glibc) is False:
        missing.append({"kind": "glibc", "what": "glibc", "have": system.glibc, "need": comp.min_glibc, "fix": None})
    if system.gpus and comp.cuda_min and version_at_least(system.driver_cuda_version, comp.cuda_min) is False:
        missing.append({"kind": "cuda", "what": "driver CUDA version", "have": system.driver_cuda_version, "need": comp.cuda_min,
                        "fix": {"id": "recheck", "label": "Check again after updating the driver", "kind": "recheck", "check_ids": ["P14"]}})
    known = [g for g in system.gpus if g.cc_tuple]
    if comp.gpu_min_cc and known and all(version_at_least(g.compute_cap, comp.gpu_min_cc) is False for g in known):
        missing.append({"kind": "gpu", "what": "compute capability", "have": ", ".join(g.compute_cap for g in known), "need": comp.gpu_min_cc, "fix": None})
    for cap in comp.needs:
        if cap not in caps:
            missing.append({"kind": "cap", "what": cap, "have": None, "need": cap, "fix": None})
    for tool in comp.tools_needed(caps):
        if not system.tools.get(tool):
            pkg = comp.apt.get(tool) or DEFAULT_APT.get(tool, tool)
            missing.append({"kind": "tool", "what": tool, "have": None, "need": tool,
                            "fix": {"id": f"apt:{pkg}", "label": f"Install {pkg}", "kind": "command", "command": {"text": f"sudo apt-get install -y --no-install-recommends {pkg}", "needs_root": True}}})
    for lib in comp.libs_needed(caps):
        if system.libs and not system.libs.get(lib):
            pkg = comp.apt.get(lib) or DEFAULT_APT.get(lib, lib)
            missing.append({"kind": "lib", "what": lib, "have": None, "need": lib,
                            "fix": {"id": f"apt:{pkg}", "label": f"Install {pkg}", "kind": "command", "command": {"text": f"sudo apt-get install -y --no-install-recommends {pkg}", "needs_root": True}}})
    return {"met": not missing, "missing": missing}


_CARD_OF_ENGINE_STATE = {"ready": "installed", "check_again": "check_stale", "needs_repair": "needs_repair", "needs_rebuild": "needs_rebuild",
                         "not_available": "not_available", "not_installed": "needs_repair"}      # the installer has it, the engine does not find it


def _engine_card_state(engine_id: str, system: SystemInfo, prefix: Prefix) -> Optional[str]:
    """An engine's card says what the engine says of itself: `describe.readiness` is the one function that decides it, and
    Home, the top-bar status and the Engines page ask the same one (R10). None for a component that is not an engine."""
    from ..engines import REGISTRY
    from ..engines.describe import readiness

    engine = REGISTRY.get(engine_id)
    if engine is None:
        return None
    return _CARD_OF_ENGINE_STATE.get(readiness(engine, prefix.root, system, get_data(), probe=False).state)


def _component_state(comp: Component, entry: Optional[dict], compat, installing: Optional[str], system: SystemInfo, prefix: Prefix,
                     health: dict, changed: Optional[str]) -> str:
    if installing == comp.id:
        return "installing"
    if entry is None:
        return "not_available" if compat.status == "unavailable" else "not_installed"
    if changed:
        return "needs_rebuild"
    if health.get("ok") is False:
        return "installed_not_working"
    if comp.install and not any(p.exists() for p in component_paths(prefix, comp)):
        return "needs_repair"
    if comp.id in EngineIds:
        card = _engine_card_state(comp.id, system, prefix)
        if card:
            return card
    at = (health.get("selftest") or {}).get("at") or health.get("checked_at")
    if comp.selftest and at:
        from ..engines.describe import STALE_DAYS
        try:
            age = (time.time() - datetime.fromisoformat(at.replace("Z", "+00:00")).timestamp()) / 86400
            # An engine's self-test goes stale after `describe.STALE_DAYS` (7, UX_SPEC 2.5: the same age `describe.readiness` uses for Home, the
            # strip and the Engines page); only the other parts that carry a smoke test keep the 30 days of `STALE_SELFTEST_DAYS`.
            if age > (STALE_DAYS if comp.id in EngineIds else STALE_SELFTEST_DAYS):
                return "check_stale"
        except ValueError:
            pass
    return "installed"


def component_doc(comp: Component, *, catalog: Catalog, system: SystemInfo, prefix: Prefix, state: Dict[str, dict], installing: Optional[str],
                  plan_component: Optional[dict] = None) -> dict:
    caps = system.capabilities
    compat = rate(comp, system)
    entry = state.get(comp.id)
    provider = None
    if entry is None:
        provider = next((part for part in catalog.components.values()
                         if part.id in state and comp.id in part.provides), None)
        if provider is not None:
            entry = state[provider.id]
    satisfied = entry is not None
    health_entry = (entry or {}).get("health") or {}
    smoke = (entry or {}).get("smoke_test")
    health = {"ok": None if not entry else health_entry.get("state") != "cannot_start", "code": health_entry.get("code"),
              "message": health_entry.get("message") or ("" if entry else "never checked"), "checked_at": health_entry.get("checked_at"),
              "selftest": smoke}
    now_fp = host_fingerprint(system, prefix)
    changed = rebuild_reason(entry, comp.rebuild_on, comp.relocatable, now_fp) if entry else None
    deps = []
    for d in comp.dependencies:
        applies = conditions_met(d, caps)
        deps.append({"id": d["id"], "when": list(d.get("when", [])), "unless": list(d.get("unless", [])), "applies": applies,
                     "because": f"{comp.display_title} cannot start without {catalog.get(d['id']).display_title}" if applies else
                     f"not needed on this computer ({', '.join(d.get('when', []) + ['not ' + u for u in d.get('unless', [])])})"})
    for req in comp.requires:
        deps.append({"id": req, "when": [], "unless": [], "applies": True, "because": f"{comp.display_title} needs {catalog.get(req).display_title}"})
    sizes = {"download_bytes": int(comp.download_mb * 1e6), "disk_bytes": int(comp.disk_mb * 1e6), "peak_bytes": int((comp.download_mb + comp.disk_mb) * 1e6),
             "measured_here": None, "evidence": "estimate"}
    seconds, evidence = None, "unverified"
    if plan_component and plan_component.get("status") == "planned":
        sizes.update(download_bytes=plan_component["download_bytes"], disk_bytes=plan_component["disk_bytes"], peak_bytes=plan_component["peak_bytes"],
                     evidence=plan_component["evidence"] if plan_component.get("seconds") else "estimate")
        seconds, evidence = plan_component.get("seconds"), plan_component.get("evidence", "unverified")
    on_disk = _size_on_disk(prefix, comp) if satisfied and provider is None else None
    if on_disk is not None:
        sizes["measured_here"] = on_disk
    limits = None
    engine_id = comp.id if comp.id in EngineIds else None
    if engine_id and satisfied:
        try:
            from ..engines import REGISTRY
            if engine_id in REGISTRY:
                limits = REGISTRY[engine_id].limits(prefix.root)
        except Exception:        # noqa: BLE001  limits are a bonus on the card, never a failure of the list
            limits = None
    bound = None
    if not comp.relocatable:
        bound = {"targets": system.cuda_targets, "built_for": contract_fingerprint((entry or {}).get("host")) if entry else None}
    pinned_version = comp.version or None
    installed_version = clean_version((entry or {}).get("version"))      # an install made by an older Ligandry may have recorded a start-up warning as the version
    # Some tools print their name and a leading v in the version banner.
    observed = (installed_version or "").casefold().removeprefix(comp.name.casefold() + " ").removeprefix("v")
    update = pinned_version if installed_version and pinned_version and observed != pinned_version.casefold().removeprefix("v") and comp.group != "core" else None
    reason_codes = list(dict.fromkeys(compat.states))
    return {"id": comp.id, "name": comp.name, "group": comp.group, "description": comp.description, "size_mb": comp.size_mb, "requires": comp.requires,
            "installed": satisfied, "status": compat.status, "reasons": compat.reasons, "remote_possible": compat.remote_possible,
            "title": comp.display_title, "why": comp.why,
            "state": ("needs_repair" if provider and not any(p.exists() for p in component_paths(prefix, provider))
                      else _component_state(provider or comp, entry, compat, installing, system, prefix, health, changed)),
            "provided_by": provider.id if provider else None,
            "rating": {"status": compat.status, "notes": compat.notes, "caveats": compat.caveats, "reason_codes": reason_codes},
            "dependencies": deps, "dependants": [d for d in catalog.dependents(comp.id) if catalog.satisfied(d, state)],
            "requirements": {"min_glibc": comp.min_glibc, "cuda_min": comp.cuda_min,
                             "driver_min": comp.driver_min if comp.driver_min and {"cuda", "driver"} <= set(comp.driver_min) else None,
                             "gpu_min_cc": comp.gpu_min_cc, "needs_tools": comp.tools_needed(caps),
                             "needs_libs": [{"lib": lib, "apt": comp.apt.get(lib) or DEFAULT_APT.get(lib, lib)} for lib in comp.libs_needed(caps)],
                             "needs_caps": list(comp.needs), "os": list(comp.os), "arch": list(comp.arch)},
            "requirements_status": _requirements_status(comp, system, caps, compat),
            "sizes": sizes, "time": {"seconds": as_range(seconds), "evidence": evidence}, "hosts": list(comp.hosts), "relocatable": comp.relocatable,
            "rebuild_on": list(comp.rebuild_on), "hardware_bound": bound,
            "version": {"installed": installed_version, "pinned": pinned_version, "sha256": (entry or {}).get("sha256"),
                        "source": next((s.get("url") or (f"github:{s['repo']}@{s['tag']}" if s.get("repo") else None) for s in (entry or {}).get("steps") or [] if s.get("url") or s.get("repo")), None),
                        "installed_at": (entry or {}).get("installed_at"), "update_available": update},
            "health": health, "limits": limits, "size_on_disk_bytes": on_disk, "variant": variant_of(comp, caps), "engine_id": engine_id}


def components_doc(group: Optional[str] = None, refresh: bool = False) -> List[dict]:
    catalog, system, prefix = _catalog(), _system(refresh), _prefix()
    state = prefix.read_state()
    if prefix.recovery is not None and prefix.state_file.exists() is False:
        raise _error(503, "E_STATE_CORRUPT", "Ligandry's install record was damaged and could not be restored.", cause="state.json and state.json.bak are both unreadable.")
    jobs = _jobs()
    current = jobs.current()
    installing = None
    if current and current["status"] in RUNNING_STATES:
        installing = next((c["id"] for c in current["components"] if c["status"] == "running"), None)
    try:
        plan = build_plan(catalog, system, prefix, {"with": [c.id for c in catalog.offered()]}, preflight=cached_preflight(), work_offline=_work_offline())
        planned = {c["id"]: c for c in plan["components"]}
    except Exception:        # noqa: BLE001  the card list must never fail because an estimate could not be made
        planned = {}
    out = []
    for comp in catalog.components.values():
        if group and comp.group != group:
            continue
        if comp.hidden and not catalog.satisfied(comp.id, state) and comp.id not in state:
            continue
        out.append(component_doc(comp, catalog=catalog, system=system, prefix=prefix, state=state, installing=installing, plan_component=planned.get(comp.id)))
    return out


@router.get("/components", response_model=List[ComponentDoc])
def components(group: Optional[str] = Query(None), refresh: int = Query(0)) -> List[Dict[str, Any]]:
    """Every component as a card (UX_SPEC 7.1): the existing fields plus state, rating, requirements, sizes, health, limits."""
    return components_doc(group, bool(refresh))


# ---- the plan (4.8) ------------------------------------------------------------------------------------------------------------------
def _plan_for(body: InstallPlanIn) -> dict:
    catalog, system = _catalog(), _system()
    selection = {"profile": body.profile, "with": body.with_, "without": body.without, "defer": body.defer, "prefix": body.prefix,
                 "options": body.options.model_dump()}
    prefix = Prefix(Path(body.prefix).expanduser()) if body.prefix else _prefix()
    preflight = preflight_doc(for_ids=None, prefix_path=body.prefix) if body.prefix else cached_preflight() or preflight_doc()
    try:
        plan = build_plan(catalog, system, prefix, selection, preflight=preflight, work_offline=_work_offline())
    except KeyError as exc:
        what = str(exc).strip("'\"")
        field = "profile" if "profile" in what else "with"
        raise LigandryError(422, "E_VALIDATION", "The request names something Ligandry does not know.", cause=what, effect="Nothing was changed.",
                            fields=[{"type": "value_error", "loc": ["body", field], "msg": what, "input": body.profile or body.with_}])
    if body.prefix and not preflight["prefix"]["ok"]:
        problem = preflight["prefix"]["problems"][0] if preflight["prefix"]["problems"] else None
        raise _error(422, "E_PREFIX_BAD", problem["title"] if problem else "This folder cannot be used.", cause=problem.get("cause") if problem else None,
                     fixes=problem.get("fixes") if problem else None, subject={"kind": "install", "id": "prefix"})
    _remember_plan(plan)
    return plan


def _public_plan(plan: dict) -> dict:
    """What a client reads of a plan: no server path, and the time estimates as Ranges (the plan keeps them as `[low, high]` inside)."""
    return {k: v for k, v in with_ranges(plan).items() if k != "prefix_path"}


@router.post("/install/plan", response_model=InstallPlanOut)
def install_plan(body: InstallPlanIn) -> Dict[str, Any]:
    """Dry run: the complete, host-resolved plan the Review step renders. Pure: nothing is written, no host contacted."""
    return _public_plan(_plan_for(body))


def _ago(started_at: Optional[str]) -> str:
    """"3 min" for the S33 sentence (`It started {time} ago from the {origin}`)."""
    try:
        seconds = max(0, time.time() - datetime.fromisoformat((started_at or "").replace("Z", "+00:00")).timestamp())
    except ValueError:
        return "a while"
    return f"{int(seconds)} s" if seconds < 60 else f"{int(seconds // 60)} min" if seconds < 3600 else f"{int(seconds // 3600)} h"


# ---- starting, state, stream, log (4.9 to 4.11) -------------------------------------------------------------------------------------------
def _state_or_404(install_id: str) -> dict:
    if not _ID.fullmatch(install_id):
        raise _error(404, "E_NOT_FOUND", "That installation does not exist.", cause=f"No installation has the id '{install_id}'.", subject={"kind": "install", "id": install_id})
    state = _jobs().state(install_id)
    if state is None:
        raise _error(404, "E_NOT_FOUND", "That installation does not exist.", cause=f"No installation has the id '{install_id}'.", subject={"kind": "install", "id": install_id})
    return state


def _fresh_plan_for(plan: dict) -> dict:
    """The same selection planned again now: the host, the prefix or the manifests may have changed (PLAN_STALE)."""
    selection = plan.get("selection") or {}
    body = InstallPlanIn(profile=selection.get("profile"), with_=selection.get("with") or [], without=selection.get("without") or [],
                         prefix=selection.get("prefix"), options=PlanOptions(**(selection.get("options") or {})), defer=selection.get("defer") or [])
    return _plan_for(body)


@router.post("/install", response_model=InstallStartOut, status_code=202)
def install_start(body: InstallStartIn) -> Dict[str, Any]:
    """Start the install a plan describes, as a detached job (I-5). 409 `E_LOCKED` while another runs; 409 `PLAN_STALE` when the plan no longer matches."""
    with _lock:
        plan = _plans.get(body.plan_hash)
    if plan is None:
        raise _error(409, "PLAN_STALE", "The plan changed since you looked.", cause="This plan is not one the server computed recently, or the server was restarted.",
                     effect="Review the new plan before installing.", fixes=[{"id": "recheck", "label": "Review the plan again", "kind": "recheck", "check_ids": []}],
                     subject={"kind": "install", "id": body.plan_hash[:12]})
    if not body.dry_run:                                   # a running install wins over staleness: the answer is "wait or watch it" (S33)
        jobs_now = _jobs() if not plan.get("prefix_path") or Path(plan["prefix_path"]) == get_home() else InstallJobs(Prefix(Path(plan["prefix_path"])))
        running = jobs_now.current()
        if running and running["status"] in RUNNING_STATES:
            exc = _from_install_error(InstallError("Another installation is running", "E_LOCKED", subject={"kind": "install", "id": running["id"]},
                                                   data={"started": _ago(running.get("started_at")), "face": running.get("source", "browser")}), status=409)
            exc.current = running
            raise exc
    fresh = _fresh_plan_for(plan)
    if fresh["plan_hash"] != body.plan_hash:
        raise _error(409, "PLAN_STALE", "The plan changed since you looked.", cause="This computer, the folder or the choices changed after the plan was made.",
                     effect="Review the new plan before installing.", fixes=[{"id": "recheck", "label": "Review the plan again", "kind": "recheck", "check_ids": []}],
                     subject={"kind": "install", "id": body.plan_hash[:12]}, current=_public_plan(fresh))
    if plan["prerequisites"]["system_step"]:
        card = plan["prerequisites"]["system_step"]
        raise _error(409, "E_SUDO_NEEDED", card["title"], cause="A system package must be installed by an administrator first.", effect="Nothing was installed.",
                     fixes=[{"id": "apt", "label": "Copy the command", "kind": "command", "command": card["command"]},
                            {"id": "recheck", "label": "I ran it - check again", "kind": "recheck", "check_ids": card["check_ids"]}],
                     subject={"kind": "install", "id": body.plan_hash[:12]})
    disk = next((b for b in plan["blockers"] if b["code"] == "E_DISK_FULL"), None)
    if disk:
        raise _error(422, "E_DISK_FULL", disk["title"], cause=disk.get("cause"), effect=disk.get("effect"), fixes=disk.get("fixes"), subject={"kind": "install", "id": body.plan_hash[:12]})
    if not plan["can_start"] and not body.dry_run:
        blocker = plan["blockers"][0] if plan["blockers"] else None
        raise _error(409, blocker["code"] if blocker else "E_INVALID", blocker["title"] if blocker else "This plan cannot start.",
                     cause=blocker.get("cause") if blocker else "Nothing in the plan needs installing, or a check blocks it.", fixes=blocker.get("fixes") if blocker else None,
                     subject={"kind": "install", "id": body.plan_hash[:12]})
    jobs = _jobs() if not plan.get("prefix_path") or Path(plan["prefix_path"]) == get_home() else InstallJobs(Prefix(Path(plan["prefix_path"])))
    try:
        install_id, notices = jobs.start(plan, source=body.source, dry_run=body.dry_run)
    except InstallError as err:
        current = jobs.current()
        exc = _from_install_error(err, status=409 if err.code == "E_LOCKED" else 500)
        exc.current = current
        raise exc
    return {"install_id": install_id, "events_url": f"/api/install/{install_id}/events", "state_url": f"/api/install/{install_id}", "notices": notices}


@router.get("/install/current", response_model=CurrentOut)
def install_current() -> Dict[str, Any]:
    """The running install, else the last one when it was interrupted (S32), else null."""
    return {"install": _jobs().current()}


@router.get("/install/{install_id}", response_model=InstallStateOut)
def install_state(install_id: str) -> Dict[str, Any]:
    return _state_or_404(install_id)


@router.get("/install/{install_id}/log", response_model=LogOut)
def install_log(install_id: str, offset: int = Query(0, ge=0), limit: int = Query(1000, ge=1, le=10000), component: Optional[str] = None,
                stream: Optional[Literal["stdout", "stderr"]] = None) -> Dict[str, Any]:
    """Lines of `<prefix>/logs/install-<id>.log` (secrets redacted when written); `offset` is a line index."""
    _state_or_404(install_id)
    return _jobs().log_lines(install_id, offset, limit, component, stream)


def _frame(event: dict, kept: bool = True) -> str:
    body = {**event, "v": 2}
    head = f"id: {body.get('epoch', 1)}.{body['seq']}\n" if kept else ""
    return head + f"event: {body['type']}\ndata: {json.dumps(body, default=str)}\n\n"


def _synthetic(install_id: str, type_: str, seq: int, epoch: int, **payload: Any) -> dict:
    return {"seq": seq, "epoch": epoch, "ts": now_iso(), "scope": "install", "v": 2, "type": type_, "install_id": install_id, **payload}


def _resume_position(last_event_id: Optional[str], after: Optional[int], epoch: Optional[int]) -> Tuple[int, Optional[int]]:
    if last_event_id:
        found = _EVENT_ID.match(last_event_id.strip())
        if found:
            return int(found.group(2)) + 1, int(found.group(1)) if found.group(1) is not None else epoch
        return 0, epoch
    if after is not None:
        return after + 1, epoch
    return 0, None


@router.get("/install/{install_id}/events", response_class=StreamingResponse,
            responses={200: {"model": InstallEvent, "content": {"text/event-stream": {}},
                             "description": "The install stream (API_CONTRACT 11.1), v2 framing: `id: <epoch>.<seq>`, `event:` names the type; resume with "
                                            "`Last-Event-ID` or `?after=&epoch=`; `reset` first when the epoch differs; `: keepalive` every 15 s; "
                                            "`install.finished` then `end` close the stream."}})
async def install_events(install_id: str, last_event_id: Optional[str] = Header(None), after: Optional[int] = Query(None, ge=-1),
                         epoch: Optional[int] = Query(None)) -> StreamingResponse:
    _state_or_404(install_id)
    jobs = _jobs()
    tail = jobs.tail(install_id)
    seq, seen_epoch = _resume_position(last_event_id, after, epoch)

    async def gen():
        position = seq
        tail.refresh()
        current_epoch = tail.epoch or 1
        if seen_epoch is not None and seen_epoch != current_epoch:
            position = 0
            yield _frame(_synthetic(install_id, "reset", position, current_epoch, as_of=position), kept=False)
        last_sent = time.monotonic()
        idle_polls = 0
        while True:
            items = tail.since(position)
            for event in items:
                yield _frame(event)
                last_sent = time.monotonic()
                position = int(event["seq"]) + 1
                if event.get("type") == "install.finished":
                    yield _frame(_synthetic(install_id, "end", position, current_epoch), kept=False)
                    return
            if not items:
                if tail.finished:
                    yield _frame(_synthetic(install_id, "end", position, tail.epoch or current_epoch), kept=False)
                    return
                state = jobs.state(install_id)
                if state and state["status"] == "paused":
                    return
                idle_polls += 1
                if idle_polls % 20 == 0:                                        # every 2 s: a job that died is reported, never a hang
                    if state and state["status"] == "interrupted":
                        yield _frame(_synthetic(install_id, "end", position, current_epoch, interrupted=True), kept=False)
                        return
            if time.monotonic() - last_sent >= KEEPALIVE_S:
                yield ": keepalive\n\n"
                last_sent = time.monotonic()
            await asyncio.sleep(POLL_S)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ---- control (4.12) -------------------------------------------------------------------------------------------------------------------
def _not_running(state: dict, code: str = "NOT_RUNNING") -> LigandryError:
    return _error(409, code, "This installation is not running.", cause=f"Its status is {state['status']}.", subject={"kind": "install", "id": state["id"]})


def _running_step(state: dict) -> Tuple[Optional[str], Optional[int]]:
    for c in state["components"]:
        if c["status"] in ("running", "paused"):
            return c["id"], c.get("step_index")
    return None, None


@router.post("/install/{install_id}/pause", response_model=PauseOut, status_code=202)
def install_pause(install_id: str) -> Dict[str, Any]:
    """Pause at the next step boundary (the running download or step finishes first; UX_SPEC 3.10.1)."""
    state = _state_or_404(install_id)
    if state["status"] not in ("running", "needs_input"):
        raise _not_running(state)
    _jobs().control(install_id, "pause")
    comp, step = _running_step(state)
    return {"ok": True, "at": "step_boundary", "waiting_for": {"component": comp, "step": step}}


@router.post("/install/{install_id}/resume", response_model=OkOut, status_code=202)
def install_resume(install_id: str) -> Dict[str, Any]:
    """Resume a paused install, or an interrupted one from its journal, skipping the finished steps (S32)."""
    state = _state_or_404(install_id)
    jobs = _jobs()
    if state["status"] == "interrupted":
        running = jobs.running_id()
        if running:
            raise _error(409, "E_LOCKED", "Another installation is running.", cause=f"Installation {running} is still running.", subject={"kind": "install", "id": running})
        def replan(selected: List[str]) -> dict:
            return _plan_for(InstallPlanIn(with_=selected))
        try:
            jobs.resume(install_id, replan=replan)
        except InstallError as err:
            raise _from_install_error(err, status=409 if err.code == "E_LOCKED" else 404 if err.code == "E_NOT_FOUND" else 500)
        return {"ok": True}
    if state["status"] not in ("paused", "needs_input"):
        raise _error(409, "NOT_PAUSED", "This installation is not paused.", cause=f"Its status is {state['status']}.", subject={"kind": "install", "id": install_id})
    jobs.control(install_id, "resume")
    return {"ok": True}


@router.post("/install/{install_id}/cancel", response_model=CancelOut, status_code=202)
def install_cancel(install_id: str, body: Optional[CancelIn] = None) -> Dict[str, Any]:
    """Stop and clean up (SIGTERM to the step's process group, SIGKILL after 5 s) or finish the current part first."""
    body = body or CancelIn()
    state = _state_or_404(install_id)
    if state["status"] not in ("running", "paused", "needs_input"):
        raise _not_running(state)
    _jobs().control(install_id, "stop" if body.mode == "stop_and_clean" else "cancel_after")
    keep = [c["id"] for c in state["components"] if c["status"] in ("installed", "skipped")]
    running = [c["id"] for c in state["components"] if c["status"] in ("running", "paused")]
    if body.mode == "after_component":
        keep += running
        running = []
    return {"ok": True, "mode": body.mode, "will_keep": keep, "will_remove": running, "downloads_kept": True}


@router.post("/install/{install_id}/retry-step", response_model=OkOut, status_code=202)
def install_retry_step(install_id: str, body: RetryStepIn) -> Dict[str, Any]:
    """Re-run only a failed step with the cache intact (a download resumes from its `.part`)."""
    state = _state_or_404(install_id)
    comp = next((c for c in state["components"] if c["id"] == body.component), None)
    if comp is None:
        raise LigandryError(422, "E_VALIDATION", "That part is not in this installation.", cause=f"component: {body.component}", effect="Nothing was changed.",
                            fields=[{"type": "value_error", "loc": ["body", "component"], "msg": "not part of this installation", "input": body.component}])
    failed_steps = [s for s in comp["steps"] if s["status"] in ("failed", "cancelled")]
    if comp["status"] not in ("failed", "installed_not_working", "cancelled", "not_attempted") and not failed_steps:
        raise _error(409, "STEP_NOT_FAILED", "That step did not fail.", cause=f"{body.component} is {comp['status']}.", subject={"kind": "component", "id": body.component})
    jobs = _jobs()
    if state["status"] in RUNNING_STATES:
        jobs.control(install_id, "retry", component=body.component, step=body.step, delay_s=body.delay_s)
        return {"ok": True}
    if jobs.running_id():
        raise _error(409, "E_LOCKED", "Another installation is running.", cause="Wait for it, or watch it.", subject={"kind": "install", "id": jobs.running_id()})
    job_file = _prefix().job_file(install_id)
    if not job_file.exists():
        raise _error(409, "STEP_NOT_FAILED", "This installation cannot be retried.", cause="Its plan file is gone; plan the part again instead.", subject={"kind": "install", "id": install_id})
    job = json.loads(job_file.read_text())
    tail = jobs.tail(install_id)
    try:
        jobs.start(job["plan"], source=job.get("source", "browser"), selected=job.get("selected"), skip=[s for s in job.get("skip") or [] if s != body.component],
                   resume_id=install_id, only=[body.component], epoch=(tail.epoch or 1) + 1 if tail else 2,
                   repair=job.get("repair"))                     # retrying a repair is repairing again: its record was never removed (F124)
    except InstallError as err:
        raise _from_install_error(err)
    return {"ok": True}


@router.post("/install/{install_id}/skip", response_model=SkipOut, status_code=202)
def install_skip(install_id: str, body: SkipIn) -> Dict[str, Any]:
    """Skip a part (S22): it ends as not attempted, and so does everything that needs it."""
    state = _state_or_404(install_id)
    if state["status"] not in RUNNING_STATES:
        raise _not_running(state)
    catalog = _catalog()
    if body.component not in catalog.components:
        raise LigandryError(422, "E_VALIDATION", "Unknown component.", cause=body.component, effect="Nothing was changed.",
                            fields=[{"type": "value_error", "loc": ["body", "component"], "msg": "unknown component", "input": body.component}])
    _jobs().control(install_id, "skip", component=body.component)
    planned = [c["id"] for c in state["components"] if c["status"] in ("waiting", "running", "paused")]
    dependants = [d for d in catalog.dependents(body.component) if d in planned]
    return {"ok": True, "not_attempted": [body.component] + dependants}


@router.post("/install/{install_id}/cleanup", response_model=CleanupOut, status_code=202)
def install_cleanup(install_id: str) -> Dict[str, Any]:
    """Remove the partial directories of a stopped install (S28, S32). Never data, never a finished part."""
    state = _state_or_404(install_id)
    if state["status"] in RUNNING_STATES:
        raise _error(409, "RUNNING", "This installation is still running.", cause="Clean up is for an installation that stopped.", subject={"kind": "install", "id": install_id})
    return {"ok": True, "removed": _jobs().cleanup(install_id)}


# ---- lock, repair, removal, bundle (4.13) -----------------------------------------------------------------------------------------------
@router.get("/components/lock", response_model=LockDoc, responses={200: {"content": {"application/toml": {}}}})
def components_lock(format: Optional[Literal["json", "toml"]] = Query(None)) -> Any:
    """`components.lock`: what is installed, from which pinned sources, so another machine can reproduce it."""
    doc = lock_document(_catalog(), _prefix(), _system())
    if format == "toml":
        return PlainTextResponse(lock_toml(doc), media_type="application/toml")
    return doc


@router.post("/components/lock", response_model=InstallPlanOut)
def components_lock_apply(body: LockDoc) -> Dict[str, Any]:
    """What applying a lock file would do: the plan for its components (start it with `POST /api/install`)."""
    catalog = _catalog()
    unknown = [e.id for e in body.components if e.id not in catalog.components]
    if unknown:
        raise LigandryError(422, "E_VALIDATION", "The lock names components Ligandry does not know.", cause=", ".join(unknown), effect="Nothing was changed.",
                            fields=[{"type": "value_error", "loc": ["body", "components"], "msg": f"unknown: {', '.join(unknown)}", "input": unknown}])
    mismatched = [e.id for e in body.components if e.version and catalog.get(e.id).version and e.version != catalog.get(e.id).version]
    if mismatched:
        raise LigandryError(422, "E_VALIDATION", "The lock pins versions this Ligandry does not ship.", cause=", ".join(mismatched), effect="Nothing was changed.",
                            fields=[{"type": "value_error", "loc": ["body", "components"], "msg": f"version not available: {', '.join(mismatched)}", "input": mismatched}])
    return _public_plan(_plan_for(InstallPlanIn(with_=[e.id for e in body.components])))


def _component_or_404(cid: str) -> Component:
    catalog = _catalog()
    if cid not in catalog.components:
        raise _error(404, "E_NOT_FOUND", "That component does not exist.", cause=f"No component has the id '{cid}'.", subject={"kind": "component", "id": cid})
    return catalog.get(cid)


def _environment_cause(entry: Optional[dict]) -> Optional[str]:
    code = ((entry or {}).get("health") or {}).get("code")
    if code in ("E_GLIBC_TOO_OLD", "E_GLIBCXX_TOO_OLD", "E_DRIVER_TOO_OLD"):
        return "Reinstalling will not fix this: this computer's system libraries or driver are older than the program needs."
    return None


def _repair_steps(comp: Component, prefix: Prefix, system: SystemInfo, mode: str) -> List[dict]:
    plan = build_plan(_catalog(), system, prefix, {"with": [comp.id]}, preflight=cached_preflight(), work_offline=_work_offline())
    pc = next((c for c in plan["components"] if c["id"] == comp.id), None)
    if pc is None:
        return []
    if pc["status"] == "installed":                       # plan it as if it were absent: every applicable step would run
        state = prefix.read_state()
        state.pop(comp.id, None)
        from ..installer.plan import build_plan as _bp
        tmp = Prefix(prefix.root)
        tmp.read_state = lambda: state            # type: ignore[method-assign]
        plan = _bp(_catalog(), system, tmp, {"with": [comp.id]}, preflight=cached_preflight(), work_offline=_work_offline())
        pc = next((c for c in plan["components"] if c["id"] == comp.id), None) or pc
    steps = [s for s in pc["steps"] if s["applies"]]
    if mode == "repair":
        done = ((prefix.read_state().get(comp.id) or {}).get("steps") or [])
        done_sigs = set()
        for d in done:
            done_sigs.add(json.dumps({k: d[k] for k in ("type", "url", "tag", "asset", "sha256", "commit") if d.get(k) is not None}, sort_keys=True))
        failed = [s for s in steps if s.get("signature") not in done_sigs or s["type"] == "verify"]
        return failed or steps
    return steps


@router.post("/components/{cid}/repair", response_model=jobapi.JobRef, status_code=202,
             responses={200: {"model": RepairPreviewOut, "description": "`preview: true`: the steps a repair or rebuild would run; nothing was started."},
                        **answers.errors(404, 409, s409="`NOT_INSTALLED` (nothing to repair), `E_LOCKED` (another installation is running) or `E_RUN_ACTIVE` (a running screen uses it)")})
def component_repair(cid: str, body: RepairIn) -> Any:
    """Repair re-runs the failing steps from the journal; rebuild is the hardware-bound rebuild (S42). `preview` lists the steps."""
    comp = _component_or_404(cid)
    prefix, system = _prefix(), _system()
    state = prefix.read_state()
    if not _catalog().satisfied(cid, state):
        raise _error(409, "NOT_INSTALLED", f"{comp.display_title} is not installed.", cause="There is nothing to repair.", subject={"kind": "component", "id": cid})
    steps = _repair_steps(comp, prefix, system, body.mode)
    needs = None
    plan = build_plan(_catalog(), system, prefix, {"with": [cid]}, preflight=cached_preflight(), work_offline=_work_offline())
    if plan["prerequisites"]["system_step"]:
        needs = plan["prerequisites"]["system_step"]
    if body.preview:
        return answers.answer(RepairPreviewOut, {"steps": [{**s, "seconds": as_range(s.get("seconds"))} for s in steps], "needs_root": needs,
                                                 "environment_cause": _environment_cause(state.get(cid)), "running_screens": _screens_using(comp)})
    _refuse_while_screens_use(comp, "rebuilt" if body.mode == "rebuild" else "repaired")
    jobs = _jobs()
    running = jobs.running_id()
    if running:
        raise _error(409, "E_LOCKED", "Another installation is running.", cause=f"Installation {running} is still running.", subject={"kind": "install", "id": running})
    mode = body.mode
    job_plan = plan

    def run(ctx: jobapi.JobContext):
        install_id, _notices = jobs.start(job_plan, source="browser", selected=[cid], only=[cid], repair={"component": cid, "mode": mode})
        ctx.emit("install.ref", install_id=install_id, events_url=f"/api/install/{install_id}/events", state_url=f"/api/install/{install_id}")
        while True:
            state = jobs.state(install_id)
            if state and state["status"] in ("finished", "interrupted"):
                break
            if ctx.cancelled:
                jobs.control(install_id, "stop")
            if state:
                ctx.progress(state["progress"]["label"], None, None, label=state["progress"]["label"])
            time.sleep(0.2)
        if state and state.get("result") != "success":
            failed = next((c for c in state["components"] if c["id"] == cid), None)
            err = (failed or {}).get("error") or {}
            raise LigandryError(500, err.get("code") or "E_INTERNAL", err.get("title") or f"{comp.display_title} could not be repaired.", cause=err.get("cause"),
                                effect=err.get("effect"), subject=Subject(kind="component", id=cid))
        return {"kind": "component", "id": cid, "url": "/api/components"}      # where its new state is read (there is no route for one component)

    job = jobapi.start("component.repair", run, title=f"{'Rebuild' if mode == 'rebuild' else 'Repair'} {comp.display_title}")
    return jobapi.ref_of(job).model_dump()


@router.delete("/components/{cid}", response_model=jobapi.JobRef, status_code=202,
               responses={200: {"model": RemovePreviewOut, "description": "`preview=1`: what goes, what stays and who needs it; nothing was removed."},
                          **answers.errors(404, 409, s404="No component has that id, or it is not installed.",
                                           s409="`REFERENCED` (installed components need it and `force` is 0), `E_LOCKED` (an installation is running) or `E_RUN_ACTIVE` (a running screen uses it)")})
def component_remove(cid: str, force: int = Query(0), preview: int = Query(0), with_dependants: int = Query(0)) -> Any:
    """Remove a component (never the data folder, I-9). Preview says what goes, what stays and who needs it (3.14)."""
    comp = _component_or_404(cid)
    prefix, catalog = _prefix(), _catalog()
    state = prefix.read_state()
    if cid not in state:
        raise _error(404, "E_NOT_FOUND", f"{comp.display_title} is not installed.", cause="There is nothing to remove.", subject={"kind": "component", "id": cid})
    info = removal_preview(catalog, cid, prefix)
    dependants = [{"id": d, "installed": d in state} for d in catalog.dependents(cid)]
    offer = None
    dependencies = catalog.deps_of(comp, _system().capabilities)
    # Offer an orphan runtime before a preparation tool that can also be used on its own.
    for dep in sorted(dependencies, key=lambda cid: catalog.get(cid).group == "prep"):
        if dep in state and not any(o != cid and o in state for o in catalog.dependents(dep)):
            offer = {"id": dep, "text": f"Also remove {catalog.get(dep).display_title}? Nothing else needs it."}
            break
    if preview:
        return answers.answer(RemovePreviewOut, {"removes": info["removes"], "keeps": info["keeps"], "dependants": dependants, "frees_bytes": info["bytes"],
                                                 "also_remove_offer": offer, "running_screens": _screens_using(comp)})
    installed_dependants = [d["id"] for d in dependants if d["installed"]]
    if installed_dependants and not force and not with_dependants:
        raise _error(409, "REFERENCED", f"{comp.display_title} is still needed.", cause=f"{', '.join(installed_dependants)} need it.", effect="Nothing was removed.",
                     subject={"kind": "component", "id": cid})
    running = _jobs().running_id()
    if running:
        raise _error(409, "E_LOCKED", "Another installation is running.", cause=f"Installation {running} is still running.", subject={"kind": "install", "id": running})
    targets = (installed_dependants if with_dependants else []) + [cid]
    for target in targets:
        _refuse_while_screens_use(catalog.get(target), "removed")

    def run(ctx: jobapi.JobContext):
        for n, target in enumerate(targets):
            ctx.progress("removing", n, len(targets), label=f"Removing {catalog.get(target).display_title}")
            try:
                uninstall(catalog, target, prefix, log=lambda line: ctx.log(line), force=True)
            except InstallError as err:
                raise _from_install_error(err, status=409 if err.code == "E_LOCKED" else 500)      # an installation started since the check above
        _size_cache.clear()
        return {"kind": "component", "id": cid, "url": "/api/components"}      # where its new state is read (there is no route for one component)

    job = jobapi.start("component.remove", run, title=f"Remove {comp.display_title}", cancellable=False)
    return jobapi.ref_of(job).model_dump()


@router.post("/components/bundle", response_model=jobapi.JobRef, status_code=202,
             responses=answers.errors(501, s501="Reserved (`features.offline_bundle` is false): `E_NOT_AVAILABLE`, nothing was changed and no job exists."))
def components_bundle(body: BundleIn) -> Any:
    """The offline bundle (P2): 202 with a `JobRef` once it is built. Reserved today: while `features.offline_bundle` is
    false this answers 501 `E_NOT_AVAILABLE` before anything is planned."""
    raise _error(501, "E_NOT_AVAILABLE", "Not available yet in this version.", cause="The offline bundle is planned but not built.", effect="Nothing was changed.",
                 fixes=[{"id": "online", "label": "Install from the internet instead", "kind": "navigate", "to": "/setup/choose"}])


# ---- storage (4.13) -------------------------------------------------------------------------------------------------------------------
def _active_screens() -> List[dict]:
    """The screens this server is running now (id and name): what a map clean, a removal or a rebuild has to wait for."""
    from . import runstate                              # imported here: runstate pulls in the runner, which this module does not otherwise need

    found = []
    for run_id in list(runstate.active()):
        try:
            run = runstate.store().get_run(run_id)
        except Exception:        # noqa: BLE001  a name is a courtesy; the screen counts either way
            run = None
        found.append({"id": run_id, "name": (run or {}).get("name") or run_id})
    return found


PREP_PARTS = ("rdkit-meeko", "autogrid4")      # every screen starts by preparing its molecules and maps with these


def _screens_using(comp: Component) -> List[dict]:
    """The screens running now that use `comp`: the engines of each active campaign, what those engines need, and the preparation tools every
    screen starts with. Removing, repairing or rebuilding such a part would take its executable or environment away from a run (F137)."""
    from . import runstate

    catalog, caps = _catalog(), _system().capabilities
    users = []
    for run_id, campaign in list(runstate.active().items()):
        wanted = set(PREP_PARTS)
        for engine in getattr(campaign, "engines", None) or []:
            engine_id = getattr(engine, "engine_id", None)
            if engine_id in catalog.components:
                wanted |= {c.id for c in catalog.resolve([engine_id], caps)}
        if comp.id in wanted:
            users.append(next((s for s in _active_screens() if s["id"] == run_id), {"id": run_id, "name": run_id}))
    return users


def _refuse_while_screens_use(comp: Component, what: str) -> None:
    users = _screens_using(comp)
    if users:
        names = ", ".join(s["name"] for s in users)
        raise _error(409, "E_RUN_ACTIVE", f"{comp.display_title} is in use", cause=f"{names} {'is' if len(users) == 1 else 'are'} running with it.",
                     effect=f"{comp.display_title} was not {what}.", subject={"kind": "component", "id": comp.id})


def _roots() -> List[dict]:
    roots = default_roots(get_data())
    try:
        from .. import settings
        for r in (settings.effective().get("storage") or {}).get("upload_roots") or []:
            if r.get("id") and r.get("path"):
                roots.append({"id": r["id"], "path": str(Path(r["path"]).expanduser()), "label": r.get("label") or r["id"]})
    except Exception:        # noqa: BLE001  without settings the default roots stand
        pass
    return roots


@router.get("/storage", response_model=StorageOut)
def storage() -> Dict[str, Any]:
    """What takes the space, by category, with the clean actions Ligandry may perform (never another program's cache, I-11)."""
    return storage_doc(_prefix(), get_data(), _jobs().running_id(), bool(_active_screens()))


@router.post("/storage/clean", response_model=jobapi.JobRef, status_code=202,
             responses={200: {"model": CleanPreviewOut, "description": "`preview: true`: what would be removed and how much space it frees; nothing was removed."},
                        **answers.errors(422, s422="`E_VALIDATION`: an action id that is not one of `GET /api/storage`'s actions")})
def storage_clean(body: CleanIn) -> Any:
    """Clean only what Ligandry created (caches, unused maps, the screens the person listed), never another program's cache (I-11).
    `preview: true` (the default) answers 200 with what would go; `preview: false` starts the job (202 `JobRef`, kind `storage.clean`)."""
    prefix, data, running, screens = _prefix(), get_data(), _jobs().running_id(), bool(_active_screens())
    try:
        preview = clean_preview(prefix, body.actions, data, running, screens)
    except KeyError as exc:
        raise LigandryError(422, "E_VALIDATION", "Unknown storage action.", cause=str(exc).strip("'\""), effect="Nothing was changed.",
                            fields=[{"type": "value_error", "loc": ["body", "actions"], "msg": str(exc).strip("'\""), "input": body.actions}])
    if body.preview:
        return answers.answer(CleanPreviewOut, preview)
    actions = list(body.actions)

    def run(ctx: jobapi.JobContext):
        clean_apply(prefix, actions, data, _jobs().running_id(), progress=lambda done, total: ctx.progress("removing", done, total, label="Cleaning"),
                    running_screens=bool(_active_screens()))                      # asked again now: an install or a screen may have started since the preview
        _size_cache.clear()
        return "/api/storage"

    job = jobapi.start("storage.clean", run, title="Clean storage", cancellable=False)
    return jobapi.ref_of(job).model_dump()


@router.get("/storage/browse", response_model=BrowseOut)
def storage_browse(root: str = Query(...), path: str = Query("")) -> Dict[str, Any]:
    """The sandboxed chooser (SEC-8): only inside the listed roots; `..` and absolute paths are refused."""
    try:
        return browse(_roots(), root, path)
    except ValueError as exc:
        raise LigandryError(422, "E_VALIDATION", "That folder cannot be browsed.", cause=str(exc), effect="Nothing was changed.",
                            fields=[{"type": "value_error", "loc": ["query", "path"], "msg": str(exc), "input": path}])


@router.post("/storage/pick", response_model=Union[ReceptorDoc, LibrarySummary], status_code=201,
             responses=answers.errors(404, 413, 415, 422, 503, s404="The root has no such file.",
                                      s413="The file is larger than an upload of that kind may be (`T-TOO-BIG` for a receptor, `E_UPLOAD_TOO_LARGE` for a molecule set).",
                                      s415="The file is not a protein structure Ligandry can read (`T-UNREADABLE`).",
                                      s422="`E_VALIDATION` (the path leaves the root, or names a hidden file) or the `T-*` blocker of a file that cannot be a receptor; "
                                           "`E_NO_MOLECULES` for a file with no molecules"))
def storage_pick(body: PickIn) -> Any:
    """Use a file inside a listed root as a receptor (`ReceptorDoc`) or a molecule set (`LibrarySummary`): the same document
    an upload creates, refused the same way. The chooser is sandboxed (SEC-8): `..`, absolute paths, links that leave the
    root and hidden files are refused, so this never reads a file the folder chooser could not have shown."""
    try:
        target = resolve_inside(_roots(), body.root, body.path)
    except ValueError as exc:
        raise LigandryError(422, "E_VALIDATION", "That file cannot be used.", cause=str(exc), effect="Nothing was changed.",
                            fields=[{"type": "value_error", "loc": ["body", "path"], "msg": str(exc), "input": body.path}])
    if any(part.startswith(".") for part in Path(body.path).parts):
        raise LigandryError(422, "E_VALIDATION", "That file cannot be used.", cause="The folder chooser does not offer hidden files and folders.",
                            effect="Nothing was changed.", fields=[{"type": "value_error", "loc": ["body", "path"],
                                                                   "msg": "hidden files and folders cannot be chosen", "input": body.path}])
    if not target.is_file():
        raise _error(404, "E_NOT_FOUND", "That file does not exist.", cause=display_path(target), subject={"kind": "request", "id": body.path})
    source = {"kind": "picker", "root": body.root, "path": body.path, "filename": target.name}
    if body.as_ == "receptor":
        return receptor_from_file(target, source)
    return library_from_files([target], target.stem, source=source)


# ---- doctor (4.14) ----------------------------------------------------------------------------------------------------------------------
@router.post("/doctor", response_model=jobapi.JobRef, status_code=202)
def doctor_start(body: Optional[DoctorIn] = None) -> Dict[str, Any]:
    """Run the checks of Setup, every installed engine's real self-test and the install-record check as a job."""
    body = body or DoctorIn()
    system, prefix, catalog = _system(), _prefix(), _catalog()
    probes = _probes(system)
    engines, include = body.engines, body.include_test_screen
    holder: Dict[str, Any] = {}

    def run(ctx: jobapi.JobContext):
        report = run_doctor(system, probes, prefix, catalog, job_id=ctx.id, engines=engines, include_test_screen=include,
                            emit=lambda event: ctx.emit(event["type"], **{k: v for k, v in event.items() if k != "type"}),
                            progress=lambda phase, done, total: ctx.progress(phase, done, total, label=phase.replace("_", " ")), data_dir=get_data())
        holder["report"] = report
        return {"kind": "job", "id": ctx.id, "url": f"/api/doctor/report?job_id={ctx.id}"}

    job = jobapi.start("doctor", run, title="Doctor")
    return jobapi.ref_of(job).model_dump()


@router.get("/doctor/report", response_model=DoctorReportOut)
def doctor_report(job_id: Optional[str] = Query(None)) -> Dict[str, Any]:
    report = read_report(job_id, get_data())
    if report is None:
        raise _error(404, "E_NOT_FOUND", "No doctor report yet.", cause="Run Doctor first." if not job_id else f"No report for job '{job_id}'.",
                     subject={"kind": "job", "id": job_id or "latest"})
    return report


# ---- devices (4.21) ---------------------------------------------------------------------------------------------------------------------
def _gpu_infos(system: SystemInfo) -> List[dict]:
    simulated = bool((system.sources or {}).get("simulated"))
    out = []
    for g in system.gpus:
        out.append({"index": g.index, "id": f"gpu-{g.index}", "name": g.name, "memory_mb": g.memory_mb, "driver": g.driver, "compute_cap": g.compute_cap,
                    "memory_free_mb": g.memory_free_mb, "utilisation_pct": None, "temperature_c": None, "power_w": None,
                    "unavailable_reason": "simulated host" if simulated else "not sampled by this call (GET /api/status samples the live values)",
                    "uuid": None, "source": "fixture" if simulated else "nvidia-smi"})
    return out


@router.get("/devices", response_model=DevicesOut)
def devices() -> Dict[str, Any]:
    """Every GPU with the index each engine would use for it, and the processor threads (API_CONTRACT 4.21)."""
    system = _system()
    index_base: Dict[str, Optional[int]] = {}
    engines: Dict[str, Any] = {}
    try:
        from ..engines import REGISTRY
        engines = dict(REGISTRY)
    except Exception:        # noqa: BLE001
        engines = {}
    for eid in EngineIds:
        engine = engines.get(eid)
        index_base[eid] = getattr(engine, "device_index_base", None) if engine else None
    allowed: List[str] = []
    try:
        from .. import settings
        allowed = list((settings.effective().get("computer") or {}).get("gpus_allowed") or [])
    except Exception:        # noqa: BLE001
        allowed = []
    rows = []
    for info in _gpu_infos(system):
        index_for = {}
        for eid, engine in ((e, engines.get(e)) for e in EngineIds):
            if engine is not None and hasattr(engine, "to_engine_index"):
                index_for[eid] = engine.to_engine_index(info["index"])
            else:
                index_for[eid] = None
        rows.append({**info, "allowed": not allowed or info["id"] in allowed, "index_for": index_for})
    affinity = system.cpu_affinity or system.cpu_count or 1
    return {"devices": rows, "index_base": index_base, "cpu": {"threads": system.cpu_count, "affinity": affinity, "suggested_gnina_cpu": max(1, affinity)},
            "sampled_at": now_iso()}


# ---- network (4.22) ---------------------------------------------------------------------------------------------------------------------
HOST_PURPOSE = {"github.com": "source code and release downloads", "release-assets.githubusercontent.com": "release files hosted by GitHub",
                "pypi.org": "the Python package index", "files.pythonhosted.org": "Python package files", "conda.anaconda.org": "conda-forge packages",
                "archives.boost.io": "the Boost source archive", "zenodo.org": "model weights", "huggingface.co": "model weights"}


def _proxy_doc(system: SystemInfo) -> dict:
    env = system.proxy or {}
    return {"https_proxy": env.get("HTTPS_PROXY") or env.get("https_proxy"), "http_proxy": env.get("HTTP_PROXY") or env.get("http_proxy"),
            "no_proxy": env.get("NO_PROXY") or env.get("no_proxy"), "ca_file": os.environ.get("SSL_CERT_FILE") or os.environ.get("REQUESTS_CA_BUNDLE"),
            "localhost_proxied": localhost_proxied() if not (system.sources or {}).get("simulated") else bool(env) and not (env.get("NO_PROXY") or env.get("no_proxy"))}


def _host_rows(results: Dict[str, dict]) -> List[dict]:
    all_failed = bool(results) and not any(r.get("ok") for r in results.values())
    rows = []
    for host, r in results.items():
        code = None
        if not r.get("ok"):
            code = "E_NET_UNREACHABLE" if all_failed else "E_TLS" if r.get("error") == "tls" else "E_NET_HOST"
        rows.append({"host": host, "purpose": HOST_PURPOSE.get(host, "downloads"), "ok": r.get("ok"), "ms": r.get("ms"), "status": r.get("status"),
                     "error": r.get("detail") or (r.get("error") or None), "code": code})
    return rows


def network_doc() -> dict:
    system = _system()
    results = _network_cache.get("hosts") or {}
    speed = _network_cache.get("speed")
    hosts = _host_rows(results)
    online = None if not results else any(r["ok"] for r in hosts)
    return {"online": online, "checked_at": _network_cache.get("checked_at"), "work_offline": _work_offline(), "proxy": _proxy_doc(system), "hosts": hosts,
            "speed": {"bytes_per_s": speed, "host": "github.com" if speed else None, "sample_bytes": 2 * 1024 * 1024, "evidence": "measured_here" if speed else "unverified"} if results else None}


@router.get("/network", response_model=NetworkOut)
def network() -> Dict[str, Any]:
    """The last connectivity probe (cached 60 s; run by the preflight), the proxy as the server sees it, the measured speed."""
    if not _network_cache.get("hosts") or time.monotonic() - _network_cache.get("at", 0) > NETWORK_TTL_S:
        preflight_doc(refresh=True, only=["P08"])
    return network_doc()


@router.post("/network/test", response_model=jobapi.JobRef, status_code=202)
def network_test(body: Optional[NetworkTestIn] = None) -> Dict[str, Any]:
    """Probe the hosts (optionally with proposed proxy and certificate settings before saving them); result at `GET /api/network`."""
    body = body or NetworkTestIn()
    system = _system()
    probes = _probes(system)
    hosts = body.hosts or sorted({h for c in _catalog().offered() for h in c.hosts} | {"github.com", "release-assets.githubusercontent.com"})
    proposed = body.settings.model_dump() if body.settings else None

    def run(ctx: jobapi.JobContext):
        ctx.progress("probing", 0, len(hosts), label="Testing the connection")
        if proposed and (proposed.get("proxy_url") or proposed.get("ca_file")) and not (system.sources or {}).get("simulated"):
            results = probe_hosts(hosts, 3.0, proxy=proposed.get("proxy_url"), ca_file=proposed.get("ca_file"), no_proxy=proposed.get("no_proxy"))
            _network_cache.update(hosts=results, checked_at=now_iso(), at=time.monotonic())
        else:
            probes.network(hosts)
        probes.speed()
        ctx.progress("probing", len(hosts), len(hosts), label="Tested")
        return "/api/network"

    job = jobapi.start("network.test", run, title="Test the connection")
    return jobapi.ref_of(job).model_dump()


capabilities.enable("install_api")
