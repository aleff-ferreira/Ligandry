"""`GET /api/preflight` and `POST /api/preflight/recheck` (API_CONTRACT 4.5; UX_SPEC SETUP.CHECK).

Seventeen rows (`P01` to `P17`), each with its status word, what was measured and how we know, fixes, the
components it blocks and the installer state it maps to; the System step card for the selection; the measured
network speed. The run is cached per selection and prefix; `refresh=1` runs it again; `recheck` re-runs only the
rows a fix card owns (within a second) and keeps the others.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from ..installer.preflight import CHECK_IDS
from .errors import LigandryError
from .install import NetworkSpeedOut, NoticeOut, PreflightCheckOut, SystemStepOut, preflight_doc

router = APIRouter(prefix="/api/preflight", tags=["preflight"])


class PrefixOut(BaseModel):
    path: str
    ok: bool
    problems: List[NoticeOut]


class PreflightDoc(BaseModel):
    """API_CONTRACT 4.5. `for` lists the components the rows were evaluated for; `states` the installer states they map to."""
    checks: List[PreflightCheckOut] = Field(description="always 17 rows, in id order")
    worst: str
    title: str
    system_step: Optional[SystemStepOut] = None
    network_speed: Optional[NetworkSpeedOut] = None
    prefix: PrefixOut
    checked_at: str
    seconds: float
    for_: List[str] = Field(alias="for", default_factory=list)
    states: List[str] = Field(default_factory=list)
    model_config = {"populate_by_name": True}


class RecheckIn(BaseModel):
    check_ids: List[str]
    for_: Optional[List[str]] = Field(None, alias="for")
    prefix: Optional[str] = None
    model_config = {"populate_by_name": True}


def _split(for_: Optional[str]) -> Optional[List[str]]:
    if for_ is None or for_ == "":
        return None
    return [c for c in for_.split(",") if c]


@router.get("", response_model=PreflightDoc, response_model_by_alias=True)
def preflight(refresh: int = Query(0), for_: Optional[str] = Query(None, alias="for", description="comma-separated component ids; `all` for every component"),
              prefix: Optional[str] = Query(None, description="evaluate another install folder before changing it (S17, S18, S46)")) -> Dict[str, Any]:
    """Run or return the cached preflight (`P01` to `P17`)."""
    return preflight_doc(refresh=bool(refresh), for_ids=_split(for_), prefix_path=prefix)


@router.post("/recheck", response_model=PreflightDoc, response_model_by_alias=True)
def recheck(body: RecheckIn) -> Dict[str, Any]:
    """Re-run only the named checks (what 'I ran it, check again' does) and return the whole document."""
    unknown = [c for c in body.check_ids if c not in CHECK_IDS]
    if unknown:
        raise LigandryError(422, "E_VALIDATION", "Unknown preflight check.", cause=", ".join(unknown), effect="Nothing was changed.",
                            fields=[{"type": "value_error", "loc": ["body", "check_ids"], "msg": f"unknown: {', '.join(unknown)}", "input": body.check_ids}])
    only = body.check_ids or list(CHECK_IDS)
    return preflight_doc(for_ids=body.for_, prefix_path=body.prefix, only=only)
