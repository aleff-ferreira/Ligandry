"""Poses of a result: listing them with their scores, extracting one, converting it, and the receptor they sit in.

AutoDock-GPU poses come from the DLG (one `DOCKED:` block per run, Meeko's `REMARK SMILES` lines kept, so bond
orders can be rebuilt); GNINA poses are the records of its SDF.gz; Vina-GPU poses are the `MODEL` blocks of its
output PDBQT; Boltz-2 writes one PDB per prediction; DynamicBind poses are not collected by the adapter, which the
API says plainly (UX_SPEC 6.5). SDF conversion of a PDBQT pose runs `pose_worker.py` in the `rdkit-meeko`
environment once per molecule and caches the file next to the engine output.
"""

from __future__ import annotations

import gzip
import itertools
import json
import math
import os
import re
import subprocess
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import base64
import hashlib

from . import atom_map
from . import frozen_check as frozen_check_module
from . import natz
from .dlg import DlgResult, extract_pose, parse_dlg
from .messages import load as _catalogue
from .prep.tools import PrepError, find_tool
from .results import EXTRA_META, score_metadata, contacts as distance_contacts, figure, missing, not_applicable, parse_atoms
from .validity_worker import ALKALINE_EARTH_IONS, METAL_BOND_FACTOR, METAL_DONORS, METAL_IONS, NON_DONOR_METAL_CLASH_A

WORKER = Path(__file__).parent / "pose_worker.py"
_SDF_TAG = re.compile(r">\s*<([^>]+)>[^\n]*\n([^\n]*)")
_MODEL = re.compile(r"^MODEL\s+(\d+)", re.M)
_POSE_ID = re.compile(r"^([0-9a-f]{16})-(\d+)$")
POSE_FORMATS = ("sdf", "pdbqt", "pdb")
MEDIA = {"sdf": "chemical/x-mdl-sdfile", "pdbqt": "chemical/x-pdbqt", "pdb": "chemical/x-pdb", "cif": "chemical/x-mmcif"}
NATIVE_FORMAT = {"autodock-gpu": "pdbqt", "gnina": "sdf", "vina-gpu": "pdbqt", "boltz2": "pdb", "dynamicbind": "none", "cellgemma": "none"}
FRAME = {"boltz2": "prediction"}
DEFAULT_CONTACT_CUTOFF_A = 4.5                   # UX_SPEC 6.5: pocket residues within 4.5 A by default, adjustable


class PoseError(Exception):
    def __init__(self, code: str, title: str, cause: Optional[str] = None, status: int = 404):
        super().__init__(title)
        self.code, self.title, self.cause, self.status = code, title, cause, status


def _read_text(path: Path) -> str:
    if path.suffix == ".gz":
        with gzip.open(path, "rt", errors="ignore") as fh:
            return fh.read()
    return path.read_text(errors="ignore")


def heavy_rmsd(a: Sequence[Dict[str, Any]], b: Sequence[Dict[str, Any]]) -> Optional[float]:
    """RMSD over heavy atoms in file order (no symmetry correction), None when the atom lists differ."""
    ha = [x for x in a if x["element"] != "H"]
    hb = [x for x in b if x["element"] != "H"]
    if not ha or len(ha) != len(hb):
        return None
    return round(math.sqrt(sum((p["x"] - q["x"]) ** 2 + (p["y"] - q["y"]) ** 2 + (p["z"] - q["z"]) ** 2
                               for p, q in zip(ha, hb)) / len(ha)), 3)


_LONG_BOND_ELEMENTS = {"S", "P", "Cl", "Br", "I", "Si", "Se"}


def _dist_sq(p: Dict[str, Any], q: Dict[str, Any]) -> float:
    return (p["x"] - q["x"]) ** 2 + (p["y"] - q["y"]) ** 2 + (p["z"] - q["z"]) ** 2


def _build_heavy_graph(atoms: Sequence[Dict[str, Any]]) -> Tuple[List[int], Dict[int, List[int]], Dict[int, Dict[str, List[int]]], Dict[int, Any]]:
    """Decompose heavy atoms into core vertices, core adjacency, leaf groups per core vertex, and 3-round WL colors."""
    m = len(atoms)
    adj: List[List[int]] = [[] for _ in range(m)]
    for i in range(m):
        ei = atoms[i]["element"]
        for j in range(i + 1, m):
            cutoff = 2.25 if (ei in _LONG_BOND_ELEMENTS or atoms[j]["element"] in _LONG_BOND_ELEMENTS) else 1.95
            d2 = _dist_sq(atoms[i], atoms[j])
            if 0.16 <= d2 <= cutoff * cutoff:
                adj[i].append(j)
                adj[j].append(i)
    is_leaf = [len(adj[i]) == 1 and len(adj[adj[i][0]]) > 1 for i in range(m)]
    core = [i for i in range(m) if not is_leaf[i]]
    core_adj = {u: [v for v in adj[u] if not is_leaf[v]] for u in core}
    leaves: Dict[int, Dict[str, List[int]]] = {u: {} for u in core}
    for i in range(m):
        if is_leaf[i]:
            parent = adj[i][0]
            leaves[parent].setdefault(atoms[i]["element"], []).append(i)
    color: Dict[int, Any] = {
        u: (atoms[u]["element"], len(core_adj[u]), tuple(sorted((el, len(ix)) for el, ix in leaves[u].items())))
        for u in core
    }
    for _ in range(3):
        color = {u: (color[u], tuple(sorted(color[v] for v in core_adj[u]))) for u in core}
    return core, core_adj, leaves, color


def _leaf_match_cost(atoms_a: Sequence[Dict[str, Any]], leaves_u: Dict[str, List[int]],
                     atoms_b: Sequence[Dict[str, Any]], leaves_v: Dict[str, List[int]]) -> float:
    total = 0.0
    for el, idxs_a in leaves_u.items():
        idxs_b = leaves_v[el]
        k = len(idxs_a)
        if k == 1:
            total += _dist_sq(atoms_a[idxs_a[0]], atoms_b[idxs_b[0]])
        elif k <= 4:
            total += min(
                sum(_dist_sq(atoms_a[idxs_a[r]], atoms_b[perm[r]]) for r in range(k))
                for perm in itertools.permutations(idxs_b)
            )
        else:
            rem = list(idxs_b)
            for ia in idxs_a:
                best_j = min(rem, key=lambda jb: _dist_sq(atoms_a[ia], atoms_b[jb]))
                total += _dist_sq(atoms_a[ia], atoms_b[best_j])
                rem.remove(best_j)
    return total


def _largest_component(atoms: Sequence[Dict[str, Any]]) -> Tuple[List[int], int]:
    """Indices of the largest connected heavy-atom component and total component count."""
    m = len(atoms)
    adj: List[List[int]] = [[] for _ in range(m)]
    for i in range(m):
        ei = atoms[i]["element"]
        for j in range(i + 1, m):
            cutoff = 2.25 if (ei in _LONG_BOND_ELEMENTS or atoms[j]["element"] in _LONG_BOND_ELEMENTS) else 1.95
            d2 = _dist_sq(atoms[i], atoms[j])
            if 0.16 <= d2 <= cutoff * cutoff:
                adj[i].append(j)
                adj[j].append(i)
    seen = [False] * m
    comps: List[List[int]] = []
    for start in range(m):
        if seen[start]:
            continue
        comp: List[int] = []
        stack = [start]
        seen[start] = True
        while stack:
            u = stack.pop()
            comp.append(u)
            for nb in adj[u]:
                if not seen[nb]:
                    seen[nb] = True
                    stack.append(nb)
        comp.sort()
        comps.append(comp)
    best = max(comps, key=lambda c: (len(c), -c[0])) if comps else []
    return best, len(comps)


def _chiral_signatures(
    atoms: Sequence[Dict[str, Any]],
    core: Sequence[int],
    core_adj: Dict[int, List[int]],
    leaves: Dict[int, Dict[str, List[int]]],
    color: Dict[int, Any],
) -> Dict[int, Optional[float]]:
    """Signed normalized triple-product volume for tetrahedral stereocenters with distinct neighbor colors."""
    sigs: Dict[int, Optional[float]] = {}
    for u in core:
        if any(len(ix) >= 2 for ix in leaves[u].values()):
            sigs[u] = None
            continue
        deg = len(core_adj[u]) + len(leaves[u])
        el = atoms[u]["element"]
        if not ((deg == 3 and el == "C") or (deg == 4 and el in {"C", "Si", "P", "S"})):
            sigs[u] = None
            continue
        keyed: List[Tuple[Any, int]] = [((0, color[nb]), nb) for nb in core_adj[u]]
        keyed.extend(((1, kel), ix[0]) for kel, ix in leaves[u].items())
        if len({k for k, _ in keyed}) != deg:
            sigs[u] = None
            continue
        keyed.sort(key=lambda pair: pair[0])
        p = atoms[u]
        vecs: List[Tuple[float, float, float]] = []
        valid = True
        for _, nb in keyed[:3]:
            dx = atoms[nb]["x"] - p["x"]
            dy = atoms[nb]["y"] - p["y"]
            dz = atoms[nb]["z"] - p["z"]
            norm = math.sqrt(dx * dx + dy * dy + dz * dz)
            if norm < 1e-6:
                valid = False
                break
            vecs.append((dx / norm, dy / norm, dz / norm))
        if not valid:
            sigs[u] = None
            continue
        (x0, y0, z0), (x1, y1, z1), (x2, y2, z2) = vecs
        sigs[u] = x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2)
    return sigs


def symmetry_rmsd(a: Sequence[Dict[str, Any]], b: Sequence[Dict[str, Any]]) -> Optional[float]:
    """Symmetry-corrected heavy-atom RMSD via WL-colored core graph isomorphism + chiral parity + leaf matching."""
    ha = [x for x in a if x["element"] != "H"]
    hb = [x for x in b if x["element"] != "H"]
    m = len(ha)
    if not m or m != len(hb):
        return None
    if sorted(x["element"] for x in ha) != sorted(x["element"] for x in hb):
        return None
    comp_a, ncomp_a = _largest_component(ha)
    comp_b, ncomp_b = _largest_component(hb)
    if (
        ncomp_a > 1
        and ncomp_b > 1
        and 1 < len(comp_a) < m
        and len(comp_a) == len(comp_b)
        and sorted(ha[i]["element"] for i in comp_a) == sorted(hb[j]["element"] for j in comp_b)
    ):
        ha = [ha[i] for i in comp_a]
        hb = [hb[j] for j in comp_b]
        m = len(ha)
    file_order_sq = sum(_dist_sq(ha[i], hb[i]) for i in range(m)) if [x["element"] for x in ha] == [x["element"] for x in hb] else float("inf")
    core_a, cadj_a, leaves_a, col_a = _build_heavy_graph(ha)
    core_b, cadj_b, leaves_b, col_b = _build_heavy_graph(hb)
    if len(core_a) != len(core_b) or sorted(col_a.values()) != sorted(col_b.values()):
        return round(math.sqrt(file_order_sq / m), 3) if math.isfinite(file_order_sq) else None
    chiral_a = _chiral_signatures(ha, core_a, cadj_a, leaves_a, col_a)
    chiral_b = _chiral_signatures(hb, core_b, cadj_b, leaves_b, col_b)

    def chiral_ok(u: int, v: int) -> bool:
        sa, sb = chiral_a.get(u), chiral_b.get(v)
        return not (sa is not None and sb is not None and abs(sa) > 0.35 and abs(sb) > 0.35 and sa * sb < 0.0)

    cset_b = {v: set(cadj_b[v]) for v in core_b}
    by_col_b: Dict[Any, List[int]] = {}
    for v in core_b:
        by_col_b.setdefault(col_b[v], []).append(v)
    order_a: List[int] = []
    remaining = set(core_a)
    while remaining:
        nxt = min(
            remaining,
            key=lambda u: (
                0 if any(nb in order_a for nb in cadj_a[u]) else 1,
                len(by_col_b[col_a[u]]),
                -len(cadj_a[u]),
                u,
            ),
        )
        order_a.append(nxt)
        remaining.remove(nxt)
    placed_nbs = {u: [nb for nb in cadj_a[u] if order_a.index(nb) < order_a.index(u)] for u in order_a}
    cost_cache: Dict[Tuple[int, int], float] = {}

    def node_cost(u: int, v: int) -> float:
        res = cost_cache.get((u, v))
        if res is None:
            res = _dist_sq(ha[u], hb[v]) + _leaf_match_cost(ha, leaves_a[u], hb, leaves_b[v])
            cost_cache[(u, v)] = res
        return res

    best_sq = float("inf")
    if core_a == core_b and all(
        col_a[u] == col_b[u] and set(cadj_a[u]) == cset_b[u] and chiral_ok(u, u)
        for u in core_a
    ):
        best_sq = sum(node_cost(u, u) for u in core_a)

    mapping: Dict[int, int] = {}
    used_b: set[int] = set()
    states = 0

    def backtrack(idx: int, acc_sq: float) -> None:
        nonlocal best_sq, states
        if acc_sq >= best_sq or states >= 2048:
            return
        if idx == len(order_a):
            best_sq = acc_sq
            return
        states += 1
        u = order_a[idx]
        req_b = [mapping[nb] for nb in placed_nbs[u]]
        cands = [v for v in by_col_b[col_a[u]] if v not in used_b and chiral_ok(u, v) and all(rb in cset_b[v] for rb in req_b)]
        cands.sort(key=lambda v: node_cost(u, v))
        for v in cands:
            nc = acc_sq + node_cost(u, v)
            if nc >= best_sq:
                break
            mapping[u] = v
            used_b.add(v)
            backtrack(idx + 1, nc)
            used_b.remove(v)
            del mapping[u]

    backtrack(0, 0.0)
    return round(math.sqrt(best_sq / m), 3) if math.isfinite(best_sq) else None


# ---- AutoDock-GPU --------------------------------------------------------------------------------
def _dlg_path(result: Dict[str, Any]) -> Optional[Path]:
    pose_path = result.get("pose_path")
    if not pose_path:
        return None
    path = Path(pose_path)
    if path.suffix == ".dlg":
        return path if path.is_file() else None
    dlg = path.with_name(path.name.replace("-best.pdbqt", ".dlg"))
    return dlg if dlg.is_file() else None


_DLG_BLOCKS_LOCK = threading.Lock()
_DLG_BLOCKS: "OrderedDict[Tuple[str, int, int], Dict[int, str]]" = OrderedDict()      # (path, mtime, size) -> {run: PDBQT of the pose}, least recently used first
_DLG_BLOCKS_KEPT = 6                                                                  # DLGs whose poses are kept (a few hundred kB each): the molecule being looked at
_DLG_MODEL = re.compile(r"DOCKED:\s*MODEL\s+(\d+)")


def _dlg_pose_blocks(dlg: Path) -> Dict[int, str]:
    """`{run: PDBQT text of its pose}` for every run of a DLG, read in one pass (what `extract_pose` returns for each run, which reads the whole
    file every time: 100 poses of a 500 kB DLG were read 200 times for one molecule page). Kept for the last few DLGs, keyed by the file's
    modification time and size, so a rewritten file is read again."""
    stat = dlg.stat()
    key = (str(dlg), stat.st_mtime_ns, stat.st_size)
    with _DLG_BLOCKS_LOCK:
        if key in _DLG_BLOCKS:
            _DLG_BLOCKS.move_to_end(key)
            return _DLG_BLOCKS[key]
    blocks: Dict[int, str] = {}
    run: Optional[int] = None
    lines: List[str] = []
    for line in _read_text(dlg).splitlines():
        m = _DLG_MODEL.match(line)
        if m:
            run, lines = int(m.group(1)), []
        if run is None or not line.startswith("DOCKED:") or line.startswith("DOCKED: USER"):
            continue
        lines.append(line[8:] if line.startswith("DOCKED: ") else line[7:])
        if line.startswith("DOCKED: ENDMDL"):
            blocks.setdefault(run, "\n".join(lines) + "\n")
            run, lines = None, []
    if run is not None and lines:                                        # a run the file stops in the middle of is what `extract_pose` returns too
        blocks.setdefault(run, "\n".join(lines) + "\n")
    with _DLG_BLOCKS_LOCK:
        _DLG_BLOCKS[key] = blocks
        _DLG_BLOCKS.move_to_end(key)
        while len(_DLG_BLOCKS) > _DLG_BLOCKS_KEPT:
            _DLG_BLOCKS.popitem(last=False)
    return blocks


