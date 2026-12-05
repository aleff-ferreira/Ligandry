"""Receptor analysis and cleaning worker (NEW.TARGET, UX_SPEC 4.1). Self-contained: no `ligandry` imports.

    python receptor_analysis.py analyse STRUCTURE [--atoms]        -> JSON analysis document on stdout
    python receptor_analysis.py clean STRUCTURE CHOICES.json OUT.pdb [ATOMS.json] -> JSON "what we changed" on stdout;
                                                                      ATOMS.json is the box tools' atom table of the result

It is meant to run with the `rdkit-meeko` env's interpreter, where gemmi reads PDB, mmCIF and gzip files. Without
gemmi (the API's own env) the pure-Python reader handles `.pdb`/`.ent` (and `.gz` of those); mmCIF then needs the
worker env. Both readers produce the same atom records, so one analysis serves both and tests compare them.

The document lists what is in the file and nothing more: chains (kind, residues, sequence), hetero groups with a
role from the bundled lookup (tagged `guess` when the group is not in it), waters, ions, alternate positions, models,
numbering gaps, hydrogens, non-standard residues, disulfides, atom counts and the bounding box. Defaults and
Decisions are the API's business (`ligandry/targets.py`); the worker never decides what to remove.
"""

from __future__ import annotations

import json
import math
import re
import sys
import zlib
from collections import OrderedDict
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

MAX_UNCOMPRESSED_BYTES = 512 << 20   # a structure that unpacks to more is no receptor (the 64 MB upload limit allows 10:1 compression)
MIN_H_FRACTION = 0.2          # same rule as ligandry/prep/receptor.py: below this the file counts as stripped
PEPTIDE_MAX_RESIDUES = 30     # a polymer this short is reported as a peptide, not a protein chain
CA_BREAK_ANGSTROM = 4.5       # consecutive CA atoms further apart than this are a chain break
SS_BOND_ANGSTROM = 2.3

PROTEIN = {"ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE", "LEU", "LYS", "MET", "PHE", "PRO",
           "SER", "THR", "TRP", "TYR", "VAL",
           "HID", "HIE", "HIP", "HSD", "HSE", "HSP", "CYX", "CYM", "ASH", "GLH", "LYN", "ARN"}   # force-field variants
ONE_LETTER = {"ALA": "A", "ARG": "R", "ASN": "N", "ASP": "D", "CYS": "C", "GLN": "Q", "GLU": "E", "GLY": "G",
              "HIS": "H", "ILE": "I", "LEU": "L", "LYS": "K", "MET": "M", "PHE": "F", "PRO": "P", "SER": "S",
              "THR": "T", "TRP": "W", "TYR": "Y", "VAL": "V", "HID": "H", "HIE": "H", "HIP": "H", "HSD": "H",
              "HSE": "H", "HSP": "H", "CYX": "C", "CYM": "C", "ASH": "D", "GLH": "E", "LYN": "K", "ARN": "R"}
# non-standard amino acids and what they are usually treated as (the Decision offers "treat as X" or "remove")
NONSTANDARD = {"MSE": "MET", "SEP": "SER", "TPO": "THR", "PTR": "TYR", "CSO": "CYS", "CME": "CYS", "CSD": "CYS",
               "OCS": "CYS", "HYP": "PRO", "KCX": "LYS", "MLY": "LYS", "M3L": "LYS", "LLP": "LYS", "PCA": "GLU",
               "CGU": "GLU", "ALY": "LYS", "MLZ": "LYS", "SAC": "SER", "FME": "MET", "ABA": "ALA", "AIB": "ALA"}
# the heavy atoms of the standard residues a modified residue is treated as: what "treat as" keeps, anything else is dropped
_BACKBONE = ("N", "CA", "C", "O", "OXT")
PARENT_ATOMS = {
    "ALA": _BACKBONE + ("CB",), "SER": _BACKBONE + ("CB", "OG"), "THR": _BACKBONE + ("CB", "OG1", "CG2"),
    "CYS": _BACKBONE + ("CB", "SG"), "MET": _BACKBONE + ("CB", "CG", "SD", "CE"), "PRO": _BACKBONE + ("CB", "CG", "CD"),
    "LYS": _BACKBONE + ("CB", "CG", "CD", "CE", "NZ"), "GLU": _BACKBONE + ("CB", "CG", "CD", "OE1", "OE2"),
    "TYR": _BACKBONE + ("CB", "CG", "CD1", "CD2", "CE1", "CE2", "CZ", "OH"),
}
NUCLEIC = {"A", "C", "G", "U", "I", "N", "DA", "DC", "DG", "DT", "DI", "DU", "DN"}
WATER = {"HOH", "WAT", "H2O", "DOD", "TIP", "TIP3", "SOL", "OH2"}
# OD14: the initial list of common crystallisation additives, each shown to the user by name
ADDITIVES = OrderedDict([
    ("GOL", "glycerol"), ("EDO", "ethylene glycol"), ("PEG", "polyethylene glycol"), ("PGE", "triethylene glycol"),
    ("PG4", "tetraethylene glycol"), ("1PE", "pentaethylene glycol"), ("P6G", "hexaethylene glycol"),
    ("SO4", "sulfate"), ("ACT", "acetate"), ("FMT", "formate"), ("DMS", "dimethyl sulfoxide"),
    ("MPD", "2-methyl-2,4-pentanediol"), ("BME", "2-mercaptoethanol")])
IONS = {"NA": "sodium", "CL": "chloride", "K": "potassium", "MG": "magnesium", "CA": "calcium", "ZN": "zinc",
        "MN": "manganese", "FE": "iron", "FE2": "iron(II)", "CU": "copper", "CU1": "copper(I)", "NI": "nickel",
        "CO": "cobalt", "CD": "cadmium", "HG": "mercury", "BR": "bromide", "IOD": "iodide", "F": "fluoride",
        "CS": "caesium", "LI": "lithium", "RB": "rubidium", "SR": "strontium", "BA": "barium", "AU": "gold",
        "PT": "platinum", "AG": "silver", "MO": "molybdenum", "W": "tungsten", "V": "vanadium", "AL": "aluminium"}
