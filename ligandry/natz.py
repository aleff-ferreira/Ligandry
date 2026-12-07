"""The AutoDock4Zn NA-TZ artefact: finding it in a plan, in a pose and in a redock, and the retype that removes it.

AutoDock4Zn (Santos-Martins, Forli, Ramos and Olson, J. Chem. Inf. Model. 2014, 54, 2371) puts a TZ pseudo-atom on a catalytic zinc and
adds pair terms to the grid parameter file. Two of them decide what a docking pose looks like:

    nbp_r_eps 0.25 23.2135 12 6 NA TZ        an atom typed NA (acceptor nitrogen) and a TZ: Rij 0.25 A, epsilon 23.2135 kcal/mol
    nbp_r_eps 2.1   3.8453 12 6 OA Zn        an atom typed OA (acceptor oxygen) and the zinc: Rij 2.1 A, epsilon 3.8453 kcal/mol

With AutoDock's van der Waals weight (0.1662, `FE_coeff_vdW`) the first is worth about -3.9 kcal/mol per atom at its optimum and the
second about -0.64 kcal/mol, so a nitrogen on the TZ beats an oxygen that coordinates the zinc. Meeko types every nitrogen without a
hydrogen `NA`: pyridine and azole nitrogens (which can bind zinc) and also tertiary amines and sulfonamide nitrogens (which hardly do).
In the SC-74020 hydroxamate control docked into MMP-2 and MMP-1 maps the morpholine nitrogen sat 0.2 to 0.4 A from the TZ in 190 of 200
AutoDock-GPU poses and in every top pose, with the hydroxamate oxygens 4 to 5 A from the zinc; retyping that nitrogen from NA to N removed
the capture (evaluation of 27 November 2026: EVALUATION_REPORT.md sections 4.2 and 7, `our_i52_na_tz_check.json`, `pilot_validation.csv`).

This module only reads and measures. Nothing here decides: the planner offers the retype and the person chooses (plan/plan.py), the
runner applies exactly the atoms the plan names (runner.py), and the results flag what was measured (results.py, poses.py, report.py).
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

Point = Tuple[float, float, float]

NA_TYPE = "NA"
RETYPE_TO = "N"
CAPTURE_A = 1.0              # an NA atom this close to a TZ is the artefact (it settles 0.2 to 0.4 A from the pseudo-atom): the flag
NEAR_A = 2.6                 # the pool of poses is counted with an NA atom this close to a TZ (a pose on its way to the capture)
COORDINATION_A = 2.6         # redock: an oxygen this close to the metal counts as coordinating it
COORDINATION_OXYGENS = 2     # ... and two of them make the bidentate chelate of a hydroxamate
METAL_ELEMENTS = ("Zn", "Mg", "Mn", "Fe", "Cu", "Ni", "Co", "Cd", "Ca")      # the metals a redock can hold a pose to coordinating
AD4_VDW_WEIGHT = 0.1662      # FE_coeff_vdW of AD4.1_bound.dat: the weight of every nbp_r_eps well
RETYPE_KINDS = ("sulfonamide", "tertiary_amine")      # nitrogens that are rarely metal binders: what the offered retype covers
KIND_LABELS = {
    "sulfonamide": "sulfonamide nitrogen",
    "tertiary_amine": "tertiary amine nitrogen",
    "aromatic_ring": "aromatic ring nitrogen",
    "imine_like": "imine, oxime or azo-type nitrogen",
    "nitrile": "nitrile nitrogen",
    "other": "nitrogen of another kind",
}
_ELEMENT = {"A": "C", "HD": "H", "HS": "H", "NA": "N", "NS": "N", "OA": "O", "OS": "O", "SA": "S", "CG0": "C", "CG1": "C", "G0": "C", "G1": "C",
            "CL": "Cl", "BR": "Br", "ZN": "Zn", "MG": "Mg", "MN": "Mn", "FE": "Fe", "CA": "Ca"}
_RADIUS = {"H": 0.31, "C": 0.76, "N": 0.71, "O": 0.66, "S": 1.05, "P": 1.07, "F": 0.57, "Cl": 1.02, "Br": 1.20, "I": 1.39, "B": 0.84,
           "Si": 1.11, "Se": 1.20}
_BOND_SLACK = 0.45           # two atoms are bonded when they are closer than the sum of their covalent radii plus this
_AROMATIC_TYPES = {"A", "NA", "N", "OA", "SA", "S"}   # what Meeko writes for the atoms of an aromatic ring
_GLUE = re.compile(r"^(CG|G)\d+$")                    # Meeko's ring-closure pseudo-atoms are not part of the molecule
_FLD_HEADER = re.compile(r"^#(MACROMOLECULE|GRID_PARAMETER_FILE)\s+(\S+)", re.M)
_FLD_LABEL = re.compile(r"^label=(\S+?)-affinity", re.M)


class RetypeError(ValueError):
    """A retype names an atom that is not there or is not typed NA: nothing is changed, so the wrong atom is never retyped."""


# ---- reading a PDBQT --------------------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class PdbqtAtom:
    serial: int
    name: str
    type: str                # the AutoDock type, as written (`NA`, `OA`, `A`, `HD`, `TZ`, ...)
    xyz: Point
    line: int = 0            # index of the record among the ATOM and HETATM records of the text


def _record(line: str, index: int) -> Optional[PdbqtAtom]:
    if not line.startswith(("ATOM", "HETATM")) or len(line) < 55:
        return None
    try:
        serial = int(line[6:11])
        xyz = (float(line[30:38]), float(line[38:46]), float(line[46:54]))
    except ValueError:
        return None
    return PdbqtAtom(serial, line[12:16].strip(), line[77:].strip() or line[12:16].strip(), xyz, index)


def pdbqt_atoms(text: str) -> List[PdbqtAtom]:
    """The ATOM and HETATM records of a PDBQT text (a ligand, a receptor or one pose)."""
    out: List[PdbqtAtom] = []
    for line in text.splitlines():
        atom = _record(line, len(out))
        if atom is not None:
            out.append(atom)
    return out


def element_of(atom: PdbqtAtom) -> str:
    """The chemical element from the AutoDock type (`NA` is nitrogen, `A` is carbon, `HD` is hydrogen)."""
    kind = atom.type
    if kind.upper() in _ELEMENT:
        return _ELEMENT[kind.upper()]
    return kind[:1].upper() + (kind[1:2].lower() if kind[1:2].isalpha() and kind[:2].upper() in ("CL", "BR", "SI", "SE") else "")


def _dist(a: Point, b: Point) -> float:
    return math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)


# ---- the NA atoms of a ligand and what they are ------------------------------------------------------------------------------
@dataclass(frozen=True)
class NaAtom:
    serial: int
    name: str
    kind: str                         # a key of KIND_LABELS
    neighbours: Tuple[str, ...]       # the atoms it is bonded to, as `C26`: the element and the PDBQT serial
    xyz: Point

    @property
    def label(self) -> str:
        return KIND_LABELS[self.kind]

    @property
    def recommended(self) -> bool:
        """True for the kinds the offered retype covers (tertiary amine and sulfonamide nitrogens); an aromatic ring nitrogen is left to the person."""
        return self.kind in RETYPE_KINDS

    def as_doc(self) -> Dict[str, Any]:
        return {"serial": self.serial, "name": self.name, "kind": self.kind, "label": self.label, "neighbours": list(self.neighbours),
                "recommended": self.recommended}


def _bonds(atoms: Sequence[PdbqtAtom]) -> Dict[int, List[int]]:
    """Bonded atoms by position in `atoms`, from the geometry (a PDBQT lists only the bonds that rotate)."""
    kept = [i for i, a in enumerate(atoms) if not _GLUE.match(a.type)]
    elements = {i: element_of(atoms[i]) for i in kept}
    adjacency: Dict[int, List[int]] = {i: [] for i in kept}
    for pos, i in enumerate(kept):
        for j in kept[pos + 1:]:
            if elements[i] == "H" and elements[j] == "H":
                continue
            limit = _RADIUS.get(elements[i], 0.8) + _RADIUS.get(elements[j], 0.8) + _BOND_SLACK
            d = _dist(atoms[i].xyz, atoms[j].xyz)
            if 0.4 < d <= limit:
                adjacency[i].append(j)
                adjacency[j].append(i)
    return adjacency


def _smallest_ring(start: int, adjacency: Mapping[int, List[int]], heavy: Mapping[int, bool], limit: int = 8) -> Optional[List[int]]:
    """The smallest ring through `start` among the heavy atoms (the atoms of the ring), or None when it is in none of up to `limit` atoms."""
    best: Optional[List[int]] = None
    neighbours = [n for n in adjacency[start] if heavy[n]]
    for pos, first in enumerate(neighbours):
        for last in neighbours[pos + 1:]:
            parent = {first: start}
            frontier = [first]
            found = False
            depth = 1
            while frontier and not found and depth < limit - 1:
                nxt: List[int] = []
                for node in frontier:
                    for other in adjacency[node]:
                        if not heavy[other] or other == start or other in parent:
                            continue
                        parent[other] = node
                        if other == last:
                            found = True
                            break
                        nxt.append(other)
                    if found:
                        break
                frontier = nxt
                depth += 1
            if found:
                path, node = [], last
                while node != start:
                    path.append(node)
                    node = parent[node]
                ring = [start] + path[::-1]
                if best is None or len(ring) < len(best):
                    best = ring
    return best


def classify_na(atoms: Sequence[PdbqtAtom]) -> List[NaAtom]:
    """Every atom typed NA with its chemistry, read from the geometry of the PDBQT.

    - sulfonamide: bonded to a sulfur that carries two oxygens;
    - aromatic ring: two heavy neighbours in a five or six atom ring whose atoms Meeko wrote as aromatic types, at least one of them `A`
      (a pyridine, azole, pyrimidine or similar nitrogen: it can be a real metal binder);
    - tertiary amine: three heavy neighbours and no hydrogen (an amine, an N-aryl or N-acyl nitrogen, a morpholine or piperazine nitrogen);
    - imine, oxime or azo type: two heavy neighbours outside an aromatic ring; nitrile: one heavy neighbour on a linear carbon.
    """
    adjacency = _bonds(atoms)
    elements = {i: element_of(a) for i, a in enumerate(atoms) if i in adjacency}
    heavy = {i: elements[i] != "H" for i in adjacency}
    out: List[NaAtom] = []
    for i, atom in enumerate(atoms):
        if atom.type != NA_TYPE or i not in adjacency:
            continue
        around = [n for n in adjacency[i] if heavy[n]]
        hydrogens = [n for n in adjacency[i] if not heavy[n]]
        names = tuple(f"{elements[n]}{atoms[n].serial}" for n in around)
        kind = "other"
        sulfur = [n for n in around if elements[n] == "S" and sum(1 for o in adjacency[n] if elements[o] == "O") >= 2]
        ring = _smallest_ring(i, adjacency, heavy) if len(around) >= 2 else None
        aromatic = (ring is not None and len(ring) in (5, 6) and len(around) == 2
                    and all(atoms[r].type in _AROMATIC_TYPES for r in ring) and any(atoms[r].type == "A" for r in ring))
        if sulfur:
            kind = "sulfonamide"
        elif aromatic:
            kind = "aromatic_ring"
        elif len(around) == 3 and not hydrogens:
            kind = "tertiary_amine"
        elif len(around) == 2:
            kind = "imine_like"
        elif len(around) == 1 and not hydrogens and elements[around[0]] == "C":
            kind = "nitrile" if _is_linear(atoms, i, around[0], adjacency) else "other"
        out.append(NaAtom(atom.serial, atom.name, kind, names, atom.xyz))
    return out


def _is_linear(atoms: Sequence[PdbqtAtom], nitrogen: int, carbon: int, adjacency: Mapping[int, List[int]]) -> bool:
    """A nitrile: the carbon's other neighbour lies on the line from the nitrogen through the carbon (angle above 160 degrees)."""
    others = [n for n in adjacency[carbon] if n != nitrogen and element_of(atoms[n]) != "H"]
    if not others:
        return False
    a, b, c = atoms[nitrogen].xyz, atoms[carbon].xyz, atoms[others[0]].xyz
    v1, v2 = (a[0] - b[0], a[1] - b[1], a[2] - b[2]), (c[0] - b[0], c[1] - b[1], c[2] - b[2])
    n1, n2 = math.sqrt(sum(x * x for x in v1)), math.sqrt(sum(x * x for x in v2))
    if n1 < 1e-6 or n2 < 1e-6:
        return False
    cos = max(-1.0, min(1.0, sum(x * y for x, y in zip(v1, v2)) / (n1 * n2)))
    return math.degrees(math.acos(cos)) >= 160.0


