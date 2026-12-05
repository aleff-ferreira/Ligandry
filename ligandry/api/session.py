"""Sessions and the request guard (UX_SPEC 3.5 SEC-1 to SEC-10, 11.7).

``ligandry setup`` mints a one-time 128-bit token and opens ``http://127.0.0.1:{port}/#t={token}``. The page
exchanges it at ``POST /api/session`` for an HttpOnly, SameSite=Strict cookie. From then on every ``/api/*``
request needs that cookie (``GET /api/health``, ``/api/session``, ``/api/session/links`` and the read-only
``GET /api/messages`` excepted) and a ``Host`` from the allow-list: the loopback names, plus this computer's own
names once Settings, Advanced allows other computers to connect (SEC-1; then the persistent LAN token shown once in
Settings signs them in). A mutating request also needs an ``Origin`` equal to the server's own when it carries one,
and a multipart upload the non-simple header ``X-Ligandry-Upload: 1``; a Host or Origin failure is 403 ``E_ORIGIN``
(API_CONTRACT 1.1). No ``Access-Control-Allow-*`` header is ever sent, so a page on another origin can neither read
an answer nor send a non-simple request, and a DNS-rebound page fails on ``Host``. One-time tokens and the launcher's
control key live in this process's memory only. Sessions do too, unless the launcher asked for them to be kept
(``persist_to``: ``<data>/sessions.json``, mode 0600, API_CONTRACT 4.1), so a restarted server keeps the browser
signed in instead of needing a fresh link.

The guard also stands in front of two things outside ``/api``: ``/openapi.json`` (the schema answers only to the Host
check, so a rebound page cannot read it; the developer tooling that fetches it on loopback needs no cookie) and the size of
a request body (a JSON body above ``MAX_JSON_BYTES`` is refused with 413 before the application reads it; a multipart
upload keeps the limits of the route that takes it). A refusal for a wrong Host names the request, never the names this
computer does answer to: that list is for the log, not for a page that rebound its address to ours.
"""

from __future__ import annotations

import hmac
import logging
import os
import re
import secrets
import socket
import subprocess
import threading
import time
from http.cookies import CookieError, SimpleCookie
from typing import Callable, Dict, List, Optional, Set, Tuple

from fastapi import APIRouter, Header, Request, Response
from pydantic import BaseModel, Field
from starlette.datastructures import MutableHeaders

from pathlib import Path

from .. import __version__
from .. import settings as _settings
from ..messages import text as _text
from ..paths import read_private_json, write_private_json
from ..timestamps import iso_z
from . import capabilities
from .errors import ApiError, Command, Fix, LigandryError, error_response

log = logging.getLogger("ligandry.api.session")

COOKIE = "ligandry_sid"
SESSION_MAX_AGE = 30 * 24 * 3600            # SEC-3: 30 days, sliding
COOKIE_REFRESH_AFTER = 24 * 3600            # the browser's copy slides too: the cookie is re-sent at most once a day
TOKEN_MAX_AGE = 24 * 3600                   # SEC-2: a link is valid until used or 24 h
DEV_TOKEN = "dev"                           # accepted with LIGANDRY_DEV=1 only, from loopback only (10.9)
MUTATING = {"POST", "PUT", "PATCH", "DELETE"}
COOKIE_EXEMPT = {"/api/health", "/api/session", "/api/session/links", "/api/messages"}   # SEC-4: the catalogue is read-only and a signed-out page needs its sentences
HOST_ONLY = {"/openapi.json"}               # outside /api but it describes it: the Host check applies, the cookie does not (dev tooling)
MAX_JSON_BYTES = 32 << 20                   # the largest JSON body the guard lets through (a proteome FASTA is about 13 MB); uploads are multipart
LOOPBACK_NAMES = ("127.0.0.1", "localhost", "[::1]")
LOOPBACK_CLIENTS = {"127.0.0.1", "::1", "::ffff:127.0.0.1"}
_LOOPBACK_ORIGIN = re.compile(r"^http://(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$")

NOT_SIGNED_IN = "This window is not signed in."
FRESH_LINK = "Press Enter in the terminal where Ligandry is running to get a fresh link, or run ligandry open."

_lock = threading.Lock()
_tokens: Dict[str, float] = {}                      # token -> expires_at
_sessions: Dict[str, Tuple[float, float]] = {}      # sid -> (expires_at, cookie_sent_at)
_control_key: Optional[str] = None
_store: Optional[Path] = None                       # where sessions are kept between server starts, when asked
on_quit: Callable[[], None] = lambda: None          # `ligandry serve` installs the hook that stops the server


