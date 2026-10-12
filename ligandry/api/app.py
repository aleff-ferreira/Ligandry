"""FastAPI application: system info, component manager and engine registry."""

from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, HTTPException

from .. import __version__
from ..components import Catalog, rate
from ..engines import REGISTRY
from ..installer import Prefix, get_home
from .runs import router as runs_router
from ..system import detect

app = FastAPI(title="Ligandry", version=__version__)
app.include_router(runs_router)


def _prefix() -> Prefix:
    return Prefix(get_home())


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "version": __version__}


@app.get("/api/system")
def system() -> dict:
    return detect().to_dict()


@app.get("/api/components")
def components() -> list:
    info, installed = detect(), set(_prefix().installed())
    out = []
    for c in Catalog.load().components.values():
        compat = rate(c, info)
        out.append({"id": c.id, "name": c.name, "group": c.group, "description": c.description,
                    "size_mb": c.size_mb, "requires": c.requires, "installed": c.id in installed,
                    "status": compat.status, "reasons": compat.reasons,
                    "remote_possible": compat.remote_possible})
    return out


@app.get("/api/engines")
def engines() -> list:
    prefix = _prefix().root
    out = []
    for e in REGISTRY.values():
        st = e.detect(prefix)
        out.append({"id": e.id, "name": e.name, "component": e.component,
                    "capabilities": sorted(e.capabilities), "installed": st.installed,
                    "message": st.message})
    return out


@app.get("/api/engines/{engine_id}/schema")
def engine_schema(engine_id: str) -> dict:
    engine = REGISTRY.get(engine_id)
    if not engine:
        raise HTTPException(404, f"Unknown engine '{engine_id}'")
    return engine.schema()
