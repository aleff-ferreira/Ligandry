"""Timestamps on the wire: ISO-8601, UTC, millisecond precision, a trailing Z (API_CONTRACT 0.3).

`iso_z()` is the one writer. It takes epoch seconds, a datetime, or a string that an earlier version of Ligandry
stored (`2026-11-25T10:00:00+00:00`, `...+0000`, `...-0300`, a value with no zone at all) and answers the contract's
form, so a document that carries a stored time is correct where it is sent and no stored file has to be rewritten.
`parse_iso()` is the matching reader: tolerant of every form Ligandry has written, and it reads a value with no zone as
UTC (this server never wrote a local time without its offset).

A browser reads `2026-12-05T12:00:00` as its own local time, which is how a finish time came to be shifted by the
person's UTC offset; the trailing Z is what makes the instant the same everywhere.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any, Optional

_NOW = object()
_OFFSET_WITHOUT_COLON = re.compile(r"([+-]\d{2})(\d{2})$")
_FRACTION = re.compile(r"\.\d+")


def parse_iso(value: Any) -> Optional[datetime]:
    """An aware UTC `datetime` for epoch seconds, a datetime or an ISO-8601 string; None when it is missing or unreadable."""
    if value is None or value == "" or isinstance(value, bool):
        return None
    if isinstance(value, datetime):
        moment = value
    elif isinstance(value, (int, float)):
        try:
            return datetime.fromtimestamp(float(value), timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    elif isinstance(value, str):
        text = value.strip()
        if text[-1:] in ("Z", "z"):
            text = text[:-1] + "+00:00"
        head, separator, tail = text.partition("T")
        if separator:                                           # `+0000` and `-0300` (strftime `%z`) are not ISO-8601 extended offsets
            tail = _OFFSET_WITHOUT_COLON.sub(r"\1:\2", tail)
            tail = _FRACTION.sub(lambda m: m.group(0)[:7].ljust(7, "0"), tail, count=1)   # Python 3.10 reads 3 or 6 fraction digits only
            text = head + separator + tail
        try:
            moment = datetime.fromisoformat(text)
        except ValueError:
            return None
    else:
        return None
    return moment.replace(tzinfo=timezone.utc) if moment.tzinfo is None else moment.astimezone(timezone.utc)


def iso_z(value: Any = _NOW) -> Optional[str]:
    """The contract's `Timestamp`: `2026-12-05T12:00:00.250Z`. No argument: now. A missing or unreadable value: None."""
    moment = datetime.now(timezone.utc) if value is _NOW else parse_iso(value)
    if moment is None:
        return None
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def now_z() -> str:
    """The current time as a contract `Timestamp`."""
    return iso_z() or ""
