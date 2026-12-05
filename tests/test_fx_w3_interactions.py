"""Wave 3: the contact verdicts of a pose against a magnesium or calcium ion (N035) and the pair a salt bridge reports (N036).

The atoms are placed by hand (the same helpers as test_fx_b6_poses), so every distance in a test is the one the comment says.

N035. A receptor metal ion is judged on its own, by the radii of the pair (`poses._metal_pair`): a donor beside it that is nearer than 0.9 of
the covalent radii sum clashes and one up to 1.3 of the sum coordinates it. That was only so for the ions of `validity_worker.METAL_IONS`
(Zn, Fe, Mn, Co, Ni, Cu, Cd), so a donor 2.05 angstrom from a magnesium, where it belongs (Mg-O is 2.0 to 2.1 angstrom), was a steric clash
by the flat 2.10 angstrom cut-off and failed the intermolecular check. Mg and Ca (`ALKALINE_EARTH_IONS`) now judge their donors the same way.
What the transition metals also carry, "an atom that cannot donate must not come near", is calibrated on them and not on these (a bidentate
carboxylate puts its carbon 2.3 to 2.5 angstrom from a magnesium), so such an atom keeps the flat cut-off beside Mg and Ca.

N036. The salt bridge of a residue is reported with the atom pair that is closest of those that qualify, not the first the loops came across.
"""

from __future__ import annotations

import pytest

import math
from pathlib import Path

from test_fx_b6_poses import atom, kinds, rec
from test_validity import DATA, validity_tool  # noqa: F401  (validity_tool is a fixture: the real PoseBusters, skipped without LIGANDRY_TEST_POSEBUSTERS_SITE)
from ligandry import poses, validity, validity_worker

MAGNESIUM = rec("Mg", "MG", "MG", resnum="400")
CALCIUM = rec("Ca", "CA", "CA", resnum="401")


def donor(element, d):
    """A donor `d` angstrom from an ion at the origin, bonded to a carbon that is farther away (1.8 angstrom bond)."""
    return [atom(element, d, name="X1"), atom("C", d + 1.5, 1.0, name="C1")]


def clash_free(lig, ion):
    return poses.pose_plausibility_checks(lig, [ion], True)["intermolecular_clash_free"]


# ---- N035 ----------------------------------------------------------------------------------------------------------------------
def test_oxygens_at_the_coordination_distance_of_magnesium_are_not_clashes():
    # a hydroxamate chelating a magnesium: O1 2.05 angstrom from it and O2 2.07 (Mg-O is 2.0 to 2.1 angstrom in crystal structures)
    lig = [atom("O", 2.05, name="O1"), atom("C", 2.7, 1.1, name="C1"), atom("N", 2.0, 2.2, name="N1"), atom("O", 0.5, 2.0, name="O2")]
    assert round(poses._dist_sq(lig[0], MAGNESIUM) ** 0.5, 2) == 2.05 and round(poses._dist_sq(lig[3], MAGNESIUM) ** 0.5, 2) == 2.06
    checks = poses.pose_plausibility_checks(lig, [MAGNESIUM], True)
    assert checks["intermolecular_clash_free"] is True and checks["intermolecular_clashes"] == 0 and checks["passed"] is True
    typed = poses.typed_interactions([MAGNESIUM], lig)
    assert kinds(typed) == ["metal_coordination", "metal_coordination"]
    assert {i["ligand_atom"] for i in typed} == {"O1", "O2"} and all(i["resname"] == "MG" and i["angle_deg"] is None for i in typed)


@pytest.mark.parametrize("ion, element, too_close, bonded, apart", [
    # covalent radii: Mg 1.41, Ca 1.76, O 0.66, N 0.71. A donor nearer than 0.9 of the sum clashes (Mg-O 1.86, Mg-N 1.91, Ca-O 2.18,
    # Ca-N 2.22 angstrom), one up to 1.3 of it is coordinated (Mg-O 2.69, Mg-N 2.76, Ca-O 3.15, Ca-N 3.21), farther is only a contact.
    (MAGNESIUM, "O", 1.8, 2.05, 2.8), (MAGNESIUM, "N", 1.85, 2.10, 2.9),
    (CALCIUM, "O", 2.15, 2.4, 3.3), (CALCIUM, "N", 2.2, 2.45, 3.4)])
def test_a_donor_beside_magnesium_or_calcium_is_judged_by_the_radii_of_the_pair(ion, element, too_close, bonded, apart):
    assert kinds(poses.typed_interactions([ion], donor(element, too_close))) == ["steric_clash"]
    assert kinds(poses.typed_interactions([ion], donor(element, bonded))) == ["metal_coordination"]
    assert kinds(poses.typed_interactions([ion], donor(element, apart))) == []
    assert clash_free(donor(element, too_close), ion) is False
    assert clash_free(donor(element, bonded), ion) is True
    assert clash_free(donor(element, apart), ion) is True


