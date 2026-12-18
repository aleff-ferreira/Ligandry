"""The installer's API (API_CONTRACT 4.6 to 4.14, 4.21, 4.22) through the host simulator: the detached job, its
stream and controls, the faults of UX_SPEC 3.12, repair and removal, storage, Doctor, devices and the network.

Every install here runs the real detached job (`python -m ligandry.installer --job ...` in its own session, I-5)
against a scratch prefix with the simulated executor, so the journal, the lock, the control file and the state
rebuild are exercised as in production; only the downloads and builds are sleeps.
"""

import json
import os
import shutil
import time
from pathlib import Path

import pytest

from documented import documented, operation, read_stream
from ligandry._testing import simulate
from ligandry.api import install as install_api
from ligandry.api.app import app
from ligandry.api.jobs import JobRef
from ligandry.api.libraries import LibrarySummary
from ligandry.api.receptors import ReceptorDoc
from ligandry.api.session import make_client
from ligandry.components import Catalog
from ligandry.engines.records import now as record_now, write_record
from ligandry.installer import Prefix, step_signature
from ligandry.installer.state import read_journal

STARTER = {"profile": "starter", "with": [], "without": [], "prefix": None, "options": {}, "defer": []}


@pytest.fixture
def host(monkeypatch, tmp_path):
    """A client against a scratch prefix and a simulated host: `host(fixture, faults)` returns the signed-in client."""
    def make(fixture="HF01", faults="", time_scale="0.002"):
        monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
        monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
        monkeypatch.setenv("LIGANDRY_SIMULATE_HOST", fixture)
        monkeypatch.setenv("LIGANDRY_SIM_TIME_SCALE", time_scale)
        if faults:
            monkeypatch.setenv("LIGANDRY_FAULT", faults)
        else:
            monkeypatch.delenv("LIGANDRY_FAULT", raising=False)
        simulate.reset()
        install_api.forget_caches()
        try:
            from ligandry.api import machine
            machine.forget_cache()
        except Exception:        # noqa: BLE001
            pass
        return make_client(app)
    yield make
    install_api.forget_caches()
    simulate.reset()


