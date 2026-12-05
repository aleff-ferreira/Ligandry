"""Preflight: the seventeen checks of install-map 6.2 (`P01` to `P17`), each a `PreflightCheck` of API_CONTRACT 2.9.

Every row says what was measured, how we know (the command or file read), its status word (`ok`, `note`, `fix`,
`blocked`, `pending`, `skipped`), which components it blocks and which installer state of UX_SPEC 3.7 it maps to.
The slow facts (network, speed, cudart, sudo, writability) come from `HostProbes`, which the host simulator replaces
from a fixture, so every state is exercised on one machine (3.12). A check that could not run is `skipped` with the
reason in `detail`; a failed row never hides the others.
"""

from __future__ import annotations

import re
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from ..components import Catalog, Component, resolve_profile
from ..runtime import version_at_least
from ..system import SystemInfo, display_path, mount_info
from .download import MICROMAMBA_VERSION, UV_VERSION, micromamba_present, uv_present
from .messages import command_fix, error_object, fix, render
from .plan import DISK_MARGIN_PCT, SLOW_BPS, missing_prerequisites, system_step_for
from .probes import HostProbes
from .state import Prefix, fingerprint_changes, host_fingerprint, now_iso

CHECK_IDS = tuple(f"P{n:02d}" for n in range(1, 18))
GROUPS = {"P01": "computer", "P02": "computer", "P03": "computer", "P04": "disk", "P05": "disk", "P06": "computer", "P07": "tools",
          "P08": "network", "P09": "network", "P10": "tools", "P11": "tools", "P12": "tools", "P13": "tools", "P14": "gpu", "P15": "gpu",
          "P16": "tools", "P17": "permissions"}
STATUS_RANK = {"ok": 0, "skipped": 0, "pending": 0, "note": 1, "fix": 2, "blocked": 3}
TITLES = {"ok": "This computer can run Ligandry", "note": "This computer can run Ligandry",
          "fix": "Almost: one thing needs you", "blocked": "Ligandry cannot run here yet, and here is why"}
SUPPORTED_UBUNTU = ("20.04", "22.04", "24.04")
DEFAULT_HOSTS = ["github.com", "release-assets.githubusercontent.com", "pypi.org", "files.pythonhosted.org", "conda.anaconda.org"]
_BAD_CHARS = re.compile(r"[^\x21-\x7e]")                   # spaces, control characters and non-ASCII in a path (S18)
GPU_TOKEN = "gpu:nvidia"
OLD_GPU_CC = "5.0"
BLACKWELL_MAJOR = 10
NEWER_UBUNTU = "24.04"


def _check(cid: str, status: str, title: str, detail: str, *, measured: Optional[Dict[str, Any]] = None, how: str = "",
           fixes: Optional[List[dict]] = None, blocks: Optional[List[str]] = None, state_id: Optional[str] = None,
           evidence: Optional[str] = "measured_here") -> dict:
    return {"id": cid, "group": GROUPS[cid], "status": status, "title": title, "detail": detail,
            "measured": {k: (v if isinstance(v, (str, int, float, bool)) or v is None else str(v)) for k, v in (measured or {}).items()},
            "how_we_know": how, "fixes": fixes or [], "blocks": sorted(set(blocks or [])), "state_id": state_id, "evidence": evidence,
            "checked_at": now_iso()}


def _skipped(cid: str, title: str, reason: str) -> dict:
    return _check(cid, "skipped", title, reason, evidence=None)


class Context:
    """What every check reads: the host, the probes, the prefix and the components the checks are evaluated for."""

    def __init__(self, system: SystemInfo, probes: HostProbes, prefix: Prefix, catalog: Catalog, for_ids: Optional[List[str]] = None,
                 prefix_path: Optional[Path] = None, work_offline: bool = False):
        self.system, self.probes, self.prefix, self.catalog = system, probes, prefix, catalog
        self.prefix_path = Path(prefix_path) if prefix_path else prefix.root
        self.work_offline = work_offline
        self.caps = set(system.capabilities)
        smi = system.nvidia_smi or {}
        self.gpu_unknown = bool(smi.get("present")) and not smi.get("ok") and not system.gpus       # S09: never plan the OpenCL path silently
        if for_ids is None:                                # the wizard's preselection: the Starter resolved for this host
            for_ids = resolve_profile("starter", catalog, system).components
        elif for_ids == ["all"]:
            for_ids = [c.id for c in catalog.offered()]
        wanted = [c for c in for_ids if c in catalog.components]
        self.components: List[Component] = [c for c in catalog.resolve(wanted, self.caps) if not c.hidden] if wanted else []
        self.ids = [c.id for c in self.components]
        self.simulated = bool((system.sources or {}).get("simulated"))

    def resolvable(self) -> List[Component]:
        """The components whose tools, libraries and OpenCL needs are evaluated: on a GPU-unknown host the GPU
        components wait for P14 (Check again or Continue without a GPU) instead of being planned as OpenCL."""
        if not self.gpu_unknown:
            return self.components
        return [c for c in self.components if GPU_TOKEN not in c.needs]

    # ---- component sets ------------------------------------------------------------------------------------------------------
    def gpu_components(self) -> List[str]:
        return [c.id for c in self.components if GPU_TOKEN in c.needs]

    def cuda_components(self) -> List[str]:
        return [c.id for c in self.components if c.cuda_min]

    def builders(self) -> List[Component]:
        return [c for c in self.components if any(s["type"] == "run" for s in c.applicable_steps(self.caps))]

    def hosts(self) -> List[str]:
        hosts = {h for c in self.components for h in c.hosts}
        if not hosts:
            hosts = set(DEFAULT_HOSTS)
        if any(s["type"] in ("venv", "conda_env") for c in self.components for s in c.applicable_steps(self.caps)):
            hosts |= {"github.com", "release-assets.githubusercontent.com"}            # uv and micromamba come from there
        return sorted(hosts)

    def mount(self) -> Dict[str, Any]:
        if self.simulated or self.prefix_path == self.prefix.root:
            return dict((self.system.mounts or {}).get("prefix") or {})
        return mount_info(self.prefix_path)


