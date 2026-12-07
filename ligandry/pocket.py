"""Box suggestion, box checks, cost price tag and the geometric pocket scan (NEW.POCKET, UX_SPEC 4.2).

Everything here is computed on the server from the target's atom table (`prep/receptor_analysis.atom_table_of`: the model,
chains and residues the target's choices give), so the page contains no rule (L2). Every ceiling that belongs to an engine is read from the engine object
(`Engine.constraints()`, the engine module's own statement of what it refuses, with its evidence) and, when a probe or
the engine's headers were stored for it (`plan.limits`), from that document; this module holds **no engine number**.
The `source` of a limit follows API_CONTRACT 2.5: `probe` or `headers` when such a document exists, `table` when the
number comes from the engine module's table of observations, `engine_docs` when the engine quotes its documentation,
`unknown` when nothing is known.

Sizes are in angstrom. A box is snapped so each edge is an even number of grid intervals (AutoGrid wants even
counts); the grid reported to the user is exactly the one `GridSpec.from_box` gives a run, so the two never differ.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, NamedTuple, Optional, Sequence, Tuple

import numpy as np

from .engines.base import Box, REGISTRY
from .prep.grid import DEFAULT_LIGAND_TYPES, GridSpec

DEFAULT_PADDING = 4.0            # GNINA's own autobox_add default [N engine-params 3.2]
DEFAULT_SPACING = 0.375
SIZE_MIN, SIZE_MAX = 8.0, 120.0  # the control's accepted range (4.2); outside it the box is invalid, not merely warned
NEAR_PROTEIN_ANGSTROM = 4.0      # a box lattice point this close to a protein heavy atom counts as "near protein"
BURIED_WARN_FRACTION = 0.15      # BOX-BURIED threshold proposed in 4.2, to be calibrated [I]
CENTRE_OUTSIDE_ANGSTROM = 10.0   # BOX-CENTRE: centre further than this outside the protein's bounding box
MOLECULE_CLEARANCE_ANGSTROM = 4.0  # ADG-BOX-SMALL: an edge must exceed the longest molecule + this [I]
CHECK_LATTICE_ANGSTROM = 2.0
MAX_RESIDUES_LISTED = 400

# Measured on this host for the thesis receptor (trypanothione reductase, 9,138 PDBQT atoms), 31 ligands, 20 runs
# [N engine-params.md 2.2.1]: (grid points on the long axis cubed is what the time follows, so the key is total points).
TR_MEASUREMENTS = [  # (total grid points, autogrid seconds, maps on disk in MB, edge description)
    (81 * 71 * 71, 9.0, 36.0, "30 x 26.25 x 26.25 A (thesis pocket)"),
    (121 ** 3, 34.0, 141.0, "45 A cube"),
    (161 ** 3, 73.0, 289.0, "60 A cube"),
    (241 ** 3, 203.0, 711.0, "90 A cube"),
]
TR_PDBQT_ATOMS = 9138
TR_HEAVY_ATOMS = 7474               # tr.pdb: 14,938 atoms of which 7,464 hydrogens [N]
FRAGMENT_HEAVY_ATOMS, FRAGMENT_SECONDS_30A = 81, 0.6     # [N engine-params A.2]: the 81-atom fragment, 30 A box
# AutoGrid time grows with receptor size: about 15 times more on the real protein than on the fragment for the same box
RECEPTOR_SIZE_EXPONENT = math.log(9.0 / FRAGMENT_SECONDS_30A) / math.log(TR_HEAVY_ATOMS / FRAGMENT_HEAVY_ATOMS)
BYTES_PER_MAP_POINT = 8.0           # AutoGrid maps are text: 5 to 9 bytes per value in the measured files
TR_ORIGINAL_SHA256 = "24a01a4ccd8a841baca67e41b97e564ebe09faaa25671d2de8e85aca1ddbcd13"   # sha256 of the thesis tr.pdb

# Capability tokens (engines/base.py) that say an engine reads the box; an engine with none of them and a `box`
# constraint saying it is not used (DynamicBind) or a co-folding engine (Boltz-2) ignores the box.
BOX_CAPABILITIES = ("needs_box", "needs_box_or_reference", "needs_grid_maps")
# `Engine.constraints()` sources that are the engine module's own table of what it observed or was told, so the
# contract source is `table`; `probe` and `headers` only come from a stored limits document (plan.limits).
TABLE_SOURCES = ("engine_message", "measurement", "inference", "adapter", "table")

_RES_REF = re.compile(r"^(?:(?P<chain>[A-Za-z0-9]{1,4}):)?(?:[A-Z]{3})?(?P<lo>-?\d+)(?:-(?P<hi>-?\d+))?(?P<icode>[A-Z])?$")


class BoxError(ValueError):
    """The request cannot produce a box (no such group, empty selection, bad text); `code` is the stable id."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class ResidueRef(NamedTuple):
    """One reference of a residue list (`parse_residue_selection`): `A:461`, `A:461A` or the range `A:10-20`."""
    chain: Optional[str]
    first: int
    last: int
    icode: str = ""           # the insertion code written after the number (after the last number of a range); "" = none written
    span: bool = False        # written as a range


