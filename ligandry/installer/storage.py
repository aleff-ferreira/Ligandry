"""Storage: what takes the space, what Ligandry may clean, and the sandboxed file chooser (API_CONTRACT 4.13; UX_SPEC I-9, I-11, SEC-8).

Only caches Ligandry created are ever removed: the download cache and the tool caches inside the prefix, old install
logs, scoring maps unused for a while. Other programs' caches (uv, pip, conda outside the prefix) are listed for
information and never touched. The chooser browses only inside roots the settings list; `..`, absolute paths and
symlinks that leave a root are refused.
"""

from __future__ import annotations

import os
import shutil
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..paths import get_data
from ..system import display_path
from .state import Prefix, now_iso

MAPS_UNUSED_DAYS = 30
TOOL_CACHES = ("uv", "conda", "hf", "pip")


def dir_bytes(path: Path) -> int:
    total = 0
    try:
        for root, _dirs, files in os.walk(path):
            for name in files:
                try:
                    total += os.lstat(os.path.join(root, name)).st_size
                except OSError:
                    continue
    except OSError:
        pass
    return total


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _free(path: Path) -> Dict[str, int]:
    probe = path
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    try:
        usage = shutil.disk_usage(probe)
        return {"free": usage.free, "total": usage.total}
    except OSError:
        return {"free": 0, "total": 0}


def grids_dir(prefix: Prefix, data: Path) -> Path:
    legacy = prefix.cache_dir / "grids"
    return legacy if legacy.exists() else data / "cache" / "grids"


def _unused_maps(path: Path, days: int = MAPS_UNUSED_DAYS) -> List[Path]:
    cutoff = time.time() - days * 86400
    out = []
    if not path.is_dir():
        return out
    for entry in path.iterdir():
        try:
            if entry.is_dir() and entry.stat().st_mtime < cutoff:
                out.append(entry)
        except OSError:
            continue
    return out


def _install_logs(prefix: Prefix, keep: Optional[str] = None) -> List[Path]:
    if not prefix.logs_dir.is_dir():
        return []
    return [p for p in prefix.logs_dir.glob("install-*.log") if keep is None or p.name != f"install-{keep}.log"]


def actions_for(prefix: Prefix, data: Path, running_install: Optional[str] = None, running_screens: bool = False) -> Dict[str, dict]:
    """Every clean action with what it removes: id -> {label, category, paths, frees_bytes, what}.

    What something running is using is not offered (F126): while an installation runs or is paused its resumable `.part` downloads and
    the tool caches it works from stay (and its own log), and while a screen runs the scoring maps stay."""
    actions: Dict[str, dict] = {}
    downloads = prefix.downloads_dir
    if downloads.is_dir() and not running_install:
        actions["caches.downloads"] = {"label": "Clear Ligandry's own download cache", "category": "caches", "paths": [downloads],
                                       "frees_bytes": dir_bytes(downloads), "what": "downloaded files kept for faster reinstalls"}
    tools = [prefix.cache_dir / t for t in TOOL_CACHES if (prefix.cache_dir / t).is_dir()]
    if tools and not running_install:
        actions["caches.tools"] = {"label": "Clear the package tool caches inside the install folder", "category": "caches", "paths": tools,
                                   "frees_bytes": sum(dir_bytes(t) for t in tools), "what": "uv, conda and model caches Ligandry made"}
    logs = _install_logs(prefix, running_install)
    if logs:
        actions["logs.install"] = {"label": "Remove old install logs", "category": "logs", "paths": logs, "frees_bytes": sum(p.stat().st_size for p in logs if p.exists()),
                                   "what": "install logs of finished installs"}
    maps = _unused_maps(grids_dir(prefix, data)) if not running_screens else []
    if maps:
        actions["maps.unused"] = {"label": f"Remove scoring maps unused for {MAPS_UNUSED_DAYS} days", "category": "maps", "paths": maps,
                                  "frees_bytes": sum(dir_bytes(m) for m in maps), "what": f"map caches not used for {MAPS_UNUSED_DAYS} days (rebuilt when needed)"}
    return actions


