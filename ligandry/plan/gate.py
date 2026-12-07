"""The one door (UX_SPEC FX-7, U7, MD18): nothing starts docking unless its Plan is valid, complete and still true.

`check_startable` is what `POST /api/runs` (B5), the CLI, exported scripts and resume call before launching. Two
callers, one verdict (`models.Verdict`): `check_startable(plan_id=...)` re-verifies a stored Plan (input hashes
unchanged, engines installed and healthy, no open Decision, the audit complete, an acknowledgement when the mode is
rigid) and hands back the configuration to launch, the Plan and the audits; `check_startable(legacy=<config>)` builds
the implicit Plan of a legacy body (API_CONTRACT 8.1 `plan_from_legacy`) and refuses it on the same open Decisions.
The gate is a no-op for a legacy body whose engines read no prepared ligand file (API_CONTRACT 1.8). The older form
`check_startable(plan, prefix, private, library_doc)` still checks a Plan document it is handed.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Union

from ..engines import REGISTRY
from ..paths import get_home
from ..prep.grid import supplied_grid_hash
from ..prep.tools import PrepError
from .audit import read_audit
from .models import DiffChange, Plan, PlanDiff, Verdict, REMAINDER_ANSWERS, RIGID_ACK_TEXT_VERSION
from .plan import PlanContext, file_sha, library_control_roles
from .planner import plan_from_legacy, reads_a_file, run_config
from .store import NotFound, PlanStore
from .store import data_dir as store_data_dir

# `ligandry.api.plan` installs its refresh (plan_id -> the plan document recomputed from the stored draft) so a Plan whose
# audit finished since it was stored is re-read before the verdict; without it the stored document is the truth.
refresher: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None
check_health: bool = True


def _dict(plan: Union[Plan, Dict[str, Any]]) -> Dict[str, Any]:
    return plan.model_dump() if isinstance(plan, Plan) else plan


def open_decision_ids(plan: Dict[str, Any]) -> List[str]:
    return [d["id"] for d in plan.get("decisions", []) if d.get("required", True) and not d.get("answered_by")]


def open_decisions(plan: Dict[str, Any]) -> List[Dict[str, Any]]:
    return [d for d in plan.get("decisions", []) if d.get("required", True) and not d.get("answered_by")]


def _library_doc(private: Optional[Dict[str, Any]]) -> Optional[Path]:
    library_id = (private or {}).get("library_id")
    if not library_id:
        return None
    try:
        from ..api.libraries import _dir
        return _dir(library_id) / "library.json"
    except Exception:                                              # noqa: BLE001  the set is gone: reported as changed below
        return Path("/nonexistent") / library_id


def _receptor_changes(receptor: Dict[str, Any], private: Dict[str, Any]) -> List[DiffChange]:
    """The protein file, compared like with like.

    `inputs.receptor.sha256` is the identity of the file the user gave: for a stored target the upload (`original.*`), for a
    path the file itself. `private.receptor_path` is the file the engines read, and for a stored target that is the
    *cleaned* structure, a different file: comparing the two said "Changed since you looked: protein file" for every
    plan of an uploaded target the moment its structure had been cleaned, so no such plan could start (found by the PROVE
    run on the real engines; the unit tests used a path, where the two files are one). Now the file the user gave is
    hashed where it is kept, and the file the engines read is compared with the hash taken when the plan was made."""
    expected = receptor["sha256"]
    path = Path(private["receptor_path"])
    given_now: Optional[str] = None
    if receptor.get("id"):
        try:
            from .. import targets
            original = targets.original_path(targets.load(receptor["id"]))
            given_now = file_sha(original) if original.is_file() else None
        except Exception:                                          # noqa: BLE001  the target is gone: reported as changed below
            given_now = None
    elif path.is_file():
        given_now = file_sha(path)
    if given_now != expected:
        return [DiffChange(path="inputs.receptor.sha256", label="protein file", before=expected, after=given_now,
                           text="Changed since you looked: protein file")]
    recorded = private.get("receptor_path_sha256")                 # plans stored before this fact existed have none
    if recorded:
        used_now = file_sha(path) if path.is_file() else None
        if used_now != recorded:
            return [DiffChange(path="inputs.receptor.sha256", label="protein file", before=recorded, after=used_now,
                               text="Changed since you looked: protein file")]
    # The file the engines read is the prepared one, and the plan's hash and the Record cover it. A protein prepared again after Review (a
    # histidine override changes the prepared file and not the structure it was made from) is a protein other than the one that was reviewed.
    prepared, prepared_recorded = private.get("prepared_receptor_path"), private.get("prepared_receptor_sha256")
    if prepared and prepared_recorded:
        prepared_now = file_sha(Path(prepared)) if Path(prepared).is_file() else None
        if prepared_now != prepared_recorded:
            return [DiffChange(path="target.prepared.sha256", label="prepared protein", before=prepared_recorded, after=prepared_now,
                               text="Changed since you looked: prepared protein")]
    return []


def _control_changes(private: Optional[Dict[str, Any]]) -> List[DiffChange]:
    """The flags (binder or not) of the plan's controls, as the plan saw them and as the molecule set has them now (N023). The plan lists its controls by
    name and keeps the flags it read; the run reads them from the set when it starts, so a control flagged the other way, or un-flagged, in between would
    start with roles the plan was not made with, and the hit gate and the ROC AUC would rest on them. A plan stored before it kept them has nothing to
    compare, and a set that cannot be read is refused by the start itself (`api.runs._control_roles`)."""
    planned = (private or {}).get("control_roles")
    library_id, names = (private or {}).get("library_id"), (private or {}).get("controls") or []
    if planned is None or not library_id or not names:
        return []
    try:
        now = library_control_roles(library_id, names)
    except Exception:                                              # noqa: BLE001  not readable: the start says so
        return []
    changed = sorted(name for name in set(planned) | set(now) if planned.get(name) != now.get(name))
    if not changed:
        return []
    shown = ", ".join(changed[:5]) + (f" and {len(changed) - 5} more" if len(changed) > 5 else "")
    return [DiffChange(path="molecules.controls", label="control flags", before={n: planned[n] for n in changed if n in planned},
                       after={n: now[n] for n in changed if n in now}, text=f"Changed since you looked: the control flags of {shown}")]


def stale_inputs(plan: Dict[str, Any], prefix: Optional[Path], private: Optional[Dict[str, Any]],
                 library_doc: Optional[Path]) -> PlanDiff:
    """What changed on disk since the plan was computed: the receptor file, the molecule set document, an engine."""
    changes: List[DiffChange] = []
    inputs = plan.get("inputs", {})
    receptor = inputs.get("receptor") or {}
    if private and private.get("receptor_path") and receptor.get("sha256"):
        changes.extend(_receptor_changes(receptor, private))
    changes.extend(_control_changes(private))
    molecules = inputs.get("molecules") or {}
    if library_doc is not None and molecules.get("sha256"):
        now = file_sha(library_doc) if library_doc.is_file() else None
        if now != molecules["sha256"]:
            changes.append(DiffChange(path="inputs.molecules.sha256", label="molecule set", before=molecules["sha256"], after=now,
                                      text="Changed since you looked: molecule set"))
    for engine_id, expected in (private or {}).get("supplied_grids", {}).items():
        supplied = private["engine_params"][engine_id]["maps_fld"]
        try:
            current = supplied_grid_hash(Path(supplied))
        except PrepError:
            current = None
        if current != expected:
            changes.append(DiffChange(path=f"engines.{engine_id}.maps_fld", label="supplied AutoGrid maps",
                                      before=expected, after=current, text="Changed since you looked: supplied AutoGrid maps"))
    if prefix is not None:
        for engine in plan.get("engines", []):
            reg = REGISTRY.get(engine["id"])
            installed = bool(reg is not None and reg.detect(Path(prefix)).installed)
            if engine.get("installed", True) and not installed:
                changes.append(DiffChange(path=f"engines.{engine['id']}.installed", label=f"engine {engine.get('name', engine['id'])}",
                                          before=True, after=False, text=f"Changed since you looked: {engine.get('name', engine['id'])} is no longer installed"))
    return PlanDiff(changes=changes, comparable=True)


def _answer_not_offered_any_more(plan: Dict[str, Any]) -> Optional[DiffChange]:
    """The remainder Decision of a Plan made before `pause_and_ask` was taken away is answered with it. No run waits for a person, so sealing that
    Plan would put "the screen pauses and asks you" in a Record whose screen did nothing of the kind: the Plan is stale, and the page that
    computes it again (from the draft, which asks the question again) is the way on."""
    for decision in plan.get("decisions") or []:
        option = (decision.get("answered_by") or {}).get("option")
        if decision.get("kind") == "over_limit_remainder" and option and option not in REMAINDER_ANSWERS:
            label = "answer about the molecules not checked yet"
            return DiffChange(path="decisions.over_limit_remainder", label=label, before=option, after=None,
                              text=f"Changed since you looked: the {label} ({option.replace('_', ' ')}) is not offered any more")
    return None


def _unhealthy(plan: Dict[str, Any], prefix: Path) -> Optional[Dict[str, Any]]:
    if not check_health:
        return None
    for engine in plan.get("engines", []):
        reg = REGISTRY.get(engine["id"])
        if reg is None or not engine.get("installed", True):
            continue
        try:
            health = reg.health(Path(prefix))
        except Exception as exc:                                   # noqa: BLE001  a probe that cannot run is an unhealthy engine
            return {"engine": engine["id"], "name": engine.get("name", engine["id"]), "message": str(exc)}
        if not getattr(health, "ok", True):
            return {"engine": engine["id"], "name": engine.get("name", engine["id"]), "message": getattr(health, "message", "")}
    return None


def _audits_for(plan: Dict[str, Any], private: Dict[str, Any], ledger: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    directory = private.get("ligand_dir")
    if not directory:
        return {}
    out: Dict[str, Dict[str, Any]] = {}
    for row in ledger:
        if row.get("audited"):
            audit = read_audit(Path(directory), row["name"])
            if audit is not None:
                out[row["name"]] = audit
    return out


def _verdict(plan: Dict[str, Any], private: Dict[str, Any], draft: Optional[Dict[str, Any]], ledger: List[Dict[str, Any]],
             prefix: Path, library_doc: Optional[Path], legacy: bool, strict: bool, name: Optional[str] = None) -> Verdict:
    """The checks in the order a person would want them: decisions, acknowledgement, staleness, audit, validity, health."""
    open_ = open_decisions(plan)
    if open_:
        n = len(open_)
        return Verdict(ok=False, code="DECISIONS_OPEN", title=f"{n} decision{'s' if n != 1 else ''} to make first.",
                       cause="The plan has questions only you can answer.", message=f"{n} decision{'s' if n != 1 else ''} to make first",
                       open_decisions=[d["id"] for d in open_], decisions=open_, plan=plan, legacy=legacy)
    flex = plan.get("flexibility") or {}
    ack = flex.get("ack")
    if flex.get("mode") == "rigid" or flex.get("stamp") == "rigid_body":
        if not (isinstance(ack, dict) and ack.get("ack") == "user" and ack.get("text_version") == RIGID_ACK_TEXT_VERSION):
            return Verdict(ok=False, code="RIGID_ACK_REQUIRED", title="Docking rigid bodies needs your acknowledgement.",
                           cause="The plan docks molecules as rigid bodies and carries no acknowledgement record.", plan=plan, legacy=legacy)
    blockers = [n for n in plan.get("blockers", []) if n.get("code") != "E_DECISION_ANSWER"]
    ack_problems = [n for n in plan.get("blockers", []) if n.get("code") == "E_DECISION_ANSWER" and "acknowledgement" in (n.get("cause") or "")]
    if ack_problems:
        return Verdict(ok=False, code="RIGID_ACK_REQUIRED", title="Docking a rigid body needs your acknowledgement.",
                       cause=ack_problems[0].get("cause"), plan=plan, legacy=legacy)
    diff = stale_inputs(plan, prefix, private, library_doc)
    gone = _answer_not_offered_any_more(plan)
    if gone is not None:
        diff.changes.append(gone)
    if diff.changes:
        changed = [c.label for c in diff.changes]
        return Verdict(ok=False, code="PLAN_STALE", title="The plan changed. Review the changes.",
                       cause="Changed since you looked: " + ", ".join(changed), changed=changed, diff=diff, plan=plan, legacy=legacy)
    audit = plan.get("audit") or {}
    if strict and audit.get("status") == "running":
        return Verdict(ok=False, code="AUDIT_PENDING", title="The molecules are still being checked.",
                       cause=audit.get("message") or "The audit has not finished.", plan=plan, legacy=legacy)
    if strict and audit.get("status") == "failed":
        return Verdict(ok=False, code="PLAN_INVALID", title="The molecules could not be audited.", cause=audit.get("message"),
                       blockers=[b["code"] for b in blockers], plan=plan, legacy=legacy)
    if strict and (not plan.get("valid", False) or blockers):
        return Verdict(ok=False, code="PLAN_INVALID", title="The plan is not valid.",
                       cause=", ".join(b.get("title", b.get("code", "")) for b in blockers) or "it is incomplete",
                       blockers=[b["code"] for b in blockers], plan=plan, legacy=legacy)
    if strict and not plan.get("can_start", False):
        return Verdict(ok=False, code="PLAN_INVALID", title=plan.get("start_label") or "The plan cannot start.", plan=plan, legacy=legacy)
    unhealthy = _unhealthy(plan, prefix)
    if unhealthy:
        return Verdict(ok=False, code="ENGINE_UNHEALTHY", title=f"{unhealthy['name']} cannot start.", cause=unhealthy["message"] or None,
                       plan=plan, legacy=legacy)
    config = run_config(plan, private, draft, name=name, ledger=ledger)
    return Verdict(ok=True, title=plan.get("start_label", ""), message=plan.get("start_label", ""), run_config=config, plan=plan,
                   audits=_audits_for(plan, private, ledger), legacy=legacy)


def check_startable(plan: Union[Plan, Dict[str, Any], None] = None, prefix: Optional[Path] = None,
                    private: Optional[Dict[str, Any]] = None, library_doc: Optional[Path] = None, *,
                    plan_id: Optional[str] = None, legacy: Optional[Dict[str, Any]] = None, data_dir: Optional[Path] = None,
                    name: Optional[str] = None, ctx: Optional[PlanContext] = None) -> Verdict:
    """One of: a stored Plan by id, a legacy request body, or a Plan document handed over (the older form)."""
    prefix = Path(prefix) if prefix else get_home()
    data = Path(data_dir) if data_dir else store_data_dir()
    if plan_id is not None:
        store = PlanStore(data)
        try:
            doc = store.load(plan_id)
        except NotFound:
            return Verdict(ok=False, code="PLAN_INVALID", title="That plan does not exist.", cause=f"No plan has the id '{plan_id}'.")
        if refresher is not None and (doc.get("audit") or {}).get("status") in ("running", "pending"):
            try:
                refreshed = refresher(plan_id)
            except Exception:                                      # noqa: BLE001  the stored document stays the truth
                refreshed = None
            if refreshed:
                doc = refreshed
        private_doc = store.private(plan_id)
        return _verdict(doc, private_doc, store.draft(plan_id), store.ledger(plan_id) if (store.root / plan_id / "ledger.json").is_file() else [],
                        prefix, _library_doc(private_doc), legacy=False, strict=True, name=name)
    if legacy is not None:
        config = dict(legacy)
        engines = (ctx.engines if ctx else None)
        if not reads_a_file(config, engines):
            return Verdict(ok=True, title="No selected engine reads a prepared file: nothing to audit.", run_config=config, legacy=True)
        draft = plan_from_legacy(config)
        context = ctx or PlanContext(prefix=prefix, data_dir=data, start_jobs=True, wait=True, legacy=True)
        context.legacy, context.wait, context.start_jobs = True, True, True
        from .plan import compute_plan
        plan_model, ledger, private_doc = compute_plan(draft, context)
        doc = plan_model.model_dump()
        PlanStore(data).save(doc, ledger, draft.model_dump(), private_doc)
        verdict = _verdict(doc, private_doc, draft.model_dump(), ledger, prefix, _library_doc(private_doc), legacy=True, strict=False,
                           name=config.get("name"))
        if verdict.ok:
            merged = dict(config)
            planned = verdict.run_config or {}
            skips = {e["engine_id"]: e.get("skip") or {} for e in planned.get("engines", [])}
            remainders = {e["engine_id"]: e.get("remainder_policy") for e in planned.get("engines", [])}
            merged["engines"] = [{**e, "skip": {**(e.get("skip") or {}), **skips.get(e.get("engine_id"), {})},
                                  "remainder_policy": remainders.get(e.get("engine_id"))} for e in config.get("engines", [])]
            for key in ("flexibility", "overrides", "reads_file", "ligand_dir", "plan_id", "plan_hash", "seeds"):
                merged[key] = planned.get(key)
            if planned.get("audited_by_plan") is not None:
                merged["audited_by_plan"] = planned["audited_by_plan"]
            if not merged.get("flexibility"):
                merged["flexibility"] = private_doc.get("flexibility")
            verdict.run_config = merged
        return verdict
    if plan is None:
        raise ValueError("check_startable needs a plan, a plan_id or a legacy body")
    doc = _dict(plan)
    return _verdict(doc, private or {}, None, [], prefix, library_doc, legacy=bool(doc.get("legacy")), strict=True)


def load_private(plan_dir: Path) -> Dict[str, Any]:
    path = Path(plan_dir) / "private.json"
    return json.loads(path.read_text()) if path.is_file() else {}
