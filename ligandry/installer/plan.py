"""The install plan: the dry run the user reviews before anything is downloaded (UX_SPEC I-2, SETUP.REVIEW; API_CONTRACT 4.8).

Everything the Review screen shows comes from here, computed for this machine from the manifests: the components in
order with why each is included, every step with its plain title and reason, two sizes per component (bytes), times
with their evidence, the sites that will be contacted, what will not be touched, the root-only prerequisites that
block Install (the System step card), the disk check with its 15 percent margin, and a `plan_hash` that
`POST /api/install` must echo so what was reviewed is what runs (AC-SETUP.REVIEW-01). The plan is pure: nothing is
written and no host is contacted; the network facts come from the preflight that ran before.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Dict, List, Optional, Tuple

from ..components import PROFILES, Catalog, Component, rate, resolve_profile
from ..system import SystemInfo
from .download import (MICROMAMBA_ASSETS, MICROMAMBA_VERSION, UV_ASSETS, UV_VERSION, _MAMBA_PLATFORMS, _UV_TRIPLES, micromamba_present,
                       uv_present)
from .messages import command_fix, error_object, fix, render
from .state import Prefix, contract_fingerprint, host_fingerprint, now_iso
from .steps import DEFAULT_APT, step_applies, step_signature

DISK_MARGIN_PCT = 15                 # on top of the sum of sizes (UX_SPEC I-3, S16)
SLOW_BPS = 1_000_000                 # below 1 MB/s the Review offers to defer the big parts (S23)
SLOW_SECONDS = 1800                  # a part that would take longer than this at the measured speed is offered for later
EVIDENCE_RANK = {"measured_here": 0, "your_history": 1, "engine_docs": 2, "estimate": 3, "unverified": 4}
HOST_PURPOSE = {
    "github.com": "source code and release downloads", "release-assets.githubusercontent.com": "release files hosted by GitHub",
    "pypi.org": "the Python package index", "files.pythonhosted.org": "Python package files", "conda.anaconda.org": "conda-forge packages",
    "archives.boost.io": "the Boost source archive", "zenodo.org": "model weights", "huggingface.co": "model weights",
}
WILL_NOT_TOUCH = ["system files", "your shell profile or PATH", "other Python or conda environments", "your GPU driver",
                  "your screens, molecule sets and maps", "caches of other programs"]
PHASES = {"venv": ["resolving", "downloading", "linking"], "conda_env": ["resolving", "downloading", "extracting", "linking"],
          "download": ["downloading", "verifying", "extracting"], "github_release": ["downloading", "verifying", "extracting"],
          "git": ["cloning"], "run": ["compiling"], "copy": ["writing"], "copy_bundled": ["writing"], "micromamba": ["downloading", "verifying"],
          "python": ["downloading", "extracting"], "verify": ["testing"]}
RESUMABLE_TYPES = ("download", "github_release", "git", "micromamba", "python")
BUILD_TOOLS = ("make", "b2", "ninja", "cmake", "nvcc")
GPU_NEEDED = "gpu:nvidia"
EXCLUDING_CHECKS = ("P01", "P02", "P03", "P14", "P15")   # a part that cannot run here is excluded; a full disk or no network blocks the whole plan
DEFAULT_OPTIONS = {"link_command": True, "app_menu": False, "use_own_micromamba": True, "assume_no_gpu": False, "gpu_targets": None}
BLACKWELL_FACTS = [
    "This step takes a while and has no percentage; the time so far is shown.",
    "The result runs only on this GPU generation.",
    "It is bound to this operating system's libraries and must not be copied to another computer.",
    "The build tools (about 1.5 GB) stay installed because the program links to them.",
]


# ---- selection ------------------------------------------------------------------------------------------------------------
def normalise_selection(selection: Dict[str, Any]) -> Dict[str, Any]:
    """The `InstallPlanIn` of API_CONTRACT 4.8 with every default filled in (the hash covers this document)."""
    opts = {**DEFAULT_OPTIONS, **(selection.get("options") or {})}
    return {"profile": selection.get("profile") or None, "with": [c for c in selection.get("with") or [] if c],
            "without": [c for c in selection.get("without") or [] if c], "defer": [c for c in selection.get("defer") or [] if c],
            "prefix": selection.get("prefix") or None, "options": opts}


def selection_ids(catalog: Catalog, system: SystemInfo, selection: Dict[str, Any]) -> Tuple[List[str], List[dict]]:
    """Component ids a selection means on this host, plus what a profile dropped and why."""
    ids: List[str] = []
    dropped: List[dict] = []
    profile = selection.get("profile")
    if profile:
        if profile not in PROFILES:
            raise KeyError(f"Unknown profile '{profile}'. Known: {', '.join(PROFILES)}")
        resolved = resolve_profile(profile, catalog, system)
        ids += resolved.components
        dropped += resolved.dropped
    ids += [c for c in selection.get("with", []) if c]
    without = set(selection.get("without", []))
    ids = [c for c in dict.fromkeys(ids) if c not in without]
    for cid in ids:
        catalog.get(cid)                                   # KeyError with the known list for an unknown id
    return ids, dropped


def _worst(evidences: List[str]) -> str:
    return max(evidences, key=lambda e: EVIDENCE_RANK.get(e, 9)) if evidences else "unverified"


def _sum_seconds(parts: List[Optional[List[float]]]) -> Tuple[Optional[List[float]], bool]:
    known = [p for p in parts if p]
    if not known:
        return None, bool(parts)
    return [round(sum(p[0] for p in known)), round(sum(p[1] for p in known))], len(known) < len(parts)


def as_range(seconds: Any) -> Optional[dict]:
    """A time estimate as API_CONTRACT 2.1 writes it, a `Range` `{low, high}`. A plan keeps `[low, high]` inside (the hash and the
    installer's weights read the lists); whatever a client reads goes through here (F254). None and a Range pass through."""
    if seconds is None or isinstance(seconds, dict):
        return seconds
    low, high = seconds
    return {"low": low, "high": high}


def with_ranges(plan: dict) -> dict:
    """The plan as a client reads it: a copy whose time estimates (each component, each of its steps, the totals) are Ranges.
    The plan itself is left alone."""
    out = dict(plan)
    out["components"] = [{**c, "seconds": as_range(c.get("seconds")), "steps": [{**s, "seconds": as_range(s.get("seconds"))} for s in c.get("steps") or []]}
                         for c in plan.get("components") or []]
    if isinstance(plan.get("totals"), dict):
        out["totals"] = {**plan["totals"], "seconds": as_range(plan["totals"].get("seconds"))}
    return out


def _bytes_of_mb(mb: Any) -> int:
    try:
        return int(round(float(mb) * 1e6))
    except (TypeError, ValueError):
        return 0


def variant_of(comp: Component, caps: set) -> Dict[str, Optional[str]]:
    """Which install branch applies on this host (prebuilt CUDA, source build, OpenCL ...), with the reason."""
    applicable = comp.applicable_steps(caps)
    if not comp.install:
        return {"chosen": None, "why": None}
    if any(s["type"] == "run" and str((s.get("cmd") or [""])[0]).rsplit("/", 1)[-1] in BUILD_TOOLS for s in applicable):
        return {"chosen": "source_build", "why": "no ready-made program exists for this GPU generation; it is compiled here"}
    assets = " ".join(str(s.get("asset", "")) for s in applicable if s["type"] == "github_release").lower()
    if "cuda" in assets:
        return {"chosen": "prebuilt_cuda", "why": "a ready-made CUDA program exists for this GPU"}
    if "ocl" in assets or "opencl" in assets:
        return {"chosen": "opencl", "why": "the OpenCL program runs without an NVIDIA GPU"}
    if applicable:
        return {"chosen": "default", "why": None}
    return {"chosen": None, "why": "no install step applies to this computer"}


# ---- steps ------------------------------------------------------------------------------------------------------------------
def _step_seconds(key: str, size: Optional[int], step: dict, remembered: Dict[str, dict], speed_bps: Optional[float],
                  speed_evidence: str) -> Tuple[Optional[List[float]], str]:
    """Time range and its evidence: remembered duration > size at the measured speed > manifest estimate > nothing."""
    entry = remembered.get(key)
    if entry and entry.get("seconds") is not None:
        return [round(entry["seconds"] * 0.8), round(entry["seconds"] * 1.2) + 1], "your_history"
    if size and speed_bps:
        return [round(size / speed_bps * 0.8), round(size / speed_bps * 1.5) + 1], speed_evidence
    if step.get("est_seconds"):
        return list(step["est_seconds"]), "estimate"
    return None, "unverified"


def _redacted_command(step: dict) -> Optional[List[str]]:
    cmd = step.get("cmd")
    if not cmd:
        return None
    return [str(part) for part in cmd]


def _step_plan(comp: Component, manifest_index: int, step: dict, caps: set, remembered: Dict[str, dict], speed_bps: Optional[float],
               speed_evidence: str) -> dict:
    applies = step_applies(step, caps)
    which = [t for t in step.get("when", []) if t not in caps] + [t for t in step.get("unless", []) if t in caps]
    size = step.get("size")
    download = int(size) if size else _bytes_of_mb(step.get("download_mb", 0))
    seconds, evidence = (_step_seconds(f"{comp.id}:{manifest_index}:{step['type']}", size, step, remembered, speed_bps, speed_evidence)
                         if applies else (None, "unverified"))
    return {"index": 0, "count": 0, "manifest_step": manifest_index, "type": step["type"], "title": step.get("title", step["type"]),
            "why": step.get("why", ""), "applies": applies,
            "skipped_reason": None if applies else f"not for this computer ({', '.join(which) or 'host tokens'})",
            "download_bytes": download if applies else None, "disk_bytes": _bytes_of_mb(step.get("disk_mb", 0)) if applies else None,
            "seconds": seconds, "evidence": evidence, "indeterminate": bool(step.get("indeterminate")) or step["type"] == "run",
            "phases": PHASES.get(step["type"], []), "command": _redacted_command(step) if applies else None,
            "hosts": _step_hosts(comp, step), "resumable": step["type"] in RESUMABLE_TYPES, "signature": step_signature(step),
            "needs_tools": step.get("needs_tools", []), "needs_libs": step.get("needs_libs", []), "verified": step.get("verified", True)}


def _step_hosts(comp: Component, step: dict) -> List[str]:
    kind = step["type"]
    if kind == "github_release":
        return ["github.com", "release-assets.githubusercontent.com"]
    if kind == "git":
        host = str(step.get("url", "")).split("/")[2] if "//" in str(step.get("url", "")) else "github.com"
        return [host]
    if kind == "download":
        url = str(step.get("url", ""))
        return [url.split("/")[2]] if "//" in url else []
    if kind == "venv":
        return [step["index_url"].split("/")[2]] if step.get("index_url") and "//" in step["index_url"] else ["pypi.org", "files.pythonhosted.org"]
    if kind == "conda_env":
        return ["conda.anaconda.org"] + (["pypi.org", "files.pythonhosted.org"] if step.get("pip_packages") else [])
    return []


def _synthetic_step(kind: str, title: str, why: str, size: Optional[int], speed_bps: Optional[float], speed_evidence: str,
                    hosts: List[str], indeterminate: bool = False) -> dict:
    seconds, evidence = (None, "unverified")
    if size and speed_bps:
        seconds, evidence = [round(size / speed_bps * 0.8), round(size / speed_bps * 1.5) + 1], speed_evidence
    return {"index": 0, "count": 0, "manifest_step": None, "type": kind, "title": title, "why": why, "applies": True, "skipped_reason": None,
            "download_bytes": size, "disk_bytes": size, "seconds": seconds, "evidence": evidence, "indeterminate": indeterminate,
            "phases": PHASES.get(kind, []), "command": None, "hosts": hosts, "resumable": kind in RESUMABLE_TYPES, "signature": kind,
            "needs_tools": [], "needs_libs": [], "verified": True}


def smoke_test_for(comp: Component) -> Dict[str, str]:
    from .engine import smoke_test_for as _smoke
    return _smoke(comp)


# ---- prerequisites (the System step card, UX_SPEC 3.9) --------------------------------------------------------------------------
def system_step_for(needs: Dict[str, dict], system: SystemInfo, catalog: Optional[Catalog] = None) -> Optional[dict]:
    """One card for exactly the missing root-only packages of this plan: lines, one copy-paste block, admin message."""
    if not needs:
        return None
    by_package: Dict[str, dict] = {}
    for need in needs.values():
        entry = by_package.setdefault(need["package"], {"items": [], "components": []})
        entry["items"].append(need["name"])
        entry["components"] = sorted(set(entry["components"]) | set(need["components"]))
    packages = sorted(by_package)
    lines = []
    for package in packages:
        entry = by_package[package]
        titles = [catalog.get(c).display_title if catalog and c in catalog.components else c for c in entry["components"]]
        why = _why_package(package, entry["items"])
        lines.append({"package": package, "why": why, "needed_by": titles})
    components = sorted({c for e in by_package.values() for c in e["components"]})
    command = "sudo apt-get install -y --no-install-recommends " + " ".join(packages)
    titles = [catalog.get(c).display_title if catalog and c in catalog.components else c for c in components]
    tools = sorted({i for e in by_package.values() for i in e["items"]})
    title = (f"{', '.join(titles)} needs {_join(tools)} that only an administrator can install" if len(tools) > 1
             else f"{', '.join(titles)} needs {tools[0] if tools else 'a system package'}, which only an administrator can install")
    return {"id": "needs:" + "+".join(packages), "title": title, "lines": lines, "command": {"text": command, "needs_root": True},
            "message_for_admin": (f"Please install these packages on this computer: {' '.join(packages)}. "
                                  f"Ligandry ({', '.join(titles)}) needs them. The command is: {command}"),
            "check_ids": ["P12", "P13"],
            "leave_out": [{"component": c, "loses": (catalog.get(c).why if catalog and c in catalog.components else c)} for c in components],
            "wsl": bool(system.wsl)}


def _join(items: List[str]) -> str:
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1]


