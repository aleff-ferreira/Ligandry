"""The engine card: everything the Engines step and the Engines page render about one engine (UX_SPEC 4.4, 7.1).

`build_card()` gathers what the engine knows about itself (sentences, scores, honours table, device index base),
what was measured on this computer (the last self-test, probed limits, the last health check, read from the engine's
records) and what the host allows (OpenCL, GPU generation), and tags every claim with its evidence. Vina-GPU,
Boltz-2 and DynamicBind were never run on a Ligandry host, so their cards say `Not verified` and show no time.
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from ..messages import load
from . import presets as _presets
from . import rules as _rules
from .evidence import ESTIMATE, NOTES_HOST, UNVERIFIED, is_unverified
from .records import age_days, read_record

if TYPE_CHECKING:                                     # pragma: no cover
    from ..system import SystemInfo
    from .base import Engine

ORDER = ("autodock-gpu", "gnina", "vina-gpu", "boltz2", "dynamicbind")
MONOGRAM = {"autodock-gpu": "AD", "gnina": "GN", "vina-gpu": "VG", "boltz2": "B2", "dynamicbind": "DB"}
STALE_DAYS = 7
STATES = ("ready", "check_stale", "needs_repair", "not_installed", "not_available", "unknown")


def context_for(system: Optional["SystemInfo"]) -> _rules.Context:
    """A rule context that holds only host facts (no settings), for availability and the card's standing notices."""
    if system is None:
        return _rules.Context()
    return _rules.Context(gpu_compute_capabilities=[g.compute_cap for g in system.gpus if g.compute_cap],
                          opencl_available=bool(system.opencl_available), wsl=system.wsl, cpu_count=system.cpu_count)


def availability(engine: "Engine", system: Optional["SystemInfo"]) -> Dict[str, Any]:
    """Whether this host can run the engine at all; the blocker names the reason in the engine's own words."""
    blockers = _rules.blockers(engine.id, context_for(system)) if system is not None else []
    if blockers:
        return {"status": "blocked", "notice": blockers[0]}
    return {"status": "available", "notice": None}


def quality_bands() -> Dict[str, Any]:
    """AutoDock-GPU's reliability by free bonds: the bucket edges of the presets, with their provenance."""
    bands = []
    for (lo, hi), band_id in zip(_presets._ADG_BUCKETS, ("drug_like", "caution", "quality", "unreliable")):
        bands.append({"id": band_id, "min_free_bonds": lo, "max_free_bonds": hi,
                      "warning": {"quality": "ADG-TORS-QUALITY", "unreliable": "ADG-TORS-UNRELIABLE"}.get(band_id)})
    return {"caution_above": _presets._ADG_BUCKETS[1][1], "unreliable_from": _presets._ADG_BUCKETS[3][0],
            "bands": bands, "evidence": ESTIMATE,
            "basis": "the engine README advises raising the budget from about 15 free bonds; seeds moved 1 to 2.3 kcal/mol "
                     f"for 16 to 26 free bonds ({NOTES_HOST})"}


def _version(engine: "Engine", prefix: Path, records: Dict[str, Optional[dict]]) -> Dict[str, Any]:
    for name in ("selftest", "health", "limits"):
        rec = records.get(name)
        value = (rec or {}).get("engine_version") or (rec or {}).get("version")
        if value and name != "health" or (value and not (rec or {}).get("error")):
            return {"value": value, "source": name}
    return {"value": None, "source": None}


def _state(installed: bool, avail: Dict[str, Any], records: Dict[str, Optional[dict]],
           gpu_names: List[str]) -> Dict[str, Any]:
    cat = load()
    if avail["status"] == "blocked":
        return {"state": "not_available", "reason": avail["notice"]["title"]}
    if not installed:
        return {"state": "not_installed", "reason": None}
    health, selftest = records.get("health"), records.get("selftest")
    if health and health.get("error"):
        return {"state": "needs_repair", "reason": health["error"]["title"]}
    if selftest is None:
        return {"state": "unknown", "reason": cat.text("engines.state.never_tested")}
    if not selftest.get("ok"):
        return {"state": "needs_repair", "reason": (selftest.get("error") or {}).get("title") or
                cat.text("engines.state.selftest_failed")}
    age = age_days(selftest.get("finished_at"))
    if age is None or age > STALE_DAYS:
        return {"state": "check_stale", "reason": cat.text("engines.state.stale_days", days=STALE_DAYS)}
    device = (selftest.get("device") or {}).get("name")
    if device and gpu_names and device not in gpu_names:
        return {"state": "check_stale", "reason": cat.text("engines.state.gpu_changed", old=device, new=gpu_names[0])}
    return {"state": "ready", "reason": None}


