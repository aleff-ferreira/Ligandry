"""Pure-Python molecular graph analysis, isomorphism-invariant circular fingerprints, chemotype clustering,
and medicinal chemistry efficiency metrics (Ligand Efficiency LE and Lipophilic Ligand Efficiency LLE).

Designed to run in microseconds per molecule inside the core server with zero external C++ dependencies, while
cooperating seamlessly with RDKit descriptors stored in `LibStore` when `rdkit-meeko` has run.
"""

from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

RT_LN10_298K = 1.98720425864083e-3 * 298.15 * math.log(10.0)   # 1.36429 kcal/mol per pKd unit at 298.15 K
DEFAULT_TANIMOTO_CUTOFF = 0.65

_ATOMIC_WEIGHTS: Dict[str, float] = {
    "H": 1.008, "B": 10.81, "C": 12.011, "N": 14.007, "O": 15.999, "F": 18.998,
    "Si": 28.085, "P": 30.974, "S": 32.06, "Cl": 35.45, "Se": 78.971, "Br": 79.904, "I": 126.904,
}
_DEFAULT_VALENCE: Dict[str, Tuple[int, ...]] = {
    "B": (3,), "C": (4,), "N": (3, 5), "O": (2,), "F": (1,),
    "Si": (4,), "P": (3, 5), "S": (2, 4, 6), "Cl": (1,), "Se": (2, 4, 6), "Br": (1,), "I": (1,),
}
_TWO_LETTER_ORGANIC = {"Br", "Cl"}
_ONE_LETTER_ORGANIC = {"B", "C", "N", "O", "P", "S", "F", "I"}
_AROMATIC_ORGANIC = {"b": "B", "c": "C", "n": "N", "o": "O", "p": "P", "s": "S"}


@dataclass(frozen=True)
class AtomNode:
    element: str
    aromatic: bool
    charge: int
    explicit_h: Optional[int]


@dataclass
class SmilesGraph:
    atoms: List[AtomNode]
    adj: List[List[Tuple[int, int]]]   # neighbor index, bond_code (1=single, 2=double, 3=triple, 4=aromatic)
    in_ring: List[bool]
    total_h: List[int]
    heavy_atoms: int
    mw: float
    logp: float
    ring_closures: int


def _parse_bracket(content: str) -> Optional[AtomNode]:
    """Parse `[13C@@H2+]` or `[O-]` or `[se]` into an AtomNode; returns None for pure hydrogen `[H]`/`[2H]`."""
    idx = 0
    n = len(content)
    while idx < n and content[idx].isdigit():
        idx += 1
    if idx >= n:
        return None
    aromatic = False
    if content[idx].islower():
        if idx + 1 < n and content[idx:idx + 2] in ("se", "as"):
            el = content[idx:idx + 2].capitalize()
            idx += 2
        else:
            el = content[idx].upper()
            idx += 1
        aromatic = True
    else:
        if idx + 1 < n and content[idx].isupper() and content[idx + 1].islower():
            el = content[idx:idx + 2]
            idx += 2
        else:
            el = content[idx]
            idx += 1
    if el in ("H", "D", "T"):
        return AtomNode(element="H", aromatic=False, charge=0, explicit_h=0)
    explicit_h = 0
    charge = 0
    while idx < n:
        ch = content[idx]
        if ch == "@":
            idx += 1
        elif ch == "H":
            idx += 1
            h_digits = ""
            while idx < n and content[idx].isdigit():
                h_digits += content[idx]
                idx += 1
            explicit_h += int(h_digits) if h_digits else 1
        elif ch in ("+", "-"):
            sign = 1 if ch == "+" else -1
            idx += 1
            if idx < n and content[idx] == ch:
                cnt = 2
                idx += 1
                while idx < n and content[idx] == ch:
                    cnt += 1
                    idx += 1
                charge += sign * cnt
            else:
                c_digits = ""
                while idx < n and content[idx].isdigit():
                    c_digits += content[idx]
                    idx += 1
                charge += sign * (int(c_digits) if c_digits else 1)
        else:
            idx += 1
    return AtomNode(element=el, aromatic=aromatic, charge=charge, explicit_h=explicit_h)


