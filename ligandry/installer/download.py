"""Streaming downloads with progress, HTTP Range resume, checksum verification and visible retries.

Downloads land in `<prefix>/cache/downloads` as `.part` files that resume from the byte they reached, so a network
blink or a pause never costs the 2 GB already transferred (install-map 1.5, UX_SPEC 3.6 SETUP.INSTALL). A file whose
sha256 does not match is deleted and fetched again once; the second failure is E_CHECKSUM_MISMATCH. The pinned
`uv` and `micromamba` binaries the installer bootstraps come from release URLs with published digests (3.2, 3.3).
"""

from __future__ import annotations

import hashlib
import os
import shutil
import socket
import stat
import subprocess
import tarfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Dict, Optional, Tuple

from .. import settings
from ..system import SystemInfo, detect
from .errors import InstallError
from .messages import fix

UV_VERSION = "0.13.1"                      # [V GitHub release 2026-10-14, digests published]
UV_URL = "https://github.com/astral-sh/uv/releases/download/{version}/uv-{triple}.tar.gz"
UV_ASSETS: Dict[str, Tuple[str, int]] = {
    "x86_64-unknown-linux-gnu": ("eadd9d27c134ab5ac1ffd4473b97a741407f3ea238288f03121fc4deddf90220", 16738706),
    "aarch64-unknown-linux-gnu": ("9041c73c99fdc5892cf128140beb354eca9231d502068cc36e6cb53a8e59ad14", 15838367),
}
MICROMAMBA_VERSION = "2.9.0-0"             # [V GitHub release 2026-10-14, digests published; binary verified in install-map 7.5]
MICROMAMBA_URL = "https://github.com/mamba-org/micromamba-releases/releases/download/{version}/micromamba-{platform}"
MICROMAMBA_ASSETS: Dict[str, Tuple[str, int]] = {
    "linux-64": ("366cd9cd8be14df1ab8ed50352a82111082a36686b2d389fdb79a92c3fafb3e3", 18292808),
    "linux-aarch64": ("9f93b974adcb4d166996af969b6cd371287d1a3e52733704727884d9b74cb7a7", 22020296),
}
_UV_TRIPLES = {("linux", "x86_64"): "x86_64-unknown-linux-gnu", ("linux", "aarch64"): "aarch64-unknown-linux-gnu"}
_MAMBA_PLATFORMS = {("linux", "x86_64"): "linux-64", ("linux", "aarch64"): "linux-aarch64"}
RETRY_DELAYS = (1.0, 2.0, 4.0, 8.0, 15.0)
CHUNK = 256 * 1024


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


@dataclass
class Transfer:
    bytes_done: int
    bytes_total: Optional[int]
    rate_bps: Optional[float]
    eta_s: Optional[float]


def _host(url: str) -> str:
    return urllib.parse.urlsplit(url).hostname or url


def classify_url_error(exc: BaseException, url: str) -> InstallError:
    host = _host(url)
    text = str(getattr(exc, "reason", exc)).lower()
    if isinstance(exc, urllib.error.HTTPError):
        return InstallError(f"{host} answered HTTP {exc.code} for {url}", "E_NET_HOST", data={"host": host, "status": exc.code},
                            permanent=exc.code in (400, 401, 403, 404, 410))
    if "certificate" in text or "ssl" in text or "tls" in text:
        return InstallError(f"secure connection to {host} could not be verified: {exc}", "E_TLS", data={"host": host})
    if isinstance(exc, (socket.timeout, TimeoutError)) or "timed out" in text:
        return InstallError(f"{host} stopped answering (no data for the stall limit)", "E_NET_HOST", data={"host": host, "stall": True})
    return InstallError(f"could not reach {host}: {getattr(exc, 'reason', exc)}", "E_NET_UNREACHABLE", data={"host": host})


def settings_opener(request, timeout: Optional[float] = None):
    """`urllib.request.urlopen` that honours Settings, Network (`settings.network_handlers`): the proxy with its credentials unless the host is on
    the no-proxy list, and the certificate file. With neither set it is plain `urlopen`, so the environment's proxy variables apply as before.
    The installer runs as its own process (`python -m ligandry.installer --job`) that reads the settings from the data folder it is given
    (`LIGANDRY_DATA`, set by `InstallJobs._spawn`)."""
    handlers = settings.network_handlers(request.full_url if hasattr(request, "full_url") else str(request))
    if not handlers:
        return urllib.request.urlopen(request, timeout=timeout)
    return urllib.request.build_opener(*handlers).open(request, timeout=timeout)


