"""Sequence-numbered event ring and the persisted log of one run.

The ring keeps the most recent events, numbers every event and lets a client resume after a given number
(SSE `Last-Event-ID`), so a reconnecting browser gets the tail instead of a replay of everything. It is a hint,
never the truth: the interface rebuilds counts from the run snapshot (UX_SPEC 10.6). Every event carries the
envelope `{seq, epoch, ts, scope, v: 1, type, ...}`; `epoch` changes when numbering restarts (a restart of the run
or of the server), so a client holding an old cursor knows to refetch.

Log lines are not in the ring (a batch prints 50 to 170 lines per molecule and would evict everything else):
they go to `<run dir>/log.jsonl` through `LogStore`, which the log endpoint reads by range and filter, and the
ring only sees `log.batch` events with an `offset` into that file. Every other event is also appended to
`<run dir>/events.jsonl` through `EventJournal`, so a v2 stream can replay a finished run after a server restart
(API_CONTRACT 8.9) and the run document can say `events_persisted`.

Two framings share the ring (API_CONTRACT 1.6, 8.9): v1 is today's (`id: <seq>`, default `message` events, legacy
type names, `ts` as an epoch float); v2 carries `id: <epoch>.<seq>`, an `event:` line naming the type and an ISO
timestamp. `frame_v1` and `frame_v2` render one event each way.
"""

from __future__ import annotations

import json
import threading
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Deque, Dict, Iterable, List, Optional, Tuple

Event = Dict[str, Any]
TERMINAL_TYPES = frozenset({"run.finished"})
JOURNAL_SKIP = frozenset({"log", "log.batch"})      # log lines live in the LogStore, never in the journal


