"""Named Policies: a saved, visible answer to one class of Decision (UX_SPEC 2.8, API_CONTRACT 7.9).

Allowed classes and answers (the contract's words): `over_limit` (`skip_and_list` | `fail_visibly`;
it answers `over_limit` and `over_limit_remainder` as one class), `supplied_pdbqt` (`re_prepare_when_structure_else_ask`),
`engine_cannot_honour` (`run_with_change` | `skip_for_engine`). A Policy never answers `rigid_ack`, `hetero_group`,
`msa_server`, `box_conflict`, `nonstandard_residue` or `metal_model` (422 `POLICY_CLASS`): those have no safe pre-answer. There is no
default Policy; a Policy applies only when a draft lists it, and the Plan, the Sentence and the Record name it.

`pause_and_ask` was an answer of the `over_limit` class until December 2026 and nothing could carry it out: a screen cannot wait for a
Decision. It is not accepted any more (422 `E_VALIDATION`), and a Policy an earlier version saved with it is not loaded: `PolicyStore.load`
skips a row that no longer fits the model, like any damaged row, so the Policies list is not broken by it, a draft that still lists it is
told the Policy no longer exists (`E_POLICY_UNKNOWN`) and its Decision stays open. The next write of the Policies leaves the row out of the
file; saving a Policy again under the same name gives it an answer that works.
"""

from __future__ import annotations

import json
import re
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .models import AnsweredBy, Decision

PolicyClass = Literal["over_limit", "supplied_pdbqt", "engine_cannot_honour"]
FORBIDDEN_CLASSES = ("rigid_ack", "hetero_group", "msa_server", "box_conflict", "nonstandard_residue", "metal_model", "salts")
ANSWERS: Dict[str, List[str]] = {
    "over_limit": ["skip_and_list", "fail_visibly"],
    "supplied_pdbqt": ["re_prepare_when_structure_else_ask"],
    "engine_cannot_honour": ["run_with_change", "skip_for_engine"],
}
# a Policy answer -> the option of each Decision kind it answers (None: the Decision stays open and asks)
OPTION_FOR: Dict[str, Dict[str, Optional[str]]] = {
    "skip_and_list": {"over_limit": "skip_engine", "over_limit_remainder": "skip_and_list"},
    "fail_visibly": {"over_limit": "fail_visibly", "over_limit_remainder": "fail_visibly"},
    "re_prepare_when_structure_else_ask": {"supplied_pdbqt": "re_prepare"},
    "run_with_change": {"engine_cannot_honour": "run_with_change"},
    "skip_for_engine": {"engine_cannot_honour": "skip_engine"},
}
CLASS_OF_KIND = {"over_limit": "over_limit", "over_limit_remainder": "over_limit", "supplied_pdbqt": "supplied_pdbqt",
                 "engine_cannot_honour": "engine_cannot_honour"}
_LOCK = threading.Lock()


def now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


class Policy(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,39}$")
    name: str = Field(min_length=1, max_length=80)
    decision_class: PolicyClass = Field(alias="class")
    answer: str
    description: str = ""
    created_at: Optional[str] = None

    @field_validator("answer")
    @classmethod
    def _answer_fits_class(cls, value: str, info) -> str:
        klass = info.data.get("decision_class")
        if klass and value not in ANSWERS[klass]:
            raise ValueError(f"a {klass} policy answers one of {ANSWERS[klass]}, not {value!r}")
        return value

    def to_doc(self) -> Dict[str, Any]:
        """The contract's `Policy` (7.9): `class`, not `decision_class`; `used_by` is filled by the API."""
        return {"id": self.id, "name": self.name, "class": self.decision_class, "answer": self.answer,
                "created_at": self.created_at, "used_by": [], "description": self.description}


class PolicyStore:
    """Policies live in `<data dir>/policies.json` (API_CONTRACT 7.9)."""

    def __init__(self, data_dir: Path):
        self.path = Path(data_dir) / "policies.json"

    def load(self) -> Dict[str, Policy]:
        if not self.path.is_file():
            return {}
        try:
            rows = json.loads(self.path.read_text())
        except ValueError:
            return {}
        out: Dict[str, Policy] = {}
        for row in rows:
            if "class" not in row and "decision_class" in row:
                row = {**row, "class": row.pop("decision_class")}
            try:
                out[row["id"]] = Policy(**row)
            except Exception:                                      # noqa: BLE001  a damaged row is skipped, never guessed
                continue
        return out

    def save(self, policies: Dict[str, Policy]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps([p.model_dump(by_alias=True) for p in policies.values()], indent=1))

    def put(self, policy: Policy) -> Policy:
        with _LOCK:
            policies = self.load()
            if policy.created_at is None:
                policy.created_at = policies[policy.id].created_at if policy.id in policies else now()
            policies[policy.id] = policy
            self.save(policies)
        return policy

    def delete(self, policy_id: str) -> bool:
        with _LOCK:
            policies = self.load()
            if policy_id not in policies:
                return False
            del policies[policy_id]
            self.save(policies)
        return True


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40] or "policy"


def apply_policies(decisions: List[Decision], policies: Dict[str, Policy], chosen: List[str]) -> List[Dict[str, str]]:
    """Answer every open Decision whose class a chosen Policy covers. Returns the Plan's `policies_applied`
    (`{decision_id, policy_id, policy_name, option}`, API_CONTRACT 7.2).

    `supplied_pdbqt` with `re_prepare_when_structure_else_ask` re-prepares when a structure exists and otherwise leaves
    the Decision open.
    """
    applied = []
    by_class = {policies[pid].decision_class: policies[pid] for pid in chosen if pid in policies}
    for decision in decisions:
        policy = by_class.get(CLASS_OF_KIND.get(decision.kind, ""))
        if decision.answered_by is not None or policy is None:
            continue
        option = OPTION_FOR.get(policy.answer, {}).get(decision.kind)
        if option is None:
            continue
        if not any(o.id == option and o.available for o in decision.options):
            continue                                                # ask: the structure is missing, or the option is gone
        decision.answered_by = AnsweredBy(option=option, policy=policy.id, at=now())
        applied.append({"decision_id": decision.id, "policy_id": policy.id, "policy_name": policy.name, "option": option})
    return applied
