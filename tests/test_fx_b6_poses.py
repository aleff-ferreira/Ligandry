"""Fix cluster B6 (poses, interactions, validity readers): regression tests, one block per finding.

The atoms are placed by hand, so every distance in a test is the one the comment says, and the verdicts are those of the chemistry
(a zinc-bound oxygen sits at 1.9 to 2.1 angstrom; a salt bridge needs a charged group) rather than values read back from the code.
"""

import math

import pytest

from ligandry import poses


def atom(element, x, y=0.0, z=0.0, name=None, resname="LIG", chain="A", resnum="1"):
    return {"element": element, "x": x, "y": y, "z": z, "name": name or element, "resname": resname, "chain": chain, "resnum": resnum}


def rec(element, name, resname, resnum="10", x=0.0, y=0.0, z=0.0):
    return atom(element, x, y, z, name=name, resname=resname, chain="A", resnum=resnum)


def kinds(typed):
    return sorted(i["kind"] for i in typed)


def dist(a, b):
    return math.dist((a["x"], a["y"], a["z"]), (b["x"], b["y"], b["z"]))


def tetra(element, centre, bonds):
    """An atom at `centre` and its neighbours, one per (element, bond length) in `bonds`, in the four tetrahedral directions: two oxygens on
    1.45 angstrom bonds are 2.37 angstrom apart, so no two of them are taken for bonded atoms. The last direction points at the origin
    for a centre in the positive octant, so the last neighbour is the one that meets the receptor atom there."""
    s = 3 ** -0.5
    dirs = [(s, s, s), (s, -s, -s), (-s, s, -s), (-s, -s, s)]
    return [atom(element, *centre, name=f"{element}0")] + [
        atom(el, centre[0] + ln * d[0], centre[1] + ln * d[1], centre[2] + ln * d[2], name=f"{el}{k + 1}") for k, ((el, ln), d) in enumerate(zip(bonds, dirs))]


def hexagon(cx, cy, cz, r=1.4, elements="CCCCCC"):
    return [atom(el, cx + r * math.cos(k * math.pi / 3), cy + r * math.sin(k * math.pi / 3), cz, name=f"R{k}") for k, el in enumerate(elements)]


# ---- F279: a donor that coordinates a zinc is not a clash --------------------------------------------------------------------
ZINC = rec("Zn", "ZN", "ZN", resnum="301")


def test_f279_oxygens_at_the_coordination_distance_of_zinc_are_not_clashes():
    # a hydroxamate chelating with both oxygens: O1 2.05 angstrom from the zinc, O2 2.03 (the AD4Zn OA-Zn optimum is 2.1)
    lig = [atom("O", 2.05, name="O1"), atom("C", 2.7, 1.1, name="C1"), atom("N", 2.0, 2.2, name="N1"), atom("O", 0.35, 2.0, name="O2")]
    assert round(dist(lig[0], ZINC), 2) == 2.05 and round(dist(lig[3], ZINC), 2) == 2.03
    checks = poses.pose_plausibility_checks(lig, [ZINC], True)
    assert checks["intermolecular_clash_free"] is True and checks["intermolecular_clashes"] == 0 and checks["passed"] is True
    assert checks["min_inter_distance_A"] == 2.03
    typed = poses.typed_interactions([ZINC], lig)
    assert kinds(typed) == ["metal_coordination", "metal_coordination"]
    assert {i["ligand_atom"] for i in typed} == {"O1", "O2"} and {i["distance_A"] for i in typed} == {2.05, 2.03}
    assert all(i["resname"] == "ZN" and i["receptor_atom"] == "ZN" and i["angle_deg"] is None for i in typed)


