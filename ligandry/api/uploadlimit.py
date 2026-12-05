"""The size of an upload, refused before it is parsed (UX_SPEC 11.1; wave 3, N122).

A multipart body is parsed, and every file part spooled to a temporary file, before the route that owns the size limit runs. A body that
declared its length was refused by the route's own check only after the parser had stored it, and a body that did not declare one (a chunked
body) was stored whole, whatever its size, before the route could say no. `UploadLimit` stands in front of the four routes that take an upload
and speaks for them with their own limits and their own 413 code: a declared length over the limit is refused without reading a byte, and a body
with no declared length is counted as it arrives and stopped at the limit, so at most one chunk past it ever reaches the parser. It sits inside the
session guard (a request that is not signed in never gets this far) and weighs nothing but a multipart POST to these four paths: JSON bodies have
the guard's own limit (`session.MAX_JSON_BYTES`). The routes keep their checks, which still refuse a file over the limit inside the slack.
"""

from __future__ import annotations

import re
from typing import Callable, List, NamedTuple, Optional

from ..messages import load
from .errors import ApiError, Fix, error_response, severity_for

SLACK = 1 << 20          # the boundary lines and the other fields a multipart body holds beside its files (the receptor route's own allowance)


def _library_limit() -> int:
    from . import libraries
    return libraries.MAX_UPLOAD_BYTES


def _target_limit() -> int:
    from .. import targets
    return targets.MAX_UPLOAD_BYTES


def _reference_limit() -> int:
    from . import receptors
    return receptors.REFERENCE_MAX_BYTES


class Upload(NamedTuple):
    path: "re.Pattern[str]"
    limit: Callable[[], int]                # read when a request comes, so the limit of the route is the one it holds now
    code: str                               # the code the route itself answers with for a file that is too large
    title: str                              # the catalogue id of its sentence, with `{limit}`
    split: bool = False                     # the route takes a molecule set, which can be uploaded in parts


UPLOADS = (
    Upload(re.compile(r"/api/libraries"), _library_limit, "E_UPLOAD_TOO_LARGE", "errors.E_UPLOAD_TOO_LARGE.body.title", split=True),
    Upload(re.compile(r"/api/libraries/[0-9a-f]{12}/files"), _library_limit, "E_UPLOAD_TOO_LARGE", "errors.E_UPLOAD_TOO_LARGE.body.title", split=True),
    Upload(re.compile(r"/api/receptors"), _target_limit, "T-TOO-BIG", "plan.T-TOO-BIG.title"),
    Upload(re.compile(r"/api/receptors/[^/]+/reference"), _reference_limit, "E_TOO_LARGE", "errors.E_TOO_LARGE.reference.title"),
)


def _header(scope: dict, name: str) -> Optional[str]:
    wanted = name.encode("latin-1")
    for key, value in scope.get("headers") or []:
        if key.lower() == wanted:
            return value.decode("latin-1")
    return None


def upload_of(scope: dict) -> Optional[Upload]:
    """The upload route this request is for: a multipart POST to one of the four paths."""
    if scope.get("method", "").upper() != "POST" or not (_header(scope, "content-type") or "").lower().startswith("multipart/"):
        return None
    return next((u for u in UPLOADS if u.path.fullmatch(scope.get("path", ""))), None)


def size_text(count: int) -> str:
    for unit, shift in (("GB", 30), ("MB", 20)):
        if count >= 1 << shift and count % (1 << shift) == 0:
            return f"{count >> shift} {unit}"
    return f"{count >> 20} MB" if count >= 1 << 20 else f"{count:,} bytes"


def refusal(upload: Upload) -> ApiError:
    """The route's own 413: its code and its sentence for its limit, nothing stored."""
    cat = load()
    title = cat.text(upload.title, limit=size_text(upload.limit()))
    fixes: List[Fix] = [Fix(id=f["id"], label=f["label"], kind=f["kind"], to=f.get("to"))
                        for f in cat.fields("errors", "E_UPLOAD_TOO_LARGE").get("fixes", [])] if upload.split else []
    return ApiError(code=upload.code, severity=severity_for(413), title=title, effect=cat.text("errors.E_UPLOAD_TOO_LARGE.effect"), fixes=fixes, detail=title)


class UploadLimit:
    """Pure ASGI middleware: refuses an upload that is too large before the multipart parser sees it."""

    def __init__(self, app: Callable):
        self.app = app

    async def __call__(self, scope: dict, receive: Callable, send: Callable) -> None:
        upload = upload_of(scope) if scope["type"] == "http" else None
        if upload is None:
            await self.app(scope, receive, send)
            return
        threshold = upload.limit() + SLACK
        declared = _header(scope, "content-length")
        if declared is not None and declared.isdigit() and int(declared) > threshold:
            await error_response(413, refusal(upload))(scope, receive, send)              # said before it is sent: nothing is read
            return
        seen, over = 0, False

        async def counted() -> dict:
            nonlocal seen, over
            if over:
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > threshold:                                                      # a body that did not declare its length, or declared it wrong
                    over = True
                    return {"type": "http.disconnect"}                                    # the parser stops here: nothing more is read or written to disk
            return message

        async def guarded(message: dict) -> None:
            if not over:                                                                  # what the route says about a body it did not get whole is replaced by ours
                await send(message)

        try:
            await self.app(scope, counted, guarded)
        except Exception:
            if not over:
                raise
        if over:
            await error_response(413, refusal(upload))(scope, receive, send)