def storage_doc(prefix: Prefix, data: Optional[Path] = None, running_install: Optional[str] = None, running_screens: bool = False) -> dict:
    """`GET /api/storage`: categories with bytes and actions, other programs' caches (information only), free space."""
    data = data or get_data()
    actions = actions_for(prefix, data, running_install, running_screens)

    def action_rows(category: str) -> List[dict]:
        return [{"id": aid, "label": a["label"], "frees_bytes": a["frees_bytes"], "preview_url": f"/api/storage/clean?preview=1&actions={aid}"}
                for aid, a in actions.items() if a["category"] == category]

    software = [prefix.root / name for name in ("components", "envs", "bin", "mamba")]
    categories = [
        {"id": "software", "bytes": sum(dir_bytes(p) for p in software), "path": display_path(prefix.root), "actions": []},
        {"id": "caches", "bytes": dir_bytes(prefix.cache_dir) - (dir_bytes(prefix.cache_dir / "grids") if (prefix.cache_dir / "grids").exists() else 0),
         "path": display_path(prefix.cache_dir), "actions": action_rows("caches")},
        {"id": "maps", "bytes": dir_bytes(grids_dir(prefix, data)), "path": display_path(grids_dir(prefix, data)), "actions": action_rows("maps")},
        {"id": "molecule_sets", "bytes": dir_bytes(data / "libraries"), "path": display_path(data / "libraries"), "actions": []},
        {"id": "targets", "bytes": dir_bytes(data / "targets"), "path": display_path(data / "targets"), "actions": []},
        {"id": "screens", "bytes": dir_bytes(data / "runs"), "path": display_path(data / "runs"), "actions": []},
        {"id": "logs", "bytes": dir_bytes(prefix.logs_dir) + (dir_bytes(data / "logs") if data != prefix.root else 0), "path": display_path(prefix.logs_dir),
         "actions": action_rows("logs")},
        {"id": "exports", "bytes": dir_bytes(data / "exports"), "path": display_path(data / "exports"), "actions": []},
    ]
    home = Path.home()
    others = []
    for tool, path in (("uv", Path(os.environ.get("UV_CACHE_DIR") or home / ".cache" / "uv")), ("pip", home / ".cache" / "pip"),
                       ("conda", Path(os.environ.get("CONDA_PKGS_DIRS") or home / ".conda" / "pkgs"))):
        try:
            inside = path.resolve().is_relative_to(prefix.root.resolve())
        except (OSError, ValueError):
            inside = False
        if path.is_dir() and not inside:
            others.append({"tool": tool, "path": display_path(path), "bytes": dir_bytes(path), "note": "not Ligandry's; shown for information only"})
    usage = _free(data)
    return {"categories": categories, "other_caches": others, "free_bytes": usage["free"], "total_bytes": usage["total"],
            "data_dir": display_path(data), "prefix": display_path(prefix.root), "sampled_at": now_iso()}


def clean_preview(prefix: Prefix, action_ids: List[str], data: Optional[Path] = None, running_install: Optional[str] = None,
                  running_screens: bool = False) -> dict:
    data = data or get_data()
    actions = actions_for(prefix, data, running_install, running_screens)
    unknown = [a for a in action_ids if a not in actions]
    if unknown:
        everything = actions_for(prefix, data)
        held = [a for a in unknown if a in everything]                 # a real action that something running is using, not a typo
        if held:
            why = "an installation runs" if running_install and everything[held[0]]["category"] != "maps" else "a screen runs"
            raise KeyError(f"storage action(s) {', '.join(held)} cannot be used while {why}: what it removes is in use")
        raise KeyError(f"unknown storage action(s): {', '.join(unknown)} (known: {', '.join(sorted(actions)) or 'none right now'})")
    removes = []
    for aid in action_ids:
        for path in actions[aid]["paths"]:
            removes.append({"path": display_path(path), "bytes": dir_bytes(path) if path.is_dir() else (path.stat().st_size if path.exists() else 0),
                            "what": actions[aid]["what"]})
    return {"removes": removes, "frees_bytes": sum(r["bytes"] for r in removes)}


