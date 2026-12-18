"""Registered web workbench. One ASGI worker, private socket per account, no public native port."""
import asyncio
import json
import os
import re
import time
from contextlib import asynccontextmanager, suppress
from types import SimpleNamespace
from urllib.parse import quote

import httpx
from asgiref.sync import sync_to_async
from django.core.asgi import get_asgi_application
from starlette.applications import Starlette
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException
from starlette.requests import ClientDisconnect, Request
from starlette.responses import JSONResponse, RedirectResponse, Response, StreamingResponse
from starlette.routing import Mount

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "pilot.settings")
accounts = get_asgi_application()

from django.conf import settings
from django.contrib.auth import get_user
from django.contrib.sessions.backends.db import SessionStore
from django.db import close_old_connections
from ligandry.api.app import SPAFiles, web_dir
from . import approvals, capacity, workspaces

files = SPAFiles(directory=str(web_dir()), html=True)
MAX_UPLOAD = int(float(os.environ.get("LIGANDRY_PILOT_MAX_UPLOAD_MIB") or 16) * (1 << 20))
MAX_JSON = 1 << 20
READ = re.compile(r"/api/(?:(?:jobs|plan|home|runs|drafts|receptors|libraries|exports|engines|protonation|cabs)(?:/.*)?|"
                  r"system|status|network|settings(?:/policies)?|components|preflight|install/current|devices|health|"
                  r"samples|compare|consensus/presets|messages|defaults|campaigns|validity/reference|storage|profiles)")
WRITE = {
    "POST": re.compile(r"/api/(?:jobs/[^/]+/cancel|preflight/recheck|plan|plan/[^/]+/ligands/[^/]+/whatif|"
                       r"plan/rules/preview|home/attention/[^/]+/snooze|drafts|receptors|"
                       r"protonation/analyses(?:/[0-9a-f]{24}/(?:sdf|libraries))?|"
                       r"receptors/[^/]+/(?:prepare|reference|box/(?:suggest|check)|pockets(?:/save|/p2rank)?)|"
                       r"samples/[^/]+/open|libraries|libraries/[^/]+/(?:mapping|validate|files|depictions|subset|"
                       r"selection|filters/preview|flex-sample)|runs|runs/estimate|runs/[^/]+/(?:stop|pause|resume|duplicate|"
                       r"followup|exports(?:/preview)?|ranking|record/verify)|cabs/estimate|cabs/studies|"
                       r"cabs/studies/[^/]+/(?:cancel|models/[0-9]+/target))"),
    "PUT": re.compile(r"/api/(?:settings|drafts/[^/]+)"),
    "PATCH": re.compile(r"/api/(?:runs/[^/]+(?:/record)?|drafts/[^/]+|receptors/[^/]+|libraries/[^/]+/ligands/[^/]+)"),
    "DELETE": re.compile(r"/api/(?:home/attention/snoozes|drafts/[^/]+|receptors/[^/]+(?:/pockets/[^/]+)?|"
                         r"libraries/[^/]+|runs/[^/]+|cabs/studies/[^/]+)"),
}
UPLOAD = re.compile(r"/api/(?:receptors(?:/[^/]+/reference)?|libraries(?:/[^/]+/files)?)")
FORWARD = ("content-type", "x-ligandry-upload", "last-event-id", "if-match", "if-none-match", "accept")
RETURN = ("content-type", "content-length", "content-disposition", "etag", "retry-after", "last-modified")
PRIVATE = {"cache-control": "private, no-store, no-transform", "x-robots-tag": "noindex, nofollow",
           "x-content-type-options": "nosniff", "referrer-policy": "same-origin",
           "content-security-policy": "frame-ancestors 'self'; base-uri 'none'; object-src 'none'",
           "cross-origin-resource-policy": "same-origin", "strict-transport-security": "max-age=31536000"}


def account_id(key):
    # get_user checks session expiry, authentication backend, active status and password hash.
    if not key or not re.fullmatch("[a-z0-9]{32}", key):
        return None
    close_old_connections()
    try:
        actor = get_user(SimpleNamespace(session=SessionStore(session_key=key)))
        return actor.pk if actor.is_authenticated and actor.is_active else None
    finally:
        close_old_connections()


identity = sync_to_async(account_id, thread_sensitive=False)


