"""SEC-8: a file named by its path on this computer (UX_SPEC 3.5; API_CONTRACT 1.1).

The interface never sends a server path: files are uploaded, or chosen in the sandboxed folder chooser
(`GET /api/storage/browse`, `POST /api/storage/pick`). The first API, the CLI and the tests named files by path, and
that door stays open until Settings, Advanced turns `allow_server_paths` off (the default stays on until the chooser has
shipped everywhere). Every route that reads a file by a path the caller names asks here first and answers
403 `E_SERVER_PATHS_OFF` when the setting is off, before anything is read or stored.

Routes that read a path today: `POST /api/libraries/paths`, the drafts (`target.path`, `molecules.ligands[].path`) and
`POST /api/plan` (which reads them), and the legacy body of `POST /api/runs` (runs.py, which has its own check).
"""

from __future__ import annotations

import os
from typing import Any, List, Optional

from .errors import Fix, LigandryError

CODE = "E_SERVER_PATHS_OFF"


def allowed() -> bool:
    """Settings, Advanced, `allow_server_paths`. Unreadable settings leave the default, which is on."""
    if os.environ.get("LIGANDRY_HOSTED") == "1":
        return False
    try:
        from .. import settings
        return bool(settings.allow_server_paths())
    except Exception:                                                     # noqa: BLE001  the defaults stand
        return True


def refusal(what: str, *, where: Optional[List[str]] = None, to: str = "molecules") -> LigandryError:
    """403 `E_SERVER_PATHS_OFF`: `what` is the thing refused ('a molecule set from a path'), `where` the fields that named a path."""
    cause = "Settings, Advanced: allow_server_paths is off."
    if where:
        cause += " Paths were given in " + ", ".join(where[:5]) + (f" and {len(where) - 5} more" if len(where) > 5 else "") + "."
    return LigandryError(403, CODE, "Server paths are not accepted.", cause=cause, effect=f"Nothing was added: {what} was not read.",
                         fixes=[Fix(id="upload", label="Upload the file instead", kind="navigate", to=to)])


def require(what: str, *, to: str = "molecules") -> None:
    if not allowed():
        raise refusal(what, to=to)


def paths_in_draft(draft: Any) -> List[str]:
    """The fields of a draft that name a file on this computer, written as the interface would address them."""
    found: List[str] = []
    target = getattr(draft, "target", None)
    if target is not None and getattr(target, "path", None):
        found.append("target.path")
    molecules = getattr(draft, "molecules", None)
    for index, ligand in enumerate(getattr(molecules, "ligands", None) or []):
        if getattr(ligand, "path", None):
            found.append(f"molecules.ligands[{index}].path")
    for index, engine in enumerate(getattr(draft, "engines", []) or []):
        if engine.use and engine.params.get("maps_fld"):
            found.append(f"engines[{index}].params.maps_fld")
    return found


def require_for_draft(draft: Any) -> None:
    """A draft (stored or inline) may not carry a server path while the setting is off: the plan would read the file."""
    if allowed():
        return
    found = paths_in_draft(draft)
    if found:
        raise refusal("the files named by path", where=found, to="target" if found[0] == "target.path" else "molecules")
