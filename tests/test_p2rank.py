from pathlib import Path

import numpy as np
import pytest

from ligandry import p2rank, pocket


def test_protein_only_and_box_around_reported_center(tmp_path):
    source = "\n".join([
        "ATOM     28  N   ALA A   1      10.000  11.000  12.000  1.00 10.00           N",
        "ATOM     32  CA  ALA A   1      12.000  12.000  14.000  1.00 10.00           C",
        "ATOM     33  H   ALA A   1      10.200  11.000  12.000  1.00 10.00           H",
        "HETATM   42 ZN    ZN A 221      11.000  12.000  12.000  1.00 10.00          ZN",
        "HETATM   55  C1  RS2 A 225      10.400  11.000  12.000  1.00 10.00           C",
    ])
    pdb, atoms = p2rank.protein_input(source)
    assert len(atoms) == 2 and "ZN" not in pdb and "RS2" not in pdb
    assert list(atoms) == [1, 2]
    path = tmp_path / "result.csv"
    path.write_text("rank, center_x,center_y,center_z,probability,surf_atom_ids,residue_ids\n1,11.5,11,12,0.4,1 2,A_1\n")
    predictions = p2rank.parse_predictions(path, atoms, "123")
    result = pocket.suggest(None, "pocket", pockets=predictions, padding=4)
    assert np.allclose(result.center, [11.5, 11, 12])
    assert np.all(np.abs(np.array(list(atoms.values())) - result.center) + 4 <= np.array(result.size) / 2)
    assert predictions[0]["residues"] == ["A:1"]


def test_empty_protein_and_invalid_probability(tmp_path):
    with pytest.raises(p2rank.PredictionError):
        p2rank.protein_input("END")
    path = tmp_path / "result.csv"
    path.write_text("rank,center_x,center_y,center_z,probability,surf_atom_ids,residue_ids\n1,0,0,0,nan,1,A_1\n")
    with pytest.raises(p2rank.PredictionError):
        p2rank.parse_predictions(path, {1: [0, 0, 0]}, "abc")


def test_cache_changes_with_receptor_choices(monkeypatch, tmp_path):
    monkeypatch.setattr(p2rank.targets, "root", lambda: tmp_path)
    monkeypatch.setattr(p2rank.targets, "options_hash", lambda doc: doc["choices"])
    doc = {"id": "a", "sha256": "x", "choices": "A"}
    path = p2rank.cache_path(doc)
    path.parent.mkdir()
    path.write_text("[]")
    assert p2rank.cached(doc) == []
    assert p2rank.cached({**doc, "choices": "B"}) is None


def test_java_uses_private_scratch_only_on_the_shared_server(tmp_path, monkeypatch):
    monkeypatch.setenv("JAVA_OPTS", "-Xms64m")
    monkeypatch.delenv("LIGANDRY_HOSTED", raising=False)
    assert p2rank._environment(tmp_path)["JAVA_OPTS"] == "-Xms64m"
    monkeypatch.setenv("LIGANDRY_HOSTED", "1")
    env = p2rank._environment(tmp_path)
    assert env["JAVA_HOME"] == str(tmp_path)
    assert env["JAVA_OPTS"].split() == ["-Djava.io.tmpdir=.", "-XX:ActiveProcessorCount=2"]
    monkeypatch.delenv("LIGANDRY_HOSTED")
    assert p2rank._environment(tmp_path)["JAVA_OPTS"] == "-Xms64m"
