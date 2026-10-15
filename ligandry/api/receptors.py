"""Targets (receptors): upload or fetch, the analysis document, choices, the cleaned structure, preparation,
box suggestion and checks, the pocket scan, named boxes and deletion (UX_SPEC 4.1, 4.2, 7.5, 11.2).

No server path appears in any response (11.1 rule 3): files are uploaded and served by id.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

import numpy as np
from fastapi import APIRouter, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field, ValidationError

from .. import pocket, targets
from ..paths import get_home
from . import capabilities, jobs
from .problem import Decision, Notice, api_error

router = APIRouter(prefix="/api/receptors", tags=["receptors"])
RCSB_URL = "https://files.rcsb.org/download/{pdb_id}.{ext}"


# ---- models ---------------------------------------------------------------------------------------------
class Source(BaseModel):
    kind: Literal["upload", "pdb_id", "sample"]
    filename: Optional[str] = None
    pdb_id: Optional[str] = None
    sample_id: Optional[str] = None


class RunRef(BaseModel):
    id: str
    name: str
    status: str


class TargetSummary(BaseModel):
    id: str
    name: str
    created: float
    created_at: str
    format: Literal["pdb", "pdbqt", "cif"]
    sha256: str
    bytes: int
    source: Source
    chains: int
    residues: int
    atoms: int
    status: Literal["analysing", "ready", "needs_you", "blocked", "error"]
    prepared: bool
    open_decisions: int
    saved_boxes: int
    used_by: List[RunRef]


class Chain(BaseModel):
    id: str
    kind: Literal["protein", "peptide", "nucleic", "other"]
    residues: int
    sequence: str
    first: Optional[int]
    last: Optional[int]
    atoms: int
    heavy_atoms: int
    ca_only: bool
    hetero_groups: int
    seqres_residues: Optional[int]
    unmodelled: Optional[int]


class Role(BaseModel):
    label: str
    kind: str
    guess: bool


class GroupInstance(BaseModel):
    id: str
    resseq: int
    centroid: List[float]


class HeteroGroup(BaseModel):
    resname: str
    chain: str
    count: int
    atoms: int
    heavy_atoms_each: int
    centroid: List[float]
    instances: List[GroupInstance]
    role: Role
    additive: Optional[bool] = None
    element: Optional[str] = None


class Gap(BaseModel):
    chain: str
    after: int
    before: int
    missing: Optional[int]
    source: Literal["numbering", "chain_break"]
    ca_distance_angstrom: Optional[float] = None


class Histidine(BaseModel):
    id: str
    chain: str
    resseq: int
    resname: str
    state_in_file: Optional[str]


class BoundingBox(BaseModel):
    min: List[float]
    max: List[float]
    center: List[float]
    size: List[float]


class Analysis(BaseModel):
    models: int
    model_used: int
    chains: List[Chain]
    atoms: Dict[str, int]
    hydrogens: Dict[str, Any]
    waters: Dict[str, Any]
    ions: List[HeteroGroup]
    hetero_groups: List[HeteroGroup]
    altlocs: Dict[str, Any]
    gaps: List[Gap]
    nonstandard_residues: List[Dict[str, Any]]
    disulfides: List[Dict[str, Any]]
    histidines: List[Histidine]
    residues: int
    bounding_box: Optional[BoundingBox]
    protein_chains: List[str]
    ca_only: bool
    additive_list: List[Dict[str, str]]


class Choices(BaseModel):
    chains: List[str]
    model: int
    altloc: str
    waters: Literal["remove", "keep"]
    additives: Dict[str, str]
    hetero: Dict[str, Optional[str]]
    nonstandard: Dict[str, Optional[str]]
    ph: float
    histidines: Dict[str, str]
    as_is: bool = False
    answered_at: Dict[str, str] = Field(default_factory=dict)


class Prepared(BaseModel):
    state: Literal["running", "done", "failed", "stale"]
    job_id: Optional[str] = Field(None, description="follow it at /api/jobs/{job_id} when prepare was not waited for")
    sha256: Optional[str] = None
    atoms: Optional[int] = None
    atom_types: Optional[List[str]] = None
    polar_hydrogens: Optional[int] = None
    hydrogens_added: Optional[bool] = None
    ph_used: Optional[float] = None
    histidines_applied: Optional[Dict[str, str]] = None
    changes: Optional[Dict[str, Any]] = None
    seconds: Optional[float] = None
    text: Optional[str] = None
    error: Optional[str] = None
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    evidence: Optional[str] = None


class SavedBox(BaseModel):
    id: str
    name: str
    center: List[float]
    size: List[float]
    spacing: float
    source: str
    note: Optional[str] = None
    evidence: str
    created_at: str


class TargetDoc(TargetSummary):
    filename: str
    gzipped: bool
    analysis: Optional[Analysis]
    choices: Optional[Choices]
    decisions: List[Decision]
    notices: List[Notice]
    prepared_card: Optional[Prepared] = None
    saved_boxes_list: List[SavedBox] = Field(default_factory=list)
    analysis_backend: Optional[str] = None
    ph_recommended: List[float] = Field(default_factory=lambda: list(targets.RECOMMENDED_PH))


class FetchIn(BaseModel):
    pdb_id: str = Field(min_length=4, max_length=4, pattern=r"^[0-9][A-Za-z0-9]{3}$")
    name: Optional[str] = None


class ChoicesPatch(BaseModel):
    name: Optional[str] = None
    chains: Optional[List[str]] = None
    model: Optional[int] = None
    altloc: Optional[str] = None
    waters: Optional[Literal["remove", "keep"]] = None
    additives: Optional[Dict[str, str]] = None
    hetero: Optional[Dict[str, str]] = None
    nonstandard: Optional[Dict[str, str]] = None
    ph: Optional[float] = None
    histidines: Optional[Dict[str, Optional[str]]] = None


class ReferenceIn(BaseModel):
    filename: str = "reference.sdf"
    text: str = Field(min_length=1, max_length=2_000_000)


class SuggestIn(BaseModel):
    mode: Literal["ligand", "residues", "pocket", "reference", "blind"]
    group: Optional[str] = None
    chain: Optional[str] = None
    resseq: Optional[int] = None
    residues: Optional[str] = None
    reference: Optional[ReferenceIn] = None
    padding: float = Field(pocket.DEFAULT_PADDING, ge=0, le=20)
    spacing: float = Field(pocket.DEFAULT_SPACING, gt=0.05, le=2.0)
    cube: bool = False
    pocket_rank: int = Field(1, ge=1)
    engines: List[str] = Field(default_factory=lambda: ["autodock-gpu", "gnina"])


class CheckIn(BaseModel):
    center: List[float] = Field(min_length=3, max_length=3)
    size: List[float] = Field(min_length=3, max_length=3)
    spacing: float = Field(pocket.DEFAULT_SPACING, gt=0.05, le=2.0)
    engines: List[str] = Field(default_factory=lambda: ["autodock-gpu", "gnina"])
    picked_residues: Optional[str] = None
    picked_group: Optional[str] = None
    reference: Optional[ReferenceIn] = None
    longest_molecule_angstrom: Optional[float] = Field(None, ge=0)


class BoxCheckDoc(BaseModel):
    center: List[float]
    size: List[float]
    size_as_given: List[float]
    snapped_notes: List[str]
    spacing: float
    intervals: List[int]
    points: List[int]
    readout: str
    volume_angstrom3: float
    residues_inside: Dict[str, Any]
    histidines_inside: List[str]
    picked_inside_fraction: Optional[float]
    reference_inside_fraction: Optional[float]
    near_protein_fraction: float
    lattice_points: int
    centre_outside_angstrom: float
    checks: List[Dict[str, Any]]
    blocked_engines: List[str]
    engines: Dict[str, Dict[str, Any]]
    cost: Dict[str, Any]
    valid: bool


class SuggestionDoc(BaseModel):
    mode: str
    center: List[float]
    size: List[float]
    rationale: str
    padding: float
    selection_atoms: int
    selection: List[str]
    snapped_notes: List[str]
    evidence: str
    pocket: Optional[Dict[str, Any]] = None
    check: BoxCheckDoc


class Pocket(BaseModel):
    rank: int
    center: List[float]
    extent: List[float]
    volume_angstrom3: float
    buriedness: float
    residues: List[str]
    evidence: Literal["unverified"]
    note: str


class PocketsDoc(BaseModel):
    pockets: List[Pocket]
    evidence: Literal["unverified"] = "unverified"
    note: str = ("Suggestions from a geometric scan. They are starting points, not predictions of where your molecules bind.")
    seconds: float


class BoxIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    center: List[float] = Field(min_length=3, max_length=3)
    size: List[float] = Field(min_length=3, max_length=3)
    spacing: float = Field(pocket.DEFAULT_SPACING, gt=0.05, le=2.0)
    source: str = "coordinates"
    note: Optional[str] = None


class Capability(BaseModel):
    capability: str
    available: bool
    reason: Optional[str] = None


class Deleted(BaseModel):
    ok: bool
    id: str


# ---- helpers ----------------------------------------------------------------------------------------------
def _raise(exc: targets.TargetError):
    raise api_error(exc.status, exc.code, exc.title, cause=exc.cause, effect=exc.effect,
                    severity="blocker" if exc.status in (409, 413) else "failure")


def _load(target_id: str) -> Dict[str, Any]:
    try:
        return targets.load(target_id)
    except targets.TargetError as exc:
        _raise(exc)


def _doc(doc: Dict[str, Any]) -> Dict[str, Any]:
    """The public document: the summary fields plus the report, never a path."""
    out = {**targets.summary(doc), "filename": doc["filename"], "gzipped": doc["gzipped"], "analysis": doc["analysis"],
           "choices": doc["choices"], "decisions": doc["decisions"], "notices": doc["notices"],
           "prepared_card": {k: v for k, v in (doc.get("prepared") or {}).items() if k != "file"} or None,
           "saved_boxes_list": doc.get("saved_boxes", []), "analysis_backend": doc.get("analysis_backend")}
    return out


def _table(doc: Dict[str, Any]) -> pocket.AtomTable:
    if not doc.get("analysis"):
        raise api_error(409, "E_TARGET_NOT_ANALYSED", "This file could not be analysed, so no box can be made for it.")
    return targets.atom_table(doc)


def _reference(ref: Optional[ReferenceIn]) -> Optional[np.ndarray]:
    if ref is None:
        return None
    try:
        return pocket.reference_coordinates(ref.text, ref.filename)
    except pocket.BoxError as exc:
        raise api_error(422, exc.code, str(exc))


def _check(doc: Dict[str, Any], table: pocket.AtomTable, center, size, spacing, engines, picked=None, reference=None,
           longest=None) -> Dict[str, Any]:
    a = doc["analysis"]
    return pocket.check_box(table, center, size, spacing, engines=engines, picked=picked, reference=reference,
                            longest_molecule_angstrom=longest, receptor_heavy_atoms=a["atoms"]["heavy"],
                            receptor_sha256=doc["sha256"], protein_bbox=None)


# The flags of 11.5 this module backs. `receptor_keep_hetero` stays off: how preparation treats a kept cofactor is not
# verified; `receptor_flex`, `box_drag` and `redock_check` have no backend yet.
capabilities.enable("receptor_upload", "box_suggest", "pocket_scan")


# ---- endpoints ---------------------------------------------------------------------------------------------
@router.post("", status_code=201, response_model=TargetDoc, openapi_extra={"requestBody": {"content": {
    "multipart/form-data": {"schema": {"type": "object", "required": ["file"], "properties": {
        "file": {"type": "string", "format": "binary", "description": ".pdb .ent .cif .mmcif .pdbqt, optionally .gz"},
        "name": {"type": "string"}}}},
    "application/json": {"schema": FetchIn.model_json_schema()}}}})
async def create_target(request: Request) -> Dict[str, Any]:
    """Upload a structure (`.pdb .ent .cif .mmcif .pdbqt`, optionally gzipped) as multipart `file`, or fetch one from
    the PDB with a JSON body `{pdb_id}` (online only). The analysis report comes back with the document."""
    content_type = request.headers.get("content-type", "")
    if content_type.startswith("multipart/form-data"):
        form = await request.form()
        upload = form.get("file")
        if upload is None or isinstance(upload, str):
            raise api_error(422, "E_NO_INPUT", "Send a structure file as `file`, or a JSON body with `pdb_id`.")
        data = await upload.read()
        name = form.get("name")
        try:
            doc = targets.create(upload.filename or "upload.pdb", data, {"kind": "upload", "filename": upload.filename},
                                 name=name if isinstance(name, str) and name else None)
        except targets.TargetError as exc:
            _raise(exc)
        return _doc(doc)
    try:
        body = FetchIn.model_validate(await request.json())
    except (ValueError, ValidationError) as exc:
        raise api_error(422, "E_NO_INPUT", "Send a structure file as `file`, or a JSON body with a 4-character `pdb_id`.",
                        raw=str(exc)[:300])
    pdb_id = body.pdb_id.lower()
    data, ext = _fetch_pdb(pdb_id)
    try:
        doc = targets.create(f"{pdb_id}.{ext}", data, {"kind": "pdb_id", "pdb_id": pdb_id.upper()}, name=body.name or pdb_id.upper())
    except targets.TargetError as exc:
        _raise(exc)
    return _doc(doc)


def _fetch_pdb(pdb_id: str) -> tuple:
    """`pdb_id.pdb` from RCSB (PDB format first; mmCIF when the entry has no PDB file and gemmi is available)."""
    exts = ["pdb"] + (["cif"] if targets._worker_python(None) else [])
    last = ""
    for ext in exts:
        try:
            with urllib.request.urlopen(RCSB_URL.format(pdb_id=pdb_id, ext=ext), timeout=30) as resp:   # noqa: S310  fixed host
                return resp.read(), ext
        except urllib.error.HTTPError as exc:
            last = f"RCSB answered {exc.code} for {pdb_id.upper()}.{ext}"
            if exc.code != 404:
                break
        except (urllib.error.URLError, OSError) as exc:
            raise api_error(503, "T-FETCH-OFFLINE", "Needs the internet. The PDB could not be reached.", cause=str(exc.reason if hasattr(exc, 'reason') else exc),
                            effect="Drop a file instead, or try again when online.")
    raise api_error(404, "T-FETCH-UNKNOWN", f"No entry {pdb_id.upper()} was found at the PDB.", cause=last or None)


@router.get("", response_model=List[TargetSummary])
def list_targets() -> List[Dict[str, Any]]:
    return targets.list_targets()


@router.get("/{target_id}", response_model=TargetDoc)
def get_target(target_id: str) -> Dict[str, Any]:
    return _doc(_load(target_id))


@router.patch("/{target_id}", response_model=TargetDoc)
def patch_target(target_id: str, body: ChoicesPatch) -> Dict[str, Any]:
    """Store choices: chains, model, alternate positions, waters, additives, hetero groups (Keep/Remove), non-standard
    residues, pH, histidine forms. Every Decision option's `patch` lands here."""
    doc = _load(target_id)
    if not doc.get("analysis"):
        raise api_error(409, "E_TARGET_NOT_ANALYSED", "This file could not be analysed, so there is nothing to choose.")
    if body.name:
        doc["name"] = body.name[:120]
    patch = body.model_dump(exclude_none=True, exclude={"name"})
    try:
        targets.apply_choices(doc, patch)
    except targets.TargetError as exc:
        _raise(exc)
    targets.save(doc)
    return _doc(doc)


