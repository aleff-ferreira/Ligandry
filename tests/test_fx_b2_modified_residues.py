"""B2 regression tests: what "treat as the standard residue" leaves in the structure (F036)."""

from __future__ import annotations

from typing import List

from fx_b2_data import FRAGMENT, client, home, pdb_atom, upload_text  # noqa: F401  (client and home are fixtures)
from ligandry.prep import receptor_analysis as ra
from test_receptors import standin_prefix


def _residue(resname: str, names: List[str], resseq: int = 1, record: str = "HETATM") -> List[ra.Atom]:
    return [ra.Atom(record, i + 1, n, "", resname, "A", resseq, "", float(i), 0.0, 0.0, 1.0, n[:1], 1) for i, n in enumerate(names)]


def test_treating_a_modified_residue_as_its_parent_drops_the_atoms_the_parent_does_not_have():
    sep = _residue("SEP", ["N", "CA", "CB", "OG", "P", "O1P", "O2P", "O3P", "C", "O"])
    lines, changes = ra.clean_atoms(sep, {"chains": ["A"], "nonstandard": {"SEP": "SER"}})
    names = [l[12:16].strip() for l in lines if l.startswith(("ATOM", "HETATM"))]
    assert names == ["N", "CA", "CB", "OG", "C", "O"]                            # the phosphate used to stay in the cleaned structure
    assert changes["trimmed_atoms"] == {"SEP": 4} and changes["converted_residues"] == {"SEP": 1}
    assert all(l[17:20] == "SER" for l in lines if l.startswith(("ATOM", "HETATM")))


def test_a_standard_selenomethionine_keeps_all_its_atoms_with_the_selenium_renamed():
    mse = _residue("MSE", ["N", "CA", "CB", "CG", "SE", "CE", "C", "O"])
    lines, changes = ra.clean_atoms(mse, {"chains": ["A"], "nonstandard": {"MSE": "MET"}})
    names = [l[12:16].strip() for l in lines if l.startswith(("ATOM", "HETATM"))]
    assert names == ["N", "CA", "CB", "CG", "SD", "CE", "C", "O"] and changes.get("trimmed_atoms", {}) == {}


def test_the_record_says_which_atoms_a_modified_residue_lost(client, home):
    standin_prefix(home)
    body = [l for l in FRAGMENT.read_text().splitlines() if l.startswith("ATOM")]
    aba = [l.replace("ATOM  ", "HETATM", 1).replace("ALA", "ABA") if l[17:20] == "ALA" else l for l in body]
    extra = pdb_atom(990, "CG", "ABA", "A", 4, 65.0, 88.5, 111.0, "C", record="HETATM")
    text = "\n".join(aba + [extra, "TER", "END"]) + "\n"
    doc = upload_text(client, text, "aba.pdb").json()
    tid = doc["id"]
    assert [d["id"] for d in doc["decisions"]] == ["nonstandard_residue:ABA"]
    assert "dropped" in doc["decisions"][0]["options"][0]["consequence"]
    assert client.patch(f"/api/receptors/{tid}", json={"nonstandard": {"ABA": "map"}}).status_code == 200
    card = client.post(f"/api/receptors/{tid}/prepare?wait=1").json()["prepared"]
    assert "treated ABA x1 as ALA (dropped 1 extra atom)" in card["text"]
