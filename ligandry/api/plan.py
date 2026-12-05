"""The Plan, the ledger, the per-molecule audit, what-if, rules preview, the audit stream, Policies, Home, the Record and
the Receipts (API_CONTRACT section 7; UX_SPEC 4.6, 5.5 to 5.7, 6.8).

The Plan is the single authority on validity (L11): every endpoint here is a view over what `ligandry.plan` computed.
`POST /api/plan` computes a Plan from a draft and starts the per-molecule audit as a job; the Plan is immutable in its
inputs (`plan_hash`) and the audit fills in, so `GET /api/plan/{id}` re-reads the stored draft while the audit runs and
answers the same `plan_id` with the current audit state.
"""

from __future__ import annotations

import json
import random
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Tuple, Union

from fastapi import APIRouter, Header, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ValidationError

from .. import poses as pose_layer
from .. import record as record_module
from ..engines import REGISTRY, Ligand
from ..paths import get_home
from ..plan import copy as plan_copy, gate
from ..plan.audit import read_audit, start_audit
from ..plan.ledger_filter import applied_filter, ledger_filter
from ..plan.limits import engine_limits
from ..plan.models import (AuditOut, Draft, LedgerPage, LedgerRow, OkOut, Plan, PlanRequest, PoliciesOut, PolicyDoc,
                           ReceiptDoc, ReceiptsPage, RecordIntegrity, RecordNotesIn, RecordOut, RecordVerifyOut, RulePreviewOut,
                           RulePreviewRequest, WhatIfOut, WhatIfRequest)
from ..plan.plan import PlanContext, compute_plan
from ..plan.policies import ANSWERS, FORBIDDEN_CLASSES, Policy, PolicyStore, slug
from ..plan.store import DraftStore, NotFound, PlanStore, data_dir
from ..prep.ligands import prepare_ligands
from ..prep.meeko_worker import DEFAULT_FLEXIBILITY, RULE_SETTING, effective_flexibility, safe_name
from ..prep.tools import PrepError
from . import answers, capabilities, jobs, serverpaths
from .drafts import reject_non_finite
from .errors import LigandryError, Subject, validation_error
from .jobs import (EndEvent, JobEvent, JobFinishedEvent, JobLogEvent, JobProgressEvent, JobRef, JobStartedEvent, ResetEvent, decode_cursor,
                   encode_cursor)

router = APIRouter(prefix="/api", tags=["plan"])
LEDGER_STATUSES = ("all", "needs_you", "rigid", "frozen_by_you", "flags", "failed")
# What a ledger row sorts by; None when the row has no such figure yet (not audited, outside the sample, preparation failed).
SORTABLE = {"name": lambda r: r["name"].lower(), "free": lambda r: r.get("free"), "rdkit_strict": lambda r: r.get("rdkit_strict"),
            "atoms": lambda r: r.get("atoms"), "prep_seconds": lambda r: (r.get("prep") or {}).get("seconds")}


def sort_ledger(rows: List[Dict[str, Any]], sort: str) -> List[Dict[str, Any]]:
    """`sort` is a key of `SORTABLE`, with `-` in front for descending. The rows that have no figure for a numeric key come after the
    rows that have one in both directions (a descending sort that put them first buried the highest counts behind them), in the order the
    ledger holds them; ties keep that order too."""
    key, descending = sort.lstrip("-"), sort.startswith("-")
    value = SORTABLE[key]
    if key == "name":
        return sorted(rows, key=value, reverse=descending)
    return sorted((r for r in rows if value(r) is not None), key=value, reverse=descending) + [r for r in rows if value(r) is None]


WHATIF_CLASSES =(("polar_h", "polar_h_rotors", "OH and NH hydrogens (polar-H)"), ("symmetric_top", "symmetric_tops", "Symmetric groups"),
                  ("ester", "esters", "Esters"))


# ---- stores and context ---------------------------------------------------------------------------------------------------
def plans() -> PlanStore:
    return PlanStore(data_dir())


def drafts() -> DraftStore:
    return DraftStore(data_dir())


def context(wait: bool = False, start_jobs: bool = True) -> PlanContext:
    return PlanContext(prefix=get_home(), data_dir=data_dir(), wait=wait, start_jobs=start_jobs, on_audit_finished=refresh_plan)


def _not_found(kind: str, ident: str, what: str) -> LigandryError:
    return LigandryError(404, "E_NOT_FOUND", f"That {what} does not exist.", cause=f"No {what} has the id '{ident}'.",
                         effect="Nothing was changed.", subject=Subject(kind=kind, id=ident))


def _load(plan_id: str) -> Dict[str, Any]:
    try:
        return plans().load(plan_id)
    except NotFound:
        raise _not_found("plan", plan_id, "plan")


def _draft_model(doc: Dict[str, Any]) -> Draft:
    try:
        return Draft(**{k: v for k, v in doc.items() if k in Draft.model_fields})
    except ValidationError as exc:
        error = validation_error(exc.errors(), title="The draft is not valid.")
        raise LigandryError(422, error.code, error.title, cause=error.cause, effect=error.effect, raw=error.raw,
                            fields=[f.model_dump() for f in error.fields or []])


def _store_plan(plan: Plan, ledger: List[Dict[str, Any]], private: Dict[str, Any], draft: Draft,
                draft_id: Optional[str], draft_etag: Optional[str] = None) -> Dict[str, Any]:
    doc = plan.model_dump()
    plans().save(doc, ledger, draft.model_dump(), private)
    if draft_id:
        try:
            drafts().set_plan_link(draft_id, plan.plan_id, plan.plan_hash, draft_etag)
        except NotFound:
            pass
    return doc


def refresh_plan(plan_id: str) -> Optional[Dict[str, Any]]:
    """Recompute the stored plan from its stored draft without starting jobs; stored again when its inputs still hash
    the same (the audit filled in), left alone otherwise (an input changed: the Start gate reports it)."""
    store = plans()
    try:
        current = store.load(plan_id)
    except NotFound:
        return None
    draft_doc = store.draft(plan_id)
    if draft_doc is None:
        return current
    try:
        draft = Draft(**{k: v for k, v in draft_doc.items() if k in Draft.model_fields})
        ctx = context(wait=False, start_jobs=False)
        ctx.legacy = bool(current.get("legacy"))
        plan, ledger, private = compute_plan(draft, ctx)
    except Exception:                                              # noqa: BLE001  the stored document stays the truth
        return current
    if plan.plan_hash != current.get("plan_hash"):
        return current
    doc = plan.model_dump()
    store.save(doc, ledger, draft_doc, private)
    return doc