def adg_poses(result: Dict[str, Any]) -> Dict[str, Any]:
    dlg = _dlg_path(result)
    if dlg is None:
        return {"available": False, "reason": "the DLG of this molecule is not on disk any more", "poses": []}
    parsed = parse_dlg(dlg)
    if parsed is None:
        return {"available": False, "reason": "the DLG holds no docking result", "poses": []}
    rmsd_rows = {r.run: r for r in parsed.rmsd_table}
    cluster_of = {c.run: c for c in parsed.clusters}
    blocks = _dlg_pose_blocks(dlg)
    best_atoms = parse_atoms(blocks.get(parsed.best_run) or "")
    poses = []
    for run in sorted(parsed.energies):
        cluster = next((c for c in parsed.clusters if any(r.run == run and r.rank == c.rank for r in parsed.rmsd_table)), None)
        row = rmsd_rows.get(run)
        atoms = parse_atoms(blocks.get(run) or "")
        poses.append({"n": run, "run": run, "energy_kcal_mol": parsed.energies[run], "is_best": run == parsed.best_run,
                      "cluster": (row.rank if row else (cluster_of[run].rank if run in cluster_of else None)),
                      "rank_in_cluster": row.sub_rank if row else None,
                      "cluster_rmsd_angstrom": row.cluster_rmsd if row else None,
                      "reference_rmsd_angstrom": row.reference_rmsd if row else None,
                      "rmsd_to_best_angstrom": heavy_rmsd(atoms, best_atoms) if run != parsed.best_run else 0.0,
                      "rmsd_symmetry_angstrom": symmetry_rmsd(atoms, best_atoms) if run != parsed.best_run else 0.0,
                      "breakdown": parsed.breakdowns.get(run, {}), "cluster_size": cluster.size if cluster else None})
    clusters = [{"rank": c.rank, "lowest_energy_kcal_mol": c.lowest_energy, "run": c.run, "mean_energy_kcal_mol": c.mean_energy,
                 "size": c.size} for c in parsed.clusters]
    return {"available": True, "engine": "autodock-gpu", "n_runs": parsed.n_runs, "best": parsed.best_run, "clusters": clusters,
            "poses": poses, "rmsd_note": "RMSD to the best pose: heavy atoms in file order, no symmetry correction; "
                                         "cluster and reference RMSD as the engine printed them"}


def adg_pose_pdbqt(result: Dict[str, Any], n: int) -> Optional[str]:
    dlg = _dlg_path(result)
    return _dlg_pose_blocks(dlg).get(n) if dlg else None


def adg_pose_atoms(result: Dict[str, Any]) -> Dict[int, List[Dict[str, Any]]]:
    """The atoms of every pose (run) in the DLG of an AutoDock-GPU result, read in one pass: `{run: [atom, ...]}`, empty when there is no DLG.

    `extract_pose` reads the whole file for each pose; the re-docking check needs all of them (best-sampled recovery) and this reads it once.
    """
    dlg = _dlg_path(result)
    if dlg is None:
        return {}
    out: Dict[int, List[Dict[str, Any]]] = {}
    run: Optional[int] = None
    block: List[str] = []
    for line in _read_text(dlg).splitlines():
        if not line.startswith("DOCKED:"):
            continue
        body = line[8:] if line.startswith("DOCKED: ") else line[7:]
        if body.startswith("MODEL"):
            parts = body.split()
            run, block = (int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else None), []
        elif body.startswith(("ATOM", "HETATM")):
            block.append(body)
        elif body.startswith("ENDMDL") and run is not None:
            out[run] = parse_atoms("\n".join(block))
            run, block = None, []
    return out


def adg_pose_properties(parsed: DlgResult) -> Dict[str, Dict[str, Any]]:
    """SDF properties per pose index (file order) for the converted file."""
    props = {}
    for index, run in enumerate(parsed.model_order, 1):
        props[str(index)] = {"run": run, "estimated_free_energy_kcal_mol": parsed.energies.get(run),
                             **{f"term_{k}_kcal_mol": v for k, v in parsed.breakdowns.get(run, {}).items()},
                             "free_bonds_engine": parsed.rotatable_bonds, "seed": ",".join(str(s) for s in parsed.seeds),
                             "engine": f"AutoDock-GPU {parsed.version or ''}".strip()}
    return props


# ---- GNINA / Vina-GPU / Boltz-2 ------------------------------------------------------------------
_SDF_TERMINATOR = re.compile(r"^\$\$\$\$[^\n]*\n?", re.MULTILINE)


def sdf_records(text: str) -> List[Tuple[str, Dict[str, str]]]:
    """The records of an SDF, each as it was written plus its `$$$$` line, with its data tags.

    A record starts at its title line, and the title may be empty (OpenBabel writes GNINA's poses with an empty one): the line is
    part of the record, so only the terminator of the previous record is removed from the front, never every newline, or the
    counts line would move up by one and the pose could not be read."""
    bodies: List[str] = []
    for record in _SDF_TERMINATOR.split(text):
        stripped = record.strip()
        if not stripped:
            continue
        if bodies and _SDF_TAG.match(stripped) and not re.search(r"^M  END\s*$", record, re.MULTILINE):
            # GNINA can copy an SDF input terminator and then append its scores after it.
            bodies[-1] = f"{bodies[-1].rstrip()}\n\n{stripped}"
        else:
            bodies.append(record)
    out = []
    for body in bodies:
        tags = {k.strip(): v.strip() for k, v in _SDF_TAG.findall(body)}
        ending = "\n\n$$$$\n" if tags else "\n$$$$\n"
        out.append((body.rstrip("\n") + ending, tags))
    return out


def gnina_poses(result: Dict[str, Any]) -> Dict[str, Any]:
    pose_path = result.get("pose_path")
    path = Path(pose_path) if pose_path else None
    if path is None or not path.is_file():
        return {"available": False, "reason": "GNINA's output file for this molecule is not on disk any more", "poses": []}
    records = sdf_records(_read_text(path))
    scored = [(rec, tags) for rec, tags in records if "minimizedAffinity" in tags]
    if not scored:
        return {"available": False, "reason": "no scored poses in GNINA's output", "poses": []}
    vina = [float(t["minimizedAffinity"]) for _, t in scored]
    best_vina = vina.index(min(vina)) + 1
    atoms_best = _sdf_atoms(scored[best_vina - 1][0])
    poses = []
    for i, (rec, tags) in enumerate(scored, 1):
        atoms_i = _sdf_atoms(rec)
        poses.append({"n": i, "minimized_affinity_kcal_mol": float(tags["minimizedAffinity"]),
                      "cnn_score": _float(tags.get("CNNscore")), "cnn_affinity": _float(tags.get("CNNaffinity")),
                      "cnn_vs": _float(tags.get("CNN_VS")), "cnn_variance": _float(tags.get("CNNaffinity_variance")),
                      "is_best_vina": i == best_vina, "is_gnina_favourite": i == 1,
                      "rmsd_to_best_angstrom": heavy_rmsd(atoms_i, atoms_best) if i != best_vina else 0.0,
                      "rmsd_symmetry_angstrom": symmetry_rmsd(atoms_i, atoms_best) if i != best_vina else 0.0})
    return {"available": True, "engine": "gnina", "n_poses": len(poses), "best": best_vina, "poses": poses,
            "pose_choice": {"shown": "best_vina", "pose": best_vina, "gnina_favourite": 1, "id": "GN-RANK",
                            "text": f"These numbers are for pose {best_vina} of {len(poses)}, the pose with the best Vina score. "
                                    f"GNINA's own favourite is pose 1."},
            "rmsd_note": "RMSD to the best-Vina pose: heavy atoms in file order, no symmetry correction"}


def _float(v: Optional[str]) -> Optional[float]:
    try:
        return float(v) if v is not None else None
    except ValueError:
        return None


def _sdf_atoms(record: str) -> List[Dict[str, Any]]:
    lines = record.splitlines()
    try:
        n = int(lines[3][:3])
    except (IndexError, ValueError):
        return []
    atoms = []
    for line in lines[4:4 + n]:
        try:
            atoms.append({"x": float(line[0:10]), "y": float(line[10:20]), "z": float(line[20:30]),
                          "element": line[31:34].strip(), "name": line[31:34].strip()})
        except ValueError:
            return []
    return atoms


def gnina_pose_sdf(result: Dict[str, Any], n: int) -> Optional[str]:
    path = Path(result["pose_path"])
    if not path.is_file():
        return None
    scored = [rec for rec, tags in sdf_records(_read_text(path)) if "minimizedAffinity" in tags]
    return scored[n - 1] if 1 <= n <= len(scored) else None


def pdbqt_models(text: str) -> List[str]:
    """`MODEL ... ENDMDL` blocks of a multi-model PDBQT (Vina-style output); the whole text when it has none."""
    if not _MODEL.search(text):
        return [text]
    blocks, current = [], []
    for line in text.splitlines():
        if line.startswith("MODEL"):
            current = [line]
        elif line.startswith("ENDMDL"):
            current.append(line)
            blocks.append("\n".join(current) + "\n")
            current = []
        elif current:
            current.append(line)
    return blocks


def vina_poses(result: Dict[str, Any]) -> Dict[str, Any]:
    path = Path(result["pose_path"]) if result.get("pose_path") else None
    if path is None or not path.is_file():
        return {"available": False, "reason": "the output file is not on disk any more", "poses": []}
    blocks = pdbqt_models(path.read_text(errors="ignore"))
    best_atoms = parse_atoms(blocks[0]) if blocks else []
    poses = []
    for i, block in enumerate(blocks, 1):
        m = re.search(r"REMARK VINA RESULT:\s+([+-]?\d+\.\d+)", block)
        atoms = parse_atoms(block)
        poses.append({"n": i, "vina_kcal_mol": float(m.group(1)) if m else None, "is_best": i == 1,
                      "rmsd_to_best_angstrom": heavy_rmsd(atoms, best_atoms) if i != 1 else 0.0,
                      "rmsd_symmetry_angstrom": symmetry_rmsd(atoms, best_atoms) if i != 1 else 0.0})
    return {"available": True, "engine": result["engine"], "n_poses": len(poses), "best": 1, "poses": poses,
            "rmsd_note": "RMSD to the best pose: heavy atoms in file order, no symmetry correction"}


# ---- Kabsch 3D superposition & unified coordinate frame (Boltz-2 & DynamicBind) -----------------
_STD_AA = {
    "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
    "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
    "MSE", "HID", "HIE", "HIP", "CYX", "ASH", "GLH", "LYN",
}


def _extract_ca_atoms(pdb_text: str) -> List[Dict[str, Any]]:
    """Extract ordered C-alpha atoms from ATOM records of a PDB string (deduplicating altlocs per residue)."""
    ca: List[Dict[str, Any]] = []
    seen: set[Tuple[str, str]] = set()
    for line in pdb_text.splitlines():
        if not line.startswith("ATOM") or len(line) < 54:
            continue
        aname = line[12:16].strip()
        if aname != "CA":
            continue
        resname = line[17:20].strip()
        chain = line[21:22].strip() or "A"
        resnum = line[22:27].strip()
        if (chain, resnum) in seen:
            continue
        try:
            x, y, z = float(line[30:38]), float(line[38:46]), float(line[46:54])
        except ValueError:
            continue
        bfac = _float(line[60:66].strip()) if len(line) >= 66 else None
        seen.add((chain, resnum))
        ca.append({"chain": chain, "resnum": resnum, "resname": resname, "x": x, "y": y, "z": z, "bfactor": bfac})
    return ca


def _match_ca_pairs(
    mobile_ca: Sequence[Dict[str, Any]],
    target_ca: Sequence[Dict[str, Any]],
) -> Tuple[List[Tuple[float, float, float]], List[Tuple[float, float, float]]]:
    """Match C-alpha coordinates between predicted protein (mobile) and reference receptor (target)."""
    if len(mobile_ca) < 3 or len(target_ca) < 3:
        return [], []
    min_req = max(3, int(0.5 * min(len(mobile_ca), len(target_ca))))

    # Tier 1: Exact (chain, resnum, resname) or (chain, resnum) match
    tgt_by_cr = {(a["chain"], a["resnum"]): a for a in target_ca}
    m1, t1 = [], []
    for a in mobile_ca:
        b = tgt_by_cr.get((a["chain"], a["resnum"]))
        if b is not None and (a["resname"] == b["resname"] or not a["resname"] or not b["resname"]):
            m1.append((a["x"], a["y"], a["z"]))
            t1.append((b["x"], b["y"], b["z"]))
    if len(m1) >= min_req:
        return m1, t1

    # Tier 2: Chain-agnostic (resnum, resname) match (e.g., Boltz-2 chain A vs receptor chain B)
    tgt_by_r: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for a in target_ca:
        tgt_by_r.setdefault((a["resnum"], a["resname"]), a)
    m2, t2 = [], []
    for a in mobile_ca:
        b = tgt_by_r.get((a["resnum"], a["resname"]))
        if b is not None:
            m2.append((a["x"], a["y"], a["z"]))
            t2.append((b["x"], b["y"], b["z"]))
    if len(m2) >= min_req:
        return m2, t2

    # Tier 3: 1-to-1 ordered sequence match when C-alpha counts are identical (Boltz-2 renumbered 1..N)
    if len(mobile_ca) == len(target_ca):
        return (
            [(a["x"], a["y"], a["z"]) for a in mobile_ca],
            [(b["x"], b["y"], b["z"]) for b in target_ca],
        )

    # Tier 4: Dynamic programming LCS alignment on residue names when lengths differ slightly
    n_m, n_t = len(mobile_ca), len(target_ca)
    if n_m <= 2500 and n_t <= 2500:
        dp = [[0] * (n_t + 1) for _ in range(n_m + 1)]
        for i in range(n_m - 1, -1, -1):
            ri = mobile_ca[i]["resname"]
            row_i = dp[i]
            row_next = dp[i + 1]
            for j in range(n_t - 1, -1, -1):
                if ri == target_ca[j]["resname"]:
                    row_i[j] = 1 + row_next[j + 1]
                else:
                    row_i[j] = row_next[j] if row_next[j] >= row_i[j + 1] else row_i[j + 1]
        m4, t4 = [], []
        i, j = 0, 0
        while i < n_m and j < n_t:
            if mobile_ca[i]["resname"] == target_ca[j]["resname"]:
                m4.append((mobile_ca[i]["x"], mobile_ca[i]["y"], mobile_ca[i]["z"]))
                t4.append((target_ca[j]["x"], target_ca[j]["y"], target_ca[j]["z"]))
                i += 1
                j += 1
            elif dp[i + 1][j] >= dp[i][j + 1]:
                i += 1
            else:
                j += 1
        if len(m4) >= 3:
            return m4, t4

    return [], []


def kabsch_transform(
    mobile_pts: Sequence[Tuple[float, float, float]],
    target_pts: Sequence[Tuple[float, float, float]],
) -> Optional[Tuple[List[List[float]], List[float], float]]:
    """Optimal proper rigid-body rotation R (3x3 row-vector form) and translation t (3,) superposing mobile onto target.

    Minimizes RMSD over matched 3D points `p_aligned = p @ R + t` with det(R) = +1.
    Returns `(R, t, rmsd_A)` or None when fewer than 3 non-degenerate points are given.
    """
    if len(mobile_pts) < 3 or len(mobile_pts) != len(target_pts):
        return None
    import numpy as np

    P = np.asarray(mobile_pts, dtype=np.float64)
    Q = np.asarray(target_pts, dtype=np.float64)
    p_bar = P.mean(axis=0)
    q_bar = Q.mean(axis=0)
    Pc = P - p_bar
    Qc = Q - q_bar
    H = Pc.T @ Qc
    U, _, Vt = np.linalg.svd(H)
    det_sign = 1.0 if float(np.linalg.det(U @ Vt)) >= 0.0 else -1.0
    D = np.diag([1.0, 1.0, det_sign])
    R_row = U @ D @ Vt
    t = q_bar - (p_bar @ R_row)
    aligned = (P @ R_row) + t
    rmsd = float(np.sqrt(np.mean(np.sum((aligned - Q) ** 2, axis=1))))
    return R_row.tolist(), t.tolist(), round(rmsd, 3)


def _apply_point(x: float, y: float, z: float, rot: Sequence[Sequence[float]], trans: Sequence[float]) -> Tuple[float, float, float]:
    nx = x * rot[0][0] + y * rot[1][0] + z * rot[2][0] + trans[0]
    ny = x * rot[0][1] + y * rot[1][1] + z * rot[2][1] + trans[1]
    nz = x * rot[0][2] + y * rot[1][2] + z * rot[2][2] + trans[2]
    return nx, ny, nz


def _apply_transform_pdb(pdb_text: str, rot: Sequence[Sequence[float]], trans: Sequence[float]) -> str:
    """Transform all ATOM/HETATM coordinates in a PDB string by `p' = p @ rot + trans`."""
    out: List[str] = []
    for line in pdb_text.splitlines():
        if line.startswith(("ATOM", "HETATM")) and len(line) >= 54:
            try:
                x, y, z = float(line[30:38]), float(line[38:46]), float(line[46:54])
                nx, ny, nz = _apply_point(x, y, z, rot, trans)
                line = f"{line[:30]}{nx:8.3f}{ny:8.3f}{nz:8.3f}{line[54:]}"
            except ValueError:
                pass
        out.append(line)
    return "\n".join(out) + ("\n" if pdb_text.endswith("\n") else "")


def _apply_transform_sdf(sdf_text: str, rot: Sequence[Sequence[float]], trans: Sequence[float]) -> str:
    """Transform all atom coordinates in a V2000 SDF record by `p' = p @ rot + trans`."""
    lines = sdf_text.splitlines()
    if len(lines) < 4:
        return sdf_text
    try:
        n_atoms = int(lines[3][:3])
    except ValueError:
        return sdf_text
    for idx in range(4, min(4 + n_atoms, len(lines))):
        line = lines[idx]
        if len(line) >= 30:
            try:
                x, y, z = float(line[0:10]), float(line[10:20]), float(line[20:30])
                nx, ny, nz = _apply_point(x, y, z, rot, trans)
                lines[idx] = f"{nx:10.4f}{ny:10.4f}{nz:10.4f}{line[30:]}"
            except ValueError:
                pass
    return "\n".join(lines) + "\n"


