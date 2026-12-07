"""Effort presets (Fast triage, Balanced, Max accuracy) and the consensus recipes, as data.

The values are the ones UX_SPEC 4.4 fixes: for AutoDock-GPU and GNINA they were measured on 31 drug-like molecules
against the TR protein (engine-params.md 3.1.2, 3.2.2, Appendix A.3); for the other three engines they are the
notes' untested suggestions and carry no time. AutoDock-GPU's search budget collapses with flexibility, so its
presets expand into free-bond buckets and the planner runs each bucket as its own batch (`nrun` is per process).
A preset is a list of values the person can read and change; once a value differs, the chip reads Custom.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from ..consensus import Term
from ..plan import presets as _run_table
from .evidence import ESTIMATE, NOTES_HOST, UNVERIFIED

PRESET_IDS = ("fast_triage", "balanced", "max_accuracy")
PRESET_NAMES = {"fast_triage": "Fast triage", "balanced": "Balanced", "max_accuracy": "Max accuracy"}
DEFAULT_PRESET = "balanced"


@dataclass(frozen=True)
class Bucket:
    """One free-bond range of an AutoDock-GPU preset; `max_free_bonds` None means no upper bound."""
    min_free_bonds: int
    max_free_bonds: Optional[int]
    values: Dict[str, Any]
    warnings: Tuple[str, ...] = ()
    evidence: str = ESTIMATE

    def contains(self, free_bonds: int) -> bool:
        return self.min_free_bonds <= free_bonds and (self.max_free_bonds is None or free_bonds <= self.max_free_bonds)

    def label(self) -> str:
        if self.max_free_bonds is None:
            return f"{self.min_free_bonds} or more free bonds"
        if self.min_free_bonds == 0:
            return f"up to {self.max_free_bonds} free bonds"
        return f"{self.min_free_bonds} to {self.max_free_bonds} free bonds"


@dataclass(frozen=True)
class Preset:
    id: str
    engine: str
    values: Dict[str, Any]
    seconds_per_molecule: Optional[Tuple[float, float]]   # (low, high) s per molecule; None: no estimate exists (never a plausible number)
    evidence: str
    basis: str
    buckets: Tuple[Bucket, ...] = ()
    notes: Tuple[str, ...] = field(default_factory=tuple)       # catalogue ids of sentences shown with the preset
    accuracy_note: Optional[str] = None                         # catalogue id of the accuracy sentence (API_CONTRACT 4.16)

    @property
    def name(self) -> str:
        return PRESET_NAMES[self.id]


# Free-bond buckets follow the quality bands of engine-params 3.1: drug-like up to 8, 9 to 15, 16 to 24 (the search
# gets under half of what it asks for), 25 or more (under 7 percent). Values for 16 or more are inferences [I].
_QUALITY_WARN = {2: ("ADG-TORS-QUALITY",), 3: ("ADG-TORS-UNRELIABLE",)}


def _adg(preset_id: str) -> Tuple[Dict[str, Any], Tuple[Bucket, ...]]:
    """AutoDock-GPU's values for a preset, read from the planner's table (`plan/presets.py`): the card shows what the planner expands
    into the command and the runner runs, never a second copy of it (F077). The bands are that table's upper bounds and its evidence;
    the headline is the 9 to 15 free-bond band's values (what holds for a drug-like molecule; a stopstd that only the smallest band
    gets is in that band's row)."""
    rows = _run_table.ADG_BUCKETS[preset_id]
    buckets, lower = [], 0
    for i, (upper, values, evidence) in enumerate(rows):
        buckets.append(Bucket(lower, upper, dict(values), _QUALITY_WARN.get(i, ()), evidence))
        lower = (upper or 0) + 1
    return dict(rows[1][1]), tuple(buckets)