# bundled role lookup for hetero groups; anything else is "unknown group" tagged guess
ROLES = {
    "FAD": ("flavin adenine dinucleotide", "cofactor"), "FMN": ("flavin mononucleotide", "cofactor"),
    "NAD": ("NAD+", "cofactor"), "NAI": ("NADH", "cofactor"), "NAP": ("NADP+", "cofactor"), "NDP": ("NADPH", "cofactor"),
    "ATP": ("ATP", "nucleotide"), "ADP": ("ADP", "nucleotide"), "AMP": ("AMP", "nucleotide"), "ANP": ("AMP-PNP (ATP analogue)", "nucleotide"),
    "ACP": ("AMP-PCP (ATP analogue)", "nucleotide"), "GTP": ("GTP", "nucleotide"), "GDP": ("GDP", "nucleotide"), "GNP": ("GMP-PNP (GTP analogue)", "nucleotide"),
    "HEM": ("heme", "cofactor"), "HEC": ("heme C", "cofactor"), "HEA": ("heme A", "cofactor"), "CLA": ("chlorophyll a", "cofactor"),
    "SAM": ("S-adenosylmethionine", "cofactor"), "SAH": ("S-adenosylhomocysteine", "cofactor"), "PLP": ("pyridoxal phosphate", "cofactor"),
    "COA": ("coenzyme A", "cofactor"), "ACO": ("acetyl-coenzyme A", "cofactor"), "TPP": ("thiamine diphosphate", "cofactor"),
    "BTN": ("biotin", "cofactor"), "H4B": ("tetrahydrobiopterin", "cofactor"), "FE-S": ("iron-sulfur cluster", "cofactor"),
    "SF4": ("4Fe-4S cluster", "cofactor"), "FES": ("2Fe-2S cluster", "cofactor"), "F3S": ("3Fe-4S cluster", "cofactor"),
    "GSH": ("glutathione", "substrate"), "GDS": ("glutathione disulfide", "substrate"), "TS2": ("trypanothione disulfide", "substrate"),
    "NAG": ("N-acetylglucosamine (glycan)", "glycan"), "NDG": ("N-acetylglucosamine (glycan)", "glycan"), "MAN": ("mannose (glycan)", "glycan"),
    "BMA": ("mannose (glycan)", "glycan"), "GAL": ("galactose (glycan)", "glycan"), "GLC": ("glucose", "sugar"), "FUC": ("fucose (glycan)", "glycan"),
    "SIA": ("sialic acid (glycan)", "glycan"), "SUC": ("sucrose", "sugar"), "TRS": ("Tris buffer", "buffer"), "EPE": ("HEPES buffer", "buffer"),
    "MES": ("MES buffer", "buffer"), "CIT": ("citrate", "buffer"), "FLC": ("citrate", "buffer"), "TLA": ("tartrate", "buffer"),
    "PO4": ("phosphate", "buffer"), "NO3": ("nitrate", "salt"), "CO3": ("carbonate", "salt"), "AZI": ("azide", "salt"),
    "IMD": ("imidazole", "buffer"), "BCT": ("bicarbonate", "salt"), "NH4": ("ammonium", "salt"), "OXY": ("dioxygen", "gas"),
    "CMO": ("carbon monoxide", "gas"), "NO": ("nitric oxide", "gas"), "SCN": ("thiocyanate", "salt"), "UNL": ("unknown ligand", "ligand"),
    "UNX": ("unknown atom or ion", "unknown"),
}
ELEMENT_FROM_NAME = {"CL": "Cl", "BR": "Br", "NA": "Na", "MG": "Mg", "ZN": "Zn", "FE": "Fe", "CA": "Ca", "MN": "Mn",
                     "CU": "Cu", "NI": "Ni", "CO": "Co", "SE": "Se", "CD": "Cd", "HG": "Hg", "SI": "Si"}
# AutoDock atom types (PDBQT columns 78-79) to elements; a PDBQT keeps only polar hydrogens (united-atom model)
AD_TYPE_ELEMENT = {"HD": "H", "H": "H", "HS": "H", "A": "C", "C": "C", "G0": "C", "G1": "C", "CG0": "C", "CG1": "C",
                   "N": "N", "NA": "N", "NS": "N", "OA": "O", "OS": "O", "O": "O", "W": "O", "S": "S", "SA": "S",
                   "P": "P", "F": "F", "CL": "Cl", "BR": "Br", "I": "I", "ZN": "Zn", "MG": "Mg", "MN": "Mn",
                   "CA": "Ca", "FE": "Fe", "CU": "Cu", "NI": "Ni", "CO": "Co", "SI": "Si", "B": "B", "SE": "Se"}


# atomic masses for the centre of mass (an element outside this table counts as carbon)
MASSES = {"H": 1.008, "D": 2.014, "C": 12.011, "N": 14.007, "O": 15.999, "S": 32.06, "P": 30.974, "F": 18.998, "Cl": 35.45,
          "Br": 79.904, "I": 126.90, "Na": 22.99, "K": 39.098, "Mg": 24.305, "Ca": 40.078, "Zn": 65.38, "Fe": 55.845,
          "Mn": 54.938, "Cu": 63.546, "Ni": 58.693, "Co": 58.933, "Se": 78.971, "Cd": 112.41, "Hg": 200.59, "B": 10.81, "Si": 28.085}

_COORD_RE = re.compile(r"-?\d+\.\d+")


class Unreadable(ValueError):
    """The file is not a structure we can read; `line` (1-based) and `reason` feed `T-UNREADABLE`."""
    code: Optional[str] = None          # a more specific stable code than T-UNREADABLE, when there is one

    def __init__(self, reason: str, line: Optional[int] = None):
        super().__init__(reason)
        self.reason, self.line = reason, line


class ChainLimit(Unreadable):
    """More kept chains than the PDB text format has letters for."""
    code = "T-CHAINS-TOO-MANY"


class TooBig(Unreadable):
    """A compressed file that unpacks to more than a structure can be (`MAX_UNCOMPRESSED_BYTES`)."""
    code = "T-TOO-BIG"


# ---- atom records -------------------------------------------------------------------------------
class Atom:
    __slots__ = ("record", "serial", "name", "altloc", "resname", "chain", "resseq", "icode", "x", "y", "z", "occ",
                 "element", "model", "line")

    def __init__(self, record: str, serial: int, name: str, altloc: str, resname: str, chain: str, resseq: int,
                 icode: str, x: float, y: float, z: float, occ: float, element: str, model: int, line: str = ""):
        self.record, self.serial, self.name, self.altloc, self.resname = record, serial, name, altloc, resname
        self.chain, self.resseq, self.icode, self.x, self.y, self.z, self.occ = chain, resseq, icode, x, y, z, occ
        self.element, self.model, self.line = element, model, line

    @property
    def residue_key(self) -> Tuple[str, str, int, str]:
        return (self.chain, self.resname, self.resseq, self.icode)

    @property
    def is_hydrogen(self) -> bool:
        return self.element in ("H", "D")


def _element_from_name(name: str, resname: str) -> str:
    """Element when the PDB element column is blank: two-letter metals and halogens by name, else the first letter."""
    stripped = name.strip()
    if resname.strip() in IONS and stripped.upper() in ELEMENT_FROM_NAME:
        return ELEMENT_FROM_NAME[stripped.upper()]
    if stripped[:2].upper() in ("CL", "BR") and len(stripped) >= 2 and not stripped[2:3].isdigit() and resname not in PROTEIN:
        return ELEMENT_FROM_NAME[stripped[:2].upper()]
    if stripped and stripped[0].isdigit():                      # hydrogens like 1HB
        return "H"
    return stripped[:1].upper() if stripped else "X"


def gunzip(raw: bytes, limit: Optional[int] = None, keep: bool = True) -> bytes:
    """The bytes of a gzip file (members concatenated, as `gzip.decompress` reads them), refusing to produce more than `limit`
    (`MAX_UNCOMPRESSED_BYTES` when not given): the stream is unpacked in pieces and stops at the limit, so a file of a megabyte that
    claims to hold gigabytes never gets them into memory. A damaged or cut-off file is `Unreadable`, a too large one `TooBig`.
    With `keep=False` the pieces are only counted and checked (a reader that unpacks the file itself, gemmi, is let in after this)."""
    limit = MAX_UNCOMPRESSED_BYTES if limit is None else limit
    out: List[bytes] = []
    total = 0
    rest = raw
    try:
        while rest:
            stream = zlib.decompressobj(31)                          # 31: gzip framing
            data = rest
            while data and not stream.eof:
                piece = stream.decompress(data, limit - total + 1)
                total += len(piece)
                if total > limit:
                    raise TooBig(f"this file is larger than {limit >> 20} MB once uncompressed")
                if keep:
                    out.append(piece)
                data = stream.unconsumed_tail
            if not stream.eof:
                raise Unreadable("the gzip file is cut off: it ends before the end of its data")
            rest = stream.unused_data
            if rest[:2] != b"\x1f\x8b":                              # padding after the last member is not another file
                break
    except zlib.error as exc:
        raise Unreadable(f"the gzip file is damaged ({str(exc)[:80]})") from None
    return b"".join(out)