def _parse_single_fragment(frag: str) -> Optional[SmilesGraph]:
    atoms: List[AtomNode] = []
    adj: List[List[Tuple[int, int]]] = []
    extra_h: List[int] = []
    stack: List[int] = []
    rings: Dict[int, Tuple[int, Optional[int]]] = {}
    prev: Optional[int] = None
    pending_bond: Optional[int] = None
    ring_closures = 0

    i = 0
    n = len(frag)
    while i < n:
        ch = frag[i]
        if ch == "(":
            if prev is not None:
                stack.append(prev)
            i += 1
            continue
        if ch == ")":
            if stack:
                prev = stack.pop()
            pending_bond = None
            i += 1
            continue
        if ch in "-=#:":
            pending_bond = {"-": 1, "=": 2, "#": 3, ":": 4}[ch]
            i += 1
            continue
        if ch in "/\\":
            pending_bond = pending_bond or 1
            i += 1
            continue
        if ch.isdigit() or ch == "%":
            if ch == "%":
                if i + 2 >= n or not frag[i + 1:i + 3].isdigit():
                    return None
                rnum = int(frag[i + 1:i + 3])
                i += 3
            else:
                rnum = int(ch)
                i += 1
            if prev is None:
                return None
            if rnum in rings:
                other, r_bond = rings.pop(rnum)
                bcode = pending_bond or r_bond
                if bcode is None:
                    bcode = 4 if (atoms[prev].aromatic and atoms[other].aromatic) else 1
                if other != prev and all(nb != other for nb, _ in adj[prev]):
                    adj[prev].append((other, bcode))
                    adj[other].append((prev, bcode))
                    ring_closures += 1
            else:
                rings[rnum] = (prev, pending_bond)
            pending_bond = None
            continue

        node: Optional[AtomNode] = None
        if ch == "[":
            end = frag.find("]", i + 1)
            if end < 0:
                return None
            node = _parse_bracket(frag[i + 1:end])
            i = end + 1
        elif i + 1 < n and frag[i:i + 2] in _TWO_LETTER_ORGANIC:
            node = AtomNode(element=frag[i:i + 2], aromatic=False, charge=0, explicit_h=None)
            i += 2
        elif ch in _ONE_LETTER_ORGANIC:
            node = AtomNode(element=ch, aromatic=False, charge=0, explicit_h=None)
            i += 1
        elif ch in _AROMATIC_ORGANIC:
            node = AtomNode(element=_AROMATIC_ORGANIC[ch], aromatic=True, charge=0, explicit_h=None)
            i += 1
        elif ch == "*":
            node = AtomNode(element="*", aromatic=False, charge=0, explicit_h=0)
            i += 1
        else:
            return None

        if node is None:
            return None
        if node.element == "H":
            if prev is not None:
                extra_h[prev] += 1
            pending_bond = None
            continue

        cur = len(atoms)
        atoms.append(node)
        adj.append([])
        extra_h.append(0)
        if prev is not None:
            bcode = pending_bond
            if bcode is None:
                bcode = 4 if (atoms[prev].aromatic and node.aromatic) else 1
            adj[prev].append((cur, bcode))
            adj[cur].append((prev, bcode))
        prev = cur
        pending_bond = None

    if not atoms or rings:
        return None

    # Mark atoms belonging to any cycle via iterative leaf-peeling on the undirected graph
    deg = [len(nbs) for nbs in adj]
    queue = [idx for idx, d in enumerate(deg) if d <= 1]
    peeled = [False] * len(atoms)
    while queue:
        u = queue.pop()
        if peeled[u]:
            continue
        peeled[u] = True
        for v, _ in adj[u]:
            if not peeled[v]:
                deg[v] -= 1
                if deg[v] == 1:
                    queue.append(v)
    in_ring = [not p for p in peeled]

    total_h: List[int] = []
    for idx, atom in enumerate(atoms):
        if atom.explicit_h is not None:
            total_h.append(atom.explicit_h + extra_h[idx])
            continue
        bond_sum = 0.0
        for _, bcode in adj[idx]:
            bond_sum += 1.5 if bcode == 4 else float(bcode)
        if atom.aromatic and atom.element == "N" and len(adj[idx]) == 2 and bond_sum <= 3.0:
            # Pyridine-like unprotonated aromatic `n` (explicit `[nH]` handles pyrrole)
            total_h.append(extra_h[idx])
            continue
        valences = _DEFAULT_VALENCE.get(atom.element)
        if not valences:
            total_h.append(extra_h[idx])
            continue
        eff_bonds = int(round(bond_sum))
        target_v = next((v for v in valences if v >= eff_bonds - atom.charge), valences[-1])
        h_cnt = max(0, target_v - eff_bonds + atom.charge) + extra_h[idx]
        total_h.append(h_cnt)

    mw = 0.0
    for idx, atom in enumerate(atoms):
        mw += _ATOMIC_WEIGHTS.get(atom.element, 12.0) + total_h[idx] * _ATOMIC_WEIGHTS["H"]

    logp = _estimate_crippen_logp(atoms, adj, total_h)
    return SmilesGraph(
        atoms=atoms,
        adj=adj,
        in_ring=in_ring,
        total_h=total_h,
        heavy_atoms=len(atoms),
        mw=round(mw, 2),
        logp=round(logp, 2),
        ring_closures=ring_closures,
    )


