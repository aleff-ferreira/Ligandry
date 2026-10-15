"""The one door (UX_SPEC FX-7, U7, MD18): nothing starts docking unless its Plan is valid, complete and still true.

`check_startable` is what `POST /api/runs {plan_id}` (B5), the CLI, exported scripts and resume call before launching;
it answers with the open Decisions (`DECISIONS_OPEN`), a staleness diff (`PLAN_STALE`: the receptor file, the molecule
set or an engine changed since the plan was computed), an incomplete audit (`AUDIT_PENDING`) or an invalid plan.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Optional, Union

from ..engines import REGISTRY
from .models import Plan, Startability
from .plan import file_sha


def _dict(plan: Union[Plan, Dict[str, Any]]) -> Dict[str, Any]:
    return plan.model_dump() if isinstance(plan, Plan) else plan


def open_decision_ids(plan: Dict[str, Any]) -> List[str]:
    return [d["id"] for d in plan.get("decisions", []) if d.get("required", True) and not d.get("answered_by")]


def check_startable(plan: Union[Plan, Dict[str, Any]], prefix: Optional[Path] = None, private: Optional[Dict[str, Any]] = None,
                    library_doc: Optional[Path] = None) -> Startability:
    """`private` is the plan file's private section (receptor path, library id); without it only the plan itself is checked."""
    p = _dict(plan)
    blockers = [n["id"] for n in p.get("notices", []) if n.get("severity") == "blocker"]
    if not p.get("valid", False) or blockers:
        return Startability(ok=False, code="PLAN_INVALID", blockers=blockers,
                            message="The plan is not valid: " + (", ".join(blockers) or "it is incomplete"))
    open_ = open_decision_ids(p)
    if open_:
        return Startability(ok=False, code="DECISIONS_OPEN", open_decisions=open_,
                            message=f"{len(open_)} decision{'s' if len(open_) != 1 else ''} to make first")
    changed = stale_inputs(p, prefix, private, library_doc)
    if changed:
        return Startability(ok=False, code="PLAN_STALE", changed=changed, message="Changed since you looked: " + ", ".join(changed))
    audit = p.get("audit", {})
    flex = p.get("flexibility", {})
    complete = flex.get("completeness", {})
    if audit.get("state") in ("running", "failed", "unavailable") or (complete.get("of") and complete.get("audited", 0) < complete["of"]
                                                                        and complete.get("method") == "full audit"):
        return Startability(ok=False, code="AUDIT_PENDING", message=audit.get("message") or "The molecules are still being audited.")
    if not p.get("can_start", False):
        return Startability(ok=False, code="PLAN_INVALID", message=p.get("start_label", "The plan cannot start."))
    return Startability(ok=True, message=p.get("start_label", ""))


def stale_inputs(plan: Dict[str, Any], prefix: Optional[Path], private: Optional[Dict[str, Any]],
                 library_doc: Optional[Path]) -> List[str]:
    """What changed on disk since the plan was computed: the receptor file, the molecule set document, an engine."""
    changed: List[str] = []
    inputs = plan.get("inputs", {})
    receptor = inputs.get("receptor") or {}
    if private and private.get("receptor_path") and receptor.get("sha256"):
        path = Path(private["receptor_path"])
        if not path.is_file() or file_sha(path) != receptor["sha256"]:
            changed.append("protein file")
    molecules = inputs.get("molecules") or {}
    if library_doc is not None and molecules.get("sha256"):
        if not library_doc.is_file() or file_sha(library_doc) != molecules["sha256"]:
            changed.append("molecule set")
    if prefix is not None:
        for engine in plan.get("engines", []):
            reg = REGISTRY.get(engine["id"])
            if reg is None or not reg.detect(Path(prefix)).installed:
                changed.append(f"engine {engine.get('name', engine['id'])} is no longer installed")
    return changed


def load_private(plan_dir: Path) -> Dict[str, Any]:
    path = Path(plan_dir) / "private.json"
    return json.loads(path.read_text()) if path.is_file() else {}
