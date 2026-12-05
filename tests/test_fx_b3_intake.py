"""Cluster B3, intake of the files themselves: a byte-order mark (F046) and whole names (F047). Pure Python: `ingest` and the
upload API without RDKit."""

import gzip

import pytest

from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.library import ingest

BOM = "﻿".encode("utf-8")


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


def read(tmp_path, name, data, sub="s"):
    path = tmp_path / name
    path.write_bytes(data)
    return ingest([path], tmp_path / sub)


# ---- F046: a UTF-8 byte-order mark is not part of the first line ---------------------------------------------------------------
def test_a_bom_does_not_spoil_the_first_smiles(tmp_path):
    lib = read(tmp_path, "b.smi", BOM + b"CCO first\nCCN second\n")
    assert [(l.name, l.smiles) for l in lib.ligands] == [("first", "CCO"), ("second", "CCN")] and lib.problems == []


def test_a_bom_does_not_hide_the_smiles_column_of_a_csv(tmp_path):
    lib = read(tmp_path, "b.csv", BOM + b"smiles,name\nCCO,first\nCCN,second\n")
    assert lib.needs_mapping == [] and [(l.name, l.smiles) for l in lib.ligands] == [("first", "CCO"), ("second", "CCN")]
    assert lib.meta["first"]["mapping"] == {"smiles_column": "smiles", "name_column": "name"}


def test_a_bom_before_fasta_and_sdf_and_inside_gzip(tmp_path):
    fasta = read(tmp_path, "p.txt", BOM + b">p1\nACDE\n>p2\nFGHI\n", "a")
    assert [(l.name, l.sequence) for l in fasta.ligands] == [("p1", "ACDE"), ("p2", "FGHI")]
    record = b"\n  tool\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    1.0000 C   0  0\nM  END\n> <ID>\nCMPD-9\n\n$$$$\n"
    assert [l.name for l in read(tmp_path, "m.sdf", BOM + record, "b").ligands] == ["CMPD-9"]
    zipped = read(tmp_path, "z.smi.gz", gzip.compress(BOM + b"CCO one\n"), "c")
    assert [(l.name, l.smiles) for l in zipped.ligands] == [("one", "CCO")] and zipped.problems == []


def test_the_api_reads_a_bom_file_whole(client):
    r = client.post("/api/libraries", files=[("files", ("b.smi", BOM + b"CCO first\nCCN second\n"))])
    assert r.status_code == 201 and r.json()["funnel"]["read"] == 2 and r.json()["funnel"]["problems"] == 0 and r.json()["total"] == 2


# ---- F047: a name is the whole name, not its first word ------------------------------------------------------------------------
def test_names_that_differ_after_the_first_word_stay_different(tmp_path):
    lib = read(tmp_path, "q.smi", b"CCO Quercetin 3-glucoside\nCCN Quercetin 3-rhamnoside\n")
    assert [l.name for l in lib.ligands] == ["Quercetin_3-glucoside", "Quercetin_3-rhamnoside"]
    assert [lib.meta[l.name]["name_as_given"] for l in lib.ligands] == ["Quercetin 3-glucoside", "Quercetin 3-rhamnoside"]


def test_whole_names_in_csv_sdf_and_file_stems(tmp_path):
    csv = read(tmp_path, "c.csv", b"smiles,name\nCCO,Compound A 1\nCCN,Compound A 2\n", "a")
    assert [l.name for l in csv.ligands] == ["Compound_A_1", "Compound_A_2"]
    rec = "{}\n  tool\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0\nM  END\n$$$$\n"
    sdf = read(tmp_path, "t.sdf", (rec.format("my/ligand 1") + rec.format("my/ligand 2") + rec.format("a; b")).encode(), "b")
    assert [l.name for l in sdf.ligands] == ["my_ligand_1", "my_ligand_2", "a_b"]
    pdbqt = read(tmp_path, "My Lig.pdbqt", b"ROOT\nENDROOT\nTORSDOF 0\n", "c")
    assert [l.name for l in pdbqt.ligands] == ["My_Lig"]
    other = read(tmp_path, "My Other.pdbqt", b"ROOT\nENDROOT\nTORSDOF 0\n", "d")
    assert [l.name for l in other.ligands] == ["My_Other"]


def test_fasta_headers_keep_the_first_word_rule(tmp_path):
    lib = read(tmp_path, "p.fa", b">sp|P12345|X_HUMAN some long description\nACDE\n>pep15_over_limit the 15-mer of a note\nFGHI\n")
    assert [l.name for l in lib.ligands] == ["sp_P12345_X_HUMAN", "pep15_over_limit"]


def test_an_over_long_name_is_cut_and_a_name_that_is_only_symbols_falls_back(tmp_path):
    lib = read(tmp_path, "L.smi", ("CCO " + "x" * 300 + "\nCCN !!!\nCCC ok\n").encode())
    assert len(lib.ligands[0].name) == 120 and lib.ligands[1].name == "L_2" and lib.ligands[2].name == "ok"
    assert lib.meta[lib.ligands[0].name]["name_as_given"] == "x" * 300                     # the name as given is kept whole

