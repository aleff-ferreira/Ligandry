import io
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ligandry.api.app import app

DATA = Path(__file__).parent / "data" / "library"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    return TestClient(app)


def upload(client, *names):
    return client.post("/api/libraries", files=[("files", (n, (DATA / n).read_bytes())) for n in names])


def test_upload_ingests_lists_pages_and_deletes(client, tmp_path):
    r = upload(client, "trypanocidal_drugs.sdf")
    assert r.status_code == 201
    lib = r.json()
    assert lib["total"] == 5 and lib["molecule_class"] == "small_molecule" and lib["formats"] == ["sdf"]
    assert [l["name"] for l in lib["preview"]][:2] == ["Benznidazole", "Nifurtimox"] and lib["preview"][0]["is_3d"] is True
    assert [x["id"] for x in client.get("/api/libraries").json()] == [lib["id"]]
    page = client.get(f"/api/libraries/{lib['id']}?offset=3&limit=10").json()
    assert [l["name"] for l in page["ligands"]] == ["Clomipramine", "TR_Inhibitor_Lead1"] and page["total"] == 5
    assert client.delete(f"/api/libraries/{lib['id']}").json() == {"ok": True}
    assert client.get(f"/api/libraries/{lib['id']}").status_code == 404


def test_several_files_and_peptides(client):
    r = upload(client, "trypanocidal_drugs.smi", "trypanocidal_drugs.mol2")
    assert r.json()["total"] == 10 and sorted(r.json()["formats"]) == ["mol2", "smi"]
    pep = upload(client, "b36mers.fasta").json()
    assert pep["molecule_class"] == "peptide" and pep["preview"][0]["sequence"] == "MNVFFM"


def test_library_from_server_side_paths(client):
    r = client.post("/api/libraries/paths", json={"paths": [str(DATA / "trypanocidal_drugs.smi")], "name": "drugs"})
    assert r.status_code == 201 and r.json()["name"] == "drugs" and r.json()["total"] == 5
    assert client.post("/api/libraries/paths", json={"paths": ["/no/such.smi"]}).status_code == 422


def test_hostile_archive_is_refused_and_leaves_nothing(client, tmp_path):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("../../evil.smi", "CCO x\n")
    r = client.post("/api/libraries", files=[("files", ("evil.zip", buf.getvalue()))])
    assert r.status_code == 400 and "path traversal" in r.json()["detail"]
    assert client.get("/api/libraries").json() == [] and not (tmp_path / "evil.smi").exists()


def test_empty_or_unreadable_uploads(client):
    r = client.post("/api/libraries", files=[("files", ("empty.smi", b"# nothing\n"))])
    assert r.status_code == 422 and "No ligands" in r.json()["detail"]
    assert client.get("/api/libraries").json() == []


def test_unknown_and_malformed_ids(client):
    assert client.get("/api/libraries/0123456789ab").status_code == 404
    assert client.get("/api/libraries/0123456789AB").status_code == 404           # ids are strict lowercase hex
    assert client.get("/api/libraries/0123456789zz").status_code == 404
    assert client.delete("/api/libraries/not-an-id").status_code == 404


def test_kmer_library(client):
    r = client.post("/api/libraries/kmers", json={"fasta": ">toxin\nMNVFFMFSKPGG\n", "min_len": 3, "max_len": 4})
    assert r.status_code == 201
    body = r.json()
    assert body["total"] == body["total_generated"] == 10 + 9 and body["duplicates_removed"] == 0     # 10 three-mers, 9 four-mers
    assert body["length_distribution"] == {"3": 10, "4": 9}
    assert body["preview"][0]["name"] == "toxin_1_MNV_3" and body["preview"][0]["sequence"] == "MNV"
    assert client.post("/api/libraries/kmers", json={"fasta": ">p\nAC\n", "min_len": 3}).status_code == 422
    assert client.post("/api/libraries/kmers", json={"fasta": ">p\nACDEFG\n", "min_len": 5, "max_len": 3}).status_code == 422
