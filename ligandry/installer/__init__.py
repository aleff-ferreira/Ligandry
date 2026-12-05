"""Install runner. Executes component install steps into a user-owned prefix (no root needed, ever).

Public surface (the CLI, the API and the tests import from here):
  Prefix, get_home, get_data_home, DEFAULT_PREFIX      where things live (state.py)
  InstallError                                          the one failure type with a stable code (errors.py)
  install, uninstall, Installer, VERIFIERS              the job and its plain wrappers (engine.py)
  run_step, step_applies, component_paths, STEP_TYPES   step execution (steps.py)
  ensure_uv, ensure_micromamba, Downloader              downloads and bootstrap (download.py)
  build_plan, plan_hash, selection_ids, lock_document   the dry run (plan.py)
  TerminalRenderer, plain_line, ndjson, exit_code       the terminal face (render.py)
"""

from __future__ import annotations

from .download import Downloader, ensure_micromamba, ensure_uv
from .engine import VERIFIERS, Installer, install, redact, removal_preview, uninstall, verify_component
from .errors import InstallError
from .plan import (as_range, build_plan, equivalent_command, lock_document, lock_toml, normalise_selection, plan_hash, selection_ids, variant_of,
                   with_ranges)
from .render import TerminalRenderer, exit_code, ndjson, plain_line, plan_text
from .state import (DEFAULT_PREFIX, Prefix, absolute_path, contract_fingerprint, fingerprint_changes, follow_journal, get_data_home, get_home,
                    host_fingerprint, read_controls, read_journal, rebuild_reason, summarize_journal, unique_install_id, write_control)
from .steps import STEP_TYPES, component_paths, run_step, step_applies, step_signature, subprocess_env

__all__ = [
    "DEFAULT_PREFIX", "Downloader", "InstallError", "Installer", "Prefix", "STEP_TYPES", "TerminalRenderer", "VERIFIERS",
    "absolute_path", "as_range", "build_plan", "component_paths", "contract_fingerprint", "ensure_micromamba", "ensure_uv", "equivalent_command", "exit_code",
    "fingerprint_changes", "follow_journal", "get_data_home", "get_home", "host_fingerprint", "install", "lock_document", "lock_toml",
    "ndjson", "normalise_selection", "plain_line", "plan_hash", "plan_text", "read_controls", "read_journal", "rebuild_reason", "redact",
    "removal_preview", "run_step", "selection_ids", "step_applies", "step_signature", "subprocess_env", "summarize_journal",
    "uninstall", "unique_install_id", "variant_of", "verify_component", "with_ranges", "write_control",
]
