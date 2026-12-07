"""Drafts: the wizard's server-side state (API_CONTRACT 7.1; UX_SPEC 2.8 "Draft autosave").

A draft is created lazily on the first edit, patched with a JSON merge patch under `If-Match` (412 with the current
document on a mismatch), read-only once its screen started (409 `STARTED`, FX-11), and the only way into the rigid
mode is an acknowledgement record beside it (422 `RIGID_ACK_REQUIRED`, I4, U3).
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Header, Query, Response
from pydantic import BaseModel, ValidationError

from ..plan.models import Draft, DraftPage, FlexibilityDraft, OkOut, RIGID_ACK_TEXT_VERSION, non_finite_numbers
from ..plan.plan import draft_hash
from ..plan.store import Conflict, DraftStore, NotFound, data_dir, etag_of, open_decision_count
from ..timestamps import iso_z, parse_iso
from . import answers, capabilities, serverpaths
from .errors import LigandryError, Subject, validation_error
from .jobs import decode_cursor, encode_cursor

router = APIRouter(prefix="/api/drafts", tags=["drafts"])
# Earlier versions stored these duplicate response fields alongside editable data.
DUPLICATE_RESPONSE_FIELDS = ("seeds_of_origin", "from_run", "receptor", "changes")
READ_ONLY = ("id", "created", "updated", "version", "etag", "draft_hash", "created_at", "updated_at", "plan", "needs_you", "status", "run_id")


def draft_flexibility(snapshot: Any) -> Dict[str, Any]:
    """Read editable choices from a saved run, excluding the observed audit."""
    if not isinstance(snapshot, dict):
        return {}
    options = {**(snapshot.get("options") or {}), **snapshot}
    return {key: value for key, value in options.items() if key in FlexibilityDraft.model_fields}


def store() -> DraftStore:
    return DraftStore(data_dir())


def _invalid(errors: List[Dict[str, Any]]) -> LigandryError:
    error = validation_error(errors, title="The draft is not valid.")
    return LigandryError(422, error.code, error.title, cause=error.cause, effect=error.effect, raw=error.raw,
                         fields=[f.model_dump() for f in error.fields or []])


def reject_non_finite(doc: Any) -> None:
    """422 when the draft a client sent holds NaN or Infinity anywhere (a box edge, a timeout, an engine parameter): they are not JSON, they would
    be written to the draft's file as the words `NaN` and `Infinity`, and a required number would read back as `null`."""
    paths = non_finite_numbers(doc)
    if paths:
        raise _invalid([{"loc": path, "msg": "a number must be finite, not NaN or Infinity", "type": "finite_number"} for path in paths[:20]])


def _validate(doc: Dict[str, Any]) -> Draft:
    reject_non_finite(doc)
    try:
        return Draft(**doc)
    except ValidationError as exc:
        raise _invalid(exc.errors())


def _ack_ok(draft: Draft) -> bool:
    ack = draft.flexibility.ack
    return bool(ack and ack.ack == "user" and ack.text_version == RIGID_ACK_TEXT_VERSION and ack.molecules >= 0)


SERVER_PATHS_DOC = ("`E_SERVER_PATHS_OFF`: the draft names a file by its path (`target.path`, `molecules.ligands[].path`) and Settings, "
                    "Advanced does not allow server paths; nothing was stored.")


def _check_rigid(draft: Draft) -> None:
    rigid = draft.flexibility.mode == "rigid" or any(o.mode == "rigid" for o in draft.flexibility.ligands.values()) \
        or any((o or {}).get("mode") == "rigid" for o in draft.flexibility.per_ligand.values())
    if rigid and not _ack_ok(draft):
        raise LigandryError(422, "RIGID_ACK_REQUIRED", "Docking rigid bodies needs your acknowledgement.",
                            cause="`flexibility.mode` is `rigid` (or a molecule's override is) and `acks` carries no "
                                  f"{{ack: 'user', at, molecules, text_version: '{RIGID_ACK_TEXT_VERSION}'}} record.",
                            effect="The draft was not changed.", severity="invalid")


