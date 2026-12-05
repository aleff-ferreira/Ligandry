"""The `filter` of the ledger (API_CONTRACT 1.4, UX_SPEC 5.5): the filter language of the molecule-set pages over the audited counts of a Plan's molecules.

`free:3..4`, `free=3..4`, `free>=3;free<=4`, `atoms in 20,30` or `v=1;rdkit_strict!=0` keep the molecules whose count satisfies every clause. The free-bond
brush of the flexibility page sends the first spelling. A molecule whose count is not known yet (it is not audited, or it is a supplied file with no
count) satisfies no numeric clause, not even `!=`: it is neither inside a range nor outside it, so a narrowed list never claims it, and clearing the
filter brings it back.
"""

from __future__ import annotations

import operator
from typing import Any, Callable, Dict, List, Optional

from ..libstore import StoreError, parse_filter

LEDGER_FILTER_FIELDS = ("free", "rdkit_strict", "atoms", "heavy_atoms", "torsdof")
_COMPARE = {"=": operator.eq, "!=": operator.ne, "<": operator.lt, "<=": operator.le, ">": operator.gt, ">=": operator.ge}


def _number(text: str, field: str) -> float:
    try:
        return float(text)
    except ValueError:
        raise ValueError(f"The filter value '{text}' for {field} is not a number.") from None


def _clause(field: str, op: str, value: str) -> Callable[[Dict[str, Any]], bool]:
    if op == "..":
        low_text, _, high_text = value.partition("..")
        low = _number(low_text, field) if low_text.strip() else None
        high = _number(high_text, field) if high_text.strip() else None
        return lambda row: row.get(field) is not None and (low is None or row[field] >= low) and (high is None or row[field] <= high)
    if op == "in":
        wanted = {_number(part, field) for part in value.split(",") if part.strip()}
        if not wanted:
            raise ValueError(f"The filter {field} in needs at least one number.")
        return lambda row: row.get(field) is not None and row[field] in wanted
    compare = _COMPARE.get(op)
    if compare is None:
        raise ValueError(f"The ledger filter '{field} {op}' is not understood: use =, !=, <, <=, >, >=, in, or a range low..high.")
    target = _number(value, field)
    return lambda row: row.get(field) is not None and compare(row[field], target)


def ledger_filter(text: Optional[str]) -> Callable[[Dict[str, Any]], bool]:
    """The test a ledger row must pass for `text` (every clause). A `ValueError` names the clause that is not understood."""
    try:
        clauses = parse_filter(text)
    except StoreError as exc:
        raise ValueError(str(exc)) from None
    tests: List[Callable[[Dict[str, Any]], bool]] = []
    for name, op, value in clauses:
        field = name.lower()
        if field not in LEDGER_FILTER_FIELDS:
            raise ValueError(f"The ledger can be filtered by {', '.join(LEDGER_FILTER_FIELDS)}, not by '{name}'.")
        tests.append(_clause(field, op, value))
    return lambda row: all(test(row) for test in tests)


def applied_filter(text: Optional[str]) -> str:
    """The clauses as the server applied them, without the optional `v=1;` prefix (what `applied.filter` repeats)."""
    return ";".join(part.strip() for part in (text or "").split(";") if part.strip() and part.strip().replace(" ", "") != "v=1")