def _open_text(path: Path):
    raw = Path(path).read_bytes()
    if raw[:2] == b"\x1f\x8b":
        raw = gunzip(raw)
    return raw.decode("utf-8", errors="replace")


def read_pdb_text(text: str, pdbqt: bool = False) -> Tuple[List[Atom], Dict[str, List[str]], int, List[Tuple[str, int, str, int]]]:
    """Atoms (all models), SEQRES per chain, number of models, SSBOND pairs. Pure Python, PDB (or PDBQT) only."""
    atoms: List[Atom] = []
    seqres: Dict[str, List[str]] = {}
    ssbond: List[Tuple[str, int, str, int]] = []
    model, models_seen, any_record = 1, 0, False
    for n, line in enumerate(text.splitlines(), 1):
        rec = line[:6]
        if rec == "MODEL ":
            models_seen += 1
            model = models_seen
        elif rec == "ENDMDL":
            continue
        elif rec.startswith("SEQRES"):
            parts = line[19:].split()
            seqres.setdefault(line[11].strip() or "A", []).extend(parts)
        elif rec.startswith("SSBOND"):
            try:
                ssbond.append((line[15].strip(), int(line[17:21]), line[29].strip(), int(line[31:35])))
            except ValueError:
                pass
        elif rec in ("ATOM  ", "HETATM"):
            any_record = True
            try:
                x, y, z = float(line[30:38]), float(line[38:46]), float(line[46:54])
            except ValueError:
                # files written by hand or by a converter that shifted the columns: read the first three decimal
                # numbers after the residue field (gemmi does the same); anything else is unreadable, with the line
                floats = _COORD_RE.findall(line[26:])
                if len(floats) < 3:
                    raise Unreadable(f"the coordinates of this {rec.strip()} record are not numbers", n)
                x, y, z = (float(v) for v in floats[:3])
            if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(z)):
                raise Unreadable(f"the coordinates of this {rec.strip()} record are not finite numbers", n)
            try:
                serial = int(line[6:11])
            except ValueError:
                serial = len(atoms) + 1
            try:
                resseq = int(line[22:26])
            except ValueError:
                raise Unreadable("the residue number is not a number", n)
            try:
                occ = float(line[54:60]) if line[54:60].strip() else 1.0
            except ValueError:
                occ = 1.0
            resname = line[17:20].strip()
            if pdbqt:
                element = AD_TYPE_ELEMENT.get(line[77:79].strip().upper(), "") or _element_from_name(line[12:16], resname)
            else:
                element = line[76:78].strip() if len(line) >= 78 else ""
                element = element[:1].upper() + element[1:].lower() if element else _element_from_name(line[12:16], resname)
            atoms.append(Atom(rec.strip(), serial, line[12:16].strip(), line[16].strip(), resname, line[21].strip(),
                              resseq, line[26].strip(), x, y, z, occ, element, max(model, 1), line))
        elif not any_record and (line.startswith("data_") or line.startswith("loop_") or line.startswith("_atom_site.")):
            raise Unreadable("this looks like an mmCIF file; reading mmCIF needs the rdkit-meeko environment", n)
        # every other record type (HEADER, REMARK, HELIX, CONECT, ...) and free text is ignored; a file without a
        # single ATOM or HETATM record is reported as empty, not as unreadable
    return atoms, seqres, max(models_seen, 1), ssbond


def _gemmi_line(message: str) -> Optional[int]:
    """The line number gemmi names in its message ("Problem in line 12: ..."), if any."""
    import re
    m = re.search(r"line (\d+)", message)
    return int(m.group(1)) if m else None


def _read_gemmi(path: Path):
    import gemmi                                                      # only in the rdkit-meeko env
    raw = Path(path).read_bytes()
    if raw[:2] == b"\x1f\x8b":                                        # gemmi unpacks a gzip file whole: check what it holds first
        gunzip(raw, keep=False)
    del raw
    try:
        st = gemmi.read_structure(str(path))
    except Exception as exc:                                          # noqa: BLE001  gemmi raises plain RuntimeError
        message = str(exc).splitlines()[0][:160]
        raise Unreadable(message, _gemmi_line(message)) from None
    st.setup_entities()
    atoms: List[Atom] = []
    seqres: Dict[str, List[str]] = {}
    serial = 0
    for mi, model in enumerate(st, 1):
        for ch in model:
            for res in ch:
                for a in res:
                    if not (math.isfinite(a.pos.x) and math.isfinite(a.pos.y) and math.isfinite(a.pos.z)):
                        raise Unreadable(f"the coordinates of atom {a.name} of residue {res.name} {ch.name}:{res.seqid.num} "
                                         "are not finite numbers")
                    serial += 1
                    atoms.append(Atom("HETATM" if res.het_flag == "H" else "ATOM", serial, a.name,
                                      a.altloc if a.altloc != "\0" else "", res.name, ch.name, res.seqid.num,
                                      res.seqid.icode.strip(), a.pos.x, a.pos.y, a.pos.z, a.occ, a.element.name, mi))
    for ent in st.entities:
        if ent.full_sequence:
            for sub in ent.subchains:
                chain_name = sub[:1] if sub else ""
                for ch in st[0]:
                    if any(r.subchain == sub for r in ch):
                        chain_name = ch.name
                        break
                seqres.setdefault(chain_name, [gemmi.Entity.first_mon(m) for m in ent.full_sequence])
    ssbond: List[Tuple[str, int, str, int]] = []
    for con in st.connections:
        if con.type == gemmi.ConnectionType.Disulf:
            ssbond.append((con.partner1.chain_name, con.partner1.res_id.seqid.num,
                           con.partner2.chain_name, con.partner2.res_id.seqid.num))
    return atoms, seqres, max(len(st), 1), ssbond


def read_structure(path: Path):
    """(atoms, seqres, n_models, ssbond) with gemmi when available, else the PDB reader."""
    path = Path(path)
    name = path.name.lower()
    if name.endswith(".gz"):
        name = name[:-3]
    if name.endswith(".pdbqt"):                                       # gemmi would read AutoDock types as elements
        return read_pdb_text(_open_text(path), pdbqt=True)
    try:
        import gemmi  # noqa: F401
        return _read_gemmi(path)
    except ImportError:
        pass
    if name.endswith((".cif", ".mmcif")):
        raise Unreadable("reading mmCIF needs the rdkit-meeko environment (gemmi); a .pdb file works here")
    return read_pdb_text(_open_text(path))


def convert_to_mmcif(path: Path) -> str:
    """mmCIF text of a structure (gemmi only; the viewer may ask for `format=cif`)."""
    import gemmi
    st = gemmi.read_structure(str(path))
    st.setup_entities()
    return st.make_mmcif_document().as_string()