# ---- the atom table -------------------------------------------------------------------------------
class AtomTable:
    """Column arrays of one model; built once per target and cached as JSON by `ligandry.targets`."""

    def __init__(self, d: Dict[str, list]):
        self.xyz = np.array([d["x"], d["y"], d["z"]], dtype=float).T if d["x"] else np.zeros((0, 3))
        self.chain = np.array(d["chain"], dtype=object)
        self.resseq = np.array(d["resseq"], dtype=int)
        self.icode = np.array([(c or "").strip() for c in d["icode"]], dtype=object)       # "" = no insertion code
        self.resname = np.array(d["resname"], dtype=object)
        self.name = np.array(d["name"], dtype=object)
        self.element = np.array(d["element"], dtype=object)
        self.hetero = np.array(d["hetero"], dtype=bool)
        self.water = np.array(d["water"], dtype=bool)
        self.hydrogen = np.array([e in ("H", "D") for e in d["element"]], dtype=bool)

    def __len__(self) -> int:
        return len(self.xyz)

    @property
    def protein(self) -> np.ndarray:
        """Heavy atoms of the polymer (what "near protein" and the pocket scan look at)."""
        return ~self.hetero & ~self.water & ~self.hydrogen

    def group(self, resname: str, chain: Optional[str] = None, resseq: Optional[int] = None) -> np.ndarray:
        mask = (self.resname == resname.upper()) & ~self.hydrogen
        if chain:
            mask &= self.chain == chain
        if resseq is not None:
            mask &= self.resseq == resseq
        return mask

    def residues(self, refs: Sequence[ResidueRef]) -> np.ndarray:
        """The atoms (hydrogens and waters left out) of the residues the references name. A reference without a range names the
        residue with that number and that insertion code (none when none is written); a range names every residue numbered from its
        first to its last, insertion codes included, and a code at its end stops the last number there (API_CONTRACT 5.6)."""
        mask = np.zeros(len(self), dtype=bool)
        for chain, first, last, icode, span in refs:
            if span:
                m = (self.resseq >= first) & (self.resseq <= last)
                if icode:
                    m &= ~((self.resseq == last) & (self.icode > icode))      # "" sorts before "A": 461A keeps 461 and 461A, not 461B
            else:
                m = (self.resseq == first) & (self.icode == icode)
            m &= ~self.hydrogen & ~self.water
            if chain:
                m &= self.chain == chain
            mask |= m
        return mask

    def residue_ids(self, mask: np.ndarray) -> List[str]:
        seen: Dict[str, None] = {}
        for c, rn, rs, ic in zip(self.chain[mask], self.resname[mask], self.resseq[mask], self.icode[mask]):
            seen.setdefault(f"{c}:{rn}{rs}{ic}", None)
        return list(seen)


def parse_residue_selection(text: str) -> List[ResidueRef]:
    """`A:461, A:461A, B:466, A:10-20, 455` -> [ResidueRef(chain or None, first, last, insertion code, written as a range)]; raises
    BoxError on text it cannot read.

    A reference names a residue as the structure does, `chain:number` and the insertion code when it has one (the contract's
    `chain:resnum[icode]`, 5.6): `A:461A` is the residue inserted after 461 and `A:461` is 461 itself, not 461A, so the ids the server
    returns (`A:THR461A`) select exactly what they name. A range takes every residue numbered in it, insertion codes included; a code at
    its end (`A:10-20B`) stops the last number there. A range written backwards (`A:20-10`) is read the other way round, but not when
    it carries a code: the code would belong to the wrong end."""
    refs = []
    for token in re.split(r"[,\s;]+", text.strip()):
        if not token:
            continue
        m = _RES_REF.match(token)
        if not m:
            raise BoxError("BOX-PICK-TEXT", f"'{token}' is not a residue: write chain:number, for example A:461 or A:10-20")
        lo = int(m.group("lo"))
        span = m.group("hi") is not None
        hi = int(m.group("hi")) if span else lo
        icode = m.group("icode") or ""
        if span and icode and hi < lo:
            raise BoxError("BOX-PICK-TEXT", f"'{token}' is not a residue: write chain:number, for example A:461 or A:10-20")
        refs.append(ResidueRef(m.group("chain"), min(lo, hi), max(lo, hi), icode, span))
    if not refs:
        raise BoxError("BOX-PICK-EMPTY", "No residues were given.")
    return refs


# ---- reference molecule files (SDF, PDB, MOL2 already placed in the protein frame) ----------------------
def reference_coordinates(text: str, filename: str = "") -> np.ndarray:
    """Heavy-atom coordinates of a small-molecule file in the receptor frame (SDF V2000, PDB/PDBQT, MOL2)."""
    name = filename.lower()
    lines = text.splitlines()
    pts: List[Tuple[float, float, float]] = []
    if "@<TRIPOS>ATOM" in text:
        block = text.split("@<TRIPOS>ATOM", 1)[1].split("@<TRIPOS>", 1)[0]
        for line in block.splitlines():
            parts = line.split()
            if len(parts) >= 6 and not parts[5].upper().startswith("H"):
                pts.append((float(parts[2]), float(parts[3]), float(parts[4])))
    elif any(l.startswith(("ATOM", "HETATM")) for l in lines) and not name.endswith((".sdf", ".sd", ".mol")):
        for line in lines:
            if line.startswith(("ATOM", "HETATM")):
                element = line[76:78].strip() if len(line) >= 78 else line[12:16].strip()[:1]
                if element.upper() in ("H", "HD"):
                    continue
                pts.append((float(line[30:38]), float(line[38:46]), float(line[46:54])))
    else:
        try:
            natoms = int(lines[3][:3])
        except (IndexError, ValueError):
            raise BoxError("BOX-REF-UNREADABLE", "The reference file is not an SDF, PDB or MOL2 file we can read.")
        for line in lines[4:4 + natoms]:
            if line[31:34].strip().upper() != "H":
                pts.append((float(line[0:10]), float(line[10:20]), float(line[20:30])))
    if not pts:
        raise BoxError("BOX-REF-EMPTY", "No heavy atoms were found in the reference file.")
    return np.array(pts, dtype=float)


