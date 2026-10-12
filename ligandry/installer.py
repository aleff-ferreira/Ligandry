"""Install runner. Executes component install steps into a user-owned prefix (no root needed).

Supported step types (declared in component manifests):
  venv          create/refresh an isolated venv via uv: {type, packages=[...], python?, index_url?}
                (uv is fetched into <prefix>/bin if absent, so no python3-venv/ensurepip/root is
                needed and each component can pin its own Python version)
  conda_env     create an isolated conda env: {type, python?, packages=[...], channels=[...],
                pip_packages?=[...], env_file?}
  download      fetch a file or tarball: {type, url, name?, extract?, dest?}
  git           clone a repository: {type, url, ref?, dest?}
  github_release  download a release asset matching a glob: {type, repo, asset_glob, dest?, executable?}
  run           run a command (argument list, never a shell string): {type, cmd=[...], cwd?}
  copy_bundled  copy files shipped inside this package: {type, src, dest}

Steps that create environments accept `name` to create a secondary env (path token `{env:<name>}`),
e.g. DynamicBind's separate relaxation env. `download` extracts .tar.* and .zip archives.

Any step may carry `when = [caps]` (all must be present on the host) and `unless = [caps]`
(skipped if any is present), so one manifest can pick the right variant (e.g. CUDA vs OpenCL).
Resolved host capability tokens come from ligandry.system.SystemInfo.capabilities.
A `run` step may carry `env = {NAME = "value"}`; github_release may set `extract = true`.
"""

from __future__ import annotations

import fnmatch
import json
import os
import shutil
import stat
import subprocess
import sys
import re
import tarfile
import urllib.request
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Dict, List, Optional

from .components import Catalog, Component
from .system import SystemInfo, detect, find_conda_like

DEFAULT_PREFIX = Path(os.environ.get("LIGANDRY_HOME", Path.home() / ".ligandry"))


def get_home() -> Path:
    """Prefix resolved at call time so tests and the API honour LIGANDRY_HOME changes."""
    return Path(os.environ.get("LIGANDRY_HOME", Path.home() / ".ligandry"))

Log = Callable[[str], None]


@dataclass
class Prefix:
    root: Path

    @property
    def state_file(self) -> Path:
        return self.root / "state.json"

    def component_dir(self, cid: str) -> Path:
        return self.root / "components" / cid

    def env_dir(self, cid: str, name: str = "") -> Path:
        return self.root / "envs" / (f"{cid}-{name}" if name else cid)

    def read_state(self) -> Dict[str, dict]:
        if self.state_file.exists():
            return json.loads(self.state_file.read_text())
        return {}

    def write_state(self, state: Dict[str, dict]) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        self.state_file.write_text(json.dumps(state, indent=2, sort_keys=True))

    def installed(self) -> List[str]:
        return sorted(self.read_state())


class InstallError(RuntimeError):
    pass

_UV_TRIPLES = {
    ("linux", "x86_64"): "x86_64-unknown-linux-gnu",
    ("linux", "aarch64"): "aarch64-unknown-linux-gnu",
    ("macos", "x86_64"): "x86_64-apple-darwin",
    ("macos", "aarch64"): "aarch64-apple-darwin",
}


