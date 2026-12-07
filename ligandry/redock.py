"""What a cognate re-docking says: the top-ranked pose and the best-sampled pose side by side, and whether the metal is coordinated.

The trust check of `POST /api/receptors/{id}/redock` docks the reference molecule back into its own structure and holds the result to the
2.0 A standard (symmetry-corrected heavy-atom RMSD to the experimental pose). One number hides two different questions:

- **top-ranked recovery**: is the pose the engine ranks first within the gate (scoring and sampling both worked);
- **best-sampled recovery**: is any pose of the pool within it, and how many (sampling worked; if the top-ranked pose fails, the score did not
  pick it).

When the structure holds a metal that the reference itself coordinates, a pose has to reproduce that too: two oxygens within 2.6 A of the metal
(a monodentate reference is held to one). A hydroxamate that sits 4 to 5 A from the zinc has not recovered the experimental pose, whatever its
RMSD, and with AutoDock4Zn maps the usual reason is the NA-TZ artefact (ligandry/natz.py): a nitrogen typed NA on the TZ pseudo-atom, rewarded far
more than the oxygens that would coordinate the zinc. The assessment names that cause when the numbers show it, and no other cause it cannot show.
"""

from __future__ import annotations

from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from . import natz

GATE_A = 2.0                                  # the redocking standard: a pose within 2.0 A of the experimental one has recovered it
Point = Tuple[float, float, float]
CAUSES = ("na_tz_capture", "no_metal_coordination", "scoring", "sampling")


def _rmsd(docked: Sequence[Dict[str, Any]], reference: Sequence[Dict[str, Any]]) -> Optional[float]:
    from .poses import heavy_rmsd, symmetry_rmsd
    value = symmetry_rmsd(docked, reference)
    return value if value is not None else heavy_rmsd(docked, reference)


def _point(atom: Mapping[str, Any]) -> Point:
    return (float(atom["x"]), float(atom["y"]), float(atom["z"]))


def _oxygens(atoms: Sequence[Mapping[str, Any]]) -> List[Point]:
    return [_point(a) for a in atoms if a.get("element") == "O"]


