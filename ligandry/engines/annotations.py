"""`x-ligandry` annotations for every engine parameter (UX_SPEC 10.7): what the form generator needs so that no
documentation is necessary. The structure (level, group, bands, defaults, cross-field rules) lives here; the words
(label, help, unit, cost) live in the message catalogue under `engines.<engine>.param.<key>.*`, so the browser, the
CLI and exports share them. A property without an annotation fails `annotate()` loudly rather than shipping a
nameless control.

Levels: `basic` (shown by default), `advanced` (behind Fine-tuning), `managed` (Ligandry sets it; read-only in
Review). Groups are the seven of 10.7. `recommended` is the band drawn on the control, separate from the hard limit
in the JSON schema. `engine_default` is what Reset restores and can differ from Ligandry's default (`gbest`,
`thread`, `savings_per_complex`, `num_workers`).
"""

from __future__ import annotations

from typing import Any, Dict, List

from ..messages import load
from . import presets as _presets

GROUPS = ("Search effort", "Search region", "Scoring", "Protein", "Hardware", "Reproducibility", "Results")
LEVELS = ("basic", "advanced", "managed")
SHORT = {"autodock-gpu": "adg", "gnina": "gn", "vina-gpu": "vg", "boltz2": "b2", "dynamicbind": "db"}
RECEPTOR_FLEX = {"capability": "receptor_flex"}            # visible only once flexible side chains work end to end
SCREENING_OFF = {"field": "screening_mode", "equals": False}


def _p(level: str, group: str, engine_default: Any = None, **extra: Any) -> Dict[str, Any]:
    if level not in LEVELS or group not in GROUPS:
        raise ValueError(f"bad level/group {level!r}/{group!r}")
    return {"level": level, "group": group, "engine_default": engine_default, **extra}


def _band(lo: float, hi: float) -> Dict[str, float]:
    return {"min": lo, "max": hi}


ANNOTATIONS: Dict[str, Dict[str, Dict[str, Any]]] = {
    "autodock-gpu": {
        "maps_fld": _p("managed", "Search region", cost=True),
        "flexres": _p("advanced", "Protein", visible_if=RECEPTOR_FLEX),
        "nrun": _p("basic", "Search effort", 20, recommended=_band(20, 100), warnings=["ADG-RUNS-LOW"], cost=True),
        "lsmet": _p("advanced", "Search effort", "ad", warnings=["ADG-LS-HEUR", "ADG-LS-NOT-DOCKING"],
                    options=["ad", "sw", "sd", "fire"],
                    requires=[{"if_value": ["sd", "fire"], "field": "heuristics", "equals": False}]),
        "heuristics": _p("advanced", "Search effort", True, warnings=["ADG-LS-HEUR"]),
        "heurmax": _p("advanced", "Search effort", 12_000_000, recommended=_band(12_000_000, 50_000_000),
                      warnings=["ADG-BUDGET-CAP"], cost=True),
        "nev": _p("advanced", "Search effort", None, recommended=_band(500_000, 1_000_000), cost=True),
        "ngen": _p("advanced", "Search effort", 42_000),
        "autostop": _p("advanced", "Search effort", True, cost=True),
        "asfreq": _p("advanced", "Search effort", 5, recommended=_band(5, 5)),
        "stopstd": _p("advanced", "Search effort", 0.15, recommended=_band(0.05, 0.3), unit="kcal/mol"),
        "psize": _p("advanced", "Search effort", 150, recommended=_band(150, 150), cost=True),
        "lsit": _p("advanced", "Search effort", 300, recommended=_band(100, 300), cost=True),
        "rmstol": _p("advanced", "Results", 2.0, recommended=_band(1.5, 2.5), unit="Å"),
        "gbest": _p("managed", "Results", False),
        "xmloutput": _p("managed", "Results", True),
        "device": _p("advanced", "Hardware", 1, index_base=1),
        "all_devices": _p("advanced", "Hardware", False),
        "seed": _p("basic", "Reproducibility", None),
    },
    "gnina": {
        "exhaustiveness": _p("basic", "Search effort", 8, recommended=_band(4, 64), warnings=["GN-EXH-BOX"], cost=True),
        "num_modes": _p("advanced", "Results", 9, recommended=_band(3, 9)),
        "cnn_scoring": _p("basic", "Scoring", "rescore", warnings=["GN-CNN-SLOW"],
                          options=["none", "rescore", "refinement", "metrorescore", "metrorefine", "all"],
                          slow_values=["refinement", "metrorescore", "metrorefine", "all"], cost=True),
        "autobox_ligand": _p("managed", "Search region"),
        "autobox_add": _p("advanced", "Search region", 4.0, recommended=_band(3, 8), unit="Å"),
        "flexdist_ligand": _p("advanced", "Protein", visible_if=RECEPTOR_FLEX, requires=[{"field": "flexdist"}],
                              warnings=["GN-FLEX-PAIR"]),
        "flexdist": _p("advanced", "Protein", visible_if=RECEPTOR_FLEX, requires=[{"field": "flexdist_ligand"}],
                       warnings=["GN-FLEX-PAIR"], recommended=_band(3.0, 4.0), unit="Å", cost=True),
        "minimize": _p("advanced", "Scoring", False),
        "score_only": _p("advanced", "Scoring", False),
        "cpu": _p("advanced", "Hardware", None, warnings=["GN-CPU-OVERSUB"], cost=True),
        "device": _p("advanced", "Hardware", 0, index_base=0),
        "seed": _p("basic", "Reproducibility", None),
    },
    "vina-gpu": {
        "variant": _p("managed", "Search effort", "AutoDock-Vina-GPU-2.1", ignored=True),
        "thread": _p("basic", "Search effort", 8000, recommended=_band(4000, 10000), cost=True),
        "search_depth": _p("advanced", "Search effort", None, cost=True),
        "num_modes": _p("advanced", "Results", 9),
        "opencl_binary_path": _p("managed", "Hardware"),
    },
    "boltz2": {
        "protein_chain": _p("basic", "Protein", None, warnings=["B2-CHAINS"]),
        "protein_sequence": _p("advanced", "Protein"),
        "predict_affinity": _p("basic", "Scoring", True, cost=True),
        "primary_score": _p("basic", "Scoring", "binder_probability", options=["binder_probability", "affinity_value"]),
        "msa": _p("basic", "Protein", "server", decision="msa_server", cost=True),
        "msa_cache": _p("managed", "Protein"),
        "pocket_residues": _p("advanced", "Search region"),
        "pocket_max_distance": _p("advanced", "Search region", 6, recommended=_band(6, 8), unit="Å"),
        "pocket_force": _p("advanced", "Search region", False),
        "diffusion_samples": _p("advanced", "Search effort", 1, cost=True),
        "recycling_steps": _p("advanced", "Search effort", 3, cost=True),
        "sampling_steps": _p("advanced", "Search effort", 200, cost=True),
        "diffusion_samples_affinity": _p("advanced", "Scoring", 5, cost=True),
        "sampling_steps_affinity": _p("advanced", "Scoring", 200, cost=True),
        "affinity_mw_correction": _p("advanced", "Scoring", False),
        "use_potentials": _p("advanced", "Search effort", False, cost=True),
        "devices": _p("advanced", "Hardware", 1),
        "accelerator": _p("advanced", "Hardware", "gpu", options=["gpu", "cpu"]),
        "no_kernels": _p("advanced", "Hardware", False),
        "output_format": _p("managed", "Results", "mmcif"),
        "seed": _p("basic", "Reproducibility", None),
    },
    "dynamicbind": {
        "savings_per_complex": _p("advanced", "Results", 10),
        "samples_per_complex": _p("basic", "Search effort", 10, recommended=_band(5, 40), cost=True),
        "inference_steps": _p("advanced", "Search effort", 20, recommended=_band(20, 20), cost=True),
        "device": _p("advanced", "Hardware", 0, index_base=0),
        "num_workers": _p("managed", "Hardware", 20, ignored=True, visible_if=SCREENING_OFF),
        "no_relax": _p("managed", "Results", False, ignored=True, visible_if=SCREENING_OFF),
        "rigid_protein": _p("basic", "Protein", False),
        "seed": _p("basic", "Reproducibility", 42),
        "python": _p("managed", "Hardware"),
        "relax_python": _p("managed", "Hardware"),
    },
}


