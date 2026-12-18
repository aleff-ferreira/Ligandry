"""Settings (UX_SPEC 7.4; API_CONTRACT 4.23): one JSON document under the data folder.

The file ``<data>/settings.json`` holds only what the user changed plus the secrets (the GitHub token, the LAN token
and the proxy password), so a new version's defaults apply to everything that was never touched. It is written with
``write_private_json`` (mode 0600, atomic) because of the secrets, and read on every call: the file is small, and the
launcher, the server and the CLI must agree without a shared process. ``document()`` is the public settings document
without secrets: the defaults merged with the stored values, plus the derived read-only parts (``storage`` paths,
``about``). Writes go through ``apply()``, a JSON merge patch (RFC 7396: ``null`` resets a value to its default).

The file is not trusted when it is read. A hand edit, a partial copy or a newer version's file can hold a value of the
wrong type or outside its range; every leaf is checked against ``LEAF_RULES`` (the same rules the patch models of
``api.settings`` apply to a written value) and a leaf that fails is ignored, so its default applies and the reason is
logged once. A file that is not JSON at all counts as empty and is copied to ``settings.json.bad-<time>`` before the next
write replaces it, because it may hold the only copy of a token. This module needs nothing but the standard library: the
bare package (``ligandry install``, ``ligandry doctor``, ``ligandry stop``) reads it before anything else is installed.

Nothing here is a scientific default (7.4: "Nothing in Settings is a scientific default"). The secrets never appear
in the document; ``network.github_token_set`` and ``network.proxy_auth_set`` say whether one is stored, and the LAN token
is returned exactly once, by the request that enabled LAN access (SEC-1).
"""

from __future__ import annotations

import copy
import hashlib
import json
import logging
import os
import secrets as _secrets
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, NamedTuple, Optional, Tuple
from urllib.parse import urlsplit

from . import __version__
from .paths import get_cache, get_data, get_home, write_private_json

log = logging.getLogger("ligandry.settings")

FILE_NAME = "settings.json"
SECRETS_KEY = "_secrets"                 # github_token, lan_token, proxy_auth: never part of the public document
SECRET_NAMES = ("github_token", "lan_token", "proxy_auth")
LICENCES_URL = "/licenses.json"          # generated from the lock file by the web build (UX_SPEC 10.9)

DEFAULTS: Dict[str, Any] = {
    "appearance": {"theme": "auto", "layout": "guided", "home": "next_step", "density": "comfortable", "motion": "auto",
                   "text_size_pct": 100, "patterns": False, "more_contrast": False, "single_key_shortcuts": True},
    "computer": {"gpus_allowed": [], "cpu_thread_limit": None},          # None: cores minus one, computed when read
    "storage": {"upload_roots": []},
    "network": {"proxy_url": None, "no_proxy": None, "ca_file": None,
                "mirrors": {"github": None, "pypi": None, "conda": None, "python": None}, "work_offline": False},
    "privacy": {"pdb_fetch": True, "msa_server": False, "update_checks": "manual", "model_downloads": True,
                "compound_lookup": True},
    # allow_server_paths stays True until the modules that take a path (libraries, the legacy run body) read this flag
    # and refuse when it is false (API_CONTRACT 1.1, SEC-8); a False that nothing enforces would be a lie.
    "advanced": {"expert_controls": False, "lan_access": False, "port": 8000, "background_at_login": False,
                 "log_level": "info", "allow_server_paths": True},
}

# What leaves this computer, per feature, for Settings, Privacy (UX_SPEC 7.4: "each with a switch and the exact thing
# sent"). The feature ids are the switches of `privacy`; `connectivity_check` is the probe behind GET /api/network.
# `tests/test_fx_b9_settings.py` names every module that opens a connection and the feature it belongs to, so a new
# call site cannot be added without a line here.
SENDS = (
    {"feature": "pdb_fetch", "what": "the 4-character PDB id, or the AlphaFold DB accession, you typed, to the PDB or AlphaFold DB"},
    {"feature": "compound_lookup", "what": "the compound name, CAS number or CID you typed, to PubChem"},
    {"feature": "msa_server", "what": "your protein's sequence, to the Boltz-2 alignment server (off until chosen per screen)"},
    {"feature": "update_checks", "what": "the installed version numbers, when you ask (manual)"},
    {"feature": "model_downloads", "what": "nothing identifying; the download request itself, to the hosts named in the component manifests"},
    {"feature": "connectivity_check", "what": "one HEAD request to each download host named in the component manifests, "
                                             "at most once a minute while the interface is open; off while working offline"},
)
SWITCHED = ("pdb_fetch", "compound_lookup")      # the features whose own Privacy switch stops the request itself (Work offline stops them all)