def ensure_uv(prefix: "Prefix", log: Log, dry_run: bool = False) -> str:
    """Return a path to `uv`, downloading the standalone binary into the prefix if needed."""
    found = shutil.which("uv")
    if found:
        return found
    local = prefix.root / "bin" / "uv"
    if local.exists():
        return str(local)
    info = detect()
    triple = _UV_TRIPLES.get((info.os, info.arch))
    if not triple:
        raise InstallError(f"No standalone uv build for {info.os}/{info.arch}; install uv manually")
    url = f"https://github.com/astral-sh/uv/releases/latest/download/uv-{triple}.tar.gz"
    log(f"Bootstrapping uv from {url}")
    if dry_run:
        return str(local)
    import tempfile
    local.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "uv.tar.gz"
        urllib.request.urlretrieve(url, archive)
        with tarfile.open(archive) as tf:
            member = next(m for m in tf.getmembers() if m.name.endswith("/uv") or m.name == "uv")
            member.name = "uv"
            tf.extract(member, local.parent)
    local.chmod(local.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return str(local)



def _subst(value, prefix: Prefix, comp: Component):
    if isinstance(value, str):
        value = re.sub(r"\{env:([\w-]+)\}", lambda m: str(prefix.env_dir(comp.id, m.group(1))), value)
        return (value.replace("{prefix}", str(prefix.root))
                     .replace("{component_dir}", str(prefix.component_dir(comp.id)))
                     .replace("{env_dir}", str(prefix.env_dir(comp.id)))
                     .replace("{python}", sys.executable))
    if isinstance(value, list):
        return [_subst(v, prefix, comp) for v in value]
    if isinstance(value, dict):
        return {k: _subst(v, prefix, comp) for k, v in value.items()}
    return value


def _run(cmd: List[str], log: Log, cwd: Optional[str] = None, dry_run: bool = False,
         env: Optional[Dict[str, str]] = None) -> None:
    log("$ " + " ".join(cmd))
    if dry_run:
        return
    full_env = {**os.environ, **(env or {})}
    proc = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, env=full_env)
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout).strip().splitlines()[-15:]
        raise InstallError(f"Command failed ({proc.returncode}): {' '.join(cmd)}\n" + "\n".join(tail))


