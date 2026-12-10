"""Pinned teaching screen. Coordinates are from the 1STP biological tetramer."""

from math import dist

SOURCE_URL = "https://files.rcsb.org/download/1STP.pdb1.gz"
SOURCE_SHA256 = "892478b3fbec8bb38fe9a2c5de12ad2b923b42327a43b61d2884d6c3fc59f3f9"
MOLECULES = {
    "biotin": ("D-biotina", "O=C([O-])CCCC[C@@H]1SC[C@@H]2NC(=O)N[C@H]12"),
    "caffeine": ("Cafeína", "Cn1c(=O)c2c(ncn2C)n(C)c1=O"),
    "nicotinamide": ("Nicotinamida", "NC(=O)c1cccnc1"),
}
BOX_EDGE = 20.25
RUNS = 10
EVALUATIONS = 250_000
# One fixed map set also bounds the grid cache for tester-supplied molecules.
MAP_TYPES = ("A", "C", "HD", "N", "NA", "OA", "F", "P", "S", "SA", "Cl", "Br", "I")
RADII = {"C": 0.76, "N": 0.71, "O": 0.66, "S": 1.05, "P": 1.07, "F": 0.57, "Cl": 1.02, "Br": 1.2, "I": 1.39}


def atom(line, pdbqt=False):
    if pdbqt:
        kind = line.split()[-1]
        element = {"A": "C", "NA": "N", "OA": "O", "SA": "S", "HD": "H"}.get(kind, kind)
    else:
        element = line[76:78].strip().capitalize()
    return [round(float(line[i : i + 8]), 3) for i in (30, 38, 46)] + [element]


def structure(atoms):
    """Heavy-atom coordinates in Å and inferred covalent bonds for the small viewer."""
    atoms = [a for a in atoms if a[3] in RADII]
    bonds = [
        [i, j]
        for i, a in enumerate(atoms)
        for j, b in enumerate(atoms[:i])
        if 0.6 < dist(a[:3], b[:3]) <= RADII[a[3]] + RADII[b[3]] + 0.40
    ]
    return {"atoms": atoms, "bonds": bonds}