def test_f279_a_donor_bound_to_a_metal_is_judged_by_the_radii_of_the_pair_not_by_a_flat_cut():
    # covalent radii: Zn 1.22, O 0.66, N 0.71, S 1.05; a donor closer than 0.9 of the sum clashes (O 1.69, N 1.74, S 2.04 angstrom),
    # one up to 1.3 of the sum is coordinated (O 2.44, N 2.51, S 2.95) and one beyond that is a contact, no more
    for element, too_close, bonded, apart in (("O", 1.6, 1.8, 2.6), ("N", 1.7, 1.9, 2.7), ("S", 2.0, 2.3, 3.1)):
        lig = lambda d: [atom(element, d, name="X1"), atom("C", d + 1.5, 1.0, name="C1")]          # noqa: E731
        assert kinds(poses.typed_interactions([ZINC], lig(too_close))) == ["steric_clash"], element
        assert kinds(poses.typed_interactions([ZINC], lig(bonded))) == ["metal_coordination"], element
        assert kinds(poses.typed_interactions([ZINC], lig(apart))) == [], element
        assert poses.pose_plausibility_checks(lig(too_close), [ZINC], True)["intermolecular_clash_free"] is False, element
        assert poses.pose_plausibility_checks(lig(bonded), [ZINC], True)["intermolecular_clash_free"] is True, element


def test_f279_an_atom_that_cannot_coordinate_a_metal_still_clashes_below_the_non_donor_limit():
    for d in (1.7, 2.5):                                                    # a carbon 2.5 angstrom from zinc is the AD4Zn artefact of the MMP-1 audit
        lig = [atom("C", d, name="C1"), atom("C", d + 1.5, 1.0, name="C2")]
        assert kinds(poses.typed_interactions([ZINC], lig)) == ["steric_clash"], d
        assert poses.pose_plausibility_checks(lig, [ZINC], True)["intermolecular_clash_free"] is False, d
    far = [atom("C", 2.85, name="C1"), atom("C", 4.3, 1.0, name="C2")]      # a carbon 2.82 A from the zinc is what the 966C crystal complex shows
    assert poses.pose_plausibility_checks(far, [ZINC], True)["intermolecular_clash_free"] is True


def test_f279_other_receptor_atoms_keep_the_flat_clash_cut():
    lig = [atom("O", 2.0, name="O1"), atom("C", 3.4, 1.0, name="C1")]
    hydroxyl = rec("O", "OG", "SER")                                                    # a hydroxyl is not a metal
    assert kinds(poses.typed_interactions([hydroxyl], lig)) == ["steric_clash"]
    assert poses.pose_plausibility_checks(lig, [hydroxyl], True)["intermolecular_clash_free"] is False
    # Beside a magnesium an oxygen at 2.0 A is coordination, not a clash (N035, tests/test_fx_w3_interactions.py: Mg-O is 2.0 to 2.1 A). What
    # this test says of the other atoms stays: a magnesium is not zinc, so a carbon is not judged by the 2.8 A rule but by the flat cut-off.
    magnesium, carbon = rec("Mg", "MG", "MG", resnum="400"), [atom("C", 2.0, name="C1"), atom("C", 3.4, 1.0, name="C2")]
    assert kinds(poses.typed_interactions([magnesium], carbon)) == ["steric_clash"]
    assert poses.pose_plausibility_checks(carbon, [magnesium], True)["intermolecular_clash_free"] is False
    assert kinds(poses.typed_interactions([magnesium], lig)) == ["metal_coordination"]


# ---- F279: a salt bridge needs a charged ligand group -------------------------------------------------------------------------
LYS_NZ = rec("N", "NZ", "LYS")
GLU_OE1 = rec("O", "OE1", "GLU")
ASP_OD1 = rec("O", "OD1", "ASP")
HIS_NE2 = rec("N", "NE2", "HIS")


def test_f279_neutral_groups_at_hydrogen_bond_distance_are_hydrogen_bonds_not_salt_bridges():
    carbonyl = [atom("O", 2.9, name="O"), atom("C", 4.1, 0.6, name="C"), atom("C", 5.3, 0.0, name="C2")]            # an amide C=O: one oxygen
    assert kinds(poses.typed_interactions([LYS_NZ], carbonyl)) == ["hbond"]
    amide_n = [atom("N", 2.9, name="N"), atom("C", 4.1, 0.6, name="C"), atom("O", 4.5, 1.8, name="O")]             # a neutral amide nitrogen
    for acid in (GLU_OE1, ASP_OD1):
        assert kinds(poses.typed_interactions([acid], amide_n)) == ["hbond"]
    hydroxyl = [atom("O", 2.9, name="OH"), atom("C", 4.2, 0.4, name="C")]                                            # an alcohol
    assert kinds(poses.typed_interactions([HIS_NE2], hydroxyl)) == ["hbond"]