def _github_release(step: dict, dest_dir: Path, log: Log, dry_run: bool) -> None:
    repo, pattern = step["repo"], step["asset_glob"]
    api = f"https://api.github.com/repos/{repo}/releases/latest"
    log(f"Resolving latest release of {repo} (asset '{pattern}')")
    if dry_run:
        return
    with urllib.request.urlopen(urllib.request.Request(api, headers={"User-Agent": "ligandry"})) as r:
        release = json.load(r)
    matches = [a for a in release.get("assets", []) if fnmatch.fnmatch(a["name"], pattern)]
    if not matches:
        raise InstallError(f"No asset matching '{pattern}' in {repo} {release.get('tag_name')}")
    asset = matches[0]
    dest_dir.mkdir(parents=True, exist_ok=True)
    target = dest_dir / step.get("rename", asset["name"])
    log(f"Downloading {asset['name']} ({asset['size'] // (1 << 20)} MB)")
    urllib.request.urlretrieve(asset["browser_download_url"], target)
    if step.get("extract"):
        with tarfile.open(target) as tf:
            tf.extractall(dest_dir, filter="data") if sys.version_info >= (3, 12) else tf.extractall(dest_dir)
        target.unlink()
    elif step.get("executable", True):
        target.chmod(target.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def run_step(step: dict, comp: Component, prefix: Prefix, log: Log, dry_run: bool = False) -> None:
    step = {k: _subst(v, prefix, comp) for k, v in step.items()}
    kind = step["type"]
    cdir = prefix.component_dir(comp.id)
    if not dry_run:
        cdir.mkdir(parents=True, exist_ok=True)

    if kind == "venv":
        uv = ensure_uv(prefix, log, dry_run)
        env = prefix.env_dir(comp.id, step.get("name", ""))
        venv_cmd = [uv, "venv", "--allow-existing", str(env)]
        if step.get("python"):
            venv_cmd += ["--python", step["python"]]
        _run(venv_cmd, log, dry_run=dry_run)
        pip = [uv, "pip", "install", "--python", str(env / "bin" / "python")]
        if step.get("index_url"):
            pip += ["--index-url", step["index_url"]]
        pip += step.get("pre_args", [])
        _run(pip + step["packages"], log, dry_run=dry_run)
    elif kind == "conda_env":
        tool = find_conda_like()
        if not tool:
            raise InstallError("conda/mamba/micromamba is required for this component")
        env = str(prefix.env_dir(comp.id, step.get("name", "")))
        if step.get("env_file"):
            base = ["create"] if Path(tool).name == "micromamba" else ["env", "create"]
            _run([tool] + base + ["-y", "-p", env, "-f", step["env_file"]], log, dry_run=dry_run)
        else:
            cmd = [tool, "create", "-y", "-p", env]
            for ch in step.get("channels", ["conda-forge"]):
                cmd += ["-c", ch]
            if step.get("python"):
                cmd.append(f"python={step['python']}")
            _run(cmd + step.get("packages", []), log, dry_run=dry_run)
        if step.get("pip_packages"):
            pip = [env + "/bin/python", "-m", "pip", "install", "--upgrade"]
            if step.get("index_url"):
                pip += ["--index-url", step["index_url"]]
            _run(pip + step["pip_packages"], log, dry_run=dry_run)
    elif kind == "download":
        dest = Path(step.get("dest") or cdir)
        name = step.get("name") or step["url"].rsplit("/", 1)[-1]
        log(f"Downloading {step['url']}")
        if not dry_run:
            dest.mkdir(parents=True, exist_ok=True)
            target = dest / name
            urllib.request.urlretrieve(step["url"], target)
            if step.get("extract"):
                if zipfile.is_zipfile(target):
                    with zipfile.ZipFile(target) as zf:
                        zf.extractall(dest)
                else:
                    with tarfile.open(target) as tf:
                        tf.extractall(dest, filter="data") if sys.version_info >= (3, 12) else tf.extractall(dest)
                target.unlink()
    elif kind == "git":
        dest = step.get("dest") or str(cdir / Path(step["url"]).stem)
        if Path(dest).exists() and not dry_run:
            _run(["git", "-C", dest, "pull", "--ff-only"], log)
        else:
            _run(["git", "clone", "--depth", "1"] + (["--branch", step["ref"]] if step.get("ref") else [])
                 + [step["url"], dest], log, dry_run=dry_run)
    elif kind == "github_release":
        _github_release(step, Path(step.get("dest") or cdir), log, dry_run)
    elif kind == "run":
        _run(step["cmd"], log, cwd=step.get("cwd") or str(cdir), dry_run=dry_run, env=step.get("env"))
    elif kind == "copy_bundled":
        src = Path(__file__).parent / step["src"]
        dest = Path(step["dest"])
        log(f"copy {src} -> {dest}")
        if not dry_run:
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copytree(src, dest, dirs_exist_ok=True) if src.is_dir() else shutil.copy2(src, dest)
    else:
        raise InstallError(f"Unknown step type '{kind}' in component '{comp.id}'")


def step_applies(step: dict, caps: set) -> bool:
    return set(step.get("when", [])) <= caps and not (set(step.get("unless", [])) & caps)


def install(catalog: Catalog, selected: List[str], prefix: Prefix, log: Log = print,
            dry_run: bool = False, system: Optional[SystemInfo] = None) -> List[str]:
    """Install selected components (plus dependencies). Returns ids that were installed."""
    plan = catalog.resolve(selected)
    caps = (system or detect()).capabilities
    state = prefix.read_state()
    done: List[str] = []
    for comp in plan:
        if comp.id in state and not dry_run:
            log(f"[skip] {comp.id} already installed")
            continue
        log(f"[install] {comp.id} — {comp.name}")
        for step in comp.install:
            if step_applies(step, caps):
                run_step(step, comp, prefix, log, dry_run)
        if not dry_run:
            state[comp.id] = {"name": comp.name, "group": comp.group}
            prefix.write_state(state)
        done.append(comp.id)
    return done


def uninstall(catalog: Catalog, cid: str, prefix: Prefix, log: Log = print, force: bool = False) -> None:
    state = prefix.read_state()
    blockers = [d for d in catalog.dependents(cid) if d in state]
    if blockers and not force:
        raise InstallError(f"Cannot remove '{cid}': required by {', '.join(blockers)} (use --force)")
    comp = catalog.get(cid)
    for step in comp.uninstall:
        run_step(step, comp, prefix, log)
    for d in (prefix.component_dir(cid), prefix.env_dir(cid)):
        shutil.rmtree(d, ignore_errors=True)
    state.pop(cid, None)
    prefix.write_state(state)
    log(f"[removed] {cid}")
