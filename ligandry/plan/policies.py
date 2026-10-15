"""Named Policies: a saved, visible answer to one class of Decision (UX_SPEC 2.8).

Allowed classes: `over_limit`, `supplied_pdbqt`, `engine_cannot_honour`. A Policy never answers `rigid_ack`,
`hetero_group`, `msa_server`, `box_conflict` or `nonstandard_residue`: those have no safe pre-answer. There is no
default Policy; a Policy applies only when a draft lists it, and the Plan, the Sentence and the Record name it.
"""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .models import AnsweredBy, Decision

PolicyClass = Literal["over_limit", "supplied_pdbqt", "engine_cannot_honour"]
FORBIDDEN_CLASSES = ("rigid_ack", "hetero_group", "msa_server", "box_conflict", "nonstandard_residue")
ANSWERS: Dict[str, List[str]] = {
    "over_limit": ["skip_engine", "skip_all", "fail_visibly", "pause_and_ask"],
    "supplied_pdbqt": ["re_prepare_or_ask", "dock_as_is", "leave_out"],
    "engine_cannot_honour": ["run_with_change", "skip_engine"],
}
_LOCK = threading.Lock()


class Policy(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,39}$")
    name: str = Field(min_length=1, max_length=80)
    decision_class: PolicyClass
    answer: str
    note: Optional[str] = None

    @field_validator("answer")
    @classmethod
    def _answer_fits_class(cls, value: str, info) -> str:
        klass = info.data.get("decision_class")
        if klass and value not in ANSWERS[klass]:
            raise ValueError(f"a {klass} policy answers one of {ANSWERS[klass]}, not {value!r}")
        return value


class PolicyStore:
    """Policies live in `<data dir>/settings/policies.json`."""

    def __init__(self, data_dir: Path):
        self.path = Path(data_dir) / "settings" / "policies.json"

    def load(self) -> Dict[str, Policy]:
        if not self.path.is_file():
            return {}
        return {p["id"]: Policy(**p) for p in json.loads(self.path.read_text())}

    def save(self, policies: Dict[str, Policy]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps([p.model_dump() for p in policies.values()], indent=1))

    def put(self, policy: Policy) -> Policy:
        with _LOCK:
            policies = self.load()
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
    """Answer every open Decision whose class a chosen Policy covers. Returns the `policies_applied` list of the Plan.

    `supplied_pdbqt` with answer `re_prepare_or_ask` re-prepares when a structure exists and otherwise leaves the
    Decision open (the Policy's own definition, UX_SPEC 2.8).
    """
    applied = []
    by_class = {policies[pid].decision_class: policies[pid] for pid in chosen if pid in policies}
    for decision in decisions:
        policy = by_class.get(decision.kind)
        if decision.answered_by is not None or policy is None:
            continue
        answer = policy.answer
        if decision.kind == "supplied_pdbqt" and answer == "re_prepare_or_ask":
            option = next((o for o in decision.options if o.id == "re_prepare"), None)
            if option is None or not option.available:
                continue                                            # ask: the structure is missing
            answer = "re_prepare"
        if not any(o.id == answer and o.available for o in decision.options):
            continue
        decision.answered_by = AnsweredBy(option=answer, policy=policy.id)
        applied.append({"decision": decision.id, "policy": policy.id, "option": answer, "name": policy.name})
    return applied
