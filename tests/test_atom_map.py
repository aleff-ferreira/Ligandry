"""Placing the audit's bond roles on a docked pose without copying an index across (`ligandry/atom_map.py`, API_CONTRACT 9.2).

Three kinds of evidence, none of which needs a chemistry toolkit:

* the engine's own record. `real_molecules.json.gz` holds real Meeko audits and the pose SDF the real pose worker made from the
  prepared PDBQT (regenerate it with `tests/data/atom_map/make_fixtures.py`). The PDBQT lists the turning bonds as BRANCH lines in
  its own atom serials and `REMARK SMILES IDX` says where each serial sits in the pose SDF, so the set of free bonds the match
  places must equal that set, bond for bond. That holds for a molecule whose prepared numbering differs from its template's,
  for a cut macrocycle and for a peptide;
* any renumbering of the audit gives the same answer (300 random ones of a real pose);
* the refusals: a different molecule, an unreadable file, a graph too symmetric for the step limit, identical twins with different
  roles. Each answers with a code and marks nothing.
"""

import gzip
import json
import random
import re
from pathlib import Path

import pytest

from ligandry import atom_map
from ligandry.poses import sdf_records
from pdbqt_truth import engine_free_bonds

DATA = Path(__file__).parent / "data"
REAL = json.loads(gzip.open(DATA / "atom_map" / "real_molecules.json.gz", "rt").read())["molecules"]


@pytest.mark.parametrize("name", sorted(REAL))
def test_the_free_bonds_placed_on_the_pose_are_the_bonds_the_engines_own_file_says_turn(name):
    molecule = REAL[name]
    found = atom_map.match_roles(molecule["drawing"], molecule["sdf"])
    assert found["available"], found
    free = {(b["a"], b["b"]) for b in found["bonds"] if b["state"] == "free"}
    assert free == engine_free_bonds(molecule["pdbqt"])
    assert len(free) == molecule["free"]
    assert sum(b["state"] == "cut" for b in found["bonds"]) == molecule["cut"]
    assert found["ambiguous"] == 0                                  # nothing the audit knows is dropped on these molecules
    assert found["atoms"] == len(atom_map.sdf_molecule(molecule["sdf"])[0])


def test_a_peptides_carboxylic_acids_are_told_apart_by_their_hydrogen_alone():
    """Both oxygens of a COOH are the same heavy atom in the same place; only the hydrogen says which bond turns. Matching
    the heavy atoms alone must therefore refuse to choose (and say how many bonds it left out), never guess."""
    molecule = REAL["pep9_KLVFFAEDV"]
    with_hydrogens = atom_map.match_roles(molecule["drawing"], molecule["sdf"])
    assert with_hydrogens["hydrogens"] is True and with_hydrogens["ambiguous"] == 0
    drawing = json.loads(json.dumps(molecule["drawing"]))
    drawing["atoms"] = [a for a in drawing["atoms"] if a["el"] != "H"]                 # an audit that kept no hydrogen
    kept = {a["i"] for a in drawing["atoms"]}
    drawing["bonds"] = [b for b in drawing["bonds"] if b["a"] in kept and b["b"] in kept]
    heavy_only = atom_map.match_roles(drawing, molecule["sdf"])
    assert heavy_only["available"] and heavy_only["hydrogens"] is False
    assert heavy_only["ambiguous"] == 6                                                # three carboxylic acids, two bonds each
    engine = engine_free_bonds(molecule["pdbqt"])
    placed = {(b["a"], b["b"]) for b in heavy_only["bonds"] if b["state"] == "free"}
    assert placed < engine and len(engine - placed) == 3                               # the three acid bonds are left out, none invented