@router.get("/{target_id}/structure")
def structure(target_id: str, format: Literal["pdb", "cif"] = "pdb",
              which: Literal["original", "cleaned", "prepared"] = "cleaned") -> Response:
    """The structure for the viewer: `cleaned` (choices applied), `original`, or `prepared` (the PDBQT)."""
    doc = _load(target_id)
    d = targets.root() / target_id
    if which == "prepared":
        prepared = doc.get("prepared") or {}
        if prepared.get("state") != "done":
            raise api_error(409, "E_NOT_PREPARED", "The protein has not been prepared yet.")
        path = d / "prepared" / prepared["file"]
        return Response(path.read_bytes(), media_type="chemical/x-pdbqt",
                        headers={"Content-Disposition": f'attachment; filename="{doc["name"]}.prepared.pdbqt"'})
    if which == "original":
        path = targets.original_path(doc)
        data = path.read_bytes()
        if doc["gzipped"]:
            import gzip
            data = gzip.decompress(data)
        if format == "pdb" and doc["format"] != "cif":
            return Response(data, media_type="chemical/x-pdb")
        if format == "cif" and doc["format"] == "cif":
            return Response(data, media_type="chemical/x-mmcif")
    else:
        if not doc.get("analysis"):
            raise api_error(409, "E_TARGET_NOT_ANALYSED", "This file could not be analysed.")
        try:
            path, _ = targets.cleaned_pdb(doc)
        except targets.TargetError as exc:
            _raise(exc)
        if format == "pdb":
            return Response(path.read_bytes(), media_type="chemical/x-pdb")
    python = targets._worker_python(None)
    if not python:
        raise api_error(501, "E_FORMAT_UNAVAILABLE", "Converting to mmCIF needs the rdkit-meeko environment.")
    import subprocess
    out = d / f"{which}.cif"
    src = targets.original_path(doc) if which == "original" else path
    proc = subprocess.run([str(python), str(targets.WORKER), "convert", str(src), str(out)], capture_output=True, text=True, timeout=300)
    if proc.returncode != 0 or not out.is_file():
        raise api_error(500, "E_CONVERT_FAILED", "Converting the structure failed.", cause=proc.stderr[-300:])
    return Response(out.read_bytes(), media_type="chemical/x-mmcif")


