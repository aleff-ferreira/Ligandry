"""The one error object (UX_SPEC 11.1 rule 2, 9.4) and the handlers that make every failure use it.

FastAPI answers ``{detail: string}`` for an ``HTTPException`` and a list for validation errors. Both are wrapped here
into ``{code, severity, title, cause, effect, fixes, raw, subject}`` so the browser, the CLI and exports show the same
four parts: what happened, why, what it affects, what to do. The former ``detail`` rides along until every client
reads ``title`` (it is removed after M3).
"""

from __future__ import annotations

import json
import logging
import secrets
from typing import Any, List, Literal, Optional, Sequence

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

log = logging.getLogger("ligandry.api")

Severity = Literal["info", "heads_up", "decision", "blocker", "failure", "invalid"]
FixKind = Literal["apply", "navigate", "command", "link", "recheck"]

CODES = {400: "E_BAD_REQUEST", 401: "E_NOT_SIGNED_IN", 403: "E_FORBIDDEN", 404: "E_NOT_FOUND",
         405: "E_METHOD_NOT_ALLOWED", 409: "E_CONFLICT", 413: "E_TOO_LARGE", 415: "E_CONTENT_TYPE", 422: "E_INVALID",
         429: "E_RATE_LIMITED", 500: "E_INTERNAL", 503: "E_UNAVAILABLE"}


class Command(BaseModel):
    text: str
    needs_root: bool = False


class Fix(BaseModel):
    """One thing the user can do next (11.4 ``Fix``)."""
    id: str
    label: str
    kind: FixKind
    patch: Optional[List[dict]] = Field(None, description="kind 'apply': a JSON patch for the draft")
    to: Optional[str] = Field(None, description="kind 'navigate' or 'link': where to go")
    command: Optional[Command] = Field(None, description="kind 'command': what to run")
    check_ids: Optional[List[str]] = Field(None, description="kind 'recheck': preflight checks to run again")


class Subject(BaseModel):
    kind: str = Field(description="engine | ligand | target | box | plan | component | job | session | request")
    id: str


class ApiError(BaseModel):
    code: str = Field(description="stable id such as E_NOT_SIGNED_IN; the message catalogue holds the sentences")
    severity: Severity
    title: str = Field(description="what happened, one sentence")
    cause: Optional[str] = Field(None, description="why, with the evidence")
    effect: Optional[str] = Field(None, description="what it affects")
    fixes: List[Fix] = Field(default_factory=list, description="what to do")
    raw: Optional[str] = Field(None, description="the program's own words, quoted, never rewritten")
    subject: Optional[Subject] = None
    detail: Any = Field(None, description="legacy: the former FastAPI payload; removed after M3")


def code_for(status: int) -> str:
    return CODES.get(status, f"E_HTTP_{status}")


def severity_for(status: int) -> Severity:
    if status in (400, 415, 422):
        return "invalid"
    if status in (401, 403, 409):
        return "blocker"
    return "failure"


class LigandryError(Exception):
    """Raise from any handler to answer with a structured error and the given HTTP status."""

    def __init__(self, status: int, code: str, title: str, *, severity: Optional[Severity] = None,
                 cause: Optional[str] = None, effect: Optional[str] = None, fixes: Sequence[Fix] = (),
                 raw: Optional[str] = None, subject: Optional[Subject] = None):
        super().__init__(title)
        self.status = status
        self.error = ApiError(code=code, severity=severity or severity_for(status), title=title, cause=cause,
                              effect=effect, fixes=list(fixes), raw=raw, subject=subject, detail=title)


def error_response(status: int, error: ApiError, headers: Optional[dict] = None) -> JSONResponse:
    return JSONResponse(error.model_dump(mode="json"), status_code=status, headers=headers)


def from_http_exception(exc: StarletteHTTPException) -> ApiError:
    """``{detail}`` becomes the title. A dict detail that already carries ``code`` and ``title`` is taken as the
    structured error itself, so a router can raise ``HTTPException(409, {...})`` without importing this module."""
    detail = exc.detail
    if isinstance(detail, dict) and "code" in detail and "title" in detail:
        fields = {"severity": severity_for(exc.status_code), "detail": detail, **detail}
        return ApiError(**fields)
    return ApiError(code=code_for(exc.status_code), severity=severity_for(exc.status_code),
                    title=str(detail) if detail is not None else code_for(exc.status_code), detail=detail)


def from_validation(exc: RequestValidationError) -> ApiError:
    errors = jsonable_encoder(exc.errors())
    first = errors[0] if errors else {}
    where = ".".join(str(part) for part in first.get("loc", ()))
    cause = f"{where}: {first.get('msg')}" if first else None
    if len(errors) > 1:
        cause = f"{cause} (and {len(errors) - 1} more)"
    return ApiError(code="E_INVALID", severity="invalid", title="The request is not valid.", cause=cause,
                    effect="Nothing was changed.", raw=json.dumps(errors), detail=errors)


def install(app: FastAPI) -> None:
    """Register the handlers. The unexpected-failure handler logs the traceback under a short id that the page shows,
    so a report can be matched to the server log without ever showing an exception name (9.4)."""

    @app.exception_handler(LigandryError)
    async def _ligandry(request: Request, exc: LigandryError) -> JSONResponse:
        return error_response(exc.status, exc.error)

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        return error_response(exc.status_code, from_http_exception(exc), headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError) -> JSONResponse:
        return error_response(422, from_validation(exc))

    @app.exception_handler(Exception)
    async def _unexpected(request: Request, exc: Exception) -> JSONResponse:
        ident = secrets.token_hex(2)
        log.exception("E_INTERNAL %s on %s %s", ident, request.method, request.url.path)
        return error_response(500, ApiError(
            code="E_INTERNAL", severity="failure",
            title=f"Something unexpected happened in Ligandry (code E_INTERNAL, id {ident}).",
            cause=f"The server log has the details under id {ident}.",
            effect="Your screens and files are safe: nothing was changed.",
            subject=Subject(kind="request", id=ident)))
