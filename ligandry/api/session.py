"""Sessions and the request guard (UX_SPEC 3.5 SEC-1 to SEC-10, 11.7).

``ligandry setup`` mints a one-time 128-bit token and opens ``http://127.0.0.1:{port}/#t={token}``. The page
exchanges it at ``POST /api/session`` for an HttpOnly, SameSite=Strict cookie. From then on every ``/api/*``
request needs that cookie (``/api/health`` and ``/api/session`` excepted) and a ``Host`` from the loopback
allow-list; a mutating request also needs an ``Origin`` equal to the server's own when it carries one, and a
multipart upload the non-simple header ``X-Ligandry-Upload: 1``. No ``Access-Control-Allow-*`` header is ever sent,
so a page on another origin can neither read an answer nor send a non-simple request, and a DNS-rebound page fails
on ``Host``. Tokens, sessions and the launcher's control key live in this process's memory only: a restarted server
needs a fresh link (``ligandry open``).
"""

from __future__ import annotations

import hmac
import os
import re
import secrets
import threading
import time
from datetime import datetime, timezone
from http.cookies import CookieError, SimpleCookie
from typing import Callable, Dict, Optional, Set, Tuple

from fastapi import APIRouter, Header, Request, Response
from pydantic import BaseModel, Field
from starlette.datastructures import MutableHeaders

from .. import __version__
from . import capabilities
from .errors import ApiError, Command, Fix, LigandryError, error_response

COOKIE = "ligandry_sid"
SESSION_MAX_AGE = 30 * 24 * 3600            # SEC-3: 30 days, sliding
COOKIE_REFRESH_AFTER = 24 * 3600            # the browser's copy slides too: the cookie is re-sent at most once a day
TOKEN_MAX_AGE = 24 * 3600                   # SEC-2: a link is valid until used or 24 h
DEV_TOKEN = "dev"                           # accepted with LIGANDRY_DEV=1 only, from loopback only (10.9)
MUTATING = {"POST", "PUT", "PATCH", "DELETE"}
COOKIE_EXEMPT = {"/api/health", "/api/session", "/api/session/links"}
LOOPBACK_NAMES = ("127.0.0.1", "localhost", "[::1]")
LOOPBACK_CLIENTS = {"127.0.0.1", "::1", "::ffff:127.0.0.1"}
_LOOPBACK_ORIGIN = re.compile(r"^http://(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$")

NOT_SIGNED_IN = "This window is not signed in."
FRESH_LINK = "Press Enter in the terminal where Ligandry is running to get a fresh link, or run ligandry open."

_lock = threading.Lock()
_tokens: Dict[str, float] = {}                      # token -> expires_at
_sessions: Dict[str, Tuple[float, float]] = {}      # sid -> (expires_at, cookie_sent_at)
_control_key: Optional[str] = None
on_quit: Callable[[], None] = lambda: None          # `ligandry serve` installs the hook that stops the server


# ---- tokens, sessions, the control key ---------------------------------------------------------------------------------
def _purge(now: float) -> None:
    for token in [t for t, exp in _tokens.items() if exp <= now]:
        del _tokens[token]
    for sid in [s for s, (exp, _) in _sessions.items() if exp <= now]:
        del _sessions[sid]


def add_token(token: str) -> None:
    """Register a token minted elsewhere (the launcher hands the server its first one over a pipe)."""
    with _lock:
        now = time.time()
        _purge(now)
        _tokens[token] = now + TOKEN_MAX_AGE


def mint_token() -> str:
    token = secrets.token_hex(16)
    add_token(token)
    return token


def dev_mode() -> bool:
    return os.environ.get("LIGANDRY_DEV") == "1"


def redeem(token: str, *, loopback: bool) -> Optional[str]:
    """Exchange a token for a new session id, or None when it is unknown, already used or expired. The token is burnt
    whether or not the page keeps the cookie. The dev token is fixed and reusable by design, loopback only."""
    with _lock:
        now = time.time()
        _purge(now)
        if token == DEV_TOKEN and dev_mode() and loopback:
            pass
        elif token not in _tokens:
            return None
        else:
            del _tokens[token]
        sid = secrets.token_hex(16)
        _sessions[sid] = (now + SESSION_MAX_AGE, now)
        return sid


def expires_at(sid: str) -> Optional[float]:
    with _lock:
        entry = _sessions.get(sid)
        return entry[0] if entry and entry[0] > time.time() else None


def touch(sid: str) -> Optional[bool]:
    """Slide a live session's expiry. None when it is unknown or expired; otherwise whether the cookie is due to be
    re-sent so the browser's copy slides as well."""
    with _lock:
        now = time.time()
        entry = _sessions.get(sid)
        if not entry or entry[0] <= now:
            _sessions.pop(sid, None)
            return None
        refresh = now - entry[1] >= COOKIE_REFRESH_AFTER
        _sessions[sid] = (now + SESSION_MAX_AGE, now if refresh else entry[1])
        return refresh