# ---- the checks --------------------------------------------------------------------------------------------------------------
def check_p01(ctx: Context) -> dict:
    s = ctx.system
    how = "/etc/os-release (ID, VERSION_ID, ID_LIKE), uname -m"
    measured = {"os": s.os, "distro": s.distro, "version": s.distro_version, "arch": s.arch, "id_like": s.distro_like, "kernel": s.kernel}
    all_ids = [c.id for c in ctx.catalog.offered()]
    if s.os != "linux":
        text = render("S04", distro=s.distro, version=s.distro_version)
        return _check("P01", "blocked", text["title"], "Ligandry installs on Ubuntu Linux and on Ubuntu inside WSL2 for now.", measured=measured, how=how,
                      fixes=[fix("diagnostics", "Copy diagnostics", "apply")], blocks=all_ids, state_id="S04")
    if s.jetson:
        text = render("S41")
        return _check("P01", "blocked", text["title"], text["effect"], measured=measured, how=how + ", /etc/nv_tegra_release", blocks=all_ids, state_id="S41")
    if s.arch not in ("x86_64", "aarch64"):
        text = render("S04", distro=s.distro, version=s.distro_version)
        return _check("P01", "blocked", text["title"], f"Ligandry runs on x86_64 and aarch64 computers; this one is {s.arch}.", measured=measured, how=how,
                      blocks=all_ids, state_id="S04")
    like = (s.distro_like or "").split()
    label = f"Ubuntu {s.distro_version}" + (" on WSL2" if s.wsl and s.wsl_kind == "2" else " on WSL1" if s.wsl else "")
    cores = f"{s.cpu_count} threads"
    memory = f"{s.ram_mb / 1024:.0f} GB memory" if s.ram_mb else "memory unknown"
    if s.distro != "ubuntu":
        if "ubuntu" in like:
            return _check("P01", "note", f"{s.distro} {s.distro_version}, {s.arch}, {cores}, {memory}",
                          f"This is based on Ubuntu, so Ligandry will try. It has not been tested on {s.distro}.", measured=measured, how=how,
                          state_id="S04", evidence="unverified")
        if s.distro == "debian" or "debian" in like:
            return _check("P01", "note", f"{s.distro} {s.distro_version}, {s.arch}, {cores}, {memory}",
                          f"This is based on Debian, so Ligandry will try. It has not been tested on {s.distro}.", measured=measured, how=how,
                          state_id="S04", evidence="unverified")
        text = render("S04", distro=s.distro, version=s.distro_version)
        return _check("P01", "blocked", text["title"], text["cause"], measured=measured, how=how, fixes=[fix("diagnostics", "Copy diagnostics", "apply")],
                      blocks=all_ids, state_id="S04")
    if s.arch == "aarch64":
        text = render("S14")
        return _check("P01", "note", f"{label}, {s.arch}, {cores}, {memory}", f"{text['title']}. {text['effect']}", measured=measured, how=how,
                      state_id="S14", evidence="unverified")
    if s.distro_version and version_at_least(s.distro_version, NEWER_UBUNTU) and s.distro_version not in SUPPORTED_UBUNTU:
        text = render("S40", version=s.distro_version)
        return _check("P01", "note", f"{label}, {s.arch}, {cores}, {memory}", f"{text['title']}. {text['effect']}", measured=measured, how=how,
                      state_id="S40", evidence="unverified")
    if s.distro_version and s.distro_version not in SUPPORTED_UBUNTU and not version_at_least(s.distro_version, "20.04"):
        text = render("S04", distro="Ubuntu", version=s.distro_version)
        return _check("P01", "blocked", text["title"], text["cause"], measured=measured, how=how, blocks=all_ids, state_id="S04")
    if s.distro_version == "20.04":
        text = render("S05", glibc=s.glibc or "2.31")
        return _check("P01", "note", f"{label}, {s.arch}, {cores}, {memory}", f"{text['title']}: {text['cause']}", measured=measured, how=how,
                      state_id="S05", blocks=[c.id for c in ctx.components if version_at_least(s.glibc, c.min_glibc) is False])
    return _check("P01", "ok", f"{label}, {s.arch}, {cores}, {memory}", "A supported Ubuntu.", measured=measured, how=how, state_id="S00")


def check_p02(ctx: Context) -> dict:
    s = ctx.system
    how = "getconf GNU_LIBC_VERSION"
    if not s.glibc:
        return _skipped("P02", "glibc version unknown", "getconf did not answer; components that need a minimum glibc are not checked.")
    too_old = [c for c in ctx.components if version_at_least(s.glibc, c.min_glibc) is False]
    measured = {"glibc": s.glibc, "needs": ", ".join(f"{c.id} {c.min_glibc}" for c in too_old)}
    if too_old:
        names = ", ".join(c.display_title for c in too_old)
        return _check("P02", "note", f"glibc {s.glibc}", f"{names} needs glibc {too_old[0].min_glibc} and this computer has {s.glibc}, so it is not offered.",
                      measured=measured, how=how, blocks=[c.id for c in too_old], state_id="S05" if s.distro_version == "20.04" else None)
    return _check("P02", "ok", f"glibc {s.glibc}", "Every ready-made program can load on this system.", measured=measured, how=how)


