"""What an engine's card and the Home strip say about it, and what the doctor says (cluster B5: F073, F075).

An engine that has no self-test is not an engine whose self-test failed: running the test (or the doctor) must not
leave `selftest.json` with `ok: false` behind, the card and the Home strip must read the same state from the same
records, and a record that older versions wrote for such an engine must not keep saying Needs repair.

A recorded check measured the program as it was then: once the executable or the component's install record is newer
than the record, the record is about a program that was repaired or replaced, and is not read (F075).
"""

import json
import os
import stat
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from ligandry.api import machine
from ligandry.components import Catalog
from ligandry.engines import REGISTRY
from ligandry.engines.describe import build_doc, smoke_test
from ligandry.engines.records import now, read_record, write_record
from ligandry.engines.selftest import has_selftest, run_selftest
from ligandry.installer import Prefix
from ligandry.installer.doctor import _engine_rows
from ligandry.messages import notice

VINA_PATH = ("components", "vina-gpu", "Vina-GPU-2.1", "AutoDock-Vina-GPU-2.1", "AutoDock-Vina-GPU-2-1")


@pytest.fixture
def scratch(tmp_path, monkeypatch):
    prefix, data = tmp_path / "prefix", tmp_path / "data"
    prefix.mkdir()
    data.mkdir()
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.setenv("LIGANDRY_DATA", str(data))
    return SimpleNamespace(prefix=prefix, data=data)


def install_vina(prefix: Path, body: str = "echo 'AutoDockVina-GPU 2.1'") -> Path:
    exe = prefix.joinpath(*VINA_PATH)
    exe.parent.mkdir(parents=True, exist_ok=True)
    exe.write_text("#!/bin/sh\n" + body + "\n")
    exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
    return exe


def legacy_unavailable_record(data: Path) -> None:
    """What `run_selftest('vina-gpu')` wrote before the fix: the absence of a test, recorded as a failed test."""
    error = notice("E_SELFTEST_UNAVAILABLE", "failure", subject={"kind": "engine", "id": "vina-gpu"},
                   engine="AutoDock-Vina-GPU 2.1", reason="AutoDock-Vina-GPU 2.1 has no self-test yet", component="vina-gpu")
    write_record("vina-gpu", "selftest", {"engine": "vina-gpu", "ok": False, "finished_at": now(), "seconds": 0.1, "error": error,
                                          "sentence": error["title"], "log_tail": [], "scope": None}, data)


def test_which_engines_have_a_self_test():
    assert sorted(e for e in REGISTRY if has_selftest(e)) == ["autodock-gpu", "boltz2", "cellgemma", "dynamicbind", "gnina"]
    assert not has_selftest("vina-gpu")


def test_running_the_self_test_of_an_engine_without_one_records_nothing_and_leaves_it_to_check(scratch):
    install_vina(scratch.prefix)
    vina = REGISTRY["vina-gpu"]
    assert build_doc(vina, scratch.prefix, None, scratch.data)["state"] == "check_again"
    doc = run_selftest("vina-gpu", scratch.prefix, data_dir=scratch.data)
    assert doc["ok"] is False and doc["error"]["code"] == "E_SELFTEST_UNAVAILABLE"       # the click's own answer stays truthful
    assert read_record("vina-gpu", "selftest", scratch.data) is None
    assert not (scratch.data / "engines" / "vina-gpu" / "selftest.json").exists()
    assert (scratch.data / "engines" / "vina-gpu" / "health.json").is_file()              # that it starts is still a fact worth keeping
    card = build_doc(vina, scratch.prefix, None, scratch.data)
    home = machine.engine_state(vina, None, scratch.prefix, scratch.data)
    assert card["state"] == "check_again" and card["selftest"] is None and card["health"]["ok"] is True
    assert home["state"] == "check_again" and home["selftest_age_s"] is None


def test_the_answer_to_a_self_test_click_on_such_an_engine_is_not_run_not_failed(scratch):
    install_vina(scratch.prefix)
    doc = run_selftest("vina-gpu", scratch.prefix, data_dir=scratch.data)
    smoke = smoke_test(REGISTRY["vina-gpu"], doc)
    assert smoke["status"] == "not_run" and smoke["id"] == "vina-gpu-selftest"
    assert "cannot be self-tested" in smoke["detail"]
    ran = smoke_test(REGISTRY["gnina"], {"engine": "gnina", "ok": False, "error": {"code": "E_SELFTEST_FAILED"}, "sentence": "no"})
    assert ran["status"] == "failed"                                                       # a real test that failed still says so


def test_a_record_an_older_version_wrote_for_an_engine_without_a_self_test_is_not_a_failure(scratch):
    install_vina(scratch.prefix)
    legacy_unavailable_record(scratch.data)
    vina = REGISTRY["vina-gpu"]
    card = build_doc(vina, scratch.prefix, None, scratch.data)
    assert card["state"] == "check_again" and card["selftest"] is None and card["selftest_stale"] is False
    assert machine.engine_state(vina, None, scratch.prefix, scratch.data)["state"] == "check_again"


