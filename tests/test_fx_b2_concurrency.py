"""B2 regression tests: two writers of one target (F025) and what a preparation does to the files screens point at (F293).

The slow step of a preparation is held on a `threading.Event`, never timed; the data folder is temporary."""

from __future__ import annotations

import threading
from pathlib import Path

import pytest

from fx_b2_data import FRAGMENT, client, home, upload_text  # noqa: F401  (client and home are fixtures)
from ligandry import targets
from ligandry.prep.tools import PrepError
from ligandry.runstore import RunStore
from test_receptors import standin_prefix, wait_job


@pytest.fixture
def held(monkeypatch, home):
    """A preparation that stops inside Meeko until released (`gate`), tells when it got there (`entered`), and can be made to fail."""
    standin_prefix(home)
    gate, entered = threading.Event(), threading.Event()
    mode = {"hold": True, "fail": False}
    real = targets.prepare_receptor

    def slow(*args, **kwargs):
        if mode["hold"]:
            entered.set()
            assert gate.wait(30), "the test never released the preparation"
        if mode["fail"]:
            raise PrepError("mk_prepare_receptor failed (1): stand-in refusal")
        return real(*args, **kwargs)

    monkeypatch.setattr(targets, "prepare_receptor", slow)
    return gate, entered, mode


def _start(client, tid: str, **body):
    r = client.post(f"/api/receptors/{tid}/prepare", json=body)
    assert r.status_code == 202, r.text
    return r.json()


# ---- F025 ----------------------------------------------------------------------------------------------------------------
def test_a_choice_saved_while_the_protein_is_being_prepared_is_kept_and_the_result_says_it_is_out_of_date(client, held):
    gate, entered, mode = held
    tid = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()["id"]
    ref = _start(client, tid)
    assert entered.wait(15)
    r = client.patch(f"/api/receptors/{tid}", json={"ph": 6.0})
    assert r.status_code == 200 and r.json()["ph"] == 6.0
    gate.set()
    assert wait_job(client, ref)["status"] == "finished"
    doc = client.get(f"/api/receptors/{tid}").json()
    assert doc["ph"] == 6.0 and doc["choices"]["ph"] == 6.0                          # it used to read 7.4 again: the job saved its stale copy
    assert doc["prepared"] is None and doc["prepared_state"]["state"] == "stale"      # what was prepared is for the old choices, and is not passed off as current
    assert "changed while" in doc["prepared_state"]["text"]
    assert doc["prepare_job"] is None
    mode["hold"] = False                                                              # preparing again is a new job for the new choices
    again = client.post(f"/api/receptors/{tid}/prepare?wait=1")
    assert again.status_code == 200 and again.json()["prepared"]["ph"] == 6.0


def test_a_failed_preparation_does_not_undo_a_choice_saved_meanwhile(client, held):
    gate, entered, mode = held
    mode["fail"] = True
    tid = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()["id"]
    ref = _start(client, tid)
    assert entered.wait(15)
    assert client.patch(f"/api/receptors/{tid}", json={"ph": 5.5, "waters": "keep"}).status_code == 200
    gate.set()
    assert wait_job(client, ref)["status"] == "failed"
    doc = client.get(f"/api/receptors/{tid}").json()
    assert doc["ph"] == 5.5 and doc["choices"]["waters"] == "keep"
    assert doc["prepared_state"]["state"] == "failed" and "stand-in refusal" in doc["prepared_state"]["error"]


def test_a_pocket_saved_and_a_reference_stored_while_preparing_survive_the_end_of_the_job(client, held):
    gate, entered, mode = held
    tid = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()["id"]
    ref = _start(client, tid)
    assert entered.wait(15)
    saved = client.post(f"/api/receptors/{tid}/pockets/save", json={"name": "mine", "box": {"center": [68, 85, 110], "size": [20, 20, 20]}})
    assert saved.status_code == 201, saved.text
    sdf = ("ref\n  tool\n\n  2  1  0  0  0  0  0  0  0  0999 V2000\n"
           f"{58.0:10.4f}{58.0:10.4f}{49.0:10.4f} C   0  0  0  0  0  0  0  0  0  0  0  0\n"
           f"{62.0:10.4f}{60.0:10.4f}{51.0:10.4f} N   0  0  0  0  0  0  0  0  0  0  0  0\n  1  2  1  0\nM  END\n$$$$\n")
    assert client.post(f"/api/receptors/{tid}/reference", files={"file": ("ref.sdf", sdf.encode())}).status_code == 201
    gate.set()
    assert wait_job(client, ref)["status"] == "finished"
    doc = client.get(f"/api/receptors/{tid}").json()
    assert [p["name"] for p in doc["pockets"]] == ["mine"] and len(doc["references"]) == 1
    assert doc["prepared_state"]["state"] == "done"                                   # nothing about the choices changed: it is current