def check_p03(ctx: Context) -> dict:
    s = ctx.system
    how = "uname -r and /proc/sys/fs/binfmt_misc/WSLInterop"
    measured = {"wsl": s.wsl, "kind": s.wsl_kind, "kernel": s.kernel}
    if not s.wsl:
        return _check("P03", "ok", "Native Linux", "Not running inside Windows.", measured=measured, how=how)
    if s.wsl_kind == "1":
        text = render("S06", name="Ubuntu")
        return _check("P03", "blocked", text["title"], text["effect"], measured=measured, how=how,
                      fixes=[command_fix("wsl2", "Copy", "wsl --set-version Ubuntu 2", needs_root=False), fix("recheck", "Check again", "recheck", check_ids=["P03", "P14"]),
                             fix("no_gpu", "Continue without a GPU", "apply", patch=[{"op": "replace", "path": "/options/assume_no_gpu", "value": True}])],
                      blocks=ctx.gpu_components(), state_id="S06", evidence="unverified")
    return _check("P03", "ok", "WSL2", "Windows passes the graphics card through to Ubuntu on WSL2.", measured=measured, how=how)


def check_p04(ctx: Context) -> dict:
    path = ctx.prefix_path
    prefix = Prefix(path)
    mount = ctx.mount()
    shown = Path(mount.get("path") or path) if ctx.simulated else path              # the fixture's spelling of the folder (S17, S18)
    how = "findmnt -T, a write test, the path's characters, state.json"
    measured = {"path": display_path(path), "fstype": mount.get("fstype") or "", "exists": bool(mount.get("exists", path.exists())),
                "state_json": prefix.state_file.exists()}
    states: List[str] = []
    if mount.get("network_or_windows") or str(shown).startswith("/mnt/"):
        text = render("S17", path=display_path(shown), fstype=mount.get("fstype") or "a Windows or network drive")
        return _check("P04", "blocked", text["title"], text["effect"], measured={**measured, "states": "S17"}, how=how,
                      fixes=[fix("folder", "Choose a folder inside Linux", "navigate", to="/setup/check")], blocks=ctx.ids, state_id="S17", evidence="unverified")
    if _BAD_CHARS.search(str(shown)):
        text = render("S18", path=display_path(shown))
        return _check("P04", "blocked", text["title"], text["effect"], measured={**measured, "states": "S18"}, how=how,
                      fixes=[fix("folder", "Choose another folder", "navigate", to="/setup/check")], blocks=ctx.ids, state_id="S18", evidence="unverified")
    if not ctx.probes.writable(path):
        text = render("S46", path=display_path(path))
        return _check("P04", "blocked", text["title"], text["effect"], measured={**measured, "states": "S46"}, how=how,
                      fixes=[fix("folder", "Choose another folder", "navigate", to="/setup/check")], blocks=ctx.ids, state_id="S46")
    detail = []
    fixes: List[dict] = []
    if prefix.exists():
        state = prefix.read_state()
        states.append("S01")
        text = render("S01", prefix=display_path(path), n=len(state), size=_human(prefix.size_bytes()) if path.exists() else "0 B")
        detail.append(f"{text['cause']} {text['effect']}")
        fixes += [fix("verify", "Verify it", "navigate", to="/doctor"), fix("folder", "Choose another folder", "navigate", to="/setup/check")]
        if prefix.recovery or prefix.pending_recovery():
            states.append("S34")
            rec = prefix.recovery or prefix.pending_recovery() or {}
            text = render("S34", rebuilt=" and rebuilt it from what is on disk" if rec.get("from") == "scan" else "")
            detail.append(f"{text['title']}. {text['effect']}")
    if prefix.has_user_data():
        states.append("S39")
        text = render("S39", paths=", ".join(prefix.data_paths_present()))
        detail.append(f"{text['cause']} {text['effect']}")
    measured["states"] = ",".join(states)
    if states:
        return _check("P04", "note", f"{display_path(path)} ({mount.get('fstype') or 'local'})", " ".join(detail), measured=measured, how=how, fixes=fixes,
                      state_id=states[0])
    return _check("P04", "ok", f"{display_path(path)} ({mount.get('fstype') or 'local'})", "Ligandry installs into this folder. Everything it downloads stays inside it.",
                  measured=measured, how=how)


def _required_bytes(ctx: Context) -> int:
    state = Prefix(ctx.prefix_path).read_state()
    total = 0
    for comp in ctx.components:
        if ctx.catalog.satisfied(comp.id, state):
            continue
        total += int((comp.download_mb + comp.disk_mb) * 1e6)
        for step in comp.applicable_steps(ctx.caps):
            total += int(step.get("disk_mb", 0) * 1e6)
    return int(round(total * (1 + DISK_MARGIN_PCT / 100)))


def check_p05(ctx: Context) -> dict:
    mount = ctx.mount()
    tmp = (ctx.system.mounts or {}).get("tmp") or {}
    how = "statvfs of the install folder and of the temporary folder, findmnt options"
    free_mb = mount.get("free_mb")
    required = _required_bytes(ctx)
    measured = {"free_bytes": int(free_mb * 1024 * 1024) if free_mb is not None else None, "required_bytes": required, "tmp_noexec": bool(tmp.get("noexec"))}
    if free_mb is None:
        return _skipped("P05", "Free space unknown", "The filesystem did not report its free space; the install will stop if the disk fills (S47).")
    free = int(free_mb * 1024 * 1024)
    fixes = [fix("smaller", "Install a smaller set", "navigate", to="/setup/choose"), fix("folder", "Install somewhere else", "navigate", to="/setup/check"),
             fix("clean", "Clear Ligandry's own download cache", "navigate", to="/settings/storage")]
    notes = []
    state_id = None
    if tmp.get("noexec"):
        text = render("S45", prefix=display_path(ctx.prefix_path))
        notes.append(f"{text['title']}: {text['effect']}")
        state_id = "S45"
    if free < required:
        text = render("S16", free=_human(free), need=_human(required))
        return _check("P05", "blocked", text["title"], text["cause"] + (" " + " ".join(notes) if notes else ""), measured=measured, how=how, fixes=fixes,
                      blocks=ctx.ids, state_id="S16")
    if free < required * 1.2 and required:
        return _check("P05", "note", f"{_human(free)} free here. Your choice will need about {_human(required)}.",
                      "Enough, but with little margin. " + " ".join(notes), measured=measured, how=how, fixes=fixes, state_id=state_id or "S16")
    return _check("P05", "note" if notes else "ok", f"{_human(free)} free here. Your choice will need about {_human(required)}.",
                  " ".join(notes) or "Enough room, with the safety margin.", measured=measured, how=how, state_id=state_id)