# ---- box geometry ----------------------------------------------------------------------------------
def fmt_angstrom(value: float) -> str:
    """`30.0`, `26.25`, `18.75`: at most two decimals, at least one."""
    text = f"{value:.2f}".rstrip("0")
    return text + "0" if text.endswith(".") else text


def snap_size(size: Sequence[float], spacing: float = DEFAULT_SPACING, mode: str = "nearest") -> Tuple[List[float], List[str]]:
    """Sizes snapped to an even number of grid intervals; notes name each change (`Snapped from 30.2 to 30.0 Å`).

    `nearest` is for a size the user typed (the box stays as close as possible to what was asked); `up` is for a box
    built around a selection, so the selection plus its padding always fits and the padding is never silently cut.
    """
    out, notes = [], []
    for s in size:
        pairs = float(s) / spacing / 2.0
        n = max(2, (int(math.ceil(pairs - 1e-6)) if mode == "up" else int(round(pairs))) * 2)
        snapped = round(n * spacing, 4)
        if abs(snapped - float(s)) >= 0.05:
            notes.append(f"Snapped from {fmt_angstrom(float(s))} to {fmt_angstrom(snapped)} Å: sizes are multiples of 2 spacings.")
        out.append(snapped)
    return out, notes


def grid_for(center: Sequence[float], size: Sequence[float], spacing: float = DEFAULT_SPACING) -> GridSpec:
    """The grid a run would build for this box (the same call the preparation stage makes)."""
    return GridSpec.from_box(Box(tuple(float(c) for c in center), tuple(float(s) for s in size)), spacing)


def _extent(points: np.ndarray, padding: float, cube: bool = False) -> Tuple[List[float], List[float]]:
    lo, hi = points.min(axis=0), points.max(axis=0)
    center = (lo + hi) / 2.0
    size = (hi - lo) + 2.0 * padding
    if cube:
        size = np.full(3, size.max())
    return [round(float(c), 3) for c in center], [round(float(s), 3) for s in size]


@dataclass
class Suggestion:
    mode: str
    center: List[float]
    size: List[float]
    rationale: str
    padding: float
    selection_atoms: int = 0
    selection: List[str] = field(default_factory=list)
    snapped_notes: List[str] = field(default_factory=list)
    evidence: str = "measured_here"       # the geometry is computed from the file; the pocket scan is `unverified`
    pocket: Optional[Dict[str, Any]] = None


def suggest(table: AtomTable, mode: str, *, group: Optional[str] = None, chain: Optional[str] = None,
            resseq: Optional[int] = None, residues: Optional[str] = None, reference: Optional[np.ndarray] = None,
            padding: float = DEFAULT_PADDING, spacing: float = DEFAULT_SPACING, cube: bool = False,
            pocket_rank: int = 1, pockets: Optional[List[Dict[str, Any]]] = None) -> Suggestion:
    """A box for one of the six ways: `ligand`, `residues`, `pocket`, `reference`, `blind` (`coordinates` is a no-op)."""
    if not (0.0 <= padding <= 20.0):
        raise BoxError("BOX-PADDING", "Padding must be between 0 and 20 Å.")
    if mode == "ligand":
        if not group:
            raise BoxError("BOX-GROUP", "Say which molecule in the structure the box should surround.")
        mask = table.group(group, chain, resseq)
        if not mask.any():
            raise BoxError("BOX-GROUP", f"No group named {group.upper()} is in the structure.")
        center, size = _extent(table.xyz[mask], padding, cube)
        where = f"{group.upper()}" + (f" in chain {chain}" if chain else "")
        s = Suggestion("ligand", center, size, f"Around {where}: its extent plus {padding:g} Å on every side.", padding,
                       int(mask.sum()), table.residue_ids(mask))
    elif mode == "residues":
        if not residues:
            raise BoxError("BOX-PICK-EMPTY", "No residues were given.")
        mask = table.residues(parse_residue_selection(residues))
        if not mask.any():
            raise BoxError("BOX-PICK-MISSING", f"None of the residues '{residues}' is in the structure.")
        center, size = _extent(table.xyz[mask], padding, cube)
        ids = table.residue_ids(mask)
        s = Suggestion("residues", center, size, f"Around {len(ids)} residues you chose, plus {padding:g} Å.", padding,
                       int(mask.sum()), ids)
    elif mode == "reference":
        if reference is None or len(reference) == 0:
            raise BoxError("BOX-REF-EMPTY", "Upload a reference molecule placed in the protein frame.")
        center, size = _extent(reference, padding, cube)
        s = Suggestion("reference", center, size, f"Around your reference molecule ({len(reference)} heavy atoms) plus {padding:g} Å.",
                       padding, int(len(reference)))
    elif mode == "blind":
        mask = table.protein
        if not mask.any():
            raise BoxError("BOX-NO-PROTEIN", "There is no protein to put a box around.")
        center, size = _extent(table.xyz[mask], padding, cube)
        s = Suggestion("blind", center, size, "The whole protein plus padding. Searching the whole protein is slower, and scores "
                       "from different boxes answer different questions. Do not rank them together.", padding, int(mask.sum()))
    elif mode == "pocket":
        found = pockets if pockets is not None else pocket_scan(table)
        if not found:
            raise BoxError("BOX-NO-POCKET", "The geometric scan found no buried cavity. Choose residues or a molecule instead.")
        if not (1 <= pocket_rank <= len(found)):
            raise BoxError("BOX-NO-POCKET", f"The scan found {len(found)} pockets; there is no pocket number {pocket_rank}.")
        p = found[pocket_rank - 1]
        pts = np.array(p["points"]) if "points" in p else np.array([p["center"]])
        center, size = _extent(pts, padding, cube)
        s = Suggestion("pocket", center, size, "Suggestions from a geometric scan. They are starting points, not predictions "
                       "of where your molecules bind.", padding, int(len(pts)), p.get("residues", []), evidence="unverified",
                       pocket={k: v for k, v in p.items() if k != "points"})
    else:
        raise BoxError("BOX-MODE", f"Unknown way to make a box: {mode}.")
    # a box around a selection snaps up, so the selection plus its padding always fits; the whole-protein box snaps
    # to the nearest even count (its padding is generous and the control's ceiling cuts it anyway)
    s.size, s.snapped_notes = snap_size([min(max(sz, SIZE_MIN), SIZE_MAX) for sz in s.size], spacing,
                                        mode="nearest" if mode == "blind" else "up")
    return s


