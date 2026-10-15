"""`GET /api/messages`: the message catalogue (UX_SPEC 9.4), so the browser, the CLI and exports share one set of sentences.

Ids are `domain.id.field`; `?domain=` narrows the answer to one of the seven domains. Values are sentences with
`{placeholders}`, lists (button labels, fix entries) or plural objects (`{"one": ..., "other": ...}`).
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import __version__
from ..messages import DOMAINS, load
from .errors import LigandryError, Subject

router = APIRouter(prefix="/api/messages", tags=["messages"])


class MessagesOut(BaseModel):
    version: str = Field(description="the Ligandry version the catalogue ships with")
    domains: List[str]
    messages: Dict[str, Any] = Field(description="`domain.id.field` -> sentence, list or plural object")


@router.get("", response_model=MessagesOut)
def messages(domain: Optional[str] = None) -> Dict[str, Any]:
    cat = load()
    if domain is not None and domain not in DOMAINS:
        raise LigandryError(404, "E_UNKNOWN_DOMAIN", cat.text("errors.E_UNKNOWN_DOMAIN.title", domain=domain),
                            cause=cat.text("errors.E_UNKNOWN_DOMAIN.cause", domains=", ".join(DOMAINS)),
                            effect=cat.text("errors.E_UNKNOWN_DOMAIN.effect"), subject=Subject(kind="request", id=domain))
    selected = cat.domain(domain) if domain else dict(cat.messages)
    return {"version": __version__, "domains": [domain] if domain else list(DOMAINS), "messages": selected}