# ---- tokens, sessions, the control key ---------------------------------------------------------------------------------
def _purge(now: float) -> None:
    for token in [t for t, exp in _tokens.items() if exp <= now]:
        del _tokens[token]
    for sid in [s for s, (exp, _) in _sessions.items() if exp <= now]:
        del _sessions[sid]


def _save_locked() -> None:
    """Write the live sessions to the store (caller holds the lock). A failure to write never fails a request."""
    if _store is None:
        return
    try:
        write_private_json(_store, {sid: list(entry) for sid, entry in _sessions.items()})
    except OSError:
        pass


def persist_to(path: Optional[Path]) -> None:
    """Keep sessions in ``path`` (``<data>/sessions.json``) across server starts; None turns persistence off.
    Sessions already in the file are loaded now, expired ones dropped."""
    global _store
    with _lock:
        _store = Path(path) if path else None
        if _store is None:
            return
        doc = read_private_json(_store)
        now = time.time()
        if isinstance(doc, dict):
            for sid, entry in doc.items():
                try:
                    exp, sent = float(entry[0]), float(entry[1])
                except (TypeError, ValueError, IndexError):
                    continue
                if isinstance(sid, str) and len(sid) == 32 and exp > now:
                    _sessions[sid] = (exp, sent)
        _purge(now)
        _save_locked()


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
        lan = _settings.lan_token()
        if token == DEV_TOKEN and dev_mode() and loopback:
            pass
        elif lan is not None and same_secret(token, lan):
            pass                                            # SEC-1: the persistent LAN token, shown once in Settings
        elif token not in _tokens:
            return None
        else:
            del _tokens[token]
        sid = secrets.token_hex(16)
        _sessions[sid] = (now + SESSION_MAX_AGE, now)
        _save_locked()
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
        if refresh:                                     # the file slides once a day too, like the browser's copy
            _save_locked()
        return refresh


def revoke(sid: str) -> None:
    with _lock:
        _sessions.pop(sid, None)
        _save_locked()


def revoke_all() -> int:
    """SEC-7: quitting signs every browser out, not only the one that asked."""
    with _lock:
        count = len(_sessions)
        _sessions.clear()
        _save_locked()
        return count


def set_control_key(key: str) -> None:
    global _control_key
    _control_key = key


def same_secret(given: str, expected: str) -> bool:
    """Constant-time comparison of two texts. ``hmac.compare_digest`` refuses a text that is not ASCII (TypeError), and a
    caller chooses the bytes of a sign-in token or a header, so both sides are compared as UTF-8 (a lone surrogate included)."""
    return hmac.compare_digest(given.encode("utf-8", "surrogatepass"), expected.encode("utf-8", "surrogatepass"))


def check_control(key: str) -> bool:
    return _control_key is not None and same_secret(_control_key, key)


def reset() -> None:
    """Forget every token, session, the control key and the store (tests)."""
    global _control_key, _store
    with _lock:
        _tokens.clear()
        _sessions.clear()
        _store = None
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


_lan_names: Tuple[float, Set[str]] = (0.0, set())


def lan_names() -> Set[str]:
    """This computer's own names and addresses (contract 1.1: "plus the LAN name when enabled"), cached a minute."""
    global _lan_names
    at, names = _lan_names
    if names and time.time() - at < 60:
        return names
    found: Set[str] = set()
    try:
        host = socket.gethostname()
        found.update({host, host.lower(), f"{host}.local", socket.getfqdn(host)})
        for entry in socket.getaddrinfo(host, None):
            address = entry[4][0]
            found.add(f"[{address}]" if ":" in address else address)
    except OSError:
        pass
    try:
        out = subprocess.run(["hostname", "-I"], capture_output=True, text=True, timeout=2).stdout
        found.update(f"[{a}]" if ":" in a else a for a in out.split())
    except (OSError, subprocess.SubprocessError):
        pass
    found -= {"", "localhost", "127.0.0.1", "[::1]"}
    _lan_names = (time.time(), found)
    return found


def allowed_hosts(scope: dict) -> Set[str]:
    """SEC-4: the loopback names with the port this server is bound to (TestClient and uvicorn both fill `server`),
    plus this computer's own names when Settings, Advanced allows other computers to connect (SEC-1)."""
    port = server_port(scope)
    names: Set[str] = set(LOOPBACK_NAMES)
    if lan_enabled():                                       # unreadable settings never widen the list: loopback only
        names |= lan_names()
    hosts = {f"{name}:{port}" for name in names}
    if port == 80:
        hosts.update(names)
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


def _shown(header_value: str) -> str:
    """A header the refusal quotes back, cut: the answer to a request must not be larger than the request's own name for itself."""
    return header_value if len(header_value) <= 80 else header_value[:80] + "..."