def test_f279_a_carboxylate_next_to_a_lysine_is_a_salt_bridge():
    # R-C(=O)O-: a carbon bonded to two terminal oxygens and a carbon; O1 is 2.8 angstrom from the lysine nitrogen
    carboxylate = [atom("O", 2.8, name="O1"), atom("C", 3.6, 1.0, name="C1"), atom("O", 3.0, 2.2, name="O2"), atom("C", 5.0, 1.0, name="C2")]
    assert kinds(poses.typed_interactions([LYS_NZ], carboxylate)) == ["salt_bridge"]
    ester = [atom("O", 2.8, name="O1"), atom("C", 3.6, 1.0, name="C1"), atom("O", 3.0, 2.2, name="O2"), atom("C", 3.4, 3.5, name="C3"),
             atom("C", 5.0, 1.0, name="C2")]
    assert kinds(poses.typed_interactions([LYS_NZ], ester)) == ["hbond"]                  # an ester has an oxygen with two neighbours: neutral
    acid = carboxylate + [atom("H", 3.5, 2.9, name="HO2")]                                # O2 carries its hydrogen: the acid is neutral
    assert kinds(poses.typed_interactions([LYS_NZ], acid)) == ["hbond"]


def test_f279_a_sulfonate_and_a_phosphonate_are_anions_a_sulfonamide_is_not():
    centre = (3.6, 1.2, -0.5)
    sulfonate = tetra("S", centre, [("C", 1.8), ("O", 1.45), ("O", 1.45), ("O", 1.45)])
    assert 2.4 < min(dist(a, LYS_NZ) for a in sulfonate if a["element"] == "O") < 3.0          # one oxygen is where a salt bridge is looked for
    assert "salt_bridge" in kinds(poses.typed_interactions([LYS_NZ], sulfonate))             # (the close oxygen may be typed a hydrogen bond beside it)
    sulfonamide = tetra("S", centre, [("C", 1.78), ("O", 1.45), ("N", 1.65), ("O", 1.45)])
    assert kinds(poses.typed_interactions([LYS_NZ], sulfonamide)) == ["hbond"]               # two terminal oxygens: a sulfonamide, neutral
    phosphonate = tetra("P", centre, [("C", 1.8), ("O", 1.5), ("O", 1.5), ("O", 1.5)])
    assert "salt_bridge" in kinds(poses.typed_interactions([LYS_NZ], phosphonate))


def test_f279_an_ammonium_and_a_guanidinium_next_to_a_glutamate_are_salt_bridges_an_amine_is_not():
    # R-NH3+ : a nitrogen with a carbon and three hydrogens (four neighbours); as NH2 it has three
    ammonium = [atom("N", 2.9, name="N1"), atom("C", 4.3, 0.2, name="C1"),
                atom("H", 2.6, 0.9, name="H1"), atom("H", 2.6, -0.5, 0.8, name="H2"), atom("H", 2.6, -0.5, -0.8, name="H3")]
    assert kinds(poses.typed_interactions([GLU_OE1], ammonium)) == ["salt_bridge"]
    amine = ammonium[:4]
    assert kinds(poses.typed_interactions([GLU_OE1], amine)) == ["hbond"]
    # a guanidinium: a carbon with three nitrogens, each bearing a hydrogen
    guanidinium = [atom("N", 2.9, name="N1"), atom("C", 4.1, 0.3, name="C1"), atom("N", 4.5, 1.6, name="N2"), atom("N", 5.0, -0.6, name="N3"),
                   atom("H", 2.2, 0.9, name="H1"), atom("H", 3.9, 2.3, name="H2"), atom("H", 6.0, -0.4, name="H3")]
    assert kinds(poses.typed_interactions([GLU_OE1], guanidinium)) == ["salt_bridge"]
    pyrimidine_amine = [atom("N", 2.9, name="N1"), atom("C", 4.1, 0.3, name="C1"), atom("N", 4.5, 1.6, name="N2"), atom("N", 5.0, -0.6, name="N3"),
                        atom("H", 2.2, 0.9, name="H1")]                                         # an amino group on a pyrimidine: the ring nitrogens have no hydrogen
    assert kinds(poses.typed_interactions([GLU_OE1], pyrimidine_amine)) == ["hbond"]


