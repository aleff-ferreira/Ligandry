"""Wave 3: a residue reference honours the insertion code (N107).

The contract writes a residue as `chain:resnum[icode]` (API_CONTRACT 5.6) and the server's own residue ids carry the code (`A:THR461A`), but
`parse_residue_selection` read the code and dropped it, so `A:461A` selected every residue numbered 461 of chain A (the residue 461, 461A,
461B...) and the box around "the residue you picked" spanned all of them.

What a reference means, chosen from that grammar:
- `A:461` is the residue 461 with no insertion code, and `A:461A` is the residue inserted after it. A reference names ONE residue, as the
  structure does, so the ids the server returns select exactly the residue they name when they are given back (`box/check` receives the
  `selection` of `box/suggest`). Before, `A:461` also took 461A and 461B.
- A range, `A:460-462`, is every residue numbered from the first to the last, insertion codes included (what it always was).
- A code at the end of a range, `A:460-461A`, stops the last number at that code (blank, A), so it leaves 461B out.
"""

from __future__ import annotations

import pytest

from fx_b2_data import ALA_ATOMS, client, home, pdb_atom, upload_text  # noqa: F401  (client and home are fixtures)
from ligandry import pocket
from ligandry.prep import receptor_analysis as ra

# (resname, chain, resseq, icode): five residues of chain A and one of chain B, 10 A apart along x
RESIDUES = [("GLY", "A", 460, " "), ("SER", "A", 461, " "), ("THR", "A", 461, "A"), ("ALA", "A", 461, "B"), ("VAL", "A", 462, " "),
            ("SER", "B", 461, " ")]


def fragment_text() -> str:
    lines = []
    for i, (resname, chain, resseq, icode) in enumerate(RESIDUES):
        for name, x, y, z, element in ALA_ATOMS:
            lines.append(pdb_atom(len(lines) + 1, name, resname, chain, resseq, x + 10.0 * i, y, z, element, icode=icode))
    return "\n".join(lines + ["TER", "END"]) + "\n"


@pytest.fixture(scope="module")
def table(tmp_path_factory):
    path = tmp_path_factory.mktemp("icode") / "fragment.pdb"
    path.write_text(fragment_text())
    return pocket.AtomTable(ra.analyse_file(path, with_atoms=True)["atom_table"])


def picked(table, text):
    return table.residue_ids(table.residues(pocket.parse_residue_selection(text)))


# ---- the reading of the text ---------------------------------------------------------------------------------------------------
def test_the_insertion_code_is_kept_by_the_parser():
    assert pocket.parse_residue_selection("A:461A") == [("A", 461, 461, "A", False)]
    assert pocket.parse_residue_selection("A:461") == [("A", 461, 461, "", False)]
    assert pocket.parse_residue_selection("A:ARG461B, 455") == [("A", 461, 461, "B", False), (None, 455, 455, "", False)]
    assert pocket.parse_residue_selection("A:460-461A") == [("A", 460, 461, "A", True)]
    assert pocket.parse_residue_selection("A:460-462") == [("A", 460, 462, "", True)]


def test_a_range_written_backwards_is_still_read_but_not_with_an_insertion_code():
    assert pocket.parse_residue_selection("A:462-460") == [("A", 460, 462, "", True)]                  # as it always was
    with pytest.raises(pocket.BoxError) as exc:                                                         # which number would the code belong to?
        pocket.parse_residue_selection("A:462-460B")
    assert exc.value.code == "BOX-PICK-TEXT"


# ---- what they select ----------------------------------------------------------------------------------------------------------
def test_a_reference_with_a_code_selects_that_residue_only(table):
    assert picked(table, "A:461A") == ["A:THR461A"]
    assert picked(table, "A:461B") == ["A:ALA461B"]
    assert picked(table, "A:461C") == []                                                                # no such residue: nothing, not "every 461"


def test_a_reference_without_a_code_selects_the_residue_without_one(table):
    assert picked(table, "A:461") == ["A:SER461"]
    assert picked(table, "461") == ["A:SER461", "B:SER461"]                                             # no chain: every chain's residue 461
    assert picked(table, "A:461, A:461A") == ["A:SER461", "A:THR461A"]


def test_a_range_takes_every_residue_numbered_in_it_and_a_code_at_its_end_stops_there(table):
    assert picked(table, "A:460-462") == ["A:GLY460", "A:SER461", "A:THR461A", "A:ALA461B", "A:VAL462"]
    assert picked(table, "A:461-462") == ["A:SER461", "A:THR461A", "A:ALA461B", "A:VAL462"]
    assert picked(table, "A:460-461A") == ["A:GLY460", "A:SER461", "A:THR461A"]                          # 461B is after 461A
    assert picked(table, "A:460-461") == ["A:GLY460", "A:SER461", "A:THR461A", "A:ALA461B"]               # a range to 461 takes what is numbered 461


def test_every_id_the_server_returns_selects_exactly_the_residue_it_names(table):
    """`box/suggest` answers with ids and `box/check` takes them back as the picked residues."""
    everything = table.residue_ids(~table.water)
    assert everything == ["A:GLY460", "A:SER461", "A:THR461A", "A:ALA461B", "A:VAL462", "B:SER461"]
    for rid in everything:
        assert picked(table, rid) == [rid], rid


def test_a_box_around_a_residue_with_a_code_is_around_that_residue(table):
    around = pocket.suggest(table, "residues", residues="A:461A", padding=4.0)
    assert around.selection == ["A:THR461A"] and around.selection_atoms == 5
    plain = pocket.suggest(table, "residues", residues="A:461", padding=4.0)
    assert plain.selection == ["A:SER461"]
    assert around.center[0] - plain.center[0] == pytest.approx(10.0, abs=0.01)                         # 10 A apart, not both in one box
    assert around.size[0] < 15.0                                                                        # one residue plus padding; all three were >= 28 A
    assert pocket.suggest(table, "residues", residues="A:461-461B", padding=4.0).size[0] > 25.0         # the range does span them
    with pytest.raises(pocket.BoxError) as exc:
        pocket.suggest(table, "residues", residues="A:461C")
    assert exc.value.code == "BOX-PICK-MISSING"


# ---- through the API ---------------------------------------------------------------------------------------------------------------
def test_the_box_routes_honour_the_code(client):
    tid = upload_text(client, fragment_text()).json()["id"]
    suggest = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "residues", "residues": ["A:461A"]})
    assert suggest.status_code == 200, suggest.text
    s = suggest.json()
    assert s["selection"] == ["A:THR461A"] and s["selection_atoms"] == 5 and s["box"]["size"][0] < 15.0
    plain = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "residues", "residues": ["A:461"]}).json()
    assert plain["selection"] == ["A:SER461"] and abs(s["box"]["center"][0] - plain["box"]["center"][0] - 10.0) < 0.05
    check = client.post(f"/api/receptors/{tid}/box/check", json={"box": s["box"], "residues": s["selection"]})
    assert check.status_code == 200, check.text
    assert check.json()["picked_inside_fraction"] == 1.0                                               # the ids it returned select what they named
    missing = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "residues", "residues": ["A:461C"]})
    assert missing.status_code == 422 and missing.json()["code"] == "BOX-PICK-MISSING"