def iso(ts: Optional[float]) -> Optional[str]:
    """ISO-8601 UTC with millisecond precision and a Z suffix (API_CONTRACT 0.3)."""
    if ts is None:
        return None
    return datetime.fromtimestamp(float(ts), timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def parse_position(last_event_id: Optional[str]) -> Tuple[Optional[int], Optional[int]]:
    """(epoch, seq) of a `Last-Event-ID`: v2 writes `<epoch>.<seq>`, v1 a bare integer. (None, None) when unreadable."""
    if not last_event_id:
        return None, None
    text = last_event_id.strip()
    if "." in text:
        head, _, tail = text.partition(".")
        if head.lstrip("-").isdigit() and tail.lstrip("-").isdigit():
            return int(head), int(tail)
        return None, None
    return (None, int(text)) if text.lstrip("-").isdigit() else (None, None)


def frame_v1(event: Event, kept: bool = True) -> str:
    """Today's framing: `id: <seq>` on kept events, default `message` events, the payload as stored."""
    return (f"id: {event['seq']}\n" if kept else "") + f"data: {json.dumps(event, default=str)}\n\n"


def as_v2(event: Event) -> Event:
    """The v2 envelope of API_CONTRACT 1.6: ISO `ts`, `v: 2`; everything else as the producer stamped it."""
    out = dict(event)
    out["ts"] = iso(event.get("ts")) if not isinstance(event.get("ts"), str) else event["ts"]
    out["v"] = 2
    return out


def frame_v2(event: Event, kept: bool = True) -> str:
    """`id: <epoch>.<seq>` (kept events only), `event: <type>`, `data: {...}` with the v2 envelope."""
    body = as_v2(event)
    head = f"id: {body['epoch']}.{body['seq']}\n" if kept else ""
    return head + f"event: {body['type']}\ndata: {json.dumps(body, default=str)}\n\n"


class EventBuffer:
    def __init__(self, maxlen: int = 20000, epoch: Optional[int] = None, scope: str = "run"):
        self._events: Deque[Event] = deque(maxlen=maxlen)
        self._first = 0                                   # sequence number of the oldest retained event
        self._lock = threading.Lock()
        self.epoch = epoch if epoch is not None else int(time.time() * 1000)
        self.scope = scope
        self.terminal_seq: Optional[int] = None           # sequence of the terminal event, once it was appended

    def append(self, event: Event) -> int:
        """Stamp the envelope on `event` and keep it. Returns its sequence number."""
        return self.append_stamped(event)["seq"]

    def append_stamped(self, event: Event) -> Event:
        """Like `append`, but returns the stamped event itself (what a journal persists)."""
        with self._lock:
            seq = self._first + len(self._events)
            if len(self._events) == self._events.maxlen:
                self._first += 1
            stamped = {"seq": seq, "epoch": self.epoch, "ts": time.time(), "scope": self.scope, "v": 1, **event}
            self._events.append(stamped)
            if event.get("type") in TERMINAL_TYPES:
                self.terminal_seq = seq
            return stamped

    def __len__(self) -> int:                              # total events ever appended
        with self._lock:
            return self._first + len(self._events)

    @property
    def last_seq(self) -> int:
        """Sequence number of the newest event, -1 when nothing was appended yet."""
        return len(self) - 1

    @property
    def first_available(self) -> int:
        with self._lock:
            return self._first

    def since(self, seq: int) -> Tuple[List[Event], int]:
        """Events from `seq` on (older ones may have been dropped) and the next sequence to ask for."""
        with self._lock:
            start = max(seq, self._first)
            items = [e for e in self._events if e["seq"] >= start]
            return items, self._first + len(self._events)

    def evicted(self, seq: int) -> bool:
        """True when a client asking for `seq` would miss events that were dropped from the ring."""
        with self._lock:
            return seq < self._first and len(self._events) > 0


class EventJournal:
    """Append-only JSONL of a run's non-log events, as the ring stamped them, so a v2 stream can be replayed after a
    server restart and a finished run's stream is complete (API_CONTRACT 8.9). Log lines are never journaled."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.Lock()

    def exists(self) -> bool:
        return self.path.is_file()

    def append(self, event: Event) -> None:
        if event.get("type") in JOURNAL_SKIP:
            return
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(event, default=str) + "\n")

    def read(self, epoch: Optional[int] = None, after: int = -1) -> List[Event]:
        """Events of `epoch` (the newest epoch in the file when None) with `seq` above `after`, in sequence order, each once.
        A journal written by a version that stamped and wrote in two steps can hold neighbours out of order (and a replay that
        walks it in file order drops the ones that follow a higher number), so the order is the sequence's, not the file's."""
        if not self.path.is_file():
            return []
        events: List[Event] = []
        with self.path.open("r", encoding="utf-8") as fh:
            for raw in fh:
                try:
                    events.append(json.loads(raw))
                except ValueError:
                    continue
        if not events:
            return []
        wanted = epoch if epoch is not None else max(int(e.get("epoch", 0)) for e in events)
        chosen: Dict[int, Event] = {}
        for e in events:
            seq = int(e.get("seq", -1))
            if int(e.get("epoch", 0)) == wanted and seq > after:
                chosen.setdefault(seq, e)
        return [chosen[seq] for seq in sorted(chosen)]

    def last(self) -> Optional[Event]:
        items = self.read()
        return items[-1] if items else None


class LogStore:
    """Append-only JSONL log of a run (one record per engine output line) with range and filter reads."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.Lock()
        self._count = self._count_lines() if self.path.exists() else 0

    def _count_lines(self) -> int:
        with self.path.open("rb") as fh:
            return sum(1 for _ in fh)

    def __len__(self) -> int:
        return self._count

    def append(self, engine: str, ligand: Optional[str], line: str, stream: str = "stdout") -> int:
        """Persist one line; returns its offset (line index in the file). The offset is taken under the lock that writes the
        line: read outside it, two workers of a per-molecule engine got the same offset and the stored numbers drifted from
        the file positions that `read` counts."""
        with self._lock:
            offset = self._count
            record = {"offset": offset, "ts": time.time(), "engine": engine, "ligand": ligand or None,
                      "stream": stream, "line": line}
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(record) + "\n")
            self._count += 1
            return offset

    def read(self, start: int = 0, limit: int = 1000, engine: Optional[str] = None, ligand: Any = None,
             q: Optional[str] = None, stream: Optional[str] = None) -> Tuple[List[Dict[str, Any]], int, int]:
        """(records, next offset, total lines) for lines with offset >= start, filtered, at most `limit`.
        `ligand` is one tag or a collection of tags (a molecule's original and safe names both match)."""
        out: List[Dict[str, Any]] = []
        nxt = start
        if not self.path.exists():
            return out, 0, 0
        needle = q.lower() if q else None
        tags = None if ligand is None else ({ligand} if isinstance(ligand, str) else set(ligand))
        with self.path.open("r", encoding="utf-8") as fh:
            for offset, raw in enumerate(fh):
                if offset < start:
                    continue
                if len(out) >= limit:
                    break
                try:
                    rec = json.loads(raw)
                except ValueError:
                    continue
                nxt = offset + 1
                if engine and rec.get("engine") != engine:
                    continue
                if tags and rec.get("ligand") not in tags:
                    continue
                if stream and rec.get("stream") != stream:
                    continue
                if needle and needle not in rec.get("line", "").lower():
                    continue
                out.append(rec)
        return out, nxt, self._count

    def iter_lines(self, engine: Optional[str] = None, ligand: Any = None) -> Iterable[str]:
        """Plain text lines for exports (filters as in `read`)."""
        tags = None if ligand is None else ({ligand} if isinstance(ligand, str) else set(ligand))
        if not self.path.exists():
            return
        with self.path.open("r", encoding="utf-8") as fh:
            for raw in fh:
                try:
                    rec = json.loads(raw)
                except ValueError:
                    continue
                if (engine and rec.get("engine") != engine) or (tags and rec.get("ligand") not in tags):
                    continue
                yield rec.get("line", "")
