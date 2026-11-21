"""The physical-validity report of poses (API_CONTRACT 9.6): a diagnostic next to the pose, never a filter.

`GET /api/runs/{run}/results/{ligand}/validity` answers the checks for the engine-top and best pose of every engine (`scope=all`
for every pose), `GET /api/runs/{run}/poses/{pose}/validity` for one pose, `GET /api/validity/reference` for the published
numbers the interface quotes beside a flag. The checks run in the optional `pose-validity` environment; without it the routes
answer 503 `E_VALIDITY_TOOL_MISSING` with an install fix, and the capability flag `pose_validity` is false. An answer is computed on
request, cached per pose and recomputed when the pose, the receptor, the planned molecule or the tool changes.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict

from .. import poses as pose_layer
from .. import validity as validity_layer
from ..poses import PoseError
from ..record import redact
from . import capabilities
from .errors import ErrorBody, LigandryError, Subject
from .poses import _errors, _not_found, _raise, _result_for_pose, _rows_or_404
from .runstate import get_run, prefix_dir, run_dir

router = APIRouter(prefix="/api", tags=["validity"])


class ValidityDoc(BaseModel):
    """API_CONTRACT 9.6: per engine, the poses asked for; every pose carries the 18 published checks in the paper's order."""
    model_config = ConfigDict(extra="allow")
    ligand: str
    diagnostic: bool
    engines: Dict[str, Dict[str, Any]]


class ValidityReference(BaseModel):
    """API_CONTRACT 9.6: the published numbers behind the checks, recomputed from the authors' public data."""
    model_config = ConfigDict(extra="allow")
    available: bool = True
    reason: Optional[str] = None
    title: Optional[str] = None
    paper: Optional[Dict[str, str]] = None
    source: Optional[Dict[str, Any]] = None
    definitions: Optional[Dict[str, str]] = None
    classical: Optional[List[str]] = None
    deep_learning: Optional[List[str]] = None
    set_descriptions: Optional[Dict[str, str]] = None
    sets: Optional[Dict[str, Dict[str, Dict[str, Any]]]] = None


def _validity_errors(*statuses: int) -> Dict[int, Dict[str, Any]]:
    extra = {503: "`E_VALIDITY_TOOL_MISSING` (the optional pose-validity component is not installed; `error.fixes` installs it) or "
                  "`E_WORKER_UNAVAILABLE` (the RDKit worker that converts the pose is missing).",
             504: "`E_VALIDITY_TIMEOUT`: the checks took too long and were stopped."}
    base = _errors(*[s for s in statuses if s not in extra])
    base.update({s: {"model": ErrorBody, "description": extra[s]} for s in statuses if s in extra})
    return base


def _refuse(exc: validity_layer.ValidityError, ident: str) -> LigandryError:
    fixes = [{"id": "install", "label": "Install the pose-validity checks" if exc.install == "pose-validity" else "Install the RDKit worker",
              "kind": "install", "component": exc.install}] if exc.install else []
    return LigandryError(exc.status if exc.status in (500, 503, 504) else 500, exc.code, exc.title, cause=redact(exc.cause),     # no server path in an answer (11.1 rule 3)
                         effect="Nothing was changed. Results, rankings and exports are not affected.", fixes=fixes,
                         subject=Subject(kind="ligand", id=ident))


@router.get("/runs/{run_id}/results/{ligand}/validity", response_model=ValidityDoc, responses=_validity_errors(404, 422, 503, 504))
def ligand_validity(run_id: str, ligand: str, engine: Optional[str] = None,
                    scope: str = Query("top", pattern="^(top|all)$", description="top: the engine's top pose and Ligandry's best; all: every pose"),
                    refresh: int = Query(0, ge=0, le=1, description="1 ignores the stored answers and runs the checks again")) -> Dict[str, Any]:
    """The published physical-plausibility checks on a molecule's poses, per engine. A diagnostic: it never changes a rank. 404 for a
    molecule that is not in the screen; an engine whose poses cannot be checked answers `state: not_applicable` with the reason."""
    run = get_run(run_id)
    rows = _rows_or_404(run_id, ligand)
    if engine and engine not in [r["engine"] for r in rows]:
        raise LigandryError(422, "E_VALIDATION", f"'{engine}' did not run this molecule.", cause=f"Engines with a result: {', '.join(r['engine'] for r in rows)}.")
    try:
        return redact(validity_layer.ligand_doc(run_id, run, rows, run_dir(run_id), prefix_dir(), engine=engine, scope=scope, refresh=bool(refresh)))
    except validity_layer.ValidityError as exc:
        raise _refuse(exc, ligand)
    except PoseError as exc:
        raise _raise(exc, run_id, ligand)


@router.get("/runs/{run_id}/poses/{pose_id}/validity", response_model=ValidityDoc, responses=_validity_errors(404, 422, 503, 504))
def pose_validity(run_id: str, pose_id: str, refresh: int = Query(0, ge=0, le=1)) -> Dict[str, Any]:
    """The same report for one pose. 404 for an id that decodes to nothing in this run (never another molecule's pose)."""
    run = get_run(run_id)
    row, n = _result_for_pose(run_id, pose_id)
    rows = [r for r in _rows_or_404(run_id, row["ligand"])]
    try:
        doc = redact(validity_layer.ligand_doc(run_id, run, rows, run_dir(run_id), prefix_dir(), engine=row["engine"], refresh=bool(refresh), only_pose=n))
    except validity_layer.ValidityError as exc:
        raise _refuse(exc, row["ligand"])
    except PoseError as exc:
        raise _raise(exc, run_id, f"{row['ligand']}:{pose_id}")
    engine_doc = doc["engines"].get(row["engine"]) or {}
    if engine_doc.get("state") == "value" and not engine_doc.get("poses"):
        raise _not_found(run_id, "pose", pose_id)
    return doc


@router.get("/validity/reference", response_model=ValidityReference, response_model_exclude_none=True)
def validity_reference() -> Dict[str, Any]:
    """The published numbers behind the checks (rates per method on the Astex Diverse set and the PoseBusters Benchmark, the crystal
    baseline, and how often a pose that passes is correct), generated from the authors' public data with its checksums."""
    return validity_layer.reference()


capabilities.enable_when("pose_validity", lambda: validity_layer.available(prefix_dir()))
