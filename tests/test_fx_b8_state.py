"""The install record, the install lock and the remembered step times (B8: F127, F133, F135), on the simulated host and scratch prefixes."""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

import pytest

from ligandry._testing import simulate
from ligandry.components import Catalog
from ligandry.installer import InstallError, Prefix, uninstall
from ligandry.installer.cli import build_installer


@pytest.fixture
def prefix(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_SIMULATE_HOST", "HF01")
    monkeypatch.setenv("LIGANDRY_SIM_TIME_SCALE", "0.002")
    monkeypatch.delenv("LIGANDRY_FAULT", raising=False)
    simulate.reset()
    p = Prefix(tmp_path / "prefix")
    p.write_state({"core": {"name": "core", "group": "core", "health": {"state": "verified"}},
                   "p2rank": {"name": "p2rank", "group": "extra", "health": {"state": "verified"}}})
    (p.component_dir("p2rank")).mkdir(parents=True)
    (p.component_dir("p2rank") / "prank").write_text("x")
    yield p
    simulate.reset()


def job(prefix, selected, install_id="b8b8b8b8b8b9", **extra):
    return {"install_id": install_id, "plan": None, "prefix": str(prefix.root), "source": "terminal", "dry_run": False, "selected": selected,
            "epoch": 1, "skip": [], **extra}


# ---- F127: the record is read and written as what it is, not as a copy taken at the start of a job -------------------------------
def test_a_removal_that_lands_during_an_install_is_not_written_back(prefix):
    """The job read state.json once and wrote the whole dict back after each part: a part removed meanwhile came back, without its files."""
    done = {}

    def on_event(event):
        if event["type"] == "component.started" and event.get("component") == "seqkit" and not done:
            done["removed"] = True
            state = prefix.read_state()                              # another process removes p2rank (record and files) ...
            state.pop("p2rank")
            prefix.write_state(state)
            for path in sorted(prefix.component_dir("p2rank").rglob("*"), reverse=True) + [prefix.component_dir("p2rank")]:
                path.rmdir() if path.is_dir() else path.unlink()

    finished = build_installer(job(prefix, ["seqkit"]), on_event=on_event).run(["seqkit"])
    assert finished["installed"] == ["seqkit"] and done
    state = prefix.read_state()
    assert sorted(state) == ["core", "seqkit"]                       # p2rank stays removed; seqkit and core are there
    assert not prefix.component_dir("p2rank").exists()


def test_an_uninstall_cannot_start_while_an_installation_holds_the_lock(prefix):
    caught = {}

    def on_event(event):
        if event["type"] == "component.started" and event.get("component") == "seqkit" and not caught:
            try:
                uninstall(Catalog.load(), "p2rank", prefix, log=lambda line: None, force=True)
            except InstallError as err:
                caught["err"] = err
            else:
                caught["err"] = None

    finished = build_installer(job(prefix, ["seqkit"]), on_event=on_event).run(["seqkit"])
    assert caught["err"] is not None and caught["err"].code == "E_LOCKED"
    assert sorted(prefix.read_state()) == ["core", "p2rank", "seqkit"] and (prefix.component_dir("p2rank") / "prank").exists()
    assert finished["installed"] == ["seqkit"]


def test_an_uninstall_takes_and_gives_back_the_lock_and_removes_record_and_files(prefix):
    held = {}
    original = Prefix.release_lock

    def spy(self, install_id):
        held["lock"] = self.read_lock()                              # what was on disk just before it was given back
        return original(self, install_id)

    Prefix.release_lock = spy
    try:
        uninstall(Catalog.load(), "p2rank", prefix, log=lambda line: None, force=True)
    finally:
        Prefix.release_lock = original
    assert held["lock"] is not None and held["lock"].pid == os.getpid() and held["lock"].face == "uninstall"
    assert sorted(prefix.read_state()) == ["core"] and not prefix.component_dir("p2rank").exists() and not prefix.lock_file.exists()


def test_two_writers_of_the_record_do_not_lose_each_others_entries(prefix):
    """`update_state` is a locked read-modify-write: sixteen threads each add their own part, and all sixteen are there."""
    def add(n):
        prefix.update_state(lambda state: state.__setitem__(f"part{n}", {"name": f"part{n}"}))

    threads = [threading.Thread(target=add, args=(n,)) for n in range(16)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert {f"part{n}" for n in range(16)} <= set(prefix.read_state()) and {"core", "p2rank"} <= set(prefix.read_state())


# ---- F133: a step's remembered time is its work, not the wait for the user ----------------------------------------------------------
KEY = "seqkit:0:github_release"


def run_seqkit(prefix, on_event=None, install_id="b8b8b8b8b8ba"):
    holder = {}
    events = []

    def sink(event):
        events.append(event)
        if on_event:
            on_event(event, holder["installer"])

    holder["installer"] = build_installer(job(prefix, ["seqkit"], install_id), on_event=sink)
    return holder["installer"].run(["seqkit"]), events


def test_the_time_a_step_waits_for_the_user_is_not_part_of_its_duration_nor_remembered(prefix, monkeypatch):
    """With the disk full the step pauses until the user frees space: that wait was counted as the step's work and remembered, and later
    estimates and progress weights on this machine were skewed by one pause."""
    monkeypatch.setenv("LIGANDRY_FAULT", "disk_full")
    simulate.reset()

    def on_event(event, installer):
        if event["type"] == "install.paused":
            threading.Timer(1.2, installer.resume).start()                # the user frees some space after about a second

    started = time.monotonic()
    finished, events = run_seqkit(prefix, on_event)
    waited = time.monotonic() - started
    assert finished["installed"] == ["seqkit"] and waited >= 1.0         # it really did wait
    step = next(e for e in events if e["type"] == "step.finished" and e["component"] == "seqkit" and e["step"] == 0)
    assert step["status"] == "ok" and step["duration_s"] < 0.6, step     # its work took a fraction of a second
    assert KEY not in prefix.remembered_durations()                      # a step that was paused is not a measurement


def test_a_step_that_was_retried_is_not_remembered_but_a_clean_one_is(prefix, monkeypatch):
    monkeypatch.setenv("LIGANDRY_FAULT", "host_down")                    # a host answers 504 once: the step is retried
    simulate.reset()
    finished, events = run_seqkit(prefix)
    assert finished["installed"] == ["seqkit"] and any(e["type"] == "step.retrying" for e in events)
    assert KEY not in prefix.remembered_durations()
    uninstall(Catalog.load(), "seqkit", prefix, log=lambda line: None, force=True)
    monkeypatch.delenv("LIGANDRY_FAULT")
    simulate.reset()
    run_seqkit(prefix, install_id="b8b8b8b8b8bb")
    assert prefix.remembered_durations()[KEY]["seconds"] >= 0
