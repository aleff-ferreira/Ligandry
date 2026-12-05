"""Cluster B3, selection and subsets: a rejected salt stays out of every selection and every subset (F041), a rename follows the
recorded selection (F053), and a subset of a saved-protonation set keeps its receipt (F048). A stand-in chemistry worker reports
the salts, so no RDKit is needed."""

import json

import pytest

from fx_b3_support import FakeWorker
from ligandry.api import libraries
from ligandry.api.app import app
from ligandry.api.libraries import load_ligands
from ligandry.api.session import make_client
from ligandry.prep import depict

SMI = b"CCO.[Na+] salt1\nCCN plain1\nCCC plain2\nCCCC plain3\n"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker())
    return make_client(app)


def make_set(client, data=SMI, name="m.smi"):
    r = client.post("/api/libraries", files=[("files", (name, data))])
    assert r.status_code == 201, r.text
    return r.json()["id"]


def state(client, library_id):
    page = client.get(f"/api/libraries/{library_id}", params={"limit": 100, "sort": "seq"}).json()
    return {row["name"]: row["selected"] for row in page["rows"]}


def reject(client, library_id, name="salt1"):
    r = client.patch(f"/api/libraries/{library_id}/ligands/{name}", json={"salt_choice": "reject"})
    assert r.status_code == 200 and r.json()["selected"] is False
    return r


def funnel(client, library_id):
    return client.get(f"/api/libraries/{library_id}/funnel").json()


# ---- F053: a rename follows the recorded selection, and a refused rename changes nothing -------------------------------------------
def test_a_renamed_molecule_stays_in_a_names_selection_after_the_next_append(client):
    lib = make_set(client)
    assert client.post(f"/api/libraries/{lib}/selection", json={"kind": "names", "names": ["plain1", "plain2"]}).json()["count"] == 2
    assert client.patch(f"/api/libraries/{lib}/ligands/plain1", json={"rename": "renamed1"}).status_code == 200
    assert funnel(client, lib)["selection"]["names"] == ["renamed1", "plain2"]                       # the record follows the rename
    more = client.post(f"/api/libraries/{lib}/files", files=[("files", ("more.smi", b"CCCCC more1\n"))])      # the next check re-applies the selection
    assert more.status_code == 200
    assert state(client, lib) == {"salt1": False, "renamed1": True, "plain2": True, "plain3": False, "more1": False}
    assert funnel(client, lib)["selection"]["count"] == 2


def test_a_renamed_molecule_of_a_random_selection_keeps_its_place_and_the_recorded_names(client):
    lib = make_set(client)
    sel = client.post(f"/api/libraries/{lib}/selection", json={"kind": "random", "n": 2, "seed": 5}).json()
    chosen = sel["names"]
    assert len(chosen) == 2
    assert client.patch(f"/api/libraries/{lib}/ligands/{chosen[0]}", json={"rename": "picked"}).status_code == 200
    assert funnel(client, lib)["selection"]["names"] == ["picked" if n == chosen[0] else n for n in chosen]
    store = libraries._store(libraries._dir(lib))
    libraries._apply_selection(store, store.get_meta("selection"))                      # what the next check does: the same seed, the same pool
    assert sorted(n for n, picked in state(client, lib).items() if picked) == sorted(funnel(client, lib)["selection"]["names"])


def test_a_refused_rename_leaves_every_other_field_as_it_was(client):
    lib = make_set(client)
    r = client.patch(f"/api/libraries/{lib}/ligands/plain1", json={"rename": "plain2", "tags": ["x"], "role": "control_binder"})
    assert r.status_code == 422 and "already exists" in r.json()["detail"]
    row = client.get(f"/api/libraries/{lib}", params={"filter": "name=plain1"}).json()["rows"][0]
    assert row["tags"] == [] and row["role"] is None                                    # nothing was written before the refusal
    same = client.patch(f"/api/libraries/{lib}/ligands/plain1", json={"rename": "plain1", "tags": ["y"]})
    assert same.status_code == 200 and same.json()["name"] == "plain1" and same.json()["tags"] == ["y"]


# ---- F041: a rejected salt never comes back -----------------------------------------------------------------------------------
def test_a_rejected_salt_stays_out_of_a_names_selection(client):
    lib = make_set(client)
    reject(client, lib)
    r = client.post(f"/api/libraries/{lib}/selection", json={"kind": "names", "names": ["salt1", "plain1"]})
    assert r.status_code == 200 and r.json()["count"] == 1
    assert state(client, lib) == {"salt1": False, "plain1": True, "plain2": False, "plain3": False}


def test_a_rejected_salt_stays_out_of_a_query_selection(client):
    lib = make_set(client)
    reject(client, lib)
    r = client.post(f"/api/libraries/{lib}/selection", json={"kind": "query", "filter": "flag has SALT"})
    assert r.status_code == 200 and r.json()["count"] == 0 and state(client, lib)["salt1"] is False


def test_a_rejected_salt_stays_out_of_every_selection_kind_and_of_load_ligands(client):
    lib = make_set(client)
    reject(client, lib)
    for body in ({"kind": "all"}, {"kind": "random", "n": 10, "seed": 3}, {"kind": "names", "names": ["salt1"]}, {"kind": "query", "q": "salt"}):
        assert client.post(f"/api/libraries/{lib}/selection", json=body).status_code == 200, body
        assert state(client, lib)["salt1"] is False, body
        assert "salt1" not in [l.name for l in load_ligands(lib)], body


def test_a_subset_that_names_a_rejected_salt_keeps_it_unselected(client):
    lib = make_set(client)
    reject(client, lib)
    sub = client.post(f"/api/libraries/{lib}/subset", json={"kind": "selection", "names": ["salt1", "plain2"]})
    assert sub.status_code == 201, sub.text
    assert state(client, sub.json()["id"]) == {"salt1": False, "plain2": True} and sub.json()["funnel"]["selected"] == 1
    page = client.get(f"/api/libraries/{sub.json()['id']}", params={"limit": 10, "sort": "seq"}).json()
    assert {r["name"]: r["salt_choice"] for r in page["rows"]} == {"salt1": "reject", "plain2": None}       # the choice travels with the row
    assert [l.name for l in load_ligands(sub.json()["id"])] == ["plain2"]


def test_a_query_subset_copies_the_rejected_salt_unselected_and_a_random_one_never_draws_it(client):
    lib = make_set(client)
    reject(client, lib)
    sub = client.post(f"/api/libraries/{lib}/subset", json={"kind": "query", "filter": "flag has SALT"}).json()
    assert state(client, sub["id"]) == {"salt1": False} and sub["funnel"]["selected"] == 0
    rnd = client.post(f"/api/libraries/{lib}/subset", json={"kind": "random", "n": 10, "seed": 1}).json()
    assert sorted(state(client, rnd["id"])) == ["plain1", "plain2", "plain3"] and rnd["funnel"]["selected"] == 3


def test_a_repeat_that_is_released_does_not_bring_a_rejected_salt_back(client):
    lib = make_set(client)
    store = libraries._store(libraries._dir(lib))
    store.update("salt1", duplicate_of="plain1", selected=0, salt_choice="reject")     # marked a repeat once, and rejected
    store.mark_duplicates()                                                              # its structure is not one: it is released ...
    assert store.get("salt1")["duplicate_of"] is None and store.get("salt1")["selected"] is False        # ... but stays rejected
    store.update("plain3", duplicate_of="plain1", selected=0)
    store.mark_duplicates()
    assert store.get("plain3")["selected"] is True