def present(doc: Dict[str, Any], etag: str) -> Dict[str, Any]:
    """The stored document as the contract's `Draft`: the ETag and the hash travel in the body too. `needs_you` is computed
    here, never stored: the open Decisions of the Plan last computed for the draft (a draft keeps only its answers)."""
    draft = Draft(**{k: v for k, v in doc.items() if k in Draft.model_fields})
    out = draft.model_dump()
    out.update(id=doc["id"], created=doc.get("created"), updated=doc.get("updated"), created_at=iso_z(doc.get("created")),
               updated_at=iso_z(doc.get("updated")), version=doc.get("version", 0), etag=etag, draft_hash=draft_hash(draft),
               needs_you=open_decision_count(doc, data_dir()))
    return out


def _get(draft_id: str) -> tuple:
    try:
        return store().get(draft_id)
    except NotFound:
        raise LigandryError(404, "E_NOT_FOUND", "That draft does not exist.", cause=f"No draft has the id '{draft_id}'.",
                            effect="Nothing was changed.", subject=Subject(kind="draft", id=draft_id))


def _writable(doc: Dict[str, Any], draft_id: str) -> None:
    if doc.get("status") == "started":
        raise LigandryError(409, "STARTED", "This draft already started a screen and is read-only.",
                            cause="A started draft keeps the Plan its screen was sealed with (FX-11).",
                            effect="Nothing was changed. Duplicate the screen to change its settings.",
                            subject=Subject(kind="draft", id=draft_id))


def _release_the_stale_twins(editable: Dict[str, Any], body: Dict[str, Any]) -> Dict[str, Any]:
    """A few settings live twice in a draft, and `Draft` derives whichever twin is missing from the other: a merge patch that writes one of
    them must not meet the old value of the other, which would stand in the way (the second change of the radio, or a `null`, was ignored).
    The twin the patch does not name is dropped from the document it is merged into.

    - the remainder policy: `over_limit_remainder` (what the radio writes) and the answer `decisions.over_limit_remainder` (what the Plan reads);
    - the seed of the molecules' shapes: `molecules.shape_seed` (the contract's field) and `molecules.conformer.seed`.
    """
    decisions = body.get("decisions")
    writes_field = "over_limit_remainder" in body
    writes_answer = "decisions" in body and (decisions is None or (isinstance(decisions, dict) and "over_limit_remainder" in decisions))
    if writes_field and not writes_answer and isinstance(editable.get("decisions"), dict):
        editable["decisions"] = {k: v for k, v in editable["decisions"].items() if k != "over_limit_remainder"}
    elif writes_answer and not writes_field:
        editable.pop("over_limit_remainder", None)
    molecules = body.get("molecules")
    conformer = molecules.get("conformer") if isinstance(molecules, dict) else None
    if isinstance(conformer, dict) and "seed" in conformer and "shape_seed" not in molecules and isinstance(editable.get("molecules"), dict):
        editable["molecules"] = {k: v for k, v in editable["molecules"].items() if k != "shape_seed"}
    return editable


def _storable(draft: Draft, keep: Dict[str, Any]) -> Dict[str, Any]:
    doc = draft.model_dump()
    for twin in ("center", "size"):                 # the legacy aliases of `pocket.box` are accepted, never stored (a null box stays null)
        doc.get("pocket", {}).pop(twin, None)
    for key in READ_ONLY:
        if key in keep:
            doc[key] = keep[key]
        elif key in ("status",):
            doc[key] = doc.get(key) or "draft"
        else:
            doc.pop(key, None)
    return doc


@router.post("", status_code=201, response_model=Draft, responses=answers.errors(403, 422, s403=SERVER_PATHS_DOC))
def create_draft(body: Dict[str, Any], response: Response) -> Dict[str, Any]:
    """Create a draft from any subset of `Draft` (`{}` is allowed: the first edit creates it)."""
    draft = _validate({k: v for k, v in body.items() if k not in READ_ONLY})
    serverpaths.require_for_draft(draft)
    _check_rigid(draft)
    doc, etag = store().create(_storable(draft, {}))
    response.headers["ETag"] = etag
    return present(doc, etag)


@router.get("", response_model=DraftPage)
def list_drafts(status: Optional[str] = Query(None, pattern="^(draft|started)$"), cursor: Optional[str] = None,
                limit: int = Query(200, ge=1, le=1000), q: Optional[str] = None) -> DraftPage:
    """Drafts first, newest first (API_CONTRACT 7.1)."""
    view = f"status={status or ''};q={q or ''}"
    offset = decode_cursor(cursor, view)
    docs = []
    for summary in store().list():
        doc, etag = store().get(summary["id"])
        if status and doc.get("status", "draft") != status:
            continue
        if q and q.lower() not in (doc.get("name") or "").lower():
            continue
        docs.append(present(doc, etag))
    docs.sort(key=lambda d: (d.get("status") != "draft", -(_ts(d.get("updated_at")))))
    page = docs[offset:offset + limit]
    after = offset + limit
    return DraftPage(rows=page, next_cursor=encode_cursor(after, view) if after < len(docs) else None, total=len(docs),
                     total_is_estimate=False, applied={"sort": "-updated_at", "filter": view, "q": q or ""})