gate.refresher = refresh_plan


# ---- POST /api/plan, GET /api/plan/{id} ----------------------------------------------------------------------------------
@router.post("/plan", response_model=Plan,
             responses=answers.errors(403, 404, 422, s403="`E_SERVER_PATHS_OFF`: the draft names a file by its path (`target.path`, `molecules.ligands[].path`) "
                                                           "and Settings, Advanced does not allow server paths; nothing was read."))
def post_plan(body: PlanRequest) -> Dict[str, Any]:
    """Compute the Plan of a draft (by id, or inline for the CLI and tests). Set-level work answers within the request;
    the per-molecule audit is a job attached to the Plan (`flexibility.audit`, `GET /api/plan/{id}/events`). A draft that
    names a file by its path is refused with 403 `E_SERVER_PATHS_OFF` while server paths are off (SEC-8). With `preview: true`
    (what Compare in the settings asks) nothing is stored and no job starts."""
    draft_etag = None
    if body.draft_id:
        try:
            doc, draft_etag = drafts().get(body.draft_id)
        except NotFound:
            raise _not_found("draft", body.draft_id, "draft")
        draft = _draft_model(doc)
        draft.id = body.draft_id
    elif body.draft is not None:
        draft = body.draft
        reject_non_finite(draft.model_dump())              # NaN and Infinity are not numbers of a box, a timeout or a parameter; 422 before anything is computed
    else:
        raise LigandryError(422, "E_VALIDATION", "Give `draft_id` or an inline `draft`.", effect="Nothing was computed.", severity="invalid")
    serverpaths.require_for_draft(draft)                  # SEC-8: the planner reads `target.path` and `molecules.ligands[].path`
    if body.preview:
        # A Compare asks what a setting would cost, not for a Plan to start: no job runs, nothing is stored and no draft is linked, so
        # the answer's `plan_id` names nothing (GET /api/plan/{id} is 404) and it can never be started. Audit facts already known for
        # the same molecules are read as usual; an audit that would have to run says `pending` and the estimates say what they lack.
        plan, _ledger, _private = compute_plan(draft, context(wait=False, start_jobs=False))
        return plan.model_dump()
    plan, ledger, private = compute_plan(draft, context(wait=body.wait))
    return _store_plan(plan, ledger, private, draft, body.draft_id, draft_etag)


@router.get("/plan/{plan_id}", response_model=Plan)
def get_plan(plan_id: str) -> Dict[str, Any]:
    """The Plan with the audit's current state (re-read from the stored draft while the audit runs)."""
    doc = _load(plan_id)
    if (doc.get("audit") or {}).get("status") in ("running", "pending"):
        doc = refresh_plan(plan_id) or doc
    return doc


# ---- the ledger ------------------------------------------------------------------------------------------------------------
def _row_matches(row: Dict[str, Any], status: str, engine: Optional[str]) -> bool:
    cells = row.get("engines") or {}
    chosen = {engine: cells[engine]} if engine and engine in cells else cells
    if status == "needs_you":
        return any(c.get("status") == "needs_you" for c in chosen.values())
    if status == "rigid":
        return (row.get("flex") or {}).get("mode") == "rigid" or any(c.get("status") == "rigid_body" for c in chosen.values())
    if status == "frozen_by_you":
        return bool((row.get("flex") or {}).get("frozen_by_user"))
    if status == "flags":
        return bool(row.get("flags"))
    if status == "failed":
        return row.get("state") == "failed" or any(c.get("status") == "failed" for c in chosen.values())
    return True


@router.get("/plan/{plan_id}/ligands", response_model=LedgerPage)
def plan_ligands(plan_id: str, status: str = Query("all"), engine: Optional[str] = Query(None), cursor: Optional[str] = None,
                 limit: int = Query(200, ge=1, le=1000), sort: str = Query("name"), q: Optional[str] = Query(None),
                 filter: Optional[str] = Query(None, description="Counts to keep, API_CONTRACT 1.4: `free:3..4`, `atoms<=60;free>=5` over free, rdkit_strict, atoms, heavy_atoms, torsdof")) -> LedgerPage:
    """The ledger (UX_SPEC 5.5): one status cell per selected engine, cursor-paged."""
    if status not in LEDGER_STATUSES:
        raise LigandryError(422, "E_VALIDATION", f"`status` is one of {', '.join(LEDGER_STATUSES)}.", severity="invalid")
    key = sort.lstrip("-")
    if key not in SORTABLE:
        raise LigandryError(422, "E_VALIDATION", f"`sort` is one of {', '.join(SORTABLE)} (prefix `-` for descending).", severity="invalid")
    try:
        counts_ok = ledger_filter(filter)
    except ValueError as exc:
        raise LigandryError(422, "E_VALIDATION", str(exc), severity="invalid") from None
    _load(plan_id)
    rows = plans().ledger(plan_id)
    needle = (q or "").lower()
    rows = [r for r in rows if _row_matches(r, status, engine) and (not needle or needle in r["name"].lower()) and counts_ok(r)]
    rows = sort_ledger(rows, sort)
    clauses = applied_filter(filter)
    view = f"sort={sort};status={status};engine={engine or ''};q={q or ''}" + (f";filter={clauses}" if clauses else "")
    offset = decode_cursor(cursor, view)
    page = rows[offset:offset + limit]
    after = offset + limit
    return LedgerPage(rows=[LedgerRow(**r) for r in page], next_cursor=encode_cursor(after, view) if after < len(rows) else None,
                      total=len(rows), total_is_estimate=False,
                      applied={"sort": sort, "filter": f"status={status}" + (f";engine={engine}" if engine else "") + (f";{clauses}" if clauses else ""), "q": q or ""})


def _row(plan_id: str, name: str) -> Dict[str, Any]:
    row = next((r for r in plans().ledger(plan_id) if r["name"] == name), None)
    if row is None:
        raise LigandryError(404, "E_NOT_FOUND", "That molecule is not in this plan.", cause=f"No molecule named '{name}' is selected.",
                            effect="Nothing was changed.", subject=Subject(kind="ligand", id=name))
    return row


