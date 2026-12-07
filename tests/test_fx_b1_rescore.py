"""Cluster B1 regression tests: what a rescored pose says about the waters around it (F009)."""

from __future__ import annotations

from ligandry.rescore import compute_water_contacts


def _sdf(*atoms):
    lines = ["pose", "  Ligandry 3D", "", f"{len(atoms):3d}  0  0  0  0  0  0  0  0  0999 V2000"]
    for element, x in atoms:
        lines.append(f"{x:10.4f}{0.0:10.4f}{0.0:10.4f} {element:<3} 0  0  0  0  0  0  0  0  0  0  0  0")
    return "\n".join(lines + ["M  END", "$$$$", ""])


def _waters(*positions):
    return "".join(f"HETATM{i + 1:5d}  O   HOH A{70 + i:4d}    {x:8.3f}   0.000   0.000  1.00 15.00           O\n"
                   for i, x in enumerate(positions)) + "END\n"


def test_a_water_next_to_carbon_is_not_an_h_bond_candidate():
    carbon_only = _sdf(("C", 0.0), ("C", 1.5))
    near_carbon = compute_water_contacts(carbon_only, _waters(4.8))                   # 3.3 A from the nearest carbon
    assert near_carbon["water_count"] == 1 and near_carbon["hbond_candidate_count"] == 0
    assert near_carbon["clash_count"] == 0


def test_a_water_within_reach_of_a_nitrogen_or_oxygen_is_an_h_bond_candidate():
    assert compute_water_contacts(_sdf(("C", 0.0), ("N", 1.5)), _waters(4.5))["hbond_candidate_count"] == 1     # 3.0 A from N
    assert compute_water_contacts(_sdf(("C", 0.0), ("O", 1.5)), _waters(4.5))["hbond_candidate_count"] == 1     # 3.0 A from O
    assert compute_water_contacts(_sdf(("C", 0.0), ("N", 1.5)), _waters(-3.4))["hbond_candidate_count"] == 0    # 3.4 A from C, 4.9 A from N
    assert compute_water_contacts(_sdf(("N", 0.0), ("C", 5.0)), _waters(2.0))["hbond_candidate_count"] == 0     # 2.0 A: too close to be an H bond


def test_the_clash_count_counts_waters_not_atom_pairs():
    ligand = _sdf(("C", 0.0), ("C", 1.5))
    one_water_on_two_atoms = compute_water_contacts(ligand, _waters(0.75))            # 0.75 A from both atoms
    assert one_water_on_two_atoms["water_count"] == 1 and one_water_on_two_atoms["clash_count"] == 1
    two_waters = compute_water_contacts(ligand, _waters(0.75, 0.8))
    assert two_waters["water_count"] == 2 and two_waters["clash_count"] == 2


def test_a_water_squeezed_against_carbon_clashes_but_one_at_hydrogen_bond_range_of_oxygen_does_not():
    assert compute_water_contacts(_sdf(("C", 0.0)), _waters(2.6))["clash_count"] == 1         # carbon at 2.6 A: inside the van der Waals sum
    assert compute_water_contacts(_sdf(("C", 0.0)), _waters(3.0))["clash_count"] == 0
    assert compute_water_contacts(_sdf(("O", 0.0)), _waters(2.7))["clash_count"] == 0         # a hydrogen bond, not a clash
    assert compute_water_contacts(_sdf(("O", 0.0)), _waters(2.3))["clash_count"] == 1         # closer than any hydrogen bond


def test_the_answer_says_which_rule_it_applied():
    doc = compute_water_contacts(_sdf(("O", 0.0)), _waters(2.7))
    assert doc["hbond_window_A"] == [2.4, 3.5] and doc["hbond_elements"] == ["N", "O"] and doc["clash_cutoff_A"] == 2.4
    assert doc["clash_overlap_A"] == 0.4
    assert compute_water_contacts(_sdf(("O", 0.0)), "END\n")["hbond_elements"] == ["N", "O"]   # also when there is no water
