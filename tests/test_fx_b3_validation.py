"""Cluster B3, the validation of a set: a cancelled, failed or interrupted check is said so and can be run again (F290), and an
unrelated edit never declares it done (F300). A stand-in chemistry worker with a gate lets a test cancel a job mid-way, so no
RDKit is needed."""

import threading
import time

import pytest

from fx_b3_support import FakeWorker
from ligandry.api import libraries
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.prep import depict

ROWS = 20


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(libraries, "VALIDATE_SYNC_MAX", 5)          # a set of 20 rows is checked by a job ...
    monkeypatch.setattr(depict, "BATCH", 4)                         # ... in five batches
    return make_client(app)


def smi(n=ROWS):
    return "".join(f"{'C' * (i + 1)}O mol{i}\n" for i in range(n)).encode()          # every structure different: no repeats


def upload(client, data=None, name="m.smi"):
    r = client.post("/api/libraries", files=[("files", (name, data or smi()))])
    assert r.status_code == 201, r.text
    return r.json()


def wait_job(client, job_id, timeout=30.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = client.get(f"/api/jobs/{job_id}").json()
        if job["status"] in ("finished", "failed", "cancelled"):
            return job
        time.sleep(0.02)
    raise AssertionError("the job did not end")


def summary(client, library_id):
    return client.get(f"/api/libraries/{library_id}").json()


def start_and_cancel(client, monkeypatch):
    """Upload a set whose check is a job, cancel it after its first batch, and return the set once the job has ended."""
    gate, reached = threading.Event(), threading.Event()
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker(gate=gate, reached=reached))
    lib = upload(client)
    assert lib["validator"] == "pending" and lib["validation"]["status"] in ("queued", "running")
    assert reached.wait(10)
    job_id = lib["validation"]["job_id"]
    assert client.post(f"/api/jobs/{job_id}/cancel").status_code == 202
    gate.set()
    assert wait_job(client, job_id)["status"] == "cancelled"
    return lib["id"], job_id


# ---- F290: cancelling the check leaves a set that says so, and the check can be run again -----------------------------------
def test_a_cancelled_check_is_recorded_and_can_be_run_again(client, monkeypatch, tmp_path):
    library_id, job_id = start_and_cancel(client, monkeypatch)
    got = summary(client, library_id)
    assert got["validator"] == "pending" and got["funnel"]["valid"] is None and got["funnel"]["selected"] is None
    assert got["validation"]["status"] == "cancelled" and got["descriptors_ready"] is False
    store = libraries._store(libraries._dir(library_id))
    assert store.get_meta("validation")["state"] == "cancelled" and store.get_meta("validation")["job_id"] == job_id
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker())
    monkeypatch.setattr(libraries, "VALIDATE_SYNC_MAX", 1000)              # the second check is quick: it runs before the answer
    again = client.post(f"/api/libraries/{library_id}/validate")
    assert again.status_code == 200, again.text
    done = again.json()
    assert done["validator"] == "rdkit" and done["funnel"]["valid"] == ROWS and done["funnel"]["selected"] == ROWS
    assert done["descriptors_ready"] is True and store.get_meta("validation")["state"] == "done"


def test_a_failed_check_is_recorded_and_can_be_run_again(client, monkeypatch):
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker(fail_after=1))
    lib = upload(client)
    assert wait_job(client, lib["validation"]["job_id"])["status"] == "failed"
    got = summary(client, lib["id"])
    assert got["validator"] == "pending" and got["funnel"]["valid"] is None and got["validation"]["status"] == "failed"
    assert libraries._store(libraries._dir(lib["id"])).get_meta("validation")["state"] == "failed"
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker())
    monkeypatch.setattr(libraries, "VALIDATE_SYNC_MAX", 1000)
    assert client.post(f"/api/libraries/{lib['id']}/validate").json()["funnel"]["valid"] == ROWS


def test_a_check_that_was_running_when_the_server_stopped_is_reported_as_stalled_not_pending_for_ever(client, monkeypatch):
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker())
    monkeypatch.setattr(libraries, "VALIDATE_SYNC_MAX", 1000)
    lib = upload(client)
    store = libraries._store(libraries._dir(lib["id"]))
    store.update_where("", (), descriptors_state="pending")                 # the restart left the rows unchecked ...
    store.set_meta("validation", {"state": "running", "validator": "pending", "job_id": "0123456789ab"})      # ... and a job that is gone
    got = summary(client, lib["id"])
    assert got["validator"] == "pending" and got["validation"] is None and got["funnel"]["valid"] is None
    again = client.post(f"/api/libraries/{lib['id']}/validate").json()
    assert again["validator"] == "rdkit" and again["funnel"]["valid"] == ROWS and again["descriptors_ready"] is True


