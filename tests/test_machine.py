"""`GET /api/system` (API_CONTRACT 4.3) and `GET /api/status` (4.4): the computer with its sources, and the polled strip."""

import json
import os
import re
import shutil
import time

import pytest

from ligandry import __version__, settings as store
from ligandry.api import capabilities, machine
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY
from ligandry.engines.records import now as record_now
from ligandry.engines.records import write_record
from ligandry.installer import Prefix
from ligandry.system import SystemInfo

ENGINE_STATES = {"ready", "check_again", "needs_repair", "needs_rebuild", "not_installed", "not_available",
                 "update_available", "installing"}


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    machine.forget_cache()
    yield make_client(app)
    machine.forget_cache()


def info(**over) -> SystemInfo:
    base = dict(os="linux", distro="ubuntu", arch="x86_64", wsl=False, python="3.12.0", cpu_count=4, distro_version="24.04")
    base.update(over)
    return SystemInfo(**base)


# ---- 4.3: the system document -----------------------------------------------------------------------------------------------------
def test_system_keeps_every_existing_field_and_adds_the_contract_fields_with_sources(client):
    body = client.get("/api/system").json()
    for key in ("os", "distro", "arch", "wsl", "python", "cpu_count", "gpus", "tools", "capabilities"):
        assert key in body, key
    assert isinstance(body["capabilities"], list) and any(t.startswith("os:") for t in body["capabilities"])
    assert set(body["features"]) == set(capabilities.FLAG_NAMES) and body["features"]["session_token"] is True
    assert body["distro_version"]["source"] and body["glibc"]["source"] and body["memory"]["source"]
    assert body["memory"]["value"]["total_bytes"] > 0 and body["cpu"]["build_jobs"] >= 1
    assert body["supported"]["status"] in ("supported", "supported_with_limits", "untested_derivative", "unsupported")
    assert body["sudo"] == "not_tested"                                              # L10: Ligandry never runs sudo
    assert body["prefix"]["exists"] is False and body["prefix"]["state"] == "absent" and body["prefix"]["holds_data"] is False
    assert body["data_dir"]["same_as_prefix"] is False and body["data_dir"]["path"] == os.environ["LIGANDRY_DATA"]
    assert [d["role"] for d in body["disks"]] == ["prefix", "data", "cache", "tmp"]
    assert all(d["source"] and d["total_bytes"] >= 0 for d in body["disks"])
    assert body["network"] == {"online": None, "checked_at": None, "work_offline": False}   # no probe ran: null, not a guess
    assert body["fingerprint"]["arch"] == body["arch"] and body["fingerprint_at_install"] is None
    assert body["machine_changed"] is None and body["simulated"] is None
    assert body["version"] == __version__ and body["detected_at"].endswith("Z") and body["detect_seconds"] >= 0
    assert body["nvidia"]["source"] and body["opencl"]["source"]
    if body["nvidia"]["smi"]:
        gpu = body["gpus"][0]
        assert re.fullmatch(r"gpu-\d+(-[0-9a-f]{8})?", gpu["id"]) and gpu["source"]
        assert gpu["memory_mb"] > 0 and "driver" in gpu and "compute_cap" in gpu
        assert gpu["memory_free_mb"] is None or gpu["memory_free_mb"] <= gpu["memory_mb"]
    else:
        assert body["gpus"] == [] and body["nvidia"]["ok"] is None


def test_detection_is_cached_and_refresh_forces_it(client):
    first = client.get("/api/system").json()["detected_at"]
    time.sleep(0.01)
    assert client.get("/api/system").json()["detected_at"] == first
    assert client.get("/api/system?refresh=1").json()["detected_at"] != first


def test_supported_follows_the_states_of_ux_spec_3_7():
    assert machine.supported(info())["state_id"] == "S00"
    assert machine.supported(info(distro_version="22.04"))["status"] == "supported"
    s05 = machine.supported(info(distro_version="20.04"))
    assert s05["status"] == "supported_with_limits" and s05["state_id"] == "S05"
    s40 = machine.supported(info(distro_version="26.04"))
    assert s40["status"] == "supported_with_limits" and s40["state_id"] == "S40"
    s06 = machine.supported(info(wsl=True, wsl_kind="1"))
    assert s06["status"] == "supported_with_limits" and s06["state_id"] == "S06"
    s14 = machine.supported(info(arch="aarch64"))
    assert s14["status"] == "supported_with_limits" and s14["state_id"] == "S14"
    s04 = machine.supported(info(distro="fedora", distro_version="40"))
    assert s04["status"] == "unsupported" and s04["state_id"] == "S04" and s04["reason"]
    mint = machine.supported(info(distro="linuxmint", distro_like="ubuntu debian", distro_version="22"))
    assert mint["status"] == "untested_derivative" and "linuxmint" in mint["reason"]
    deb = machine.supported(info(distro="debian", distro_like="", distro_version="12"))
    assert deb["status"] == "untested_derivative" and "Debian" in deb["reason"]
    assert machine.supported(info(os="macos", distro="macos"))["status"] == "unsupported"
    assert machine.supported(info(jetson=True))["state_id"] == "S41"


