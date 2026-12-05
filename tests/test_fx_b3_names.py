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


# ---- found beside F053/F039: a staged file is never written over --------------------------------------------------------------------
REC = "{}\n  tool\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    {}.0000 C   0  0\nM  END\n$$$$\n"


def test_an_appended_molecule_does_not_overwrite_the_file_of_a_renamed_one(client, tmp_path):
    lib = client.post("/api/libraries", files=[("files", ("a.sdf", REC.format("x", 1).encode()))]).json()["id"]
    assert client.patch(f"/api/libraries/{lib}/ligands/x", json={"rename": "y"}).status_code == 200
    r = client.post(f"/api/libraries/{lib}/files", files=[("files", ("b.sdf", REC.format("x", 7).encode()))])
    assert r.status_code == 200 and names_of(client, lib) == ["y", "x"]                  # the old name is free again, so the new one takes it
    rows = {row["name"]: row for row in client.get(f"/api/libraries/{lib}", params={"limit": 10, "sort": "seq"}).json()["rows"]}
    z = {name: (tmp_path / "data" / "libraries" / lib / row["files"]["sdf"]).read_text().splitlines()[4][20:30].strip() for name, row in rows.items()}
    assert z == {"y": "1.0000", "x": "7.0000"} and rows["y"]["files"] != rows["x"]["files"]          # each keeps its own coordinates


def test_a_fresh_ingest_still_stages_under_the_molecules_name(tmp_path):
    from ligandry.library import ingest

    f = tmp_path / "m.sdf"
    f.write_text(REC.format("one", 1) + REC.format("two", 2))
    lib = ingest([f], tmp_path / "s")
    assert [l.files["sdf"].name for l in lib.ligands] == ["one.sdf", "two.sdf"]


# ---- F291: two parts with one name are two files ------------------------------------------------------------------------------
def test_two_uploaded_files_with_the_same_name_are_both_read_once(client, tmp_path):
    r = client.post("/api/libraries", files=[("files", ("a.smi", b"CCO one\n")), ("files", ("a.smi", b"CCN two\nCCC three\nCCCC four\n"))])
    assert r.status_code == 201, r.text
    lib = r.json()
    assert lib["total"] == 4 and names_of(client, lib["id"]) == ["one", "two", "three", "four"]        # no phantom 'two__2'
    assert [(f["name"], f["read"]) for f in lib["files"]] == [("a.smi", 1), ("a__2.smi", 3)]
    assert lib["source"]["files"] == ["a.smi", "a__2.smi"] and lib["source"]["renamed"] == {"a__2.smi": "a.smi"}
    uploads = tmp_path / "data" / "libraries" / lib["id"] / "uploads"
    assert sorted(p.name for p in uploads.iterdir()) == ["a.smi", "a__2.smi"]
    assert (uploads / "a.smi").read_text() == "CCO one\n" and (uploads / "a__2.smi").read_text().startswith("CCN two")


def test_appending_a_file_named_like_an_earlier_upload_keeps_both(client, tmp_path):
    first = upload(client, "a.smi", "CCO one\n").json()
    r = client.post(f"/api/libraries/{first['id']}/files", files=[("files", ("a.smi", b"CCN two\n")), ("files", ("a.smi", b"CCC three\n"))])
    assert r.status_code == 200, r.text
    assert names_of(client, first["id"]) == ["one", "two", "three"]
    assert [(f["name"], f["read"]) for f in r.json()["files"]] == [("a.smi", 1), ("a__2.smi", 1), ("a__3.smi", 1)]
    uploads = tmp_path / "data" / "libraries" / first["id"] / "uploads"
    assert (uploads / "a.smi").read_text() == "CCO one\n"                            # the first upload was not overwritten


def test_a_compressed_name_keeps_its_extensions_when_numbered():
    from ligandry.api.libraries import _numbered

    assert _numbered("a.smi", 2) == "a__2.smi" and _numbered("a.smi.gz", 3) == "a__3.smi.gz" and _numbered("noext", 2) == "noext__2"


# ---- F274: a hostile or odd file name is stored under a safe one --------------------------------------------------------------
@pytest.mark.parametrize("filename", ["..", ".", "../..", "..\\.."])
def test_a_file_named_dot_dot_is_stored_as_a_plain_upload(client, tmp_path, filename):
    r = upload(client, filename, "c1ccccc1 benzene\n")
    assert r.status_code == 201, r.text
    lib = r.json()
    assert lib["total"] == 1 and lib["files"][0]["name"] == "upload"
    assert [p.name for p in (tmp_path / "data" / "libraries" / lib["id"] / "uploads").iterdir()] == ["upload"]
    again = client.post(f"/api/libraries/{lib['id']}/files", files=[("files", (filename, b"c1ccncc1 pyridine\n"))])
    assert again.status_code == 200 and sorted(f["name"] for f in again.json()["files"]) == ["upload", "upload__2"]


def test_a_path_in_the_file_name_never_leaves_the_uploads_folder(client, tmp_path):
    r = upload(client, "a/../../evil.smi", "CCO x\n")
    assert r.status_code == 201
    lib_dir = tmp_path / "data" / "libraries" / r.json()["id"]
    assert (lib_dir / "uploads" / "evil.smi").is_file() and not (tmp_path / "evil.smi").exists() and not (lib_dir.parent / "evil.smi").exists()


def test_upload_names_lose_control_characters_and_over_long_stems():
    from ligandry.api.libraries import _upload_name

    assert _upload_name("a\x00b\nc.smi") == "a_b_c.smi" and _upload_name(None) == "upload" and _upload_name("  ") == "upload"
    assert _upload_name("C:\\fakepath\\my set.smi") == "my set.smi"
    long = _upload_name("x" * 400 + ".smi")
    assert long.endswith(".smi") and len(long.encode()) <= 200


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
