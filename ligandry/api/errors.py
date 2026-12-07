"""The one error object (UX_SPEC 11.1 rule 2, 9.4; API_CONTRACT 1.2) and the handlers that make every failure use it.

FastAPI answers ``{detail: string}`` for an ``HTTPException`` and a list for validation errors. Both are wrapped here
into the contract's body: the legacy ``detail`` (a string, or FastAPI's validation array), the structured ``error``
object (``code, severity, title, cause, effect, fixes, raw, subject, request_id, fields``) and, until every client
reads ``error``, the same fields flattened at the top level (removed after M3). Every error response carries the
header ``X-Ligandry-Request-Id``; an unexpected failure is logged under that id, so a report can be matched to the
server log without ever showing an exception name.
"""

from __future__ import annotations

import json
import logging
import re
import secrets
from typing import Any, Dict, List, Literal, Optional, Sequence

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

log = logging.getLogger("ligandry.api")

Severity = Literal["info", "heads_up", "decision", "blocker", "failure", "invalid"]
FixKind = Literal["apply", "navigate", "command", "link", "recheck", "install", "retry"]
REQUEST_ID_HEADER = "X-Ligandry-Request-Id"

CODES = {400: "E_BAD_REQUEST", 401: "E_NOT_SIGNED_IN", 403: "E_FORBIDDEN", 404: "E_NOT_FOUND",
         405: "E_METHOD_NOT_ALLOWED", 409: "E_CONFLICT", 412: "E_PRECONDITION", 413: "E_TOO_LARGE",
         415: "E_CONTENT_TYPE", 422: "E_VALIDATION", 429: "E_RATE_LIMITED", 500: "E_INTERNAL", 503: "E_UNAVAILABLE"}


def new_request_id() -> str:
    """8 hex characters (contract 1.2): in the body, the header and the server log."""
    return secrets.token_hex(4)


class Command(BaseModel):
    text: str
    needs_root: bool = False


class Fix(BaseModel):
    """One thing the user can do next (11.4 ``Fix``, contract 1.2)."""
    id: str
    label: str
    kind: FixKind
    patch: Optional[List[dict]] = Field(None, description="kind 'apply': an RFC 6902 patch for the draft or the settings")
    to: Optional[str] = Field(None, description="kind 'navigate' or 'link': where to go. A route of the interface (`/engines`) or a bare name it knows (a wizard step such as `molecules`, "
                                                "or `doctor`); a `link` may also be an absolute http(s) address (opens in a new tab) or a path under `/api/` (a download)")
    command: Optional[Command] = Field(None, description="kind 'command': what to run")
    check_ids: Optional[List[str]] = Field(None, description="kind 'recheck': preflight checks to run again")
    component: Optional[str] = Field(None, description="kind 'install': the component to install")


class Subject(BaseModel):
    kind: str = Field(description="engine | ligand | target | box | plan | component | run | library | draft | install "
                                  "| job | session | request")
    id: str


class ValidationItem(BaseModel):
    type: str
    loc: List[Any]
    msg: str
    input: Any = None


class ApiError(BaseModel):
    code: str = Field(description="stable id such as E_NOT_SIGNED_IN; the message catalogue holds the sentences")
    severity: Severity
    title: str = Field(description="what happened, one sentence")
    cause: Optional[str] = Field(None, description="why, with the evidence")
    effect: Optional[str] = Field(None, description="what it affects")
    fixes: List[Fix] = Field(default_factory=list, description="what to do")
    raw: Optional[str] = Field(None, description="the program's own words, quoted, never rewritten")
    subject: Optional[Subject] = None
    request_id: str = Field(default_factory=new_request_id, description="8 hex; also the X-Ligandry-Request-Id header")
    fields: Optional[List[ValidationItem]] = Field(None, description="E_VALIDATION: which fields and why")
    detail: Any = Field(None, description="legacy: the former FastAPI payload; removed after M3")


class ErrorBody(ApiError):
    """What a non-2xx response carries (contract 1.2): ``error`` is the structured object; the same fields stay
    flattened at the top level until M3 ends; ``current`` rides along on 409 and 412 conflicts."""
    error: ApiError
    current: Any = Field(None, description="409 and 412: the document as it is now")


def code_for(status: int) -> str:
    return CODES.get(status, f"E_HTTP_{status}")


def severity_for(status: int) -> Severity:
    if status in (400, 415, 422):
        return "invalid"
    if status in (401, 403, 409, 412):
        return "blocker"
    return "failure"


class LigandryError(Exception):
    """Raise from any handler to answer with a structured error and the given HTTP status."""

    def __init__(self, status: int, code: str, title: str, *, severity: Optional[Severity] = None,
                 cause: Optional[str] = None, effect: Optional[str] = None, fixes: Sequence[Fix] = (),
                 raw: Optional[str] = None, subject: Optional[Subject] = None,
                 fields: Optional[Sequence[Dict[str, Any]]] = None, current: Any = None):
        super().__init__(title)
        self.status = status
        self.current = current
        self.error = ApiError(code=code, severity=severity or severity_for(status), title=title, cause=cause,
                              effect=effect, fixes=list(fixes), raw=raw, subject=subject, detail=title,
                              fields=[ValidationItem(**f) for f in fields] if fields else None)


def body_of(error: ApiError, current: Any = None) -> Dict[str, Any]:
    nested = error.model_dump(mode="json", exclude={"detail"})
    if nested.get("fields") is None:
        nested.pop("fields", None)
    body = {**error.model_dump(mode="json"), "error": nested}
    if body.get("fields") is None:
        body.pop("fields", None)
    if current is not None:
        body["current"] = current
    return body


