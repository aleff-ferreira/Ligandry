"""The terminal face: renders the same install events the browser gets (UX_SPEC 3.4, I-4).

ASCII-safe (`[ok]`, `[..]`, `[!!]`), honours `NO_COLOR` by never colouring, plain lines when stdout is not a TTY or
`TERM=dumb`, a progress line updated in place only for a download that takes longer than 3 s, `--json` prints one
NDJSON event per line. Exit codes follow 3.3.
"""

from __future__ import annotations

import json
import os
import sys
import time
from typing import Any, Dict, Optional, TextIO

EXIT_CODES = {"success": 0, "failed": 1, "usage": 2, "needs_package": 3, "unsupported": 4, "network": 5, "disk": 6, "partial": 7, "cancelled": 130}


def human_bytes(n: Optional[float]) -> str:
    if n is None:
        return "?"
    for unit, size in (("GB", 1e9), ("MB", 1e6), ("KB", 1e3)):
        if n >= size:
            return f"{n / size:.1f} {unit}" if unit == "GB" else f"{n / size:.0f} {unit}"
    return f"{n:.0f} B"


def human_seconds(s: Optional[float]) -> str:
    if s is None:
        return "?"
    s = int(s)
    if s < 60:
        return f"{s} s"
    if s < 3600:
        return f"{s // 60} min {s % 60:02d} s"
    return f"{s // 3600} h {(s % 3600) // 60:02d} min"


def plain_line(event: Dict[str, Any]) -> Optional[str]:
    """One plain line per event worth a line (progress and log lines are left to the live renderer)."""
    t = event.get("type")
    c = event.get("component", "")
    if t == "component.started":
        return f"[install] {c} — {event.get('name', c)}"
    if t == "step.started":
        return f"[..] {c:<14} {event.get('n', 0) + 1}/{event.get('of', 1)} {event.get('title', '')}"
    if t == "step.retrying":
        err = event.get("error") or {}
        return f"[..] {c:<14} attempt {event.get('attempt')} of {event.get('of')}: {err.get('cause') or err.get('title', '')}; next retry in {human_seconds(event.get('delay_s'))}"
    if t == "component.verifying":
        return f"[..] {c:<14} checking that it really works"
    if t == "component.finished":
        status = event.get("status")
        if status == "installed":
            return f"[ok] {c:<14} ready" + (f"  ({event['version']})" if event.get("version") else "")
        if status == "skipped":
            return f"[skip] {c} already installed"
        if status == "installed_not_working":
            return f"[!!] {c:<14} installed but cannot start ({event.get('code')})"
        if status == "not_attempted":
            return f"[  ] {c:<14} {'skipped' if event.get('reason') == 'skipped' else 'waiting - ' + str(event.get('reason', ''))}"
        if status == "cancelled":
            return f"[!!] {c:<14} stopped"
        return f"[!!] {c:<14} failed ({event.get('code')}): {event.get('message', '')}"
    if t == "rollback.started":
        return f"[rollback] removing the partial install of {c}"
    if t == "error":
        err = event.get("error") or event
        return f"[!!] {err.get('code')}: {err.get('title', '')}. {err.get('cause', '')}".rstrip()
    if t == "step.stalled":
        return f"[..] {c:<14} no data for {event.get('since_s')} s. Still trying (attempt {event.get('attempt')} of {event.get('max_attempts')}, next retry in {human_seconds(event.get('next_retry_s'))})"
    if t == "needs_input":
        cmds = "; ".join(cmd.get("text", "") for cmd in event.get("commands", []))
        return f"[!!] {c:<14} needs a system package. Run: {cmds}"
    if t == "install.paused":
        return f"[..] paused ({event.get('reason')})"
    if t == "install.resumed":
        return "[..] resumed"
    if t == "install.finished":
        return f"[done] {event.get('status')}: {len(event.get('installed', []))} ready, {len(event.get('failed', []))} failed, {len(event.get('skipped', []))} already installed"
    return None


def ndjson(event: Dict[str, Any]) -> str:
    return json.dumps(event, default=str, separators=(",", ":"))


def exit_code(finished: Optional[Dict[str, Any]]) -> int:
    """The exit code of 3.3 for an install.finished event."""
    if not finished:
        return EXIT_CODES["failed"]
    status = finished.get("status")
    if status == "success":
        return EXIT_CODES["success"]
    if status == "cancelled":
        return EXIT_CODES["cancelled"]
    codes = {e.get("code") for e in (finished.get("errors") or {}).values()}
    if codes and codes <= {"E_NET_UNREACHABLE", "E_NET_HOST", "E_TLS"}:
        return EXIT_CODES["network"]
    if codes == {"E_DISK_FULL"}:
        return EXIT_CODES["disk"]
    if codes == {"E_SUDO_NEEDED"}:
        return EXIT_CODES["needs_package"]
    return EXIT_CODES["partial"] if status == "partial" else EXIT_CODES["failed"]


