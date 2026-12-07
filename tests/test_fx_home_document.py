"""F256, F264, F231: `GET /api/home` is the document of API_CONTRACT 7.10, and `POST /api/home/attention/{id}/snooze` exists.

The route sent `attention: []`, `computer.line: ''`, `recent[].flags: 0` and `bridge: null` as literals, and its docstring admitted that
the install rules could not fire; the Snooze button of the strip and the notices bell called a route that answered 404. These
tests pin each part of the document to the state it stands for (UX_SPEC 2.5, 7.3).
"""

import dataclasses
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from documented import documented
from test_fx_home_readiness import (FAILED_ERROR, LONG_AGO, adopt_as_installed, client, fake_system, health, install_stub, records,  # noqa: F401  (fixtures)
                                    scratch, selftest)
from test_fx_home_needs_you import make_draft, make_plan, decision  # noqa: F401  (home is the fixture of test_plan)

from ligandry import settings as store
from ligandry.api import home as homedoc, machine, runstate
from ligandry.engines import REGISTRY, Result
from ligandry.engines.describe import Readiness
from ligandry.engines.health import EngineHealth
from ligandry.engines.records import write_record
from ligandry.installer import Prefix
from ligandry.paths import get_data
from ligandry.system import GPU

WIRE =re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")
DAY = 86400


def attention(client):
    body = client.get("/api/home").json()
    return {i["id"]: i for i in body["attention"]}, body


def adg_ready(scratch):
    """A second engine that is installed, starts and passed its self-test: so a broken one is not the only choice."""
    exe = scratch.prefix / "components" / "autodock-gpu" / "autodock_gpu"
    exe.parent.mkdir(parents=True, exist_ok=True)
    exe.write_text("#!/bin/sh\necho 'AutoDock-GPU version: v1.6'\n")
    exe.chmod(0o755)
    os.utime(exe, (LONG_AGO, LONG_AGO))                                           # installed before the records below (F075)
    write_record("autodock-gpu", "selftest", selftest(device=None) | {"engine": "autodock-gpu"}, scratch.data)
    write_record("autodock-gpu", "health", health() | {"version": "AutoDock-GPU version: v1.6"}, scratch.data)


# ---- the items: each is a state the server can see ------------------------------------------------------------------------------------------------
def test_an_engine_that_cannot_start_is_listed_with_its_own_decoded_cause_and_blocks_when_nothing_else_can_dock(client, scratch):
    adopt_as_installed(scratch)
    records(scratch, health(ok=False, code="E_LIB_MISSING", error=FAILED_ERROR), selftest(device=None))
    items, body = attention(client)
    item = items["E_LIB_MISSING:gnina"]
    assert item["code"] == "E_LIB_MISSING" and item["text"] == "GNINA needs a library that is not installed"
    assert item["blocking"] is True and item["snoozed_until"] is None
    assert item["fix"]["kind"] == "navigate" and item["fix"]["to"] == "/engines/gnina" and item["fix"]["label"] == "Repair GNINA"
    assert body["rule_id"] == 6                                                   # nothing usable is installed: the card is Set up Ligandry
    adg_ready(scratch)
    items, _ = attention(client)
    assert items["E_LIB_MISSING:gnina"]["blocking"] is False                      # another engine can dock: this one can wait


def test_an_engine_that_must_be_rebuilt_is_a_rebuild_with_its_own_button(client, scratch):
    adopt_as_installed(scratch)
    records(scratch, health(ok=False, code="E_WRONG_ARCH", error={**FAILED_ERROR, "code": "E_WRONG_ARCH", "title": "GNINA was built for a different GPU generation"}),
            selftest(device=None))
    item = attention(client)[0]["E_WRONG_ARCH:gnina"]
    assert item["text"] == "GNINA was built for a different GPU generation" and item["fix"]["label"] == "Rebuild for this computer"


def test_a_failed_self_test_without_an_error_object_still_says_so(client, scratch):
    adopt_as_installed(scratch)
    adg_ready(scratch)
    records(scratch, health(), selftest(device=None, ok=False))
    assert attention(client)[0]["E_SELFTEST_FAILED:gnina"]["text"] == "GNINA failed its self-test"
    records(scratch, health(ok=False), selftest(device=None))                      # a refused start: `{ok: false, error: null}`
    assert attention(client)[0]["S35:gnina"]["text"] == "GNINA was installed but cannot start"


