"""Run engine commands on a remote host over SSH, syncing the job directory with rsync.

The remote command line is assembled with shlex.quote on every argument, so ligand names or
paths containing spaces, quotes or shell metacharacters stay inert on the remote shell.
Paths are mirrored: the same absolute workdir is used on the remote side under `remote_root`.
"""

from __future__ import annotations

import shlex
import threading
from pathlib import Path
from typing import Dict, List, Optional

from .base import Backend, LogFn
from .local import LocalBackend


class SSHBackend(Backend):
    name = "ssh"

    def __init__(self, host: str, remote_root: str, user: Optional[str] = None, port: int = 22,
                 identity: Optional[str] = None, sync: bool = True):
        self.host, self.remote_root, self.user, self.port = host, remote_root.rstrip("/"), user, port
        self.identity, self.sync = identity, sync
        self._local = LocalBackend()

    @property
    def target(self) -> str:
        return f"{self.user}@{self.host}" if self.user else self.host

    def _ssh_base(self) -> List[str]:
        base = ["ssh", "-p", str(self.port), "-o", "BatchMode=yes"]
        if self.identity:
            base += ["-i", self.identity]
        return base

    def remote_path(self, local: Path) -> str:
        return f"{self.remote_root}/{str(local).lstrip('/')}"

    def build_remote_command(self, cmd: List[str], cwd: Optional[Path], env: Optional[Dict[str, str]]) -> str:
        parts = []
        if cwd is not None:
            parts.append(f"mkdir -p {shlex.quote(self.remote_path(cwd))} && cd {shlex.quote(self.remote_path(cwd))} &&")
        if env:
            parts += [f"{k}={shlex.quote(v)}" for k, v in env.items()]
        parts.append(" ".join(shlex.quote(a) for a in cmd))
        return " ".join(parts)

    def _rsync(self, src: str, dst: str, log: LogFn, cancel) -> int:
        rsh = " ".join(shlex.quote(a) for a in self._ssh_base())
        return self._local.run(["rsync", "-az", "-e", rsh, src, dst], None, None, log, cancel)

    def run(self, cmd: List[str], cwd: Optional[Path], env: Optional[Dict[str, str]], log: LogFn,
            cancel: Optional[threading.Event] = None, timeout: Optional[float] = None) -> int:
        if self.sync and cwd is not None:
            rc = self._rsync(f"{cwd}/", f"{self.target}:{self.remote_path(cwd)}/", log, cancel)
            if rc != 0:
                log(f"rsync upload failed ({rc})")
                return rc
        rc = self._local.run(self._ssh_base() + [self.target, self.build_remote_command(cmd, cwd, env)],
                             None, None, log, cancel, timeout)
        if self.sync and cwd is not None and rc == 0:
            rc = self._rsync(f"{self.target}:{self.remote_path(cwd)}/", f"{cwd}/", log, cancel)
            if rc != 0:
                log(f"rsync download failed ({rc})")
        return rc
