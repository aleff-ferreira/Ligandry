"""Opt-in / manual release update checker and SHA-256-verified self-updater.

Privacy invariant (UX_SPEC 7.4, settings.py):
- ``privacy.update_checks`` is strictly ``"manual"`` — this module NEVER runs automatically on startup or in the background.
- When ``settings.work_offline()`` is enabled, every network operation refuses immediately with ``E_OFFLINE`` (status 409).
- Every downloaded wheel is verified against its published ``.sha256`` digest AND inspected to ensure ``ligandry/web/index.html``
  is the compiled production interface (never the build placeholder) before touching ``$PREFIX/envs/launcher``.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import shutil
import ssl
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Optional, Tuple

from . import __version__
from . import settings as _settings

DEFAULT_REPO = "aleff-ferreira/Ligandry"
RELEASES_HTML_URL = f"https://github.com/{DEFAULT_REPO}/releases"
DEFAULT_RELEASE_API_URL = f"https://api.github.com/repos/{DEFAULT_REPO}/releases/latest"

_SEMVER_RE = re.compile(
    r"^\s*v?(?P<major>\d+)\.(?P<minor>\d+)\.(?P<patch>\d+)"
    r"(?:[-.]?(?P<pre_kind>a|alpha|b|beta|rc|dev)[-.]?(?P<pre_num>\d*)|[-.]?post[-.]?(?P<post_num>\d*))?"
    r"(?:\+[0-9A-Za-z.-]+)?\s*$",
    re.IGNORECASE,
)

_PRE_ORDER = {"dev": 0, "a": 1, "alpha": 1, "b": 2, "beta": 2, "rc": 3}
_FINAL_RANK, _POST_RANK = 4, 5


class UpdateError(Exception):
    """Structured error raised during manual release check or self-update."""

    def __init__(self, code: str, title: str, *, cause: Optional[str] = None, status: int = 409):
        super().__init__(title)
        self.code = code
        self.title = title
        self.cause = cause
        self.status = status


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def normalize_version(raw: str) -> str:
    """Strip leading 'v' and surrounding whitespace from a release tag or version string."""
    text = (raw or "").strip()
    if text.startswith(("v", "V")) and len(text) > 1 and text[1].isdigit():
        text = text[1:]
    return text


def _match_semver(version: str) -> Optional[Tuple[int, int, int, int, int]]:
    """The comparable 5-tuple of a version that is one, else None: ``X.Y.Z`` with an optional pre-release (``rc1``, ``-rc.1``, ``.dev2``;
    below the final), post-release (``.post1``; above it) and ``+local`` part (ignored)."""
    m = _SEMVER_RE.match(version or "")
    if not m:
        return None
    major, minor, patch = int(m.group("major")), int(m.group("minor")), int(m.group("patch"))
    pre_kind = (m.group("pre_kind") or "").lower()
    if pre_kind:
        return (major, minor, patch, _PRE_ORDER.get(pre_kind, 0), int(m.group("pre_num") or "0"))
    if m.group("post_num") is not None:
        return (major, minor, patch, _POST_RANK, int(m.group("post_num") or "0"))
    return (major, minor, patch, _FINAL_RANK, 0)


def parse_semver(version: str) -> Tuple[int, int, int, int, int]:
    """Parse ``X.Y.Z`` (with optional pre-release or post-release part) into a comparable 5-tuple; text that is not a version falls back to
    its first three integers, as a final release."""
    found = _match_semver(version)
    if found is not None:
        return found
    parts = [int(p) for p in re.findall(r"\d+", version or "")[:3]]
    while len(parts) < 3:
        parts.append(0)
    return (parts[0], parts[1], parts[2], _FINAL_RANK, 0)


def is_newer(candidate: str, current: str = __version__) -> bool:
    """Return True iff ``candidate`` is strictly newer than ``current``. A tag that is not a version (a date, ``nightly``, ``latest``) is
    never newer, whatever numbers it holds (F134)."""
    found = _match_semver(candidate)
    return found is not None and found > parse_semver(current)


def _ensure_online() -> None:
    if _settings.work_offline():
        raise UpdateError(
            "E_OFFLINE",
            "Offline mode is on. Turn off Work offline in Settings -> Network to check for updates.",
            status=409,
        )


class _StripAuthRedirect(urllib.request.HTTPRedirectHandler):
    """Follow a redirect without the credential when it leaves the host that was asked, or drops from https to http.

    A release asset always redirects (to a CDN with a signed URL of its own, which refuses a second credential), and the stock
    handler sends the original Authorization header there too: the GitHub token went to a host it was never meant for (F121)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None:
            old, target = urllib.parse.urlsplit(req.full_url), urllib.parse.urlsplit(newurl)
            if old.netloc.lower() != target.netloc.lower() or (old.scheme == "https" and target.scheme != "https"):
                new.remove_header("Authorization")
        return new


