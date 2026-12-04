"""Pose and receptor files for the 3D viewer, the energy breakdown and distance-only contacts (API_CONTRACT 9).

Ligand poses are served as SDF with bond orders from the template molecule (Meeko rebuilds them from the `REMARK
SMILES` lines it wrote, in the `rdkit-meeko` environment), PDBQT and PDB on request; the receptor as PDB in the docking
frame. A pose id is the result row's opaque key plus the pose number, so an id from another run or another molecule
decodes to nothing here: an unknown molecule or pose is **404**, never another molecule's pose (AC-MOLECULE-01). No
server path appears in any answer.
"""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from .. import natz
from .. import poses as pose_layer
from .. import validity as validity_layer
from ..engines.autodock_gpu import TORSIONAL_TERM_KCAL
from ..poses import PoseError
from ..runstore import result_key
from . import capabilities
from .errors import ErrorBody, LigandryError, Subject
from .runstate import get_run, prefix_dir, redact, run_dir, store

router = APIRouter(prefix="/api", tags=["poses"])


# ---- response models ----------------------------------------------------------------------------------
class PoseListDoc(BaseModel):
    """API_CONTRACT 9.1: one entry per engine; `poses` is empty with a `reason` when the engine's poses are not saved."""
    model_config = ConfigDict(extra="allow")
    ligand: str
    engines: Dict[str, Dict[str, Any]]


class BondRole(BaseModel):
    """One bond of the pose with the role the audit gave it: `a` and `b` count the atoms of the SDF as served (from 0, hydrogens
    included), `state` is free, frozen or cut, `reason` the audit's reason code (`user` for a bond you froze)."""
    a: int
    b: int
    state: Literal["free", "frozen", "cut"]
    reason: Optional[str] = None


class BondRoles(BaseModel):
    """The audit's plan for the bonds of this pose, placed on the pose's atoms (API_CONTRACT 9.2). Never a measurement
    (`measured` is always false): it says what the preparation allowed, not what the engine did on this pose."""
    available: bool
    measured: Literal[False] = False
    basis: Literal["audit"] = "audit"
    reason: Optional[str] = None                      # why not, in words, when `available` is false
    code: Optional[str] = None                        # NO_AUDIT | NO_DRAWING | ENGINE_DECIDES | ENGINE_CHOSE | NO_SDF | NO_POSE_GRAPH | NO_MATCH | TOO_SYMMETRIC
    atoms: Optional[int] = None                       # atoms of the SDF the indices count
    bonds: List[BondRole] = Field(default_factory=list)
    ambiguous: int = 0                                # bonds left out: an identical bond has another role, so which is which is unknowable
    unmarked: int = 0                                 # bonds that cannot twist (double, aromatic, ring, one atom hanging off): not marked
    hydrogens: Optional[bool] = None                  # whether the polar hydrogens took part in the match


class MovedBond(BaseModel):
    """A bond whose dihedral angle differs between the molecule the engine was handed and this pose by more than the tolerance:
    a free bond the engine turned (expected), or a frozen one it should not have (`declared: frozen`: the plan was not kept)."""
    a: int
    b: int
    declared: Literal["free", "frozen"]
    reason: Optional[str] = None
    dihedral_change_deg: float


class FrozenCheckWorst(BaseModel):
    a: int
    b: int
    reason: Optional[str] = None
    dihedral_change_deg: float


class FreeBondsMeasured(BaseModel):
    checked: int                                      # free bonds whose angle could be read on both molecules
    turned: int                                       # of those, the ones that changed by more than the tolerance
    max_change_deg: Optional[float] = None


class FrozenCheck(BaseModel):
    """The audit's plan held to this pose (API_CONTRACT 9.2, I11): measured, not planned (`basis: measured`). `verified`: every frozen
    bond that could be read kept its dihedral to within `tolerance_deg`; `violated`: at least one did not (`worst` says which);
    `not_measured`: nothing was verified, and `reason` says why in words."""
    state: Literal["verified", "violated", "not_measured"]
    basis: Literal["measured"] = "measured"
    tolerance_deg: float
    checked: int                                      # frozen bonds measured
    max_change_deg: Optional[float] = None            # the largest change among them
    moved_frozen: int = 0
    worst: Optional[FrozenCheckWorst] = None
    free: FreeBondsMeasured
    atoms: Optional[int] = None                       # atoms of the SDF the bond numbers count (same as `bond_roles.atoms`)
    code: Optional[str] = None                        # NO_PREPARED | PREPARED_CHANGED | NO_TIE | NO_FROZEN, or the code of `bond_roles` when it is unavailable
    reason: Optional[str] = None