# ---- limits read from the engines -------------------------------------------------------------------------------
def _from_constraints(engine: Any) -> Dict[str, Any]:
    """The box ceilings an engine states about itself (`Engine.constraints()`), in this module's keys, each with the
    evidence and the basis the engine gave for it."""
    constraints = getattr(engine, "constraints", None)
    if not callable(constraints):
        return {}
    try:
        rows = {c.get("id"): c for c in constraints() or []}
    except Exception:                                   # noqa: BLE001  an engine that cannot describe itself does not break a check
        return {}
    found: Dict[str, Any] = {}
    used: List[Dict[str, Any]] = []
    if rows.get("grid_points_per_axis", {}).get("max"):
        found["max_grid_points_per_axis"] = int(rows["grid_points_per_axis"]["max"])
        used.append(rows["grid_points_per_axis"])
    if "grid_spacing_A" in rows:
        c = rows["grid_spacing_A"]
        if c.get("max"):
            found["max_spacing_angstrom"] = float(c["max"])
        if c.get("warn_above"):
            found["warn_spacing_angstrom"] = float(c["warn_above"])
        used.append(c)
    if "box_edge_A" in rows:
        c = rows["box_edge_A"]
        if c.get("warn_above"):
            found["warn_edge_angstrom"] = float(c["warn_above"])
        if c.get("max"):
            found["max_edge_angstrom"] = float(c["max"])
        if c.get("max_by_variant"):
            found["max_edge_angstrom_by_variant"] = dict(c["max_by_variant"])
            found["max_edge_angstrom"] = min(float(v) for v in c["max_by_variant"].values())
        used.append(c)
    if "box" in rows and rows["box"].get("max") is None:
        found["uses_box"] = False
        used.append(rows["box"])
    if used:
        sources = {str(c.get("source")) for c in used}
        found["source"] = "engine_docs" if sources == {"engine_docs"} else "table"
        found["evidence"] = next((c.get("evidence") for c in used if c.get("evidence")), "unverified")
        found["basis"] = "; ".join(str(c.get("basis")) for c in used if c.get("basis"))[:400]
    return found


def _uses_box(engine: Any, found: Dict[str, Any]) -> bool:
    if "uses_box" in found:
        return bool(found["uses_box"])
    caps = set(getattr(engine, "capabilities", ()) or ())
    if any(c in caps for c in BOX_CAPABILITIES):
        return True
    return not ("co_folds" in caps or "needs_smiles" in caps)


def _stored_limits(engine_id: str, prefix: Optional[Any], data_dir: Optional[Any]) -> Optional[Dict[str, Any]]:
    """The probe or headers document stored for the engine (`plan.limits`), read from disk only: a check never probes."""
    try:
        from .paths import get_data
        from .plan import limits as plan_limits
        found = plan_limits.load_limits(data_dir or get_data(), engine_id)
    except Exception:                                   # noqa: BLE001  no plan module, no data folder: nothing stored
        return None
    return found.to_dict() if found is not None else None


def engine_box_limits(engine_id: str, prefix: Optional[Any] = None, data_dir: Optional[Any] = None) -> Dict[str, Any]:
    """Per-engine box ceilings read from the engine (API_CONTRACT 2.5): `uses_box`, the ceilings the engine states,
    `source` (`probe` | `headers` | `table` | `engine_docs` | `unknown`), `evidence`, `basis`, `engine_version`,
    `checked_at`. This module types no number of its own."""
    engine = REGISTRY.get(engine_id)
    if engine is None:
        return {"uses_box": True, "source": "unknown", "evidence": "unverified", "engine_version": None, "checked_at": None,
                "basis": f"no engine '{engine_id}' is installed or registered, so no ceiling is known"}
    found = _from_constraints(engine)
    doc: Dict[str, Any] = {"uses_box": _uses_box(engine, found), "source": found.get("source", "unknown"),
                           "evidence": found.get("evidence", "unverified"), "engine_version": None, "checked_at": None,
                           "basis": found.get("basis") or "the engine states no box ceiling"}
    doc.update({k: v for k, v in found.items() if k not in ("source", "evidence", "basis", "uses_box")})
    stored = _stored_limits(engine_id, prefix, data_dir)
    if stored:
        doc["engine_version"], doc["checked_at"] = stored.get("engine_version"), stored.get("checked_at")
        if stored.get("source") in ("probe", "headers") and stored.get("max_grid_points"):
            doc["source"] = stored["source"]
            doc["evidence"] = "measured_here" if stored["source"] == "probe" else "engine_docs"
    return doc