@router.post("/{target_id}/prepare", response_model=TargetDoc)
def prepare_target(target_id: str, wait: bool = Query(True, description="wait for the preparation to finish")) -> Dict[str, Any]:
    """Prepare the protein with the choices applied (PDB2PQR when it has no hydrogens, then Meeko). The prepared card
    records what changed and the sha256 of the prepared file. Refused (409) while a Decision is open."""
    doc = _load(target_id)
    if targets.open_decisions(doc):
        raise api_error(409, "E_DECISIONS_OPEN", f"{len(targets.open_decisions(doc))} decision"
                        f"{'s' if len(targets.open_decisions(doc)) != 1 else ''} to make first.",
                        effect="The protein is not prepared until every non-protein group has a Keep or Remove answer.",
                        severity="decision")
    blockers = [n for n in doc["notices"] if n["severity"] == "blocker"]
    if blockers:
        raise api_error(409, blockers[0]["id"], blockers[0]["title"], severity="blocker")
    if wait:
        return _doc(targets.prepare(doc, get_home()))
    prefix = get_home()

    def work(ctx: jobs.JobContext) -> str:
        ctx.progress("preparing", 0, 1)
        result = targets.prepare(doc, prefix)
        ctx.progress("preparing", 1, 1)
        return f"/api/receptors/{target_id}"

    job = jobs.start("receptor.prepare", work, title=f"Preparing {doc['name']}")
    doc["prepared"] = {"state": "running", "job_id": job.id}
    targets.save(doc)
    return _doc(doc)