def test_a_stale_or_missing_self_test_is_a_snoozable_item_in_the_words_of_the_cause(client, scratch, monkeypatch):
    real_detect = machine.detect                                                   # a computer with a graphics card, whatever this one has: a CI runner has none,
    monkeypatch.setattr(machine, "detect", lambda prefix: dataclasses.replace(     # and a self-test made on another card is stale only against a card that is there
        real_detect(prefix), gpus=[GPU(name="Fake GPU 0", memory_mb=8192, driver="1.0", compute_cap="8.6")]))
    machine.forget_cache()
    adopt_as_installed(scratch)
    items, _ = attention(client)
    assert items["ENG-STALE:gnina"]["text"] == "GNINA has not been tested on this computer yet" and items["ENG-STALE:gnina"]["blocking"] is False
    old = datetime.now(timezone.utc) - timedelta(days=9, hours=2)
    records(scratch, health(), selftest(device=None, finished=old.isoformat()))
    item = attention(client)[0]["ENG-STALE:gnina"]
    assert item["text"] == "GNINA was last tested 9 days ago" and item["fix"]["label"] == "Run the self-test" and item["fix"]["to"] == "/engines/gnina"
    records(scratch, health(), selftest(device="Some other card"))
    assert attention(client)[0]["ENG-STALE:gnina"]["text"].startswith("GNINA was last tested on Some other card; this computer now has ")
    records(scratch, health(), selftest(device=None))                              # fresh and passing: it resolves itself
    assert "ENG-STALE:gnina" not in attention(client)[0]


def test_an_engine_that_cannot_be_self_tested_is_not_nagged_about_a_test_that_does_not_exist(monkeypatch):
    monkeypatch.setattr(homedoc, "machine_changed", lambda *a: None)
    cheap = lambda eid: SimpleNamespace(id=eid, name=eid)  # noqa: E731
    waiting = Readiness(status=SimpleNamespace(installed=True), health=EngineHealth(ok=True), selftest=None, avail={"status": "available"},
                        gpu_names=[], state="check_again")
    facts = homedoc.Facts(info=SimpleNamespace(), readiness=[(cheap("vina-gpu"), waiting), (cheap("gnina"), waiting)], runs=[], drafts=[],
                          disk=SimpleNamespace(warning=None))
    stale = [i["id"] for i in homedoc.attention_items(facts) if i["code"] == "ENG-STALE"]
    assert stale == ["ENG-STALE:gnina"]


def test_a_build_for_another_machine_blocks_and_says_which(client, scratch):
    prefix = Prefix(scratch.prefix)
    prefix.write_state({"autodock-gpu": {"name": "AutoDock-GPU", "host": {"glibc": "2.39", "arch": "x86_64", "gpu_ccs": ["8.6"], "gpu_names": ["NVIDIA RTX 4060"],
                                                                         "driver": "1.0", "prefix": str(prefix.root)}}})
    item = attention(client)[0]["S42:machine"]
    assert item["code"] == "S42" and item["blocking"] is True and "NVIDIA RTX 4060" in item["text"]
    assert item["text"].count("AutoDock-GPU was built for") == 1                  # one sentence per cause
    assert item["fix"]["label"] == "Rebuild for this computer" and item["fix"]["to"] == "/engines"


def shutil_usage(total, used, free):
    import shutil
    return shutil._ntuple_diskusage(total, used, free)


def test_a_low_disk_is_listed_and_resolves_when_space_comes_back(client, monkeypatch):
    real = machine.shutil.disk_usage
    monkeypatch.setattr(machine.shutil, "disk_usage", lambda p: shutil_usage(10 ** 12, 10 ** 12 - 10 ** 9, 10 ** 9))
    item = attention(client)[0]["DISK-LOW:data"]
    assert item["text"] == "Disk is getting low: 0.9 GB free on the data folder" and item["fix"]["to"] == "/settings/storage"
    monkeypatch.setattr(machine.shutil, "disk_usage", real)
    assert "DISK-LOW:data" not in attention(client)[0]