# ---- checks ----------------------------------------------------------------------------------------------
@dataclass
class Check:
    id: str
    level: str                 # ok | info | warn | block | invalid
    text: str
    engine: Optional[str] = None
    fix: Optional[str] = None
    evidence: Optional[str] = None


def _near_protein_fraction(table: AtomTable, center: np.ndarray, size: np.ndarray) -> Tuple[float, int]:
    """Fraction of a 2 A lattice over the box with a protein heavy atom within NEAR_PROTEIN_ANGSTROM."""
    lo, hi = center - size / 2.0, center + size / 2.0
    axes = [np.arange(lo[i], hi[i] + 1e-6, CHECK_LATTICE_ANGSTROM) for i in range(3)]
    if any(len(a) == 0 for a in axes):
        return 0.0, 0
    pts = np.array(np.meshgrid(*axes, indexing="ij")).reshape(3, -1).T
    prot = table.xyz[table.protein]
    if len(prot) == 0:
        return 0.0, len(pts)
    margin = NEAR_PROTEIN_ANGSTROM
    near_box = np.all((prot >= lo - margin) & (prot <= hi + margin), axis=1)
    prot = prot[near_box]
    if len(prot) == 0:
        return 0.0, len(pts)
    close = np.zeros(len(pts), dtype=bool)
    for start in range(0, len(pts), 512):
        chunk = pts[start:start + 512]
        d2 = ((chunk[:, None, :] - prot[None, :, :]) ** 2).sum(axis=2)
        close[start:start + 512] = (d2 <= margin ** 2).any(axis=1)
    return float(close.mean()), len(pts)


def _inside(points: np.ndarray, center: np.ndarray, size: np.ndarray) -> np.ndarray:
    return np.all(np.abs(points - center) <= size / 2.0 + 1e-6, axis=1)


def cost_estimate(points: Tuple[int, int, int], receptor_heavy_atoms: Optional[int], ligand_types: int = len(DEFAULT_LIGAND_TYPES),
                  receptor_sha256: Optional[str] = None) -> Dict[str, Any]:
    """Maps size and AutoGrid time: interpolated on the measured TR table for the TR protein, else an estimate."""
    total = int(points[0]) * int(points[1]) * int(points[2])
    n_maps = ligand_types + 2
    is_tr = receptor_sha256 is not None and receptor_sha256 == TR_ORIGINAL_SHA256
    xs = [m[0] for m in TR_MEASUREMENTS]
    secs = float(np.interp(total, xs, [m[1] for m in TR_MEASUREMENTS]))
    mbs = float(np.interp(total, xs, [m[2] for m in TR_MEASUREMENTS]))
    beyond = total > xs[-1]
    if beyond:                                                          # beyond the table: extend linearly in points
        secs = TR_MEASUREMENTS[-1][1] * total / xs[-1]
        mbs = TR_MEASUREMENTS[-1][2] * total / xs[-1]
    if is_tr:
        measured = next((m for m in TR_MEASUREMENTS if m[0] == total), None)
        if measured is not None:                                        # exactly a box whose maps were built here
            return {"grid_points": total, "maps": n_maps, "maps_mb": round(measured[2] * n_maps / 10.0, 1),
                    "autogrid_seconds": round(measured[1], 1), "evidence": "measured_here",
                    "basis": f"Measured on this protein (9,138 receptor atoms) on this computer for the {measured[3]} box "
                             "[engine-params.md 2.2.1]; the first build only, then cached."}
        return {"grid_points": total, "maps": n_maps, "maps_mb": round(mbs * n_maps / 10.0, 1), "autogrid_seconds": round(secs, 1),
                "evidence": "estimate", "basis": ("Extended beyond" if beyond else "Interpolated on") + " the box-size table measured "
                "on this protein (9,138 receptor atoms) on this computer [engine-params.md 2.2.1]; these maps were never built here."}
    if receptor_heavy_atoms:
        factor = (receptor_heavy_atoms / TR_HEAVY_ATOMS) ** RECEPTOR_SIZE_EXPONENT
    else:
        factor = 1.0
    return {"grid_points": total, "maps": n_maps, "maps_mb": round(total * n_maps * BYTES_PER_MAP_POINT / 1e6, 1),
            "autogrid_seconds": round(secs * factor, 1), "evidence": "estimate",
            "basis": f"Scaled from the trypanothione reductase measurements by receptor size "
                     f"({receptor_heavy_atoms or 'unknown'} heavy atoms; AutoGrid time grew about 15 times from an 81-atom fragment to the "
                     f"7,474-atom protein); maps at {BYTES_PER_MAP_POINT:g} bytes per grid point."}


