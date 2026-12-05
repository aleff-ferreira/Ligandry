"""Small JSON records an engine keeps between sessions: the last self-test and the last health check.

They live in the data folder under `engines/<engine id>/`, next to the probed limits the planner stores there
(`ligandry.plan.limits`), so repair and uninstall of the software prefix never touch them (UX_SPEC 3.14) and tests that
link the owner's real components into a scratch prefix never write next to the real binaries. Writes are atomic
(temporary file, then rename) so a crash never leaves a half-written record that `describe()` would then trust.
"""

from __future__ import annotations

import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional

from ..paths import get_data

RECORDS = ("limits", "selftest", "health")


def now() -> str:
    """ISO-8601 UTC timestamp with second precision (`checked_at` fields)."""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def epoch_of(timestamp: Optional[str]) -> Optional[float]:
    """Seconds since the epoch of an ISO timestamp written by `now()`; None when absent or unreadable."""
    if not timestamp:
        return None
    try:
        then = datetime.fromisoformat(timestamp)
    except (TypeError, ValueError):
        return None
    if then.tzinfo is None:
        then = then.replace(tzinfo=timezone.utc)
    return then.timestamp()


def age_days(timestamp: Optional[str]) -> Optional[float]:
    """Days since an ISO timestamp written by `now()`; None when absent or unreadable."""
    then = epoch_of(timestamp)
    return None if then is None else (time.time() - then) / 86400


def record_dir(engine_id: str, data_dir: Optional[Path] = None) -> Path:
    return Path(data_dir or get_data()) / "engines" / engine_id


def read_record(engine_id: str, name: str, data_dir: Optional[Path] = None) -> Optional[Dict[str, Any]]:
    path = record_dir(engine_id, data_dir) / f"{name}.json"
    if not path.is_file():
        return None
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        return None                                   # a damaged record is treated as absent, never as a fact
    return doc if isinstance(doc, dict) else None


def write_record(engine_id: str, name: str, doc: Dict[str, Any], data_dir: Optional[Path] = None) -> Path:
    if name not in RECORDS:
        raise ValueError(f"unknown engine record {name!r}")
    directory = record_dir(engine_id, data_dir)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"{name}.json"
    tmp = directory / f".{name}.{os.getpid()}.{int(time.time() * 1000)}.tmp"
    tmp.write_text(json.dumps(doc, indent=2, sort_keys=True, default=str), encoding="utf-8")
    os.replace(tmp, path)
    return path
