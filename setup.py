"""Build hook stamping package provenance (`_build_info.json`) into wheel `build_lib` only."""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
from pathlib import Path

from setuptools import setup
from setuptools.command.build_py import build_py as _build_py


def _tree_sha256(pkg_dir: Path) -> str:
    h = hashlib.sha256()
    for path in sorted(pkg_dir.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(pkg_dir).as_posix()
        if "__pycache__/" in rel or rel.endswith(".pyc") or rel == "_build_info.json":
            continue
        h.update(rel.encode("utf-8"))
        h.update(b"\0")
        h.update(path.read_bytes())
        h.update(b"\0")
    return h.hexdigest()


class BuildPyWithProvenance(_build_py):
    def run(self) -> None:
        super().run()
        pkg_out = Path(self.build_lib) / "ligandry"
        if not pkg_out.is_dir():
            return
        root = Path(__file__).resolve().parent
        info: dict[str, object] = {
            "version": self.distribution.get_version(),
            "sha256": _tree_sha256(pkg_out),
        }
        if (root / ".git").exists():
            try:
                head = subprocess.run(
                    ["git", "-C", str(root), "rev-parse", "HEAD"],
                    capture_output=True, text=True, timeout=5, check=False,
                ).stdout.strip()
                changed = subprocess.run(
                    ["git", "-C", str(root), "status", "--porcelain", "--untracked-files=no"],
                    capture_output=True, text=True, timeout=5, check=False,
                ).stdout.strip()
                if re.fullmatch(r"[0-9a-f]{40}", head):
                    info["commit"] = head
                    info["dirty"] = bool(changed)
            except (OSError, subprocess.SubprocessError):
                pass
        (pkg_out / "_build_info.json").write_text(json.dumps(info, sort_keys=True) + "\n", encoding="utf-8")


setup(cmdclass={"build_py": BuildPyWithProvenance})