def _estimate_crippen_logp(atoms: List[AtomNode], adj: List[List[Tuple[int, int]]], total_h: List[int]) -> float:
    """Wildman-Crippen-inspired atomic fragment logP contribution sum (calibrated on drug-like organic chemotypes)."""
    score = 0.0
    for idx, atom in enumerate(atoms):
        el = atom.element
        h = total_h[idx]
        nbs = adj[idx]
        has_hetero_nb = any(atoms[nb].element not in ("C", "*") for nb, _ in nbs)
        has_double_hetero = any(b == 2 and atoms[nb].element in ("O", "N", "S") for nb, b in nbs)
        if el == "C":
            if atom.aromatic:
                score += 0.158 if not has_hetero_nb else 0.045
                score += 0.123 * h
            elif has_double_hetero:
                score += -0.20
            elif has_hetero_nb:
                score += -0.04 + 0.12 * h
            else:
                score += 0.144 + 0.123 * h
        elif el == "N":
            if atom.charge > 0:
                score += -1.05
            elif atom.aromatic:
                score += -0.49 if h == 0 else -0.15
            else:
                score += -0.70 if h > 0 else -0.32
        elif el == "O":
            if atom.charge < 0:
                score += -1.25
            elif h > 0:
                score += -0.35
            elif any(b == 2 for _, b in nbs):
                score += -0.33
            else:
                score += -0.14
        elif el == "F":
            score += 0.42
        elif el == "Cl":
            score += 0.69
        elif el == "Br":
            score += 0.85
        elif el == "I":
            score += 1.09
        elif el == "S":
            ox = sum(1 for nb, b in nbs if atoms[nb].element == "O" and b == 2)
            score += -0.65 if ox >= 1 else 0.45
        elif el == "P":
            score += -0.25
        elif el == "B":
            score += -0.15
    return score


def parse_smiles_graph(smiles: Optional[str]) -> Optional[SmilesGraph]:
    """Parse a SMILES string (selecting the largest heavy-atom fragment for salts/mixtures)."""
    if not smiles or not isinstance(smiles, str):
        return None
    token = smiles.strip().split()[0] if smiles.strip() else ""
    if not token:
        return None
    best: Optional[SmilesGraph] = None
    for part in token.split("."):
        if not part:
            continue
        g = _parse_single_fragment(part)
        if g is not None and (best is None or g.heavy_atoms > best.heavy_atoms):
            best = g
    return best


def _hash64(payload: str) -> int:
    return int.from_bytes(hashlib.blake2b(payload.encode("utf-8"), digest_size=8).digest(), "little")


