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

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from .. import natz
from ..engines.base import Box
from ..messages import text as copy_text
from ..prep.grid import pdbqt_atom_positions
from ..prep.meeko_worker import safe_name
from .models import Fix, NaTzAtom, NaTzDoc, NaTzMolecule, NaTzRetype, Notice, Subject, pointer_token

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


def zinc_in_supplied_maps(box: Box, fld: Path, pdbqt: Optional[Path] = None, ions: Sequence[Dict[str, Any]] = (),
                          choices: Optional[Dict[str, str]] = None) -> Optional[ZincExposure]:
    """The zinc ions within reach of `box` that a plain-ion engine would score from the supplied AutoGrid maps `fld`, or None.

    Supplied maps are the person's own preparation, so they are only asked about when they say they carry no AutoDock4Zn model: a parameter
    file that lists no TZ among the receptor types, or a receptor beside them without TZ atoms (`natz.zinc_model_of_maps`). Maps that say
    nothing either way (no parameter file, no receptor next to them, no PDBQT target to assume) are not guessed about. The engine scores the
    maps, so the zinc that counts is the one in the receptor they were built from when that file is beside them; otherwise the prepared
    receptor of the plan, and before that the target's analysis, stand in as they do when Ligandry builds the maps (`zinc_exposure`).
    """
    model = natz.zinc_model_of_maps(Path(str(fld)), pdbqt)
    if model is None or model.has_tz or model.source == "unknown":
        return None
    return zinc_exposure(box, model.receptor_path or pdbqt, ions, choices)


# ---- the NA-TZ artefact (ligandry/natz.py) --------------------------------------------------------------------------------------
# AutoDock4Zn rewards an atom typed NA that sits on a TZ pseudo-atom about six times more than an oxygen that coordinates the zinc, and
# Meeko types tertiary-amine and sulfonamide nitrogens NA as well as aromatic ring nitrogens. When supplied maps carry the TZ atoms, the plan
# lists the NA atoms of every prepared molecule with what they are and offers the retype to N; it never applies one the person did not choose.
MAX_LISTED = 50                     # molecules named in the plan document and in the notice
MAX_FIXES = 10                      # molecules that get a retype fix of their own in the notice


@dataclass
class NaTzCheck:
    doc: NaTzDoc
    notices: List[Notice] = field(default_factory=list)            # the notices and the blockers of the check, in one list
    retype: Dict[str, List[int]] = field(default_factory=dict)     # resolved: molecule name -> PDBQT serials to retype from NA to N
    facts: Optional[Dict[str, Any]] = None                         # for the Methods sentence; None when nothing is retyped


def _prepared_pdbqt(lig: Any, directory: Path, audited: Mapping[str, Any]) -> Optional[Path]:
    """The PDBQT the engine will read for a molecule: the supplied file, or the audited file Ligandry prepared (None until it is prepared)."""
    if "pdbqt" in lig.files:
        return Path(lig.files["pdbqt"])
    if lig.name in audited:
        path = Path(directory) / f"{safe_name(lig.name)}.pdbqt"
        return path if path.is_file() else None
    return None


def _term_text(model: natz.ZincModel) -> str:
    if model.na_tz:
        well = model.wells()["na_tz"]
        return f" ({model.na_tz[0]:g} Å, {model.na_tz[1]:g} kcal/mol: about {well:.1f} kcal/mol per atom at its best)"
    return " (the usual AutoDock4Zn setting; the parameter file of these maps does not confirm it)"


def _kinds_text(counts: Mapping[str, int]) -> str:
    parts = [f"{n} {natz.KIND_LABELS[kind]}{'s' if n != 1 else ''}" for kind, n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))]
    return (", ".join(parts[:-1]) + (" and " if len(parts) > 1 else "") + parts[-1]) if parts else ""


def _answer_patch(path: str, value: Any) -> Dict[str, Any]:
    return {"op": "replace", "path": path, "value": value}


def _take_the_retype_out(explicit: Mapping[str, Sequence[int]], rule: Optional[str]) -> List[Dict[str, Any]]:
    """The patch that takes the person's retype answer out of the draft: each molecule's answer is set to no atoms and the rule to null.

    Not a JSON Patch `remove`: a browser applies a patch to the draft and sends the whole top-level part it touched as a merge patch
    (apps/web/src/shared/plan/patch.ts), and a merge patch deletes by `null` or by an empty answer, never by absence. The draft drops an
    answer with no atoms (`MoleculesDraft.retype`) and a null rule is no rule, so the effect is the same for a client that reads the
    patch as RFC 6902."""
    ops = [_answer_patch(f"/molecules/retype/{pointer_token(name)}", []) for name, serials in explicit.items() if serials]
    if rule:
        ops.append(_answer_patch("/molecules/retype_rule", None))
    return ops


