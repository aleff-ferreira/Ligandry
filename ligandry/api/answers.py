"""The answers a route gives besides its main one, each with the model that documents it.

A route that starts a job (202 `JobRef`) and, for a preview or a result that is already current, answers 200 with a
document keeps one declared `response_model` (the main answer, which FastAPI validates and which `openapi-typescript`
sees as the success type) and lists the other answers in `responses`. The handler sends the other answer through
`answer()`, which validates the data against the model that documents it first. A handler and its documented model can
therefore not drift apart unnoticed: the request fails at once (500 `E_INTERNAL`, a server defect) instead of
publishing a body the interface was never told about.

`errors()` documents the refusals a route owns (404, 409, 501, ...) with the one error object (contract 1.2), so the
generated client types them instead of guessing.
"""

from __future__ import annotations

from typing import Any, Dict, Mapping, Optional

from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import TypeAdapter

from .errors import ErrorBody

STATUS_TEXT = {400: "Unreadable input.", 403: "Refused: the session, the origin or a setting does not allow it.", 404: "No such id.",
               409: "The state does not allow it; `error.code` says why and `error.fixes` what to do.", 413: "The upload is too large.",
               415: "The file format is not supported.", 422: "Validation: `error.fields` names the fields.",
               501: "Not available in this version (`E_NOT_AVAILABLE`); nothing was changed.",
               503: "A tool or environment is missing (`E_WORKER_UNAVAILABLE`); `error.fixes` names the component to install."}


def answer(model: Any, data: Any, status: int = 200, headers: Optional[Mapping[str, str]] = None) -> JSONResponse:
    """`data` checked against `model` (a Pydantic model or a typing form such as a Union), sent with `status`."""
    checked = TypeAdapter(model).validate_python(data)
    return JSONResponse(jsonable_encoder(checked), status_code=status, headers=dict(headers) if headers else None)


def errors(*statuses: int, **described: str) -> Dict[int, Dict[str, Any]]:
    """`responses` entries for the refusals a route owns; `described` (keyword `s404="..."`) replaces a default sentence."""
    out: Dict[int, Dict[str, Any]] = {}
    for status in statuses:
        out[status] = {"model": ErrorBody, "description": described.get(f"s{status}") or STATUS_TEXT.get(status, "Refused.")}
    return out
