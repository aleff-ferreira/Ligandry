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