def circular_fp(smiles: Optional[str], radius: int = 2, n_bits: int = 2048) -> Optional[Set[int]]:
    """Graph-isomorphism-invariant circular neighborhood fingerprint (Morgan/ECFP4-style, pure Python)."""
    g = parse_smiles_graph(smiles)
    if g is None or g.heavy_atoms == 0:
        return None
    n = g.heavy_atoms
    cur_ids: List[int] = []
    bits: Set[int] = set()
    for i, atom in enumerate(g.atoms):
        inv = f"0:{atom.element}:{len(g.adj[i])}:{int(atom.aromatic)}:{atom.charge}:{int(g.in_ring[i])}:{g.total_h[i]}"
        h = _hash64(inv)
        cur_ids.append(h)
        bits.add(h % n_bits)

    for r in range(1, radius + 1):
        next_ids: List[int] = []
        for i in range(n):
            nbr_sig = sorted((bcode, cur_ids[nb]) for nb, bcode in g.adj[i])
            env = f"{r}:{cur_ids[i]}:" + ",".join(f"{b}:{nid}" for b, nid in nbr_sig)
            h = _hash64(env)
            next_ids.append(h)
            bits.add(h % n_bits)
        cur_ids = next_ids
    return bits


def tanimoto(fp_a: Set[int], fp_b: Set[int]) -> float:
    """Exact Tanimoto (Jaccard) similarity in [0.0, 1.0]."""
    if not fp_a and not fp_b:
        return 1.0
    union = len(fp_a | fp_b)
    return (len(fp_a & fp_b) / union) if union else 0.0


def cluster_chemotypes(
    ranked_items: Sequence[Tuple[str, Optional[str]]],
    cutoff: float = DEFAULT_TANIMOTO_CUTOFF,
) -> Dict[str, Dict[str, Any]]:
    """Leader-follower sphere-exclusion clustering in rank order.

    Rank 1 seeds Cluster 1 (`is_rep=True`); each subsequent molecule joins the most similar existing cluster
    centroid with Tanimoto >= `cutoff`, or starts a new chemotype cluster (`is_rep=True`).
    """
    leaders: List[Tuple[int, str, Set[int]]] = []   # (cluster_id, rep_ligand, fp)
    members_by_cluster: Dict[int, List[str]] = {}
    raw_assignments: Dict[str, Tuple[int, bool, str, float]] = {}

    for ligand, smiles in ranked_items:
        fp = circular_fp(smiles)
        if fp is None:
            continue
        best_cid: Optional[int] = None
        best_rep = ligand
        best_sim = 0.0
        for cid, rep_lig, rep_fp in leaders:
            sim = tanimoto(fp, rep_fp)
            if sim >= cutoff and sim > best_sim:
                best_cid = cid
                best_rep = rep_lig
                best_sim = sim
        if best_cid is None:
            cid = len(leaders) + 1
            leaders.append((cid, ligand, fp))
            members_by_cluster[cid] = [ligand]
            raw_assignments[ligand] = (cid, True, ligand, 1.0)
        else:
            members_by_cluster[best_cid].append(ligand)
            raw_assignments[ligand] = (best_cid, False, best_rep, round(best_sim, 3))

    out: Dict[str, Dict[str, Any]] = {}
    for ligand, (cid, is_rep, rep_lig, sim) in raw_assignments.items():
        out[ligand] = {
            "cluster_id": cid,
            "cluster_size": len(members_by_cluster[cid]),
            "is_rep": is_rep,
            "representative": rep_lig,
            "similarity_to_rep": sim,
            "cutoff_tanimoto": cutoff,
        }
    return out


def compute_efficiencies(
    score: Optional[float],
    unit: Optional[str],
    heavy_atoms: Optional[int],
    logp: Optional[float] = None,
) -> Tuple[Optional[Tuple[float, str]], Optional[Tuple[float, str]]]:
    """Return `((le_value, le_basis), (lle_value, lle_basis))` when physically well-defined, else `(None, None)`.

    - For `kcal/mol` engines with negative binding free energy (`Delta G < 0`):
      `LE = -Delta G / N_heavy` (kcal/(mol*atom)) and `LLE = (-Delta G / 1.3643) - logP`.
    - For `pKd` / `pK` engines with positive predicted affinity (`pKd > 0`):
      `LE = (1.3643 * pKd) / N_heavy` (kcal/(mol*atom)) and `LLE = pKd - logP`.
    """
    if score is None or not isinstance(score, (int, float)) or isinstance(score, bool) or not math.isfinite(score):
        return None, None
    if not heavy_atoms or heavy_atoms <= 0:
        return None, None

    le_pair: Optional[Tuple[float, str]] = None
    lle_pair: Optional[Tuple[float, str]] = None

    if unit == "kcal/mol" and score < 0.0:
        le_val = round(-float(score) / float(heavy_atoms), 3)
        le_pair = (le_val, "derived:-score/heavy_atoms")
        if logp is not None and isinstance(logp, (int, float)) and math.isfinite(logp):
            pkd_eq = -float(score) / RT_LN10_298K
            lle_pair = (round(pkd_eq - float(logp), 2), "derived:pKd_equiv-logP")
    elif unit in ("pKd", "pK") and score > 0.0:
        le_val = round((float(score) * RT_LN10_298K) / float(heavy_atoms), 3)
        le_pair = (le_val, "derived:RTln10*pKd/heavy_atoms")
        if logp is not None and isinstance(logp, (int, float)) and math.isfinite(logp):
            lle_pair = (round(float(score) - float(logp), 2), "derived:pKd-logP")

    return le_pair, lle_pair