@router.post("/{target_id}/box/suggest", response_model=SuggestionDoc)
def box_suggest(target_id: str, body: SuggestIn) -> Dict[str, Any]:
    """A box from one of the ways of 4.2 (`ligand`, `residues`, `pocket`, `reference`, `blind`), already checked."""
    doc = _load(target_id)
    table = _table(doc)
    ref = _reference(body.reference)
    pockets = None
    if body.mode == "pocket":
        pockets = _pockets(doc, table)["pockets_full"]
    try:
        s = pocket.suggest(table, body.mode, group=body.group, chain=body.chain, resseq=body.resseq, residues=body.residues,
                           reference=ref, padding=body.padding, spacing=body.spacing, cube=body.cube, pocket_rank=body.pocket_rank,
                           pockets=pockets)
    except pocket.BoxError as exc:
        raise api_error(422, exc.code, str(exc))
    picked = None
    if body.mode == "residues" and body.residues:
        picked = table.residues(pocket.parse_residue_selection(body.residues))
    elif body.mode == "ligand" and body.group:
        picked = table.group(body.group, body.chain, body.resseq)
    check = _check(doc, table, s.center, s.size, body.spacing, body.engines, picked=picked, reference=ref)
    return {**s.__dict__, "check": check}


@router.post("/{target_id}/box/check", response_model=BoxCheckDoc)
def box_check(target_id: str, body: CheckIn) -> Dict[str, Any]:
    """Every readout and check for a box: grid points, residues inside, buried fraction, per-engine ceilings, cost."""
    doc = _load(target_id)
    table = _table(doc)
    picked = None
    try:
        if body.picked_residues:
            picked = table.residues(pocket.parse_residue_selection(body.picked_residues))
        elif body.picked_group:
            picked = table.group(body.picked_group)
    except pocket.BoxError as exc:
        raise api_error(422, exc.code, str(exc))
    return _check(doc, table, body.center, body.size, body.spacing, body.engines, picked=picked,
                  reference=_reference(body.reference), longest=body.longest_molecule_angstrom)