_NA_LINE = re.compile(r"(?m)\sNA ?$")
_NA_CACHE: Dict[Tuple[str, int, int], Tuple[NaAtom, ...]] = {}


def ligand_na_atoms(path: Path) -> List[NaAtom]:
    """The NA atoms of a ligand PDBQT file (an empty list when the file cannot be read).

    A plan is computed again at every edit of its draft, so the answer is kept for as long as the file is the same (path, size, time): a
    library of thousands of molecules is read once, and only the files that have an NA atom at all are taken apart.
    """
    path = Path(path)
    try:
        stat = path.stat()
        key = (str(path), stat.st_mtime_ns, stat.st_size)
        if key not in _NA_CACHE:
            if len(_NA_CACHE) > 50000:
                _NA_CACHE.clear()
            text = path.read_text(errors="ignore")
            _NA_CACHE[key] = tuple(classify_na(pdbqt_atoms(text))) if _NA_LINE.search(text) else ()
        return list(_NA_CACHE[key])
    except OSError:
        return []


# ---- the retype -------------------------------------------------------------------------------------------------------------
def retype_pdbqt(text: str, serials: Iterable[int], note: Optional[str] = None) -> str:
    """The PDBQT text with the AutoDock type of the atoms at `serials` changed from NA to N and a REMARK that says so.

    Raises RetypeError, changing nothing, when a serial is not in the file or its atom is not typed NA: a serial that no longer means the
    atom the person chose (the molecule was prepared again with other settings) is never applied to another atom.
    """
    wanted = sorted({int(s) for s in serials})
    if not wanted:
        return text
    lines = text.splitlines()
    done: List[int] = []
    for index, line in enumerate(lines):
        atom = _record(line, index)
        if atom is None or atom.serial not in wanted or atom.serial in done:
            continue
        if atom.type != NA_TYPE:
            raise RetypeError(f"atom {atom.serial} is typed {atom.type}, not {NA_TYPE}")
        body = line.rstrip()
        lines[index] = (body[:77] + f"{RETYPE_TO:<2}") if len(body) > 77 else body[:-len(NA_TYPE)] + f"{RETYPE_TO:<2}"
        done.append(atom.serial)
    missing = [s for s in wanted if s not in done]
    if missing:
        raise RetypeError(f"atom {missing[0]} is not in the file")
    remark = f"REMARK LIGANDRY RETYPE {NA_TYPE}->{RETYPE_TO} atoms {' '.join(str(s) for s in wanted)}" + (f" ({note})" if note else "")
    first = next((i for i, l in enumerate(lines) if l.startswith(("ROOT", "ATOM", "HETATM", "BRANCH"))), len(lines))
    lines.insert(first, remark)
    return "\n".join(lines) + ("\n" if text.endswith("\n") else "")