def check_p06(ctx: Context) -> dict:
    s = ctx.system
    how = "sched_getaffinity, /proc/meminfo, /sys/fs/cgroup/cpu.max and memory.max"
    measured = {"threads": s.cpu_count, "affinity": s.cpu_affinity, "ram_mb": s.ram_mb, "ram_available_mb": s.ram_available_mb,
                "build_jobs": s.build_jobs, "cgroup_cpu": s.cgroup_cpu_limit, "cgroup_memory_mb": s.cgroup_memory_limit_mb}
    title = f"{s.cpu_count} threads, {s.ram_mb / 1024:.0f} GB memory" if s.ram_mb else f"{s.cpu_count} threads"
    usable = s.cpu_affinity or s.cpu_count or 1
    if ctx.builders() and s.build_jobs < usable:
        text = render("S15", j=s.build_jobs, cpus=usable)
        return _check("P06", "note", title, text["effect"] + " " + text["cause"], measured=measured, how=how, state_id="S15", evidence="estimate")
    return _check("P06", "ok", title, "Enough processor and memory for the selected parts.", measured=measured, how=how)


def check_p07(ctx: Context) -> dict:
    s = ctx.system
    how = "PATH lookup of curl, wget and python3; /etc/ssl/certs/ca-certificates.crt"
    ca = Path("/etc/ssl/certs/ca-certificates.crt")
    fetchers = {t: s.tools.get(t) for t in ("curl", "wget", "python3")}
    measured = {**fetchers, "ca_bundle": str(ca) if ca.exists() else None}
    if not any(fetchers.values()):
        text = render("S03")
        return _check("P07", "blocked", text["title"], text["cause"], measured=measured, how=how,
                      fixes=[command_fix("apt", "Install ca-certificates and curl", "sudo apt-get update && sudo apt-get install -y --no-install-recommends ca-certificates curl"),
                             fix("recheck", "I ran it - check again", "recheck", check_ids=["P07"])],
                      blocks=ctx.ids, state_id="S03")
    found = ", ".join(t for t, p in fetchers.items() if p)
    return _check("P07", "ok", f"{found} found", "Ligandry can download files.", measured=measured, how=how)


def check_p08(ctx: Context, speed: Dict[str, Any]) -> dict:
    hosts = ctx.hosts()
    how = "one HTTPS request per site (3 s each), a 2 MB ranged download for the speed"
    if ctx.work_offline:
        return _skipped("P08", "Work offline is on", "No site is contacted while Work offline is on in Settings, Network.")
    results = ctx.probes.network(hosts)
    ok = [h for h, r in results.items() if r.get("ok")]
    failed = {h: r for h, r in results.items() if not r.get("ok")}
    measured: Dict[str, Any] = {"reached": len(ok), "of": len(hosts), "failed": ", ".join(sorted(failed))}
    bps = ctx.probes.speed() if ok else None
    speed.update({"bytes_per_s": bps, "host": "github.com" if bps else None, "sample_bytes": 2 * 1024 * 1024,
                  "evidence": "measured_here" if bps else "unverified"})
    measured["bytes_per_s"] = bps
    proxied = ctx.probes.localhost_proxied()
    if not ok:
        text = render("S19", n=len(hosts))
        return _check("P08", "blocked", text["title"], text["cause"] + " " + text["effect"], measured=measured, how=how,
                      fixes=[fix("proxy", "Set proxy and certificates", "navigate", to="/settings/network"), fix("bundle", "Choose bundle file...", "navigate", to="/setup/check"),
                             fix("retry", "Try again", "recheck", check_ids=["P08"])],
                      blocks=[c.id for c in ctx.components if c.hosts or c.applicable_steps(ctx.caps)], state_id="S19")
    tls = [h for h, r in failed.items() if r.get("error") == "tls"]
    if failed:
        text = render("S20", n=len(ok), m=len(hosts), failed=", ".join(sorted(failed)))
        detail = text["cause"] + " " + text["effect"]
        if tls:
            detail += f" The certificate check failed for {', '.join(tls)}: a proxy that re-signs secure connections needs its certificate file chosen."
        blocks = [c.id for c in ctx.components if set(c.hosts) & set(failed)]
        return _check("P08", "fix", text["title"], detail, measured=measured, how=how,
                      fixes=[fix("proxy", "Set proxy and certificates", "navigate", to="/settings/network"), fix("retry", "Test connection", "recheck", check_ids=["P08"])],
                      blocks=blocks, state_id="S20")
    detail = f"Reached {len(ok)} of {len(hosts)} sites" + (f" at about {_human(bps)}/s (your measured speed)." if bps else ". We could not measure your connection; times will be shown as estimates.")
    if proxied:
        text = render("E_LOCALHOST_PROXIED")
        return _check("P08", "note", f"Reached {len(ok)} of {len(hosts)} sites", f"{detail} {text['title']}: {text['cause']} {text['effect']}",
                      measured={**measured, "code": "E_LOCALHOST_PROXIED"}, how=how,
                      fixes=[fix("no_proxy", "Add 127.0.0.1 to no_proxy", "apply", patch=[{"op": "add", "path": "/network/no_proxy", "value": "127.0.0.1,localhost"}])],
                      state_id="S20")
    if bps and bps < SLOW_BPS:
        text = render("S23", speed=f"{_human(bps)}/s", component="the largest part", time="a long time")
        return _check("P08", "note", f"Reached {len(ok)} of {len(hosts)} sites at about {_human(bps)}/s", f"{text['title']}: {text['cause']} Downloads resume from where they stopped.",
                      measured=measured, how=how, state_id="S23")
    return _check("P08", "ok", f"Reached {len(ok)} of {len(hosts)} sites" + (f" at about {_human(bps)}/s" if bps else ""), detail, measured=measured, how=how,
                  evidence="measured_here" if bps else "unverified")


