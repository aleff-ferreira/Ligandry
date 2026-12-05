"""Campaign Matrix API (O9e): list, preflight, create, inspect, and delete multi-treatment campaigns."""

from __future__ import annotations

import shutil
import time
from typing import Any, Dict, List, Literal, Optional, Tuple

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from .. import campaigns as camp_mod
from .. import targets
from ..engines import REGISTRY
from ..installer import get_home
from . import runs as runs_api
from . import runstate
from .errors import Fix, LigandryError, Subject
from .libraries import load_ligands
from .runstate import prefix_dir, reconcile_running, store

router = APIRouter(prefix="/api/campaigns", tags=["campaigns"])


class TreatmentIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=64)
    label: Optional[str] = None
    waters: Literal["remove", "keep", "selected"] = "remove"
    selected_waters: List[str] = Field(default_factory=list)


class CampaignBoxIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    center: List[float] = Field(min_length=3, max_length=3)
    size: List[float] = Field(min_length=3, max_length=3)


class CampaignPreflightIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_receptor_id: str
    library_id: str
    treatments: List[TreatmentIn] = Field(min_length=1)
    engines: List[str] = Field(min_length=1)
    replicates: Literal[1, 3, 5] = 3


class CampaignIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=120)
    base_receptor_id: str
    library_id: str
    treatments: List[TreatmentIn] = Field(min_length=1)
    engines: List[str] = Field(min_length=1)
    replicates: Literal[1, 3, 5] = 3
    seed_base: int = 42
    pocket: Optional[CampaignBoxIn] = None
    control_group: List[str] = Field(default_factory=list)
    controls_first: bool = False
    notes: Optional[str] = None
    launch: bool = True
    decisions: Dict[str, Dict[str, str]] = Field(
        default_factory=dict, description="answered decisions of the start gate, as at `POST /api/runs`: kind -> molecule name -> option id")


class CampaignSummaryOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    name: str
    status: str
    base_receptor_id: str
    library_id: str
    replicates: int
    n_treatments: int
    n_engines: int
    n_active_cells: int
    n_deduplicated_cells: int
    n_runs: int
    created_at: str


class CampaignListOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    rows: List[CampaignSummaryOut]


class CampaignPreflightOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    n_treatments: int
    n_engines: int
    replicates: int
    n_ligands: int
    n_total_cells: int
    n_active_cells: int
    n_deduplicated_cells: int
    n_runs_to_launch: int
    applicability: List[Dict[str, Any]] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)


class CampaignDetailOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    name: str
    status: str
    base_receptor_id: str
    library_id: str
    replicates: int
    seed_base: int
    treatments: List[Dict[str, Any]]
    engines: List[Dict[str, Any]]
    cells: List[Dict[str, Any]]
    matrix_rows: List[Dict[str, Any]]
    scale_warning: Optional[str] = None
    created_at: Optional[str] = None
    preflight: Optional[CampaignPreflightOut] = None