def _pockets(doc: Dict[str, Any], table: pocket.AtomTable) -> Dict[str, Any]:
    """The scan, run once per target and cached in its folder (the points are kept for suggestions, not served)."""
    cache = targets.root() / doc["id"] / "pockets.json"
    if cache.is_file():
        return json.loads(cache.read_text())
    import time
    t0 = time.time()
    found = pocket.pocket_scan(table)
    out = {"pockets_full": found, "pockets": [{k: v for k, v in p.items() if k != "points"} for p in found],
           "seconds": round(time.time() - t0, 2)}
    cache.write_text(json.dumps(out))
    return out


@router.post("/{target_id}/pockets", response_model=PocketsDoc)
def pockets(target_id: str) -> Dict[str, Any]:
    """Ranked buried cavities from the geometric scan. Labelled Not verified: starting points, not predictions."""
    doc = _load(target_id)
    found = _pockets(doc, _table(doc))
    return {"pockets": found["pockets"], "seconds": found["seconds"]}


@router.post("/{target_id}/boxes", status_code=201, response_model=SavedBox)
def save_box(target_id: str, body: BoxIn) -> Dict[str, Any]:
    """Name a box for reuse (the Example's thesis box is one of these)."""
    doc = _load(target_id)
    size, _ = pocket.snap_size(body.size, body.spacing)
    return targets.add_box(doc, body.name, [float(c) for c in body.center], size, body.spacing, body.source, body.note)


@router.delete("/{target_id}/boxes/{box_id}", response_model=Deleted)
def delete_box(target_id: str, box_id: str) -> Dict[str, Any]:
    doc = _load(target_id)
    before = len(doc.get("saved_boxes", []))
    doc["saved_boxes"] = [b for b in doc.get("saved_boxes", []) if b["id"] != box_id]
    if len(doc["saved_boxes"]) == before:
        raise api_error(404, "E_BOX_UNKNOWN", f"No saved box '{box_id}' on this target.")
    targets.save(doc)
    return {"ok": True, "id": box_id}


@router.post("/{target_id}/redock", response_model=Capability)
def redock(target_id: str) -> Dict[str, Any]:
    """The trust check (re-dock the reference molecule). Not available yet in this version."""
    _load(target_id)
    return {"capability": "redock_check", "available": False, "reason": "Not available yet in this version"}


@router.delete("/{target_id}", response_model=Deleted)
def delete_target(target_id: str) -> Dict[str, Any]:
    """Delete a target; refused (409, naming the screens) while a screen references it."""
    try:
        targets.delete(target_id)
    except targets.TargetError as exc:
        _raise(exc)
    return {"ok": True, "id": target_id}