def test_a_real_poses_roles_do_not_depend_on_how_the_audit_numbers_its_atoms():
    molecule = REAL["benznidazole_other_order"]
    base = molecule["drawing"]
    expected = atom_map.match_roles(base, molecule["sdf"])["bonds"]
    ids = [a["i"] for a in base["atoms"]]
    for seed in range(300):
        shuffled = ids[:]
        random.Random(seed).shuffle(shuffled)
        renumber = dict(zip(ids, shuffled))
        drawing = {"atoms": [{**a, "i": renumber[a["i"]]} for a in base["atoms"]],
                   "bonds": [{**b, "a": min(renumber[b["a"]], renumber[b["b"]]), "b": max(renumber[b["a"]], renumber[b["b"]])} for b in base["bonds"]],
                   "viewBox": base["viewBox"]}
        assert atom_map.match_roles(drawing, molecule["sdf"])["bonds"] == expected, seed


# ---- small molecules built by hand ---------------------------------------------------------------------------------------
def sdf(elements, bonds):
    """A V2000 record with zero coordinates: the matcher reads elements and connections only."""
    lines = ["mol", "", "", f"{len(elements):3d}{len(bonds):3d}  0  0  0  0  0  0  0  0999 V2000"]
    lines += [f"{0:10.4f}{0:10.4f}{0:10.4f} {e:<3} 0  0  0  0  0  0  0  0  0  0  0  0" for e in elements]
    lines += [f"{a + 1:3d}{b + 1:3d}  1  0" for a, b in bonds]
    return "\n".join(lines + ["M  END", "$$$$", ""])


def drawing(elements, bonds, ids=None):
    """An audit-style drawing: `bonds` are (a, b, state, reason) over positions; `ids` renumbers the atoms."""
    ids = ids or list(range(len(elements)))
    return {"atoms": [{"i": ids[v], "el": e, "x": 0, "y": 0, "charge": 0, "h": 0} for v, e in enumerate(elements)],
            "bonds": [{"a": min(ids[a], ids[b]), "b": max(ids[a], ids[b]), "order": 1, "state": s, "reason": r} for a, b, s, r in bonds],
            "viewBox": "0 0 1 1"}


GLYCOL = (["O", "C", "C", "O"], [(0, 1), (1, 2), (2, 3)])          # the two C-O bonds are identical twins


def test_identical_twins_with_the_same_role_are_both_marked():
    elements, bonds = GLYCOL
    audit = drawing(elements, [(0, 1, "free", "polar_h"), (1, 2, "free", "skeleton"), (2, 3, "free", "polar_h")], ids=[7, 3, 9, 1])
    found = atom_map.match_roles(audit, sdf(elements, bonds))
    assert found["available"] and found["ambiguous"] == 0
    assert [(b["a"], b["b"], b["state"]) for b in found["bonds"]] == [(0, 1, "free"), (1, 2, "free"), (2, 3, "free")]


def test_identical_twins_with_different_roles_are_left_out_and_counted_never_guessed():
    elements, bonds = GLYCOL
    audit = drawing(elements, [(0, 1, "frozen", "user"), (1, 2, "free", "skeleton"), (2, 3, "free", "polar_h")])
    found = atom_map.match_roles(audit, sdf(elements, bonds))
    assert found["available"]
    assert found["ambiguous"] == 2                                  # which end the user froze cannot be told from the pose graph
    assert [(b["a"], b["b"]) for b in found["bonds"]] == [(1, 2)]


def test_a_bond_the_user_froze_keeps_its_reason_and_chemistry_that_cannot_twist_is_not_marked():
    elements = ["C", "C", "O", "O"]
    bonds = [(0, 1), (1, 2), (1, 3)]
    audit = drawing(elements, [(0, 1, "frozen", "user"), (1, 2, "frozen", "order"), (1, 3, "frozen", "order")])
    found = atom_map.match_roles(audit, sdf(elements, bonds))
    assert found["bonds"] == [{"a": 0, "b": 1, "state": "frozen", "reason": "user"}]
    assert found["unmarked"] == 2


