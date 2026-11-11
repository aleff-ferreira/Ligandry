#!/usr/bin/env python3
"""Enforce single-version parity across all release-bearing files in Ligandry.

Usage:
    python3 scripts/check_version.py                # verify all 6 files declare the same version
    python3 scripts/check_version.py --tag v0.1.0   # also assert git tag matches the version
    python3 scripts/check_version.py --set 0.2.0    # atomically update all 6 canonical version files
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Callable, Dict, Tuple

ROOT = Path(__file__).resolve().parent.parent
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:[-.]?(?:a|alpha|b|beta|rc|dev)\d*)?$")


def _regex_file(rel: str, pattern: str, repl_fmt: str) -> Tuple[Callable[[], str], Callable[[str], None]]:
    path = ROOT / rel
    rx = re.compile(pattern, re.MULTILINE)

    def read() -> str:
        text = path.read_text(encoding="utf-8")
        m = rx.search(text)
        if not m:
            raise RuntimeError(f"Could not find version pattern in {rel}")
        return m.group(1)

    def write(new_version: str) -> None:
        text = path.read_text(encoding="utf-8")
        updated, count = rx.subn(repl_fmt.format(version=new_version), text, count=1)
        if count != 1:
            raise RuntimeError(f"Expected 1 version match in {rel}, replaced {count}")
        path.write_text(updated, encoding="utf-8")

    return read, write


def _json_file(rel: str) -> Tuple[Callable[[], str], Callable[[str], None]]:
    path = ROOT / rel

    def read() -> str:
        data = json.loads(path.read_text(encoding="utf-8"))
        return str(data["version"])

    def write(new_version: str) -> None:
        text = path.read_text(encoding="utf-8")
        updated, count = re.subn(
            r'("version"\s*:\s*")([^"]+)(")',
            rf"\g<1>{new_version}\g<3>",
            text,
            count=1,
        )
        if count != 1:
            raise RuntimeError(f"Could not update version in {rel}")
        path.write_text(updated, encoding="utf-8")

    return read, write


TARGETS: Dict[str, Tuple[Callable[[], str], Callable[[str], None]]] = {
    "ligandry/__init__.py": _regex_file(
        "ligandry/__init__.py",
        r'^__version__\s*=\s*"([^"]+)"',
        '__version__ = "{version}"',
    ),
    "pyproject.toml": _regex_file(
        "pyproject.toml",
        r'^version\s*=\s*"([^"]+)"',
        'version = "{version}"',
    ),
    "ligandry/components/core.toml": _regex_file(
        "ligandry/components/core.toml",
        r'^version\s*=\s*"([^"]+)"',
        'version = "{version}"',
    ),
    "install.sh": _regex_file(
        "install.sh",
        r'^LIGANDRY_VERSION="([^"]+)"',
        'LIGANDRY_VERSION="{version}"',
    ),
    "CITATION.cff": _regex_file(
        "CITATION.cff",
        r"^version:\s*([^\s#]+)",
        "version: {version}",
    ),
    "apps/web/package.json": _json_file("apps/web/package.json"),
}


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify or bump canonical Ligandry release version.")
    parser.add_argument("--tag", help="Assert that a git tag (e.g. v0.1.0) matches the canonical version.")
    parser.add_argument("--set", dest="set_version", metavar="X.Y.Z", help="Update all canonical files to X.Y.Z.")
    args = parser.parse_args()

    if args.set_version:
        ver = args.set_version.strip()
        if ver.startswith("v"):
            ver = ver[1:]
        if not SEMVER_RE.match(ver):
            print(f"error: '{ver}' is not a valid semantic version (expected X.Y.Z)", file=sys.stderr)
            return 2
        for rel, (_, writer) in TARGETS.items():
            writer(ver)
        print(f"Updated {len(TARGETS)} files to version {ver}")

    found: Dict[str, str] = {}
    for rel, (reader, _) in TARGETS.items():
        found[rel] = reader()

    unique = sorted(set(found.values()))
    if len(unique) != 1:
        print("error: version mismatch across canonical files:", file=sys.stderr)
        for rel, ver in found.items():
            print(f"  {rel:<32} -> {ver}", file=sys.stderr)
        return 1

    canonical = unique[0]
    if not SEMVER_RE.match(canonical):
        print(f"error: canonical version '{canonical}' is not valid semver", file=sys.stderr)
        return 1

    if args.tag:
        raw_tag = args.tag.strip()
        if raw_tag.startswith("refs/tags/"):
            raw_tag = raw_tag[len("refs/tags/"):]
        expected_tag = f"v{canonical}"
        if raw_tag != expected_tag:
            print(
                f"error: tag '{raw_tag}' does not match canonical package version '{canonical}' (expected '{expected_tag}')",
                file=sys.stderr,
            )
            return 1

    print(f"check_version: ok ({canonical} across {len(TARGETS)} files{f', tag v{canonical}' if args.tag else ''})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
