"""Cross-engine score normalisation and weighted consensus ranking.

Presets reproduce published or existing workflows. Score direction is part of each term because
engines disagree: Vina/AutoDock kcal/mol and Boltz-2 log10(IC50) are lower-is-better, while
DynamicBind pKd, GNINA CNNaffinity and LDDT are higher-is-better.

Preset ids are URL-safe (`vina_cnn`, `dbsa_legacy`); the ids the first API used (`vina+cnn`, `dbsa-legacy`) are
accepted as aliases. The catalogue of recipes with their formulas lives in `ligandry.engines.presets` (B6); this
module keeps the arithmetic and a fallback table so ranking works without it.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, Iterable, List, Optional, Sequence


@dataclass(frozen=True)
class Term:
    source: str                    # "<engine>.<field>", field "score" or a key in Result.extras
    weight: float
    higher_better: bool = False


PRESETS: Dict[str, List[Term]] = {
    # DynamicBind's `affinity` is a predicted pKd (higher = stronger binder) and LDDT is a pose
    # confidence (higher = better), so both are higher-is-better with equal weights.
    "dbsa": [Term("dynamicbind.score", 0.5, higher_better=True),
             Term("dynamicbind.lddt", 0.5, higher_better=True)],
    # Compatibility preset reproducing an inverted-affinity formula (1 - minmax(affinity)), which
    # ranked the *weakest* predicted binders first. Kept only under Compatibility for archival runs.
    "dbsa_legacy": [Term("dynamicbind.score", 0.5, higher_better=False),
                    Term("dynamicbind.lddt", 0.5, higher_better=True)],
    "vina_cnn": [Term("gnina.score", 0.4, higher_better=False),
                 Term("gnina.cnn_affinity", 0.6, higher_better=True)],
    "adg_gnina": [Term("autodock-gpu.score", 0.5, higher_better=False),
                  Term("gnina.cnn_affinity", 0.5, higher_better=True)],
    "boltz2_docking": [Term("boltz2.binder_probability", 0.5, higher_better=True),
                       Term("autodock-gpu.score", 0.5, higher_better=False)],
    "cofold_induced_fit": [Term("boltz2.binder_probability", 0.35, higher_better=True),
                           Term("dynamicbind.score", 0.35, higher_better=True),
                           Term("dynamicbind.lddt", 0.30, higher_better=True)],
    "tri_paradigm": [Term("autodock-gpu.score", 0.34, higher_better=False),
                     Term("gnina.cnn_affinity", 0.33, higher_better=True),
                     Term("boltz2.binder_probability", 0.33, higher_better=True)],
    # Ligand efficiency is -score / heavy atoms: higher is better, like in every table (`ResultsTable.score_table(derived=True)` holds the column).
    "efficiency_consensus": [Term("autodock-gpu.score", 0.4, higher_better=False),
                             Term("autodock-gpu.ligand_efficiency", 0.3, higher_better=True),
                             Term("gnina.cnn_affinity", 0.3, higher_better=True)],
}
LEGACY_IDS = {"vina+cnn": "vina_cnn", "dbsa-legacy": "dbsa_legacy"}
for _old, _new in LEGACY_IDS.items():
    PRESETS[_old] = PRESETS[_new]
COMPATIBILITY = {"dbsa_legacy": "DB-SCORE-DIR"}      # preset -> the notice that explains why it is hidden under Compatibility


def preset_id(name: str) -> Optional[str]:
    """The URL-safe id of a preset given either spelling; None when there is no such preset."""
    canonical = LEGACY_IDS.get(name, name)
    return canonical if canonical in PRESETS else None


def _catalogue_recipe(name: str):
    """The recipe of the engines' catalogue (`ligandry.engines.presets`) for an id in either spelling, or None."""
    canonical = preset_id(name)
    try:
        from .engines.presets import RECIPES
        for recipe in RECIPES:
            if recipe.id == canonical or recipe.legacy_id == name:
                return recipe
    except ImportError:                                             # the catalogue has not landed
        pass
    return None


def recipe_terms(name: str) -> Optional[List[Term]]:
    """The terms of a recipe by id, from the engines' catalogue when it is installed, else from the table above."""
    recipe = _catalogue_recipe(name)
    if recipe is not None:
        return list(recipe.terms)
    canonical = preset_id(name)
    return list(PRESETS[canonical]) if canonical else None