def retype_sha256(retype: Mapping[str, Sequence[int]]) -> str:
    """A fingerprint of a resolved retype (molecule name to the atoms retyped), for the plan and the record."""
    canonical = json.dumps({name: sorted(int(s) for s in serials) for name, serials in sorted(retype.items())}, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).hexdigest()


# ---- where the TZ atoms are -------------------------------------------------------------------------------------------------
@dataclass
class ZincModel:
    """What the grid an AutoDock engine reads knows about AutoDock4Zn."""
    has_tz: bool
    positions: Tuple[Point, ...] = ()               # the TZ pseudo-atoms (empty when only the parameter file says there are some)
    source: str = "unknown"                          # receptor_pdbqt | maps_gpf | maps_receptor | maps_assumed_from_receptor
    receptor: Optional[str] = None                   # the PDBQT the maps were built from, as the field file names it
    gpf: Optional[str] = None
    na_tz: Optional[Tuple[float, float]] = None      # (Rij, epsilon) of `nbp_r_eps ... NA TZ` in the parameter file
    oxygen_zn: Optional[Tuple[float, float]] = None  # (Rij, epsilon) of `nbp_r_eps ... OA Zn`
    map_types: Optional[Tuple[str, ...]] = None      # the ligand types that have an affinity map (None when there is no field file)
    receptor_path: Optional[Path] = None             # the PDBQT the field names, when it sits next to the maps (what they were built from)

    @property
    def draws_na(self) -> bool:
        """True when these maps draw an NA atom onto a TZ: they carry TZ atoms, and their parameter file, when there is one, lists the NA-TZ term
        (a parameter file without it leaves the pair at the mixing rule, whose well is nil: no artefact, so nothing to flag)."""
        return self.has_tz and (self.na_tz is not None or self.source != "maps_gpf")

    def wells(self) -> Dict[str, Optional[float]]:
        """The depth of each well in kcal/mol at its optimum with AutoDock's weight (negative), or None when the file does not carry it."""
        def depth(pair: Optional[Tuple[float, float]]) -> Optional[float]:
            return round(-pair[1] * AD4_VDW_WEIGHT, 2) if pair else None
        return {"na_tz": depth(self.na_tz), "oxygen_zn": depth(self.oxygen_zn)}

    def as_doc(self) -> Dict[str, Any]:
        wells = self.wells()
        return {"source": self.source, "receptor": self.receptor, "gpf": self.gpf, "tz_atoms": len(self.positions),
                "na_tz": ({"r_A": self.na_tz[0], "epsilon_kcal_mol": self.na_tz[1], "well_kcal_mol": wells["na_tz"]} if self.na_tz else None),
                "oxygen_zn": ({"r_A": self.oxygen_zn[0], "epsilon_kcal_mol": self.oxygen_zn[1], "well_kcal_mol": wells["oxygen_zn"]}
                              if self.oxygen_zn else None)}

    def snapshot(self) -> Dict[str, Any]:
        """What a run keeps of the zinc model so a result can be measured later without the files (a handful of atoms)."""
        return {**self.as_doc(), "has_tz": self.has_tz, "positions": [list(p) for p in self.positions]}

    @classmethod
    def from_snapshot(cls, doc: Mapping[str, Any]) -> "ZincModel":
        na_tz, oz = doc.get("na_tz") or {}, doc.get("oxygen_zn") or {}
        return cls(bool(doc.get("has_tz", True)), tuple(tuple(float(v) for v in p) for p in doc.get("positions") or ()),    # type: ignore[misc]
                   doc.get("source") or "snapshot", doc.get("receptor"), doc.get("gpf"),
                   (na_tz["r_A"], na_tz["epsilon_kcal_mol"]) if na_tz else None, (oz["r_A"], oz["epsilon_kcal_mol"]) if oz else None, None)