class PoseMeta(BaseModel):
    model_config = ConfigDict(extra="allow")
    pose_id: str
    ligand: str
    engine: str
    index: int
    format_native: str
    frame: str
    scores: Dict[str, Any]
    atoms: int
    sha256: str
    source: Dict[str, Any]
    moved_bonds: Optional[List[MovedBond]] = None     # null when nothing was measured; [] when nothing moved
    bond_roles: Optional[BondRoles] = None
    frozen_check: Optional[FrozenCheck] = None


class EnergyDoc(BaseModel):
    model_config = ConfigDict(extra="allow")
    available: bool
    engine: str
    reason: Optional[str] = None
    pose_id: Optional[str] = None
    run: Optional[int] = None
    terms: Optional[Dict[str, Any]] = None
    torsional_breakdown: Optional[Dict[str, Any]] = None
    score_with_term: Optional[Dict[str, Any]] = None
    score_without_term: Optional[Dict[str, Any]] = None
    source: Optional[Dict[str, Any]] = None


class ContactsDoc(BaseModel):
    model_config = ConfigDict(extra="allow")
    method: str
    cutoff_A: float
    pose_id: str
    residues: List[Dict[str, Any]]
    typed: Optional[List[Dict[str, Any]]] = None
    checks: Optional[Dict[str, Any]] = None
    note: str
    pairs: List[Dict[str, Any]] = Field(default_factory=list, description="atom pairs within the cut-off, nearest first (capped)")


def _errors(*statuses: int) -> Dict[int, Dict[str, Any]]:
    """`responses` entries for the refusals of a route, each with the one error object (API_CONTRACT 1.2)."""
    text = {404: "No such screen, molecule or pose: never another molecule's pose.",
            409: "`NOT_COLLECTED` (the engine's poses are not saved) or `NOT_PREPARED` (the receptor is not prepared yet).",
            422: "Validation: `error.fields` names the fields.",
            503: "`E_WORKER_UNAVAILABLE`: the RDKit worker is missing; `error.fixes` installs it. The PDBQT form stays available."}
    return {status: {"model": ErrorBody, "description": text.get(status, "Refused.")} for status in statuses}


# ---- helpers --------------------------------------------------------------------------------------------
def _not_found(run_id: str, what: str, ident: str, kind: str = "ligand") -> LigandryError:
    return LigandryError(404, "E_NOT_FOUND", f"That {what} is not in this screen.", cause=f"No {what} '{ident}' belongs to run {run_id}.",
                         effect="Nothing was changed.", subject=Subject(kind=kind, id=ident))


def _rows_or_404(run_id: str, ligand: str) -> List[Dict[str, Any]]:
    rows = store().results(run_id, ligand=ligand)
    if not rows:                                                   # never answer with another molecule (HT22)
        raise _not_found(run_id, "molecule", ligand)
    return rows


def _result_for_pose(run_id: str, pose_id: str) -> tuple:
    parsed = pose_layer.parse_pose_id(pose_id)
    if parsed is None:
        raise _not_found(run_id, "pose", pose_id, kind="ligand")
    key, named, n = parsed
    if key is None and named is not None:
        engine, name = named
        names = (get_run(run_id).get("meta") or {}).get("names") or {}
        key = result_key(run_id, engine, names.get(name, name))
    row = store().result_by_key(run_id, key or "")
    if row is None:
        raise _not_found(run_id, "pose", pose_id, kind="ligand")
    return row, n


