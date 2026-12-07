"""`GET /api/home` and the Needs-attention list (API_CONTRACT 7.10; UX_SPEC 2.5, 7.3).

Everything Home shows is decided here and only rendered by the page (AC-HOME-03, L11): the rule that fired and its card,
the Needs-attention items, the "This computer" line, the recent screens, the drafts, the engines and, when Settings ask for
the Bridge, its panels. The engines are `describe.readiness`, the one function that decides an engine's state (R10): the
status strip, the Engines page and the engine cards ask the same one.

The routes live in `ligandry.api.plan` (the contract's table); this module is what they call, and what `GET /api/status`
asks for its `attention` count, so the pill, the strip and the notices bell cannot disagree about how many things need a
person.

**Needs attention.** An item is an unresolved notice computed from what the server knows now, with a stable id
(`<code>:<subject>`), a plain sentence, a fix and `blocking`. It resolves itself when the check behind it passes (nothing is
stored but the snoozes). A blocking item cannot be snoozed: a build for another machine (S42), and an engine that needs
repair or a rebuild when no other engine is usable. Every other item can be snoozed for 7 days; a snoozed item is left out of
the list and of the count until its date. The strip lists what the primary card is not already: an interrupted screen or a
draft that is the card itself is not listed twice, and an interrupted or running install is always the card (rules 1 and 2).
"""

from __future__ import annotations

import json
import os
import re
import threading
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

from .. import settings as _settings
from ..components import Catalog
from ..engines.describe import SMOKE_IDS, STALE_DAYS, Readiness
from ..engines.records import age_days
from ..installer import Prefix
from ..installer.preflight import machine_changed
from ..messages import load as _catalogue
from ..paths import get_data, get_home
from ..system import SystemInfo, display_path
from ..timestamps import iso_z, parse_iso
from . import machine
from .errors import Fix

SNOOZE_DAYS = 7
MAX_SHOWN = 3                                                      # "at most three items, then `and N more`" (UX_SPEC 2.5)
_LOCK = threading.Lock()


@dataclass
class Facts:
    """What the server knows now, gathered once for one answer."""
    info: SystemInfo
    readiness: List[Tuple[Any, Readiness]]                         # every engine and what decides its state, in card order
    runs: List[Dict[str, Any]]                                     # screens, newest first, after interrupted ones were reconciled
    drafts: List[Dict[str, Any]]                                   # `machine.open_drafts()`
    disk: Any                                                      # `machine.DiskStatus`
    install: Optional[Dict[str, Any]] = None                       # the running install, else the interrupted one (InstallState), else None


def gather() -> Facts:
    info = machine.cached_system(max_age=float("inf")).info
    try:
        runs = machine.run_rows()
    except Exception:                                              # noqa: BLE001  no database yet
        runs = []
    return Facts(info=info, readiness=machine.engine_readiness(info), runs=runs, drafts=machine.open_drafts(), disk=machine.disk_status(),
                 install=_install_state())


def _install_state() -> Optional[Dict[str, Any]]:
    try:
        from . import install as install_api
        return install_api._jobs().current()
    except Exception:                                              # noqa: BLE001  an installer record that cannot be read must not take Home down
        return None