def test_a_changed_machine_is_reported_from_the_stored_fingerprint(client, tmp_path):
    prefix = Prefix(tmp_path / "prefix")
    prefix.root.mkdir()
    prefix.write_state({"autodock-gpu": {"name": "AutoDock-GPU", "host": {"glibc": "2.39", "arch": "x86_64", "gpu_ccs": ["8.6"],
                                                                        "gpu_names": ["NVIDIA RTX 4060"], "driver": "1.0",
                                                                        "prefix": str(prefix.root)}}})
    machine.forget_cache()
    body = client.get("/api/system").json()
    assert body["prefix"]["exists"] is True and body["prefix"]["components"] == 1 and body["prefix"]["state"] == "ok"
    assert body["fingerprint_at_install"]["gpus"] == ["NVIDIA RTX 4060"]
    changed = body["machine_changed"]
    assert changed is not None and "gpu" in changed["changed"] and changed["text"]


def test_gpu_samples_say_why_a_value_is_missing():
    rows = machine.parse_smi("0, GPU-2d64e730-d73f, NVIDIA X, 366, 8151, [N/A], [N/A], 8.41\n1, [N/A], Other, 1, 2, 3, 4, 5\n",
                             "2026-10-25T00:00:00.000Z")
    assert rows[0].id == "gpu-0-2d64e730" and rows[0].memory_used_mb == 366 and rows[0].utilisation_pct is None
    assert rows[0].temperature_c is None and rows[0].power_w == 8.41
    assert "utilisation, temperature" in rows[0].unavailable_reason and "[N/A]" in rows[0].unavailable_reason
    assert rows[1].id == "gpu-1" and rows[1].uuid is None and rows[1].unavailable_reason is None
    assert machine.parse_smi("garbage\n", "t") == []


# ---- 4.4: the status strip ---------------------------------------------------------------------------------------------------------
def test_uptime_never_goes_negative_when_the_wall_clock_is_stepped_back(client, monkeypatch):
    """WSL2 steps the wall clock when the host clock syncs; the strip measured uptime on it and once said -1.2 s."""
    real = machine.time.time
    monkeypatch.setattr(machine.time, "time", lambda: real() - 3600)          # an hour back, as a clock sync might step it
    assert client.get("/api/status").json()["api"]["uptime_s"] >= 0


def test_status_is_cheap_and_complete(client, monkeypatch):
    client.get("/api/system")                                      # the strip reuses this detection, never its own
    detections = []
    monkeypatch.setattr(machine, "detect", lambda *a, **k: detections.append(1))
    body = client.get("/api/status").json()
    assert detections == []
    assert set(body) == {"api", "gpus", "gpus_unavailable_reason", "needs_you", "install", "disk", "engines", "runs",
                         "attention", "sampled_at"}
    assert body["api"]["version"] == __version__ and body["api"]["pid"] == os.getpid() and body["api"]["uptime_s"] >= 0
    assert body["needs_you"] == 0 and body["install"] is None and body["runs"] == {"running": 0, "paused": 0}
    assert body["disk"]["data_total_bytes"] > 0 and body["disk"]["warning"] is None
    assert [e["id"] for e in body["engines"]] == [e for e in machine.ENGINE_ORDER if e in REGISTRY] + \
        [e for e in REGISTRY if e not in machine.ENGINE_ORDER]
    assert all(e["state"] in ENGINE_STATES and e["selftest_age_s"] is None for e in body["engines"])
    assert all(e["state"] in ("not_installed", "not_available") for e in body["engines"])   # an empty prefix
    assert (body["gpus"] == []) == (body["gpus_unavailable_reason"] is not None)
    for gpu in body["gpus"]:
        assert gpu["memory_total_mb"] > 0 and gpu["sampled_at"].endswith("Z") and gpu["source"] == "nvidia-smi"
        if gpu["utilisation_pct"] is None or gpu["temperature_c"] is None or gpu["power_w"] is None:
            assert gpu["unavailable_reason"]
    again = client.get("/api/status").json()
    assert again["sampled_at"] >= body["sampled_at"]


