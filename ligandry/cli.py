"""`ligandry` command line: detect, list, install, uninstall, status, doctor, serve, setup, open, stop.

`setup`, `open` and `stop` are the launcher (UX_SPEC 3.3 to 3.5): a detached server in its own session, a one-time
link with the token in the URL fragment, and a registration file in the data folder so a later `open` or `stop`
finds the running server. The terminal face (3.4) is ASCII-safe, honours NO_COLOR and falls back to plain lines
when stdout is not a terminal.
"""

from __future__ import annotations

import argparse
import asyncio
import atexit
import contextlib
import copy
import getpass
import importlib
import json
import logging
import os
import platform
import secrets
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from contextlib import closing
from pathlib import Path
from typing import List, Optional, TextIO, Tuple

from . import __version__
from . import settings as _settings
from .components import PROFILES, Catalog, rate
from .installer import DEFAULT_PREFIX, InstallError, Prefix, absolute_path, uninstall
from .paths import get_data
from .system import current_system, detect

# ASCII-safe marks only (UX_SPEC 3.4): a component's compatibility on this host.
ICON = {"ok": "[ok]", "caveats": "[!!]", "unavailable": "[--]"}


def _prefix(args) -> Prefix:
    return Prefix(absolute_path(args.prefix if args.prefix else str(DEFAULT_PREFIX)))


def cmd_detect(args) -> int:
    info = detect()
    if args.json:
        print(json.dumps(info.to_dict(), indent=2))
        return 0
    print(f"OS: {info.os} ({info.distro}){' [WSL2]' if info.wsl else ''}  arch: {info.arch}  "
          f"CPUs: {info.cpu_count}  python: {info.python}")
    for g in info.gpus:
        print(f"GPU: {g.name}  {g.memory_mb} MB  driver {g.driver}")
    if not info.gpus:
        print("GPU: none detected")
    print("Tools: " + ", ".join(f"{k}" for k, v in sorted(info.tools.items()) if v and k != "clinfo_platform"))
    return 0


def _health_of(entry: Optional[dict]) -> Optional[dict]:
    """The install record's verdict on a part (`verified`, `unverified` or `cannot_start`, with the check's message); None when it has none."""
    return ((entry or {}).get("health") or None) if isinstance(entry, dict) else None


def cmd_list(args) -> int:
    catalog, info, prefix = Catalog.load(), detect(), _prefix(args)
    state = prefix.read_state()
    rows = []
    for c in catalog.components.values():
        if args.group and c.group != args.group:
            continue
        compat = rate(c, info)
        rows.append((c.group, c.id, c.name, c.size_mb, compat, c.id in state, _health_of(state.get(c.id))))
    if args.json:
        print(json.dumps([{"id": r[1], "name": r[2], "group": r[0], "size_mb": r[3],
                           "status": r[4].status, "reasons": r[4].reasons,
                           "remote_possible": r[4].remote_possible, "installed": r[5],
                           "health": (r[6] or {}).get("state") if r[5] else None} for r in rows], indent=2))
        return 0
    for group, cid, name, size, compat, inst, health in sorted(rows, key=lambda r: r[:6]):
        broken = inst and (health or {}).get("state") == "cannot_start"
        print(f"[{'!' if broken else 'x' if inst else ' '}] {ICON[compat.status]} {cid:<18} {group:<8} {size:>6} MB  {name}")
        if broken:
            print(f"         - installed, but it cannot start: {(health or {}).get('message') or (health or {}).get('code') or 'its check failed'}")
        for reason in compat.reasons:
            print(f"         - {reason}")
    print("\n[x] installed   [!] installed but cannot start   [ok] compatible   [!!] works with caveats (a remote backend can help)   [--] unavailable on this host")
    return 0


def _interactive_select(catalog: Catalog, info) -> List[str]:
    comps = sorted(catalog.components.values(), key=lambda c: (c.group, c.id))
    chosen: set = {"core"}
    while True:
        print("\nSelect components to install (toggle by number, 'p <profile>' for a preset, Enter to continue):")
        for i, c in enumerate(comps, 1):
            compat = rate(c, info)
            print(f" {i:>2}. [{'x' if c.id in chosen else ' '}] {ICON[compat.status]} {c.id:<18} {c.size_mb:>6} MB  {c.description}")
        print(f"     presets: {', '.join(PROFILES)}")
        raw = input("> ").strip()
        if not raw:
            return sorted(chosen)
        if raw.startswith("p "):
            chosen = set(PROFILES.get(raw[2:].strip(), chosen))
            continue
        for tok in raw.replace(",", " ").split():
            if tok.isdigit() and 1 <= int(tok) <= len(comps):
                cid = comps[int(tok) - 1].id
                chosen.symmetric_difference_update({cid})


