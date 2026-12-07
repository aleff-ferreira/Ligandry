"""Effort presets and measured rates per engine (UX_SPEC 4.4), expanded by free-bond bucket for AutoDock-GPU.

Preset ids are the contract's (`fast_triage`, `balanced`, `max_accuracy`, `custom`; API_CONTRACT 7.1); the first
planner's short names (`fast`, `max`) are accepted as aliases. Values and timings come from engine-params.md (31
drug-like molecules on the thesis protein) and carry their evidence: `estimate` means "measured on similar" on this
host; `unverified` means nobody ran that engine here, so no time is printed (L8).
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

PRESET_NAMES = {"fast_triage": "Fast triage", "balanced": "Balanced", "max_accuracy": "Max accuracy", "custom": "Custom"}
ALIASES = {"fast": "fast_triage", "max": "max_accuracy"}

# AutoDock-GPU: (upper free-bond bound inclusive, params, evidence); the last bucket has no upper bound. nrun above 15 bonds is [I].
#
# "Max accuracy" up to 8 free bonds runs to AutoStop, not to the ligand-based budget. That budget (about 245,000 evaluations for a
# molecule of 3 to 6 free bonds) ended every one of the 594 searches of the MMP-1 audit (25-26 Nov 2026) before AutoStop's test was
# met; with the budget off and 2.5 million evaluations as a ceiling 593 of 594 ended by AutoStop (median 0.58 million evaluations,
# 2 to 3 s per molecule on a laptop GPU), and 9% of the top poses moved by more than 2 Å. The other presets keep the budget on
# purpose and say so: a finished screen reports how many searches ended at a limit (runner.search_census).
CONVERGED_SEARCH = {"heuristics": False, "nev": 2_500_000}
# "Fast triage" caps every run at about 1,000,000 evaluations with the automatic budget on. The cap is `heurmax`, not `nev`: while the heuristics
# are on AutoDock-GPU computes the evaluation count itself and softly limits it by `--heurmax` (host/src/performdocking.cpp: num_of_energy_evals =
# ceil(heur_evals * heurmax / (heurmax + heur_evals))), so a `--nev` is overwritten and would leave the search uncapped. This table owns the
# values; engines/presets.py (the card) reads it.
FAST_TRIAGE_SEARCH = {"nrun": 10, "heurmax": 1_000_000, "lsit": 100}
# Fast triage was run on drug-like molecules only (up to 15 free bonds). From 16 free bonds nobody ran it, so those two bands are `unverified`
# like the other presets' (the time of a molecule that size comes from `ADG_SLOW_SECONDS` and says so), not `estimate`.
ADG_BUCKETS: Dict[str, List[Tuple[Optional[int], Dict[str, Any], str]]] = {
    "fast_triage": [(8, dict(FAST_TRIAGE_SEARCH), "estimate"),
                    (15, dict(FAST_TRIAGE_SEARCH), "estimate"),
                    (24, dict(FAST_TRIAGE_SEARCH), "unverified"),
                    (None, dict(FAST_TRIAGE_SEARCH), "unverified")],
    "balanced": [(8, {"nrun": 20}, "estimate"), (15, {"nrun": 50}, "estimate"),
                 (24, {"nrun": 100, "heurmax": 50_000_000}, "unverified"),
                 (None, {"nrun": 100, "heurmax": 50_000_000}, "unverified")],
    "max_accuracy": [(8, {"nrun": 100, "stopstd": 0.05, **CONVERGED_SEARCH}, "estimate"), (15, {"nrun": 200, "heurmax": 50_000_000}, "estimate"),
                     (24, {"nrun": 300, "heurmax": 50_000_000}, "unverified"),
                     (None, {"nrun": 300, "heurmax": 50_000_000}, "unverified")],
}
GNINA_PRESETS = {"fast_triage": {"exhaustiveness": 4, "num_modes": 3}, "balanced": {"exhaustiveness": 8, "num_modes": 9},
                 "max_accuracy": {"exhaustiveness": 64, "num_modes": 9}}
# CellGemma: how many sampled answers are averaged. A screen posted with a preset and no values must run what the card says the preset is
# (tests/test_cellgemma_engine.py keeps this equal to `ligandry.engines.presets`).
CELLGEMMA_PRESETS = {"balanced": {"n_samples": 1}, "max_accuracy": {"n_samples": 5}}
# seconds per molecule, measured on the thesis protein [N]: (low, high) and evidence
RATES: Dict[str, Dict[str, Tuple[float, float, str]]] = {
    "autodock-gpu": {"fast_triage": (0.3, 0.5, "estimate"), "balanced": (1.0, 2.0, "estimate"), "max_accuracy": (1.8, 3.0, "estimate"),
                     "custom": (1.0, 3.0, "estimate")},
    "gnina": {"fast_triage": (4.5, 6.5, "estimate"), "balanced": (8.5, 12.0, "estimate"), "max_accuracy": (11.0, 15.0, "estimate"),
              "custom": (5.0, 15.0, "estimate")},
}
BUCKET_LABELS = ["up to 8 free bonds", "9 to 15", "16 to 24", "25 or more"]
BUCKET_WARNINGS = [None, None, "ADG-TORS-QUALITY", "ADG-TORS-UNRELIABLE"]
# Seconds per AutoDock-GPU molecule (low, high) in the buckets from 16 free bonds up, by bucket index. From there the search is capped by its
# budget (it gets under half, then under 7 percent, of the evaluations it asks for) and the time is set by the molecule, not by the preset:
# one ligand at 20 runs on the thesis protein, wall-clock (engine-params.md 3.1.3), took 5.8 s at 16 free bonds and 21.7 s at 23 (60.1 s at
# 100 runs), 22 to 102 s at 27 to 39. The upper bucket is the range `ADG-TORS-UNRELIABLE` quotes to the person (plan.json, copy.FLAGS), so the
# estimate and the notice never disagree. Used only where the preset's own bucket is `unverified` in ADG_BUCKETS.
ADG_SLOW_SECONDS: Dict[int, Tuple[float, float]] = {2: (5.0, 60.0), 3: (20.0, 100.0)}
_EVIDENCE_ORDER = ("measured_here", "your_history", "engine_docs", "estimate", "unverified")       # strongest first (models.Evidence)


def _count(value: Any) -> Optional[int]:
    """A whole number for the bucket's summary columns; a value that is not one (a typed word, which the parameter check reports) is None."""
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def preset_id(value: Optional[str]) -> str:
    value = value or "balanced"
    value = ALIASES.get(value, value)
    return value if value in PRESET_NAMES else "custom"


