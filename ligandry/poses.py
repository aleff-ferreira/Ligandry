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
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import base64
import hashlib

from .dlg import DlgResult, extract_pose, parse_dlg
from .prep.tools import PrepError, find_tool
from .results import EXTRA_META, SCORE_META, contacts as distance_contacts, figure, missing, not_applicable, parse_atoms

WORKER = Path(__file__).parent / "pose_worker.py"
_SDF_TAG = re.compile(r">\s*<([^>]+)>[^\n]*\n([^\n]*)")
_MODEL = re.compile(r"^MODEL\s+(\d+)", re.M)
_POSE_ID = re.compile(r"^([0-9a-f]{16})-(\d+)$")
POSE_FORMATS = ("sdf", "pdbqt", "pdb")
MEDIA = {"sdf": "chemical/x-mdl-sdfile", "pdbqt": "chemical/x-pdbqt", "pdb": "chemical/x-pdb", "cif": "chemical/x-mmcif"}
NATIVE_FORMAT = {"autodock-gpu": "pdbqt", "gnina": "sdf", "vina-gpu": "pdbqt", "boltz2": "pdb", "dynamicbind": "none"}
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


def adg_poses(result: Dict[str, Any]) -> Dict[str, Any]:
    dlg = _dlg_path(result)
    if dlg is None:
        return {"available": False, "reason": "the DLG of this molecule is not on disk any more", "poses": []}
    parsed = parse_dlg(dlg)
    if parsed is None:
        return {"available": False, "reason": "the DLG holds no docking result", "poses": []}
    rmsd_rows = {r.run: r for r in parsed.rmsd_table}
    cluster_of = {c.run: c for c in parsed.clusters}
    best_atoms = parse_atoms(extract_pose(dlg, parsed.best_run) or "")
    poses = []
    for run in sorted(parsed.energies):
        cluster = next((c for c in parsed.clusters if any(r.run == run and r.rank == c.rank for r in parsed.rmsd_table)), None)
        row = rmsd_rows.get(run)
        atoms = parse_atoms(extract_pose(dlg, run) or "")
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
    return extract_pose(dlg, n) if dlg else None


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
def sdf_records(text: str) -> List[Tuple[str, Dict[str, str]]]:
    out = []
    for record in text.split("$$$$"):
        if not record.strip():
            continue
        tags = {k.strip(): v.strip() for k, v in _SDF_TAG.findall(record)}
        out.append((record.strip("\n") + "\n$$$$\n", tags))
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


# ---- generic -------------------------------------------------------------------------------------
def list_poses(result: Dict[str, Any]) -> Dict[str, Any]:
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
        ok = bool(result.get("pose_path")) and Path(result["pose_path"]).is_file()
        return {"available": ok, "engine": engine, "n_poses": 1 if ok else 0, "best": 1 if ok else None,
                "poses": [{"n": 1, "is_best": True, "frame": "prediction frame: not superposed on the receptor"}] if ok else [],
                "reason": None if ok else "the predicted structure is not on disk any more"}
    if engine == "dynamicbind":
        return {"available": False, "reason": "This engine's poses are not saved yet.", "code": "DB-POSES-LOST", "poses": []}
    return {"available": False, "reason": f"{engine} does not provide poses", "poses": []}


def pose_text(result: Dict[str, Any], n: int, fmt: str, prefix: Optional[Path] = None) -> Tuple[str, str]:
    """(text, media type) of pose `n` of a result in `fmt` (sdf, pdbqt, pdb). Raises PoseError when it cannot."""
    if fmt not in POSE_FORMATS:
        raise PoseError("E_POSE_FORMAT", f"Poses are served as {', '.join(POSE_FORMATS)}, not '{fmt}'.",
                        cause="mmCIF output is not available in this version.", status=422)
    listing = list_poses(result)
    if not listing["available"]:
        raise PoseError("E_POSE_UNAVAILABLE", "This pose is not available.", cause=listing.get("reason"))
    if not any(p["n"] == n for p in listing["poses"]):
        raise PoseError("E_POSE_NOT_FOUND", "That pose does not exist.", cause=f"{result['ligand']} has no pose {n}.")
    engine = result["engine"]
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
    else:                                                     # boltz2: a PDB as written by the engine
        text = Path(result["pose_path"]).read_text(errors="ignore")
        if fmt == "pdb":
            return text, "chemical/x-pdb"
        raise PoseError("E_POSE_FORMAT", f"{engine} poses are PDB files; {fmt} is not available for them.", status=422)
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
def pdbqt_to_pdb(text: str, name: str = "LIG", hetatm: bool = False) -> str:
    """PDB records from PDBQT atom lines: the charge and type columns are dropped, the element comes from the type."""
    out = [f"COMPND    {name}"]
    for line in text.splitlines():
        if not line.startswith(("ATOM", "HETATM")):
            if line.startswith(("MODEL", "ENDMDL")):
                out.append(line)
            continue
        atype = line[77:].strip() if len(line) > 77 else ""
        element = {"A": "C", "HD": "H", "NA": "N", "OA": "O", "SA": "S", "CG0": "C", "G0": "C", "CG1": "C", "G1": "C",
                   "Cl": "Cl", "CL": "Cl", "Br": "Br", "BR": "Br"}.get(atype, atype[:1] if atype else line[12:16].strip()[:1])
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


