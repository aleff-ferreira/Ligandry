"""Where Ligandry keeps things (UX_SPEC 3.14, owner decision OD6).

Two folders, resolved at call time so tests and the API honour environment changes:

* the software prefix, ``LIGANDRY_HOME`` (default ``~/.ligandry``): engines, environments and the caches the
  installer made;
* the data folder, ``LIGANDRY_DATA`` (default ``$XDG_DATA_HOME/ligandry``, that is ``~/.local/share/ligandry``):
  screens, molecule sets, targets, drafts, the map cache, settings and the running server's registration.

Repair, update and uninstall work on the prefix and never touch the data folder, which is why the two are separate.
"""

from __future__ import annotations

import os
from pathlib import Path


def get_home() -> Path:
    """The software prefix. The same rule as ``ligandry.installer.get_home``, kept here so leaf modules need not
    import the installer."""
    return Path(os.environ.get("LIGANDRY_HOME") or Path.home() / ".ligandry").expanduser()


def get_data() -> Path:
    """The data folder. Created on first use by whoever writes into it, never by reading."""
    explicit = os.environ.get("LIGANDRY_DATA")
    if explicit:
        return Path(explicit).expanduser()
    xdg = os.environ.get("XDG_DATA_HOME")
    base = Path(xdg).expanduser() if xdg else Path.home() / ".local" / "share"
    return base / "ligandry"
