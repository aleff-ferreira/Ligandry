"""The measured check that frozen bonds stayed frozen (`ligandry/frozen_check.py`, UX_SPEC I11, API_CONTRACT 9.2 `frozen_check`).

The evidence is real engine output held to the audit's plan: the five poses of a real AutoDock-GPU run (with the input ligand its DLG
echoes) and the nine poses of a real GNINA run given the prepared PDBQT. Every frozen bond keeps its dihedral to a tenth of a degree
while every free bond turns, by tens to nearly 180 degrees. A bond rotated by hand is caught, with its number.
"""

import gzip
import json
from pathlib import Path

import pytest

from ligandry import atom_map, frozen_check as fc
from ligandry.poses import sdf_records
from pose_tools import rotate_side

DATA = Path(__file__).parent / "data"
REAL = json.loads(gzip.open(DATA / "atom_map" / "real_molecules.json.gz", "rt").read())["molecules"]
AD = json.loads(gzip.open(DATA / "atom_map" / "ad_poses.json.gz", "rt").read())
VINA_ALL = json.loads(gzip.open(DATA / "atom_map" / "vina_poses.json.gz", "rt").read())["molecules"]     # real AutoDock Vina 1.2.7 output (see vina_benznidazole_out.README.md)
VINA = VINA_ALL["benznidazole"]["poses"]
DRAWING = REAL["benznidazole_other_order"]["drawing"]               # the molecule's audit (the roles are placed by structure, whatever the numbering)


def gnina_poses():
    return [rec for rec, tags in sdf_records(gzip.open(DATA / "gnina_from_pdbqt_out.sdf.gz", "rt").read()) if "minimizedAffinity" in tags]


def elements_of(sdf):
    return atom_map.sdf_molecule(sdf)[0]


def tied(pdbqt, via, sdf):
    """The prepared molecule's coordinates on the atoms of this pose, as the server ties them."""
    return fc.input_coordinates(pdbqt, via, elements_of(sdf))


def measured(prepared, sdf, drawing=None):
    found = atom_map.match_roles(drawing or DRAWING, sdf)
    assert found["available"], found
    return fc.measure(prepared, sdf, found["every"])


def vina_check(name, pose):
    """A real Vina pose of one of the real Meeko-prepared molecules held to that molecule's own audit drawing and prepared file."""
    prepared = tied(REAL[name]["pdbqt"], "template", pose["sdf"])
    return prepared, (measured(prepared, pose["sdf"], REAL[name]["drawing"]) if prepared else None)


# ---- the geometry ------------------------------------------------------------------------------------------------
def test_a_dihedral_is_the_angle_between_the_two_planes_and_is_none_on_a_line():
    assert fc.dihedral((1, 0, 0), (0, 0, 0), (0, 0, 1), (1, 0, 1)) == pytest.approx(0.0)           # cis
    assert fc.dihedral((1, 0, 0), (0, 0, 0), (0, 0, 1), (-1, 0, 1)) == pytest.approx(180.0)        # trans
    assert fc.dihedral((1, 0, 0), (0, 0, 0), (0, 0, 1), (0, 1, 1)) == pytest.approx(90.0)
    assert fc.dihedral((1, 0, 0), (0, 0, 0), (0, 0, 1), (0, -1, 1)) == pytest.approx(-90.0)
    assert fc.dihedral((0, 0, -1), (0, 0, 0), (0, 0, 1), (1, 0, 2)) is None                        # three points on a line: no plane
    assert fc.dihedral((1, 0, 0), (0, 0, 0), (0, 0, 0), (1, 0, 1)) is None                         # a bond of no length


def test_angles_differ_by_the_short_way_round():
    assert fc.angular_difference(179.0, -179.0) == pytest.approx(2.0)
    assert fc.angular_difference(10.0, 350.0) == pytest.approx(20.0)
    assert fc.angular_difference(-90.0, 90.0) == pytest.approx(180.0)


# ---- the engine's own record ties the two files ------------------------------------------------------------------
def test_the_prepared_pdbqt_is_tied_to_the_pose_sdf_through_its_smiles_idx_remarks():
    atoms = fc.pdbqt_atoms(AD["input_pdbqt"])
    assert len(atoms) == 21 and atoms[0][1] == "N" and atoms[3][1] == "H"                           # serial, element: AutoDock types become elements
    assert {e for _, e, _ in atoms} == {"N", "C", "O", "H"}
    where = fc.smiles_index(AD["input_pdbqt"])
    assert len(where) == 20 and where[1] == 6 and where[5] == 5                                      # `REMARK SMILES IDX 7 1 ... 6 5`: serial 1 is template atom 7
    sdf = AD["poses"][0]["sdf"]
    prepared = tied(AD["input_pdbqt"], "template", sdf)
    assert sorted(prepared) == sorted(where.values()) and len(prepared) == 20                       # the 20 heavy atoms, by position in the SDF
    assert fc.input_coordinates("REMARK nothing\nATOM      1  C   UNL     1       0.0   0.0   0.0  1.00  0.00    +0.0 C \n", "template", ["C"]) is None
    assert fc.input_coordinates(AD["input_pdbqt"], "order", elements_of(sdf)) is None                # 33 atoms against 21: a different number is no tie