def _edge_in_ring(adj: List[List[Tuple[int, int]]], u: int, v: int) -> bool:
    """True iff undirected edge (u, v) belongs to at least one cycle (handles biaryls where both endpoints are in rings)."""
    visited = {u}
    stack = [u]
    while stack:
        cur = stack.pop()
        for nb, _ in adj[cur]:
            if (cur == u and nb == v) or (cur == v and nb == u):
                continue
            if nb == v:
                return True
            if nb not in visited:
                visited.add(nb)
                stack.append(nb)
    return False


def _in_three_membered_ring(adj: List[List[Tuple[int, int]]], u: int) -> bool:
    nbs = [nb for nb, _ in adj[u]]
    for idx_a in range(len(nbs)):
        a = nbs[idx_a]
        a_nbs = {nb for nb, _ in adj[a]}
        for idx_b in range(idx_a + 1, len(nbs)):
            if nbs[idx_b] in a_nbs:
                return True
    return False


def _estimate_ertl_tpsa(g: SmilesGraph) -> float:
    """Topological Polar Surface Area (Å²) following Ertl, Rohde & Selzer (J. Med. Chem. 2000, 43, 3714; N & O atoms)."""
    tpsa = 0.0
    for idx, atom in enumerate(g.atoms):
        el = atom.element
        h = g.total_h[idx]
        nbs = g.adj[idx]
        if el == "N":
            if atom.charge > 0:
                if h >= 3:
                    tpsa += 27.64
                elif h == 2:
                    tpsa += 25.59
                elif h == 1:
                    tpsa += 13.97 if atom.aromatic else 16.61
                else:
                    if atom.aromatic:
                        tpsa += 3.88
                    elif any(b == 2 for _, b in nbs):
                        tpsa += 4.36
            elif atom.aromatic:
                tpsa += 15.79 if h >= 1 else 12.89
            elif any(b == 3 for _, b in nbs):
                tpsa += 23.79
            elif any(b == 2 for _, b in nbs):
                tpsa += 23.85 if h >= 1 else 12.36
            else:
                if h >= 2:
                    tpsa += 26.02
                elif h == 1:
                    tpsa += 16.61 if _in_three_membered_ring(g.adj, idx) else 12.03
                else:
                    tpsa += 4.93 if _in_three_membered_ring(g.adj, idx) else 3.24
        elif el == "O":
            if atom.charge < 0:
                tpsa += 23.06
            elif atom.aromatic:
                tpsa += 13.14
            elif h >= 1:
                tpsa += 20.23
            elif any(b == 2 for _, b in nbs):
                tpsa += 17.07
            else:
                tpsa += 12.53 if _in_three_membered_ring(g.adj, idx) else 9.23
    return round(tpsa, 2)


def _is_carbonyl_like_c(g: SmilesGraph, idx: int) -> bool:
    if g.atoms[idx].element != "C" or g.atoms[idx].aromatic:
        return False
    return any(b == 2 and g.atoms[nb].element in ("O", "S") for nb, b in g.adj[idx])


def _count_rotatable_bonds(g: SmilesGraph) -> int:
    """Count strict rotatable bonds: non-ring single bonds between non-terminal heavy atoms, excluding amide C(=O)-N."""
    rot = 0
    for u in range(g.heavy_atoms):
        if len(g.adj[u]) <= 1:
            continue
        for v, bcode in g.adj[u]:
            if v <= u or bcode not in (1, 4) or len(g.adj[v]) <= 1:
                continue
            if _edge_in_ring(g.adj, u, v):
                continue
            # Exclude secondary/tertiary amide and thioamide C(=O/S)-N bonds
            if (_is_carbonyl_like_c(g, u) and g.atoms[v].element == "N" and not g.atoms[v].aromatic) or (
                _is_carbonyl_like_c(g, v) and g.atoms[u].element == "N" and not g.atoms[u].aromatic
            ):
                continue
            rot += 1
    return rot