def recipe_method(name: str) -> str:
    """How a recipe normalises its terms before it weighs them (`minmax`, `rank` or `rrf`): the method its entry in the engines' catalogue
    declares (`cofold_induced_fit` and `tri_paradigm` mix scores without a common scale and say `rrf`), else `minmax`."""
    recipe = _catalogue_recipe(name)
    return recipe.method if recipe is not None else "minmax"


def describe_presets() -> List[Dict[str, object]]:
    """Recipes for `GET /api/consensus/presets`: URL-safe ids, formulas and the Compatibility marker (UX_SPEC 6.6)."""
    try:
        from .engines.presets import describe_recipes
        out = describe_recipes()
    except ImportError:
        out = []
        for pid, terms in PRESETS.items():
            if pid in LEGACY_IDS:
                continue
            out.append({"id": pid, "name": pid.replace("_", " "), "method": "minmax", "legacy": pid in COMPATIBILITY,
                        "legacy_id": next((k for k, v in LEGACY_IDS.items() if v == pid), None), "note": None,
                        "formula": " + ".join(f"{t.weight:g} × {'normalised ' if t.higher_better else '(1 − normalised '}{t.source}{'' if t.higher_better else ')'}" for t in terms),
                        "terms": [{"source": t.source, "weight": t.weight, "label": t.source, "unit": None,
                                   "direction": "higher_better" if t.higher_better else "lower_better"} for t in terms],
                        "engines": sorted({t.source.split(".")[0] for t in terms})})
    for item in out:
        item["compatibility"] = item.get("legacy", False) or item["id"] in COMPATIBILITY
        item["compatibility_notice"] = COMPATIBILITY.get(item["id"])
    return out


def _finite(val: Optional[float]) -> bool:
    return val is not None and isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def minmax(values: Sequence[float], higher_better: bool) -> List[float]:
    """Scale to [0, 1] where 1 is best. Constant input maps to 0.5 to avoid bias."""
    if not values:
        return []
    lo, hi = min(values), max(values)
    if hi == lo:
        return [0.5] * len(values)
    scaled = [(v - lo) / (hi - lo) for v in values]
    return scaled if higher_better else [1.0 - s for s in scaled]


def rank_normalize(values: Sequence[float], higher_better: bool) -> List[float]:
    """Rank-based alternative that is robust to outliers (1 = best, 0 = worst), with midranks for ties."""
    n = len(values)
    if n == 0:
        return []
    if n == 1:
        return [0.5]
    order = sorted(range(n), key=lambda i: values[i], reverse=higher_better)
    out = [0.0] * n
    i = 0
    while i < n:
        j = i
        while j + 1 < n and values[order[j + 1]] == values[order[i]]:
            j += 1
        avg_rank = (i + j) / 2.0
        score = 1.0 - avg_rank / (n - 1)
        for k in range(i, j + 1):
            out[order[k]] = score
        i = j + 1
    return out


def rrf_normalize(values: Sequence[float], higher_better: bool, k: int = 60) -> List[float]:
    """Reciprocal Rank Fusion (1 / (k + rank)) scaled to [0, 1] where 1 is best, with midranks for ties.

    Emphasizes top-ranked consensus hits across heterogeneous scoring paradigms while remaining
    invariant to score scale and robust to tail noise. Constant or single-element input maps to 0.5.
    """
    n = len(values)
    if n == 0:
        return []
    if n == 1 or min(values) == max(values):
        return [0.5] * n
    order = sorted(range(n), key=lambda i: values[i], reverse=higher_better)
    raw = [0.0] * n
    i = 0
    while i < n:
        j = i
        while j + 1 < n and values[order[j + 1]] == values[order[i]]:
            j += 1
        avg_rank_1based = 1.0 + (i + j) / 2.0
        rrf_val = 1.0 / (float(k) + avg_rank_1based)
        for m in range(i, j + 1):
            raw[order[m]] = rrf_val
        i = j + 1
    lo, hi = min(raw), max(raw)
    if hi == lo:
        return [0.5] * n
    return [(v - lo) / (hi - lo) for v in raw]