def check_box(table: AtomTable, center: Sequence[float], size: Sequence[float], spacing: float = DEFAULT_SPACING, *,
              engines: Iterable[str] = ("autodock-gpu", "gnina"), picked: Optional[np.ndarray] = None,
              reference: Optional[np.ndarray] = None, longest_molecule_angstrom: Optional[float] = None,
              receptor_heavy_atoms: Optional[int] = None, receptor_sha256: Optional[str] = None,
              ligand_types: int = len(DEFAULT_LIGAND_TYPES), protein_bbox: Optional[Dict[str, List[float]]] = None) -> Dict[str, Any]:
    """Every readout and check of the Pocket step for one box; thresholds come from `engine_box_limits`."""
    checks: List[Check] = []
    center_a = np.array([float(c) for c in center])
    size_in = [float(s) for s in size]
    invalid = [s for s in size_in if not (SIZE_MIN <= s <= SIZE_MAX)]
    if invalid:
        checks.append(Check("BOX-SIZE", "invalid", f"Each box size must be between {SIZE_MIN:g} and {SIZE_MAX:g} Å."))
    if not (0.05 < spacing <= 2.0):
        checks.append(Check("BOX-SPACING-RANGE", "invalid", "Grid spacing must be above 0.05 and at most 2.0 Å."))
        spacing = DEFAULT_SPACING
    snapped, notes = snap_size([min(max(s, SIZE_MIN), SIZE_MAX) for s in size_in], spacing)
    size_a = np.array(snapped)
    grid = grid_for(center_a, snapped, spacing)
    points = tuple(n + 1 for n in grid.npts)
    volume = float(np.prod(size_a))

    # residues inside the box
    prot = table.protein
    inside = _inside(table.xyz, center_a, size_a) & prot
    residues_inside = table.residue_ids(inside)
    histidines_inside = [r for r in residues_inside if r.split(":")[1][:3] in ("HIS", "HID", "HIE", "HIP", "HSD", "HSE", "HSP")]
    # picked residues or molecule
    picked_fraction = None
    if picked is not None and picked.any():
        picked_fraction = float(_inside(table.xyz[picked], center_a, size_a).mean())
        if picked_fraction >= 1.0 - 1e-9:
            checks.append(Check("BOX-PICK-IN", "ok", "Box contains the picked residues"))
        else:
            checks.append(Check("BOX-PICK-IN", "warn", f"Part of what you picked is outside the box ({picked_fraction:.0%} inside). [Grow box]",
                                fix="grow"))
    reference_fraction = None
    if reference is not None and len(reference):
        reference_fraction = float(_inside(reference, center_a, size_a).mean())
        if reference_fraction < 1.0 - 1e-9:
            checks.append(Check("BOX-REF-IN", "warn", "Part of your reference molecule is outside the box. [Grow box]", fix="grow"))
        else:
            checks.append(Check("BOX-REF-IN", "ok", "Box contains the reference molecule"))
    near_fraction, lattice_points = _near_protein_fraction(table, center_a, size_a)
    if near_fraction < BURIED_WARN_FRACTION:
        checks.append(Check("BOX-BURIED", "warn", f"Only {near_fraction:.0%} of the box is near the protein. Most of it is empty solvent.",
                            evidence="unverified"))
    else:
        checks.append(Check("BOX-BURIED", "ok", f"{near_fraction:.0%} of the box is near protein", evidence="unverified"))
    centre_outside = 0.0
    if prot.any():
        bbox_lo, bbox_hi = table.xyz[prot].min(axis=0), table.xyz[prot].max(axis=0)
        if protein_bbox:
            bbox_lo, bbox_hi = np.array(protein_bbox["min"]), np.array(protein_bbox["max"])
        gap = np.maximum(bbox_lo - center_a, 0) + np.maximum(center_a - bbox_hi, 0)
        centre_outside = float(np.linalg.norm(gap))
        if centre_outside > CENTRE_OUTSIDE_ANGSTROM:
            checks.append(Check("BOX-CENTRE", "warn", "The box is mostly outside the protein."))
    if longest_molecule_angstrom is not None:
        short = [s for s in snapped if s < longest_molecule_angstrom + MOLECULE_CLEARANCE_ANGSTROM]
        if short:
            checks.append(Check("ADG-BOX-SMALL", "warn", f"The longest molecule ({longest_molecule_angstrom:.1f} Å) plus "
                                f"{MOLECULE_CLEARANCE_ANGSTROM:g} Å does not fit an edge of {min(short):.1f} Å.", evidence="unverified"))
    else:
        checks.append(Check("ADG-BOX-SMALL", "info", "Longest molecule + 4 Å is checked at step 3"))

    # per-engine ceilings
    engine_status: Dict[str, Dict[str, Any]] = {}
    for eid in engines:
        lim = engine_box_limits(eid)
        status = "ok"
        if not lim.get("uses_box", True):
            engine_status[eid] = {"status": "not_used", "limits": lim}
            continue
        max_points = lim.get("max_grid_points_per_axis")
        if max_points and max(points) > max_points:
            edge = max(snapped)
            max_edge = (max_points - 1) * spacing
            checks.append(Check("ADG-BOX-MAX" if eid == "autodock-gpu" else f"{eid.upper()}-BOX-MAX", "block",
                                f"This box is {edge:.1f} Å wide. {REGISTRY[eid].name if eid in REGISTRY else eid} supports at most "
                                f"{max_points} grid points per side, which is {max_edge:.2f} Å at {spacing:g} Å spacing. "
                                f"Make the box smaller or the spacing coarser.", engine=eid, evidence=lim.get("evidence")))
            status = "blocked"
        warn_edge = lim.get("warn_edge_angstrom")
        if warn_edge and max(snapped) > warn_edge and eid == "autodock-gpu":
            checks.append(Check("ADG-BOX-BIG", "warn", "Large box: building maps takes minutes and uses hundreds of MB. Scores from a "
                                "large box are not comparable with scores from a pocket box.", engine=eid, evidence=lim.get("evidence")))
            status = "warn" if status == "ok" else status
        max_edge_a = lim.get("max_edge_angstrom")
        if max_edge_a and max(snapped) > max_edge_a:
            checks.append(Check("VG-BOX" if eid == "vina-gpu" else f"{eid.upper()}-BOX", "block",
                                f"{REGISTRY[eid].name if eid in REGISTRY else eid} stops at {max_edge_a:g} Å for this algorithm.",
                                engine=eid, evidence=lim.get("evidence")))
            status = "blocked"
        max_sp = lim.get("max_spacing_angstrom")
        warn_sp = lim.get("warn_spacing_angstrom")
        if max_sp and spacing > max_sp:
            checks.append(Check("ADG-SPACING", "block", f"{REGISTRY[eid].name if eid in REGISTRY else eid} does not support spacing above {max_sp:g} Å.",
                                engine=eid, evidence=lim.get("evidence")))
            status = "blocked"
        elif warn_sp and spacing > warn_sp:
            checks.append(Check("ADG-SPACING", "warn", "Coarse maps lose accuracy.", engine=eid, evidence=lim.get("evidence")))
            status = "warn" if status == "ok" else status
        engine_status[eid] = {"status": status, "limits": lim}

    cost = cost_estimate(points, receptor_heavy_atoms, ligand_types, receptor_sha256)
    return {
        "center": [round(float(c), 3) for c in center_a], "size": snapped, "size_as_given": size_in, "snapped_notes": notes,
        "spacing": spacing, "intervals": list(grid.npts), "points": list(points),
        "readout": f"{grid.npts[0]} x {grid.npts[1]} x {grid.npts[2]} intervals = {points[0]} x {points[1]} x {points[2]} grid points",
        "volume_angstrom3": round(volume, 1),
        "residues_inside": {"count": len(residues_inside), "ids": residues_inside[:MAX_RESIDUES_LISTED],
                            "truncated": len(residues_inside) > MAX_RESIDUES_LISTED},
        "histidines_inside": histidines_inside,
        "picked_inside_fraction": picked_fraction, "reference_inside_fraction": reference_fraction,
        "near_protein_fraction": round(near_fraction, 3), "lattice_points": lattice_points,
        "centre_outside_angstrom": round(centre_outside, 2),
        "checks": [c.__dict__ for c in checks],
        "blocked_engines": sorted(e for e, s in engine_status.items() if s["status"] == "blocked"),
        "engines": engine_status,
        "cost": cost,
        "valid": not any(c.level == "invalid" for c in checks),
    }


