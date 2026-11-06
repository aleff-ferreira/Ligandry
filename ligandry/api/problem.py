"""Notices, Decisions, Figures and the error helper of the B4 routers (UX_SPEC 11.1 rules 1, 2, 8; 11.4).

The error object itself (`ApiError`, `Fix`, `Command`, `Subject`) and the exception the handlers turn into it
(`LigandryError`) are B1's, in `errors.py`; this module adds the payload shapes the targets and molecule-set
documents carry (`Notice`, `Decision`, `Figure`) and `api_error(...)`, a one-call way to raise with a stable code.
Copy that reaches the user is final; codes are stable ids (`T-*`, `BOX-*`, `LIB-*`, `E_*`).
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field, model_validator

from .errors import ApiError, Command, Fix, LigandryError, Subject

__all__ = ["ApiError", "Command", "Fix", "LigandryError", "Subject", "Evidence", "Severity", "FigureState", "Notice",
           "Decision", "DecisionOption", "Affects", "AnsweredBy", "Range", "Figure", "api_error", "figure"]

Evidence = Literal["measured_here", "your_history", "engine_docs", "estimate", "unverified"]
Severity = Literal["info", "heads_up", "decision", "blocker", "failure", "invalid"]
FigureState = Literal["value", "zero", "estimated", "missing", "not_applicable", "nonfinite", "pending", "failed"]


class Notice(BaseModel):
    """The Notice of API_CONTRACT 2.3: `id` is the instance id, `code` the stable id (a producer that sends only
    `id` gets `code` equal to it, so every notice carries both)."""
    id: str
    code: Optional[str] = Field(None, description="stable id (T-*, BOX-*, LIB-*); equals `id` unless the producer set it")
    severity: Severity
    title: str
    cause: Optional[str] = None
    effect: Optional[str] = None
    raw: Optional[str] = None
    subject: Optional[Subject] = None
    fixes: List[Fix] = Field(default_factory=list)
    evidence: Optional[Evidence] = None
    persistent: bool = False

    @model_validator(mode="after")
    def _code_defaults_to_id(self) -> "Notice":
        if self.code is None:
            self.code = self.id
        return self


class DecisionOption(BaseModel):
    id: str
    label: str
    consequence: str
    recommended: Optional[bool] = None
    patch: List[Dict[str, Any]] = Field(default_factory=list)
    needs_ack: Optional[bool] = None


class Affects(BaseModel):
    ligands: int = 0
    engines: List[str] = Field(default_factory=list)


class AnsweredBy(BaseModel):
    option: str
    at: str
    policy: Optional[str] = None
    reason: Optional[str] = None


class Decision(BaseModel):
    id: str
    kind: Literal["over_limit", "rigid_ack", "rigid_body_found", "supplied_pdbqt", "engine_cannot_honour",
                  "hetero_group", "nonstandard_residue", "msa_server", "box_conflict", "salts", "name_collision"]
    question: str
    required: bool = True
    options: List[DecisionOption]
    affects: Affects = Field(default_factory=Affects)
    answered_by: Optional[AnsweredBy] = None


class Range(BaseModel):
    low: float
    high: float


class Figure(BaseModel):
    """A number with its state, so a blank cell is impossible (L6) and every number opens (L3)."""
    state: FigureState
    value: Optional[float] = None
    unit: Optional[str] = None
    direction: Optional[Literal["lower_better", "higher_better"]] = None
    reason: Optional[str] = None
    raw: Optional[str] = None
    uncertainty: Optional[Range] = None
    evidence: Optional[Evidence] = None
    basis: str


def api_error(status: int, code: str, title: str, *, cause: Optional[str] = None, effect: Optional[str] = None,
              fixes: Optional[List[Fix]] = None, raw: Optional[str] = None, subject: Optional[Subject] = None,
              severity: Optional[Severity] = None, fields: Optional[List[Dict[str, Any]]] = None,
              current: Any = None) -> LigandryError:
    """The exception to `raise`: B1's handler answers with the error object and this status. `fields` names the
    offending keys of a 422 (contract 1.2); `current` rides along on a 409 or 412 (the document as it is now)."""
    return LigandryError(status, code, title, severity=severity, cause=cause, effect=effect, fixes=fixes or [], raw=raw,
                         subject=subject, fields=fields, current=current)


def figure(value: Optional[float], unit: Optional[str], basis: str, evidence: Optional[Evidence] = None,
           state: Optional[FigureState] = None, **kw: Any) -> Figure:
    """A Figure from a value: `zero` for 0, `value` otherwise, or the state given (`missing`, `estimated`, ...)."""
    if state is None:
        if value is None:
            state = "missing"
        elif value != value or value in (float("inf"), float("-inf")):
            state = "nonfinite"
        elif evidence == "estimate":
            state = "estimated"
        else:
            state = "zero" if value == 0 else "value"
    return Figure(state=state, value=None if state in ("missing", "nonfinite", "pending", "failed", "not_applicable") else value,
                  unit=unit, basis=basis, evidence=evidence, **kw)