_FAST_ADG, _BALANCED_ADG, _MAX_ADG = _adg("fast_triage"), _adg("balanced"), _adg("max_accuracy")
PRESETS: Dict[str, Tuple[Preset, ...]] = {
    "autodock-gpu": (
        Preset("fast_triage", "autodock-gpu", _FAST_ADG[0], (0.33, 0.36), ESTIMATE,
               f"0.33 to 0.36 s per molecule over three seeds, 31 drug-like molecules on the TR protein ({NOTES_HOST})",
               _FAST_ADG[1], ("engines.adg.preset.fast_triage.note",), "engines.adg.preset.fast_triage.accuracy"),
        Preset("balanced", "autodock-gpu", _BALANCED_ADG[0], (1.38, 1.50), ESTIMATE,
               f"1.38 to 1.50 s per molecule over three seeds, 31 drug-like molecules on the TR protein ({NOTES_HOST})",
               _BALANCED_ADG[1], ("engines.adg.preset.balanced.note",), "engines.adg.preset.balanced.accuracy"),
        Preset("max_accuracy", "autodock-gpu", _MAX_ADG[0], (2.17, 2.17), ESTIMATE,
               f"2.17 s per molecule, one seed, 31 drug-like molecules on the TR protein ({NOTES_HOST})",
               _MAX_ADG[1], ("engines.adg.preset.max_accuracy.note",), "engines.adg.preset.max_accuracy.accuracy"),
    ),
    "gnina": (
        Preset("fast_triage", "gnina", {"exhaustiveness": 4, "num_modes": 3, "cnn_scoring": "rescore"}, (5.2, 5.2), ESTIMATE,
               f"about 5.2 s per molecule on the TR protein, one process per molecule ({NOTES_HOST})",
               accuracy_note="engines.gn.preset.fast_triage.accuracy"),
        Preset("balanced", "gnina", {"exhaustiveness": 8, "num_modes": 9, "cnn_scoring": "rescore"}, (6.7, 14.8), ESTIMATE,
               f"9.8 s per molecule on average (6.7 to 14.8) on the TR protein ({NOTES_HOST})",
               accuracy_note="engines.gn.preset.balanced.accuracy"),
        Preset("max_accuracy", "gnina", {"exhaustiveness": 64, "num_modes": 9, "cnn_scoring": "rescore"}, (12.2, 12.2), ESTIMATE,
               f"about 12.2 s per molecule on the TR protein; CNN refinement modes are not in presets ({NOTES_HOST})",
               notes=("engines.gn.preset.max_accuracy.note",), accuracy_note="engines.gn.preset.max_accuracy.accuracy"),
    ),
    "vina-gpu": (
        Preset("fast_triage", "vina-gpu", {"thread": 4000, "num_modes": 3}, None, UNVERIFIED,
               "never run on a Ligandry computer; values from the upstream README (engine-params.md 3.3.2)"),
        Preset("balanced", "vina-gpu", {"thread": 8000, "num_modes": 9}, None, UNVERIFIED,
               "upstream's recommended configuration; never run on a Ligandry computer"),
        Preset("max_accuracy", "vina-gpu", {"thread": 10000, "num_modes": 9}, None, UNVERIFIED,
               "upstream advises under 10000 lanes; never run on a Ligandry computer"),
    ),
    "boltz2": (
        Preset("fast_triage", "boltz2", {"recycling_steps": 1, "sampling_steps": 100, "diffusion_samples": 1,
                                         "diffusion_samples_affinity": 1, "sampling_steps_affinity": 100,
                                         "use_potentials": False}, None, UNVERIFIED,
               "never run on a Ligandry computer; expect extra noise in the binder probability (engine-params.md 3.4.2)"),
        Preset("balanced", "boltz2", {"recycling_steps": 3, "sampling_steps": 200, "diffusion_samples": 1,
                                      "diffusion_samples_affinity": 5, "sampling_steps_affinity": 200,
                                      "use_potentials": False}, None, UNVERIFIED,
               "the authors' reference configuration; never run on a Ligandry computer"),
        Preset("max_accuracy", "boltz2", {"recycling_steps": 5, "sampling_steps": 200, "diffusion_samples": 5,
                                          "diffusion_samples_affinity": 5, "sampling_steps_affinity": 200,
                                          "use_potentials": True}, None, UNVERIFIED,
               "for a final shortlist, not for libraries; never run on a Ligandry computer"),
    ),
    "dynamicbind": (
        Preset("fast_triage", "dynamicbind", {"samples_per_complex": 5, "savings_per_complex": 1, "inference_steps": 20},
               None, UNVERIFIED, "never run on a Ligandry computer (engine-params.md 3.5.2)"),
        Preset("balanced", "dynamicbind", {"samples_per_complex": 10, "savings_per_complex": 3, "inference_steps": 20},
               None, UNVERIFIED, "upstream DynamicBind configuration with the script's default sample count; never run on a Ligandry computer"),
        Preset("max_accuracy", "dynamicbind", {"samples_per_complex": 40, "savings_per_complex": 10, "inference_steps": 20},
               None, UNVERIFIED, "for a shortlist; never run on a Ligandry computer"),
    ),
    # CellGemma has no fast preset: one sampled answer is already the cheapest the model card describes.
    "cellgemma": (
        Preset("balanced", "cellgemma", {"n_samples": 1}, None, UNVERIFIED,
               "the model card's own settings: one sampled answer at temperature 0.7; never run on a Ligandry computer"),
        Preset("max_accuracy", "cellgemma", {"n_samples": 5}, None, UNVERIFIED,
               "averages five sampled answers to smooth the sampling noise, at five times the time; whether it agrees better with real cells was not measured; "
               "never run on a Ligandry computer"),
    ),
}