class Downloader:
    """One policy for every download the installer makes (steps, bootstrap, speed probe)."""

    def __init__(self, *, on_progress: Optional[Callable[[Transfer], None]] = None,
                 on_retry: Optional[Callable[[dict], None]] = None, cancel: Optional[threading.Event] = None,
                 timeout: float = 30.0, stall_timeout: float = 45.0, attempts: int = 5, delay_scale: float = 1.0,
                 opener: Optional[Callable] = None):
        self.on_progress, self.on_retry, self.cancel = on_progress, on_retry, cancel or threading.Event()
        self.timeout, self.stall_timeout, self.attempts, self.delay_scale = timeout, stall_timeout, attempts, delay_scale
        self.opener = opener or settings_opener

    def fetch(self, url: str, dest: Path, *, sha256: Optional[str] = None, size: Optional[int] = None) -> Path:
        """Download `url` to `dest` (resuming `dest.part`), verify, and return `dest`. A cached, verified file is reused."""
        dest = Path(dest)
        if dest.exists() and self._verified(dest, sha256, size):
            self._progress(Transfer(dest.stat().st_size, dest.stat().st_size, None, 0))
            return dest
        if settings.work_offline():                    # Work offline stops every download (UX_SPEC 7.4); a verified file that is here needs none
            raise InstallError(f"Work offline is on, so {_host(url)} was not contacted", "E_OFFLINE", data={"host": _host(url), "url": url},
                               fixes=[fix("network", "Open Network settings", "navigate", to="/settings/network")])
        dest.parent.mkdir(parents=True, exist_ok=True)
        part = dest.with_name(dest.name + ".part")
        checksum_failures = 0
        attempt = 0
        while True:
            attempt += 1
            try:
                self._transfer(url, part, size)
                if sha256 and sha256_file(part) != sha256:
                    part.unlink(missing_ok=True)
                    checksum_failures += 1
                    if checksum_failures >= 2:
                        raise InstallError(f"{dest.name} does not match its published checksum (twice)", "E_CHECKSUM_MISMATCH",
                                           fixes=[fix("retry", "Retry", "apply"), fix("report", "Copy report", "apply")],
                                           data={"file": dest.name, "url": url})
                    self._retry(attempt, 0.0, "E_CHECKSUM_MISMATCH", f"{dest.name} did not match its checksum; downloading it again once")
                    continue
                os.replace(part, dest)
                return dest
            except InstallError as err:
                if err.code == "E_DISK_FULL" or err.code == "E_CANCELLED" or err.code == "E_CHECKSUM_MISMATCH":
                    raise
                if attempt >= self.attempts or not err.retryable:
                    err.data["attempts"] = attempt
                    raise
                delay = RETRY_DELAYS[min(attempt - 1, len(RETRY_DELAYS) - 1)] * self.delay_scale
                self._retry(attempt, delay, err.code, str(err))
                self._sleep(delay)

    # ---- internals ---------------------------------------------------------------------------------------------------
    def _verified(self, path: Path, sha256: Optional[str], size: Optional[int]) -> bool:
        if sha256:
            return sha256_file(path) == sha256
        return size is None or path.stat().st_size == size

    def _progress(self, t: Transfer) -> None:
        if self.on_progress:
            self.on_progress(t)

    def _retry(self, attempt: int, delay: float, code: str, error: str) -> None:
        if self.on_retry:
            self.on_retry({"attempt": attempt + 1, "of": self.attempts, "delay_s": delay, "code": code, "error": error})

    def _sleep(self, seconds: float) -> None:
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if self.cancel.is_set():
                raise InstallError("cancelled", "E_CANCELLED")
            time.sleep(min(0.1, end - time.monotonic()))

    def _transfer(self, url: str, part: Path, expected: Optional[int]) -> None:
        have = part.stat().st_size if part.exists() else 0
        if expected is not None and have > expected:
            part.unlink()
            have = 0
        headers = {"User-Agent": "ligandry"}
        if have:
            headers["Range"] = f"bytes={have}-"
        req = urllib.request.Request(url, headers=headers)
        try:
            resp = self.opener(req, timeout=self.stall_timeout)
        except urllib.error.HTTPError as exc:
            if exc.code == 416 and have and (expected is None or have == expected):
                return                                   # the part is already complete
            if exc.code == 416:
                part.unlink(missing_ok=True)
                raise InstallError(f"{_host(url)} rejected the resume request", "E_NET_HOST", data={"host": _host(url)})
            raise classify_url_error(exc, url) from None
        except (urllib.error.URLError, socket.timeout, TimeoutError, OSError, ValueError) as exc:
            raise classify_url_error(exc, url) from None
        with resp:
            status = getattr(resp, "status", 200)
            if have and status != 206:
                have = 0                                 # the server ignored Range: start over
                part.unlink(missing_ok=True)
            length = resp.headers.get("Content-Length")
            total = (have + int(length)) if length and length.isdigit() else expected
            mode = "ab" if have else "wb"
            done = have
            t0 = last = time.monotonic()
            rate: Optional[float] = None
            try:
                with open(part, mode) as fh:
                    while True:
                        if self.cancel.is_set():
                            raise InstallError("cancelled", "E_CANCELLED")
                        try:
                            chunk = resp.read(CHUNK)
                        except (socket.timeout, TimeoutError) as exc:
                            raise classify_url_error(exc, url) from None
                        except OSError as exc:
                            raise classify_url_error(exc, url) from None
                        if not chunk:
                            break
                        fh.write(chunk)
                        done += len(chunk)
                        now = time.monotonic()
                        if now - last >= 0.25:
                            inst = (done - have) / max(now - t0, 1e-6)
                            rate = inst if rate is None else 0.7 * rate + 0.3 * inst
                            eta = (total - done) / rate if total and rate else None
                            self._progress(Transfer(done, total, rate, eta))
                            last = now
            except OSError as exc:
                if getattr(exc, "errno", None) == 28:    # ENOSPC: pause, never roll back (UX_SPEC S47)
                    raise InstallError("the disk is full", "E_DISK_FULL", pause=True, data={"path": str(part)}) from None
                raise
            self._progress(Transfer(done, total, rate, 0))
            if total is not None and done < total:
                raise InstallError(f"{_host(url)} closed the connection early ({done} of {total} bytes)", "E_NET_HOST",
                                   data={"host": _host(url), "stall": True})


