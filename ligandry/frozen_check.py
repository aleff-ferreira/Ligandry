"""The measured check that frozen bonds stayed frozen (UX_SPEC 5.10, rule I11; API_CONTRACT 9.2 `frozen_check`).

The audit declares which bonds an engine may turn (free) and which it must hold (frozen). The audit is a plan; this is the
measurement: the dihedral angle around every declared bond is read on the molecule the engine was handed and on the pose it
returned, and a frozen bond that changed by more than the tolerance is reported, with the number.

Why a dihedral, and why it is well defined. For a bond b-c, take a neighbour x of b and a neighbour y of c (heavy atoms only) and
read the angle between the planes x-b-c and b-c-y. When b-c is frozen, x, b, c and y either sit in one rigid piece of the molecule
(they move together, the angle cannot change) or x-b (or c-y) is itself a bond the engine may turn: x then lies on that bond's axis
and a rotation about it does not move it, so the angle is still unchanged. Rotations about any other bond move x, b, c and y
together. So for a frozen bond, every such angle is invariant under everything an engine is allowed to do, and any change is the
engine breaking the plan (or a file that is not what it was said to be). A free bond is read the same way: its change is what the
engine did with it.

The argument needs the bonds x-b and c-y to be bonds the audit says are frozen or free. A neighbour across any other bond is not used:
a bond the preparation cut to open a macrocycle joins two atoms the torsion tree does not hold together (they can move apart), and a
bond the audit could not give a role (an identical twin has another one) is of unknown kind, so no angle is read through either.

The molecule the engine was handed is the prepared PDBQT; the atoms of the two files are tied by the engine's own record, never
by a guess: AutoDock-GPU and AutoDock Vina 1.2.7 write the atoms of the file they were given in its order and keep its `REMARK` lines
(both checked on real output), and the pose SDF is made from the PDBQT through `REMARK SMILES IDX`; Vina-GPU, the engine Ligandry
drives, is taken the same way and has never run on this host (no OpenCL), so that is unverified for it; GNINA, given the PDBQT, writes
the PDBQT's atoms in its order (checked on real output). Nothing here needs a chemistry toolkit.
"""

from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from . import atom_map

Vec = Tuple[float, float, float]

# Angle, in degrees, a frozen bond may change by before the pose is reported (UX_SPEC I11). The coordinates a PDBQT carries have
# three decimals, which is worth about a tenth of a degree on a bond; a movement a hundred times that is not rounding.
TOLERANCE_DEG = 1.0

# Why a pose could not be measured at all: its file is not an SDF with atoms and bonds. The sentence is the catalogue's
# `results.frozen_check.no_pose_graph.text`; the code is named here once so the places that read it agree.
NO_POSE_GRAPH = "NO_POSE_GRAPH"

# AutoDock atom type -> element where the first letter is not the element: aromatic carbon, the acceptor and polar-hydrogen types, the
# macrocycle glue types (`CG0`, `G0`, ... : a carbon bonded to a glue pseudo-atom, and the pseudo-atom) and the two-letter types. Any other
# type is its first letter. The type column is read whole (three characters for `CG0`): reading two of them made the carbon of a
# macrocycle's cut bond a "Cg", and a real AutoDock Vina run of muscone was refused as untied for it.
AD_ELEMENT = {"A": "C", "HD": "H", "HS": "H", "NA": "N", "NS": "N", "OA": "O", "OS": "O", "SA": "S",
              "CG0": "C", "G0": "C", "CG1": "C", "G1": "C", "Cl": "Cl", "CL": "Cl", "Br": "Br", "BR": "Br",
              "Mg": "Mg", "MG": "Mg", "Mn": "Mn", "MN": "Mn", "Fe": "Fe", "FE": "Fe", "Zn": "Zn", "ZN": "Zn",
              "Ca": "Ca", "CA": "Ca"}


