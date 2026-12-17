"""Build a reproducible worker release from code, public key and installed digests."""
import argparse
import hashlib
import json
import os
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PILOT = ROOT / "apps/pilot"
GROUPS = {"native": ["autodock-gpu", "gnina", "vina-gpu"], "boltz2": ["boltz2"],
          "dynamicbind": ["dynamicbind"], "cellgemma": ["cellgemma"]}
FILES = {
    **{f"compute_pool/{name}.py": PILOT / f"compute_pool/{name}.py"
       for name in ("__init__", "wire", "contract", "inventory", "node", "sandbox")},
    "code/probe.py": PILOT / "compute_pool/probe.py",
    **{"code/" + name: ROOT / "ligandry" / name for name in (
        "cellgemma.py", "reference/cellgemma_files.json", "engines/dynamicbind_worker.py", "engines/cellgemma_worker.py"
    )},
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--name", required=True)
    parser.add_argument("--base", type=Path, required=True)
    parser.add_argument("--runtime", required=True)
    parser.add_argument("--installed", type=Path, required=True)
    parser.add_argument("--public-key", type=Path, required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,23}", args.name) or not re.fullmatch(r"runtime-[a-zA-Z0-9_-]+", args.runtime):
        parser.error("Invalid node or runtime name")
    if not args.base.is_absolute() or ".." in args.base.parts or len(args.base.parts) < 3:
        parser.error("Expected an absolute worker storage path")
    key = args.public_key.read_text().strip()
    if not re.fullmatch(r"ssh-ed25519 [A-Za-z0-9+/=]+( [^\n]*)?", key):
        parser.error("Expected one public Ed25519 key")
    installed = json.loads(args.installed.read_text())
    if not set(installed) <= set(GROUPS) or (installed and "native" not in installed):
        parser.error("Unexpected installed groups")
    digests = {key: summary["sha256"] for key, summary in installed.items()}
    if not all(re.fullmatch("[a-f0-9]{64}", value) for value in digests.values()):
        parser.error("Invalid installed digest")
    os.umask(0o077)
    args.output.mkdir(mode=0o700)
    files = {}
    for relative, source in FILES.items():
        dest = args.output / relative
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, dest)
        files[relative] = hashlib.sha256(dest.read_bytes()).hexdigest()
    identity = json.dumps({"files": files, "runtime": digests}, sort_keys=True, separators=(",", ":"))
    identifier = "sha256:" + hashlib.sha256(identity.encode()).hexdigest()
    config = {"name": args.name, "base": str(args.base), "runtime": args.runtime, "digests": digests,
              "engines": [e for group, engines in GROUPS.items() if group in digests for e in engines],
              "runtime_id": identifier}
    (args.output / "config.json").write_text(json.dumps(config, sort_keys=True, indent=2) + "\n")
    (args.output / "public_key").write_text(key + "\n")
    shutil.copyfile(PILOT / "deploy/install-pool-node.sh", args.output / "install-pool-node.sh")
    for name in ("public_key", "config.json", "install-pool-node.sh"):
        files[name] = hashlib.sha256((args.output / name).read_bytes()).hexdigest()
    checks = "".join(f"{digest}  {relative}\n" for relative, digest in sorted(files.items()))
    (args.output / "SHA256SUMS").write_text(checks)
    print(args.name, identifier, "manifest", hashlib.sha256(checks.encode()).hexdigest())


if __name__ == "__main__":
    main()