def test_a_missing_part_still_needs_repair_for_an_engine_that_has_a_self_test(scratch):
    """E_SELFTEST_UNAVAILABLE means two things: the engine has no test (no verdict), or its test could not run because a part
    is missing (autogrid4, the PyTorch environment): the second is a failure a repair can clear, and it stays one."""
    exe = scratch.prefix / "envs" / "boltz2" / "bin" / "boltz"
    exe.parent.mkdir(parents=True)
    exe.write_text("#!/bin/sh\necho x\n")
    exe.chmod(0o755)
    error = notice("E_SELFTEST_UNAVAILABLE", "failure", subject={"kind": "engine", "id": "boltz2"}, engine="Boltz-2",
                   reason="the boltz2 environment is not installed", component="boltz2")
    write_record("boltz2", "selftest", {"engine": "boltz2", "ok": False, "finished_at": now(), "error": error, "sentence": error["title"]},
                 scratch.data)
    boltz = REGISTRY["boltz2"]
    assert build_doc(boltz, scratch.prefix, None, scratch.data)["state"] == "needs_repair"
    assert machine.engine_state(boltz, None, scratch.prefix, scratch.data)["state"] == "needs_repair"


@pytest.mark.parametrize("health,selftest", [
    (None, None),
    ({"ok": True}, None),
    ({"ok": False, "code": "E_LIB_MISSING", "error": {"code": "E_LIB_MISSING"}}, None),
    ({"ok": False, "code": "E_WRONG_ARCH", "error": {"code": "E_WRONG_ARCH"}}, None),
    ({"ok": False, "message": "exited with 3 and no loader message"}, None),          # not ok and no decoded problem: both read `ok`
    ({"ok": True}, {"ok": True, "device": {"name": "RTX"}}),
    ({"ok": True}, {"ok": False, "error": {"code": "E_WRONG_ARCH"}}),
    ({"ok": True}, {"ok": False, "error": {"code": "E_SELFTEST_FAILED"}}),
    ({"ok": True}, {"ok": True, "finished_at": "2020-01-01T00:00:00+00:00"}),         # older than a week
])
def test_the_card_and_the_home_strip_read_one_rule(scratch, health, selftest):
    """`describe._state` and `machine.engine_state` each carried a copy of the rules and had drifted (the strip never said needs_rebuild
    and trusted only a decoded health error); they share one function now."""
    exe = scratch.prefix / "components" / "gnina" / "gnina"
    exe.parent.mkdir(parents=True)
    exe.write_text("#!/bin/sh\necho 'gnina v9.9'\n")
    exe.chmod(0o755)
    gnina = REGISTRY["gnina"]
    if health is not None:
        write_record("gnina", "health", {"checked_at": now(), "version": "gnina v9.9", **health}, scratch.data)
    if selftest is not None:
        write_record("gnina", "selftest", {"engine": "gnina", "finished_at": now(), **selftest}, scratch.data)
    card = build_doc(gnina, scratch.prefix, None, scratch.data)["state"]
    strip = machine.engine_state(gnina, None, scratch.prefix, scratch.data)["state"]
    assert card == strip


def test_the_doctor_does_not_call_an_engine_without_a_self_test_broken(scratch):
    install_vina(scratch.prefix)
    catalog = Catalog.load()
    rows = _engine_rows(Prefix(scratch.prefix), SimpleNamespace(gpus=[], sources={}), catalog, {"vina-gpu": {}}, ["vina-gpu"],
                        lambda event: None, simulated=False)
    assert [r["id"] for r in rows] == ["engine:vina-gpu"]
    row = rows[0]
    assert row["status"] == "ok" and "not working" not in row["title"] and row["fixes"] == []
    assert row["title"].endswith("starts") and "no self-test yet" in row["detail"]
    assert row["smoke_test"]["status"] == "not_run"
    assert read_record("vina-gpu", "selftest", scratch.data) is None


# ---- F075: a record is evidence about the program it measured -------------------------------------------------------------
def hours_ago(hours: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(hours=hours)).replace(microsecond=0).isoformat()


def failed_health(checked_at: str) -> dict:
    error = notice("E_LIB_MISSING", "failure", subject={"kind": "engine", "id": "vina-gpu"}, engine="AutoDock-Vina-GPU 2.1",
                   library="libfoo.so.1", component="a system package")
    return {"ok": False, "code": "E_LIB_MISSING", "message": error["title"], "missing_libs": ["libfoo.so.1"], "error": error,
            "checked_at": checked_at, "fixes": [], "raw": None, "seconds": 0.1, "version": None}


def both_say(prefix: Path, data: Path, state: str) -> None:
    vina = REGISTRY["vina-gpu"]
    assert build_doc(vina, prefix, None, data)["state"] == state
    assert machine.engine_state(vina, None, prefix, data)["state"] == state


