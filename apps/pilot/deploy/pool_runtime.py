"""Validate and install an explicit subset of an existing qualified runtime.

Fingerprint each group at its source, then check the same relative names,
executable bits, link targets and contents on the worker before promotion.
Never run a staged program as root or install a customer workspace.
"""
import argparse
import fnmatch
import grp
import hashlib
import json
import os
import shutil
import stat
from pathlib import Path

VINA = "components/vina-gpu/Vina-GPU-2.1/AutoDock-Vina-GPU-2.1"
GROUPS = {
    "native": [
        "components/autodock-gpu", "components/gnina",
        "components/vina-gpu/boost_1_84_0/stage/lib", VINA + "/OpenCL", VINA + "/AutoDock-Vina-GPU-2-1",
        "envs/vina-gpu/lib/libstdc++.so.6*", "envs/vina-gpu/lib/libgcc_s.so.1", "envs/vina-gpu/lib/libOpenCL.so*",
        "envs/cuda-core", "envs/cuda-dnn", "python312",
    ],
    **{key: ["components/" + key, "envs/" + key] for key in ("dynamicbind", "boltz2", "cellgemma")},
}
SITE = Path("lib/python3.12/site-packages")
GPU_PACKAGES = ("torch", "torch-*.dist-info", "torchgen*", "functorch*", "triton*", "nvidia*")


def walk(path):
    yield path
    if path.is_dir() and not path.is_symlink():
        for child in sorted(path.iterdir()):
            if child.name not in ("__pycache__", ".git") and not child.name.endswith(".pyc"):
                yield from walk(child)


def gpu_package(name):
    return any(fnmatch.fnmatchcase(name, pattern) for pattern in GPU_PACKAGES)


def fingerprint(root, group, standalone=None, cuda12=False):
    sha = hashlib.sha256()
    count = size = 0
    for pattern in GROUPS[group]:
        if pattern == "python312" and standalone:
            files = [(standalone, Path("python312"))]
        else:
            files = [(p, p.relative_to(root)) for p in sorted(root.glob(pattern))]
        if not files:
            raise ValueError("Missing runtime path " + pattern)
        for folder, prefix in files:
            for path in walk(folder):
                relative = prefix / path.relative_to(folder)
                if cuda12 and relative.is_relative_to(Path("envs/boltz2") / SITE):
                    parts = relative.relative_to(Path("envs/boltz2") / SITE).parts
                    if parts and gpu_package(parts[0]):
                        continue
                info = path.lstat()
                if stat.S_ISLNK(info.st_mode):
                    digest = "link:" + os.readlink(path)
                elif stat.S_ISREG(info.st_mode):
                    h = hashlib.sha256()
                    with path.open("rb") as src:
                        for block in iter(lambda: src.read(1 << 20), b""):
                            h.update(block)
                    size += info.st_size
                    digest = ("x:" if info.st_mode & 0o111 else "f:") + h.hexdigest()
                elif stat.S_ISDIR(info.st_mode):
                    continue
                else:
                    raise ValueError("Invalid runtime file")
                count += 1
                sha.update(json.dumps([str(relative), digest], ensure_ascii=True).encode() + b"\n")
    return {"files": count, "bytes": size, "sha256": sha.hexdigest()}


def configure(root, group, cuda12):
    if group == "boltz2" and cuda12:
        source = root / "envs/cellgemma" / SITE
        target = root / "envs/boltz2" / SITE
        # Re-use the verified CUDA 12 build on hosts without a CUDA 13 driver.
        # Both trees are mounted read-only; hard links avoid a duplicate 6 GiB.
        for original in target.glob("cuda*"):
            if original.name == "cuda" or original.name.startswith(("cuda_bindings-", "cuda_pathfinder-", "cuda_toolkit-")):
                shutil.rmtree(original)
        for item in source.iterdir():
            if gpu_package(item.name) or item.name == "cuda" or item.name.startswith(("cuda_bindings-", "cuda_pathfinder-")):
                shutil.copytree(item, target / item.name, symlinks=True, copy_function=os.link)
    for name in (("cuda-core", "cuda-dnn") if group == "native" else (group,)):
        env = root / "envs" / name
        python = env / "bin/python"
        if not python.is_symlink():
            raise ValueError("Expected isolated env Python link")
        python.unlink()
        python.symlink_to("../../../python312/bin/python3.12")
        cfg = env / "pyvenv.cfg"
        cfg.unlink()
        cfg.write_text("home = /runtime/python312/bin\ninclude-system-site-packages = false\n")


def secure(path):
    gid = grp.getgrnam("ligandry-node").gr_gid
    for item in walk(path):
        info = item.lstat()
        os.chown(item, 0, gid, follow_symlinks=False)
        if not item.is_symlink():
            item.chmod(0o750 if item.is_dir() or info.st_mode & 0o111 else 0o640)


def install(stage, dest, manifest, groups, cuda12):
    if os.getuid() or stage.is_symlink() or dest.is_symlink() or not dest.is_absolute():
        raise ValueError("Expected an absolute root-owned installation")
    expected = json.loads(manifest.read_text())
    for group in groups:
        if fingerprint(stage, group) != expected[group]:
            raise ValueError("Incomplete or changed runtime group " + group)
        if group == "boltz2" and cuda12 and not (dest / "envs/cellgemma" / SITE / "torch").is_dir():
            raise ValueError("Install the verified CUDA 12 environment first")
        roots = (["python312", "envs/vina-gpu", "envs/cuda-core", "envs/cuda-dnn",
                  "components/vina-gpu", "components/gnina", "components/autodock-gpu"]
                 if group == "native" else GROUPS[group])
        for relative in roots:
            destination = dest / relative
            if destination.exists() or destination.is_symlink():
                raise ValueError("This group has already been staged")
        for relative in roots:
            destination = dest / relative
            destination.parent.mkdir(mode=0o750, parents=True, exist_ok=True)
            (stage / relative).rename(destination)
        configure(dest, group, cuda12)
        for relative in roots:
            secure(dest / relative)
        for directory in (dest, dest / "envs", dest / "components"):
            os.chown(directory, 0, grp.getgrnam("ligandry-node").gr_gid)
            directory.chmod(0o750)
        print(group, json.dumps(fingerprint(dest, group)), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("groups", nargs="+", choices=list(GROUPS))
    parser.add_argument("--standalone", type=Path)
    parser.add_argument("--cuda12", action="store_true")
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--install", type=Path)
    args = parser.parse_args()
    if args.install:
        if not args.manifest or args.standalone:
            parser.error("--install requires a trusted manifest and a complete transfer tree")
        install(args.root, args.install, args.manifest, args.groups, args.cuda12)
    else:
        print(json.dumps({name: fingerprint(args.root, name, args.standalone, args.cuda12)
                          for name in args.groups}, sort_keys=True, indent=2))