# ---- F279: pi stacking needs an aromatic ligand ring --------------------------------------------------------------------------
def test_f279_an_aliphatic_chain_atom_is_not_pi_stacking_a_flat_ring_atom_is():
    phe_cz = rec("C", "CZ", "PHE")
    ring = hexagon(0.0, 0.0, 3.6)                                          # a flat benzene ring 3.6 angstrom above the phenylalanine atom
    assert "pi_stacking" in kinds(poses.typed_interactions([phe_cz], ring))
    chain = [atom("C", 0.0, 0.0, 3.6, name="C1"), atom("C", 1.5, 0.0, 4.1, name="C2"), atom("C", 3.0, 0.0, 3.6, name="C3")]   # a chain atom with two neighbours
    assert "pi_stacking" not in kinds(poses.typed_interactions([phe_cz], chain))
    # a chair cyclohexane is a ring but not a flat one (its atoms alternate 0.25 angstrom above and below the mean plane)
    chair = [atom("C", 1.5 * math.cos(k * math.pi / 3), 1.5 * math.sin(k * math.pi / 3), 3.6 + (0.25 if k % 2 else -0.25), name=f"R{k}") for k in range(6)]
    assert "pi_stacking" not in kinds(poses.typed_interactions([phe_cz], chair))


def test_f279_only_the_ring_of_a_side_chain_stacks_not_the_hydroxyl_of_tyrosine():
    ring = hexagon(0.0, 0.0, 3.6)
    assert "pi_stacking" not in kinds(poses.typed_interactions([rec("O", "OH", "TYR")], ring))
    assert "pi_stacking" in kinds(poses.typed_interactions([rec("C", "CE1", "TYR")], ring))


# ---- F094: the histidine names of Ligandry's own prepared receptors ------------------------------------------------------------
def test_f094_every_histidine_form_stacks_and_only_hip_is_a_cation():
    ring = hexagon(0.0, 0.0, 3.6)
    for form in ("HIS", "HID", "HIE", "HIP", "HSD", "HSE", "HSP"):
        assert "pi_stacking" in kinds(poses.typed_interactions([rec("C", "CG", form)], ring)), form
    carboxylate = [atom("O", 2.8, name="O1"), atom("C", 3.6, 1.0, name="C1"), atom("O", 3.0, 2.2, name="O2"), atom("C", 5.0, 1.0, name="C2")]
    for form, expected in (("HIP", ["salt_bridge"]), ("HSP", ["salt_bridge"]), ("HIS", ["hbond"]), ("HID", ["hbond"]), ("HIE", ["hbond"])):
        assert kinds(poses.typed_interactions([rec("N", "NE2", form)], carboxylate)) == expected, form


# ---- F095: hydrogens=0 strips the hydrogens of an SDF as it does of a PDB --------------------------------------------------------
def v2000(atoms, bonds, extra=""):
    """A V2000 record: atoms are (element, x, y, z), bonds (a, b, order) with 1-based atom numbers; `extra` are the lines before `M  END`."""
    lines = ["mol", "  fx", "", f"{len(atoms):3d}{len(bonds):3d}  0  0  0  0  0  0  0  0999 V2000"]
    lines += [f"{x:10.4f}{y:10.4f}{z:10.4f} {el:<3s} 0  0  0  0  0  0  0  0  0  0  0  0" for el, x, y, z in atoms]
    lines += [f"{a:3d}{b:3d}{o:3d}  0" for a, b, o in bonds]
    return "\n".join(lines + ([extra] if extra else []) + ["M  END", ">  <score>", "-7.5", "", "$$$$", ""])