class TerminalRenderer:
    """Consumes install events and writes the terminal face."""

    def __init__(self, stream: TextIO = sys.stdout, json_mode: bool = False, tty: Optional[bool] = None):
        self.stream, self.json_mode = stream, json_mode
        self.tty = (stream.isatty() if tty is None else tty) and os.environ.get("TERM") != "dumb"
        self._progress_started: Dict[str, float] = {}
        self._progress_shown = False
        self._last_progress_line = 0.0

    def __call__(self, event: Dict[str, Any]) -> None:
        if self.json_mode:
            self.stream.write(ndjson(event) + "\n")
            self.stream.flush()
            return
        if event.get("type") == "step.progress":
            self._progress(event)
            return
        line = plain_line(event)
        if line:
            if self._progress_shown:
                self.stream.write("\n")
                self._progress_shown = False
            self.stream.write(line + "\n")
            self.stream.flush()

    def _progress(self, event: Dict[str, Any]) -> None:
        key = f"{event.get('component')}:{event.get('step')}"
        started = self._progress_started.setdefault(key, time.monotonic())
        if time.monotonic() - started < 3.0:
            return                                        # a quick download gets no progress line
        text = f"[..] {event.get('component', ''):<14} {event.get('phase', '')}"
        if event.get("bytes_total"):
            pct = 100.0 * (event.get("bytes_done") or 0) / event["bytes_total"]
            text += f" {human_bytes(event.get('bytes_done'))} of {human_bytes(event['bytes_total'])} {pct:3.0f}%"
            if event.get("rate_bps"):
                text += f" {human_bytes(event['rate_bps'])}/s"
            if event.get("eta_s") is not None:
                text += f" about {human_seconds(event['eta_s'])} left"
        elif event.get("percent") is not None:
            text += f" {event['percent']}%"
        else:
            text += f" {human_seconds(event.get('elapsed_s'))} so far" + (f", {event['lines']} lines" if event.get("lines") else "")
        if self.tty:
            self.stream.write("\r" + text[:120].ljust(120))
            self._progress_shown = True
        elif time.monotonic() - self._last_progress_line >= 5.0:
            self.stream.write(text + "\n")
            self._last_progress_line = time.monotonic()
        self.stream.flush()


def plan_text(plan: Dict[str, Any], system_line: str) -> str:
    """The plan as the CLI prints it (3.4.5), from the InstallPlan document of API_CONTRACT 4.8."""
    lines = [f"Plan for this computer ({system_line})"]
    for c in plan["components"]:
        if c["status"] == "installed":
            lines.append(f"  {c['id']:<14}{c['why']:<44} already installed")
            continue
        if c["status"] == "deferred":
            lines.append(f"  {c['id']:<14}{c['why']:<44} later")
            continue
        if c["status"] == "excluded":
            lines.append(f"  {c['id']:<14}not installed: {c.get('reason') or 'cannot run on this computer'}")
            continue
        compat = c.get("compatibility") or {}
        words = compat.get("status", "ok")
        note = ("; ".join(compat.get("notes") or []))[:60]
        size = human_bytes(c["download_bytes"])
        extra = [s["title"] for s in c["steps"] if s["type"] in ("micromamba", "python")]
        adds = f"  (adds {', '.join(extra)})" if extra else ""
        lines.append(f"  {c['id']:<14}{c['why']:<44}{size:>8}   {words}{('  ' + note) if note else ''}{adds}")
    for e in plan["excluded"]:
        if not any(c["id"] == e["id"] for c in plan["components"]):
            lines.append(f"  {e['id']:<14}not installed: {e['reason']}")
    t = plan["totals"]
    disk = plan["disk"]
    mount = (disk.get("by_mount") or [{}])[0]
    free = f"You have {human_bytes(mount['free_bytes'])} free." if mount.get("free_bytes") else ""
    when = (f" About {human_seconds(t['seconds'][0])} to {human_seconds(t['seconds'][1])} ({t['evidence'].replace('_', ' ')})."
            if t.get("seconds") else " No time estimate yet.")
    lines.append(f"Download about {human_bytes(t['download_bytes'])}. Disk about {human_bytes(t['disk_bytes'])}. {free}{when}")
    lines.append("Sites contacted: " + ", ".join(h["host"] for h in plan["hosts"]) if plan["hosts"] else "Sites contacted: none")
    lines.append("Will not touch: " + ", ".join(w for w in plan["will_not_touch"] if not w.endswith(".")) + ". Never uses sudo.")
    card = (plan.get("prerequisites") or {}).get("system_step")
    if card:
        lines.append(f"[!!] {card['title']}\n     Run this once, then check again:  {card['command']['text']}")
    for b in plan["blockers"]:
        if b.get("code") == "E_SUDO_NEEDED":
            continue
        lines.append(f"[!!] {b['title']}. {b.get('cause') or ''} {b.get('effect') or ''}".rstrip())
    return "\n".join(lines)
