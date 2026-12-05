"""A Record never names the server's folders (UX_SPEC 11.1 rule 3; wave 3, N004).

The Record is the document a person reads, shares and exports. Its command lines used to be stored as the engine ran them, under the
data folder and the person's home folder, and `GET /api/runs/{id}/record` sent them. Now what is stored and hashed when a screen ends is
already redacted, and a Record stored before that is redacted when it is read, with its sealed hash and its verification unchanged.
Fixtures are those of tests/test_plan.py.
"""

import json
from pathlib import Path

import pytest

from ligandry import record as R
from ligandry.api.app import app
from ligandry.api.runstate import store
from ligandry.api.session import make_client
from ligandry.engines import register
from ligandry.paths import get_data, get_home
from test_plan import FakePdbqt, draft_doc, home, supplied, wait_done   # noqa: F401  (home is a fixture)


class FolderEngine(FakePdbqt):
    """The stand-in, with a command line that names a folder under the data folder and one under the home folder, as a real engine's does."""

    def build_command(self, job, executable):
        return [*super().build_command(job, executable), str(job.workdir / "out" / "pose.pdbqt"),
                str(Path.home() / "Documents" / "my project" / "protein.pdb")]


@pytest.fixture
def client(home, tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path / "person"))              # `Path.home()` is a folder of this test
    register(FolderEngine())
    return make_client(app)


def a_finished_run(client, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 4, "b": 2}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    plan = client.post("/api/plan", json={"draft": doc, "wait": True}).json()
    started = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert started.status_code == 201, started.text
    return wait_done(client, started.json()["id"])["id"]


def folders():
    return [str(get_data()), str(get_home()), str(Path.home())]


def names_a_folder(text):
    return [folder for folder in folders() if folder in text]


def as_the_old_code_stored_it(run_id):
    """A screen that finished before this change: the observed command lines as the engine ran them, hashed as they were."""
    run = store().get_run(run_id)
    record = run["record"]
    record["observed"]["commands"] = run["meta"]["commands"]
    record.pop("record_hash", None)
    digest = R.hash_of(record)
    record["record_hash"] = digest
    store()._exec("UPDATE runs SET record=?, record_hash=? WHERE id=?", (json.dumps(record), digest, run_id))
    return digest


def test_the_stand_in_really_runs_with_folders_in_its_command(client, tmp_path):
    rid = a_finished_run(client, tmp_path)
    command = store().get_run(rid)["meta"]["commands"]["fakepdbqt"]
    assert str(get_data()) in command[-2] and str(Path.home()) in command[-1]               # the premise of the tests below


def test_the_record_is_redacted_where_the_screen_ends_so_what_is_stored_and_hashed_has_no_folder(client, tmp_path):
    rid = a_finished_run(client, tmp_path)
    run = store().get_run(rid)
    commands = run["record"]["observed"]["commands"]["fakepdbqt"]
    assert commands[-2].startswith("<ligandry>/") and commands[-2].endswith("/pose.pdbqt")
    assert commands[-1] == "<home>/Documents/my project/protein.pdb"
    assert names_a_folder(json.dumps(run["record"])) == []                                  # nothing of the stored document names a server folder
    assert names_a_folder((get_data() / "runs" / rid / "record.json").read_text()) == []     # nor does the file beside the results
    assert run["record_hash"] == R.hash_of(run["record"]) == run["record"]["record_hash"]     # the hash was made over the redacted content


def test_the_api_and_the_verification_of_a_new_record_agree(client, tmp_path):
    rid = a_finished_run(client, tmp_path)
    sealed = store().get_run(rid)["record_hash"]
    response = client.get(f"/api/runs/{rid}/record")
    record = response.json()
    assert names_a_folder(response.text) == []
    assert record["observed"]["commands"]["fakepdbqt"][-1] == "<home>/Documents/my project/protein.pdb"
    assert record["record_hash"] == sealed and record["integrity"] == {"stored": sealed, "recomputed": sealed, "matches": True}
    assert R.hash_of(record) == sealed                                                       # what the person reads re-hashes to the seal
    assert client.post(f"/api/runs/{rid}/record/verify").json()["record"] == {"matches": True, "stored": sealed, "recomputed": sealed}