def clean_apply(prefix: Prefix, action_ids: List[str], data: Optional[Path] = None, running_install: Optional[str] = None,
                progress=None, running_screens: bool = False) -> dict:
    actions = actions_for(prefix, data or get_data(), running_install, running_screens)     # what became busy since the preview is skipped
    removed: List[dict] = []
    todo = [(aid, p) for aid in action_ids if aid in actions for p in actions[aid]["paths"]]
    for n, (aid, path) in enumerate(todo):
        size = dir_bytes(path) if path.is_dir() else (path.stat().st_size if path.exists() else 0)
        if path.is_dir():
            shutil.rmtree(path, ignore_errors=True)
        else:
            try:
                path.unlink()
            except OSError:
                pass
        removed.append({"path": display_path(path), "bytes": size, "what": actions[aid]["what"]})
        if progress:
            progress(n + 1, len(todo))
    return {"removed": removed, "freed_bytes": sum(r["bytes"] for r in removed)}


# ---- the sandboxed chooser (SEC-8) -------------------------------------------------------------------------------------------
def default_roots(data: Optional[Path] = None) -> List[dict]:
    data = data or get_data()
    roots = [{"id": "home", "path": str(Path.home()), "label": "Your home folder"}, {"id": "data", "path": str(data), "label": "Ligandry's data folder"}]
    extra = os.environ.get("LIGANDRY_UPLOAD_ROOTS", "")
    for n, raw in enumerate(p for p in extra.split(os.pathsep) if p.strip()):
        roots.append({"id": f"extra{n + 1}", "path": str(Path(raw).expanduser()), "label": display_path(Path(raw).expanduser())})
    return roots


# What Ligandry keeps in its data folder for itself: settings.json holds the GitHub and LAN tokens, sessions.json the live session ids,
# server.json the control key of the launcher, ligandry.db the screens' records; the folders are its logs and working space. The person's own
# work (molecule sets, targets, screens, exports) is in the other folders, and files they put there themselves stay choosable.
INTERNAL_DATA_FILES = ("settings.json", "sessions.json", "server.json", "ligandry.db", "ligandry.db-wal", "ligandry.db-shm", "ligandry.db-journal")
INTERNAL_DATA_DIRS = ("logs", "doctor", "tmp", "web", "cache")


def keeps_for_itself(target: Path) -> bool:
    """Whether `target` is one of those, whichever root reached it and through whatever link: the chooser would read it or list it (F270)."""
    try:
        parts = target.resolve().relative_to(get_data().resolve()).parts
    except (OSError, ValueError):
        return False
    if not parts:
        return False                                                  # the data folder itself is a place to look in
    return parts[0].startswith(".") or parts[0] in INTERNAL_DATA_DIRS or (len(parts) == 1 and parts[0] in INTERNAL_DATA_FILES)


def resolve_inside(roots: List[dict], root_id: str, rel: str) -> Path:
    """The real path of `rel` inside root `root_id`; raises ValueError for anything that leaves the root or that Ligandry keeps for itself."""
    root = next((r for r in roots if r["id"] == root_id), None)
    if root is None:
        raise ValueError(f"unknown root '{root_id}'")
    if rel.startswith("/") or rel.startswith("~") or ".." in Path(rel).parts:
        raise ValueError("only paths inside the chosen folder can be browsed")
    base = Path(root["path"]).resolve()
    target = (base / rel).resolve() if rel else base
    if target != base and base not in target.parents:
        raise ValueError("only paths inside the chosen folder can be browsed")
    if keeps_for_itself(target):
        raise ValueError("only your own files can be chosen: this one is something Ligandry keeps for itself")
    return target


def browse(roots: List[dict], root_id: str, rel: str = "") -> dict:
    target = resolve_inside(roots, root_id, rel)
    entries = []
    if target.is_dir():
        for entry in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
            if entry.name.startswith(".") or keeps_for_itself(entry):
                continue
            try:
                st = entry.stat()
            except OSError:
                continue
            entries.append({"name": entry.name, "kind": "dir" if entry.is_dir() else "file", "bytes": 0 if entry.is_dir() else st.st_size,
                            "modified_at": _iso(st.st_mtime)})
    return {"roots": [{"id": r["id"], "path": display_path(Path(r["path"])), "label": r["label"]} for r in roots], "entries": entries}