def test_a_calcium_oxygen_between_the_flat_cut_and_the_pair_limit_is_a_clash_by_the_pair_rule():
    """2.15 angstrom is past the flat 2.10 cut-off, and shorter than any calcium-oxygen bond (the pair limit is 2.18)."""
    lig = donor("O", 2.15)
    assert poses.pose_plausibility_checks(lig, [rec("O", "OG", "SER")], True)["intermolecular_clash_free"] is True     # an ordinary receptor atom: fine
    assert kinds(poses.typed_interactions([CALCIUM], lig)) == ["steric_clash"] and clash_free(lig, CALCIUM) is False


@pytest.mark.parametrize("ion", [MAGNESIUM, CALCIUM])
def test_an_atom_that_cannot_donate_keeps_the_flat_cut_beside_magnesium_and_calcium(ion):
    carbon = lambda d: [atom("C", d, name="C1"), atom("C", d + 1.5, 1.0, name="C2")]          # noqa: E731
    assert kinds(poses.typed_interactions([ion], carbon(2.0))) == ["steric_clash"] and clash_free(carbon(2.0), ion) is False
    assert kinds(poses.typed_interactions([ion], carbon(2.5))) == [] and clash_free(carbon(2.5), ion) is True      # no 2.8 angstrom rule of the transition metals


def test_zinc_is_judged_as_before():
    zinc = rec("Zn", "ZN", "ZN", resnum="301")
    assert kinds(poses.typed_interactions([zinc], donor("O", 2.05))) == ["metal_coordination"]
    assert kinds(poses.typed_interactions([zinc], [atom("C", 2.5, name="C1"), atom("C", 4.0, 1.0, name="C2")])) == ["steric_clash"]    # the 2.8 rule


def test_the_two_metal_checks_of_the_worker_still_read_the_transition_metals_only(tmp_path):
    assert validity_worker.ALKALINE_EARTH_IONS == frozenset({"Mg", "Ca"}) and not (validity_worker.ALKALINE_EARTH_IONS & validity_worker.METAL_IONS)
    pdb = tmp_path / "receptor.pdb"
    line = lambda serial, name, residue, element: (f"HETATM{serial:5d} {name:<4s} {residue:>3s} M{serial:4d}    {1.0:8.3f}{1.0:8.3f}{1.0:8.3f}{1.0:6.2f}{10.0:6.2f}".ljust(76)    # noqa: E731
                                                  + f"{element:>2s}")
    pdb.write_text("\n".join([line(1, "MG", "MG", "MG"), line(2, "CA", "CA", "CA"), line(3, "ZN", "ZN", "ZN")]) + "\n")
    assert [ion[0] for ion in validity_worker.read_metal_ions(pdb)] == ["Zn"]


def _sdf_atoms(path):
    """[(element, x, y, z)] of a V2000 molfile."""
    lines = Path(path).read_text().splitlines()
    return [(line[31:34].strip(), float(line[0:10]), float(line[10:20]), float(line[20:30])) for line in lines[4:4 + int(lines[3][:3])]]


def test_the_published_check_and_the_contact_list_agree_about_a_donor_beside_a_magnesium(validity_tool, tmp_path):
    """End to end on a real pose: PoseBusters judges a magnesium by the covalent radii of the pair (it fails below 0.75 of their sum, Mg-O 1.55 A)
    and says nothing against an oxygen 2.05 A from it; the contact list used to call that a steric clash (the flat 2.10 A cut-off) and now says
    coordination. An oxygen 1.4 A from the ion is a clash to both."""
    data = DATA / "validity" / "1VCJ_IBA"
    ligand = _sdf_atoms(data / "1VCJ_IBA_ligand.sdf")
    centre = [sum(a[k] for a in ligand) / len(ligand) for k in (1, 2, 3)]
    index = next(i for i, a in enumerate(ligand) if a[0] == "O")
    oxygen = ligand[index]
    out = [oxygen[k + 1] - centre[k] for k in range(3)]
    unit = [v / math.sqrt(sum(c * c for c in out)) for v in out]                    # away from the molecule: nothing else of it is near the ion
    atoms = [{"element": el, "x": x, "y": y, "z": z, "name": f"{el}{i}", "index": i} for i, (el, x, y, z) in enumerate(ligand)]
    for name, gap, published, clash in (("bonded", 2.05, "pass", False), ("too_close", 1.4, "fail", True)):
        x, y, z = (oxygen[k + 1] + gap * unit[k] for k in range(3))
        record = f"HETATM{9001:5d} {'MG':<4s} {'MG':>3s} Z{900:4d}    {x:8.3f}{y:8.3f}{z:8.3f}{1.0:6.2f}{10.0:6.2f}".ljust(76) + "MG"
        receptor = tmp_path / f"{name}.pdb"
        body = [line for line in (data / "1VCJ_IBA_protein.pdb").read_text().splitlines() if not line.startswith("END")]
        receptor.write_text("\n".join(body + [record, "END"]) + "\n")                    # before END: a reader stops there
        job = {"poses": str(data / "1VCJ_IBA_ligand.sdf"), "protein": str(receptor), "out": str(tmp_path / f"{name}.json"),
               "planned": {"sdf": str(data / "1VCJ_IBA_ligand.sdf"), "smiles": None}}
        checks = validity._run_worker(validity_tool, job, tmp_path, 120)["poses"][0]["checks"]
        ion = {"element": "Mg", "x": x, "y": y, "z": z, "name": "MG", "resname": "MG", "chain": "Z", "resnum": "900"}
        assert checks["minimum_distance_to_inorganic_cofactors"]["state"] == published, name
        assert poses.pose_plausibility_checks(atoms, [ion], True)["intermolecular_clash_free"] is (not clash), name
        typed = poses.typed_interactions([ion], atoms)
        assert ("steric_clash" in {i["kind"] for i in typed}) is clash, name
        if not clash:                                                                   # the oxygen 2.05 A from the ion is the one that coordinates it
            assert [(i["kind"], i["ligand_atom_index"], i["distance_A"]) for i in typed] == [("metal_coordination", index, 2.05)]