def test_a_record_stored_before_is_redacted_when_it_is_read_and_still_verifies(client, tmp_path):
    rid = a_finished_run(client, tmp_path)
    old = as_the_old_code_stored_it(rid)
    assert len(names_a_folder(json.dumps(store().get_run(rid)["record"]))) >= 2             # the premise: this one names both folders at rest
    response = client.get(f"/api/runs/{rid}/record")
    record = response.json()
    assert response.status_code == 200 and names_a_folder(response.text) == []
    assert record["observed"]["commands"]["fakepdbqt"][-1] == "<home>/Documents/my project/protein.pdb"
    assert record["observed"]["commands"]["fakepdbqt"][-2].startswith("<ligandry>/")
    assert record["record_hash"] == old and record["integrity"] == {"stored": old, "recomputed": old, "matches": True}   # the seal covers it as sealed
    assert client.post(f"/api/runs/{rid}/record/verify").json()["record"] == {"matches": True, "stored": old, "recomputed": old}
    stored = store().get_run(rid)
    assert stored["record_hash"] == old and names_a_folder(json.dumps(stored["record"])) != []   # a read never rewrites what was sealed


def test_the_notes_answer_keeps_the_folders_out_too_and_the_person_s_own_words_as_they_were(client, tmp_path):
    rid = a_finished_run(client, tmp_path)
    old = as_the_old_code_stored_it(rid)
    mine = f"checked in {Path.home()}/lab"                                                   # the person's own text, typed by them
    response = client.patch(f"/api/runs/{rid}/record", json={"notes": {"text": mine, "tags": []}})
    assert response.status_code == 200 and response.json()["record_hash"] == old
    assert response.json()["notes"]["text"] == mine                                          # not rewritten into a placeholder
    assert response.json()["integrity"]["matches"] is True
    assert names_a_folder(json.dumps({k: v for k, v in response.json().items() if k != "notes"})) == []
    again = client.get(f"/api/runs/{rid}/record").json()
    assert again["notes"]["text"] == mine and names_a_folder(json.dumps({k: v for k, v in again.items() if k != "notes"})) == []


def test_finalize_record_redacts_whatever_the_observation_holds(client, tmp_path):
    rid = a_finished_run(client, tmp_path)
    observed = {"commands": {"x": [f"{get_data()}/runs/r/prep", f"{Path.home()}/p"]}, "failures": [{"message": f"No such file: {get_home()}/envs/a/bin/b"}],
                "host": {"cwd": str(get_data())}, "counts": {"done": 1}, "note": "plain words stay"}
    digest = store().finalize_record(rid, observed, status="done")
    stored = store().get_run(rid)["record"]
    assert stored["observed"] == {"commands": {"x": ["<ligandry>/runs/r/prep", "<home>/p"]}, "failures": [{"message": "No such file: <ligandry>/envs/a/bin/b"}],
                                  "host": {"cwd": "<ligandry>"}, "counts": {"done": 1}, "note": "plain words stay"}
    assert digest == store().get_run(rid)["record_hash"] == R.hash_of(stored)


def test_a_home_folder_that_is_the_root_does_not_turn_every_slash_into_a_placeholder(home, monkeypatch):
    """Some containers run as a user whose home is `/`: redacting it would rewrite every URL and path of the Record."""
    monkeypatch.setenv("HOME", "/")
    record = {"failures_url": "/api/runs/r1/ledger", "inputs": {"receptor": {"verify_url": "/api/runs/r1/record/verify"}},
              "observed": {"commands": {"e": [f"{get_data()}/runs/r1/x"]}}, "notes": {"text": f"in {get_data()}/mine"}}
    shown = R.public(record)
    assert shown["failures_url"] == "/api/runs/r1/ledger" and shown["inputs"]["receptor"]["verify_url"] == "/api/runs/r1/record/verify"
    assert shown["observed"]["commands"]["e"] == ["<ligandry>/runs/r1/x"] and shown["notes"] == record["notes"]      # the data folder still goes; the notes stay theirs
