"""The engine's own record of which bonds turn, read from a PDBQT, for tests that hold a structural match to it."""

import re


def engine_free_bonds(pdbqt: str) -> set:
    """The bonds a prepared or docked PDBQT turns (its BRANCH lines), as pairs of atom positions in the pose SDF the pose worker
    rebuilds from it: each BRANCH serial goes through `REMARK SMILES IDX` (pairs of template atom number and serial)."""
    where = {}
    for line in pdbqt.splitlines():
        if line.startswith("REMARK SMILES IDX"):
            numbers = [int(x) for x in line.split()[3:]]
            where.update({serial: smiles - 1 for smiles, serial in zip(numbers[0::2], numbers[1::2])})
    bonds = set()
    for line in pdbqt.splitlines():
        found = re.match(r"BRANCH\s+(\d+)\s+(\d+)", line)
        if found and int(found.group(1)) in where and int(found.group(2)) in where:
            bonds.add(tuple(sorted((where[int(found.group(1))], where[int(found.group(2))]))))
    return bonds
