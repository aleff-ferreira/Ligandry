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


def test_a_filesystem_without_file_locks_does_not_stop_an_install_or_a_removal(prefix, monkeypatch):
    """The record's lock and the install lock's guard are flocks. Where the folder cannot lock (some network mounts), the changes are as
    unprotected as they were before: they still happen, nothing fails because of the lock."""
    import errno
    import fcntl

    def no_locks(fd, operation):
        raise OSError(errno.ENOLCK, "No locks available")

    monkeypatch.setattr(fcntl, "flock", no_locks)
    prefix.update_state(lambda state: state.__setitem__("seqkit", {"name": "seqkit"}))
    assert "seqkit" in prefix.read_state()
    assert prefix.acquire_lock("cccccccccccc", "terminal") is None and prefix.read_lock().install_id == "cccccccccccc"
    prefix.release_lock("cccccccccccc")
    uninstall(Catalog.load(), "p2rank", prefix, log=lambda line: None, force=True)
    assert "p2rank" not in prefix.read_state()


# ---- F135: the install lock and the bootstrap tools ---------------------------------------------------------------------------------
def write_lock(prefix, **fields):
    record = {"pid": os.getpid(), "install_id": "aaaaaaaaaaaa", "started_at": "2026-12-05T00:00:00Z", "face": "browser", **fields}
    prefix.lock_file.write_text(json.dumps(record))


def test_a_live_pid_that_is_not_the_process_that_took_the_lock_is_a_stale_lock(prefix):
    """After a WSL restart or a crash the lock file stays and pids are handed out again: a bare pid made it live for ever (E_LOCKED)."""
    from ligandry.installer.state import boot_id, process_start

    mine = process_start(os.getpid())
    assert mine is not None and boot_id()
    write_lock(prefix, start=mine + 12345, boot=boot_id())
    assert prefix.read_lock().stale is True                                  # same pid, not the same process
    write_lock(prefix, start=mine, boot="another-boot")
    assert prefix.read_lock().stale is True                                  # not even the same boot
    write_lock(prefix, start=mine, boot=boot_id())
    assert prefix.read_lock().stale is False                                 # this very process
    write_lock(prefix)
    assert prefix.read_lock().stale is False                                 # a lock an older version wrote: the pid is all there is
    write_lock(prefix, start=mine + 1, boot=boot_id())
    taken = prefix.acquire_lock("bbbbbbbbbbbb", "terminal")
    assert taken is not None and taken.install_id == "aaaaaaaaaaaa" and prefix.read_lock().install_id == "bbbbbbbbbbbb"
    assert prefix.read_lock().start == mine and prefix.read_lock().boot == boot_id()


def test_two_starters_that_both_saw_the_same_stale_lock_do_not_both_take_it(prefix, monkeypatch):
    """Take-over was unlink then O_EXCL: both could read the stale lock, one unlinks and creates, the other unlinks THAT one and creates its own.
    The two are lined up after their reads, round after round: with the old take-over some round ends with two holders (or none refused)."""
    original = Prefix.read_lock

    for round_ in range(120):                                                 # the old take-over went wrong in about one round in twenty
        write_lock(prefix, pid=2147483646)
        barrier = threading.Barrier(2)

        def meet_after_reading(self, barrier=barrier):
            found = original(self)
            try:
                barrier.wait(timeout=0.02)                                     # both have seen the stale lock before either acts
            except threading.BrokenBarrierError:
                pass
            return found

        monkeypatch.setattr(Prefix, "read_lock", meet_after_reading)
        outcomes = []

        def start(name):
            try:
                prefix.acquire_lock(name * 12, "terminal")
                outcomes.append(("took", name))
            except InstallError as err:
                outcomes.append((err.code, name))

        threads = [threading.Thread(target=start, args=(n,)) for n in "ab"]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        monkeypatch.setattr(Prefix, "read_lock", original)
        assert sorted(kind for kind, _ in outcomes) == ["E_LOCKED", "took"], (round_, outcomes)