def check_p09(ctx: Context) -> dict:
    how = "GET https://api.github.com/rate_limit (not counted against the quota)"
    if ctx.work_offline:
        return _skipped("P09", "GitHub quota not asked", "Work offline is on.")
    quota = ctx.probes.github_rate_limit()
    if quota is None:
        return _skipped("P09", "GitHub quota not asked", "GitHub did not answer; pinned release links do not need the quota.")
    measured = {"limit": quota.get("limit"), "remaining": quota.get("remaining"), "reset_in_s": quota.get("reset_in_s")}
    if quota.get("remaining") == 0:
        text = render("S21", limit=quota.get("limit"), remaining=0, reset=f"{(quota.get('reset_in_s') or 0) // 60} min")
        return _check("P09", "note", text["title"], text["cause"] + " " + text["effect"], measured=measured, how=how, state_id="S21")
    return _check("P09", "ok", f"GitHub allows {quota.get('remaining')} more requests this hour", "Pinned release links are used, so the quota is rarely needed.",
                  measured=measured, how=how)


def check_p10(ctx: Context) -> dict:
    found = uv_present(ctx.prefix) if not ctx.simulated else (ctx.system.tools.get("uv") or None)
    how = "<prefix>/bin/uv, then PATH"
    if found:
        return _check("P10", "ok", "uv found", f"The package tool is at {display_path(Path(found))}.", measured={"uv": display_path(Path(found))}, how=how)
    needed = any(s["type"] == "venv" for c in ctx.components for s in c.applicable_steps(ctx.caps))
    return _check("P10", "note" if needed else "ok", "uv will be downloaded" if needed else "uv not needed",
                  f"The package tool uv {UV_VERSION} (one file, checked against its published checksum) is fetched into the install folder." if needed
                  else "No selected part creates a Python environment.", measured={"uv": None}, how=how)


def check_p11(ctx: Context) -> dict:
    own = micromamba_present(ctx.prefix) if not ctx.simulated else None
    needed = any(s["type"] == "conda_env" for c in ctx.components for s in c.applicable_steps(ctx.caps))
    how = "<prefix>/bin/micromamba; the user's conda is never used (OD2)"
    if own:
        return _check("P11", "ok", "Private micromamba found", "Ligandry's own package manager for conda packages is in place.", measured={"micromamba": own}, how=how)
    if needed:
        text = render("S25")
        return _check("P11", "note", text["title"], text["effect"], measured={"micromamba": None, "version": MICROMAMBA_VERSION}, how=how, state_id="S25")
    return _check("P11", "ok", "No conda packages needed", "No selected part comes from conda-forge.", measured={"micromamba": None}, how=how)


def check_p12(ctx: Context) -> dict:
    needs = {k: v for k, v in missing_prerequisites(ctx.resolvable(), ctx.system, ctx.caps).items() if v["kind"] == "tool"}
    how = "PATH lookup (command -v) for git, make, g++"
    measured = {t: ctx.system.tools.get(t) for t in ("git", "make", "g++", "gcc")}
    if not needs:
        found = ", ".join(t for t in ("git", "make", "g++") if ctx.system.tools.get(t))
        return _check("P12", "ok", f"{found} found" if found else "No build tools needed", "The selected parts can be fetched and built." if found else "No selected part needs git or a compiler.",
                      measured=measured, how=how)
    card = system_step_for(needs, ctx.system, ctx.catalog)
    tools = sorted({n["name"] for n in needs.values()})
    state = "S26" if tools == ["git"] else "S27" if set(tools) <= {"make", "g++", "gcc"} else "S02"
    blocks = sorted({c for n in needs.values() for c in n["components"]})
    return _check("P12", "fix", card["title"] if card else "System packages missing", "Copy the command into your Ubuntu terminal, then check again.",
                  measured=measured, how=how,
                  fixes=[command_fix("apt", "Copy the command", card["command"]["text"] if card else ""), fix("recheck", "I ran it - check again", "recheck", check_ids=["P12", "P13"]),
                         fix("leave_out", f"Leave out {', '.join(blocks)}", "apply", patch=[{"op": "add", "path": "/without/-", "value": c} for c in blocks])],
                  blocks=blocks, state_id=state)


def check_p13(ctx: Context) -> dict:
    needs = {k: v for k, v in missing_prerequisites(ctx.resolvable(), ctx.system, ctx.caps).items() if v["kind"] == "lib"}
    how = "ldconfig -p"
    measured = {lib: path for lib, path in (ctx.system.libs or {}).items()}
    if not ctx.system.libs:
        return _skipped("P13", "Shared libraries not checked", "ldconfig did not answer; the component checks after install will catch a missing library.")
    if not needs:
        return _check("P13", "ok", "Shared libraries found", "Every library the ready-made programs load is on this system.", measured=measured, how=how)
    card = system_step_for(needs, ctx.system, ctx.catalog)
    blocks = sorted({c for n in needs.values() for c in n["components"]})
    return _check("P13", "fix", card["title"] if card else "System libraries missing", "Copy the command into your Ubuntu terminal, then check again.",
                  measured=measured, how=how,
                  fixes=[command_fix("apt", "Copy the command", card["command"]["text"] if card else ""), fix("recheck", "I ran it - check again", "recheck", check_ids=["P12", "P13"]),
                         fix("leave_out", f"Leave out {', '.join(blocks)}", "apply", patch=[{"op": "add", "path": "/without/-", "value": c} for c in blocks])],
                  blocks=blocks, state_id="S02")


