"""The terminal face of the installer and the entry point of the detached install job (UX_SPEC 3.4, I-4, I-5).

`python -m ligandry.installer --job <file>` is what `POST /api/install` starts in its own session: it reads the job
file the API wrote (the plan, the selection, the source, whether it resumes), runs the `Installer`, journals every
event and prints them as NDJSON (`--json`) or as the plain terminal lines. `main()` is the whole `ligandry install`
face (plan, `Proceed?`, events, exit codes of 3.3) for `ligandry/cli.py` to delegate to: it is a plain consumer of
the same events the browser renders, so the two faces cannot disagree.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import threading
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from ..components import Catalog
from ..system import current_system
from .engine import Installer, RealExecutor
from .errors import InstallError
from .plan import build_plan, normalise_selection, plan_hash
from .render import EXIT_CODES, TerminalRenderer, exit_code, plan_text
from .state import Prefix, get_home, read_journal, summarize_journal

EXIT_BY_CODE = {"E_SUDO_NEEDED": "needs_package", "E_UNSUPPORTED_OS": "unsupported", "E_NET_UNREACHABLE": "network", "E_NET_HOST": "network",
                "E_TLS": "network", "E_DISK_FULL": "disk", "E_CANCELLED": "cancelled", "E_LOCKED": "failed", "E_NO_FETCHER": "needs_package"}


def _executor(fixture: Optional[str]):
    if fixture:
        from .._testing.simulate import simulated_executor            # excluded from the wheel; only with the flag (SEC-9)
        return simulated_executor(fixture)
    return RealExecutor()


def _register_verifiers() -> None:
    """The real smoke tests (an engine docks a tiny molecule) register themselves with the installer when present."""
    try:
        from ..engines.selftest import register_verifiers
        register_verifiers()
    except Exception:        # noqa: BLE001  without the engines package the component `check` commands still run
        pass


def build_installer(job: Dict[str, Any], *, on_event: Optional[Callable[[dict], None]] = None, log: Optional[Callable[[str], None]] = None) -> Installer:
    """An `Installer` for a job file: catalog, host (real or simulated), executor, resume summary, control file."""
    prefix = Prefix(Path(job["prefix"]))
    fixture = os.environ.get("LIGANDRY_SIMULATE_HOST")
    system = current_system(prefix.root)
    catalog = Catalog.load()
    resume = None
    journal = prefix.journal_file(job["install_id"])
    if job.get("resume") and journal.exists():
        resume = summarize_journal(read_journal(journal))
    repair = job.get("repair") or {}
    if repair.get("component") and not job.get("dry_run"):
        _prepare_repair(prefix, catalog, repair)
    if not fixture:
        _register_verifiers()
    delay_scale = 1.0
    stall = float(os.environ.get("LIGANDRY_STALL_SECONDS", "45"))
    if fixture:
        from .._testing.simulate import load_fixture
        delay_scale = float(os.environ.get("LIGANDRY_SIM_TIME_SCALE", load_fixture(fixture).get("time_scale", 0.01)))
    return Installer(catalog, prefix, system, install_id=job["install_id"], face=job.get("source", "browser"), on_event=on_event, log=log,
                     dry_run=bool(job.get("dry_run")), executor=_executor(fixture), delay_scale=delay_scale, resume=resume,
                     plan_hash=(job.get("plan") or {}).get("plan_hash"), selection=job.get("selection"), plan_doc=job.get("plan"),
                     epoch=int(job.get("epoch") or 1), stall_seconds=stall, skip=set(job.get("skip") or []),
                     control_file=prefix.control_file(job["install_id"]) if not job.get("dry_run") else None)


def _prepare_repair(prefix: Prefix, catalog: Catalog, repair: Dict[str, Any]) -> None:
    """Repair re-runs the failing steps with the files kept; rebuild starts the hardware-bound component from nothing (S42)."""
    cid = repair["component"]
    state = prefix.read_state()
    state.pop(cid, None)
    prefix.write_state(state)
    if repair.get("mode") == "rebuild":
        import shutil

        from .steps import component_paths
        comp = catalog.components.get(cid)
        if comp is not None:
            for path in component_paths(prefix, comp):
                shutil.rmtree(path, ignore_errors=True)
        durations = prefix.remembered_durations()
        for key in [k for k in durations if k.startswith(cid + ":")]:
            durations.pop(key)
        prefix.install_dir.mkdir(parents=True, exist_ok=True)
        prefix.durations_file.write_text(json.dumps(durations, indent=2, sort_keys=True))


def run_job(job_file: Path, *, json_mode: bool = True, stream=None) -> int:
    """The detached job: run the installer described by `job_file`, print the events, return the exit code of 3.3."""
    job = json.loads(Path(job_file).read_text())
    renderer = TerminalRenderer(stream or sys.stdout, json_mode=json_mode)
    installer = build_installer(job, on_event=renderer)
    selected = job.get("only") or job.get("selected") or []
    _install_signal_handlers(installer)
    try:
        finished = installer.run(selected)
    except InstallError as err:
        renderer({"type": "error", "component": None, "step": None, "code": err.code, "error": {"code": err.code, "title": str(err), "cause": None, "effect": None,
                                                                                                   "fixes": err.fixes, "raw": err.raw_tail or None, "subject": err.subject,
                                                                                                   "severity": "failure"}, "raw_tail": []})
        return EXIT_CODES.get(EXIT_BY_CODE.get(err.code, "failed"), 1)
    return exit_code(finished)


def _install_signal_handlers(installer: Installer) -> None:
    """SIGTERM (the launcher's stop, a logout) ends the job cleanly; the journal keeps what finished (S32)."""
    def on_term(signum, frame) -> None:            # noqa: ARG001
        installer.cancel()
    try:
        signal.signal(signal.SIGTERM, on_term)
    except (ValueError, OSError):                    # not the main thread (tests)
        pass


# ---- `ligandry install` as a plain consumer of the same events (3.4.5) ------------------------------------------------------
def _system_line(system) -> str:
    gpu = f", {system.gpus[0].name} {system.gpus[0].memory_mb // 1024} GB" if system.gpus else ", no NVIDIA GPU"
    return f"Ubuntu {system.distro_version}{' on WSL2' if system.wsl else ''}{gpu}" if system.distro == "ubuntu" else f"{system.distro} {system.distro_version}{gpu}"


def _ask(prompt: str, default_yes: bool) -> bool:
    if not sys.stdin.isatty():
        return default_yes
    answer = input(prompt).strip().lower()
    if not answer:
        return default_yes
    return answer in ("y", "yes")


def main(argv: Optional[List[str]] = None, stream=None) -> int:
    """`ligandry install [--profile P] [--with IDS] [--without IDS] [--defer IDS] [--prefix DIR] [--dry-run] [-y] [--json] [--text]`.

    Prints the plan (3.4.5), asks `Proceed? [Y/n]` on a terminal, then runs the install in this process and renders
    the events; `--json` prints NDJSON, the same objects the browser receives. Exit codes follow 3.3.
    """
    parser = argparse.ArgumentParser(prog="ligandry install", description="install Ligandry components into your own folder; never uses sudo")
    parser.add_argument("--profile")
    parser.add_argument("--with", dest="with_", action="append", default=[], metavar="IDS")
    parser.add_argument("--without", action="append", default=[], metavar="IDS")
    parser.add_argument("--defer", action="append", default=[], metavar="IDS")
    parser.add_argument("--prefix")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("-y", "--yes", action="store_true")
    parser.add_argument("--json", action="store_true", help="one NDJSON event per line (the schema of the install stream)")
    parser.add_argument("--text", action="store_true", help="plain lines, no progress line")
    parser.add_argument("--allow-unsupported", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--job", help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    out = stream or sys.stdout
    if args.job:
        return run_job(Path(args.job), json_mode=args.json or not out.isatty(), stream=out)
    if args.prefix:
        os.environ["LIGANDRY_HOME"] = str(Path(args.prefix).expanduser())
    prefix = Prefix(get_home())
    system = current_system(prefix.root)
    catalog = Catalog.load()
    split = lambda parts: [c for part in parts for c in part.split(",") if c]           # noqa: E731
    selection = normalise_selection({"profile": args.profile, "with": split(args.with_), "without": split(args.without), "defer": split(args.defer)})
    if not selection["profile"] and not selection["with"]:
        print("Nothing selected. Use --with IDS or --profile NAME.", file=sys.stderr)
        return EXIT_CODES["usage"]
    try:
        plan = build_plan(catalog, system, prefix, selection)
    except KeyError as exc:
        print(str(exc).strip("'"), file=sys.stderr)
        return EXIT_CODES["usage"]
    if not args.json:
        print(plan_text(plan, _system_line(system)), file=out)
    if args.dry_run:
        if args.json:
            print(json.dumps({"type": "install.plan", "plan": plan}, default=str), file=out)
        return EXIT_CODES["success"]
    if not plan["can_start"]:
        if plan["prerequisites"]["system_step"]:
            return EXIT_CODES["needs_package"]
        codes = {b["code"] for b in plan["blockers"]}
        if codes & {"E_DISK_FULL"}:
            return EXIT_CODES["disk"]
        if codes & {"E_NET_UNREACHABLE"}:
            return EXIT_CODES["network"]
        return EXIT_CODES["failed"] if plan["blockers"] else EXIT_CODES["success"]
    if not args.yes and not _ask("Proceed? [Y/n] ", True):
        return EXIT_CODES["cancelled"]
    job = {"install_id": None, "plan": plan, "selection": selection, "prefix": str(prefix.root), "source": "terminal", "dry_run": False,
           "selected": [c["id"] for c in plan["components"] if c["status"] == "planned"],
           "skip": [c["id"] for c in plan["components"] if c["status"] == "deferred"], "resume": False, "epoch": 1}
    from .state import unique_install_id
    job["install_id"] = unique_install_id()
    renderer = TerminalRenderer(out, json_mode=args.json, tty=False if args.text else None)
    installer = build_installer(job, on_event=renderer)
    interrupts = {"n": 0}

    def on_interrupt(signum, frame) -> None:        # noqa: ARG001
        interrupts["n"] += 1
        if interrupts["n"] >= 2:
            installer.cancel()
            return
        answer = ""
        if sys.stdin.isatty():
            print("\nStop installing? [k]eep going, [s]top and clean up, [p]ause ", end="", flush=True)
            try:
                answer = sys.stdin.readline().strip().lower()[:1]
            except (OSError, ValueError):
                answer = "s"
        if answer == "s" or not sys.stdin.isatty():
            installer.cancel()
        elif answer == "p":
            installer.pause()
            print("Paused at the next step boundary. Press Ctrl+C again to stop, or Enter to resume.", flush=True)
            threading.Thread(target=lambda: (sys.stdin.readline(), installer.resume()), daemon=True).start()

    try:
        signal.signal(signal.SIGINT, on_interrupt)
    except (ValueError, OSError):
        pass
    try:
        finished = installer.run(job["selected"])
    except InstallError as err:
        print(f"[!!] {err.code}: {err}", file=sys.stderr)
        return EXIT_CODES.get(EXIT_BY_CODE.get(err.code, "failed"), 1)
    return exit_code(finished)