def tz_positions(path: Path) -> Tuple[Point, ...]:
    """The TZ pseudo-atoms of a PDBQT receptor."""
    try:
        text = Path(path).read_text(errors="ignore")
    except OSError:
        return ()
    return tuple(a.xyz for a in pdbqt_atoms(text) if a.type.upper() == "TZ")


def _pair(tokens: Sequence[str], first: str, second: str) -> Optional[Tuple[float, float]]:
    """(Rij, epsilon) of an `nbp_r_eps Rij eps 12 6 A B` line when the pair is `first` and `second` in either order."""
    if len(tokens) >= 7 and tokens[0] == "nbp_r_eps" and {tokens[5].upper(), tokens[6].upper()} == {first.upper(), second.upper()}:
        try:
            return float(tokens[1]), float(tokens[2])
        except ValueError:
            return None
    return None


def _sibling(fld: Path, name: str) -> Optional[Path]:
    """A file the field file names, only when it sits next to it (the same rule as the supplied maps: nothing outside the folder is read)."""
    if Path(name).name != name:
        return None
    path = fld.parent / name
    try:
        return path if path.is_file() and path.resolve().parent == fld.parent.resolve() else None
    except OSError:
        return None


def zinc_model_of_maps(fld: Path, receptor_pdbqt: Optional[Path] = None) -> Optional[ZincModel]:
    """What supplied AutoGrid maps say about the TZ pseudo-atoms, or None when the field file cannot be read.

    Read in this order: the parameter file the field names (its `receptor_types` and its `nbp_r_eps` lines are the maps' own record of
    how they were built), the receptor PDBQT the field names (the TZ atoms and where they are), and, when neither is next to the maps, the
    receptor the person gave (`receptor_pdbqt`), in which case the model says it assumed the maps were built from it.
    """
    fld = Path(fld)
    try:
        text = fld.read_text(errors="ignore")
    except OSError:
        return None
    named = dict(_FLD_HEADER.findall(text))
    types = tuple(t for t in _FLD_LABEL.findall(text) if t not in ("Electrostatics", "Desolvation"))
    stem = fld.name[:-len(".maps.fld")] if fld.name.endswith(".maps.fld") else fld.stem
    gpf_path = _sibling(fld, named.get("GRID_PARAMETER_FILE", f"{stem}.gpf")) or _sibling(fld, f"{stem}.gpf")
    rec_name = named.get("MACROMOLECULE", f"{stem}.pdbqt")
    rec_path = _sibling(fld, rec_name)
    model = ZincModel(False, (), "unknown", rec_name if "MACROMOLECULE" in named else None, gpf_path.name if gpf_path else None,
                      map_types=types or None, receptor_path=rec_path)
    if gpf_path is not None:
        try:
            for line in gpf_path.read_text(errors="ignore").splitlines():
                tokens = line.split("#")[0].split()
                if not tokens:
                    continue
                if tokens[0] == "receptor_types":
                    model.has_tz, model.source = "TZ" in {t.upper() for t in tokens[1:]}, "maps_gpf"
                model.na_tz = model.na_tz or _pair(tokens, "NA", "TZ")
                model.oxygen_zn = model.oxygen_zn or _pair(tokens, "OA", "Zn")
        except OSError:
            pass
    found = tz_positions(rec_path) if rec_path is not None else ()
    if model.source == "unknown" and rec_path is not None:
        model.has_tz, model.source = bool(found), "maps_receptor"           # the parameter file is not there: the receptor it names says
    if model.has_tz and found:
        model.positions = found
    if model.source == "unknown" and receptor_pdbqt is not None:           # neither is next to the maps: the receptor the person gave
        assumed = tz_positions(receptor_pdbqt)
        model.has_tz, model.positions, model.source = bool(assumed), assumed, "maps_assumed_from_receptor"
    elif model.has_tz and not model.positions and receptor_pdbqt is not None:
        model.positions = tz_positions(receptor_pdbqt)
    return model


