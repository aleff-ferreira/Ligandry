"""`screenforge` command line: detect, list, install, uninstall, status, doctor, serve."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import List, Optional

from . import __version__
from .components import PROFILES, Catalog, rate
from .installer import DEFAULT_PREFIX, InstallError, Prefix, install, uninstall
from .system import detect

ICON = {"ok": "✓", "caveats": "!", "unavailable": "✗"}


def _prefix(args) -> Prefix:
    return Prefix(Path(args.prefix).expanduser() if args.prefix else DEFAULT_PREFIX)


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


def cmd_list(args) -> int:
    catalog, info, prefix = Catalog.load(), detect(), _prefix(args)
    installed = set(prefix.installed())
    rows = []
    for c in catalog.components.values():
        if args.group and c.group != args.group:
            continue
        compat = rate(c, info)
        rows.append((c.group, c.id, c.name, c.size_mb, compat, c.id in installed))
    if args.json:
        print(json.dumps([{"id": r[1], "name": r[2], "group": r[0], "size_mb": r[3],
                           "status": r[4].status, "reasons": r[4].reasons,
                           "remote_possible": r[4].remote_possible, "installed": r[5]} for r in rows], indent=2))
        return 0
    for group, cid, name, size, compat, inst in sorted(rows):
        print(f"[{'x' if inst else ' '}] {ICON[compat.status]} {cid:<18} {group:<8} {size:>6} MB  {name}")
        for reason in compat.reasons:
            print(f"        └ {reason}")
    print("\n✓ compatible   ! works with caveats (a remote backend can help)   ✗ unavailable on this host")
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
    catalog, info, prefix = Catalog.load(), detect(), _prefix(args)
    selected: List[str] = []
    if args.profile:
        selected += PROFILES[args.profile]
    if args.with_:
        selected += [c for part in args.with_ for c in part.split(",") if c]
    if not selected:
        if not sys.stdin.isatty():
            print("Nothing selected. Use --with, --profile, or run interactively.", file=sys.stderr)
            return 2
        selected = _interactive_select(catalog, info)
    skip = {c for part in (args.without or []) for c in part.split(",")}
    selected = [c for c in selected if c not in skip] or ["core"]
    plan = catalog.resolve(selected)
    total = sum(c.size_mb for c in plan)
    print(f"Install plan ({total} MB) into {prefix.root}:")
    for c in plan:
        compat = rate(c, info)
        print(f"  {ICON[compat.status]} {c.id}")
        for reason in compat.reasons:
            print(f"      └ {reason}")
    if not (args.yes or args.dry_run) and sys.stdin.isatty():
        if input("Proceed? [Y/n] ").strip().lower() in ("n", "no"):
            return 1
    try:
        install(catalog, selected, prefix, dry_run=args.dry_run, system=info)
    except InstallError as exc:
        print(f"\nInstall failed: {exc}", file=sys.stderr)
        return 1
    return 0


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
    print(f"Prefix: {prefix.root}")
    state = prefix.read_state()
    for cid in sorted(state):
        print(f"  ✓ {cid}")
    if not state:
        print("  (nothing installed)")
    return 0


def cmd_doctor(args) -> int:
    catalog, prefix = Catalog.load(), _prefix(args)
    bad = 0
    for cid in prefix.installed():
        comp = catalog.components.get(cid)
        missing = [p for p in (prefix.component_dir(cid),) if not p.exists()]
        if comp is None or missing:
            bad += 1
            print(f"  ✗ {cid}: files missing — reinstall with `screenforge uninstall {cid} && screenforge install --with {cid}`")
        else:
            print(f"  ✓ {cid}")
    return 1 if bad else 0


def cmd_serve(args) -> int:
    import uvicorn
    uvicorn.run("screenforge.api.app:app", host=args.host, port=args.port, reload=False)
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="screenforge", description="ScreenForge installer and launcher")
    p.add_argument("--version", action="version", version=__version__)
    p.add_argument("--prefix", help=f"install location (default {DEFAULT_PREFIX})")
    sub = p.add_subparsers(dest="cmd", required=True)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--prefix", default=argparse.SUPPRESS, help="install location")

    d = sub.add_parser("detect", parents=[common], help="show host hardware and tools"); d.add_argument("--json", action="store_true"); d.set_defaults(fn=cmd_detect)
    l = sub.add_parser("list", parents=[common], help="list components"); l.add_argument("--group"); l.add_argument("--json", action="store_true"); l.set_defaults(fn=cmd_list)
    i = sub.add_parser("install", parents=[common], help="install components (interactive when none are given)")
    i.add_argument("--with", dest="with_", action="append", metavar="IDS")
    i.add_argument("--without", action="append", metavar="IDS")
    i.add_argument("--profile", choices=sorted(PROFILES))
    i.add_argument("--dry-run", action="store_true"); i.add_argument("-y", "--yes", action="store_true")
    i.set_defaults(fn=cmd_install)
    u = sub.add_parser("uninstall", parents=[common], help="remove components"); u.add_argument("components", nargs="+"); u.add_argument("--force", action="store_true"); u.set_defaults(fn=cmd_uninstall)
    sub.add_parser("status", parents=[common], help="show installed components").set_defaults(fn=cmd_status)
    sub.add_parser("doctor", parents=[common], help="verify installed components").set_defaults(fn=cmd_doctor)
    s = sub.add_parser("serve", parents=[common], help="start the API and web UI"); s.add_argument("--host", default="127.0.0.1"); s.add_argument("--port", type=int, default=8000); s.set_defaults(fn=cmd_serve)
    return p


def main(argv: Optional[List[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