def cmd_install(args) -> int:
    """`ligandry install` (UX_SPEC 3.4.5): the installer's own terminal face, `ligandry.installer.cli.main`. It plans with the same planner and
    host (the simulated one included) as the browser's wizard, prints the plan, asks `Proceed? [Y/n]`, runs the same job and prints its
    events (`--json`: one NDJSON event per line); the exit codes are those of 3.3. What stays here is what that face does not do: refuse to
    run as the administrator, refuse an unsupported system unless told to try, and the numbered picker when nothing was chosen (F136)."""
    if _as_root(args):
        return 2
    from .api.machine import supported
    from .installer.cli import main as installer_main

    prefix = _prefix(args)
    info = current_system(prefix.root)
    verdict = supported(info)
    if verdict["status"] == "unsupported" and not getattr(args, "allow_unsupported", False):
        say("bad", "This computer", f"{info.distro} {info.distro_version}, {info.arch}".strip())
        note(verdict["reason"] or "Ligandry supports Ubuntu 20.04, 22.04 and 24.04 for now (also Ubuntu on WSL2).")
        note("Nothing was installed.")
        return 4
    with_ = list(args.with_ or [])
    if not args.profile and not [c for part in with_ for c in part.split(",") if c]:
        if not sys.stdin.isatty() or args.json:
            print("Nothing selected. Use --with, --profile, or run interactively.", file=sys.stderr)
            return 2
        with_ = [",".join(_interactive_select(Catalog.load(), info))]
    argv = ["--prefix", str(prefix.root)]
    if args.profile:
        argv += ["--profile", args.profile]
    for flag, values in (("--with", with_), ("--without", args.without), ("--defer", args.defer)):
        for part in values or []:
            argv += [flag, part]
    for flag, on in (("--dry-run", args.dry_run), ("-y", args.yes), ("--json", args.json), ("--text", args.text)):
        if on:
            argv.append(flag)
    return installer_main(argv)


def cmd_uninstall(args) -> int:
    try:
        for cid in args.components:
            uninstall(Catalog.load(), cid, _prefix(args), force=args.force)
    except (InstallError, KeyError) as exc:
        print(exc, file=sys.stderr)
        return 1
    return 0


def cmd_status(args) -> int:
    prefix = _prefix(args)
    print(f"Prefix: {pretty(prefix.root)}")
    state = prefix.read_state()
    broken = 0
    for cid in sorted(state):
        health = _health_of(state[cid]) or {}
        if health.get("state") != "cannot_start":
            print(f"  [ok] {cid}")
            continue
        broken += 1                                    # the installer records a part whose check failed as installed but not working (S35)
        print(f"  [!!] {cid}: installed, but it cannot start" + (f" ({health['code']})" if health.get("code") else ""))
        if health.get("message"):
            note(health["message"])
    if not state:
        print("  (nothing installed)")
    return 1 if broken else 0


def cmd_doctor(args) -> int:
    from .engines import REGISTRY
    catalog, prefix = Catalog.load(), _prefix(args)
    installed = prefix.installed()
    bad = 0
    for cid in installed:
        comp = catalog.components.get(cid)
        if cid == "sample-data" and comp is not None:
            from .api.samples import bundled_samples_ok
            if bundled_samples_ok():
                print(f"  [ok] {cid}")
            else:
                bad += 1
                print("  [!!] sample-data: bundled sample files failed validation; reinstall the Ligandry package")
            continue
        missing = comp and comp.install and not (prefix.component_dir(cid).exists() or prefix.env_dir(cid).exists())
        if comp is None or missing:
            bad += 1
            print(f"  [!!] {cid}: files missing - reinstall with `ligandry uninstall {cid} && ligandry install --with {cid}`")
        else:
            print(f"  [ok] {cid}")
    for engine in REGISTRY.values():                    # files being present does not mean the binary starts
        if engine.component not in installed:
            continue
        health = engine.health(prefix.root)
        if health.ok:
            print(f"  [ok] engine {engine.id}" + (f"  ({health.version})" if health.version else ""))
            continue
        bad += 1
        print(f"  [!!] engine {engine.id}: {health.message}")
        comp = catalog.components.get(engine.component)
        absent = [d for d in (catalog.deps_of(comp, detect().capabilities) if comp else []) if d not in installed]
        if absent:
            print(f"       - dependency not installed: {', '.join(absent)} - `ligandry install --with {engine.component}` adds it")
    return 1 if bad else 0


# ---- the terminal face (UX_SPEC 3.4) -----------------------------------------------------------------------------------
MARK = {"ok": "[ok]", "busy": "[..]", "bad": "[!!]"}
_TINT = {"ok": "\033[32m", "busy": "\033[33m", "bad": "\033[31m"}
LOOPBACK = {"127.0.0.1", "localhost", "::1"}
NOT_RUNNING = "Ligandry is not running."


def _colour() -> bool:
    return sys.stdout.isatty() and not os.environ.get("NO_COLOR") and os.environ.get("TERM") != "dumb"


def say(state: str, label: str, text: str) -> None:
    """One summary line: `  [ok] Label           text`. Only the mark is tinted, so the words read without colour."""
    mark = f"{_TINT[state]}{MARK[state]}\033[0m" if _colour() else MARK[state]
    print(f"  {mark} {label:<16}{text}")


def note(text: str = "") -> None:
    print(f"       {text}" if text else "")


def pretty(path: Path) -> str:
    home = str(Path.home())
    text = str(path)
    return "~" + text[len(home):] if text == home or text.startswith(home + os.sep) else text


