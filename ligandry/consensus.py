"""Cross-engine score normalisation and weighted consensus ranking.

Presets reproduce published or existing workflows. Score direction is part of each term because
engines disagree: Vina/AutoDock kcal/mol and Boltz-2 log10(IC50) are lower-is-better, while
DynamicBind pKd, GNINA CNNaffinity and LDDT are higher-is-better.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Iterable, List, Optional, Sequence


@dataclass(frozen=True)
class Term:
    source: str                    # "<engine>.<field>", field "score" or a key in Result.extras
    weight: float
    higher_better: bool = False


PRESETS: Dict[str, List[Term]] = {
    # DynamicBind's `affinity` is a predicted pKd (higher = stronger binder) and LDDT is a pose
    # confidence (higher = better), so both are higher-is-better. Equal weights as in DBSA.
    "dbsa": [Term("dynamicbind.score", 0.5, higher_better=True),
             Term("dynamicbind.lddt", 0.5, higher_better=True)],
    # Exact reproduction of the original DBSA script, which computed 1 - minmax(affinity) and
    # therefore ranked the *weakest* predicted binders first. Kept only to reproduce old results.
    "dbsa-legacy": [Term("dynamicbind.score", 0.5, higher_better=False),
                    Term("dynamicbind.lddt", 0.5, higher_better=True)],
    "vina+cnn": [Term("gnina.score", 0.4, higher_better=False),
                 Term("gnina.cnn_affinity", 0.6, higher_better=True)],
}


def minmax(values: Sequence[float], higher_better: bool) -> List[float]:
    """Scale to [0, 1] where 1 is best. Constant input maps to 0.5 to avoid bias."""
    lo, hi = min(values), max(values)
    if hi == lo:
        return [0.5] * len(values)
    scaled = [(v - lo) / (hi - lo) for v in values]
    return scaled if higher_better else [1.0 - s for s in scaled]


def rank_normalize(values: Sequence[float], higher_better: bool) -> List[float]:
    """Rank-based alternative that is robust to outliers (1 = best, 0 = worst)."""
    n = len(values)
    if n == 1:
        return [0.5]
    order = sorted(range(n), key=lambda i: values[i], reverse=higher_better)
    out = [0.0] * n
    for rank, i in enumerate(order):
        out[i] = 1.0 - rank / (n - 1)
    return out


def combine(table: Dict[str, Dict[str, Optional[float]]], terms: Iterable[Term],
            method: str = "minmax") -> List[dict]:
    """table: ligand -> {"<engine>.<field>": value}. Returns ligands ranked best-first.

    Ligands missing any term are excluded (a partial score would bias the ranking) and
    reported with ``complete=False`` at the end of the list.
    """
    terms = list(terms)
    norm = minmax if method == "minmax" else rank_normalize
    complete = [lig for lig, row in table.items() if all(row.get(t.source) is not None for t in terms)]
    incomplete = [lig for lig in table if lig not in complete]
    total_w = sum(t.weight for t in terms) or 1.0
    scores = {lig: 0.0 for lig in complete}
    for t in terms:
        if not complete:
            break
        normed = norm([table[l][t.source] for l in complete], t.higher_better)
        for lig, n in zip(complete, normed):
            scores[lig] += t.weight / total_w * n
    ranked = [{"ligand": l, "combined_score": scores[l], "complete": True,
               **{t.source: table[l][t.source] for t in terms}}
              for l in sorted(complete, key=lambda l: scores[l], reverse=True)]
    ranked += [{"ligand": l, "combined_score": None, "complete": False} for l in incomplete]
    return ranked