def test_a_tie_between_files_of_other_elements_measures_nothing_instead_of_accusing_the_engine():
    sdf = AD["poses"][0]["sdf"]
    elements = list(elements_of(sdf))
    assert fc.input_coordinates(AD["input_pdbqt"], "template", elements) is not None
    swapped = list(elements)
    swapped[6] = "S" if swapped[6] != "S" else "N"                                                  # serial 1 is atom 6 of the SDF: a nitrogen
    assert fc.input_coordinates(AD["input_pdbqt"], "template", swapped) is None                     # not the molecule this pose was made from
    assert fc.input_coordinates(AD["input_pdbqt"], "template", elements[:10]) is None                # an atom the SDF does not have
    prepared = (DATA / "benznidazole_prepared.pdbqt").read_text()
    gnina = gnina_poses()[0]
    assert tied(prepared, "order", gnina) is not None
    wrong = list(elements_of(gnina))
    wrong[0], wrong[1] = wrong[1], wrong[0]                                                         # N and C exchanged: another order
    assert wrong != list(elements_of(gnina)) and fc.input_coordinates(prepared, "order", wrong) is None


# ---- real engines ------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("pose", AD["poses"], ids=lambda p: f"run{p['run']}")
def test_autodock_gpu_holds_every_frozen_bond_to_a_tenth_of_a_degree_and_turns_every_free_one(pose):
    prepared = tied(AD["input_pdbqt"], "template", pose["sdf"])
    result = measured(prepared, pose["sdf"])
    assert result["state"] == "verified" and result["moved_frozen"] == 0
    assert result["checked"] == 12 and result["max_change_deg"] < 0.2                                # the amide among them
    assert result["free"]["checked"] == 5 and result["free"]["turned"] == 5 and result["free"]["max_change_deg"] > 100
    assert {r["declared"] for r in result["rows"]} == {"free", "frozen"}
    assert any(r["reason"] == "amide" and r["declared"] == "frozen" and r["dihedral_change_deg"] < 0.2 for r in result["rows"])


@pytest.mark.parametrize("pose", VINA, ids=lambda p: f"mode{p['n']}")
def test_vina_holds_every_frozen_bond_to_a_tenth_of_a_degree_and_turns_every_free_one(pose):
    """Real AutoDock Vina 1.2.7 (CPU) on the same prepared molecule: its nine poses are tied to the prepared file through the `REMARK SMILES IDX`
    lines Vina kept, as an AutoDock-GPU DLG's are."""
    prepared = tied((DATA / "benznidazole_prepared.pdbqt").read_text(), "template", pose["sdf"])
    result = measured(prepared, pose["sdf"])
    assert result["state"] == "verified" and result["moved_frozen"] == 0
    assert result["checked"] == 12 and result["max_change_deg"] < 0.2
    assert result["free"]["checked"] == 5 and result["free"]["turned"] == 5 and result["free"]["max_change_deg"] > 40


VINA_GPU = VINA_ALL["benznidazole_vina_gpu"]["poses"]


@pytest.mark.parametrize("pose", VINA_GPU, ids=lambda p: f"mode{p['n']}")
def test_vina_gpu_holds_every_frozen_bond_to_a_tenth_of_a_degree_and_turns_every_free_one(pose):
    """Real Vina-GPU 2.1, run on an RTX 5070 Laptop GPU through PoCL's CUDA backend (tests/data/vina_gpu_benznidazole_out.README.md)."""
    prepared = tied((DATA / "benznidazole_prepared.pdbqt").read_text(), "template", pose["sdf"])
    result = measured(prepared, pose["sdf"])
    assert result["state"] == "verified" and result["moved_frozen"] == 0
    assert result["checked"] == 12 and result["max_change_deg"] < 0.2
    assert result["free"]["checked"] == 5 and result["free"]["turned"] == 5 and result["free"]["max_change_deg"] > 40


