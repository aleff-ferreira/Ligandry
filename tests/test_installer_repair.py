"""Repair and rebuild of an installed part, on the simulated host (UX_SPEC S42, 3.14; F124).

The install record is the truth about what is installed: a repair that fails or is cancelled must leave the part
exactly as it was (record and files), a successful one replaces the record, and only a rebuild may remove files. The job
takes the install lock before it changes anything, so a refused job changes nothing at all.
"""

import json
import os
from pathlib import Path

import pytest

from ligandry._testing import simulate
from ligandry.installer import InstallError, Prefix
from ligandry.installer.cli import build_installer

CID = "seqkit"
OLD = {"name": "seqkit", "group": "extra", "version": "2.9", "health": {"state": "verified"}, "installed_at": "2026-01-01T00:00:00Z",
       "install_id": "0ld0ld0ld0ld"}


@pytest.fixture
def prefix(monkeypatch, tmp_path):
    """A scratch prefix on the simulated host with core and seqkit installed, seqkit's files on disk."""
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_SIMULATE_HOST", "HF01")
    monkeypatch.setenv("LIGANDRY_SIM_TIME_SCALE", "0.002")
    monkeypatch.delenv("LIGANDRY_FAULT", raising=False)
    simulate.reset()
    p = Prefix(tmp_path / "prefix")
    p.write_state({"core": {"name": "core", "group": "core", "health": {"state": "verified"}}, CID: dict(OLD)})
    (p.component_dir(CID) / "bin").mkdir(parents=True)
    (p.component_dir(CID) / "bin" / "seqkit").write_text("the old binary")
    yield p
    simulate.reset()


def job(prefix, mode="repair", install_id="b8b8b8b8b8b8", **extra):
    return {"install_id": install_id, "plan": None, "prefix": str(prefix.root), "source": "browser", "dry_run": False, "selected": [CID],
            "only": [CID], "repair": {"component": CID, "mode": mode}, "epoch": 1, "skip": [], **extra}


def run_repair(prefix, mode="repair", cancel_at=None, **extra):
    """Run the repair job the way `python -m ligandry.installer --job` does; `cancel_at` names the event type that cancels it."""
    holder = {}

    def on_event(event):
        if cancel_at and event["type"] == cancel_at and "installer" in holder:
            holder["installer"].cancel()

    installer = holder["installer"] = build_installer(job(prefix, mode, **extra), on_event=on_event)
    return installer.run([CID])


def old_binary(prefix) -> bool:
    return (prefix.component_dir(CID) / "bin" / "seqkit").is_file()


def test_a_repair_that_fails_leaves_the_record_and_the_files(prefix, monkeypatch):
    monkeypatch.setenv("LIGANDRY_FAULT", "net_down")
    simulate.reset()
    finished = run_repair(prefix)
    assert finished["failed"] == [CID] and finished["status"] in ("partial", "failed")
    state = prefix.read_state()
    assert state[CID] == OLD                                              # the record is exactly what it was: still installed
    assert old_binary(prefix) and (prefix.component_dir(CID) / "bin" / "seqkit").read_text() == "the old binary"
    assert "core" in state


def test_a_repair_that_is_cancelled_keeps_the_record_and_never_deletes_the_files(prefix):
    finished = run_repair(prefix, cancel_at="step.started")
    assert finished["status"] == "cancelled"
    assert prefix.read_state()[CID] == OLD
    assert old_binary(prefix)                                             # rollback is for what a job created, never for what was there


def test_a_cancelled_repair_does_not_announce_a_rollback(prefix):
    events = []
    holder = {}

    def on_event(event):
        events.append(event)
        if event["type"] == "step.started":
            holder["installer"].cancel()

    installer = holder["installer"] = build_installer(job(prefix), on_event=on_event)
    installer.run([CID])
    assert not [e for e in events if e["type"].startswith("rollback.")]
    done = next(e for e in events if e["type"] == "component.finished" and e["component"] == CID)
    assert done["status"] == "cancelled" and done["rolled_back"] is False


def test_a_rebuild_that_is_cancelled_still_removes_the_files_it_started_again(prefix):
    finished = run_repair(prefix, mode="rebuild", cancel_at="step.started")
    assert finished["status"] == "cancelled"
    assert not old_binary(prefix) and not prefix.component_dir(CID).exists()
    assert CID in prefix.read_state()                                     # the record stays until something verified replaces it


def test_a_successful_repair_replaces_the_record_and_keeps_working_files(prefix):
    finished = run_repair(prefix)
    assert finished["status"] == "success" and finished["installed"] == [CID]
    entry = prefix.read_state()[CID]
    assert entry["install_id"] == "b8b8b8b8b8b8" and entry["installed_at"] != OLD["installed_at"]
    assert entry["health"]["state"] in ("verified", "unverified") and entry["steps"]
    assert prefix.component_dir(CID).is_dir()
    assert "core" in prefix.read_state() and not prefix.lock_file.exists()


def test_a_successful_rebuild_replaces_the_record_and_forgets_the_remembered_durations(prefix):
    prefix.install_dir.mkdir(parents=True, exist_ok=True)
    prefix.durations_file.write_text(json.dumps({f"{CID}:0:github_release": {"seconds": 999.0}, "core:0:venv": {"seconds": 5.0}}))
    finished = run_repair(prefix, mode="rebuild")
    assert finished["status"] == "success"
    assert not old_binary(prefix) or "simulated" in (prefix.component_dir(CID) / "bin" / "seqkit").read_text()   # rebuilt, not the old file
    durations = prefix.remembered_durations()
    assert durations.get(f"{CID}:0:github_release", {}).get("seconds") != 999.0 and durations["core:0:venv"]["seconds"] == 5.0
    assert prefix.read_state()[CID]["install_id"] == "b8b8b8b8b8b8"


def test_a_job_that_cannot_take_the_lock_changes_nothing_not_even_a_rebuild(prefix):
    prefix.lock_file.write_text(json.dumps({"pid": os.getpid(), "install_id": "aaaaaaaaaaaa", "started_at": "2026-12-01T00:00:00Z", "face": "browser"}))
    before = (prefix.state_file.read_text(), sorted(p.name for p in prefix.component_dir(CID).rglob("*")))
    with pytest.raises(InstallError) as caught:
        run_repair(prefix, mode="rebuild")
    assert caught.value.code == "E_LOCKED"
    assert (prefix.state_file.read_text(), sorted(p.name for p in prefix.component_dir(CID).rglob("*"))) == before
    assert old_binary(prefix)


def test_a_repair_job_is_still_a_repair_when_it_is_resumed_or_retried(prefix, monkeypatch):
    """The record stays, so a resumed or retried repair must be told it is one: it carries `repair` in its job file."""
    from ligandry.installer.jobs import InstallJobs

    started = {}

    class Spy(InstallJobs):
        def _spawn(self, install_id, job_file):
            started.update(json.loads(Path(job_file).read_text()))

    jobs = Spy(prefix)
    plan = {"components": [], "selection": {}}
    jobs.start(plan, selected=[CID], only=[CID], repair={"component": CID, "mode": "repair"})
    first = dict(started)
    assert first["repair"] == {"component": CID, "mode": "repair"}
    (prefix.install_dir / f"{first['install_id']}.jsonl").write_text(json.dumps({"seq": 0, "epoch": 1, "type": "install.started", "install_id": first["install_id"]}) + "\n")
    started.clear()
    jobs.resume(first["install_id"])
    assert started["repair"] == {"component": CID, "mode": "repair"} and started["resume"] is True