def plan(client, body=STARTER):
    r = client.post("/api/install/plan", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def start(client, body=STARTER, **extra):
    doc = plan(client, body)
    r = client.post("/api/install", json={"plan_hash": doc["plan_hash"], **extra})
    assert r.status_code == 202, r.text
    return r.json(), doc


def wait_status(client, install_id, statuses, timeout=30):
    deadline = time.monotonic() + timeout
    state = None
    while time.monotonic() < deadline:
        state = client.get(f"/api/install/{install_id}").json()
        if state["status"] in statuses:
            return state
        time.sleep(0.05)
    raise AssertionError(f"install did not reach {statuses}: {state and state['status']}")


def stream(client, install_id, **headers):
    lines = read_stream(client, f"/api/install/{install_id}/events", timeout=60, **headers).lines        # a stream that never ends fails, never stalls
    data = [json.loads(line[6:]) for line in lines if line.startswith("data: ")]
    ids = [line[4:] for line in lines if line.startswith("id: ")]
    names = [line[7:] for line in lines if line.startswith("event: ")]
    return data, ids, names


# ---- the plan (4.8) ---------------------------------------------------------------------------------------------------------------
def test_the_plan_is_pure_hashed_and_host_resolved(host, tmp_path):
    c = host("HF01")
    doc = plan(c)
    assert len(doc["plan_hash"]) == 64 and set(doc["plan_hash"]) <= set("0123456789abcdef")
    assert plan(c)["plan_hash"] == doc["plan_hash"]                                   # the same selection, the same hash
    assert not (tmp_path / "prefix").exists() or not list((tmp_path / "prefix").glob("*.jsonl"))   # nothing written
    ids = [x["id"] for x in doc["components"]]
    assert ids[:2] == ["core", "rdkit-meeko"] and "autodock-gpu" in ids and "cuda-core" in ids      # Ampere: prebuilt CUDA + cuda-core
    adg = next(x for x in doc["components"] if x["id"] == "autodock-gpu")
    assert adg["status"] == "planned" and adg["hardware_bound"] is None
    assert [s["type"] for s in adg["steps"] if s["applies"]] == ["github_release", "verify"]
    assert all(s["count"] == len(adg["steps"]) for s in adg["steps"])
    cuda = next(x for x in doc["components"] if x["id"] == "cuda-core")
    assert cuda["included_because"] == ["AutoDock-GPU cannot start without it"]
    assert doc["totals"]["parts"] == 6 and doc["totals"]["download_bytes"] > 0 and doc["totals"]["disk_bytes"] > 0
    assert doc["hosts"] and {h["host"] for h in doc["hosts"]} >= {"github.com", "pypi.org", "conda.anaconda.org"}
    assert doc["will_not_touch"] and "your shell profile or PATH" in doc["will_not_touch"]
    assert doc["prerequisites"]["system_step"] is None and doc["can_start"] is True and doc["blockers"] == []
    assert doc["disk"]["margin_pct"] == 15 and doc["disk"]["by_mount"][0]["ok"] is True
    assert doc["equivalent_command"] == "ligandry install --profile starter"
    assert doc["lock"]["version"] == 1 and {e["id"] for e in doc["lock"]["components"]} == set(ids)
    assert doc["host"]["arch"] == "x86_64" and doc["host"]["gpus"] == ["NVIDIA GeForce RTX 3080 (compute capability 8.6)"]
    assert doc["network_speed"]["bytes_per_s"] == 8.4e6 and doc["network_speed"]["evidence"] == "measured_here"


def ranges(doc, path="$"):
    """Every `seconds` / `est_seconds` in a document that is neither null nor a plain number, with where it was found."""
    found = []
    if isinstance(doc, dict):
        for key, value in doc.items():
            if key in ("seconds", "est_seconds") and value is not None and not isinstance(value, (int, float)):
                found.append((f"{path}.{key}", value))
            else:
                found += ranges(value, f"{path}.{key}")
    elif isinstance(doc, list):
        for index, value in enumerate(doc):
            found += ranges(value, f"{path}[{index}]")
    return found


def assert_ranges(doc, minimum=1):
    """API_CONTRACT 2.1: a time estimate is a `Range`, `{low, high}`, never the `[low, high]` list the plan keeps inside (F254)."""
    found = ranges(doc)
    assert len(found) >= minimum, f"only {len(found)} time estimates to check, expected at least {minimum}"
    for where, value in found:
        assert isinstance(value, dict) and set(value) == {"low", "high"}, f"{where}: {value!r} is not a Range"
        assert 0 <= value["low"] <= value["high"], f"{where}: {value!r}"


def test_every_time_estimate_the_installer_sends_is_a_range_object(host):
    contract = json.loads((Path(__file__).resolve().parent.parent / "packages" / "api-client" / "openapi.json").read_text())["components"]["schemas"]
    assert contract["Range"]["required"] == ["low", "high"]
    for name in ("Profile", "InstallPlanStep", "InstallPlanComponent"):
        assert contract[name]["properties"]["seconds"]["oneOf"][0] == {"$ref": "#/components/schemas/Range"}
    c = host("HF01")
    doc = plan(c)
    assert_ranges(doc, minimum=10)                                                      # components, their steps, the totals
    assert doc["totals"]["seconds"]["low"] > 0
    assert_ranges(c.get("/api/profiles").json(), minimum=2)
    assert_ranges(c.get("/api/components").json(), minimum=2)
    assert_ranges(plan(c, {**STARTER, "profile": None, "with": ["gnina"]}))
    assert_ranges(c.post("/api/components/lock", json={"version": 1, "created_at": "2026-12-05T00:00:00Z", "ligandry": "0",
                                                       "host": doc["host"], "components": [{"id": "core"}, {"id": "rdkit-meeko"}]}).json())


def test_the_install_stream_and_a_repair_preview_send_ranges_too(host):
    c = host("HF01")
    ref, doc = start(c)
    data, _, _ = stream(c, ref["install_id"])
    assert_ranges(data[0]["plan"], minimum=10)                                          # the plan the job was started with
    started = [e for e in data if e["type"] == "step.started"]
    assert started and any(e["est_seconds"] for e in started)
    for event in started:
        assert event["est_seconds"] is None or set(event["est_seconds"]) == {"low", "high"}, event
    wait_status(c, ref["install_id"], {"finished"})
    preview = c.post("/api/components/autodock-gpu/repair", json={"mode": "repair", "preview": True})
    assert preview.status_code == 200
    assert_ranges(preview.json())


def test_the_plan_refuses_unknown_profiles_and_components(host):
    c = host("HF01")
    r = c.post("/api/install/plan", json={**STARTER, "profile": "nope"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "E_VALIDATION" and r.json()["error"]["fields"][0]["loc"] == ["body", "profile"]
    r = c.post("/api/install/plan", json={**STARTER, "profile": None, "with": ["nope"]})
    assert r.status_code == 422 and "nope" in r.json()["error"]["cause"]


def test_blackwell_plans_the_source_build_with_its_four_facts(host):
    c = host("HF02")
    doc = plan(c)
    adg = next(x for x in doc["components"] if x["id"] == "autodock-gpu")
    assert adg["status"] == "planned" and adg["hardware_bound"]["targets"] == "120" and len(adg["hardware_bound"]["facts"]) == 4
    types = [s["type"] for s in adg["steps"] if s["applies"]]
    assert types == ["conda_env", "git", "run", "copy", "verify"] or types == ["micromamba", "conda_env", "git", "run", "copy", "verify"]
    build = next(s for s in adg["steps"] if s["type"] == "run")
    assert build["indeterminate"] is True and build["evidence"] == "unverified" and build["seconds"] is None   # never timed here (L8)
    assert "cuda-core" not in [x["id"] for x in doc["components"]]                 # the source build links its own libraries
    assert "S11" in doc["states"] and any(n["code"] == "S11" for n in doc["notices"])
    assert any(n["code"] == "S25" for n in doc["notices"])                          # micromamba is added, once


def test_excluded_components_are_absent_from_the_steps(host):
    c = host("HF08")                                                                  # Ubuntu 20.04, glibc 2.31
    doc = plan(c, {**STARTER, "profile": "gnina"})
    gn = next(x for x in doc["components"] if x["id"] == "gnina")
    assert gn["status"] == "excluded" and gn["steps"] == [] and "glibc" in gn["reason"]
    assert any(e["id"] == "gnina" and e["remote_possible"] for e in doc["excluded"])


def test_a_failing_driver_blocks_gpu_parts_instead_of_choosing_opencl_silently(host):
    c = host("HF05")                                                                  # nvidia-smi present, failing (S09)
    doc = plan(c)
    adg = next(x for x in doc["components"] if x["id"] == "autodock-gpu")
    assert adg["status"] == "excluded" and "S09" in doc["states"]
    assert not any(s["type"] == "github_release" and "ocl" in (s.get("title") or "").lower() for s in adg["steps"] if s["applies"])
    doc = plan(c, {**STARTER, "options": {"assume_no_gpu": True}})                    # 'Continue without a GPU'
    adg = next(x for x in doc["components"] if x["id"] == "autodock-gpu")
    assert adg["status"] == "excluded" and "S09" not in doc["states"] and "OpenCL" in adg["reason"]   # the Starter is prepare only (S08)
    doc = plan(c, {**STARTER, "profile": None, "with": ["autodock-gpu"], "options": {"assume_no_gpu": True}})
    adg = next(x for x in doc["components"] if x["id"] == "autodock-gpu")
    assert adg["status"] == "planned" and any("OpenCL" in s["title"] for s in adg["steps"] if s["applies"])
    assert doc["prerequisites"]["system_step"] and "ocl-icd-libopencl1" in doc["prerequisites"]["system_step"]["command"]["text"]


def test_missing_system_packages_block_install_with_the_system_step_card(host):
    c = host("HF03")                                                                  # slim 22.04: loader libraries missing
    doc = plan(c)
    card = doc["prerequisites"]["system_step"]
    assert card and card["command"]["needs_root"] is True and card["command"]["text"].startswith("sudo apt-get install -y --no-install-recommends ")
    assert {l["package"] for l in card["lines"]} >= {"libgomp1", "libx11-6"} and card["check_ids"] == ["P12", "P13"]
    assert card["leave_out"] and card["wsl"] is False and doc["can_start"] is False
    assert any(b["code"] == "E_SUDO_NEEDED" for b in doc["blockers"])
    r = c.post("/api/install", json={"plan_hash": doc["plan_hash"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "E_SUDO_NEEDED"


def test_vina_gpu_brings_its_own_opencl_loader_so_a_host_without_one_is_not_sent_to_an_administrator(host):
    """The Vina-GPU program is linked against the loader of its own environment (conda-forge `ocl-icd`, the first install step) and finds it through its rpath:
    on the WSL2 host that has no system `libOpenCL.so.1` at all (2026-11-21), `ldd` with no LD_LIBRARY_PATH resolves it to the environment and every real run
    used it. The manifest used to ask for the system loader anyway, so installing Vina-GPU there stopped at `E_SUDO_NEEDED` and a root-only `apt-get install`."""
    from ligandry.components import Catalog

    comp = Catalog.load().get("vina-gpu")
    first = comp.install[0]
    assert first["type"] == "conda_env" and "ocl-icd" in first["packages"]
    assert "libOpenCL.so.1" not in comp.libs_needed(set()) and "libOpenCL.so.1" not in comp.apt

    c = host("HF01")                                                                  # a host whose library table has no libOpenCL.so.1
    doc = plan(c, {**STARTER, "profile": None, "with": ["vina-gpu"]})
    card = doc["prerequisites"]["system_step"]
    assert not card or "ocl-icd-libopencl1" not in card["command"]["text"]
    assert not any(b["code"] == "E_SUDO_NEEDED" and "ocl-icd-libopencl1" in json.dumps(b) for b in doc["blockers"])
    vg = next(x for x in doc["components"] if x["id"] == "vina-gpu")
    assert vg["status"] == "planned"


def test_not_enough_disk_is_a_422_before_anything_starts(host):
    c = host("HF12")
    doc = plan(c)
    assert "S16" in doc["states"] and doc["disk"]["by_mount"][0]["ok"] is False and doc["can_start"] is False
    assert [f["id"] for f in doc["disk"]["options"]] == ["smaller", "folder", "clean"]
    r = c.post("/api/install", json={"plan_hash": doc["plan_hash"]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "E_DISK_FULL"


def test_slow_network_offers_to_defer_the_big_part(host):
    c = host("HF13", "slow_net")
    doc = plan(c)
    assert "S23" in doc["states"] and doc["slow_network"]["component"] == "autodock-gpu"
    assert [f["id"] for f in doc["slow_network"]["fixes"]] == ["defer", "smaller", "bundle", "continue"]
    deferred = plan(c, {**STARTER, "defer": ["autodock-gpu"]})
    assert next(x for x in deferred["components"] if x["id"] == "autodock-gpu")["status"] == "deferred"
    assert deferred["totals"]["download_bytes"] < doc["totals"]["download_bytes"] and deferred["equivalent_command"].endswith("--defer autodock-gpu")


def test_an_unknown_or_stale_plan_hash_is_409_plan_stale(host, monkeypatch):
    c = host("HF01")
    r = c.post("/api/install", json={"plan_hash": "0" * 64})
    assert r.status_code == 409 and r.json()["error"]["code"] == "PLAN_STALE"
    doc = plan(c)
    monkeypatch.setenv("LIGANDRY_SIMULATE_HOST", "HF02")                               # the machine changed under the plan
    install_api.forget_host()
    simulate.reset()
    r = c.post("/api/install", json={"plan_hash": doc["plan_hash"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "PLAN_STALE"
    assert r.json()["current"]["plan_hash"] != doc["plan_hash"]                        # the fresh plan rides along


# ---- the job: start, state, stream, log (4.9 to 4.11) -------------------------------------------------------------------------
def test_an_install_runs_detached_streams_and_finishes(host, tmp_path):
    c = host("HF01")
    ref, doc = start(c)
    install_id = ref["install_id"]
    assert len(install_id) == 12 and ref["events_url"] == f"/api/install/{install_id}/events" and ref["state_url"] == f"/api/install/{install_id}"
    current = c.get("/api/install/current").json()["install"]
    assert current and current["id"] == install_id and current["status"] in ("running", "paused")
    pid = current["pid"]
    assert pid and pid != os.getpid()                                                   # its own process (I-5)
    data, ids, names = stream(c, install_id)
    types = [e["type"] for e in data]
    assert types[0] == "install.plan" and types[1] == "install.started" and types[-2] == "install.finished" and types[-1] == "end"
    assert data[0]["plan"]["plan_hash"] == doc["plan_hash"] and data[1]["plan_hash"] == doc["plan_hash"] and data[1]["source"] == "browser"
    assert names == types and all(i.startswith("1.") for i in ids) and len(ids) == len(data) - 1   # v2 framing; `end` has no id
    for e in data:
        assert e["scope"] == "install" and e["v"] == 2 and e["install_id"] == install_id and e["ts"].endswith("Z")
    for required in ("component.started", "step.started", "step.progress", "step.finished", "component.verifying", "component.finished", "install.progress"):
        assert required in types, required
    started = next(e for e in data if e["type"] == "step.started")
    assert {"component", "step", "count", "step_type", "title", "why", "command", "phases", "indeterminate", "est_seconds", "evidence"} <= set(started)
    finished = data[-2]
    assert finished["status"] == "success" and set(finished["installed"]) == {x["id"] for x in doc["components"] if x["status"] == "planned"}
    assert finished["log_path"].endswith(f"install-{install_id}.log") and finished["lock_path"].endswith(".install.lock")
    state = wait_status(c, install_id, {"finished"})
    assert state["result"] == "success" and state["can_run_example"] is True and state["pid"] == pid
    assert {x["status"] for x in state["components"]} == {"installed"} and all(x["smoke_test"]["status"] == "ok" for x in state["components"])
    assert state["progress"]["fraction"] == 1.0 or state["progress"]["label"] == "Finished"
    adg = next(x for x in state["components"] if x["id"] == "autodock-gpu")
    assert [s["status"] for s in adg["steps"]] == ["ok", "ok"] and adg["steps"][0]["progress"]["bytes_total"] == 12513120
    assert c.get("/api/install/current").json()["install"] is None                     # finished: nothing current
    log = c.get(f"/api/install/{install_id}/log").json()
    assert log["total"] >= 0 and log["offset"] == 0 and log["next_offset"] >= 0
    prefix = Prefix(tmp_path / "prefix")
    assert set(prefix.read_state()) >= {"core", "autodock-gpu"} and not prefix.lock_file.exists()
    # An engine's card says what the engine says of itself (R10: `describe.readiness`, the same answer as Home, the top bar and the engine's
    # page). The real verifier runs and records the engine's self-test at install time; the simulated one does not, so until a passing
    # self-test is on record the card is `check_stale`, exactly as `/api/engines` says `check_again`.
    adg_card = lambda: next(x for x in c.get("/api/components").json() if x["id"] == "autodock-gpu")["state"]  # noqa: E731
    assert adg_card() == "check_stale"
    write_record("autodock-gpu", "selftest", {"engine": "autodock-gpu", "ok": True, "finished_at": record_now(), "seconds": 1.0, "sentence": "Docked."},
                 tmp_path / "data")
    assert adg_card() == "installed"


def test_the_stream_resumes_from_last_event_id_and_ends_for_a_late_reader(host):
    c = host("HF01")
    ref, _ = start(c)
    install_id = ref["install_id"]
    wait_status(c, install_id, {"finished"})
    data, ids, _ = stream(c, install_id)
    seqs = [e["seq"] for e in data if e["type"] != "end"]
    assert seqs == list(range(len(seqs))), f"an event was repeated or lost on the way: {seqs}"       # the first read says so, not a later mismatch
    total = len(seqs)
    tail, tail_ids, _ = stream(c, install_id, **{"Last-Event-ID": f"1.{total - 3}"})
    assert [e["seq"] for e in tail[:-1]] == [total - 2, total - 1] and tail[-1]["type"] == "end"
    end_only, _, _ = stream(c, install_id, **{"Last-Event-ID": f"1.{total - 1}"})
    assert [e["type"] for e in end_only] == ["end"]                                   # at the last id: `end`, never a hang
    reset, _, _ = stream(c, install_id, **{"Last-Event-ID": "7.3"})
    assert reset[0]["type"] == "reset" and reset[0]["as_of"] == 0 and reset[1]["seq"] == 0   # another epoch: replay from the start
    after, _, _ = stream(c, install_id, **{})
    assert after[0]["seq"] == 0
    r = c.get("/api/install/aaaaaaaaaaaa/events")
    assert r.status_code == 404 and r.json()["error"]["code"] == "E_NOT_FOUND"
    assert c.get("/api/install/not-an-id").status_code == 404


def test_a_second_install_is_refused_while_one_runs(host):
    c = host("HF01", time_scale="0.05")
    ref, doc = start(c)
    r = c.post("/api/install", json={"plan_hash": doc["plan_hash"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "E_LOCKED"
    assert r.json()["error"]["subject"] == {"kind": "install", "id": ref["install_id"]} and r.json()["current"]["id"] == ref["install_id"]
    c.post(f"/api/install/{ref['install_id']}/cancel", json={"mode": "stop_and_clean"})
    wait_status(c, ref["install_id"], {"finished"})


# ---- control (4.12) -----------------------------------------------------------------------------------------------------------
def test_pause_resume_cancel_and_cleanup(host, tmp_path):
    c = host("HF01", time_scale="0.05")
    ref, _ = start(c)
    install_id = ref["install_id"]
    r = c.post(f"/api/install/{install_id}/pause", json={})
    assert r.status_code == 202 and r.json()["at"] == "step_boundary" and "component" in r.json()["waiting_for"]
    state = wait_status(c, install_id, {"paused"}, timeout=15)
    assert any(x["status"] == "paused" for x in state["components"])
    assert c.post(f"/api/install/{install_id}/pause", json={}).status_code == 409                    # NOT_RUNNING while paused
    assert c.post(f"/api/install/{install_id}/cleanup", json={}).json()["error"]["code"] == "RUNNING"  # not for a live install
    r = c.post(f"/api/install/{install_id}/resume", json={})
    assert r.status_code == 202 and r.json() == {"ok": True}
    wait_status(c, install_id, {"running"}, timeout=15)
    assert c.post(f"/api/install/{install_id}/resume", json={}).json()["error"]["code"] == "NOT_PAUSED"
    r = c.post(f"/api/install/{install_id}/cancel", json={"mode": "stop_and_clean"})
    assert r.status_code == 202 and r.json()["mode"] == "stop_and_clean" and r.json()["downloads_kept"] is True
    assert set(r.json()["will_keep"]) >= {"core"} and r.json()["will_remove"]
    state = wait_status(c, install_id, {"finished"}, timeout=20)
    assert state["result"] == "cancelled"
    data, _, _ = stream(c, install_id)
    types = [e["type"] for e in data]
    assert "install.paused" in types and "install.resumed" in types and "rollback.started" in types and data[-2]["status"] == "cancelled"
    assert any(x["status"] == "cancelled" for x in state["components"]) and any(x["status"] == "not_attempted" for x in state["components"])
    assert [f["id"] for f in data[-2]["next"]] == ["resume", "remove"]                      # S28: Resume, Remove what was installed
    r = c.post(f"/api/install/{install_id}/cleanup", json={})
    assert r.status_code == 202 and r.json()["ok"] is True
    assert not Prefix(tmp_path / "prefix").lock_file.exists()


def test_cancel_after_this_part_lets_the_current_part_finish(host):
    c = host("HF01", time_scale="0.05")
    ref, _ = start(c)
    install_id = ref["install_id"]
    wait_status(c, install_id, {"running"})
    r = c.post(f"/api/install/{install_id}/cancel", json={"mode": "after_component"})
    assert r.status_code == 202 and r.json()["will_remove"] == []
    state = wait_status(c, install_id, {"finished"}, timeout=30)
    assert state["result"] == "cancelled" and any(x["status"] == "installed" for x in state["components"])
    assert not any(x["status"] == "cancelled" for x in state["components"])            # nothing was killed mid-step


def test_skip_a_part_and_everything_that_needs_it(host):
    c = host("HF01", time_scale="0.05")
    ref, _ = start(c)
    install_id = ref["install_id"]
    wait_status(c, install_id, {"running"})
    r = c.post(f"/api/install/{install_id}/skip", json={"component": "cuda-core"})
    assert r.status_code == 202 and r.json()["not_attempted"] == ["cuda-core", "autodock-gpu"]
    state = wait_status(c, install_id, {"finished"}, timeout=30)
    by = {x["id"]: x for x in state["components"]}
    assert by["cuda-core"]["status"] == "not_attempted" and by["autodock-gpu"]["status"] == "not_attempted"
    assert by["autodock-gpu"]["waiting_for"] == "cuda-core" and state["result"] == "success"


def test_control_endpoints_refuse_a_finished_install(host):
    c = host("HF01")
    ref, _ = start(c)
    wait_status(c, ref["install_id"], {"finished"})
    for action in ("pause", "cancel", "skip"):
        r = c.post(f"/api/install/{ref['install_id']}/{action}", json={"component": "core", "mode": "stop_and_clean"})
        assert r.status_code == 409 and r.json()["error"]["code"] == "NOT_RUNNING", action
    assert c.post(f"/api/install/{ref['install_id']}/resume", json={}).json()["error"]["code"] == "NOT_PAUSED"
    r = c.post(f"/api/install/{ref['install_id']}/retry-step", json={"component": "core"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "STEP_NOT_FAILED"


# ---- faults (UX_SPEC 3.12, HF13) ------------------------------------------------------------------------------------------------
def test_a_host_down_once_is_retried_visibly(host):
    c = host("HF13", "host_down")
    ref, _ = start(c)
    state = wait_status(c, ref["install_id"], {"finished"})
    data, _, _ = stream(c, ref["install_id"])
    retrying = [e for e in data if e["type"] == "step.retrying"]
    assert retrying and retrying[0]["attempt"] == 2 and retrying[0]["error"]["code"] == "E_NET_HOST"
    assert state["result"] == "success"                                                   # a network blink never discards work (I-7)


def test_a_disk_full_pauses_and_continues_after_the_user_frees_space(host, tmp_path):
    c = host("HF13", "disk_full")
    ref, _ = start(c)
    install_id = ref["install_id"]
    state = wait_status(c, install_id, {"paused"}, timeout=20)
    data = journal_now(tmp_path, install_id)
    error = next(e for e in data if e["type"] == "error")
    assert error["error"]["code"] == "E_DISK_FULL" and [f["id"] for f in error["error"]["fixes"]] == ["continue", "stop"]
    assert next(e for e in data if e["type"] == "install.paused")["reason"] == "E_DISK_FULL"
    assert c.post(f"/api/install/{install_id}/resume", json={}).status_code == 202
    state = wait_status(c, install_id, {"finished"}, timeout=30)
    assert state["result"] == "success"                                                   # S47: finished parts kept, the step retried


def journal_now(tmp_path, install_id):
    """The events written so far, read from the job's journal.

    A paused job is alive, so its event stream does not end, and the test client runs an ASGI app to completion
    before it returns a response: streaming here would wait forever. The journal is the same record the stream
    replays (UX_SPEC I-5), so the assertions are the same."""
    return read_journal(Prefix(tmp_path / "prefix").journal_file(install_id))


def test_a_damaged_download_is_fetched_again_then_fails_with_a_rollback(host):
    c = host("HF13", "checksum")
    ref, _ = start(c)
    state = wait_status(c, ref["install_id"], {"finished"})
    data, _, _ = stream(c, ref["install_id"])
    assert any(e["type"] == "step.retrying" and e["error"]["code"] == "E_CHECKSUM_MISMATCH" for e in data)
    failed = next(e for e in data if e["type"] == "component.finished" and e["status"] == "failed")
    assert failed["error"]["code"] == "E_CHECKSUM_MISMATCH" and any(e["type"] == "rollback.finished" and e["component"] == failed["component"] for e in data)
    assert state["result"] == "partial" and [f["id"] for f in data[-2]["next"]] == ["retry"]


def test_no_network_fails_the_parts_that_download_and_waits_the_rest(host):
    c = host("HF13", "net_down")
    ref, _ = start(c)
    state = wait_status(c, ref["install_id"], {"finished"}, timeout=40)
    by = {x["id"]: x for x in state["components"]}
    assert by["rdkit-meeko"]["status"] == "failed" and by["rdkit-meeko"]["error"]["code"] == "E_NET_UNREACHABLE"
    assert by["core"]["status"] == "installed"                                           # core has no download: it still verified
    assert state["result"] == "partial"
    data, _, _ = stream(c, ref["install_id"])
    assert sum(1 for e in data if e["type"] == "step.retrying" and e["component"] == "rdkit-meeko") == 2      # three attempts, visibly


def test_a_build_failure_is_per_component_and_retry_step_reruns_only_it(host, monkeypatch):
    c = host("HF13", "build_fail")
    ref, _ = start(c)
    install_id = ref["install_id"]
    state = wait_status(c, install_id, {"finished"}, timeout=40)
    by = {x["id"]: x for x in state["components"]}
    adg = by["autodock-gpu"]
    assert adg["status"] == "failed" and adg["error"]["code"] == "E_BUILD_FAILED" and adg["error"]["raw"]
    assert by["sample-data"]["status"] == "installed" and state["result"] == "partial"      # the others continued (I-7)
    build = next(s for s in adg["steps"] if s["status"] == "failed")
    assert build["progress"]["lines"] >= 2 and build["progress"]["last_line"]
    monkeypatch.delenv("LIGANDRY_FAULT")                                                 # the user fixed it
    simulate.reset()
    r = c.post(f"/api/install/{install_id}/retry-step", json={"component": "autodock-gpu"})
    assert r.status_code == 202
    state = wait_status(c, install_id, {"running", "paused", "finished"}, timeout=10)
    assert state["epoch"] == 2
    state = wait_status(c, install_id, {"finished"}, timeout=40)
    assert state["result"] == "success" and {x["id"]: x["status"] for x in state["components"]}["autodock-gpu"] == "installed"
    skipped = [s for x in state["components"] for s in x["steps"] if s["status"] == "skipped"]
    assert skipped                                                                        # finished steps were not run again


def test_an_engine_that_cannot_start_is_installed_but_not_working(host):
    c = host("HF13", "glibc_old")
    ref, _ = start(c)
    state = wait_status(c, ref["install_id"], {"finished"})
    adg = next(x for x in state["components"] if x["id"] == "autodock-gpu")
    assert adg["status"] == "installed_not_working" and adg["smoke_test"]["status"] == "failed"
    assert adg["smoke_test"]["decoded"]["code"] == "E_GLIBC_TOO_OLD" and adg["error"]["code"] == "E_GLIBC_TOO_OLD"
    assert [f["id"] for f in adg["error"]["fixes"]] == ["remove", "remote"]
    assert state["result"] == "partial"
    card = next(x for x in c.get("/api/components").json() if x["id"] == "autodock-gpu")
    assert card["state"] == "installed_not_working" and card["health"]["ok"] is False and card["health"]["code"] == "E_GLIBC_TOO_OLD"


def test_a_stale_lock_is_cleared_and_reported(host, tmp_path):
    c = host("HF13", "stale_lock")
    ref, _ = start(c)
    assert ref["notices"] and ref["notices"][0]["code"] == "S33_STALE"
    wait_status(c, ref["install_id"], {"finished"})


def test_a_damaged_install_record_is_restored_and_said_so(host):
    c = host("HF13", "state_corrupt")
    ref, _ = start(c)
    wait_status(c, ref["install_id"], {"finished"})
    data, _, _ = stream(c, ref["install_id"])
    recovered = next(e for e in data if e["type"] == "error" and e["error"]["code"] == "E_STATE_CORRUPT")
    assert "restored" in recovered["error"]["effect"]
    pre = c.get("/api/preflight?refresh=1").json()
    assert "S34" in pre["states"] or "S01" in pre["states"]


def test_an_interrupted_install_is_current_resumable_and_cleanable(host, tmp_path):
    c = host("HF13", "step_killed")
    current = c.get("/api/install/current").json()["install"]
    assert current and current["status"] == "interrupted" and current["id"] == simulate.KILLED_INSTALL_ID
    by = {x["id"]: x for x in current["components"]}
    assert by["rdkit-meeko"]["status"] == "installed" and by["autogrid4"]["status"] == "running"      # the one the kill caught mid-step
    assert c.post(f"/api/install/{current['id']}/pause", json={}).json()["error"]["code"] == "NOT_RUNNING"
    r = c.post(f"/api/install/{current['id']}/resume", json={})
    assert r.status_code == 202
    state = wait_status(c, current["id"], {"finished"}, timeout=30)
    assert state["epoch"] == 2 and state["result"] == "success"
    assert {x["id"]: x["status"] for x in state["components"]}["autogrid4"] == "installed"
    assert c.get("/api/install/current").json()["install"] is None


def resume_after_a_step_finished(host, monkeypatch, tmp_path, signature):
    """The killed install of the S32 fixture with one record more in its journal: the autogrid4 step finished (`ok`, under `signature`)
    before the kill. Returns the state of the resumed install and the events of the resumed run (the stream carries the latest epoch)."""
    c = host("HF13", "step_killed")
    assert c.get("/api/install/current").json()["install"]["status"] == "interrupted"       # the fixture writes the killed journal on the first call
    # The resumed job is a new process, and a new process prepares the fixture again: with the fault still set it would write the killed
    # journal over the one made here, and the record below would be gone before the job read it.
    monkeypatch.delenv("LIGANDRY_FAULT")
    simulate.reset()
    journal = Prefix(tmp_path / "prefix").journal_file(simulate.KILLED_INSTALL_ID)
    seq = max(e["seq"] for e in read_journal(journal)) + 1
    finished = {"seq": seq, "epoch": 1, "ts": "2026-10-13T09:09:00Z", "install_id": simulate.KILLED_INSTALL_ID, "type": "step.finished",
                "component": "autogrid4", "step": 0, "status": "ok", "duration_s": 12.0, "signature": signature}
    with open(journal, "a") as fh:
        fh.write(json.dumps(finished) + "\n")
    assert c.post(f"/api/install/{simulate.KILLED_INSTALL_ID}/resume", json={}).status_code == 202
    state = wait_status(c, simulate.KILLED_INSTALL_ID, {"finished"}, timeout=30)
    data, _, _ = stream(c, simulate.KILLED_INSTALL_ID)
    return state, data


def test_a_resume_does_not_run_again_a_step_that_finished_before_the_interruption(host, monkeypatch, tmp_path):
    recipe = step_signature(Catalog.load().components["autogrid4"].install[0])                # what the manifest says today, so it is the recipe that ran
    state, data = resume_after_a_step_finished(host, monkeypatch, tmp_path, recipe)
    assert state["epoch"] == 2 and state["result"] == "success" and {x["id"]: x["status"] for x in state["components"]}["autogrid4"] == "installed"
    assert [(e["step"], e["reason"]) for e in data if e["type"] == "step.skipped" and e["component"] == "autogrid4"] == [(0, "finished before the interruption")]
    assert not [e for e in data if e["type"] == "step.started" and e["component"] == "autogrid4"]       # nothing ran a second time


def test_a_resume_runs_again_a_step_whose_recipe_is_not_the_one_that_finished(host, monkeypatch, tmp_path):
    state, data = resume_after_a_step_finished(host, monkeypatch, tmp_path, '{"packages": ["an-older-recipe"], "type": "conda_env"}')
    assert state["epoch"] == 2 and state["result"] == "success"
    assert not [e for e in data if e["type"] == "step.skipped" and e["component"] == "autogrid4"]
    assert [e["step"] for e in data if e["type"] == "step.started" and e["component"] == "autogrid4"] == [0]


def test_cleanup_of_an_interrupted_install_removes_partial_directories(host, tmp_path):
    c = host("HF13", "step_killed")
    prefix = Prefix(tmp_path / "prefix")
    current = c.get("/api/install/current").json()["install"]
    partial = prefix.component_dir("autogrid4")
    partial.mkdir(parents=True, exist_ok=True)
    (partial / "half").write_text("x")
    r = c.post(f"/api/install/{current['id']}/cleanup", json={})
    assert r.status_code == 202 and any("autogrid4" in p for p in r.json()["removed"]) and not partial.exists()
    assert c.get("/api/install/current").json()["install"] is None
    assert prefix.read_state().get("rdkit-meeko")                                        # a finished part is never removed


def test_a_dry_run_runs_in_process_and_writes_nothing(host, tmp_path):
    c = host("HF01")
    ref, _ = start(c, dry_run=True)
    state = wait_status(c, ref["install_id"], {"finished"})
    assert state["dry_run"] is True and state["result"] == "success"
    assert not (tmp_path / "prefix" / "state.json").exists()


# ---- repair and removal (4.13) ---------------------------------------------------------------------------------------------------
def install_starter(c):
    ref, doc = start(c)
    wait_status(c, ref["install_id"], {"finished"})
    return ref["install_id"]


def wait_job(c, job_id, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = c.get(f"/api/jobs/{job_id}").json()
        if job["status"] in ("finished", "failed", "cancelled"):
            return job
        time.sleep(0.05)
    raise AssertionError("job did not finish")


def test_repair_previews_then_runs_as_an_install_job(host, tmp_path):
    c = host("HF01")
    install_starter(c)
    r = c.post("/api/components/nope/repair", json={"mode": "repair"})
    assert r.status_code == 404 and r.json()["error"]["code"] == "E_NOT_FOUND"
    r = c.post("/api/components/gnina/repair", json={"mode": "repair"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "NOT_INSTALLED"
    r = c.post("/api/components/autodock-gpu/repair", json={"mode": "rebuild", "preview": True})
    assert r.status_code == 200 and [s["type"] for s in r.json()["steps"]] == ["github_release", "verify"] and r.json()["environment_cause"] is None
    r = c.post("/api/components/autodock-gpu/repair", json={"mode": "rebuild"})
    assert r.status_code == 202 and r.json()["kind"] == "component.repair"
    job = wait_job(c, r.json()["job_id"])
    assert job["status"] == "finished" and job["result_ref"] == {"kind": "component", "id": "autodock-gpu"}
    current = c.get("/api/install/current").json()["install"]
    assert current is None                                                                 # the install job finished too
    assert Prefix(tmp_path / "prefix").read_state()["autodock-gpu"]["installed_at"]


def test_a_repair_that_fails_leaves_the_part_installed_and_its_retry_is_still_a_repair(host, tmp_path, monkeypatch):
    """F124: the record is not removed before the job runs, so a failed repair is a part that is still installed (and the card
    says so), and `retry-step` on it must repair again instead of finding the part 'already installed' and doing nothing."""
    c = host("HF01")
    install_starter(c)
    prefix = Prefix(tmp_path / "prefix")
    before = prefix.read_state()["autodock-gpu"]
    monkeypatch.setenv("LIGANDRY_FAULT", "net_down")                                       # the repair's job process inherits it
    r = c.post("/api/components/autodock-gpu/repair", json={"mode": "repair"})
    assert r.status_code == 202
    assert wait_job(c, r.json()["job_id"])["status"] == "failed"
    assert prefix.read_state()["autodock-gpu"] == before
    assert next(x for x in c.get("/api/components").json() if x["id"] == "autodock-gpu")["installed"] is True
    repair_id = next(p.name[:-len(".job.json")] for p in prefix.install_dir.glob("*.job.json") if json.loads(p.read_text()).get("repair"))
    monkeypatch.delenv("LIGANDRY_FAULT")
    r = c.post(f"/api/install/{repair_id}/retry-step", json={"component": "autodock-gpu"})
    assert r.status_code == 202, r.text
    assert json.loads(prefix.job_file(repair_id).read_text())["repair"] == {"component": "autodock-gpu", "mode": "repair"}
    state = wait_status(c, repair_id, {"finished"})
    assert state["result"] == "success"
    assert prefix.read_state()["autodock-gpu"]["install_id"] == repair_id and prefix.read_state()["autodock-gpu"]["installed_at"] != before["installed_at"]


def test_remove_previews_refuses_referenced_and_runs_as_a_job(host, tmp_path):
    c = host("HF01")
    install_starter(c)
    r = c.delete("/api/components/cuda-core?preview=1")
    assert r.status_code == 200
    body = r.json()
    assert body["data_untouched"] is True and {d["id"] for d in body["dependants"]} >= {"autodock-gpu"} and body["keeps"]
    assert any("molecule sets" in k for k in body["keeps"])
    r = c.delete("/api/components/cuda-core")
    assert r.status_code == 409 and r.json()["error"]["code"] == "REFERENCED" and "autodock-gpu" in r.json()["error"]["cause"]
    r = c.delete("/api/components/autodock-gpu?preview=1")
    assert r.json()["also_remove_offer"] == {"id": "cuda-core", "text": "Also remove GPU runtime (CUDA core)? Nothing else needs it."}
    r = c.delete("/api/components/autodock-gpu")
    assert r.status_code == 202 and r.json()["kind"] == "component.remove"
    assert wait_job(c, r.json()["job_id"])["status"] == "finished"
    assert "autodock-gpu" not in Prefix(tmp_path / "prefix").read_state()
    assert c.delete("/api/components/autodock-gpu").status_code == 404


def test_the_lock_round_trips_and_the_bundle_is_reserved(host):
    c = host("HF01")
    install_starter(c)
    lock = c.get("/api/components/lock").json()
    assert lock["version"] == 1 and {e["id"] for e in lock["components"]} >= {"core", "autodock-gpu"} and lock["host"]["arch"] == "x86_64"
    adg = next(e for e in lock["components"] if e["id"] == "autodock-gpu")
    assert adg["version"] == "1.6" and adg["sha256"] and adg["source"].startswith("github:ccsb-scripps/AutoDock-GPU@v1.6") and adg["variant"] == "prebuilt_cuda"
    toml = c.get("/api/components/lock?format=toml")
    assert toml.status_code == 200 and toml.headers["content-type"].startswith("application/toml") and '[[components]]' in toml.text
    r = c.post("/api/components/lock", json=lock)
    assert r.status_code == 200 and all(x["status"] == "installed" for x in r.json()["components"] if x["id"] in {e["id"] for e in lock["components"]})
    bad = {**lock, "components": [{"id": "nope", "version": None, "sha256": None, "source": None, "variant": None}]}
    assert c.post("/api/components/lock", json=bad).status_code == 422
    r = c.post("/api/components/bundle", json={"with": ["gnina"], "for": {"distro_version": "24.04", "arch": "x86_64", "gpu": None}, "output": "download"})
    assert r.status_code == 501 and r.json()["error"]["code"] == "E_NOT_AVAILABLE"


# ---- storage (4.13) ---------------------------------------------------------------------------------------------------------------
@pytest.fixture
def external_cache(tmp_path, monkeypatch):
    """A small, real cache outside the prefix. Never walk the developer's package caches in a simulated host."""
    home = tmp_path / "home"
    for name in ("HOME", "USERPROFILE"):
        monkeypatch.setenv(name, str(home))
    monkeypatch.delenv("UV_CACHE_DIR", raising=False)
    monkeypatch.delenv("CONDA_PKGS_DIRS", raising=False)
    sample = home / ".cache" / "pip" / "archive"
    sample.parent.mkdir(parents=True)
    sample.write_bytes(b"external")
    return sample


def test_storage_lists_categories_cleans_only_ligandry_caches_and_sandboxes_the_chooser(host, tmp_path, external_cache):
    c = host("HF01")
    install_starter(c)
    prefix = Prefix(tmp_path / "prefix")
    prefix.downloads_dir.mkdir(parents=True, exist_ok=True)
    (prefix.downloads_dir / "big.part").write_bytes(b"x" * 4096)
    doc = c.get("/api/storage").json()
    assert [x["id"] for x in doc["categories"]] == ["software", "caches", "maps", "molecule_sets", "targets", "screens", "logs", "exports"]
    caches = next(x for x in doc["categories"] if x["id"] == "caches")
    assert any(a["id"] == "caches.downloads" and a["frees_bytes"] >= 4096 for a in caches["actions"])
    assert [(o["tool"], o["bytes"]) for o in doc["other_caches"]] == [("pip", len(b"external"))]
    assert doc["other_caches"][0]["note"] == "not Ligandry's; shown for information only"
    r = c.post("/api/storage/clean", json={"actions": ["nope"], "preview": True})
    assert r.status_code == 422
    r = c.post("/api/storage/clean", json={"actions": ["caches.downloads"], "preview": True})
    assert r.status_code == 200 and r.json()["frees_bytes"] >= 4096 and r.json()["removes"][0]["what"]
    r = c.post("/api/storage/clean", json={"actions": ["caches.downloads"], "preview": False})
    assert r.status_code == 202 and r.json()["kind"] == "storage.clean"
    assert wait_job(c, r.json()["job_id"])["status"] == "finished" and not prefix.downloads_dir.exists()
    assert external_cache.read_bytes() == b"external"
    (tmp_path / "data").mkdir(exist_ok=True)
    (tmp_path / "data" / "mol.smi").write_text("CCO ethanol\n")
    r = c.get("/api/storage/browse", params={"root": "data", "path": ""})
    assert r.status_code == 200 and {e["name"] for e in r.json()["entries"]} >= {"mol.smi"} and {x["id"] for x in r.json()["roots"]} >= {"home", "data"}
    for bad in ("../", "/etc", "../../etc/passwd"):
        assert c.get("/api/storage/browse", params={"root": "data", "path": bad}).status_code == 422, bad
    assert c.get("/api/storage/browse", params={"root": "nope", "path": ""}).status_code == 422
    r = c.post("/api/storage/pick", json={"root": "data", "path": "nope.pdb", "as": "receptor"})
    assert r.status_code == 404


def test_a_part_a_running_screen_uses_is_not_removed_repaired_or_rebuilt_under_it(host, tmp_path, monkeypatch):
    """F137: remove, repair and rebuild only looked for a running INSTALL: one confirmed click could take the executable (or its environment)
    away from a screen that was running with it. The previews say who is using the part; the action itself is a 409."""
    import types

    from ligandry.api import runstate

    c = host("HF01")
    install_starter(c)
    prefix = Prefix(tmp_path / "prefix")
    assert c.delete("/api/components/autodock-gpu?preview=1").json()["running_screens"] == []            # nobody is using it yet
    screen = types.SimpleNamespace(engines=[types.SimpleNamespace(engine_id="autodock-gpu")])
    monkeypatch.setitem(runstate._ACTIVE, "aaaaaaaaaaaa", screen)
    using = [{"id": "aaaaaaaaaaaa", "name": "aaaaaaaaaaaa"}]

    for cid in ("autodock-gpu", "cuda-core", "autogrid4"):                                                # the engine, what it needs, the maps tool
        preview = c.delete(f"/api/components/{cid}?preview=1")
        assert preview.status_code == 200 and preview.json()["running_screens"] == using, cid
        r = c.delete(f"/api/components/{cid}?force=1")
        assert r.status_code == 409 and r.json()["error"]["code"] == "E_RUN_ACTIVE", (cid, r.text)
        assert "aaaaaaaaaaaa" in r.json()["error"]["cause"] and cid in prefix.read_state()                 # named, and nothing was removed
    for mode in ("repair", "rebuild"):
        assert c.post("/api/components/autodock-gpu/repair", json={"mode": mode, "preview": True}).json()["running_screens"] == using
        r = c.post("/api/components/autodock-gpu/repair", json={"mode": mode})
        assert r.status_code == 409 and r.json()["error"]["code"] == "E_RUN_ACTIVE", r.text
    assert next(f for f in prefix.component_dir("autodock-gpu").iterdir())                                # its files are still there
    r = c.delete("/api/components/sample-data")                                                           # a part no screen needs goes as before
    assert r.status_code == 202 and wait_job(c, r.json()["job_id"])["status"] == "finished"
    monkeypatch.delitem(runstate._ACTIVE, "aaaaaaaaaaaa")
    assert c.delete("/api/components/autodock-gpu?preview=1").json()["running_screens"] == []
    r = c.post("/api/components/autodock-gpu/repair", json={"mode": "repair"})
    assert r.status_code == 202 and wait_job(c, r.json()["job_id"])["status"] == "finished"


def test_storage_does_not_offer_what_a_running_install_or_screen_is_using(host, tmp_path, monkeypatch, external_cache):
    """F126 through the API: the list of actions follows what runs now, and a request for a busy one is a 422 that says why."""
    from ligandry.api import runstate

    c = host("HF01", time_scale="0.05")
    prefix = Prefix(tmp_path / "prefix")
    prefix.downloads_dir.mkdir(parents=True, exist_ok=True)
    (prefix.downloads_dir / "gnina.tar.gz.part").write_bytes(b"partial")
    old = tmp_path / "data" / "cache" / "grids" / "oldmap"
    old.mkdir(parents=True)
    (old / "meta.json").write_text("{}")
    os.utime(old, (time.time() - 40 * 86400, time.time() - 40 * 86400))

    def offered():
        return {a["id"] for cat in c.get("/api/storage").json()["categories"] for a in cat["actions"]}

    assert {"caches.downloads", "maps.unused"} <= offered()
    ref, _ = start(c)
    install_id = ref["install_id"]
    try:
        assert "caches.downloads" not in offered()
        # Keep the real installer and its lock alive across the requests, even on a slow CI machine.
        assert c.post(f"/api/install/{install_id}/pause", json={}).status_code == 202
        wait_status(c, install_id, {"paused"})
        available = offered()
        assert "caches.downloads" not in available and "maps.unused" in available
        for preview in (True, False):
            r = c.post("/api/storage/clean", json={"actions": ["caches.downloads"], "preview": preview})
            assert r.status_code == 422 and "while an installation runs" in r.json()["error"]["cause"]
        assert (prefix.downloads_dir / "gnina.tar.gz.part").read_bytes() == b"partial"
    finally:
        c.post(f"/api/install/{install_id}/cancel", json={"mode": "stop_and_clean"})
        wait_status(c, install_id, {"finished"})
    assert "caches.downloads" in offered()
    monkeypatch.setitem(runstate._ACTIVE, "aaaaaaaaaaaa", object())                         # a screen runs
    assert "maps.unused" not in offered() and "caches.downloads" in offered()
    for preview in (True, False):
        r = c.post("/api/storage/clean", json={"actions": ["maps.unused"], "preview": preview})
        assert r.status_code == 422 and "while a screen runs" in r.json()["error"]["cause"]
    assert (old / "meta.json").read_text() == "{}"
    assert external_cache.read_bytes() == b"external"


# ---- doctor (4.14) -----------------------------------------------------------------------------------------------------------------
def test_doctor_runs_as_a_job_and_reports(host):
    c = host("HF01")
    assert c.get("/api/doctor/report").status_code == 404
    install_starter(c)
    r = c.post("/api/doctor", json={"include_test_screen": True})
    assert r.status_code == 202 and r.json()["kind"] == "doctor"
    job = wait_job(c, r.json()["job_id"])
    assert job["status"] == "finished" and job["result_url"] == f"/api/doctor/report?job_id={job['job_id']}"
    report = c.get("/api/doctor/report").json()
    assert report["job_id"] == job["job_id"] and report["worst"] in ("ok", "note", "fix", "blocked")
    groups = {row["group"] for row in report["rows"]}
    assert groups >= {"computer", "gpu", "engine", "prep", "record", "test_screen"}
    engine = next(row for row in report["rows"] if row["id"] == "engine:autodock-gpu")
    assert engine["status"] == "ok" and engine["smoke_test"]["status"] == "ok"
    assert report["support_report"].startswith("Ligandry doctor report") and "/home/" not in report["support_report"]
    assert report["raw"]["preflight"]["checks"] and len(report["raw"]["preflight"]["checks"]) == 17
    types = [json.loads(l[6:])["type"] for l in read_stream(c, f"/api/jobs/{job['job_id']}/events").lines if l.startswith("data: ")]
    assert "doctor.step" in types and types[-2:] == ["job.finished", "end"]
    assert c.get(f"/api/doctor/report?job_id={job['job_id']}").json()["job_id"] == job["job_id"]
    assert c.get("/api/doctor/report?job_id=000000000000").status_code == 404


def test_doctor_test_screen_row_reads_as_a_note_the_stream_and_the_report_agree_and_it_does_not_change_the_verdict(host):
    """`include_test_screen` adds the row of the end-to-end test screen, which this version does not have: it says so as a note (what the stream said all
    along), not as a `pending` row that every client draws as still running; and a placeholder is not a result, so it leaves the verdict alone (F193)."""
    c = host("HF01")
    install_starter(c)
    plain = wait_job(c, c.post("/api/doctor", json={}).json()["job_id"])
    base = c.get(f"/api/doctor/report?job_id={plain['job_id']}").json()
    assert not any(row["id"] == "test_screen" for row in base["rows"])

    asked = wait_job(c, c.post("/api/doctor", json={"include_test_screen": True}).json()["job_id"])
    report = c.get(f"/api/doctor/report?job_id={asked['job_id']}").json()
    row = next(r for r in report["rows"] if r["id"] == "test_screen")
    assert row["group"] == "test_screen" and row["status"] == "note"
    assert row["detail"].startswith("Not available yet in this version")
    assert not any(r["status"] == "pending" for r in report["rows"])
    events = [json.loads(l[6:]) for l in read_stream(c, f"/api/jobs/{asked['job_id']}/events").lines if l.startswith("data: ")]
    step = next(e for e in events if e["type"] == "doctor.step" and e["id"] == "test_screen")
    assert step["status"] == row["status"] and step["detail"] == row["detail"]
    assert report["worst"] == base["worst"]
    assert "test_screen" in report["support_report"] and "Not available yet" in report["support_report"]


# ---- devices and network (4.21, 4.22) ----------------------------------------------------------------------------------------------
def test_devices_carry_the_index_each_engine_uses(host):
    c = host("HF07")
    doc = c.get("/api/devices").json()
    assert [d["name"] for d in doc["devices"]] == ["NVIDIA GeForce RTX 3090", "NVIDIA GeForce RTX 5090"]
    assert doc["index_base"]["autodock-gpu"] == 1 and doc["index_base"]["gnina"] == 0 and doc["index_base"]["boltz2"] is None
    second = doc["devices"][1]
    assert second["index_for"]["autodock-gpu"] == 2 and second["index_for"]["gnina"] == 1 and second["allowed"] is True
    assert second["id"] == "gpu-1" and second["unavailable_reason"] and doc["cpu"]["threads"] == 16 and doc["cpu"]["suggested_gnina_cpu"] >= 1


def test_network_reports_the_probe_and_a_test_job_refreshes_it(host):
    c = host("HF10")                                                                  # proxy with TLS inspection
    doc = c.get("/api/network").json()
    assert doc["online"] is True and doc["proxy"]["https_proxy"].startswith("http://user:***@") and doc["proxy"]["localhost_proxied"] is True
    failing = [h for h in doc["hosts"] if not h["ok"]]
    assert {h["host"] for h in failing} == {"conda.anaconda.org", "files.pythonhosted.org"} and {h["code"] for h in failing} == {"E_TLS"}
    assert doc["speed"]["evidence"] == "measured_here"
    r = c.post("/api/network/test", json={"hosts": ["github.com"], "settings": {"proxy_url": None, "no_proxy": "127.0.0.1", "ca_file": None}})
    assert r.status_code == 202 and r.json()["kind"] == "network.test"
    job = wait_job(c, r.json()["job_id"])
    assert job["status"] == "finished" and job["result_url"] == "/api/network"
    assert [h["host"] for h in c.get("/api/network").json()["hosts"]] == ["github.com"]
    offline = host("HF09")
    doc = offline.get("/api/network?refresh=1").json()
    assert doc["online"] is False and {h["code"] for h in doc["hosts"]} == {"E_NET_UNREACHABLE"}


# ---- profiles and components (4.6, 4.7) --------------------------------------------------------------------------------------------
def test_profiles_are_resolved_for_the_host(host):
    c = host("HF08")
    doc = c.get("/api/profiles").json()
    ids = [p["id"] for p in doc["profiles"]]
    assert ids[:5] == ["starter", "minimal", "docking", "full", "hpc-worker"] and {"example_only", "gnina", "boltz2", "dynamicbind", "cellgemma"} <= set(ids)
    starter = next(p for p in doc["profiles"] if p["id"] == "starter")
    assert starter["preselected"] is True and starter["available"] is True and starter["engine"] == "autodock-gpu"
    assert starter["download_bytes"] > 0 and starter["disk_bytes"] > 0 and starter["evidence"] in ("measured_here", "estimate", "unverified")
    gn = next(p for p in doc["profiles"] if p["id"] == "gnina")
    assert gn["available"] is False and "glibc" in gn["reason"] and gn["state_id"] == "S05"       # S05: GNINA not offered on 20.04
    assert doc["cheapest_engine"]["id"] == "autodock-gpu" and doc["cheapest_engine"]["variant"] == "prebuilt_cuda"
    no_gpu = host("HF04")
    doc = no_gpu.get("/api/profiles").json()
    assert doc["cheapest_engine"]["variant"] == "none" and doc["cheapest_engine"]["id"] is None
    starter = next(p for p in doc["profiles"] if p["id"] == "starter")
    assert "autodock-gpu" not in starter["components"] and any(e["id"] == "autodock-gpu" for e in starter["excluded"])


def test_components_keep_every_existing_field_and_add_the_card(host):
    c = host("HF01")
    docs = c.get("/api/components").json()
    gn = next(x for x in docs if x["id"] == "gnina")
    for key in ("id", "name", "group", "description", "size_mb", "requires", "installed", "status", "reasons", "remote_possible"):
        assert key in gn, key
    assert gn["state"] == "not_installed" and gn["engine_id"] == "gnina" and gn["title"] == "GNINA" and gn["why"]
    assert gn["sizes"]["download_bytes"] > 1_000_000_000 and gn["requirements"]["min_glibc"] == "2.35" and gn["requirements"]["cuda_min"] == "12.0"
    assert gn["requirements_status"]["met"] is True and gn["hosts"] and gn["version"]["pinned"] == "1.3.3" and gn["health"]["ok"] is None
    assert {d["id"] for d in gn["dependencies"]} == {"core", "cuda-core", "cuda-dnn"} and gn["variant"]["chosen"] == "prebuilt_cuda"
    assert c.get("/api/components?group=engine").json() and all(x["group"] == "engine" for x in c.get("/api/components?group=engine").json())
    old = host("HF08")
    gn = next(x for x in old.get("/api/components").json() if x["id"] == "gnina")
    assert gn["state"] == "not_available" and gn["requirements_status"]["met"] is False
    assert [m["kind"] for m in gn["requirements_status"]["missing"]] == ["glibc"] and gn["rating"]["reason_codes"] == ["S05"]


def test_a_changed_machine_needs_a_rebuild(host):
    c = host("HF13g")                                                                   # built for an RTX 3090, now an RTX 5070
    adg = next(x for x in c.get("/api/components").json() if x["id"] == "autodock-gpu")
    assert adg["state"] == "needs_rebuild" and adg["hardware_bound"]["built_for"]["gpus"] == ["NVIDIA GeForce RTX 3090 (compute capability 8.6)"]
    pre = c.get("/api/preflight").json()
    assert "S42" in pre["states"]
    r = c.post("/api/components/autodock-gpu/repair", json={"mode": "rebuild", "preview": True})
    assert r.status_code == 200 and [s["type"] for s in r.json()["steps"]][-1] == "verify"


# ---- every answer a route can give is a documented, validated model (UX_SPEC 11.1 rule 1; the MODELS stream) --------------------------
def test_remove_repair_and_clean_answer_with_the_models_they_document(host, tmp_path):
    """A preview (200) and a job (202) share one path; the main answer is the route's `response_model`, the other is
    listed in `responses`, and the real bodies of both validate against what is listed (nothing is dropped)."""
    c = host("HF01")
    install_starter(c)
    for method, template in (("DELETE", "/api/components/{cid}"), ("POST", "/api/components/{cid}/repair"), ("POST", "/api/storage/clean"),
                             ("POST", "/api/components/bundle"), ("POST", "/api/libraries/{library_id}/flex-sample")):
        route = operation(method, template)
        assert route.status_code in (202,) and route.response_model is JobRef, (method, template)    # the main answer is the job
    assert set(operation("DELETE", "/api/components/{cid}").responses) >= {200, 404, 409}
    # remove
    r = c.delete("/api/components/autodock-gpu?preview=1")
    assert r.status_code == 200
    preview = documented(r, "DELETE", "/api/components/{cid}")
    assert preview.data_untouched is True and preview.removes and preview.frees_bytes == sum(x.bytes for x in preview.removes)
    assert preview.also_remove_offer.id == "cuda-core" and preview.keeps
    r = c.delete("/api/components/cuda-core")
    assert r.status_code == 409 and documented(r, "DELETE", "/api/components/{cid}").error.code == "REFERENCED"
    assert documented(c.delete("/api/components/nope"), "DELETE", "/api/components/{cid}").code == "E_NOT_FOUND"
    # repair
    r = c.post("/api/components/autodock-gpu/repair", json={"mode": "repair", "preview": True})
    assert r.status_code == 200 and documented(r, "POST", "/api/components/{cid}/repair").steps
    r = c.post("/api/components/gnina/repair", json={"mode": "repair"})
    assert r.status_code == 409 and documented(r, "POST", "/api/components/{cid}/repair").error.code == "NOT_INSTALLED"
    r = c.post("/api/components/autodock-gpu/repair", json={"mode": "repair"})
    assert r.status_code == 202 and documented(r, "POST", "/api/components/{cid}/repair").kind == "component.repair"
    job = wait_job(c, r.json()["job_id"])
    assert job["status"] == "finished" and job["result_ref"] == {"kind": "component", "id": "autodock-gpu"}
    assert job["result_url"] == "/api/components" and c.get(job["result_url"]).status_code == 200      # a result URL that answers, not one that 405s
    # clean
    prefix = Prefix(tmp_path / "prefix")
    prefix.downloads_dir.mkdir(parents=True, exist_ok=True)
    (prefix.downloads_dir / "big.part").write_bytes(b"x" * 2048)
    r = c.post("/api/storage/clean", json={"actions": ["caches.downloads"], "preview": True})
    assert r.status_code == 200
    shown = documented(r, "POST", "/api/storage/clean")
    assert shown.frees_bytes >= 2048 and shown.frees_bytes == sum(x.bytes for x in shown.removes)
    assert documented(c.post("/api/storage/clean", json={"actions": ["nope"], "preview": True}), "POST", "/api/storage/clean").code == "E_VALIDATION"
    r = c.post("/api/storage/clean", json={"actions": ["caches.downloads"], "preview": False})
    assert r.status_code == 202 and documented(r, "POST", "/api/storage/clean").kind == "storage.clean"
    job = wait_job(c, r.json()["job_id"])
    assert job["status"] == "finished" and c.get(job["result_url"]).status_code == 200
    r = c.delete("/api/components/autodock-gpu")                                                           # the removal job, last: it changes what the rest needs
    assert r.status_code == 202 and documented(r, "DELETE", "/api/components/{cid}").kind == "component.remove"
    job = wait_job(c, r.json()["job_id"])
    assert job["status"] == "finished" and job["result_url"] == "/api/components" and c.get(job["result_url"]).status_code == 200
    # the offline bundle is reserved: its documented answer is the job it will be, and the refusal says so in the one error object
    r = c.post("/api/components/bundle", json={"with": ["gnina"], "for": {"distro_version": "24.04", "arch": "x86_64", "gpu": None}, "output": "download"})
    assert r.status_code == 501 and documented(r, "POST", "/api/components/bundle").error.code == "E_NOT_AVAILABLE"
    assert "offline_bundle" in str(operation("POST", "/api/components/bundle").responses[501]["description"])
    assert c.get("/api/system").json()["features"]["offline_bundle"] is False                        # the flag agrees with the 501


def test_the_chooser_makes_the_same_documents_an_upload_makes(host, tmp_path):
    """`POST /api/storage/pick` answers 201 with the receptor or the molecule set exactly as the upload routes do,
    refuses what the upload routes refuse with the same codes, and never reads outside the chooser's sandbox."""
    c = host("HF01")
    data = tmp_path / "data"
    data.mkdir(parents=True, exist_ok=True)
    shutil.copy(Path(__file__).parent / "data" / "receptor_fragment.pdb", data / "frag.pdb")
    (data / "mol.smi").write_text("CCO ethanol\nCC(=O)O acetic\nc1ccccc1 benzene\n")
    (data / "water.pdb").write_text("HETATM    1  O   HOH A   1       0.000   0.000   0.000  1.00  0.00           O\nEND\n")      # no protein in it
    (data / ".secret.smi").write_text("CCO hidden\n")
    (data / "big.pdb").write_bytes(b"")
    with open(data / "big.pdb", "r+b") as fh:
        fh.truncate((64 << 20) + 1)                                                    # sparse: one byte over the receptor limit
    # a receptor
    r = c.post("/api/storage/pick", json={"root": "data", "path": "frag.pdb", "as": "receptor"})
    assert r.status_code == 201, r.text
    parsed = documented(r, "POST", "/api/storage/pick")
    assert isinstance(parsed, ReceptorDoc) and parsed.source.kind == "picker" and parsed.source.filename == "frag.pdb" and parsed.status == "ready"
    assert "size_bytes" in r.json() and "bytes" not in r.json() and "analysis_backend" in r.json()
    assert str(tmp_path) not in r.text                                                   # no server path in the document
    assert c.get(f"/api/receptors/{parsed.id}").json() == r.json()                       # the same document the receptor routes give
    # a molecule set
    r = c.post("/api/storage/pick", json={"root": "data", "path": "mol.smi", "as": "library"})
    assert r.status_code == 201, r.text
    lib = documented(r, "POST", "/api/storage/pick")
    assert isinstance(lib, LibrarySummary) and lib.total == 3 and lib.name == "mol" and lib.source["kind"] == "picker" and str(tmp_path) not in r.text
    got = c.get(f"/api/libraries/{lib.id}").json()
    assert got["total"] == 3 and [x["name"] for x in got["ligands"]] == ["ethanol", "acetic", "benzene"]
    # refusals: the same codes the upload routes use, and the one error object
    refused = c.post("/api/storage/pick", json={"root": "data", "path": "water.pdb", "as": "receptor"})
    upload = c.post("/api/receptors", files={"file": ("water.pdb", (data / "water.pdb").read_bytes())})
    assert refused.status_code == upload.status_code == 422 and refused.json()["code"] == upload.json()["code"] and refused.json()["code"].startswith("T-")
    assert documented(refused, "POST", "/api/storage/pick").title == upload.json()["title"]               # the same refusal, word for word
    (data / "empty.smi").write_text("")
    empty = c.post("/api/storage/pick", json={"root": "data", "path": "empty.smi", "as": "library"})
    assert empty.status_code == 422 and empty.json()["code"] == "E_NO_MOLECULES" and not [d for d in (data / "libraries").iterdir() if not any(d.iterdir())]      # molecule sets live in the data folder (API_CONTRACT 1.9), which is `data` here
    assert c.post("/api/storage/pick", json={"root": "data", "path": "big.pdb", "as": "receptor"}).json()["code"] == "T-TOO-BIG"
    with open(data / "huge.smi", "wb") as fh:
        fh.truncate((2 << 30) + 1)                                                                     # sparse: one byte over the upload limit
    r = c.post("/api/storage/pick", json={"root": "data", "path": "huge.smi", "as": "library"})
    assert r.status_code == 413 and documented(r, "POST", "/api/storage/pick").error.code == "E_UPLOAD_TOO_LARGE"
    assert documented(c.post("/api/storage/pick", json={"root": "data", "path": "nope.pdb", "as": "receptor"}), "POST", "/api/storage/pick").code == "E_NOT_FOUND"
    for bad in ("../x.pdb", "/etc/passwd", "~/x", ".secret.smi", "sub/../../x.pdb"):
        r = c.post("/api/storage/pick", json={"root": "data", "path": bad, "as": "library"})
        assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION" and r.json()["fields"][0]["loc"] == ["body", "path"], bad
    assert c.post("/api/storage/pick", json={"root": "nope", "path": "mol.smi", "as": "library"}).status_code == 422
    (tmp_path / "outside.smi").write_text("CCO outside\n")
    (data / "link.smi").symlink_to(tmp_path / "outside.smi")                              # a link that leaves the root
    assert c.post("/api/storage/pick", json={"root": "data", "path": "link.smi", "as": "library"}).status_code == 422