def assess(reference: Sequence[Dict[str, Any]], poses: Mapping[int, Sequence[Dict[str, Any]]], top: int, energies: Mapping[int, float],
           metals: Sequence[Point] = (), readings: Optional[Mapping[int, natz.PoseReading]] = None, gate: float = GATE_A, tz_atoms: int = 0,
           rmsd: Optional[Callable[[Sequence[Dict[str, Any]], Sequence[Dict[str, Any]]], Optional[float]]] = None) -> Dict[str, Any]:
    """The two recoveries, the metal criterion and the NA-TZ reading of a re-docking.

    `reference` are the heavy atoms of the experimental pose, `poses` the atoms of every pose of the pool by run number, `top` the run the engine
    ranks first, `energies` the engine's score per run, `metals` the metal atoms of the structure, `readings` the NA-TZ reading per run (None
    when the maps carry no TZ pseudo-atoms, `tz_atoms` is how many they carry). Distances are in angstrom.
    """
    measure = rmsd or _rmsd
    ref_oxygens = _oxygens(reference)
    held = [(m, natz.metal_coordination(ref_oxygens, [m])) for m in metals]
    bound = [(m, c) for m, c in held if c["n_oxygens"] >= 1]
    needed = min(natz.COORDINATION_OXYGENS, max((c["n_oxygens"] for _, c in bound), default=0))
    metal_doc: Optional[Dict[str, Any]] = None
    if metals:
        metal_doc = {"applicable": needed >= 1, "needed": needed, "reach_A": natz.COORDINATION_A, "metal_atoms": len(bound),
                     "criterion": (f"{'two oxygens' if needed >= 2 else 'one oxygen'} within {natz.COORDINATION_A:g} Å of the metal, as the reference has"
                                   if needed >= 1 else f"not applied: the reference has no oxygen within {natz.COORDINATION_A:g} Å of a metal"),
                     "reference": natz.metal_coordination(ref_oxygens, [m for m, _ in bound], needed=max(needed, 1)) if bound else None}

    def coordination(atoms: Sequence[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        if not metal_doc or not metal_doc["applicable"]:
            return None
        return natz.metal_coordination(_oxygens(atoms), [m for m, _ in bound], needed=needed)

    rmsds: Dict[int, Optional[float]] = {run: measure(atoms, reference) for run, atoms in poses.items() if atoms}
    scored = {run: value for run, value in rmsds.items() if value is not None}
    if not scored:
        return {"gate_A": gate, "top_ranked": None, "best_sampled": None, "pool": {"poses": len(poses), "within_gate": 0}, "metal": metal_doc,
                "na_tz": None, "cause": None}
    order = sorted(poses, key=lambda run: (energies.get(run, float("inf")), run))
    best = min(scored, key=lambda run: (scored[run], energies.get(run, float("inf")), run))

    def entry(run: int) -> Dict[str, Any]:
        atoms = poses[run]
        value = scored.get(run)
        coordinated = coordination(atoms)
        doc: Dict[str, Any] = {"run": run, "energy_kcal_mol": energies.get(run), "energy_rank": order.index(run) + 1 if run in order else None,
                               "rmsd_A": value, "pass_rmsd": None if value is None else value <= gate, "metal": coordinated}
        doc["pass"] = None if value is None else (value <= gate and (coordinated is None or bool(coordinated["coordinated"])))
        reading = (readings or {}).get(run)
        doc["na_tz"] = reading.as_doc() if reading is not None and reading.n_na else None
        return doc

    top_doc = entry(top) if top in scored else None
    best_doc = entry(best)
    first_pass: Optional[Dict[str, Any]] = None                  # the first pose by energy that recovers the reference, and its gap above rank 1
    lowest = energies.get(order[0]) if order else None
    for rank, run in enumerate(order, 1):
        value = scored.get(run)
        if value is None or value > gate:
            continue
        coordinated = coordination(poses[run])
        if coordinated is not None and not coordinated["coordinated"]:
            continue
        energy = energies.get(run)
        first_pass = {"rank": rank, "run": run, "energy_kcal_mol": energy, "rmsd_A": value,
                      "gap_kcal_mol": round(energy - lowest, 2) if energy is not None and lowest is not None else None}
        break
    pool_readings = list((readings or {}).values())
    top_captured = bool(top_doc and top_doc["na_tz"] and top_doc["na_tz"]["captured"])
    out: Dict[str, Any] = {
        "gate_A": gate, "top_ranked": top_doc, "best_sampled": best_doc, "first_pass": first_pass, "metal": metal_doc,
        "pool": {"poses": len(poses), "measured": len(scored), "within_gate": sum(1 for v in scored.values() if v <= gate),
                 "metal_coordinated": (sum(1 for run in scored if (coordination(poses[run]) or {}).get("coordinated")) if metal_doc and metal_doc["applicable"] else None),
                 "na_tz_near": sum(1 for r in pool_readings if r.near) if readings is not None else None,
                 "na_tz_near_share": round(sum(1 for r in pool_readings if r.near) / len(poses), 3) if readings is not None and poses else None,
                 "na_tz_captured": sum(1 for r in pool_readings if r.captured) if readings is not None else None},
        "na_tz": ({"tz_atoms": tz_atoms, "capture_A": natz.CAPTURE_A, "near_A": natz.NEAR_A, "top_captured": top_captured,
                   "top": top_doc["na_tz"] if top_doc else None} if readings is not None else None),
        "cause": None}
    if top_doc is not None and not top_doc["pass"]:
        if top_captured:
            out["cause"] = "na_tz_capture"
        elif top_doc["metal"] is not None and not top_doc["metal"]["coordinated"] and top_doc["pass_rmsd"] is not False:
            out["cause"] = "no_metal_coordination"
        elif first_pass is not None:
            out["cause"] = "scoring"
        else:
            out["cause"] = "sampling"
    return out


def _distance(value: Optional[float]) -> str:
    return "n/a" if value is None else f"{value:.2f} Å"


def describe(name: str, engine: str, preset: str, doc: Mapping[str, Any], retyped: bool = False) -> str:
    """The sentence of a redock: both recoveries in numbers, then the cause when the numbers show one."""
    top, best, pool, gate = doc.get("top_ranked"), doc.get("best_sampled"), doc.get("pool") or {}, doc.get("gate_A", GATE_A)
    head = f"Re-docked {name} with {engine} ({preset})"
    if top is None or best is None:
        return f"{head} did not produce a comparable pose."
    verdict = lambda e: "within" if e["pass_rmsd"] else "above"  # noqa: E731
    text = (f"{head}{' with its tertiary-amine and sulfonamide nitrogens retyped from NA to N' if retyped else ''}: "
            f"top-ranked pose RMSD is {top['rmsd_A']:.2f} Å ({verdict(top)} the {gate:g} Å standard); "
            f"best-sampled pose RMSD is {best['rmsd_A']:.2f} Å (run {best['run']}, ranked {best['energy_rank']} by energy), "
            f"and {pool.get('within_gate', 0)} of {pool.get('poses', 0)} poses of the pool are within the standard.")
    metal = doc.get("metal")
    if metal and metal.get("applicable"):
        needed = "two oxygens" if metal["needed"] >= 2 else "one oxygen"
        mine = top.get("metal") or {}
        if mine.get("coordinated"):
            text += f" The top-ranked pose coordinates the metal ({needed} within {metal['reach_A']:g} Å, at {', '.join(_distance(d) for d in mine['closest_A'])})."
        else:
            text += (f" The top-ranked pose does not coordinate the metal as the reference does ({needed} within {metal['reach_A']:g} Å are needed; "
                     f"its nearest oxygens are {', '.join(_distance(d) for d in mine.get('closest_A') or [])} away).")
    cause = doc.get("cause")
    near = (top.get("na_tz") or {}) if top else {}
    first = doc.get("first_pass")
    if cause == "na_tz_capture":
        share = pool.get("na_tz_near_share")
        text += (f" It holds a nitrogen typed NA {_distance(near.get('min_distance_A'))} from a TZ pseudo-atom, and {pool.get('na_tz_near', 0)} of "
                 f"{pool.get('poses', 0)} poses of the pool ({share:.0%}) have one within {natz.NEAR_A:g} Å: this failure reads as the AutoDock4Zn NA-TZ "
                 "artefact, not as a verdict on the structure or on the search. Retyping those nitrogens from NA to N removes the capture; it does not "
                 "by itself make the top-ranked pose recover the reference, so a re-docking with the retype is a diagnostic, not a rescue."
                 if share is not None else
                 f" It holds a nitrogen typed NA {_distance(near.get('min_distance_A'))} from a TZ pseudo-atom: this failure reads as the AutoDock4Zn "
                 "NA-TZ artefact, not as a verdict on the structure or on the search.")
    elif cause == "no_metal_coordination":
        text += " The pose is close to the reference in RMSD but does not reproduce its metal coordination."
    elif cause == "scoring" and first is not None:
        gap = f", {first['gap_kcal_mol']:.2f} kcal/mol above rank 1" if first.get("gap_kcal_mol") is not None else ""
        text += (f" Sampling found a pose that recovers the reference: the first one is ranked {first['rank']} by energy{gap}, "
                 "so the score did not rank it first.")
    elif cause == "sampling":
        text += (f" No pose of the pool recovers the reference within the {gate:g} Å standard"
                 f"{' with the metal coordinated' if metal and metal.get('applicable') else ''}: the search did not find it.")
    if cause != "scoring" and first is not None and top is not None and not top.get("pass"):
        gap = f", {first['gap_kcal_mol']:.2f} kcal/mol above rank 1" if first.get("gap_kcal_mol") is not None else ""
        text += f" The first pose that does recover it is ranked {first['rank']} by energy{gap}."
    return text
