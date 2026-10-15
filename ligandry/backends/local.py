"""Run engine commands on this machine."""

from __future__ import annotations

import os
import signal
import subprocess
import threading
import time
from pathlib import Path
from typing import Dict, List, Optional

from .base import Backend, CancelledError, LogFn


class LocalBackend(Backend):
    name = "local"
    local = True

    def run(self, cmd: List[str], cwd: Optional[Path], env: Optional[Dict[str, str]], log: LogFn,
            cancel: Optional[threading.Event] = None, timeout: Optional[float] = None) -> int:
        proc = subprocess.Popen(cmd, cwd=cwd, env={**os.environ, **(env or {})}, text=True, bufsize=1,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                start_new_session=True)           # own process group => clean cancel

        def pump() -> None:
            assert proc.stdout is not None
            for line in proc.stdout:
                log(line.rstrip("\n"))

        reader = threading.Thread(target=pump, daemon=True)
        reader.start()
        deadline = time.monotonic() + timeout if timeout else None
        try:
            while proc.poll() is None:
                if cancel is not None and cancel.is_set():
                    self._kill(proc)
                    raise CancelledError("cancelled")
                if deadline and time.monotonic() > deadline:
                    self._kill(proc)
                    log(f"timed out after {timeout:.0f}s")
                    return 124
                time.sleep(0.05)
        finally:
            reader.join(timeout=2)
        return proc.returncode

    @staticmethod
    def _kill(proc: subprocess.Popen) -> None:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
