"""`GET /api/messages`: the message catalogue (UX_SPEC 9.4; API_CONTRACT 4.24), so the browser, the CLI and exports
share one set of sentences.

Ids are `domain.id.field`; the answer groups them as `domains[domain][id][field]` (`MessageEntry`). `?domain=` takes a
comma-separated list of the seven domains; `?since=<version>` answers an empty `domains` when the catalogue is the one
that version shipped, so a client that cached it fetches nothing. Public (no cookie: `session.COOKIE_EXEMPT`),
read-only, cached for five minutes.
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, Field

from .. import __version__
from ..messages import DOMAINS, load, split_id
from .errors import LigandryError, Subject

router = APIRouter(prefix="/api/messages", tags=["messages"])
CACHE_CONTROL = "public, max-age=300"

MessageEntry = Dict[str, Any]          # title?, body?, cause?, effect?, fixes?, one?, other?, plus the fields a code needs (label, help, ...)


class MessagesOut(BaseModel):
    version: str = Field(description="the Ligandry version the catalogue ships with")
    domains: Dict[str, Dict[str, MessageEntry]] = Field(
        description="domain -> code -> field -> sentence, list or plural object (`domains.install.S05.title`)")


def grouped(messages: Dict[str, Any], domains: Optional[list] = None) -> Dict[str, Dict[str, MessageEntry]]:
    """`domain.code.field` entries grouped by domain and code; a code may itself contain dots (`box.too_big`)."""
    out: Dict[str, Dict[str, MessageEntry]] = {}
    for message_id, value in messages.items():
        domain, code, field = split_id(message_id)
        if domains is not None and domain not in domains:
            continue
        out.setdefault(domain, {}).setdefault(code, {})[field] = value
    return out


@router.get("", response_model=MessagesOut)
def messages(response: Response,
             domain: Optional[str] = Query(None, description="comma-separated domains; default all seven"),
             since: Optional[str] = Query(None, description="the version a client already holds")) -> Dict[str, Any]:
    cat = load()
    wanted = None
    if domain:
        wanted = [d.strip() for d in domain.split(",") if d.strip()]
        unknown = [d for d in wanted if d not in DOMAINS]
        if unknown:
            raise LigandryError(404, "E_UNKNOWN_DOMAIN", cat.text("errors.E_UNKNOWN_DOMAIN.title", domain=unknown[0]),
                                cause=cat.text("errors.E_UNKNOWN_DOMAIN.cause", domains=", ".join(DOMAINS)),
                                effect=cat.text("errors.E_UNKNOWN_DOMAIN.effect"), subject=Subject(kind="request", id=unknown[0]))
    response.headers["Cache-Control"] = CACHE_CONTROL
    if since is not None and since == __version__:
        return {"version": __version__, "domains": {}}
    return {"version": __version__, "domains": grouped(cat.messages, wanted)}
