"""Effort presets and measured rates per engine (UX_SPEC 4.4), expanded by free-bond bucket for AutoDock-GPU.

Values and timings come from engine-params.md (31 drug-like molecules on the thesis protein) and carry their evidence:
`estimate` means "measured on similar" on this host; `unverified` means nobody ran that engine here, so no time is printed.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

PRESET_NAMES = {"fast": "Fast triage", "balanced": "Balanced", "max": "Max accuracy", "custom": "Custom"}

# AutoDock-GPU: (upper free-bond bound inclusive, params); the last bucket has no upper bound. nrun above 15 bonds is [I].
ADG_BUCKETS: Dict[str, List[Tuple[Optional[int], Dict[str, Any], str]]] = {
    "fast": [(8, {"nrun": 10, "heurmax": 1_000_000, "lsit": 100}, "estimate"),
             (15, {"nrun": 10, "heurmax": 1_000_000, "lsit": 100}, "estimate"),
             (24, {"nrun": 10, "heurmax": 1_000_000, "lsit": 100}, "estimate"),
             (None, {"nrun": 10, "heurmax": 1_000_000, "lsit": 100}, "estimate")],
    "balanced": [(8, {"nrun": 20}, "estimate"), (15, {"nrun": 50}, "estimate"),
                 (24, {"nrun": 100, "heurmax": 50_000_000}, "unverified"),
                 (None, {"nrun": 100, "heurmax": 50_000_000}, "unverified")],
    "max": [(8, {"nrun": 100, "stopstd": 0.05}, "estimate"), (15, {"nrun": 200, "heurmax": 50_000_000}, "estimate"),
            (24, {"nrun": 300, "heurmax": 50_000_000}, "unverified"),
            (None, {"nrun": 300, "heurmax": 50_000_000}, "unverified")],
}
GNINA_PRESETS = {"fast": {"exhaustiveness": 4, "num_modes": 3}, "balanced": {"exhaustiveness": 8, "num_modes": 9},
                 "max": {"exhaustiveness": 64, "num_modes": 9}}
# seconds per molecule, measured on the thesis protein [N]: (low, high) and evidence
RATES: Dict[str, Dict[str, Tuple[float, float, str]]] = {
    "autodock-gpu": {"fast": (0.3, 0.5, "estimate"), "balanced": (1.0, 2.0, "estimate"), "max": (1.8, 3.0, "estimate"),
                     "custom": (1.0, 3.0, "estimate")},
    "gnina": {"fast": (4.5, 6.5, "estimate"), "balanced": (8.5, 12.0, "estimate"), "max": (11.0, 15.0, "estimate"),
              "custom": (5.0, 15.0, "estimate")},
}
BUCKET_LABELS = ["up to 8 free bonds", "9 to 15", "16 to 24", "25 or more"]


def bucket_index(free_bonds: Optional[int]) -> int:
    if free_bonds is None:
        return 0
    for i, (upper, _, _) in enumerate(ADG_BUCKETS["balanced"]):
        if upper is None or free_bonds <= upper:
            return i
    return len(ADG_BUCKETS["balanced"]) - 1


def effective_params(engine_id: str, preset: str, params: Dict[str, Any], seed: Optional[int],
                     free_bond_counts: List[int]) -> Tuple[Dict[str, Any], List[dict]]:
    """(effective parameters, buckets). User params override the preset; `custom` applies no preset values."""
    out: Dict[str, Any] = {}
    buckets: List[dict] = []
    if engine_id == "autodock-gpu" and preset in ADG_BUCKETS:
        rows = ADG_BUCKETS[preset]
        counts = [0] * len(rows)
        for n in free_bond_counts:
            counts[bucket_index(n)] += 1
        for i, (_, values, evidence) in enumerate(rows):
            buckets.append({"label": BUCKET_LABELS[i], "molecules": counts[i], "params": {**values, **params}, "evidence": evidence})
        dominant = max(range(len(rows)), key=lambda i: counts[i]) if any(counts) else 0
        out.update(rows[dominant][1])
    elif engine_id == "gnina" and preset in GNINA_PRESETS:
        out.update(GNINA_PRESETS[preset])
    out.update(params)
    if seed is not None and "seed" not in params:
        out["seed"] = seed
    return out, buckets


def rate(engine_id: str, preset: str) -> Optional[Tuple[float, float, str]]:
    return RATES.get(engine_id, {}).get(preset)