def error(status, title):
    return JSONResponse({"code": f"STATION_{status}", "title": title, "detail": title, "severity": "blocker",
                         "fixes": []}, status_code=status, headers=PRIVATE)


async def payload(request, path):
    multipart = request.headers.get("content-type", "").split(";")[0].strip().lower() == "multipart/form-data"
    if multipart and (not UPLOAD.fullmatch(path) or request.headers.get("x-ligandry-upload") != "1"):
        raise HTTPException(403, "Use the workbench upload control.")
    limit = MAX_UPLOAD if multipart else MAX_JSON
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > limit:
            raise HTTPException(413, "The workbench accepts uploads up to 16 MiB and JSON up to 1 MiB.")
        body.extend(chunk)
    data = bytes(body)
    if multipart:
        async def replay():
            return {"type": "http.request", "body": data, "more_body": False}

        async with Request(request.scope, replay).form(max_files=32, max_fields=20) as form:
            for _, value in form.multi_items():
                if isinstance(value, UploadFile):
                    filename = (value.filename or "").lower()
                    if filename.endswith((".zip", ".tar", ".gz", ".xz", ".bz2", ".tgz", ".zst")):
                        raise HTTPException(422, "Please upload uncompressed structure or molecule files.")
    elif path == "/api/receptors" and request.method == "POST":
        raise HTTPException(403, "Upload a structure file. Online structure search is disabled.")
    elif path in ("/api/settings", "/api/runs", "/api/cabs/studies"):
        try:
            doc = json.loads(data)
        except (ValueError, RecursionError):
            raise HTTPException(400, "Expected a JSON object.") from None
        if not isinstance(doc, dict):
            raise HTTPException(400, "Expected a JSON object.")
        if path == "/api/settings" and set(doc) != {"appearance"}:
            raise HTTPException(403, "The host manages workstation settings. Appearance can be changed here.")
        if path == "/api/runs" and not doc.get("plan_id"):
            raise HTTPException(422, "Review a plan before starting a screen.")
    return data


async def proxy(request, send, account, key, operator=False, target="auto"):
    path, method = request.scope["path"], request.method
    reading = method in ("HEAD", "GET")
    allowed = READ if reading else WRITE.get(method)
    if allowed is None or not allowed.fullmatch(path):
        raise HTTPException(403, "This operation is unavailable on the shared workstation.")
    async with workspaces.acquire(account) as station:
        if station.leases > 24:
            raise HTTPException(429, "Too many open requests. Close unused tabs and try again.")
        body = b""
        if not reading:
            if station.uploads >= 3:
                raise HTTPException(429, "Wait for pending changes to finish.")
            station.uploads += 1
            try:
                if method != "DELETE" and await asyncio.to_thread(workspaces.full, station.home):
                    raise HTTPException(413, "Workspace full. Download results and remove unused screens or files.")
                body = await asyncio.wait_for(payload(request, path), 60)
            finally:
                station.uploads -= 1
        if not reading:
            held = await approvals.hold(station, account, operator, method, path, request.headers.get("content-type", ""), body, PRIVATE)
            if held is not None:                                  # a job waits for the operator: nothing is sent to the process
                return await held(request.scope, request.receive, send)
        headers = {name: request.headers[name] for name in FORWARD if name in request.headers}
        # All internal assignment headers are created here. Browser input never
        # supplies the private pin or sets a native device or server path.
        if target != "auto":
            estimate = await station.client.post("/api/runs/estimate", content=body, headers={"content-type": "application/json"})
            if estimate.status_code != 200:
                return await JSONResponse(estimate.json(), status_code=estimate.status_code, headers=PRIVATE)(request.scope, request.receive, send)
            engines = capacity.engines_for(estimate.json())
            headers["x-ligandry-assignment"] = await asyncio.to_thread(capacity.resolve, target, engines)
        headers["accept-encoding"] = "identity"
        target = quote(path, safe="/") + ("?" + request.scope["query_string"].decode("ascii") if request.scope["query_string"] else "")
        async with station.client.stream(method, target, headers=headers, content=body) as upstream:
            headers = {name: upstream.headers[name] for name in RETURN if name in upstream.headers}
            headers.update(PRIVATE)
            headers["content-security-policy"] = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; sandbox"
            if upstream.status_code == 500:
                raise HTTPException(500, "The workstation could not complete this operation.")
            if "text/event-stream" in headers.get("content-type", ""):
                headers["x-accel-buffering"] = "no"

            async def chunks():
                checked = time.monotonic()
                async for chunk in upstream.aiter_raw():
                    if time.monotonic() - checked >= 15:
                        if await identity(key) != account:
                            break
                        checked = time.monotonic()
                    yield chunk

            response = StreamingResponse(chunks(), status_code=upstream.status_code, headers=headers)
            await response(request.scope, request.receive, send)