def maps_spacing(fld: Path) -> Optional[float]:
    """The grid spacing a field file declares (`#SPACING`), or None."""
    try:
        found = re.search(r"(?m)^#SPACING\s+([0-9.]+)", Path(fld).read_text(errors="ignore"))
    except OSError:
        return None
    return float(found.group(1)) if found else None


def zinc_model_of_receptor(path: Path) -> ZincModel:
    """The zinc model of a PDBQT receptor that is read as it is (no maps supplied): TZ atoms or none."""
    found = tz_positions(path)
    return ZincModel(bool(found), found, "receptor_pdbqt", Path(path).name)


def receptor_metals(path: Path) -> List[Point]:
    """The metal atoms of a receptor file, PDB or PDBQT (the TZ pseudo-atoms are not metals: they are where AutoDock4Zn puts the coordination)."""
    path = Path(path)
    try:
        text = path.read_text(errors="ignore")
    except OSError:
        return []
    out: List[Point] = []
    for line in text.splitlines():
        if not line.startswith(("ATOM", "HETATM")) or len(line) < 54:
            continue
        kind = line[77:].strip() if path.suffix.lower() == ".pdbqt" else line[76:78].strip()
        if not kind and line.startswith("HETATM"):
            kind = line[17:20].strip()                       # no element column: an ion's residue name is its element; an atom name (CA) is not
        if kind.upper() != "TZ" and kind.capitalize() in METAL_ELEMENTS:
            try:
                out.append((float(line[30:38]), float(line[38:46]), float(line[46:54])))
            except ValueError:
                continue
    return out


