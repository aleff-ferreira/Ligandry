"""Make the server believe in a synthetic host: `detect()`, the preflight probes and the install job follow a fixture.

A fixture is JSON: `system` (a `SystemInfo` as `to_dict()` writes it), `probes` (what the slow probes answer),
`prefix` (what the install folder looks like before the wizard starts: an existing `state.json`, user data, a stale
lock, an interrupted journal) and `time_scale` (how long a simulated step takes relative to its estimate). Faults
(`LIGANDRY_FAULT=net_down,build_fail`) are injected into the simulated executor, which sleeps instead of
downloading or compiling and emits exactly the events the real executor emits (3.11).
"""

from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..components import Component
from ..installer.errors import InstallError
from ..installer.messages import fix
from ..installer.state import Prefix, now_iso
from ..installer.steps import StepContext
from ..runtime import CudaProbe
from ..system import SystemInfo

FIXTURE_DIR = Path(__file__).parent / "fixtures" / "hosts"
FAULT_NAMES = ("disk_full", "net_down", "build_fail", "checksum", "glibc_old", "driver_old", "no_git", "slow_net", "host_down",
               "state_corrupt", "stale_lock", "step_killed", "gpu_changed", "port_busy")
SLOW_BPS = 60_000                    # the 60 KB/s measured on this host during research [N install-map 1.5]
KILLED_INSTALL_ID = "a11ed0000001"   # the interrupted install a fixture leaves behind (S32); an Id of API_CONTRACT 0.3
STALE_INSTALL_ID = "a11ed0000002"    # the dead-pid lock (S33)
_cache: Dict[str, dict] = {}
_prepared: Dict[str, str] = {}       # prefix path -> fixture id, so a prefix is prepared once per process


def fixture_path(name_or_path: str) -> Path:
    path = Path(name_or_path)
    if path.suffix == ".json" and path.exists():
        return path
    candidate = FIXTURE_DIR / f"{name_or_path}.json"
    if candidate.exists():
        return candidate
    raise FileNotFoundError(f"no host fixture '{name_or_path}' (known: {', '.join(p.stem for p in sorted(FIXTURE_DIR.glob('*.json')))})")


def load_fixture(name_or_path: str) -> dict:
    path = fixture_path(name_or_path)
    key = str(path.resolve())
    if key not in _cache:
        _cache[key] = json.loads(path.read_text())
    return _cache[key]


def active_faults() -> List[str]:
    raw = os.environ.get("LIGANDRY_FAULT", "")
    names = [n.strip() for n in raw.split(",") if n.strip()]
    unknown = [n for n in names if n not in FAULT_NAMES]
    if unknown:
        raise ValueError(f"unknown fault(s) {', '.join(unknown)}; known: {', '.join(FAULT_NAMES)}")
    return names


def reset() -> None:
    """Forget prepared prefixes and consumed faults (tests)."""
    _prepared.clear()
    _FAULTS.clear()


# ---- faults ----------------------------------------------------------------------------------------------------------
@dataclass
class Fault:
    name: str
    uses: Optional[int] = None          # None: fires every time

    def fire(self) -> bool:
        if self.uses is None:
            return True
        if self.uses <= 0:
            return False
        self.uses -= 1
        return True


_FAULTS: Dict[str, Fault] = {}
_ONE_SHOT = {"disk_full": 1, "checksum": 1, "host_down": 1, "no_git": 1}


def faults() -> Dict[str, Fault]:
    """The process-wide fault set, built from `LIGANDRY_FAULT` on first use."""
    if not _FAULTS:
        for name in active_faults():
            _FAULTS[name] = Fault(name, _ONE_SHOT.get(name))
    return _FAULTS


def fault_active(name: str) -> bool:
    f = faults().get(name)
    return bool(f) and (f.uses is None or f.uses > 0)


def fault_fire(name: str) -> bool:
    f = faults().get(name)
    return bool(f) and f.fire()


def port_busy(port: int) -> bool:
    """For the terminal face: with the `port_busy` fault the requested port reads as taken once (S38)."""
    return fault_fire("port_busy")


# ---- the synthetic host ---------------------------------------------------------------------------------------------
def simulated_system(name_or_path: str, prefix: Optional[Path] = None) -> SystemInfo:
    data = load_fixture(name_or_path)
    system = SystemInfo.from_dict(data["system"])
    if fault_active("no_git"):
        system.tools["git"] = None
    if fault_active("driver_old"):
        system.nvidia_smi["cuda_version"] = "11.4"
        for gpu in system.gpus:
            gpu.driver = "470.82"
    if prefix is not None:
        prepare_prefix(data, Prefix(Path(prefix)))
    system.sources = {**system.sources, "simulated": f"fixture {data.get('id', name_or_path)}"}
    return system