def check_p14(ctx: Context) -> dict:
    s = ctx.system
    smi = s.nvidia_smi or {}
    how = "nvidia-smi (exit status, stderr, the banner's CUDA version); a cudart probe through the installed CUDA runtime"
    gpu_ids = ctx.gpu_components()
    no_gpu_fix = fix("no_gpu", "Continue without a GPU", "apply", patch=[{"op": "replace", "path": "/options/assume_no_gpu", "value": True}])
    if not smi.get("present") and not s.gpus:
        if s.wsl and s.wsl_kind == "2":
            text = render("S07")
            return _check("P14", "fix", text["title"], text["effect"], measured={"nvidia_smi": None, "wsl": True}, how=how,
                          fixes=[fix("recheck", "Check again", "recheck", check_ids=["P14"]), no_gpu_fix], blocks=gpu_ids, state_id="S07", evidence="unverified")
        text = render("S08")
        return _check("P14", "note", text["title"], text["cause"] + " " + text["effect"], measured={"nvidia_smi": None, "opencl_platforms": ", ".join((s.opencl or {}).get("platforms") or [])},
                      how=how, fixes=[fix("prepare_only", "Prepare molecules and proteins here, dock on another computer", "apply",
                                          patch=[{"op": "replace", "path": "/profile", "value": "starter"}]),
                                      fix("opencl", "Also install processor docking (AutoDock-GPU OpenCL build)", "apply",
                                          patch=[{"op": "add", "path": "/with/-", "value": "autodock-gpu"}]),
                                      fix("example", "Just look around with the Example data", "apply", patch=[{"op": "replace", "path": "/profile", "value": "example_only"}])],
                      blocks=gpu_ids, state_id="S08")
    if smi.get("present") and not smi.get("ok") and not s.gpus:
        text = render("S09", stderr=smi.get("stderr", ""))
        return _check("P14", "fix", text["title"], text["effect"], measured={"nvidia_smi": s.tools.get("nvidia-smi"), "returncode": smi.get("returncode"), "stderr": smi.get("stderr", "")},
                      how=how, fixes=[fix("recheck", "Check again", "recheck", check_ids=["P14"]), no_gpu_fix, fix("report", "Copy report", "apply")],
                      blocks=gpu_ids, state_id="S09")
    probe = ctx.probes.cudart(ctx.prefix.root)
    driver_cuda = probe.driver_cuda if probe.ok and probe.driver_cuda else s.driver_cuda_version
    source = probe.source if probe.ok and probe.driver_cuda else "nvidia-smi banner"
    ccs = sorted({g.compute_cap for g in s.gpus if g.compute_cap})
    names = ", ".join(g.name for g in s.gpus)
    measured = {"gpus": names, "memory_mb": ", ".join(str(g.memory_mb) for g in s.gpus), "driver": smi.get("driver") or (s.gpus[0].driver if s.gpus else ""),
                "compute_cap": ", ".join(ccs), "driver_cuda": driver_cuda, "driver_cuda_source": source, "runtime_cuda": probe.runtime_cuda if probe.ok else None}
    title = f"{names} - {s.gpus[0].memory_mb / 1024:.0f} GB - driver {measured['driver']}" if s.gpus else "GPU"
    if ctx.probes.pending_restart():
        text = render("S36")
        return _check("P14", "note", title, f"{text['title']}: {text['effect']}", measured=measured, how=how, state_id="S36", evidence="unverified")
    known = [g for g in s.gpus if g.cc_tuple]
    if known and all(version_at_least(g.compute_cap, OLD_GPU_CC) is False for g in known):
        text = render("S12", cc=", ".join(ccs))
        return _check("P14", "blocked", text["title"], text["cause"] + " " + text["effect"], measured=measured, how=how, fixes=[no_gpu_fix],
                      blocks=ctx.cuda_components(), state_id="S12")
    too_old_driver = [c for c in ctx.components if c.cuda_min and version_at_least(driver_cuda, c.cuda_min) is False]
    if too_old_driver:
        comp = too_old_driver[0]
        text = render("S10", have=driver_cuda, need=comp.cuda_min, component=comp.display_title)
        fixes = [command_fix("driver", "Update the driver, then restart", "sudo ubuntu-drivers install") if not s.wsl
                 else fix("driver", "Update the NVIDIA driver in Windows, then in PowerShell run wsl --update", "command",
                          command={"text": "wsl --update", "needs_root": False}),
                 fix("recheck", "Check again after updating", "recheck", check_ids=["P14"]),
                 fix("skip_gpu", "Skip GPU engines", "apply", patch=[{"op": "add", "path": "/without/-", "value": c.id} for c in too_old_driver])]
        return _check("P14", "fix", text["title"], text["cause"], measured=measured, how=how, fixes=fixes, blocks=[c.id for c in too_old_driver], state_id="S10")
    changed = machine_changed(s, ctx.prefix, ctx.catalog)
    if changed:
        text = render("S42", component="A hardware-bound part", reason="was built for another machine")
        return _check("P14", "note", title, f"{changed['text']} {text['effect']}", measured={**measured, "changed": ", ".join(changed["changed"])}, how=how,
                      fixes=[fix("rebuild", "Rebuild for this computer", "navigate", to="/engines")], state_id="S42")
    notes: List[str] = []
    state_id = None
    if len(ccs) > 1:
        text = render("S13", ccs=", ".join(ccs))
        notes.append(f"{text['title']}: {text['effect']}")
        state_id = "S13"
    if any((g.cc_major or 0) >= BLACKWELL_MAJOR for g in s.gpus):
        g = next(g for g in s.gpus if (g.cc_major or 0) >= BLACKWELL_MAJOR)
        text = render("S11", gpu=g.name, cc=g.compute_cap, j=s.build_jobs, cpus=s.cpu_count)
        notes.append(f"Newer than ready-made AutoDock-GPU: we will build it for your card (one time). {text['cause']}")
        state_id = state_id or "S11"
    elif known and all((g.cc_major or 0) < 7 for g in known):
        text = render("S43", cc=", ".join(ccs))
        notes.append(f"{text['title']}. {text['effect']}")
        state_id = state_id or "S43"
    small = [c for c in ctx.components if c.vram_min_mb and s.gpus and all(g.memory_mb < c.vram_min_mb for g in s.gpus)]
    if small:
        text = render("S44", gpu=s.gpus[0].name, vram=f"{s.gpus[0].memory_mb / 1024:.0f} GB", component=small[0].display_title)
        notes.append(f"{text['cause']} {text['effect']}")
        state_id = state_id or "S44"
    if notes:
        return _check("P14", "note", title, " ".join(notes), measured=measured, how=how, state_id=state_id, evidence="unverified" if state_id in ("S43", "S44") else "measured_here")
    return _check("P14", "ok", title, f"CUDA {driver_cuda} supported by the driver (asked the way the programs do: {source})." if driver_cuda else "The graphics card answers.",
                  measured=measured, how=how)