def _split_complex_pdb(pdb_text: str, name: str = "LIG") -> Tuple[str, str, Optional[float]]:
    """Split a co-folded/induced-fit PDB into `(protein_pdb, ligand_pdb, plddt_mean)`.

    `HETATM` records (or non-standard amino acid records on chain B when chain A is protein) become `ligand_pdb`.
    If the file contains only ligand atoms (or no protein C-alpha records), `ligand_pdb` keeps all atom records.
    """
    protein_lines: List[str] = []
    ligand_lines: List[str] = []
    conect_lines: List[str] = []
    bfactors: List[float] = []

    for line in pdb_text.splitlines():
        if line.startswith("CONECT"):
            conect_lines.append(line)
            continue
        if not line.startswith(("ATOM", "HETATM")) or len(line) < 54:
            continue
        resname = line[17:20].strip()
        chain = line[21:22].strip()
        is_het = line.startswith("HETATM") or (resname not in _STD_AA and chain != "A")
        if is_het:
            lig_line = ("HETATM" + line[6:]) if line.startswith("ATOM") else line
            ligand_lines.append(lig_line)
        else:
            protein_lines.append(line)
            if len(line) >= 66:
                bf = _float(line[60:66].strip())
                if bf is not None and bf > 0.0:
                    bfactors.append(bf)

    if not ligand_lines and protein_lines:
        # Fallback if a test fixture wrote ligand atoms as ATOM records with no protein CA trace
        has_ca = any(l[12:16].strip() == "CA" and l[17:20].strip() in _STD_AA for l in protein_lines)
        if not has_ca:
            ligand_lines = [("HETATM" + l[6:]) for l in protein_lines]
            protein_lines = []

    plddt_mean = round(sum(bfactors) / len(bfactors), 2) if bfactors else None
    prot_str = ("\n".join([f"COMPND    {name}_protein", *protein_lines, "END"]) + "\n") if protein_lines else ""
    lig_str = ("\n".join([f"COMPND    {name}", *ligand_lines, *conect_lines, "END"]) + "\n") if ligand_lines else ""
    return prot_str, lig_str, plddt_mean


def pdb_to_sdf(pdb_text: str, name: str = "LIG") -> str:
    """Convert ligand PDB atom records into a V2000 SDF block with covalent bonds inferred from interatomic distances."""
    atoms = parse_atoms(pdb_text)
    n = len(atoms)
    bonds: List[Tuple[int, int]] = []
    for i in range(n):
        ei = atoms[i]["element"]
        for j in range(i + 1, n):
            ej = atoms[j]["element"]
            if ei == "H" and ej == "H":
                continue
            if ei == "H" or ej == "H":
                cutoff = 1.25
            elif ei in _LONG_BOND_ELEMENTS or ej in _LONG_BOND_ELEMENTS:
                cutoff = 2.25
            else:
                cutoff = 1.90
            d2 = _dist_sq(atoms[i], atoms[j])
            if 0.16 <= d2 <= cutoff * cutoff:
                bonds.append((i + 1, j + 1))
    out = [name or "LIG", "  Ligandry          3D", "", f"{n:3d}{len(bonds):3d}  0  0  0  0  0  0  0  0999 V2000"]
    for a in atoms:
        el = (a.get("element") or "C")[:2]
        out.append(f"{a['x']:10.4f}{a['y']:10.4f}{a['z']:10.4f} {el:<3} 0  0  0  0  0  0  0  0  0  0  0  0")
    for a1, a2 in bonds:
        out.append(f"{a1:3d}{a2:3d}  1  0  0  0  0")
    out.append("M  END")
    out.append("$$$$")
    return "\n".join(out) + "\n"


def _discover_receptor_text(result: Dict[str, Any], receptor_text: Optional[str] = None) -> Optional[str]:
    """Return `receptor_text` if provided, or auto-discover the run's receptor from `result` or `pose_path` ancestors."""
    if receptor_text:
        return receptor_text
    if result.get("receptor_text"):
        return str(result["receptor_text"])
    if result.get("receptor_path") and Path(result["receptor_path"]).is_file():
        rp = Path(result["receptor_path"])
        raw = rp.read_text(errors="ignore")
        return pdbqt_to_pdb(raw, rp.stem) if rp.suffix.lower() == ".pdbqt" else raw
    pose_path = result.get("pose_path")
    if not pose_path:
        return None
    cur = Path(pose_path).resolve().parent
    for _ in range(7):
        prep = cur / "prep" / "receptor"
        if prep.is_dir():
            pdbqt = next(iter(sorted(prep.glob("*.pdbqt"))), None)
            if pdbqt is not None:
                return pdbqt_to_pdb(pdbqt.read_text(errors="ignore"), pdbqt.stem)
            pdb = next(iter(sorted(prep.glob("*.pdb"))), None)
            if pdb is not None:
                return pdb.read_text(errors="ignore")
        if cur.parent == cur:
            break
        cur = cur.parent
    return None


def _pocket_backbone_rmsd(
    mobile_ca: Sequence[Dict[str, Any]],
    target_ca: Sequence[Dict[str, Any]],
    rot: Sequence[Sequence[float]],
    trans: Sequence[float],
    ligand_atoms: Sequence[Dict[str, Any]],
    pocket_cutoff_A: float = 8.0,
) -> Optional[float]:
    """C-alpha RMSD (in Å) after global Kabsch superposition restricted to receptor residues within `pocket_cutoff_A` of the ligand."""
    heavy = [a for a in ligand_atoms if a.get("element") != "H"]
    if not heavy:
        return None
    m_pts, t_pts = _match_ca_pairs(mobile_ca, target_ca)
    if not m_pts:
        return None
    c2 = pocket_cutoff_A * pocket_cutoff_A
    sq_dists: List[float] = []
    for (mx, my, mz), (tx, ty, tz) in zip(m_pts, t_pts):
        if any((tx - a["x"]) ** 2 + (ty - a["y"]) ** 2 + (tz - a["z"]) ** 2 <= c2 for a in heavy):
            ax, ay, az = _apply_point(mx, my, mz, rot, trans)
            sq_dists.append((ax - tx) ** 2 + (ay - ty) ** 2 + (az - tz) ** 2)
    if not sq_dists:
        return None
    return round(math.sqrt(sum(sq_dists) / len(sq_dists)), 3)


_WATER_RESNAMES = frozenset({"HOH", "WAT", "H2O", "DOD", "TIP", "TIP3", "SOL", "OH2"})
_COVALENT_RADII_A: Dict[str, float] = {
    "H": 0.31, "B": 0.84, "C": 0.76, "N": 0.71, "O": 0.66, "F": 0.57,
    "SI": 1.11, "P": 1.07, "S": 1.05, "CL": 1.02, "AS": 1.19, "SE": 1.20, "BR": 1.20, "I": 1.39,
    "ZN": 1.22, "FE": 1.32, "MN": 1.39, "CO": 1.26, "NI": 1.24, "CU": 1.32, "CD": 1.44, "MG": 1.41, "CA": 1.76,
}


def receptor_cofactors(receptor_text: Optional[str]) -> Dict[str, Any]:
    """Return sorted non-protein/non-water HETATM residue names and water presence in a receptor PDB/PDBQT."""
    if not receptor_text:
        return {"excluded_cofactors": [], "waters_excluded": False}
    cofactors: set[str] = set()
    has_waters = False
    for line in receptor_text.splitlines():
        if not line.startswith("HETATM") or len(line) < 20:
            continue
        atype = line[77:].strip().upper() if len(line) > 77 else ""
        if atype == "TZ":
            continue
        resname = line[17:20].strip().upper()
        if not resname or resname in _STD_AA:
            continue
        if resname in _WATER_RESNAMES:
            has_waters = True
            continue
        cofactors.add(resname)
    return {"excluded_cofactors": sorted(cofactors), "waters_excluded": has_waters}


def engine_receptor_provenance(
    engine: str,
    result: Optional[Dict[str, Any]] = None,
    receptor_text: Optional[str] = None,
) -> Dict[str, Any]:
    """Whether an engine sees the holo receptor or strips cofactors/waters (`sequence_only` / `protein_only`), or never reads it (`not_used`)."""
    mode = "sequence_only" if engine == "boltz2" else ("protein_only" if engine == "dynamicbind" else ("not_used" if engine == "cellgemma" else "holo"))
    if mode in ("holo", "not_used"):
        return {"receptor_mode": mode, "cofactors_excluded": False, "excluded_cofactors": [], "waters_excluded": False}
    meta = (result or {}).get("meta") or {}
    if isinstance(meta.get("excluded_cofactors"), list):
        excluded = [str(x) for x in meta["excluded_cofactors"]]
        waters = bool(meta.get("waters_excluded", False))
        cof_excl = bool(meta.get("cofactors_excluded", bool(excluded)))
        return {"receptor_mode": mode, "cofactors_excluded": cof_excl, "excluded_cofactors": excluded, "waters_excluded": waters}
    rec = _discover_receptor_text(result or {}, receptor_text)
    info = receptor_cofactors(rec)
    excluded = list(info["excluded_cofactors"])
    waters = bool(info["waters_excluded"])
    return {
        "receptor_mode": mode,
        "cofactors_excluded": bool(excluded),
        "excluded_cofactors": excluded,
        "waters_excluded": waters,
    }


def _boltz_model_files(pose_path: Path) -> List[Path]:
    """All `*_model_*.pdb` files belonging to the same Boltz-2 prediction directory, ordered by model index."""
    if not pose_path.is_file():
        return []
    parent = pose_path.parent
    siblings = sorted(
        parent.glob("*_model_*.pdb"),
        key=lambda p: int(re.search(r"_model_(\d+)", p.stem).group(1)) if re.search(r"_model_(\d+)", p.stem) else 0,
    )
    return siblings if siblings else [pose_path]


def boltz_poses(result: Dict[str, Any], receptor_text: Optional[str] = None) -> Dict[str, Any]:
    pose_path = Path(result["pose_path"]) if result.get("pose_path") else None
    if pose_path is None or not pose_path.is_file():
        return {"available": False, "engine": "boltz2", "n_poses": 0, "best": None, "poses": [],
                "reason": "the predicted structure is not on disk any more"}
    files = _boltz_model_files(pose_path)
    ref_rec = _discover_receptor_text(result, receptor_text)
    target_ca = _extract_ca_atoms(ref_rec) if ref_rec else []
    best_atoms: List[Dict[str, Any]] = []
    poses: List[Dict[str, Any]] = []
    aligned_any = False

    for i, fpath in enumerate(files, 1):
        raw = fpath.read_text(errors="ignore")
        prot_pdb, lig_pdb, plddt_mean = _split_complex_pdb(raw, result.get("ligand", "LIG"))
        mobile_ca = _extract_ca_atoms(prot_pdb) if prot_pdb else []
        m_pts, t_pts = _match_ca_pairs(mobile_ca, target_ca) if (mobile_ca and target_ca) else ([], [])
        kabsch = kabsch_transform(m_pts, t_pts) if len(m_pts) >= 3 else None
        backbone_rmsd: Optional[float] = None
        pocket_rmsd: Optional[float] = None
        if kabsch is not None and lig_pdb:
            rot, trans, backbone_rmsd = kabsch
            lig_pdb = _apply_transform_pdb(lig_pdb, rot, trans)
            atoms_i = parse_atoms(lig_pdb)
            pocket_rmsd = _pocket_backbone_rmsd(mobile_ca, target_ca, rot, trans, atoms_i)
            frame_label = "receptor"
            aligned_any = True
        else:
            atoms_i = parse_atoms(lig_pdb or raw)
            frame_label = "prediction frame: not superposed on the receptor"

        if i == 1:
            best_atoms = atoms_i

        # Check for per-model confidence JSON alongside the PDB
        m_idx = re.search(r"_model_(\d+)", fpath.stem)
        model_num = int(m_idx.group(1)) if m_idx else i - 1
        conf_files = list(fpath.parent.glob(f"confidence_*_model_{model_num}.json"))
        conf: Dict[str, Any] = {}
        if conf_files:
            try:
                conf = json.loads(conf_files[0].read_text(errors="ignore"))
            except ValueError:
                conf = {}

        poses.append({
            "n": i,
            "is_best": i == 1,
            "frame": frame_label,
            "backbone_rmsd_angstrom": backbone_rmsd,
            "pocket_backbone_rmsd_angstrom": pocket_rmsd,
            "plddt_mean": plddt_mean if plddt_mean is not None else _float(str(conf.get("complex_plddt"))) if conf.get("complex_plddt") is not None else None,
            "confidence_score": _float(str(conf.get("confidence_score"))) if conf.get("confidence_score") is not None else None,
            "iptm": _float(str(conf.get("iptm"))) if conf.get("iptm") is not None else None,
            "has_induced_receptor": bool(prot_pdb),
            "has_ligand": bool(lig_pdb),
            "rmsd_to_best_angstrom": heavy_rmsd(atoms_i, best_atoms) if (i != 1 and best_atoms and atoms_i) else (0.0 if atoms_i else None),
            "rmsd_symmetry_angstrom": symmetry_rmsd(atoms_i, best_atoms) if (i != 1 and best_atoms and atoms_i) else (0.0 if atoms_i else None),
        })

    return {
        "available": True,
        "engine": "boltz2",
        "n_poses": len(poses),
        "best": 1,
        "frame": "receptor" if aligned_any else "prediction",
        "poses": poses,
        "reason": None,
        "rmsd_note": "Predicted complex Kabsch-superposed onto reference receptor C-alpha atoms" if aligned_any else None,
    }


_DB_RANK = re.compile(r"rank(\d+)_ligand(?:_lddt([0-9.]+))?(?:_affinity([0-9.+-]+))?", re.I)


def _dynamicbind_pose_files(pose_path: Path) -> List[Tuple[Path, Optional[Path], Optional[float], Optional[float]]]:
    """Discover `(ligand_sdf, receptor_pdb, lddt, affinity)` tuples for DynamicBind output."""
    folder = pose_path if pose_path.is_dir() else pose_path.parent
    if not folder.is_dir():
        return []
    sdfs = sorted(
        folder.glob("rank*_ligand*.sdf"),
        key=lambda p: int(_DB_RANK.search(p.stem).group(1)) if _DB_RANK.search(p.stem) else 999,
    )
    if not sdfs:
        if pose_path.is_file() and pose_path.suffix.lower() in (".sdf", ".gz"):
            sdfs = [pose_path]
        else:
            sdfs = sorted(folder.glob("*.sdf"))
    out: List[Tuple[Path, Optional[Path], Optional[float], Optional[float]]] = []
    for idx, sdf_file in enumerate(sdfs, 1):
        m = _DB_RANK.search(sdf_file.stem)
        rank_num = int(m.group(1)) if m else idx
        lddt = _float(m.group(2)) if (m and m.group(2)) else None
        aff = _float(m.group(3)) if (m and m.group(3)) else None
        rec_candidates = sorted(folder.glob(f"rank{rank_num}_receptor*.pdb"))
        if not rec_candidates:
            rec_candidates = sorted(folder.glob("*receptor*.pdb"))
        rec_file = rec_candidates[0] if rec_candidates else None
        if rec_file is not None:
            corrected = folder / "frame-corrected" / rec_file.name
            if corrected.is_file():
                rec_file = corrected
        out.append((sdf_file, rec_file, lddt, aff))
    return out