def presets_for(engine_id: str) -> Tuple[Preset, ...]:
    return PRESETS.get(engine_id, ())


def preset(engine_id: str, preset_id: str) -> Preset:
    for p in presets_for(engine_id):
        if p.id == preset_id:
            return p
    raise KeyError(f"no preset {preset_id!r} for engine {engine_id!r}")


def bucket_for(engine_id: str, preset_id: str, free_bonds: int) -> Optional[Bucket]:
    return next((b for b in preset(engine_id, preset_id).buckets if b.contains(free_bonds)), None)


def expand(engine_id: str, preset_id: str, free_bonds: Optional[int] = None) -> Dict[str, Any]:
    """The values a preset sets; with `free_bonds`, the bucket's values for a molecule of that flexibility."""
    p = preset(engine_id, preset_id)
    if free_bonds is not None and p.buckets:
        bucket = bucket_for(engine_id, preset_id, free_bonds)
        if bucket is not None:
            return dict(bucket.values)
    return dict(p.values)


def preset_keys(engine_id: str) -> List[str]:
    keys: List[str] = []
    for p in presets_for(engine_id):
        for source in (p.values, *(b.values for b in p.buckets)):
            keys += [k for k in source if k not in keys]
    return keys


def match(engine_id: str, values: Dict[str, Any], defaults: Dict[str, Any]) -> Optional[str]:
    """Which preset the given values deep-equal (over every key any preset of the engine sets), else None (Custom)."""
    keys = preset_keys(engine_id)
    for p in presets_for(engine_id):
        if all(values.get(k, defaults.get(k)) == p.values.get(k, defaults.get(k)) for k in keys):
            return p.id
    return None


def values_by_property(engine_id: str) -> Dict[str, Dict[str, Any]]:
    """property -> {preset id: value}, the `presets` annotation of each schema property (UX_SPEC 10.7)."""
    out: Dict[str, Dict[str, Any]] = {}
    for p in presets_for(engine_id):
        for key, value in p.values.items():
            out.setdefault(key, {})[p.id] = value
    return out


def describe_presets(engine_id: str) -> List[Dict[str, Any]]:
    """The presets as `PresetDoc` (API_CONTRACT 4.16): values, free-bond buckets, time per molecule with evidence,
    and the accuracy sentence; also the schema root's `x-ligandry.presets`."""
    from ..messages import load

    cat = load()
    out = []
    for p in presets_for(engine_id):
        low_high = p.seconds_per_molecule
        out.append({
            "id": p.id, "title": p.name, "values": dict(p.values),
            "by_free_bonds": [{"max_free_bonds": b.max_free_bonds, "values": dict(b.values),
                               "warn": b.warnings[0] if b.warnings else None, "evidence": b.evidence} for b in p.buckets] or None,
            "per_ligand_s": {"low": low_high[0], "high": low_high[1]} if low_high else None,
            "evidence": p.evidence, "basis": p.basis,
            "accuracy_note": cat.text(p.accuracy_note) if p.accuracy_note else None})
    return out


def bucket_labels(engine_id: str, preset_id: str) -> List[str]:
    """The human label of each free-bond bucket (`up to 8 free bonds`, ...), for the Plan's grouping line."""
    return [b.label() for b in preset(engine_id, preset_id).buckets]


# ---- consensus recipes (GET /api/consensus/presets) ------------------------------------------------------------------
@dataclass(frozen=True)
class Recipe:
    id: str                       # URL-safe
    name: str
    terms: Tuple[Term, ...]
    method: str = "minmax"
    legacy: bool = False
    legacy_id: Optional[str] = None            # the key `ligandry.consensus.PRESETS` uses today
    note: Optional[str] = None                 # catalogue id of the sentence shown with it