def _ligand_of(private: Dict[str, Any], name: str) -> Optional[Ligand]:
    for l in private.get("ligands") or []:
        if l["name"] == name:
            return Ligand(name, l.get("smiles"), Path(l["path"]) if l.get("path") else None,
                          files={f: Path(p) for f, p in (l.get("files") or {}).items()}, sequence=l.get("sequence"))
    return None


@router.get("/plan/{plan_id}/ligands/{name}/audit", response_model=AuditOut, responses={202: {"model": JobRef}})
def ligand_audit(plan_id: str, name: str, drawing: int = Query(1)):
    """The full FlexAudit of one molecule (API_CONTRACT 2.7) with its drawing; 202 with a job while it is audited on demand."""
    doc = _load(plan_id)
    row = _row(plan_id, name)
    private = plans().private(plan_id)
    audit = read_audit(Path(private["ligand_dir"]), name) if private.get("ligand_dir") else None
    if audit is None and row.get("state") == "failed":
        audit = {"schema": 1, "ligand": name, "safe_name": safe_name(name), "counts": {}, "bonds": [], "flags": ["PREP_FAILED"], "drawing": None,
                 "prep": {"seconds": (row.get("prep") or {}).get("seconds"), "worker": None, "warnings": [], "ok": False,
                          "error": (row.get("prep") or {}).get("error")}}
    if audit is None:
        lig = _ligand_of(private, name)
        if lig is None or not private.get("needs_audit", True):
            raise LigandryError(404, "E_NOT_FOUND", "This molecule has no audit.", cause="No engine in this plan reads a prepared file." if lig else
                                f"No molecule named '{name}' is selected.", subject=Subject(kind="ligand", id=name))
        job = start_audit(f"{plan_id}:{safe_name(name)}", [lig], Path(private["ligand_dir"]), get_home(), private["flexibility"],
                          private.get("overrides") or {}, private.get("seed", 42), private.get("optimize", True), plan_id=plan_id,
                          on_finished=lambda: refresh_plan(plan_id))
        from fastapi.responses import JSONResponse
        return JSONResponse(jobs.ref_of(job.job).model_dump(), status_code=202)
    out = dict(audit)
    if not drawing:
        out.pop("drawing", None)
    out["row"] = row
    out["reasons"] = {k: {"title": v[0], "text": v[1], "change": v[2]} for k, v in plan_copy.REASONS.items()}
    out["limits"] = {ep["id"]: _limit_cell(ep, audit) for ep in doc.get("engines", []) if ep.get("limits")}
    out["engines"] = {ep["id"]: {"honours": ep.get("honours"), "reads_file": ep.get("reads_file"), "basis": ep.get("count_basis"),
                                 "detail": (row.get("engines") or {}).get(ep["id"], {}).get("text", "")} for ep in doc.get("engines", [])}
    return AuditOut(**{**out, "schema": out.get("schema", 1), "ligand": name, "safe_name": out.get("safe_name") or safe_name(name)})


def _limit_cell(ep: Dict[str, Any], audit: Dict[str, Any]) -> Dict[str, Any]:
    counts = audit.get("counts") or {}
    limits = ep.get("limits") or {}
    free, atoms, types = counts.get("free"), counts.get("atoms"), counts.get("atom_types")
    ok = None
    if free is not None and limits.get("max_torsions") is not None:
        ok = free <= limits["max_torsions"] and (atoms is None or limits.get("max_atoms") is None or atoms <= limits["max_atoms"]) and \
            (types is None or not limits.get("max_atom_types") or types <= limits["max_atom_types"])
    return {"free": free, "max_torsions": limits.get("max_torsions"), "atoms": atoms, "max_atoms": limits.get("max_atoms"),
            "atom_types": types, "max_atom_types": limits.get("max_atom_types"), "ok": ok, "flexres_torsions": 0}


# ---- what-if and rules preview (the worker on the cached starting conformer, dry run) -------------------------------------
def _dry_run(ligands: List[Ligand], flexibility: Dict[str, Any], overrides: Dict[str, Dict[str, Any]], seed: int, optimize: bool):
    with tempfile.TemporaryDirectory(prefix="ligandry-whatif-") as tmp:
        try:
            return prepare_ligands(ligands, Path(tmp), get_home(), ("pdbqt",), seed=seed, optimize=optimize, flexibility=flexibility,
                                   overrides=overrides, reuse=False, dry_run=True, workers=1)
        except PrepError as exc:
            raise LigandryError(503, "E_WORKER_UNAVAILABLE", "The preparation worker is not available.", cause=str(exc),
                                effect="Nothing was computed.", fixes=[])
        except ValueError as exc:
            raise LigandryError(422, "E_VALIDATION", "The flexibility change is not valid.", cause=str(exc), severity="invalid")


def _bond_key(b: Dict[str, Any]) -> tuple:
    return (b["a"], b["b"])


def _suggestions(audit: Dict[str, Any], limits: Dict[str, Dict[str, Any]], engines_over: Dict[str, int]) -> List[Dict[str, Any]]:
    """The assistant's ordered proposals from the current audit: named classes, then bonds moving at most 3 heavy atoms,
    then side-chain bonds by moved atoms; never backbone (UX_SPEC 5.7). Each is a diff; nothing is applied here."""
    bonds = audit.get("bonds") or []
    free = int((audit.get("counts") or {}).get("free") or 0)
    out: List[Dict[str, Any]] = []
    order = 0
    for cls, setting, label in WHATIF_CLASSES:
        n = sum(1 for b in bonds if b.get("state") == "free" and b.get("reason") == cls)
        order += 1
        after = free - n
        out.append({"order": order, "rule": {"kind": "named", "rule": cls if cls != "symmetric_top" else "symmetric_tops"}, "label": label,
                    "delta_free": -n, "free_after": after, "fits": {eid: (lim.get("max_torsions") is None or after <= lim["max_torsions"]) for eid, lim in limits.items()},
                    "applies": n > 0, "backbone": False})
    small = sorted((b for b in bonds if b.get("state") == "free" and b.get("reason") == "skeleton" and not b.get("backbone")
                    and b.get("moves_heavy_atoms") is not None and b["moves_heavy_atoms"] <= 3), key=lambda b: (b["moves_heavy_atoms"], b["a"]))
    if small:
        order += 1
        after = free - len(small)
        out.append({"order": order, "rule": {"kind": "pairs", "pairs": [[b["a"], b["b"]] for b in small]}, "label": "Side-chain bonds that move up to 3 atoms",
                    "delta_free": -len(small), "free_after": after, "fits": {eid: (lim.get("max_torsions") is None or after <= lim["max_torsions"]) for eid, lim in limits.items()},
                    "applies": True, "backbone": False})
    side = sorted((b for b in bonds if b.get("state") == "free" and b.get("reason") == "skeleton" and not b.get("backbone")
                   and b.get("moves_heavy_atoms") is not None and b["moves_heavy_atoms"] > 3), key=lambda b: (b["moves_heavy_atoms"], b["a"]))
    for b in side[:10]:
        order += 1
        out.append({"order": order, "rule": {"kind": "pair", "a": b["a"], "b": b["b"]}, "label": f"Freeze {b['atoms']} (moves {b['moves_heavy_atoms']} atoms)",
                    "delta_free": -1, "free_after": free - 1, "fits": {eid: (lim.get("max_torsions") is None or free - 1 <= lim["max_torsions"]) for eid, lim in limits.items()},
                    "applies": True, "backbone": False})
    return out