def test_f095_an_sdf_without_hydrogens_has_no_h_atoms_no_bonds_to_them_and_the_same_charges():
    # H, C, O-, H: the hydrogens are atoms 1 and 4; C-O is the only bond that stays, and the oxygen is atom 3 before and 2 after
    sdf = v2000([("H", 0.0, 0.0, 0.0), ("C", 1.0, 0.0, 0.0), ("O", 2.2, 0.0, 0.0), ("H", 3.0, 0.5, 0.0)],
                [(1, 2, 1), (2, 3, 1), (3, 4, 1)], extra="M  CHG  1   3  -1")
    got = poses._strip_hydrogens(sdf, "sdf").split("\n")
    assert got[3].startswith("  2  1  0") and got[3].endswith("V2000")
    assert [line[31:34].strip() for line in got[4:6]] == ["C", "O"]
    assert got[6] == "  1  2  1  0"                                                   # the bond C-O, renumbered
    assert got[7] == "M  CHG  1   2  -1" and got[8] == "M  END"                    # the charge follows its oxygen
    assert got[9:12] == [">  <score>", "-7.5", ""] and got[12] == "$$$$"            # the data of the record is untouched
    assert "H" not in [line[31:34].strip() for line in got[4:6]]
    assert poses._strip_hydrogens(sdf, "sdf").count("$$$$") == 1
    assert poses._strip_hydrogens(sdf + sdf, "sdf").count("$$$$") == 2                # several records: each is stripped


def gnina_run(tmp_path):
    """A screen with one GNINA result made of the real nine-pose output of benznidazole (tests/data): the best Vina pose is the fourth."""
    import shutil
    from pathlib import Path
    from ligandry.api.runstate import store
    from ligandry.engines.base import JobSpec, Ligand
    from ligandry.engines.gnina import Gnina
    work = tmp_path / "work"
    work.mkdir()
    shutil.copy(Path(__file__).parent / "data" / "gnina_benznidazole_out.sdf.gz", work / "benznidazole.sdf.gz")
    result = Gnina().parse(JobSpec(receptor=Path("r.pdbqt"), ligand=Ligand("benznidazole"), workdir=work), "")
    st = store()
    rid = st.create_run("fx-b6", {"engines": [{"engine_id": "gnina"}], "receptor": "/x.pdbqt"})
    st.save_result(rid, result)
    st.set_status(rid, "done")
    return rid, result


@pytest.fixture
def api(tmp_path, monkeypatch):
    from ligandry.api.app import app
    from ligandry.api.session import make_client
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    yield make_client(app), tmp_path


def sdf_atoms_and_charges(text):
    """(elements in order, {atom number: charge}) of the first V2000 record of `text`."""
    import re
    lines = text.split("\n")
    n = int(lines[3][0:3])
    elements = [line[31:34].strip() for line in lines[4:4 + n]]
    charges = {}
    for line in lines:
        if line.startswith("M  CHG"):
            charges.update({int(a): int(v) for a, v in re.findall(r"(-?\d+)\s+(-?\d+)", line[6:].split(None, 1)[1])})
    return elements, charges


def test_f095_the_served_sdf_of_a_pose_honours_hydrogens_zero(api):
    c, tmp = api
    rid, _ = gnina_run(tmp)
    listing = c.get(f"/api/runs/{rid}/results/benznidazole/poses").json()["engines"]["gnina"]
    pose_id = listing["poses"][0]["pose_id"]
    with_h = c.get(f"/api/runs/{rid}/poses/{pose_id}?format=sdf").text
    without = c.get(f"/api/runs/{rid}/poses/{pose_id}?format=sdf&hydrogens=0").text
    elements, charges = sdf_atoms_and_charges(with_h)
    kept, kept_charges = sdf_atoms_and_charges(without)
    assert "H" in elements and "H" not in kept and len(kept) == len(elements) - elements.count("H")
    number = {}                                                                       # old atom number -> new, counted by hand over the heavy atoms
    for old, el in enumerate(elements, 1):
        if el != "H":
            number[old] = len(number) + 1
    assert kept_charges == {number[a]: q for a, q in charges.items()} and sorted(kept_charges.values()) == [-1, 1]
    assert [kept[n - 1] for n in kept_charges] == [elements[a - 1] for a in charges]          # each charge is still on the atom it was on


