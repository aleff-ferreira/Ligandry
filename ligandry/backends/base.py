"""Execution backends decide *where* an engine command runs (local, SSH, SLURM, container...)."""

from __future__ import annotations

import threading
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Callable, Dict, List, Optional

LogFn = Callable[[str], None]


class CancelledError(RuntimeError):
    pass


class BackendError(RuntimeError):
    """The command could not be run or its run could not be followed (not the command's own failure: that is its exit code)."""


class Backend(ABC):
    name: str = ""
    local: bool = False          # True when commands run on this host, i.e. against this host's install prefix

    @abstractmethod
    def run(self, cmd: List[str], cwd: Optional[Path], env: Optional[Dict[str, str]], log: LogFn,
            cancel: Optional[threading.Event] = None, timeout: Optional[float] = None) -> int:
        """Run an argument list (never a shell string). Stream output lines to `log`. Return exit code."""