# ---- analysis -----------------------------------------------------------------------------------
def _residues(atoms: Iterable[Atom]) -> "OrderedDict[Tuple[str, str, int, str], List[Atom]]":
    out: "OrderedDict[Tuple[str, str, int, str], List[Atom]]" = OrderedDict()
    for a in atoms:
        out.setdefault(a.residue_key, []).append(a)
    return out


def _is_polymer_residue(resname: str, atoms: Sequence[Atom]) -> bool:
    if resname in PROTEIN or resname in NONSTANDARD or resname in NUCLEIC:
        return True
    names = {a.name for a in atoms}
    return {"N", "CA", "C"} <= names                                    # an unknown residue with a backbone is polymer


def water_aliases(resname: str, chain: str, resseq: int, icode: str = "") -> set:
    """The ways a water can be named in a choice of selected waters (`HOH:A:70`, `HOH:A:70`, `A:70`...): the cleaner keeps a water
    when any of them is chosen, and a choice is checked against the same set."""
    return {f"{resname}:{chain}:{resseq}{icode}", f"{resname}:{chain}:{resseq}", f"{chain}:{resseq}{icode}", f"{chain}:{resseq}"}


def _centroid(atoms: Sequence[Atom]) -> List[float]:
    n = len(atoms) or 1
    return [round(sum(a.x for a in atoms) / n, 3), round(sum(a.y for a in atoms) / n, 3), round(sum(a.z for a in atoms) / n, 3)]


def _dist(a: Atom, b: Atom) -> float:
    return math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2)


def nearest_distances(points: Sequence[Tuple[float, float, float]], atoms: Sequence[Atom], cell: float = 4.0) -> List[Optional[float]]:
    """The distance from each point to the nearest of `atoms` (None when there are no atoms), exact.

    The atoms are binned in cells of `cell` angstrom; a point looks at its own cell and then at the shells of cells around it, and
    stops when no cell it has not seen can hold a nearer atom (those are at least `r * cell` away after `r` shells). A water
    beside the protein meets a few dozen atoms instead of all of them: 1,800 waters against 37,000 atoms was a minute of pure Python
    as a scan of everything against everything."""
    if not atoms:
        return [None] * len(points)
    grid: Dict[Tuple[int, int, int], List[Tuple[float, float, float]]] = {}
    for a in atoms:
        grid.setdefault((math.floor(a.x / cell), math.floor(a.y / cell), math.floor(a.z / cell)), []).append((a.x, a.y, a.z))
    lo = [min(k[i] for k in grid) for i in range(3)]
    hi = [max(k[i] for k in grid) for i in range(3)]
    cap = int(math.sqrt(len(grid) / 6.0)) + 1          # beyond this many shells they hold more cells than there are atoms' cells
    out: List[Optional[float]] = []
    for px, py, pz in points:
        cx, cy, cz = math.floor(px / cell), math.floor(py / cell), math.floor(pz / cell)
        last = max(max(abs(c - lo[i]), abs(hi[i] - c)) for i, c in enumerate((cx, cy, cz)))      # the farthest occupied cell, in shells
        best = math.inf
        r = 0
        while r <= last:
            if r > cap:                                 # a point far from everything: look at every atom once instead of empty shells
                for members in grid.values():
                    for ax, ay, az in members:
                        d2 = (ax - px) ** 2 + (ay - py) ** 2 + (az - pz) ** 2
                        if d2 < best:
                            best = d2
                break
            for dx in range(-r, r + 1):
                for dy in range(-r, r + 1):
                    face = abs(dx) == r or abs(dy) == r
                    for dz in ((-r, r) if not face and r else range(-r, r + 1)):                 # only the cells at distance r: the shell
                        for ax, ay, az in grid.get((cx + dx, cy + dy, cz + dz), ()):
                            d2 = (ax - px) ** 2 + (ay - py) ** 2 + (az - pz) ** 2
                            if d2 < best:
                                best = d2
            if best < math.inf and math.sqrt(best) <= r * cell:
                break
            r += 1
        out.append(math.sqrt(best))
    return out


def _histidine_state(atoms: Sequence[Atom]) -> Optional[str]:
    names = {a.name for a in atoms}
    has_d, has_e = "HD1" in names, "HE2" in names
    if not any(a.is_hydrogen for a in atoms):
        return None
    return "HIP" if has_d and has_e else "HID" if has_d else "HIE" if has_e else "HIS"