def _as_root(args) -> bool:
    """S37: refuse to run as the administrator unless --allow-root; the files would belong to root, in /root."""
    if os.geteuid() != 0 or getattr(args, "allow_root", False):
        return False
    say("bad", "This computer", "Ligandry was started as the administrator")
    note("Run it as your normal user so the files belong to you. Installing as root puts files in /root.")
    note("To continue anyway: add --allow-root")
    return True


# ---- the running server's registration (data folder, mode 0600) ----------------------------------------------------------
def _registration() -> Path:
    return get_data() / "server.json"


def _read_registration() -> Optional[dict]:
    try:
        return json.loads(_registration().read_text())
    except (OSError, ValueError):
        return None


def _write_registration(info: dict) -> None:
    path = _registration()
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        json.dump(info, fh, indent=2)
    os.chmod(path, 0o600)                              # the control key is in there; an earlier file keeps its mode


def _forget_registration() -> None:
    try:
        _registration().unlink()
    except OSError:
        pass


def _pid_alive(pid: int) -> bool:
    try:
        os.waitpid(pid, os.WNOHANG)                   # reap it when it is our own child (same process as the launcher)
    except ChildProcessError:
        pass
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _is_our_server(info: dict) -> bool:
    """The registered pid is still a Ligandry server. The registration outlives a crash or a WSL restart and pids are reused, so a pid that
    merely lives may be any other process of the user: its command line has to be `... ligandry ... serve`. Where /proc cannot be read, the
    server has to answer `/api/health` instead (F122)."""
    try:
        pid = int(info.get("pid", 0))
    except (TypeError, ValueError):
        return False
    if pid <= 1 or not _pid_alive(pid):
        return False
    try:
        argv = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
    except OSError:
        return _alive(info)
    return b"serve" in argv and any(b"ligandry" in part for part in argv)


def _http(url: str, method: str = "GET", headers: Optional[dict] = None, timeout: float = 2.0) -> Optional[dict]:
    """A JSON call to the local server that never goes through a proxy (S20: a corporate proxy must not see loopback)."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    request = urllib.request.Request(url, method=method, headers=headers or {})
    try:
        with opener.open(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, ValueError):
        return None


def _alive(info: dict) -> bool:
    """The registered server answers: its pid lives and /api/health is Ligandry's (a reused pid is not a server)."""
    if not _pid_alive(int(info.get("pid", 0))):
        return False
    health = _http(f"http://127.0.0.1:{info['port']}/api/health")
    return bool(health and health.get("status") == "ok")


def _fresh_link(info: dict) -> Optional[str]:
    answer = _http(f"http://127.0.0.1:{info['port']}/api/session/links", method="POST",
                   headers={"X-Ligandry-Control": info["control"]})
    return answer.get("url") if answer else None


def _free_port(start: int) -> int:
    """The requested port or the next free one (3.4.4: a busy port is skipped and the real one printed)."""
    for port in range(start, start + 100):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            if os.name != "nt":
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError(f"no free port between {start} and {start + 99}")


class LaunchFailed(Exception):
    def __init__(self, log: Path, code: Optional[int]):
        super().__init__(f"server exited with {code}" if code is not None else "server did not answer in time")
        self.log, self.code = log, code


SERVER_LOG_BYTES = 5 * 1024 * 1024         # the launcher starts a new server.log, at the next start, once it is past this size
SERVER_LOG_KEEP = 3                        # and keeps this many older ones (server.log.1 is the newest)


def _open_server_log(path: Path):
    """The file the detached server writes to, opened for appending. Only its owner may read it (it names what a person works on), the
    mode of one an earlier version made is corrected, and past SERVER_LOG_BYTES the old one is kept aside (a few generations) instead of
    the file growing for ever: a real one reached 11 MB and 162,000 lines (F150)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        if path.is_file() and path.stat().st_size > SERVER_LOG_BYTES:
            for n in range(SERVER_LOG_KEEP, 1, -1):
                older = path.with_name(f"{path.name}.{n - 1}")
                if older.exists():
                    os.replace(older, path.with_name(f"{path.name}.{n}"))
            os.replace(path, path.with_name(f"{path.name}.1"))
    except OSError:
        pass                                                   # a log that cannot be rotated is still a log
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    try:
        os.fchmod(fd, 0o600)
    except OSError:
        pass
    return os.fdopen(fd, "ab")


class _FailedRequestsOnly(logging.Filter):
    """Keeps the access-log lines of requests that failed (status 400 and above). A browser polls /api/install, /api/status and /api/health
    all the time, and those lines were 95% of a real server.log without telling anyone anything."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            return int(record.args[4]) >= 400                 # uvicorn: (client, method, path, http version, status)
        except (TypeError, ValueError, IndexError):
            return True                                        # never lose a line this cannot read


def _server_log_config(level: str) -> dict:
    """uvicorn's logging configuration, with the access log reduced to the failed requests unless Log detail (Settings, Advanced) is `debug`."""
    from uvicorn.config import LOGGING_CONFIG

    config = copy.deepcopy(LOGGING_CONFIG)
    if level != "debug":
        config["filters"] = {"failed_requests_only": {"()": _FailedRequestsOnly}}
        config["loggers"]["uvicorn.access"]["filters"] = ["failed_requests_only"]
    return config