def test_vina_gpu_keeps_the_meeko_remarks_and_the_order_of_the_atoms_it_was_given():
    """What the tie rests on for the engine the product drives (it was an assumption until it ran): the same two facts as for plain Vina."""
    handed = (DATA / "benznidazole_prepared.pdbqt").read_text()
    assert len(VINA_GPU) == 9
    for pose in VINA_GPU:
        assert "REMARK SMILES IDX" in pose["pdbqt"] and "REMARK H PARENT" in pose["pdbqt"]
        assert fc.smiles_index(pose["pdbqt"]) == fc.smiles_index(handed)
        assert [(n, e) for n, e, _ in fc.pdbqt_atoms(pose["pdbqt"])] == [(n, e) for n, e, _ in fc.pdbqt_atoms(handed)]


def test_vina_keeps_the_meeko_remarks_and_the_order_of_the_atoms_it_was_given():
    """The two facts the tie rests on, as real Vina output shows them (they were assumptions until it ran)."""
    handed = (DATA / "benznidazole_prepared.pdbqt").read_text()
    assert fc.smiles_index(handed) and all("REMARK SMILES IDX" in pose["pdbqt"] and "REMARK H PARENT" in pose["pdbqt"] for pose in VINA)
    for pose in VINA:
        assert fc.smiles_index(pose["pdbqt"]) == fc.smiles_index(handed)                                       # the same tie, in the output as in the input
        assert [(n, e) for n, e, _ in fc.pdbqt_atoms(pose["pdbqt"])] == [(n, e) for n, e, _ in fc.pdbqt_atoms(handed)]    # the same atoms, in the same order


@pytest.mark.parametrize("name", ["estradiol", "pep9_KLVFFAEDV"])
def test_vina_poses_of_a_steroid_and_a_peptide_hold_their_frozen_bonds_too(name):
    """Real Vina output for two more real preparations: a rigid-ish steroid (two free bonds, both to hydroxyl hydrogens, so no free angle can be read)
    and a 9-mer peptide with 39 free bonds, of which 34 have heavy neighbours on both sides and all of those turn."""
    for pose in VINA_ALL[name]["poses"]:
        prepared, result = vina_check(name, pose)
        assert prepared and result["state"] == "verified" and result["checked"] == 20 and result["max_change_deg"] < 0.2
        if name == "pep9_KLVFFAEDV":
            assert result["free"]["checked"] == 34 and result["free"]["turned"] >= 33
        else:
            assert result["free"]["checked"] == 0


def test_a_macrocycles_glue_atom_types_are_read_whole_and_nothing_is_claimed_when_no_frozen_bond_can_be_read():
    """The first real Vina run of muscone (a ring opened at one bond, its carbon typed `CG0` and a glue pseudo-atom `G0`) was refused as untied: the type
    column was read two characters wide, so the carbon became a "Cg". Its two frozen bonds are terminal ones, so what is true to say is: tied, not measured."""
    handed = REAL["muscone"]["pdbqt"]
    atoms = fc.pdbqt_atoms(handed)
    assert {e for _, e, _ in atoms} == {"C", "O"} and fc.AD_ELEMENT["CG0"] == "C" and fc.AD_ELEMENT["G0"] == "C"     # no "Cg", no "G"
    for pose in VINA_ALL["muscone"]["poses"]:
        prepared, result = vina_check("muscone", pose)
        assert prepared and len(prepared) == 17                                                                 # the 17 heavy atoms, glue atoms left out
        assert result["state"] == "not_measured" and result["checked"] == 0 and result["max_change_deg"] is None


def test_a_frozen_bond_turned_in_a_vina_pose_is_caught_too():
    sdf = VINA[0]["sdf"]
    prepared = tied((DATA / "benznidazole_prepared.pdbqt").read_text(), "template", sdf)
    amide = next(r for r in measured(prepared, sdf)["rows"] if r["reason"] == "amide")
    result = measured(prepared, rotate_side(sdf, (amide["a"], amide["b"]), 25.0))
    assert result["state"] == "violated" and (result["worst"]["a"], result["worst"]["b"]) == (amide["a"], amide["b"])
    assert result["worst"]["dihedral_change_deg"] == pytest.approx(25.0, abs=1.0)


def test_gnina_given_the_pdbqt_holds_the_frozen_bonds_too_in_every_one_of_its_poses():
    poses = gnina_poses()
    assert len(poses) == 9
    for sdf in poses:
        prepared = tied((DATA / "benznidazole_prepared.pdbqt").read_text(), "order", sdf)
        result = measured(prepared, sdf)
        assert result["state"] == "verified" and result["checked"] == 12 and result["max_change_deg"] < 0.2
        assert result["free"]["turned"] == 5