def analyse_atoms(atoms: List[Atom], seqres: Dict[str, List[str]], n_models: int,
                  ssbond: Sequence[Tuple[str, int, str, int]] = (), model: int = 1) -> Dict[str, Any]:
    """The analysis document for one model of the structure (atoms of other models are only counted)."""
    kept = [a for a in atoms if a.model == model] or [a for a in atoms if a.model == 1]
    residues = _residues(kept)
    chains: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
    hetero_instances: "OrderedDict[Tuple[str, str], List[Tuple[Tuple[str, str, int, str], List[Atom]]]]" = OrderedDict()
    waters: Dict[str, int] = {}
    water_by_chain: Dict[str, int] = {}
    water_raw: List[Tuple[Tuple[str, str, int, str], List[Atom]]] = []
    nonstandard: Dict[str, int] = {}
    histidines: List[Dict[str, Any]] = []
    polymer_atoms: List[Atom] = []
    for key, ratoms in residues.items():
        chain, resname, resseq, icode = key
        if resname in WATER:
            waters[resname] = waters.get(resname, 0) + 1
            water_by_chain[chain] = water_by_chain.get(chain, 0) + 1
            water_raw.append((key, ratoms))
            if chain:                                           # a chain of waters only is a chain too (kind "other"), kept by default
                chains.setdefault(chain, {"id": chain, "residues": [], "kinds": {"protein": 0, "nucleic": 0, "other": 0},
                                          "hetero_groups": 0, "atoms": 0})
            continue
        if _is_polymer_residue(resname, ratoms):
            entry = chains.setdefault(chain, {"id": chain, "residues": [], "kinds": {"protein": 0, "nucleic": 0, "other": 0},
                                              "hetero_groups": 0, "atoms": 0})
            kind = "nucleic" if resname in NUCLEIC else "protein" if (resname in PROTEIN or resname in NONSTANDARD) else "other"
            entry["kinds"][kind] += 1
            entry["residues"].append((resseq, icode, resname, ratoms))
            entry["atoms"] += len(ratoms)
            polymer_atoms.extend(ratoms)
            if resname in NONSTANDARD:
                nonstandard[resname] = nonstandard.get(resname, 0) + 1
            if resname in ("HIS", "HID", "HIE", "HIP", "HSD", "HSE", "HSP"):
                histidines.append({"id": f"{chain}:{resseq}{icode}", "chain": chain, "resseq": resseq,
                                   "resname": resname, "state_in_file": _histidine_state(ratoms)})
        else:
            hetero_instances.setdefault((resname, chain), []).append((key, ratoms))
            chains.setdefault(chain, {"id": chain, "residues": [], "kinds": {"protein": 0, "nucleic": 0, "other": 0},
                                      "hetero_groups": 0, "atoms": 0})["hetero_groups"] += 1

    chain_docs: List[Dict[str, Any]] = []
    gaps: List[Dict[str, Any]] = []
    for cid, entry in chains.items():
        res = entry["residues"]
        n = len(res)
        kinds = entry["kinds"]
        if n == 0:
            kind = "other"
        elif kinds["nucleic"] > kinds["protein"]:
            kind = "nucleic"
        elif n <= PEPTIDE_MAX_RESIDUES:
            kind = "peptide"
        else:
            kind = "protein"
        seq = "".join(ONE_LETTER.get(r[2], ONE_LETTER.get(NONSTANDARD.get(r[2], ""), "X")) if kind != "nucleic"
                      else r[2].replace("D", "")[:1] for r in res)
        ca_count = sum(1 for r in res for a in r[3] if a.name == "CA")
        heavy = sum(1 for r in res for a in r[3] if not a.is_hydrogen)
        observed = [r[0] for r in res]
        prev = None
        for r in res:
            if prev is not None:
                jump = r[0] - prev[0]
                if jump > 1:
                    gaps.append({"chain": cid, "after": prev[0], "before": r[0], "missing": jump - 1, "source": "numbering"})
                elif jump == 1:
                    ca_prev = next((a for a in prev[3] if a.name == "CA"), None)
                    ca_now = next((a for a in r[3] if a.name == "CA"), None)
                    if ca_prev and ca_now and _dist(ca_prev, ca_now) > CA_BREAK_ANGSTROM:
                        gaps.append({"chain": cid, "after": prev[0], "before": r[0], "missing": None, "source": "chain_break",
                                     "ca_distance_angstrom": round(_dist(ca_prev, ca_now), 2)})
            prev = r
        unmodelled = None
        if cid in seqres and len(seqres[cid]) > n:
            unmodelled = len(seqres[cid]) - n
        chain_docs.append({"id": cid, "kind": kind, "residues": n, "sequence": seq, "first": observed[0] if observed else None,
                           "last": observed[-1] if observed else None, "atoms": entry["atoms"], "heavy_atoms": heavy,
                           "ca_only": n > 0 and heavy > 0 and ca_count == heavy, "hetero_groups": entry["hetero_groups"],
                           "seqres_residues": len(seqres[cid]) if cid in seqres else None, "unmodelled": unmodelled})

    hetero_docs: List[Dict[str, Any]] = []
    ions: List[Dict[str, Any]] = []
    for (resname, chain), instances in hetero_instances.items():
        atoms_per = [len(ia) for _, ia in instances]
        heavy_per = [sum(1 for a in ia if not a.is_hydrogen) for _, ia in instances]
        all_atoms = [a for _, ia in instances for a in ia]
        doc = {"resname": resname, "chain": chain, "count": len(instances), "atoms": sum(atoms_per),
               "heavy_atoms_each": heavy_per[0] if len(set(heavy_per)) == 1 else max(heavy_per),
               "centroid": _centroid(all_atoms),
               "instances": [{"id": f"{resname}:{chain}:{k[2]}{k[3]}", "resseq": k[2], "centroid": _centroid(ia)} for k, ia in instances]}
        if resname in IONS or (max(heavy_per) == 1 and resname not in ROLES):
            doc["element"] = all_atoms[0].element
            doc["role"] = {"label": IONS.get(resname, f"{all_atoms[0].element} ion"), "kind": "ion", "guess": resname not in IONS}
            ions.append(doc)
            continue
        if resname in ADDITIVES:
            doc["role"] = {"label": ADDITIVES[resname], "kind": "additive", "guess": False}
            doc["additive"] = True
        elif resname in ROLES:
            label, kind = ROLES[resname]
            doc["role"] = {"label": label, "kind": kind, "guess": False}
            doc["additive"] = False
        else:
            doc["role"] = {"label": "unknown group", "kind": "unknown", "guess": True}
            doc["additive"] = False
        hetero_docs.append(doc)

    alt_atoms = [a for a in kept if a.altloc]
    alt_residues = {a.residue_key for a in alt_atoms}
    total = len(kept)
    hydrogens = sum(1 for a in kept if a.is_hydrogen)
    polymer_h = sum(1 for a in polymer_atoms if a.is_hydrogen)
    fraction = (polymer_h / len(polymer_atoms)) if polymer_atoms else (hydrogens / total if total else 0.0)
    disulfides: List[Dict[str, Any]] = []
    sg = [a for a in polymer_atoms if a.resname in ("CYS", "CYX") and a.name == "SG"]
    seen_pairs = set()
    for i in range(len(sg)):
        for j in range(i + 1, len(sg)):
            d = _dist(sg[i], sg[j])
            if d <= SS_BOND_ANGSTROM:
                pair = (f"{sg[i].chain}:CYS{sg[i].resseq}", f"{sg[j].chain}:CYS{sg[j].resseq}")
                seen_pairs.add((sg[i].chain, sg[i].resseq, sg[j].chain, sg[j].resseq))
                disulfides.append({"a": pair[0], "b": pair[1], "distance_angstrom": round(d, 2), "source": "distance"})
    for c1, r1, c2, r2 in ssbond:
        if (c1, r1, c2, r2) not in seen_pairs and (c2, r2, c1, r1) not in seen_pairs:
            disulfides.append({"a": f"{c1}:CYS{r1}", "b": f"{c2}:CYS{r2}", "distance_angstrom": None, "source": "SSBOND record"})
    com = None
    if kept:
        mn = [min(a.x for a in kept), min(a.y for a in kept), min(a.z for a in kept)]
        mx = [max(a.x for a in kept), max(a.y for a in kept), max(a.z for a in kept)]
        bbox = {"min": [round(v, 3) for v in mn], "max": [round(v, 3) for v in mx],
                "center": [round((lo + hi) / 2, 3) for lo, hi in zip(mn, mx)], "size": [round(hi - lo, 3) for lo, hi in zip(mn, mx)]}
        weights = [MASSES.get(a.element, 12.0) for a in kept]
        total_mass = sum(weights) or 1.0
        com = [round(sum(w * a.x for w, a in zip(weights, kept)) / total_mass, 3), round(sum(w * a.y for w, a in zip(weights, kept)) / total_mass, 3),
               round(sum(w * a.z for w, a in zip(weights, kept)) / total_mass, 3)]
    else:
        bbox = None
    poly_heavy = [a for a in polymer_atoms if not a.is_hydrogen]
    water_candidates: List[Tuple[float, Dict[str, Any]]] = []
    water_centroids = [_centroid(ratoms) for _, ratoms in water_raw]
    water_distances = nearest_distances([tuple(c) for c in water_centroids], poly_heavy)           # type: ignore[arg-type]
    for ((chain, resname, resseq, icode), ratoms), centroid, nearest in zip(water_raw, water_centroids, water_distances):
        min_d: Optional[float] = round(nearest, 2) if nearest is not None else None
        wid = f"{resname}:{chain}:{resseq}{icode}"
        water_candidates.append((
            min_d if min_d is not None else 9999.0,
            {
                "id": wid,
                "resname": resname,
                "chain": chain,
                "resseq": resseq,
                "icode": icode,
                "centroid": centroid,
                "polymer_distance_A": min_d,
            },
        ))
    water_candidates.sort(key=lambda item: (item[0], item[1]["chain"], item[1]["resseq"]))
    max_water_instances = 120
    water_instances = [doc for _, doc in water_candidates[:max_water_instances]]

    protein_chains = [c for c in chain_docs if c["kind"] in ("protein", "peptide")]
    return {
        "models": n_models, "model_used": model,
        "chains": chain_docs,
        "atoms": {"total": total, "heavy": total - hydrogens, "hydrogens": hydrogens, "polymer": len(polymer_atoms),
                  "hetero": sum(d["atoms"] for d in hetero_docs) + sum(d["atoms"] for d in ions),
                  "water": sum(waters.values())},
        "hydrogens": {"present": bool(polymer_atoms) and fraction >= MIN_H_FRACTION, "count": hydrogens,
                      "fraction": round(fraction, 3), "rule": f"at least {int(MIN_H_FRACTION * 100)} percent of the protein atoms"},
        "waters": {
            "count": sum(waters.values()),
            "by_chain": water_by_chain,
            "resnames": sorted(waters),
            "instances": water_instances,
            "instances_total": len(water_candidates),
            "instances_truncated": len(water_candidates) > max_water_instances,
        },
        "ions": ions,
        "hetero_groups": hetero_docs,
        "altlocs": {"atoms": len(alt_atoms), "residues": len(alt_residues), "labels": sorted({a.altloc for a in alt_atoms})},
        "gaps": gaps,
        "nonstandard_residues": [{"resname": k, "count": v, "treat_as": NONSTANDARD.get(k)} for k, v in sorted(nonstandard.items())],
        "disulfides": disulfides,
        "histidines": histidines,
        "residues": sum(c["residues"] for c in chain_docs),
        "bounding_box": bbox,
        "center_of_mass": com,
        "protein_chains": [c["id"] for c in protein_chains],
        "ca_only": bool(protein_chains) and all(c["ca_only"] for c in protein_chains),
        "additive_list": [{"resname": k, "label": v} for k, v in ADDITIVES.items()],
    }