def _pose_atoms(result: Dict[str, Any], n: int) -> List[Dict[str, Any]]:
    try:
        text, _ = pose_text(result, n, "pdb")
    except PoseError:
        return []
    return parse_atoms(text)


def pose_list_doc(run_id: str, results: Sequence[Dict[str, Any]], box: Optional[Dict[str, Any]] = None,
                  engine: Optional[str] = None) -> Dict[str, Any]:
    """`PoseListDoc` (API_CONTRACT 9.1) for one molecule from its stored result rows (one per engine)."""
    engines: Dict[str, Any] = {}
    best_atoms_by_engine: Dict[str, List[Dict[str, Any]]] = {}
    ligand = results[0]["ligand"] if results else ""
    for result in results:
        eid = result["engine"]
        if engine and eid != engine:
            continue
        listing = list_poses(result)
        key = result.get("key") or ""
        native = NATIVE_FORMAT.get(eid, "none")
        frame = FRAME.get(eid, "receptor")
        doc: Dict[str, Any] = {"available": bool(listing.get("available")), "reason": listing.get("reason"),
                               "code": listing.get("code"), "native_format": native, "frame": frame,
                               "best_pose_id": None, "engine_top_pose_id": None, "poses": [], "note": listing.get("rmsd_note"),
                               "pose_choice": listing.get("pose_choice")}
        if not listing.get("available"):
            engines[eid] = doc
            continue
        best = listing.get("best")
        engine_top = {"autodock-gpu": best, "gnina": 1, "vina-gpu": 1, "boltz2": 1}.get(eid, best)
        dlg = _dlg_path(result) if eid == "autodock-gpu" else None
        source = dlg.name if dlg is not None else Path(result.get("pose_path") or "").name
        poses = []
        for p in listing["poses"]:
            n = int(p["n"])
            atoms = _pose_atoms(result, n)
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
            else:
                scores["score"] = figure(result.get("score"), basis, unit=SCORE_META.get(eid, {}).get("unit"),
                                         direction=SCORE_META.get(eid, {}).get("direction"))
                cluster, ref = None, None
            rmsd_best = p.get("rmsd_to_best_angstrom")
            rmsd_sym = p.get("rmsd_symmetry_angstrom")
            poses.append({"pose_id": pose_id(key, n), "index": n, "run": n if eid == "autodock-gpu" else None, "cluster": cluster,
                          "scores": scores, "rmsd_to_best_A": _rmsd_figure(rmsd_best, basis),
                          "rmsd_symmetry_to_best_A": _rmsd_figure(rmsd_sym, f"derived:symmetry_rmsd:{basis}"),
                          "rmsd_to_reference_A": figure(ref, basis, unit="Å", direction="lower_better") if ref is not None else None,
                          "rmsd_to_control_A": None, "is_best": n == best, "is_engine_top": n == engine_top,
                          "in_box": in_box(centroid, box) if frame == "receptor" else None, "centroid": centroid,
                          "atoms": len(atoms) or None, "url": f"/api/runs/{run_id}/poses/{pose_id(key, n)}"})
        doc.update({"poses": poses, "best_pose_id": pose_id(key, best) if best is not None else None,
                    "engine_top_pose_id": pose_id(key, engine_top) if engine_top is not None else None,
                    "clusters": listing.get("clusters"), "n_runs": listing.get("n_runs")})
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
    return {"ligand": ligand, "engines": engines}


