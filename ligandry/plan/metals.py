"""A kept zinc that an engine would score as a plain ion.

AutoDock4's scoring function, the one AutoDock-GPU uses, has no term for how a metal is coordinated: a zinc kept in the receptor is a
charged sphere. AutoDock4Zn (Santos-Martins, Forli, Ramos and Olson, J. Chem. Inf. Model. 2014, 54, 2371) adds the missing physics
with TZ pseudo-atoms on the zinc, its own parameter file and its own maps. Ligandry's receptor preparation builds none of them, so a
screen that keeps a catalytic zinc and docks it with AutoDock-GPU scores the zinc as a plain ion unless the person supplies a receptor
with TZ atoms and the matching maps (which the Plan already asks for: `E_ZINC_MAPS_REQUIRED`).

Measured on flavonoids docked into MMP-1 (Ligandry audit, 26 November 2026): with the plain ion, 8 of 13 top poses had an oxygen 1.80 to
2.05 Å from the catalytic zinc. In the study that used the AutoDock4Zn model, an oxygen came within 2.5 Å of the zinc in 3 to 6 of 48 top
poses of quercetin protomers; the molecules differ, so the two counts are indicative, not a controlled comparison. A carbon atom 2.0 to
2.8 Å from the zinc is hardly penalised (Zn: Rii 1.48 Å, epsilon 0.55 kcal/mol in AD4.1_bound.dat).

This module only finds the zinc a ligand can reach. What to do about it is a Decision (`decisions.metal_model`), answered by the person
and sealed in the Plan; nothing here changes a score.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Optional, Sequence, Tuple

from ..engines.base import Box
from ..prep.grid import pdbqt_atom_positions

Point = Tuple[float, float, float]

# A ligand atom inside the box can sit in a metal's first coordination shell (about 2.0 to 2.5 Å) when the metal is no more than this far
# outside the box. Farther away the metal is only a distant charge, which AutoDock4 treats like any other ion.
COORDINATION_REACH = 3.0


@dataclass(frozen=True)
class ZincExposure:
    positions: Tuple[Point, ...]            # the zinc ions a ligand atom can reach
    has_tz: bool                            # the receptor carries AutoDock4Zn pseudo-atoms
    source: str                             # "prepared_pdbqt" (what the engine will read) or "analysis" (the target as analysed, before preparation)


def within_reach(point: Point, box: Box, reach: float = COORDINATION_REACH) -> bool:
    """True when `point` lies in the box or no further than `reach` outside it (axis-aligned box, edges as given)."""
    return all(abs(p - c) <= s / 2.0 + reach for p, c, s in zip(point, box.center, box.size))


def _ion_positions(ions: Sequence[Dict[str, Any]]) -> Tuple[Point, ...]:
    """Zinc positions from the target's analysis (`analysis["ions"]`: one document per residue name and chain)."""
    out = []
    for ion in ions:
        if str(ion.get("resname", "")).upper() != "ZN" and str(ion.get("element", "")).upper() != "ZN":
            continue
        centroids = [i.get("centroid") for i in ion.get("instances") or []] or [ion.get("centroid")]
        out.extend(tuple(float(v) for v in c) for c in centroids if c and len(c) == 3)
    return tuple(out)             # type: ignore[arg-type]


def zinc_exposure(box: Box, pdbqt: Optional[Path] = None, ions: Sequence[Dict[str, Any]] = (), choices: Optional[Dict[str, str]] = None,
                  reach: float = COORDINATION_REACH) -> Optional[ZincExposure]:
    """The zinc ions within reach of `box`, or None when there is none.

    The prepared PDBQT is read when there is one, because it is exactly what the engine scores. Before the protein is prepared the
    target's analysis stands in, honouring the person's keep or remove choice for zinc (`choices`, upper-case residue names; a group
    with no choice is kept, as the cleaning does).
    """
    if pdbqt is not None and Path(pdbqt).is_file():
        atoms = pdbqt_atom_positions(Path(pdbqt), ("Zn", "TZ"))
        zinc = tuple(p for t, p in atoms if t.upper() == "ZN")
        has_tz, source = any(t.upper() == "TZ" for t, _ in atoms), "prepared_pdbqt"
    else:
        zinc = _ion_positions(ions) if (choices or {}).get("ZN") != "remove" else ()
        has_tz, source = False, "analysis"             # native preparation never makes TZ atoms
    near = tuple(p for p in zinc if within_reach(p, box, reach))
    return ZincExposure(near, has_tz, source) if near else None
