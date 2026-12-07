"""Cluster B3, the open stores (F050): a set's SQLite connection (three file handles in WAL mode) is not kept for ever, and a page of
the list summarises only the sets on that page."""

import os
from collections import OrderedDict

import pytest

from ligandry.api import libraries
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.libstore import LibStore


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(libraries, "MAX_OPEN_STORES", 3)
    monkeypatch.setattr(libraries, "_STORES", {})                       # a registry of this test's own: the session shares the real one
    monkeypatch.setattr(libraries, "_OPEN", OrderedDict())
    return make_client(app)


def make_sets(client, n):
    return [client.post("/api/libraries", files=[("files", ("a.smi", f"{'C' * (i + 1)}O m{i}\n".encode()))], data={"name": f"set {i}"}).json()["id"]
            for i in range(n)]


def open_sqlite_handles(under):
    """The file handles this process holds on a set's database or its WAL files below `under`."""
    names = []
    for fd in os.listdir("/proc/self/fd"):
        try:
            target = os.readlink(f"/proc/self/fd/{fd}")
        except OSError:
            continue
        if str(under) in target and "set.sqlite" in target:
            names.append(target)
    return names


def test_only_a_few_sets_hold_their_files_open(client, tmp_path):
    ids = make_sets(client, 10)
    open_stores = [s for s in libraries._STORES.values() if s._conn is not None]
    assert len(open_stores) <= 3 and len(libraries._STORES) == 10                      # the objects stay, their handles do not
    assert len(open_sqlite_handles(tmp_path)) <= 3 * 3 + 3                               # db, -wal and -shm of each, with a little slack
    assert len(client.get("/api/libraries").json()) == 10                                # listing every set opens them one after the other
    assert len(open_sqlite_handles(tmp_path)) <= 3 * 3 + 3
    assert client.get(f"/api/libraries/{ids[0]}").json()["total"] == 1                   # a set whose handles were released opens again


def test_a_released_store_works_again_and_keeps_its_rows(tmp_path):
    store = LibStore(tmp_path / "set.sqlite")
    store.insert([{"name": "a"}, {"name": "b"}])
    store.set_meta("k", {"v": 1})
    store.close()
    assert store._conn is None
    assert store.names() == ["a", "b"] and store.get_meta("k") == {"v": 1}              # reopened on first use
    store.insert([{"name": "c"}])
    store.close()
    assert LibStore(tmp_path / "set.sqlite").names() == ["a", "b", "c"]                  # and what was written before the release is on disk


def test_a_store_in_the_middle_of_a_transaction_is_not_released(tmp_path):
    store = LibStore(tmp_path / "set.sqlite")
    with store.transaction():
        store.insert([{"name": "a"}])
        assert store.close_if_idle() is False and store._conn is not None
    assert store.close_if_idle() is True and store._conn is None and store.names() == ["a"]


def test_a_page_of_the_list_summarises_only_its_sets(client, monkeypatch):
    ids = make_sets(client, 6)
    order = [r["id"] for r in client.get("/api/libraries").json()]                       # the whole list, newest first
    assert sorted(order) == sorted(ids)
    seen = []
    real = libraries._summary
    monkeypatch.setattr(libraries, "_summary", lambda d, store, preview=libraries.PREVIEW, usage=None: (seen.append(d.name), real(d, store, preview, usage))[1])
    first = client.get("/api/libraries", params={"limit": 2}).json()
    assert [r["id"] for r in first["rows"]] == order[:2] and first["total"] == 6 and first["next_cursor"]
    assert sorted(seen) == sorted(order[:2])                                              # two summaries for two rows, not six
    seen.clear()
    second = client.get("/api/libraries", params={"limit": 2, "cursor": first["next_cursor"]}).json()
    assert [r["id"] for r in second["rows"]] == order[2:4] and sorted(seen) == sorted(order[2:4])


def test_the_list_can_still_be_searched_by_name_or_id(client):
    ids = make_sets(client, 5)
    by_name = client.get("/api/libraries", params={"q": "set 3", "limit": 10}).json()
    assert [r["id"] for r in by_name["rows"]] == [ids[3]] and by_name["total"] == 1
    by_id = client.get("/api/libraries", params={"q": ids[1][:8]}).json()
    assert [r["id"] for r in by_id] == [ids[1]]