# ---- a frozen bond that moved is caught --------------------------------------------------------------------------
def test_an_engine_that_ignored_a_freeze_is_caught_with_the_bond_and_the_angle():
    sdf = AD["poses"][0]["sdf"]
    prepared = tied(AD["input_pdbqt"], "template", sdf)
    amide = next(r for r in measured(prepared, sdf)["rows"] if r["reason"] == "amide")
    broken = rotate_side(sdf, (amide["a"], amide["b"]), 30.0)
    result = measured(prepared, broken)
    assert result["state"] == "violated" and result["moved_frozen"] >= 1
    assert (result["worst"]["a"], result["worst"]["b"]) == (amide["a"], amide["b"])
    assert result["worst"]["dihedral_change_deg"] == pytest.approx(30.0, abs=1.0)
    assert result["max_change_deg"] > fc.TOLERANCE_DEG


def test_the_tolerance_is_a_degree_and_a_small_disturbance_stays_within_it():
    sdf = AD["poses"][1]["sdf"]
    prepared = tied(AD["input_pdbqt"], "template", sdf)
    amide = next(r for r in measured(prepared, sdf)["rows"] if r["reason"] == "amide")
    assert measured(prepared, rotate_side(sdf, (amide["a"], amide["b"]), 0.5))["state"] == "verified"
    assert measured(prepared, rotate_side(sdf, (amide["a"], amide["b"]), 2.0))["state"] == "violated"
    assert fc.TOLERANCE_DEG == 1.0


# ---- what cannot be measured says so -----------------------------------------------------------------------------
def test_nothing_is_verified_when_no_frozen_bond_could_be_read():
    sdf = AD["poses"][0]["sdf"]
    assert fc.measure({}, sdf, atom_map.match_roles(DRAWING, sdf)["every"])["state"] == "not_measured"      # no atom of the input is known
    result = fc.measure({}, "not an sdf", [])
    assert result["state"] == "not_measured" and result["code"] == "NO_POSE_GRAPH"
    free_only = [b for b in atom_map.match_roles(DRAWING, sdf)["every"] if b["state"] == "free"]
    prepared = tied(AD["input_pdbqt"], "template", sdf)
    only_free = fc.measure(prepared, sdf, free_only)                                  # no frozen bond named: nothing to verify (and no angle read across the unnamed ones)
    assert only_free["state"] == "not_measured" and only_free["checked"] == 0 and only_free["max_change_deg"] is None


# ---- a neighbour across a bond the audit cut, or could not give a role, is never used --------------------------------
def chain_sdf(coordinates) -> str:
    """Four carbons in a chain as an SDF: the smallest molecule with a bond (the middle one) that has a neighbour on each side."""
    lines = ["chain", "  test", "", f"{len(coordinates):3d}{len(coordinates) - 1:3d}  0  0  0  0  0  0  0  0999 V2000"]
    lines += [f"{x:10.4f}{y:10.4f}{z:10.4f} C   0  0  0  0  0  0  0  0  0  0  0  0" for x, y, z in coordinates]
    lines += [f"{i + 1:3d}{i + 2:3d}  1  0" for i in range(len(coordinates) - 1)] + ["M  END", "$$$$"]
    return "\n".join(lines) + "\n"


TRANS = [(0.0, 0.0, 0.0), (1.5, 0.0, 0.0), (2.0, 1.4, 0.0), (3.5, 1.4, 0.0)]


def chain_bonds(first="free"):
    return [{"a": 0, "b": 1, "state": first, "reason": None}, {"a": 1, "b": 2, "state": "frozen", "reason": "amide"},
            {"a": 2, "b": 3, "state": "free", "reason": None}]


def test_a_frozen_bond_between_two_free_ones_is_measured_and_a_turn_about_it_is_caught():
    handed = dict(enumerate(TRANS))
    gauche = rotate_side(chain_sdf(TRANS), (1, 2), 60.0)
    result = fc.measure(handed, gauche, chain_bonds())
    assert result["state"] == "violated" and result["checked"] == 1 and result["worst"]["dihedral_change_deg"] == pytest.approx(60.0, abs=0.1)
    assert fc.measure(handed, chain_sdf(TRANS), chain_bonds())["state"] == "verified"


def test_no_angle_is_read_through_a_cut_bond_or_a_bond_the_audit_could_not_give_a_role():
    handed = dict(enumerate(TRANS))
    gauche = rotate_side(chain_sdf(TRANS), (1, 2), 60.0)
    cut = fc.measure(handed, gauche, chain_bonds(first="cut"))                   # the atoms across a cut bond are not held together by the tree
    assert cut["state"] == "not_measured" and cut["checked"] == 0
    unknown = fc.measure(handed, gauche, chain_bonds()[1:])                      # an identical twin has another role: the bond is of unknown kind
    assert unknown["state"] == "not_measured" and unknown["checked"] == 0