class SimulatedProbes:
    def __init__(self, data: dict, system: SystemInfo):
        self.data, self.system = data, system
        self.p = data.get("probes", {})

    def network(self, hosts: List[str], timeout: float = 3.0) -> Dict[str, Dict[str, Any]]:
        table = self.p.get("network", {})
        default = self.p.get("network_default", {"ok": True, "ms": 150})
        out = {}
        for host in hosts:
            entry = dict(table.get(host, default))
            entry.setdefault("ms", 150)
            entry.setdefault("error", "")
            out[host] = entry
        return out

    def speed(self) -> Optional[float]:
        if fault_active("slow_net"):
            return float(SLOW_BPS)
        return self.p.get("speed_bytes_per_s")

    def sudo(self) -> str:
        return self.p.get("sudo", "password")

    def cudart(self, prefix: Path) -> CudaProbe:
        c = self.p.get("cudart")
        if not c or fault_active("driver_old"):
            if c and fault_active("driver_old"):
                return CudaProbe(True, "11.4", c.get("runtime_cuda", "12.9"), c.get("devices", []), source="simulated cudart probe")
            return CudaProbe(False, error="no CUDA runtime installed in the prefix yet", source="simulated")
        return CudaProbe(True, c.get("driver_cuda"), c.get("runtime_cuda"), c.get("devices", []), source="simulated cudart probe")

    def writable(self, path: Path) -> bool:
        return self.p.get("writable", True)

    def github_rate_limit(self, timeout: float = 3.0) -> Optional[Dict[str, Any]]:
        return self.p.get("rate_limit", {"limit": 60, "remaining": 55, "reset": int(time.time()) + 1800, "reset_in_s": 1800})

    def localhost_proxied(self) -> bool:
        return self.p.get("localhost_proxied", False)

    def pending_restart(self) -> bool:
        return bool(self.p.get("pending_restart", False))


def simulated_probes(name_or_path: str, system: SystemInfo) -> SimulatedProbes:
    return SimulatedProbes(load_fixture(name_or_path), system)


# ---- what the install folder looks like before the wizard starts ---------------------------------------------------
def _refuse_real_prefix(prefix: Prefix) -> None:
    real = Path.home() / ".ligandry"
    if prefix.root.resolve() == real.resolve():
        raise RuntimeError("the host simulator never writes into the real ~/.ligandry; set LIGANDRY_HOME to a scratch folder")


def prepare_prefix(data: dict, prefix: Prefix) -> None:
    """Write the fixture's pre-existing install record, data folders, lock or journal into the (scratch) prefix, once."""
    key = str(prefix.root)
    if _prepared.get(key) == data.get("id"):
        return
    _refuse_real_prefix(prefix)
    spec = data.get("prefix", {})
    state = spec.get("state")
    if fault_active("gpu_changed"):
        state = {**(state or {}), "autodock-gpu": {"name": "AutoDock-GPU", "group": "engine", "title": "AutoDock-GPU", "version": "1.6",
                                                 "installed_at": "2026-09-01T10:00:00Z", "relocatable": False, "rebuild_on": ["gpu", "prefix_moved", "glibc"],
                                                 "health": {"state": "verified", "kind": "check_command"},
                                                 "host": {"glibc": data["system"].get("glibc", ""), "arch": data["system"].get("arch", "x86_64"),
                                                          "gpu_ccs": ["8.6"], "gpu_names": ["NVIDIA GeForce RTX 3090"], "driver": "550.54", "prefix": str(prefix.root)}}}
    if state is not None:
        prefix.write_state(state)
        for cid in state:
            prefix.component_dir(cid).mkdir(parents=True, exist_ok=True)
    for rel in spec.get("data_dirs", []):
        (prefix.root / rel).mkdir(parents=True, exist_ok=True)
    if fault_active("state_corrupt") or spec.get("corrupt_state"):
        prefix.write_state(state or {"core": {"name": "Ligandry Core", "group": "core"}})
        prefix.state_file.write_text('{"core": {"name": "Ligandry Core", "gro')          # the torn write of install-map 1.4
    if fault_active("stale_lock") or spec.get("stale_lock"):
        prefix.root.mkdir(parents=True, exist_ok=True)
        prefix.lock_file.write_text(json.dumps({"pid": 2147483646, "install_id": STALE_INSTALL_ID, "started_at": "2026-10-13T09:00:00Z", "face": "terminal"}))
    if fault_active("step_killed") or spec.get("interrupted"):
        _write_interrupted_journal(prefix)
    _prepared[key] = data.get("id", key)