_lock = threading.RLock()


def sends() -> List[Dict[str, str]]:
    return [dict(s) for s in SENDS]


def settings_path() -> Path:
    return get_data() / FILE_NAME


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# ---- what a stored value may be ----------------------------------------------------------------------------------------------------
class ProxyUrlError(ValueError):
    """The text is not a proxy address; the message never repeats the text (it may carry a password)."""


def split_proxy_url(value: str) -> Tuple[str, Optional[str]]:
    """``(the address without credentials, the credentials as written)`` of ``http(s)://[user[:password]@]host[:port]``.
    Only http and https proxies work with the standard library's opener. Raises ``ProxyUrlError``."""
    text = value.strip() if isinstance(value, str) else ""
    if not text or any(ch.isspace() or ord(ch) < 32 for ch in text):
        raise ProxyUrlError("must be an address without spaces, such as http://proxy.example:3128")
    try:
        parts = urlsplit(text)
        host, port = parts.hostname, parts.port
    except ValueError:
        raise ProxyUrlError("must be a valid address with a port from 1 to 65535, such as http://proxy.example:3128") from None
    if parts.scheme.lower() not in ("http", "https") or not host:
        raise ProxyUrlError("must start with http:// or https:// and name a host, such as http://proxy.example:3128")
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        raise ProxyUrlError("must be the address of a proxy, with no path or query")
    if port == 0:
        raise ProxyUrlError("must have a port from 1 to 65535")
    userinfo, _, hostport = parts.netloc.rpartition("@")
    return f"{parts.scheme.lower()}://{hostport}", (userinfo or None)