def test_screens_that_stopped_and_drafts_that_wait_are_listed_unless_the_card_already_is_that_notice(client, scratch):
    db = runstate.store()
    stopped = db.create_run("stopped one", {})
    db.set_status(stopped, "running")                                                # no process in this server: it will be reconciled to interrupted
    make_plan("aaaaaaaaaaaa", [decision("a")])
    make_plan("bbbbbbbbbbbb", [decision("b"), decision("c")])
    older = make_draft("aaaaaaaaaaaa", name="older draft")
    newer = make_draft("bbbbbbbbbbbb", name="newer draft")
    body = client.get("/api/home").json()
    assert body["rule_id"] == 4 and {d["id"] for d in body["drafts"]} == {newer["id"], older["id"]}      # (their order is the files' times: never asserted)
    ids = [i["id"] for i in body["attention"]]
    assert f"RUN-STOPPED:{stopped}" not in ids                                       # the card is this very screen
    drafts = {i["id"]: i for i in body["attention"] if i["code"] == "DRAFT-DECISIONS"}
    assert set(drafts) == {f"DRAFT-DECISIONS:{newer['id']}", f"DRAFT-DECISIONS:{older['id']}"}
    assert drafts[f"DRAFT-DECISIONS:{older['id']}"]["text"] == "older draft needs 1 decision before it can start"
    assert drafts[f"DRAFT-DECISIONS:{newer['id']}"]["text"] == "newer draft needs 2 decisions before it can start"
    assert drafts[f"DRAFT-DECISIONS:{older['id']}"]["fix"]["to"] == f"/screens/new?draft={older['id']}"
    running = db.create_run("running one", {})
    db.set_status(running, "running")
    runstate.active()[running] = object()
    try:
        body = client.get("/api/home").json()
    finally:
        runstate.active().pop(running, None)
    assert body["rule_id"] == 3                                                      # a screen is running: it is the card, and every other notice is listed
    assert {i["id"] for i in body["attention"]} == {f"RUN-STOPPED:{stopped}", f"DRAFT-DECISIONS:{newer['id']}", f"DRAFT-DECISIONS:{older['id']}"}
    stopped_item = next(i for i in body["attention"] if i["code"] == "RUN-STOPPED")
    assert stopped_item["text"] == "stopped one stopped when Ligandry stopped" and stopped_item["fix"]["to"] == f"/screens/{stopped}"


def test_the_strip_shows_three_and_counts_the_rest(client, monkeypatch):
    fix = {"id": "x", "label": "x", "kind": "navigate", "to": "/", "patch": None, "command": None, "check_ids": None, "component": None}
    items = [{"id": f"X-{n}:a", "code": f"X-{n}", "text": f"item {n}", "blocking": n == 0, "snoozed_until": None, "fix": fix} for n in range(5)]
    monkeypatch.setattr(homedoc, "attention_items", lambda facts: items)
    body = client.get("/api/home").json()
    assert [i["id"] for i in body["attention"]] == ["X-0:a", "X-1:a", "X-2:a"] and body["attention_more"] == 2


# ---- the snooze route (7.10) --------------------------------------------------------------------------------------------------------------------
def test_snoozing_hides_the_item_from_the_strip_the_bell_and_the_status_count_and_is_kept(client, scratch):
    adopt_as_installed(scratch)
    records(scratch, health(), selftest(device=None, finished=(datetime.now(timezone.utc) - timedelta(days=9)).isoformat()))
    before = client.get("/api/status").json()["attention"]
    assert before >= 1 and "ENG-STALE:gnina" in attention(client)[0]
    documented(client.get("/api/home"), "get", "/api/home")
    r = client.post("/api/home/attention/ENG-STALE:gnina/snooze", json={"days": 7})
    assert r.status_code == 200, r.text
    documented(r, "post", "/api/home/attention/{id}/snooze")
    until = r.json()["snoozed_until"]
    assert r.json()["ok"] is True and WIRE.match(until)
    assert abs(datetime.fromisoformat(until.replace("Z", "+00:00")).timestamp() - (time.time() + 7 * DAY)) < 60
    assert "ENG-STALE:gnina" not in attention(client)[0]
    assert client.get("/api/status").json()["attention"] == before - 1
    stored = json.loads((get_data() / "notices.json").read_text())["snoozed"]
    assert list(stored) == ["ENG-STALE:gnina"] and stored["ENG-STALE:gnina"]["until"] == until