# ---- the geometric pocket scan (labelled Not verified) ----------------------------------------------------
_DIRECTIONS = np.array([d for d in np.array(np.meshgrid([-1, 0, 1], [-1, 0, 1], [-1, 0, 1], indexing="ij")).reshape(3, -1).T
                        if np.abs(d).sum() in (1, 3)], dtype=int)       # 6 axes + 8 diagonals = 14 rays

_HYDROPHOBIC_RES = {"ALA", "VAL", "LEU", "ILE", "MET", "PHE", "TRP", "PRO", "CYS"}
_POLAR_RES = {"SER", "THR", "ASN", "GLN", "TYR"}
_AROMATIC_RES = {"PHE", "TYR", "TRP", "HIS", "HID", "HIE", "HIP"}
_CHARGED_RES = {"ASP", "GLU", "LYS", "ARG", "HIS", "HID", "HIE", "HIP"}


def pocket_profile(table: AtomTable, lining: np.ndarray, buriedness: float, volume_a3: float) -> Dict[str, Any]:
    """Physicochemical lining-residue composition and heuristic enclosure/druggability profile (unverified)."""
    seen_res: Dict[Tuple[str, int, str], str] = {}
    for c, rn, rs, ic in zip(table.chain[lining], table.resname[lining], table.resseq[lining], table.icode[lining]):
        seen_res.setdefault((str(c), int(rs), str(ic)), str(rn).upper())
    resnames = list(seen_res.values())
    total = len(resnames)
    hydrophobic = sum(1 for r in resnames if r in _HYDROPHOBIC_RES)
    polar = sum(1 for r in resnames if r in _POLAR_RES)
    aromatic = sum(1 for r in resnames if r in _AROMATIC_RES)
    charged = sum(1 for r in resnames if r in _CHARGED_RES)
    h_frac = round(hydrophobic / total, 3) if total else 0.0
    p_frac = round(polar / total, 3) if total else 0.0
    enclosure = round(min(1.0, max(0.0, float(buriedness))), 2)
    vol_factor = (
        min(1.0, max(0.0, float(volume_a3) / 500.0))
        if float(volume_a3) <= 1200.0
        else max(0.3, 1.0 - (float(volume_a3) - 1200.0) / 3000.0)
    )
    druggability = round(min(1.0, max(0.0, 0.45 * enclosure + 0.35 * h_frac + 0.20 * vol_factor)), 2)
    return {
        "hydrophobic_count": hydrophobic,
        "hydrophobic_fraction": h_frac,
        "polar_count": polar,
        "polar_fraction": p_frac,
        "aromatic_count": aromatic,
        "charged_count": charged,
        "enclosure_score": enclosure,
        "druggability_index": druggability,
        "evidence": "unverified",
    }