def atom_table(atoms: List[Atom], model: int = 1) -> Dict[str, list]:
    """Column-wise atom table for the box tools (`ligandry/pocket.py`): one model, parallel lists."""
    kept = [a for a in atoms if a.model == model] or [a for a in atoms if a.model == 1]
    return {"x": [round(a.x, 3) for a in kept], "y": [round(a.y, 3) for a in kept], "z": [round(a.z, 3) for a in kept],
            "chain": [a.chain for a in kept], "resseq": [a.resseq for a in kept], "icode": [a.icode for a in kept],
            "resname": [a.resname for a in kept], "name": [a.name for a in kept], "element": [a.element for a in kept],
            "hetero": [not _is_polymer_residue(a.resname, []) and a.resname not in PROTEIN and a.resname not in NONSTANDARD
                       and a.resname not in NUCLEIC for a in kept],
            "water": [a.resname in WATER for a in kept]}


def analyse_file(path: Path, with_atoms: bool = False) -> Dict[str, Any]:
    atoms, seqres, n_models, ssbond = read_structure(path)
    doc = analyse_atoms(atoms, seqres, n_models, ssbond)
    if with_atoms:
        doc["atom_table"] = atom_table(atoms)
    return doc


# ---- cleaning: apply the user's choices and write the structure the viewer and the preparation read -----------
PDB_RESSEQ_MIN, PDB_RESSEQ_MAX = -999, 9999           # what columns 23-26 of an ATOM record can hold
CHAIN_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
_ID_RE = re.compile(r"^(?P<chain>.*):(?P<num>-?\d+)(?P<ic>[A-Za-z]?)$")
_ID_IN_TEXT = re.compile(r"(?<![\w:])([A-Za-z0-9]{1,4}):(-?\d+)([A-Za-z]?)(?![\w:])")


class IdMap:
    """Where the chains and residues of a cleaned structure came from.

    The PDB text format holds one-letter chain ids and residue numbers from -999 to 9999, while mmCIF (and so the analysis,
    the histidine ids, the box tools) knows longer chain names and any number. When a cleaned file is written, a chain whose
    id is longer than one letter gets a free letter and a chain with a number it cannot hold is renumbered from 1 in file
    order; chains and residues that fit keep their identity. The map below says how, in both directions, so every identity
    can be carried across: `{"chains": {file chain: cleaned chain}, "residues": [[file chain, resseq, icode, cleaned chain,
    resseq, n], ...]}`, each residue row a run of `n` consecutive residues (the first may have an insertion code).
    """

    def __init__(self, doc: Optional[Dict[str, Any]] = None):
        doc = doc or {}
        self.chains: Dict[str, str] = dict(doc.get("chains") or {})
        self.runs: List[List[Any]] = [list(r) for r in (doc.get("residues") or [])]
        self._chains_back = {v: k for k, v in self.chains.items()}
        self._fwd: Dict[Tuple[str, int, str], Tuple[str, int]] = {}
        self._back: Dict[Tuple[str, int], Tuple[str, int, str]] = {}
        self._renumbered = set()
        for fc, rs, ic, nc, nr, n in self.runs:
            self._renumbered.add(fc)
            for k in range(int(n)):
                self._fwd[(fc, rs + k, ic if k == 0 else "")] = (nc, nr + k)
                self._back[(nc, nr + k)] = (fc, rs + k, ic if k == 0 else "")

    def __bool__(self) -> bool:
        return bool(self.chains or self.runs)

    def to_dict(self) -> Optional[Dict[str, Any]]:
        return {"chains": dict(self.chains), "residues": [list(r) for r in self.runs]} if self else None

    def to_cleaned(self, chain: str, resseq: int, icode: str = "") -> Optional[Tuple[str, int, str]]:
        """The cleaned structure's (chain, resseq, icode) of a residue of the file; None for a residue of a renumbered chain that
        the cleaned structure does not have."""
        hit = self._fwd.get((chain, resseq, icode))
        if hit is not None:
            return hit[0], hit[1], ""
        if chain in self._renumbered:
            return None
        return self.chains.get(chain, chain), resseq, icode

    def to_file(self, chain: str, resseq: int, icode: str = "") -> Optional[Tuple[str, int, str]]:
        """The file's (chain, resseq, icode) of a residue of the cleaned structure."""
        hit = self._back.get((chain, resseq))
        if hit is not None:
            return hit
        if chain in self._chains_back and self._chains_back[chain] in self._renumbered:
            return None
        return self._chains_back.get(chain, chain), resseq, icode

    def chain_to_cleaned(self, chain: str) -> str:
        """The letter the cleaned structure gives a chain of the file (the chain itself when it fits)."""
        return self.chains.get(chain, chain)

    def chain_to_file(self, chain: str) -> str:
        return self._chains_back.get(chain, chain)

    def id_to_cleaned(self, text: str) -> Optional[str]:
        """`AB:10001` -> `B:1` (the residue ids of the analysis and of the histidine choices); None when there is no such residue."""
        m = _ID_RE.match(text)
        if not m:
            return text
        got = self.to_cleaned(m.group("chain"), int(m.group("num")), m.group("ic"))
        return None if got is None else f"{got[0]}:{got[1]}{got[2]}"

    def id_to_file(self, text: str) -> Optional[str]:
        m = _ID_RE.match(text)
        if not m:
            return text
        got = self.to_file(m.group("chain"), int(m.group("num")), m.group("ic"))
        return None if got is None else f"{got[0]}:{got[1]}{got[2]}"

    his_to_cleaned = id_to_cleaned
    his_to_file = id_to_file

    def text_to_file(self, text: str) -> str:
        """The residue ids written in a sentence of the cleaned structure's frame (`HIS A:1 near ZN A:200`), in the file's."""
        if not self:
            return text

        def swap(m: "re.Match[str]") -> str:
            got = self.to_file(m.group(1), int(m.group(2)), m.group(3))
            return m.group(0) if got is None else f"{got[0]}:{got[1]}{got[2]}"

        return _ID_IN_TEXT.sub(swap, text)