def error_response(status: int, error: ApiError, headers: Optional[dict] = None, current: Any = None) -> JSONResponse:
    merged = {REQUEST_ID_HEADER: error.request_id, **(headers or {})}
    return JSONResponse(body_of(error, current), status_code=status, headers=merged)


def from_http_exception(exc: StarletteHTTPException) -> ApiError:
    """``{detail}`` becomes the title. A dict detail that already carries ``code`` and ``title`` is taken as the
    structured error itself, so a router can raise ``HTTPException(409, {...})`` without importing this module."""
    detail = exc.detail
    if isinstance(detail, dict) and "code" in detail and "title" in detail:
        fields = {"severity": severity_for(exc.status_code), "detail": detail, **detail}
        return ApiError(**fields)
    return ApiError(code=code_for(exc.status_code), severity=severity_for(exc.status_code),
                    title=str(detail) if detail is not None else code_for(exc.status_code), detail=detail)


MAX_FIELDS = 50              # how many invalid fields an error lists; the rest are counted in `cause`
MAX_QUOTED = 200             # how much of a rejected value, a field name or a message an error quotes
SECRET_LIKE = re.compile(r"token|secret|passw|credential|auth|proxy_url|api_?key", re.IGNORECASE)


def _cut(text: str, limit: int = MAX_QUOTED) -> str:
    return text if len(text) <= limit else text[:limit] + "..."


def _room_after(value: Any, room: int) -> int:
    """What is left of ``room`` characters once ``value`` is written as JSON, or -1 as soon as it does not fit; it stops reading
    a value the moment the room is gone, so a 40 MB list costs what its first few items cost."""
    if room < 0:
        return -1
    if isinstance(value, str):
        return room - len(value) - 2
    if value is None or isinstance(value, (bool, int, float)):
        return room - 6
    if isinstance(value, (list, tuple)):
        for entry in value:
            room = _room_after(entry, room - 1)
            if room < 0:
                return -1
        return room
    if isinstance(value, dict):
        for key, entry in value.items():
            room = _room_after(entry, room - len(str(key)) - 4)
            if room < 0:
                return -1
        return room
    return -1


def quoted(value: Any, loc: Sequence[Any]) -> Any:
    """What an error says of the value it rejected: nothing for a field that may hold a secret, the value itself when it is
    short, and otherwise its first characters (a text) or its size (a list or an object). The answer to a bad request must not
    be larger than the request, and must not copy a password back to whoever sent it."""
    if any(SECRET_LIKE.search(str(part)) for part in loc):
        return None
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return _cut(value)
    if isinstance(value, (list, tuple, dict)):
        if _room_after(value, MAX_QUOTED) >= 0:
            return jsonable_encoder(value)
        return f"[{len(value)} items]" if not isinstance(value, dict) else f"{{{len(value)} fields}}"
    return _cut(repr(value))


def validation_items(errors: Sequence[Dict[str, Any]]) -> List[ValidationItem]:
    """The first ``MAX_FIELDS`` invalid fields, each quoted briefly (see ``quoted``)."""
    out = []
    for item in list(errors)[:MAX_FIELDS]:
        loc = [part if isinstance(part, int) else _cut(str(part)) for part in (item.get("loc") or ())]
        out.append(ValidationItem(type=str(item.get("type", "value_error")), loc=loc, msg=_cut(str(item.get("msg", "")), 300),
                                  input=quoted(item.get("input"), loc)))
    return out


def validation_error(errors: Sequence[Dict[str, Any]], *, title: str = "The request is not valid.") -> ApiError:
    """E_VALIDATION (contract 1.2) from FastAPI's or Pydantic's error list: `cause` names the first field."""
    total = len(errors)
    items = validation_items(errors)
    first = items[0] if items else None
    where = ".".join(str(part) for part in (first.loc if first else ()))
    cause = f"{where}: {first.msg}" if first else None
    if total > 1:
        cause = f"{cause} (and {total - 1} more)"
    encoded = [i.model_dump(mode="json") for i in items]
    return ApiError(code="E_VALIDATION", severity="invalid", title=title, cause=cause, effect="Nothing was changed.",
                    raw=json.dumps(encoded), fields=items, detail=encoded)


def from_validation(exc: RequestValidationError) -> ApiError:
    return validation_error(exc.errors())


def install(app: FastAPI) -> None:
    """Register the handlers. The unexpected-failure handler logs the traceback under the request id that the page
    shows, so a report can be matched to the server log without ever showing an exception name (9.4)."""

    @app.exception_handler(LigandryError)
    async def _ligandry(request: Request, exc: LigandryError) -> JSONResponse:
        return error_response(exc.status, exc.error, current=exc.current)

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        return error_response(exc.status_code, from_http_exception(exc), headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError) -> JSONResponse:
        return error_response(422, from_validation(exc))

    @app.exception_handler(Exception)
    async def _unexpected(request: Request, exc: Exception) -> JSONResponse:
        ident = new_request_id()
        log.exception("E_INTERNAL %s on %s %s", ident, request.method, request.url.path)
        return error_response(500, ApiError(
            code="E_INTERNAL", severity="failure",
            title=f"Something unexpected happened in Ligandry (code E_INTERNAL, id {ident}).",
            cause=f"The server log has the details under id {ident}.",
            effect="Your screens and files are safe: nothing was changed.",
            subject=Subject(kind="request", id=ident), request_id=ident))