def _why_package(package: str, items: List[str]) -> str:
    if package == "build-essential":
        return "to compile for your GPU"
    if package == "git":
        return "to download source code"
    if package.startswith("lib"):
        return f"a library the program loads ({', '.join(items)})"
    return f"needed by the install steps ({', '.join(items)})"


def missing_prerequisites(components: List[Component], system: SystemInfo, caps: set) -> Dict[str, dict]:
    """Tools and loader libraries the planned components need and this computer lacks, keyed `tool:<name>` / `lib:<name>`."""
    needs: Dict[str, dict] = {}
    for comp in components:
        for tool in comp.tools_needed(caps):
            if not system.tools.get(tool):
                needs.setdefault(f"tool:{tool}", {"kind": "tool", "name": tool, "package": comp.apt.get(tool) or DEFAULT_APT.get(tool, tool),
                                                  "components": []})["components"].append(comp.id)
        for lib in comp.libs_needed(caps):
            if system.libs and not system.libs.get(lib):
                needs.setdefault(f"lib:{lib}", {"kind": "lib", "name": lib, "package": comp.apt.get(lib) or DEFAULT_APT.get(lib, lib),
                                                "components": []})["components"].append(comp.id)
    return needs


# ---- the plan ----------------------------------------------------------------------------------------------------------------
def effective_capabilities(system: SystemInfo, options: Dict[str, Any]) -> Tuple[set, bool]:
    """Host tokens the plan resolves against, and whether the GPU state is unknown (S09: nvidia-smi present but failing).

    With `assume_no_gpu` (the user chose 'Continue without a GPU') the GPU tokens are dropped and the OpenCL or
    processor path is planned; otherwise a failing nvidia-smi blocks every GPU component instead of silently
    picking the OpenCL build (UX_SPEC S09).
    """
    caps = set(system.capabilities)
    if options.get("assume_no_gpu"):
        return {c for c in caps if not c.startswith("gpu:")}, False
    smi = system.nvidia_smi or {}
    gpu_unknown = bool(smi.get("present")) and not smi.get("ok") and not system.gpus
    return caps, gpu_unknown


