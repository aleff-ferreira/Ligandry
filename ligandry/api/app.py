"""The FastAPI application: routers, the error object, the session guard, `/api/health` and the served interface.

Every module under ``ligandry.api`` that exports a ``router`` is included (a stream that has not landed yet is simply
absent; a module whose router is nested in another's, like ``results`` inside ``runs``, is listed in ``NESTED``), the
error handlers of ``errors`` wrap every failure into the one error object, the guard of ``session`` runs before any
router, and the built interface is mounted last so API routes take precedence. A placeholder page
(``<meta name="ligandry-placeholder">``) is never served: an empty page is worse than an error (UX_SPEC 3.2), and
``/api/health`` says which of ``built``, ``placeholder`` or ``missing`` the page this process serves is (decided once,
when the application is built: the answer and the page cannot disagree).

FastAPI's ``/docs`` and ``/redoc`` are not served: they load swagger-ui and redoc from a CDN, unpinned, inside Ligandry's own
origin, where the session cookie authorises the whole API, and nothing in Settings, Privacy says so. The schema stays at
``/openapi.json`` for the tooling that diffs it (``npm run gen:api -- --live``); the guard checks its ``Host``.
"""

from __future__ import annotations

import hashlib

import importlib
import os
import pkgutil
import time
from pathlib import Path
from typing import Any, Dict, Iterator, List, Literal, Optional, Tuple

from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRoute
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.datastructures import Headers
from starlette.responses import HTMLResponse
from starlette.staticfiles import NotModifiedResponse

from .. import __version__
from ..components import Catalog, rate
from ..installer import Prefix, get_home
from ..system import detect
from . import errors
from .machine import STARTED_MONOTONIC
from .session import SessionGuard
from .uploadlimit import UploadLimit

# Included first, in this order, so a more specific router never hides behind a generic one; every other module
# under ligandry.api with a `router` follows alphabetically.
FIRST = ("session", "jobs", "install", "preflight", "plan", "drafts", "receptors", "samples", "libraries", "runs",
         "poses", "exports", "engines", "messages", "machine", "settings")
NESTED = {"results"}                     # routers another module includes (runs.py includes results.router)
PLACEHOLDER_META = 'name="ligandry-placeholder"'
NO_INTERFACE = "This install has no web interface. Reinstall Ligandry."
IMMUTABLE = "public, max-age=31536000, immutable"
FEATURES_URL = "/api/system"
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


def is_page_route(path: str, scope: dict) -> bool:
    """Whether an unknown path may be answered with the page: a route of the single-page app, not a file that is missing.
    After an update a tab that stayed open asks for a hashed bundle that is gone; the shell answered 200 text/html and the
    browser failed on "Unexpected token <" instead of knowing the file was not there. Nothing under ``assets/`` is a route,
    and neither is a name with an extension unless the browser is opening it as a page (``/targets/1abc.v2``)."""
    if path.startswith(("api/", "assets/")) or path in ("api", "assets"):
        return False
    if "." not in path.rsplit("/", 1)[-1]:
        return True
    return "text/html" in Headers(scope=scope).get("accept", "")


class SPAFiles(StaticFiles):
    """Static files with the single-page-app fallback: unknown paths that are routes of the page (``is_page_route``) get
    index.html so client-side routes survive a reload; a file that is not there is a 404. index.html is never cached
    (``no-cache``); hashed assets under ``assets/`` never change (``immutable``), which is how the page updates on the
    next load without a stale shell (10.9)."""

    def file_response(self, full_path, stat_result, scope, status_code=200):
        if Path(full_path).name != "index.html":
            return super().file_response(full_path, stat_result, scope, status_code)
        # A packaged shell can change content while retaining its byte length and install timestamp.
        body = Path(full_path).read_bytes()
        etag = '"' + hashlib.sha256(body).hexdigest() + '"'
        page = HTMLResponse(body, status_code=status_code, headers={"ETag": etag})
        if self.is_not_modified(page.headers, Headers(scope=scope)):
            return NotModifiedResponse(page.headers)
        return page

    async def get_response(self, path, scope):
        try:
            response = await super().get_response(path, scope)
            missing = response.status_code == 404
        except StarletteHTTPException as exc:
            if exc.status_code != 404:
                raise
            missing = True
        if missing:
            if not is_page_route(path, scope):
                raise StarletteHTTPException(404)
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
                f"<body><h1>Ligandry</h1><p>{NO_INTERFACE}</p><p>The API is running.</p></body></html>")
        await HTMLResponse(body, status_code=503, headers={"Cache-Control": "no-cache"})(scope, receive, send)