def pocket_scan(table: AtomTable, lattice: float = 1.5, probe_angstrom: float = 2.6, shell_angstrom: float = 6.0,
                ray_length_angstrom: float = 12.0, min_buried_rays: int = 12, min_points: int = 12,
                max_pockets: int = 5) -> List[Dict[str, Any]]:
    """Ranked buried cavities from a ray-casting scan over a lattice (LIGSITE-like). Not verified against known sites.

    A lattice point is free when no protein heavy atom is within `probe_angstrom`, in the shell when one is within
    `shell_angstrom`, and buried when at least `min_buried_rays` of 14 rays hit protein within `ray_length_angstrom`.
    Connected buried points form a pocket; pockets are ranked by their number of points.
    """
    prot = table.xyz[table.protein]
    if len(prot) < 4:
        return []
    lo = prot.min(axis=0) - shell_angstrom
    hi = prot.max(axis=0) + shell_angstrom
    shape = tuple(int(math.ceil((hi[i] - lo[i]) / lattice)) + 1 for i in range(3))
    if np.prod(shape) > 12_000_000:
        lattice *= 2.0
        shape = tuple(int(math.ceil((hi[i] - lo[i]) / lattice)) + 1 for i in range(3))
    occupied = np.zeros(shape, dtype=bool)
    shell = np.zeros(shape, dtype=bool)
    idx = np.floor((prot - lo) / lattice).astype(int)
    for radius, target in ((probe_angstrom, occupied), (shell_angstrom, shell)):
        r = int(math.ceil(radius / lattice))
        offsets = np.array(np.meshgrid(*[np.arange(-r, r + 1)] * 3, indexing="ij")).reshape(3, -1).T
        offsets = offsets[np.linalg.norm(offsets * lattice, axis=1) <= radius + lattice * 0.5]
        for off in offsets:
            cells = idx + off
            ok = np.all((cells >= 0) & (cells < np.array(shape)), axis=1)
            target[cells[ok, 0], cells[ok, 1], cells[ok, 2]] = True
    candidates = np.argwhere(shell & ~occupied)
    if len(candidates) == 0:
        return []
    steps = int(ray_length_angstrom / lattice)
    hits = np.zeros(len(candidates), dtype=int)
    for d in _DIRECTIONS:
        hit = np.zeros(len(candidates), dtype=bool)
        for k in range(1, steps + 1):
            cells = candidates + k * d
            ok = np.all((cells >= 0) & (cells < np.array(shape)), axis=1)
            sub = np.zeros(len(candidates), dtype=bool)
            sub[ok] = occupied[cells[ok, 0], cells[ok, 1], cells[ok, 2]]
            hit |= sub
        hits += hit
    buried = candidates[hits >= min_buried_rays]
    buried_hits = hits[hits >= min_buried_rays]
    if len(buried) == 0:
        return []
    # connected components (6-neighbour) with union-find over the buried cells
    key = {tuple(c): i for i, c in enumerate(map(tuple, buried))}
    parent = list(range(len(buried)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, c in enumerate(buried):
        for d in _DIRECTIONS[np.abs(_DIRECTIONS).sum(axis=1) == 1]:
            j = key.get((c[0] + d[0], c[1] + d[1], c[2] + d[2]))
            if j is not None:
                parent[find(i)] = find(j)
    groups: Dict[int, List[int]] = {}
    for i in range(len(buried)):
        groups.setdefault(find(i), []).append(i)
    pockets = []
    for members in sorted(groups.values(), key=len, reverse=True):
        if len(members) < min_points:
            break
        pts = lo + buried[members] * lattice
        centre = pts.mean(axis=0)
        near = np.all(np.abs(table.xyz - centre) <= (pts.max(axis=0) - pts.min(axis=0)) / 2 + 4.0, axis=1) & table.protein
        d2 = ((table.xyz[near][:, None, :] - pts[None, :, :]) ** 2).sum(axis=2) if near.any() else np.zeros((0, 0))
        lining = np.zeros(len(table), dtype=bool)
        if d2.size:
            lining[np.flatnonzero(near)[(d2 <= 4.0 ** 2).any(axis=1)]] = True
        vol_a3 = round(len(members) * lattice ** 3, 1)
        buriedness_val = round(float(buried_hits[members].mean()) / len(_DIRECTIONS), 2)
        pockets.append({"rank": len(pockets) + 1, "center": [round(float(v), 2) for v in centre],
                        "extent": [round(float(v), 2) for v in (pts.max(axis=0) - pts.min(axis=0))],
                        "points": pts.round(2).tolist(), "volume_angstrom3": vol_a3,
                        "buriedness": buriedness_val,
                        "residues": table.residue_ids(lining),
                        "profile": pocket_profile(table, lining, buriedness_val, vol_a3),
                        "evidence": "unverified",
                        "note": "Suggestions from a geometric scan. They are starting points, not predictions of where your molecules bind."})
        if len(pockets) >= max_pockets:
            break
    return pockets