def build_plan(catalog: Catalog, system: SystemInfo, prefix: Prefix, selection: Dict[str, Any], *,
               preflight: Optional[dict] = None, speed_bps: Optional[float] = None, speed_evidence: str = "estimate",
               speed_host: Optional[str] = None, work_offline: bool = False) -> dict:
    """The full dry run for a selection on this host (never downloads anything). `preflight` is the cached
    PreflightDoc (its blocked rows exclude components; its fix rows become the System step card; its speed is used)."""
    selection = normalise_selection(selection)
    options = selection["options"]
    caps, gpu_unknown = effective_capabilities(system, options)
    ids, dropped = selection_ids(catalog, system, selection)
    explicit = [c for c in ((PROFILES.get(selection["profile"]) or []) if selection["profile"] else []) + selection["with"]
                if c not in set(selection["without"]) and c in catalog.components]       # what the user chose; the rest came along
    state = prefix.read_state()
    remembered = prefix.remembered_durations()
    resolved = [c for c in catalog.resolve(ids, caps) if not c.hidden]
    checks = (preflight or {}).get("checks") or []
    if preflight and preflight.get("network_speed") and preflight["network_speed"].get("bytes_per_s") and speed_bps is None:
        speed_bps, speed_evidence = preflight["network_speed"]["bytes_per_s"], preflight["network_speed"].get("evidence", "measured_here")
        speed_host = preflight["network_speed"].get("host")
    blocked_by_check: Dict[str, dict] = {}
    for chk in checks:                                     # compatibility rows exclude parts; resource rows (disk, prefix, fetcher, network) block Install
        if chk.get("status") == "blocked" and chk.get("id") in EXCLUDING_CHECKS:
            for cid in chk.get("blocks") or []:
                blocked_by_check.setdefault(cid, chk)
    defer = set(selection["defer"])
    components: List[dict] = []
    excluded: List[dict] = [{"id": d["id"], "reason": d["reason"], "state_id": d.get("state_id"),
                             "remote_possible": catalog.get(d["id"]).group == "engine"} for d in dropped]
    states: List[str] = []
    notices: List[dict] = []
    blockers: List[dict] = []
    step_types: set = set()
    planned_components: List[Component] = []
    bootstrapped: set = set()                      # uv and micromamba are fetched once, by the first part that needs them
    index = 0
    for comp in resolved:
        compat = rate(comp, system)
        states += compat.states
        doc = {"id": comp.id, "title": comp.display_title, "why": comp.why, "index": index, "status": "planned", "reason": None,
               "included_because": [], "download_bytes": 0, "disk_bytes": 0, "peak_bytes": 0, "seconds": None, "evidence": "unverified",
               "hardware_bound": None, "steps": [], "smoke_test": smoke_test_for(comp),
               "name": comp.name, "group": comp.group, "version": comp.version or None, "variant": variant_of(comp, caps),
               "compatibility": {"status": compat.status, "notes": compat.notes, "caveats": compat.caveats, "remote_possible": compat.remote_possible},
               "hosts": [], "relocatable": comp.relocatable, "rebuild_on": comp.rebuild_on}
        because = catalog.why_included(comp.id, explicit or ids, caps)
        if because:
            doc["included_because"] = [f"{catalog.get(because).display_title} cannot start without it"]
        if gpu_unknown and GPU_NEEDED in comp.needs:
            text = render("S09", stderr=(system.nvidia_smi or {}).get("stderr", ""))
            excluded.append({"id": comp.id, "reason": "the graphics driver is installed but not working; the GPU state is unknown",
                             "state_id": "S09", "remote_possible": compat.remote_possible})
            states.append("S09")
            doc.update(status="excluded", reason=text["title"])
            components.append(doc)
            index += 1
            continue
        if compat.status == "unavailable":
            reason = compat.caveats[0] if compat.caveats else "cannot run on this computer"
            excluded.append({"id": comp.id, "reason": reason, "state_id": compat.states[0] if compat.states else None,
                             "remote_possible": compat.remote_possible})
            doc.update(status="excluded", reason=reason)
            components.append(doc)
            index += 1
            continue
        if comp.id in blocked_by_check:
            chk = blocked_by_check[comp.id]
            excluded.append({"id": comp.id, "reason": chk.get("detail") or chk.get("title"), "state_id": chk.get("state_id"),
                             "remote_possible": compat.remote_possible})
            doc.update(status="excluded", reason=chk.get("detail") or chk.get("title"))
            components.append(doc)
            index += 1
            continue
        if catalog.satisfied(comp.id, state):
            doc.update(status="installed", reason="already installed", evidence="measured_here")
            components.append(doc)
            index += 1
            continue
        if comp.id in defer:
            doc.update(status="deferred", reason="left for later")
            components.append(doc)
            index += 1
            continue
        steps = [_step_plan(comp, i, s, caps, remembered, speed_bps, speed_evidence) for i, s in enumerate(comp.install)]
        applicable = [s for s in steps if s["applies"]]
        step_types |= {s["type"] for s in applicable}
        real_download = sum(s["download_bytes"] or 0 for s in applicable)
        if not any(s["download_bytes"] for s in applicable):
            real_download = _bytes_of_mb(comp.download_mb)
        if (any(s["type"] == "conda_env" for s in applicable) and options.get("use_own_micromamba", True)
                and not micromamba_present(prefix) and "micromamba" not in bootstrapped):
            bootstrapped.add("micromamba")
            steps.insert(0, _synthetic_step("micromamba", f"Download micromamba {MICROMAMBA_VERSION.split('-')[0]}",
                                            "A private package manager for the conda packages. Your own conda is left alone.",
                                            _bootstrap_size("micromamba", system), speed_bps, speed_evidence,
                                            ["github.com", "release-assets.githubusercontent.com"]))
            if "S25" not in states:
                states.append("S25")
                notices.append(_notice("S25", {"kind": "component", "id": comp.id}))
        if any(s["type"] == "venv" for s in applicable) and not uv_present(prefix) and "uv" not in bootstrapped:
            bootstrapped.add("uv")
            steps.insert(0, _synthetic_step("python", f"Download uv {UV_VERSION}",
                                            "The package tool that creates Python environments; one file, no root.",
                                            _bootstrap_size("uv", system), speed_bps, speed_evidence,
                                            ["github.com", "release-assets.githubusercontent.com"]))
        smoke = doc["smoke_test"]
        steps.append(_synthetic_step("verify", smoke["title"], "Installed means verified: the real thing runs once before the part counts as ready.",
                                     None, None, "unverified", [], indeterminate=True))
        for n, s in enumerate(steps):
            s["index"], s["count"] = n, len(steps)
        applicable = [s for s in steps if s["applies"]]
        download = real_download + sum(s["download_bytes"] or 0 for s in applicable if s["type"] in ("micromamba", "python"))
        disk = _bytes_of_mb(comp.disk_mb) + sum((s["disk_bytes"] or 0) for s in applicable if s["type"] not in ("micromamba", "python", "verify"))
        seconds, incomplete = _sum_seconds([s["seconds"] for s in applicable if s["type"] != "verify"])
        evidence = "unverified" if incomplete else _worst([s["evidence"] for s in applicable if s["type"] != "verify"])
        bound = (not comp.relocatable) and any(s["type"] in ("run", "conda_env") for s in applicable)
        doc.update(steps=steps, download_bytes=download, disk_bytes=disk, peak_bytes=download + disk, seconds=seconds, evidence=evidence,
                   hosts=sorted({h for s in applicable for h in s["hosts"]}),
                   hardware_bound={"targets": system.cuda_targets, "facts": list(BLACKWELL_FACTS)} if bound else None)
        if bound and "gpu:blackwell" in caps:
            states.append("S11")
            gpu = system.gpus[0] if system.gpus else None
            notices.append(_notice("S11", {"kind": "component", "id": comp.id}, gpu=gpu.name if gpu else "GPU",
                                   cc=gpu.compute_cap if gpu else "", j=system.build_jobs, cpus=system.cpu_count))
            if system.build_jobs < (system.cpu_affinity or system.cpu_count or 1):
                states.append("S15")
                notices.append(_notice("S15", {"kind": "component", "id": comp.id}, j=system.build_jobs, cpus=system.cpu_affinity or system.cpu_count))
        planned_components.append(comp)
        components.append(doc)
        index += 1
    for d in dropped:                                     # what the profile left out is listed too, with its reason (AC-SETUP.CHOOSE-01)
        if any(c["id"] == d["id"] for c in components):
            continue
        comp = catalog.get(d["id"])
        compat = rate(comp, system)
        reason = d["reason"]
        if gpu_unknown and GPU_NEEDED in comp.needs:         # S09: the GPU state is unknown, not absent
            reason = "the graphics driver is installed but not working; the GPU state is unknown"
            states.append("S09")
            for e in excluded:
                if e["id"] == comp.id:
                    e.update(reason=reason, state_id="S09")
        components.append({"id": comp.id, "title": comp.display_title, "why": comp.why, "index": index, "status": "excluded", "reason": reason,
                           "included_because": [], "download_bytes": 0, "disk_bytes": 0, "peak_bytes": 0, "seconds": None, "evidence": "unverified",
                           "hardware_bound": None, "steps": [], "smoke_test": smoke_test_for(comp), "name": comp.name, "group": comp.group,
                           "version": comp.version or None, "variant": variant_of(comp, caps),
                           "compatibility": {"status": compat.status, "notes": compat.notes, "caveats": compat.caveats, "remote_possible": compat.remote_possible},
                           "hosts": [], "relocatable": comp.relocatable, "rebuild_on": comp.rebuild_on})
        index += 1
    # hosts and offline
    hosts: Dict[str, dict] = {}
    for c in components:
        for h in c.get("hosts") or []:
            hosts.setdefault(h, {"host": h, "purpose": HOST_PURPOSE.get(h, "downloads"), "components": []})["components"].append(c["id"])
    sites_offline = work_offline or not hosts
    # totals and disk
    planned_docs = [c for c in components if c["status"] == "planned"]
    download_bytes = sum(c["download_bytes"] for c in planned_docs)
    disk_bytes = sum(c["disk_bytes"] for c in planned_docs)
    peak_bytes = download_bytes + disk_bytes
    required_bytes = int(round(peak_bytes * (1 + DISK_MARGIN_PCT / 100)))
    mount = system.mounts.get("prefix", {}) if isinstance(system.mounts, dict) else {}
    free_mb = mount.get("free_mb")
    free_bytes = int(free_mb * 1024 * 1024) if free_mb is not None else None
    disk_ok = free_bytes is None or free_bytes >= required_bytes
    disk = {"required_bytes": required_bytes, "margin_pct": DISK_MARGIN_PCT,
            "by_mount": [{"path": mount.get("target") or prefix.display, "required_bytes": required_bytes, "free_bytes": free_bytes if free_bytes is not None else 0,
                          "ok": disk_ok}],
            "options": []}
    seconds, incomplete = _sum_seconds([c["seconds"] for c in planned_docs])
    totals = {"download_bytes": download_bytes, "disk_bytes": disk_bytes, "peak_bytes": peak_bytes, "seconds": seconds,
              "evidence": "unverified" if incomplete else _worst([c["evidence"] for c in planned_docs]) if planned_docs else "measured_here",
              "parts": len(planned_docs)}
    # prerequisites: the System step card from what the planned components need and this computer lacks
    needs = missing_prerequisites(planned_components, system, caps)
    system_step = system_step_for(needs, system, catalog)
    planned_ids = {c.id for c in planned_components}
    blocking = [chk for chk in checks if chk.get("status") == "blocked" and (not chk.get("blocks") or set(chk["blocks"]) & planned_ids)]
    note_rows = [chk for chk in checks if chk.get("status") in ("note", "fix") and (not chk.get("blocks") or set(chk["blocks"]) & planned_ids)]
    if system_step:
        states.append("S02")
        blockers.append(error_object("E_SUDO_NEEDED", component=", ".join(l["needed_by"][0] for l in system_step["lines"] if l["needed_by"]),
                                     items=", ".join(sorted({i for l in system_step["lines"] for i in [l["package"]]})),
                                     fixes=[command_fix("apt", "Copy the command", system_step["command"]["text"]),
                                            fix("recheck", "I ran it - check again", "recheck", check_ids=system_step["check_ids"])],
                                     subject={"kind": "install", "id": "plan"}))
    if not disk_ok:
        states.append("S16")
        free_text = _human(free_bytes or 0)
        need_text = _human(required_bytes)
        disk["options"] = [fix("smaller", "Install a smaller set", "navigate", to="/setup/choose"),
                           fix("folder", "Install somewhere else", "navigate", to="/setup/check"),
                           fix("clean", "Clear Ligandry's own download cache", "navigate", to="/settings/storage")]
        blockers.append(error_object("E_DISK_FULL", free=free_text, need=need_text, component="this plan", fixes=disk["options"],
                                     subject={"kind": "install", "id": "plan"}))
    if download_bytes and not sites_offline and preflight and _offline(preflight):
        states.append("S19")
        blockers.append(error_object("E_NET_UNREACHABLE", n=len(hosts), hosts=", ".join(sorted(hosts)), fixes=[fix("retry", "Try again", "recheck", check_ids=["P08"])],
                                     subject={"kind": "install", "id": "plan"}))
    # slow network (S23)
    network_speed = None
    if speed_bps:
        network_speed = {"bytes_per_s": speed_bps, "host": speed_host, "sample_bytes": 2 * 1024 * 1024, "evidence": speed_evidence}
    elif preflight and preflight.get("network_speed"):
        network_speed = preflight["network_speed"]
    slow_network = None
    if speed_bps and speed_bps < SLOW_BPS and planned_docs:
        biggest = max(planned_docs, key=lambda c: c["download_bytes"])
        if biggest["download_bytes"]:
            est = biggest["download_bytes"] / speed_bps
            if est > SLOW_SECONDS:
                states.append("S23")
                slow_network = {"component": biggest["id"], "seconds": round(est),
                                "fixes": [fix("defer", f"Install the small parts now and {biggest['title']} later", "apply",
                                              patch=[{"op": "add", "path": "/defer/-", "value": biggest["id"]}]),
                                          fix("smaller", "Choose a smaller set", "navigate", to="/setup/choose"),
                                          fix("bundle", "Use an offline bundle", "navigate", to="/setup/check"),
                                          fix("continue", "Continue anyway", "apply", patch=[])]}
                notices.append(_notice("S23", {"kind": "component", "id": biggest["id"]}, speed=f"{_human(speed_bps)}/s",
                                       component=biggest["title"], time=_human_seconds(est)))
    if len({g.compute_cap for g in system.gpus if g.compute_cap}) > 1:
        states.append("S13")
        notices.append(_notice("S13", None, ccs=", ".join(sorted({g.compute_cap for g in system.gpus if g.compute_cap}))))
    if prefix.has_user_data():
        states.append("S39")
    for b in blockers:                                    # blockers are Notices too (API_CONTRACT 2.3): instance id beside the code
        b.setdefault("id", f"{b['code']}:plan")
        b.setdefault("evidence", None)
        b.setdefault("persistent", False)
        b.setdefault("group", None)
    can_start = disk_ok and not system_step and not blocking and bool(planned_docs) and not any(b["code"] == "E_NET_UNREACHABLE" for b in blockers)
    plan = {
        "created_at": now_iso(), "prefix": prefix.display, "prefix_path": str(prefix.root), "host": contract_fingerprint(host_fingerprint(system, prefix)),
        "components": components, "totals": totals, "hosts": sorted(hosts.values(), key=lambda h: h["host"]),
        "will_not_touch": list(WILL_NOT_TOUCH) + ["Never uses sudo."], "sites_offline": sites_offline,
        "prerequisites": {"system_step": system_step, "blocking": blocking, "notes": note_rows},
        "disk": disk, "network_speed": network_speed, "slow_network": slow_network, "excluded": excluded,
        "can_start": can_start, "blockers": blockers, "notices": notices,
        "equivalent_command": equivalent_command(selection, [c["id"] for c in planned_docs]),
        "selection": selection, "states": sorted(set(states)), "capabilities": sorted(caps),
    }
    plan["lock"] = lock_for_plan(plan, catalog, system, prefix, state)
    plan["plan_hash"] = plan_hash(plan)
    return plan


