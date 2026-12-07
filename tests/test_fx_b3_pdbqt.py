"""Cluster B3, a supplied PDBQT that holds several models (F052): it is a docking result, not a prepared ligand, and its free bonds
and atoms would be summed over the models, so it is refused at intake with the reason."""

import pytest

from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.library import ingest

MODEL = (b"ROOT\nATOM      1  C   LIG A   1       0.000   0.000   0.000  1.00  0.00    +0.000 C \nENDROOT\n"
         b"BRANCH   1   2\nATOM      2  C   LIG A   1       1.500   0.000   0.000  1.00  0.00    +0.000 C \nENDBRANCH   1   2\nTORSDOF 1\n")


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


def read(tmp_path, name, data, sub="s"):
    path = tmp_path / name
    path.write_bytes(data)
    return ingest([path], tmp_path / sub)


def test_a_pdbqt_with_several_models_is_refused_with_its_reason(tmp_path):
    wrapped = b"".join(b"MODEL %d\n" % n + MODEL + b"ENDMDL\n" for n in (1, 2, 3))
    lib = read(tmp_path, "pose.pdbqt", wrapped)
    assert lib.ligands == [] and [p["code"] for p in lib.problems] == ["MULTIPLE_MODELS"]
    assert "3 models" in lib.problems[0]["reason"] and lib.files[0]["read"] == 0 and lib.files[0]["problems"] == 1


def test_a_pdbqt_with_one_model_or_none_is_read_as_before(tmp_path):
    one = read(tmp_path, "one.pdbqt", b"MODEL 1\n" + MODEL + b"ENDMDL\n", "a")
    assert [l.name for l in one.ligands] == ["one"] and one.problems == []              # Vina writes MODEL 1 even for a single pose
    plain = read(tmp_path, "plain.pdbqt", MODEL, "b")
    assert [l.name for l in plain.ligands] == ["plain"] and plain.problems == []


def test_the_api_says_why_a_multi_model_file_was_not_added(client):
    wrapped = b"".join(b"MODEL %d\n" % n + MODEL + b"ENDMDL\n" for n in (1, 2))
    r = client.post("/api/libraries", files=[("files", ("poses.pdbqt", wrapped))])
    assert r.status_code == 422 and "2 models" in r.json()["detail"]
    ok = client.post("/api/libraries", files=[("files", ("a.smi", b"CCO x\n")), ("files", ("poses.pdbqt", wrapped))]).json()
    assert ok["total"] == 1 and ok["funnel"]["problems"] == 1 and "2 models" in ok["errors"][0]
    assert [(f["name"], f["read"], f["problems"]) for f in ok["files"]] == [("a.smi", 1, 0), ("poses.pdbqt", 0, 1)]