# ---- bootstrap: the two single-file tools everything else is built with --------------------------------------------
def uv_triple(system: SystemInfo) -> str:
    triple = _UV_TRIPLES.get((system.os, system.arch))
    if not triple:
        raise InstallError(f"No standalone uv build for {system.os}/{system.arch}", "E_UNSUPPORTED_OS")
    return triple


def micromamba_platform(system: SystemInfo) -> str:
    plat = _MAMBA_PLATFORMS.get((system.os, system.arch))
    if not plat:
        raise InstallError(f"No micromamba build for {system.os}/{system.arch}", "E_UNSUPPORTED_OS")
    return plat


_WORKS: Dict[Tuple[str, int, int], bool] = {}


def _runs(path: Path, timeout: float = 15.0) -> bool:
    """`path --version` exits 0."""
    try:
        return subprocess.run([str(path), "--version"], capture_output=True, stdin=subprocess.DEVNULL, timeout=timeout).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def tool_works(path: Path) -> bool:
    """A tool that is in the prefix counts only if it is a file that runs. A zero-byte or truncated binary (a killed extraction, a full disk)
    used to count for ever because it existed (F135). Judged once per state of the file: the plan asks often."""
    try:
        st = path.stat()
    except OSError:
        return False
    key = (str(path), st.st_mtime_ns, st.st_size)
    if key not in _WORKS:
        _WORKS[key] = st.st_size > 0 and os.access(path, os.X_OK) and _runs(path)
    return _WORKS[key]


def uv_present(prefix) -> Optional[str]:
    local = prefix.root / "bin" / "uv"
    if tool_works(local):
        return str(local)
    return shutil.which("uv")


def micromamba_present(prefix) -> Optional[str]:
    local = prefix.root / "bin" / "micromamba"
    return str(local) if tool_works(local) else None