# ---- N036 ----------------------------------------------------------------------------------------------------------------------
# A carboxylate: O1 and O2 bonded to C1 (1.3 angstrom), C1 to C2. Both oxygens are bare terminal oxygens, so both are anionic.
CARBOXYLATE = [atom("O", 0.0, name="O1"), atom("C", 1.1, 0.7, name="C1"), atom("O", 2.2, 0.0, name="O2"), atom("C", 1.1, 2.2, name="C2")]


def salt_bridges(typed):
    return [i for i in typed if i["kind"] == "salt_bridge"]


def test_the_salt_bridge_of_an_arginine_names_the_closest_pair_not_the_first():
    # NH1 is met first (3.4 angstrom from O1); NH2 is closer (2.8 angstrom from O2). The salt bridge is the closer one; the other pair is
    # the hydrogen bond it also is.
    nh1, nh2 = rec("N", "NH1", "ARG", x=-3.4), rec("N", "NH2", "ARG", x=5.0)
    typed = poses.typed_interactions([nh1, nh2], CARBOXYLATE)
    (bridge,) = salt_bridges(typed)
    assert (bridge["receptor_atom"], bridge["ligand_atom"], bridge["distance_A"]) == ("NH2", "O2", 2.8)
    assert (bridge["chain"], bridge["resnum"], bridge["resname"]) == ("A", "10", "ARG")
    others = [i for i in typed if i["kind"] != "salt_bridge"]
    assert [(i["kind"], i["receptor_atom"], i["ligand_atom"], i["distance_A"]) for i in others] == [("hbond", "NH1", "O1", 3.4)]


def test_the_pair_reported_does_not_depend_on_the_order_of_the_receptor_atoms():
    nh1, nh2 = rec("N", "NH1", "ARG", x=-3.4), rec("N", "NH2", "ARG", x=5.0)
    for order in ([nh1, nh2], [nh2, nh1]):
        (bridge,) = salt_bridges(poses.typed_interactions(order, CARBOXYLATE))
        assert (bridge["receptor_atom"], bridge["ligand_atom"], bridge["distance_A"]) == ("NH2", "O2", 2.8)


def test_each_residue_reports_its_own_closest_pair_and_equal_distances_keep_the_first():
    nh1, nh2 = rec("N", "NH1", "ARG", resnum="10", x=-3.4), rec("N", "NH2", "ARG", resnum="10", x=5.0)
    nz = rec("N", "NZ", "LYS", resnum="20", x=1.1, y=-2.7)                   # 2.92 angstrom from both oxygens
    bridges = salt_bridges(poses.typed_interactions([nh1, nh2, nz], CARBOXYLATE))
    assert {(b["resname"], b["resnum"]): (b["receptor_atom"], b["ligand_atom"], b["distance_A"]) for b in bridges} == {
        ("ARG", "10"): ("NH2", "O2", 2.8), ("LYS", "20"): ("NZ", "O1", 2.92)}


def test_a_salt_bridge_still_needs_a_charged_group_and_the_distance_range():
    nh2 = rec("N", "NH2", "ARG", x=5.0)
    neutral = [atom("O", 0.0, name="O1"), atom("C", 1.1, 0.7, name="C1"), atom("C", 2.2, 0.0, name="C3"), atom("C", 1.1, 2.2, name="C2")]    # a ketone
    assert salt_bridges(poses.typed_interactions([nh2], neutral)) == []
    far = rec("N", "NH2", "ARG", x=8.0)                                        # 5.8 angstrom from O2: beyond the 4.0 range
    assert salt_bridges(poses.typed_interactions([far], CARBOXYLATE)) == []