def _write_interrupted_journal(prefix: Prefix) -> None:
    """A journal of an install that was killed mid-step: finished steps, a running one, no `install.finished` (S32)."""
    prefix.install_dir.mkdir(parents=True, exist_ok=True)
    events = [
        {"type": "install.started", "selected": ["rdkit-meeko", "autogrid4"], "components": ["core", "rdkit-meeko", "autogrid4"], "face": "browser", "pid": 2147483645},
        {"type": "component.started", "component": "core", "index": 0, "count": 3},
        {"type": "component.finished", "component": "core", "status": "installed"},
        {"type": "component.started", "component": "rdkit-meeko", "index": 1, "count": 3},
        {"type": "step.started", "component": "rdkit-meeko", "step": 0, "title": "Install RDKit, Meeko and PDB2PQR", "signature": "sim"},
        {"type": "step.finished", "component": "rdkit-meeko", "step": 0, "status": "ok", "duration_s": 41.0, "signature": "sim"},
        {"type": "component.finished", "component": "rdkit-meeko", "status": "installed"},
        {"type": "component.started", "component": "autogrid4", "index": 2, "count": 3},
        {"type": "step.started", "component": "autogrid4", "step": 0, "title": "Install AutoGrid4 from conda-forge", "signature": "sim"},
    ]
    with open(prefix.journal_file(KILLED_INSTALL_ID), "w") as fh:
        for seq, ev in enumerate(events):
            fh.write(json.dumps({"seq": seq, "epoch": 1, "ts": "2026-10-13T09:0%d:00Z" % (seq % 10), "install_id": KILLED_INSTALL_ID, **ev}) + "\n")
    state = prefix.read_state()
    state.setdefault("core", {"name": "Ligandry Core", "group": "core"})
    state.setdefault("rdkit-meeko", {"name": "RDKit + Meeko", "group": "prep", "health": {"state": "verified"}})
    prefix.write_state(state)


# ---- the simulated executor ------------------------------------------------------------------------------------------
_NETWORK_STEPS = ("download", "github_release", "git", "venv", "conda_env")
_FAKE_LOG = ["nvcc -ccbin g++ -O3 -gencode arch=compute_120,code=sm_120 -c kernels.cu -o obj/kernels.o",
             "g++ -O3 -fopenmp -c host/src/performdocking.cpp -o obj/performdocking.o",
             "g++ -O3 -fopenmp -c host/src/main.cpp -o obj/main.o", "linking bin/autodock_gpu_128wi"]
_BUILD_FAIL_TAIL = ["host/src/performdocking.cpp:812:5: error: 'cudaMallocAsync' was not declared in this scope",
                    "make: *** [Makefile:118: obj/performdocking.o] Error 1"]


