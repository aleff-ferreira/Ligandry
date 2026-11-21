#!/usr/bin/env python3
"""Build a self-contained single-file POSIX installer (`ligandry-installer.sh`).

Embeds a verified, compiled `ligandry-X.Y.Z-py3-none-any.whl` directly inside `install.sh` as a
POSIX heredoc function (`write_embedded_wheel`) plus its SHA-256 digest (`EMBEDDED_WHEEL_SHA256`).

Why this makes installation dramatically easier:
- Works in 1 command from a browser download (`sh ligandry-installer.sh`), even when the GitHub
  repository is Private (where unauthenticated `curl` against `raw.githubusercontent.com` or
  `/releases/download/...` returns HTTP 404).
- Works both as a file on disk (`sh ligandry-installer.sh`) and when streamed over a pipe
  (`gh release download -R aleff-ferreira/Ligandry -p ligandry-installer.sh -O - | sh` or
  `curl -fsSL .../ligandry-installer.sh | sh`) without touching `$0` or corrupting stdin.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOOK_MARKER = 'EMBEDDED_WHEEL_SHA256=""\n# __LIGANDRY_EMBEDDED_WHEEL_HOOK__'


def verify_built_wheel(wheel_path: Path) -> bytes:
    """Ensure the wheel exists, embeds the compiled web UI (never the placeholder), and excludes `_testing`."""
    if not wheel_path.is_file():
        raise RuntimeError(f"Wheel file does not exist: {wheel_path}")
    raw = wheel_path.read_bytes()
    with zipfile.ZipFile(wheel_path, "r") as zf:
        names = set(zf.namelist())
        if "ligandry/web/index.html" not in names:
            raise RuntimeError(f"{wheel_path.name} is missing ligandry/web/index.html")
        html = zf.read("ligandry/web/index.html").decode("utf-8", errors="replace")
        if 'name="ligandry-placeholder"' in html:
            raise RuntimeError(f"{wheel_path.name} contains the unbuilt web placeholder")
        if not any(n.startswith("ligandry/components/") and n.endswith(".toml") for n in names):
            raise RuntimeError(f"{wheel_path.name} is missing component manifests")
        if not any(n.startswith("ligandry/messages/") and n.endswith(".json") for n in names):
            raise RuntimeError(f"{wheel_path.name} is missing message catalogues")
        if any("_testing" in n for n in names):
            raise RuntimeError(f"{wheel_path.name} must never ship ligandry._testing")
    return raw


def build_self_contained_installer(install_sh_path: Path, wheel_path: Path, output_path: Path) -> str:
    """Embed `wheel_path` into `install_sh_path`, write `output_path` + `.sha256`, and return installer SHA-256."""
    template = install_sh_path.read_text(encoding="utf-8").replace("\r\n", "\n")
    if HOOK_MARKER not in template:
        raise RuntimeError(f"Could not find {HOOK_MARKER!r} in {install_sh_path}")

    wheel_bytes = verify_built_wheel(wheel_path)
    wheel_sha256 = hashlib.sha256(wheel_bytes).hexdigest()
    b64_payload = base64.encodebytes(wheel_bytes).decode("ascii").rstrip("\n")

    replacement = (
        f'EMBEDDED_WHEEL_SHA256="{wheel_sha256}"\n'
        "write_embedded_wheel() {\n"
        "  \"$1\" -c 'import base64, sys; open(sys.argv[1], \"wb\").write(base64.b64decode(sys.stdin.buffer.read()))'"
        ' "$2" <<\'__LIGANDRY_WHEEL_EOF__\'\n'
        f"{b64_payload}\n"
        "__LIGANDRY_WHEEL_EOF__\n"
        "}"
    )
    rendered = template.replace(HOOK_MARKER, replacement, 1)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(rendered.encode("utf-8"))
    output_path.chmod(0o755)

    # Syntax-check with POSIX /bin/sh to guarantee dash/sh compatibility.
    subprocess.run(["sh", "-n", str(output_path)], check=True)

    installer_sha256 = hashlib.sha256(output_path.read_bytes()).hexdigest()
    sha_sidecar = Path(f"{output_path}.sha256")
    sha_sidecar.write_text(f"{installer_sha256}  {output_path.name}\n", encoding="utf-8")
    return installer_sha256


def main() -> int:
    parser = argparse.ArgumentParser(description="Build self-contained ligandry-installer.sh from install.sh + wheel.")
    parser.add_argument("--install-sh", type=Path, default=ROOT / "install.sh", help="Path to install.sh template")
    parser.add_argument("--wheel", type=Path, required=True, help="Path to built ligandry-*-py3-none-any.whl")
    parser.add_argument("--output", type=Path, default=ROOT / "dist" / "ligandry-installer.sh", help="Output .sh path")
    args = parser.parse_args()

    try:
        digest = build_self_contained_installer(args.install_sh, args.wheel, args.output)
    except Exception as exc:  # noqa: BLE001
        print(f"build_installer: error: {exc}", file=sys.stderr)
        return 1

    size_kb = args.output.stat().st_size / 1024.0
    print(f"Built {args.output} ({size_kb:.1f} KB, sha256={digest})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
