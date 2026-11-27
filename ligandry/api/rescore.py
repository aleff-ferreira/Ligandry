"""Saved-pose fixed-geometry rescoring API (O9e)."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict, Field

from .. import rescore as rescore_mod
from .errors import LigandryError, Subject
from .runstate import get_run, prefix_dir, run_dir, store

router = APIRouter(prefix="/api/runs", tags=["rescore"])


class RescoreTreatmentIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=64)
    label: Optional[str] = None
    receptor_id: Optional[str] = None
    waters: Literal["remove", "keep", "selected"] = "remove"
    selected_waters: List[str] = Field(default_factory=list)


class RescoreIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ligand: str = Field(min_length=1)
    pose_rank: int = Field(1, ge=1)
    source_engine: str = Field(min_length=1)
    rescore_engine: str = "gnina"
    cnn_scoring: str = "rescore"
    minimize: bool = False
    treatments: List[RescoreTreatmentIn] = Field(min_length=1)


class RescoreRecordOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    rescore_id: str
    run_id: str
    ligand: str
    source_engine: str
    rescore_engine: str
    pose_rank: int
    fixed_geometry: bool
    cnn_scoring: str
    treatments: List[Dict[str, Any]]
    created_at: str


class RescoreListOut(BaseModel):
    model_config = ConfigDict(extra="forbid")
    run_id: str
    rows: List[RescoreRecordOut]


@router.post("/{run_id}/rescore", response_model=RescoreRecordOut)
def rescore_saved_pose(run_id: str, body: RescoreIn) -> Dict[str, Any]:
    """Rescore a saved pose SDF with GNINA `--score_only` across receptor/water treatments without re-docking."""
    run = get_run(run_id)
    rows = store().results(run_id, engine=body.source_engine, ligand=body.ligand)
    if not rows:
        raise LigandryError(
            404,
            "E_NOT_FOUND",
            f"No result for ligand '{body.ligand}' with engine '{body.source_engine}' in screen '{run_id}'.",
            subject=Subject(kind="run", id=run_id),
        )
    row = rows[0]
    if row.get("status") != "done" or not row.get("pose_path"):
        raise LigandryError(
            422,
            "E_NO_POSE",
            f"Ligand '{body.ligand}' ({body.source_engine}) has no saved docked pose to rescore.",
        )
    try:
        return rescore_mod.run_saved_pose_rescore(
            run,
            run_dir(run_id),
            row,
            pose_rank=body.pose_rank,
            rescore_engine=body.rescore_engine,
            cnn_scoring=body.cnn_scoring,
            minimize=body.minimize,
            treatments=[t.model_dump() for t in body.treatments],
            prefix=prefix_dir(),
        )
    except rescore_mod.RescoreError as exc:
        raise LigandryError(exc.status, exc.code, exc.title, cause=exc.cause) from exc


@router.get("/{run_id}/rescores", response_model=RescoreListOut)
def list_saved_pose_rescores(run_id: str, ligand: Optional[str] = Query(None)) -> Dict[str, Any]:
    """List saved-pose rescore records persisted under `runs/<id>/rescore/`."""
    get_run(run_id)
    rows = rescore_mod.list_rescores(run_dir(run_id), run_id, ligand=ligand)
    return {"run_id": run_id, "rows": rows}
