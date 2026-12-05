"""Cluster B3, names and intake: a name is never handed out twice (F039), and a failed upload or append leaves nothing
half-written. The API tests run without RDKit (the set is syntax-checked), so they are quick and need no environment."""

import sqlite3
from pathlib import Path

import pytest

from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.library import _Names, ingest
from ligandry.libstore import LibStore


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


def upload(client, name, text, **kw):
    return client.post("/api/libraries", files=[("files", (name, text.encode()))], **kw)


def names_of(client, library_id):
    page = client.get(f"/api/libraries/{library_id}", params={"limit": 100, "sort": "seq"}).json()
    return [row["name"] for row in page["rows"]]


# ---- F039: the generated `name__N` is registered, so no later name can be handed out a second time ----------------------------
@pytest.mark.parametrize("order", [["x", "x", "x__2"], ["x", "x__2", "x"], ["x__2", "x", "x"], ["x", "x__2", "x__2", "x"]])
def test_no_name_is_handed_out_twice_whatever_the_order(order):
    names = _Names()
    got = [names.unique(n) for n in order]
    assert len(set(got)) == len(order), got


def test_repeats_still_count_up_from_two():
    names = _Names()
    assert [names.unique("x") for _ in range(4)] == ["x", "x__2", "x__3", "x__4"]
    assert names.unique("y") == "y"


def test_ingest_keeps_every_row_of_a_file_that_already_uses_the_suffix(tmp_path):
    f = tmp_path / "a.smi"
    f.write_text("CCO a\nCCN a__2\nCCC a\n")
    lib = ingest([f], tmp_path / "s")
    assert [l.name for l in lib.ligands] == ["a", "a__2", "a__3"]
    f.write_text("CCO a\nCCN a\nCCC a__2\n")
    assert len({l.name for l in ingest([f], tmp_path / "t").ligands}) == 3


def test_upload_of_names_that_collided_is_201_and_has_three_rows(client):
    r = upload(client, "a.smi", "CCO a\nCCN a__2\nCCC a\n", data={"name": "e1"})
    assert r.status_code == 201, r.text
    assert r.json()["total"] == 3 and len(set(names_of(client, r.json()["id"]))) == 3


def test_append_of_a_name_that_the_set_already_repeated_is_200(client):
    first = upload(client, "a.smi", "CCO x\nCCN x__2\n").json()
    r = client.post(f"/api/libraries/{first['id']}/files", files=[("files", ("b.smi", b"CCC new1\nCCCC x\n"))])
    assert r.status_code == 200, r.text
    assert names_of(client, first["id"]) == ["x", "x__2", "new1", "x__3"]
    assert [(f["name"], f["read"]) for f in r.json()["files"]] == [("a.smi", 2), ("b.smi", 2)]


# ---- F039: nothing is left half-written --------------------------------------------------------------------------------------
def test_a_failed_upload_leaves_no_set_and_no_folder(client, tmp_path, monkeypatch):
    def broken(self, rows):
        raise sqlite3.IntegrityError("UNIQUE constraint failed: ligands.name")

    with monkeypatch.context() as patch:
        patch.setattr(LibStore, "insert", broken)
        with pytest.raises(sqlite3.IntegrityError):
            upload(client, "a.smi", "CCO a\nCCN b\n")
    assert client.get("/api/libraries").json() == []
    assert list((tmp_path / "data" / "libraries").iterdir()) == []


def test_a_failed_append_rolls_every_row_back_and_forgets_the_file(client, tmp_path, monkeypatch):
    first = upload(client, "a.smi", "CCO x\nCCN y\n").json()
    before = client.get(f"/api/libraries/{first['id']}", params={"limit": 100}).json()
    real_insert = LibStore.insert

    def half(self, rows):
        rows = list(rows)
        real_insert(self, rows[:1])                          # the first row goes in, then the second one clashes
        raise sqlite3.IntegrityError("UNIQUE constraint failed: ligands.name")

    with monkeypatch.context() as patch:
        patch.setattr(LibStore, "insert", half)
        with pytest.raises(sqlite3.IntegrityError):
            client.post(f"/api/libraries/{first['id']}/files", files=[("files", ("b.smi", b"CCC new1\nCCCC new2\n"))])
    after = client.get(f"/api/libraries/{first['id']}", params={"limit": 100}).json()
    assert names_of(client, first["id"]) == ["x", "y"]
    assert after["funnel"] == before["funnel"] and [f["name"] for f in after["files"]] == ["a.smi"]
    assert not (tmp_path / "data" / "libraries" / first["id"] / "uploads" / "b.smi").exists()
    again = client.post(f"/api/libraries/{first['id']}/files", files=[("files", ("b.smi", b"CCC new1\nCCCC new2\n"))])
    assert again.status_code == 200 and names_of(client, first["id"]) == ["x", "y", "new1", "new2"]


def test_the_store_rolls_back_a_failed_insert_even_without_a_transaction(tmp_path):
    store = LibStore(tmp_path / "set.sqlite")
    store.insert([{"name": "a"}])
    with pytest.raises(sqlite3.IntegrityError):
        store.insert([{"name": "b"}, {"name": "a"}])           # the second clashes: the first must not stay behind
    store.set_meta("k", 1)                                       # a later write must not commit the half insert
    assert store.names() == ["a"]
    with pytest.raises(RuntimeError):
        with store.transaction():
            store.insert([{"name": "c"}])
            raise RuntimeError("stop")
    assert store.names() == ["a"]
    with store.transaction():
        store.insert([{"name": "d"}])
        store.set_meta("k", 2)
    assert store.names() == ["a", "d"] and store.get_meta("k") == 2