def _put_in_place(fresh: Path, local: Path, name: str) -> None:
    """Make `fresh` (written beside `local`) executable, check that it runs, and only then replace `local` by it: a half-written or broken tool
    never has its final name."""
    fresh.chmod(fresh.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    if not _runs(fresh):
        raise InstallError(f"the downloaded {name} does not run on this computer", "E_INTERNAL", data={"reason": f"{name} --version failed"})
    os.replace(fresh, local)


def ensure_uv(prefix, log: Callable[[str], None], dry_run: bool = False, system: Optional[SystemInfo] = None,
              downloader: Optional[Downloader] = None) -> str:
    """Return a path to `uv`, downloading the pinned standalone binary into the prefix if needed (verified by sha256)."""
    found = uv_present(prefix)
    if found:
        return found
    system = system or detect()
    triple = uv_triple(system)
    sha, size = UV_ASSETS[triple]
    url = UV_URL.format(version=UV_VERSION, triple=triple)
    local = prefix.root / "bin" / "uv"
    log(f"Bootstrapping uv {UV_VERSION} from {url}")
    if dry_run:
        return str(local)
    archive = (downloader or Downloader()).fetch(url, prefix.downloads_dir / f"uv-{UV_VERSION}-{triple}.tar.gz", sha256=sha, size=size)
    local.parent.mkdir(parents=True, exist_ok=True)
    fresh = local.with_name(f".uv.{os.getpid()}.new")
    try:
        with tarfile.open(archive) as tf:
            member = next(m for m in tf.getmembers() if m.name.endswith("/uv") or m.name == "uv")
            member.name = fresh.name
            tf.extract(member, local.parent)
        _put_in_place(fresh, local, "uv")
    finally:
        fresh.unlink(missing_ok=True)
    _WORKS.pop((str(local), 0, 0), None)
    return str(local)


def ensure_micromamba(prefix, log: Callable[[str], None], dry_run: bool = False, system: Optional[SystemInfo] = None,
                      downloader: Optional[Downloader] = None) -> str:
    """Ligandry's own micromamba in `<prefix>/bin`: never the user's conda (UX_SPEC S25, OD2)."""
    found = micromamba_present(prefix)
    if found:
        return found
    system = system or detect()
    plat = micromamba_platform(system)
    sha, size = MICROMAMBA_ASSETS[plat]
    url = MICROMAMBA_URL.format(version=MICROMAMBA_VERSION, platform=plat)
    local = prefix.root / "bin" / "micromamba"
    log(f"Bootstrapping micromamba {MICROMAMBA_VERSION} from {url}")
    if dry_run:
        return str(local)
    fetched = (downloader or Downloader()).fetch(url, prefix.downloads_dir / f"micromamba-{MICROMAMBA_VERSION}-{plat}", sha256=sha, size=size)
    local.parent.mkdir(parents=True, exist_ok=True)
    fresh = local.with_name(f".micromamba.{os.getpid()}.new")
    try:
        shutil.copy2(fetched, fresh)
        _put_in_place(fresh, local, "micromamba")
    finally:
        fresh.unlink(missing_ok=True)
    return str(local)


def bootstrap_steps(prefix, step_types: set, system: SystemInfo) -> list:
    """Pseudo-steps the plan shows for the tools that will be fetched before the first real step."""
    steps = []
    if "venv" in step_types and not uv_present(prefix):
        triple = _UV_TRIPLES.get((system.os, system.arch))
        size = UV_ASSETS[triple][1] if triple else None
        steps.append({"type": "bootstrap", "tool": "uv", "title": f"Download uv {UV_VERSION}", "size": size,
                      "why": "The package tool that creates Python environments; one file, no root.", "hosts": ["github.com", "release-assets.githubusercontent.com"]})
    if "conda_env" in step_types and not micromamba_present(prefix):
        plat = _MAMBA_PLATFORMS.get((system.os, system.arch))
        size = MICROMAMBA_ASSETS[plat][1] if plat else None
        steps.append({"type": "bootstrap", "tool": "micromamba", "title": f"Download micromamba {MICROMAMBA_VERSION.split('-')[0]}", "size": size,
                      "why": "A private package manager for the conda packages. Your own conda is left alone.", "hosts": ["github.com", "release-assets.githubusercontent.com"],
                      "state": "S25"})
    return steps