def test_a_failed_health_record_older_than_the_repaired_program_is_not_read(scratch):
    exe = install_vina(scratch.prefix)                               # starts fine, as after a repair
    old = time.time() - 3600
    write_record("vina-gpu", "health", failed_health(hours_ago(1)), scratch.data)
    os.utime(exe, (old - 7200, old - 7200))
    both_say(scratch.prefix, scratch.data, "needs_repair")           # the record is newer than the program: it is trusted
    os.utime(exe, None)                                              # the repair replaced the program since the check
    both_say(scratch.prefix, scratch.data, "check_again")
    card = build_doc(REGISTRY["vina-gpu"], scratch.prefix, None, scratch.data)
    assert card["health"]["ok"] is True and card["health"]["code"] is None


def test_a_failed_health_record_older_than_the_components_install_is_not_read(scratch):
    """A release archive keeps its members' own (old) modification times, so a repair that unpacked one leaves the executable looking
    old: the install record's `installed_at` is what says the component was installed after the check."""
    exe = install_vina(scratch.prefix)
    long_ago = time.time() - 86400 * 30
    os.utime(exe, (long_ago, long_ago))
    write_record("vina-gpu", "health", failed_health(hours_ago(2)), scratch.data)
    both_say(scratch.prefix, scratch.data, "needs_repair")
    (scratch.prefix / "state.json").write_text(json.dumps({"vina-gpu": {"name": "x", "installed_at": hours_ago(1)}, "gnina": {"installed_at": hours_ago(0)}}))
    both_say(scratch.prefix, scratch.data, "check_again")
    (scratch.prefix / "state.json").write_text(json.dumps({"vina-gpu": {"name": "x", "installed_at": hours_ago(3)}}))     # installed before the check
    both_say(scratch.prefix, scratch.data, "needs_repair")


def test_a_self_test_of_a_program_that_was_replaced_since_is_not_read_either(scratch):
    exe = scratch.prefix / "components" / "gnina" / "gnina"
    exe.parent.mkdir(parents=True)
    exe.write_text("#!/bin/sh\necho 'gnina v9.9'\n")
    exe.chmod(0o755)
    gnina = REGISTRY["gnina"]
    old = time.time() - 7200
    os.utime(exe, (old - 3600, old - 3600))
    write_record("gnina", "selftest", {"engine": "gnina", "ok": True, "finished_at": hours_ago(1), "sentence": "Docked.",
                                       "device": {"name": "RTX"}}, scratch.data)
    assert build_doc(gnina, scratch.prefix, None, scratch.data)["state"] == "ready"
    assert machine.engine_state(gnina, None, scratch.prefix, scratch.data)["state"] == "ready"
    os.utime(exe, None)                                              # an old good record must not hide what the new program does
    for state in (build_doc(gnina, scratch.prefix, None, scratch.data), machine.engine_state(gnina, None, scratch.prefix, scratch.data)):
        assert state["state"] == "check_again"
    assert build_doc(gnina, scratch.prefix, None, scratch.data)["selftest"] is None
    write_record("gnina", "selftest", {"engine": "gnina", "ok": False, "finished_at": hours_ago(1), "error": {"code": "E_SELFTEST_FAILED"}},
                 scratch.data)
    assert machine.engine_state(gnina, None, scratch.prefix, scratch.data)["state"] == "check_again"     # a failure of the old program
    write_record("gnina", "selftest", {"engine": "gnina", "ok": False, "finished_at": now(), "error": {"code": "E_SELFTEST_FAILED"}}, scratch.data)
    assert machine.engine_state(gnina, None, scratch.prefix, scratch.data)["state"] == "needs_repair"


def test_the_verifier_of_an_install_is_not_older_than_the_install_it_ran_in(scratch):
    """The installer verifies (and records) and then writes `installed_at` a moment later: that record must stay trusted."""
    exe = scratch.prefix / "components" / "gnina" / "gnina"
    exe.parent.mkdir(parents=True)
    exe.write_text("#!/bin/sh\necho 'gnina v9.9'\n")
    exe.chmod(0o755)
    write_record("gnina", "selftest", {"engine": "gnina", "ok": True, "finished_at": now(), "device": {"name": "RTX"}}, scratch.data)
    (scratch.prefix / "state.json").write_text(json.dumps({"gnina": {"installed_at": (datetime.now(timezone.utc) + timedelta(seconds=1)).isoformat()}}))
    assert machine.engine_state(REGISTRY["gnina"], None, scratch.prefix, scratch.data)["state"] == "ready"


def test_the_doctor_still_flags_an_engine_that_cannot_start(scratch):
    install_vina(scratch.prefix, "echo 'AutoDock-Vina-GPU-2-1: error while loading shared libraries: libOpenCL.so.1: cannot open shared object file' >&2; exit 127")
    rows = _engine_rows(Prefix(scratch.prefix), SimpleNamespace(gpus=[], sources={}), Catalog.load(), {"vina-gpu": {}}, ["vina-gpu"],
                        lambda event: None, simulated=False)
    assert rows[0]["status"] == "fix" and "not working" in rows[0]["title"] and rows[0]["fixes"][0]["kind"] == "install"