def test_validate_does_nothing_while_a_check_runs_and_when_every_row_is_checked(client, monkeypatch):
    gate, reached = threading.Event(), threading.Event()
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker(gate=gate, reached=reached))
    lib = upload(client)
    assert reached.wait(10)
    running = client.post(f"/api/libraries/{lib['id']}/validate")            # no second job on top of the first
    assert running.status_code == 200 and running.json()["validation"]["job_id"] == lib["validation"]["job_id"]
    gate.set()
    assert wait_job(client, lib["validation"]["job_id"])["status"] == "finished"
    worker = FakeWorker()
    monkeypatch.setattr(depict, "get_worker", lambda prefix: worker)
    done = client.post(f"/api/libraries/{lib['id']}/validate")
    assert done.status_code == 200 and done.json()["validator"] == "rdkit" and worker.calls == []
    assert client.post("/api/libraries/0123456789ab/validate").status_code == 404


def test_a_finished_check_stays_done(client, monkeypatch):
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker())
    for _ in range(5):                                                        # fast jobs: the 'running' note must never overwrite 'done'
        lib = upload(client)
        assert wait_job(client, lib["validation"]["job_id"])["status"] == "finished"
        got = summary(client, lib["id"])
        assert got["validator"] == "rdkit" and got["funnel"]["valid"] == ROWS


# ---- F054: a file whose every structure RDKit refuses makes no set -------------------------------------------------------------------
def test_a_file_that_rdkit_refuses_whole_answers_no_molecules_and_leaves_no_set(client, monkeypatch, tmp_path):
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker(invalid={"C", "CC"}))
    r = client.post("/api/libraries", files=[("files", ("bad.smi", b"C bad1\nCC bad2\n"))])
    assert r.status_code == 422 and r.json()["code"] == "E_NO_MOLECULES"
    assert "No ligands found" in r.json()["detail"] and "bad.smi line 1" in r.json()["detail"] and "valence" in r.json()["detail"]
    assert "set was not created" in r.json()["effect"] and "bad.smi line 2" in r.json()["raw"]
    assert client.get("/api/libraries").json() == [] and list((tmp_path / "data" / "libraries").iterdir()) == []


def test_a_file_with_some_structures_rdkit_accepts_still_makes_a_set(client, monkeypatch):
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker(invalid={"C"}))
    r = client.post("/api/libraries", files=[("files", ("mixed.smi", b"C bad1\nCCO good\n"))])
    assert r.status_code == 201 and r.json()["total"] == 1 and r.json()["funnel"]["problems"] == 1 and r.json()["validator"] == "rdkit"


def test_a_csv_that_waits_for_its_column_mapping_is_not_an_empty_set(client, monkeypatch):
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker(invalid={"C"}))
    r = client.post("/api/libraries", files=[("files", ("odd.csv", b"a,b\n1,2\n"))])
    assert r.status_code == 201 and r.json()["total"] == 0 and r.json()["needs_mapping"][0]["file"] == "odd.csv"


# ---- F300: an edit does not declare an unfinished check done ---------------------------------------------------------------
def test_an_unrelated_edit_does_not_release_the_counts_of_a_cancelled_check(client, monkeypatch):
    library_id, _ = start_and_cancel(client, monkeypatch)
    name = "mol0"
    for body in ({"tags": ["a"]}, {"role": "control_binder"}, {"rename": "renamed0"}):
        r = client.patch(f"/api/libraries/{library_id}/ligands/{name}", json=body)
        assert r.status_code == 200, r.text
        name = r.json()["name"]
        got = summary(client, library_id)
        assert got["validator"] == "pending" and got["funnel"]["valid"] is None and got["funnel"]["selected"] is None, body
        assert libraries._store(libraries._dir(library_id)).get_meta("validation")["state"] == "cancelled"
    assert client.post(f"/api/libraries/{library_id}/selection", json={"kind": "all"}).status_code == 200
    assert summary(client, library_id)["validator"] == "pending"


def test_a_finished_set_keeps_saying_done_after_edits(client, monkeypatch):
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker())
    monkeypatch.setattr(libraries, "VALIDATE_SYNC_MAX", 1000)
    lib = upload(client)
    assert client.patch(f"/api/libraries/{lib['id']}/ligands/mol1", json={"tags": ["x"]}).status_code == 200
    got = summary(client, lib["id"])
    assert got["validator"] == "rdkit" and got["funnel"]["valid"] == ROWS
