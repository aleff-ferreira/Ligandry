"""A run left `running` by a process that no longer exists is `interrupted`, never `stopped` (UX_SPEC 6.1, Home rule 4;
API_CONTRACT 8.3 `reconciled`), its stream ends at once, and it can continue from its stored configuration."""

from concurrent.futures import ThreadPoolExecutor
import json
import threading
import time

import pytest

from ligandry.api.app import app
from ligandry.api.runstate import store
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, register
from test_api_runs import Fake, body, wait_done


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    register(Fake())
    (tmp_path / "rec.pdb").write_text("")
    yield make_client(app), tmp_path
    REGISTRY.pop("apifake", None)


def test_running_run_without_a_process_becomes_interrupted_and_continues(client):
    c, tmp = client
    config = {**body(tmp), "engines": [{"engine_id": "apifake", "params": {}}]}
    st = store()
    rid = st.create_run("orphan", config)
    st.set_status(rid, "running")
    st.set_stage(rid, "engine")
    st.update_meta(rid, total=2, expected={"apifake": 2}, engines={"apifake": {"state": "running", "done": 0, "failed": 0, "skipped": 0}})
    doc = c.get(f"/api/runs/{rid}").json()
    assert doc["status"] == "interrupted" and doc["interrupted"] is True and doc["active"] is False and doc["resumable"] is True
    assert doc["reconciled"]["from"] == "running" and doc["reconciled"]["to"] == "interrupted" and doc["reconciled"]["at"].endswith("Z")
    assert "no process" in doc["reconciled"]["reason"] and doc["paused"] is False and doc["stopping"] is False
    assert doc["engines"][0]["status"] == "running" and doc["engines"][0]["pending"] == 2       # what the dead process last wrote
    assert [r["id"] for r in c.get("/api/runs?status=interrupted").json()] == [rid]
    with c.stream("GET", f"/api/runs/{rid}/events?v=2") as r:
        lines = [l for l in r.iter_lines() if l.startswith(("event:", "data:"))]
    assert lines[0] == "event: end" and json.loads(lines[1][6:])["type"] == "end"                 # no buffer, no journal: ends at once
    with c.stream("GET", f"/api/runs/{rid}/events") as r:
        v1 = [json.loads(l[6:]) for l in r.iter_lines() if l.startswith("data:")]
    assert [e["type"] for e in v1] == ["end"]
    assert c.post(f"/api/runs/{rid}/pause").status_code == 409                                    # not running: nothing to pause
    assert c.post(f"/api/runs/{rid}/restart").status_code == 202
    done = wait_done(c, rid)
    assert done["status"] == "done" and done["counts"] == {"done": 2, "failed": 0, "skipped": 0} and done["interrupted"] is False
    assert done["reconciled"] is not None and done["resumable"] is False                          # the history stays, the state moved on
    with c.stream("GET", f"/api/runs/{rid}/events?v=2") as r:
        started = next(json.loads(l[6:]) for l in r.iter_lines() if l.startswith("data:"))
    assert started["type"] == "run.started" and started["epoch_reason"] == "restart"


def test_queued_run_without_a_process_is_interrupted_too(client):
    c, tmp = client
    st = store()
    rid = st.create_run("never started", body(tmp))
    assert st.get_run(rid)["status"] == "queued"
    assert c.get(f"/api/runs/{rid}").json()["status"] == "interrupted"
    assert st.get_run(rid)["meta"]["reconciled"]["from"] == "queued"


def test_status_does_not_fail_an_active_export(client):
    from ligandry.api.machine import _runs

    _, tmp = client
    db = store()
    rid = db.create_run("finished", body(tmp))
    db.set_status(rid, "done")
    export_id = db.create_export(rid, {"include": {}})
    _runs()
    assert db.get_export(export_id)["status"] == "building"


def test_run_reads_wait_for_the_launch_to_register_ownership(client, monkeypatch):
    from ligandry.api import runstate

    c, tmp = client
    db = store()
    ready = threading.Event()
    reading = threading.Event()
    resume = threading.Event()
    run_ids = []
    original_record = db.set_record
    original_reconcile = runstate.reconcile_running

    def pause_launch(run_id, *args, **kwargs):
        run_ids.append(run_id)
        ready.set()
        assert resume.wait(5)
        return original_record(run_id, *args, **kwargs)

    def watch_read():
        reading.set()
        return original_reconcile()

    monkeypatch.setattr(db, "set_record", pause_launch)
    monkeypatch.setattr(runstate, "reconcile_running", watch_read)
    with ThreadPoolExecutor(max_workers=2) as pool:
        started = pool.submit(c.post, "/api/runs", json=body(tmp))
        try:
            assert ready.wait(5)
            observed = pool.submit(c.get, f"/api/runs/{run_ids[0]}")
            assert reading.wait(5)
        finally:
            resume.set()
        assert started.result().status_code == 201
        assert observed.result().json()["reconciled"] is None
    assert wait_done(c, run_ids[0])["status"] == "done"