def test_hydrogens_on_either_side_are_ignored_unless_they_sit_on_a_heteroatom_in_both():
    elements, bonds = ["C", "C", "O"], [(0, 1), (1, 2)]
    audit = drawing(elements, [(0, 1, "free", "skeleton"), (1, 2, "free", "polar_h")])
    with_c_hydrogens = sdf(elements + ["H", "H", "H", "H"], bonds + [(0, 3), (0, 4), (0, 5), (1, 6)])      # hydrogens on carbon only
    found = atom_map.match_roles(audit, with_c_hydrogens)
    assert found["available"] and found["hydrogens"] is True and found["atoms"] == 7
    polar_audit = drawing(elements + ["H"], [(0, 1, "free", "skeleton"), (1, 2, "free", "polar_h"), (2, 3, "plain", None)])
    missing = atom_map.match_roles(polar_audit, sdf(elements, bonds))                                      # the pose lost the OH hydrogen
    assert missing["available"] and missing["hydrogens"] is False                                           # falls back to the heavy atoms


@pytest.mark.parametrize("pose", [
    (["C", "C", "O", "C"], [(0, 1), (1, 2), (1, 3)]),                # an isomer: same atoms, other connections
    (["C", "C", "N"], [(0, 1), (1, 2)]),                             # one atom is another element
    (["C", "C"], [(0, 1)]),                                          # an atom is missing
    (["C", "C", "O", "O"], [(0, 1), (1, 2), (2, 3)]),                # an atom too many
])
def test_a_pose_of_another_molecule_is_not_matched(pose):
    audit = drawing(["C", "C", "O"], [(0, 1, "free", "skeleton"), (1, 2, "frozen", "order")])
    found = atom_map.match_roles(audit, sdf(*pose))
    assert found["available"] is False and found["code"] == "NO_MATCH"
    assert {"pose_atoms", "pose_bonds", "audit_atoms", "audit_bonds"} <= set(found)


def test_unreadable_input_answers_with_its_own_code():
    audit = drawing(["C", "C"], [(0, 1, "free", "skeleton")])
    assert atom_map.match_roles(None, sdf(["C", "C"], [(0, 1)]))["code"] == "NO_DRAWING"
    assert atom_map.match_roles({"atoms": [], "bonds": []}, sdf(["C", "C"], [(0, 1)]))["code"] == "NO_DRAWING"
    assert atom_map.match_roles(audit, "not an sdf")["code"] == "NO_POSE_GRAPH"
    v3000 = "mol\n\n\n  0  0  0     0  0            999 V3000\nM  V30 BEGIN CTAB\nM  END\n"
    assert atom_map.match_roles(audit, v3000)["code"] == "NO_POSE_GRAPH"


@pytest.mark.parametrize("broken", [
    {"atoms": [{"i": 0}], "bonds": []},                                            # an atom without an element
    {"atoms": [{"i": "x", "el": "C"}], "bonds": []},                                # an atom number that is not a number
    {"atoms": [{"i": 0, "el": "C"}, {"i": 1, "el": "C"}], "bonds": [{"a": 0}]},     # a bond with one end
    {"atoms": [{"i": 0, "el": "C"}], "bonds": [None]},                              # a bond that is not a record
])
def test_a_drawing_with_a_shape_it_should_not_have_is_no_drawing_and_never_an_error(broken):
    assert atom_map.match_roles(broken, sdf(["C", "C"], [(0, 1)]))["code"] == "NO_DRAWING"


def test_a_search_that_hits_the_step_limit_proves_nothing_and_says_so():
    elements = ["C"] + ["C"] * 12
    star = [(0, k) for k in range(1, 13)]
    audit = drawing(elements, [(a, b, "free", "skeleton") for a, b in star])
    assert atom_map.match_roles(audit, sdf(elements, star))["available"]
    limited = atom_map.match_roles(audit, sdf(elements, star), limit=3)
    assert limited["available"] is False and limited["code"] == "TOO_SYMMETRIC"