def host_refusal(scope: dict) -> Optional[Tuple[int, ApiError]]:
    """403 ``E_ORIGIN`` when the ``Host`` is not one of this server's own names (contract 1.1), else None. This answer is
    given before any cookie is looked at, to whoever asked: it says what the request named and nothing about what the
    server would have answered to (the names of this computer are not for a page that rebound its address to ours)."""
    host = _header(scope, "host") or ""
    hosts = allowed_hosts(scope)
    if host in hosts:
        return None
    log.debug("refused the Host %r; Ligandry answers to %s", host[:200], ", ".join(sorted(hosts)))
    port = server_port(scope)
    return 403, ApiError(
        code="E_ORIGIN", severity="blocker", title=_text("errors.E_ORIGIN.title"),
        cause=_text("errors.E_ORIGIN.host.cause", host=_shown(host)), effect=_text("errors.E_ORIGIN.effect"),
        fixes=[Fix(id="own_address", label="Open Ligandry at its own address", kind="link", to=f"http://127.0.0.1:{port}/")],
        detail="Host not allowed")


def refuse(scope: dict) -> Optional[Tuple[int, ApiError]]:
    """The status and error to answer with, or None when the request may reach a router."""
    path, method = scope["path"], scope["method"].upper()
    if path == "/api/health":
        return None
    wrong_host = host_refusal(scope)
    if wrong_host is not None:
        return wrong_host
    host = _header(scope, "host") or ""
    if method in MUTATING:
        origin = _header(scope, "origin")
        if origin is not None and not _origin_ok(origin, host):
            return 403, ApiError(code="E_ORIGIN", severity="blocker",
                                 title="Another web page tried to change something in Ligandry.",
                                 cause=f"The request came from '{_shown(origin)}', not from Ligandry's own page.",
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


def _too_large() -> Tuple[int, ApiError]:
    return 413, ApiError(code="E_TOO_LARGE", severity="invalid", title=_text("errors.E_TOO_LARGE.json_body.title"),
                         cause=_text("errors.E_TOO_LARGE.json_body.cause", limit=_size_text(MAX_JSON_BYTES)),
                         effect=_text("errors.E_TOO_LARGE.json_body.effect"), detail="Request body too large")


def _size_text(count: int) -> str:
    return f"{count >> 20} MB" if count >= 1 << 20 else f"{count:,} bytes"


def _carries_a_json_body(scope: dict) -> bool:
    """A request whose body the guard weighs: any body that is not a multipart upload (an upload is streamed to a file by the route
    that takes it, under that route's own limit)."""
    return scope["method"].upper() in MUTATING and not (_header(scope, "content-type") or "").lower().startswith("multipart/")


async def _read_within_limit(receive: Callable) -> Optional[List[dict]]:
    """The body's messages, read as they arrive, or None as soon as more than ``MAX_JSON_BYTES`` have come (nothing past the
    limit is kept)."""
    messages: List[dict] = []
    total = 0
    while True:
        message = await receive()
        messages.append(message)
        if message["type"] != "http.request":
            return messages
        total += len(message.get("body", b""))
        if total > MAX_JSON_BYTES:
            return None
        if not message.get("more_body", False):
            return messages


def _replay(messages: List[dict], receive: Callable) -> Callable:
    pending = list(messages)

    async def replayed() -> dict:
        return pending.pop(0) if pending else await receive()
    return replayed


class SessionGuard:
    """Pure ASGI middleware: refuses before any router runs and passes streaming responses through untouched."""

    def __init__(self, app: Callable):
        self.app = app

    async def __call__(self, scope: dict, receive: Callable, send: Callable) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope["path"]
        if path in HOST_ONLY:
            verdict = host_refusal(scope)
            if verdict is None:
                await self.app(scope, receive, send)
                return
        elif not path.startswith("/api/"):
            await self.app(scope, receive, send)
            return
        else:
            verdict = refuse(scope)
            if verdict is None and _carries_a_json_body(scope):
                declared = _header(scope, "content-length")
                if declared is not None and declared.isdigit() and int(declared) > MAX_JSON_BYTES:
                    verdict = _too_large()                           # said before it is sent: nothing is read
                elif declared is None or declared.isdigit():
                    messages = await _read_within_limit(receive)     # a body with no length (chunked) is counted as it comes
                    if messages is None:
                        verdict = _too_large()
                    else:
                        receive = _replay(messages, receive)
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
    """The session document (contract 4.1, 4.2): `ok` and `lan_enabled` are the contract's fields, `signed_in`,
    `version` and `stopping` the ones the page read first; all stay."""
    ok: bool = Field(True, description="the request itself succeeded")
    signed_in: bool
    expires_at: Optional[str] = Field(None, description="ISO-8601; slides with every request")
    lan_enabled: bool = Field(False, description="Settings, Advanced: other computers may connect (never in this version)")
    version: str = __version__
    stopping: bool = Field(False, description="after DELETE: the server is shutting down")


class LinkOut(BaseModel):
    url: str
    expires_at: str


def _iso(ts: float) -> str:
    return iso_z(ts) or ""                                                  # the contract's Timestamp: UTC, milliseconds, Z


def link_for(port: int, token: str) -> str:
    """The token travels in the fragment (SEC-2): it never reaches a request line, a log or a Referer."""
    return f"http://127.0.0.1:{port}/#t={token}"


def lan_enabled() -> bool:
    """Settings, Advanced, `lan_access` (SEC-1): read from the settings file so the answer never lies. When it is on,
    the launcher binds every interface at the next start and the persistent LAN token signs other computers in."""
    try:
        return _settings.lan_access_enabled()
    except Exception:                                   # noqa: BLE001  a damaged settings file is not a sign-in failure
        return False


@router.get("", response_model=SessionOut)
def session_state(request: Request) -> SessionOut:
    """Whether this browser is signed in. The page asks first and shows the "not signed in" message otherwise."""
    sid = request.cookies.get(COOKIE)
    exp = expires_at(sid) if sid else None
    return SessionOut(signed_in=exp is not None, expires_at=_iso(exp) if exp else None, lan_enabled=lan_enabled())


@router.post("", response_model=SessionOut, status_code=201)
def sign_in(body: SessionIn, request: Request, response: Response) -> SessionOut:
    """Exchange the one-time token for the session cookie (SEC-3; contract 4.1: 201, `Set-Cookie`)."""
    sid = redeem(body.token, loopback=is_loopback(request.scope))
    if sid is None:
        raise LigandryError(401, "E_TOKEN_INVALID", "This link has already been used or has expired.",
                            cause=FRESH_LINK, effect="Nothing was changed.", fixes=[_fresh_link_fix()])
    response.headers.append("set-cookie", cookie_header(sid))
    return SessionOut(signed_in=True, expires_at=_iso(expires_at(sid) or time.time()), lan_enabled=lan_enabled())


@router.delete("", response_model=SessionOut)
def sign_out(request: Request, response: Response) -> SessionOut:
    """Quit and sign out (SEC-7, contract 4.2): revokes every session and stops the server once the answer is out."""
    sid = request.cookies.get(COOKIE)
    if not sid or expires_at(sid) is None:
        raise LigandryError(401, "E_NOT_SIGNED_IN", NOT_SIGNED_IN, cause=FRESH_LINK, fixes=[_fresh_link_fix()])
    revoke_all()
    response.headers.append("set-cookie", cookie_header("", max_age=0))
    on_quit()
    return SessionOut(signed_in=False, stopping=True, lan_enabled=lan_enabled())


@router.post("/links", response_model=LinkOut)
def fresh_link(request: Request, x_ligandry_control: Optional[str] = Header(None)) -> LinkOut:
    """A new one-time link for `ligandry open` and the terminal's Enter key. Needs the control key the launcher gave
    this server over a pipe; a browser page never has it."""
    if not x_ligandry_control or not check_control(x_ligandry_control):
        raise LigandryError(403, "E_CONTROL_KEY", "Only the Ligandry launcher can ask for a link.",
                            cause="The control key is missing or wrong.", effect="Nothing was changed.")
    token = mint_token()
    return LinkOut(url=link_for(server_port(request.scope), token), expires_at=_iso(time.time() + TOKEN_MAX_AGE))


def make_client(app, *, port: int = 8000):
    """A signed-in TestClient for the test suites: mints a token in-process and exchanges it, the way the page does.
    The base URL is loopback so `Host` passes the allow-list, and the upload header is preset so multipart tests
    behave like the page (the refusal without it has its own test). Not named `test_*`: pytest would collect it as a
    test in every module that imports it."""
    from fastapi.testclient import TestClient

    client = TestClient(app, base_url=f"http://127.0.0.1:{port}", headers={"X-Ligandry-Upload": "1"})
    answer = client.post("/api/session", json={"token": mint_token()})
    if answer.status_code // 100 != 2:
        raise RuntimeError(f"test sign-in failed: {answer.status_code} {answer.text}")
    return client


make_client.__test__ = False                   # never a pytest item, even if a test module re-exports it under a test_ name


capabilities.enable("session_token")
