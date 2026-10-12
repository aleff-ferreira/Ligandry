"""Run lifecycle endpoints: start, list, control, stream events (SSE), ranked results."""

from __future__ import annotations

import asyncio
import json
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ..consensus import PRESETS, Term, combine
from ..engines import REGISTRY, Box, Ligand
from ..installer import get_home
from ..runner import Campaign, EngineRun
from ..runstore import RunStore

router = APIRouter(prefix="/api/runs", tags=["runs"])

_LOCK = threading.Lock()
_STORES: Dict[Path, RunStore] = {}
_ACTIVE: Dict[str, Campaign] = {}
_EVENTS: Dict[str, List[dict]] = {}


def store() -> RunStore:
    db = get_home() / "ligandry.db"
    with _LOCK:
        if db not in _STORES:
            _STORES[db] = RunStore(db)
        return _STORES[db]


class LigandIn(BaseModel):
    name: str
    smiles: Optional[str] = None
    path: Optional[str] = None


class EngineIn(BaseModel):
    engine_id: str
    params: Dict[str, Any] = Field(default_factory=dict)
    workers: int = 1
    batch_size: int = 500
    timeout: Optional[float] = None


class BoxIn(BaseModel):
    center: List[float] = Field(min_length=3, max_length=3)
    size: List[float] = Field(min_length=3, max_length=3)


class RunIn(BaseModel):
    name: str
    receptor: str
    ligands: List[LigandIn] = Field(min_length=1)
    engines: List[EngineIn] = Field(min_length=1)
    box: Optional[BoxIn] = None


@router.post("", status_code=201)
def start_run(body: RunIn) -> dict:
    unknown = [e.engine_id for e in body.engines if e.engine_id not in REGISTRY]
    if unknown:
        raise HTTPException(422, f"Unknown engine(s): {', '.join(unknown)}")
    if not Path(body.receptor).is_file():
        raise HTTPException(422, f"Receptor file not found: {body.receptor}")
    st, home = store(), get_home()
    run_id = st.create_run(body.name, body.model_dump())
    _EVENTS[run_id] = []
    campaign = Campaign(
        st, run_id, Path(body.receptor),
        [Ligand(l.name, l.smiles, Path(l.path) if l.path else None) for l in body.ligands],
        [EngineRun(e.engine_id, e.params, e.workers, e.batch_size, None, e.timeout) for e in body.engines],
        prefix=home, workdir=home / "runs" / run_id,
        box=Box(tuple(body.box.center), tuple(body.box.size)) if body.box else None,
        on_event=_EVENTS[run_id].append)
    _ACTIVE[run_id] = campaign

    def work() -> None:
        try:
            campaign.run()
        except Exception:                                            # noqa: BLE001  status already persisted
            pass
        finally:
            _ACTIVE.pop(run_id, None)

    threading.Thread(target=work, daemon=True, name=f"run-{run_id}").start()
    return {"id": run_id}


@router.get("")
def list_runs() -> list:
    return [{k: v for k, v in r.items() if k != "config"} for r in store().list_runs()]


def _get(run_id: str) -> dict:
    run = store().get_run(run_id)
    if not run:
        raise HTTPException(404, f"Unknown run '{run_id}'")
    return run


@router.get("/{run_id}")
def get_run(run_id: str) -> dict:
    run = _get(run_id)
    rows = store().results(run_id)
    run["counts"] = {"done": sum(r["status"] == "done" for r in rows),
                     "failed": sum(r["status"] == "failed" for r in rows)}
    return run


def _control(run_id: str, action: str) -> dict:
    _get(run_id)
    campaign = _ACTIVE.get(run_id)
    if not campaign:
        raise HTTPException(409, "Run is not active")
    getattr(campaign, action)()
    return {"ok": True}


@router.post("/{run_id}/stop")
def stop(run_id: str) -> dict:
    return _control(run_id, "stop")


@router.post("/{run_id}/pause")
def pause(run_id: str) -> dict:
    return _control(run_id, "pause")


@router.post("/{run_id}/resume")
def resume(run_id: str) -> dict:
    return _control(run_id, "resume")


@router.get("/{run_id}/events")
async def events(run_id: str) -> StreamingResponse:
    _get(run_id)

    async def gen():
        i = 0
        while True:
            buf = _EVENTS.get(run_id)
            if buf is None:                       # not in memory (e.g. after restart): nothing to replay
                yield "event: end\ndata: {}\n\n"
                return
            while i < len(buf):
                ev = buf[i]
                i += 1
                yield f"data: {json.dumps(ev, default=str)}\n\n"
                if ev["type"] == "run_finished":
                    return
            await asyncio.sleep(0.1)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/{run_id}/results")
def results(run_id: str, preset: Optional[str] = None, method: str = "minmax") -> dict:
    _get(run_id)
    if preset is not None and preset not in PRESETS:
        raise HTTPException(422, f"Unknown preset '{preset}'. Available: {', '.join(PRESETS)}")
    if method not in ("minmax", "rank"):
        raise HTTPException(422, "method must be 'minmax' or 'rank'")
    table = store().score_table(run_id)
    out: Dict[str, Any] = {"results": store().results(run_id)}
    if preset:
        out["ranking"] = combine(table, PRESETS[preset], method)
    return out