def _opener() -> Tuple[urllib.request.OpenerDirector, Optional[ssl.SSLContext]]:
    net = _settings.effective().get("network") or {}
    handlers: list = [_StripAuthRedirect()]
    proxy_url = _settings.proxy_url(with_credentials=True)         # the password is a secret: it is not part of the stored address
    if proxy_url:
        handlers.append(urllib.request.ProxyHandler({"http": proxy_url, "https": proxy_url}))
    ca_file = net.get("ca_file")
    ctx: Optional[ssl.SSLContext] = None
    if ca_file and Path(ca_file).is_file():
        ctx = ssl.create_default_context(cafile=str(ca_file))
        handlers.append(urllib.request.HTTPSHandler(context=ctx))
    return urllib.request.build_opener(*handlers), ctx


def _github_token() -> str:
    token = (
        _settings.secret("github_token")
        or os.environ.get("LIGANDRY_GITHUB_TOKEN")
        or os.environ.get("GITHUB_TOKEN")
        or os.environ.get("GH_TOKEN")
        or ""
    ).strip()
    if token:
        return token
    gh_bin = shutil.which("gh")
    if gh_bin:
        try:
            proc = subprocess.run([gh_bin, "auth", "token"], capture_output=True, text=True, timeout=3)
            if proc.returncode == 0 and proc.stdout.strip():
                return proc.stdout.strip()
        except (OSError, subprocess.SubprocessError):
            pass
    return ""


def _headers(url: str, *, accept_json: bool = False) -> Dict[str, str]:
    headers = {
        "User-Agent": f"Ligandry/{__version__}",
    }
    is_github = url.startswith(("https://api.github.com/", "https://github.com/"))
    if accept_json:
        headers["Accept"] = "application/vnd.github+json"
    elif url.startswith("https://api.github.com/repos/") and "/releases/assets/" in url:
        headers["Accept"] = "application/octet-stream"
    if is_github:
        token = _github_token()
        if token:
            headers["Authorization"] = f"Bearer {token}"
    return headers


def _fetch_bytes(url: str, *, accept_json: bool = False, timeout: float = 20.0) -> bytes:
    _ensure_online()
    opener, _ = _opener()
    req = urllib.request.Request(url, headers=_headers(url, accept_json=accept_json), method="GET")
    with opener.open(req, timeout=timeout) as resp:  # noqa: S310  controlled release URL
        return resp.read()


