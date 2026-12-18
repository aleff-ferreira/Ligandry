"""Capability flags (UX_SPEC 11.5 and A.3): what this server can do, as booleans in ``GET /api/system``.

Every flag starts False. The module that implements a feature enables its flag when it is imported, so the
interface only ever offers what is wired: a false flag renders a control disabled with a reason, never a hidden
control and never a fake one. ``fixed_shape_mode`` stays False until the audit worker ships (FX-2).
"""

from __future__ import annotations

from typing import Callable, Dict

FLAG_NAMES = (
    "session_token", "plan_api", "install_api", "samples", "receptor_upload", "receptor_keep_hetero", "receptor_flex",
    "box_suggest", "box_drag", "pocket_scan", "redock_check", "depictions", "csv_gz_intake", "flex_audit",
    "streaming_audit", "bond_freeze", "fixed_shape_mode", "limits_probe", "engine_progress_per_ligand",
    "stop_keeps_partial", "replicate_runs", "typed_contacts", "pose_serving", "receipts", "consensus_custom",
    "export_jobs", "offline_bundle", "remote_backends", "pose_validity", "cabs_flex", "cabs_peptide", "cabs_dock",
)
_FLAGS: Dict[str, bool] = {name: False for name in FLAG_NAMES}
_PROBES: Dict[str, Callable[[], bool]] = {}


def _known(name: str) -> str:
    if name not in _FLAGS:          # the list is the contract: the interface has a `Why?` text for each flag
        raise KeyError(f"unknown capability flag '{name}' (the flags are listed in UX_SPEC 11.5)")
    return name


def enable(*names: str) -> None:
    """Called at import time by the module that implements the feature."""
    for name in names:
        _FLAGS[_known(name)] = True


def disable(*names: str) -> None:
    for name in names:
        _FLAGS[_known(name)] = False


def enable_when(name: str, probe: Callable[[], bool]) -> None:
    """A flag that follows the machine instead of the code: `probe` is asked on every read (an optional component that is
    installed while the server runs shows up without a restart). A probe that raises means False."""
    _PROBES[_known(name)] = probe


def flags() -> Dict[str, bool]:
    out = dict(_FLAGS)
    for name, probe in _PROBES.items():
        try:
            out[name] = bool(probe())
        except Exception:                        # noqa: BLE001  a broken probe must not break /api/system
            out[name] = False
    return out