def run_zinc_model(run: Mapping[str, Any]) -> Optional[ZincModel]:
    """The zinc model of a finished or running screen: the snapshot the run kept, else the maps and receptor it was started with.

    None when the screen used no TZ pseudo-atoms, or when it did and nothing says where they are any more.
    """
    meta = (run.get("meta") or {}) if isinstance(run, Mapping) else {}
    snap = meta.get("zinc_model")
    if isinstance(snap, Mapping):
        model = ZincModel.from_snapshot(snap) if snap.get("positions") else None
        return model if model is not None and model.draws_na else None            # the run looked: its answer stands
    config = run.get("config") or {}
    receptor = Path(config["receptor"]) if config.get("receptor") else None
    for engine in config.get("engines") or []:
        fld = (engine.get("params") or {}).get("maps_fld") if isinstance(engine, Mapping) else None
        if fld:
            found = zinc_model_of_maps(Path(fld), receptor if receptor is not None and receptor.suffix.lower() == ".pdbqt" else None)
            if found is not None and found.draws_na and found.positions:
                return found
    return None


# ---- poses ------------------------------------------------------------------------------------------------------------------
@dataclass
class PoseReading:
    """The NA atoms of one pose against the TZ pseudo-atoms."""
    n_na: int = 0                                  # atoms typed NA in the pose
    min_distance_A: Optional[float] = None         # the closest NA atom to any TZ
    atom: Optional[int] = None                     # its serial

    @property
    def captured(self) -> bool:
        return self.min_distance_A is not None and self.min_distance_A <= CAPTURE_A

    @property
    def near(self) -> bool:
        return self.min_distance_A is not None and self.min_distance_A <= NEAR_A

    def as_doc(self) -> Dict[str, Any]:
        return {"min_distance_A": self.min_distance_A, "atom": self.atom, "n_na": self.n_na, "captured": self.captured, "near": self.near}


