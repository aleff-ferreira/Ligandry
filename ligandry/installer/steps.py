"""Step execution: one function per manifest step type, all through a `StepContext` that streams output and can cancel.

Supported step types (declared in component manifests):
  venv          create/refresh an isolated venv via uv: {type, packages=[...], python, index_url?}
  conda_env     create an isolated conda env with Ligandry's own micromamba: {type, python?, packages=[...],
                channels=[...], pip_packages?=[...], env_file?}
  download      fetch a file or tarball: {type, url, sha256?, name?, extract?, dest?}
  git           fetch a repository at a pinned commit: {type, url, commit, ref?, dest?}
  github_release  download a pinned release asset: {type, repo, tag, asset, sha256, size?, rename?, extract?, executable?}
  run           run a command (argument list, never a shell string): {type, cmd=[...], cwd?, env?}
  copy_bundled  copy files shipped inside this package: {type, src, dest}
  copy          copy a file or directory inside the prefix: {type, src, dest, cwd?, executable?}

Steps that create environments accept `name` to create a secondary env (path token `{env:<name>}`). Any step may
carry `when = [caps]` and `unless = [caps]`. Placeholders: {prefix}, {component_dir}, {env_dir}, {env:<name>},
{python}, {cuda_targets}, {cpus}, {build_jobs}. Every child runs in its own session with a sanitised environment
(install-map P16), caches inside the prefix (UX_SPEC I-9), and can be stopped by killing its process group.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import threading
import time
import zipfile
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

from .. import settings
from ..components import Component, conditions_met
from ..system import LEAKY_VARS, SystemInfo, detect
from .download import Downloader, Transfer, ensure_micromamba, ensure_uv
from .errors import InstallError, classify_output
from .messages import command_fix
from .state import Prefix

Log = Callable[[str], None]
STEP_TYPES = frozenset({"venv", "conda_env", "download", "git", "github_release", "run", "copy", "copy_bundled"})
step_applies = conditions_met                 # install steps use the same when/unless rules as dependencies
_ENV_TOKEN = re.compile(r"\{env:([\w-]+)\}")
_PERCENT = re.compile(r"(\d{1,3})%")
_UV_DOWNLOAD = re.compile(r"^\s*Downloading (\S+) \(([\d.]+)\s*([KMG]i?B)\)")
_UV_COUNT = re.compile(r"^\s*(Resolved|Prepared|Installed) (\d+) packages?")
DEFAULT_APT = {"git": "git", "make": "build-essential", "g++": "build-essential", "gcc": "build-essential", "curl": "curl",
               "libgomp.so.1": "libgomp1", "libX11.so.6": "libx11-6", "libXext.so.6": "libxext6", "libXrender.so.1": "libxrender1",
               "libOpenCL.so.1": "ocl-icd-libopencl1", "ssh": "openssh-client", "rsync": "rsync"}


def subst(value, prefix: Prefix, comp: Component, system: Optional[SystemInfo] = None):
    if isinstance(value, str):
        value = _ENV_TOKEN.sub(lambda m: str(prefix.env_dir(comp.id, m.group(1))), value)
        value = (value.replace("{prefix}", str(prefix.root))
                      .replace("{component_dir}", str(prefix.component_dir(comp.id)))
                      .replace("{env_dir}", str(prefix.env_dir(comp.id)))
                      .replace("{python}", sys.executable))
        if system is not None:
            value = (value.replace("{cuda_targets}", system.cuda_targets).replace("{cpus}", str(system.cpu_count))
                          .replace("{build_jobs}", str(system.build_jobs)))
        return value
    if isinstance(value, list):
        return [subst(v, prefix, comp, system) for v in value]
    if isinstance(value, dict):
        return {k: subst(v, prefix, comp, system) for k, v in value.items()}
    return value


def subprocess_env(prefix: Prefix, extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    """A child environment without the caller's Python or conda leaking in, with every cache inside the prefix, and the proxy, the no-proxy list
    and the certificate file of Settings, Network as the standard variables uv, micromamba, git and curl read (only the ones that are set)."""
    env = {k: v for k, v in os.environ.items() if k not in LEAKY_VARS}
    # A Python that uv has to download goes inside the prefix too, not into the person's home: an environment made from it then runs
    # wherever the prefix is allowed to run (the hosted workstation executes only what lies under its read-only runtime prefix).
    env.update({"TMPDIR": str(prefix.tmp_dir), "UV_CACHE_DIR": str(prefix.cache_dir / "uv"), "UV_PYTHON_INSTALL_DIR": str(prefix.root / "python"),
                "MAMBA_ROOT_PREFIX": str(prefix.root / "mamba"), "CONDA_PKGS_DIRS": str(prefix.cache_dir / "conda"),
                "HF_HOME": str(prefix.cache_dir / "hf"), "PYTHONUNBUFFERED": "1", "GIT_TERMINAL_PROMPT": "0"})
    env.update(settings.network_environment())
    env.update(extra or {})                                      # a step's own variables win
    return env


def terminate_group(proc: subprocess.Popen, grace: float = 5.0) -> None:
    """SIGTERM the step's process group, SIGKILL whatever is left after `grace` seconds (UX_SPEC 3.10.1)."""
    for sig, wait in ((signal.SIGTERM, grace), (signal.SIGKILL, 2.0)):
        try:
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            return
        try:
            proc.wait(timeout=wait)
            return
        except subprocess.TimeoutExpired:
            continue