def _flag(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    raise ValueError("expected true or false")


def _choice(*options: str) -> Callable[[Any], str]:
    def rule(value: Any) -> str:
        if isinstance(value, str) and value in options:
            return value
        raise ValueError("expected one of " + ", ".join(options))
    return rule


def _whole(low: int, high: Optional[int] = None) -> Callable[[Any], int]:
    def rule(value: Any) -> int:
        if type(value) is int and value >= low and (high is None or value <= high):
            return value
        raise ValueError(f"expected a whole number from {low}" + (f" to {high}" if high is not None else " up"))
    return rule


def _text(value: Any) -> str:
    if isinstance(value, str):
        return value
    raise ValueError("expected text")


def _text_list(value: Any) -> List[str]:
    if isinstance(value, list) and all(isinstance(item, str) for item in value):
        return list(value)
    raise ValueError("expected a list of text")


def _roots(value: Any) -> List[Dict[str, str]]:
    if isinstance(value, list) and all(isinstance(r, dict) and all(isinstance(r.get(k), str) for k in ("id", "path", "label")) for r in value):
        return [{"id": r["id"], "path": r["path"], "label": r["label"]} for r in value]
    raise ValueError("expected a list of folders with an id, a path and a label")


def _proxy(value: Any) -> str:
    return split_proxy_url(value)[0]                 # a stored address with credentials (version 0.3.7) reads as the address alone


# Each leaf of DEFAULTS and the rule a stored value must pass; a rule returns the value (normalised) or raises ValueError.
LEAF_RULES: Dict[str, Callable[[Any], Any]] = {
    "appearance.theme": _choice("auto", "dark", "light"), "appearance.layout": _choice("guided", "workbench"),
    "appearance.home": _choice("next_step", "bridge"), "appearance.density": _choice("comfortable", "compact"),
    "appearance.motion": _choice("auto", "reduce"), "appearance.text_size_pct": _whole(85, 150),
    "appearance.patterns": _flag, "appearance.more_contrast": _flag, "appearance.single_key_shortcuts": _flag,
    "computer.gpus_allowed": _text_list, "computer.cpu_thread_limit": _whole(1),
    "storage.upload_roots": _roots,
    "network.proxy_url": _proxy, "network.no_proxy": _text, "network.ca_file": _text,
    "network.mirrors.github": _text, "network.mirrors.pypi": _text, "network.mirrors.conda": _text, "network.mirrors.python": _text,
    "network.work_offline": _flag,
    "privacy.pdb_fetch": _flag, "privacy.msa_server": _flag, "privacy.update_checks": _choice("manual"),
    "privacy.model_downloads": _flag, "privacy.compound_lookup": _flag,
    "advanced.expert_controls": _flag, "advanced.lan_access": _flag, "advanced.port": _whole(1024, 65535),
    "advanced.background_at_login": _flag, "advanced.log_level": _choice("info", "debug"), "advanced.allow_server_paths": _flag,
}


def leaf_paths(node: Any = None, prefix: str = "") -> List[str]:
    """The dotted path of every setting (``network.mirrors.github``); a list or a plain value is one setting."""
    node = DEFAULTS if node is None else node
    out: List[str] = []
    for key, value in node.items():
        out.extend(leaf_paths(value, f"{prefix}{key}.") if isinstance(value, dict) else [f"{prefix}{key}"])
    return out


# Where each setting takes effect in this version (UX_SPEC 0.6, 7.4: "a control whose backend is not in this version stays
# disabled with its reason"). `APPLIED` maps a setting to the file that reads it and the text that shows it ("web": only the
# interface reads it; "fixed": the API states a constant). `NOT_APPLIED` lists what is stored and shown but read by nothing,
# and what is missing. tests/test_fx_b9_settings.py reads the source to keep both lists true: wiring a setting means moving it.
_WEB = ("web", "")
APPLIED: Dict[str, Tuple[str, str]] = {
    **{f"appearance.{key}": _WEB for key in ("theme", "layout", "home", "density", "motion", "text_size_pct", "patterns", "more_contrast",
                                             "single_key_shortcuts")},
    "advanced.expert_controls": _WEB,
    "privacy.update_checks": ("fixed", ""),
    "computer.gpus_allowed": ("ligandry/api/install.py", "gpus_allowed"),
    "storage.upload_roots": ("ligandry/api/install.py", "upload_roots"),
    "network.proxy_url": ("ligandry/updater.py", "proxy_url"),
    "network.no_proxy": ("ligandry/api/outbound.py", "network_handlers"),
    "network.ca_file": ("ligandry/updater.py", "ca_file"),
    "network.work_offline": ("ligandry/updater.py", "work_offline()"),
    "privacy.pdb_fetch": ("ligandry/api/receptors.py", '"pdb_fetch"'),
    "privacy.compound_lookup": ("ligandry/api/libraries.py", '"compound_lookup"'),
    "advanced.lan_access": ("ligandry/api/session.py", "lan_access_enabled()"),
    "advanced.port": ("ligandry/cli.py", "_settings.port()"),
    "advanced.log_level": ("ligandry/cli.py", '"log_level"'),          # `ligandry serve` starts the server's log at this detail
    "advanced.allow_server_paths": ("ligandry/api/serverpaths.py", "allow_server_paths()"),
    "computer.cpu_thread_limit": ("ligandry/cabs.py", "cpu_thread_limit"),    # the threads a CABS-flex study may use for rebuilding its models
}
NOT_APPLIED: Dict[str, str] = {
    "network.mirrors.github": "the installer downloads from the hosts of the component manifests and never consults a mirror",
    "network.mirrors.pypi": "the installer never consults a mirror",
    "network.mirrors.conda": "the installer never consults a mirror",
    "network.mirrors.python": "the installer never consults a mirror",
    "privacy.msa_server": "the per-screen Decision decides whether the sequence is sent; nothing reads this switch",
    "privacy.model_downloads": "nothing gates a component download on it",
    "advanced.background_at_login": "no user-level service is installed",
}


# ---- reading the file --------------------------------------------------------------------------------------------------------------
class _Loaded(NamedTuple):
    raw: Dict[str, Any]          # the file as it is (an empty document when it is absent or not JSON)
    clean: Dict[str, Any]        # the user's valid settings: known leaves that pass their rule, no secrets, no unknown keys
    state: str                   # "absent" | "ok" | "damaged" (not JSON, or not an object) | "unreadable"


_cache: Dict[str, Any] = {"path": None, "key": None, "loaded": None}


def _file_key(path: Path) -> Optional[Tuple[int, int, int, int]]:
    """What identifies this state of the file. A write is a rename, so the inode changes with it; the times alone are not
    enough, because two writes inside one clock tick leave the same modification time (and the same size)."""
    try:
        st = path.stat()
    except OSError:
        return None
    return st.st_mtime_ns, st.st_ctime_ns, st.st_size, st.st_ino


def _parse(path: Path) -> Tuple[Dict[str, Any], str]:
    try:
        text = path.read_text(encoding="utf-8-sig")          # an editor on Windows may have put a byte order mark in front
    except OSError:
        return {}, "unreadable"
    except ValueError:                                   # not UTF-8
        return {}, "damaged"
    try:
        doc = json.loads(text)
    except ValueError:
        return {}, "damaged"
    return (doc, "ok") if isinstance(doc, dict) else ({}, "damaged")


def _clean(node: Dict[str, Any], template: Dict[str, Any], prefix: str, keep_unknown: bool, problems: List[str]) -> Dict[str, Any]:
    """The settings of ``node`` that pass their rule, by the shape of ``template`` (DEFAULTS). A group of the wrong type or a
    leaf that fails its rule is left out and named in ``problems``; a key this version does not know (a newer version's) is
    kept only when ``keep_unknown`` (a write must not destroy it), never read."""
    out: Dict[str, Any] = {}
    for key, value in node.items():
        path = f"{prefix}{key}"
        if key not in template:
            if keep_unknown:
                out[key] = copy.deepcopy(value)
            continue
        want = template[key]
        if isinstance(want, dict):
            if isinstance(value, dict):
                inner = _clean(value, want, f"{path}.", keep_unknown, problems)
                if inner:
                    out[key] = inner
            else:
                problems.append(f"{path} is not a group of settings")
            continue
        rule = LEAF_RULES.get(path)
        try:
            if rule is None:
                raise ValueError("no rule for this setting")
            out[key] = rule(value)
        except ValueError as exc:                         # the value is not echoed: it may be a secret
            problems.append(f"{path} {exc}")
    return out


def _user_part(raw: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in raw.items() if isinstance(k, str) and not k.startswith("_")}


def _load() -> _Loaded:
    """The stored file, re-read only when it changed (the request guard asks on every request)."""
    path = settings_path()
    key = _file_key(path)
    with _lock:
        if key is not None and _cache["path"] == path and _cache["key"] == key:
            return _cache["loaded"]
        raw, state = _parse(path) if key is not None else ({}, "absent")
        problems: List[str] = []
        clean = _clean(_user_part(raw), DEFAULTS, "", False, problems)
        if state == "damaged":
            problems.append("the file is not a JSON object, so every setting is at its default")
        if problems:
            log.warning("%s: %s", path.name, "; ".join(problems))      # once per state of the file, not once per request
        loaded = _Loaded(raw, clean, state)
        _cache.update(path=path, key=key, loaded=loaded)          # a missing file has no key, so it is never answered from here
        return loaded


def _forget() -> None:
    with _lock:
        _cache.update(path=None, key=None, loaded=None)


def _read() -> Dict[str, Any]:
    """The stored document as it is on disk (a copy)."""
    return copy.deepcopy(_load().raw)


def _secrets_of(raw: Dict[str, Any]) -> Dict[str, Any]:
    found = raw.get(SECRETS_KEY)
    return found if isinstance(found, dict) else {}


def _updated_at_of(raw: Dict[str, Any]) -> Optional[str]:
    value = raw.get("_updated_at")
    return value if isinstance(value, str) and value else None


def _keep_aside(path: Path) -> None:
    """Copy a file that could not be parsed next to it (mode 0600: it may hold tokens) before a write replaces it."""
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    target = path.with_name(f"{path.name}.bad-{stamp}")
    count = 1
    while target.exists():
        count += 1
        target = path.with_name(f"{path.name}.bad-{stamp}-{count}")
    try:
        data = path.read_bytes()
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        log.warning("%s could not be read as settings; the old file is kept as %s", path.name, target.name)
    except OSError as exc:
        log.warning("%s could not be read as settings and no copy of it could be kept (%s)", path.name, exc)


def _write(doc: Dict[str, Any]) -> None:
    write_private_json(settings_path(), doc)
    _forget()                                            # the next read takes the file, whatever its timestamp says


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
    """The user's own changes (valid ones only; no defaults, no secrets)."""
    return copy.deepcopy(_load().clean)


def secret(name: str) -> Optional[str]:
    if name not in SECRET_NAMES:
        raise KeyError(name)
    value = _secrets_of(_load().raw).get(name)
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


def _effective(user: Dict[str, Any]) -> Dict[str, Any]:
    doc = _deep_merge(DEFAULTS, user)
    if doc["computer"].get("cpu_thread_limit") is None:
        doc["computer"]["cpu_thread_limit"] = max(1, usable_cpus() - 1)
    return doc


def effective() -> Dict[str, Any]:
    """Defaults merged with the stored values: what every setting is right now (no derived parts, no secrets)."""
    return _effective(_load().clean)


# ---- the proxy: the address is a setting, the password is a secret ------------------------------------------------------------------
def proxy_credentials() -> Optional[str]:
    """``user:password`` for the proxy, as written, or None. Write-only like the tokens: no answer carries it. A URL stored by
    version 0.3.7 still holds them, so they are read from it when no secret was written."""
    explicit = secret("proxy_auth")
    if explicit:
        return explicit
    network = _load().raw.get("network")
    legacy = network.get("proxy_url") if isinstance(network, dict) else None
    try:
        return split_proxy_url(legacy)[1] if isinstance(legacy, str) else None
    except ValueError:
        return None


def proxy_url(*, with_credentials: bool = False) -> Optional[str]:
    """The proxy address (None when there is none). ``with_credentials`` adds ``user:password@`` for the code that must
    authenticate; nothing that answers a request may pass it."""
    url = effective()["network"].get("proxy_url")
    if not url:
        return None
    if with_credentials:
        auth = proxy_credentials()
        if auth:
            scheme, _, rest = url.partition("://")
            return f"{scheme}://{auth}@{rest}"
    return url


def bypasses_proxy(host: str, no_proxy: Optional[str]) -> bool:
    """Settings, Network, no-proxy list: comma-separated hosts, a leading dot or the bare domain covering its subdomains, `*` for all."""
    host = host.lower().rstrip(".")
    for entry in (no_proxy or "").split(","):
        entry = entry.strip().lower().lstrip(".")
        if entry and (entry == "*" or host == entry or host.endswith("." + entry)):
            return True
    return False


def network_handlers(url: str) -> List[Any]:
    """The ``urllib`` handlers Settings, Network asks for when ``url`` is fetched: the proxy (with its stored credentials) unless
    the host is on the no-proxy list, and the certificate file. Empty when neither is set, so the caller keeps the default opener
    and the environment's proxy variables apply as they always did."""
    import ssl
    import urllib.request

    network = effective()["network"]
    handlers: List[Any] = []
    proxy = proxy_url(with_credentials=True)
    if proxy:
        host = urlsplit(url).hostname or ""
        handlers.append(urllib.request.ProxyHandler({} if bypasses_proxy(host, network.get("no_proxy")) else {"http": proxy, "https": proxy}))
    ca_file = network.get("ca_file")
    if ca_file and Path(ca_file).is_file():
        handlers.append(urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile=str(ca_file))))
    return handlers