RECIPES: Tuple[Recipe, ...] = (
    Recipe("adg_gnina", "AutoDock-GPU + GNINA",
           (Term("autodock-gpu.score", 0.5), Term("gnina.cnn_affinity", 0.5, higher_better=True))),
    Recipe("vina_cnn", "Vina + CNN affinity",
           (Term("gnina.score", 0.4), Term("gnina.cnn_affinity", 0.6, higher_better=True)), legacy_id="vina+cnn"),
    Recipe("boltz2_docking", "Boltz-2 affinity + docking",
           (Term("boltz2.binder_probability", 0.5, higher_better=True), Term("autodock-gpu.score", 0.5))),
    Recipe("cofold_induced_fit", "Co-folding + induced-fit consensus (Boltz-2 + DynamicBind)",
           (Term("boltz2.binder_probability", 0.35, higher_better=True),
            Term("dynamicbind.score", 0.35, higher_better=True),
            Term("dynamicbind.lddt", 0.30, higher_better=True)),
           method="rrf"),
    Recipe("tri_paradigm", "Tri-paradigm consensus (Physics + CNN + Co-folding)",
           (Term("autodock-gpu.score", 0.34, higher_better=False),
            Term("gnina.cnn_affinity", 0.33, higher_better=True),
            Term("boltz2.binder_probability", 0.33, higher_better=True)),
           method="rrf"),
    Recipe("efficiency_consensus", "Potency + ligand efficiency (AutoDock-GPU + GNINA)",
           (Term("autodock-gpu.score", 0.4, higher_better=False),
            Term("autodock-gpu.ligand_efficiency", 0.3, higher_better=True),
            Term("gnina.cnn_affinity", 0.3, higher_better=True))),
    Recipe("dbsa", "DynamicBind affinity + pose score",
           (Term("dynamicbind.score", 0.5, higher_better=True), Term("dynamicbind.lddt", 0.5, higher_better=True)),
           legacy_id="dbsa"),
    Recipe("dbsa_legacy", "DynamicBind compatibility (inverted affinity)",
           (Term("dynamicbind.score", 0.5, higher_better=False), Term("dynamicbind.lddt", 0.5, higher_better=True)),
           legacy=True, legacy_id="dbsa-legacy", note="engines.DB-SCORE-DIR.title"),
)

TERM_LABELS = {
    "autodock-gpu.score": ("AutoDock-GPU estimated free energy of binding", "kcal/mol"),
    "autodock-gpu.ligand_efficiency": ("AutoDock-GPU ligand efficiency (LE)", "kcal/(mol·atom)"),
    "vina-gpu.score": ("Vina-GPU affinity", "kcal/mol"),
    "gnina.score": ("GNINA Vina-style affinity (minimizedAffinity)", "kcal/mol"),
    "gnina.cnn_affinity": ("GNINA neural-network affinity (CNNaffinity)", "pK"),
    "gnina.cnn_score": ("GNINA pose score (CNNscore)", ""),
    "gnina.ligand_efficiency": ("GNINA ligand efficiency (LE)", "kcal/(mol·atom)"),
    "boltz2.binder_probability": ("Boltz-2 binder probability", ""),
    "boltz2.affinity_value": ("Boltz-2 affinity value (log10 IC50 in µM)", "log10 µM"),
    "dynamicbind.score": ("DynamicBind predicted affinity (pKd-like)", "pK"),
    "dynamicbind.lddt": ("DynamicBind pose confidence (lDDT)", ""),
    # No recipe uses these: CellGemma predicts a cell's response, not binding, so no docking recipe may include it. A person who combines
    # them on purpose (explicit weights) still gets the words.
    "cellgemma.score": ("CellGemma readout (response strength or signature match)", "log-fold change"),
    "cellgemma.response_strength": ("CellGemma response strength", "log-fold change"),
    "cellgemma.signature_score": ("CellGemma signature match", "log-fold change"),
}


def formula(recipe: Recipe) -> str:
    """The recipe's arithmetic in words, with the direction of every term visible."""
    parts = []
    for t in recipe.terms:
        label = TERM_LABELS.get(t.source, (t.source, ""))[0]
        norm = f"normalised {label}" if t.higher_better else f"(1 − normalised {label})"
        parts.append(f"{t.weight:g} × {norm}")
    return " + ".join(parts)


def describe_recipes() -> List[Dict[str, Any]]:
    out = []
    for r in RECIPES:
        terms = [{"source": t.source, "label": TERM_LABELS.get(t.source, (t.source, ""))[0],
                  "unit": TERM_LABELS.get(t.source, (t.source, ""))[1] or None, "weight": t.weight,
                  "direction": "higher_better" if t.higher_better else "lower_better"} for t in r.terms]
        out.append({"id": r.id, "name": r.name, "formula": formula(r), "method": r.method, "terms": terms,
                    "engines": sorted({t.source.split(".")[0] for t in r.terms}), "legacy": r.legacy,
                    "legacy_id": r.legacy_id, "note": r.note})
    return out
