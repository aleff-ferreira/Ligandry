"""Script export (API_CONTRACT 8.15): the pipeline as a standalone bash or SLURM script.

The existing body (`flavor`, `format`, `config`) keeps working; `{run_id}` generates the script from the stored plan
of a screen for every selected engine with every effective parameter (I15, HT12), and `{plan_id}` from a stored Plan.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import APIRouter
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from ..export import FLAVORS, generate_bash_script, generate_run_script, generate_slurm_script
from .errors import LigandryError, Subject
from .runstate import data_dir, get_run

router = APIRouter(prefix="/api/export", tags=["export"])


class ScriptIn(BaseModel):
    flavor: str = Field("ligandry", description="ligandry (Meeko + AutoGrid4 + AutoDock-GPU [+ GNINA]) or thesis (seven-stage peptide pipeline)")
    format: str = Field("bash", description="bash or slurm")
    config: Optional[Dict[str, Any]] = Field(None, description="workdir, receptor, library, grid_center, grid_size or grid_npts, nrun, ...")
    run_id: Optional[str] = Field(None, description="generate from the stored plan of this screen instead of `config`")
    plan_id: Optional[str] = Field(None, description="generate from this stored Plan instead of `config`")
    library: Optional[str] = Field(None, description="with run_id / plan_id: the molecule file the script reads (default library.smi)")
    workdir: Optional[str] = Field(None, description="with run_id / plan_id: where the script works (default ./ligandry_run)")


def _invalid(title: str) -> LigandryError:
    return LigandryError(422, "E_VALIDATION", title, severity="invalid")


@router.post("/script", response_class=PlainTextResponse)
def script(body: ScriptIn) -> str:
    if body.flavor not in FLAVORS:
        raise _invalid(f"flavor must be one of {', '.join(FLAVORS)}")
    if body.format not in ("bash", "slurm"):
        raise _invalid("format must be 'bash' or 'slurm'")
    try:
        if body.run_id:
            run = get_run(body.run_id)
            return generate_run_script(run, fmt=body.format, flavor=body.flavor, library=body.library or "library.smi",
                                       workdir=body.workdir or "./ligandry_run")
        if body.plan_id:
            return generate_run_script(_run_like_from_plan(body.plan_id), fmt=body.format, flavor=body.flavor,
                                       library=body.library or "library.smi", workdir=body.workdir or "./ligandry_run")
        if body.config is None:
            raise _invalid("give `config`, `run_id` or `plan_id`")
        make = generate_bash_script if body.format == "bash" else generate_slurm_script
        return make(body.config, body.flavor)
    except (KeyError, ValueError) as exc:
        raise _invalid(f"Invalid configuration: {exc}")


def _run_like_from_plan(plan_id: str) -> Dict[str, Any]:
    """A run-shaped document (config + meta) built from a stored Plan, so one generator serves both doors."""
    try:
        from ..plan.planner import conformer_seed_of
        from ..plan.store import NotFound, PlanStore
        from ..plan import gate as plan_gate
    except ImportError:
        raise LigandryError(501, "E_PLAN_API_MISSING", "Plans are not available on this server yet.", subject=Subject(kind="plan", id=plan_id))
    plans = PlanStore(data_dir())
    try:
        plan = plans.load(plan_id)
    except (NotFound, ValueError):
        raise LigandryError(404, "E_NOT_FOUND", "That plan does not exist.", subject=Subject(kind="plan", id=plan_id))
    private = plan_gate.load_private(plans.root / plan_id)
    engines = [{"engine_id": e["id"], "params": dict(e.get("params") or {}), "seeds": list(e.get("seeds") or [])}
               for e in plan.get("engines", []) if e.get("use", True)]
    box = plan.get("box") or {}
    config = {"name": plan.get("name") or plan_id, "receptor": private.get("receptor_path") or "receptor.pdb", "engines": engines,
              "box": {"center": box.get("center"), "size": box.get("size")} if box else None, "grid_spacing": box.get("spacing", 0.375),
              "ph": (plan.get("target") or {}).get("ph") or 7.4, "flexibility": private.get("flexibility"),
              "reads_file": private.get("reads_file") or {},
              "conformer_seed": conformer_seed_of(private.get("seed"), (plan.get("molecules") or {}).get("shape_seed"))}      # as `planner.run_config`
    return {"id": plan_id, "name": plan.get("name") or plan_id, "config": config, "plan_hash": plan.get("plan_hash"),
            "meta": {"seeds": {e["engine_id"]: {"value": (e["seeds"] or [None])[0]} for e in engines}}, "record": None}