class SimulatedExecutor:
    """Fake sleeps that emit the real events; faults decide where they go wrong (UX_SPEC 3.12)."""

    def __init__(self, time_scale: float = 0.01):
        self.time_scale = time_scale

    def _sleep_ticks(self, ctx: StepContext, seconds: float, ticks: int, on_tick) -> None:
        per = max(seconds / max(ticks, 1), 0.0005)
        for i in range(1, ticks + 1):
            if ctx.cancel.is_set():
                raise InstallError("cancelled", "E_CANCELLED")
            time.sleep(per)
            on_tick(i)

    def run_step(self, step: dict, ctx: StepContext) -> None:
        kind = step["type"]
        ctx.log(f"$ (simulated {kind}) {step.get('title', '')}")
        if ctx.dry_run:
            return
        cdir = ctx.prefix.component_dir(ctx.comp.id)
        cdir.mkdir(parents=True, exist_ok=True)
        est = step.get("est_seconds") or [2, 10]
        seconds = est[0] * self.time_scale
        if kind in _NETWORK_STEPS:
            self._network_step(step, ctx, seconds)
        elif kind == "run":
            self._run_step(step, ctx, seconds)
        if kind == "github_release" and step.get("rename"):
            target = cdir / step["rename"]
            target.write_text("#!/bin/sh\necho 'simulated %s %s'\n" % (ctx.comp.id, ctx.comp.version))
            target.chmod(0o755)
        elif kind == "copy":
            Path(step["dest"]).parent.mkdir(parents=True, exist_ok=True)
            Path(step["dest"]).write_text("#!/bin/sh\necho 'simulated build'\n")
        elif kind in ("venv", "conda_env"):
            env = ctx.prefix.env_dir(ctx.comp.id, step.get("name", ""))
            (env / "bin").mkdir(parents=True, exist_ok=True)

    def _network_step(self, step: dict, ctx: StepContext, seconds: float) -> None:
        total = step.get("size") or int((step.get("download_mb") or 20) * 1e6)
        host = (step.get("url") or f"https://github.com/{step.get('repo', '')}").split("/")[2]
        if fault_active("net_down"):
            raise InstallError(f"could not reach {host}: simulated outage", "E_NET_UNREACHABLE", data={"host": host})
        if fault_fire("host_down"):                       # one host down once (S22): the step is retried, visibly
            raise InstallError(f"{host} answered HTTP 504", "E_NET_HOST", data={"host": host, "attempts": 1, "status": 504})
        rate = float(SLOW_BPS) if fault_active("slow_net") else 8.4e6
        ticks = 8
        disk_full_at = 4 if fault_active("disk_full") else None

        def tick(i: int) -> None:
            done = int(total * i / ticks)
            if disk_full_at and i == disk_full_at and fault_fire("disk_full"):
                raise InstallError("the disk is full (simulated ENOSPC)", "E_DISK_FULL", pause=True)
            ctx.progress("downloading", bytes_done=done, bytes_total=total, rate_bps=rate, eta_s=(total - done) / rate, indeterminate=False)

        self._sleep_ticks(ctx, seconds, ticks, tick)
        if step["type"] in _NETWORK_STEPS and fault_fire("checksum"):
            if ctx.on_retry:
                ctx.on_retry({"attempt": 2, "of": 2, "delay_s": 0, "code": "E_CHECKSUM_MISMATCH",
                              "error": f"{step.get('asset') or step.get('name') or 'the file'} did not match its checksum; downloading it again once"})
            self._sleep_ticks(ctx, seconds / 2, 4, lambda i: ctx.progress("downloading", bytes_done=int(total * i / 4), bytes_total=total, rate_bps=rate, eta_s=0, indeterminate=False))
            raise InstallError(f"{step.get('asset') or step.get('name') or 'the file'} does not match its published checksum (twice)", "E_CHECKSUM_MISMATCH",
                               fixes=[fix("retry", "Retry", "apply"), fix("report", "Copy report", "apply")], data={"file": step.get("asset") or step.get("name") or "file"})
        ctx.progress("extracting" if step.get("extract") or step["type"] in ("venv", "conda_env") else "verifying", indeterminate=True)

    def _run_step(self, step: dict, ctx: StepContext, seconds: float) -> None:
        lines = list(_FAKE_LOG)
        fail = fault_active("build_fail") and "make" in step.get("cmd", [""])[0]
        if fail:
            lines = lines[:2] + _BUILD_FAIL_TAIL

        def tick(i: int) -> None:
            ctx.line("stdout", lines[i - 1])
            ctx.progress("compiling", indeterminate=True, lines=i, elapsed_s=round(i * seconds / len(lines), 2), last_line=lines[i - 1])

        self._sleep_ticks(ctx, seconds, len(lines), tick)
        if fail:
            raise InstallError("make failed with exit code 2 after 130 s", "E_BUILD_FAILED", raw_tail="\n".join(lines),
                               data={"tool": "make", "duration_s": 130.0, "exit_code": 2})

    def verify(self, comp: Component, prefix: Prefix, system: SystemInfo) -> dict:
        """Verification outcomes follow the faults: glibc_old and driver_old make engines 'installed but not working'."""
        if comp.group == "engine" and fault_active("glibc_old"):
            return {"ok": False, "kind": "check_command", "code": "E_GLIBC_TOO_OLD", "message": f"needs glibc 2.35; this system has {system.glibc or '2.31'}",
                    "need": "2.35", "have": system.glibc or "2.31", "version": None, "raw": f"./{comp.id}: /lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.35' not found"}
        if comp.cuda_min and fault_active("driver_old"):
            return {"ok": False, "kind": "cudart_probe", "code": "E_DRIVER_TOO_OLD", "message": f"the driver supports CUDA 11.4; {comp.display_title} needs CUDA {comp.cuda_min}",
                    "need": comp.cuda_min, "have": "11.4", "version": None}
        return {"ok": True, "kind": "check_command" if comp.check else "none", "message": "simulated check passed" if comp.check else "no check defined",
                "version": comp.version or None, "code": None}


def simulated_executor(name_or_path: str) -> SimulatedExecutor:
    data = load_fixture(name_or_path)
    scale = float(os.environ.get("LIGANDRY_SIM_TIME_SCALE", data.get("time_scale", 0.01)))
    return SimulatedExecutor(scale)


def describe() -> dict:
    """What the server is simulating, for the status strip and reports."""
    name = os.environ.get("LIGANDRY_SIMULATE_HOST", "")
    data = load_fixture(name) if name else {}
    return {"fixture": data.get("id", name), "title": data.get("title", ""), "faults": active_faults(), "prepared_at": now_iso()}