def _start_server(port: int) -> Tuple[dict, str]:
    """Start the detached server: own session (closing the terminal never stops it, MD17), output in the data
    folder's log, the first token and the control key handed over its stdin so neither is on disk or in `ps`.
    Returns the registration and the first one-time token."""
    data = get_data()
    (data / "logs").mkdir(parents=True, exist_ok=True)
    log_path = data / "logs" / "server.log"
    token, control = secrets.token_hex(16), secrets.token_hex(16)
    cmd = [sys.executable, "-m", "ligandry.cli", "serve", "--port", str(port), "--launcher"]
    with _open_server_log(log_path) as log:
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=log, stderr=subprocess.STDOUT,
                                start_new_session=True, cwd=str(data), text=True)
    assert proc.stdin is not None
    proc.stdin.write(json.dumps({"token": token, "control": control}) + "\n")
    proc.stdin.close()
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise LaunchFailed(log_path, proc.returncode)
        health = _http(f"http://127.0.0.1:{port}/api/health", timeout=1.0)
        if health and health.get("status") == "ok":
            break
        time.sleep(0.1)
    else:
        proc.kill()
        raise LaunchFailed(log_path, None)
    info = {"pid": proc.pid, "port": port, "control": control, "started_at": time.time(), "log": str(log_path),
            "version": __version__}
    _write_registration(info)
    return info, token


# ---- the browser and the terminal (3.4.1, 3.4.4) --------------------------------------------------------------------------
def _is_wsl() -> bool:
    return "microsoft" in platform.release().lower()


def _headless() -> bool:
    return not _is_wsl() and not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


def _win_exe(name: str, system32_rel: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    fallback = Path("/mnt/c/Windows/System32") / system32_rel
    if fallback.is_file() and os.access(fallback, os.X_OK):
        return str(fallback)
    return name


def _wsl_browser_candidates(url: str) -> List[List[str]]:
    """WSL2 browser launchers in priority order. Never invoke explorer.exe on HTTP URLs with '#t=...' fragments:
    Windows 10/11 File Explorer fails to parse URL fragments (especially from \\\\wsl.localhost UNC working dirs),
    opens a 'Documents' folder window instead of the browser, and exits 1."""
    safe_url = url.replace("'", "''")
    ps_exe = _win_exe("powershell.exe", "WindowsPowerShell/v1.0/powershell.exe")
    cmd_exe = _win_exe("cmd.exe", "cmd.exe")
    return [
        ["wslview", url],
        [ps_exe, "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", f"Start-Process '{safe_url}'"],
        [cmd_exe, "/c", "start", "", url],
    ]


def _open_browser(url: str) -> bool:
    """WSL2 tries wslview, powershell.exe Start-Process, cmd.exe /c start; elsewhere xdg-open. True when launched."""
    if _headless():
        return False
    wsl = _is_wsl()
    win_cwd = "/mnt/c" if wsl and Path("/mnt/c").is_dir() else None
    candidates = _wsl_browser_candidates(url) if wsl else [["xdg-open", url]]
    for cmd in candidates:
        cwd = win_cwd if wsl and cmd[0].lower().endswith(".exe") else None
        try:
            proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                    cwd=cwd)
        except OSError:
            continue
        try:
            code = proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            return True                                  # xdg-open can block until the browser exits: it was launched
        if code == 0:
            return True
    return False


def _ssh_hint(port: int) -> Optional[str]:
    if not (os.environ.get("SSH_CONNECTION") or os.environ.get("SSH_TTY")):
        return None
    return f"ssh -L {port}:127.0.0.1:{port} {getpass.getuser()}@{socket.gethostname()}"


def _print_link(port: int, url: str, opened: bool, *, setup: bool, can_wait: bool, no_browser: bool = False) -> None:
    bare = f"http://127.0.0.1:{port}"
    lead = "Finish setup in your browser:" if setup else "Ligandry is in your browser:"
    print()
    if opened:
        print(f"  {lead}   {bare}     (opened for you)")
        print(f"  Direct sign-in link (paste if another browser opened):   {url}")
    elif _headless():
        print(f"  {lead.rstrip(':')}, on any computer with a browser:   {url}")
    elif no_browser:                                                   # asked not to open one: nothing failed
        print(f"  {lead}   {url}")
    else:
        print(f"  Could not open a browser. Open this link yourself:   {url}")
    hint = _ssh_hint(port)
    if hint:
        print(f"  From another computer, first run:   {hint}")
    if can_wait:
        print("  Closed it by mistake? Press Enter here to open it again.")
    print("  You can close this window. Ligandry keeps running; stop it with: ligandry stop")


def _enter_stream(args) -> Optional[TextIO]:
    """Where Enter comes from: the terminal, or /dev/tty when the script arrived through a pipe (`curl | sh`)."""
    if args.no_wait:
        return None
    if sys.stdin.isatty():
        return sys.stdin
    if os.environ.get("LIGANDRY_BOOTSTRAP") == "1":
        try:
            return open("/dev/tty")
        except OSError:
            return None
    return None