def test_status_counts_screens_decisions_and_attention(client, tmp_path, monkeypatch):
    from ligandry.api import runstate

    db = runstate.store()
    running = db.create_run("a", {})
    db.set_status(running, "running")
    paused = db.create_run("b", {})
    db.set_status(paused, "running")
    db.set_paused(paused, True)
    done = db.create_run("c", {})
    db.set_status(done, "done")
    runstate.active()[running] = object()                       # a process exists for the first one
    runstate.active()[paused] = object()
    try:
        body = client.get("/api/status").json()
        assert body["runs"] == {"running": 1, "paused": 1}
    finally:
        runstate.active().pop(running, None)
        runstate.active().pop(paused, None)
    # A draft keeps only the person's answers: the Decisions are those of the Plan last computed for it (F060). This test used to put
    # whole Decision documents inside the draft, a shape no draft ever has, which is why the pill counted nothing in real use.
    plan = tmp_path / "data" / "plans" / "cd34cd34cd34"
    plan.mkdir(parents=True)
    (plan / "plan.json").write_text(json.dumps({"plan_id": "cd34cd34cd34", "decisions": [
        {"id": "d1", "kind": "hetero_group", "question": "Keep FAD?", "required": True, "options": [], "answered_by": None},
        {"id": "d2", "kind": "salts", "question": "Strip salts?", "required": True, "options": [],
         "answered_by": {"option": "strip", "at": "2026-10-25T00:00:00Z"}},
        {"id": "d3", "kind": "msa_server", "question": "Use the server?", "required": False, "options": [], "answered_by": None}]}))
    drafts = tmp_path / "data" / "drafts"
    drafts.mkdir(parents=True)
    (drafts / "ab12ab12ab12.json").write_text(json.dumps({"id": "ab12ab12ab12", "name": "t", "status": "draft",
                                                          "plan": {"plan_id": "cd34cd34cd34", "plan_hash": "h" * 64, "at": "2026-10-25T00:00:00+00:00"}}))
    assert client.get("/api/status").json()["needs_you"] == 1
    write_record("gnina", "selftest", {"ok": False, "finished_at": record_now(), "error": {"title": "no"}}, tmp_path / "data")
    prefix = Prefix(tmp_path / "prefix")
    prefix.root.mkdir(exist_ok=True)
    (prefix.root / "components" / "gnina").mkdir(parents=True)
    (prefix.root / "components" / "gnina" / "gnina").write_text("")
    prefix.write_state({"gnina": {"name": "GNINA"}})
    body = client.get("/api/status").json()
    gnina = next(e for e in body["engines"] if e["id"] == "gnina")
    assert gnina["state"] in ("needs_repair", "not_available") and (gnina["selftest_age_s"] or 0) >= 0
    monkeypatch.setattr(machine.shutil, "disk_usage", lambda p: shutil._ntuple_diskusage(10 ** 12, 10 ** 12 - 10 ** 9, 10 ** 9))
    body = client.get("/api/status").json()
    assert body["disk"]["warning"] and "free" in body["disk"]["warning"]
    assert body["attention"] >= 1 + (1 if gnina["state"] == "needs_repair" else 0)


def test_status_shows_the_running_and_the_interrupted_install(client, tmp_path):
    prefix = Prefix(tmp_path / "prefix")
    prefix.install_dir.mkdir(parents=True)
    journal = prefix.journal_file("abc123abc123")
    journal.write_text("\n".join(json.dumps(e) for e in (
        {"type": "install.started", "install_id": "abc123abc123", "ts": "2026-10-25T00:00:00Z", "selected": ["gnina"], "pid": 999999999},
        {"type": "component.started", "install_id": "abc123abc123", "component": "gnina"})) + "\n")
    body = client.get("/api/status").json()
    assert body["install"] == {"id": "abc123abc123", "status": "interrupted", "component": "gnina", "fraction": None,
                               "indeterminate": True, "needs_input": False}
    prefix.lock_file.write_text(json.dumps({"pid": os.getpid(), "install_id": "abc123abc123", "started_at": "now", "face": "browser"}))
    body = client.get("/api/status").json()
    assert body["install"]["status"] == "running" and body["install"]["component"] == "gnina"
    journal.write_text(journal.read_text() + json.dumps({"type": "install.finished", "install_id": "abc123abc123",
                                                         "status": "success", "ts": "2026-10-25T00:01:00Z"}) + "\n")
    prefix.lock_file.unlink()
    assert client.get("/api/status").json()["install"] is None


def test_system_and_status_need_a_session(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    raw = TestClient(app, base_url="http://127.0.0.1:8000")
    assert raw.get("/api/system").status_code == 401 and raw.get("/api/status").status_code == 401
    assert store.work_offline() is False
