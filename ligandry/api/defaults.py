"""`GET /api/defaults`: every default the server applies, with its unit, limits and the reason it is the default (UX_SPEC 4.7,
"every default is visible, carries its provenance and resets with one click"; API_CONTRACT 4.25).

The answer is derived, not typed a second time. Values and limits are read from the same Pydantic models that validate a
draft (`plan.models`) and a settings patch (`api.settings`) and from `settings.DEFAULTS`, so the server's validation and this
document cannot drift apart; what a model cannot say (the unit, a control's step, the band Ligandry recommends, a sentence of
why) is the small tables below, and the sentences are the message catalogue's (`plan.default.*`). A page therefore holds no
default of its own (L2): it shows what this answer says, and Reset on a settings row is a JSON merge patch with `null`.
"""

from __future__ import annotations

import typing
from typing import Any, Dict, List, Optional, Tuple, Type

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field
from pydantic.fields import FieldInfo

from .. import settings as store
from ..messages import load, text
from ..plan.models import MoleculesDraft, PocketDraft, TargetDraft, TrustChecks
from . import machine
from . import settings as settings_api

router = APIRouter(prefix="/api/defaults", tags=["defaults"])

VERSION = 1


class Recommended(BaseModel):
    min: float
    max: float


class SettingDefault(BaseModel):
    """One setting: its default and what a control needs to show it honestly."""
    model_config = ConfigDict(extra="forbid")
    id: str = Field(description="the dotted path of the setting in the Draft (`pocket.spacing`) or in the settings document (`network.work_offline`)")
    value: Any = Field(None, description="the default; `null` means the setting is unset by default (a proxy, a folder)")
    unit: Optional[str] = Field(None, description="the unit symbol a control prints beside the number (`Å`, `%`)")
    minimum: Optional[float] = None
    exclusive_minimum: bool = Field(False, description="the minimum itself is refused (`spacing` must be above 0.05)")
    maximum: Optional[float] = None
    step: Optional[float] = Field(None, description="the step a control offers")
    recommended: Optional[Recommended] = Field(None, description="the band Ligandry recommends inside the limits")
    options: Optional[List[str]] = Field(None, description="the values of an enumeration, in the order a control lists them")
    reason: Optional[str] = Field(None, description="one sentence of why this is the default")
    basis: Optional[str] = Field(None, description="where the number comes from, shown on request")


class DefaultsDoc(BaseModel):
    version: int = Field(VERSION, description="the shape of this document")
    draft: Dict[str, SettingDefault] = Field(description="the settings of a Draft that the Plan does not describe: pocket, molecules, target and trust checks")
    settings: Dict[str, SettingDefault] = Field(description="every leaf of the settings document")


# ---- what the models cannot say ---------------------------------------------------------------------------------------------------------
# id -> (model, field name, unit, step, recommended band)
DRAFT: Dict[str, Tuple[Type[BaseModel], str, Optional[str], Optional[float], Optional[Tuple[float, float]]]] = {
    "pocket.spacing": (PocketDraft, "spacing", "Å", 0.025, (0.25, 0.5)),
    "pocket.padding": (PocketDraft, "padding", "Å", 0.5, None),
    "molecules.shape": (MoleculesDraft, "shape", None, None, None),
    "target.ph": (TargetDraft, "ph", None, 0.1, None),
    "target.waters": (TargetDraft, "waters", None, None, None),
    "target.additives": (TargetDraft, "additives", None, None, None),
    "target.hydrogens": (TargetDraft, "hydrogens", None, None, None),
    "trust_checks.redock": (TrustChecks, "redock", None, None, None),
    "trust_checks.controls_first": (TrustChecks, "controls_first", None, None, None),
}
# settings leaf -> (unit, step); the limits and options come from the patch models of `api.settings`
SETTINGS_UNITS: Dict[str, Tuple[Optional[str], Optional[float]]] = {
    "appearance.text_size_pct": ("%", 5),
    "computer.cpu_thread_limit": ("threads", 1),
}
SETTINGS_PATCH: Dict[str, Type[BaseModel]] = {
    "appearance": settings_api.AppearancePatch, "computer": settings_api.ComputerPatch, "storage": settings_api.StoragePatch,
    "network": settings_api.NetworkPatch, "privacy": settings_api.PrivacyPatch, "advanced": settings_api.AdvancedPatch,
}


