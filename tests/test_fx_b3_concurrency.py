"""Cluster B3, concurrent edits of one molecule set (F292): the export is written through names of its own and replaced
atomically, two requests on one set take turns, and a tag or a role does not rewrite what it does not change."""

import json
import threading
import time

import pytest

from fx_b3_support import FakeWorker
from ligandry.api import libraries
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.prep import depict

ROWS = 400


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(depict, "get_worker", lambda prefix: FakeWorker())
    return make_client(app)


def make_set(client, n=ROWS):
    data = "".join(f"{'C' * (i + 1)}O mol{i}\n" for i in range(n)).encode()
    r = client.post("/api/libraries", files=[("files", ("m.smi", data))])
    assert r.status_code == 201, r.text
    return r.json()["id"]


def in_threads(n, work):
    """Run work(i) in n threads that start together; returns [result or the exception]."""
    barrier, out = threading.Barrier(n), [None] * n

    def run(i):
        barrier.wait(10)
        try:
            out[i] = work(i)
        except BaseException as exc:                                    # noqa: BLE001  the test wants to see every failure
            out[i] = exc

    threads = [threading.Thread(target=run, args=(i,)) for i in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    return out


def test_exports_from_many_threads_never_meet_on_one_temp_name(client, tmp_path):
    lib = make_set(client, 60)
    d = libraries._dir(lib)
    store = libraries._store(d)
    results = in_threads(8, lambda i: [libraries._export(d, store) for _ in range(25)])
    assert all(isinstance(r, list) for r in results), [r for r in results if not isinstance(r, list)]
    assert len(json.loads((d / "library.json").read_text())["ligands"]) == 60
    assert [p.name for p in d.iterdir() if p.name.endswith(".tmp")] == []                   # no temp file is left behind


def test_concurrent_renames_all_answer_200_and_are_kept(client, monkeypatch):
    lib = make_set(client)
    real = libraries._sha256
    monkeypatch.setattr(libraries, "_sha256", lambda d, store: (time.sleep(0.03), real(d, store))[1])        # every edit takes long enough to overlap
    answers = in_threads(8, lambda i: client.patch(f"/api/libraries/{lib}/ligands/mol{i}", json={"rename": f"renamed{i}"}).status_code)
    assert answers == [200] * 8, answers
    d = libraries._dir(lib)
    exported = [row["name"] for row in json.loads((d / "library.json").read_text())["ligands"]]
    assert all(f"renamed{i}" in exported and f"mol{i}" not in exported for i in range(8)) and len(exported) == ROWS
    assert libraries._store(d).count() == ROWS and libraries._store(d).exists("renamed7")


def test_concurrent_tag_edits_all_answer_200_and_are_kept(client):
    lib = make_set(client)
    answers = in_threads(8, lambda i: client.patch(f"/api/libraries/{lib}/ligands/mol{i}", json={"tags": [f"t{i}"]}).status_code)
    assert answers == [200] * 8, answers
    store = libraries._store(libraries._dir(lib))
    assert [store.get(f"mol{i}")["tags"] for i in range(8)] == [[f"t{i}"] for i in range(8)]


def test_a_tag_or_a_role_does_not_hash_the_set_or_rewrite_the_export(client, monkeypatch):
    lib = make_set(client, 30)
    d = libraries._dir(lib)
    before = (d / "library.json").read_bytes()
    calls = []
    for name in ("_sha256", "_export"):
        real = getattr(libraries, name)
        monkeypatch.setattr(libraries, name, lambda *a, _n=name, _r=real, **k: (calls.append(_n), _r(*a, **k))[1])
    assert client.patch(f"/api/libraries/{lib}/ligands/mol1", json={"tags": ["x"]}).status_code == 200
    assert client.patch(f"/api/libraries/{lib}/ligands/mol1", json={"role": "control_binder"}).status_code == 200
    assert calls == [] and (d / "library.json").read_bytes() == before                  # neither is in what the export holds
    assert client.patch(f"/api/libraries/{lib}/ligands/mol1", json={"rename": "renamed1"}).status_code == 200
    assert calls == ["_sha256", "_export"]                                              # a rename changes both
    assert client.post(f"/api/libraries/{lib}/selection", json={"kind": "names", "names": ["renamed1"]}).status_code == 200
    assert [r["name"] for r in json.loads((d / "library.json").read_text())["ligands"]] == ["renamed1"]


def test_two_edits_of_one_set_take_turns(client, monkeypatch):
    lib = make_set(client, 30)
    inside, overlap = [0], []
    real = libraries._seal

    def watched(d, store):
        inside[0] += 1
        overlap.append(inside[0])
        time.sleep(0.05)
        try:
            return real(d, store)
        finally:
            inside[0] -= 1

    monkeypatch.setattr(libraries, "_seal", watched)
    answers = in_threads(4, lambda i: client.patch(f"/api/libraries/{lib}/ligands/mol{i}", json={"rename": f"r{i}"}).status_code)
    assert answers == [200] * 4 and max(overlap) == 1, overlap
