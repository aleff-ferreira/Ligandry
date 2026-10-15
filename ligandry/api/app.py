"""The FastAPI application: routers, the error object, the session guard, the core routes and the served interface.

Every router module that exists under ``ligandry.api`` is included (a stream that has not landed yet is simply
absent), the error handlers of ``errors`` wrap every failure into the one error object, the guard of ``session``
runs before any router, and the built interface is mounted last so API routes take precedence. A placeholder page
(``<meta name="ligandry-placeholder">``) is never served: an empty page is worse than an error (UX_SPEC 3.2).
"""

from __future__ import annotations

import importlib
import importlib.util
import os
from dataclasses import asdict
from pathlib import Path
from typing import Any, Dict, Iterator, List, Literal, Optional, Tuple

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import HTMLResponse

from .. import __version__
from ..components import Catalog, rate
from ..engines import REGISTRY
from ..installer import Prefix, get_home
from ..system import detect
from . import capabilities, errors
from .session import SessionGuard

ROUTER_MODULES = ("session", "jobs", "install", "preflight", "plan", "drafts", "receptors", "samples", "libraries",
                  "runs", "poses", "exports", "engines")
PLACEHOLDER_META = 'name="ligandry-placeholder"'
NO_INTERFACE = "This install has no web interface. Reinstall Ligandry."
IMMUTABLE = "public, max-age=31536000, immutable"
WebState = Literal["placeholder", "built", "missing"]


# ---- the served interface -------------------------------------------------------------------------------------------------
def web_dir() -> Path:
    """The build of apps/web, shipped inside the package; ``LIGANDRY_WEB_DIR`` points a dev server at a local build."""
    override = os.environ.get("LIGANDRY_WEB_DIR")
    return Path(override).expanduser() if override else Path(__file__).resolve().parent.parent / "web"


def web_state(directory: Path) -> WebState:
    index = directory / "index.html"
    if not index.is_file():
        return "missing"
    with index.open("r", errors="replace") as fh:
        head = fh.read(4096)
    return "placeholder" if PLACEHOLDER_META in head else "built"


class SPAFiles(StaticFiles):
    """Static files with the single-page-app fallback: unknown non-API paths get index.html so client-side routes
    survive a reload. index.html is never cached (``no-cache``); hashed assets under ``assets/`` never change
    (``immutable``), which is how the page updates on the next load without a stale shell (10.9)."""

    async def get_response(self, path, scope):
        try:
            response = await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            if exc.status_code != 404 or path.startswith("api/"):
                raise
            path = "index.html"
            response = await super().get_response(path, scope)
        if response.status_code == 404 and not path.startswith("api/"):
            path = "index.html"
            response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = IMMUTABLE if path.startswith("assets/") else "no-cache"
        return response


class NoInterface:
    """What is mounted instead of the page when the build is missing or is the placeholder."""

    def __init__(self, state: WebState):
        self.state = state

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"].startswith("/api/"):      # an unknown API path stays a JSON 404
            raise StarletteHTTPException(404)
        body = (f"<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Ligandry</title></head>"
                f"<body><h1>Ligandry</h1><p>{NO_INTERFACE}</p><p>The API is running: <a href=\"/docs\">/docs</a></p>"
                f"</body></html>")
        await HTMLResponse(body, status_code=503, headers={"Cache-Control": "no-cache"})(scope, receive, send)


# ---- core routes ----------------------------------------------------------------------------------------------------------
class HealthOut(BaseModel):
    status: Literal["ok"] = "ok"
    version: str
    web: WebState


class SystemOut(BaseModel):
    """Host facts from ``ligandry.system.detect`` (B2 extends them; extra fields pass through) plus the flags of 11.5."""
    model_config = ConfigDict(extra="allow")
    os: str
    distro: str
    arch: str
    wsl: bool
    python: str
    cpu_count: int
    gpus: List[Dict[str, Any]]
    tools: Dict[str, Optional[str]]
    capability_tokens: List[str]
    capabilities: Dict[str, bool]


