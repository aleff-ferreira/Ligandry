"""Doctor: the same checks as Setup plus every installed engine's real self-test and the install-record check (API_CONTRACT 4.14; UX_SPEC 7.2).

The report has one row per fact with a status word, a sentence, fixes and the smoke test or preflight row behind it;
`support_report` is the exact plain text the Copy button copies (home replaced by `~`, no tokens); `raw` is what
the probes answered. Nothing is ever sent anywhere.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from ..components import Catalog
from ..paths import get_data
from ..system import SystemInfo, display_path
from .engine import VERIFIERS, smoke_test_doc, verify_component
from .messages import fix
from .preflight import machine_changed, run_preflight
from .probes import HostProbes
from .state import Prefix, host_fingerprint, now_iso, read_journal

STATUS_RANK = {"ok": 0, "pending": 0, "note": 1, "fix": 2, "blocked": 3}
PREFLIGHT_GROUP = {"computer": "computer", "gpu": "gpu", "disk": "computer", "network": "computer", "tools": "computer", "permissions": "computer"}
ENGINE_COMPONENTS = {"autodock-gpu": "autodock-gpu", "gnina": "gnina", "vina-gpu": "vina-gpu", "boltz2": "boltz2", "dynamicbind": "dynamicbind",
                     "cellgemma": "cellgemma"}
PREP_COMPONENTS = ("rdkit-meeko", "autogrid4", "openbabel", "pose-validity")


def _row(rid: str, group: str, status: str, title: str, detail: str, fixes: Optional[List[dict]] = None, smoke_test: Optional[dict] = None,
         preflight: Optional[dict] = None) -> dict:
    return {"id": rid, "group": group, "status": status, "title": title, "detail": detail, "fixes": fixes or [], "smoke_test": smoke_test,
            "preflight": preflight}


def _redact(text: str) -> str:
    from .engine import redact
    home = str(Path.home())
    return redact(text).replace(home, "~")


def _engine_rows(prefix: Prefix, system: SystemInfo, catalog: Catalog, installed: Dict[str, dict], engines: Optional[List[str]],
                 emit: Callable[[dict], None], simulated: bool) -> List[dict]:
    rows: List[dict] = []
    try:
        from ..engines import REGISTRY
    except Exception:        # noqa: BLE001  the engines package is optional for the doctor's other rows
        REGISTRY = {}
    for engine_id, comp_id in ENGINE_COMPONENTS.items():
        if engines and engine_id not in engines:
            continue
        comp = catalog.components.get(comp_id)
        if comp is None or not catalog.satisfied(comp_id, installed):
            continue
        entry = installed.get(comp_id) or {}
        if simulated:
            smoke = entry.get("smoke_test") or smoke_test_doc(comp, {"ok": True, "kind": "check_command", "message": "simulated check passed"}, 0.0, None)
            row = _row(f"engine:{engine_id}", "engine", "ok", f"{comp.display_title} works (simulated host)", smoke.get("detail") or "simulated", smoke_test=smoke)
        elif engine_id in REGISTRY:
            try:
                from ..engines.selftest import has_selftest, run_selftest
                doc = run_selftest(engine_id, prefix.root, probe_limits=engine_id == "autodock-gpu", record=True)
                untested = not has_selftest(engine_id) and (doc.get("error") or {}).get("code") == "E_SELFTEST_UNAVAILABLE"
            except Exception as exc:        # noqa: BLE001
                doc, untested = {"ok": False, "code": "E_INTERNAL", "detail": f"the self-test could not run: {exc}", "summary": ""}, False
            if untested and (doc.get("health") or {}).get("ok"):
                # no test exists for this engine: the check can say that it starts, never that it works and never that it is broken
                from ..messages import load
                smoke = smoke_test_doc(comp, None, None, system.gpus[0].name if system.gpus else None)
                row = _row(f"engine:{engine_id}", "engine", "ok", f"{comp.display_title} starts",
                           _redact(load().text("engines.selftest.none_yet", engine=comp.display_title) + "."), smoke_test=smoke)
            else:
                ok = bool(doc.get("ok"))
                error = doc.get("error") or {}
                detail = doc.get("summary") or doc.get("detail") or error.get("title") or ("The engine docked the test molecule." if ok else "The self-test failed.")
                smoke = {"id": comp.selftest or f"check:{comp_id}", "title": f"Run {comp.display_title}'s self-test", "status": "ok" if ok else "failed",
                         "seconds": doc.get("seconds"), "detail": detail, "limits": doc.get("limits"),
                         "decoded": {"code": error.get("code"), "library": None, "need": None, "have": None} if error.get("code") else None,
                         "log_tail": list(doc.get("log_tail") or [])[-40:], "at": now_iso(), "gpu": system.gpus[0].name if system.gpus else None}
                fixes = [fix("repair", "Repair", "install", component=comp_id), fix("engines", "Open Engines", "navigate", to=f"/engines/{engine_id}")] if not ok else []
                row = _row(f"engine:{engine_id}", "engine", "ok" if ok else "fix", f"{comp.display_title} {'works' if ok else 'is installed but not working'}",
                           _redact(detail), fixes=fixes, smoke_test=smoke)
        else:
            verdict = verify_component(comp, prefix, system)
            smoke = smoke_test_doc(comp, verdict, None, system.gpus[0].name if system.gpus else None)
            row = _row(f"engine:{engine_id}", "engine", "ok" if verdict["ok"] else "fix", f"{comp.display_title} {'starts' if verdict['ok'] else 'cannot start'}",
                       _redact(verdict.get("message") or ""), fixes=[fix("repair", "Repair", "install", component=comp_id)] if not verdict["ok"] else [], smoke_test=smoke)
        rows.append(row)
        emit({"type": "doctor.step", "id": row["id"], "group": row["group"], "status": row["status"], "title": row["title"], "detail": row["detail"], "fixes": row["fixes"]})
    return rows


def _prep_rows(prefix: Prefix, system: SystemInfo, catalog: Catalog, installed: Dict[str, dict], emit: Callable[[dict], None], simulated: bool) -> List[dict]:
    rows = []
    for comp_id in PREP_COMPONENTS:
        comp = catalog.components.get(comp_id)
        if comp is None or not catalog.satisfied(comp_id, installed):
            continue
        if simulated:
            verdict = {"ok": True, "kind": "check_command", "message": "simulated check passed", "version": comp.version or None, "code": None}
        else:
            verdict = verify_component(comp, prefix, system)
        smoke = smoke_test_doc(comp, verdict, None, None)
        row = _row(f"prep:{comp_id}", "prep", "ok" if verdict["ok"] else "fix", f"{comp.display_title} {'works' if verdict['ok'] else 'cannot start'}",
                   _redact(verdict.get("message") or ""), fixes=[fix("repair", "Repair", "install", component=comp_id)] if not verdict["ok"] else [], smoke_test=smoke)
        rows.append(row)
        emit({"type": "doctor.step", "id": row["id"], "group": row["group"], "status": row["status"], "title": row["title"], "detail": row["detail"], "fixes": row["fixes"]})
    return rows


def _record_rows(prefix: Prefix, system: SystemInfo, catalog: Catalog, installed: Dict[str, dict], emit: Callable[[dict], None]) -> List[dict]:
    rows = []
    if prefix.recovery or prefix.pending_recovery():
        rec = prefix.recovery or prefix.pending_recovery() or {}
        rows.append(_row("record:state", "record", "note", "The install record was damaged and restored",
                         "Ligandry's install record was damaged. We restored the last good copy" + (" and rebuilt it from what is on disk." if rec.get("from") == "scan" else ".")))
    else:
        rows.append(_row("record:state", "record", "ok", f"Install record readable: {len(installed)} parts", display_path(prefix.state_file)))
    missing = [cid for cid in installed if cid in catalog.components and not prefix.component_dir(cid).exists() and not prefix.env_dir(cid).exists()
               and catalog.components[cid].install]
    if missing:
        rows.append(_row("record:files", "record", "fix", f"Files missing for {', '.join(missing)}", "The install record lists parts whose files are gone.",
                         fixes=[fix("repair", f"Repair {m}", "install", component=m) for m in missing]))
    else:
        rows.append(_row("record:files", "record", "ok", "Every recorded part has its files", "component directories and environments are in place"))
    changed = machine_changed(system, prefix, catalog)
    if changed:
        rows.append(_row("record:machine", "record", "fix", "The machine changed since a part was built", changed["text"],
                         fixes=[fix("rebuild", "Rebuild for this computer", "navigate", to="/engines")]))
    else:
        rows.append(_row("record:machine", "record", "ok", "Built for this computer", "the host fingerprint stored at install matches this computer"))
    stale = prefix.read_lock()
    if stale and stale.stale:
        rows.append(_row("record:lock", "record", "note", "A previous installation stopped without finishing",
                         f"Its lock file is left over (process {stale.pid} no longer exists).", fixes=[fix("clear", "Clear it", "apply"), fix("resume", "Resume", "navigate", to="/setup")]))
    for row in rows:
        emit({"type": "doctor.step", "id": row["id"], "group": row["group"], "status": row["status"], "title": row["title"], "detail": row["detail"], "fixes": row["fixes"]})
    return rows


def run_doctor(system: SystemInfo, probes: HostProbes, prefix: Prefix, catalog: Catalog, *, job_id: str, engines: Optional[List[str]] = None,
               include_test_screen: bool = False, emit: Optional[Callable[[dict], None]] = None, progress: Optional[Callable[[str, int, int], None]] = None,
               data_dir: Optional[Path] = None, preflight: Optional[dict] = None) -> dict:
    """The `DoctorReport` of API_CONTRACT 4.14, written under `<data>/doctor/`."""
    emit = emit or (lambda e: None)
    t0 = __import__("time").monotonic()
    phases = ["preflight", "engines", "preparation", "record"] + (["test_screen"] if include_test_screen else [])
    simulated = bool((system.sources or {}).get("simulated"))
    installed = prefix.read_state()
    rows: List[dict] = []
    if progress:
        progress("preflight", 0, len(phases))
    doc = preflight or run_preflight(system, probes, prefix, catalog, for_ids=["all"] if installed else None)
    for chk in doc["checks"]:
        status = chk["status"] if chk["status"] in ("ok", "note", "fix", "blocked") else "note" if chk["status"] == "skipped" else "pending"
        row = _row(f"preflight:{chk['id']}", PREFLIGHT_GROUP.get(chk["group"], "computer"), status, chk["title"], chk["detail"], chk["fixes"], preflight=chk)
        rows.append(row)
        emit({"type": "doctor.step", "id": row["id"], "group": row["group"], "status": row["status"], "title": row["title"], "detail": row["detail"], "fixes": row["fixes"]})
    if progress:
        progress("engines", 1, len(phases))
    rows += _engine_rows(prefix, system, catalog, installed, engines, emit, simulated)
    if progress:
        progress("preparation", 2, len(phases))
    rows += _prep_rows(prefix, system, catalog, installed, emit, simulated)
    if progress:
        progress("record", 3, len(phases))
    rows += _record_rows(prefix, system, catalog, installed, emit)
    worst = max(rows, key=lambda r: STATUS_RANK.get(r["status"], 0))["status"] if rows else "ok"      # the verdict is the checks'
    worst = worst if worst in ("note", "fix", "blocked") else "ok"
    if include_test_screen:
        if progress:
            progress("test_screen", 4, len(phases))
        # This version has no end-to-end test screen: the row says so as a `note` (never `pending`, which every client draws as still running; the
        # stream and the report agree because both read this row) and, being a statement about the version and not a result, it leaves `worst` alone.
        row = _row("test_screen", "test_screen", "note", "The Example in miniature", "Not available yet in this version: the Example runs from the Examples page.")
        rows.append(row)
        emit({"type": "doctor.step", "id": row["id"], "group": row["group"], "status": row["status"], "title": row["title"], "detail": row["detail"], "fixes": row["fixes"]})
    seconds = round(__import__("time").monotonic() - t0, 2)
    report = {"job_id": job_id, "at": now_iso(), "seconds": seconds, "rows": rows, "worst": worst, "support_report": "",
              "raw": {"system": system.to_dict(), "preflight": doc, "state": {cid: {k: v for k, v in e.items() if k != "steps"} for cid, e in installed.items()},
                      "fingerprint": host_fingerprint(system, prefix)}}
    report["support_report"] = support_text(report, system, prefix)
    write_report(report, data_dir)
    return report


def support_text(report: dict, system: SystemInfo, prefix: Prefix) -> str:
    """Plain text for the Copy button: host summary, every row, the failing steps' last lines; `~` for home, no tokens."""
    gpu = ", ".join(f"{g.name} ({g.memory_mb} MB, driver {g.driver}, cc {g.compute_cap})" for g in system.gpus) or "no NVIDIA GPU"
    lines = [f"Ligandry doctor report, {report['at']}", f"Computer: {system.distro} {system.distro_version} {system.arch}" + (" (WSL2)" if system.wsl else ""),
             f"Kernel: {system.kernel}  glibc: {system.glibc}  Python: {system.python}  CPUs: {system.cpu_count}  RAM: {system.ram_mb} MB",
             f"GPU: {gpu}", f"Install folder: {prefix.display}", ""]
    for row in report["rows"]:
        lines.append(f"[{row['status']:<7}] {row['id']:<22} {row['title']}")
        if row["detail"]:
            lines.append(f"          {row['detail']}")
        smoke = row.get("smoke_test") or {}
        if smoke.get("status") == "failed" and smoke.get("log_tail"):
            lines += ["          last lines:"] + [f"          | {l}" for l in smoke["log_tail"][-15:]]
    return _redact("\n".join(lines)) + "\n"


def write_report(report: dict, data_dir: Optional[Path] = None) -> Path:
    folder = Path(data_dir or get_data()) / "doctor"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{report['job_id']}.json"
    path.write_text(json.dumps(report, default=str))
    (folder / "latest.json").write_text(json.dumps(report, default=str))
    return path


def read_report(job_id: Optional[str] = None, data_dir: Optional[Path] = None) -> Optional[dict]:
    folder = Path(data_dir or get_data()) / "doctor"
    path = folder / (f"{job_id}.json" if job_id else "latest.json")
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None
