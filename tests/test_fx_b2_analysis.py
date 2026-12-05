"""B2 regression tests: the analysis of a large structure (F030, the part that made an upload take half a minute).

The distance of every water to the protein was a scan of every water against every polymer atom (1,800 waters of a 74,700-atom
file: 21 s of pure Python). It is a cell list now; these tests check it gives the distances the scan gave."""

from __future__ import annotations

import math
import random
from typing import List

from ligandry.prep import receptor_analysis as ra


def _brute(points, atoms) -> List[float]:
    return [min(math.dist(p, (a.x, a.y, a.z)) for a in atoms) for p in points]


def _atoms(n: int, seed: int, spread: float = 60.0) -> List[ra.Atom]:
    rng = random.Random(seed)
    return [ra.Atom("ATOM", i, "CA", "", "ALA", "A", i, "", rng.uniform(0, spread), rng.uniform(0, spread), rng.uniform(0, spread),
                    1.0, "C", 1) for i in range(n)]


def test_the_cell_list_gives_the_distance_of_the_brute_force_scan():
    atoms = _atoms(1500, seed=1)
    rng = random.Random(2)
    points = [(rng.uniform(-30, 90), rng.uniform(-30, 90), rng.uniform(-30, 90)) for _ in range(300)]    # inside, beside and far from the protein
    got = ra.nearest_distances(points, atoms)
    want = _brute(points, atoms)
    assert all(g is not None and abs(g - w) < 1e-9 for g, w in zip(got, want))
    far = ra.nearest_distances([(1000.0, 1000.0, 1000.0), (-500.0, 20.0, 20.0)], atoms)                    # a point nothing is near still finds its nearest
    assert all(abs(g - w) < 1e-6 for g, w in zip(far, _brute([(1000.0, 1000.0, 1000.0), (-500.0, 20.0, 20.0)], atoms)))


def test_no_atoms_and_no_points():
    assert ra.nearest_distances([(0.0, 0.0, 0.0)], []) == [None]
    assert ra.nearest_distances([], _atoms(3, seed=3)) == []


def test_negative_coordinates_and_cell_borders():
    atoms = [ra.Atom("ATOM", i, "CA", "", "ALA", "A", i, "", x, 0.0, 0.0, 1.0, "C", 1) for i, x in enumerate([-8.0, -4.0, 0.0, 4.0, 8.0])]
    pts = [(-4.0, 0.0, 0.0), (3.999999, 0.0, 0.0), (-0.0000001, 1.0, 0.0), (11.5, 0.0, 0.0)]
    got = ra.nearest_distances(pts, atoms)
    want = [min(math.dist(p, (a.x, a.y, a.z)) for a in atoms) for p in pts]
    assert all(abs(g - w) < 1e-9 for g, w in zip(got, want))


def test_a_large_water_shell_is_analysed_with_the_same_numbers_as_the_scan():
    """The distance each water reports (`polymer_distance_A`) and the 120 nearest it lists are what the scan gave."""
    atoms = _atoms(2500, seed=4, spread=50.0)
    waters = [ra.Atom("HETATM", 5000 + i, "O", "", "HOH", "A", 5000 + i, "", 50.0 + (i % 40), (i // 40) * 1.7, (i % 7) * 3.1, 1.0, "O", 1)
              for i in range(400)]
    doc = ra.analyse_atoms(atoms + waters, {}, 1)
    listed = doc["waters"]["instances"]
    assert doc["waters"]["count"] == 400 and doc["waters"]["instances_total"] == 400 and doc["waters"]["instances_truncated"] is True
    assert len(listed) == 120 and [w["polymer_distance_A"] for w in listed] == sorted(w["polymer_distance_A"] for w in listed)
    centroid = {w["id"]: w["centroid"] for w in listed}
    for w in listed:
        assert w["polymer_distance_A"] == round(min(math.dist(centroid[w["id"]], (a.x, a.y, a.z)) for a in atoms), 2)