def check_p15(ctx: Context) -> dict:
    s = ctx.system
    ocl = s.opencl or {}
    how = "/etc/OpenCL/vendors/*.icd (and whether each library resolves), clinfo -l"
    platforms = ocl.get("platforms") or []
    icds = ocl.get("icds") or []
    measured = {"loader": ocl.get("loader"), "icds": ", ".join(i.get("file", "") for i in icds), "platforms": ", ".join(platforms),
                "unresolved": ", ".join(i.get("file", "") for i in icds if not i.get("resolves"))}
    needs_opencl = [c for c in ctx.resolvable() if "opencl" in c.needs or any("libOpenCL.so.1" in (st.get("needs_libs") or []) for st in c.applicable_steps(ctx.caps))]
    if s.gpus:
        # A part that needs OpenCL and carries a runtime of its own for this case (Vina-GPU: PoCL, which runs on the card through CUDA) says so.
        own = [c for c in needs_opencl if any("pocl" in " ".join(map(str, st.get("cmd", []))) for st in c.applicable_steps(ctx.caps))]
        if own and not platforms:
            return _check("P15", "ok", "OpenCL: Ligandry adds its own",
                          f"{', '.join(c.title or c.name for c in own)} needs OpenCL and this computer has none. With an NVIDIA GPU Ligandry installs an OpenCL runtime inside that part "
                          "(PoCL, which runs on the card through CUDA).", measured=measured, how=how, evidence="unverified")
        return _check("P15", "ok", "OpenCL not needed", "An NVIDIA GPU is present; the CUDA programs are used.", measured=measured, how=how)
    if ctx.gpu_unknown:
        return _check("P15", "ok", "OpenCL not evaluated", "The NVIDIA driver is installed but not working (see the graphics card row); OpenCL is not considered until that is settled.",
                      measured=measured, how=how)
    if platforms:
        return _check("P15", "ok", f"OpenCL: {', '.join(platforms)}", "An OpenCL platform is available for the OpenCL programs.", measured=measured, how=how,
                      evidence="unverified")
    if needs_opencl:
        return _check("P15", "fix", "No OpenCL device is visible", "The OpenCL programs need an OpenCL driver. Pick the line that matches your hardware.", measured=measured, how=how,
                      fixes=[command_fix("ocl", "Install the OpenCL loader", "sudo apt-get install -y ocl-icd-libopencl1 clinfo"),
                             command_fix("mesa", "AMD or Intel GPU through Mesa", "sudo apt-get install -y mesa-opencl-icd"),
                             command_fix("pocl", "Processor only", "sudo apt-get install -y pocl-opencl-icd"),
                             fix("recheck", "I ran it - check again", "recheck", check_ids=["P15"])],
                      blocks=[c.id for c in needs_opencl], state_id="S08", evidence="unverified")
    return _check("P15", "ok", "No OpenCL device", "No selected part needs OpenCL.", measured=measured, how=how)


def check_p16(ctx: Context) -> dict:
    s = ctx.system
    how = "the environment variables LD_LIBRARY_PATH, PYTHONPATH, VIRTUAL_ENV, CONDA_PREFIX, PYTHONHOME"
    leaky = list(s.leaky_env or [])
    measured = {v: (v in leaky) for v in ("LD_LIBRARY_PATH", "PYTHONPATH", "VIRTUAL_ENV", "CONDA_PREFIX", "PYTHONHOME")}
    if leaky:
        return _check("P16", "note", f"{', '.join(leaky)} set in this shell", "These would leak into every program Ligandry runs; they are removed from every subprocess.",
                      measured=measured, how=how)
    return _check("P16", "ok", "Clean environment", "No variable from another Python or conda setup leaks into the programs.", measured=measured, how=how)