def _wait_for_enter(stream: TextIO, info: dict, opener=_open_browser) -> None:
    """SEC-6: every Enter mints a new link and opens it; EOF or Ctrl+C ends the wait, never the server."""
    try:
        while stream.readline() != "":
            url = _fresh_link(info)
            if not url:
                print(f"  {NOT_RUNNING}")
                return
            print(f"  New link:   {url}     (opened for you)" if opener(url) else f"  New link, open it yourself:   {url}")
    except KeyboardInterrupt:
        print()


def _auto_web_from_checkout(prefix_root: Path) -> Optional[Path]:
    """When run directly from a source checkout whose ligandry/web is the placeholder, build apps/web into the data
    folder so `.venv/bin/ligandry` opens in one step without dirtying git status."""
    from .api.app import web_state

    apps_web = Path(__file__).resolve().parent.parent / "apps" / "web"
    if not (apps_web / "package.json").is_file():
        return None
    cache_web = get_data() / "web"
    if web_state(cache_web) == "built":
        return cache_web
    candidates = [shutil.which("node"), str(prefix_root / "tools" / "node" / "bin" / "node"),
                  str(DEFAULT_PREFIX / "tools" / "node" / "bin" / "node")]
    node_dir: Optional[Path] = None
    for cand in candidates:
        if not cand or not Path(cand).is_file() or not os.access(cand, os.X_OK):
            continue
        probe = subprocess.run([cand, "-e", 'process.exit(Number(process.versions.node.split(".")[0])>=22?0:1)'],
                               capture_output=True)
        cand_dir = Path(cand).parent
        if probe.returncode == 0 and ((cand_dir / "npm").is_file() or shutil.which("npm")):
            node_dir = cand_dir
            break
    if node_dir is None:
        return None
    env = {**os.environ, "PATH": f"{node_dir}{os.pathsep}{os.environ.get('PATH', '')}",
           "LIGANDRY_WEB_OUT": str(cache_web)}
    if not (apps_web / "node_modules").is_dir():
        ci = subprocess.run(["npm", "ci", "--no-audit", "--no-fund"], cwd=str(apps_web), env=env, capture_output=True)
        if ci.returncode != 0:
            return None
    built = subprocess.run(["npm", "run", "build"], cwd=str(apps_web), env=env, capture_output=True)
    if built.returncode == 0 and web_state(cache_web) == "built":
        say("ok", "Web interface", "built from apps/web")
        return cache_web
    return None


def _bring_up(args, *, setup: bool) -> int:
    try:
        from .api.app import NO_INTERFACE, web_dir, web_state
        from .api.session import link_for
    except ModuleNotFoundError as exc:
        say("bad", f"Ligandry {__version__}", f"server package '{exc.name}' is not installed in this Python environment")
        note('Install the server dependencies with:  pip install "ligandry[server]"  (or run ligandry-installer.sh)')
        return 1

    if _as_root(args):
        return 2
    bootstrap = os.environ.get("LIGANDRY_BOOTSTRAP") == "1"
    if args.prefix:
        os.environ["LIGANDRY_HOME"] = str(absolute_path(args.prefix))          # the server inherits it
    if setup and not bootstrap:
        print(f"\nLigandry setup  -  everything goes into {pretty(_prefix(args).root)}, no sudo needed\n")
    state = web_state(web_dir())
    if state == "placeholder" and not os.environ.get("LIGANDRY_WEB_DIR"):
        auto_web = _auto_web_from_checkout(_prefix(args).root)
        if auto_web is not None:
            os.environ["LIGANDRY_WEB_DIR"] = str(auto_web)                     # inherited by _start_server
            state = "built"
    if state != "built":
        say("bad", f"Ligandry {__version__}", NO_INTERFACE)
        note("(the web interface is missing)" if state == "missing" else "(the web interface is the build placeholder)")
        if state == "placeholder" and not os.environ.get("LIGANDRY_WEB_DIR") and (Path(__file__).resolve().parent.parent / "apps" / "web" / "package.json").is_file():
            note("From a git checkout, run ./install.sh once — it sets up everything and opens Ligandry automatically.")
        return 1
    if not bootstrap:
        major, minor = platform.python_version_tuple()[:2]
        say("ok", f"Ligandry {__version__}", f"ready (Python {major}.{minor})")
    info = _read_registration()
    if info and _alive(info) and info.get("version") and info.get("version") != __version__:
        say("busy", "Restarting", f"replacing running Ligandry {info['version']} with {__version__}")
        cmd_stop(args)
        info = None
    if info and _alive(info):
        url = _fresh_link(info)
        if not url:
            say("bad", "Running", f"Ligandry is running on port {info['port']} but this launcher cannot sign you in")
            note("Stop it and start again:   ligandry stop && ligandry open")
            return 1
        say("ok", "Running", f"Ligandry was already running on this computer only (port {info['port']})")
    else:
        if info:
            _forget_registration()
        port = _free_port(args.port)
        try:
            info, token = _start_server(port)
        except LaunchFailed as exc:
            say("bad", "Started", "Ligandry did not start")
            note(f"The last lines of {pretty(exc.log)}:")
            for line in exc.log.read_text(errors="replace").splitlines()[-20:]:
                note("  " + line)
            return 1
        url = link_for(port, token)
        busy = f" (port {port}; {args.port} was busy)" if port != args.port else ""
        say("ok", "Started", "Ligandry is running on this computer only" + busy)
    opened = False if args.no_browser else _open_browser(url)
    stream = _enter_stream(args)
    _print_link(info["port"], url, opened, setup=setup, can_wait=stream is not None, no_browser=bool(args.no_browser))
    if stream is not None:
        _wait_for_enter(stream, info)
    return 0