def _unwrap(annotation: Any) -> Any:
    """`Optional[X]` -> `X`."""
    if typing.get_origin(annotation) is typing.Union:
        inner = [a for a in typing.get_args(annotation) if a is not type(None)]
        if len(inner) == 1:
            return _unwrap(inner[0])
    return annotation


def _options(annotation: Any) -> Optional[List[str]]:
    inner = _unwrap(annotation)
    if typing.get_origin(inner) is typing.Literal:
        return [str(a) for a in typing.get_args(inner)]
    return None


def _limits(info: FieldInfo) -> Tuple[Optional[float], bool, Optional[float]]:
    """(minimum, the minimum is exclusive, maximum) from the field's `ge`, `gt`, `le`, `lt`."""
    minimum: Optional[float] = None
    exclusive = False
    maximum: Optional[float] = None
    for meta in info.metadata:
        if getattr(meta, "ge", None) is not None:
            minimum, exclusive = float(meta.ge), False
        if getattr(meta, "gt", None) is not None:
            minimum, exclusive = float(meta.gt), True
        if getattr(meta, "le", None) is not None:
            maximum = float(meta.le)
        if getattr(meta, "lt", None) is not None:
            maximum = float(meta.lt)
    return minimum, exclusive, maximum


def _sentence(setting_id: str, field: str) -> Optional[str]:
    message_id = f"plan.default.{setting_id.replace('.', '_')}.{field}"
    return text(message_id) if message_id in load().messages else None


def _entry(setting_id: str, value: Any, info: Optional[FieldInfo], unit: Optional[str] = None, step: Optional[float] = None,
           recommended: Optional[Tuple[float, float]] = None) -> Dict[str, Any]:
    minimum, exclusive, maximum = _limits(info) if info is not None else (None, False, None)
    return {
        "id": setting_id, "value": value, "unit": unit, "minimum": minimum, "exclusive_minimum": exclusive, "maximum": maximum,
        "step": step, "recommended": {"min": recommended[0], "max": recommended[1]} if recommended else None,
        "options": _options(info.annotation) if info is not None else None,
        "reason": _sentence(setting_id, "reason"), "basis": _sentence(setting_id, "basis"),
    }


def _default_of(info: FieldInfo) -> Any:
    return info.get_default(call_default_factory=True)


def _leaves(node: Any, prefix: str = "") -> List[Tuple[str, Any]]:
    if isinstance(node, dict) and node and all(isinstance(k, str) for k in node):
        out: List[Tuple[str, Any]] = []
        for key, value in node.items():
            out.extend(_leaves(value, f"{prefix}{key}."))
        return out
    return [(prefix[:-1], node)]


def _patch_field(path: str) -> Optional[FieldInfo]:
    """The patch model's field for `section.key` or `section.mirrors.key`."""
    parts = path.split(".")
    model = SETTINGS_PATCH.get(parts[0])
    for part in parts[1:]:
        if model is None:
            return None
        info = model.model_fields.get(part)
        if info is None:
            return None
        inner = _unwrap(info.annotation)
        if len(parts) > 2 and part == parts[1] and isinstance(inner, type) and issubclass(inner, BaseModel):
            model = inner
            continue
        return info
    return None


def build_document() -> Dict[str, Any]:
    draft = {setting_id: _entry(setting_id, _default_of(model.model_fields[field]), model.model_fields[field], unit, step, band)
             for setting_id, (model, field, unit, step, band) in DRAFT.items()}
    settings: Dict[str, Any] = {}
    threads = machine.cached_system().info
    thread_count = threads.cpu_affinity or threads.cpu_count or 1
    for path, value in _leaves(store.DEFAULTS):
        if path == "computer.cpu_thread_limit":
            value = max(1, int(thread_count) - 1)          # the stored default is `null`: "cores minus one, computed when read"
        unit, step = SETTINGS_UNITS.get(path, (None, None))
        settings[path] = _entry(path, value, _patch_field(path), unit, step)
    return {"version": VERSION, "draft": draft, "settings": settings}


@router.get("", response_model=DefaultsDoc, response_model_exclude_none=False)
def get_defaults() -> Dict[str, Any]:
    return build_document()