def dynamicbind_poses(result: Dict[str, Any], receptor_text: Optional[str] = None) -> Dict[str, Any]:
    pose_path = Path(result["pose_path"]) if result.get("pose_path") else None
    if pose_path is None or not pose_path.exists():
        return {"available": False, "reason": "This engine's poses are not saved yet.", "code": "DB-POSES-LOST", "poses": []}
    discovered = _dynamicbind_pose_files(pose_path)
    if not discovered:
        return {"available": False, "reason": "This engine's poses are not saved yet.", "code": "DB-POSES-LOST", "poses": []}
    ref_rec = _discover_receptor_text(result, receptor_text)
    target_ca = _extract_ca_atoms(ref_rec) if ref_rec else []
    extras = result.get("extras") or {}
    best_atoms: List[Dict[str, Any]] = []
    poses: List[Dict[str, Any]] = []
    aligned_any = False

    for i, (sdf_file, rec_file, lddt, aff) in enumerate(discovered, 1):
        recs = sdf_records(_read_text(sdf_file))
        if not recs:
            continue
        sdf_block, tags = recs[0]
        if lddt is None:
            lddt = _float(tags.get("lddt")) or ( _float(str(extras.get("lddt"))) if i == 1 else None)
        if aff is None:
            aff = _float(tags.get("affinity")) or (_float(str(extras.get("affinity_best_pose"))) if i == 1 else _float(str(result.get("score"))))
        backbone_rmsd: Optional[float] = None
        pocket_rmsd: Optional[float] = None
        if rec_file is not None and rec_file.is_file() and target_ca:
            pred_rec = rec_file.read_text(errors="ignore")
            mobile_ca = _extract_ca_atoms(pred_rec)
            m_pts, t_pts = _match_ca_pairs(mobile_ca, target_ca)
            kabsch = kabsch_transform(m_pts, t_pts) if len(m_pts) >= 3 else None
            if kabsch is not None:
                rot, trans, backbone_rmsd = kabsch
                sdf_block = _apply_transform_sdf(sdf_block, rot, trans)
                atoms_i = _sdf_atoms(sdf_block)
                pocket_rmsd = _pocket_backbone_rmsd(mobile_ca, target_ca, rot, trans, atoms_i)
                aligned_any = True
            else:
                atoms_i = _sdf_atoms(sdf_block)
        else:
            atoms_i = _sdf_atoms(sdf_block)

        if i == 1:
            best_atoms = atoms_i

        poses.append({
            "n": i,
            "is_best": i == 1,
            "lddt": lddt,
            "affinity_pkd": aff,
            "backbone_rmsd_angstrom": backbone_rmsd,
            "pocket_backbone_rmsd_angstrom": pocket_rmsd,
            "has_induced_receptor": bool(rec_file and rec_file.is_file()),
            "rmsd_to_best_angstrom": heavy_rmsd(atoms_i, best_atoms) if (i != 1 and best_atoms and atoms_i) else (0.0 if atoms_i else None),
            "rmsd_symmetry_angstrom": symmetry_rmsd(atoms_i, best_atoms) if (i != 1 and best_atoms and atoms_i) else (0.0 if atoms_i else None),
        })

    if not poses:
        return {"available": False, "reason": "This engine's poses are not saved yet.", "code": "DB-POSES-LOST", "poses": []}
    return {
        "available": True,
        "engine": "dynamicbind",
        "n_poses": len(poses),
        "best": 1,
        "frame": "receptor" if aligned_any else "prediction",
        "poses": poses,
        "reason": None,
        "rmsd_note": "Induced-fit complex Kabsch-superposed onto reference receptor C-alpha atoms" if aligned_any else None,
    }


# ---- generic -------------------------------------------------------------------------------------
def list_poses(result: Dict[str, Any], receptor_text: Optional[str] = None) -> Dict[str, Any]:
    engine = result["engine"]
    if result["status"] != "done":
        return {"available": False, "reason": f"this molecule has no result from {engine}: {result.get('error') or result['status']}", "poses": []}
    if engine == "autodock-gpu":
        return adg_poses(result)
    if engine == "gnina":
        return gnina_poses(result)
    if engine == "vina-gpu":
        return vina_poses(result)
    if engine == "boltz2":
        return boltz_poses(result, receptor_text=receptor_text)
    if engine == "dynamicbind":
        return dynamicbind_poses(result, receptor_text=receptor_text)
    if engine == "cellgemma":
        return {"available": False, "reason": "CellGemma predicts gene expression, not a position in the protein: there is no pose.", "code": "VAL-NO-POSES", "poses": []}
    return {"available": False, "reason": f"{engine} does not provide poses", "poses": []}


def _boltz_pose_text(
    result: Dict[str, Any],
    n: int,
    fmt: str,
    receptor_text: Optional[str] = None,
    part: str = "ligand",
) -> Tuple[str, str]:
    files = _boltz_model_files(Path(result["pose_path"]))
    if not 1 <= n <= len(files):
        raise PoseError("E_POSE_NOT_FOUND", "That pose does not exist.", cause=f"{result['ligand']} has no pose {n}.")
    raw = files[n - 1].read_text(errors="ignore")
    prot_pdb, lig_pdb, _ = _split_complex_pdb(raw, result.get("ligand", "LIG"))
    ref_rec = _discover_receptor_text(result, receptor_text)
    if prot_pdb and ref_rec:
        m_pts, t_pts = _match_ca_pairs(_extract_ca_atoms(prot_pdb), _extract_ca_atoms(ref_rec))
        kabsch = kabsch_transform(m_pts, t_pts) if len(m_pts) >= 3 else None
        if kabsch is not None:
            rot, trans, _ = kabsch
            raw = _apply_transform_pdb(raw, rot, trans)
            prot_pdb = _apply_transform_pdb(prot_pdb, rot, trans)
            if lig_pdb:
                lig_pdb = _apply_transform_pdb(lig_pdb, rot, trans)
    if part == "protein":
        if not prot_pdb:
            raise PoseError("E_POSE_UNAVAILABLE", "No predicted protein backbone in this pose.", status=404)
        if fmt != "pdb":
            raise PoseError("E_POSE_FORMAT", "Predicted protein structures are served as PDB (format=pdb).", status=422)
        return prot_pdb, "chemical/x-pdb"
    if part == "complex":
        if fmt != "pdb":
            raise PoseError("E_POSE_FORMAT", "Complex structures are served as PDB (format=pdb).", status=422)
        return raw, "chemical/x-pdb"
    target_pdb = lig_pdb if lig_pdb else raw
    if fmt == "pdb":
        return target_pdb, "chemical/x-pdb"
    if fmt == "sdf":
        return pdb_to_sdf(target_pdb, result.get("ligand", "LIG")), "chemical/x-mdl-sdfile"
    raise PoseError("E_POSE_FORMAT", f"boltz2 poses are PDB/SDF files; {fmt} is not available for them.", status=422)


def _dynamicbind_pose_text(
    result: Dict[str, Any],
    n: int,
    fmt: str,
    receptor_text: Optional[str] = None,
    part: str = "ligand",
) -> Tuple[str, str]:
    discovered = _dynamicbind_pose_files(Path(result["pose_path"]))
    if not 1 <= n <= len(discovered):
        raise PoseError("E_POSE_NOT_FOUND", "That pose does not exist.", cause=f"{result['ligand']} has no pose {n}.")
    sdf_file, rec_file, _, _ = discovered[n - 1]
    recs = sdf_records(_read_text(sdf_file))
    if not recs:
        raise PoseError("E_POSE_UNAVAILABLE", "This pose is not available.", cause="DynamicBind's SDF file is empty.")
    sdf_block = recs[0][0]
    pred_rec = rec_file.read_text(errors="ignore") if (rec_file and rec_file.is_file()) else ""
    ref_rec = _discover_receptor_text(result, receptor_text)
    if pred_rec and ref_rec:
        m_pts, t_pts = _match_ca_pairs(_extract_ca_atoms(pred_rec), _extract_ca_atoms(ref_rec))
        kabsch = kabsch_transform(m_pts, t_pts) if len(m_pts) >= 3 else None
        if kabsch is not None:
            rot, trans, _ = kabsch
            sdf_block = _apply_transform_sdf(sdf_block, rot, trans)
            pred_rec = _apply_transform_pdb(pred_rec, rot, trans)
    if part == "protein":
        if not pred_rec:
            raise PoseError("E_POSE_UNAVAILABLE", "No induced-fit receptor structure was saved for this pose.", status=404)
        if fmt != "pdb":
            raise PoseError("E_POSE_FORMAT", "Induced-fit receptor structures are served as PDB (format=pdb).", status=422)
        return pred_rec, "chemical/x-pdb"
    if part == "complex":
        if not pred_rec:
            raise PoseError("E_POSE_UNAVAILABLE", "No induced-fit receptor structure was saved for this pose.", status=404)
        if fmt != "pdb":
            raise PoseError("E_POSE_FORMAT", "Complex structures are served as PDB (format=pdb).", status=422)
        lig_pdb = sdf_to_pdb(sdf_block, result.get("ligand", "LIG"))
        prot_lines = [l for l in pred_rec.splitlines() if not l.startswith("END")]
        lig_lines = [l for l in lig_pdb.splitlines() if l.startswith("HETATM")]
        return "\n".join([*prot_lines, *lig_lines, "END"]) + "\n", "chemical/x-pdb"
    if fmt == "sdf":
        return sdf_block, "chemical/x-mdl-sdfile"
    if fmt == "pdb":
        return sdf_to_pdb(sdf_block, result.get("ligand", "LIG")), "chemical/x-pdb"
    raise PoseError("E_POSE_FORMAT", "DynamicBind poses are SDF/PDB; a PDBQT of this pose does not exist.", status=422)


def pose_text(
    result: Dict[str, Any],
    n: int,
    fmt: str,
    prefix: Optional[Path] = None,
    receptor_text: Optional[str] = None,
    part: str = "ligand",
    listing: Optional[Dict[str, Any]] = None,
) -> Tuple[str, str]:
    """(text, media type) of pose `n` of a result in `fmt` (sdf, pdbqt, pdb). Raises PoseError when it cannot."""
    if fmt not in POSE_FORMATS:
        raise PoseError("E_POSE_FORMAT", f"Poses are served as {', '.join(POSE_FORMATS)}, not '{fmt}'.",
                        cause="mmCIF output is not available in this version.", status=422)
    if listing is None:
        listing = list_poses(result, receptor_text=receptor_text)
    if not listing["available"]:
        raise PoseError("E_POSE_UNAVAILABLE", "This pose is not available.", cause=listing.get("reason"))
    if not any(p["n"] == n for p in listing["poses"]):
        raise PoseError("E_POSE_NOT_FOUND", "That pose does not exist.", cause=f"{result['ligand']} has no pose {n}.")
    engine = result["engine"]
    if engine == "boltz2":
        return _boltz_pose_text(result, n, fmt, receptor_text=receptor_text, part=part)
    if engine == "dynamicbind":
        return _dynamicbind_pose_text(result, n, fmt, receptor_text=receptor_text, part=part)
    if part in ("protein", "complex"):
        raise PoseError("E_POSE_FORMAT", f"{engine} holds the receptor rigid; fetch /api/runs/<run_id>/receptor for the protein structure.", status=422)
    if engine == "gnina":
        sdf = gnina_pose_sdf(result, n)
        if sdf is None:
            raise PoseError("E_POSE_UNAVAILABLE", "This pose is not available.", cause="GNINA's output file is gone.")
        if fmt == "sdf":
            return sdf, "chemical/x-mdl-sdfile"
        if fmt == "pdb":
            return sdf_to_pdb(sdf, result["ligand"]), "chemical/x-pdb"
        raise PoseError("E_POSE_FORMAT", "GNINA poses are SDF; a PDBQT of this pose does not exist.", status=422)
    if engine == "autodock-gpu":
        pdbqt = adg_pose_pdbqt(result, n)
    elif engine == "vina-gpu":
        blocks = pdbqt_models(Path(result["pose_path"]).read_text(errors="ignore"))
        pdbqt = blocks[n - 1]
    else:
        pdbqt = None
    if pdbqt is None:
        raise PoseError("E_POSE_UNAVAILABLE", "This pose is not available.", cause="the engine output is gone from disk.")
    if fmt == "pdbqt":
        return pdbqt, "chemical/x-pdbqt"
    if fmt == "pdb":
        return pdbqt_to_pdb(pdbqt, result["ligand"], hetatm=True), "chemical/x-pdb"
    return sdf_for(result, n, prefix), "chemical/x-mdl-sdfile"


def sdf_for(result: Dict[str, Any], n: int, prefix: Optional[Path]) -> str:
    """Pose `n` as SDF with bond orders, converted once for the whole molecule and cached next to the DLG."""
    dlg = _dlg_path(result) if result["engine"] == "autodock-gpu" else None
    source = dlg or Path(result["pose_path"])
    cache = source.with_suffix(".poses.sdf")
    if not cache.is_file():
        convert_poses(source, cache, result["ligand"], prefix, is_dlg=dlg is not None)
    records = sdf_records(cache.read_text(errors="ignore"))
    if result["engine"] == "autodock-gpu" and dlg is not None:
        parsed = parse_dlg(dlg)
        order = parsed.model_order if parsed else []
        index = order.index(n) if n in order else n - 1
    else:
        index = n - 1
    if not 0 <= index < len(records):
        raise PoseError("E_POSE_UNAVAILABLE", "This pose could not be converted.", cause="the converted file has fewer poses than the DLG.")
    return records[index][0]


def convert_poses(source: Path, out: Path, name: str, prefix: Optional[Path], is_dlg: bool) -> None:
    if out.is_file() and out.stat().st_size > 0:
        return
    try:
        python = find_tool(prefix or Path.home() / ".ligandry", "meeko-python")
    except PrepError as exc:
        raise PoseError("E_POSE_CONVERTER_MISSING", "Poses cannot be converted to SDF on this install.",
                        cause=str(exc) + " The PDBQT form is available (format=pdbqt).", status=503)
    properties: Dict[str, Dict[str, Any]] = {}
    if is_dlg:
        parsed = parse_dlg(source)
        if parsed:
            properties = adg_pose_properties(parsed)
    tag = f"{os.getpid()}.{threading.get_ident()}"
    job = out.with_name(f".{out.name}.{tag}.job.json")
    tmp_out = out.with_name(f".{out.name}.{tag}.tmp.sdf")
    try:
        job.write_text(json.dumps({"source": str(source), "is_dlg": is_dlg, "out": str(tmp_out), "name": name, "properties": properties}))
        proc = subprocess.run([str(python), str(WORKER), str(job)], capture_output=True, text=True, timeout=300,
                              stdin=subprocess.DEVNULL)
        try:
            answer = json.loads(proc.stdout.strip().splitlines()[-1]) if proc.stdout.strip() else {}
        except ValueError:
            answer = {}
        if proc.returncode != 0 or not answer.get("ok") or not tmp_out.is_file():
            tmp_out.unlink(missing_ok=True)
            raise PoseError("E_POSE_CONVERSION_FAILED", "The pose could not be converted to SDF.",
                            cause=answer.get("error") or proc.stderr.strip()[-500:] or "the converter printed nothing", status=500)
        os.replace(tmp_out, out)
    finally:
        job.unlink(missing_ok=True)


# ---- format conversion without a toolkit --------------------------------------------------------
# AutoDock atom type -> element where the first letter is not the element: aromatic carbon, polar hydrogens, acceptor types,
# glue pseudo-atoms and the two-letter types (halogens and the metals AutoDock knows). Any other type keeps its first letter.
_AD_ELEMENT = frozen_check_module.AD_ELEMENT                                  # one table, shared with the measured frozen-bond check


def pdbqt_to_pdb(text: str, name: str = "LIG", hetatm: bool = False) -> str:
    """PDB records from PDBQT atom lines: the charge and type columns are dropped, the element comes from the type."""
    out = [f"COMPND    {name}"]
    for line in text.splitlines():
        if not line.startswith(("ATOM", "HETATM")):
            if line.startswith(("MODEL", "ENDMDL")):
                out.append(line)
            continue
        atype = line[77:].strip() if len(line) > 77 else ""
        if atype.upper() == "TZ":
            continue  # AutoDock4Zn directional scoring point, not a physical receptor atom.
        element = _AD_ELEMENT.get(atype, atype[:1] if atype else line[12:16].strip()[:1])
        record = "HETATM" if hetatm else line[:6]
        body = line[6:54].ljust(48)
        out.append(f"{record}{body}  1.00  0.00          {element:>2}")
    out.append("END")
    return "\n".join(out) + "\n"


def sdf_to_pdb(sdf: str, name: str = "LIG") -> str:
    atoms = _sdf_atoms(sdf)
    out = [f"COMPND    {name}"]
    for i, a in enumerate(atoms, 1):
        aname = f"{a['element']}{i}"[:4]
        out.append(f"HETATM{i:5d} {aname:<4} LIG L   1    {a['x']:8.3f}{a['y']:8.3f}{a['z']:8.3f}  1.00  0.00          {a['element']:>2}")
    out.append("END")
    return "\n".join(out) + "\n"


def receptor_pdb(run: Dict[str, Any], run_directory: Path) -> Tuple[str, Dict[str, Any]]:
    """The prepared receptor as PDB in the docking frame (the PDBQT the engines read, converted), else the input PDB."""
    prep = run_directory / "prep" / "receptor"
    pdbqt = next(iter(sorted(prep.glob("*.pdbqt"))), None) if prep.is_dir() else None
    if pdbqt is not None:
        return pdbqt_to_pdb(pdbqt.read_text(errors="ignore"), pdbqt.stem), {"source": "prepared PDBQT", "frame": "docking", "name": pdbqt.stem}
    receptor = (run.get("config") or {}).get("receptor")
    if receptor and Path(receptor).is_file():
        text = Path(receptor).read_text(errors="ignore")
        if Path(receptor).suffix.lower() == ".pdbqt":
            text = pdbqt_to_pdb(text, Path(receptor).stem)
        return text, {"source": "input file", "frame": "docking", "name": Path(receptor).stem}
    raise PoseError("E_RECEPTOR_UNAVAILABLE", "The receptor of this screen is not on disk any more.")


# ---- pose ids ---------------------------------------------------------------------------------------
def pose_id(key: str, n: int) -> str:
    """`<result key>-<n>`: the result row's opaque key (which already hashes the run id) plus the pose number, so an id
    from another run or another molecule decodes to nothing here (AC-MOLECULE-01)."""
    return f"{key}-{int(n)}"


def parse_pose_id(text: str) -> Optional[Tuple[Optional[str], Optional[Tuple[str, str]], int]]:
    """(result key, (engine, safe name) or None, pose number) of a pose id in either spelling: `<key>-<n>` (ours) or the
    contract's `urlsafe_b64(json([engine, safe_name, index]))`. None when it is neither."""
    m = _POSE_ID.match(text or "")
    if m:
        return m.group(1), None, int(m.group(2))
    try:
        padded = text + "=" * (-len(text) % 4)
        engine, name, index = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
        return None, (str(engine), str(name)), int(index)
    except Exception:                                             # noqa: BLE001  not a pose id at all
        return None