@router.post("/plan/{plan_id}/ligands/{name}/whatif", response_model=WhatIfOut)
def whatif(plan_id: str, name: str, body: WhatIfRequest) -> WhatIfOut:
    """The effect of a change before applying it: the worker re-audits this molecule with the changed options (dry run)."""
    doc = _load(plan_id)
    _row(plan_id, name)
    private = plans().private(plan_id)
    before = read_audit(Path(private["ligand_dir"]), name) if private.get("ligand_dir") else None
    lig = _ligand_of(private, name)
    if before is None or lig is None:
        raise LigandryError(404, "E_NOT_FOUND", "This molecule has no audit yet.", cause="Open its audit first; it is prepared on demand.",
                            subject=Subject(kind="ligand", id=name))
    changes = dict(body.changes or body.flexibility or {})
    override = dict((private.get("overrides") or {}).get(name) or {})
    override.update({k: v for k, v in changes.items() if k in DEFAULT_FLEXIBILITY})
    freeze = list(override.get("freeze") or [])
    for rule in body.freeze:
        if rule.get("kind") == "named" and rule.get("rule"):
            setting = RULE_SETTING.get(rule["rule"]) or RULE_SETTING.get({"symmetric_tops": "symmetric_top", "polar_h": "polar_h", "esters": "ester"}.get(rule["rule"], ""))
            if setting:
                override[setting] = "frozen"
        elif rule.get("kind") == "smarts" or "smarts" in rule:
            freeze.append({"smarts": rule["smarts"]})
        elif rule.get("kind") == "pairs":
            freeze.extend({"atoms": [int(a), int(b)]} for a, b in rule.get("pairs", []))
        else:
            a, b = rule.get("atoms") or (rule.get("a"), rule.get("b"))
            freeze.append({"atoms": [int(a), int(b)]})
    for pair in body.unfreeze:
        a, b = sorted((int(pair["a"]), int(pair["b"])))
        freeze = [f for f in freeze if "atoms" not in f or sorted(f["atoms"]) != [a, b]]
    if freeze:
        override["freeze"] = freeze
    try:
        effective_flexibility(private["flexibility"], override)
    except ValueError as exc:
        raise LigandryError(422, "E_VALIDATION", "The flexibility change is not valid.", cause=str(exc), severity="invalid")
    t0 = time.monotonic()
    result = _dry_run([lig], private["flexibility"], {name: override}, private.get("seed", 42), private.get("optimize", True))
    error = result.errors.get(name)
    after = result.audits.get(name)
    limits = {ep["id"]: ep["limits"] for ep in doc.get("engines", []) if ep.get("limits") and ep.get("reads_file") != "smiles"}
    if after is None:
        return WhatIfOut(ligand=name, before=before.get("counts") or {}, after={}, delta_free=0, error=error or "the worker returned no audit",
                         fits={eid: {"before": None, "after": None, "free_after": 0, "max": lim.get("max_torsions")} for eid, lim in limits.items()},
                         suggestions=_suggestions(before, limits, {}), seconds=round(time.monotonic() - t0, 3), limits=limits)
    bc, ac = before.get("counts") or {}, after.get("counts") or {}
    before_bonds = {_bond_key(b): b for b in before.get("bonds") or []}
    affected = []
    for b in after.get("bonds") or []:
        old = before_bonds.get(_bond_key(b))
        if old is not None and old.get("state") != b.get("state"):
            affected.append({"a": b["a"], "b": b["b"], "atoms": b["atoms"], "from": old["state"], "to": b["state"], "reason": b.get("reason")})
    fits = {}
    not_enough = None
    for eid, lim in limits.items():
        maximum = lim.get("max_torsions")
        fits[eid] = {"before": None if maximum is None else bc.get("free", 0) <= maximum, "after": None if maximum is None else ac.get("free", 0) <= maximum,
                     "free_after": ac.get("free", 0), "max": maximum}
        if maximum is not None and ac.get("free", 0) > maximum and not_enough is None:
            not_enough = {"engine": eid, "still_over_by": ac["free"] - maximum, "next_class": "bonds that move at most 3 heavy atoms"}
    penalty_after = (after.get("penalty_kcal") or {}).get("total", 0.0)
    penalty_before = (before.get("penalty_kcal") or {}).get("total", 0.0)
    return WhatIfOut(ligand=name, before=bc, after=ac, delta_free=int(ac.get("free", 0)) - int(bc.get("free", 0)), bonds_affected=affected,
                     fits=fits, penalty_kcal_after=penalty_after, penalty_delta_kcal=round(penalty_after - penalty_before, 2),
                     flags_after=list(after.get("flags") or []), suggestions=_suggestions(before, limits, {}), not_enough=not_enough,
                     seconds=round(time.monotonic() - t0, 3), limits=limits, error=error)