# ---- serving one pose (API_CONTRACT 9.2) ------------------------------------------------------------------
def _strip_hydrogens(text: str, fmt: str) -> str:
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


def pose_file(result: Dict[str, Any], n: int, fmt: str, prefix: Optional[Path], hydrogens: bool = True,
              properties: Optional[Dict[str, Any]] = None) -> Tuple[str, str]:
    """(text, media type) of pose `n`; SDF records carry `properties` (scores, flexibility, seed, plan hash)."""
    if fmt == "cif":
        raise PoseError("E_POSE_FORMAT", "mmCIF output is not available in this version.", status=422)
    text, media = pose_text(result, n, fmt, prefix)
    if fmt == "sdf" and properties:
        text = _with_sdf_properties(text, properties)
    if not hydrogens:
        text = _strip_hydrogens(text, fmt)
    return text, media


def pose_meta(run_id: str, result: Dict[str, Any], n: int, fmt: str, prefix: Optional[Path], box: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    text, _ = pose_text(result, n, fmt if fmt in ("sdf", "pdbqt", "pdb") else "pdb", prefix)
    atoms = _pose_atoms(result, n)
    listing = list_poses(result)
    pose = next((p for p in listing.get("poses", []) if int(p["n"]) == n), {})
    eid = result["engine"]
    scores = {k: v for k, v in pose.items() if isinstance(v, (int, float)) and k not in ("n", "run", "cluster", "cluster_size")}
    source = Path(result.get("pose_path") or "").name
    return {"pose_id": pose_id(result.get("key") or "", n), "ligand": result["ligand"], "engine": eid, "index": n,
            "format_native": NATIVE_FORMAT.get(eid, "none"), "frame": FRAME.get(eid, "receptor"), "scores": scores,
            "atoms": len(atoms), "sha256": hashlib.sha256(text.encode()).hexdigest(),
            "source": {"file": source, "model": n if eid in ("autodock-gpu", "vina-gpu") else None},
            "centroid": _centroid(atoms), "in_box": in_box(_centroid(atoms), box), "moved_bonds": None,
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


# ---- contacts (API_CONTRACT 9.5) ------------------------------------------------------------------------
def contacts_doc(result: Dict[str, Any], n: int, receptor_text: str, cutoff: float, prefix: Optional[Path]) -> Dict[str, Any]:
    """Residues within `cutoff` of the pose: a distance-only observation, never a hydrogen-bond claim (UX_SPEC 6.4)."""
    text, _ = pose_text(result, n, "pdb", prefix)
    ligand_atoms = parse_atoms(text)
    for i, atom in enumerate(ligand_atoms):
        atom["index"] = i
    found = distance_contacts(parse_atoms(receptor_text), ligand_atoms, cutoff=cutoff)
    by_res: Dict[Tuple[str, str, str], Dict[str, Any]] = {}
    name_index = {a["name"]: a["index"] for a in ligand_atoms}
    for pair in found["pairs"]:
        key = (pair["chain"], pair["resnum"], pair["resname"])
        entry = by_res.setdefault(key, {"atoms": set(), "ligand": set(), "min": pair["distance_angstrom"]})
        entry["atoms"].add(pair["receptor_atom"])
        entry["ligand"].add(name_index.get(pair["ligand_atom"], -1))
        entry["min"] = min(entry["min"], pair["distance_angstrom"])
    residues = []
    for (chain, resnum, resname), entry in by_res.items():
        digits = "".join(ch for ch in resnum if ch.isdigit() or ch == "-")
        residues.append({"chain": chain, "resnum": int(digits) if digits else 0, "icode": (resnum[len(digits):] or None) if digits else None,
                         "resname": resname, "min_distance_A": entry["min"], "atoms_within": len(entry["atoms"]),
                         "ligand_atoms": sorted(i for i in entry["ligand"] if i >= 0)})
    residues.sort(key=lambda r: r["min_distance_A"])
    return {"method": "distance_only", "cutoff_A": cutoff, "pose_id": pose_id(result.get("key") or "", n), "residues": residues,
            "typed": None, "note": "distance only: not a hydrogen-bond claim", "pairs": found["pairs"][:500]}