def _offline(preflight: dict) -> bool:
    for chk in preflight.get("checks") or []:
        if chk.get("id") == "P08":
            return chk.get("status") == "blocked"
    return False


def _bootstrap_size(tool: str, system: SystemInfo) -> Optional[int]:
    """The pinned download size of uv or micromamba for this platform (None when no build exists for it)."""
    key = (system.os, system.arch)
    if tool == "uv":
        triple = _UV_TRIPLES.get(key)
        return UV_ASSETS[triple][1] if triple else None
    plat = _MAMBA_PLATFORMS.get(key)
    return MICROMAMBA_ASSETS[plat][1] if plat else None


def _notice(code: str, subject: Optional[dict], **values: Any) -> dict:
    doc = error_object(code, subject=subject, **values)
    doc["id"] = f"{code}:{subject['id']}" if subject else code
    doc.setdefault("evidence", None)
    doc.setdefault("persistent", False)
    doc.setdefault("group", None)
    return doc


def _human(n: float) -> str:
    for unit, size in (("GB", 1e9), ("MB", 1e6), ("KB", 1e3)):
        if n >= size:
            return f"{n / size:.1f} {unit}" if unit == "GB" else f"{n / size:.0f} {unit}"
    return f"{n:.0f} B"


def _human_seconds(s: float) -> str:
    s = int(s)
    if s < 60:
        return f"{s} s"
    if s < 3600:
        return f"{s // 60} min"
    return f"{s // 3600} h {(s % 3600) // 60:02d} min"