def check_latest_release(api_url: Optional[str] = None, *, timeout: float = 15.0) -> Dict[str, Any]:
    """Query GitHub Releases ``/releases/latest`` once on explicit user action."""
    _ensure_online()
    target_url = (api_url or os.environ.get("LIGANDRY_RELEASE_API_URL") or DEFAULT_RELEASE_API_URL).strip()
    checked_at = _now_iso()
    try:
        raw = _fetch_bytes(target_url, accept_json=True, timeout=timeout)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return {
                "current_version": __version__,
                "latest_version": None,
                "tag_name": None,
                "update_available": False,
                "published_at": None,
                "html_url": RELEASES_HTML_URL,
                "wheel_url": None,
                "sha256_url": None,
                "checked_at": checked_at,
                "note": "No accessible GitHub releases were found (if the repository is private, run `gh auth login` or set GH_TOKEN).",
            }
        raise UpdateError(
            "E_UNAVAILABLE",
            f"GitHub Releases answered HTTP {exc.code} while checking for updates.",
            cause=f"{target_url} returned {exc.code}",
            status=503,
        ) from exc
    except (urllib.error.URLError, OSError, ValueError) as exc:
        raise UpdateError(
            "E_OFFLINE",
            "GitHub Releases could not be reached to check for updates.",
            cause=str(getattr(exc, "reason", exc)),
            status=409,
        ) from exc

    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise UpdateError(
            "E_UNAVAILABLE",
            "GitHub Releases returned an invalid JSON response.",
            cause=str(exc),
            status=503,
        ) from exc

    tag_name = str(payload.get("tag_name") or "").strip() or None
    latest_version = normalize_version(tag_name) if tag_name else None
    assets = payload.get("assets") if isinstance(payload.get("assets"), list) else []
    has_token = bool(_github_token()) if target_url.startswith("https://api.github.com/") else False
    wheel_url: Optional[str] = None
    sha256_url: Optional[str] = None
    wheel_name: Optional[str] = None
    for asset in assets:
        if not isinstance(asset, dict):
            continue
        name = str(asset.get("name") or "")
        api_asset_url = str(asset.get("url") or "")
        dl_url = api_asset_url if (has_token and api_asset_url) else str(asset.get("browser_download_url") or api_asset_url)
        if not name or not dl_url:
            continue
        if name.startswith("ligandry-") and name.endswith("-py3-none-any.whl"):
            wheel_name = name
            wheel_url = dl_url
    if wheel_name:
        for asset in assets:
            if isinstance(asset, dict) and str(asset.get("name") or "") == f"{wheel_name}.sha256":
                api_asset_url = str(asset.get("url") or "")
                sha256_url = (api_asset_url if (has_token and api_asset_url) else str(asset.get("browser_download_url") or api_asset_url)) or None
                break

    newer = bool(latest_version and is_newer(latest_version, __version__))
    return {
        "current_version": __version__,
        "latest_version": latest_version,
        "tag_name": tag_name,
        "update_available": newer,
        "published_at": payload.get("published_at") if isinstance(payload.get("published_at"), str) else None,
        "html_url": str(payload.get("html_url") or RELEASES_HTML_URL),
        "wheel_url": wheel_url,
        "sha256_url": sha256_url,
        "checked_at": checked_at,
        "note": None,
    }


def parse_sha256_text(text: str) -> str:
    """Extract the 64-character lowercase hex SHA-256 digest from a ``sha256sum`` sidecar file."""
    for line in (text or "").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        token = stripped.split()[0].lower()
        if len(token) == 64 and all(ch in "0123456789abcdef" for ch in token):
            return token
    raise UpdateError(
        "E_CHECKSUM",
        "Published .sha256 checksum file did not contain a valid 64-character SHA-256 digest.",
        status=409,
    )


def verify_wheel_archive(wheel_path: Path, expected_sha256: str) -> str:
    """Verify SHA-256 digest and ensure ``ligandry/web/index.html`` inside the wheel is compiled (not placeholder)."""
    digest = hashlib.sha256(wheel_path.read_bytes()).hexdigest().lower()
    expected = expected_sha256.strip().lower()
    if not hmac.compare_digest(digest, expected):
        raise UpdateError(
            "E_CHECKSUM",
            "Downloaded release wheel did not match its published SHA-256 checksum.",
            cause=f"expected {expected}, got {digest}",
            status=409,
        )
    try:
        with zipfile.ZipFile(wheel_path, "r") as zf:
            names = set(zf.namelist())
            if "ligandry/web/index.html" not in names:
                raise UpdateError(
                    "E_WHEEL_INVALID",
                    "Release wheel is missing ligandry/web/index.html.",
                    status=409,
                )
            index_head = zf.read("ligandry/web/index.html")[:4096].decode("utf-8", errors="replace")
            if 'name="ligandry-placeholder"' in index_head:
                raise UpdateError(
                    "E_WHEEL_INVALID",
                    "Release wheel contains the unbuilt web placeholder instead of compiled assets.",
                    status=409,
                )
    except zipfile.BadZipFile as exc:
        raise UpdateError(
            "E_WHEEL_INVALID",
            "Downloaded release wheel is not a valid zip archive.",
            cause=str(exc),
            status=409,
        ) from exc
    return digest


@dataclass
class PreparedUpdate:
    """A release that is downloaded and verified and waits to go into the launcher. Nothing has been changed yet: whoever holds it
    decides when the running Ligandry stops, and calls `cleanup()` when it is installed or given up (F123)."""

    launcher_py: Path
    uv_cmd: str
    wheel_path: Path
    sha256: str
    target_version: str
    tmp_dir: Path

    def cleanup(self) -> None:
        shutil.rmtree(self.tmp_dir, ignore_errors=True)


