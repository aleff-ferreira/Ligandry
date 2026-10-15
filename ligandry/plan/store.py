"""JSON storage for drafts (with ETags and merge patch) and immutable plans, under the data directory."""

from __future__ import annotations

import hashlib
import json
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from ..prep.meeko_worker import canonical_json

_LOCK = threading.Lock()
_DRAFT_ID = r"^[0-9a-f]{12}$"


class Conflict(Exception):
    """`If-Match` does not match the stored draft: someone else saved first."""


class NotFound(Exception):
    pass


def now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def content_hash(doc: Any) -> str:
    return hashlib.sha256(canonical_json(doc).encode()).hexdigest()


def etag_of(doc: Dict[str, Any]) -> str:
    """A strong ETag: content plus version, so even a no-op save changes it."""
    return '"' + content_hash(doc)[:16] + '"'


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
            self._path(doc["id"]).write_text(json.dumps(doc))
        return doc, etag_of(doc)

    def get(self, draft_id: str) -> Tuple[Dict[str, Any], str]:
        path = self._path(draft_id)
        if not path.is_file():
            raise NotFound(draft_id)
        doc = json.loads(path.read_text())
        return doc, etag_of(doc)

    def _write(self, draft_id: str, doc: Dict[str, Any], if_match: Optional[str]) -> Tuple[Dict[str, Any], str]:
        with _LOCK:
            current, etag = self.get(draft_id)
            if if_match is not None and normalise_etag(if_match) != etag:
                raise Conflict(etag)
            doc = dict(doc)
            doc.update(id=draft_id, created=current.get("created"), updated=now(), version=current.get("version", 0) + 1)
            self._path(draft_id).write_text(json.dumps(doc))
        return doc, etag_of(doc)

    def replace(self, draft_id: str, draft: Dict[str, Any], if_match: Optional[str]) -> Tuple[Dict[str, Any], str]:
        return self._write(draft_id, draft, if_match)

    def patch(self, draft_id: str, patch: Dict[str, Any], if_match: Optional[str]) -> Tuple[Dict[str, Any], str]:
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
            doc = json.loads(path.read_text())
            out.append({"id": doc["id"], "name": doc.get("name", ""), "created": doc.get("created"),
                        "updated": doc.get("updated"), "version": doc.get("version", 0), "etag": etag_of(doc)})
        return out


class PlanStore:
    """Plans are immutable: `plan_id` is derived from the content hash, so saving the same plan twice is a no-op."""

    def __init__(self, data_dir: Path):
        self.root = Path(data_dir) / "plans"

    def save(self, plan: Dict[str, Any], ledger: List[Dict[str, Any]]) -> None:
        d = self.root / plan["plan_id"]
        d.mkdir(parents=True, exist_ok=True)
        (d / "plan.json").write_text(json.dumps(plan))
        (d / "ledger.json").write_text(json.dumps(ledger))

    def load(self, plan_id: str) -> Dict[str, Any]:
        path = self.root / plan_id / "plan.json"
        if not path.is_file():
            raise NotFound(plan_id)
        return json.loads(path.read_text())

    def ledger(self, plan_id: str) -> List[Dict[str, Any]]:
        path = self.root / plan_id / "ledger.json"
        if not path.is_file():
            raise NotFound(plan_id)
        return json.loads(path.read_text())

    def exists(self, plan_id: str) -> bool:
        return (self.root / plan_id / "plan.json").is_file()