@router.post("/plan/rules/preview", response_model=RulePreviewOut)
def rules_preview(body: RulePreviewRequest) -> RulePreviewOut:
    """Match counts for a rule across the set before it is applied (UX_SPEC 5.4): `matches nothing` is `noop_molecules`,
    an unparsable SMARTS is a 200 with `valid_smarts: false` so the page shows it inline."""
    if not body.plan_id:
        raise LigandryError(422, "E_VALIDATION", "Give `plan_id`.", severity="invalid")
    doc = _load(body.plan_id)
    private = plans().private(body.plan_id)
    ledger = plans().ledger(body.plan_id)
    audited = [r["name"] for r in ledger if r.get("audited") and r.get("state") == "audited"]
    sampled = len(audited) > body.sample
    names = sorted(random.Random(7).sample(audited, body.sample)) if sampled else audited
    rule = dict(body.rule)
    kind = rule.get("kind") or ("smarts" if "smarts" in rule else "option" if "option" in rule else None)
    changes: Dict[str, Any] = {}
    if kind == "named":
        setting = RULE_SETTING.get(rule.get("rule"), None) or {"symmetric_tops": "symmetric_tops", "polar_h": "polar_h_rotors", "esters": "esters"}.get(rule.get("rule"))
        if setting is None:
            raise LigandryError(422, "E_VALIDATION", f"Unknown named rule {rule.get('rule')!r}.", severity="invalid")
        changes[setting] = "frozen"
    elif kind == "smarts":
        changes["freeze"] = list(private["flexibility"].get("freeze") or []) + [{"smarts": str(rule.get("smarts", ""))}]
    elif kind == "option":
        changes[rule["option"]] = rule.get("value")
    else:
        raise LigandryError(422, "E_VALIDATION", "A rule is named, a SMARTS or an option.", severity="invalid")
    try:
        flex = effective_flexibility(private["flexibility"], changes)
    except ValueError as exc:
        return RulePreviewOut(matches={"bonds": 0, "molecules": 0}, free_delta={"total": 0, "by_molecule_min": 0, "by_molecule_max": 0},
                              valid_smarts=False, error=str(exc), molecules=len(names), sampled=sampled, seed=7 if sampled else None)
    ligands = [l for l in (_ligand_of(private, n) for n in names) if l is not None]
    t0 = time.monotonic()
    if not ligands:
        return RulePreviewOut(matches={"bonds": 0, "molecules": 0}, free_delta={"total": 0, "by_molecule_min": 0, "by_molecule_max": 0},
                              molecules=0, sampled=False, seconds=0.0, text="No audited molecule to preview on yet.")
    result = _dry_run(ligands, flex, {k: v for k, v in (private.get("overrides") or {}).items() if k in names}, private.get("seed", 42),
                      private.get("optimize", True))
    if any(code == "INVALID_SMARTS" for code in result.codes.values()):
        bad = next(n for n, code in result.codes.items() if code == "INVALID_SMARTS")
        return RulePreviewOut(matches={"bonds": 0, "molecules": 0}, free_delta={"total": 0, "by_molecule_min": 0, "by_molecule_max": 0},
                              valid_smarts=False, error=result.errors[bad], molecules=len(ligands), sampled=sampled, seconds=round(time.monotonic() - t0, 3))
    limits = {ep["id"]: (ep.get("limits") or {}).get("max_torsions") for ep in doc.get("engines", []) if ep.get("limits") and ep.get("reads_file") != "smiles"}
    deltas, bonds_changed, noop = [], 0, 0
    over_before = {eid: 0 for eid in limits}
    over_after = {eid: 0 for eid in limits}
    sample_rows = []
    for name in names:
        before = read_audit(Path(private["ligand_dir"]), name)
        after = result.audits.get(name)
        if before is None or after is None:
            continue
        b_free, a_free = int((before.get("counts") or {}).get("free", 0)), int((after.get("counts") or {}).get("free", 0))
        changed = sum(1 for b in after.get("bonds") or [] if b.get("state") == "frozen"
                      and next((o for o in before.get("bonds") or [] if _bond_key(o) == _bond_key(b)), {}).get("state") == "free")
        bonds_changed += changed
        if a_free == b_free:
            noop += 1
        deltas.append(a_free - b_free)
        for eid, maximum in limits.items():
            if maximum is not None:
                over_before[eid] += int(b_free > maximum)
                over_after[eid] += int(a_free > maximum)
        if len(sample_rows) < 20:
            sample_rows.append({"name": name, "delta_free": a_free - b_free})
    molecules_changed = sum(1 for d in deltas if d != 0)
    text = (f"Releasing: +{sum(deltas)} free bonds" if sum(deltas) > 0 else f"Freezing: {-sum(deltas)} free bonds") + \
           f" in {molecules_changed} of {len(deltas)} molecules" + (f"; matches nothing in {noop} molecules" if noop else "")
    return RulePreviewOut(matches={"bonds": bonds_changed, "molecules": molecules_changed}, noop_molecules=noop,
                          free_delta={"total": sum(deltas), "by_molecule_min": min(deltas) if deltas else 0, "by_molecule_max": max(deltas) if deltas else 0},
                          over_limit_change={eid: {"before": over_before[eid], "after": over_after[eid]} for eid in limits}, sample=sample_rows,
                          valid_smarts=True, seconds=round(time.monotonic() - t0, 3), molecules=len(deltas), sampled=sampled,
                          seed=7 if sampled else None, failures=len(result.errors), text=text)


# ---- the audit stream ------------------------------------------------------------------------------------------------------
class PlanAuditStartedEvent(JobEvent):
    """`plan.audit.started` (contract 11.3): how many molecules, and whether all of them or a stratified sample."""
    type: Literal["plan.audit.started"]
    plan_id: Optional[str] = None
    of: int
    method: Literal["full", "stratified_sample"]
    seed: Optional[int] = Field(None, description="the sample's seed; null for a full audit")


class PlanAuditLigandEvent(JobEvent):
    """`plan.audit.ligand`: one molecule was prepared and counted (or failed, with the reason in `error`)."""
    type: Literal["plan.audit.ligand"]
    plan_id: Optional[str] = None
    name: str
    ok: bool
    free_bonds: Optional[int] = Field(None, description="BRANCH lines parsed back from the written file; null when preparation failed")
    flags: List[str] = Field(default_factory=list, description="audit flag codes (`RIGID_BODY`, `PREP_FAILED`, ...)")
    prep_seconds: Optional[float] = None
    error: Optional[str] = None
    code: Optional[str] = Field(None, description="the stable code of the failure, when there is one")
    decisions_opened: List[str] = Field(default_factory=list)


