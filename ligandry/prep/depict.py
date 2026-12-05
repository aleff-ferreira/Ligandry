"""Client of the long-lived RDKit worker (`depict_worker.py`), usable from the API env, which has no RDKit.

One worker process per install prefix, started on first use, talked to over stdin/stdout JSON lines under a lock,
restarted after a crash. When the `rdkit-meeko` env is missing there is no worker: callers fall back to what pure
Python can do (a syntax check of SMILES) and say so in the funnel (`validator: "syntax"`).
"""

from __future__ import annotations

import json
import queue
import subprocess
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from .tools import PrepError, find_tool

WORKER = Path(__file__).parent / "depict_worker.py"
BATCH = 2000                      # items per request line; keeps a line well under a megabyte
_LOCK = threading.Lock()
_WORKERS: Dict[str, "Worker"] = {}


class WorkerError(RuntimeError):
    """The worker could not answer (crashed twice, or refused the request)."""


class WorkerTimeout(WorkerError):
    """The worker did not answer within its time (it hung on a structure): it was stopped, and the batch is not sent again."""


class Worker:
    def __init__(self, python: Path, script: Path = WORKER, timeout: float = 600.0):
        self.python, self.script, self.timeout = Path(python), Path(script), timeout
        self._proc: Optional[subprocess.Popen] = None
        self._answers: "queue.Queue[Optional[str]]" = queue.Queue()
        self._lock = threading.Lock()
        self._seq = 0
        self.restarts = 0

    def _start(self) -> None:
        self._proc = subprocess.Popen([str(self.python), str(self.script)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL, text=True, bufsize=1)
        self._answers = queue.Queue()                              # this process' answers only: a dead one cannot leave a stale line behind
        threading.Thread(target=self._pump, args=(self._proc.stdout, self._answers), daemon=True, name="depict-worker-reader").start()

    @staticmethod
    def _pump(stream: Any, answers: "queue.Queue[Optional[str]]") -> None:
        """Hand over each line the worker prints (so a request can wait for one with a deadline); None says the process is gone."""
        try:
            for line in stream:
                answers.put(line)
        except (OSError, ValueError):                             # the pipe was closed under us
            pass
        finally:
            answers.put(None)

    def _request(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        if self._proc is None or self._proc.poll() is not None:
            self._start()
        assert self._proc and self._proc.stdin and self._proc.stdout
        answers = self._answers
        self._seq += 1
        payload = {"id": self._seq, **payload}
        try:
            self._proc.stdin.write(json.dumps(payload) + "\n")
            self._proc.stdin.flush()
        except (BrokenPipeError, OSError) as exc:
            raise WorkerError(f"worker pipe broke: {exc}") from None
        try:
            line = answers.get(timeout=self.timeout)
        except queue.Empty:
            raise WorkerTimeout(f"the worker did not answer within {self.timeout:g} s") from None
        if not line:
            raise WorkerError("worker exited without answering")
        answer = json.loads(line)
        if answer.get("id") != self._seq:
            raise WorkerError("worker answered out of order")
        return answer

    def call(self, op: str, items: Optional[Sequence[Dict[str, Any]]] = None) -> Any:
        """Run one op over `items` (batched); returns the `results` list (or the ping document)."""
        with self._lock:
            if op == "ping":
                return self._once({"op": "ping"})["result"]
            results: List[Dict[str, Any]] = []
            items = list(items or [])
            for start in range(0, len(items), BATCH):
                results.extend(self._once({"op": op, "items": items[start:start + BATCH]})["result"]["results"])
            return results

    def _once(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        for attempt in range(2):
            try:
                answer = self._request(payload)
            except WorkerTimeout as exc:                            # a structure that hangs would hang again: stop the worker, say where
                self.close()
                self.restarts += 1
                items = payload.get("items") or []
                where = f"{payload.get('op')}, {len(items)} items" + (f" from '{items[0].get('key')}'" if items and isinstance(items[0], dict) else "")
                raise WorkerTimeout(f"{exc} ({where})") from None
            except WorkerError:
                self.close()
                self.restarts += 1
                if attempt == 1:
                    raise
                continue
            if not answer.get("ok"):
                raise WorkerError(answer.get("error", "worker refused the request"))
            return answer
        raise WorkerError("worker unavailable")                        # pragma: no cover  (loop always returns or raises)

    def close(self) -> None:
        if self._proc is not None:
            try:
                if self._proc.stdin:
                    self._proc.stdin.close()
                self._proc.kill()
                self._proc.wait(timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                pass
            self._proc = None


def get_worker(prefix: Path) -> Optional[Worker]:
    """The worker for an install prefix, or None when its env (`envs/rdkit-meeko/bin/python`) does not exist."""
    try:
        python = find_tool(Path(prefix), "meeko-python")
    except PrepError:
        return None
    key = str(python)
    with _LOCK:
        if key not in _WORKERS:
            _WORKERS[key] = Worker(python)
        return _WORKERS[key]


def shutdown() -> None:
    with _LOCK:
        for w in _WORKERS.values():
            w.close()
        _WORKERS.clear()
