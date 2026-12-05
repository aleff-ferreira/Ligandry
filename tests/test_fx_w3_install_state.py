"""Wave 3, the installer: a paused install shows Resume whatever it also waits for (N077), and a step that waits for the person is not a
stalled step (N095).

N077: the state document of an install (API_CONTRACT 4.10) said `needs_input` whenever a system step was open, even after the install was
paused, so no client had a `paused` status to hang its Resume button on. A pause is the person's own act and is what Resume answers, so it
comes before `needs_input` (and `cancelling` still comes before both).

N095: the watchdog of a running step counts the time with no byte and no output line and, after `STALL_SECONDS`, says `step.stalled`
("no data for 45 s, still trying"). A step that paused because the disk is full has no byte and no line for as long as the person takes
to free space, and it said so. The wait is not the step's silence, and the clock of the silence starts again when the step does.

The pause is the one the simulated host makes (`LIGANDRY_FAULT=disk_full`), run in this process the way test_fx_b8_state runs it; the limit is
shortened through `LIGANDRY_STALL_SECONDS` and the pause is longer than it, so that the old watchdog had time to fire. Nothing asserts a duration.
"""

from __future__ import annotations

import threading
import time

from test_fx_b8_state import job, prefix  # noqa: F401  (prefix is a fixture)
from ligandry._testing import simulate
from ligandry._testing.simulate import SimulatedExecutor
from ligandry.installer import Prefix
from ligandry.installer.cli import build_installer
from ligandry.installer.jobs import state_from_events

ID = "w3w3w3w3w3w3"


def _events(*body):
    return [{"seq": n, "epoch": 1, "ts": f"2026-12-05T10:00:{n:02d}Z", "install_id": ID, **ev} for n, ev in enumerate(body)]


STARTED = {"type": "install.started", "components": ["core", "autogrid4"], "pid": 1, "face": "browser"}
SYSTEM_STEP = {"id": "needs:build-essential", "title": "AutoGrid4 needs a compiler", "lines": [], "check_ids": ["P12"],
               "command": {"text": "sudo apt install build-essential", "needs_root": True}}


def _status(tmp_path, *body, controls=None):
    doc = state_from_events(_events(STARTED, {"type": "component.started", "component": "autogrid4"}, *body),
                            install_id=ID, prefix=Prefix(tmp_path / "prefix"), alive=True, controls=controls)
    return doc["status"], doc


# ---- N077 ----------------------------------------------------------------------------------------------------------------------
def test_an_install_that_waits_for_a_system_step_says_so(tmp_path):
    status, doc = _status(tmp_path, {"type": "needs_input", "component": "autogrid4", "system_step": SYSTEM_STEP})
    assert status == "needs_input" and doc["needs_input"]["id"] == "needs:build-essential"


def test_a_pause_during_needs_input_is_paused_so_that_a_client_can_offer_resume(tmp_path):
    waiting = {"type": "needs_input", "component": "autogrid4", "system_step": SYSTEM_STEP}
    status, doc = _status(tmp_path, waiting, {"type": "install.paused", "reason": "requested", "at": {"component": "autogrid4", "step": 0}})
    assert status == "paused"
    assert doc["needs_input"]["id"] == "needs:build-essential"                  # what it waits for is still said: only the status leads with the pause
    resumed, _ = _status(tmp_path, waiting, {"type": "install.paused", "reason": "requested"}, {"type": "install.resumed", "component": "autogrid4"})
    assert resumed == "needs_input"                                              # Resume was answered: the system step is still open


def test_a_stop_still_comes_before_a_pause_and_before_needs_input(tmp_path):
    body = ({"type": "needs_input", "component": "autogrid4", "system_step": SYSTEM_STEP}, {"type": "install.paused", "reason": "requested"})
    status, _ = _status(tmp_path, *body, controls=[{"cmd": "stop", "at": "2026-12-05T10:01:00Z"}])
    assert status == "cancelling"


# ---- N095 ----------------------------------------------------------------------------------------------------------------------
class _After(SimulatedExecutor):
    """The simulated executor with a silent stretch (no byte, no line) before its `silent_call`-th attempt at a step: a host that stopped
    answering. The first attempt is the one that hits the full disk; the second is the one after the person freed some space."""

    def __init__(self, time_scale, silent_call, silent_for):
        super().__init__(time_scale)
        self.silent_call, self.silent_for, self.calls = silent_call, silent_for, 0

    def run_step(self, step, ctx):
        self.calls += 1
        if self.calls == self.silent_call:
            time.sleep(self.silent_for)
        return super().run_step(step, ctx)


def _run_seqkit(prefix, monkeypatch, *, fault, stall_s, silent_call=0, silent_for=0.0, pause_s=0.0):
    """Install seqkit on the simulated host in this process; `pause_s` is how long the person takes to answer a pause."""
    monkeypatch.setenv("LIGANDRY_STALL_SECONDS", str(stall_s))
    if fault:
        monkeypatch.setenv("LIGANDRY_FAULT", fault)
    else:
        monkeypatch.delenv("LIGANDRY_FAULT", raising=False)
    simulate.reset()
    holder, events = {}, []

    def sink(event):
        events.append(event)
        if event["type"] == "install.paused":
            threading.Timer(pause_s, holder["installer"].resume).start()

    holder["installer"] = installer = build_installer(job(prefix, ["seqkit"], "b8b8b8b8b8bd"), on_event=sink)
    installer.executor = _After(installer.executor.time_scale, silent_call, silent_for)
    return installer.run(["seqkit"]), events


def _stalls(events):
    return [e for e in events if e["type"] == "step.stalled"]


def test_a_step_that_waits_for_the_person_in_a_disk_full_pause_is_not_stalled(prefix, monkeypatch):
    finished, events = _run_seqkit(prefix, monkeypatch, fault="disk_full", stall_s=0.4, pause_s=1.6)        # 1.6 s of waiting, limit 0.4 s
    types = [e["type"] for e in events]
    assert finished["installed"] == ["seqkit"] and "install.paused" in types and "install.resumed" in types, "the step never paused"
    assert _stalls(events) == [], "a step waiting for the person was reported as stalled"


def test_the_silence_clock_starts_again_when_the_step_does(prefix, monkeypatch):
    """After the person answers, the step is quiet for 0.3 s, which is under the 0.4 s limit. A watchdog that only skipped the wait would
    still count the silence from the last line before the pause (more than a second ago) and call the step stalled."""
    finished, events = _run_seqkit(prefix, monkeypatch, fault="disk_full", stall_s=0.4, pause_s=1.0, silent_call=2, silent_for=0.3)
    assert finished["installed"] == ["seqkit"] and "install.resumed" in [e["type"] for e in events]
    assert _stalls(events) == []


def test_a_step_that_really_is_silent_is_still_reported_once(prefix, monkeypatch):
    finished, events = _run_seqkit(prefix, monkeypatch, fault=None, stall_s=0.4, silent_call=1, silent_for=1.0)
    stalls = _stalls(events)
    assert finished["installed"] == ["seqkit"]
    assert len(stalls) == 1 and stalls[0]["component"] == "seqkit" and stalls[0]["step"] == 0     # said once, not every 0.2 s
