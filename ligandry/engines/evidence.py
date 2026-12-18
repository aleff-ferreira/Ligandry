"""The evidence vocabulary every estimate and claim carries (UX_SPEC 2.8, 11.4 `Evidence`).

A number measured on this computer (a self-test, a run) is `measured_here`. Numbers from the research notes were
measured on one laptop (engine-params.md Appendix A); on any other machine they are an `estimate` whose `basis` names
that measurement. Engines without that benchmark remain `unverified` and carry no time estimate (L8). A successful
job or kernel check records evidence about that execution only.
"""

from __future__ import annotations

from typing import Any, Dict, Optional

MEASURED_HERE = "measured_here"
YOUR_HISTORY = "your_history"
ENGINE_DOCS = "engine_docs"
ESTIMATE = "estimate"
UNVERIFIED = "unverified"
EVIDENCE = (MEASURED_HERE, YOUR_HISTORY, ENGINE_DOCS, ESTIMATE, UNVERIFIED)

NOTES_HOST = "measured on a similar computer (RTX 5070 Laptop GPU, WSL2; engine-params.md Appendix A)"
VERIFIED_ENGINES = frozenset({"autodock-gpu", "gnina"})            # engines benchmarked in the reference notes


def figure(value: Any, evidence: str, basis: str, **extra: Any) -> Dict[str, Any]:
    """A value with its evidence chip and the sentence that justifies it."""
    if evidence not in EVIDENCE:
        raise ValueError(f"unknown evidence {evidence!r}")
    return {"value": value, "evidence": evidence, "basis": basis, **extra}


def no_estimate(reason: str) -> Dict[str, Any]:
    """What an unmeasured engine shows instead of a number: never a plausible figure (L8)."""
    return {"value": None, "evidence": UNVERIFIED, "basis": reason}


def engine_evidence(engine_id: str) -> str:
    return ESTIMATE if engine_id in VERIFIED_ENGINES else UNVERIFIED


def is_unverified(engine_id: Optional[str]) -> bool:
    return engine_id not in VERIFIED_ENGINES