def run_streaming(cmd: List[str], *, cwd: Optional[str], env: Dict[str, str], on_line: Callable[[str, str], None],
                  cancel: threading.Event) -> Tuple[int, List[str]]:
    """Run `cmd` in its own session, streaming stdout and stderr line by line; returns (rc, last 40 lines)."""
    proc = subprocess.Popen(cmd, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                            errors="replace", stdin=subprocess.DEVNULL, start_new_session=True, bufsize=1)
    tail: deque = deque(maxlen=40)
    lock = threading.Lock()

    def pump(stream, name: str) -> None:
        for line in iter(stream.readline, ""):
            line = line.rstrip("\n")
            with lock:
                tail.append(line)
            on_line(name, line)
        stream.close()

    threads = [threading.Thread(target=pump, args=(proc.stdout, "stdout"), daemon=True),
               threading.Thread(target=pump, args=(proc.stderr, "stderr"), daemon=True)]
    for t in threads:
        t.start()
    try:
        while proc.poll() is None:
            if cancel.is_set():
                terminate_group(proc)
                raise InstallError("cancelled", "E_CANCELLED")
            time.sleep(0.05)
    except KeyboardInterrupt:
        terminate_group(proc)
        raise
    finally:
        for t in threads:
            t.join(timeout=5)
    return proc.returncode, list(tail)