def test_an_install_that_cannot_open_its_journal_gives_the_lock_back(prefix, monkeypatch):
    """acquire_lock and _open_files ran before the try whose finally releases the lock: a full disk there left the lock behind."""
    from ligandry.installer.engine import Installer

    def broken(self):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(Installer, "_open_files", broken)
    with pytest.raises(OSError):
        build_installer(job(prefix, ["seqkit"]), on_event=lambda event: None).run(["seqkit"])
    assert not prefix.lock_file.exists()


def make_tool_archive(tmp_path, body, name="uv"):
    """What the downloader hands over: uv comes in a tar.gz, micromamba is the single file itself."""
    import tarfile

    tool = tmp_path / "src" / name
    tool.parent.mkdir(parents=True, exist_ok=True)
    tool.write_text(body)
    tool.chmod(0o755)
    if name == "micromamba":
        return tool
    archive = tmp_path / f"{name}.tar.gz"
    with tarfile.open(archive, "w:gz") as tf:
        tf.add(tool, arcname=f"{name}-x86_64-unknown-linux-gnu/{name}")
    return archive


class FakeDownloader:
    def __init__(self, archive):
        self.archive, self.fetched = archive, []

    def fetch(self, url, dest, sha256=None, size=None):
        self.fetched.append(url)
        return self.archive


@pytest.fixture
def no_system_tools(monkeypatch):
    import ligandry.installer.download as download

    monkeypatch.setattr(download.shutil, "which", lambda name, *a, **k: None)
    download._WORKS.clear()


def linux_x86():
    from ligandry.system import SystemInfo

    return SystemInfo(os="linux", distro="ubuntu", arch="x86_64", wsl=False, python="3.12", cpu_count=4)


@pytest.mark.parametrize("tool", ["uv", "micromamba"])
def test_a_broken_bootstrap_binary_is_not_trusted_because_the_file_exists(prefix, tmp_path, no_system_tools, tool):
    """A killed extraction leaves a zero-byte or truncated `bin/uv`; ensure_uv returned it for ever without downloading anything."""
    from ligandry.installer import ensure_micromamba, ensure_uv
    from ligandry.installer.download import micromamba_present, uv_present

    local = prefix.root / "bin" / tool
    local.parent.mkdir(parents=True)
    local.write_bytes(b"")                                                   # zero bytes
    local.chmod(0o755)
    present, ensure = (uv_present, ensure_uv) if tool == "uv" else (micromamba_present, ensure_micromamba)
    assert present(prefix) is None
    downloader = FakeDownloader(make_tool_archive(tmp_path, f"#!/bin/sh\necho {tool} 9.9.9\n", tool))
    assert ensure(prefix, lambda line: None, False, linux_x86(), downloader) == str(local)
    assert downloader.fetched and subprocess_output(local) == f"{tool} 9.9.9"
    assert present(prefix) == str(local)
    assert sorted(p.name for p in local.parent.iterdir()) == [tool]          # no temporary file left beside it


def subprocess_output(path):
    import subprocess

    return subprocess.run([str(path), "--version"], capture_output=True, text=True).stdout.strip()


@pytest.mark.parametrize("tool", ["uv", "micromamba"])
def test_a_downloaded_tool_that_does_not_run_never_reaches_its_final_path(prefix, tmp_path, no_system_tools, tool):
    from ligandry.installer import ensure_micromamba, ensure_uv

    ensure = ensure_uv if tool == "uv" else ensure_micromamba
    downloader = FakeDownloader(make_tool_archive(tmp_path, "#!/bin/sh\nexit 1\n", tool))
    with pytest.raises(InstallError, match="does not run"):
        ensure(prefix, lambda line: None, False, linux_x86(), downloader)
    assert not (prefix.root / "bin" / tool).exists() and not list((prefix.root / "bin").iterdir())      # nothing, not even a temporary file
    good = prefix.root / "bin" / tool
    good.write_text(f"#!/bin/sh\necho {tool} 1.0.0\n")
    good.chmod(0o755)
    downloader.fetched.clear()
    assert ensure(prefix, lambda line: None, False, linux_x86(), downloader) == str(good)             # one that works is used as it is
    assert downloader.fetched == [] and subprocess_output(good) == f"{tool} 1.0.0"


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