def _norm_fn(method: str):
    if method == "minmax":
        return minmax
    if method == "rrf":
        return rrf_normalize
    return rank_normalize


def pareto_optimal(table: Dict[str, Dict[str, Optional[float]]], terms: Iterable[Term]) -> List[str]:
    """Identify complete ligands on the multi-objective Pareto non-dominated front across active terms.

    A ligand A is dominated by B if B is at least as good on all active terms and strictly better on at least one.
    """
    terms_list = list(terms)
    active = [t for t in terms_list if t.weight > 0] or terms_list
    if not active:
        return []
    complete = [lig for lig, row in table.items() if all(_finite(row.get(t.source)) for t in terms_list)]
    front: List[str] = []
    for a in complete:
        row_a = table[a]
        dominated = False
        for b in complete:
            if a == b:
                continue
            row_b = table[b]
            all_at_least = True
            any_strictly_better = False
            for t in active:
                va = float(row_a[t.source])  # type: ignore[arg-type]
                vb = float(row_b[t.source])  # type: ignore[arg-type]
                if t.higher_better:
                    if vb < va:
                        all_at_least = False
                        break
                    if vb > va:
                        any_strictly_better = True
                else:
                    if vb > va:
                        all_at_least = False
                        break
                    if vb < va:
                        any_strictly_better = True
            if all_at_least and any_strictly_better:
                dominated = True
                break
        if not dominated:
            front.append(a)
    return front


def normalised_columns(table: Dict[str, Dict[str, Optional[float]]], terms: Iterable[Term],
                       method: str = "minmax") -> Dict[str, object]:
    """Per-term normalised values for the ligands that have every term (the browser's preview re-weights these).

    Returns {"ligands": [...], "columns": {source: [v, ...]}, "incomplete": [{"ligand", "missing": [sources]}]}.
    """
    terms = list(terms)
    norm = _norm_fn(method)
    complete = [lig for lig, row in table.items() if all(_finite(row.get(t.source)) for t in terms)]
    complete_set = set(complete)                              # once: a list lookup for every molecule made this quadratic
    incomplete = [{"ligand": lig, "missing": [t.source for t in terms if not _finite(row.get(t.source))]}
                  for lig, row in table.items() if lig not in complete_set]
    columns = {t.source: (norm([float(table[l][t.source]) for l in complete], t.higher_better) if complete else []) for t in terms}  # type: ignore[arg-type]
    return {"ligands": complete, "columns": columns, "incomplete": incomplete, "method": method,
            "pareto": pareto_optimal(table, terms)}


def combine(table: Dict[str, Dict[str, Optional[float]]], terms: Iterable[Term],
            method: str = "minmax", pareto: bool = True) -> List[dict]:
    """table: ligand -> {"<engine>.<field>": value}. Returns ligands ranked best-first.

    Ligands missing any term are excluded (a partial score would bias the ranking) and
    reported with ``complete=False`` at the end of the list. `pareto=False` skips the non-dominated
    front (each entry then has no `pareto` key): it costs up to the square of the number of molecules,
    and a ranking that only orders and scores them does not need it.
    """
    terms = list(terms)
    norm = _norm_fn(method)
    complete = [lig for lig, row in table.items() if all(_finite(row.get(t.source)) for t in terms)]
    complete_set = set(complete)
    incomplete = [lig for lig in table if lig not in complete_set]
    pareto_set = set(pareto_optimal(table, terms)) if pareto else set()
    total_w = sum(t.weight for t in terms) or 1.0
    scores = {lig: 0.0 for lig in complete}
    for t in terms:
        if not complete:
            break
        normed = norm([float(table[l][t.source]) for l in complete], t.higher_better)  # type: ignore[arg-type]
        for lig, n in zip(complete, normed):
            scores[lig] += t.weight / total_w * n
    ranked = [{"ligand": l, "combined_score": scores[l], "complete": True, **({"pareto": l in pareto_set} if pareto else {}),
               **{t.source: table[l][t.source] for t in terms}}
              for l in sorted(complete, key=lambda l: (-scores[l], l))]
    ranked += [{"ligand": l, "combined_score": None, "complete": False,
                "missing": [t.source for t in terms if not _finite(table[l].get(t.source))]} for l in incomplete]
    return ranked