@dataclass
class StepContext:
    """Everything a step needs to report progress, stream its log and notice a cancel request."""
    prefix: Prefix
    comp: Component
    system: SystemInfo
    log: Log
    dry_run: bool = False
    step_index: int = 0
    cancel: threading.Event = field(default_factory=threading.Event)
    on_progress: Optional[Callable[[dict], None]] = None
    on_log: Optional[Callable[[str, str], None]] = None
    on_retry: Optional[Callable[[dict], None]] = None
    delay_scale: float = 1.0
    step_type: str = "run"

    def progress(self, phase: str, **payload) -> None:
        if self.on_progress:
            self.on_progress({"phase": phase, **payload})

    def line(self, stream: str, text: str) -> None:
        if self.on_log:
            self.on_log(stream, text)

    def env(self, extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
        if not self.dry_run:
            self.prefix.tmp_dir.mkdir(parents=True, exist_ok=True)
        return subprocess_env(self.prefix, extra)

    def downloader(self) -> Downloader:
        def progress(t: Transfer) -> None:
            self.progress("downloading", bytes_done=t.bytes_done, bytes_total=t.bytes_total, rate_bps=t.rate_bps, eta_s=t.eta_s,
                          indeterminate=t.bytes_total is None)
        return Downloader(on_progress=progress, on_retry=self.on_retry, cancel=self.cancel, delay_scale=self.delay_scale)

    def run(self, cmd: List[str], *, cwd: Optional[str] = None, env: Optional[Dict[str, str]] = None, phase: str = "running",
            parse: Optional[Callable[[str], Optional[dict]]] = None) -> None:
        """Run a command with streamed output; a non-zero exit becomes an InstallError with a stable code and the tail."""
        self.log("$ " + " ".join(cmd))
        if self.dry_run:
            return
        if cwd:
            Path(cwd).mkdir(parents=True, exist_ok=True)
        full_env = self.env(env)
        started = time.monotonic()
        count = {"lines": 0}
        self.progress(phase, indeterminate=True, lines=0, elapsed_s=0)

        def on_line(stream: str, text: str) -> None:
            count["lines"] += 1
            self.line(stream, text)
            parsed = parse(text) if parse else None
            if parsed:                       # a parser may name the phase it saw ("downloading", "extracting"): that wins over the step's own
                self.progress(parsed.get("phase", phase), **{k: v for k, v in parsed.items() if k != "phase"})
            elif count["lines"] % 20 == 0:
                self.progress(phase, indeterminate=True, lines=count["lines"], elapsed_s=round(time.monotonic() - started, 1), last_line=text[-160:])

        try:
            rc, tail = run_streaming(cmd, cwd=cwd, env=full_env, on_line=on_line, cancel=self.cancel)
        except FileNotFoundError:
            tool = Path(cmd[0]).name
            pkg = self.comp.apt.get(tool) or DEFAULT_APT.get(tool, tool)
            raise InstallError(f"{tool} is not installed on this computer", "E_SUDO_NEEDED",
                               fixes=[command_fix("apt", f"Install {pkg}", f"sudo apt-get install -y --no-install-recommends {pkg}")],
                               data={"tool": tool, "package": pkg}) from None
        if rc != 0:
            text = "\n".join(tail)
            code = classify_output(text, self.step_type)
            duration = time.monotonic() - started
            raise InstallError(f"{Path(cmd[0]).name} failed with exit code {rc} after {duration:.0f} s", code, raw_tail=text,
                               data={"tool": Path(cmd[0]).name, "duration_s": round(duration, 1), "exit_code": rc},
                               pause=code == "E_DISK_FULL")


def _parse_uv(line: str) -> Optional[dict]:
    m = _UV_DOWNLOAD.match(line)
    if m:
        return {"phase": "downloading", "item": m.group(1), "item_size": f"{m.group(2)} {m.group(3)}", "indeterminate": True}
    m = _UV_COUNT.match(line)
    if m:
        return {"phase": {"Resolved": "resolving", "Prepared": "extracting", "Installed": "linking"}[m.group(1)], "items_done": int(m.group(2)),
                "items_total": int(m.group(2)), "indeterminate": False}
    return None


def _parse_git(line: str) -> Optional[dict]:
    if "Receiving objects" in line or "Resolving deltas" in line:
        m = _PERCENT.search(line)
        if m:
            return {"phase": "downloading", "percent": int(m.group(1)), "indeterminate": False}
    return None


def _place(src: Path, dest: Path) -> None:
    """Put a cached download into the component directory: a hard link when possible, a copy otherwise."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() or dest.is_symlink():
        dest.unlink()
    try:
        os.link(src, dest)
    except OSError:
        shutil.copy2(src, dest)


def _extract(archive: Path, dest: Path) -> None:
    try:
        if zipfile.is_zipfile(archive):
            with zipfile.ZipFile(archive) as zf:
                zf.extractall(dest)
        else:
            with tarfile.open(archive) as tf:
                if sys.version_info >= (3, 12):
                    tf.extractall(dest, filter="data")
                else:  # pragma: no cover
                    tf.extractall(dest)
    except (tarfile.TarError, zipfile.BadZipFile, EOFError) as exc:
        archive.unlink(missing_ok=True)
        raise InstallError(f"{archive.name} could not be unpacked: {exc}", "E_CHECKSUM_MISMATCH", data={"file": archive.name}) from None
    except OSError as exc:
        if getattr(exc, "errno", None) == 28:
            raise InstallError("the disk is full", "E_DISK_FULL", pause=True) from None
        raise


def _make_executable(path: Path) -> None:
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def _cache_name(sha256: Optional[str], url: str, name: str) -> str:
    import hashlib
    key = sha256[:12] if sha256 else hashlib.sha256(url.encode()).hexdigest()[:12]
    return f"{key}-{name}"


# ---- the step types ----------------------------------------------------------------------------------------------
def _step_venv(step: dict, ctx: StepContext) -> None:
    uv = ensure_uv(ctx.prefix, ctx.log, ctx.dry_run, ctx.system, ctx.downloader())
    env = ctx.prefix.env_dir(ctx.comp.id, step.get("name", ""))
    venv_cmd = [uv, "venv", "--allow-existing", str(env)]
    if step.get("python"):
        venv_cmd += ["--python", step["python"]]
    if step.get("managed_python"):                    # an interpreter the prefix owns (see subprocess_env), not one that happens to be on the PATH
        venv_cmd.append("--managed-python")
    ctx.run(venv_cmd, phase="resolving")
    pip = [uv, "pip", "install", "--python", str(env / "bin" / "python")]
    if step.get("index_url"):
        pip += ["--index-url", step["index_url"]]
    pip += step.get("pre_args", [])
    ctx.run(pip + step["packages"], phase="downloading", parse=_parse_uv)


def _step_conda_env(step: dict, ctx: StepContext) -> None:
    tool = ensure_micromamba(ctx.prefix, ctx.log, ctx.dry_run, ctx.system, ctx.downloader())
    env = str(ctx.prefix.env_dir(ctx.comp.id, step.get("name", "")))
    base = [tool, "create", "-y", "--no-rc", "--override-channels", "-p", env]
    if step.get("env_file"):
        ctx.run(base + ["-f", step["env_file"]], phase="downloading")
    else:
        cmd = list(base)
        for ch in step.get("channels", ["conda-forge"]):
            cmd += ["-c", ch]
        if step.get("python"):
            cmd.append(f"python={step['python']}")
        ctx.run(cmd + step.get("packages", []), phase="downloading")
    if step.get("pip_packages"):
        pip = [env + "/bin/python", "-m", "pip", "install", "--upgrade"]
        if step.get("index_url"):
            pip += ["--index-url", step["index_url"]]
        ctx.run(pip + step["pip_packages"], phase="downloading")


def _step_download(step: dict, ctx: StepContext) -> None:
    cdir = ctx.prefix.component_dir(ctx.comp.id)
    dest = Path(step.get("dest") or cdir)
    name = step.get("name") or step["url"].rsplit("/", 1)[-1]
    ctx.log(f"Downloading {step['url']}")
    if ctx.dry_run:
        return
    cached = ctx.downloader().fetch(step["url"], ctx.prefix.downloads_dir / _cache_name(step.get("sha256"), step["url"], name),
                                    sha256=step.get("sha256"), size=step.get("size"))
    dest.mkdir(parents=True, exist_ok=True)
    if step.get("extract"):
        ctx.progress("extracting", indeterminate=True)
        _extract(cached, dest)
    else:
        _place(cached, dest / name)


def _step_github_release(step: dict, ctx: StepContext) -> None:
    url = f"https://github.com/{step['repo']}/releases/download/{step['tag']}/{step['asset']}"
    cdir = ctx.prefix.component_dir(ctx.comp.id)
    dest_dir = Path(step.get("dest") or cdir)
    ctx.log(f"Downloading {step['asset']} ({step['tag']}) from {url}")
    if ctx.dry_run:
        return
    cached = ctx.downloader().fetch(url, ctx.prefix.downloads_dir / _cache_name(step.get("sha256"), url, step["asset"]),
                                    sha256=step.get("sha256"), size=step.get("size"))
    dest_dir.mkdir(parents=True, exist_ok=True)
    if step.get("extract"):
        ctx.progress("extracting", indeterminate=True)
        _extract(cached, dest_dir)
        return
    target = dest_dir / step.get("rename", step["asset"])
    _place(cached, target)
    if step.get("executable", True):
        _make_executable(target)


def _git_head(dest: str) -> Optional[str]:
    try:
        out = subprocess.run(["git", "-C", dest, "rev-parse", "HEAD"], capture_output=True, text=True, timeout=30)
        return out.stdout.strip() if out.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


def _step_git(step: dict, ctx: StepContext) -> None:
    cdir = ctx.prefix.component_dir(ctx.comp.id)
    dest = step.get("dest") or str(cdir / Path(step["url"]).stem)
    commit = step.get("commit")
    if Path(dest).exists() and not ctx.dry_run:
        if commit and _git_head(dest) == commit:
            ctx.log(f"[reuse] {dest} is already at {commit[:12]}")
            return
        shutil.rmtree(dest, ignore_errors=True)        # a half clone cannot be trusted; the fetch is cheap
    if not shutil.which("git") and ctx.comp.source_archive and not ctx.dry_run:
        archive = ctx.comp.source_archive
        ctx.log(f"git is missing: downloading the checked source archive {archive['url']}")
        _step_download({"type": "download", "url": archive["url"], "sha256": archive.get("sha256"), "extract": True, "dest": dest}, ctx)
        return
    if commit:
        ctx.run(["git", "init", "-q", dest], phase="downloading")
        ctx.run(["git", "-C", dest, "remote", "add", "origin", step["url"]], phase="downloading")
        ctx.run(["git", "-C", dest, "fetch", "--progress", "--depth", "1", "origin", commit], phase="downloading", parse=_parse_git)
        ctx.run(["git", "-C", dest, "checkout", "-q", "--detach", "FETCH_HEAD"], phase="extracting")
        if not ctx.dry_run and _git_head(dest) != commit:
            raise InstallError(f"the fetched source is not commit {commit}", "E_CHECKSUM_MISMATCH", data={"file": step["url"]})
    else:
        ctx.run(["git", "clone", "--progress", "--depth", "1"] + (["--branch", step["ref"]] if step.get("ref") else []) + [step["url"], dest],
                phase="downloading", parse=_parse_git)


def _step_run(step: dict, ctx: StepContext) -> None:
    cdir = ctx.prefix.component_dir(ctx.comp.id)
    tool = Path(step["cmd"][0]).name
    phase = "compiling" if tool in ("make", "b2", "ninja", "cmake", "nvcc") else "running"
    ctx.run(step["cmd"], cwd=step.get("cwd") or str(cdir), env=step.get("env"), phase=phase)


def _step_copy(step: dict, ctx: StepContext) -> None:
    cdir = ctx.prefix.component_dir(ctx.comp.id)
    src = Path(step["src"])
    if not src.is_absolute():
        src = Path(step.get("cwd") or cdir) / src
    dest = Path(step["dest"])
    ctx.log(f"copy {src} -> {dest}")
    if ctx.dry_run:
        return
    if not src.exists():
        raise InstallError(f"{src.name} was not produced by the previous step", "E_BUILD_FAILED", data={"tool": "copy"})
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(src, dest, dirs_exist_ok=True) if src.is_dir() else shutil.copy2(src, dest)
    if step.get("executable"):
        _make_executable(dest)


def _step_copy_bundled(step: dict, ctx: StepContext) -> None:
    src = Path(__file__).resolve().parent.parent / step["src"]
    dest = Path(step["dest"])
    ctx.log(f"copy {src} -> {dest}")
    if ctx.dry_run:
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(src, dest, dirs_exist_ok=True) if src.is_dir() else shutil.copy2(src, dest)


_RUNNERS = {"venv": _step_venv, "conda_env": _step_conda_env, "download": _step_download, "github_release": _step_github_release,
            "git": _step_git, "run": _step_run, "copy": _step_copy, "copy_bundled": _step_copy_bundled}


def execute_step(step: dict, ctx: StepContext) -> None:
    """Run one manifest step (tokens substituted) through the context."""
    step = {k: subst(v, ctx.prefix, ctx.comp, ctx.system) for k, v in step.items()}
    kind = step["type"]
    runner = _RUNNERS.get(kind)
    if runner is None:
        raise InstallError(f"Unknown step type '{kind}' in component '{ctx.comp.id}' (known: {', '.join(sorted(STEP_TYPES))})", "E_INVALID")
    ctx.step_type = kind
    if not ctx.dry_run:
        ctx.prefix.component_dir(ctx.comp.id).mkdir(parents=True, exist_ok=True)
    runner(step, ctx)


def run_step(step: dict, comp: Component, prefix: Prefix, log: Log, dry_run: bool = False,
             system: Optional[SystemInfo] = None) -> None:
    """Run one step outside a job (the uninstall steps, tests)."""
    execute_step(step, StepContext(prefix, comp, system or detect(), log, dry_run))


def component_paths(prefix: Prefix, comp: Component) -> List[Path]:
    """Everything a component owns inside the prefix: its directory plus every env its steps create.

    Secondary envs are found from `name` fields and from `{env:<name>}` tokens, so an env that a
    `run` step creates for itself is cleaned up too.
    """
    steps = comp.install + comp.uninstall
    names = {s["name"] for s in steps if s.get("name")} | set(_ENV_TOKEN.findall(json.dumps(steps)))
    envs = {prefix.env_dir(comp.id)} | {prefix.env_dir(comp.id, n) for n in names}
    return [prefix.component_dir(comp.id), *sorted(envs)]


def step_signature(step: dict) -> str:
    """What identifies a step across runs (type and its sources), so a resume can tell a finished step from a changed one."""
    keys = ("type", "url", "repo", "tag", "asset", "sha256", "commit", "packages", "cmd", "src", "dest", "name", "python")
    return json.dumps({k: step[k] for k in keys if k in step}, sort_keys=True)