def prepare_self_update(
    prefix_root: Path,
    *,
    wheel_url: str,
    sha256_url: str,
    target_version: str,
    timeout: float = 60.0,
) -> PreparedUpdate:
    """Everything that can fail before the running Ligandry has to stop: online, a managed launcher, uv, the download, the checksum
    and the wheel's interface. Raises `UpdateError`; the launcher is not touched."""
    _ensure_online()
    launcher_py = prefix_root / "envs" / "launcher" / "bin" / "python"
    if not launcher_py.is_file():
        raise UpdateError(
            "E_DEV_INSTALL",
            f"No managed launcher environment exists at {launcher_py}.",
            cause="When running from a git checkout, update with: git pull && ./install.sh",
            status=409,
        )
    uv_bin = prefix_root / "bin" / "uv"
    uv_cmd = str(uv_bin) if uv_bin.is_file() and os.access(uv_bin, os.X_OK) else shutil.which("uv")
    if not uv_cmd:
        raise UpdateError(
            "E_MISSING_UV",
            f"Could not find uv at {uv_bin} or on PATH.",
            cause="Re-run install.sh to restore the managed uv binary.",
            status=409,
        )

    tmp_parent = prefix_root / "tmp"
    tmp_parent.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="update-", dir=str(tmp_parent)))
    try:
        wheel_name = f"ligandry-{normalize_version(target_version)}-py3-none-any.whl"
        wheel_path = tmp_dir / wheel_name
        try:
            wheel_bytes = _fetch_bytes(wheel_url, accept_json=False, timeout=timeout)
            sha_bytes = _fetch_bytes(sha256_url, accept_json=False, timeout=timeout)
        except (urllib.error.URLError, OSError) as exc:
            raise UpdateError(
                "E_OFFLINE",
                "Could not download the release wheel or its SHA-256 checksum.",
                cause=str(getattr(exc, "reason", exc)),
                status=409,
            ) from exc

        wheel_path.write_bytes(wheel_bytes)
        expected_sha = parse_sha256_text(sha_bytes.decode("utf-8", errors="replace"))
        verified_sha = verify_wheel_archive(wheel_path, expected_sha)
        return PreparedUpdate(launcher_py, uv_cmd, wheel_path, verified_sha, target_version, tmp_dir)
    except BaseException:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise


def install_prepared(prepared: PreparedUpdate) -> Dict[str, Any]:
    """Put a prepared release into ``$PREFIX/envs/launcher`` and check that the upgraded environment imports it. This is the step that
    changes the launcher, so a running Ligandry has to be stopped before it."""
    proc = subprocess.run(
        [prepared.uv_cmd, "pip", "install", "--quiet", "--python", str(prepared.launcher_py), f"ligandry[server] @ file://{prepared.wheel_path}"],
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        raise UpdateError(
            "E_INSTALL_FAILED",
            "uv pip install could not upgrade the launcher environment.",
            cause=(proc.stderr or proc.stdout or "").strip() or f"exit {proc.returncode}",
            status=500,
        )

    verify_proc = subprocess.run(
        [str(prepared.launcher_py), "-c", "import ligandry; print(ligandry.__version__)"],
        capture_output=True,
        text=True,
    )
    if verify_proc.returncode != 0:
        raise UpdateError(
            "E_INSTALL_FAILED",
            "Upgraded launcher environment failed import verification.",
            cause=(verify_proc.stderr or verify_proc.stdout or "").strip(),
            status=500,
        )
    installed_version = verify_proc.stdout.strip() or normalize_version(prepared.target_version)
    return {
        "previous_version": __version__,
        "installed_version": installed_version,
        "sha256": prepared.sha256,
        "launcher_python": str(prepared.launcher_py),
    }


def perform_self_update(
    prefix_root: Path,
    *,
    wheel_url: str,
    sha256_url: str,
    target_version: str,
    timeout: float = 60.0,
    before_install: Optional[Callable[[], None]] = None,
) -> Dict[str, Any]:
    """Download, verify, and install a release wheel into ``$PREFIX/envs/launcher``. `before_install` runs once the release is verified
    and just before the launcher is changed (the place to stop a running Ligandry)."""
    prepared = prepare_self_update(prefix_root, wheel_url=wheel_url, sha256_url=sha256_url, target_version=target_version, timeout=timeout)
    try:
        if before_install is not None:
            before_install()
        return install_prepared(prepared)
    finally:
        prepared.cleanup()
