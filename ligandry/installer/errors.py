"""The installer's one failure type and how raw tool output is classified into stable codes (UX_SPEC 3.7.1)."""

from __future__ import annotations

import re
from typing import List, Optional

# Codes the installer may emit. Each has a catalogue entry (messages.py); a test fails when one is missing.
CODES = ("E_NET_UNREACHABLE", "E_NET_HOST", "E_TLS", "E_OFFLINE", "E_LOCALHOST_PROXIED", "E_CHECKSUM_MISMATCH", "E_DISK_FULL",
         "E_BUILD_FAILED", "E_ENV_FAILED", "E_LIB_MISSING", "E_GLIBC_TOO_OLD", "E_DRIVER_TOO_OLD", "E_WRONG_ARCH",
         "E_GLIBCXX_TOO_OLD", "E_STATE_CORRUPT", "E_LOCKED", "E_SUDO_NEEDED", "E_UNSUPPORTED_OS", "E_NO_FETCHER",
         "E_PREFIX_BAD", "E_CANCELLED", "E_SKIPPED", "E_PLAN_STALE", "E_NOT_FOUND", "E_INVALID", "E_INTERNAL")

RETRYABLE = {"E_NET_UNREACHABLE", "E_NET_HOST", "E_TLS"}           # a network blink never discards work
ROLLBACK = {"E_CHECKSUM_MISMATCH", "E_BUILD_FAILED", "E_ENV_FAILED"}   # the result is corrupt or unusable


class InstallError(RuntimeError):
    """A failure with a stable code; `retryable` keeps the files, `rollback` removes the component's partial result."""

    def __init__(self, message: str, code: str = "E_INTERNAL", *, raw_tail: str = "", fixes: Optional[List[dict]] = None,
                 subject: Optional[dict] = None, data: Optional[dict] = None, pause: bool = False, permanent: bool = False):
        super().__init__(message)
        self.code = code
        self.raw_tail = raw_tail
        self.fixes = fixes or []
        self.subject = subject
        self.data = data or {}
        self.pause = pause                       # E_DISK_FULL: wait for the user instead of failing (UX_SPEC S47)
        self.permanent = permanent               # a 404 does not come back on retry

    @property
    def retryable(self) -> bool:
        return self.code in RETRYABLE and not self.permanent

    @property
    def rollback(self) -> bool:
        return self.code in ROLLBACK


_NET = re.compile(r"could not connect|connection refused|temporary failure in name resolution|failed to fetch|"
                  r"network is unreachable|could not resolve host|name or service not known|timed out|"
                  r"condahttperror|unable to access|failed to download|error sending request|connection reset|"
                  r"no route to host|connecterror|request failed", re.I)
_TLS = re.compile(r"certificate verify failed|ssl|tls handshake|self.signed certificate|unable to get local issuer", re.I)
_ENOSPC = re.compile(r"no space left on device|enospc|disk quota exceeded", re.I)
_MISSING_TOOL = re.compile(r"(?:No such file or directory|not found)[:\s]*(?:'|\")?([\w+.-]+)(?:'|\")?\s*$", re.M)


def classify_output(text: str, step_type: str) -> str:
    """Stable code for a tool that exited non-zero, from what it printed."""
    if _ENOSPC.search(text):
        return "E_DISK_FULL"
    if _TLS.search(text):
        return "E_TLS"
    if _NET.search(text):
        return "E_NET_UNREACHABLE"
    return "E_BUILD_FAILED" if step_type in ("run", "copy", "copy_bundled") else "E_ENV_FAILED"