def _count_aromatic_rings(g: SmilesGraph) -> int:
    """Euler cyclomatic number E - V + C on the aromatic subgraph."""
    arom_nodes = [i for i, a in enumerate(g.atoms) if a.aromatic]
    if not arom_nodes:
        return 0
    arom_set = set(arom_nodes)
    visited: Set[int] = set()
    rings = 0
    for start in arom_nodes:
        if start in visited:
            continue
        comp: List[int] = []
        stack = [start]
        visited.add(start)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for nb, bcode in g.adj[cur]:
                if nb in arom_set and bcode in (1, 2, 4) and _edge_in_ring(g.adj, cur, nb):
                    if nb not in visited:
                        visited.add(nb)
                        stack.append(nb)
        edge_cnt = 0
        comp_set = set(comp)
        for u in comp:
            for nb, bcode in g.adj[u]:
                if nb > u and nb in comp_set and bcode in (1, 2, 4) and _edge_in_ring(g.adj, u, nb):
                    edge_cnt += 1
        rings += max(0, edge_cnt - len(comp) + 1)
    return rings


def _detect_structural_motifs(g: SmilesGraph) -> List[Dict[str, str]]:
    """Identify non-blocking medicinal chemistry motifs (warheads, redox centres, reactive groups).

    Never filters, penalizes, or blocks molecules: many approved therapeutics (e.g. nitroheterocyclic antiparasitics,
    targeted covalent kinase inhibitors, beta-lactams) intentionally carry reactive or redox-active functional groups.
    """
    seen: Set[str] = set()
    motifs: List[Dict[str, str]] = []

    def add(motif_id: str, category: str) -> None:
        if motif_id not in seen:
            seen.add(motif_id)
            motifs.append({"id": motif_id, "category": category})

    for idx, atom in enumerate(g.atoms):
        el = atom.element
        nbs = g.adj[idx]
        # 1. Nitroheterocycle / nitroaromatic: N bonded to aromatic atom and two oxygens (=O and [O-]/=O)
        if el == "N":
            o_nbs = [nb for nb, b in nbs if g.atoms[nb].element == "O" and (b == 2 or g.atoms[nb].charge < 0)]
            has_arom_c = any(g.atoms[nb].aromatic for nb, _ in nbs)
            if len(o_nbs) >= 2 and has_arom_c:
                add("nitro_aromatic", "warhead_or_redox")
            # Hydrazine / hydrazide N-N single bond outside rings
            for nb, b in nbs:
                if nb > idx and b == 1 and g.atoms[nb].element == "N" and not _edge_in_ring(g.adj, idx, nb):
                    add("hydrazine", "reactivity")

        # 2. Aldehyde: non-ring C(=O)H attached only to C/H
        if el == "C" and not atom.aromatic and g.total_h[idx] >= 1:
            has_dbl_o = any(b == 2 and g.atoms[nb].element == "O" and g.atoms[nb].charge == 0 for nb, b in nbs)
            other_hetero = any(
                g.atoms[nb].element not in ("C", "*") and not (b == 2 and g.atoms[nb].element == "O")
                for nb, b in nbs
            )
            if has_dbl_o and not other_hetero:
                add("aldehyde", "reactivity")

        # 3. Acyl halide or sulfonyl halide: C(=O)-X or S(=O)(=O)-X
        if el in ("C", "S") and not atom.aromatic:
            dbl_o = sum(1 for nb, b in nbs if b == 2 and g.atoms[nb].element == "O")
            has_halide = any(b == 1 and g.atoms[nb].element in ("F", "Cl", "Br", "I") for nb, b in nbs)
            if has_halide and ((el == "C" and dbl_o >= 1) or (el == "S" and dbl_o >= 2)):
                add("acyl_or_sulfonyl_halide", "reactivity")

        # 4. Epoxide or aziridine: 3-membered ring O or N
        if el in ("O", "N") and not atom.aromatic and _in_three_membered_ring(g.adj, idx):
            add("epoxide_or_aziridine", "warhead_or_redox")

        # 5. Non-ring disulfide S-S
        if el == "S" and not atom.aromatic:
            for nb, b in nbs:
                if nb > idx and b == 1 and g.atoms[nb].element == "S" and not _edge_in_ring(g.adj, idx, nb):
                    add("disulfide", "reactivity")

        # 6. Michael acceptor: non-aromatic C=C conjugated to C(=O), C#N, or S(=O)2
        if el == "C" and not atom.aromatic:
            for nb, b in nbs:
                if nb > idx and b == 2 and g.atoms[nb].element == "C" and not g.atoms[nb].aromatic:
                    if _edge_in_ring(g.adj, idx, nb):
                        # Only flag cyclic enones if conjugated to two carbonyls (quinone-like) or exocyclic
                        pass
                    ewg = False
                    for end_atom in (idx, nb):
                        for c_nb, cb in g.adj[end_atom]:
                            if c_nb in (idx, nb) or cb != 1:
                                continue
                            c_el = g.atoms[c_nb].element
                            if c_el == "C" and _is_carbonyl_like_c(g, c_nb):
                                ewg = True
                            elif c_el == "C" and any(b3 == 3 and g.atoms[n3].element == "N" for n3, b3 in g.adj[c_nb]):
                                ewg = True
                            elif c_el == "S" and sum(1 for ns, bs in g.adj[c_nb] if bs == 2 and g.atoms[ns].element == "O") >= 2:
                                ewg = True
                    if ewg and not _edge_in_ring(g.adj, idx, nb):
                        add("michael_acceptor", "warhead_or_redox")

    return motifs