class PlanAuditFinishedEvent(JobEvent):
    """`plan.audit.finished`: the audit is done and the Plan was refreshed; `can_start` is the Plan's own verdict."""
    type: Literal["plan.audit.finished"]
    plan_id: Optional[str] = None
    audited: int
    of: int
    flags_by_code: Dict[str, int] = Field(default_factory=dict)
    decisions_opened: int
    can_start: bool
    seconds: float


PlanStreamEvent = Union[JobStartedEvent, JobProgressEvent, JobLogEvent, JobFinishedEvent, ResetEvent, EndEvent, PlanAuditStartedEvent,
                        PlanAuditLigandEvent, PlanAuditFinishedEvent]


@router.get("/plan/{plan_id}/events", response_class=StreamingResponse,
            responses={200: {"model": PlanStreamEvent, "content": {"text/event-stream": {}},
                             "description": "The audit job's stream, v2 framing (contract 1.6, 11.3): `id: <epoch>.<seq>`, `event:` names the type; "
                                            "resume with `Last-Event-ID` or `?after=&epoch=`; `reset` first when the position is gone; "
                                            "`: keepalive` every 15 s; `job.finished` then `end` close it. A plan with no audit job in this "
                                            "server process answers `end` alone."},
                       **answers.errors(404)})
async def plan_events(plan_id: str, last_event_id: Optional[str] = Header(None), after: Optional[int] = Query(None, ge=-1),
                      epoch: Optional[int] = Query(None)) -> StreamingResponse:
    """The audit job's stream (API_CONTRACT 7.8, 11.3): `plan.audit.started`, `plan.audit.ligand`, `job.progress`,
    `plan.audit.finished`, then `end`. Without an audit job (nothing to audit) the stream is `end` alone."""
    doc = _load(plan_id)
    job_id = (doc.get("audit") or {}).get("job_id")
    job = jobs.get(job_id) if job_id else None
    if job is None:
        async def gen():
            yield jobs._frame({"seq": 0, "epoch": jobs.EPOCH, "ts": time.time(), "scope": "job", "v": 1, "type": "end", "job_id": job_id or "",
                               "kind": "plan.audit", "plan_id": plan_id, "reason": "no audit job for this plan in this server process"}, kept=False)
        return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
    return await jobs.job_events(job.id, last_event_id, after, epoch)


# ---- Policies (API_CONTRACT 7.9) -------------------------------------------------------------------------------------------
class PolicyIn(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=80)
    class_: str = Field(alias="class")
    answer: str
    description: str = ""
    model_config = {"populate_by_name": True}


def _policy_store() -> PolicyStore:
    return PolicyStore(data_dir())


def _used_by(policy_id: str) -> List[Dict[str, str]]:
    try:
        from .runstate import store as run_store
        out = []
        for run in run_store().list_runs():
            record = run.get("record") or {}
            if any((p.get("policy") or {}).get("id") == policy_id for p in record.get("policies") or []):
                out.append({"run_id": run["id"], "name": run["name"]})
        return out
    except Exception:                                              # noqa: BLE001  no run store yet
        return []


def _policy_doc(policy: Policy) -> PolicyDoc:
    doc = policy.to_doc()
    doc["used_by"] = _used_by(policy.id)
    return PolicyDoc(**doc)


def _check_policy(body: PolicyIn, policy_id: str) -> Policy:
    if body.class_ in FORBIDDEN_CLASSES or body.class_ not in ANSWERS:
        raise LigandryError(422, "POLICY_CLASS", f"A Policy cannot answer '{body.class_}'.",
                            cause="A Policy may answer over_limit, supplied_pdbqt or engine_cannot_honour; the other Decisions have no safe pre-answer.",
                            effect="Nothing was saved.", severity="invalid")
    try:
        return Policy(id=policy_id, name=body.name, decision_class=body.class_, answer=body.answer, description=body.description)   # type: ignore[arg-type]
    except ValidationError as exc:
        error = validation_error(exc.errors(), title="The policy is not valid.")
        raise LigandryError(422, error.code, error.title, cause=error.cause, effect="Nothing was saved.", severity="invalid")


@router.get("/settings/policies", response_model=PoliciesOut)
def list_policies() -> PoliciesOut:
    return PoliciesOut(policies=[_policy_doc(p) for p in _policy_store().load().values()])


@router.post("/settings/policies", status_code=201, response_model=PolicyDoc)
def create_policy(body: PolicyIn) -> PolicyDoc:
    policy = _check_policy(body, body.id or slug(body.name))
    return _policy_doc(_policy_store().put(policy))


@router.put("/settings/policies/{policy_id}", response_model=PolicyDoc)
def update_policy(policy_id: str, body: PolicyIn) -> PolicyDoc:
    store = _policy_store()
    if policy_id not in store.load():
        raise _not_found("plan", policy_id, "policy")
    return _policy_doc(store.put(_check_policy(body, policy_id)))


@router.delete("/settings/policies/{policy_id}", response_model=OkOut)
def delete_policy(policy_id: str) -> OkOut:
    if not _policy_store().delete(policy_id):
        raise _not_found("plan", policy_id, "policy")
    return OkOut(ok=True)


# ---- Home (API_CONTRACT 7.10; UX_SPEC 2.5) ----------------------------------------------------------------------------------
class HomeOut(BaseModel):
    model_config = {"extra": "allow"}
    rule_id: int
    card: Dict[str, Any]
    attention: List[Dict[str, Any]] = Field(default_factory=list)
    attention_more: int = 0
    computer: Dict[str, Any] = Field(default_factory=dict)
    recent: List[Dict[str, Any]] = Field(default_factory=list)
    drafts: List[Dict[str, Any]] = Field(default_factory=list)
    engines: List[Dict[str, Any]] = Field(default_factory=list)
    bridge: Optional[Dict[str, Any]] = None


def _fix(id_: str, label: str, to: str) -> Dict[str, Any]:
    return {"id": id_, "label": label, "kind": "navigate", "to": to}