def cmd_setup(args) -> int:
    """Start the detached server and open the setup page (3.4.1). Exit 0 ready, 1 failed, 2 usage."""
    return _bring_up(args, setup=True)


def cmd_open(args) -> int:
    """Start Ligandry if it is stopped, open the browser, print a fresh link."""
    return _bring_up(args, setup=False)


def cmd_stop(args) -> int:
    info = _read_registration()
    if not info or not _is_our_server(info):          # a stale registration is forgotten; whatever process has its pid now is left alone
        if info:
            _forget_registration()
        print(NOT_RUNNING)
        return 0
    pid = int(info["pid"])
    os.kill(pid, signal.SIGTERM)
    for _ in range(100):
        if not _pid_alive(pid):
            break
        time.sleep(0.1)
    else:
        os.kill(pid, signal.SIGKILL)
    _forget_registration()
    say("ok", "Stopped", "Ligandry is no longer running")
    return 0


def _quit_soon() -> None:
    """DELETE /api/session (SEC-7): let the answer go out, forget the registration, then stop; uvicorn handles SIGTERM."""

    def stop() -> None:
        info = _read_registration()
        if info and info.get("pid") == os.getpid():
            _forget_registration()
        os.kill(os.getpid(), signal.SIGTERM)

    threading.Timer(0.3, stop).start()


def _engines_first_server(uvicorn):
    """uvicorn's server with one change: before it closes anything it ends what this server runs (every screen, every engine process
    group). uvicorn's own shutdown waits for each open connection to finish before it stops the application, and the page keeps
    an event stream open for as long as a screen runs, so a stop (`ligandry stop`, Quit, SIGTERM) used to end the server and leave the
    engines running, still writing into the screen's folder (F289, F138)."""
    class EnginesFirstServer(uvicorn.Server):
        async def shutdown(self, sockets=None):
            from .api import runstate

            await asyncio.to_thread(runstate.shutdown)
            await super().shutdown(sockets)

    return EnginesFirstServer


@contextlib.contextmanager
def _engines_first(uvicorn):
    """Make `uvicorn.run` build the server above for as long as the block lasts. `run` takes no server class, so the name it looks the
    class up by (`uvicorn.main.Server`) is swapped and put back; everything else about `uvicorn.run` stays as it was."""
    main = importlib.import_module("uvicorn.main")          # `uvicorn.main` the attribute is the function of that name
    base = getattr(main, "Server", None)
    if base is None:                                         # a uvicorn without that name: serve as before, and say what is lost
        print("[!!] Stopping Ligandry will not end running engines: this uvicorn does not build its server where Ligandry expects.", file=sys.stderr)
        yield
        return
    main.Server = _engines_first_server(uvicorn)
    try:
        yield
    finally:
        main.Server = base


def _end_orphaned_engines() -> None:
    """Engines that an earlier server left running when it died without ending them (SIGKILL, a crash) are ended before this one
    answers anything, so Continue never starts a second engine on the folder of the first. The account is a folder of small files in
    the data folder, one per engine group, kept by `ligandry.backends.local`."""
    from .backends.local import PROCESSES

    PROCESSES.attach(get_data() / "engine-processes")
    for entry in PROCESSES.reconcile():
        owner = f" for screen {entry['owner']}" if entry.get("owner") else ""
        print(f"Ended {Path(str(entry.get('cmd') or '?')).name} (process {entry.get('pid')}), which an earlier Ligandry left running{owner}.",
              file=sys.stderr)
    atexit.register(PROCESSES.terminate_all)         # a normal exit of this process leaves no engine behind either


