"""Where Ligandry keeps things (UX_SPEC 3.14, owner decision OD6; API_CONTRACT 1.9).

Two folders, resolved at call time so tests and the API honour environment changes:

* the software prefix, ``LIGANDRY_HOME`` (default ``~/.ligandry``): engines, environments and the caches the
  installer made;
* the data folder, ``LIGANDRY_DATA``: screens, molecule sets, targets, drafts, the map cache, settings, sessions and
  the running server's registration. Its default is the prefix when the prefix already holds data (an install made
  before the two were separated: ``ligandry.db``, ``libraries/`` or ``runs/`` exist there, state S39), otherwise
  ``$XDG_DATA_HOME/ligandry``, that is ``~/.local/share/ligandry``.

Repair, update and uninstall work on the prefix and never touch the data folder, which is why the two are separate.
Files that hold a secret (the server registration with its control key, sessions, settings with a token) are written
with ``write_private_json``: mode 0600, atomic, never half-written.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

DATA_MARKERS = ("ligandry.db", "libraries", "runs")


def get_home() -> Path:
    """The software prefix. The same rule as ``ligandry.installer.get_home``, kept here so leaf modules need not
    import the installer."""
    return Path(os.environ.get("LIGANDRY_HOME") or Path.home() / ".ligandry").expanduser()


def prefix_holds_data(prefix: Path) -> bool:
    """An install from before the data folder existed keeps its screens in the prefix (contract 1.9)."""
    return any((prefix / marker).exists() for marker in DATA_MARKERS)


def get_data() -> Path:
    """The data folder. Created on first use by whoever writes into it, never by reading."""
    explicit = os.environ.get("LIGANDRY_DATA")
    if explicit:
        return Path(explicit).expanduser()
    prefix = get_home()
    if prefix_holds_data(prefix):
        return prefix
    xdg = os.environ.get("XDG_DATA_HOME")
    base = Path(xdg).expanduser() if xdg else Path.home() / ".local" / "share"
    return base / "ligandry"


get_data_dir = get_data            # the contract's name (1.9)


def get_cache() -> Path:
    """Caches the installer and the tools make (uv, downloads, maps): under the prefix, safe to clear."""
    return get_home() / "cache"


def write_private_json(path: Path, doc: Any) -> None:
    """Write ``doc`` as JSON readable by this user only: a temporary file with mode 0600, fsync, then rename, so a
    crash never leaves a half-written or world-readable file. An existing file keeps its content until the rename."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, indent=2, sort_keys=True)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def read_private_json(path: Path) -> Any:
    """The parsed file, or None when it is absent or unreadable (a damaged file is treated as absent, never trusted)."""
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
