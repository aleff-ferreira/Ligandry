"""Script export: the pipeline as a standalone bash or SLURM script."""

from __future__ import annotations

from typing import Any, Dict

from fastapi import APIRouter, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from ..export import FLAVORS, generate_bash_script, generate_slurm_script

router = APIRouter(prefix="/api/export", tags=["export"])


class ScriptIn(BaseModel):
    flavor: str = Field("ligandry", description="ligandry (Meeko + AutoGrid4 + AutoDock-GPU) or thesis (seven-stage peptide pipeline)")
    format: str = Field("bash", description="bash or slurm")
    config: Dict[str, Any] = Field(description="workdir, receptor, library, grid_center, grid_size or grid_npts, nrun, ...")


@router.post("/script", response_class=PlainTextResponse)
def script(body: ScriptIn) -> str:
    if body.flavor not in FLAVORS:
        raise HTTPException(422, f"flavor must be one of {', '.join(FLAVORS)}")
    if body.format not in ("bash", "slurm"):
        raise HTTPException(422, "format must be 'bash' or 'slurm'")
    try:
        make = generate_bash_script if body.format == "bash" else generate_slurm_script
        return make(body.config, body.flavor)
    except (KeyError, ValueError) as exc:
        raise HTTPException(422, f"Invalid configuration: {exc}")