def cmd_serve(args) -> int:
    import uvicorn

    from .api import session
    from .api.app import NO_INTERFACE, web_dir, web_state

    if _as_root(args):
        return 2
    if args.prefix:                                  # the API finds engines, runs and libraries through LIGANDRY_HOME
        os.environ["LIGANDRY_HOME"] = str(absolute_path(args.prefix))
    lan = _settings.lan_access_enabled()             # Settings, Advanced: other computers may connect (SEC-1)
    host = args.host or ("0.0.0.0" if lan else "127.0.0.1")
    if host not in LOOPBACK and not lan:            # SEC-1: this computer only, unless the setting says otherwise
        print(f"Ligandry serves this computer only: --host must be 127.0.0.1, localhost or ::1, not '{host}'. "
              f"Other computers may connect only when Settings, Advanced allows it.", file=sys.stderr)
        return 2
    if os.environ.get("LIGANDRY_NO_AUTH"):
        print("LIGANDRY_NO_AUTH is not supported and is ignored: every request needs a session.", file=sys.stderr)
    session.persist_to(get_data() / "sessions.json")
    if args.launcher:                                # the launcher's handshake: one JSON line on stdin
        handshake = json.loads(sys.stdin.readline() or "{}")
        session.add_token(handshake["token"])
        session.set_control_key(handshake["control"])
    session.on_quit = _quit_soon
    if web_state(web_dir()) != "built":
        print(f"[!!] Web interface   {NO_INTERFACE} (the API is served, the page is not)", file=sys.stderr)
    level = str((_settings.effective().get("advanced") or {}).get("log_level") or "info").lower()     # Log detail (Settings, Advanced)
    level = level if level in ("info", "debug") else "info"
    _end_orphaned_engines()
    with _engines_first(uvicorn):
        uvicorn.run("ligandry.api.app:app", host=host, port=args.port, reload=False, log_level=level, log_config=_server_log_config(level))
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="ligandry", description="Ligandry installer and launcher")
    p.add_argument("--version", action="version", version=__version__)
    p.add_argument("--prefix", help=f"install location (default {DEFAULT_PREFIX})")
    sub = p.add_subparsers(dest="cmd", required=False)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--prefix", default=argparse.SUPPRESS, help="install location")

    d = sub.add_parser("detect", parents=[common], help="show host hardware and tools"); d.add_argument("--json", action="store_true"); d.set_defaults(fn=cmd_detect)
    l = sub.add_parser("list", parents=[common], help="list components"); l.add_argument("--group"); l.add_argument("--json", action="store_true"); l.set_defaults(fn=cmd_list)
    i = sub.add_parser("install", parents=[common], help="install components (interactive when none are given)")
    i.add_argument("--with", dest="with_", action="append", metavar="IDS")
    i.add_argument("--without", action="append", metavar="IDS")
    i.add_argument("--defer", action="append", metavar="IDS", help="plan these parts for later: listed, left out of the sizes")
    i.add_argument("--text", action="store_true", help="plain lines, no progress line")
    i.add_argument("--profile", choices=sorted(PROFILES))
    i.add_argument("--dry-run", action="store_true", help="print the plan and exit")
    i.add_argument("-y", "--yes", action="store_true", help="do not ask before installing")
    i.add_argument("--json", action="store_true", help="one NDJSON event per line (scripts, CI)")
    i.add_argument("--allow-unsupported", action="store_true", help="try on a system Ligandry does not support (no support)")
    i.add_argument("--allow-root", action="store_true", help="run as the administrator anyway")
    i.set_defaults(fn=cmd_install)
    u = sub.add_parser("uninstall", parents=[common], help="remove components"); u.add_argument("components", nargs="+"); u.add_argument("--force", action="store_true"); u.set_defaults(fn=cmd_uninstall)
    sub.add_parser("status", parents=[common], help="show installed components").set_defaults(fn=cmd_status)
    sub.add_parser("doctor", parents=[common], help="verify installed components").set_defaults(fn=cmd_doctor)
    s = sub.add_parser("serve", parents=[common], help="run the API and web interface in this terminal")
    s.add_argument("--host", default=None, help="127.0.0.1 (default); 0.0.0.0 only when Settings, Advanced allows other computers")
    s.add_argument("--port", type=int, default=None, help="default: Settings, Advanced, port (8000)")
    s.add_argument("--allow-root", action="store_true", help="run as the administrator anyway")
    s.add_argument("--launcher", action="store_true", help=argparse.SUPPRESS)
    s.set_defaults(fn=cmd_serve)
    for name, text, fn in (("setup", "start Ligandry and finish setup in your browser", cmd_setup),
                           ("open", "open Ligandry in your browser (starts it when it is stopped)", cmd_open)):
        q = sub.add_parser(name, parents=[common], help=text)
        q.add_argument("--port", type=int, default=None, help="first port to try (default: Settings, Advanced, port, 8000)")
        q.add_argument("--no-browser", action="store_true", help="print the link instead of opening a browser")
        q.add_argument("--no-wait", action="store_true", help="return at once instead of waiting for Enter")
        q.add_argument("--allow-root", action="store_true", help="run as the administrator anyway")
        q.set_defaults(fn=fn)
    sub.add_parser("stop", parents=[common], help="stop the running Ligandry").set_defaults(fn=cmd_stop)
    up = sub.add_parser("update", parents=[common], help="check GitHub Releases for a newer Ligandry or install it")
    up.add_argument("--check", action="store_true", help="only check for a newer release without installing (default)")
    up.add_argument("-y", "--yes", action="store_true", help="download, verify SHA-256, and install the latest release wheel")
    up.add_argument("--json", action="store_true", help="print machine-readable JSON")
    up.add_argument("--allow-root", action="store_true", help="run as the administrator anyway")
    up.set_defaults(fn=cmd_update)
    return p


def _running_screens() -> int:
    """How many screens are running or waiting in this data folder; read-only, and 0 when there is no database yet."""
    db = get_data() / "ligandry.db"
    if not db.is_file():
        return 0
    try:
        with closing(sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2.0)) as conn:
            return int(conn.execute("SELECT COUNT(*) FROM runs WHERE status IN ('running', 'queued')").fetchone()[0])
    except sqlite3.Error:
        return 0