class ComponentOut(BaseModel):
    id: str
    name: str
    group: str
    description: str
    size_mb: int
    requires: List[str]
    installed: bool
    status: str
    reasons: List[str]
    remote_possible: bool


class EngineOut(BaseModel):
    id: str
    name: str
    component: str
    capabilities: List[str]
    installed: bool
    message: Optional[str] = None


class EngineHealthOut(BaseModel):
    ok: bool
    message: str
    missing_libs: List[str]
    version: Optional[str] = None


def _prefix() -> Prefix:
    return Prefix(get_home())


def _core_routes(app: FastAPI, directory: Path) -> None:
    @app.get("/api/health", response_model=HealthOut)
    def health() -> HealthOut:
        """Liveness, version and whether a web interface is built, the placeholder or missing."""
        return HealthOut(version=__version__, web=web_state(directory))

    @app.get("/api/system", response_model=SystemOut)
    def system() -> Dict[str, Any]:
        facts = detect().to_dict()
        tokens = facts.pop("capabilities")
        return {**facts, "capability_tokens": tokens, "capabilities": capabilities.flags()}

    @app.get("/api/components", response_model=List[ComponentOut])
    def components() -> List[Dict[str, Any]]:
        info, installed = detect(), set(_prefix().installed())
        out = []
        for c in Catalog.load().components.values():
            compat = rate(c, info)
            out.append({"id": c.id, "name": c.name, "group": c.group, "description": c.description,
                        "size_mb": c.size_mb, "requires": c.requires, "installed": c.id in installed,
                        "status": compat.status, "reasons": compat.reasons, "remote_possible": compat.remote_possible})
        return out


def _legacy_engine_routes(app: FastAPI) -> None:
    """The engine routes as they are until ``ligandry.api.engines`` (B6) replaces them."""

    def _engine(engine_id: str):
        engine = REGISTRY.get(engine_id)
        if not engine:
            raise HTTPException(404, f"Unknown engine '{engine_id}'")
        return engine

    @app.get("/api/engines", response_model=List[EngineOut])
    def engines() -> List[Dict[str, Any]]:
        prefix = _prefix().root
        out = []
        for e in REGISTRY.values():
            st = e.detect(prefix)
            out.append({"id": e.id, "name": e.name, "component": e.component, "capabilities": sorted(e.capabilities),
                        "installed": st.installed, "message": st.message})
        return out

    @app.get("/api/engines/{engine_id}/schema", response_model=Dict[str, Any])
    def engine_schema(engine_id: str) -> Dict[str, Any]:
        return _engine(engine_id).schema()

    @app.get("/api/engines/{engine_id}/health", response_model=EngineHealthOut)
    def engine_health(engine_id: str) -> Dict[str, Any]:
        """Starts the installed binary (`--version` or equivalent) to confirm it loads; can take a few seconds."""
        return asdict(_engine(engine_id).health(_prefix().root))


def _routers() -> Iterator[Tuple[str, Any]]:
    for name in ROUTER_MODULES:
        if importlib.util.find_spec(f"ligandry.api.{name}") is None:          # that stream has not landed yet
            continue
        yield name, importlib.import_module(f"ligandry.api.{name}").router


def build_app(directory: Optional[Path] = None) -> FastAPI:
    directory = directory or web_dir()
    app = FastAPI(title="Ligandry", version=__version__)
    errors.install(app)
    app.add_middleware(SessionGuard)
    included = set()
    for name, router in _routers():
        app.include_router(router)
        included.add(name)
    _core_routes(app, directory)
    if "engines" not in included:
        _legacy_engine_routes(app)
    state = web_state(directory)
    if state == "built":
        app.mount("/", SPAFiles(directory=directory, html=True), name="web")
    else:
        app.mount("/", NoInterface(state), name="web")
    return app


WEB_DIR = web_dir()
app = build_app(WEB_DIR)
