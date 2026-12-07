"""The sealed Record keeps the hash it was sealed with (cluster B4 of the December 2026 review; F108). Fixtures are those of tests/test_plan.py."""

import json

import pytest

from ligandry import record as R
from ligandry.api.app import app
from ligandry.api.runstate import store
from ligandry.api.session import make_client
from test_plan import FakePdbqt, FakeSmiles, draft_doc, home, supplied, wait_done   # noqa: F401  (home is a fixture)


@pytest.fixture
def client(home):
    return make_client(app)


def a_finished_run(client, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 4, "b": 2}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    plan = client.post("/api/plan", json={"draft": doc, "wait": True}).json()
    started = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert started.status_code == 201, started.text
    return wait_done(client, started.json()["id"])["id"]


def stored_hash(run_id):
    run = store().get_run(run_id)
    return run["record_hash"], (run["record"] or {}).get("record_hash")


def change_a_score(run_id):
    store()._exec("UPDATE results SET score=? WHERE run_id=? AND ligand=?", (-99.0, run_id, "a"))


def test_the_hash_written_when_the_screen_finished_is_the_one_a_read_finds_unchanged(client, tmp_path):
    rid = a_finished_run(client, tmp_path)
    sealed = stored_hash(rid)
    assert sealed[0] and sealed[0] == sealed[1]                                                       # the runner sealed it when the screen ended
    first = client.get(f"/api/runs/{rid}/record").json()
    again = client.get(f"/api/runs/{rid}/record").json()
    assert first["record_hash"] == again["record_hash"] == sealed[0]
    assert first["integrity"] == {"stored": sealed[0], "recomputed": sealed[0], "matches": True} == again["integrity"]
    assert stored_hash(rid) == sealed


def test_a_result_that_changed_after_the_seal_does_not_replace_the_hash_and_is_reported(client, tmp_path):
    rid = a_finished_run(client, tmp_path)
    sealed = stored_hash(rid)[0]
    change_a_score(rid)
    record = client.get(f"/api/runs/{rid}/record").json()
    assert record["record_hash"] == sealed and stored_hash(rid) == (sealed, sealed)                  # the seal stays: a read is not a re-seal
    assert record["integrity"]["stored"] == sealed and record["integrity"]["matches"] is False
    assert record["integrity"]["recomputed"] and record["integrity"]["recomputed"] != sealed
    assert client.get(f"/api/runs/{rid}/record").json()["record_hash"] == sealed                    # and it stays on every later read
    verify = client.post(f"/api/runs/{rid}/record/verify").json()
    assert verify["receptor"]["matches"] is True and verify["library"]["matches"] is None
    assert verify["record"] == {"matches": False, "stored": sealed, "recomputed": record["integrity"]["recomputed"]}
    assert stored_hash(rid) == (sealed, sealed)


def test_verify_says_the_record_matches_when_nothing_changed(client, tmp_path):
    rid = a_finished_run(client, tmp_path)
    sealed = stored_hash(rid)[0]
    assert client.post(f"/api/runs/{rid}/record/verify").json()["record"] == {"matches": True, "stored": sealed, "recomputed": sealed}


def test_the_notes_are_outside_the_hash_and_the_integrity_is_never_stored(client, tmp_path):
    rid = a_finished_run(client, tmp_path)
    sealed = stored_hash(rid)[0]
    r = client.patch(f"/api/runs/{rid}/record", json={"notes": {"text": "good", "tags": ["x"]}})
    assert r.status_code == 200 and r.json()["notes"]["text"] == "good" and r.json()["record_hash"] == sealed
    assert r.json()["integrity"]["matches"] is True
    stored = store().get_run(rid)["record"]
    assert "integrity" not in stored and stored["notes"]["text"] == "good" and stored_hash(rid) == (sealed, sealed)
    assert client.post(f"/api/runs/{rid}/record/verify").json()["record"]["matches"] is True
    assert R.hash_of({**stored, "integrity": {"matches": False}}) == R.hash_of(stored)               # a record never counts its own verdict
    change_a_score(rid)
    r = client.patch(f"/api/runs/{rid}/record", json={"notes": {"text": "changed my mind"}})            # editing notes on a changed run keeps the seal too
    assert r.json()["record_hash"] == sealed and r.json()["integrity"]["matches"] is False and stored_hash(rid) == (sealed, sealed)


def test_a_record_that_was_never_hashed_is_sealed_once_by_the_first_read(client, tmp_path):
    rid = a_finished_run(client, tmp_path)
    run = store().get_run(rid)
    legacy = {k: v for k, v in run["record"].items() if k != "record_hash"}
    store()._exec("UPDATE runs SET record=?, record_hash=NULL WHERE id=?", (json.dumps(legacy), rid))      # a run finished before records were hashed
    assert stored_hash(rid) == (None, None)
    first = client.get(f"/api/runs/{rid}/record").json()
    assert first["record_hash"] and stored_hash(rid)[0] == first["record_hash"]                       # sealed now, at the first read
    assert first["integrity"] == {"stored": first["record_hash"], "recomputed": first["record_hash"], "matches": True}
    change_a_score(rid)
    later = client.get(f"/api/runs/{rid}/record").json()
    assert later["record_hash"] == first["record_hash"] and later["integrity"]["matches"] is False     # sealed once: it is not sealed again


def test_a_running_screen_has_no_hash_and_no_integrity_verdict_yet(client, tmp_path):
    from ligandry.api import runs as runs_module  # noqa: F401  (the store is shared)

    run_id = store().create_run("running", {"receptor": str(tmp_path / "rec.pdb")}, plan_id=None, plan_hash=None, record=None)
    store().set_status(run_id, "running")
    record = client.get(f"/api/runs/{run_id}/record").json()
    assert record["record_hash"] is None and record["integrity"] is None
    verify = client.post(f"/api/runs/{run_id}/record/verify").json()
    assert verify["record"] == {"matches": None, "stored": None, "recomputed": None}