async def gateway(scope, receive, send):
    if scope["type"] != "http":
        return await send({"type": "websocket.close", "code": 1008})
    req = Request(scope, receive)
    path = scope["path"]
    host = req.headers.get("host", "")
    local = re.fullmatch(r"(localhost|127\.0\.0\.1)(:\d+)?", host)
    secure = req.headers.get("x-forwarded-proto", scope["scheme"]) == "https"
    origin = ("https://" if secure else "http://") + host
    try:
        if not local and (host != settings.BENCH_HOST or not secure):
            raise HTTPException(403, "Open the secure Ligandry site.")
        if any(part in (".", "..") for part in path.split("/")) or any(c in path for c in ("\\", "\0", "//")):
            raise HTTPException(400, "Invalid request path.")
        if req.method not in ("HEAD", "GET") and (req.headers.get("origin") != origin or
                                                   req.headers.get("sec-fetch-site", "same-origin") != "same-origin"):
            raise HTTPException(403, "Open the workbench in this browser.")
        key = req.cookies.get(settings.BENCH_COOKIE)
        account = await identity(key)
        if not account:
            if path.startswith("/api/"):
                raise HTTPException(401, "Sign in to the Ligandry workbench.")
            response = RedirectResponse("/ligandry/workbench/", status_code=302, headers=PRIVATE)
        elif path == "/api/compute-pool":
            if req.method != "GET":
                raise HTTPException(405, "Read-only capacity snapshot.")
            response = JSONResponse(await asyncio.to_thread(capacity.snapshot), headers=PRIVATE)
        elif approvals.served(path):
            response = await approvals.serve(req, path, account, PRIVATE)
        elif path.startswith("/api/"):
            gated = req.method == "POST" and any(g[1].fullmatch(path) for g in approvals.GATES)
            card = await approvals.user_card(account) if gated else {}
            target = req.headers.get("x-ligandry-target", "auto")
            if target != "auto" and not (path == "/api/runs" and card.get("placement")):
                raise HTTPException(403, "Only a superuser can choose a GPU for a screen.")
            return await proxy(req, send, account, key, bool(card.get("operator")), target)
        else:
            response = await files.get_response(files.get_path(scope), scope)
            response.headers.update(PRIVATE)
    except capacity.PlacementError as exc:
        response = error(409, str(exc))
    except HTTPException as exc:
        response = error(exc.status_code, str(exc.detail))
    except (workspaces.Unavailable, TimeoutError, httpx.HTTPError):
        response = error(503, "The workstation is busy. Please try again shortly.")
    except ClientDisconnect:
        return
    await response(scope, receive, send)


@asynccontextmanager
async def lifespan(app):
    await approvals.recover()
    background = asyncio.create_task(workspaces.maintenance())
    approver = asyncio.create_task(approvals.worker())
    try:
        yield
    finally:
        for task in (background, approver):
            task.cancel()
        for task in (background, approver):
            with suppress(asyncio.CancelledError):
                await task
        await workspaces.shutdown()


# Dispatch without rewriting Django's SCRIPT_NAME or stripping its existing URL prefix.
async def dispatch(scope, receive, send):
    if scope["path"].startswith("/ligandry/") and scope["type"] == "http":
        if scope["method"] not in ("GET", "HEAD"):
            length = dict(scope["headers"]).get(b"content-length", b"")
            if not length.isdigit() or len(length) > 6 or int(length) > settings.DATA_UPLOAD_MAX_MEMORY_SIZE:
                return await Response(status_code=413)(scope, receive, send)
        return await accounts(scope, receive, send)
    await gateway(scope, receive, send)


application = Starlette(routes=[Mount("/", app=dispatch)], lifespan=lifespan)