class CampaignDeleteOut(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ok: bool
    id: str


def _cstore() -> camp_mod.CampaignStore:
    return camp_mod.CampaignStore(store().path)


def _validate_inputs(base_receptor_id: str, library_id: str, engines: List[str]) -> tuple:
    try:
        rec_doc = targets.load(base_receptor_id)
    except targets.TargetError as exc:
        raise LigandryError(exc.status, exc.code, exc.title, cause=exc.cause, subject=Subject(kind="target", id=base_receptor_id)) from exc
    try:
        ligands = load_ligands(library_id)
    except Exception as exc:
        raise LigandryError(404, "E_NOT_FOUND", f"Molecule set '{library_id}' not found.", cause=str(exc)) from exc
    if not ligands:
        raise LigandryError(422, "E_NO_LIGANDS", "Molecule set is empty.")
    unknown = [e for e in engines if e not in REGISTRY]
    if unknown:
        raise LigandryError(422, "E_ENGINE_UNKNOWN", f"Unknown engine(s): {', '.join(unknown)}.")
    return rec_doc, ligands


@router.get("", response_model=CampaignListOut)
def list_campaigns() -> Dict[str, List[Dict[str, Any]]]:
    reconcile_running()                       # a screen left running or queued by a process that is gone reads as it is: interrupted
    cstore = _cstore()
    rstore = store()
    try:
        rows: List[Dict[str, Any]] = []
        for c in cstore.list_campaigns():
            detail = camp_mod.campaign_detail(cstore, rstore, c["id"], prefix=prefix_dir())
            if not detail:
                continue
            cells = detail["cells"]
            active_cells = [x for x in cells if x["active"]]
            rows.append({
                "id": detail["id"],
                "name": detail["name"],
                "status": detail["status"],
                "base_receptor_id": detail["base_receptor_id"],
                "library_id": detail["library_id"],
                "replicates": detail["replicates"],
                "n_treatments": len(detail["treatments"]),
                "n_engines": len(detail["engines"]),
                "n_active_cells": len(active_cells),
                "n_deduplicated_cells": len(cells) - len(active_cells),
                "n_runs": sum(x["n_runs"] for x in active_cells),
                "created_at": detail["created_at"],
            })
        return {"rows": rows}
    finally:
        cstore.close()


@router.post("/preflight", response_model=CampaignPreflightOut)
def preflight_campaign(body: CampaignPreflightIn) -> Dict[str, Any]:
    _rec_doc, ligands = _validate_inputs(body.base_receptor_id, body.library_id, body.engines)
    return camp_mod.preflight_summary(
        [t.model_dump() for t in body.treatments],
        body.engines,
        body.replicates,
        len(ligands),
    )


@router.post("", status_code=201, response_model=CampaignDetailOut)
def create_campaign(body: CampaignIn) -> Dict[str, Any]:
    rec_doc, ligands = _validate_inputs(body.base_receptor_id, body.library_id, body.engines)
    box = None
    if body.pocket is not None:
        box = {"center": list(body.pocket.center), "size": list(body.pocket.size)}
    elif rec_doc.get("saved_boxes"):
        b0 = rec_doc["saved_boxes"][0]
        box = {"center": list(b0["center"]), "size": list(b0["size"])}
    elif (rec_doc.get("analysis") or {}).get("bounding_box"):
        bb = rec_doc["analysis"]["bounding_box"]
        box = {"center": list(bb["center"]), "size": list(bb["size"])}

    campaign_id = camp_mod.make_campaign_id()
    treatments_raw = [t.model_dump() for t in body.treatments]
    matrix = camp_mod.applicability_matrix(treatments_raw, body.engines, campaign_id=campaign_id)

    variants_by_tid: Dict[str, Dict[str, Any]] = {}
    for t in treatments_raw:
        try:
            variants_by_tid[t["id"]] = targets.materialize_variant(
                body.base_receptor_id,
                waters=t["waters"],
                selected_waters=t.get("selected_waters") or [],
                prefix=get_home(),
                prepare_pdbqt=True,
            )
        except targets.TargetError as exc:
            raise LigandryError(exc.status, exc.code, exc.title, cause=exc.cause, effect=exc.effect,
                                fixes=[Fix(**f) for f in exc.fixes], current=exc.current) from exc

    rstore = store()
    cstore = _cstore()
    lig_dicts = [
        {"name": l.name, "smiles": l.smiles, "sequence": l.sequence, "path": str(l.path) if l.path else None}
        for l in ligands
    ]
    control_roles = {}
    for c_name in body.control_group:
        control_roles[c_name] = "control_binder"

    # The same gate as `POST /api/runs`: unknown engines, an empty set, and a supplied PDBQT that would be docked as one rigid
    # piece without a recorded choice (`decisions` carries the answers). Nothing is created when it refuses.
    gate_body = runs_api.RunIn(name=body.name, target_id=body.base_receptor_id, library_id=body.library_id, decisions=body.decisions,
                               engines=[runs_api.EngineIn(engine_id=e) for e in body.engines])
    verdict = runs_api.legacy_gate(gate_body, ligands)
    gate = {k: v for k, v in verdict.items() if k != "skips"}

    cells_to_store: List[Dict[str, Any]] = []
    created: List[Tuple[str, Dict[str, Any]]] = []           # (screen id, its configuration) of every screen row made, in order
    launched: List[str] = []
    try:
        # Held from the first row to the last launch: a read that reconciles runs (every list does) cannot see a screen that
        # is made but not yet registered, and a screen is never launched before its campaign exists.
        with runs_api.LAUNCH_LOCK:
            for cell in matrix:
                vinfo = variants_by_tid[cell["treatment_id"]]
                run_ids: List[str] = []
                if cell["active"]:
                    rec_file = vinfo.get("pdbqt") or vinfo["cleaned_pdb"]
                    for rep_idx in range(body.replicates):
                        seed = body.seed_base + rep_idx
                        run_name = f"{body.name} · {cell['treatment_label']} · {cell['engine_id']} · seed {seed}"
                        run_cfg = {
                            "name": run_name,
                            "receptor": vinfo["cleaned_pdb"],
                            "prepared_receptor_path": rec_file,
                            "receptor_id": body.base_receptor_id,
                            "target_id": body.base_receptor_id,
                            "library_id": body.library_id,
                            "ligands": lig_dicts,
                            "engines": [{"engine_id": cell["engine_id"], "params": {"seed": seed}, "seeds": [seed],
                                         "skip": dict(verdict["skips"])}],
                            "box": box,
                            "ph": float((rec_doc.get("choices") or {}).get("ph", targets.DEFAULT_PH)),
                            "histidines": targets.active_histidines(rec_doc),           # the forms the user chose: the run prepares the variant with them
                            "keep_waters": runs_api.water_kept(cell["waters"]),
                            "selected_waters": cell["selected_waters"],
                            "controls": list(body.control_group),
                            "controls_first": bool(body.controls_first),
                            "control_roles": control_roles,
                            "decisions": body.decisions,
                            "campaign_id": campaign_id,
                            "cell_id": cell["cell_id"],
                            "treatment_id": cell["treatment_id"],
                        }
                        rid = rstore.create_run(
                            run_name,
                            run_cfg,
                            tags=["campaign", f"campaign:{campaign_id}", f"treatment:{cell['treatment_id']}"],
                            meta={
                                "campaign_id": campaign_id,
                                "cell_id": cell["cell_id"],
                                "treatment_id": cell["treatment_id"],
                                "treatment_label": cell["treatment_label"],
                                "waters": cell["waters"],
                                "seeds": {cell["engine_id"]: {"value": seed, "source": "campaign", "planned": [seed]}},
                                "gate": gate,
                                "target_name": rec_doc.get("name"),
                            },
                            replicate_group=cell["replicate_group"],
                        )
                        created.append((rid, run_cfg))
                        # sealed like any other screen (its set is named by id: the inline copy of the molecules stays out of it)
                        record = runs_api._seal(None, rid, {**{k: v for k, v in run_cfg.items() if k != "ligands"}, "gate": gate})
                        rstore.set_record(rid, record, plan_hash=record.get("plan_hash"))
                        run_ids.append(rid)

                cells_to_store.append({
                    **cell,
                    "run_ids": run_ids,
                    "variant_info": {
                        "variant_id": vinfo["variant_id"],
                        "waters_kept": vinfo["waters_kept"],
                        "waters_removed": vinfo["waters_removed"],
                        "has_pdbqt": bool(vinfo.get("pdbqt")),
                    },
                })

            cstore.create(
                {
                    "id": campaign_id,
                    "name": body.name,
                    "base_receptor_id": body.base_receptor_id,
                    "library_id": body.library_id,
                    "replicates": body.replicates,
                    "seed_base": body.seed_base,
                    "config": {
                        "treatments": treatments_raw,
                        "engines": list(body.engines),
                        "box": box,
                        "control_group": list(body.control_group),
                        "controls_first": bool(body.controls_first),
                        "notes": body.notes,
                        "ligands": [{"name": l.name} for l in ligands],
                    },
                },
                cells_to_store,
            )
            if body.launch:
                for rid, run_cfg in created:
                    runs_api._launch(rid, run_cfg, ligands=ligands)
                    launched.append(rid)
        detail = camp_mod.campaign_detail(cstore, rstore, campaign_id, prefix=prefix_dir())
        assert detail is not None
        detail["preflight"] = camp_mod.preflight_summary(treatments_raw, body.engines, body.replicates, len(ligands))
        return detail
    except BaseException:
        _roll_back(rstore, cstore, campaign_id, [rid for rid, _ in created], launched)
        raise
    finally:
        cstore.close()


def _roll_back(rstore: Any, cstore: Any, campaign_id: str, run_ids: List[str], launched: List[str]) -> None:
    """A campaign that could not be created leaves nothing behind: the screens already launched are stopped (and waited for,
    a screen that is running cannot be deleted), then every screen row, its folder and the campaign are removed. A screen that
    does not stop in time keeps its row, and then the campaign row too, so no screen is left without its campaign."""
    threads = []
    for rid in launched:
        camp = runstate.campaign(rid)
        if camp is not None:
            try:
                camp.stop(keep_partial=False)
            except Exception:                                       # noqa: BLE001  rolling back must go on
                pass
            threads.append(getattr(camp, "thread", None))
    for thread in threads:
        if thread is not None:
            thread.join(15)
    still_running = False
    for rid in run_ids:
        if rid in runstate.active():
            still_running = True
            continue
        shutil.rmtree(runstate.run_dir(rid), ignore_errors=True)
        rstore.delete_run(rid)
        runstate.forget(rid)
    if not still_running:
        cstore.delete_campaign(campaign_id)


@router.get("/{campaign_id}", response_model=CampaignDetailOut)
def get_campaign(campaign_id: str) -> Dict[str, Any]:
    reconcile_running()
    cstore = _cstore()
    try:
        detail = camp_mod.campaign_detail(cstore, store(), campaign_id, prefix=prefix_dir())
        if detail is None:
            raise LigandryError(404, "E_NOT_FOUND", f"Campaign '{campaign_id}' not found.")
        return detail
    finally:
        cstore.close()


@router.delete("/{campaign_id}", response_model=CampaignDeleteOut)
def delete_campaign(campaign_id: str) -> Dict[str, Any]:
    cstore = _cstore()
    try:
        deleted = cstore.delete_campaign(campaign_id)
        if not deleted:
            raise LigandryError(404, "E_NOT_FOUND", f"Campaign '{campaign_id}' not found.")
        return {"ok": True, "id": campaign_id}
    finally:
        cstore.close()