def test_two_fragments_are_matched_as_two_components():
    elements, bonds = ["C", "C", "O", "Cl"], [(0, 1)]
    audit = drawing(elements, [(0, 1, "free", "skeleton")], ids=[3, 0, 2, 1])
    found = atom_map.match_roles(audit, sdf(elements, bonds))
    assert found["available"] and [(b["a"], b["b"]) for b in found["bonds"]] == [(0, 1)]


def test_the_first_record_of_a_multi_pose_sdf_is_the_one_read():
    records = sdf_records(gzip.open(DATA / "gnina_benznidazole_out.sdf.gz", "rt").read())
    molecule = atom_map.sdf_molecule(records[0][0])
    assert molecule is not None and len(molecule[0]) == 21 and len(molecule[1]) == 22


# ---- real GNINA output from the prepared PDBQT (tests/data/gnina_from_pdbqt_out.README.md) -------------------------------------
def gnina_pdbqt_poses():
    return [rec for rec, tags in sdf_records(gzip.open(DATA / "gnina_from_pdbqt_out.sdf.gz", "rt").read()) if "minimizedAffinity" in tags]


def test_an_sdf_whose_title_line_is_empty_keeps_it_and_so_keeps_its_counts_line():
    """OpenBabel writes GNINA's poses with an empty title. Every newline stripped from the front of a record moved the counts line up by
    one, and the pose could be neither read here nor drawn by the viewer."""
    records = gnina_pdbqt_poses()
    assert len(records) == 9
    for record in records:
        lines = record.splitlines()
        assert lines[0] == "" and lines[1].startswith(" OpenBabel") and lines[3].rstrip().endswith("V2000")
        assert atom_map.sdf_molecule(record) is not None
    assert sdf_records("TITLE\n prog\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n$$$$\n\n prog\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n$$$$\n")[1][0].startswith("\n prog")


def test_gnina_copies_an_sdf_terminator_before_the_scores():
    sd = "name\n program\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n"
    gnina = f"{sd}> <Formal charge>\n0\n$$$$\n\n> <minimizedAffinity>\n-9.8\n\n$$$$\n"
    records = sdf_records(gnina + gnina.replace("-9.8", "-8.2"))
    assert len(records) == 2
    for (molecule, tags), affinity in zip(records, ("-9.8", "-8.2")):
        assert molecule.startswith(sd)
        assert molecule.count("$$$$") == 1
        assert molecule.endswith("\n\n$$$$\n")
        assert tags == {"Formal charge": "0", "minimizedAffinity": affinity}


def test_gnina_given_the_pdbqt_keeps_the_pdbqts_atom_order_so_the_roles_placed_equal_its_branch_bonds():
    pdbqt = (DATA / "benznidazole_prepared.pdbqt").read_text()
    serials = [line for line in pdbqt.splitlines() if line.startswith(("ATOM", "HETATM"))]
    types = {"A": "C", "NA": "N", "OA": "O", "HD": "H"}                          # AutoDock atom types that are not their element's symbol
    elements = [types.get(line[77:79].strip(), line[77:79].strip())[0] for line in serials]
    branch = {tuple(sorted((int(m[0]) - 1, int(m[1]) - 1))) for m in re.findall(r"^BRANCH\s+(\d+)\s+(\d+)", pdbqt, re.MULTILINE)}
    drawing = REAL["benznidazole_other_order"]["drawing"]
    for record in gnina_pdbqt_poses():
        molecule = atom_map.sdf_molecule(record)
        assert [e if e == "H" else e[0] for e in molecule[0]] == elements             # same atoms, same order, polar hydrogen kept
        found = atom_map.match_roles(drawing, record)
        assert found["available"] and found["hydrogens"] is True and found["ambiguous"] == 0
        assert {(b["a"], b["b"]) for b in found["bonds"] if b["state"] == "free"} == branch