def _update_blocker(prefix: Prefix, server_running: bool) -> "Optional[updater.UpdateError]":
    """Why an update has to wait: an installation is running (the launcher would change under it), or a screen runs on the server the
    update would stop. A screen only counts when there is a server to stop: a leftover `running` row is nobody's work."""
    from . import updater

    lock = prefix.read_lock()
    if lock is not None and not lock.stale:
        return updater.UpdateError("E_LOCKED", "An installation is running.", status=409,
                                   cause=f"Installation {lock.install_id} is still running and the update would change Ligandry under it. Update when it has finished.")
    screens = _running_screens() if server_running else 0
    if screens:
        return updater.UpdateError("E_RUN_ACTIVE", "A screen is running." if screens == 1 else f"{screens} screens are running.", status=409,
                                   cause="Updating stops Ligandry, and that stops them. Wait until they finish, or stop them first.")
    return None


def cmd_update(args) -> int:
    """`ligandry update` (manual update control): checks GitHub Releases on request; installs only with `--yes`."""
    from . import updater

    if _as_root(args):
        return 2
    if args.prefix:
        os.environ["LIGANDRY_HOME"] = str(absolute_path(args.prefix))
    try:
        report = updater.check_latest_release()
    except updater.UpdateError as exc:
        if getattr(args, "json", False):
            print(json.dumps({"ok": False, "code": exc.code, "title": exc.title, "cause": exc.cause}))
        else:
            say("bad", "Update check", exc.title)
            if exc.cause:
                note(exc.cause)
        return 1

    if not getattr(args, "yes", False):
        if getattr(args, "json", False):
            print(json.dumps(report, indent=2))
            return 0
        if report["latest_version"] is None:
            say("ok", f"Ligandry {__version__}", report.get("note") or "no published releases found")
            return 0
        if report["update_available"]:
            say("busy", "Update available", f"Ligandry {report['latest_version']} is available (installed: {report['current_version']})")
            note(f"Release page: {report['html_url']}")
            note("Install it with:  ligandry update --yes")
        else:
            say("ok", f"Ligandry {__version__}", f"up to date (latest release: {report['latest_version']})")
        return 0

    if not report["update_available"]:
        if getattr(args, "json", False):
            print(json.dumps({**report, "updated": False}, indent=2))
        else:
            say("ok", f"Ligandry {__version__}", "already on the latest release")
        return 0

    if not report.get("wheel_url") or not report.get("sha256_url"):
        msg = f"Release {report.get('tag_name')} does not publish both a wheel and .sha256 checksum asset."
        if getattr(args, "json", False):
            print(json.dumps({"ok": False, "code": "E_ASSETS_MISSING", "title": msg}))
        else:
            say("bad", "Update", msg)
            note(f"See {report['html_url']}")
        return 1

    def refuse(exc: "updater.UpdateError", **extra) -> int:
        if getattr(args, "json", False):
            print(json.dumps({"ok": False, "code": exc.code, "title": exc.title, "cause": exc.cause, **extra}))
        else:
            say("bad", "Update", exc.title)
            if exc.cause:
                note(exc.cause)
        return 1

    # The running Ligandry is stopped only when nothing else can fail before the launcher changes (F123): the release is downloaded and
    # verified first, and a running screen or installation is a reason to wait, not something to cut off.
    info = _read_registration()
    was_running = bool(info and _is_our_server(info))
    busy = _update_blocker(_prefix(args), was_running)
    if busy is not None:
        return refuse(busy)
    try:
        prepared = updater.prepare_self_update(
            _prefix(args).root,
            wheel_url=report["wheel_url"],
            sha256_url=report["sha256_url"],
            target_version=report["latest_version"],
        )
    except updater.UpdateError as exc:
        return refuse(exc)
    stopped = False
    try:
        if was_running:
            cmd_stop(args)
            stopped = True
        installed = updater.install_prepared(prepared)
    except updater.UpdateError as exc:
        refuse(exc, **({"server_stopped": True} if stopped else {}))
        if stopped and not getattr(args, "json", False):
            note("Ligandry was stopped for the update and is not running. Start it again with:  ligandry open")
        return 1
    finally:
        prepared.cleanup()

    if getattr(args, "json", False):
        print(json.dumps({**report, "updated": True, **installed}, indent=2))
    else:
        say("ok", f"Ligandry {installed['installed_version']}", f"updated from {installed['previous_version']} (SHA-256 verified)")
        if was_running:
            note("Start Ligandry again with:  ligandry open")
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    home = os.environ.get("LIGANDRY_HOME")
    if home and (not os.path.isabs(home) or home.startswith("~")):   # the server starts in the data folder: a relative prefix names another one there (F120)
        os.environ["LIGANDRY_HOME"] = str(absolute_path(home))
    if args.cmd is None:                                 # `ligandry` with no subcommand opens the workbench
        args.cmd = "open"
        args.fn = cmd_open
        args.port = None
        args.no_browser = False
        args.no_wait = False
        args.allow_root = False
    if getattr(args, "port", None) is None and args.cmd in ("serve", "setup", "open"):
        if args.prefix:                                  # the settings file lives in the data folder of this prefix
            os.environ["LIGANDRY_HOME"] = str(absolute_path(args.prefix))
        try:
            args.port = _settings.port()
        except Exception:                                # noqa: BLE001  a damaged settings file never blocks a start
            args.port = 8000
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
