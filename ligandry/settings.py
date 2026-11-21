"""Settings (UX_SPEC 7.4; API_CONTRACT 4.23): one JSON document under the data folder.

The file ``<data>/settings.json`` holds only what the user changed plus the two secrets (the GitHub token and the
LAN token), so a new version's defaults apply to everything that was never touched. It is written with
``write_private_json`` (mode 0600, atomic) because of the secrets, and read on every call: the file is small, and the
launcher, the server and the CLI must agree without a shared process. ``document()`` is the public settings document
without secrets: the defaults merged with the stored values, plus the derived read-only parts (``storage`` paths,
``about``). Writes go through ``apply()``, a JSON merge patch (RFC 7396: ``null`` resets a value to its default).

Nothing here is a scientific default (7.4: "Nothing in Settings is a scientific default"). The secrets never appear
in the document; ``network.github_token_set`` says whether one is stored, and the LAN token is returned exactly once,
by the request that enabled LAN access (SEC-1).
"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import secrets as _secrets
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from . import __version__
from .paths import get_cache, get_data, get_home, read_private_json, write_private_json

FILE_NAME = "settings.json"
SECRETS_KEY = "_secrets"                 # github_token, lan_token: never part of the public document
SECRET_NAMES = ("github_token", "lan_token")
LICENCES_URL = "/licenses.json"          # generated from the lock file by the web build (UX_SPEC 10.9)

DEFAULTS: Dict[str, Any] = {
    "appearance": {"theme": "auto", "layout": "guided", "home": "next_step", "density": "comfortable", "motion": "auto",
                   "text_size_pct": 100, "patterns": False, "more_contrast": False, "single_key_shortcuts": True},
    "computer": {"gpus_allowed": [], "cpu_thread_limit": None},          # None: cores minus one, computed when read
    "storage": {"upload_roots": []},
    "network": {"proxy_url": None, "no_proxy": None, "ca_file": None,
                "mirrors": {"github": None, "pypi": None, "conda": None, "python": None}, "work_offline": False},
    "privacy": {"pdb_fetch": True, "msa_server": False, "update_checks": "manual", "model_downloads": True},
    # allow_server_paths stays True until the modules that take a path (libraries, the legacy run body) read this flag
    # and refuse when it is false (API_CONTRACT 1.1, SEC-8); a False that nothing enforces would be a lie.
    "advanced": {"expert_controls": False, "lan_access": False, "port": 8000, "background_at_login": False,
                 "log_level": "info", "allow_server_paths": True},
}

# What leaves this computer, per feature, for Settings, Privacy (UX_SPEC 7.4: "each with a switch and the exact thing
# sent"). The feature ids are the switches of `privacy`; `connectivity_check` is the probe behind GET /api/network.
SENDS = (
    {"feature": "pdb_fetch", "what": "the 4-character PDB id you typed, to the PDB"},
    {"feature": "msa_server", "what": "your protein's sequence, to the Boltz-2 alignment server (off until chosen per screen)"},
    {"feature": "update_checks", "what": "the installed version numbers, when you ask (manual)"},
    {"feature": "model_downloads", "what": "nothing identifying; the download request itself, to the hosts named in the component manifests"},
    {"feature": "connectivity_check", "what": "one HEAD request to each download host named in the component manifests, "
                                             "at most once a minute while the interface is open; off while working offline"},
)

_lock = threading.RLock()


def settings_path() -> Path:
    return get_data() / FILE_NAME


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


_cache: Dict[str, Any] = {"path": None, "mtime": None, "doc": {}}


def _read() -> Dict[str, Any]:
    """The stored file, re-read only when it changed (the request guard asks on every request)."""
    path = settings_path()
    try:
        mtime = path.stat().st_mtime_ns
    except OSError:
        mtime = None
    with _lock:
        if _cache["path"] == path and _cache["mtime"] == mtime and mtime is not None:
            return copy.deepcopy(_cache["doc"])
        doc = read_private_json(path) if mtime is not None else None
        doc = doc if isinstance(doc, dict) else {}
        _cache.update(path=path, mtime=mtime, doc=doc)
        return copy.deepcopy(doc)


def _write(doc: Dict[str, Any]) -> None:
    write_private_json(settings_path(), doc)


def merge_patch(target: Any, patch: Any) -> Any:
    """RFC 7396: objects merge key by key, ``null`` removes a key (here: back to the default), anything else replaces."""
    if not isinstance(patch, dict):
        return copy.deepcopy(patch)
    out = dict(target) if isinstance(target, dict) else {}
    for key, value in patch.items():
        if value is None:
            out.pop(key, None)
        else:
            out[key] = merge_patch(out.get(key), value)
    return out


def _deep_merge(base: Dict[str, Any], over: Dict[str, Any]) -> Dict[str, Any]:
    out = copy.deepcopy(base)
    for key, value in over.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _deep_merge(out[key], value)
        else:
            out[key] = copy.deepcopy(value)
    return out


def stored() -> Dict[str, Any]:
    """The user's own changes (no defaults, no secrets)."""
    doc = _read()
    return {k: v for k, v in doc.items() if k != SECRETS_KEY and not k.startswith("_")}


def secret(name: str) -> Optional[str]:
    if name not in SECRET_NAMES:
        raise KeyError(name)
    value = (_read().get(SECRETS_KEY) or {}).get(name)
    return value if isinstance(value, str) and value else None


def etag_for(user_doc: Dict[str, Any], updated_at: Optional[str]) -> str:
    raw = json.dumps({"doc": user_doc, "updated_at": updated_at}, sort_keys=True, separators=(",", ":"))
    return '"' + hashlib.sha256(raw.encode()).hexdigest()[:16] + '"'