def test_two_pockets_saved_at_once_are_both_kept(client, home, monkeypatch):
    tid = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()["id"]
    results = []
    barrier = threading.Barrier(2)
    meet = threading.Barrier(2)
    real_save = targets.save

    def racing_save(doc):
        """Make the race certain: the first saver waits (a second at most) for the other to have read the document too. Without the
        document's lock both have, and the second save undoes the first; with it the other is still waiting for the lock."""
        try:
            meet.wait(timeout=1.0)
        except threading.BrokenBarrierError:
            pass
        real_save(doc)

    monkeypatch.setattr(targets, "save", racing_save)

    def save(name: str):
        barrier.wait()
        results.append(client.post(f"/api/receptors/{tid}/pockets/save",
                                   json={"name": name, "box": {"center": [68, 85, 110], "size": [20, 20, 20]}}).status_code)

    threads = [threading.Thread(target=save, args=(n,)) for n in ("one", "two")]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert results == [201, 201]
    assert sorted(p["name"] for p in client.get(f"/api/receptors/{tid}").json()["pockets"]) == ["one", "two"]


# ---- F293 ----------------------------------------------------------------------------------------------------------------
def _prepared_file(tid: str) -> Path:
    return next((targets.root() / tid / "prepared").glob("*.pdbqt"))


def test_a_failed_forced_preparation_leaves_the_files_finished_screens_point_at(client, held):
    gate, entered, mode = held
    mode["hold"] = False
    tid = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()["id"]
    assert client.post(f"/api/receptors/{tid}/prepare?wait=1").status_code == 200
    kept = _prepared_file(tid)
    kept_bytes = kept.read_bytes()
    mode["fail"] = True
    r = client.post(f"/api/receptors/{tid}/prepare?wait=1", json={"force": True})
    assert r.status_code == 200 and r.json()["prepared_state"]["state"] == "failed"
    assert kept.is_file() and kept.read_bytes() == kept_bytes                          # the receptor a finished screen references still exists
    assert [p.name for p in (targets.root() / tid).iterdir() if p.name.startswith("prepared")] == ["prepared"]     # and no half-made folder is left


def test_a_successful_forced_preparation_replaces_the_folder_whole(client, held):
    gate, entered, mode = held
    mode["hold"] = False
    tid = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()["id"]
    assert client.post(f"/api/receptors/{tid}/prepare?wait=1").status_code == 200
    before = sorted(p.name for p in (targets.root() / tid / "prepared").iterdir())
    r = client.post(f"/api/receptors/{tid}/prepare?wait=1", json={"force": True})
    assert r.status_code == 200 and r.json()["prepared_state"]["state"] == "done"
    assert sorted(p.name for p in (targets.root() / tid / "prepared").iterdir()) == before
    assert [p.name for p in (targets.root() / tid).iterdir() if p.name.startswith("prepared")] == ["prepared"]
    assert client.get(r.json()["prepared"]["files"]["pdbqt"]).status_code == 200


def test_forcing_a_new_preparation_is_refused_while_a_started_screen_uses_the_prepared_protein(client, held):
    gate, entered, mode = held
    mode["hold"] = False
    tid = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()["id"]
    assert client.post(f"/api/receptors/{tid}/prepare?wait=1").status_code == 200
    store = RunStore(Path(targets.get_data()) / "ligandry.db")
    rid = store.create_run("first screen", {"target_id": tid, "receptor": str(_prepared_file(tid))})
    store.set_status(rid, "done")
    store.close()
    kept = _prepared_file(tid).read_bytes()
    forced = client.post(f"/api/receptors/{tid}/prepare", json={"force": True})
    assert forced.status_code == 409 and forced.json()["code"] == "REFERENCED"
    assert forced.json()["current"]["used_by"] == [{"run_id": rid, "name": "first screen"}]
    assert _prepared_file(tid).read_bytes() == kept
    current = client.post(f"/api/receptors/{tid}/prepare")                              # without force the current preparation is simply returned
    assert current.status_code == 200 and current.json()["prepared_state"]["state"] == "done"
