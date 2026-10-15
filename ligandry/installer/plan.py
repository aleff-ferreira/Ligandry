"""The install plan: the dry run the user reviews before anything is downloaded (UX_SPEC I-2, SETUP.REVIEW).

Everything the Review screen shows comes from here, computed for this machine from the manifests: the components in
order with why each is included, every step with its plain title and reason, two sizes per component, times with
their evidence, the sites that will be contacted, what will not be touched, the root-only prerequisites that block
Install, and a `plan_hash` that `POST /api/install` must echo so what was reviewed is what runs (AC-SETUP.REVIEW-01).
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Dict, List, Optional, Tuple

from ..components import PROFILES, Catalog, Component, rate, resolve_profile
from ..system import SystemInfo
from .download import bootstrap_steps
from .messages import command_fix, error_object, fix
from .state import Prefix, now_iso
from .steps import DEFAULT_APT, step_applies, step_signature

DISK_MARGIN = 0.15                   # 15 percent on top of the sum of sizes (UX_SPEC I-3, S16)
SLOW_BPS = 1_000_000                 # below 1 MB/s the Review offers to defer the big parts (S23)
EVIDENCE_RANK = {"measured_here": 0, "your_history": 1, "engine_docs": 2, "estimate": 3, "unverified": 4}
HOST_PURPOSE = {
    "github.com": "source code and release downloads", "release-assets.githubusercontent.com": "release files hosted by GitHub",
    "pypi.org": "the Python package index", "files.pythonhosted.org": "Python package files", "conda.anaconda.org": "conda-forge packages",
    "archives.boost.io": "the Boost source archive", "zenodo.org": "model weights", "huggingface.co": "model weights",
}
WILL_NOT_TOUCH = ["system files", "your shell profile or PATH", "other Python or conda environments", "your GPU driver",
                  "your screens, molecule sets and maps", "caches of other programs"]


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


def _step_plan(comp: Component, index: int, step: dict, prefix: Prefix, speed_bps: Optional[float], speed_evidence: str) -> dict:
    size = step.get("size")
    download_mb = round(size / 1e6) if size else step.get("download_mb", 0)
    remembered = prefix.remembered_durations().get(f"{comp.id}:{index}:{step['type']}")
    seconds: Optional[List[float]] = None
    evidence = "unverified"
    if remembered:
        seconds, evidence = [round(remembered["seconds"] * 0.8), round(remembered["seconds"] * 1.2) + 1], "your_history"
    elif size and speed_bps:
        seconds, evidence = [round(size / speed_bps * 0.8), round(size / speed_bps * 1.5) + 1], speed_evidence
    elif step.get("est_seconds"):
        seconds, evidence = list(step["est_seconds"]), "estimate"
    return {"index": index, "type": step["type"], "title": step.get("title", step["type"]), "why": step.get("why", ""),
            "download_mb": download_mb, "disk_mb": step.get("disk_mb", 0), "seconds": seconds, "evidence": evidence,
            "indeterminate": bool(step.get("indeterminate")), "resumable": step["type"] in ("download", "github_release", "git"),
            "verified": step.get("verified", True), "size_source": "release asset" if size else "manifest",
            "needs_tools": step.get("needs_tools", []), "needs_libs": step.get("needs_libs", [])}


def _sum_seconds(parts: List[Optional[List[float]]]) -> Tuple[Optional[List[float]], bool]:
    known = [p for p in parts if p]
    if not known:
        return None, bool(parts)
    return [round(sum(p[0] for p in known)), round(sum(p[1] for p in known))], len(known) < len(parts)


def build_plan(catalog: Catalog, system: SystemInfo, prefix: Prefix, selection: Dict[str, Any], *,
               speed_bps: Optional[float] = None, speed_evidence: str = "estimate") -> dict:
    """The full dry run for a selection on this host (never downloads anything)."""
    caps = system.capabilities
    ids, dropped = selection_ids(catalog, system, selection)
    state = prefix.read_state()
    resolved = [c for c in catalog.resolve(ids, caps) if not c.hidden]
    components: List[dict] = []
    excluded: List[dict] = [{"id": d["id"], "reason": d["reason"], "remote_possible": catalog.get(d["id"]).group == "engine"} for d in dropped]
    states: List[str] = []
    step_types: set = set()
    needs: Dict[str, dict] = {}
    for comp in resolved:
        compat = rate(comp, system)
        states += compat.states
        if compat.status == "unavailable":
            excluded.append({"id": comp.id, "reason": compat.caveats[0] if compat.caveats else "cannot run on this computer",
                             "remote_possible": compat.remote_possible})
            continue
        already = catalog.satisfied(comp.id, state)
        applicable = [(i, s) for i, s in enumerate(comp.install) if step_applies(s, caps)]
        steps = [] if already else [_step_plan(comp, i, s, prefix, speed_bps, speed_evidence) for i, s in applicable]
        step_types |= {s["type"] for _i, s in applicable} if not already else set()
        download_mb = sum(s["download_mb"] for s in steps) if any(s["download_mb"] for s in steps) else (0 if already else comp.download_mb)
        disk_mb = 0 if already else comp.disk_mb + sum(s["disk_mb"] for s in steps)
        seconds, incomplete = _sum_seconds([s["seconds"] for s in steps])
        evidence = _worst([s["evidence"] for s in steps]) if steps else "measured_here"
        if incomplete:
            evidence = "unverified"
        bound = (not comp.relocatable) and any(s["type"] in ("run", "conda_env") for _i, s in applicable)
        if not already:
            for tool in comp.tools_needed(caps):
                if not system.tools.get(tool):
                    needs.setdefault(f"tool:{tool}", {"kind": "tool", "name": tool, "package": comp.apt.get(tool) or DEFAULT_APT.get(tool, tool), "components": []})["components"].append(comp.id)
            for lib in comp.libs_needed(caps):
                if system.libs and lib not in system.libs or (system.libs and not system.libs.get(lib)):
                    needs.setdefault(f"lib:{lib}", {"kind": "lib", "name": lib, "package": comp.apt.get(lib) or DEFAULT_APT.get(lib, lib), "components": []})["components"].append(comp.id)
        components.append({
            "id": comp.id, "title": comp.display_title, "name": comp.name, "group": comp.group, "why": comp.why, "version": comp.version or None,
            "status": "already_installed" if already else "install", "added_because": catalog.why_included(comp.id, ids, caps),
            "download_mb": download_mb, "disk_mb": disk_mb, "seconds": seconds, "evidence": evidence, "verified": comp.verified,
            "compatibility": {"status": compat.status, "notes": compat.notes, "caveats": compat.caveats, "remote_possible": compat.remote_possible},
            "hosts": [] if already else comp.hosts, "steps": steps, "needs_tools": comp.tools_needed(caps), "needs_libs": comp.libs_needed(caps),
            "bound_to_this_machine": bound, "relocatable": comp.relocatable, "rebuild_on": comp.rebuild_on,
        })
        if bound and "gpu:blackwell" in caps:
            states.append("S11")
    bootstrap = bootstrap_steps(prefix, step_types, system)
    states += [b["state"] for b in bootstrap if b.get("state")]
    hosts: Dict[str, dict] = {}
    for c in components:
        for h in c["hosts"]:
            hosts.setdefault(h, {"host": h, "purpose": HOST_PURPOSE.get(h, "downloads"), "components": []})["components"].append(c["id"])
    for b in bootstrap:
        for h in b["hosts"]:
            hosts.setdefault(h, {"host": h, "purpose": HOST_PURPOSE.get(h, "downloads"), "components": []})["components"].append(b["tool"])
    download_mb = sum(c["download_mb"] for c in components) + sum(round((b["size"] or 0) / 1e6) for b in bootstrap)
    disk_mb = sum(c["disk_mb"] for c in components)
    required_mb = round((download_mb + disk_mb) * (1 + DISK_MARGIN))       # the cache is inside the prefix: one filesystem
    mount = system.mounts.get("prefix", {})
    free_mb = mount.get("free_mb")
    disk_ok = free_mb is None or free_mb >= required_mb
    disk = {"ok": disk_ok, "free_mb": free_mb, "required_mb": required_mb, "margin_mb": required_mb - download_mb - disk_mb,
            "fstype": mount.get("fstype"), "low": free_mb is not None and disk_ok and free_mb < required_mb * 1.2}
    seconds, incomplete = _sum_seconds([c["seconds"] for c in components if c["status"] == "install"])
    totals = {"download_mb": download_mb, "disk_mb": disk_mb, "peak_mb": download_mb + disk_mb, "seconds": seconds,
              "evidence": "unverified" if incomplete else _worst([c["evidence"] for c in components if c["status"] == "install"]),
              "count": sum(1 for c in components if c["status"] == "install")}
    needs_input = _needs_input(needs, system)
    blockers: List[dict] = []
    if not disk_ok:
        states.append("S16")
        blockers.append(error_object("E_DISK_FULL", free=f"{(free_mb or 0) / 1024:.1f} GB", need=f"{required_mb / 1024:.1f} GB", component="this plan",
                                     fixes=[fix("smaller", "Install a smaller set", "navigate", to="/setup/choose"), fix("folder", "Install somewhere else", "navigate", to="/setup/check")]))
    if needs_input:
        states.append("S02")
    if speed_bps and speed_bps < SLOW_BPS and download_mb > 100:
        states.append("S23")
    plan = {
        "created_at": now_iso(), "prefix": prefix.display, "selection": {"profile": selection.get("profile"), "with": selection.get("with", []),
                                                                        "without": selection.get("without", [])},
        "components": components, "excluded": excluded, "bootstrap": bootstrap, "totals": totals, "disk": disk,
        "hosts": sorted(hosts.values(), key=lambda h: h["host"]), "will_not_touch": WILL_NOT_TOUCH, "never_sudo": True,
        "prerequisites": sorted(needs.values(), key=lambda n: n["name"]), "needs_input": needs_input,
        "can_start": disk_ok and not needs_input and any(c["status"] == "install" for c in components),
        "blockers": blockers, "states": sorted(set(states)),
        "speed": {"bytes_per_s": speed_bps, "evidence": speed_evidence if speed_bps else "unverified"},
        "equivalent_command": equivalent_command(selection, [c["id"] for c in components if c["status"] == "install"]),
        "capabilities": sorted(caps),
    }
    plan["plan_hash"] = plan_hash(plan)
    return plan


def _needs_input(needs: Dict[str, dict], system: SystemInfo) -> List[dict]:
    """One System step card per apt command: the packages, why, and which components need them (UX_SPEC 3.9)."""
    by_package: Dict[str, dict] = {}
    for need in needs.values():
        entry = by_package.setdefault(need["package"], {"packages": need["package"], "items": [], "components": []})
        entry["items"].append(need["name"])
        entry["components"] = sorted(set(entry["components"]) | set(need["components"]))
    cards = []
    for package, entry in sorted(by_package.items()):
        command = f"sudo apt-get install -y --no-install-recommends {package}"
        cards.append({"id": f"needs:{package.replace(' ', '+')}", "checks": ["P12" if any(':' not in i and '.so' not in i for i in entry['items']) else "P13"],
                      "title": f"{', '.join(entry['components'])} needs {', '.join(entry['items'])} that only an administrator can install",
                      "items": entry["items"], "components": entry["components"], "command": {"text": command, "needs_root": True},
                      "wsl_hint": "Run this in your Ubuntu terminal (the window you started Ligandry from)." if system.wsl else None,
                      "fixes": [command_fix("apt", f"Install {package}", command), fix("recheck", "I ran it - check again", "recheck", check_ids=["P12", "P13"]),
                                fix("leave_out", f"Leave out {', '.join(entry['components'])}", "apply", patch=[{"op": "remove", "path": f"/with/{c}"} for c in entry["components"]])]})
    return cards


def plan_hash(plan: dict) -> str:
    """Stable over what will actually run: the components, their step sources, the host tokens and the prefix."""
    material = {"prefix": plan["prefix"], "capabilities": plan.get("capabilities", []),
                "components": [(c["id"], c["status"], [(s["index"], s["type"], s["title"]) for s in c["steps"]]) for c in plan["components"]],
                "bootstrap": [b["tool"] for b in plan.get("bootstrap", [])]}
    return hashlib.sha256(json.dumps(material, sort_keys=True).encode()).hexdigest()[:16]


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
    return " ".join(parts)


def lock_document(catalog: Catalog, prefix: Prefix, system: SystemInfo) -> dict:
    """`components.lock`: what is installed, from which pinned sources, so another machine can reproduce it (3.6 footer)."""
    state = prefix.read_state()
    entries = []
    for cid in sorted(state):
        entry = state[cid]
        comp = catalog.components.get(cid)
        entries.append({"id": cid, "version": entry.get("version") or (comp.version if comp else None),
                        "installed_at": entry.get("installed_at"), "steps": entry.get("steps", []),
                        "relocatable": entry.get("relocatable", True), "host": entry.get("host")})
    return {"schema": 1, "created_at": now_iso(), "ligandry": __import__("ligandry").__version__,
            "host": {"distro": system.distro, "distro_version": system.distro_version, "arch": system.arch, "glibc": system.glibc,
                     "gpus": [g.compute_cap for g in system.gpus]},
            "components": entries}


def signatures_of(comp: Component, caps: set) -> List[str]:
    return [step_signature(s) for s in comp.install if step_applies(s, caps)]