def revoke(sid: str) -> None:
    with _lock:
        _sessions.pop(sid, None)


def set_control_key(key: str) -> None:
    global _control_key
    _control_key = key


def check_control(key: str) -> bool:
    return _control_key is not None and hmac.compare_digest(_control_key, key)


def reset() -> None:
    """Forget every token, session and the control key (tests)."""
    global _control_key
    with _lock:
        _tokens.clear()
        _sessions.clear()
    _control_key = None


# ---- the guard ------------------------------------------------------------------------------------------------------------
def _header(scope: dict, name: str) -> Optional[str]:
    wanted = name.encode("latin-1")
    for key, value in scope.get("headers", ()):
        if key == wanted:
            return value.decode("latin-1")
    return None


def _cookie_from(scope: dict) -> Optional[str]:
    raw = _header(scope, "cookie")
    if not raw:
        return None
    jar: SimpleCookie = SimpleCookie()
    try:
        jar.load(raw)
    except CookieError:
        return None
    morsel = jar.get(COOKIE)
    return morsel.value if morsel else None


def cookie_header(sid: str, max_age: int = SESSION_MAX_AGE) -> str:
    return f"{COOKIE}={sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age={max_age}"


def is_loopback(scope: dict) -> bool:
    client = scope.get("client")
    return bool(client) and client[0] in LOOPBACK_CLIENTS


def server_port(scope: dict) -> int:
    server = scope.get("server") or ("127.0.0.1", 80)
    return server[1] or 80


def allowed_hosts(scope: dict) -> Set[str]:
    """SEC-4: the loopback names with the port this server is bound to (TestClient and uvicorn both fill `server`)."""
    port = server_port(scope)
    hosts = {f"{name}:{port}" for name in LOOPBACK_NAMES}
    if port == 80:
        hosts.update(LOOPBACK_NAMES)
    return hosts


def _origin_ok(origin: str, host: str) -> bool:
    if origin == f"http://{host}":
        return True
    return dev_mode() and bool(_LOOPBACK_ORIGIN.match(origin))    # the Vite dev server lives on another loopback port


def _fresh_link_fix() -> Fix:
    return Fix(id="fresh_link", label="Get a fresh link", kind="command", command=Command(text="ligandry open"))


def not_signed_in() -> ApiError:
    return ApiError(code="E_NOT_SIGNED_IN", severity="blocker", title=NOT_SIGNED_IN, cause=FRESH_LINK,
                    effect="Nothing was changed.", fixes=[_fresh_link_fix()], detail=NOT_SIGNED_IN)


def refuse(scope: dict) -> Optional[Tuple[int, ApiError]]:
    """The status and error to answer with, or None when the request may reach a router."""
    path, method = scope["path"], scope["method"].upper()
    if path == "/api/health":
        return None
    host = _header(scope, "host") or ""
    hosts = allowed_hosts(scope)
    if host not in hosts:
        port = server_port(scope)
        return 403, ApiError(
            code="E_HOST_NOT_ALLOWED", severity="blocker", title="Ligandry does not answer to this address.",
            cause=f"The request named '{host}'. Ligandry answers only to {', '.join(sorted(hosts))}.",
            effect="Nothing was changed.",
            fixes=[Fix(id="own_address", label="Open Ligandry at its own address", kind="link",
                       to=f"http://127.0.0.1:{port}/")],
            detail="Host not allowed")
    if method in MUTATING:
        origin = _header(scope, "origin")
        if origin is not None and not _origin_ok(origin, host):
            return 403, ApiError(code="E_ORIGIN_NOT_ALLOWED", severity="blocker",
                                 title="Another web page tried to change something in Ligandry.",
                                 cause=f"The request came from '{origin}', not from Ligandry's own page.",
                                 effect="Nothing was changed.", detail="Origin not allowed")
        content_type = (_header(scope, "content-type") or "").lower()
        if content_type.startswith("multipart/form-data"):
            if _header(scope, "x-ligandry-upload") != "1":
                return 403, ApiError(code="E_UPLOAD_HEADER", severity="blocker",
                                     title="This upload did not come from Ligandry's own page.",
                                     cause="Uploads carry the header X-Ligandry-Upload: 1; this one does not.",
                                     effect="Nothing was uploaded.", detail="X-Ligandry-Upload header missing")
        elif content_type and not content_type.startswith("application/json"):
            return 415, ApiError(code="E_CONTENT_TYPE", severity="invalid",
                                 title="Ligandry reads JSON or a file upload, not this kind of body.",
                                 cause=f"The body was sent as '{content_type}'.", effect="Nothing was changed.",
                                 detail="Unsupported Media Type")
    if path in COOKIE_EXEMPT:
        return None
    sid = _cookie_from(scope)
    if not sid or expires_at(sid) is None:
        return 401, not_signed_in()
    return None