# ---- snoozes ----------------------------------------------------------------------------------------------------------------------
class SnoozeStore:
    """Which notices were snoozed and until when: `<data>/notices.json`, `{snoozed: {id: {until, at}}}`. Nothing else about a
    notice is stored; the notice itself is recomputed every time."""

    def __init__(self, data: Path):
        self.path = Path(data) / "notices.json"

    def _read(self) -> Dict[str, Dict[str, str]]:
        try:
            doc = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}                                              # a damaged file snoozes nothing, never hides a notice
        rows = doc.get("snoozed") if isinstance(doc, dict) else None
        return {k: v for k, v in rows.items() if isinstance(v, dict)} if isinstance(rows, dict) else {}

    def active(self, now: Optional[datetime] = None) -> Dict[str, str]:
        """`{notice id: until}` for the snoozes that have not run out."""
        now = now or datetime.now(timezone.utc)
        out = {}
        for key, row in self._read().items():
            until = parse_iso(row.get("until"))
            if until is not None and until > now:
                out[key] = iso_z(until) or ""
        return out

    def snooze(self, notice_id: str, known: Iterable[str], days: int = SNOOZE_DAYS, now: Optional[datetime] = None) -> str:
        """Snooze one notice and forget the snoozes that ran out or whose notice resolved (`known` is every notice that exists now),
        so a problem that comes back later is not hidden by an old snooze. Returns the end of the snooze."""
        now = now or datetime.now(timezone.utc)
        until = iso_z(now + timedelta(days=days)) or ""
        keep = set(known)
        with _LOCK:
            rows = {k: v for k, v in self._read().items() if k in keep and (parse_iso(v.get("until")) or now) > now}
            rows[notice_id] = {"until": until, "at": iso_z(now) or ""}
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_name(f".{self.path.name}.tmp.{os.getpid()}.{threading.get_ident()}")
            with tmp.open("w", encoding="utf-8") as fh:
                json.dump({"snoozed": rows}, fh, indent=1)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, self.path)
        return until

    def unsnoozed(self, items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        snoozed = self.active()
        return [i for i in items if i["id"] not in snoozed]

    def clear(self) -> int:
        """Forget every snooze, so each notice is listed again. Returns how many snoozes were still in effect: the notices this brings
        back (one that had run out hid nothing, and a damaged file snoozed nothing). The file goes with them: nothing else is in it."""
        with _LOCK:
            brought_back = len(self.active())
            self.path.unlink(missing_ok=True)
        return brought_back


# ---- the Needs-attention items ----------------------------------------------------------------------------------------------------
@lru_cache(maxsize=1)
def _catalog() -> Catalog:
    return Catalog.load()                                          # the manifests do not change while the server runs


def _fix(id_: str, label: str, to: str) -> Dict[str, Any]:
    return Fix(id=id_, label=label, kind="navigate", to=to).model_dump()


_FALLBACK_TEXT = {"E_WRONG_ARCH": "install.E_WRONG_ARCH.title", "S35": "install.S35.title", "E_SELFTEST_FAILED": "engines.E_SELFTEST_FAILED.title"}


def _failed_engine_item(engine: Any, ready: Readiness, blocking: bool) -> Dict[str, Any]:
    """An engine that cannot start or failed its self-test, in the words its own record already holds (the decoded cause)."""
    cat = _catalogue()
    rebuild = ready.state == "needs_rebuild"
    health_failed = not ready.health.ok
    source = (ready.health.error if health_failed else (ready.selftest or {}).get("error")) or {}
    source = source if isinstance(source, dict) else {}
    fallback = "E_WRONG_ARCH" if rebuild else "S35" if health_failed else "E_SELFTEST_FAILED"      # the catalogue's own code for each of the three cases
    code = source.get("code") or fallback
    text = str(source.get("title") or "").strip() or cat.text(_FALLBACK_TEXT[fallback], engine=engine.name)
    label = cat.text("install.S42.rebuild") if rebuild else cat.text("ui.attention.repair", engine=engine.name)
    return {"id": f"{code}:{engine.id}", "code": code, "text": text, "blocking": blocking, "snoozed_until": None,
            "fix": _fix("rebuild" if rebuild else "repair", label, f"/engines/{engine.id}")}


def _stale_engine_item(engine: Any, ready: Readiness) -> Dict[str, Any]:
    """The self-test is missing, older than 7 days, or ran on another graphics card (UX_SPEC 2.5)."""
    cat = _catalogue()
    selftest = ready.selftest
    age = age_days((selftest or {}).get("finished_at"))
    if selftest is None or age is None:
        text = cat.text("ui.ENG-STALE.never", engine=engine.name)
    elif age > STALE_DAYS:
        text = cat.text("ui.ENG-STALE.age", engine=engine.name, days=int(age))
    else:
        text = cat.text("ui.ENG-STALE.gpu", engine=engine.name, old=((selftest.get("device") or {}).get("name") or ""),
                        new=", ".join(ready.gpu_names) or cat.text("ui.home.computer_no_gpu"))
    return {"id": f"ENG-STALE:{engine.id}", "code": "ENG-STALE", "text": text, "blocking": False, "snoozed_until": None,
            "fix": _fix("selftest", cat.text("ui.ENG-STALE.fix"), f"/engines/{engine.id}")}


def attention_items(facts: Facts) -> List[Dict[str, Any]]:
    """Every unresolved notice, snoozed or not, most pressing first: a build for another machine, engines that cannot start,
    a low disk, stale self-tests, drafts that wait for a person, screens that stopped."""
    cat = _catalogue()
    out: List[Dict[str, Any]] = []
    changed = machine_changed(facts.info, Prefix(get_home()), _catalog())
    if changed:
        sentences = dict.fromkeys(re.split(r"(?<=\.)\s+", changed["text"].strip()))        # one sentence per cause, not one per part it hit
        out.append({"id": "S42:machine", "code": "S42", "text": " ".join(sentences), "blocking": True, "snoozed_until": None,
                    "fix": _fix("rebuild", cat.text("install.S42.rebuild"), "/engines")})
    nobody = not any(ready.usable for _, ready in facts.readiness)       # nothing can dock: a broken engine then blocks what the person came to do
    out += [_failed_engine_item(e, r, blocking=nobody) for e, r in facts.readiness if r.state in ("needs_repair", "needs_rebuild")]
    if facts.disk.warning:
        out.append({"id": "DISK-LOW:data", "code": "DISK-LOW", "blocking": False, "snoozed_until": None,
                    "text": cat.text("ui.DISK-LOW.title", free=f"{facts.disk.data_free_bytes / 1024 ** 3:.1f} GB"),
                    "fix": _fix("storage", cat.text("ui.DISK-LOW.fix"), "/settings/storage")})
    out += [_stale_engine_item(e, r) for e, r in facts.readiness if r.state == "check_again" and e.id in SMOKE_IDS]     # an engine with no self-test is not nagged
    for draft in facts.drafts:
        if draft["needs_you"]:
            out.append({"id": f"DRAFT-DECISIONS:{draft['id']}", "code": "DRAFT-DECISIONS", "blocking": False, "snoozed_until": None,
                        "text": cat.text("ui.DRAFT-DECISIONS.title", name=draft["name"] or "", n=draft["needs_you"]),
                        "fix": _fix("continue", cat.text("ui.DRAFT-DECISIONS.fix"), f"/screens/new?draft={draft['id']}")})
    for run in facts.runs:
        if run["status"] == "interrupted":
            out.append({"id": f"RUN-STOPPED:{run['id']}", "code": "RUN-STOPPED", "blocking": False, "snoozed_until": None,
                        "text": cat.text("ui.RUN-STOPPED.title", name=run["name"] or ""),
                        "fix": _fix("open", cat.text("ui.RUN-STOPPED.fix"), f"/screens/{run['id']}")})
    return out


def attention_count(info: SystemInfo, readiness: List[Tuple[Any, Readiness]], disk: Any, runs: List[Dict[str, Any]], drafts: List[Dict[str, Any]]) -> int:
    """How many items the list holds that are not snoozed: `GET /api/status` `attention`. (The card of Home may take one of them off
    the strip; the count is of everything that needs a person.)"""
    items = attention_items(Facts(info=info, readiness=readiness, runs=runs, drafts=drafts, disk=disk))
    return len(SnoozeStore(get_data()).unsnoozed(items))


# ---- the card: the first rule that matches (UX_SPEC 2.5) -------------------------------------------------------------------------------
def _card_fix(id_: str, label: str, to: str) -> Dict[str, Any]:
    return {"id": id_, "label": label, "kind": "navigate", "to": to}


def _percent(install: Dict[str, Any]) -> Optional[str]:
    fraction = (install.get("progress") or {}).get("fraction")
    return f"{round(max(0.0, min(1.0, float(fraction))) * 100)}%" if isinstance(fraction, (int, float)) and not isinstance(fraction, bool) else None


def _install_component(install: Dict[str, Any]) -> str:
    parts = install.get("components") or []
    pick = next((c for c in parts if c.get("status") == "running"), None) or next((c for c in parts if c.get("status") != "installed"), None)
    return (pick or {}).get("title") or _catalogue().text("ui.home.rule.component_unknown")


def _done_total(run: Dict[str, Any]) -> Tuple[int, int]:
    meta = run.get("meta") or {}
    return sum(v.get("done", 0) for v in (meta.get("engines") or {}).values()), int(meta.get("total") or 0)


def card_for(facts: Facts) -> Tuple[int, Dict[str, Any], Optional[str]]:
    """`(rule_id, card, id of the Needs-attention item the card already is)`. The page applies no rule of its own."""
    cat = _catalogue()
    runs = facts.runs
    install = facts.install
    running = next((r for r in runs if r["status"] in ("running", "queued")), None)
    interrupted = next((r for r in runs if r["status"] == "interrupted"), None)
    needy = next((d for d in facts.drafts if d["needs_you"]), None)
    usable = any(ready.usable for _, ready in facts.readiness)               # installed and its program starts (rules 6 and 7)
    if install is not None and install.get("status") == "interrupted":
        component, percent = _install_component(install), _percent(install)
        body = cat.text("ui.home.rule.1.body", component=component, percent=percent) if percent else cat.text("ui.home.rule.1.body_no_percent", component=component)
        to = f"/setup/install/{install['id']}"                               # the install page offers Resume and Clean up
        return 1, {"title": cat.text("ui.home.rule.1.title"), "body": body, "primary": _card_fix("resume", cat.text("ui.home.rule.1.primary"), to),
                   "secondary": _card_fix("cleanup", cat.text("ui.home.rule.1.secondary"), to),
                   "values": {"component": component, **({"percent": percent} if percent else {})}}, None
    if install is not None and install.get("status") in ("running", "paused", "needs_input", "cancelling"):
        component, percent = _install_component(install), _percent(install)
        title = cat.text("ui.home.rule.2.title", component=component, percent=percent) if percent else cat.text("ui.home.rule.2.title_no_percent", component=component)
        return 2, {"title": title, "body": cat.text("ui.home.rule.2.body"), "primary": _card_fix("watch", cat.text("ui.home.rule.2.primary"), f"/setup/install/{install['id']}"),
                   "secondary": None, "values": {"component": component, **({"percent": percent} if percent else {})}}, None
    if running is not None:
        done, total = _done_total(running)
        meta = running.get("meta") or {}
        return 3, {"title": f"{(meta.get('current_engine') or 'An engine')} is docking: {done} of {total}", "body": "Estimates are shown on the screen.",
                   "primary": _card_fix("open", "Open screen", f"/screens/{running['id']}"), "secondary": None, "values": {"done": done, "total": total}}, None
    if interrupted is not None:
        done, _ = _done_total(interrupted)
        # The screen's own page offers Continue (the restart from the stored plan; only a paused screen is resumed), so the card says Continue (N086).
        return 4, {"title": cat.text("ui.home.rule.4.title"), "body": cat.text("ui.home.rule.4.body", n=done, done=done),
                   "primary": _card_fix("continue", cat.text("ui.home.rule.4.primary"), f"/screens/{interrupted['id']}"),
                   "secondary": _card_fix("see", cat.text("ui.home.rule.4.secondary"), f"/screens/{interrupted['id']}/results"), "values": {"done": done}}, f"RUN-STOPPED:{interrupted['id']}"
    if needy is not None:
        return 5, {"title": f"\"{needy['name']}\" needs {needy['needs_you']} decision{'s' if needy['needs_you'] != 1 else ''} before it can start", "body": "",
                   "primary": _card_fix("continue", "Continue the draft", f"/screens/new?draft={needy['id']}"), "secondary": None,
                   "values": {"n": needy["needs_you"]}}, f"DRAFT-DECISIONS:{needy['id']}"
    if not usable:
        return 6, {"title": "Set up Ligandry", "body": "Ligandry finds out what this computer can do and installs only what you choose.",
                   "primary": _card_fix("setup", "Set up Ligandry", "/setup"), "secondary": None, "values": {}}, None
    if not runs:
        return 7, {"title": "Run the Example screen", "body": "A real screen on real engines against a real protein.",
                   "primary": _card_fix("example", "Run the Example screen", "/examples"),
                   "secondary": _card_fix("own", "Start my own screen", "/screens/new"), "values": {}}, None
    return 8, {"title": "Start a new screen", "body": "", "primary": _card_fix("new", "New screen", "/screens/new"), "secondary": None, "values": {}}, None


# ---- the rest of the document ---------------------------------------------------------------------------------------------------------
def computer_line(info: SystemInfo, disk: Any) -> str:
    """`Ubuntu 24.04 (WSL2) – NVIDIA RTX 5070 Laptop, 8 GB – 444 GB free – 24 threads`: every part is something the computer said."""
    cat = _catalogue()
    system = " ".join(p for p in ((info.distro or info.os or "").capitalize(), info.distro_version or "") if p)
    if info.wsl:
        system += f" (WSL{info.wsl_kind})" if info.wsl_kind in ("1", "2") else " (WSL)"
    gpu = info.gpus[0] if info.gpus else None
    gpu_text = (f"{gpu.name}, {round(gpu.memory_mb / 1024)} GB" if gpu.memory_mb else gpu.name) if gpu else cat.text("ui.home.computer_no_gpu")
    return cat.text("ui.home.computer_line", os=system or info.os or "", gpu=gpu_text, disk=f"{round(disk.data_free_bytes / 1024 ** 3)} GB",
                    threads=info.cpu_count or os.cpu_count() or 1)


def _recent(runs: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The three newest screens; `flags` counts what did not finish cleanly, as `GET /api/runs` does (failed plus skipped)."""
    try:
        from .runstate import store as run_store
        db = run_store()
    except Exception:                                              # noqa: BLE001  no database yet
        db = None
    out = []
    for run in runs[:3]:
        counts = db.counts(run["id"]) if db is not None else {}
        out.append({"id": run["id"], "name": run["name"], "status": run["status"], "finished_at": iso_z(run["finished"]) if run.get("finished") else None,
                    "flags": counts.get("failed", 0) + counts.get("skipped", 0)})
    return out


def bridge_wanted() -> bool:
    """The Bridge panels are sent only when Settings, Appearance, `Home shows` says Bridge (contract 7.10)."""
    return (_settings.effective().get("appearance") or {}).get("home") == "bridge"


def bridge(facts: Facts) -> Dict[str, Any]:
    """The fixed panels of the Workbench Home (UX_SPEC 2.5): Needs you, Running, Devices, Storage, Install."""
    from ..plan.store import DraftStore, open_decisions_of

    data = get_data()
    store = DraftStore(data)
    needs_you: List[Dict[str, Any]] = []
    for draft in facts.drafts:
        if draft["needs_you"]:
            try:
                doc, _etag = store.get(draft["id"])
            except Exception:                                      # noqa: BLE001  gone since the list was made
                continue
            needs_you += open_decisions_of(doc, data)
    running = []
    for run in facts.runs:
        if run["status"] in ("running", "queued"):
            done, total = _done_total(run)
            running.append({"id": run["id"], "name": run["name"], "status": run["status"], "paused": bool(run.get("paused")),
                            "engine": (run.get("meta") or {}).get("current_engine"), "done": done, "total": total})
    disk = facts.disk
    return {"needs_you": needs_you[:25], "running": running, "devices": [g.model_dump() for g in machine.gpu_infos(facts.info)],
            "storage": {"data_free_bytes": disk.data_free_bytes, "data_total_bytes": disk.data_total_bytes, "prefix_free_bytes": disk.prefix_free_bytes,
                        "warning": disk.warning, "path": display_path(data)},
            "install": facts.install}


def build() -> Dict[str, Any]:
    """The `HomeDoc` of API_CONTRACT 7.10."""
    facts = gather()
    rule, card, covered = card_for(facts)
    shown = SnoozeStore(get_data()).unsnoozed([i for i in attention_items(facts) if i["id"] != covered])
    return {"rule_id": rule, "card": card, "attention": shown[:MAX_SHOWN], "attention_more": max(0, len(shown) - MAX_SHOWN),
            "computer": {"line": computer_line(facts.info, facts.disk), "details_url": "/api/system"}, "recent": _recent(facts.runs),
            "drafts": [{"id": d["id"], "name": d["name"], "needs_you": d["needs_you"], "updated_at": iso_z(d["updated"])} for d in facts.drafts[:5]],
            "engines": [{"id": e.id, "state": r.state} for e, r in facts.readiness], "bridge": bridge(facts) if bridge_wanted() else None}


def attention_list() -> List[Dict[str, Any]]:
    """Every notice that is not snoozed, most pressing first: what the notices bell lists and `GET /api/status` counts (`attention`). Home's
    strip lists the first three that its card is not already about, and says how many more there are."""
    return SnoozeStore(get_data()).unsnoozed(attention_items(gather()))


def clear_snoozes() -> int:
    """Settings, Advanced, `Reset snoozed notices`: every notice that was snoozed is listed again (the strip, the bell and the status count).
    Returns how many were hidden."""
    return SnoozeStore(get_data()).clear()


def snooze(notice_id: str) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """`(the notice, the end of its snooze)`; `(None, None)` when no such notice exists now; the end is None for a blocking notice."""
    facts = gather()
    items = attention_items(facts)
    found = next((i for i in items if i["id"] == notice_id), None)
    if found is None:
        return None, None
    if found["blocking"]:
        return found, None
    return found, SnoozeStore(get_data()).snooze(notice_id, (i["id"] for i in items))