def test_a_snooze_ends_on_its_date_and_never_hides_a_problem_that_came_back(client, scratch):
    adopt_as_installed(scratch)
    notices = get_data() / "notices.json"
    notices.parent.mkdir(parents=True, exist_ok=True)
    notices.write_text(json.dumps({"snoozed": {"ENG-STALE:gnina": {"until": (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(), "at": "x"}}}))
    assert "ENG-STALE:gnina" in attention(client)[0]                                  # it ran out
    notices.write_text("{torn")
    assert "ENG-STALE:gnina" in attention(client)[0]                                  # a damaged file snoozes nothing
    store_ = homedoc.SnoozeStore(get_data())
    store_.snooze("ENG-STALE:gnina", ["ENG-STALE:gnina"])
    store_.snooze("DISK-LOW:data", ["DISK-LOW:data"])                                 # the gnina notice resolved meanwhile: its snooze is forgotten
    assert list(json.loads(notices.read_text())["snoozed"]) == ["DISK-LOW:data"]


def test_a_blocking_item_is_refused_with_409_and_what_to_do_and_nothing_is_stored(client, scratch):
    adopt_as_installed(scratch)
    records(scratch, health(ok=False, code="E_LIB_MISSING", error=FAILED_ERROR), selftest(device=None))
    r = client.post("/api/home/attention/E_LIB_MISSING:gnina/snooze", json={"days": 7})
    assert r.status_code == 409 and r.json()["code"] == "BLOCKING" and r.json()["title"] == "This notice cannot be snoozed"
    assert r.json()["fixes"][0]["to"] == "/engines/gnina" and "GNINA needs a library" in r.json()["cause"]
    assert not (get_data() / "notices.json").exists()
    assert "E_LIB_MISSING:gnina" in attention(client)[0]


def test_an_unknown_notice_is_404_and_only_seven_days_exist(client, scratch):
    adopt_as_installed(scratch)
    r = client.post("/api/home/attention/NOPE:x/snooze", json={"days": 7})
    assert r.status_code == 404 and r.json()["code"] == "E_NOT_FOUND"
    assert client.post("/api/home/attention/ENG-STALE:gnina/snooze", json={"days": 3}).status_code == 422
    assert client.post("/api/home/attention/ENG-STALE:gnina/snooze", json={}).status_code == 422


def test_the_status_count_is_the_size_of_the_list_home_sends(client, scratch, monkeypatch):
    adopt_as_installed(scratch)
    prefix = Prefix(scratch.prefix)
    prefix.write_state({"gnina": {"name": "GNINA"}, "autodock-gpu": {"name": "AutoDock-GPU", "host": {
        "glibc": "2.39", "arch": "x86_64", "gpu_ccs": ["8.6"], "gpu_names": ["NVIDIA RTX 4060"], "driver": "1.0", "prefix": str(prefix.root)}}})
    monkeypatch.setattr(machine.shutil, "disk_usage", lambda p: shutil_usage(10 ** 12, 10 ** 12 - 10 ** 9, 10 ** 9))
    body = client.get("/api/home").json()
    assert {i["code"] for i in body["attention"]} == {"S42", "ENG-STALE", "DISK-LOW"}
    assert client.get("/api/status").json()["attention"] == len(body["attention"]) + body["attention_more"] == 3
    assert client.post("/api/home/attention/DISK-LOW:data/snooze", json={"days": 7}).status_code == 200
    body = client.get("/api/home").json()
    assert client.get("/api/status").json()["attention"] == len(body["attention"]) + body["attention_more"] == 2


# ---- the rest of the document -------------------------------------------------------------------------------------------------------------------
def test_the_computer_line_is_what_the_computer_said():
    gpu = SimpleNamespace(name="NVIDIA RTX 5070 Laptop", memory_mb=8151)
    info = SimpleNamespace(os="linux", distro="ubuntu", distro_version="24.04", wsl=True, wsl_kind="2", gpus=[gpu], cpu_count=24)
    disk = SimpleNamespace(data_free_bytes=444 * 1024 ** 3)
    assert homedoc.computer_line(info, disk) == "Ubuntu 24.04 (WSL2) – NVIDIA RTX 5070 Laptop, 8 GB – 444 GB free – 24 threads"
    bare = SimpleNamespace(os="linux", distro="debian", distro_version="12", wsl=False, wsl_kind=None, gpus=[], cpu_count=4)
    assert homedoc.computer_line(bare, disk) == "Debian 12 – no graphics card – 444 GB free – 4 threads"


def test_home_sends_the_computer_line_and_the_flags_of_the_recent_screens_as_runs_counts_them(client):
    body = client.get("/api/home").json()
    assert body["computer"]["details_url"] == "/api/system" and body["computer"]["line"].endswith(" threads") and " – " in body["computer"]["line"]
    db = runstate.store()
    run = db.create_run("with trouble", {})
    db.save_result(run, Result("m1", "fakepdbqt", error="boom"), status="failed")
    db.save_result(run, Result("m2", "fakepdbqt", error="skipped"), status="skipped")
    db.save_result(run, Result("m3", "fakepdbqt", score=-7.0), status="done")
    db.set_status(run, "done")
    row = next(r for r in client.get("/api/home").json()["recent"] if r["id"] == run)
    assert row["flags"] == 2 == next(r for r in client.get("/api/runs").json() if r["id"] == run)["flags"]
    assert row["status"] == "done" and WIRE.match(row["finished_at"])


def write_journal(scratch, install_id, events):
    prefix = Prefix(scratch.prefix)
    prefix.install_dir.mkdir(parents=True, exist_ok=True)
    prefix.journal_file(install_id).write_text("\n".join(json.dumps(e) for e in events) + "\n")
    return prefix


def test_an_interrupted_install_is_the_card_above_every_later_rule(client, scratch):
    adopt_as_installed(scratch)
    records(scratch, health(), selftest(device=None))
    install_id = "abc123abc123"
    write_journal(scratch, install_id, [
        {"type": "install.started", "install_id": install_id, "ts": "2026-12-05T12:00:00.000Z", "components": ["gnina"], "pid": 999999999},
        {"type": "component.started", "install_id": install_id, "component": "gnina", "title": "GNINA"},
        {"type": "install.progress", "install_id": install_id, "fraction": 0.43, "indeterminate": False, "label": "Installing GNINA"}])
    db = runstate.store()
    db.set_status(db.create_run("a screen", {}), "done")
    body = client.get("/api/home").json()
    assert body["rule_id"] == 1
    assert body["card"]["title"] == "Setup was interrupted" and body["card"]["body"] == "Setup stopped while installing GNINA (43%). Nothing is half-installed."
    assert body["card"]["primary"]["label"] == "Resume setup" and body["card"]["primary"]["to"] == f"/setup/install/{install_id}"
    assert body["card"]["secondary"]["label"] == "Clean up" and body["card"]["values"] == {"component": "GNINA", "percent": "43%"}


def test_a_running_install_is_rule_2_and_without_a_measured_fraction_it_says_no_percent(client, scratch):
    install_id = "def456def456"
    prefix = write_journal(scratch, install_id, [
        {"type": "install.started", "install_id": install_id, "ts": "2026-12-05T12:00:00.000Z", "components": ["gnina"], "pid": 999999999},
        {"type": "component.started", "install_id": install_id, "component": "gnina", "title": "GNINA"}])
    import os
    prefix.lock_file.write_text(json.dumps({"pid": os.getpid(), "install_id": install_id, "started_at": "now", "face": "browser"}))
    body = client.get("/api/home").json()
    assert body["rule_id"] == 2 and body["card"]["title"] == "Installing GNINA" and body["card"]["body"] == "You can use what is already installed."
    assert body["card"]["primary"]["label"] == "Watch" and body["card"]["primary"]["to"] == f"/setup/install/{install_id}"


def test_the_bridge_panels_are_sent_only_when_settings_ask_for_them(client, scratch):
    assert client.get("/api/home").json()["bridge"] is None
    make_plan("aaaaaaaaaaaa", [decision("a")])
    make_draft("aaaaaaaaaaaa", name="waiting")
    db = runstate.store()
    running = db.create_run("busy", {}, meta={"total": 10, "current_engine": "gnina", "engines": {"gnina": {"done": 4}}})
    db.set_status(running, "running")
    runstate.active()[running] = object()
    assert client.put("/api/settings", json={"appearance": {"home": "bridge"}}).status_code == 200
    try:
        bridge = client.get("/api/home").json()["bridge"]
    finally:
        runstate.active().pop(running, None)
    assert set(bridge) == {"needs_you", "running", "devices", "storage", "install"}
    assert [d["id"] for d in bridge["needs_you"]] == ["a"] and bridge["running"] == [
        {"id": running, "name": "busy", "status": "running", "paused": False, "engine": "gnina", "done": 4, "total": 10}]
    assert set(bridge["storage"]) == {"data_free_bytes", "data_total_bytes", "prefix_free_bytes", "warning", "path"} and bridge["install"] is None
    assert isinstance(bridge["devices"], list)