def _ts(value: Optional[str]) -> float:
    moment = parse_iso(value)                                              # any form a draft was stored or is sent in
    return moment.timestamp() if moment else 0.0


@router.get("/{draft_id}", response_model=Draft)
def get_draft(draft_id: str, response: Response) -> Dict[str, Any]:
    doc, etag = _get(draft_id)
    response.headers["ETag"] = etag
    return present(doc, etag)


def _precondition(draft_id: str, if_match: Optional[str], current: Dict[str, Any], etag: str) -> None:
    if if_match is None:
        raise LigandryError(412, "E_PRECONDITION", "This change needs the draft's ETag.",
                            cause="PATCH and PUT on a draft carry the `If-Match` header with the ETag of the version you read.",
                            effect="Nothing was changed.", subject=Subject(kind="draft", id=draft_id), current=present(current, etag))


def _write(draft_id: str, merged: Dict[str, Any], if_match: Optional[str], replace: bool, response: Response) -> Dict[str, Any]:
    current, etag = _get(draft_id)
    _writable(current, draft_id)
    _precondition(draft_id, if_match, current, etag)
    draft = _validate({k: v for k, v in merged.items() if k not in READ_ONLY})
    serverpaths.require_for_draft(draft)
    _check_rigid(draft)
    keep = {k: current[k] for k in READ_ONLY if k in current}
    doc = _storable(draft, keep)
    try:
        saved, new_etag = store().replace(draft_id, doc, if_match) if replace else store().replace(draft_id, doc, if_match)
    except Conflict:
        current, etag = _get(draft_id)
        raise LigandryError(412, "E_PRECONDITION", "This draft changed in another tab.",
                            cause="The ETag you sent is not the ETag of the stored draft.", effect="Nothing was changed.",
                            subject=Subject(kind="draft", id=draft_id), current=present(current, etag))
    response.headers["ETag"] = new_etag
    return present(saved, new_etag)


@router.patch("/{draft_id}", response_model=Draft, responses=answers.errors(403, 404, 409, 412, 422, s403=SERVER_PATHS_DOC,
                                                                          s409="`STARTED`: the draft started a screen and is read-only",
                                                                          s412="`E_PRECONDITION`: `If-Match` is missing or the draft changed; `current` is the stored document"))
def patch_draft(draft_id: str, body: Dict[str, Any], response: Response, if_match: Optional[str] = Header(None)) -> Dict[str, Any]:
    """JSON merge patch (RFC 7396) under `If-Match`; 412 with `current` on a mismatch; 409 `STARTED` once a screen exists."""
    from ..plan.store import merge_patch
    current, _ = _get(draft_id)
    editable = {k: v for k, v in current.items() if k not in DUPLICATE_RESPONSE_FIELDS}
    if current.get("from_run") and isinstance(current.get("flexibility"), dict):
        editable["flexibility"] = draft_flexibility(current["flexibility"])
    changes = {k: v for k, v in body.items() if k not in READ_ONLY}
    merged = merge_patch(_release_the_stale_twins(editable, changes), changes)
    return _write(draft_id, merged, if_match, False, response)


@router.put("/{draft_id}", response_model=Draft, responses=answers.errors(403, 404, 409, 412, 422, s403=SERVER_PATHS_DOC,
                                                                         s409="`STARTED`: the draft started a screen and is read-only",
                                                                         s412="`E_PRECONDITION`: `If-Match` is missing or the draft changed; `current` is the stored document"))
def put_draft(draft_id: str, body: Dict[str, Any], response: Response, if_match: Optional[str] = Header(None)) -> Dict[str, Any]:
    return _write(draft_id, dict(body), if_match, True, response)


@router.delete("/{draft_id}", response_model=OkOut)
def delete_draft(draft_id: str) -> OkOut:
    doc, _ = _get(draft_id)
    _writable(doc, draft_id)
    store().delete(draft_id)
    return OkOut(ok=True)


capabilities.enable("plan_api")
