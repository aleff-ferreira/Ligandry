"""Locate preparation tools inside the install prefix and run them with readable failures."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path
from typing import Dict, List, Optional, Tuple

# tool -> (installer component, env, executable)
TOOLS: Dict[str, Tuple[str, str, str]] = {
    "autogrid4": ("autogrid4", "autogrid4", "autogrid4"),
    "meeko-python": ("rdkit-meeko", "rdkit-meeko", "python"),
    "mk_prepare_receptor": ("rdkit-meeko", "rdkit-meeko", "mk_prepare_receptor.py"),
    "pdb2pqr": ("rdkit-meeko", "rdkit-meeko", "pdb2pqr"),
    "obabel": ("openbabel", "openbabel", "obabel"),
    "validity-python": ("pose-validity", "pose-validity", "python"),      # optional: RDKit + PoseBusters (pose-validity report)
    "cabs-python": ("cabs-flex", "cabs-flex-main", "python"),             # optional: CABS-flex 3 (protein flexibility, peptide models, peptide docking)
}
NO_SYSTEM_FALLBACK = ("meeko-python", "validity-python", "cabs-python")                   # a system `python` says nothing about RDKit


class PrepError(RuntimeError):
    """A preparation step failed; the message says what to do about it."""


def find_tool(prefix: Path, tool: str) -> Path:
    component, env, exe = TOOLS[tool]
    candidate = Path(prefix) / "envs" / env / "bin" / exe
    if candidate.exists():
        return candidate
    found = shutil.which(exe) if tool not in NO_SYSTEM_FALLBACK else None
    if found:
        return Path(found)
    raise PrepError(f"{tool} not found: install it with `ligandry install --with {component}`")


def run_tool(cmd: List[str], cwd: Optional[Path] = None, timeout: Optional[float] = None, log=None) -> str:
    """Run a command (argument list) and return its output; raise PrepError with the tail on failure."""
    if log:
        log("$ " + " ".join(str(c) for c in cmd))
    try:
        proc = subprocess.run([str(c) for c in cmd], cwd=cwd, capture_output=True, text=True, timeout=timeout,
                              stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise PrepError(f"{Path(str(cmd[0])).name} timed out after {timeout:.0f}s") from None
    except OSError as exc:
        raise PrepError(f"cannot run {cmd[0]}: {exc}") from None
    out = (proc.stdout or "") + (proc.stderr or "")
    if proc.returncode != 0:
        tail = "\n".join(out.strip().splitlines()[-12:])
        raise PrepError(f"{Path(str(cmd[0])).name} failed ({proc.returncode}):\n{tail}")
    return out