def bucket_index(free_bonds: Optional[int]) -> int:
    if free_bonds is None:
        return 0
    for i, (upper, _, _) in enumerate(ADG_BUCKETS["balanced"]):
        if upper is None or free_bonds <= upper:
            return i
    return len(ADG_BUCKETS["balanced"]) - 1


def preset_values(engine_id: str, preset: str, free_bond_counts: Optional[List[int]] = None) -> Dict[str, Any]:
    """The values a preset stands for on this engine (the dominant free-bond bucket for AutoDock-GPU); {} for custom."""
    preset = preset_id(preset)
    if engine_id == "autodock-gpu" and preset in ADG_BUCKETS:
        rows = ADG_BUCKETS[preset]
        counts = [0] * len(rows)
        for n in free_bond_counts or []:
            counts[bucket_index(n)] += 1
        dominant = max(range(len(rows)), key=lambda i: counts[i]) if any(counts) else 0
        return dict(rows[dominant][1])
    if engine_id == "gnina" and preset in GNINA_PRESETS:
        return dict(GNINA_PRESETS[preset])
    if engine_id == "cellgemma" and preset in CELLGEMMA_PRESETS:
        return dict(CELLGEMMA_PRESETS[preset])
    return {}


def _count(value: Any) -> Optional[int]:
    """A whole number for a bucket's `nrun` and `heurmax`; None for anything else, which the Plan then reports as an invalid parameter (the bucket
    document is typed, and a value such as `nrun: "abc"` must reach that report and not end the request in a validation error)."""
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def effective_params(engine_id: str, preset: str, params: Dict[str, Any], seed: Optional[int],
                     free_bond_counts: List[int]) -> Tuple[Dict[str, Any], List[dict]]:
    """(effective parameters, buckets). User params override the preset; `custom` applies no preset values."""
    preset = preset_id(preset)
    out: Dict[str, Any] = dict(preset_values(engine_id, preset, free_bond_counts))
    buckets: List[dict] = []
    if engine_id == "autodock-gpu" and preset in ADG_BUCKETS:
        rows = ADG_BUCKETS[preset]
        counts = [0] * len(rows)
        for n in free_bond_counts:
            counts[bucket_index(n)] += 1
        for i, (upper, values, evidence) in enumerate(rows):
            merged = {**values, **params}
            buckets.append({"label": BUCKET_LABELS[i], "max_free_bonds": upper, "ligands": counts[i], "molecules": counts[i],
                            "nrun": _count(merged.get("nrun")), "heurmax": _count(merged.get("heurmax")), "warn": BUCKET_WARNINGS[i],
                            "params": merged, "evidence": evidence})
    out.update(params)
    if seed is not None and "seed" not in params:
        out["seed"] = seed
    return out, buckets


# ---- what an answer stands for in an engine's parameters --------------------------------------------------------------------------------------
# The answers to Boltz-2's alignment question (`msa_server:boltz2`, engines.boltz2.SERVER and NO_SERVER): the protein's sequence is sent to the ColabFold server
# (api.colabfold.com) only for `colabfold`. `own_file` has no value here: the file is the `msa` setting itself (a path), and the question does not offer the
# answer without it.
MSA_OF_ANSWER = {"colabfold": "server", "skip": "empty"}