def normalise_etag(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    text = value.strip()
    if text.startswith("W/"):
        text = text[2:]
    return '"' + text.strip('"') + '"'


def usable_cpus() -> int:
    """The CPUs this process may use: `taskset`, a container's or a cgroup's cpuset and a scheduler's allocation lower it below what the machine has,
    and the machine's count is only the answer where the platform cannot say. (`/api/defaults` and `/api/system` already count this way.)"""
    try:
        return len(os.sched_getaffinity(0)) or 1
    except AttributeError:                                   # not on this platform
        return os.cpu_count() or 2


def effective() -> Dict[str, Any]:
    """Defaults merged with the stored values: what every setting is right now (no derived parts, no secrets)."""
    doc = _deep_merge(DEFAULTS, stored())
    if doc["computer"].get("cpu_thread_limit") is None:
        doc["computer"]["cpu_thread_limit"] = max(1, usable_cpus() - 1)
    return doc


def document(detected: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """The public SettingsDoc of API_CONTRACT 4.23. ``detected`` is the computer's detected GPUs and threads with their
    source (the API supplies it from the cached host detection; the store never detects anything itself)."""
    raw = _read()
    doc = effective()
    secrets_ = raw.get(SECRETS_KEY) or {}
    doc["computer"]["detected"] = detected or {"gpus": [], "threads": os.cpu_count() or 1, "source": "os.cpu_count"}
    doc["storage"] = {"prefix": str(get_home()), "data_dir": str(get_data()), "cache_dir": str(get_cache()),
                      "upload_roots": list(doc["storage"].get("upload_roots") or [])}
    doc["network"]["github_token_set"] = bool(secrets_.get("github_token"))
    doc["privacy"]["sends"] = [dict(s) for s in SENDS]
    doc["about"] = {"version": __version__, "licences_url": LICENCES_URL, "citations": _citations()}
    updated_at = raw.get("_updated_at")
    doc["updated_at"] = updated_at or _now_iso()
    doc["etag"] = etag_for(stored(), updated_at)
    return doc


def current_etag() -> str:
    raw = _read()
    return etag_for(stored(), raw.get("_updated_at"))


def _citations() -> list:
    """What to cite for the engines, from each engine's own description when it offers one; never invented."""
    try:
        from .engines import REGISTRY
    except Exception:                                   # noqa: BLE001  settings must never fail on an engine import
        return []
    out = []
    for engine in REGISTRY.values():
        cite = getattr(engine, "citation", None) or getattr(engine, "citations", None)
        if isinstance(cite, dict):
            out.append({"engine": engine.id, **cite})
        elif isinstance(cite, (list, tuple)):
            out.extend({"engine": engine.id, **c} if isinstance(c, dict) else {"engine": engine.id, "text": str(c)} for c in cite)
        elif isinstance(cite, str) and cite:
            out.append({"engine": engine.id, "text": cite})
    return out


class EtagMismatch(Exception):
    def __init__(self, current: str):
        super().__init__(current)
        self.current = current


def apply(patch: Dict[str, Any], *, if_match: Optional[str] = None,
          secrets: Optional[Dict[str, Optional[str]]] = None) -> Tuple[Dict[str, Any], Optional[str]]:
    """Merge ``patch`` into the stored settings and write the file. Returns ``(stored user document, lan_token)``;
    ``lan_token`` is set only when this call turned ``advanced.lan_access`` from off to on (shown once, SEC-1).
    ``secrets`` are written write-only (``None`` clears one). Raises ``EtagMismatch`` on a stale ``If-Match``."""
    with _lock:
        raw = _read()
        current = etag_for({k: v for k, v in raw.items() if k != SECRETS_KEY and not k.startswith("_")}, raw.get("_updated_at"))
        if if_match is not None and normalise_etag(if_match) != current:
            raise EtagMismatch(current)
        user = {k: v for k, v in raw.items() if k != SECRETS_KEY and not k.startswith("_")}
        was_lan = bool(_deep_merge(DEFAULTS, user)["advanced"]["lan_access"])
        user = merge_patch(user, patch)
        now_lan = bool(_deep_merge(DEFAULTS, user)["advanced"]["lan_access"])
        kept_secrets = dict(raw.get(SECRETS_KEY) or {})
        for name, value in (secrets or {}).items():
            if name not in SECRET_NAMES:
                raise KeyError(name)
            if value:
                kept_secrets[name] = value
            else:
                kept_secrets.pop(name, None)
        lan_token = None
        if now_lan and not was_lan:
            lan_token = _secrets.token_hex(16)
            kept_secrets["lan_token"] = lan_token
        if not now_lan:
            kept_secrets.pop("lan_token", None)         # turning LAN off revokes the token
        doc = dict(user)
        if kept_secrets:
            doc[SECRETS_KEY] = kept_secrets
        doc["_updated_at"] = _now_iso()
        _write(doc)
        return user, lan_token


# ---- what other modules ask -------------------------------------------------------------------------------------------------------
def lan_access_enabled() -> bool:
    return bool(effective()["advanced"]["lan_access"])


def lan_token() -> Optional[str]:
    """The persistent token another computer signs in with; None unless LAN access is on."""
    return secret("lan_token") if lan_access_enabled() else None


def work_offline() -> bool:
    return bool(effective()["network"]["work_offline"])


def port() -> int:
    return int(effective()["advanced"]["port"])


def allow_server_paths() -> bool:
    return bool(effective()["advanced"]["allow_server_paths"])


def reset_for_tests() -> None:
    """Delete the settings file (tests only; the data folder is theirs)."""
    try:
        settings_path().unlink()
    except OSError:
        pass