# ---- core routes ----------------------------------------------------------------------------------------------------------
class HealthOut(BaseModel):
    """Liveness (public, no cookie). `web` says whether the page can be served; contract 12 adds the last two fields."""
    status: Literal["ok"] = "ok"
    version: str
    web: WebState
    uptime_s: float
    features_url: str = Field(FEATURES_URL, description="where the capability flags are (`features` of GET /api/system)")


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


def _prefix() -> Prefix:
    return Prefix(get_home())


def _core_routes(app: FastAPI, state: WebState, have: set) -> None:
    @app.get("/api/health", response_model=HealthOut)
    def health() -> HealthOut:
        """Liveness, version and whether the web interface this process serves is built, the placeholder or missing. The
        uptime is measured on the monotonic clock (WSL2 steps the wall clock), from the same start as `/api/status`."""
        return HealthOut(version=__version__, web=state, uptime_s=round(max(0.0, time.monotonic() - STARTED_MONOTONIC), 1))

    if ("GET", "/api/components") not in have:         # until B2's install.py serves the changed version (contract 4.7)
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


def router_modules() -> List[str]:
    """Every module under ligandry.api that exports an `APIRouter` named `router`, in inclusion order."""
    from . import __path__ as api_path

    found = {m.name for m in pkgutil.iter_modules(api_path) if not m.name.startswith("_")}
    ordered = [name for name in FIRST if name in found] + sorted(found - set(FIRST))
    out = []
    for name in ordered:
        if name in NESTED:
            continue
        module = importlib.import_module(f"ligandry.api.{name}")
        if isinstance(getattr(module, "router", None), APIRouter):
            out.append(name)
    return out


def _routers() -> Iterator[Tuple[str, APIRouter]]:
    for name in router_modules():
        yield name, importlib.import_module(f"ligandry.api.{name}").router


class ServedRoute:
    """One operation as the application serves it: the full path (include prefixes applied) and the `APIRoute`."""

    def __init__(self, path: str, route: APIRoute):
        self.path, self.route = path, route
        self.methods = set(route.methods or ())

    def __repr__(self) -> str:
        return f"ServedRoute({'/'.join(sorted(self.methods))} {self.path})"


def api_routes(app: FastAPI) -> List[ServedRoute]:
    """Every operation the application serves, through included and nested routers. FastAPI keeps an included
    router as one entry of `app.routes` (`_IncludedRouter`, with the include prefix in its context) since 0.14x,
    so a flat scan of `app.routes` sees only the application's own routes."""
    out: List[ServedRoute] = []

    def walk(routes, prefix: str) -> None:
        for route in routes:
            if isinstance(route, APIRoute):
                out.append(ServedRoute(prefix + route.path, route))
                continue
            inner = getattr(route, "original_router", None)
            if inner is not None:
                context = getattr(route, "include_context", None)
                walk(inner.routes, prefix + (getattr(context, "prefix", "") or ""))
            elif isinstance(route, APIRouter):
                walk(route.routes, prefix + (route.prefix or ""))

    walk(app.routes, "")
    return out


def build_app(directory: Optional[Path] = None) -> FastAPI:
    directory = directory or web_dir()
    app = FastAPI(title="Ligandry", version=__version__, docs_url=None, redoc_url=None)      # see the module docstring
    errors.install(app)
    app.add_middleware(UploadLimit)               # the guards are added inside out: the session guard sees a request first, then this one
    app.add_middleware(SessionGuard)
    for _name, router in _routers():
        app.include_router(router)
    have = {(method, route.path) for route in api_routes(app) for method in route.methods}
    state = web_state(directory)                 # decided once: the mount below and `/api/health` report the same thing
    _core_routes(app, state, have)
    if state == "built":
        app.mount("/", SPAFiles(directory=directory, html=True), name="web")
    else:
        app.mount("/", NoInterface(state), name="web")
    return app


WEB_DIR = web_dir()
app = build_app(WEB_DIR)