@router.get("/home", response_model=HomeOut)
def home() -> HomeOut:
    """The next best action, computed here so the page renders `rule_id` and never a rule of its own (AC-HOME-03).
    Rules 1 and 2 (an interrupted or running install) need the installer journal of the install module; until it is
    read here they cannot fire, which the response says in `attention` when it matters."""
    prefix = get_home()
    engines = []
    for engine in REGISTRY.values():
        status = engine.detect(prefix)
        engines.append({"id": engine.id, "name": engine.name, "state": "ready" if status.installed else "not_installed"})
    runs: List[Dict[str, Any]] = []
    try:
        from .runstate import store as run_store
        runs = run_store().list_runs()
    except Exception:                                              # noqa: BLE001  no database yet
        runs = []
    draft_rows = []
    for summary in drafts().list():
        doc, _ = drafts().get(summary["id"])
        if doc.get("status", "draft") == "draft":
            draft_rows.append({"id": doc["id"], "name": doc.get("name", ""), "needs_you": int(doc.get("needs_you") or 0), "updated_at": doc.get("updated")})
    recent = [{"id": r["id"], "name": r["name"], "status": r["status"], "finished_at": None if not r.get("finished") else
               time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(r["finished"])), "flags": 0} for r in runs[:3]]
    running = next((r for r in runs if r["status"] in ("running", "queued")), None)
    interrupted = next((r for r in runs if r["status"] == "interrupted"), None)
    needy = next((d for d in draft_rows if d["needs_you"]), None)
    ready = [e for e in engines if e["state"] == "ready"]
    if running is not None:
        meta = running.get("meta") or {}
        done = sum(v.get("done", 0) for v in (meta.get("engines") or {}).values())
        total = meta.get("total") or 0
        rule, card = 3, {"title": f"{(meta.get('current_engine') or 'An engine')} is docking: {done} of {total}", "body": "Estimates are shown on the screen.",
                         "primary": _fix("open", "Open screen", f"/screens/{running['id']}"), "secondary": None, "values": {"done": done, "total": total}}
    elif interrupted is not None:
        done = sum(v.get("done", 0) for v in ((interrupted.get("meta") or {}).get("engines") or {}).values())
        rule, card = 4, {"title": "This screen stopped when Ligandry stopped", "body": f"Resume skips the {done} molecules that are finished.",
                         "primary": _fix("resume", "Resume", f"/screens/{interrupted['id']}"), "secondary": _fix("see", "See what is done", f"/screens/{interrupted['id']}/results"),
                         "values": {"done": done}}
    elif needy is not None:
        rule, card = 5, {"title": f"\"{needy['name']}\" needs {needy['needs_you']} decision{'s' if needy['needs_you'] != 1 else ''} before it can start", "body": "",
                         "primary": _fix("continue", "Continue the draft", f"/screens/new?draft={needy['id']}"), "secondary": None, "values": {"n": needy["needs_you"]}}
    elif not ready:
        rule, card = 6, {"title": "Set up Ligandry", "body": "Ligandry finds out what this computer can do and installs only what you choose.",
                         "primary": _fix("setup", "Set up Ligandry", "/setup"), "secondary": None, "values": {}}
    elif not runs:
        rule, card = 7, {"title": "Run the Example screen", "body": "A real screen on real engines against a real protein.",
                         "primary": _fix("example", "Run the Example screen", "/examples"), "secondary": _fix("own", "Start my own screen", "/screens/new"), "values": {}}
    else:
        rule, card = 8, {"title": "Start a new screen", "body": "", "primary": _fix("new", "New screen", "/screens/new"), "secondary": None, "values": {}}
    return HomeOut(rule_id=rule, card=card, attention=[], attention_more=0, computer={"line": "", "details_url": "/api/system"}, recent=recent,
                   drafts=draft_rows[:5], engines=[{"id": e["id"], "state": e["state"]} for e in engines], bridge=None)


# ---- the Record and the Receipts (API_CONTRACT 7.11, 7.12, 7.13) -------------------------------------------------------------
def _run(run_id: str) -> Dict[str, Any]:
    from .runstate import get_run
    return get_run(run_id)


def _results(run_id: str) -> List[Dict[str, Any]]:
    from .runstate import store as run_store
    return run_store().results(run_id)


def _record(run: Dict[str, Any]) -> Dict[str, Any]:
    """The run's Record, grown with what the run observed.

    Its hash is the one it was sealed with when the run finished (`runstore.finalize_record`); a read never replaces it. `integrity`
    compares it with the hash of the Record as the results and the run's meta make it now (`stored`, `recomputed`, `matches`), so what
    changed after the seal shows instead of becoming the new seal. A Record that was never hashed (a run from before records were
    hashed) is sealed here, by the first read, once. While the run is not over there is no hash and no verdict."""
    from .runstate import store as run_store
    record = run.get("record")
    if not record or record.get("sealed_by") != "ligandry.record.seal":
        record = record_module.seal(record.get("plan") if record and isinstance(record.get("plan"), dict) and record["plan"].get("plan_id") else None,
                                    run["id"], run.get("config") or {})
        if isinstance((run.get("record") or {}).get("notes"), dict):
            record["notes"] = run["record"]["notes"]
    stored = run.get("record_hash") or record.get("record_hash")
    record = record_module.finish({k: v for k, v in record.items() if k != "integrity"}, run, _results(run["id"]))
    recomputed = record.get("record_hash")
    if recomputed and not stored:
        run_store().set_record(run["id"], record, record_hash=recomputed)
        stored = recomputed
    if stored:
        record["record_hash"] = stored
    record["integrity"] = ({"stored": stored, "recomputed": recomputed, "matches": stored == recomputed} if stored and recomputed else None)
    return record


@router.get("/runs/{run_id}/record", response_model=RecordOut)
def get_record(run_id: str) -> Dict[str, Any]:
    return _record(_run(run_id))


@router.post("/runs/{run_id}/record/verify", response_model=RecordVerifyOut)
def verify_record(run_id: str) -> RecordVerifyOut:
    """'Verify: the protein file on disk still matches' (UX_SPEC 6.8), and the Record itself: its sealed hash against the hash of the Record
    as the stored results make it now (`record.matches` is null while the run is not over)."""
    run = _run(run_id)
    record = _record(run)
    import hashlib
    receptor = (record.get("inputs") or {}).get("receptor") or {}
    path = (run.get("config") or {}).get("receptor")
    sha_now = hashlib.sha256(Path(path).read_bytes()).hexdigest() if path and Path(path).is_file() else None
    library = (record.get("inputs") or {}).get("library") or {}
    lib_matches = None
    if library.get("id") and library.get("sha256"):
        try:
            from .libraries import _dir
            lib_matches = hashlib.sha256((_dir(library["id"]) / "library.json").read_bytes()).hexdigest() == library["sha256"]
        except Exception:                                          # noqa: BLE001  the set is gone
            lib_matches = False
    return RecordVerifyOut(receptor={"matches": bool(sha_now and receptor.get("sha256") == sha_now), "sha256_now": sha_now},
                           library={"matches": lib_matches}, record=RecordIntegrity(**(record.get("integrity") or {})))