def read_pose(atoms: Iterable[PdbqtAtom], tz: Sequence[Point]) -> PoseReading:
    """The closest NA atom of a pose to a TZ pseudo-atom (distances in angstrom, two decimals)."""
    reading = PoseReading()
    best = math.inf
    for atom in atoms:
        if atom.type != NA_TYPE:
            continue
        reading.n_na += 1
        for point in tz:
            d = _dist(atom.xyz, point)
            if d < best:
                best, reading.atom = d, atom.serial
    reading.min_distance_A = round(best, 2) if math.isfinite(best) else None
    return reading


def dlg_readings(dlg: Path, tz: Sequence[Point]) -> Dict[int, PoseReading]:
    """The reading of every pose (run) of an AutoDock-GPU DLG: one pass over its `DOCKED:` atom records."""
    out: Dict[int, PoseReading] = {}
    if not tz:
        return out
    try:
        text = Path(dlg).read_text(errors="ignore")
    except OSError:
        return out
    run: Optional[int] = None
    block: List[PdbqtAtom] = []

    def close() -> None:
        if run is not None:
            out[run] = read_pose(block, tz)

    for line in text.splitlines():
        if not line.startswith("DOCKED:"):
            continue
        body = line[8:] if line.startswith("DOCKED: ") else line[7:]
        if body.startswith("MODEL"):
            close()
            block = []
            parts = body.split()
            run = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else None
        elif body.startswith(("ATOM", "HETATM")):
            atom = _record(body, len(block))
            if atom is not None:
                block.append(atom)
        elif body.startswith("ENDMDL"):
            close()
            run, block = None, []
    return out