# ---- F321: the report reads what the validity worker writes ---------------------------------------------------------------------
def test_f321_a_metal_clash_cached_by_the_worker_is_read_back_with_its_distance_and_atoms(tmp_path):
    from ligandry import validity, validity_worker
    radii = {"C": 0.76, "Zn": 1.22}
    check = validity_worker.non_donor_metal_contact_check([("O", (2.0, 0.0, 0.0)), ("C", (2.42, 0.0, 0.0))], [("Zn", 0.0, 0.0, 0.0)], radii.get)
    assert check["state"] == "fail"                                                    # a carbon 2.42 A from the zinc, below the 2.8 A limit
    cache = {"schema": validity.SCHEMA, "poses": {"1": {"checks": {}, "added": {"non_donor_metal_contact": check}, "versions": {"posebusters": "0.3.1"}}}}
    path = validity._cache_file(tmp_path, "k1")
    path.parent.mkdir(parents=True)
    import json
    path.write_text(json.dumps(cache))
    got = validity.cached_metal_clashes(tmp_path, [{"ligand": "quercetin", "engine": "autodock-gpu", "key": "k1"}])
    assert got == [{"ligand": "quercetin", "engine": "autodock-gpu", "pose": "1", "closest_angstrom": 2.42, "cutoff_angstrom": 2.8,
                    "ligand_atom": "C", "ligand_atom_index": 1, "metal_atom": "Zn"}]


def test_f321_the_report_prints_the_atom_the_distance_and_the_metal(tmp_path, monkeypatch):
    import json
    from ligandry import report, validity, validity_worker
    from ligandry.results import ResultsTable
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path))
    run = {"id": "runmetal0001", "name": "Metal", "status": "done", "plan_hash": "p" * 64, "record_hash": "r" * 64, "meta": {},
           "config": {"engines": [{"engine_id": "autodock-gpu"}]}}
    table = ResultsTable(run, [{"ligand": "q", "engine": "autodock-gpu", "status": "done", "score": -7.5, "extras": {}, "meta": {}, "key": "mk1"}], (), {})
    check = validity_worker.non_donor_metal_contact_check([("C", (2.26, 0.0, 0.0))], [("Zn", 0.0, 0.0, 0.0)], {"C": 0.76, "Zn": 1.22}.get)
    path = validity._cache_file(tmp_path / "runs" / "runmetal0001", "mk1")
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"schema": validity.SCHEMA, "poses": {"1": {"checks": {}, "added": {"non_donor_metal_contact": check}}}}))
    html = report.render(run, {"status": "done", "summary": "", "funnel": {}, "banner": {}, "notices": []}, table)
    assert "q (autodock-gpu): C to Zn 2.26 Å (&lt; 2.8 Å)" in html


# ---- F088: the GNINA result names the pose its score belongs to ----------------------------------------------------------------------
def test_f088_a_gnina_result_says_which_pose_it_scored_and_every_view_agrees(api):
    c, tmp = api
    rid, result = gnina_run(tmp)
    # the nine Vina scores of the file are -5.2121, -5.46611, -5.81504, -7.37788, ...: the lowest is the fourth, GNINA's own favourite is the first
    assert result.score == -7.37788 and result.extras["_details"] == {"best_run": 4}
    cell = c.get(f"/api/runs/{rid}/results?limit=5").json()["rows"][0]["engines"]["gnina"]
    assert cell["best_pose_id"].endswith("-4")
    listing = c.get(f"/api/runs/{rid}/results/benznidazole/poses").json()["engines"]["gnina"]
    assert listing["best_pose_id"] == cell["best_pose_id"] and listing["engine_top_pose_id"].endswith("-1")
    assert c.get(f"/api/runs/{rid}/results/benznidazole").json()["engines"]["gnina"]["pose_id"] == cell["best_pose_id"]


