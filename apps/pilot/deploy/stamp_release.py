"""Write a verified source stamp for a clean, revision-named release before starting any stations."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def stamp(root: Path, revision: str) -> str:
    """Only the deployment user runs Git. Each station can read the package and verify its digest."""
    if not re.fullmatch(r"[0-9a-f]{40}", revision) or root.resolve().name != revision:
        raise ValueError("Expected a release folder named after the full commit")

    def git(*args):
        return subprocess.check_output(["git", "-C", str(root), *args], timeout=30)

    if git("rev-parse", "HEAD").decode().strip() != revision or git("status", "--porcelain", "--untracked-files=no"):
        raise ValueError("Release HEAD or tracked files differ from the requested commit")
    pkg = root / "ligandry"
    if not pkg.is_dir() or pkg.is_symlink():
        raise ValueError("Expected a package folder in this release")
    expected = {}
    for row in git("ls-tree", "-rz", revision, "--", "ligandry/").split(b"\0"):
        if not row:
            continue
        desc, name = row.split(b"\t", 1)
        mode, kind, sha = desc.split()
        if mode not in (b"100644", b"100755") or kind != b"blob":
            raise ValueError("Expected ordinary package files")
        expected[os.fsdecode(name)] = sha.decode()
    # Include ignored files in this comparison. A previous build can leave modules or assets behind.
    actual = {}
    for path in pkg.rglob("*"):
        if path.is_symlink():
            raise ValueError("Unexpected link inside the release package")
        if not path.is_file() or "__pycache__" in path.parts or path.suffix == ".pyc" or path == pkg / "_build_info.json":
            continue
        content = path.read_bytes()
        header = f"blob {len(content)}\0".encode()
        actual[path.relative_to(root).as_posix()] = hashlib.sha1(header + content, usedforsecurity=False).hexdigest()
    if not expected or expected != actual:
        raise ValueError("Packaged files do not match the release commit")

    from ligandry import __version__
    from ligandry.record import _package_tree_sha256

    digest = _package_tree_sha256(pkg)
    if not digest:
        raise ValueError("Empty package")
    info = {"kind": "hosted-source", "commit": revision, "version": __version__, "sha256": digest}
    with tempfile.NamedTemporaryFile(dir=pkg, mode="w", delete=False) as fh:
        json.dump(info, fh, sort_keys=True)
        fh.write("\n")
    os.replace(fh.name, pkg / "_build_info.json")
    return digest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("revision", help="full Git commit from the deployment manifest")
    args = parser.parse_args()
    sys.path.insert(0, str(ROOT))
    print(stamp(ROOT, args.revision))