def result_stat(readings: Mapping[int, PoseReading], top_run: Optional[int], n_tz: int, retyped: Sequence[int] = ()) -> Dict[str, Any]:
    """What a result keeps of its poses: the top pose's reading and the count of the pool within reach of the TZ (the stored `na_tz`)."""
    top = readings.get(top_run) if top_run is not None else None
    atoms = max((r.n_na for r in readings.values()), default=0)
    return {"tz_atoms": n_tz, "pool": len(readings), "pool_near": sum(1 for r in readings.values() if r.near),
            "pool_captured": sum(1 for r in readings.values() if r.captured), "na_atoms": atoms, "top_run": top_run,
            "top": top.as_doc() if top is not None else None, "retyped": sorted(int(s) for s in retyped),
            "capture_A": CAPTURE_A, "near_A": NEAR_A}


def summarise(stats: Iterable[Tuple[str, Mapping[str, Any]]]) -> Optional[Dict[str, Any]]:
    """The run summary of the stored per-result `na_tz` documents: (molecule, stat) pairs in, one document out (None when nothing was measured)."""
    measured = [(name, s) for name, s in stats if isinstance(s, Mapping) and s.get("pool") is not None]
    if not measured:
        return None
    captured = [name for name, s in measured if (s.get("top") or {}).get("captured")]
    with_na = [name for name, s in measured if (s.get("na_atoms") or 0) > 0]
    pool = sum(int(s.get("pool") or 0) for _, s in measured)
    near = sum(int(s.get("pool_near") or 0) for _, s in measured)
    retyped = [name for name, s in measured if s.get("retyped")]
    doc = {"measured": len(measured), "with_na": len(with_na), "top_captured": len(captured), "captured": sorted(captured)[:50],
           "pool_poses": pool, "pool_near": near, "retyped_molecules": len(retyped), "capture_A": CAPTURE_A, "near_A": NEAR_A}
    doc["text"] = summary_text(doc)
    return doc


def summary_text(doc: Mapping[str, Any]) -> str:
    """The sentence a run summary and a report give for the measurement: what was counted, in the numbers, with no verdict beyond them."""
    n, captured = int(doc["measured"]), int(doc["top_captured"])
    first = (f"{captured} of {n} top-ranked {'pose has' if n == 1 else 'poses have'} an NA-typed atom within {CAPTURE_A:g} Å of a TZ pseudo-atom"
             if captured else f"No top-ranked pose of {n} measured has an NA-typed atom within {CAPTURE_A:g} Å of a TZ pseudo-atom")
    second = (f"{int(doc['pool_near']):,} of {int(doc['pool_poses']):,} poses of the pool have one within {NEAR_A:g} Å")
    tail = (" The AutoDock4Zn grid rewards that contact more than an oxygen coordinating the zinc: read these top poses as a possible artefact "
            "of the grid, not as binding to the zinc." if captured else "")
    return f"{first}; {second}.{tail}"


# ---- a metal and the oxygens around it (the redock criterion) --------------------------------------------------------------------
def metal_coordination(oxygens: Sequence[Point], metals: Sequence[Point], reach: float = COORDINATION_A,
                       needed: int = COORDINATION_OXYGENS) -> Dict[str, Any]:
    """Whether `needed` oxygens lie within `reach` of one metal atom, and how close the nearest ones are.

    `closest_A` lists the distances of the nearest oxygens to the nearest metal, so a pose that misses reads as a number and not only as a
    "no" (an NA-TZ capture leaves the hydroxamate oxygens 4 to 5 A away).
    """
    entries: List[Dict[str, Any]] = []
    for metal in metals:
        distances = sorted(round(_dist(o, metal), 2) for o in oxygens)
        within = sum(1 for d in distances if d <= reach)
        entries.append({"coordinated": within >= needed, "n_oxygens": within, "closest_A": distances[:needed],
                        "metal_distance_A": distances[0] if distances else None})
    if not entries:
        return {"coordinated": False, "n_oxygens": 0, "closest_A": [], "metal_distance_A": None}
    return max(entries, key=lambda e: (e["coordinated"], e["n_oxygens"], -(e["metal_distance_A"] if e["metal_distance_A"] is not None else 99.0)))