def _bell_desirability(x: float, low: float, opt_low: float, opt_high: float, high: float, floor: float = 0.05) -> float:
    """Smooth piecewise-sigmoidal desirability in [floor, 1.0] for QED-inspired multiparameter scoring."""
    if opt_low <= x <= opt_high:
        return 1.0
    if x < opt_low:
        width = max(1e-6, opt_low - low)
        z = (opt_low - x) / width
        return max(floor, math.exp(-0.7 * z * z))
    width = max(1e-6, high - opt_high)
    z = (x - opt_high) / width
    return max(floor, math.exp(-0.7 * z * z))


def medchem_profile(smiles: Optional[str]) -> Optional[Dict[str, Any]]:
    """Compute pure-Python multiparameter medicinal chemistry profile and non-blocking structural motifs from SMILES."""
    g = parse_smiles_graph(smiles)
    if g is None or g.heavy_atoms == 0:
        return None

    hbd = sum(1 for idx, a in enumerate(g.atoms) if a.element in ("N", "O") and g.total_h[idx] >= 1)
    hba = sum(
        1
        for idx, a in enumerate(g.atoms)
        if a.element == "O"
        or (a.element == "N" and not (a.charge > 0 or (a.aromatic and g.total_h[idx] > 0)))
    )
    tpsa = _estimate_ertl_tpsa(g)
    rot_bonds = _count_rotatable_bonds(g)
    arom_rings = _count_aromatic_rings(g)
    carbons = [idx for idx, a in enumerate(g.atoms) if a.element == "C"]
    sp3_carbons = sum(
        1
        for idx in carbons
        if not g.atoms[idx].aromatic and all(b == 1 for _, b in g.adj[idx])
    )
    fsp3 = round(sp3_carbons / len(carbons), 3) if carbons else 0.0

    lipinski_checks = (
        g.mw <= 500.0,
        g.logp <= 5.0,
        hbd <= 5,
        hba <= 10,
    )
    lipinski_passes = sum(1 for ok in lipinski_checks if ok)
    veber_ok = bool(tpsa <= 140.0 and rot_bonds <= 10)
    alerts = _detect_structural_motifs(g)

    # Bickerton-inspired weighted geometric mean desirability (QED estimate in [0, 1])
    d_terms = [
        (0.66, _bell_desirability(g.mw, 160.0, 250.0, 410.0, 560.0)),
        (0.46, _bell_desirability(g.logp, -0.5, 1.0, 3.6, 5.5)),
        (0.05, _bell_desirability(float(hba), 0.0, 2.0, 7.0, 11.0)),
        (0.61, _bell_desirability(float(hbd), 0.0, 0.0, 2.0, 5.0)),
        (0.06, _bell_desirability(tpsa, 15.0, 40.0, 105.0, 155.0)),
        (0.65, _bell_desirability(float(rot_bonds), 0.0, 1.0, 6.0, 11.0)),
        (0.48, _bell_desirability(float(arom_rings), 0.0, 1.0, 3.0, 5.0)),
        (0.95, 1.0 if len(alerts) == 0 else (0.55 if len(alerts) == 1 else 0.30)),
    ]
    w_sum = sum(w for w, _ in d_terms)
    qed_est = round(math.exp(sum(w * math.log(max(1e-6, d)) for w, d in d_terms) / w_sum), 3)

    return {
        "heavy_atoms": g.heavy_atoms,
        "mw": g.mw,
        "logp": g.logp,
        "tpsa": tpsa,
        "hbd": hbd,
        "hba": hba,
        "rotatable_bonds": rot_bonds,
        "aromatic_rings": arom_rings,
        "fsp3": fsp3,
        "lipinski_passes": lipinski_passes,
        "veber_ok": veber_ok,
        "qed_estimate": qed_est,
        "alerts": alerts,
    }