def msa_of_answer(option: Optional[str]) -> Optional[str]:
    """The `msa` parameter of Boltz-2 that an answer to its alignment question stands for; None for no answer (nothing is sent) and for an answer with no value."""
    return MSA_OF_ANSWER.get(option or "")


# ---- what runs in each free-bond band -------------------------------------------------------------------------------------------------------
# The Plan shows the values of every band (`plan.engines[].buckets[].params`) and the run applies them: the batches of one band are launched with that
# band's values, not with the dominant band's for the whole engine. Both read these two functions, so what is shown and what runs are one thing.
BUCKETED_PRESETS = {"autodock-gpu": ADG_BUCKETS}


def bucket_keys(engine_id: str, preset: str) -> set:
    """The settings the preset sets differently in different bands: what a band's values are made of (a name no band's preset values mention, such
    as the seed, the device or the maps, is the engine's own and is the same in every band)."""
    table = BUCKETED_PRESETS.get(engine_id, {}).get(preset_id(preset))
    return set().union(*(set(values) for _, values, _ in table)) if table else set()


def last_band_values(engine_id: str, preset: str) -> Dict[str, Any]:
    """The values a preset gives the band with the most free bonds (25 or more for AutoDock-GPU); {} for a preset with no bands."""
    table = BUCKETED_PRESETS.get(engine_id, {}).get(preset_id(preset))
    return dict(table[-1][1]) if table else {}


def bucket_settings(engine_id: str, preset: str, buckets: Optional[List[dict]]) -> Dict[str, Any]:
    """The two keys a run configuration carries beside an engine's `params` when the Plan shows different values per band of free bonds:
    `bucket_bounds` (the largest free-bond count of each band but the last: how the runner groups molecules) and `bucket_params` (band number, as
    text because the configuration is JSON, -> the values of that band). {} when the bands do not differ, or the engine has none: it then runs with
    `params` alone."""
    keys = bucket_keys(engine_id, preset)
    rows = [b for b in (buckets or []) if isinstance(b, dict)]
    bands = [{k: v for k, v in (b.get("params") or {}).items() if k in keys} for b in rows]
    if len(rows) < 2 or all(band == bands[0] for band in bands):
        return {}
    return {"bucket_bounds": [b["max_free_bonds"] for b in rows if b.get("max_free_bonds") is not None],
            "bucket_params": {str(i): band for i, band in enumerate(bands)}}


def bucket_overlay(base: Dict[str, Any], bucket_params: Optional[Dict[Any, Dict[str, Any]]], bucket: int) -> Dict[str, Any]:
    """The parameters a batch of band `bucket` runs with: `base` (the engine's parameters: the maps, the device, the seed) with every setting some
    band's values name set to this band's value, or, when this band's values do not name it, taken out so the engine's own default decides (a
    `heurmax` the Balanced preset sets from 16 free bonds up does not follow a molecule of 5 free bonds into its band). Without values for the band
    it is `base`, unchanged."""
    bands = {int(k): v for k, v in (bucket_params or {}).items()}
    if bucket not in bands:
        return dict(base)
    named = set().union(*(set(v) for v in bands.values()))
    return {**{k: v for k, v in base.items() if k not in named}, **bands[bucket]}


def rate(engine_id: str, preset: str) -> Optional[Tuple[float, float, str]]:
    return RATES.get(engine_id, {}).get(preset_id(preset))


def seconds_per_molecule(engine_id: str, preset: str, free_bond_counts: Optional[List[int]] = None) -> Optional[Tuple[float, float, str]]:
    """(low, high, evidence): the seconds per molecule of a preset on an engine for molecules with these free-bond counts.

    `RATES` is what was measured, on drug-like molecules. For AutoDock-GPU the molecules in a bucket that the preset only infers (`unverified` in
    ADG_BUCKETS) are timed by `ADG_SLOW_SECONDS` instead, never faster than the preset's own rate; the answer is the average over the molecules
    and its evidence is the weakest of the buckets that hold one. Without counts (nothing audited yet) or for any other engine it is `rate`."""
    measured = rate(engine_id, preset)
    pid = preset_id(preset)
    if measured is None or engine_id != "autodock-gpu" or pid not in ADG_BUCKETS or not free_bond_counts:
        return measured
    low = high = 0.0
    weakest = measured[2]
    for free in free_bond_counts:
        bucket = bucket_index(free)
        evidence = ADG_BUCKETS[pid][bucket][2]
        slow = ADG_SLOW_SECONDS.get(bucket) if evidence == "unverified" else None
        low += max(measured[0], slow[0]) if slow else measured[0]
        high += max(measured[1], slow[1]) if slow else measured[1]
        weakest = max(weakest, evidence, key=_EVIDENCE_ORDER.index)
    return low / len(free_bond_counts), high / len(free_bond_counts), weakest