def _copy(engine_id: str, key: str, meta: Dict[str, Any]) -> Dict[str, Any]:
    """label, help, unit, cost_hint and option labels from the catalogue; label and help are mandatory."""
    cat, short = load(), SHORT[engine_id]
    base = f"engines.{short}.param.{key}"
    out: Dict[str, Any] = {"label": cat.text(f"{base}.label"), "help": cat.text(f"{base}.help")}
    unit = meta.get("unit") or (cat.text(f"{base}.unit") if cat.has(f"{base}.unit") else None)
    out["unit"] = unit
    out["cost_hint"] = cat.text(f"{base}.cost") if meta.get("cost") else None
    if meta.get("options"):
        out["option_labels"] = {v: cat.text(f"{base}.option.{v}") for v in meta["options"]}
    return out


def annotate(engine_id: str, schema: Dict[str, Any]) -> Dict[str, Any]:
    """The schema with a complete `x-ligandry` block on every property; raises when one is missing."""
    table = ANNOTATIONS[engine_id]
    props: Dict[str, Any] = schema.get("properties", {})
    missing = sorted(set(props) - set(table))
    if missing:
        raise KeyError(f"{engine_id}: no x-ligandry annotation for {missing}")
    by_property = _presets.values_by_property(engine_id)
    out = {**schema, "properties": {}}
    for key, prop in props.items():
        meta = table[key]
        x = {**_copy(engine_id, key, meta), "level": meta["level"], "group": meta["group"],
             "recommended": meta.get("recommended"), "engine_default": meta.get("engine_default"),
             "requires": meta.get("requires", []), "visible_if": meta.get("visible_if"),
             "presets": by_property.get(key, {}), "warnings": meta.get("warnings", []),
             "ignored": bool(meta.get("ignored", False))}
        for optional in ("index_base", "decision", "slow_values"):
            if optional in meta:
                x[optional] = meta[optional]
        out["properties"][key] = {**prop, "x-ligandry": x}
    return out


def annotated_keys(engine_id: str) -> List[str]:
    return list(ANNOTATIONS[engine_id])