def _assign_frame(order: Sequence[Tuple[str, str, int, str]]) -> Tuple[Dict[Tuple[str, str, int, str], Tuple[str, int, str]], Optional[Dict[str, Any]]]:
    """For the residues of the cleaned structure in file order (their keys: chain, resname, resseq, icode) the chain, number and
    insertion code to write, and the `IdMap` document (None when every id fits the PDB text format as it is)."""
    chains: List[str] = []
    for key in order:
        if key[0] not in chains:
            chains.append(key[0])
    free = [c for c in CHAIN_LETTERS if c not in {c for c in chains if len(c) == 1}]

    def next_letter() -> str:
        if not free:
            raise ChainLimit(f"The structure has more kept chains than the PDB format has letters for ({len(CHAIN_LETTERS)}): "
                             "keep at most 62 chains.")
        return free.pop(0)

    letter = {c: (c if len(c) <= 1 else next_letter()) for c in chains}
    assign: Dict[Tuple[str, str, int, str], Tuple[str, int, str]] = {}
    runs: List[List[Any]] = []
    for chain in chains:
        keys = [k for k in order if k[0] == chain]
        if all(PDB_RESSEQ_MIN <= k[2] <= PDB_RESSEQ_MAX for k in keys):
            for k in keys:
                assign[k] = (letter[chain], k[2], k[3])
            continue
        current, number = letter[chain], 0
        previous: Optional[Tuple[str, str, int, str]] = None
        for k in keys:
            number += 1
            if number > PDB_RESSEQ_MAX:                                       # more residues than one chain can number: continue in a free letter
                current, number = next_letter(), 1
            assign[k] = (current, number, "")
            extends = (previous is not None and runs and runs[-1][0] == chain and runs[-1][3] == current
                       and k[2] == previous[2] + 1 and not k[3] and runs[-1][4] + runs[-1][5] == number)
            if extends:
                runs[-1][5] += 1
            else:
                runs.append([chain, k[2], k[3], current, number, 1])
            previous = k
    renamed = {c: letter[c] for c in chains if letter[c] != c}
    return assign, ({"chains": renamed, "residues": runs} if renamed or runs else None)


class _Out:
    """One atom of the cleaned structure, or of a hetero group the user removed (kept for the box tools, never written)."""
    __slots__ = ("atom", "resname", "name", "element", "polymer", "water", "removed")

    def __init__(self, atom: Atom, resname: Optional[str] = None, name: Optional[str] = None, element: Optional[str] = None,
                 polymer: bool = False, water: bool = False, removed: bool = False):
        self.atom, self.polymer, self.water, self.removed = atom, polymer, water, removed
        self.resname = resname or atom.resname
        self.name = name if name is not None else atom.name
        self.element = (element if element is not None else atom.element) or ""


def _pdb_line(a: Atom, resname: Optional[str] = None, name: Optional[str] = None, element: Optional[str] = None,
              serial: Optional[int] = None, chain: Optional[str] = None, resseq: Optional[int] = None,
              icode: Optional[str] = None) -> str:
    """One ATOM/HETATM line in PDB columns (the original line's columns are rebuilt, never copied). The chain, number and
    insertion code are the ones to write (`_assign_frame`); the atom's own when not given."""
    nm = name if name is not None else a.name
    nm = f" {nm:<3s}" if len(nm) < 4 and not nm[:1].isdigit() else f"{nm:<4s}"
    el = (element if element is not None else a.element) or ""
    ch = a.chain if chain is None else chain
    rs = a.resseq if resseq is None else resseq
    ic = a.icode if icode is None else icode
    if not PDB_RESSEQ_MIN <= rs <= PDB_RESSEQ_MAX:
        raise ValueError(f"residue number {rs} does not fit the PDB format")
    return (f"{a.record:<6s}{(serial if serial is not None else a.serial) % 100000:5d} {nm[:4]} {(resname or a.resname)[:3]:>3s} "
            f"{ch[:1]:1s}{rs:4d}{ic[:1]:1s}   {a.x:8.3f}{a.y:8.3f}{a.z:8.3f}{a.occ:6.2f}{0.0:6.2f}"
            f"          {el[:2]:>2s}")


def clean_structure(atoms: List[Atom], choices: Dict[str, Any]) -> Tuple[List[str], Dict[str, Any], List[_Out]]:
    """PDB lines after the choices, the "what we changed" record, and every atom of the result as `_Out` records (the hetero
    groups the user removed among them, flagged, so the box tools can still be drawn around them).

    choices: {"model": 1, "chains": ["A", "B"], "altloc": "highest_occupancy"|"A"|...,
              "waters": "remove"|"keep"|"selected", "selected_waters": ["HOH:A:70", ...],
              "hetero": {"FAD": "keep"|"remove", "GOL": "remove", ...}, "nonstandard": {"MSE": "MET"|"remove"}}
    A hetero group without an entry is kept, because removing something the user never saw would be silent.
    """
    model = int(choices.get("model") or 1)
    kept_chains = choices.get("chains")
    altloc_policy = choices.get("altloc") or "highest_occupancy"
    water_policy = str(choices.get("waters") or "remove")
    remove_waters = water_policy == "remove"
    selected_waters = {str(w).strip() for w in (choices.get("selected_waters") or []) if str(w).strip()}
    hetero = {k.upper(): v for k, v in (choices.get("hetero") or {}).items()}
    nonstd = {k.upper(): v for k, v in (choices.get("nonstandard") or {}).items()}
    changes: Dict[str, Any] = {"model": model, "removed_waters": 0, "kept_waters": 0, "removed_groups": {}, "kept_groups": {},
                               "removed_chains": [], "altloc_atoms_resolved": 0, "converted_residues": {}, "trimmed_atoms": {},
                               "removed_residues": {}, "atoms_in": 0, "atoms_out": 0}
    model_atoms = [a for a in atoms if a.model == model] or [a for a in atoms if a.model == 1]
    changes["atoms_in"] = len(model_atoms)
    residues = _residues(model_atoms)
    chains_present = []
    for key in residues:
        if key[0] not in chains_present:
            chains_present.append(key[0])
    if kept_chains is not None:
        changes["removed_chains"] = [c for c in chains_present if c not in kept_chains]
    outs: List[_Out] = []
    for key, ratoms in residues.items():
        chain, resname, resseq, icode = key
        if resname in WATER:
            if remove_waters:
                changes["removed_waters"] += 1
                continue
            if kept_chains is not None and chain and chain not in kept_chains:
                changes["removed_waters"] += 1
                continue
            if water_policy == "selected":
                if not (water_aliases(resname, chain, resseq, icode) & selected_waters):
                    changes["removed_waters"] += 1
                    continue
            changes["kept_waters"] += 1
            outs.extend(_Out(a, water=True) for a in _resolve_altlocs(ratoms, altloc_policy, changes))
        elif _is_polymer_residue(resname, ratoms):
            if kept_chains is not None and chain not in kept_chains:
                continue
            if resname in NONSTANDARD or resname in nonstd:
                decision = nonstd.get(resname)
                if decision == "remove":
                    changes["removed_residues"][resname] = changes["removed_residues"].get(resname, 0) + 1
                    continue
                target = decision if decision and decision != "keep" else None
                if target:
                    changes["converted_residues"][resname] = changes["converted_residues"].get(resname, 0) + 1
                    parent = PARENT_ATOMS.get(target)
                    for a in _resolve_altlocs(ratoms, altloc_policy, changes):
                        name, element = a.name, a.element
                        if resname == "MSE" and a.name == "SE":
                            name, element = "SD", "S"
                        if parent is not None and not a.is_hydrogen and name not in parent:
                            # an atom the standard residue does not have (the phosphate of SEP, the acetyl of ALY): the receptor
                            # preparation would drop it without a word, so it is dropped here and counted in the record
                            changes["trimmed_atoms"][resname] = changes["trimmed_atoms"].get(resname, 0) + 1
                            continue
                        outs.append(_Out(a, target, name, element, polymer=True))
                    continue
            outs.extend(_Out(a, polymer=True) for a in _resolve_altlocs(ratoms, altloc_policy, changes))
        else:
            if kept_chains is not None and chain and chain not in kept_chains:
                continue
            decision = hetero.get(resname)
            if decision == "remove":
                changes["removed_groups"][resname] = changes["removed_groups"].get(resname, 0) + 1
                outs.extend(_Out(a, removed=True) for a in _resolve_altlocs(ratoms, altloc_policy, {"altloc_atoms_resolved": 0}))
                continue
            changes["kept_groups"][resname] = changes["kept_groups"].get(resname, 0) + 1
            outs.extend(_Out(a) for a in _resolve_altlocs(ratoms, altloc_policy, changes))
    written = [o for o in outs if not o.removed]
    order: List[Tuple[str, str, int, str]] = []
    seen = set()
    for o in written:
        k = o.atom.residue_key
        if k not in seen:
            seen.add(k)
            order.append(k)
    assign, id_map = _assign_frame(order)
    lines: List[str] = []
    last_chain = None
    for serial, o in enumerate(written, 1):
        chain_out, resseq_out, icode_out = assign[o.atom.residue_key]
        if last_chain is not None and chain_out != last_chain:
            lines.append("TER")
        lines.append(_pdb_line(o.atom, o.resname, o.name, o.element, serial, chain_out, resseq_out, icode_out))
        last_chain = chain_out
    if lines:
        lines.append("TER")
    lines.append("END")
    changes["atoms_out"] = len(written)
    changes["id_map"] = id_map
    return lines, changes, outs


