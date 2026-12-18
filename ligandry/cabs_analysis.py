"""Numbers from CABS-flex's models: what the interface shows, computed from coordinates alone.

CABS-flex writes PDB files and a per-residue fluctuation table. Everything the pages draw beyond that (how far each model moved from the
input, which residue pairs touch in how many models, which receptor residues a peptide covers) is worked out here, from the models, so a
number on a page can be checked against a file the person can download.

numpy only (scipy when it is there, for neighbour search), and compatible with Python 3.10: the CABS worker loads this file by path inside
the CABS environment, and the tests load it in the host.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Set, Tuple

import numpy as np

try:                                                                      # the CABS environment has it; a bare host may not
    from scipy.spatial import cKDTree
except ImportError:                                                       # pragma: no cover
    cKDTree = None

WATER = ("HOH", "WAT", "H2O", "TIP", "SOL", "DOD")
CONTACT_CUTOFF_A = 5.0                                                    # heavy atoms of two residues closer than this touch
INTERFACE_CUTOFF_A = 4.5                                                  # a receptor residue this close to the peptide is in the interface
MIN_SEPARATION = 4                                                        # residues fewer apart than this in one chain are not "contacts"
ONE_LETTER = {"ALA": "A", "ARG": "R", "ASN": "N", "ASP": "D", "CYS": "C", "GLN": "Q", "GLU": "E", "GLY": "G", "HIS": "H", "ILE": "I",
              "LEU": "L", "LYS": "K", "MET": "M", "PHE": "F", "PRO": "P", "SER": "S", "THR": "T", "TRP": "W", "TYR": "Y", "VAL": "V",
              "MSE": "M", "HID": "H", "HIE": "H", "HIP": "H", "CYX": "C"}


@dataclass
class Structure:
    """The first model of a PDB file: residues in file order, and the atoms with the residue each belongs to."""
    residues: List[Tuple[str, int, str, str]] = field(default_factory=list)          # (chain, number, insertion code, name)
    xyz: np.ndarray = field(default_factory=lambda: np.zeros((0, 3)))
    res_of_atom: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype=int))
    names: List[str] = field(default_factory=list)
    elements: List[str] = field(default_factory=list)

    def label(self, index: int) -> str:
        chain, number, icode, _ = self.residues[index]
        return f"{chain}{number}{icode}"

    def labels(self) -> List[str]:
        return [self.label(i) for i in range(len(self.residues))]

    def index_of(self) -> Dict[str, int]:
        return {self.label(i): i for i in range(len(self.residues))}

    def heavy(self) -> np.ndarray:
        return np.array([e not in ("H", "D") and not n.startswith("H") for n, e in zip(self.names, self.elements)], dtype=bool)

    def ca(self) -> Tuple[List[int], np.ndarray]:
        """(residue indices, coordinates) of the C-alpha atoms, one per residue."""
        seen: Dict[int, int] = {}
        for atom, (name, res) in enumerate(zip(self.names, self.res_of_atom)):
            if name == "CA" and int(res) not in seen:
                seen[int(res)] = atom
        order = sorted(seen)
        return order, self.xyz[[seen[r] for r in order]] if order else np.zeros((0, 3))

    def sequence(self, chain: Optional[str] = None) -> str:
        return "".join(ONE_LETTER.get(name, "X") for c, _, _, name in self.residues if chain is None or c == chain)

    def chains(self) -> List[str]:
        out: List[str] = []
        for chain, _, _, _ in self.residues:
            if chain not in out:
                out.append(chain)
        return out


def parse_pdb(text: str) -> Structure:
    """Atoms of the first MODEL as a `Structure`. Waters are left out; a HETATM residue is kept (CABS-flex writes modified residues as such)."""
    residues: List[Tuple[str, int, str, str]] = []
    coords: List[Tuple[float, float, float]] = []
    owner: List[int] = []
    names: List[str] = []
    elements: List[str] = []
    key: Optional[Tuple[str, str, str]] = None
    for line in text.splitlines():
        if line.startswith("ENDMDL"):
            break
        if not line.startswith(("ATOM", "HETATM")) or len(line) < 54:
            continue
        resname = line[17:20].strip()
        if resname in WATER:
            continue
        try:
            number = int(line[22:26])
            x, y, z = float(line[30:38]), float(line[38:46]), float(line[46:54])
        except ValueError:
            continue
        chain, icode = line[21].strip() or "_", line[26].strip()
        here = (chain, str(number), icode)
        if here != key:
            residues.append((chain, number, icode, resname))
            key = here
        name = line[12:16].strip()
        element = line[76:78].strip().upper() or "".join(ch for ch in name if ch.isalpha())[:1].upper()
        coords.append((x, y, z))
        owner.append(len(residues) - 1)
        names.append(name)
        elements.append(element)
    return Structure(residues, np.array(coords, dtype=float).reshape(-1, 3), np.array(owner, dtype=int), names, elements)


def read_pdb(path: Path) -> Structure:
    return parse_pdb(Path(path).read_text(encoding="utf-8", errors="replace"))


# ---- geometry -------------------------------------------------------------------------------------------------------
def kabsch(moving: np.ndarray, fixed: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """Rotation `R` and translation `t` that put `moving` onto `fixed`: `moving @ R + t`."""
    mc, fc = moving.mean(axis=0), fixed.mean(axis=0)
    covariance = (moving - mc).T @ (fixed - fc)
    u, _, vt = np.linalg.svd(covariance)
    sign = np.sign(np.linalg.det(u @ vt)) or 1.0
    rotation = u @ np.diag([1.0, 1.0, sign]) @ vt
    return rotation, fc - mc @ rotation


def rmsd(a: np.ndarray, b: np.ndarray) -> float:
    return float(math.sqrt(((a - b) ** 2).sum(axis=1).mean())) if len(a) else 0.0


def fitted_rmsd(moving: np.ndarray, fixed: np.ndarray) -> float:
    """RMSD after the best rigid fit."""
    if len(moving) < 3:
        return rmsd(moving, fixed)
    rotation, shift = kabsch(moving, fixed)
    return rmsd(moving @ rotation + shift, fixed)


def radius_of_gyration(xyz: np.ndarray) -> float:
    return float(math.sqrt(((xyz - xyz.mean(axis=0)) ** 2).sum(axis=1).mean())) if len(xyz) else 0.0


def common_ca(a: Structure, b: Structure) -> Tuple[np.ndarray, np.ndarray, List[str]]:
    """C-alpha coordinates of the residues both structures have (by chain, number and insertion code), in the order of `a`."""
    ia, xa = a.ca()
    ib, xb = b.ca()
    pos_b = {b.label(r): k for k, r in enumerate(ib)}
    rows_a, rows_b, labels = [], [], []
    for k, r in enumerate(ia):
        label = a.label(r)
        if label in pos_b:
            rows_a.append(k)
            rows_b.append(pos_b[label])
            labels.append(label)
    return xa[rows_a], xb[rows_b], labels


# ---- contacts -------------------------------------------------------------------------------------------------------
def _pairs_within(xyz: np.ndarray, cutoff: float) -> np.ndarray:
    """Index pairs (i < j) of points closer than `cutoff`."""
    if cKDTree is not None:
        return np.array(sorted(cKDTree(xyz).query_pairs(cutoff)), dtype=int).reshape(-1, 2)
    out = []                                                              # pragma: no cover  (small systems only)
    for start in range(0, len(xyz), 512):
        block = xyz[start:start + 512]
        d = np.linalg.norm(block[:, None, :] - xyz[None, :, :], axis=2)
        i, j = np.nonzero(d < cutoff)
        out.extend((start + a, b) for a, b in zip(i, j) if start + a < b)
    return np.array(out, dtype=int).reshape(-1, 2)


def residue_contacts(s: Structure, cutoff: float = CONTACT_CUTOFF_A, min_separation: int = MIN_SEPARATION) -> Set[Tuple[int, int]]:
    """Residue pairs (i < j) with a pair of heavy atoms closer than `cutoff`, leaving out neighbours along one chain."""
    keep = s.heavy()
    atoms = np.nonzero(keep)[0]
    pairs = _pairs_within(s.xyz[atoms], cutoff)
    out: Set[Tuple[int, int]] = set()
    for a, b in pairs:
        i, j = int(s.res_of_atom[atoms[a]]), int(s.res_of_atom[atoms[b]])
        if i == j:
            continue
        if i > j:
            i, j = j, i
        if s.residues[i][0] == s.residues[j][0] and j - i < min_separation:
            continue
        out.add((i, j))
    return out


def contact_frequencies(models: Sequence[Structure], reference: Optional[Structure] = None, cutoff: float = CONTACT_CUTOFF_A,
                        min_separation: int = MIN_SEPARATION, minimum: float = 0.0) -> Dict[str, object]:
    """For every residue pair that touches in at least one model (or in the reference): the fraction of models in which it does, and whether
    it touches in the reference (the input structure). Pairs index the residue list of the first model."""
    base = models[0] if models else reference
    if base is None:
        return {"cutoff_A": cutoff, "min_separation": min_separation, "models": 0, "pairs": []}
    where = base.index_of()
    counts: Dict[Tuple[int, int], int] = {}
    for model in models:
        mapping = [where.get(model.label(r)) for r in range(len(model.residues))]
        for i, j in residue_contacts(model, cutoff, min_separation):
            a, b = mapping[i], mapping[j]
            if a is None or b is None:
                continue
            key = (a, b) if a < b else (b, a)
            counts[key] = counts.get(key, 0) + 1
    in_reference: Set[Tuple[int, int]] = set()
    if reference is not None:
        ref_map = [where.get(reference.label(r)) for r in range(len(reference.residues))]
        for i, j in residue_contacts(reference, cutoff, min_separation):
            a, b = ref_map[i], ref_map[j]
            if a is not None and b is not None:
                in_reference.add((a, b) if a < b else (b, a))
    n = max(1, len(models))
    pairs = [[i, j, round(counts.get((i, j), 0) / n, 3), 1 if (i, j) in in_reference else 0]
             for i, j in sorted(set(counts) | in_reference) if counts.get((i, j), 0) / n >= minimum]
    return {"cutoff_A": cutoff, "min_separation": min_separation, "models": len(models), "pairs": pairs}


def interface(s: Structure, peptide_chains: Iterable[str], cutoff: float = INTERFACE_CUTOFF_A) -> Dict[str, object]:
    """Receptor residues within `cutoff` of the peptide, and the peptide-receptor residue pairs behind them, with the closest distance of each."""
    peptide = set(peptide_chains)
    heavy = s.heavy()
    chain_of = np.array([s.residues[r][0] for r in s.res_of_atom]) if len(s.res_of_atom) else np.array([])
    pep_atoms = np.nonzero(heavy & np.isin(chain_of, list(peptide)))[0]
    rec_atoms = np.nonzero(heavy & ~np.isin(chain_of, list(peptide)))[0]
    pairs: Dict[Tuple[int, int], float] = {}
    if len(pep_atoms) and len(rec_atoms):
        if cKDTree is not None:
            tree = cKDTree(s.xyz[rec_atoms])
            hits = tree.query_ball_point(s.xyz[pep_atoms], cutoff)
            for a, near in zip(pep_atoms, hits):
                for k in near:
                    b = rec_atoms[k]
                    key = (int(s.res_of_atom[a]), int(s.res_of_atom[b]))
                    d = float(np.linalg.norm(s.xyz[a] - s.xyz[b]))
                    if d < pairs.get(key, 1e9):
                        pairs[key] = d
        else:                                                             # pragma: no cover
            d = np.linalg.norm(s.xyz[pep_atoms][:, None, :] - s.xyz[rec_atoms][None, :, :], axis=2)
            for a, b in zip(*np.nonzero(d < cutoff)):
                key = (int(s.res_of_atom[pep_atoms[a]]), int(s.res_of_atom[rec_atoms[b]]))
                pairs[key] = min(pairs.get(key, 1e9), float(d[a, b]))
    residues = sorted({r for _, r in pairs})
    return {"receptor_residues": [s.label(r) for r in residues],
            "pairs": [[s.label(p), s.label(r), round(d, 2)] for (p, r), d in sorted(pairs.items(), key=lambda kv: kv[1])]}


# ---- tables from CABS's own files ------------------------------------------------------------------------------------
def read_rmsf(path: Path) -> Dict[str, float]:
    """`plots/RMSF.csv`: one residue per line, `<chain><number><insertion code>` then the value in angstroms, tab separated, no header."""
    out: Dict[str, float] = {}
    try:
        for line in Path(path).read_text(encoding="utf-8").splitlines():
            parts = line.replace(",", "\t").split("\t")
            if len(parts) >= 2:
                try:
                    out[parts[0].strip()] = float(parts[1])
                except ValueError:
                    continue
    except OSError:
        pass
    return out


def describe(values: Sequence[float]) -> Dict[str, Optional[float]]:
    if not len(values):
        return {"min": None, "median": None, "mean": None, "max": None}
    arr = np.asarray(values, dtype=float)
    return {"min": round(float(arr.min()), 3), "median": round(float(np.median(arr)), 3), "mean": round(float(arr.mean()), 3),
            "max": round(float(arr.max()), 3)}


def with_bfactors(text: str, by_label: Dict[str, float], header: Sequence[str] = ()) -> str:
    """The PDB text with the B-factor column of every residue set from `by_label` (0.00 where a residue has no value) and `header` as REMARK lines."""
    out = [f"REMARK {line}" for line in header]
    for line in text.splitlines():
        if line.startswith(("ATOM", "HETATM")) and len(line) >= 66:
            label = f"{line[21].strip() or '_'}{line[22:26].strip()}{line[26].strip()}"
            value = by_label.get(label, 0.0)
            line = line[:60] + f"{min(value, 999.99):6.2f}" + line[66:]
        out.append(line)
    return "\n".join(out) + "\n"


def secondary_structure(path: Path, residues: Optional[int] = None) -> Optional[str]:
    """DSSP (simplified: H helix, E strand, C coil) of the protein residues of a structure, as one string, or None when mdtraj is not
    installed or the string does not have `residues` letters (then it would not line up with the residues the page draws)."""
    try:
        import mdtraj as md
        traj = md.load(str(path))
        traj = traj.atom_slice(traj.topology.select("protein"))
        letters = "".join(md.compute_dssp(traj, simplified=True)[0].tolist())
    except Exception:                                                     # noqa: BLE001  an optional extra, never a reason to fail a job
        return None
    if residues is not None and len(letters) != residues:
        return None
    return letters


def count_models(path: Path) -> int:
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            return sum(1 for line in handle if line.startswith("MODEL"))
    except OSError:
        return 0


def end_to_end(s: Structure, chain: Optional[str] = None) -> float:
    idx, xyz = s.ca()
    rows = [k for k, r in enumerate(idx) if chain is None or s.residues[r][0] == chain]
    return float(np.linalg.norm(xyz[rows[-1]] - xyz[rows[0]])) if len(rows) >= 2 else 0.0


# ---- the docking landscape ------------------------------------------------------------------------------------------------------
LANDSCAPE_POINTS = 2000          # the snapshots drawn: every one is analysed, a spread of them is returned (the lowest energies always)
FUNNEL_LOWEST = 100


def peptide_landscape(coordinates: np.ndarray, receptor_atoms: int, reference_receptor: np.ndarray, reference_peptide: np.ndarray,
                      energies: Sequence[float], replicas: Sequence[int], points: int = LANDSCAPE_POINTS) -> Dict[str, object]:
    """Where the peptide of every snapshot of a docking sits against the top model, and what the simulation scored it.

    `coordinates` is `(snapshots, atoms, 3)` with the receptor's C-alpha atoms first and the peptide's after them; each snapshot is fitted to the
    reference by its receptor alone (so a receptor that moves is followed, and one that does not is not disturbed) and the peptide's C-alpha RMSD to
    the reference peptide is read in that frame, with no fit of its own: how far the pose is, not how well it could be rotated onto the other.
    `energies` are CABS-flex's interaction energies (its own units; lower is a tighter fit). The answer is the points to draw, the funnel
    (of the lowest-energy snapshots, how many sit near the top model) and what is needed to place the models on the same axes."""
    n = int(len(coordinates))
    if n == 0 or receptor_atoms < 3 or coordinates.shape[1] != receptor_atoms + len(reference_peptide) or len(reference_receptor) != receptor_atoms:
        return {}
    rmsds = np.empty(n)
    for i in range(n):
        rotation, shift = kabsch(coordinates[i, :receptor_atoms], reference_receptor)
        peptide = coordinates[i, receptor_atoms:] @ rotation + shift
        rmsds[i] = rmsd(peptide, reference_peptide)
    energy = np.asarray(energies, dtype=float)
    order = np.argsort(energy)
    keep = set(order[:min(n, points // 4)].tolist())
    step = max(1, math.ceil(n / max(1, points - len(keep))))
    keep.update(range(0, n, step))
    chosen = sorted(keep)
    lowest = order[:min(n, FUNNEL_LOWEST)]
    return {
        "snapshots": n, "replicas": len(set(int(r) for r in replicas)), "unit": "CABS interaction energy, lower is tighter",
        "points": [[round(float(rmsds[i]), 2), round(float(energy[i]), 2), int(replicas[i])] for i in chosen],
        "best": {"energy": round(float(energy[order[0]]), 2), "peptide_rmsd_A": round(float(rmsds[order[0]]), 2)},
        "funnel": {"lowest": int(len(lowest)), "within_3A": round(float((rmsds[lowest] <= 3.0).mean()), 3), "within_5A": round(float((rmsds[lowest] <= 5.0).mean()), 3),
                   "median_rmsd_A": round(float(np.median(rmsds[lowest])), 2)},
        "energy_range": [round(float(energy.min()), 2), round(float(energy.max()), 2)],
        "_rmsds": rmsds, "_energy": energy,
    }


def place_model(landscape: Dict[str, object], peptide_rmsd: float) -> Optional[Dict[str, float]]:
    """A model on the landscape's axes: the snapshot whose peptide is closest to the model's, and that snapshot's energy."""
    rmsds, energy = landscape.get("_rmsds"), landscape.get("_energy")
    if rmsds is None or energy is None or not len(rmsds):
        return None
    nearest = int(np.argmin(np.abs(rmsds - peptide_rmsd)))
    return {"peptide_rmsd_A": round(float(peptide_rmsd), 2), "energy": round(float(energy[nearest]), 2)}