# ---- the listing of API_CONTRACT 9.1 ------------------------------------------------------------------
def _centroid(atoms: Sequence[Dict[str, Any]]) -> Optional[List[float]]:
    heavy = [a for a in atoms if a.get("element") != "H"]
    if not heavy:
        return None
    return [round(sum(a[k] for a in heavy) / len(heavy), 3) for k in ("x", "y", "z")]


def in_box(centroid: Optional[Sequence[float]], box: Optional[Dict[str, Any]]) -> Optional[bool]:
    if centroid is None or not box or not box.get("center") or not box.get("size"):
        return None
    return all(abs(c - bc) <= bs / 2 for c, bc, bs in zip(centroid, box["center"], box["size"]))


def _rmsd_figure(value: Optional[float], basis: str) -> Dict[str, Any]:
    if value is None:
        return figure(None, basis, unit="Å", direction="lower_better", reason="atom lists differ: no RMSD")
    return figure(value, basis, unit="Å", direction="lower_better")


def _pose_atoms(result: Dict[str, Any], n: int, receptor_text: Optional[str] = None,
                listing: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    try:
        text, _ = pose_text(result, n, "pdb", receptor_text=receptor_text, part="ligand", listing=listing)
    except PoseError:
        return []
    return parse_atoms(text)


def pose_list_doc(run_id: str, results: Sequence[Dict[str, Any]], box: Optional[Dict[str, Any]] = None,
                  engine: Optional[str] = None, receptor_text: Optional[str] = None,
                  zinc_model: Optional[natz.ZincModel] = None) -> Dict[str, Any]:
    """`PoseListDoc` (API_CONTRACT 9.1) for one molecule from its stored result rows (one per engine).

    With `zinc_model` (the TZ pseudo-atoms of the run's maps, `natz.run_zinc_model`) every AutoDock-GPU pose that has an atom typed NA carries
    `na_tz`: the nearest NA atom to a TZ and whether it is within the capture distance, and the engine's entry carries the pool's count.
    """
    engines: Dict[str, Any] = {}
    best_atoms_by_engine: Dict[str, List[Dict[str, Any]]] = {}
    ligand = results[0]["ligand"] if results else ""
    ref_rec_for_checks = _discover_receptor_text(results[0], receptor_text) if results else receptor_text
    rec_atoms_for_checks = parse_atoms(ref_rec_for_checks) if ref_rec_for_checks else []
    rec_grid_for_checks = _ReceptorGrid(rec_atoms_for_checks) if rec_atoms_for_checks else None      # one lookup structure for every pose
    for result in results:
        eid = result["engine"]
        if engine and eid != engine:
            continue
        listing = list_poses(result, receptor_text=receptor_text)
        key = result.get("key") or ""
        native = "sdf" if (eid == "dynamicbind" and listing.get("available")) else NATIVE_FORMAT.get(eid, "none")
        frame = listing.get("frame") or FRAME.get(eid, "receptor")
        rec_prov = engine_receptor_provenance(eid, result, receptor_text=ref_rec_for_checks)
        doc: Dict[str, Any] = {"available": bool(listing.get("available")), "reason": listing.get("reason"),
                               "code": listing.get("code"), "native_format": native, "frame": frame,
                               "best_pose_id": None, "engine_top_pose_id": None, "poses": [], "note": listing.get("rmsd_note"),
                               "pose_choice": listing.get("pose_choice"), **rec_prov}
        if not listing.get("available"):
            engines[eid] = doc
            continue
        best = listing.get("best")
        engine_top = {"autodock-gpu": best, "gnina": 1, "vina-gpu": 1, "boltz2": 1, "dynamicbind": 1}.get(eid, best)
        dlg = _dlg_path(result) if eid == "autodock-gpu" else None
        source = dlg.name if dlg is not None else Path(result.get("pose_path") or "").name
        readings = natz.dlg_readings(dlg, zinc_model.positions) if (dlg is not None and zinc_model is not None and zinc_model.draws_na) else {}
        poses = []
        for p in listing["poses"]:
            n = int(p["n"])
            atoms = _pose_atoms(result, n, receptor_text=receptor_text, listing=listing)
            if n == best and frame == "receptor" and atoms:
                best_atoms_by_engine[eid] = atoms
            centroid = _centroid(atoms)
            basis = f"{'dlg' if eid == 'autodock-gpu' else 'engine'}:{source}#pose {n}"
            scores: Dict[str, Any] = {}
            if eid == "autodock-gpu":
                scores["energy"] = figure(p.get("energy_kcal_mol"), basis, unit="kcal/mol", direction="lower_better")
                for term, value in (p.get("breakdown") or {}).items():
                    scores[f"term_{term}"] = figure(value, basis, unit="kcal/mol")
                cluster = ({"rank": p.get("cluster"), "size": p.get("cluster_size"), "lowest_energy": None, "mean_energy": None}
                           if p.get("cluster") is not None else None)
                if cluster is not None:
                    for c in listing.get("clusters") or []:
                        if c["rank"] == cluster["rank"]:
                            cluster.update(lowest_energy=c["lowest_energy_kcal_mol"], mean_energy=c["mean_energy_kcal_mol"], size=c["size"])
                ref = p.get("reference_rmsd_angstrom")
            elif eid == "gnina":
                scores["minimizedAffinity"] = figure(p.get("minimized_affinity_kcal_mol"), basis, unit="kcal/mol", direction="lower_better")
                for key_, tag in (("cnn_score", "CNNscore"), ("cnn_affinity", "CNNaffinity"), ("cnn_vs", "CNN_VS"), ("cnn_variance", "CNNaffinity_variance")):
                    meta = EXTRA_META.get(key_, {})
                    scores[tag] = figure(p.get(key_), basis, unit=meta.get("unit"), direction=meta.get("direction")) if p.get(key_) is not None \
                        else missing(f"GNINA wrote no {tag} for this pose", basis=basis)
                cluster, ref = None, None
            elif eid == "vina-gpu":
                scores["vina"] = figure(p.get("vina_kcal_mol"), basis, unit="kcal/mol", direction="lower_better")
                cluster, ref = None, None
            elif eid == "dynamicbind":
                scores["affinity"] = figure(p.get("affinity_pkd") if p.get("affinity_pkd") is not None else result.get("score"),
                                            basis, unit="pKd", direction="higher_better")
                if p.get("lddt") is not None:
                    scores["lddt"] = figure(p.get("lddt"), basis, unit="0 to 1", direction="higher_better")
                cluster, ref = None, None
            else:
                metric = score_metadata(eid, row=result)
                scores["score"] = figure(result.get("score"), basis, unit=metric.get("unit"), direction=metric.get("direction"))
                if p.get("confidence_score") is not None:
                    scores["confidence_score"] = figure(p.get("confidence_score"), basis, unit="0 to 1", direction="higher_better")
                if p.get("iptm") is not None:
                    scores["iptm"] = figure(p.get("iptm"), basis, unit="0 to 1", direction="higher_better")
                cluster, ref = None, None
            rmsd_best = p.get("rmsd_to_best_angstrom")
            rmsd_sym = p.get("rmsd_symmetry_angstrom")
            in_box_val = in_box(centroid, box) if frame == "receptor" else None
            checks_receptor: Optional[List[Dict[str, Any]]] = None
            checks_frame = "none"
            if eid in ("boltz2", "dynamicbind") and p.get("has_induced_receptor"):
                try:
                    paired_text, _ = pose_text(result, n, "pdb", receptor_text=receptor_text, part="protein", listing=listing)
                    checks_receptor = parse_atoms(paired_text)
                    checks_frame = "paired_receptor"
                except PoseError:
                    checks_receptor = None
            elif frame == "receptor":
                checks_receptor = rec_atoms_for_checks
                checks_frame = "receptor"
            pose_entry: Dict[str, Any] = {
                "pose_id": pose_id(key, n), "index": n, "run": n if eid == "autodock-gpu" else None, "cluster": cluster,
                "scores": scores, "rmsd_to_best_A": _rmsd_figure(rmsd_best, basis),
                "rmsd_symmetry_to_best_A": _rmsd_figure(rmsd_sym, f"derived:symmetry_rmsd:{basis}"),
                "rmsd_to_reference_A": figure(ref, basis, unit="Å", direction="lower_better") if ref is not None else None,
                "rmsd_to_control_A": None, "is_best": n == best, "is_engine_top": n == engine_top,
                "in_box": in_box_val, "centroid": centroid,
                "atoms": len(atoms) or None, "url": f"/api/runs/{run_id}/poses/{pose_id(key, n)}",
                "checks_frame": checks_frame,
                "checks": pose_plausibility_checks(atoms, checks_receptor, in_box_val,
                                                   receptor_grid=rec_grid_for_checks if checks_receptor is rec_atoms_for_checks else None) if atoms else None,
            }
            if n in readings and readings[n].n_na:
                pose_entry["na_tz"] = readings[n].as_doc()                   # AutoDock4Zn: an NA atom this close to a TZ is the NA-TZ artefact
            if p.get("backbone_rmsd_angstrom") is not None:
                pose_entry["backbone_rmsd_A"] = _rmsd_figure(p["backbone_rmsd_angstrom"], f"derived:kabsch_ca_rmsd:{basis}")
            if p.get("pocket_backbone_rmsd_angstrom") is not None:
                pose_entry["pocket_backbone_rmsd_A"] = _rmsd_figure(p["pocket_backbone_rmsd_angstrom"], f"derived:kabsch_pocket_ca_rmsd:{basis}")
            if p.get("plddt_mean") is not None:
                pose_entry["plddt_mean"] = p["plddt_mean"]
            if p.get("has_induced_receptor"):
                pose_entry["protein_url"] = f"/api/runs/{run_id}/poses/{pose_id(key, n)}?format=pdb&part=protein"
                pose_entry["complex_url"] = f"/api/runs/{run_id}/poses/{pose_id(key, n)}?format=pdb&part=complex"
            poses.append(pose_entry)
        doc.update({"poses": poses, "best_pose_id": pose_id(key, best) if best is not None else None,
                    "engine_top_pose_id": pose_id(key, engine_top) if engine_top is not None else None,
                    "clusters": listing.get("clusters"), "n_runs": listing.get("n_runs")})
        if readings and zinc_model is not None:
            doc["na_tz"] = natz.result_stat(readings, best, len(zinc_model.positions))
        engines[eid] = doc
    for eid, doc in engines.items():
        if doc.get("available") and eid in best_atoms_by_engine:
            doc["cross_engine_rmsd_A"] = {
                other_eid: _rmsd_figure(
                    symmetry_rmsd(best_atoms_by_engine[eid], other_atoms),
                    f"derived:symmetry_rmsd:{eid}_vs_{other_eid}",
                )
                for other_eid, other_atoms in best_atoms_by_engine.items()
                if other_eid != eid
            }
    top_cross_rmsd: Dict[str, Any] = {}
    sorted_eids = sorted(best_atoms_by_engine)
    for idx_a, eid_a in enumerate(sorted_eids):
        for eid_b in sorted_eids[idx_a + 1:]:
            top_cross_rmsd[f"{eid_a}:{eid_b}"] = _rmsd_figure(
                symmetry_rmsd(best_atoms_by_engine[eid_a], best_atoms_by_engine[eid_b]),
                f"derived:symmetry_rmsd:{eid_a}_vs_{eid_b}",
            )
    interaction_consensus = (
        pocket_interaction_consensus(best_atoms_by_engine, rec_atoms_for_checks)
        if best_atoms_by_engine and rec_atoms_for_checks
        else None
    )
    out_doc: Dict[str, Any] = {"ligand": ligand, "engines": engines, "cross_engine_rmsd_A": top_cross_rmsd}
    if interaction_consensus is not None:
        out_doc["interaction_consensus"] = interaction_consensus
    return out_doc


# ---- serving one pose (API_CONTRACT 9.2) ------------------------------------------------------------------
def _strip_hydrogens_sdf_record(lines: List[str]) -> List[str]:
    """One V2000 record without its hydrogens: their atom lines and every bond to them go, the counts line and the atom numbers of the bonds and
    of the `M  CHG`, `M  RAD` and `M  ISO` lines follow. A record that is not V2000 (or does not parse) is returned as it is."""
    if len(lines) < 4 or "V2000" not in lines[3]:
        return lines
    try:
        n_atoms, n_bonds = int(lines[3][0:3]), int(lines[3][3:6])
    except ValueError:
        return lines
    atoms, bonds, rest = lines[4:4 + n_atoms], lines[4 + n_atoms:4 + n_atoms + n_bonds], lines[4 + n_atoms + n_bonds:]
    if len(atoms) != n_atoms or len(bonds) != n_bonds:
        return lines
    keep = [k for k, line in enumerate(atoms) if line[31:34].strip() not in ("H", "D", "T")]
    new_number = {old + 1: new + 1 for new, old in enumerate(keep)}
    kept_bonds = []
    for line in bonds:
        try:
            a, b = int(line[0:3]), int(line[3:6])
        except ValueError:
            return lines
        if a in new_number and b in new_number:
            kept_bonds.append(f"{new_number[a]:3d}{new_number[b]:3d}{line[6:]}")
    out_rest: List[str] = []
    for line in rest:
        if line.startswith(("M  CHG", "M  RAD", "M  ISO")):
            tag = line[:6]
            try:
                count = int(line[6:9])
                pairs = [(int(line[9 + 8 * k + 1:9 + 8 * k + 4]), int(line[9 + 8 * k + 5:9 + 8 * k + 8])) for k in range(count)]
            except ValueError:
                out_rest.append(line)
                continue
            pairs = [(new_number[a], v) for a, v in pairs if a in new_number]
            for start in range(0, len(pairs), 8):
                chunk = pairs[start:start + 8]
                out_rest.append(f"{tag}{len(chunk):3d}" + "".join(f" {a:3d} {v:3d}" for a, v in chunk))
        else:
            out_rest.append(line)
    counts = f"{len(keep):3d}{len(kept_bonds):3d}{lines[3][6:]}"
    return lines[:3] + [counts] + [atoms[k] for k in keep] + kept_bonds + out_rest


def _strip_hydrogens_sdf(text: str) -> str:
    """An SDF (one record or several) without hydrogens, as the pdb and pdbqt forms already are."""
    lines = text.split("\n")
    out: List[str] = []
    record: List[str] = []
    for line in lines:
        record.append(line)
        if line.startswith("$$$$"):
            out.extend(_strip_hydrogens_sdf_record(record))
            record = []
    out.extend(_strip_hydrogens_sdf_record(record) if record and any(l.strip() for l in record) else record)
    return "\n".join(out)


def _strip_hydrogens(text: str, fmt: str) -> str:
    if fmt == "sdf":
        return _strip_hydrogens_sdf(text)
    if fmt not in ("pdb", "pdbqt"):
        return text
    out = []
    for line in text.splitlines():
        if line.startswith(("ATOM", "HETATM")):
            element = (line[76:78].strip() if len(line) >= 78 else "") or line[12:16].strip()[:1]
            atype = line[77:].strip() if fmt == "pdbqt" and len(line) > 77 else ""
            if element == "H" or atype in ("H", "HD"):
                continue
        out.append(line)
    return "\n".join(out) + "\n"


def _with_sdf_properties(record: str, properties: Dict[str, Any]) -> str:
    """Append SDF properties the record does not already carry (the worker wrote the engine's own: seed, run, terms)."""
    body = record.rstrip("\n")
    if body.endswith("$$$$"):
        body = body[: -4].rstrip("\n")
    present = {m.group(1) for m in _SDF_TAG.finditer(body)}
    extra = "".join(f"\n>  <{k}>\n{v}\n" for k, v in properties.items() if v is not None and k not in present)
    return body + extra + "\n$$$$\n"


def pose_file(
    result: Dict[str, Any],
    n: int,
    fmt: str,
    prefix: Optional[Path],
    hydrogens: bool = True,
    properties: Optional[Dict[str, Any]] = None,
    receptor_text: Optional[str] = None,
    part: str = "ligand",
) -> Tuple[str, str]:
    """(text, media type) of pose `n`; SDF records carry `properties` (scores, flexibility, seed, plan hash)."""
    if fmt == "cif":
        raise PoseError("E_POSE_FORMAT", "mmCIF output is not available in this version.", status=422)
    text, media = pose_text(result, n, fmt, prefix, receptor_text=receptor_text, part=part)
    if fmt == "sdf" and properties and part == "ligand":
        text = _with_sdf_properties(text, properties)
    if not hydrogens:
        text = _strip_hydrogens(text, fmt)
    return text, media


# The engines whose pose carries the audit's torsion tree: the PDBQT they read lists the free bonds as BRANCH lines (AutoDock-GPU
# confirms the count from its DLG; Vina-GPU and GNINA, when given the PDBQT, are handed the same file). Boltz-2 and DynamicBind
# generate the molecule and decide its motion, so no audit applies to their poses.
AUDIT_ENGINES = {"autodock-gpu": "AutoDock-GPU", "vina-gpu": "Vina-GPU", "gnina": "GNINA"}
ENGINE_NAMES = {**AUDIT_ENGINES, "boltz2": "Boltz-2", "dynamicbind": "DynamicBind"}


def _place_roles(result: Dict[str, Any], n: int, prefix: Optional[Path], audit: Optional[Dict[str, Any]],
                 config: Optional[Dict[str, Any]] = None) -> Tuple[Dict[str, Any], Optional[str]]:
    """The answer of `bond_roles` with every determinate bond still in it (`every`, for the measured check), and the text of the
    pose's SDF it was placed on (None when there is none)."""
    catalogue = _catalogue()
    eid = result["engine"]
    name = ENGINE_NAMES.get(eid, eid)
    text: Optional[str] = None

    def say(code: str, **facts: Any) -> Tuple[Dict[str, Any], Optional[str]]:
        doc = {"available": False, "measured": False, "basis": "audit", "code": code, "atoms": None, "bonds": [], "ambiguous": 0,
               "unmarked": 0, "hydrogens": None, **facts,
               "reason": catalogue.text(f"results.pose_roles.{code.lower()}.text", engine=name, **facts).strip()}
        return doc, text

    if eid not in AUDIT_ENGINES:
        return say("ENGINE_DECIDES")
    if audit is None:
        return say("NO_AUDIT")
    if eid == "gnina":
        from .engines import REGISTRY
        chosen = ((config or {}).get("reads_file") or {}).get("gnina")
        if REGISTRY["gnina"].input_file_for(audit, {"reads_file": chosen}).get("format") != "pdbqt":
            return say("ENGINE_CHOSE")
    try:
        text, _ = pose_text(result, n, "sdf", prefix)
    except PoseError as exc:
        return say("NO_SDF", cause=(exc.cause or exc.title or "").strip())
    found = atom_map.match_roles(audit.get("drawing"), text)
    if not found["available"]:
        return say(found["code"], **{k: v for k, v in found.items() if k not in ("available", "code")})
    return {**found, "measured": False, "basis": "audit", "code": None, "reason": None}, text


def bond_roles(result: Dict[str, Any], n: int, prefix: Optional[Path], audit: Optional[Dict[str, Any]],
               config: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """The audit's bond roles on pose `n` (API_CONTRACT 9.2 `bond_roles`): which bonds the preparation left free, held or cut,
    placed on the pose's own atoms, or the reason in words why they cannot be. These are the plan of the molecule, never a
    measurement of this pose (that is `frozen_check`): the answer says so (`measured: False`).

    The audit's atom numbers are the prepared molecule's and the pose SDF follows another order, so no index is copied across:
    `atom_map.match_roles` matches the two molecular graphs and marks a bond only when every match agrees. `atoms` is the number
    of atoms of the SDF the indices count (`format=sdf&hydrogens=1`, the default), so a client can refuse a file that differs."""
    doc, _ = _place_roles(result, n, prefix, audit, config)
    return {k: v for k, v in doc.items() if k != "every"}


# ---- the measured check (UX_SPEC I11; API_CONTRACT 9.2 `frozen_check`) -------------------------------------------------
# How the prepared PDBQT's atoms are tied to the pose SDF's: AutoDock-GPU, Vina and Vina-GPU write the file they were handed in its order, keep its
# `REMARK` lines, and the SDF follows the template SMILES (`REMARK SMILES IDX`); GNINA, handed the PDBQT, writes the PDBQT's atoms in its order. Checked
# on real output of all four (AutoDock Vina 1.2.7 on the CPU, Vina-GPU 2.1 on an RTX 5070 through PoCL's CUDA backend).
_TIE = {"autodock-gpu": "template", "vina-gpu": "template", "gnina": "order"}


def _unmeasured(code: Optional[str], reason: Optional[str] = None, atoms: Optional[int] = None, **facts: Any) -> Dict[str, Any]:
    """What a pose that could not be measured answers: nothing is claimed, and the reason is in words (the catalogue's
    `results.frozen_check.*`, or the sentence of the step before that gave the reason, such as why no bond roles are available)."""
    if reason is None:
        reason = _catalogue().text(f"results.frozen_check.{(code or 'no_frozen').lower()}.text", **facts).strip()
    return {"state": "not_measured", "basis": "measured", "tolerance_deg": frozen_check_module.TOLERANCE_DEG, "checked": 0, "max_change_deg": None,
            "moved_frozen": 0, "worst": None, "free": {"checked": 0, "turned": 0, "max_change_deg": None}, "atoms": atoms, "code": code,
            "reason": reason}


def frozen_check(placed: Dict[str, Any], sdf: Optional[str], prepared: Optional[str], audit: Optional[Dict[str, Any]],
                 engine: str) -> Tuple[Dict[str, Any], Optional[List[Dict[str, Any]]]]:
    """Hold one pose to the audit's plan (API_CONTRACT 9.2 `frozen_check`): the dihedral around every bond the audit declared free or
    frozen is read on the molecule the engine was handed (the prepared PDBQT) and on the pose, and a frozen bond that changed by more
    than the tolerance is reported with its number. `placed` is `_place_roles`'s answer, `sdf` the pose it was placed on.

    Answers `(summary, moved)`: `moved` lists the bonds that changed by more than the tolerance (the free bonds that turned, and any
    frozen bond that should not have), None when nothing could be measured; the summary says why in words when it could not."""
    if not placed.get("available") or sdf is None:
        return _unmeasured(placed.get("code"), reason=placed.get("reason") or "", atoms=placed.get("atoms")), None
    if prepared is None:
        return _unmeasured("NO_PREPARED", engine=ENGINE_NAMES.get(engine, engine)), None
    wanted = ((audit or {}).get("file") or {}).get("sha256")
    if not wanted or hashlib.sha256(prepared.encode("utf-8")).hexdigest() != wanted:
        return _unmeasured("PREPARED_CHANGED"), None
    molecule = atom_map.sdf_molecule(sdf)
    coordinates = frozen_check_module.input_coordinates(prepared, _TIE.get(engine, "template"), molecule[0]) if molecule else None
    if coordinates is None:
        return _unmeasured("NO_TIE"), None
    measured = frozen_check_module.measure(coordinates, sdf, placed.get("every") or [])
    if measured["state"] == "not_measured":
        return _unmeasured(measured.get("code") or "NO_FROZEN", atoms=placed.get("atoms")), None
    limit = measured["tolerance_deg"]
    moved = [{"a": r["a"], "b": r["b"], "declared": r["declared"], "reason": r["reason"], "dihedral_change_deg": r["dihedral_change_deg"]}
             for r in measured["rows"] if r["dihedral_change_deg"] > limit]
    summary = {k: measured[k] for k in ("state", "tolerance_deg", "checked", "max_change_deg", "moved_frozen", "worst", "free")}
    return {**summary, "basis": "measured", "atoms": placed.get("atoms"), "code": None, "reason": None}, moved


# The most poses of one molecule the after-run verdict measures: a screen asks for a molecule's page, not for thousands of poses.
FROZEN_VERIFIED_POSE_LIMIT = 200


def frozen_verified(rows: Sequence[Dict[str, Any]], audit: Optional[Dict[str, Any]], prefix: Optional[Path], config: Optional[Dict[str, Any]],
                    prepared: Optional[str]) -> Dict[str, Any]:
    """I11 for one molecule after its run (API_CONTRACT 7.13 `frozen_verified`): every pose of every engine whose poses carry the
    audit's torsion tree is measured, so the answer is about the poses and not about the best one. `ok` is true when no frozen bond
    of any measured pose changed by more than the tolerance; `poses` counts the poses measured and `of` those there were (the
    answer says so when the limit left some out). When nothing could be measured it says `not_verifiable` with the reason."""
    measured = 0
    worst: Optional[float] = None
    by_engine: Dict[str, Dict[str, Any]] = {}
    reasons: List[str] = []
    for row in rows:
        eid = row["engine"]
        if row.get("status") != "done" or eid not in AUDIT_ENGINES:
            continue
        try:
            numbers = [int(p["n"]) for p in list_poses(row).get("poses", [])]
        except (PoseError, OSError):                                   # the engine's output is gone from disk: nothing to measure
            numbers = []
        entry = by_engine.setdefault(eid, {"poses": 0, "of": 0, "ok": None, "max_change_deg": None, "moved": []})
        entry["of"] += len(numbers)
        for n in numbers[:FROZEN_VERIFIED_POSE_LIMIT]:
            try:
                placed, sdf = _place_roles(row, n, prefix, audit, config)
                summary, _ = frozen_check(placed, sdf, prepared, audit, eid)
            except (PoseError, OSError) as exc:
                reasons.append(getattr(exc, "cause", None) or getattr(exc, "title", None) or "a pose file could not be read")
                continue
            if summary["state"] == "not_measured":
                if summary.get("reason") and summary["reason"] not in reasons:
                    reasons.append(summary["reason"])
                continue
            measured += 1
            entry["poses"] += 1
            entry["ok"] = entry["ok"] is not False
            change = summary["max_change_deg"]
            entry["max_change_deg"] = change if entry["max_change_deg"] is None else max(entry["max_change_deg"], change)
            worst = change if worst is None else max(worst, change)
            if summary["state"] == "violated":
                entry["ok"] = False
                entry["moved"].append(n)
    if not measured:
        return {"state": "not_verifiable", "reason": reasons[0] if reasons else _catalogue().text("results.frozen_check.no_poses.text").strip()}
    return {"ok": all(e["ok"] for e in by_engine.values() if e["poses"]), "max_change_deg": worst, "poses": measured,
            "of": sum(e["of"] for e in by_engine.values()), "tolerance_deg": frozen_check_module.TOLERANCE_DEG,
            "by_engine": {k: v for k, v in by_engine.items() if v["of"]}}


def pose_meta(
    run_id: str,
    result: Dict[str, Any],
    n: int,
    fmt: str,
    prefix: Optional[Path],
    box: Optional[Dict[str, Any]],
    receptor_text: Optional[str] = None,
    audit: Optional[Dict[str, Any]] = None,
    config: Optional[Dict[str, Any]] = None,
    prepared: Optional[str] = None,
) -> Dict[str, Any]:
    text, _ = pose_text(result, n, fmt if fmt in ("sdf", "pdbqt", "pdb") else "pdb", prefix, receptor_text=receptor_text)
    atoms = _pose_atoms(result, n, receptor_text=receptor_text)
    listing = list_poses(result, receptor_text=receptor_text)
    pose = next((p for p in listing.get("poses", []) if int(p["n"]) == n), {})
    eid = result["engine"]
    scores = {k: v for k, v in pose.items() if isinstance(v, (int, float)) and k not in ("n", "run", "cluster", "cluster_size")}
    source = Path(result.get("pose_path") or "").name
    frame = listing.get("frame") or FRAME.get(eid, "receptor")
    native = "sdf" if (eid == "dynamicbind" and listing.get("available")) else NATIVE_FORMAT.get(eid, "none")
    placed, sdf = _place_roles(result, n, prefix, audit, config)
    check, moved = frozen_check(placed, sdf, prepared, audit, eid)
    return {"pose_id": pose_id(result.get("key") or "", n), "ligand": result["ligand"], "engine": eid, "index": n,
            "format_native": native, "frame": frame, "scores": scores,
            "atoms": len(atoms), "sha256": hashlib.sha256(text.encode()).hexdigest(),
            "source": {"file": source, "model": n if eid in ("autodock-gpu", "vina-gpu") else None},
            "centroid": _centroid(atoms), "in_box": in_box(_centroid(atoms), box) if frame == "receptor" else None,
            "moved_bonds": moved,
            "bond_roles": {k: v for k, v in placed.items() if k != "every"},
            "frozen_check": check,
            "backbone_rmsd_A": pose.get("backbone_rmsd_angstrom"),
            "pocket_backbone_rmsd_A": pose.get("pocket_backbone_rmsd_angstrom"),
            "plddt_mean": pose.get("plddt_mean"),
            "url": f"/api/runs/{run_id}/poses/{pose_id(result.get('key') or '', n)}"}


# ---- energy (API_CONTRACT 9.4) ------------------------------------------------------------------------
def energy_doc(result: Dict[str, Any], n: Optional[int], per_bond_kcal: float) -> Dict[str, Any]:
    """The DLG breakdown of one AutoDock-GPU pose, never synthesised: another engine answers `available: false`."""
    eid = result["engine"]
    if eid != "autodock-gpu":
        name = {"gnina": "GNINA", "vina-gpu": "Vina-GPU", "boltz2": "Boltz-2", "dynamicbind": "DynamicBind"}.get(eid, eid)
        return {"available": False, "engine": eid, "reason": f"not available: {name} reports no energy terms"}
    if result.get("status") != "done":
        return {"available": False, "engine": eid, "reason": f"not available: {result.get('error') or result.get('status')}"}
    dlg = _dlg_path(result)
    parsed = parse_dlg(dlg) if dlg else None
    if parsed is None:
        return {"available": False, "engine": eid, "reason": "not available: the DLG of this molecule is not on disk any more"}
    run = n if n is not None else parsed.best_run
    terms = parsed.breakdowns.get(run) or {}
    if not terms:
        return {"available": False, "engine": eid, "reason": f"not available: the DLG has no energy breakdown for run {run}"}
    basis = f"dlg:{dlg.name}#run {run}"
    free = parsed.ligand_torsions
    torsional = terms.get("torsional")
    per = round(torsional / free, 4) if torsional is not None and free else per_bond_kcal
    energy = parsed.energies.get(run)
    text = (f"{torsional:+.2f} = {free} free bonds × {per:.4f} kcal/mol" if torsional is not None and free is not None
            else "no torsional term in the DLG")
    return {"available": True, "engine": eid, "pose_id": pose_id(result.get("key") or "", run), "run": run,
            "terms": {k: (figure(terms[k], basis, unit="kcal/mol") if k in terms else missing("not printed in the DLG", basis=basis))
                      for k in ("intermolecular", "vdw_hbond_desolv", "electrostatic", "internal", "torsional", "unbound")},
            "torsional_breakdown": {"free_bonds": free, "per_bond_kcal": per, "total_kcal": torsional, "text": text},
            "score_with_term": figure(energy, basis, unit="kcal/mol", direction="lower_better"),
            "score_without_term": (figure(round(energy - torsional, 2), basis, unit="kcal/mol", direction="lower_better")
                                   if energy is not None and torsional is not None else missing("no torsional term", basis=basis)),
            "source": {"file": dlg.name, "run": run}}


# ---- contacts & geometry-aware typed interactions (API_CONTRACT 9.5) ----------------------------------
# Histidine goes by several names: Ligandry's own prepared receptors write HID, HIE and HIP (the real 3shi_h.pdbqt holds 96 HID atoms and 12 HIS),
# CHARMM writes HSD, HSE and HSP. It is a cation only protonated on both nitrogens (HIP, HSP); every form is an aromatic ring.
_HIS_FORMS = frozenset({"HIS", "HID", "HIE", "HIP", "HSD", "HSE", "HSP"})
_CHARGED_REC_ATOMS = {
    ("ASP", "OD1"): "neg", ("ASP", "OD2"): "neg",
    ("GLU", "OE1"): "neg", ("GLU", "OE2"): "neg",
    ("LYS", "NZ"): "pos",
    ("ARG", "NH1"): "pos", ("ARG", "NH2"): "pos", ("ARG", "NE"): "pos",
    ("HIP", "ND1"): "pos", ("HIP", "NE2"): "pos", ("HSP", "ND1"): "pos", ("HSP", "NE2"): "pos",
}
_RING_ATOMS = {                                                         # the ring atoms of the aromatic side chains (not the tyrosine hydroxyl)
    "PHE": frozenset({"CG", "CD1", "CD2", "CE1", "CE2", "CZ"}),
    "TYR": frozenset({"CG", "CD1", "CD2", "CE1", "CE2", "CZ"}),
    "TRP": frozenset({"CG", "CD1", "CD2", "NE1", "CE2", "CE3", "CZ2", "CZ3", "CH2"}),
    **{form: frozenset({"CG", "ND1", "CD2", "CE1", "NE2"}) for form in _HIS_FORMS},
}
_HYDROPHOBIC_REC_RES = {"ALA", "VAL", "LEU", "ILE", "MET", "PHE", "TRP", "PRO", "TYR"}

# Where a metal ion of the receptor and a ligand atom meet (the validity worker's own constants, so one number says "bonded" everywhere):
# a donor (N, O, S, a halogen ...) is what coordination is made of, and it is judged by the radii of the pair: closer than
# METAL_DONOR_CLASH_FACTOR times their covalent sum is a clash (Zn-O below 1.69 A: coordination bonds are observed at 1.03 to 1.06 times that sum,
# Zn-O 1.9 to 2.1 A, Zn-N 2.0 to 2.1 A, Zn-S 2.3 A), up to METAL_BOND_FACTOR times (RDKit's bonding distance, Zn-O 2.44 A) is coordinated. An atom that cannot
# donate (carbon) is a clash below NON_DONOR_METAL_CLASH_A, the 2.8 A the validity check uses (the shortest carbon contact of the 966C crystal complex is 2.82 A).
# Magnesium and calcium are metal ions to a donor (Mg-O 2.0 to 2.1 A is a bond, not a clash) and ordinary atoms to a carbon (`ALKALINE_EARTH_IONS`).
METAL_DONOR_CLASH_FACTOR = 0.9
_ALKALINE_EARTH_UPPER = frozenset(m.upper() for m in ALKALINE_EARTH_IONS)
_METAL_IONS_UPPER = frozenset(m.upper() for m in METAL_IONS) | _ALKALINE_EARTH_UPPER
_METAL_DONORS_UPPER = frozenset(d.upper() for d in METAL_DONORS)
_CLASH_A = 2.10                                                          # any other pair of heavy atoms closer than this is a clash


def _metal_pair(metal: str, ligand_element: str, distance: float) -> Optional[str]:
    """`'clash'`, `'coordination'` or None for a receptor metal ion and a ligand heavy atom `distance` angstrom apart."""
    lig = ligand_element.upper()
    if lig in _METAL_DONORS_UPPER:
        radii = (_COVALENT_RADII_A.get(lig), _COVALENT_RADII_A.get(metal.upper()))
        if None in radii:                                                # no radius for the pair: the flat cut-off, as for any atom
            return "clash" if distance < _CLASH_A else None
        reach = radii[0] + radii[1]
        if distance < METAL_DONOR_CLASH_FACTOR * reach:
            return "clash"
        return "coordination" if distance <= METAL_BOND_FACTOR * reach else None
    if metal.upper() in _ALKALINE_EARTH_UPPER:                           # an atom that cannot donate: no rule is calibrated for these ions, so the flat cut-off
        return "clash" if distance < _CLASH_A else None
    return "clash" if distance < NON_DONOR_METAL_CLASH_A else None


def _is_clash(r: Dict[str, Any], l: Dict[str, Any], distance: float) -> bool:
    """Whether a receptor heavy atom and a ligand heavy atom `distance` apart are in clash: a metal ion by `_metal_pair`, anything else by the flat cut-off."""
    if str(r.get("element", "")).upper() in _METAL_IONS_UPPER:
        return _metal_pair(str(r["element"]), str(l.get("element", "")), distance) == "clash"
    return distance < _CLASH_A


def _ligand_neighbours(lig_heavy: Sequence[Dict[str, Any]]) -> Dict[int, List[int]]:
    """Covalent neighbours (by distance) of every heavy atom of the ligand, as indices into `lig_heavy`."""
    n = len(lig_heavy)
    nbs: Dict[int, List[int]] = {i: [] for i in range(n)}
    for i in range(n):
        ei = lig_heavy[i]["element"]
        for j in range(i + 1, n):
            ej = lig_heavy[j]["element"]
            cutoff = 2.25 if (ei in _LONG_BOND_ELEMENTS or ej in _LONG_BOND_ELEMENTS) else 1.90
            if 0.16 <= _dist_sq(lig_heavy[i], lig_heavy[j]) <= cutoff * cutoff:
                nbs[i].append(j)
                nbs[j].append(i)
    return nbs


def _ligand_charges(ligand_atoms: Sequence[Dict[str, Any]], lig_heavy: Sequence[Dict[str, Any]], nbs: Dict[int, List[int]]) -> Dict[int, str]:
    """`{index in lig_heavy: 'neg' | 'pos'}` for the ligand atoms that are charged by their structure: a pose has no formal charges, so a salt
    bridge is only called where the group is one that carries its charge. Anions are the terminal oxygens (one heavy neighbour, no hydrogen) of a
    carboxylate (a carbon with two such oxygens), a sulfonate or sulfate (a sulfur with three) and a phosphate or phosphonate (a phosphorus with two
    or more); a neutral acid is told by its hydrogen, an ester, an amide, a sulfonamide and a nitro group by their other neighbours. Cations are an
    ammonium (a nitrogen with four neighbours counting its hydrogens) and a guanidinium or amidinium (a carbon with no oxygen, sulfur or halogen
    and two or more nitrogens, every one of them carrying a hydrogen, which tells a protonated group from an aminopyrimidine). Cations need the
    hydrogens to be in the pose; without them none is called, and the contact stays a hydrogen bond."""
    hydrogens = [a for a in ligand_atoms if a.get("element") == "H"]
    h_on = [0] * len(lig_heavy)
    for h in hydrogens:                                                  # a hydrogen belongs to the heavy atom it is bonded to (nearest within 1.25 A)
        best, best_d2 = None, 1.25 * 1.25
        for i, a in enumerate(lig_heavy):
            d2 = _dist_sq(h, a)
            if d2 <= best_d2:
                best, best_d2 = i, d2
        if best is not None:
            h_on[best] += 1

    def terminal_oxygens(centre: int) -> List[int]:
        return [k for k in nbs[centre] if lig_heavy[k]["element"] == "O" and len(nbs[k]) == 1 and h_on[k] == 0]

    hints: Dict[int, str] = {}
    for i, a in enumerate(lig_heavy):
        element = a["element"]
        if element == "C":
            oxygens = [k for k in nbs[i] if lig_heavy[k]["element"] == "O"]
            if len(oxygens) == 2 and len(terminal_oxygens(i)) == 2:      # R-COO-: both oxygens terminal and bare (an acid has an O-H, an ester a second neighbour)
                hints.update({k: "neg" for k in oxygens})
        elif element in ("S", "P"):
            bare = terminal_oxygens(i)
            if len(bare) >= (3 if element == "S" else 2):
                hints.update({k: "neg" for k in bare})
        elif element == "N":
            if len(nbs[i]) + h_on[i] >= 4:
                hints[i] = "pos"
    if hydrogens:
        for i, a in enumerate(lig_heavy):
            if a["element"] != "N" or h_on[i] < 1:
                continue
            for j in nbs[i]:
                centre = lig_heavy[j]
                around = nbs[j]
                if centre["element"] != "C" or len(around) != 3 or any(lig_heavy[k]["element"] not in ("N", "C") for k in around):
                    continue
                nitrogens = [k for k in around if lig_heavy[k]["element"] == "N"]
                if len(nitrogens) >= 2 and all(h_on[k] >= 1 for k in nitrogens):
                    hints[i] = "pos"
    return hints


def _flat_ring_atoms(lig_heavy: Sequence[Dict[str, Any]], nbs: Dict[int, List[int]], flat_within: float = 0.15) -> set:
    """Indices of the ligand atoms that lie in a flat five- or six-membered ring of C, N, O and S (the partner of an aromatic side chain in a
    stack). A ring is flat when none of its atoms is more than `flat_within` angstrom from the plane through them: an aromatic ring of a pose is
    within a few hundredths of an angstrom, a chair cyclohexane alternates 0.25 angstrom above and below it."""
    found: set = set()
    n = len(lig_heavy)
    eligible = [a["element"] in ("C", "N", "O", "S") for a in lig_heavy]

    def planar(ring: List[int]) -> bool:
        pts = [(lig_heavy[k]["x"], lig_heavy[k]["y"], lig_heavy[k]["z"]) for k in ring]
        cx, cy, cz = (sum(p[c] for p in pts) / len(pts) for c in range(3))
        nx = ny = nz = 0.0                                               # Newell's normal of the polygon
        for k, (x1, y1, z1) in enumerate(pts):
            x2, y2, z2 = pts[(k + 1) % len(pts)]
            nx += (y1 - y2) * (z1 + z2)
            ny += (z1 - z2) * (x1 + x2)
            nz += (x1 - x2) * (y1 + y2)
        norm = math.sqrt(nx * nx + ny * ny + nz * nz)
        if norm < 1e-9:
            return False
        return all(abs((x - cx) * nx + (y - cy) * ny + (z - cz) * nz) / norm <= flat_within for x, y, z in pts)

    def walk(start: int, path: List[int]) -> None:
        for nxt in nbs[path[-1]]:
            if nxt == start and len(path) >= 5:
                if len(set(path)) == len(path) and planar(path):
                    found.update(path)
            elif nxt > start and nxt not in path and len(path) < 6 and eligible[nxt]:
                walk(start, path + [nxt])

    for s in range(n):
        if eligible[s]:
            walk(s, [s])
    return found


def _closest_salt_pairs(rec_heavy: Sequence[Dict[str, Any]], lig_heavy: Sequence[Dict[str, Any]], lig_charge: Dict[int, str],
                        lo: Sequence[float], hi: Sequence[float]) -> Dict[Tuple[str, str, str], Tuple[int, int]]:
    """`{(chain, resnum, resname): (index in rec_heavy, index in lig_heavy)}` for the residues that hold a salt bridge: the closest pair of a charged
    side-chain atom and an oppositely charged ligand atom, 2.4 to 4.0 A apart. Of two pairs at the same distance the first one met counts. The pair a salt bridge
    reports is that one, not the first pair the loops came across (a residue with two charged atoms, an Arg, meets them in file order)."""
    best: Dict[Tuple[str, str, str], Tuple[float, int, int]] = {}
    for ri, r in enumerate(rec_heavy):
        charge = _CHARGED_REC_ATOMS.get((r.get("resname", ""), r.get("name", "")))
        if not charge or not (lo[0] <= r["x"] <= hi[0] and lo[1] <= r["y"] <= hi[1] and lo[2] <= r["z"] <= hi[2]):
            continue
        opposite = "pos" if charge == "neg" else "neg"
        key = (r.get("chain", "A"), str(r.get("resnum", "")), r.get("resname", ""))
        for li, l in enumerate(lig_heavy):
            if lig_charge.get(li) != opposite:
                continue
            d2 = _dist_sq(r, l)
            if d2 > 20.25:                                                   # the 4.5 A cut-off of every typed contact
                continue
            dist = round(math.sqrt(d2), 2)
            if 2.40 <= dist <= 4.00 and (key not in best or dist < best[key][0]):
                best[key] = (dist, ri, li)
    return {key: (ri, li) for key, (_dist, ri, li) in best.items()}


def typed_interactions(receptor_atoms: Sequence[Dict[str, Any]], ligand_atoms: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Geometry-aware non-covalent interaction classification (H-bond, salt bridge, halogen bond, pi-stacking,
    metal coordination, hydrophobic contact, and steric clash telemetry) between receptor and ligand heavy atoms.

    A receptor metal ion is judged on its own (`_metal_pair`): a donor within bonding distance coordinates it (`metal_coordination`), an atom
    that is too close is a clash, whatever the flat cut-off says for other atoms (magnesium and calcium are judged so for a donor only). A salt
    bridge needs a ligand atom that is charged by its structure (`_ligand_charges`), and it is reported with the closest such pair of its
    residue; pi-stacking needs a flat ring on the ligand (`_flat_ring_atoms`) and the ring of an aromatic side chain (any histidine form); a
    contact that is neither falls through to the hydrogen bond."""
    rec_heavy = [a for a in receptor_atoms if a.get("element") != "H"]
    lig_heavy = [a for a in ligand_atoms if a.get("element") != "H"]
    if not rec_heavy or not lig_heavy:
        return []

    # Build ligand heavy-atom covalent neighbor map for angle and polarity checks
    lig_nbs = _ligand_neighbours(lig_heavy)

    # Identify nonpolar ligand carbons (C bonded only to C or H)
    nonpolar_lig_c = {
        i for i, a in enumerate(lig_heavy)
        if a["element"] == "C" and all(lig_heavy[nb]["element"] == "C" for nb in lig_nbs[i])
    }
    lig_charge = _ligand_charges(ligand_atoms, lig_heavy, lig_nbs)
    lig_flat_ring = _flat_ring_atoms(lig_heavy, lig_nbs)
    lo = [min(a[k] for a in lig_heavy) - 4.5 for k in ("x", "y", "z")]            # a receptor atom outside the ligand's box +4.5 A has no contact
    hi = [max(a[k] for a in lig_heavy) + 4.5 for k in ("x", "y", "z")]

    interactions: List[Dict[str, Any]] = []
    seen_res_kind: set[Tuple[str, str, str, str]] = set()
    salt_pair = _closest_salt_pairs(rec_heavy, lig_heavy, lig_charge, lo, hi)

    for ri, r in enumerate(rec_heavy):
        if not (lo[0] <= r["x"] <= hi[0] and lo[1] <= r["y"] <= hi[1] and lo[2] <= r["z"] <= hi[2]):
            continue
        r_el = r.get("element", "")
        r_name = r.get("name", "")
        r_res = r.get("resname", "")
        r_chain = r.get("chain", "A")
        r_num = str(r.get("resnum", ""))
        r_charge = _CHARGED_REC_ATOMS.get((r_res, r_name))
        r_ring = _RING_ATOMS.get(r_res)
        r_is_metal = str(r_el).upper() in _METAL_IONS_UPPER

        for li, l in enumerate(lig_heavy):
            l_el = l.get("element", "")
            l_name = l.get("name", "")
            l_idx = l.get("index", li)
            d2 = _dist_sq(r, l)
            if d2 > 20.25:  # 4.5 A cutoff for atom-atom typed contacts
                continue
            dist = round(math.sqrt(d2), 2)

            # 0. A metal ion: coordination by a donor, a clash by an atom too close (a metal has no other typed contact)
            if r_is_metal:
                verdict = _metal_pair(str(r_el), str(l_el), dist)
                if verdict is not None:
                    interactions.append({
                        "kind": "steric_clash" if verdict == "clash" else "metal_coordination", "chain": r_chain, "resnum": r_num,
                        "resname": r_res, "receptor_atom": r_name, "ligand_atom": l_name, "ligand_atom_index": l_idx,
                        "distance_A": dist, "angle_deg": None,
                    })
                continue

            # 1. Steric clash (< 2.10 A between heavy atoms)
            if dist < _CLASH_A:
                interactions.append({
                    "kind": "steric_clash", "chain": r_chain, "resnum": r_num, "resname": r_res,
                    "receptor_atom": r_name, "ligand_atom": l_name, "ligand_atom_index": l_idx,
                    "distance_A": dist, "angle_deg": None,
                })
                continue

            # 2. Salt bridge (charged side chain <-> an oppositely charged ligand group, 2.4 - 4.0 A): one per residue, with its closest such pair;
            #    the other pairs of the residue are what they are besides (a hydrogen bond, usually)
            if salt_pair.get((r_chain, r_num, r_res)) == (ri, li):
                interactions.append({
                    "kind": "salt_bridge", "chain": r_chain, "resnum": r_num, "resname": r_res,
                    "receptor_atom": r_name, "ligand_atom": l_name, "ligand_atom_index": l_idx,
                    "distance_A": dist, "angle_deg": None,
                })
                continue

            # 3. Halogen bond (C-X ... O/N/S, X in Cl/Br/I, 2.6 - 3.8 A, angle >= 135 deg)
            if l_el in ("Cl", "Br", "I") and r_el in ("O", "N", "S") and 2.50 <= dist <= 3.80 and lig_nbs[li]:
                nb = lig_heavy[lig_nbs[li][0]]
                v1 = (nb["x"] - l["x"], nb["y"] - l["y"], nb["z"] - l["z"])
                v2 = (r["x"] - l["x"], r["y"] - l["y"], r["z"] - l["z"])
                n1 = math.sqrt(sum(c * c for c in v1))
                n2 = math.sqrt(sum(c * c for c in v2))
                if n1 > 1e-4 and n2 > 1e-4:
                    cos_a = max(-1.0, min(1.0, sum(a * b for a, b in zip(v1, v2)) / (n1 * n2)))
                    ang = round(math.degrees(math.acos(cos_a)), 1)
                    if ang >= 135.0:
                        interactions.append({
                            "kind": "halogen_bond", "chain": r_chain, "resnum": r_num, "resname": r_res,
                            "receptor_atom": r_name, "ligand_atom": l_name, "ligand_atom_index": l_idx,
                            "distance_A": dist, "angle_deg": ang,
                        })
                        continue

            # 4. Hydrogen bond candidate (N/O/S/F <-> N/O/S, 2.4 - 3.5 A, neighbor angle >= 100 deg)
            if r_el in ("N", "O", "S") and l_el in ("N", "O", "S", "F") and 2.40 <= dist <= 3.50:
                ang_ok = True
                ang_val: Optional[float] = None
                if lig_nbs[li]:
                    nb = lig_heavy[lig_nbs[li][0]]
                    v1 = (nb["x"] - l["x"], nb["y"] - l["y"], nb["z"] - l["z"])
                    v2 = (r["x"] - l["x"], r["y"] - l["y"], r["z"] - l["z"])
                    n1 = math.sqrt(sum(c * c for c in v1))
                    n2 = math.sqrt(sum(c * c for c in v2))
                    if n1 > 1e-4 and n2 > 1e-4:
                        cos_a = max(-1.0, min(1.0, sum(a * b for a, b in zip(v1, v2)) / (n1 * n2)))
                        ang_val = round(math.degrees(math.acos(cos_a)), 1)
                        ang_ok = ang_val >= 100.0
                if ang_ok:
                    key = (r_chain, r_num, r_res, f"hbond:{r_name}:{l_name}")
                    if key not in seen_res_kind:
                        seen_res_kind.add(key)
                        interactions.append({
                            "kind": "hbond", "chain": r_chain, "resnum": r_num, "resname": r_res,
                            "receptor_atom": r_name, "ligand_atom": l_name, "ligand_atom_index": l_idx,
                            "distance_A": dist, "angle_deg": ang_val,
                        })
                        continue

            # 5. Pi-stacking / aromatic contact (ring atom of an aromatic side chain <-> atom of a flat ligand ring, 3.3 - 4.2 A)
            if r_ring is not None and r_name in r_ring and li in lig_flat_ring and 3.30 <= dist <= 4.20:
                key = (r_chain, r_num, r_res, "pi_stacking")
                if key not in seen_res_kind:
                    seen_res_kind.add(key)
                    interactions.append({
                        "kind": "pi_stacking", "chain": r_chain, "resnum": r_num, "resname": r_res,
                        "receptor_atom": r_name, "ligand_atom": l_name, "ligand_atom_index": l_idx,
                        "distance_A": dist, "angle_deg": None,
                    })
                    continue

            # 6. Hydrophobic contact (nonpolar C <-> hydrophobic side chain C, 3.2 - 4.1 A)
            if li in nonpolar_lig_c and r_el == "C" and r_res in _HYDROPHOBIC_REC_RES and r_name not in ("CA", "C") and 3.20 <= dist <= 4.10:
                key = (r_chain, r_num, r_res, "hydrophobic")
                if key not in seen_res_kind:
                    seen_res_kind.add(key)
                    interactions.append({
                        "kind": "hydrophobic", "chain": r_chain, "resnum": r_num, "resname": r_res,
                        "receptor_atom": r_name, "ligand_atom": l_name, "ligand_atom_index": l_idx,
                        "distance_A": dist, "angle_deg": None,
                    })

    interactions.sort(key=lambda x: x["distance_A"])
    return interactions


class _ReceptorGrid:
    """The heavy atoms of a receptor in cubes of `CELL` angstrom, so that the atoms near a point are looked up rather than searched for among
    thousands: every atom within `CELL` of a point is in the 27 cubes around it."""
    CELL = 4.0

    def __init__(self, receptor_atoms: Sequence[Dict[str, Any]]):
        self.atoms = [a for a in receptor_atoms if a.get("element") != "H"]
        self.cells: Dict[Tuple[int, int, int], List[Dict[str, Any]]] = {}
        for a in self.atoms:
            self.cells.setdefault(self._key(a), []).append(a)

    @classmethod
    def _key(cls, a: Dict[str, Any]) -> Tuple[int, int, int]:
        return (math.floor(a["x"] / cls.CELL), math.floor(a["y"] / cls.CELL), math.floor(a["z"] / cls.CELL))

    def near(self, point: Dict[str, Any]) -> List[Dict[str, Any]]:
        kx, ky, kz = self._key(point)
        out: List[Dict[str, Any]] = []
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    out.extend(self.cells.get((kx + dx, ky + dy, kz + dz), ()))
        return out


def pose_plausibility_checks(
    ligand_atoms: Sequence[Dict[str, Any]],
    receptor_atoms: Optional[Sequence[Dict[str, Any]]] = None,
    in_box_val: Optional[bool] = None,
    receptor_grid: Optional[_ReceptorGrid] = None,
) -> Dict[str, Any]:
    """Non-blocking PoseBusters-inspired geometric plausibility telemetry for a 3D ligand pose.

    Evaluates:
    1. `bond_lengths_ok`: Covalent heavy-atom bond lengths are within [0.95 A, cutoff] and no heavy atom is isolated when N >= 2.
    2. `intramolecular_clash_free`: Non-1,2 and non-1,3 heavy-atom pairs maintain >= 1.85 A separation.
    3. `intermolecular_clash_free`: Receptor-ligand heavy-atom pairs maintain >= 2.10 A separation (when receptor is present). A metal ion of
       the receptor is judged by `_metal_pair`: a donor may sit as close as coordination puts it, a carbon may not come within 2.8 A of a
       transition metal (beside magnesium and calcium a carbon keeps the 2.10 A cut-off).
    4. `in_box`: Centroid sits inside the docking search box (when applicable).

    `receptor_grid` is the receptor's `_ReceptorGrid` when the caller checks many poses against one receptor (it is built from `receptor_atoms`
    otherwise)."""
    lig_heavy = [a for a in ligand_atoms if a.get("element") != "H"]
    n = len(lig_heavy)
    if n == 0:
        return {
            "passed": False,
            "passed_count": 0,
            "total_checks": 1,
            "bond_lengths_ok": False,
            "intramolecular_clash_free": True,
            "intramolecular_clashes": 0,
            "min_intra_distance_A": None,
            "intermolecular_clash_free": None,
            "intermolecular_clashes": 0,
            "min_inter_distance_A": None,
            "in_box": in_box_val,
        }

    adj: Dict[int, set[int]] = {i: set() for i in range(n)}
    compressed_bond = False
    for i in range(n):
        ei = lig_heavy[i].get("element", "C")
        for j in range(i + 1, n):
            ej = lig_heavy[j].get("element", "C")
            cutoff = 2.25 if (ei in _LONG_BOND_ELEMENTS or ej in _LONG_BOND_ELEMENTS) else 1.90
            d = math.sqrt(_dist_sq(lig_heavy[i], lig_heavy[j]))
            if d <= cutoff:
                adj[i].add(j)
                adj[j].add(i)
                if d < 0.95:
                    compressed_bond = True

    bond_lengths_ok = (not compressed_bond) and (n == 1 or all(len(adj[i]) >= 1 for i in range(n)))

    # Exclude 1,2 (bonded) and 1,3 (geminal) heavy-atom pairs from intramolecular clash checks
    excl: set[Tuple[int, int]] = set()
    for i in range(n):
        for nb in adj[i]:
            excl.add((min(i, nb), max(i, nb)))
            for nb2 in adj[nb]:
                if nb2 != i:
                    excl.add((min(i, nb2), max(i, nb2)))

    intra_clashes = 0
    min_intra: Optional[float] = None
    for i in range(n):
        for j in range(i + 1, n):
            if (i, j) in excl:
                continue
            d = math.sqrt(_dist_sq(lig_heavy[i], lig_heavy[j]))
            if min_intra is None or d < min_intra:
                min_intra = d
            if d < 1.85:
                intra_clashes += 1
    intra_ok = intra_clashes == 0

    inter_clashes = 0
    min_inter: Optional[float] = None
    inter_ok: Optional[bool] = None
    grid = receptor_grid if receptor_grid is not None else (_ReceptorGrid(receptor_atoms) if receptor_atoms else None)
    if grid is not None and grid.atoms:
        for l in lig_heavy:
            nearest_sq: Optional[float] = None
            for r in grid.near(l):                                       # every receptor atom within the cell size of `l` is among these
                d2 = _dist_sq(r, l)
                if nearest_sq is None or d2 < nearest_sq:
                    nearest_sq = d2
                if _is_clash(r, l, math.sqrt(d2)):
                    inter_clashes += 1
            if nearest_sq is None or nearest_sq > _ReceptorGrid.CELL ** 2:   # nothing that close: the nearest atom is farther, so look at them all
                nearest_sq = min(_dist_sq(r, l) for r in grid.atoms)
            if min_inter is None or nearest_sq < min_inter * min_inter:
                min_inter = math.sqrt(nearest_sq)
        inter_ok = inter_clashes == 0

    check_booleans = [bond_lengths_ok, intra_ok]
    if inter_ok is not None:
        check_booleans.append(inter_ok)
    if in_box_val is not None:
        check_booleans.append(bool(in_box_val))

    passed_count = sum(1 for c in check_booleans if c)
    total_checks = len(check_booleans)
    return {
        "passed": passed_count == total_checks,
        "passed_count": passed_count,
        "total_checks": total_checks,
        "bond_lengths_ok": bond_lengths_ok,
        "intramolecular_clash_free": intra_ok,
        "intramolecular_clashes": intra_clashes,
        "min_intra_distance_A": round(min_intra, 2) if min_intra is not None else None,
        "intermolecular_clash_free": inter_ok,
        "intermolecular_clashes": inter_clashes,
        "min_inter_distance_A": round(min_inter, 2) if min_inter is not None else None,
        "in_box": in_box_val,
    }


def contacts_doc(
    result: Dict[str, Any],
    n: int,
    receptor_text: str,
    cutoff: float,
    prefix: Optional[Path],
    include_typed: bool = False,
) -> Dict[str, Any]:
    """Residues within `cutoff` of the pose: distance-only by default (UX_SPEC 6.4), plus geometry-aware typed
    interactions when `include_typed=True` (`?typed=1`)."""
    text, _ = pose_text(result, n, "pdb", prefix, receptor_text=receptor_text)
    ligand_atoms = parse_atoms(text)
    for i, atom in enumerate(ligand_atoms):
        atom["index"] = i
    if result["engine"] in ("boltz2", "dynamicbind"):
        receptor_text, _ = pose_text(result, n, "pdb", prefix, receptor_text=receptor_text, part="protein")
    rec_atoms = parse_atoms(receptor_text)
    found = distance_contacts(rec_atoms, ligand_atoms, cutoff=cutoff)
    from .validity_worker import METAL_BOND_FACTOR, METAL_DONORS, METAL_IONS, NON_DONOR_METAL_CLASH_A
    metal_ions_upper = {m.upper() for m in METAL_IONS}
    metal_donors_upper = {d.upper() for d in METAL_DONORS}
    by_res: Dict[Tuple[str, str, str], Dict[str, Any]] = {}
    for pair in found["pairs"]:
        rec_el = str(pair.get("receptor_element") or "").upper()
        if rec_el in metal_ions_upper:
            lig_el = str(pair.get("ligand_element") or "").upper()
            is_donor = lig_el in metal_donors_upper
            dist = float(pair["distance_angstrom"])
            pair["is_metal_donor"] = is_donor
            pair["non_donor_metal_cutoff_A"] = NON_DONOR_METAL_CLASH_A
            pair["non_donor_metal_clash"] = (not is_donor) and (dist < NON_DONOR_METAL_CLASH_A)
            if lig_el in _COVALENT_RADII_A and rec_el in _COVALENT_RADII_A:
                cov_limit = round(METAL_BOND_FACTOR * (_COVALENT_RADII_A[lig_el] + _COVALENT_RADII_A[rec_el]), 3)
                pair["covalent_limit_A"] = cov_limit
                pair["covalent_metal_clash"] = (not is_donor) and (dist < cov_limit)
        key = (pair["chain"], pair["resnum"], pair["resname"])
        entry = by_res.setdefault(key, {"atoms": set(), "ligand": set(), "min": pair["distance_angstrom"]})
        entry["atoms"].add(pair["receptor_atom"])
        entry["ligand"].add(pair["ligand_atom_index"])
        entry["min"] = min(entry["min"], pair["distance_angstrom"])
    residues = []
    for (chain, resnum, resname), entry in by_res.items():
        digits = "".join(ch for ch in resnum if ch.isdigit() or ch == "-")
        residues.append({"chain": chain, "resnum": int(digits) if digits else 0, "icode": (resnum[len(digits):] or None) if digits else None,
                         "resname": resname, "min_distance_A": entry["min"], "atoms_within": len(entry["atoms"]),
                         "ligand_atoms": sorted(i for i in entry["ligand"] if i >= 0)})
    residues.sort(key=lambda r: r["min_distance_A"])
    typed_list = typed_interactions(rec_atoms, ligand_atoms) if include_typed else None
    checks = pose_plausibility_checks(ligand_atoms, rec_atoms) if include_typed else None
    return {
        "method": "distance_and_geometry" if include_typed else "distance_only",
        "cutoff_A": cutoff,
        "pose_id": pose_id(result.get("key") or "", n),
        "residues": residues,
        "typed": typed_list,
        "checks": checks,
        "note": (
            "geometric heuristic interactions (H-bond, salt bridge, pi-stacking, halogen bond, metal coordination, hydrophobic, clash)"
            if include_typed
            else "distance only: not a hydrogen-bond claim"
        ),
        "pairs": found["pairs"][:500],
    }


_INTERACTION_PRIORITY = {
    "metal_coordination": 0,
    "salt_bridge": 1,
    "hbond": 2,
    "halogen_bond": 3,
    "pi_stacking": 4,
    "hydrophobic": 5,
    "proximity": 6,
    "steric_clash": 7,
}


def pocket_interaction_consensus(
    best_atoms_by_engine: Dict[str, List[Dict[str, Any]]],
    receptor_atoms: Sequence[Dict[str, Any]],
    cutoff: float = 4.0,
) -> Optional[Dict[str, Any]]:
    """Cross-Engine Protein-Ligand Interaction Fingerprint (PLIF / IFP) & Binding-Mode Consensus Matrix.

    Computes residue-level interaction profiles across all engines with receptor-frame poses, ranks active-site
    residues by engine consensus count, and computes pairwise PLIF Tanimoto agreement (`ifp_tanimoto`).
    """
    if not best_atoms_by_engine or not receptor_atoms:
        return None
    sorted_eids = sorted(best_atoms_by_engine)
    by_residue: Dict[str, Dict[str, Any]] = {}
    ifp_bits: Dict[str, set[str]] = {eid: set() for eid in sorted_eids}

    for eid in sorted_eids:
        lig_atoms = [dict(a, index=i) for i, a in enumerate(best_atoms_by_engine[eid])]
        if not lig_atoms:
            continue
        typed = typed_interactions(receptor_atoms, lig_atoms)
        prox = distance_contacts(receptor_atoms, lig_atoms, cutoff=cutoff)

        per_res_kinds: Dict[str, List[str]] = {}
        per_res_min_d: Dict[str, float] = {}
        per_res_meta: Dict[str, Tuple[str, str, str]] = {}

        for item in typed:
            chain = str(item.get("chain") or "A")
            resnum = str(item.get("resnum") or "")
            resname = str(item.get("resname") or "")
            label = f"{chain}:{resname}{resnum}"
            kind = str(item.get("kind") or "proximity")
            d = float(item.get("distance_A") or cutoff)
            per_res_meta[label] = (chain, resnum, resname)
            if kind not in per_res_kinds.setdefault(label, []):
                per_res_kinds[label].append(kind)
            if label not in per_res_min_d or d < per_res_min_d[label]:
                per_res_min_d[label] = d
            if kind != "steric_clash":
                ifp_bits[eid].add(f"{label}:{kind}")
                ifp_bits[eid].add(f"{label}:any")

        for pair in prox.get("pairs", []):
            chain = str(pair.get("chain") or "A")
            resnum = str(pair.get("resnum") or "")
            resname = str(pair.get("resname") or "")
            label = f"{chain}:{resname}{resnum}"
            d = float(pair.get("distance_angstrom") or cutoff)
            per_res_meta[label] = (chain, resnum, resname)
            if label not in per_res_kinds:
                per_res_kinds[label] = ["proximity"]
            if label not in per_res_min_d or d < per_res_min_d[label]:
                per_res_min_d[label] = d
            ifp_bits[eid].add(f"{label}:any")

        for label, kinds in per_res_kinds.items():
            kinds_sorted = sorted(kinds, key=lambda k: _INTERACTION_PRIORITY.get(k, 99))
            chain, resnum, resname = per_res_meta[label]
            entry = by_residue.setdefault(
                label,
                {
                    "residue": label,
                    "chain": chain,
                    "resnum": resnum,
                    "resname": resname,
                    "by_engine": {},
                    "min_distance_A": per_res_min_d[label],
                },
            )
            entry["min_distance_A"] = round(min(entry["min_distance_A"], per_res_min_d[label]), 2)
            entry["by_engine"][eid] = {
                "primary": kinds_sorted[0],
                "kinds": kinds_sorted,
                "min_distance_A": round(per_res_min_d[label], 2),
            }

    residues_list: List[Dict[str, Any]] = []
    for label, entry in by_residue.items():
        by_eng = entry["by_engine"]
        all_kinds = sorted(
            {k for cell in by_eng.values() for k in cell["kinds"]},
            key=lambda k: _INTERACTION_PRIORITY.get(k, 99),
        )
        residues_list.append({
            "residue": label,
            "chain": entry["chain"],
            "resnum": entry["resnum"],
            "resname": entry["resname"],
            "engines_count": len(by_eng),
            "total_engines": len(sorted_eids),
            "primary_interaction": all_kinds[0] if all_kinds else "proximity",
            "min_distance_A": entry["min_distance_A"],
            "by_engine": by_eng,
        })

    residues_list.sort(
        key=lambda r: (
            -r["engines_count"],
            _INTERACTION_PRIORITY.get(r["primary_interaction"], 99),
            r["min_distance_A"],
            r["residue"],
        )
    )

    ifp_tanimoto: Dict[str, Any] = {}
    for idx_a, eid_a in enumerate(sorted_eids):
        for eid_b in sorted_eids[idx_a + 1:]:
            bits_a = ifp_bits[eid_a]
            bits_b = ifp_bits[eid_b]
            union = len(bits_a | bits_b)
            sim = round(len(bits_a & bits_b) / union, 3) if union > 0 else 0.0
            ifp_tanimoto[f"{eid_a}:{eid_b}"] = figure(
                sim,
                f"derived:plif_tanimoto:{eid_a}_vs_{eid_b}",
                unit="0 to 1",
                direction="higher_better",
                evidence="estimate",
            )

    conserved = sum(1 for r in residues_list if r["engines_count"] >= 2) if len(sorted_eids) >= 2 else len(residues_list)
    return {
        "engines": sorted_eids,
        "cutoff_A": cutoff,
        "conserved_residues": conserved,
        "residues": residues_list[:30],
        "ifp_tanimoto": ifp_tanimoto,
    }