def network_environment() -> Dict[str, str]:
    """The standard variables Settings, Network asks for in the environment of a program that fetches things itself (uv, micromamba, git, curl):
    the proxy with its stored credentials (``HTTP_PROXY``, ``HTTPS_PROXY`` and their lower-case spellings, which curl reads first), the no-proxy
    list (``NO_PROXY``) and the certificate file (``SSL_CERT_FILE``, ``REQUESTS_CA_BUNDLE``, ``CURL_CA_BUNDLE``, ``GIT_SSL_CAINFO``). Empty when
    nothing is set, so a program keeps what the environment gave it. The password is in the address a child process is given, as every one of these
    programs reads it; no answer of the API and no log line carries this mapping."""
    network = effective()["network"]
    env: Dict[str, str] = {}
    proxy = proxy_url(with_credentials=True)
    if proxy:
        for name in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"):
            env[name] = proxy
        no_proxy = ",".join(entry.strip() for entry in str(network.get("no_proxy") or "").split(",") if entry.strip())
        if no_proxy:
            env["NO_PROXY"] = env["no_proxy"] = no_proxy
    ca_file = network.get("ca_file")
    if ca_file and Path(ca_file).is_file():
        for name in ("SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "GIT_SSL_CAINFO"):
            env[name] = str(ca_file)
    return env


def document(detected: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """The public SettingsDoc of API_CONTRACT 4.23. ``detected`` is the computer's detected GPUs and threads with their
    source (the API supplies it from the cached host detection; the store never detects anything itself)."""
    loaded = _load()
    doc = _effective(loaded.clean)
    doc["computer"]["detected"] = detected or {"gpus": [], "threads": os.cpu_count() or 1, "source": "os.cpu_count"}
    doc["storage"] = {"prefix": str(get_home()), "data_dir": str(get_data()), "cache_dir": str(get_cache()),
                      "upload_roots": list(doc["storage"].get("upload_roots") or [])}
    doc["network"]["github_token_set"] = secret("github_token") is not None
    doc["network"]["proxy_auth_set"] = proxy_credentials() is not None
    doc["privacy"]["sends"] = sends()
    doc["about"] = {"version": __version__, "licences_url": LICENCES_URL, "citations": _citations()}
    updated_at = _updated_at_of(loaded.raw)
    doc["updated_at"] = updated_at or _now_iso()
    doc["etag"] = etag_for(loaded.clean, updated_at)
    return doc


def current_etag() -> str:
    loaded = _load()
    return etag_for(loaded.clean, _updated_at_of(loaded.raw))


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
    try:                                                # CABS-flex is a component, not an engine: its paper and the two tools its models are rebuilt with
        from . import cabs
        out.extend({"engine": "cabs-flex", "text": f"{c['authors']}. {c['title']}. {c['journal']}. doi:{c['doi']}"} for c in [cabs.CITATION, *cabs.ALSO_CITE])
    except Exception:                                   # noqa: BLE001
        pass
    return out


class EtagMismatch(Exception):
    def __init__(self, current: str):
        super().__init__(current)
        self.current = current


def apply(patch: Dict[str, Any], *, if_match: Optional[str] = None,
          secrets: Optional[Dict[str, Optional[str]]] = None) -> Tuple[Dict[str, Any], Optional[str]]:
    """Merge ``patch`` into the stored settings and write the file. Returns ``(stored user document, lan_token)``;
    ``lan_token`` is set only when this call turned ``advanced.lan_access`` from off to on (shown once, SEC-1).
    ``secrets`` are written write-only (``None`` clears one). Raises ``EtagMismatch`` on a stale ``If-Match``.
    A setting in the file that fails its rule is dropped by the write; one this version does not know is kept."""
    with _lock:
        loaded = _load()
        raw = copy.deepcopy(loaded.raw)
        current = etag_for(loaded.clean, _updated_at_of(raw))
        if if_match is not None and normalise_etag(if_match) != current:
            raise EtagMismatch(current)
        legacy_auth = proxy_credentials() if not secret("proxy_auth") else None       # version 0.3.7 kept it in the address
        user = _clean(_user_part(raw), DEFAULTS, "", True, [])
        was_lan = _deep_merge(DEFAULTS, user)["advanced"]["lan_access"] is True
        user = merge_patch(user, patch)
        now_lan = _deep_merge(DEFAULTS, user)["advanced"]["lan_access"] is True
        kept_secrets = dict(_secrets_of(raw))
        for name, value in (secrets or {}).items():
            if name not in SECRET_NAMES:
                raise KeyError(name)
            if value:
                kept_secrets[name] = value
            else:
                kept_secrets.pop(name, None)
        if legacy_auth and "proxy_auth" not in (secrets or {}):
            kept_secrets["proxy_auth"] = legacy_auth
        if not (user.get("network") or {}).get("proxy_url"):
            kept_secrets.pop("proxy_auth", None)            # a password for no proxy is nothing to keep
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
        if loaded.state == "damaged":
            _keep_aside(settings_path())
        _write(doc)
        return user, lan_token


# ---- what other modules ask -------------------------------------------------------------------------------------------------------
def lan_access_enabled() -> bool:
    return effective()["advanced"]["lan_access"] is True


def lan_token() -> Optional[str]:
    """The persistent token another computer signs in with; None unless LAN access is on."""
    return secret("lan_token") if lan_access_enabled() else None


def work_offline() -> bool:
    return effective()["network"]["work_offline"] is True


def outbound_refusal(feature: str) -> Optional[str]:
    """Why ``feature`` (a feature of ``SENDS``) may not contact a host now: ``"work_offline"`` (it stops every one of them,
    UX_SPEC 7.4) or ``"switch"`` (the feature's own Privacy switch is off); None when it may."""
    doc = effective()
    if doc["network"]["work_offline"] is True:
        return "work_offline"
    if feature in SWITCHED and doc["privacy"][feature] is False:
        return "switch"
    return None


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
    _forget()