def na_tz_check(engine: Any, params: Mapping[str, Any], receptor_pdbqt: Optional[Path], ligands: Sequence[Any], prepared_dir: Path,
                audited: Mapping[str, Any], explicit: Mapping[str, Sequence[int]], rule: Optional[str]) -> Optional[NaTzCheck]:
    """The NA-TZ check of one engine with supplied maps, or None when the maps carry no TZ pseudo-atoms (or the engine is not an AutoDock one).

    `ligands` are the molecules the engine will dock, `prepared_dir` is where the audit left the files it prepared, `audited` names the
    molecules that have an audit, `explicit` is the draft's `molecules.retype` and `rule` its `molecules.retype_rule`.
    """
    fld = params.get("maps_fld")
    if getattr(engine, "metal_treatment", None) != "plain_ion" or not fld:
        return None
    model = natz.zinc_model_of_maps(Path(str(fld)), receptor_pdbqt)
    if model is None or not model.has_tz:
        return None
    found: Dict[str, List[natz.NaAtom]] = {}
    read: set = set()
    for lig in ligands:
        path = _prepared_pdbqt(lig, prepared_dir, audited)
        if path is None:
            continue
        read.add(lig.name)
        atoms = natz.ligand_na_atoms(path)
        if atoms:
            found[lig.name] = atoms
    names = {lig.name for lig in ligands}

    # ---- what is to be retyped: the draft's explicit atoms, checked against what the files say, plus the rule's ------------------
    retype: Dict[str, List[int]] = {}
    stale: Dict[str, List[int]] = {}
    for name, serials in explicit.items():
        serials = sorted(set(int(s) for s in serials))
        if name not in names or not serials:
            continue                                         # a molecule that left the selection: its answer stays in the draft, unused
        if name in found:
            valid = {a.serial for a in found[name]}
            bad = [s for s in serials if s not in valid]
            if bad:
                stale[name] = bad
            if len(bad) < len(serials):
                retype[name] = [s for s in serials if s in valid]
        elif name in read:
            stale[name] = serials                            # the molecule has no NA atom at all
        else:
            retype[name] = serials                           # not prepared yet: the runner checks it when it is
    if rule == "recommended":
        for name, atoms in found.items():
            rec = [a.serial for a in atoms if a.recommended]
            if rec:
                retype[name] = sorted(set(retype.get(name, [])) | set(rec))
    retype = dict(sorted(retype.items()))
    # the answer as the draft holds it, without the atoms that no longer match their molecule: what a fix sends back, so that it never
    # re-sends a stale atom (a molecule that is not in the plan, or not prepared yet, keeps its answer)
    answers = {name: kept for name, serials in explicit.items() if (kept := sorted({int(s) for s in serials} - set(stale.get(name, ()))))}

    # ---- the document -----------------------------------------------------------------------------------------------------------
    molecules = [NaTzMolecule(ligand=name, atoms=[NaTzAtom(**{**a.as_doc(), "retype": a.serial in set(retype.get(name, []))}) for a in atoms])
                 for name, atoms in found.items()]
    n_retyped = sum(len(s) for s in retype.values())
    maps_have_n = (natz.RETYPE_TO in model.map_types) if model.map_types else None
    doc = NaTzDoc(engines=[engine.id], zinc_model=model.as_doc(), checked=len(read), total=len(ligands), with_na=len(found),
                  atoms=sum(len(a) for a in found.values()), molecules=molecules[:MAX_LISTED], truncated=len(molecules) > MAX_LISTED,
                  maps_have_n=maps_have_n,
                  retype=NaTzRetype(molecules=len(retype), atoms=n_retyped, rule=rule, sha256=natz.retype_sha256(retype) if retype else None,
                                    entries=[{"ligand": n, "atoms": s} for n, s in list(retype.items())[:MAX_LISTED]]))
    check = NaTzCheck(doc, [], retype)
    subject = Subject(kind="engine", id=engine.id)

    def notice(code: str, severity: str, title: str, **kw: Any) -> Notice:
        return Notice(id=f"{code}:{engine.id}", code=code, severity=severity, title=title, subject=subject, group=code,       # type: ignore[arg-type]
                      evidence="measured_here", persistent=True, **kw)

    # ---- the notices ------------------------------------------------------------------------------------------------------------
    open_names = [name for name, atoms in found.items() if any(a.serial not in set(retype.get(name, [])) for a in atoms)]
    if open_names and model.draws_na:                                    # a parameter file that lists no NA-TZ term draws nothing onto the TZ
        offered = {name: [a.serial for a in found[name] if a.recommended and a.serial not in set(retype.get(name, []))] for name in open_names}
        offered = {name: serials for name, serials in offered.items() if serials}
        fixes: List[Fix] = []
        if offered and maps_have_n is not False:
            fixes.append(Fix(id="retype_na", label=copy_text("plan.ADG-NA-TZ.fix.rule", atoms=sum(len(s) for s in offered.values()),
                                                             molecules=len(offered)),
                             kind="apply", patch=[{"op": "add", "path": "/molecules/retype_rule", "value": "recommended"}]))
            for name, serials in list(offered.items())[:MAX_FIXES]:
                value = {**answers, name: sorted(set(answers.get(name, [])) | set(serials))}      # the whole answer: a draft with no answer yet has no `retype` to add to
                fixes.append(Fix(id=f"retype_na:{name}", kind="apply", patch=[{"op": "add", "path": "/molecules/retype", "value": value}],
                                 label=copy_text("plan.ADG-NA-TZ.fix.molecule", ligand=name, atoms=", ".join(f"atom {s}" for s in serials))))
        wells = model.wells()
        oxygen = f", about {wells['oxygen_zn']:.1f} kcal/mol" if wells["oxygen_zn"] is not None else ""
        check.notices.append(notice(
            "ADG-NA-TZ", "heads_up", copy_text("plan.ADG-NA-TZ.title", n=len(open_names), count=len(open_names), checked=len(read)),
            cause=copy_text("plan.ADG-NA-TZ.cause", term=_term_text(model), oxygen=oxygen),
            effect=copy_text("plan.ADG-NA-TZ.effect", capture=f"{natz.CAPTURE_A:g}"),
            count=len(open_names), ligands=open_names[:MAX_LISTED], fixes=fixes))
    if retype:
        kinds: Dict[str, int] = {}
        for name, serials in retype.items():
            by_serial = {a.serial: a for a in found.get(name, [])}
            for s in serials:
                if s in by_serial:
                    kinds[by_serial[s].kind] = kinds.get(by_serial[s].kind, 0) + 1
        check.notices.append(notice(
            "ADG-NA-TZ-RETYPED", "info", copy_text("plan.ADG-NA-TZ-RETYPED.title", atoms=n_retyped, molecules=len(retype)),
            cause=copy_text("plan.ADG-NA-TZ-RETYPED.cause", term=_term_text(model)), effect=copy_text("plan.ADG-NA-TZ-RETYPED.effect"),
            count=len(retype), ligands=list(retype)[:MAX_LISTED],
            fixes=[Fix(id="retype_clear", label=copy_text("plan.ADG-NA-TZ-RETYPED.fix.clear"), kind="apply", patch=_take_the_retype_out(explicit, rule))]))
        check.facts = {"engine": engine.name, "molecules": len(retype), "atoms": n_retyped, "kinds": _kinds_text(kinds), "rule": rule,
                       "sha256": doc.retype.sha256, "checked": len(read), "total": len(ligands)}
        if maps_have_n is False:
            check.notices.append(notice("E_NA_RETYPE_NO_MAP", "blocker", copy_text("plan.E_NA_RETYPE_NO_MAP.title"),
                                        cause=copy_text("plan.E_NA_RETYPE_NO_MAP.cause", types=", ".join(model.map_types or ())),
                                        fixes=[Fix(id="retype_clear", label=copy_text("plan.E_NA_RETYPE_NO_MAP.fix.clear"), kind="apply",
                                                   patch=_take_the_retype_out(explicit, rule)),
                                               Fix(id="maps", label="Open engine settings", kind="navigate", to="/screens/new/engines")]))
    if stale:
        shown = "; ".join(f"{name}: atom{'s' if len(s) != 1 else ''} {', '.join(str(x) for x in s)}" for name, s in list(stale.items())[:5])
        check.notices.append(notice("E_NA_RETYPE_STALE", "blocker", copy_text("plan.E_NA_RETYPE_STALE.title"),
                                    cause=copy_text("plan.E_NA_RETYPE_STALE.cause", names=shown),
                                    effect=copy_text("plan.E_NA_RETYPE_STALE.effect"), count=len(stale), ligands=list(stale)[:MAX_LISTED],
                                    fixes=[Fix(id=f"retype_stale:{name}", kind="apply", label=copy_text("plan.E_NA_RETYPE_STALE.fix.molecule", ligand=name),
                                               patch=[_answer_patch(f"/molecules/retype/{pointer_token(name)}", answers.get(name, []))])
                                           for name in list(stale)[:MAX_FIXES]]))
    return check