def sar_neighbors(
    target_ligand: str,
    target_smiles: Optional[str],
    target_score: Optional[float],
    candidates: Sequence[Dict[str, Any]],
    *,
    unit: Optional[str] = "kcal/mol",
    direction: Optional[str] = "lower_better",
    top_k: int = 5,
    min_tanimoto: float = 0.25,
) -> List[Dict[str, Any]]:
    """Find nearest structural analogs in the screen and compute SALI score-cliff indices (Guha & Van Drie 2008).

    `SALI = |score_neighbor - score_target| / (1 - min(Tanimoto, 0.99))` highlights pairs where a small chemical edit
    causes a disproportionately large shift in predicted affinity (`is_cliff=True`).
    """
    target_fp = circular_fp(target_smiles)
    if target_fp is None:
        return []

    target_ok = (
        target_score is not None
        and isinstance(target_score, (int, float))
        and not isinstance(target_score, bool)
        and math.isfinite(target_score)
    )
    energy_like = unit in ("kcal/mol", "pKd", "pK", "log10 IC50 (µM)")
    cliff_sali_threshold = 2.5 if energy_like else 0.6

    neighbors: List[Dict[str, Any]] = []
    for cand in candidates:
        name = cand.get("ligand")
        if not name or name == target_ligand:
            continue
        fp = circular_fp(cand.get("smiles"))
        if fp is None:
            continue
        sim = tanimoto(target_fp, fp)
        if sim < min_tanimoto:
            continue
        c_score = cand.get("score")
        c_ok = (
            c_score is not None
            and isinstance(c_score, (int, float))
            and not isinstance(c_score, bool)
            and math.isfinite(c_score)
        )
        delta_val: Optional[float] = None
        sali_val: Optional[float] = None
        favorable: Optional[bool] = None
        is_cliff = False
        if target_ok and c_ok:
            delta_val = round(float(c_score) - float(target_score), 3)
            denom = 1.0 - min(sim, 0.99)
            sali_val = round(abs(delta_val) / denom, 2)
            if direction == "higher_better":
                favorable = delta_val > 0.0
            else:
                favorable = delta_val < 0.0
            is_cliff = bool(sim >= 0.50 and sali_val >= cliff_sali_threshold and abs(delta_val) > 0.0)

        neighbors.append({
            "ligand": name,
            "rank": cand.get("rank"),
            "tanimoto": round(sim, 3),
            "score": round(float(c_score), 4) if c_ok else None,
            "delta_score": delta_val,
            "sali": sali_val,
            "favorable_vs_current": favorable,
            "is_cliff": is_cliff,
        })

    neighbors.sort(
        key=lambda item: (
            -item["tanimoto"],
            -(item["sali"] if item["sali"] is not None else -1.0),
            item["rank"] if item["rank"] is not None else 10**9,
            item["ligand"],
        )
    )
    return neighbors[: max(1, top_k)]