# ---- F099: listing the poses of a molecule is not a quadratic search -------------------------------------------------------------------
def brute_force_checks(lig, rec):
    """The intermolecular part of the plausibility checks written out by the rules, over every pair: (clashes, closest distance)."""
    clashes, closest = 0, None
    zn_donors = {"N", "O", "S", "Se", "P", "As", "F", "Cl", "Br", "I"}
    radii = {"N": 0.71, "O": 0.66, "S": 1.05, "Zn": 1.22}
    for r in rec:
        for l in lig:
            d = math.dist((r["x"], r["y"], r["z"]), (l["x"], l["y"], l["z"]))
            closest = d if closest is None else min(closest, d)
            if r["element"] == "Zn":
                if l["element"] in zn_donors:
                    clashes += d < 0.9 * (radii[l["element"]] + radii["Zn"])
                else:
                    clashes += d < 2.8
            else:
                clashes += d < 2.1
    return clashes, closest


def test_f099_the_receptor_grid_finds_the_same_clashes_and_closest_distance_as_looking_at_every_pair():
    import random
    rng = random.Random(7)
    for trial in range(40):
        rec = [atom(rng.choice("CCCNOOS"), rng.uniform(-12, 12), rng.uniform(-12, 12), rng.uniform(-12, 12), name=f"A{i}") for i in range(300)]
        rec += [atom("Zn", rng.uniform(-3, 3), rng.uniform(-3, 3), rng.uniform(-3, 3), name="ZN", resname="ZN") for _ in range(trial % 2)]
        centre = [rng.uniform(-14, 14) for _ in range(3)] if trial % 5 == 0 else [rng.uniform(-3, 3) for _ in range(3)]       # some ligands far from everything
        lig = [atom(rng.choice("CCNOS"), centre[0] + rng.uniform(-3, 3), centre[1] + rng.uniform(-3, 3), centre[2] + rng.uniform(-3, 3), name=f"L{i}")
               for i in range(12)]
        want_clashes, want_closest = brute_force_checks(lig, rec)
        got = poses.pose_plausibility_checks(lig, rec, True)
        assert got["intermolecular_clashes"] == want_clashes, trial
        assert got["min_inter_distance_A"] == round(want_closest, 2), trial
        grid = poses._ReceptorGrid(rec)
        assert poses.pose_plausibility_checks(lig, rec, True, receptor_grid=grid) == got                 # a grid built once for every pose gives the same answers


def test_f099_all_the_poses_of_a_dlg_come_from_one_read_of_the_file(tmp_path, monkeypatch):
    import gzip
    from pathlib import Path
    from ligandry import dlg as dlg_module
    data = Path(__file__).parent / "data" / "dlg" / "benznidazole_v16.dlg.gz"
    path = tmp_path / "benznidazole.dlg"
    path.write_text(gzip.open(data, "rt").read())
    row = {"engine": "autodock-gpu", "ligand": "benznidazole", "key": "0123456789abcdef", "status": "done", "pose_path": str(path), "extras": {}, "meta": {}}
    reads = []
    original_read, original_text = dlg_module._read, poses._read_text

    def counting_read(source):
        reads.append(str(source))
        return original_read(source)

    def counting_text(p):
        reads.append(str(p))
        return original_text(p)
    monkeypatch.setattr(dlg_module, "_read", counting_read)
    monkeypatch.setattr(poses, "_read_text", counting_text)
    doc = poses.pose_list_doc("runid", [row])
    listed = doc["engines"]["autodock-gpu"]["poses"]
    assert len(listed) == 5 and all(p["atoms"] and p["checks"]["intermolecular_clash_free"] is None for p in listed)     # five runs with their atoms; no receptor to clash with
    assert len([r for r in reads if r.endswith(".dlg")]) <= 2, reads                                # one parse of the header and tables, one pass over the poses
    # a pose served on its own after that is not another pass either, and it is the pose of its run
    import re
    before = len(reads)
    assert re.match(r"MODEL\s+3\b", poses.adg_pose_pdbqt(row, 3)) and len(reads) == before