# ---- geometry ----------------------------------------------------------------------------------------------------
def _sub(a: Vec, b: Vec) -> Vec:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _dot(a: Vec, b: Vec) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _cross(a: Vec, b: Vec) -> Vec:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def dihedral(p0: Vec, p1: Vec, p2: Vec, p3: Vec) -> Optional[float]:
    """The dihedral angle of four points in degrees, in (-180, 180], or None when three of them lie on a line."""
    b0, b1, b2 = _sub(p0, p1), _sub(p2, p1), _sub(p3, p2)
    length = math.sqrt(_dot(b1, b1))
    if length < 1e-9:
        return None
    b1 = (b1[0] / length, b1[1] / length, b1[2] / length)
    v = _sub(b0, tuple(_dot(b0, b1) * c for c in b1))                              # type: ignore[arg-type]
    w = _sub(b2, tuple(_dot(b2, b1) * c for c in b1))                              # type: ignore[arg-type]
    if _dot(v, v) < 1e-12 or _dot(w, w) < 1e-12:
        return None
    return math.degrees(math.atan2(_dot(_cross(b1, v), w), _dot(v, w)))


def angular_difference(a: float, b: float) -> float:
    """The smaller angle between two angles in degrees, in [0, 180]."""
    return abs((a - b + 180.0) % 360.0 - 180.0)


# ---- the prepared PDBQT ------------------------------------------------------------------------------------------
def pdbqt_atoms(text: str) -> List[Tuple[int, str, Vec]]:
    """(serial, element, xyz) of every atom of the first model of a PDBQT, in file order."""
    atoms: List[Tuple[int, str, Vec]] = []
    for line in text.splitlines():
        if line.startswith("ENDMDL"):
            break
        if not line.startswith(("ATOM", "HETATM")):
            continue
        try:
            serial = int(line[6:11])
            xyz = (float(line[30:38]), float(line[38:46]), float(line[46:54]))
        except ValueError:
            continue
        kind = line[77:].strip() or line[12:16].strip()
        atoms.append((serial, AD_ELEMENT.get(kind, kind[:1].upper()), xyz))
    return atoms


def smiles_index(text: str) -> Dict[int, int]:
    """PDBQT serial -> 0-based atom position in the pose SDF, from the `REMARK SMILES IDX` lines Meeko wrote (pairs of the template
    SMILES atom number and the PDBQT serial). The heavy atoms of the template come first in the SDF, so this is the engine's own
    tie between the file it read and the file the viewer shows."""
    where: Dict[int, int] = {}
    for line in text.splitlines():
        if line.startswith("REMARK SMILES IDX"):
            numbers = [int(x) for x in re.findall(r"\d+", line[len("REMARK SMILES IDX"):])]
            where.update({serial: smiles - 1 for smiles, serial in zip(numbers[0::2], numbers[1::2])})
    return where


def input_coordinates(pdbqt: str, via: str, elements: Sequence[str]) -> Optional[Dict[int, Vec]]:
    """The prepared molecule's coordinates keyed by the position of each atom in the pose SDF, or None when the tie cannot be made.

    `via` is how the two files are tied: `template` (AutoDock-GPU, Vina: the SDF follows the template SMILES, so each serial goes
    through `REMARK SMILES IDX`) or `order` (GNINA given the PDBQT: the SDF follows the PDBQT, serial n is atom n - 1).
    `elements` are the pose SDF's, in its order. The tie is never trusted blind: every tied atom must be the same element in the
    two files, and `order` needs the same number of atoms, so a file that is not the one the pose was made from measures nothing
    instead of reporting a bond that "moved"."""
    parsed = pdbqt_atoms(pdbqt)
    same = lambda a, b: a.capitalize() == b.capitalize()                      # noqa: E731
    if via == "order":
        if len(parsed) != len(elements) or any(not same(e, elements[i]) for i, (_, e, _) in enumerate(parsed)):
            return None
        return {i: xyz for i, (_, _, xyz) in enumerate(parsed)}
    where = smiles_index(pdbqt)
    out: Dict[int, Vec] = {}
    for serial, element, xyz in parsed:
        if serial not in where:
            continue
        position = where[serial]
        if not 0 <= position < len(elements) or not same(element, elements[position]):
            return None
        out[position] = xyz
    return out or None


# ---- the measurement ---------------------------------------------------------------------------------------------
def _neighbours(pairs: Sequence[Tuple[int, int]], heavy: Sequence[bool]) -> Dict[int, List[int]]:
    out: Dict[int, List[int]] = {}
    for a, b in pairs:
        if heavy[a] and heavy[b]:
            out.setdefault(a, []).append(b)
            out.setdefault(b, []).append(a)
    return out