def _resend_cookie(send: Callable, sid: str) -> Callable:
    async def wrapped(message: dict) -> None:
        if message["type"] == "http.response.start":
            MutableHeaders(scope=message).append("set-cookie", cookie_header(sid))
        await send(message)
    return wrapped


class SessionGuard:
    """Pure ASGI middleware: refuses before any router runs and passes streaming responses through untouched."""

    def __init__(self, app: Callable):
        self.app = app

    async def __call__(self, scope: dict, receive: Callable, send: Callable) -> None:
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            await self.app(scope, receive, send)
            return
        verdict = refuse(scope)
        if verdict is not None:
            status, error = verdict
            await error_response(status, error)(scope, receive, send)
            return
        sid = _cookie_from(scope)
        if sid and touch(sid):
            send = _resend_cookie(send, sid)
        await self.app(scope, receive, send)


# ---- routes ----------------------------------------------------------------------------------------------------------------
router = APIRouter(prefix="/api/session", tags=["session"])


class SessionIn(BaseModel):
    token: str = Field(min_length=1, max_length=64, description="the `t` fragment of the link ligandry setup opened")


class SessionOut(BaseModel):
    signed_in: bool
    expires_at: Optional[str] = Field(None, description="ISO-8601; slides with every request")
    version: str = __version__
    stopping: bool = Field(False, description="after DELETE: the server is shutting down")


class LinkOut(BaseModel):
    url: str
    expires_at: str


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds")


def link_for(port: int, token: str) -> str:
    """The token travels in the fragment (SEC-2): it never reaches a request line, a log or a Referer."""
    return f"http://127.0.0.1:{port}/#t={token}"


@router.get("", response_model=SessionOut)
def session_state(request: Request) -> SessionOut:
    """Whether this browser is signed in. The page asks first and shows the "not signed in" message otherwise."""
    sid = request.cookies.get(COOKIE)
    exp = expires_at(sid) if sid else None
    return SessionOut(signed_in=exp is not None, expires_at=_iso(exp) if exp else None)


@router.post("", response_model=SessionOut)
def sign_in(body: SessionIn, request: Request, response: Response) -> SessionOut:
    """Exchange the one-time token for the session cookie (SEC-3)."""
    sid = redeem(body.token, loopback=is_loopback(request.scope))
    if sid is None:
        raise LigandryError(401, "E_TOKEN_INVALID", "This link has already been used or has expired.",
                            cause=FRESH_LINK, effect="Nothing was changed.", fixes=[_fresh_link_fix()])
    response.headers.append("set-cookie", cookie_header(sid))
    return SessionOut(signed_in=True, expires_at=_iso(expires_at(sid) or time.time()))


@router.delete("", response_model=SessionOut)
def sign_out(request: Request, response: Response) -> SessionOut:
    """Quit and sign out (SEC-7): revokes this session and stops the server."""
    sid = request.cookies.get(COOKIE)
    if not sid or expires_at(sid) is None:
        raise LigandryError(401, "E_NOT_SIGNED_IN", NOT_SIGNED_IN, cause=FRESH_LINK, fixes=[_fresh_link_fix()])
    revoke(sid)
    response.headers.append("set-cookie", cookie_header("", max_age=0))
    on_quit()
    return SessionOut(signed_in=False, stopping=True)


@router.post("/links", response_model=LinkOut)
def fresh_link(request: Request, x_ligandry_control: Optional[str] = Header(None)) -> LinkOut:
    """A new one-time link for `ligandry open` and the terminal's Enter key. Needs the control key the launcher gave
    this server over a pipe; a browser page never has it."""
    if not x_ligandry_control or not check_control(x_ligandry_control):
        raise LigandryError(403, "E_CONTROL_KEY", "Only the Ligandry launcher can ask for a link.",
                            cause="The control key is missing or wrong.", effect="Nothing was changed.")
    token = mint_token()
    return LinkOut(url=link_for(server_port(request.scope), token), expires_at=_iso(time.time() + TOKEN_MAX_AGE))


def test_client(app, *, port: int = 8000):
    """A signed-in TestClient for the test suites: mints a token in-process and exchanges it, the way the page does.
    The base URL is loopback so `Host` passes the allow-list, and the upload header is preset so multipart tests
    behave like the page (the refusal without it has its own test)."""
    from fastapi.testclient import TestClient

    client = TestClient(app, base_url=f"http://127.0.0.1:{port}", headers={"X-Ligandry-Upload": "1"})
    answer = client.post("/api/session", json={"token": mint_token()})
    if answer.status_code != 200:
        raise RuntimeError(f"test sign-in failed: {answer.status_code} {answer.text}")
    return client


capabilities.enable("session_token")