def clean_atoms(atoms: List[Atom], choices: Dict[str, Any]) -> Tuple[List[str], Dict[str, Any]]:
    """PDB lines after the choices, plus the "what we changed" record (see `clean_structure` for the choices)."""
    lines, changes, _ = clean_structure(atoms, choices)
    return lines, changes


def atom_table_of(outs: Sequence[_Out]) -> Dict[str, list]:
    """Column-wise atom table of the cleaned structure for the box tools (`ligandry/pocket.py`): the atoms the receptor will have,
    plus the hetero groups the user removed (a box can be drawn around the molecule that was taken out). Chains, numbers and
    insertion codes are the file's own, never the renumbered ones of the cleaned PDB text; the residue is polymer, hetero
    or water as the analysis classified it."""
    return {"x": [round(o.atom.x, 3) for o in outs], "y": [round(o.atom.y, 3) for o in outs], "z": [round(o.atom.z, 3) for o in outs],
            "chain": [o.atom.chain for o in outs], "resseq": [o.atom.resseq for o in outs], "icode": [o.atom.icode for o in outs],
            "resname": [o.resname for o in outs], "name": [o.name for o in outs], "element": [o.element for o in outs],
            "hetero": [not o.polymer and not o.water for o in outs], "water": [o.water for o in outs]}


def _resolve_altlocs(ratoms: Sequence[Atom], policy: str, changes: Dict[str, Any]) -> List[Atom]:
    """One position per atom name: coherent per-residue conformer by summed occupancy (A on a tie) or named altloc."""
    if not any(a.altloc for a in ratoms):
        return list(ratoms)
    by_name: "OrderedDict[str, List[Atom]]" = OrderedDict()
    occ_by_alt: Dict[str, float] = {}
    for a in ratoms:
        by_name.setdefault(a.name, []).append(a)
        if a.altloc:
            occ_by_alt[a.altloc] = occ_by_alt.get(a.altloc, 0.0) + a.occ
    chosen_alt = ""
    if policy != "highest_occupancy" and policy in occ_by_alt:
        chosen_alt = policy
    elif occ_by_alt:
        chosen_alt = max(occ_by_alt, key=lambda alt: (round(occ_by_alt[alt], 6), -ord(alt[:1] or "Z")))
    out: List[Atom] = []
    for name, alts in by_name.items():
        if len(alts) == 1:
            picked = alts[0]
        else:
            changes["altloc_atoms_resolved"] += len(alts) - 1
            matched = [a for a in alts if a.altloc == chosen_alt] if chosen_alt else []
            picked = matched[0] if matched else max(alts, key=lambda a: (a.occ, -ord(a.altloc[:1] or "Z")))
        if picked.altloc:
            picked = Atom(
                picked.record, picked.serial, picked.name, "", picked.resname,
                picked.chain, picked.resseq, picked.icode, picked.x, picked.y, picked.z,
                picked.occ, picked.element, picked.model, picked.line,
            )
        out.append(picked)
    return out


def clean_file(path: Path, choices: Dict[str, Any], out: Path, atoms_out: Optional[Path] = None) -> Dict[str, Any]:
    """Clean the structure at `path` into the PDB file `out`; with `atoms_out` also write the box tools' atom table (JSON)."""
    atoms, _, _, _ = read_structure(path)
    lines, changes, outs = clean_structure(atoms, choices)
    if changes.get("atoms_out", 0) == 0:
        raise Unreadable("no atoms remain after applying cleaning choices")
    Path(out).write_text("\n".join(lines) + "\n")
    if atoms_out is not None:
        Path(atoms_out).write_text(json.dumps(atom_table_of(outs)))
    return changes


def main(argv: List[str]) -> int:
    if len(argv) < 2:
        sys.stderr.write(__doc__)
        return 2
    op = argv[0]
    try:
        if op == "analyse":
            doc = analyse_file(Path(argv[1]), with_atoms="--atoms" in argv[2:])
            sys.stdout.write(json.dumps({"ok": True, "analysis": doc}) + "\n")
        elif op == "clean":
            choices = json.loads(Path(argv[2]).read_text())
            changes = clean_file(Path(argv[1]), choices, Path(argv[3]), Path(argv[4]) if len(argv) > 4 else None)
            sys.stdout.write(json.dumps({"ok": True, "changes": changes}) + "\n")
        elif op == "convert":
            Path(argv[2]).write_text(convert_to_mmcif(Path(argv[1])))
            sys.stdout.write(json.dumps({"ok": True}) + "\n")
        else:
            sys.stderr.write(f"unknown operation {op}\n")
            return 2
    except Unreadable as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": "unreadable", "reason": exc.reason, "line": exc.line,
                                     "code": exc.code}) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