def _box(run: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    return (run.get("config") or {}).get("box")


def _raise(exc: PoseError, run_id: str, ident: str) -> LigandryError:
    code = exc.code
    if exc.status == 503 or code == "E_POSE_CONVERTER_MISSING":
        return LigandryError(503, "E_WORKER_UNAVAILABLE", exc.title, cause=exc.cause, effect="The PDBQT form is still available (format=pdbqt).",
                             fixes=[{"id": "install", "label": "Install the RDKit worker", "kind": "install", "component": "rdkit-meeko"}],
                             subject=Subject(kind="ligand", id=ident))
    if code == "E_POSE_NOT_FOUND":
        return _not_found(run_id, "pose", ident)
    if code == "E_POSE_UNAVAILABLE" and "not saved" in (exc.cause or ""):
        return LigandryError(409, "NOT_COLLECTED", exc.title, cause=exc.cause, subject=Subject(kind="ligand", id=ident))
    return LigandryError(exc.status if exc.status in (404, 409, 422, 500, 503) else 404, code, exc.title, cause=exc.cause,
                         subject=Subject(kind="ligand", id=ident))


def _sdf_properties(run: Dict[str, Any], row: Dict[str, Any], run_id: Optional[str] = None, n: Optional[int] = None) -> Dict[str, Any]:
    flex = row.get("flex") or {}
    meta = row.get("meta") or {}
    seeds = meta.get("seeds") or ((run.get("meta") or {}).get("seeds") or {}).get(row["engine"], {}).get("planned")
    props = {"ligandry_engine": row["engine"], "ligandry_ligand": row["ligand"], "score": row.get("score"),
             "flex_free_bonds": flex.get("free_bonds"), "flex_options_hash": flex.get("options_hash"),
             "seed": ",".join(str(s) for s in seeds) if isinstance(seeds, list) else seeds,
             "plan_hash": run.get("plan_hash") or ((run.get("record") or {}).get("plan_hash") if isinstance(run.get("record"), dict) else None)}
    known = validity_layer.cached_summary(run_dir(run_id), row, n) if run_id and n is not None else None   # never computes: only what was already checked
    if known:
        props.update(validity_outcome=known["outcome"], validity_failed=",".join(known["failed"]) or None, validity_tool=known["tool"])
    return props


def _try_receptor_text(run: Dict[str, Any], run_id: str) -> Optional[str]:
    try:
        text, _ = pose_layer.receptor_pdb(run, run_dir(run_id))
        return text
    except PoseError:
        return None


# ---- routes -------------------------------------------------------------------------------------------
@router.get("/runs/{run_id}/results/{ligand}/poses", response_model=PoseListDoc)
def list_ligand_poses(run_id: str, ligand: str, engine: Optional[str] = None) -> Dict[str, Any]:
    """Every pose of a molecule per engine (clusters, runs, per-pose scores, RMSD to the best, whether it sits in the
    box) with the url of each; 404 for a molecule that is not in the screen."""
    run = get_run(run_id)
    rows = _rows_or_404(run_id, ligand)
    rec_text = _try_receptor_text(run, run_id)
    doc = pose_layer.pose_list_doc(run_id, rows, _box(run), engine=engine, receptor_text=rec_text, zinc_model=natz.run_zinc_model(run))
    if engine and engine not in doc["engines"]:
        raise LigandryError(422, "E_VALIDATION", f"'{engine}' did not run this molecule.", cause=f"Engines with a result: {', '.join(r['engine'] for r in rows)}.")
    return doc


@router.get("/runs/{run_id}/poses/{pose_id}", response_model=None,
            responses={200: {"model": PoseMeta,
                             "description": "The pose as a file (`format=` sdf, pdb or pdbqt; the frame is in `X-Ligandry-Frame`), or its "
                                             "metadata as JSON with `meta=1`.",
                             "content": {"chemical/x-mdl-sdfile": {"schema": {"type": "string"}}, "chemical/x-pdb": {"schema": {"type": "string"}},
                                         "chemical/x-pdbqt": {"schema": {"type": "string"}}}},
                       **_errors(404, 409, 422, 503)})
def get_pose(run_id: str, pose_id: str, format: str = Query("sdf", pattern="^(sdf|pdb|pdbqt|cif)$"),
             part: str = Query("ligand", pattern="^(ligand|protein|complex)$"),
             hydrogens: int = Query(1, ge=0, le=1), meta: int = Query(0, ge=0, le=1), download: int = 0,
             validity: int = Query(0, ge=0, le=1, description="1 adds the stored physical-check result to the SDF properties (only what was already computed)")):
    """One pose as SDF (default; bond orders and hydrogens from the template molecule), PDB or PDBQT, with the frame
    in `X-Ligandry-Frame`; `meta=1` answers its metadata instead. 404 for an id that decodes to nothing in this run.
    The same URL always serves the same bytes: the physical-check result (API_CONTRACT 9.6) joins the SDF properties only when asked for with `validity=1`."""
    run = get_run(run_id)
    row, n = _result_for_pose(run_id, pose_id)
    ident = f"{row['ligand']}:{pose_id}"
    rec_text = _try_receptor_text(run, run_id)
    try:
        if meta:
            from .plan import audit_and_prepared_of_run
            audit, prepared = audit_and_prepared_of_run(run_id, run, row["ligand"])
            return JSONResponse(redact(pose_layer.pose_meta(run_id, row, n, format, prefix_dir(), _box(run), receptor_text=rec_text,
                                                            audit=audit, config=run.get("config"), prepared=prepared)))     # no server path in an answer (11.1 rule 3)
        text, media = pose_layer.pose_file(
            row, n, format, prefix_dir(), hydrogens=bool(hydrogens),
            properties=_sdf_properties(run, row, run_id, n if validity else None), receptor_text=rec_text, part=part,
        )
        listing = pose_layer.list_poses(row, receptor_text=rec_text)
    except PoseError as exc:
        raise _raise(exc, run_id, ident)
    sha = hashlib.sha256(text.encode()).hexdigest()
    frame = listing.get("frame") or pose_layer.FRAME.get(row["engine"], "receptor")
    headers = {"X-Ligandry-Frame": frame, "X-Ligandry-Pose-Id": pose_id,
               "X-Ligandry-Ligand": row["ligand"], "X-Ligandry-Engine": row["engine"],
               "X-Ligandry-Part": part, "ETag": f'"{sha[:16]}"', "X-Ligandry-Sha256": sha}
    pose_info = next((p for p in listing.get("poses", []) if int(p["n"]) == n), {})
    if pose_info.get("backbone_rmsd_angstrom") is not None:
        headers["X-Ligandry-Backbone-Rmsd"] = str(pose_info["backbone_rmsd_angstrom"])
    if download:
        safe = "".join(ch if ch.isalnum() or ch in "-_." else "_" for ch in row["ligand"])
        suffix = f"_{part}" if part != "ligand" else ""
        headers["Content-Disposition"] = f'attachment; filename="{safe}_{row["engine"]}_pose{n}{suffix}.{format}"'
    return Response(text, media_type=media, headers=headers)


@router.get("/runs/{run_id}/receptor", response_model=None, response_class=Response,
            responses={200: {"description": "The receptor the engines read (`view=prepared`, in the docking frame) or the cleaned input "
                                            "(`view=cleaned`), as `format=` pdb or pdbqt; `X-Ligandry-Frame` and `X-Ligandry-Source` say which.",
                             "content": {"chemical/x-pdb": {"schema": {"type": "string"}}, "chemical/x-pdbqt": {"schema": {"type": "string"}}}},
                       **_errors(404, 409, 422)})
def get_receptor(run_id: str, format: str = Query("pdb", pattern="^(pdb|pdbqt|cif)$"),
                 view: str = Query("prepared", pattern="^(prepared|cleaned)$")):
    """The receptor the engines read, as PDB in the docking frame (`view=prepared`), or the cleaned input (`view=cleaned`).
    409 `NOT_PREPARED` when the prepared file does not exist yet."""
    run = get_run(run_id)
    if format == "cif":
        raise LigandryError(422, "E_VALIDATION", "mmCIF output is not available in this version.", cause="Use pdb or pdbqt.")
    prep = run_dir(run_id) / "prep" / "receptor"
    pdbqt = next(iter(sorted(prep.glob("*.pdbqt"))), None) if prep.is_dir() else None
    receptor = (run.get("config") or {}).get("receptor")
    if view == "prepared" and pdbqt is None and not (receptor and Path(receptor).suffix.lower() == ".pdbqt"):
        if receptor and Path(receptor).is_file() and run["status"] in ("done", "failed", "stopped", "interrupted"):
            view = "cleaned"                                         # no engine needed a prepared receptor: the input is the frame
        else:
            raise LigandryError(409, "NOT_PREPARED", "The receptor of this screen has not been prepared yet.",
                                cause="Preparation writes it when the screen starts.", subject=Subject(kind="run", id=run_id))
    try:
        if view == "prepared" and format == "pdbqt":
            source = pdbqt if pdbqt is not None else Path(receptor)
            text, info = source.read_text(errors="ignore"), {"source": "prepared PDBQT", "frame": "docking", "name": source.stem}
        elif view == "prepared":
            text, info = pose_layer.receptor_pdb(run, run_dir(run_id))
        else:
            if not receptor or not Path(receptor).is_file():
                raise PoseError("E_RECEPTOR_UNAVAILABLE", "The receptor of this screen is not on disk any more.")
            text = Path(receptor).read_text(errors="ignore")
            if format == "pdbqt" and Path(receptor).suffix.lower() != ".pdbqt":
                raise PoseError("E_POSE_FORMAT", "The cleaned receptor is a PDB file; ask for format=pdb.", status=422)
            if format == "pdb" and Path(receptor).suffix.lower() == ".pdbqt":
                text = pose_layer.pdbqt_to_pdb(text, Path(receptor).stem)
            info = {"source": "input file", "frame": "docking", "name": Path(receptor).stem}
    except PoseError as exc:
        raise _raise(exc, run_id, run_id)
    sha = hashlib.sha256(text.encode()).hexdigest()
    return Response(text, media_type=pose_layer.MEDIA[format],
                    headers={"X-Ligandry-Frame": "receptor", "X-Ligandry-Sha256": sha, "X-Ligandry-Source": info["source"],
                             "X-Ligandry-Name": info["name"], "ETag": f'"{sha[:16]}"'})


@router.get("/runs/{run_id}/results/{ligand}/energy", response_model=EnergyDoc)
def ligand_energy(run_id: str, ligand: str, engine: str = "autodock-gpu", pose_id: Optional[str] = None) -> Dict[str, Any]:
    """The DLG energy breakdown of one pose (AutoDock-GPU), or `available: false` with the reason; nothing is synthesised."""
    get_run(run_id)
    rows = _rows_or_404(run_id, ligand)
    row = next((r for r in rows if r["engine"] == engine), None)
    if row is None:
        raise LigandryError(422, "E_VALIDATION", f"'{engine}' did not run this molecule.", cause=f"Engines with a result: {', '.join(r['engine'] for r in rows)}.")
    n = None
    if pose_id:
        chosen, n = _result_for_pose(run_id, pose_id)
        if chosen["ligand"] != ligand or chosen["engine"] != engine:
            raise _not_found(run_id, "pose", pose_id)
    return pose_layer.energy_doc(row, n, TORSIONAL_TERM_KCAL)


@router.get("/runs/{run_id}/results/{ligand}/contacts", response_model=ContactsDoc)
def ligand_contacts(run_id: str, ligand: str, pose_id: Optional[str] = None, engine: Optional[str] = None,
                    cutoff_A: float = Query(pose_layer.DEFAULT_CONTACT_CUTOFF_A, gt=0, le=12),
                    typed: int = Query(0, ge=0, le=1)) -> Dict[str, Any]:
    """Residues within `cutoff_A` of the pose (the best pose by default): distance only by default, plus geometric
    non-covalent interaction candidates when `typed=1`."""
    run = get_run(run_id)
    rows = _rows_or_404(run_id, ligand)
    rec_text = _try_receptor_text(run, run_id)
    if pose_id:
        row, n = _result_for_pose(run_id, pose_id)
        if row["ligand"] != ligand:
            raise _not_found(run_id, "pose", pose_id)
    else:
        row = next((r for r in rows if (not engine or r["engine"] == engine) and r["status"] == "done"), None)
        if row is None:
            raise LigandryError(409, "NOT_COLLECTED", "This molecule has no pose to measure contacts on.",
                                cause="; ".join(f"{r['engine']}: {r.get('error') or r['status']}" for r in rows), subject=Subject(kind="ligand", id=ligand))
        listing = pose_layer.list_poses(row, receptor_text=rec_text)
        if not listing.get("available"):
            raise LigandryError(409, "NOT_COLLECTED", "This engine's poses are not saved yet.", cause=listing.get("reason"),
                                subject=Subject(kind="ligand", id=ligand))
        n = int(listing.get("best") or 1)
    try:
        receptor_text, _ = pose_layer.receptor_pdb(run, run_dir(run_id))
        return pose_layer.contacts_doc(row, n, receptor_text, cutoff_A, prefix_dir(), include_typed=bool(typed))
    except PoseError as exc:
        raise _raise(exc, run_id, ligand)


capabilities.enable("pose_serving", "typed_contacts")