@router.patch("/runs/{run_id}/record", response_model=RecordOut)
def patch_record(run_id: str, body: RecordNotesIn) -> Dict[str, Any]:
    """The notes only; everything else is sealed (409 `SEALED`)."""
    from .runstate import store as run_store
    run = _run(run_id)
    extra = [k for k in (body.model_extra or {}) if k != "notes"]
    if extra:
        raise LigandryError(409, "SEALED", "The Record is sealed; only its notes can change.", cause=f"The request changes {', '.join(extra)}.",
                            effect="Nothing was changed.", subject=Subject(kind="run", id=run_id))
    record = _record(run)
    notes = body.notes or {}
    record["notes"] = {"text": str(notes.get("text", record["notes"].get("text", ""))), "tags": list(notes.get("tags", record["notes"].get("tags", []))),
                       "updated_at": record_module._iso()}
    sealed = dict(run_store().get_run(run_id).get("record") or record)          # the notes are all that changes in what is stored: never the live reading
    sealed["notes"] = record["notes"]
    sealed.pop("integrity", None)
    run_store().set_record(run_id, sealed, record_hash=record.get("record_hash"))
    return record


@router.get("/runs/{run_id}/receipts", response_model=ReceiptsPage)
def receipts(run_id: str, verdict: Optional[str] = None, claim: Optional[str] = None, engine: Optional[str] = None,
             ligand: Optional[str] = None, cursor: Optional[str] = None, limit: int = Query(200, ge=1, le=1000)) -> ReceiptsPage:
    run = _run(run_id)
    record = _record(run)
    rows, summary = record_module.receipts_for(run, _results(run_id), record)
    rows = [r for r in rows if (not verdict or r["verdict"] == verdict) and (not claim or r["claim"] == claim)
            and (not engine or r["subject"]["engine"] == engine) and (not ligand or r["subject"]["ligand"] == ligand)]
    view = f"verdict={verdict or ''};claim={claim or ''};engine={engine or ''};ligand={ligand or ''}"
    offset = decode_cursor(cursor, view)
    page = rows[offset:offset + limit]
    after = offset + limit
    return ReceiptsPage(rows=[ReceiptDoc(**r) for r in page], next_cursor=encode_cursor(after, view) if after < len(rows) else None,
                        total=len(rows), total_is_estimate=False, applied={"sort": "claim", "filter": view, "q": ""}, summary=summary)


def audit_and_prepared_of_run(run_id: str, run: Dict[str, Any], ligand: str) -> Tuple[Optional[dict], Optional[str]]:
    """The audit file of one molecule of a run as the preparation wrote it, and the prepared PDBQT written beside it (the molecule
    the engine was handed), both from the run's own folder, else from where the plan it was started from kept its prepared files.
    (None, None) for a molecule that came as a PDBQT and was never audited; the text is None when the file is gone. Whether the file
    is the one the audit describes is checked where it is used (the audit holds its checksum)."""
    from .runstate import run_dir
    directories = [run_dir(run_id) / "prep" / "ligands"]
    if run.get("plan_id") and plans().exists(run["plan_id"]):
        private = plans().private(run["plan_id"])
        if private.get("ligand_dir"):
            directories.append(Path(private["ligand_dir"]))
    for directory in directories:
        audit = read_audit(directory, ligand)
        if audit is not None:
            path = Path(directory) / f"{safe_name(ligand)}.pdbqt"
            return audit, (path.read_text(errors="ignore") if path.is_file() else None)
    return None, None


def audit_of_run(run_id: str, run: Dict[str, Any], ligand: str) -> Optional[dict]:
    """The audit file of one molecule of a run as the preparation wrote it. None for a molecule that came as a PDBQT and was never audited."""
    return audit_and_prepared_of_run(run_id, run, ligand)[0]


@router.get("/runs/{run_id}/results/{ligand}/flex", response_model=AuditOut)
def flex_after_run(run_id: str, ligand: str, drawing: int = Query(1)) -> AuditOut:
    """The molecule's audit after the run with `engine_confirmed` and `frozen_verified` filled (API_CONTRACT 7.13)."""
    run = _run(run_id)
    rows = [r for r in _results(run_id) if r["ligand"] == ligand]
    names = set((run.get("meta") or {}).get("names", {}).values()) | {r["ligand"] for r in _results(run_id)}
    if ligand not in names and not rows:
        raise LigandryError(404, "E_NOT_FOUND", "That molecule is not in this screen.", cause=f"No molecule named '{ligand}' was docked here.",
                            subject=Subject(kind="ligand", id=ligand))
    from .runstate import prefix_dir, redact
    audit, prepared = audit_and_prepared_of_run(run_id, run, ligand)
    verdict = redact(pose_layer.frozen_verified(rows, audit, prefix_dir(), run.get("config"), prepared)) if audit is not None else None
    doc = record_module.flex_after_run(run, ligand, rows, audit, frozen_verified=verdict)
    if doc is None:
        raise LigandryError(404, "E_NOT_FOUND", "This molecule has no audit.", subject=Subject(kind="ligand", id=ligand))
    if not drawing:
        doc.pop("drawing", None)
    row = {"name": ligand, "safe_name": doc.get("safe_name") or safe_name(ligand), "source": (doc.get("source") or {}).get("kind", "supplied_pdbqt"),
           "free": (doc.get("counts") or {}).get("free"), "flags": list(doc.get("flags") or []), "audited": audit is not None,
           "state": "audited" if audit else "supplied"}
    return AuditOut(**{**doc, "schema": doc.get("schema", 1), "ligand": ligand, "safe_name": row["safe_name"], "row": LedgerRow(**row)})


capabilities.enable("plan_api", "flex_audit", "streaming_audit", "bond_freeze", "fixed_shape_mode", "receipts")