def _selftest_summary(rec: Optional[dict]) -> Optional[Dict[str, Any]]:
    if not rec:
        return None
    age = age_days(rec.get("finished_at"))
    return {"ok": bool(rec.get("ok")), "at": rec.get("finished_at"), "seconds": rec.get("seconds"),
            "sentence": rec.get("sentence"), "age_days": None if age is None else round(age, 2),
            "stale": age is None or age > STALE_DAYS, "error": rec.get("error")}


def _health_summary(rec: Optional[dict]) -> Optional[Dict[str, Any]]:
    if not rec:
        return None
    return {"ok": bool(rec.get("ok")), "at": rec.get("checked_at"), "message": rec.get("message"),
            "error": rec.get("error"), "cuda": rec.get("cuda")}


def card_copy(engine: "Engine") -> Dict[str, Any]:
    cat = load()
    base = f"engines.{engine.short}.card"
    out = {"what": cat.text(f"{base}.what"), "protein": cat.text(f"{base}.protein"), "molecule": cat.text(f"{base}.molecule"),
           "ids": {field: f"{base}.{field}" for field in ("what", "protein", "molecule")}}
    out["reads_file_note"] = cat.text(f"{base}.reads_file") if cat.has(f"{base}.reads_file") else None
    return out


def _scores(engine: "Engine") -> List[Dict[str, Any]]:
    cat = load()
    out = []
    for score in engine.scores():
        base = f"engines.{engine.short}.score.{score['id']}"
        out.append({**score, "label": cat.text(f"{base}.label"), "definition": cat.text(f"{base}.definition")})
    return out


def _honours(engine: "Engine") -> Dict[str, Dict[str, Any]]:
    return {kind: engine.honours(kind) for kind in ("free_bonds", "opened_ring", "frozen_bonds", "rigid_body", "protein")}


def _notices(engine: "Engine", system: Optional["SystemInfo"], avail: Dict[str, Any]) -> List[Dict[str, Any]]:
    out = [avail["notice"]] if avail["notice"] else []
    ctx = context_for(system)
    for n in _rules.check(engine.id, ctx):
        if n["code"] in _rules.ALWAYS.get(engine.id, ()) and all(n["code"] != o["code"] for o in out):
            out.append(n)
    return out


def build_card(engine: "Engine", prefix: Path, system: Optional["SystemInfo"] = None,
               data_dir: Optional[Path] = None) -> Dict[str, Any]:
    prefix = Path(prefix)
    status = engine.detect(prefix)
    records = {name: read_record(engine.id, name, data_dir) for name in ("limits", "selftest", "health")}
    avail = availability(engine, system)
    gpu_names = [g.name for g in system.gpus] if system is not None else []
    state = _state(status.installed, avail, records, gpu_names)
    unverified = is_unverified(engine.id)
    reads = engine.input_file_for(None, {})
    card: Dict[str, Any] = {
        "id": engine.id, "name": engine.name, "short": engine.short, "monogram": MONOGRAM.get(engine.id, engine.short.upper()),
        "component": engine.component, "capabilities": sorted(engine.capabilities),
        "installed": status.installed, "message": status.message,
        "state": state["state"], "state_reason": state["reason"],
        "verified": not unverified, "chip": load().text("ui.evidence.unverified") if unverified else None,
        "version": _version(engine, prefix, records),
        "card": card_copy(engine),
        "reads_file": {"default": reads["format"], "basis": reads["basis"], "reason": reads["reason"],
                       "options": list(engine.ligand_formats) or ["smiles"]},
        "needs": {"box": "needs_box" in engine.capabilities or "needs_grid_maps" in engine.capabilities,
                  "box_or_reference": "needs_box_or_reference" in engine.capabilities,
                  "smiles": "needs_smiles" in engine.capabilities, "pdbqt": "needs_pdbqt" in engine.capabilities},
        "scores": _scores(engine),
        "limits": engine.limits(prefix, data_dir),
        "constraints": engine.constraints(),
        "quality_bands": quality_bands() if engine.id == "autodock-gpu" else None,
        "speed": engine.speed(records.get("selftest")),
        "presets": _presets.describe_presets(engine.id),
        "devices": engine.devices_info(),
        "honours": _honours(engine),
        "notices": _notices(engine, system, avail),
        "availability": avail,
        "selftest": _selftest_summary(records.get("selftest")),
        "health": _health_summary(records.get("health")),
    }
    if unverified:
        card["speed"] = {"seconds_per_molecule": None, "evidence": UNVERIFIED,
                         "basis": load().text("engines.card.no_estimate"), "measured_here": None}
    return card