def plan_hash(plan: dict) -> str:
    """SHA-256 over what will actually run: the resolved steps and their sources, versions, sizes, the prefix and the
    host fingerprint (API_CONTRACT 1.3: canonical JSON, 64 lowercase hex)."""
    material = {"prefix": plan.get("prefix_path") or plan["prefix"], "host": plan.get("host"), "capabilities": plan.get("capabilities", []),
                "options": (plan.get("selection") or {}).get("options"),
                "components": [(c["id"], c["status"], c.get("version"),
                                [(s.get("manifest_step"), s["type"], s.get("signature", ""), s.get("download_bytes")) for s in c["steps"] if s["applies"]])
                               for c in plan["components"]]}
    return hashlib.sha256(json.dumps(material, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()


def equivalent_command(selection: Dict[str, Any], ids: List[str]) -> str:
    parts = ["ligandry install"]
    if selection.get("profile"):
        parts.append(f"--profile {selection['profile']}")
        extra = [c for c in selection.get("with", []) if c]
        if extra:
            parts.append("--with " + ",".join(extra))
    elif ids:
        parts.append("--with " + ",".join(ids))
    if selection.get("without"):
        parts.append("--without " + ",".join(selection["without"]))
    if selection.get("defer"):
        parts.append("--defer " + ",".join(selection["defer"]))
    if selection.get("prefix"):
        parts.append(f"--prefix {selection['prefix']}")
    return " ".join(parts)


# ---- components.lock -----------------------------------------------------------------------------------------------------------
def _lock_entry(cid: str, version: Optional[str], sha256: Optional[str], source: Optional[str], variant: Optional[str]) -> dict:
    return {"id": cid, "version": version, "sha256": sha256, "source": source, "variant": variant}


def lock_for_plan(plan: dict, catalog: Catalog, system: SystemInfo, prefix: Prefix, state: Dict[str, dict]) -> dict:
    """The components.lock this plan would produce: what is installed now plus what the plan adds, from pinned sources."""
    entries: Dict[str, dict] = {}
    for cid, entry in sorted(state.items()):
        comp = catalog.components.get(cid)
        entries[cid] = _lock_entry(cid, entry.get("version") or (comp.version if comp else None), entry.get("sha256"),
                                   _source_of(entry.get("steps") or []), (entry.get("variant") or {}).get("chosen") if isinstance(entry.get("variant"), dict) else entry.get("variant"))
    for c in plan["components"]:
        if c["status"] == "planned":
            applied = [s for s in c["steps"] if s["applies"] and s.get("manifest_step") is not None]
            comp = catalog.get(c["id"])
            steps = [comp.install[s["manifest_step"]] for s in applied]
            entries[c["id"]] = _lock_entry(c["id"], c.get("version"), next((s.get("sha256") for s in steps if s.get("sha256")), None),
                                           _source_of(steps), (c.get("variant") or {}).get("chosen"))
    return {"version": 1, "created_at": now_iso(), "host": plan["host"], "components": list(entries.values()),
            "ligandry": __import__("ligandry").__version__}


def _source_of(steps: List[dict]) -> Optional[str]:
    for s in steps:
        if s.get("repo") and s.get("tag"):
            return f"github:{s['repo']}@{s['tag']}/{s.get('asset', '')}".rstrip("/")
        if s.get("url"):
            return str(s["url"]) + (f"@{s['commit'][:12]}" if s.get("commit") else "")
        if s.get("packages"):
            return ("pypi:" if s.get("type") == "venv" else "conda-forge:") + " ".join(str(p) for p in s["packages"])
    return None


def lock_document(catalog: Catalog, prefix: Prefix, system: SystemInfo) -> dict:
    """`components.lock` of what is installed now (API_CONTRACT 4.13 `GET /api/components/lock`)."""
    state = prefix.read_state()
    entries = []
    for cid in sorted(state):
        entry = state[cid]
        comp = catalog.components.get(cid)
        variant = entry.get("variant")
        entries.append(_lock_entry(cid, entry.get("version") or (comp.version if comp else None), entry.get("sha256"),
                                   _source_of(entry.get("steps") or []), variant.get("chosen") if isinstance(variant, dict) else variant))
    return {"version": 1, "created_at": now_iso(), "host": contract_fingerprint(host_fingerprint(system, prefix)), "components": entries,
            "ligandry": __import__("ligandry").__version__}


def lock_toml(doc: dict) -> str:
    """The lock as a TOML file (`GET /api/components/lock?format=toml`). No command reads it back: `ligandry install` has no `--from`, and the
    page restores a setup from the JSON form (`POST /api/components/lock`)."""
    def q(v: Any) -> str:
        return json.dumps(v) if v is not None else '""'
    lines = [f"version = {doc.get('version', 1)}", f"created_at = {q(doc.get('created_at'))}", f"ligandry = {q(doc.get('ligandry'))}", "",
             "[host]"]
    for k, v in (doc.get("host") or {}).items():
        lines.append(f"{k} = {json.dumps(v)}")
    for entry in doc.get("components", []):
        lines += ["", "[[components]]"] + [f"{k} = {json.dumps(v)}" for k, v in entry.items()]
    return "\n".join(lines) + "\n"


def signatures_of(comp: Component, caps: set) -> List[str]:
    return [step_signature(s) for s in comp.install if step_applies(s, caps)]
