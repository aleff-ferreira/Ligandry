"""JSON storage for drafts (with ETags and merge patch) and immutable plans, under the data directory."""

from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from ..paths import get_data
from ..prep.meeko_worker import canonical_json
from .models import RETIRED_REMAINDER_ANSWERS

_LOCK = threading.RLock()
_DRAFT_ID = r"^[0-9a-f]{12}$"


def _write_json_atomic(path: Path, doc: Any, strict: bool = False) -> None:
    """Write `doc` to `path` atomically. `strict` refuses NaN and Infinity (ValueError) instead of writing the words, which JSON does not have: the
    draft a person edits is written that way, so a file that strict readers cannot read is never made."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp.{os.getpid()}.{threading.get_ident()}")
    payload = json.dumps(doc, default=str, allow_nan=not strict).encode("utf-8")
    with tmp.open("wb") as fh:
        fh.write(payload)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def data_dir() -> Path:
    """Where drafts, plans, audits and policies live: the data folder (API_CONTRACT 1.9), the same one as the screens
    (`ligandry.api.runstate.data_dir`), so `POST /api/runs {plan_id}` finds the plan this API stored and
    `POST /api/samples/{id}/open` hands out a `draft_url` that answers. It was the install prefix while the run store
    was; both moved together."""
    return get_data()


class Conflict(Exception):
    """`If-Match` does not match the stored draft: someone else saved first."""


class NotFound(Exception):
    pass


def now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def content_hash(doc: Any) -> str:
    return hashlib.sha256(canonical_json(doc).encode()).hexdigest()


def etag_of(doc: Dict[str, Any]) -> str:
    """The draft edit revision. A computed plan is derived metadata."""
    editable_revision = {key: value for key, value in doc.items() if key != "plan"}
    return '"' + content_hash(editable_revision)[:16] + '"'


def normalise_etag(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    value = value.strip()
    if value.startswith("W/"):
        value = value[2:]
    return value if value.startswith('"') else f'"{value}"'


def merge_patch(target: Any, patch: Any) -> Any:
    """RFC 7386 JSON merge patch: objects merge recursively, null deletes, anything else replaces."""
    if not isinstance(patch, dict):
        return patch
    out = dict(target) if isinstance(target, dict) else {}
    for key, value in patch.items():
        if value is None:
            out.pop(key, None)
        else:
            out[key] = merge_patch(out.get(key), value)
    return out


def without_retired_answers(draft: Dict[str, Any]) -> Dict[str, Any]:
    """A stored draft as the program reads it today: the answer to "molecules a sampled audit did not check" that is not offered any more is not
    there. An earlier version offered `pause_and_ask` and stored it twice (the radio's field and the answer under `decisions`); a draft that
    still holds it loads, and the Plan asks the question again and keeps Start closed until the person chooses one of the two that remain.

    Only reading goes through here: a request that writes the retired answer is refused (`Draft`), and the file itself is rewritten without it
    by the draft's next edit."""
    answers = draft.get("decisions")
    answer = answers.get("over_limit_remainder") if isinstance(answers, dict) else None
    answer_retired = isinstance(answer, dict) and answer.get("option") in RETIRED_REMAINDER_ANSWERS
    field_retired = draft.get("over_limit_remainder") in RETIRED_REMAINDER_ANSWERS
    if not (answer_retired or field_retired):
        return draft
    out = dict(draft)
    if answer_retired:                                    # the answer is what the Plan reads: its twin goes with it
        out["decisions"] = {key: value for key, value in answers.items() if key != "over_limit_remainder"}
        out.pop("over_limit_remainder", None)
    elif field_retired:                                   # an answer that is still offered is read as it always was
        out.pop("over_limit_remainder", None)
    return out


class DraftStore:
    def __init__(self, data_dir: Path):
        self.root = Path(data_dir) / "drafts"

    def _path(self, draft_id: str) -> Path:
        return self.root / f"{draft_id}.json"

    def create(self, draft: Dict[str, Any]) -> Tuple[Dict[str, Any], str]:
        self.root.mkdir(parents=True, exist_ok=True)
        doc = dict(draft)
        doc.update(id=uuid.uuid4().hex[:12], created=now(), updated=now(), version=1)
        with _LOCK:
            _write_json_atomic(self._path(doc["id"]), doc, strict=True)
        return doc, etag_of(doc)

    def get(self, draft_id: str) -> Tuple[Dict[str, Any], str]:
        path = self._path(draft_id)
        if not path.is_file():
            raise NotFound(draft_id)
        doc = without_retired_answers(json.loads(path.read_text()))
        return doc, etag_of(doc)

    def _write(self, draft_id: str, doc: Dict[str, Any], if_match: Optional[str]) -> Tuple[Dict[str, Any], str]:
        with _LOCK:
            current, etag = self.get(draft_id)
            if if_match is not None and normalise_etag(if_match) != etag:
                raise Conflict(etag)
            doc = dict(doc)
            doc.update(id=draft_id, created=current.get("created"), updated=now(), version=current.get("version", 0) + 1)
            _write_json_atomic(self._path(draft_id), doc, strict=True)
        return doc, etag_of(doc)

    def replace(self, draft_id: str, draft: Dict[str, Any], if_match: Optional[str]) -> Tuple[Dict[str, Any], str]:
        return self._write(draft_id, draft, if_match)

    def patch(self, draft_id: str, patch: Dict[str, Any], if_match: Optional[str]) -> Tuple[Dict[str, Any], str]:
        with _LOCK:
            current, _ = self.get(draft_id)
            merged = merge_patch(current, {k: v for k, v in patch.items() if k not in ("id", "created", "updated", "version")})
            return self._write(draft_id, merged, if_match)

    def delete(self, draft_id: str) -> None:
        path = self._path(draft_id)
        if not path.is_file():
            raise NotFound(draft_id)
        path.unlink()

    def list(self) -> List[Dict[str, Any]]:
        if not self.root.is_dir():
            return []
        out = []
        for path in sorted(self.root.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
            doc = without_retired_answers(json.loads(path.read_text()))
            out.append({"id": doc["id"], "name": doc.get("name", ""), "created": doc.get("created"),
                        "updated": doc.get("updated"), "version": doc.get("version", 0), "etag": etag_of(doc)})
        return out


    def set_plan_link(self, draft_id: str, plan_id: str, plan_hash: str, expected_etag: Optional[str] = None) -> None:
        """Record the last Plan computed for a draft (`Draft.plan`, API_CONTRACT 7.1) without touching the ETag check."""
        with _LOCK:
            current, current_etag = self.get(draft_id)
            if current.get("status") == "started" or (expected_etag is not None and current_etag != expected_etag):
                return  # A newer edit or a sealed screen owns the draft now.
            current["plan"] = {"plan_id": plan_id, "plan_hash": plan_hash, "at": now()}
            _write_json_atomic(self._path(draft_id), current)

    def mark_started(self, draft_id: str, run_id: str) -> None:
        with _LOCK:
            current, _ = self.get(draft_id)
            current.update(status="started", run_id=run_id, updated=now(), version=current.get("version", 0) + 1)
            _write_json_atomic(self._path(draft_id), current)


class PlanStore:
    """Plans are immutable in their inputs: `plan_id` is derived from the hash of the inputs, so recomputing the same
    draft with the same tools overwrites the same folder (the audit fills in) and a changed input is a new plan.
    Beside `plan.json` and `ledger.json` the folder keeps the draft the plan was computed from and the private facts
    (server paths, ids) that never leave the server."""

    def __init__(self, data_dir: Path):
        self.root = Path(data_dir) / "plans"

    def _dir(self, plan_id: str) -> Path:
        if not re.fullmatch(r"[0-9a-f]{12}", plan_id or ""):
            raise NotFound(plan_id)
        return self.root / plan_id

    def save(self, plan: Dict[str, Any], ledger: List[Dict[str, Any]], draft: Optional[Dict[str, Any]] = None,
             private: Optional[Dict[str, Any]] = None) -> None:
        d = self.root / plan["plan_id"]
        d.mkdir(parents=True, exist_ok=True)
        with _LOCK:
            _write_json_atomic(d / "plan.json", plan)
            _write_json_atomic(d / "ledger.json", ledger)
            if draft is not None:
                _write_json_atomic(d / "draft.json", draft)
            if private is not None:
                _write_json_atomic(d / "private.json", private)

    def load(self, plan_id: str) -> Dict[str, Any]:
        path = self._dir(plan_id) / "plan.json"
        if not path.is_file():
            raise NotFound(plan_id)
        return json.loads(path.read_text())

    def ledger(self, plan_id: str) -> List[Dict[str, Any]]:
        path = self._dir(plan_id) / "ledger.json"
        if not path.is_file():
            raise NotFound(plan_id)
        return json.loads(path.read_text())

    def draft(self, plan_id: str) -> Optional[Dict[str, Any]]:
        path = self._dir(plan_id) / "draft.json"
        return without_retired_answers(json.loads(path.read_text())) if path.is_file() else None

    def private(self, plan_id: str) -> Dict[str, Any]:
        path = self._dir(plan_id) / "private.json"
        return json.loads(path.read_text()) if path.is_file() else {}

    def exists(self, plan_id: str) -> bool:
        try:
            return (self._dir(plan_id) / "plan.json").is_file()
        except NotFound:
            return False


def open_decisions_of(draft: Dict[str, Any], data: Path) -> List[Dict[str, Any]]:
    """The Decisions that still wait for a person in the Plan last computed for a stored draft (`draft.plan.plan_id`).

    A draft holds only the person's answers (`{decision id: {option, at}}`); the Decisions are the Plan's, and the Plan
    that counts is the one the draft links to, which the wizard recomputes on every edit. A draft that started its screen,
    has no Plan yet, or whose Plan is gone or unreadable needs nothing. Open means required and not answered, as in
    `plan.decisions.open_decisions` and the page's own count."""
    if draft.get("status") == "started":
        return []
    link = draft.get("plan")
    plan_id = link.get("plan_id") if isinstance(link, dict) else None
    if not plan_id:
        return []
    try:
        plan = PlanStore(data).load(plan_id)
    except (NotFound, ValueError, OSError):
        return []
    return [d for d in plan.get("decisions") or [] if isinstance(d, dict) and d.get("required", True) and not d.get("answered_by")]


def open_decision_count(draft: Dict[str, Any], data: Path) -> int:
    """How many Decisions wait for a person in the Plan last computed for a stored draft (see `open_decisions_of`)."""
    return len(open_decisions_of(draft, data))