def bond_change(before: Mapping[int, Vec], after: Sequence[Vec], neighbours: Mapping[int, Sequence[int]], a: int, b: int) -> Optional[float]:
    """The largest change, in degrees, of the dihedral around bond a-b over every pair of heavy neighbours (x of a, y of b), or None
    when no angle can be read (a terminal atom on one side, a missing atom, three points on a line)."""
    worst: Optional[float] = None
    for x in neighbours.get(a, ()):
        if x == b:
            continue
        for y in neighbours.get(b, ()):
            if y == a or y == x:
                continue
            if any(i not in before for i in (x, a, b, y)):
                continue
            was = dihedral(before[x], before[a], before[b], before[y])
            now = dihedral(after[x], after[a], after[b], after[y])
            if was is None or now is None:
                continue
            change = angular_difference(was, now)
            worst = change if worst is None else max(worst, change)
    return worst


def measure(prepared: Mapping[int, Vec], pose_sdf: str, bonds: Sequence[Mapping[str, Any]], tolerance: float = TOLERANCE_DEG) -> Dict[str, Any]:
    """Hold a pose to the audit's plan. `prepared` is the molecule the engine was handed (coordinates by pose-SDF atom position),
    `pose_sdf` the pose, `bonds` the bonds whose role is determinate (`atom_map.match_roles(...)["every"]`).

    Answers `{"state": "verified" | "violated" | "not_measured", "tolerance_deg", "checked", "max_change_deg", "worst", "free": {...},
    "rows": [{a, b, declared, reason, dihedral_change_deg}]}`: `rows` has a row per measured free or frozen bond (`dihedral_change_deg` of the
    contract), `checked` counts the frozen bonds measured, `worst` is the frozen bond that changed most."""
    molecule = atom_map.sdf_molecule(pose_sdf)
    coordinates = atom_map.sdf_coordinates(pose_sdf)
    if molecule is None or coordinates is None:
        return {"state": "not_measured", "code": NO_POSE_GRAPH, "tolerance_deg": tolerance, "checked": 0, "rows": []}
    elements, pairs = molecule
    heavy = [e.capitalize() not in ("H", "D", "T") for e in elements]
    held = {(min(int(b["a"]), int(b["b"])), max(int(b["a"]), int(b["b"]))) for b in bonds if b.get("state") in ("free", "frozen")}
    neighbours = _neighbours([(a, b) for a, b in pairs if (min(a, b), max(a, b)) in held], heavy)       # never through a cut or role-less bond
    rows: List[Dict[str, Any]] = []
    for bond in bonds:
        declared = bond.get("state")
        if declared not in ("free", "frozen"):
            continue
        change = bond_change(prepared, coordinates, neighbours, int(bond["a"]), int(bond["b"]))
        if change is None:
            continue
        rows.append({"a": int(bond["a"]), "b": int(bond["b"]), "declared": declared, "reason": bond.get("reason"), "dihedral_change_deg": round(change, 2)})
    frozen = [r for r in rows if r["declared"] == "frozen"]
    free = [r for r in rows if r["declared"] == "free"]
    worst = max(frozen, key=lambda r: r["dihedral_change_deg"]) if frozen else None
    if not frozen:
        state = "not_measured"                                       # nothing frozen could be read: nothing was verified, and it says so
    else:
        state = "violated" if worst["dihedral_change_deg"] > tolerance else "verified"
    return {
        "state": state, "tolerance_deg": tolerance, "checked": len(frozen),
        "max_change_deg": worst["dihedral_change_deg"] if worst else None,
        "worst": {k: worst[k] for k in ("a", "b", "reason", "dihedral_change_deg")} if worst else None,
        "moved_frozen": sum(1 for r in frozen if r["dihedral_change_deg"] > tolerance),
        "free": {"checked": len(free), "turned": sum(1 for r in free if r["dihedral_change_deg"] > tolerance),
                 "max_change_deg": max((r["dihedral_change_deg"] for r in free), default=None)},
        "rows": sorted(rows, key=lambda r: (r["a"], r["b"])),
    }
