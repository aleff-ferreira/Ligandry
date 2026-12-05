"""Cluster B3, the protonation export (F045): free text a person typed (the measurement source and conditions) is one line of one
data field in the SDF, so a blank line or a '$$$$' in it cannot end the field or split the record."""

import json
import re

import pytest

from fx_b3_support import run_rdkit
from ligandry.api import protonation
from ligandry.api.app import app
from ligandry.api.session import make_client

MOL = "test\n  Ligandry 2D\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n"
HOSTILE = "bad\n\n$$$$\nFAKE\n  injected\n> <X>\r\nlast"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "software"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


@pytest.fixture
def analysis(client):
    key, ids = "cd" * 12, ["3" * 16, "4" * 16]
    directory = protonation._root() / key
    directory.mkdir(parents=True)
    states = [dict(id=ids[0], smiles="CC(=O)O", charge=0, supplied=True, changes=[], populations=[0.5]),
              dict(id=ids[1], smiles="CC(=O)[O-]", charge=-1, supplied=False, changes=[dict(atom=4, element="O")], populations=[0.5])]
    doc = dict(id=key, name="Acetic acid", ph=4.76, points=[4.76], range={"lower": 4.76, "upper": 4.76, "step": 0.5},
               parent_smiles="CC(=O)O", states=states, source=None, site_pkas=[], macro=[], reference=None,
               method={"version": "0.6.5", "model": "MolGpKa",
                       "population_basis": {"id": "custom", "reference": {"source": HOSTILE, "conditions": "25 C\n\n$$$$ saline"}}},
               coverage=[1], state_cap=128, rejected=0)
    (directory / "result.json").write_text(json.dumps(doc))
    for uid in ids:
        (directory / (uid + ".mol")).write_text(MOL)
    return key, ids


def fields_of(record):
    """{name: value lines} of the data items of one SDF record, read the way a strict reader does: an item ends at a blank line."""
    lines = record.split("\n")
    out, i = {}, 0
    while i < len(lines):
        found = re.fullmatch(r">  <([A-Z_]+)>", lines[i])
        if found:
            i += 1
            value = []
            while i < len(lines) and lines[i] != "":
                value.append(lines[i])
                i += 1
            out[found.group(1)] = value
        i += 1
    return out


def test_free_text_is_one_line_of_its_own_field(client, analysis):
    key, ids = analysis
    r = client.post(f"/api/protonation/analyses/{key}/sdf", json={"states": ids, "ph": 4.76})
    assert r.status_code == 200
    records = [rec for rec in r.text.split("\n$$$$\n") if rec.strip()]
    assert len(records) == 2                                                  # the '$$$$' inside the text did not make a third and a fourth
    for rec in records:
        fields = fields_of(rec)
        assert len(fields["MEASUREMENT_SOURCE"]) == 1 and len(fields["MEASUREMENT_CONDITIONS"]) == 1
        assert "FAKE" in fields["MEASUREMENT_SOURCE"][0] and "injected" in fields["MEASUREMENT_SOURCE"][0] and "last" in fields["MEASUREMENT_SOURCE"][0]
        assert fields["MEASUREMENT_CONDITIONS"][0].startswith("25 C") and fields["ANALYSIS_ID"] == [key]
        assert all(not value[0].startswith((">", "$")) for value in fields.values())
        assert set(fields) >= {"SMILES", "FORMAL_CHARGE", "PH", "PREDICTED_FRACTION", "POPULATION_BASIS", "ANALYSIS_ID"}


def test_a_value_that_would_start_a_line_like_a_header_or_a_record_end_is_kept_apart():
    assert protonation._sdf_text("$$$$") == " $$$$" and protonation._sdf_text("> <X>") == " > <X>"
    assert protonation._sdf_text("a\n\nb\tc\x00d  e") == "a b c d e" and protonation._sdf_text(7.4) == "7.4"


def test_rdkit_reads_every_record_and_keeps_the_text(client, analysis, tmp_path):
    key, ids = analysis
    text = client.post(f"/api/protonation/analyses/{key}/sdf", json={"states": ids, "ph": 4.76}).text
    path = tmp_path / "states.sdf"
    path.write_text(text)
    code = ("import sys, json\nfrom rdkit import Chem\n"
            "ms = list(Chem.SDMolSupplier(sys.argv[1]))\n"
            "print(json.dumps([None if m is None else [m.GetProp('SMILES'), m.GetProp('MEASUREMENT_SOURCE'), m.GetProp('MEASUREMENT_CONDITIONS')] for m in ms]))\n")
    read = json.loads(run_rdkit(code, str(path)))
    assert [row[0] for row in read] == ["CC(=O)O", "CC(=O)[O-]"]                      # two records, none lost or invented
    assert all(row[1] == "bad $$$$ FAKE injected > <X> last" and row[2] == "25 C $$$$ saline" for row in read)       # the text is whole, on one line