def check_p17(ctx: Context) -> dict:
    s = ctx.system
    how = "id -u; sudo -n true (informational only; Ligandry never calls sudo)"
    if s.root_user:
        text = render("S37")
        return _check("P17", "note", text["title"], text["effect"], measured={"root": True, "container": s.container}, how=how, state_id="S37", evidence="unverified")
    state = ctx.probes.sudo()
    measured = {"root": False, "sudo": state}
    return _check("P17", "ok", "Installing for your user only. No administrator needed.",
                  "Ligandry never calls sudo. System packages, if any, are copy-paste commands with a Check again button.", measured=measured, how=how)


CHECKS: Dict[str, Callable[..., dict]] = {"P01": check_p01, "P02": check_p02, "P03": check_p03, "P04": check_p04, "P05": check_p05, "P06": check_p06,
                                          "P07": check_p07, "P09": check_p09, "P10": check_p10, "P11": check_p11, "P12": check_p12, "P13": check_p13,
                                          "P14": check_p14, "P15": check_p15, "P16": check_p16, "P17": check_p17}


# ---- the document --------------------------------------------------------------------------------------------------------------
def run_preflight(system: SystemInfo, probes: HostProbes, prefix: Prefix, catalog: Catalog, *, for_ids: Optional[List[str]] = None,
                  only: Optional[List[str]] = None, previous: Optional[dict] = None, prefix_path: Optional[Path] = None,
                  work_offline: bool = False) -> dict:
    """The `PreflightDoc` of API_CONTRACT 4.5: always 17 rows in id order; with `only`, the other rows come from `previous`."""
    t0 = time.monotonic()
    ctx = Context(system, probes, prefix, catalog, for_ids, prefix_path, work_offline)
    wanted = set(only or CHECK_IDS)
    unknown = wanted - set(CHECK_IDS)
    if unknown:
        raise KeyError(f"unknown preflight check(s): {', '.join(sorted(unknown))}")
    old = {c["id"]: c for c in (previous or {}).get("checks", [])}
    speed: Dict[str, Any] = dict((previous or {}).get("network_speed") or {}) if previous else {}
    checks: List[dict] = []
    for cid in CHECK_IDS:
        if cid not in wanted and cid in old:
            checks.append(old[cid])
            continue
        try:
            row = check_p08(ctx, speed) if cid == "P08" else CHECKS[cid](ctx)
        except Exception as exc:       # noqa: BLE001  a check that blows up is a skipped row, never a missing one
            row = _skipped(cid, f"{cid} could not run", f"The check stopped unexpectedly ({type(exc).__name__}). Nothing was changed.")
        checks.append(row)
    worst = max(checks, key=lambda c: STATUS_RANK.get(c["status"], 0))["status"]
    worst = worst if worst in ("note", "fix", "blocked") else "ok"
    needs = missing_prerequisites(ctx.components, system, ctx.caps)
    system_step = system_step_for(needs, system, catalog)
    p04 = next(c for c in checks if c["id"] == "P04")
    problems = []
    if p04["status"] == "blocked":
        problems.append(_prefix_notice(p04))
    doc = {"checks": checks, "worst": worst, "title": TITLES[worst], "system_step": system_step,
           "network_speed": speed if speed.get("bytes_per_s") is not None or speed.get("evidence") else None,
           "prefix": {"path": display_path(ctx.prefix_path), "ok": p04["status"] != "blocked", "problems": problems},
           "checked_at": now_iso(), "seconds": round(time.monotonic() - t0, 3),
           "for": ctx.ids, "states": sorted({c["state_id"] for c in checks if c.get("state_id") and (c["state_id"] != "S00" or worst in ("ok", "note"))})}
    return doc


def _prefix_notice(row: dict) -> dict:
    doc = error_object("E_PREFIX_BAD", reason=row["detail"], title=row["title"], fixes=row["fixes"], subject={"kind": "install", "id": "prefix"})
    doc.update(id=f"E_PREFIX_BAD:{row.get('state_id') or 'prefix'}", evidence=row.get("evidence"), persistent=False, group=None)
    return doc


def machine_changed(system: SystemInfo, prefix: Prefix, catalog: Catalog) -> Optional[dict]:
    """S42: the host fingerprint stored at install against the present one, for every hardware-bound component."""
    state = prefix.read_state()
    now = host_fingerprint(system, prefix)
    changed: List[str] = []
    texts: List[str] = []
    for cid, entry in state.items():
        stored = entry.get("host") or {}
        if not stored:
            continue
        comp = catalog.components.get(cid)
        triggers = set(entry.get("rebuild_on") or (comp.rebuild_on if comp else []))
        if not entry.get("relocatable", comp.relocatable if comp else True):
            triggers.add("prefix_moved")
        fired = [c for c in fingerprint_changes(stored, now) if c in triggers]
        if not fired:
            continue
        changed += [f for f in fired if f not in changed]
        title = (comp.display_title if comp else cid)
        if "gpu" in fired:
            old = ", ".join(stored.get("gpu_names") or stored.get("gpu_ccs") or ["another GPU"])
            new = ", ".join(now.get("gpu_names") or now.get("gpu_ccs") or ["no GPU"])
            sentence = f"{title} was built for {old} but this computer now has {new}."
        elif "prefix_moved" in fired:
            sentence = "This install was made somewhere else. Parts may not work."
        else:
            sentence = f"{title}: the system changed since it was built ({', '.join(fired)})."
        if sentence not in texts:                                    # one sentence per cause, not one per part it hit (a moved prefix hits them all)
            texts.append(sentence)
    if not changed:
        return None
    return {"changed": changed, "text": " ".join(texts)}


def _human(n: Optional[float]) -> str:
    if n is None:
        return "?"
    for unit, size in (("GB", 1e9), ("MB", 1e6), ("KB", 1e3)):
        if n >= size:
            return f"{n / size:.1f} {unit}" if unit == "GB" else f"{n / size:.0f} {unit}"
    return f"{n:.0f} B"
