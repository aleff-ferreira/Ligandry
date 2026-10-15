"""Sequence-numbered event ring and the persisted log of one run.

The ring keeps the most recent events, numbers every event and lets a client resume after a given number
(SSE `Last-Event-ID`), so a reconnecting browser gets the tail instead of a replay of everything. It is a hint,
never the truth: the interface rebuilds counts from the run snapshot (UX_SPEC 10.6). Every event carries the
envelope `{seq, epoch, ts, scope, v: 1, type, ...}`; `epoch` changes when numbering restarts (a restart of the run
or of the server), so a client holding an old cursor knows to refetch.

Log lines are not in the ring (a batch prints 50 to 170 lines per molecule and would evict everything else):
they go to `<run dir>/log.jsonl` through `LogStore`, which the log endpoint reads by range and filter, and the
ring only sees `log.batch` events with an `offset` into that file.
"""

from __future__ import annotations

import json
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any, Deque, Dict, Iterable, List, Optional, Tuple

Event = Dict[str, Any]
TERMINAL_TYPES = frozenset({"run.finished"})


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
        with self._lock:
            seq = self._first + len(self._events)
            if len(self._events) == self._events.maxlen:
                self._first += 1
            stamped = {"seq": seq, "epoch": self.epoch, "ts": time.time(), "scope": self.scope, "v": 1, **event}
            self._events.append(stamped)
            if event.get("type") in TERMINAL_TYPES:
                self.terminal_seq = seq
            return seq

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
        """Persist one line; returns its offset (line index in the file)."""
        record = {"offset": self._count, "ts": time.time(), "engine": engine, "ligand": ligand or None,
                  "stream": stream, "line": line}
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(record) + "\n")
            self._count += 1
            return record["offset"]

    def read(self, start: int = 0, limit: int = 1000, engine: Optional[str] = None, ligand: Optional[str] = None,
             q: Optional[str] = None, stream: Optional[str] = None) -> Tuple[List[Dict[str, Any]], int, int]:
        """(records, next offset, total lines) for lines with offset >= start, filtered, at most `limit`."""
        out: List[Dict[str, Any]] = []
        nxt = start
        if not self.path.exists():
            return out, 0, 0
        needle = q.lower() if q else None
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
                if ligand and rec.get("ligand") != ligand:
                    continue
                if stream and rec.get("stream") != stream:
                    continue
                if needle and needle not in rec.get("line", "").lower():
                    continue
                out.append(rec)
        return out, nxt, self._count

    def iter_lines(self, engine: Optional[str] = None, ligand: Optional[str] = None) -> Iterable[str]:
        """Plain text lines for exports (filters as in `read`)."""
        if not self.path.exists():
            return
        with self.path.open("r", encoding="utf-8") as fh:
            for raw in fh:
                try:
                    rec = json.loads(raw)
                except ValueError:
                    continue
                if (engine and rec.get("engine") != engine) or (ligand and rec.get("ligand") != ligand):
                    continue
                yield rec.get("line", "")
