"""Results shaping for the API: Figure states, per-molecule rows, keyset paging, sorting, filtering, the summary,
aggregates, distance-only contacts and the five-part explanation of a figure.

Every number leaves this module as a `Figure` with a state (UX_SPEC 8.12), so a browser never has to guess whether
a blank means missing, not applicable, not finite, pending or failed. Direction and unit travel with every score
(11.1 rule 5). Nothing here contains a scientific threshold: the hit rule is a parameter the caller names and the
response repeats, with the control's own measured spread when one exists.
"""

from __future__ import annotations

import base64
import copy
import csv
import hashlib
import io
import json
import math
import re
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple

from . import natz
from .csvtext import CSV_FORMULA_TRIGGERS, csv_text_cell    # noqa: F401  the one guard of a text cell (here for the modules that import it from results)
from .dlg import SCORE_UNCERTAINTY_KCAL, ended_at_limit, format_ki, ki_range

NA_TZ_FLAG = "ADG-NA-TZ-CAPTURE"      # the row flag of a top pose with an NA atom within natz.CAPTURE_A of a TZ pseudo-atom (same code as its notice)
NA_TZ_BACKFILL_MAX = 100              # an older run is measured on the fly only up to this many results (see ResultsTable._measure_na_tz)
FIGURE_STATES =("value", "zero", "estimated", "missing", "not_applicable", "nonfinite", "pending", "failed")
TORSION_COEFFICIENT_SOURCE = "AutoDock4 scoring function: +0.2983 kcal/mol per free bond (as printed in the DLG)"

# Unit and direction of each engine's primary score and of the extras the adapters store (api-map 5.4).
SCORE_META: Dict[str, Dict[str, str]] = {
    "autodock-gpu": {"label": "AutoDock-GPU binding energy", "unit": "kcal/mol", "direction": "lower_better", "what": "Estimated free energy of binding of the lowest-energy cluster."},
    "gnina": {"label": "GNINA Vina score", "unit": "kcal/mol", "direction": "lower_better", "what": "Vina-style minimizedAffinity of the pose with the best Vina score."},
    "vina-gpu": {"label": "Vina-GPU score", "unit": "kcal/mol", "direction": "lower_better", "what": "Vina score of the best pose."},
    "boltz2": {"label": "Boltz-2 binder probability", "unit": "probability", "direction": "higher_better", "what": "Boltz-2 estimates the probability that the standardized ligand binds. Higher values indicate greater predicted likelihood of binding."},
    "dynamicbind": {"label": "DynamicBind predicted affinity", "unit": "pKd", "direction": "higher_better", "what": "DynamicBind predicted affinity (pKd, lDDT-weighted over poses)."},
    "cellgemma": {"label": "CellGemma response strength", "unit": "log-fold change", "direction": "higher_better",
                  "what": "How strongly CellGemma predicts the cell's gene expression to change under the molecule: the root-mean-square log-fold change over all genes. "
                          "Higher is a stronger predicted response in either direction; it is not a binding score."},
}
CELLGEMMA_SIGNATURE_META = {"label": "CellGemma signature match", "unit": "log-fold change", "direction": "higher_better",
                            "what": "How closely CellGemma's predicted change matches the signature you gave: the mean change of the genes that should go up minus the mean "
                                    "change of the genes that should go down. Higher is a closer match; it is not a binding score."}
EXTRA_META: Dict[str, Dict[str, Optional[str]]] = {
    "ki_uM": {"unit": "µM", "direction": "lower_better"}, "mean_energy": {"unit": "kcal/mol", "direction": "lower_better"},
    "n_poses": {"unit": "poses", "direction": None}, "n_clusters": {"unit": "clusters", "direction": None},
    "top_cluster_size": {"unit": "poses", "direction": "higher_better"}, "rotatable_bonds": {"unit": "free bonds", "direction": None},
    "ligand_rotatable_bonds": {"unit": "free bonds", "direction": None},
    "torsional_term_kcal": {"unit": "kcal/mol", "direction": None},
    "score_without_torsional_term": {"unit": "kcal/mol", "direction": "lower_better"},
    "evals_performed": {"unit": "evaluations", "direction": None}, "evals_set": {"unit": "evaluations", "direction": None},
    "run_energy_min": {"unit": "kcal/mol", "direction": "lower_better"}, "run_energy_max": {"unit": "kcal/mol", "direction": "lower_better"},
    "cnn_score": {"unit": "0 to 1", "direction": "higher_better"}, "cnn_affinity": {"unit": "pK", "direction": "higher_better"},
    "cnn_vs": {"unit": "CNNscore × CNNaffinity", "direction": "higher_better"}, "cnn_variance": {"unit": "pK²", "direction": "lower_better"},
    "lddt": {"unit": "0 to 1", "direction": "higher_better"}, "lddt_mean": {"unit": "0 to 1", "direction": "higher_better"},
    "affinity_best_pose": {"unit": "pKd", "direction": "higher_better"},
    "binder_probability": {"unit": "probability", "direction": "higher_better"}, "affinity_value": {"unit": "log10 IC50 (µM)", "direction": "lower_better"},
    "confidence_score": {"unit": "0 to 1", "direction": "higher_better"},
    "response_strength": {"unit": "log-fold change", "direction": "higher_better"}, "signature_score": {"unit": "log-fold change", "direction": "higher_better"},
    "n_up": {"unit": "genes", "direction": None}, "n_down": {"unit": "genes", "direction": None}, "n_samples": {"unit": "answers", "direction": None},
    "seconds": {"unit": "s", "direction": None},
}
HIDDEN_EXTRAS = ("_details",)

# What the person said a molecule is: the molecule set's `role` and the contract's `control` name the same two things.
CONTROL_KINDS = {
    "control_binder": "binder",
    "control_nonbinder": "nonbinder",
    "control_cognate": "binder",
    "binder": "binder",
    "cognate": "binder",
    "positive": "binder",
    "nonbinder": "nonbinder",
    "non_binder": "nonbinder",
    "negative": "nonbinder",
    "decoy": "nonbinder",
}


def control_kind(role: Optional[str], listed: bool = False) -> Optional[str]:
    """`'binder'`, `'nonbinder'` or None: what the person flagged this molecule as.

    A role says it. A molecule that is only on the plan's list of control names, with no role kept, is a binder: that list held
    binders alone before roles were stored. A non-binder is never made a binder by being on the list.
    """
    kind = CONTROL_KINDS.get(role) if isinstance(role, str) else None
    return kind or ("binder" if listed else None)


# ---- figures -------------------------------------------------------------------------------------
def figure(value: Any, basis: str, unit: Optional[str] = None, direction: Optional[str] = None,
           reason: Optional[str] = None, raw: Optional[str] = None, evidence: Optional[str] = None,
           uncertainty: Optional[Dict[str, float]] = None, state: Optional[str] = None) -> Dict[str, Any]:
    """One number with its state. `basis` names where it comes from (lint: figure-requires-provenance)."""
    out: Dict[str, Any] = {"basis": basis}
    if state is not None:
        out["state"] = state
    elif value is None:
        out["state"] = "missing"
    elif isinstance(value, float) and not math.isfinite(value):
        out["state"] = "nonfinite"
        raw = raw or ("nan" if math.isnan(value) else ("inf" if value > 0 else "-inf"))
        value = None
    elif value == 0:
        out["state"] = "zero"
    else:
        out["state"] = "value"
    if value is not None and out["state"] in ("value", "zero", "estimated"):
        out["value"] = value
    for key, val in (("unit", unit), ("direction", direction), ("reason", reason), ("raw", raw),
                     ("evidence", evidence), ("uncertainty", uncertainty)):
        if val is not None:
            out[key] = val
    if out["state"] in ("missing", "not_applicable", "pending", "failed") and "reason" not in out:
        out["reason"] = {"missing": "not available: engine did not report", "pending": "waiting for the engine",
                         "failed": "failed", "not_applicable": "n/a"}[out["state"]]
    return out


def missing(reason: str, basis: str = "engine") -> Dict[str, Any]:
    return figure(None, basis, reason=reason)


def not_applicable(reason: str, basis: str = "engine") -> Dict[str, Any]:
    return figure(None, basis, reason=reason, state="not_applicable")


def pending(reason: str, basis: str = "run") -> Dict[str, Any]:
    return figure(None, basis, reason=reason, state="pending")


def failed(reason: str, code: Optional[str] = None, basis: str = "engine") -> Dict[str, Any]:
    out = figure(None, basis, reason=reason, state="failed")
    if code:
        out["code"] = code
    return out


def canonical_json(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), default=str, ensure_ascii=False)


def sha256_of(obj: Any) -> str:
    return hashlib.sha256(canonical_json(obj).encode("utf-8")).hexdigest()


def score_metadata(engine: Optional[str], run: Optional[dict] = None, row: Optional[dict] = None) -> dict:
    """Resolve the primary quantity, including structure-only and older Boltz results."""
    default = SCORE_META.get(engine or "", {})
    if engine not in ("boltz2", "cellgemma"):
        return default
    configs = ((run or {}).get("config") or {}).get("engines", [])
    params = next((c.get("params") or {} for c in configs if isinstance(c, dict) and c.get("engine_id") == engine), {})
    result = row or {}
    if engine == "cellgemma":                      # the readout the person chose names the score; a stored row remembers it too
        readout = params.get("readout") or (result.get("meta") or {}).get("readout")
        return dict(CELLGEMMA_SIGNATURE_META) if readout == "signature" else default
    extras = result.get("extras") or {}
    has_affinity = any(k in extras for k in ("binder_probability", "affinity_probability_binary", "affinity_pred_value", "affinity_value"))
    if params.get("predict_affinity") is False or (
        "predict_affinity" not in params and "confidence_score" in extras and not has_affinity
    ):
        return {"label": "Boltz-2 structure confidence", "unit": "confidence", "direction": "higher_better",
                "what": "Boltz-2 scores its confidence in the predicted structure from 0 to 1. Higher values indicate greater structural confidence."}
    if params.get("primary_score") == "affinity_value" or ("primary_score" not in params and has_affinity and result.get("direction") == "lower_better"):
        return {"label": "Boltz-2 predicted log IC50", "unit": EXTRA_META["affinity_value"]["unit"],
                "direction": "lower_better", "what": "Boltz-2 predicted log10 IC50 in µM. Lower values indicate stronger predicted inhibition."}
    return default


# ---- rows ----------------------------------------------------------------------------------------
def _score_figure(row: Dict[str, Any], engine: str, meta: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    if meta is None:
        meta = score_metadata(engine, row=row)
    unit, direction = meta.get("unit"), row.get("direction") or meta.get("direction")
    status = row["status"]
    if status == "skipped":
        return figure(None, "engine", unit=unit, direction=direction, state="not_applicable",
                      reason=f"skipped: {row.get('error') or 'by your choice'}")
    if status == "failed":
        return failed(row.get("error") or "failed", code=row.get("code"))
    if status == "pending":
        return pending(f"waiting for {engine}")
    if (row.get("flex") or {}).get("valid") is False:
        return {**figure(row.get("score"), "engine", unit=unit, direction=direction), "invalid": True,
                "reason": "ENGINE_DISAGREES: the engine used a different number of free bonds than Ligandry wrote"}
    uncertainty = None
    extras = row.get("extras") or {}
    if "run_energy_min" in extras and "run_energy_max" in extras:
        uncertainty = {"low": extras["run_energy_min"], "high": extras["run_energy_max"], "kind": "run energies (same seed)"}
    return figure(row.get("score"), "engine", unit=unit, direction=direction, uncertainty=uncertainty)


def _extra_figures(row: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    out = {}
    for key, value in (row.get("extras") or {}).items():
        if key in HIDDEN_EXTRAS:
            continue
        meta = EXTRA_META.get(key, {})
        out[key] = figure(value, "engine", unit=meta.get("unit"), direction=meta.get("direction"))
    return out


from .chem import cluster_chemotypes, compute_efficiencies, parse_smiles_graph


def _cell(row: Dict[str, Any], engine: str, notice_ids: List[str],
          heavy_atoms: Optional[int] = None, logp: Optional[float] = None, metric: Optional[Dict[str, Any]] = None,
          run: Optional[Dict[str, Any]] = None, receptor_text: Optional[str] = None) -> Dict[str, Any]:
    if metric is None:
        metric = score_metadata(engine, row=row)
    meta = row.get("meta") or {}
    from .poses import engine_receptor_provenance
    run_eng_meta = ((run or {}).get("meta") or {}).get("engines", {}).get(engine) or {}
    if isinstance(meta.get("excluded_cofactors"), list):
        rec_prov = engine_receptor_provenance(engine, result=row, receptor_text=receptor_text)
    elif isinstance(run_eng_meta.get("excluded_cofactors"), list):
        rec_prov = engine_receptor_provenance(engine, result={"meta": run_eng_meta}, receptor_text=receptor_text)
    else:
        rec_prov = engine_receptor_provenance(engine, result=row, receptor_text=receptor_text)
    unit = metric.get("unit")
    direction = row.get("direction") or metric.get("direction")
    score_val = row.get("score") if row["status"] == "done" else None
    valid = (row.get("flex") or {}).get("valid") is not False
    le_fig: Optional[Dict[str, Any]] = None
    lle_fig: Optional[Dict[str, Any]] = None
    if score_val is not None and valid:
        eff_unit = unit or ("kcal/mol" if (direction or "lower_better") == "lower_better" and score_val < 0 else None)
        le_pair, lle_pair = compute_efficiencies(score_val, eff_unit, heavy_atoms, logp)
        if le_pair is not None:
            le_fig = figure(le_pair[0], le_pair[1], unit="kcal/(mol·atom)", direction="higher_better", evidence="estimate")
        if lle_pair is not None:
            lle_fig = figure(lle_pair[0], lle_pair[1], unit="pKd − logP", direction="higher_better", evidence="estimate")
    return {"status": row["status"], "score": _score_figure(row, engine, metric), "score_value": score_val,
            "direction": direction,
            "unit": unit, "extras": _extra_figures(row),
            "ligand_efficiency": le_fig, "lle": lle_fig,
            "error": row.get("error"),
            "code": row.get("code"), "notices": notice_ids, "flex": row.get("flex") or {},
            "stop": meta.get("stop"), "engine_version": meta.get("engine_version"), "seeds": meta.get("seeds"),
            "key": row.get("key"), "batch": row.get("batch"), "has_pose": bool(row.get("pose_path")) and row["status"] == "done",
            "pose_id": f"{row.get('key')}-{meta.get('best_run') or 1}" if row.get("pose_path") and row["status"] == "done" else None,
            "receptor_mode": rec_prov["receptor_mode"],
            "cofactors_excluded": rec_prov["cofactors_excluded"],
            "excluded_cofactors": rec_prov["excluded_cofactors"],
            "waters_excluded": rec_prov["waters_excluded"],
            "na_tz": meta["na_tz"] if isinstance(meta.get("na_tz"), dict) else None}      # the AutoDock4Zn NA-TZ reading (ligandry/natz.py), when measured


def recipe_signature(terms: Sequence[Any], method: str) -> Tuple[List[Dict[str, Any]], str]:
    """(the terms as plain documents, a short stable id of the recipe): two requests with the same terms and method share one ranking."""
    spec = [{"source": t.source, "weight": t.weight, "direction": "higher_better" if t.higher_better else "lower_better"} for t in terms]
    return spec, hashlib.sha256(canonical_json({"terms": spec, "method": method}).encode("utf-8")).hexdigest()[:12]


class ResultsTable:
    """Per-molecule rows of one run with per-engine cells, built once and reused for paging, summary and charts."""

    def __init__(self, run: Dict[str, Any], results: Iterable[Dict[str, Any]], notices: Iterable[Dict[str, Any]] = (),
                 ligand_info: Optional[Dict[str, Dict[str, Any]]] = None):
        self.run = run
        config = run.get("config") or {}
        self.engines: List[str] = [e["engine_id"] if isinstance(e, dict) else e for e in config.get("engines", [])]
        self.main_engine = self.engines[0] if self.engines else None
        self.controls = set(config.get("controls") or [])
        self.control_roles: Dict[str, str] = dict(config.get("control_roles") or {})      # name -> role, as the run was started
        self.metrics = {engine: score_metadata(engine, run) for engine in self.engines}
        info = ligand_info or {}
        by_ligand: Dict[str, Dict[str, Dict[str, Any]]] = {}
        for r in results:
            by_ligand.setdefault(r["ligand"], {})[r["engine"]] = r
            if r["engine"] not in self.metrics or (r["engine"] == "boltz2" and r.get("status") == "done"):
                self.metrics[r["engine"]] = score_metadata(r["engine"], run, r)
            if r["engine"] not in self.engines:
                self.engines.append(r["engine"])
        self._measure_na_tz(by_ligand)
        notice_ids: Dict[Tuple[str, Optional[str]], List[str]] = {}
        for n in notices:
            subject = n.get("subject") or {}
            if subject.get("kind") == "ligand":
                notice_ids.setdefault((subject.get("id"), n.get("engine")), []).append(n["id"])
        expected = {e: (run.get("meta") or {}).get("expected", {}).get(e) for e in self.engines}
        rec_path = (run.get("meta") or {}).get("receptor_cleaned") or config.get("receptor")
        self.receptor_text: Optional[str] = None
        if rec_path:
            try:
                p = Path(rec_path)
                if p.is_file():
                    self.receptor_text = p.read_text(errors="ignore")
            except OSError:
                self.receptor_text = None
        terminal = run.get("status") in ("done", "failed", "stopped")
        self.rows: List[Dict[str, Any]] = []
        for ligand, by_engine in by_ligand.items():
            lig_meta = info.get(ligand, {})
            smiles = lig_meta.get("smiles")
            heavy_atoms = lig_meta.get("heavy_atoms")
            logp = lig_meta.get("logp")
            mw = lig_meta.get("mw")
            formal_charge = lig_meta.get("formal_charge")
            if formal_charge is None:
                formal_charge = lig_meta.get("charge")
            if smiles and (heavy_atoms is None or logp is None or mw is None or formal_charge is None):
                parsed = parse_smiles_graph(smiles)
                if parsed is not None:
                    if heavy_atoms is None:
                        heavy_atoms = parsed.heavy_atoms
                    if logp is None:
                        logp = parsed.logp
                    if mw is None:
                        mw = parsed.mw
                    if formal_charge is None:
                        formal_charge = parsed.formal_charge
            cells: Dict[str, Dict[str, Any]] = {}
            flags: List[str] = []
            problems = 0
            for engine in self.engines:
                r = by_engine.get(engine)
                if r is None:
                    from .poses import engine_receptor_provenance
                    run_eng_meta = ((run.get("meta") or {}).get("engines") or {}).get(engine) or {}
                    rec_prov = engine_receptor_provenance(
                        engine,
                        result={"meta": run_eng_meta} if isinstance(run_eng_meta.get("excluded_cofactors"), list) else None,
                        receptor_text=self.receptor_text,
                    )
                    reason = f"{engine} did not run this molecule" if terminal else f"waiting for {engine}"
                    cells[engine] = {"status": "pending" if not terminal else "missing", "score": pending(reason) if not terminal else missing(reason),
                                     "score_value": None, "direction": self.metrics.get(engine, {}).get("direction"),
                                     "unit": self.metrics.get(engine, {}).get("unit"), "extras": {},
                                     "ligand_efficiency": None, "lle": None,
                                     "error": None, "code": None,
                                     "notices": [], "flex": {}, "stop": None, "engine_version": None, "seeds": None,
                                     "key": None, "batch": None, "has_pose": False, "pose_id": None,
                                     "receptor_mode": rec_prov["receptor_mode"],
                                     "cofactors_excluded": rec_prov["cofactors_excluded"],
                                     "excluded_cofactors": rec_prov["excluded_cofactors"],
                                     "waters_excluded": rec_prov["waters_excluded"]}
                    continue
                cells[engine] = _cell(r, engine, notice_ids.get((ligand, engine), []), heavy_atoms=heavy_atoms, logp=logp, metric=self.metrics[engine],
                                      run=run, receptor_text=self.receptor_text)
                for flag in (r.get("flex") or {}).get("flags", []):
                    if flag not in flags:
                        flags.append(flag)
                if ((cells[engine].get("na_tz") or {}).get("top") or {}).get("captured") and NA_TZ_FLAG not in flags:
                    flags.append(NA_TZ_FLAG)                           # the top pose is held by a nitrogen on a TZ pseudo-atom
                if r["status"] in ("failed", "skipped") or (r.get("flex") or {}).get("valid") is False:
                    problems += 1
            flex = self._merge_flex([by_engine[e] for e in self.engines if e in by_engine])
            statuses = {c["status"] for c in cells.values()}
            if statuses <= {"done"}:
                status = "done"
            elif "done" in statuses:
                status = "partial"
            elif statuses & {"pending"}:
                status = "pending"
            elif statuses <= {"skipped"}:
                status = "skipped"
            else:
                status = "failed"
            main = cells.get(self.main_engine or "") or {}
            role = self.control_roles.get(ligand) or lig_meta.get("role")             # the run's own record before the set's current one
            self.rows.append({"ligand": ligand, "smiles": smiles, "role": role,
                              "heavy_atoms": heavy_atoms, "mw": mw, "logp": logp,
                              "formal_charge": int(formal_charge) if formal_charge is not None else None,
                              "protonation": lig_meta.get("protonation"),
                              "ligand_efficiency": main.get("ligand_efficiency"),
                              "lle": main.get("lle"),
                              "control": control_kind(role, listed=ligand in self.controls or bool(lig_meta.get("control"))),
                              "tags": lig_meta.get("tags", []), "status": status, "engines": cells,
                              "flex": flex, "flags": flags, "problems": problems, "expected": expected,
                              "has_pose": any(c["has_pose"] for c in cells.values()),
                              "main_score": main.get("score_value") if not (main.get("flex") or {}).get("valid") is False else None})
        self.recipe: Optional[Dict[str, Any]] = None             # set only on a recipe view (`with_recipe`): the recipe whose positions are the ranks
        self.ranking: List[Dict[str, Any]] = []                  # ... `consensus.combine`'s answer, best first, incomplete molecules last
        self.combined: Dict[str, Dict[str, Any]] = {}            # ... the same by molecule
        self._views: Dict[str, "ResultsTable"] = {}              # the last recipe view, kept while a screen is scrolled with one recipe
        self.base: Optional["ResultsTable"] = None               # a recipe view points at the table it was made from
        self._hit_sets: Dict[Tuple[Optional[str], Optional[str]], frozenset] = {}
        self._assign_ranks()
        self._assign_chemotypes()

    def recipe_terms(self) -> Optional[List[Any]]:
        """The `consensus.Term`s of the recipe this table is ranked by, None for the engines' own ranking."""
        if self.recipe is None:
            return None
        from .consensus import Term
        return [Term(t["source"], t["weight"], t["direction"] == "higher_better") for t in self.recipe["terms"]]

    def hit_set(self, rule: Optional[str] = None, control: Optional[str] = None) -> frozenset:
        """The molecules a hit rule calls hits (by default the rule the summary applies), all of them, and none when the hit calls are
        withheld (`hit_gated`). A summary lists only a preview of the names; whether a molecule is a hit is answered from here. Hits are
        the engines' own ranking, the one the rule's text names, so a recipe view answers as the table it was made from."""
        base = self.base or self
        key = (rule, control)
        found = base._hit_sets.get(key)
        if found is None:
            found = base._hit_sets[key] = frozenset(summary(base, rule, control, hit_names_limit=None)["hit_names"])
        return found

    # ---- a recipe's view of the table ----------------------------------------------------------
    def score_table(self, derived: bool = False) -> Dict[str, Dict[str, Optional[float]]]:
        """ligand -> {'<engine>.score': v, '<engine>.<extra>': v}: the numbers of the CSV and of a ranking recipe, read from the cells of this
        table (so from the same snapshot as the rows a page shows) and equal to what `RunStore.score_table` reads from the database.

        A molecule whose engine failed, skipped it or found it invalid (the engine counted other free bonds than Ligandry wrote) has `None`
        under `<engine>.score` and nothing else; an engine that never saw it has no key. `derived=True` adds the efficiencies the table
        computes, `<engine>.ligand_efficiency` and `<engine>.lle` (higher is better, like everywhere else), for the cells that have them,
        so that a recipe can name them; the CSV columns stay what they were."""
        out: Dict[str, Dict[str, Optional[float]]] = {}
        for row in self.rows:
            values = out.setdefault(row["ligand"], {})
            for engine, cell in row["engines"].items():
                if cell["status"] in ("pending", "missing"):
                    continue
                if cell["status"] != "done" or (cell.get("flex") or {}).get("valid") is False:
                    values.setdefault(f"{engine}.score", None)
                    continue
                values[f"{engine}.score"] = cell["score_value"]
                for key, fig in cell["extras"].items():
                    values[f"{engine}.{key}"] = fig.get("value")
                if derived:
                    for key in ("ligand_efficiency", "lle"):
                        fig = cell.get(key)
                        if isinstance(fig, dict) and fig.get("value") is not None:
                            values[f"{engine}.{key}"] = fig["value"]
        return out

    def with_recipe(self, terms: Sequence[Any], method: str = "minmax", source: str = "weights") -> "ResultsTable":
        """This table ranked by a recipe (`consensus.Term`s and a normalisation `method`; `source` says where the recipe came from: `weights`,
        `preset` or `saved`): the same molecules and cells, `rank` the position in the recipe (None for a molecule that lacks a term of it),
        `combined` what `consensus.combine` said of each, and the recipe's rank as the default sort.

        A table is shared by every request of its screen, so it is never changed: the view owns copies of the row dicts (the cells inside
        them are shared and read-only like everything else here). The last view is kept, so scrolling a screen with one recipe combines once."""
        from . import consensus
        terms = list(terms)
        spec, signature = recipe_signature(terms, method)
        view = self._views.get(signature)
        if view is not None:
            return view
        ranking = consensus.combine(self.score_table(derived=True), terms, method, pareto=False)       # the front is not shown here and costs N^2 at worst
        position: Dict[str, int] = {}
        for entry in ranking:
            if entry["complete"]:
                position[entry["ligand"]] = len(position) + 1
        view = copy.copy(self)
        view.rows = [{**row, "rank": position.get(row["ligand"])} for row in self.rows]
        view.ranked_names = list(position)
        view.ranking = ranking
        view.combined = {entry["ligand"]: entry for entry in ranking}
        view.recipe = {"source": source, "method": method, "terms": spec, "signature": signature}
        view.base = self
        view._views = {}
        self._views = {signature: view}
        return view

    def _measure_na_tz(self, by_ligand: Dict[str, Dict[str, Dict[str, Any]]]) -> None:
        """Give a small run that was docked before the check existed its NA-TZ readings, measured now from the DLGs it kept.

        A run started with this version stores the reading with each result when it is saved. An older one (the maps' TZ atoms are found again
        from its maps and receptor) is measured here only when it has at most NA_TZ_BACKFILL_MAX results to read, so that opening a screen of
        thousands never stalls on thousands of DLGs; the rest stay unmeasured and say nothing rather than a number that was not measured.
        """
        from .engines import REGISTRY
        todo = [(ligand, engine, r) for ligand, by_engine in by_ligand.items() for engine, r in by_engine.items()
                if r.get("status") == "done" and r.get("pose_path") and not isinstance((r.get("meta") or {}).get("na_tz"), dict)
                and getattr(REGISTRY.get(engine), "metal_treatment", None) == "plain_ion"]      # the AutoDock family: scored by AutoDock4's terms
        if not todo or len(todo) > NA_TZ_BACKFILL_MAX:
            return
        model = natz.run_zinc_model(self.run)
        if model is None:
            return
        from .poses import _dlg_path
        for ligand, engine, r in todo:
            dlg = _dlg_path(r)
            readings = natz.dlg_readings(dlg, model.positions) if dlg is not None else {}
            if readings:
                meta = dict(r.get("meta") or {})
                meta["na_tz"] = natz.result_stat(readings, meta.get("best_run"), len(model.positions))
                by_ligand[ligand][engine] = {**r, "meta": meta}                                    # a copy: the caller's rows are not changed

    @staticmethod
    def _merge_flex(rows: List[Dict[str, Any]]) -> Dict[str, Any]:
        if not rows:
            return {}
        base = dict(rows[0].get("flex") or {})
        base["engine_confirmed"] = {r["engine"]: (r.get("flex") or {}).get("engine_confirmed") for r in rows}
        base["flags"] = sorted({f for r in rows for f in (r.get("flex") or {}).get("flags", [])})
        base["valid"] = all((r.get("flex") or {}).get("valid", True) for r in rows)
        return base

    def _assign_ranks(self) -> None:
        direction = self.metrics.get(self.main_engine or "", {}).get("direction", "lower_better")
        for row in self.rows:
            cell = row["engines"].get(self.main_engine or "")
            if cell and cell.get("direction"):
                direction = cell["direction"]
                break
        ranked = sorted((r for r in self.rows if r["main_score"] is not None),
                        key=lambda r: (r["main_score"] if direction == "lower_better" else -r["main_score"], r["ligand"]))
        for i, row in enumerate(ranked, 1):
            row["rank"] = i
        for row in self.rows:
            row.setdefault("rank", None)
        self.ranked_names = [r["ligand"] for r in ranked]

    def _assign_chemotypes(self) -> None:
        ordered = sorted(self.rows, key=lambda r: (0 if r.get("rank") is not None else 1, r.get("rank") or 0, r["ligand"]))
        clusters = cluster_chemotypes([(r["ligand"], r.get("smiles")) for r in ordered])
        for row in self.rows:
            row["chemotype"] = clusters.get(row["ligand"])

    # ---- field access, sorting, filtering ----------------------------------------------------
    def field(self, row: Dict[str, Any], name: str) -> Tuple[Any, Optional[str]]:
        """(value, direction) of a sortable or filterable field."""
        if name == "ligand":
            return row["ligand"], None
        if name == "rank":
            return row["rank"], "lower_better"
        if name in ("status", "problems", "control", "has_pose", "smiles", "heavy_atoms", "mw", "logp", "formal_charge"):
            return row.get(name), None
        if name in ("ligand_efficiency", "lle"):
            fig = row.get(name)
            return (fig.get("value") if isinstance(fig, dict) else None), "higher_better"
        if name.startswith("chemotype."):
            chem = row.get("chemotype") or {}
            return chem.get(name[10:]), None
        if name == "flags":
            return row["flags"], None
        if name.startswith("flex."):
            return row["flex"].get(name[5:]), None
        engine, _, extra = name.partition(".")
        cell = row["engines"].get(engine)
        if cell is None:
            return None, None
        if extra in ("score", ""):
            return cell["score_value"], cell.get("direction")
        if extra == "status":
            return cell["status"], None
        if extra == "notices":
            return cell["notices"], None
        if extra in ("ligand_efficiency", "lle"):
            dfig = cell.get(extra)
            return (dfig.get("value") if isinstance(dfig, dict) else None), "higher_better"
        fig = cell["extras"].get(extra)
        return (fig.get("value") if fig else None), (EXTRA_META.get(extra, {}).get("direction") if fig else None)

    def sort(self, rows: List[Dict[str, Any]], spec: Optional[str]) -> List[Dict[str, Any]]:
        """`spec` = `field[:asc|desc|best|worst],...`; default is best first by the main engine's score, or by the recipe's rank when
        the table is a `ranked` view. Missing last."""
        if spec:
            keys = parse_sort(spec)
        elif self.recipe is not None:
            keys = [("rank", "asc"), ("ligand", "asc")]
        else:
            keys = [(f"{self.main_engine}.score", "best")] if self.main_engine else [("ligand", "asc")]
        out = list(rows)
        for name, order in reversed(keys):
            def keyf(row: Dict[str, Any], name: str = name, order: str = order) -> Tuple[int, Any]:
                value, direction = self.field(row, name)
                if value is None:
                    return (1, 0)
                if isinstance(value, (list, dict, bool)):
                    value = len(value) if isinstance(value, (list, dict)) else int(value)
                reverse = order == "desc" or (order == "best" and direction == "higher_better") or (order == "worst" and direction != "higher_better")
                if isinstance(value, str):
                    return (0, value if not reverse else _ReverseStr(value))
                return (0, -value if reverse else value)
            out.sort(key=keyf)
        return out

    def filter(self, rows: List[Dict[str, Any]], filters: Sequence[str], q: Optional[str] = None) -> List[Dict[str, Any]]:
        preds = [parse_filter(f) for f in filters]
        needle = q.lower() if q else None
        out = []
        for row in rows:
            if needle and not (needle in row["ligand"].lower() or needle in (row.get("smiles") or "").lower()
                               or any(needle in t.lower() for t in row.get("tags", []))):
                continue
            if all(pred(self.field(row, name)[0]) for name, pred in preds):
                out.append(row)
        return out

    # ---- paging --------------------------------------------------------------------------------
    def page(self, sort: Optional[str], filters: Sequence[str], q: Optional[str], cursor: Optional[str], limit: int,
             include_failed: bool = True) -> Dict[str, Any]:
        """One page of the rows that pass `filters` and `q`, sorted. `include_failed=False` leaves out the molecules every engine failed
        on, and `hidden` counts them with the ones the filters took out, so a page is never short or empty with a cursor still set.

        The cursor names the molecule the page ended with and the view it was made for (sort, filters, search, failed rows, recipe):
        another view, or a molecule that is not in this one any more, is an error (`the cursor ...`), never a silent restart."""
        selected = self.filter(self.rows, filters, q)
        if not include_failed:
            selected = [r for r in selected if r["status"] != "failed"]
        ordered = self.sort(selected, sort)
        view = hashlib.sha256(canonical_json([sort or "", list(filters), q or "", bool(include_failed),
                                              (self.recipe or {}).get("signature")]).encode("utf-8")).hexdigest()[:12]
        start = 0
        if cursor:
            last = decode_cursor(cursor)
            if last.get("view") != view:
                raise ValueError("the cursor belongs to another view: the sort, the filters, the search or the ranking changed since it was issued")
            start = next((i + 1 for i, r in enumerate(ordered) if r["ligand"] == last.get("ligand")), 0)
            if start == 0:
                raise ValueError("the cursor's molecule is not in this view any more: start again from the first page")
        chunk = ordered[start:start + limit]
        next_cursor = encode_cursor({"ligand": chunk[-1]["ligand"], "view": view}) if len(ordered) > start + limit and chunk else None
        return {"rows": chunk, "total": len(ordered), "total_is_estimate": False, "unfiltered": len(self.rows),
                "hidden": len(self.rows) - len(ordered), "next_cursor": next_cursor, "sort": sort, "filters": list(filters), "q": q}


class _ReverseStr(str):
    def __lt__(self, other: str) -> bool:                               # type: ignore[override]
        return str.__gt__(self, other)


def parse_sort(spec: str) -> List[Tuple[str, str]]:
    keys = []
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        name, _, order = part.partition(":")
        if name.startswith("-"):
            name, order = name[1:], "desc"
        order = order or "asc"
        if order not in ("asc", "desc", "best", "worst"):
            raise ValueError(f"unknown sort order '{order}' (asc, desc, best or worst)")
        keys.append((name, order))
    return keys


_DSL_OPS = (("!=", "ne"), ("<=", "le"), (">=", "ge"), ("=", "eq"), ("<", "lt"), (">", "gt"))
_DSL_WORDS = re.compile(r"^\s*([A-Za-z0-9_.\-]+)\s+(in|has)\s+(.+?)\s*$", re.I)
_DSL_RANGE = re.compile(r"^\s*([A-Za-z0-9_.\-]+)\s*(?:=|\s)\s*(-?[\d.eE+-]+)\s*\.\.\s*(-?[\d.eE+-]+)\s*$")


def split_filters(filters: Sequence[str]) -> List[str]:
    """Clauses of the contract's DSL (`v=1;` prefix optional, clauses joined by `;`) or the legacy one-per-parameter form."""
    out: List[str] = []
    for text in filters:
        for clause in text.split(";"):
            clause = clause.strip()
            if clause and not re.fullmatch(r"v=\d+", clause):
                out.append(clause)
    return out


def _dsl_to_legacy(text: str) -> Optional[str]:
    """`field op value` (API_CONTRACT 1.4: =, !=, <, <=, >, >=, in, has, lo..hi) as the legacy `field:op:value`."""
    m = _DSL_RANGE.match(text)
    if m:
        return f"{m.group(1)}:between:{m.group(2)},{m.group(3)}"
    m = _DSL_WORDS.match(text)
    if m:
        return f"{m.group(1)}:{m.group(2).lower()}:{m.group(3).strip('[]() ')}"
    for symbol, op in _DSL_OPS:
        if symbol in text:
            name, _, raw = text.partition(symbol)
            if name.strip() and ":" not in name:
                return f"{name.strip()}:{op}:{raw.strip()}"
    return None


def parse_filter(text: str) -> Tuple[str, Callable[[Any], bool]]:
    """`field:op:value` with eq, ne, lt, le, gt, ge, in (comma list), has (list membership), between (lo,hi), or the
    contract's `field op value` spelling (`=`, `!=`, `<`, `<=`, `>`, `>=`, `in`, `has`, `lo..hi`)."""
    parts = text.split(":", 2)
    if len(parts) != 3 or parts[1] not in ("eq", "ne", "lt", "le", "gt", "ge", "between", "in", "has"):
        legacy = _dsl_to_legacy(text)
        if legacy is None:
            raise ValueError(f"filter '{text}' must be field:op:value or `field op value`")
        parts = legacy.split(":", 2)
    name, op, raw = parts

    def num(v: str) -> Any:
        if v.lower() in ("true", "false"):
            return v.lower() == "true"
        try:
            return float(v) if "." in v or "e" in v.lower() else int(v)
        except ValueError:
            return v

    if op in ("eq", "ne"):
        target = num(raw)
        return name, (lambda v, t=target: v == t) if op == "eq" else (lambda v, t=target: v != t)
    if op in ("lt", "le", "gt", "ge"):
        target = float(raw)
        cmp = {"lt": lambda v, t: v < t, "le": lambda v, t: v <= t, "gt": lambda v, t: v > t, "ge": lambda v, t: v >= t}[op]
        return name, lambda v, t=target, c=cmp: isinstance(v, (int, float)) and not isinstance(v, bool) and c(v, t)
    if op == "between":
        lo, hi = (float(x) for x in raw.split(",", 1))
        return name, lambda v, lo=lo, hi=hi: isinstance(v, (int, float)) and not isinstance(v, bool) and lo <= v <= hi
    if op == "in":
        targets = {num(x.strip()) for x in raw.split(",")}
        return name, lambda v, t=targets: v in t
    if op == "has":
        return name, lambda v, t=raw: isinstance(v, (list, tuple)) and t in v
    raise ValueError(f"unknown filter op '{op}'")


def encode_cursor(doc: Dict[str, Any]) -> str:
    return base64.urlsafe_b64encode(canonical_json(doc).encode()).decode().rstrip("=")


def decode_cursor(text: str) -> Dict[str, Any]:
    try:
        return json.loads(base64.urlsafe_b64decode(text + "=" * (-len(text) % 4)).decode())
    except (ValueError, UnicodeDecodeError):
        raise ValueError("the cursor is not one this server produced")


def enrichment_metrics(ranked_flags: Sequence[bool], alpha: float = 20.0,
                       scores: Optional[Sequence[Optional[float]]] = None,
                       direction: str = "lower_better") -> Optional[Dict[str, Any]]:
    """Virtual screening enrichment metrics (ROC-AUC, BEDROC_alpha, EF_1%, EF_5%, EF_10%, recall curve) with exact tie handling."""
    total = len(ranked_flags)
    n_act = sum(1 for is_act in ranked_flags if is_act)
    if n_act == 0 or n_act == total:
        return None
    n_inact = total - n_act
    groups: List[Tuple[int, int, int]] = []
    if scores is not None and len(scores) == total:
        i = 0
        while i < total:
            j = i
            while j + 1 < total and scores[j + 1] == scores[i]:
                j += 1
            k_act = sum(1 for r in range(i, j + 1) if ranked_flags[r])
            groups.append((i, j, k_act))
            i = j + 1
    else:
        groups = [(i, i, 1 if is_act else 0) for i, is_act in enumerate(ranked_flags)]

    midrank_sum = sum(k_act * ((start + end) / 2.0 + 1.0) for start, end, k_act in groups)
    auc = (n_act * n_inact + n_act * (n_act + 1) / 2.0 - midrank_sum) / (n_act * n_inact)

    boltz_sum = 0.0
    for start, end, k_act in groups:
        if k_act:
            g_size = end - start + 1
            boltz_sum += k_act * sum(math.exp(-alpha * r / total) for r in range(start + 1, end + 2)) / g_size
    s_obs = boltz_sum / n_act
    s_max = sum(math.exp(-alpha * k / total) for k in range(1, n_act + 1)) / n_act
    s_min = sum(math.exp(-alpha * (total - n_act + k) / total) for k in range(1, n_act + 1)) / n_act
    bedroc = (s_obs - s_min) / (s_max - s_min) if s_max > s_min else 0.5

    def ef_at(frac: float) -> float:
        cutoff = max(1, math.ceil(total * frac))
        hits_top = 0.0
        for start, end, k_act in groups:
            if start >= cutoff:
                break
            if end < cutoff:
                hits_top += k_act
            elif k_act:
                hits_top += k_act * ((cutoff - start) / (end - start + 1))
        return (hits_top / cutoff) / (n_act / total)

    raw_curve: List[Tuple[float, float]] = [(0.0, 0.0)]
    found = 0
    for _, end, k_act in groups:
        found += k_act
        raw_curve.append(((end + 1) / total, found / n_act))
    if len(raw_curve) <= 32:
        picked = raw_curve
    else:
        anchors = (0.0, 0.01, 0.02, 0.03, 0.05, 0.075, 0.10, 0.15, 0.20, 0.25, 0.30, 0.40, 0.50, 0.60, 0.70, 0.80, 0.90, 1.0)
        idxs = {0, len(raw_curve) - 1}
        for target_x in anchors:
            idxs.add(min(range(len(raw_curve)), key=lambda idx: abs(raw_curve[idx][0] - target_x)))
        picked = [raw_curve[idx] for idx in sorted(idxs)]
    curve = [{"x": round(x, 4), "y": round(y, 4)} for x, y in picked]

    return {
        "n_actives": n_act,
        "n_total": total,
        "roc_auc": figure(round(auc, 4), "derived:enrichment", unit="0 to 1", direction="higher_better"),
        "bedroc_20": figure(round(bedroc, 4), "derived:enrichment:alpha=20", unit="0 to 1", direction="higher_better"),
        "ef_1pct": figure(round(ef_at(0.01), 2), "derived:enrichment:top_1pct", unit="× random", direction="higher_better"),
        "ef_5pct": figure(round(ef_at(0.05), 2), "derived:enrichment:top_5pct", unit="× random", direction="higher_better"),
        "ef_10pct": figure(round(ef_at(0.10), 2), "derived:enrichment:top_10pct", unit="× random", direction="higher_better"),
        "curve": curve,
    }


# ---- summary -------------------------------------------------------------------------------------
def _main_direction(table: ResultsTable) -> str:
    direction = table.metrics.get(table.main_engine or "", {}).get("direction", "lower_better")
    for row in table.rows:
        cell = row["engines"].get(table.main_engine or "")
        if cell and cell.get("direction"):
            return cell["direction"]
    return direction


def reference_control(table: ResultsTable, direction: str, name: Optional[str] = None) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """The control the hit rule and the score landscape measure against, and how it was chosen.

    A name the caller gives is used as it is. Otherwise only binder controls can be the reference, never a non-binder: one
    binder is the control, and several are summarised by the weakest-scoring one, the cut-off that would have kept every known
    binder, so the rule never asks for more than the known binders deliver. The reply says which it was (`chosen_by`).
    """
    if name is not None:
        row = next((r for r in table.rows if r["ligand"] == name), None)
        return row, ("chosen" if row is not None else None)
    binders = [r for r in table.rows if r["control"] == "binder"]
    if not binders:
        return None, None
    scored = [r for r in binders if r["main_score"] is not None]
    if len(binders) == 1:
        return binders[0], "only_binder"
    if not scored:
        return binders[0], "unscored"
    pick = max if direction == "lower_better" else min
    return pick(scored, key=lambda r: (r["main_score"], r["ligand"])), "weakest_binder"


def search_census(table: ResultsTable) -> Dict[str, Dict[str, int]]:
    """engine -> {searched, not_converged}: the finished searches the engine explained, and how many of those ended at a limit.

    An engine that does not say why it stopped has no entry, so nothing is claimed for it either way.
    """
    out: Dict[str, Dict[str, int]] = {}
    for row in table.rows:
        for engine, cell in row["engines"].items():
            if cell.get("status") != "done":
                continue
            stop = cell.get("stop")
            at_limit = ended_at_limit(stop)
            if at_limit is None and stop is None:
                extras = cell.get("extras") or {}
                ep = extras.get("evals_performed")
                es = extras.get("evals_set")
                ep_v = ep.get("value") if isinstance(ep, dict) else ep
                es_v = es.get("value") if isinstance(es, dict) else es
                if isinstance(ep_v, (int, float)) and isinstance(es_v, (int, float)) and es_v > 0:
                    at_limit = ep_v >= es_v
            if at_limit is not None:
                tally = out.setdefault(engine, {"searched": 0, "not_converged": 0})
                tally["searched"] += 1
                tally["not_converged"] += int(bool(at_limit))
    return out


def comparability(table: ResultsTable) -> Dict[str, Any]:
    """What the finished results of a screen have in common, read from their own records and not asserted (UX_SPEC 6.3: the rank beside a
    claim of comparability must be a measured claim): `{protein, box, flexibility, engine_versions, seeds}` as booleans (False only where the data
    show a difference), `text` for what is the same and `not_comparable` for what is not.

    The flexibility settings are compared the way the consensus page groups them (mode, options hash, rigid against moving), the engine versions
    and the seeds engine by engine, and the receptor as each engine saw it (receptor mode, cofactors and waters kept or left out). The protein and
    the box are the one the screen was started with; the box is claimed only when the screen recorded one."""
    base = table.base or table
    config = base.run.get("config") or {}
    fingerprints: Dict[str, int] = {}
    versions: Dict[str, set] = {}
    seeds: Dict[str, set] = {}
    receptors: Dict[str, Tuple[Any, ...]] = {}
    for row in base.rows:
        for engine, cell in row["engines"].items():
            if cell.get("status") != "done":
                continue
            flex = cell.get("flex") or {}
            if flex:                                                       # a result saved without its flexibility record says nothing either way
                key = f"{flex.get('mode', 'flexible')}:{(flex.get('options_hash') or '')[:8]}:{'rigid' if flex.get('free_bonds') == 0 else 'moving'}"
                fingerprints[key] = fingerprints.get(key, 0) + 1
            if cell.get("engine_version"):
                versions.setdefault(engine, set()).add(str(cell["engine_version"]))
            if cell.get("seeds") is not None:
                seeds.setdefault(engine, set()).add(canonical_json(cell["seeds"]))
            receptors.setdefault(engine, (cell.get("receptor_mode"), bool(cell.get("cofactors_excluded")), bool(cell.get("waters_excluded")),
                                          tuple(cell.get("excluded_cofactors") or ())))
    text: List[str] = []
    different: List[str] = []
    protein = len(set(receptors.values())) <= 1
    if protein and config.get("receptor"):
        text.append("same protein")
    elif not protein:
        different.append("the engines saw the protein differently: " + "; ".join(
            f"{e} {r[0] or 'receptor mode not recorded'}{', cofactors left out' if r[1] else ''}{', waters left out' if r[2] else ''}" for e, r in sorted(receptors.items())))
    if config.get("box"):
        text.append("same box")
    flexibility = len(fingerprints) <= 1
    if fingerprints and flexibility:
        text.append("same flexibility settings")
    elif not flexibility:
        different.append(f"{len(fingerprints)} flexibility settings in this screen ({', '.join(sorted(fingerprints))}): compare molecules within a setting")
    versions_same = all(len(v) <= 1 for v in versions.values())
    if versions and versions_same:
        text.append("same engine versions")
    elif not versions_same:
        different.append("engine versions differ: " + "; ".join(f"{e} {', '.join(sorted(v))}" for e, v in sorted(versions.items()) if len(v) > 1))
    seeds_same = all(len(s) <= 1 for s in seeds.values())
    if seeds and seeds_same:
        text.append("same seeds")
    elif not seeds_same:
        different.append("seeds differ: " + "; ".join(f"{e} {', '.join(sorted(s))}" for e, s in sorted(seeds.items()) if len(s) > 1))
    if len(base.engines) > 1:
        text.append("engines on different scoring models (ranks, not scores, compare across them)")
    return {"protein": protein, "box": True, "flexibility": flexibility, "engine_versions": versions_same, "seeds": seeds_same,
            "text": text, "not_comparable": different}


HIT_NAMES_PREVIEW = 200      # the names a summary lists; `hits` is the count, `hit_names_truncated` says when the list is shorter, `ResultsTable.hit_set` has them all


def summary(table: ResultsTable, rule: Optional[str] = None, control: Optional[str] = None,
            hit_names_limit: Optional[int] = HIT_NAMES_PREVIEW) -> Dict[str, Any]:
    """The 'what we found' card: counts, the control with its spread, and the hit rule applied, never a bare threshold.

    `hit_names` lists at most `hit_names_limit` of the hits (None: all of them) and `hit_names_truncated` says when there are more: the
    count in `hits` and the list never silently disagree. The hit rule's text says it ranks by the main engine, and so it does, whatever
    ranking a request shows: a recipe view answers as the table it was made from."""
    table = table.base or table
    engine = table.main_engine
    direction = _main_direction(table)
    control_row, chosen_by = reference_control(table, direction, control)
    n_binders = sum(1 for r in table.rows if r["control"] == "binder")
    n_nonbinders = sum(1 for r in table.rows if r["control"] == "nonbinder")
    better = (lambda a, b: a < b) if direction == "lower_better" else (lambda a, b: a > b)
    scored = [r for r in table.rows if r["main_score"] is not None and not r["control"]]
    counts = {"input": len(table.rows), "scored": len(scored), "with_problems": sum(1 for r in table.rows if r["problems"]),
              "invalid": sum(1 for r in table.rows if not r["flex"].get("valid", True)),
              "per_engine": {e: {s: sum(1 for r in table.rows if r["engines"].get(e, {}).get("status") == s)
                                 for s in ("done", "failed", "skipped", "pending", "missing")} for e in table.engines}}
    out: Dict[str, Any] = {"engine": engine, "direction": direction, "counts": counts, "control": None}
    if control_row is not None:
        spread = (table.run.get("meta") or {}).get("control_spread", {}).get(control_row["ligand"])
        out["control"] = {"ligand": control_row["ligand"], "score": control_row["engines"].get(engine or "", {}).get("score"),
                          "spread": figure(spread, "replicates", unit=table.metrics.get(engine or "", {}).get("unit"))
                          if spread is not None else missing("no margin available: the control was docked once", basis="replicates"),
                          "kind": control_row["control"], "chosen_by": chosen_by, "n_binders": n_binders, "n_nonbinders": n_nonbinders}
    kind, _, arg = (rule or "").partition(":")
    if not kind:
        kind = "beats_control" if control_row is not None and control_row["main_score"] is not None else "top_fraction"
    hits: List[Dict[str, Any]] = []
    if kind == "beats_control":
        if control_row is None or control_row["main_score"] is None:
            out["rule"] = {"kind": kind, "text": "no control molecule with a score: the rule cannot be applied", "applicable": False}
        else:
            margin = out["control"]["spread"].get("value") or 0.0
            ref = control_row["main_score"]
            hits = [r for r in scored if better(r["main_score"] - margin if direction != "lower_better" else r["main_score"] + margin, ref)]
            which = (f"the weakest of the {n_binders} binder controls ({control_row['ligand']}), the cut-off that keeps every known binder"
                     if chosen_by == "weakest_binder" else f"the control ({control_row['ligand']})")
            out["rule"] = {"kind": kind, "margin": out["control"]["spread"], "applicable": True,
                           "text": (f"better than {which} by more than its spread between seeds"
                                    if margin else f"better than {which}; no margin available: the control was docked once")}
    by_rank = sorted((r for r in table.rows if r["rank"] is not None and not r["control"]), key=lambda r: r["rank"])
    if kind == "beats_control":
        pass
    elif kind == "top_fraction":
        fraction = float(arg) if arg else 0.05
        n_scored = len(scored)
        n = math.ceil(n_scored * fraction)
        hits = by_rank[:n]
        small_set = n_scored > 0 and n == 1 and fraction < (1.0 / n_scored)
        effective_fraction = (n / n_scored) if n_scored > 0 else 0.0
        rule_text = (
            f"top {fraction:.0%} by the main ranking ({engine}; small set: rank 1 of {n_scored}, {effective_fraction:.0%})"
            if small_set
            else f"top {fraction:.0%} by the main ranking ({engine})"
        )
        out["rule"] = {
            "kind": kind,
            "fraction": fraction,
            "n": n,
            "small_set": small_set,
            "effective_fraction": round(effective_fraction, 4),
            "applicable": True,
            "text": rule_text,
        }
    elif kind == "top_n":
        n = int(arg or 10)
        hits = by_rank[:n]
        out["rule"] = {"kind": kind, "n": n, "applicable": True, "text": f"top {n} by the main ranking ({engine})"}
    elif kind == "score_threshold":
        threshold = float(arg)
        hits = [r for r in scored if better(r["main_score"], threshold) or r["main_score"] == threshold]
        out["rule"] = {"kind": kind, "threshold": threshold, "applicable": True,
                       "text": f"score {'at or below' if direction == 'lower_better' else 'at or above'} {threshold:g} "
                               f"{table.metrics.get(engine or '', {}).get('unit', '')} (you chose this number)".strip()}
    else:
        raise ValueError(f"unknown hit rule '{kind}' (beats_control, top_fraction, top_n, score_threshold)")
    out["seeds"] = (table.run.get("meta") or {}).get("seeds", {})
    out["search"] = search_census(table)                  # {engine: {searched, not_converged}}; empty when no engine explained its stops
    na_tz = natz.summarise((row["ligand"], cell["na_tz"]) for row in table.rows for cell in row["engines"].values() if cell.get("na_tz"))
    if na_tz is not None:                                 # only a run whose maps carry TZ pseudo-atoms has the reading
        out["na_tz"] = na_tz
    ranked_all = sorted((r for r in table.rows if r["rank"] is not None), key=lambda r: r["rank"])
    active_flags = [
        False if r["control"] == "nonbinder"
        else bool(r["control"] == "binder" or "active" in (r.get("tags") or []) or "binder" in (r.get("tags") or []))
        for r in ranked_all
    ]
    enr = enrichment_metrics(active_flags, scores=[r["main_score"] for r in ranked_all], direction=direction)
    if enr is not None:
        out["enrichment"] = enr

    failed_controls = sorted(
        r["ligand"] for r in table.rows
        if r["control"] == "binder" and (
            r["main_score"] is None
            or r["status"] == "failed"
            or (r["engines"].get(engine or "", {}).get("status") == "failed")
            or not r["flex"].get("valid", True)
        )
    )
    control_ranked = [r for r in ranked_all if r["control"] in ("binder", "nonbinder")]
    control_enr = enrichment_metrics(
        [r["control"] == "binder" for r in control_ranked],
        scores=[r["main_score"] for r in control_ranked],
        direction=direction,
    )
    auc_fig = control_enr.get("roc_auc") if isinstance(control_enr, dict) else None
    auc_val = auc_fig.get("value") if isinstance(auc_fig, dict) else None
    auc_threshold = 0.5
    low_auc = auc_val is not None and math.isfinite(auc_val) and auc_val <= auc_threshold
    gated = bool(failed_controls or low_auc)
    # Why a control is out. A control whose AutoDock-GPU result file was read as unfinished (ADG-DLG-TRUNCATED) is not one that failed docking:
    # the file can be complete on disk, because a screen sealed before the parser accepted the negative `Run time` the engine writes when its
    # clock steps back kept that verdict (those rows are not migrated). Nothing here re-reads the file, so the reason says what is known and
    # what to do.
    failed_set = set(failed_controls)
    failed_codes = {r["ligand"]: (r["engines"].get(engine or "") or {}).get("code") for r in table.rows if r["ligand"] in failed_set}
    unfinished_only = bool(failed_controls) and all(code == "ADG-DLG-TRUNCATED" for code in failed_codes.values())
    named = ", ".join(failed_controls)
    unfinished_text = (f"designated positive control(s) were not scored ({named}): AutoDock-GPU's result file was read as unfinished (ADG-DLG-TRUNCATED), "
                       "and a screen made by an earlier version of Ligandry could give that verdict to a complete file; retry the molecule to read it again")
    if failed_controls and low_auc:
        reason_code: Optional[str] = "HIT_GATED_CONTROL_FAILED"
        reason: Optional[str] = (
            f"Hit calls withheld: control ROC-AUC is {auc_val:.2f} (<= {auc_threshold:.2f}) and "
            + (f"{unfinished_text}." if unfinished_only else f"designated positive control(s) failed ({named}).")
        )
    elif low_auc:
        reason_code = "HIT_GATED_LOW_AUC"
        reason = (
            f"Hit calls withheld: control ROC-AUC is {auc_val:.2f} (<= {auc_threshold:.2f} threshold; control separation is no better than random)."
        )
    elif failed_controls:
        reason_code = "HIT_GATED_CONTROL_FAILED"
        reason = f"Hit calls withheld: {unfinished_text}." if unfinished_only else f"Hit calls withheld: designated positive control(s) failed docking ({named})."
    else:
        reason_code = None
        reason = None

    raw_hit_count = len(hits)
    raw_hit_names = [r["ligand"] for r in (hits if hit_names_limit is None else hits[:hit_names_limit])]
    hit_gate = {
        "gated": gated,
        "reason_code": reason_code,
        "reason": reason,
        "auc": auc_val,
        "auc_threshold": auc_threshold,
        "raw_hits": raw_hit_count,
        "raw_hit_names": raw_hit_names,
        "raw_hit_names_truncated": len(raw_hit_names) < raw_hit_count,
        "failed_controls": failed_controls,
        "failed_control_codes": {name: code for name, code in failed_codes.items() if code},         # why each one is out, as its engine said it
    }
    out["hit_gated"] = gated
    out["hit_gate"] = hit_gate
    if gated:
        out["hits"] = 0
        out["hit_names"] = []
        out["hit_names_truncated"] = False
    else:
        out["hits"] = raw_hit_count
        out["hit_names"] = raw_hit_names
        out["hit_names_truncated"] = len(raw_hit_names) < raw_hit_count
    clustered_rows = [r for r in table.rows if isinstance(r.get("chemotype"), dict)]
    all_cids = {r["chemotype"]["cluster_id"] for r in clustered_rows}
    if all_cids:
        hit_cids = {r["chemotype"]["cluster_id"] for r in hits if isinstance(r.get("chemotype"), dict)}
        out["diversity"] = {
            "clusters": len(all_cids),
            "clustered": len(clustered_rows),
            "clusters_total": len(all_cids),
            "clusters_in_hits": len(hit_cids),
            "cutoff_tanimoto": 0.65,
            "method": "sphere_exclusion_circular_fp",
        }
    seed_entry = (out["seeds"] or {}).get(engine or "")
    seed_val = seed_entry.get("value") if isinstance(seed_entry, dict) else seed_entry
    replicates = len(seed_val) if isinstance(seed_val, (list, tuple)) and len(seed_val) > 1 else 1
    if out.get("control") and out["control"]["spread"].get("value") is not None:
        replicates = max(replicates, 2)
    out["how_sure"] = (
        {"replicates": replicates, "text": f"Docked across {replicates} seeds to measure stochastic spread."}
        if replicates > 1
        else {"replicates": 1, "text": "Docked once. Docking is random: re-run the top molecules with more seeds to measure the spread."}
    )
    return out


# ---- aggregates ----------------------------------------------------------------------------------
def histogram(values: Sequence[float], bins: int = 30) -> Dict[str, Any]:
    vals = [v for v in values if v is not None and math.isfinite(v)]
    if not vals:
        return {"edges": [], "counts": [], "n": 0}
    lo, hi = min(vals), max(vals)
    if hi == lo:
        return {"edges": [lo, hi], "counts": [len(vals)], "n": len(vals)}
    width = (hi - lo) / bins
    counts = [0] * bins
    for v in vals:
        counts[min(bins - 1, int((v - lo) / width))] += 1
    return {"edges": [lo + i * width for i in range(bins + 1)], "counts": counts, "n": len(vals)}


def histogram2d(points: Sequence[Tuple[float, float]], bins: int = 40) -> Dict[str, Any]:
    pts = [(x, y) for x, y in points if x is not None and y is not None and math.isfinite(x) and math.isfinite(y)]
    if not pts:
        return {"x_edges": [], "y_edges": [], "counts": [], "n": 0}
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    wx, wy = ((x1 - x0) / bins) or 1.0, ((y1 - y0) / bins) or 1.0
    counts = [[0] * bins for _ in range(bins)]
    for x, y in pts:
        counts[min(bins - 1, int((x - x0) / wx))][min(bins - 1, int((y - y0) / wy))] += 1
    return {"x_edges": [x0 + i * wx for i in range(bins + 1)], "y_edges": [y0 + i * wy for i in range(bins + 1)],
            "counts": counts, "n": len(pts)}


def ranks(values: Sequence[float], direction: str = "lower_better") -> List[float]:
    """Average ranks (1-based, 1 = best) with ties sharing the mean rank."""
    reverse = direction == "higher_better"
    order = sorted(range(len(values)), key=lambda i: values[i], reverse=reverse)
    out = [0.0] * len(values)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and values[order[j + 1]] == values[order[i]]:
            j += 1
        mean_rank = (i + j) / 2 + 1
        for k in range(i, j + 1):
            out[order[k]] = mean_rank
        i = j + 1
    return out


def spearman(xs: Sequence[float], ys: Sequence[float],
             dir_x: str = "lower_better", dir_y: str = "lower_better") -> Optional[float]:
    if len(xs) < 3 or len(xs) != len(ys):
        return None
    rx, ry = ranks(xs, dir_x), ranks(ys, dir_y)
    mx, my = sum(rx) / len(rx), sum(ry) / len(ry)
    cov = sum((a - mx) * (b - my) for a, b in zip(rx, ry))
    vx, vy = sum((a - mx) ** 2 for a in rx), sum((b - my) ** 2 for b in ry)
    if vx == 0 or vy == 0:
        return None
    return cov / math.sqrt(vx * vy)


def kendall_tau(xs: Sequence[float], ys: Sequence[float],
                dir_x: str = "lower_better", dir_y: str = "lower_better") -> Optional[float]:
    """Tie-corrected Kendall's tau-b over oriented ranks (`dir_x` / `dir_y`)."""
    n = len(xs)
    if n < 3 or n != len(ys):
        return None
    rx, ry = ranks(xs, dir_x), ranks(ys, dir_y)
    concordant = 0
    discordant = 0
    ties_x = 0
    ties_y = 0
    for i in range(n):
        for j in range(i + 1, n):
            dx = rx[i] - rx[j]
            dy = ry[i] - ry[j]
            if dx == 0 and dy == 0:
                continue
            elif dx == 0:
                ties_x += 1
            elif dy == 0:
                ties_y += 1
            elif (dx > 0 and dy > 0) or (dx < 0 and dy < 0):
                concordant += 1
            else:
                discordant += 1
    denom = math.sqrt((concordant + discordant + ties_x) * (concordant + discordant + ties_y))
    if denom == 0:
        return None
    return round((concordant - discordant) / denom, 4)


AGGREGATE_SECTIONS = ("distribution", "size", "agreement", "matrix", "overlap", "profile", "stability")
ROW_CAP = 20000                  # above this many points a scatter becomes 2D bins (UX_SPEC 6.3)


def aggregates(table: ResultsTable, top_n: int = 20, point_limit: int = ROW_CAP, charts: Optional[Iterable[str]] = None,
               bins: int = 30) -> Dict[str, Any]:
    """Server-computed bins, agreement and overlap for the charts of UX_SPEC 6.3, in the one shape of API_CONTRACT 8.10.

    `charts` names the sections to compute (`AGGREGATE_SECTIONS`); a section that was not asked for is absent. `profile` and
    `stability` are reserved: `{}` and `null` today, never an invented table.
    """
    wanted = set(charts) if charts else set(AGGREGATE_SECTIONS)
    engines = table.engines
    scores: Dict[str, Dict[str, float]] = {e: {} for e in engines}
    for row in table.rows:
        for e in engines:
            cell = row["engines"].get(e)
            if cell and cell["score_value"] is not None and math.isfinite(cell["score_value"]) and (cell.get("flex") or {}).get("valid", True):
                scores[e][row["ligand"]] = cell["score_value"]
    control, _chosen_by = reference_control(table, _main_direction(table))          # the same control the hit rule measures against
    out: Dict[str, Any] = {"engines": engines, "n": len(table.rows), "top_n": top_n, "row_cap": point_limit}
    if "distribution" in wanted:
        out["distribution"] = {
            e: {**histogram(list(scores[e].values()), bins), "unit": table.metrics.get(e, {}).get("unit"),
                "direction": table.metrics.get(e, {}).get("direction"),
                "control": scores[e].get(control["ligand"]) if control else None, "control_band": None}
            for e in engines}
    if "size" in wanted:
        out["size"] = {}
        for e in engines:
            rows = [(row["ligand"], row["flex"].get("free_bonds"), scores[e][row["ligand"]]) for row in table.rows
                    if row["ligand"] in scores[e] and row["flex"].get("free_bonds") is not None]
            pts = [(float(fb), float(score)) for _name, fb, score in rows]
            exact = len(pts) <= point_limit
            out["size"][e] = {"n": len(pts), "points": [list(p) for p in pts] if exact else None,
                              "names": [name for name, _fb, _score in rows] if exact else None,
                              "bins2d": None if exact else histogram2d(pts),
                              "slope_per_bond": {"value": 0.2983, "basis": TORSION_COEFFICIENT_SOURCE} if e == "autodock-gpu" else None}
    pairs: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for i, a in enumerate(engines):
        for b in engines[i + 1:]:
            common = sorted(set(scores[a]) & set(scores[b]))
            dir_a = table.metrics.get(a, {}).get("direction", "lower_better")
            dir_b = table.metrics.get(b, {}).get("direction", "lower_better")
            xa, xb = [scores[a][l] for l in common], [scores[b][l] for l in common]
            ra, rb = (ranks(xa, dir_a), ranks(xb, dir_b)) if common else ([], [])
            pts = list(zip(ra, rb))
            exact = len(common) <= point_limit
            pairs[(a, b)] = {"x": a, "y": b, "n": len(common), "spearman": spearman(xa, xb, dir_a, dir_b),
                             "rank_points": [list(p) for p in pts] if exact else None,
                             "names": list(common) if exact else None, "bins2d": None if exact else histogram2d(pts)}
    if "agreement" in wanted:
        out["agreement"] = list(pairs.values())
    if "matrix" in wanted:
        index = {e: i for i, e in enumerate(engines)}
        rho: List[List[Optional[float]]] = [[None] * len(engines) for _ in engines]
        counts: List[List[int]] = [[0] * len(engines) for _ in engines]
        for e in engines:
            i = index[e]
            counts[i][i] = len(scores[e])
            rho[i][i] = 1.0 if len(scores[e]) >= 3 else None             # a rank correlation of fewer than three molecules says nothing
        for (a, b), pair in pairs.items():
            i, j = index[a], index[b]
            rho[i][j] = rho[j][i] = pair["spearman"]
            counts[i][j] = counts[j][i] = pair["n"]
        out["matrix"] = {"engines": list(engines), "spearman": rho, "n": counts}
    if "overlap" in wanted:
        tops: Dict[str, set] = {}
        for e in engines:
            direction = table.metrics.get(e, {}).get("direction", "lower_better")
            ordered = sorted(scores[e].items(), key=lambda kv: kv[1] if direction == "lower_better" else -kv[1])
            tops[e] = {l for l, _ in ordered[:top_n]}
        members: Dict[str, List[str]] = {}
        for name in sorted(set().union(*tops.values()) if tops else set()):
            key = "&".join(sorted(e for e in tops if name in tops[e]))
            members.setdefault(key, []).append(name)
        out["overlap"] = {"n": top_n, "sets": {key: len(names) for key, names in sorted(members.items())},
                          "members": dict(sorted(members.items()))}
    if "profile" in wanted:
        out["profile"] = {}
    if "stability" in wanted:
        rep_meta = (table.run.get("meta") or {}).get("replicates")
        if isinstance(rep_meta, dict) and rep_meta:
            out["stability"] = rep_meta
        else:
            out["stability"] = None
    return out


# ---- contacts (distance only) ----------------------------------------------------------------------
_KNOWN_ELEMENTS = frozenset({
    "C", "N", "O", "S", "H", "D", "P", "F", "Cl", "Br", "I", "B", "Si", "Se",
    "Zn", "Mg", "Fe", "Ca", "Na", "K", "Cu", "Mn", "Co", "Ni", "Cd", "Hg",
})
_AD_TYPE_ELEMENTS = {
    "A": "C", "C": "C", "G0": "C", "G1": "C", "CG0": "C", "CG1": "C",
    "HD": "H", "H": "H", "HS": "H",
    "N": "N", "NA": "N", "NS": "N",
    "O": "O", "OA": "O", "OS": "O", "W": "O",
    "S": "S", "SA": "S",
    "CL": "Cl", "BR": "Br", "ZN": "Zn", "MG": "Mg", "FE": "Fe",
    "CA": "Ca", "MN": "Mn", "CU": "Cu", "NI": "Ni", "CO": "Co",
    "SI": "Si", "SE": "Se",
}


def parse_atoms(text: str) -> List[Dict[str, Any]]:
    """ATOM/HETATM records of a PDB or PDBQT: name, residue, chain, number, element, coordinates."""
    atoms = []
    for line in text.splitlines():
        if not line.startswith(("ATOM", "HETATM")) or len(line) < 54:
            continue
        try:
            x, y, z = float(line[30:38]), float(line[38:46]), float(line[46:54])
        except ValueError:
            continue
        name = line[12:16].strip()
        resname = line[17:20].strip()
        raw_el = line[76:78].strip() if len(line) >= 78 else ""
        raw_tail = line[76:].strip() if len(line) > 76 else ""
        cap_el = raw_el.capitalize()
        if raw_tail.upper() in _AD_TYPE_ELEMENTS and len(raw_tail) <= 3:
            element = _AD_TYPE_ELEMENTS[raw_tail.upper()]
        elif cap_el in _KNOWN_ELEMENTS:
            element = cap_el
        else:
            clean = name.lstrip("0123456789")
            two = clean[:2].upper()
            if two in ("CL", "BR", "SI", "SE"):
                element = two.capitalize()
            elif line.startswith("HETATM") and two in _AD_TYPE_ELEMENTS and resname.upper() == two:
                element = two.capitalize()
            else:
                element = (clean[:1].upper() if clean else "C")
        atoms.append({"name": name, "resname": resname, "chain": line[21:22].strip(), "resnum": line[22:27].strip(),
                      "element": element, "x": x, "y": y, "z": z, "line": line})
    return atoms


def contacts(receptor_atoms: Sequence[Dict[str, Any]], ligand_atoms: Sequence[Dict[str, Any]], cutoff: float = 4.0,
             heavy_only: bool = True) -> Dict[str, Any]:
    """Residues within `cutoff` angstrom of the pose, labelled as a distance-only observation (UX_SPEC 6.4)."""
    lig = [a for a in ligand_atoms if not heavy_only or a["element"] != "H"]
    if not lig:
        return {"cutoff_angstrom": cutoff, "label": "distance only: not a hydrogen-bond claim", "residues": [], "pairs": []}
    xs, ys, zs = [a["x"] for a in lig], [a["y"] for a in lig], [a["z"] for a in lig]
    box = (min(xs) - cutoff, max(xs) + cutoff, min(ys) - cutoff, max(ys) + cutoff, min(zs) - cutoff, max(zs) + cutoff)
    pairs = []
    for r in receptor_atoms:
        if heavy_only and r["element"] == "H":
            continue
        if not (box[0] <= r["x"] <= box[1] and box[2] <= r["y"] <= box[3] and box[4] <= r["z"] <= box[5]):
            continue
        for a in lig:
            d = math.sqrt((r["x"] - a["x"]) ** 2 + (r["y"] - a["y"]) ** 2 + (r["z"] - a["z"]) ** 2)
            if d <= cutoff:
                pairs.append({"chain": r["chain"], "resnum": r["resnum"], "resname": r["resname"], "receptor_atom": r["name"],
                              "receptor_element": r["element"], "ligand_atom": a["name"], "ligand_element": a["element"],
                              "ligand_atom_index": a.get("index"), "distance_angstrom": round(d, 2)})
    residues: Dict[Tuple[str, str, str], Dict[str, Any]] = {}
    for p in pairs:
        key = (p["chain"], p["resnum"], p["resname"])
        entry = residues.setdefault(key, {"chain": p["chain"], "resnum": p["resnum"], "resname": p["resname"],
                                          "min_distance_angstrom": p["distance_angstrom"], "pairs": 0})
        entry["pairs"] += 1
        entry["min_distance_angstrom"] = min(entry["min_distance_angstrom"], p["distance_angstrom"])
    return {"cutoff_angstrom": cutoff, "label": "distance only: not a hydrogen-bond claim",
            "residues": sorted(residues.values(), key=lambda r: r["min_distance_angstrom"]),
            "pairs": sorted(pairs, key=lambda p: p["distance_angstrom"])}


# ---- explain -------------------------------------------------------------------------------------
def _two_figures(x: float) -> int:
    """A ratio to two significant figures as a whole number (29.2 is 29, 853 is 850): the precision a Ki range deserves."""
    return int(float(f"{x:.2g}"))


def _ki_how_sure(rng: Optional[Tuple[float, float, float]]) -> str:
    """What a score error of SCORE_UNCERTAINTY_KCAL does to Ki. `rng` is `ki_range`: Ki at dG - error, at dG, at dG + error. Each end is
    a factor of exp(error / RT) (29 for 2 kcal/mol) from the middle, so the two printed numbers are that squared apart (about 850)."""
    if not rng:
        return "no finite score to derive it from."
    low, centre, high = rng
    text = f"A ±{SCORE_UNCERTAINTY_KCAL:g} kcal/mol score error"
    if 0 < low and centre > 0 and math.isfinite(high):
        return (f"{text} moves Ki about {_two_figures(high / centre)}-fold either way: {format_ki(low)} to {format_ki(high)}, "
                f"a span of about {_two_figures(high / low)}-fold from the low to the high end.")
    return f"{text} gives Ki from {format_ki(low)} to {format_ki(high)}."


def explain(field: str, cell: Dict[str, Any], engine: str, row: Dict[str, Any], run: Dict[str, Any]) -> Dict[str, Any]:
    """The five-part provenance text of one figure (UX_SPEC 6.4): what, how, how sure, compare with, source."""
    meta = run.get("meta") or {}
    seeds = (meta.get("seeds") or {}).get(engine) or {}
    version = cell.get("engine_version") or (meta.get("versions") or {}).get(engine)
    flex = cell.get("flex") or {}
    confirmed = flex.get("engine_confirmed") or {}
    free = flex.get("free_bonds")
    source = f"{engine} {version or 'version not recorded'}, seed {seeds.get('value', 'not recorded')}, plan {run.get('plan_id') or 'none'}"
    if confirmed.get("basis") == "engine":
        source += f", engine confirmed {confirmed.get('value')} free bonds"
    elif free is not None:
        source += f", {free} free bonds written ({engine} does not confirm the count)"
    other = [e for e in (row.get("engines") or {}) if e != engine]
    compare = (f"Only {engine} scores from this screen (same protein, box and torsion model)."
               + (f" Not with {', '.join(other)}'s." if other else ""))
    if field == "score":
        what = score_metadata(engine, run, cell).get("what", "The engine's primary score.")
        direction = cell.get("direction")
        what += " Lower is better." if direction == "lower_better" else " Higher is better." if direction == "higher_better" else ""
        term = (cell.get("extras") or {}).get("torsional_term_kcal", {}).get("value")
        how = "Estimated by the engine's scoring function."
        if term is not None and free is not None:
            how += f" Includes {term:+.2f} kcal/mol for {free} free bonds ({free} × 0.2983)."
        sure = ""
        if engine == "autodock-gpu":
            value = cell["score"].get("value")
            rng = ki_range(value) if value is not None else None
            sure = f"about ±{SCORE_UNCERTAINTY_KCAL:g} kcal/mol for this kind of score."
            if rng:
                sure += f" As Ki: {format_ki(rng[1])} ({format_ki(rng[0])} to {format_ki(rng[2])})."
            unc = cell["score"].get("uncertainty")
            if unc:
                sure += f" Run energies in this docking ranged from {unc['low']:.2f} to {unc['high']:.2f} kcal/mol (same seed)."
        else:
            sure = "No calibrated uncertainty is available for this score in this version."
        stop = cell.get("stop") or {}
        if stop.get("text"):
            sure += f" Search ended: {stop['text']}."
        return {"field": field, "what": what, "how": how, "how_sure": sure, "compare_with": compare, "source": source}
    if field == "ki_uM":
        value = cell["score"].get("value")
        rng = ki_range(value) if value is not None else None
        return {"field": field, "what": "Inhibition constant estimated from the binding free energy.",
                "how": "Ki = exp(ΔG / RT), T = 298.15 K, R = 1.98719e-3 kcal/(mol K).",
                "how_sure": _ki_how_sure(rng), "compare_with": compare, "source": source}
    if field in ("torsional_term_kcal", "score_without_torsional_term"):
        return {"field": field, "what": "The torsional free-energy term AutoDock adds for the bonds it moved (or the score without it).",
                "how": f"{free} free bonds × 0.2983 kcal/mol, as printed in the DLG." if free is not None else "Read from the DLG breakdown.",
                "how_sure": "Exact: it is a bookkeeping term, not a measurement. Rankings across different free-bond counts are biased unless it is shown.",
                "compare_with": compare, "source": source}
    if field == "ligand_efficiency":
        heavy = row.get("heavy_atoms")
        q = row.get("formal_charge")
        charge_caution = (
            f" Caution: this protomer carries formal charge {q:+d}; docking scores include uncalibrated formal-charge electrostatics, so LE is not directly comparable across charge states."
            if isinstance(q, int) and q != 0
            else ""
        )
        return {"field": field, "what": "Ligand Efficiency (LE): predicted binding free energy per non-hydrogen heavy atom (higher is better).",
                "how": f"LE = −ΔG / {heavy or 'N_heavy'} heavy atoms (or 1.364 × pKd / N_heavy at 298.15 K).",
                "how_sure": "Propagates the uncertainty of the underlying docking score divided by heavy-atom count; corrects for raw molecular-size inflation." + charge_caution,
                "compare_with": f"Other ligands scored by {engine} on this target; compact lead-like binders typically exceed 0.30 kcal/(mol·atom).",
                "source": source}
    if field == "lle":
        q = row.get("formal_charge")
        charge_caution = (
            f" Caution: this protomer carries formal charge {q:+d}; Crippen logP is calculated on the charged species (e.g. phenolate [O−] lowers logP and inflates LLE) rather than neutral cLogP or logD."
            if isinstance(q, int) and q != 0
            else ""
        )
        return {"field": field, "what": "Lipophilic Ligand Efficiency (LLE / LipE): predicted potency minus lipophilicity (pKd − logP, higher is better).",
                "how": f"LLE = pKd_equiv − logP (with logP = {row.get('logp') if row.get('logp') is not None else 'estimated'}).",
                "how_sure": "Derived from the engine's score and calculated logP; highlights potency gained via specific polar interactions rather than lipophilic bulk." + charge_caution,
                "compare_with": f"Other ligands scored by {engine} on this target.",
                "source": source}
    fig = (cell.get("extras") or {}).get(field)
    meta_e = EXTRA_META.get(field, {})
    return {"field": field, "what": f"{field} as reported by {engine}" + (f" ({meta_e.get('unit')})" if meta_e.get("unit") else "") + ".",
            "how": "Read from the engine's output file; not computed by Ligandry.",
            "how_sure": "As reported; no uncertainty is published for this quantity." if fig else "not available: the engine did not report it.",
            "compare_with": compare, "source": source}


# ---- CSV (API_CONTRACT 8.10; shared by results.csv and the export zip) ---------------------------------
ADDED_CSV_COLUMNS = (
    "status", "error", "code", "state", "flex_mode", "flex_free_bonds", "flex_rdkit", "flex_frozen_by_user",
    "flex_flags", "flex_options_hash", "flex_engine_confirmed", "flex_basis", "torsional_term_kcal", "seed",
    "stop_reason", "control_role", "formal_charge", "protonation_label", "protonation_ph", "protonation_probability",
    "receptor_mode", "waters_excluded", "validity_outcome", "non_donor_metal_clash", "record_hash",
)


def csv_cell(value: Any, guard: bool = True) -> str:
    """One CSV cell. `guard=False` leaves text as it is, for a workbook, whose text cells are never read as formulas."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"           # booleans are lower-case in every export (UX_SPEC 6.10)
    if isinstance(value, float):
        if math.isnan(value):
            return "NaN"
        if math.isinf(value):
            return "inf" if value > 0 else "-inf"
        return repr(value)
    if isinstance(value, (list, tuple)):
        text = "|".join(str(v) for v in value)
    elif isinstance(value, str):
        text = value
    else:
        return str(value)
    return csv_text_cell(text) if guard else text


def _row_state(row: Dict[str, Any], main_engine: Optional[str]) -> str:
    """`value|missing|not_applicable|nonfinite|failed|skipped` of the molecule's main score (the state column)."""
    cell = row["engines"].get(main_engine or "") or {}
    state = (cell.get("score") or {}).get("state", "missing")
    if cell.get("status") == "skipped":
        return "skipped"
    return {"zero": "value", "estimated": "value", "pending": "missing"}.get(state, state)


def _cached_validity_for_cell(run: Dict[str, Any], cell: Dict[str, Any]) -> Tuple[Optional[str], Optional[bool]]:
    run_id = run.get("id")
    key = cell.get("key")
    if not run_id or not key:
        return None, None
    try:
        from .api.runstate import run_dir
        from .validity import cached_summary
        rdir = run_dir(str(run_id))
        if not rdir.is_dir():
            return None, None
        pose_n = 1
        pose_id = cell.get("pose_id")
        if isinstance(pose_id, str) and "-" in pose_id:
            tail = pose_id.rsplit("-", 1)[-1]
            if tail.isdigit():
                pose_n = int(tail)
        cached = cached_summary(rdir, {"key": key}, pose_n)
        if not cached:
            return None, None
        return cached.get("outcome"), cached.get("non_donor_metal_clash")
    except Exception:                                                    # noqa: BLE001  export/CSV never fails on missing cache
        return None, None


def added_columns(row: Dict[str, Any], run: Dict[str, Any], main_engine: Optional[str], guard: bool = True) -> List[str]:
    flex = row.get("flex") or {}
    errors = [f"{e}: {c.get('error')}" for e, c in row["engines"].items() if c.get("error")]
    codes = [c.get("code") for c in row["engines"].values() if c.get("code")]
    confirmed = flex.get("engine_confirmed")
    if isinstance(confirmed, dict) and "value" in confirmed:
        confirmed_value, basis = confirmed.get("value"), confirmed.get("basis")
    elif isinstance(confirmed, dict):
        parts = [(e, c) for e, c in confirmed.items() if isinstance(c, dict)]
        engine_part = next((c for e, c in parts if e == main_engine), parts[0][1] if parts else {})
        confirmed_value, basis = engine_part.get("value"), engine_part.get("basis")
    else:
        confirmed_value, basis = None, None
    main = row["engines"].get(main_engine or "") or {}
    torsional = ((main.get("extras") or {}).get("torsional_term_kcal") or {}).get("value")
    seeds = ((run.get("meta") or {}).get("seeds") or {}).get(main_engine or "", {})
    seed = main.get("seeds") or (seeds.get("value") if isinstance(seeds, dict) else None)
    stop = main.get("stop")
    stop_reason = (stop.get("reason") or stop.get("text")) if isinstance(stop, dict) else (stop if isinstance(stop, str) else None)
    control_role = row.get("control") or row.get("role")
    prot = row.get("protonation") if isinstance(row.get("protonation"), dict) else {}
    val_outcome, nd_clash = _cached_validity_for_cell(run, main)
    return [csv_cell(v, guard) for v in (
        row.get("status"), " | ".join(errors), codes[0] if codes else None, _row_state(row, main_engine),
        flex.get("mode"), flex.get("free_bonds"), flex.get("rdkit"), flex.get("frozen_by_user"),
        flex.get("flags") or [], flex.get("options_hash"), confirmed_value, basis, torsional,
        seed if not isinstance(seed, list) else "|".join(str(x) for x in seed),
        stop_reason, control_role, row.get("formal_charge"),
        prot.get("label"), prot.get("ph"), prot.get("probability"),
        main.get("receptor_mode"), main.get("waters_excluded"),
        val_outcome, nd_clash, run.get("record_hash"),
    )]


def csv_header_comments(run: Dict[str, Any], sentence: Optional[str] = None, table: Optional[ResultsTable] = None) -> List[str]:
    meta = run.get("meta") or {}
    record = run.get("record") if isinstance(run.get("record"), dict) else {}
    seeds = {e: (s or {}).get("value") for e, s in (meta.get("seeds") or {}).items()}
    lines = [
        f"# Ligandry results for screen {run.get('name')} ({run['id']})",
        f"# {sentence or record.get('sentence_plain') or ''}".rstrip(),
        f"# plan_hash {run.get('plan_hash') or record.get('plan_hash') or 'none'}; record_hash {run.get('record_hash') or 'not sealed'}",
        f"# versions {json.dumps({k: v for k, v in (meta.get('versions') or {}).items() if k != 'autogrid'}, default=str)}",
        f"# seeds {json.dumps(seeds)}",
    ]
    if table is not None:
        units_map = {
            f"{e}.score": {"unit": m.get("unit"), "direction": m.get("direction")}
            for e, m in table.metrics.items()
        }
        for key, em in EXTRA_META.items():
            if any(key in (c.get("extras") or {}) for r in table.rows for c in r["engines"].values()):
                units_map[key] = {"unit": em.get("unit"), "direction": em.get("direction")}
        lines.append(f"# units {json.dumps(units_map)}")
        rec_modes = {}
        for e in table.engines:
            sample = next((r["engines"].get(e) for r in table.rows if r["engines"].get(e)), None)
            if sample:
                rec_modes[e] = {
                    "receptor_mode": sample.get("receptor_mode"),
                    "waters_excluded": sample.get("waters_excluded"),
                }
        if rec_modes:
            lines.append(f"# receptor {json.dumps(rec_modes)}")
        census = search_census(table)
        if census:
            lines.append(f"# search_census {json.dumps(census)}")
        sum_doc = summary(table)
        if sum_doc.get("hit_gate"):
            lines.append(f"# hit_gate {json.dumps(sum_doc['hit_gate'])}")
    lines.append("# booleans lower-case; NaN written NaN; missing empty; state says why a cell is empty")
    return lines


class _CsvWriter:
    """`csv.writer` with `\\n` row ends that always quotes a cell holding a carriage return.

    Python 3.10 quotes a cell for the characters of the row terminator only, so with `\\n` a bare `\\r` in a molecule name went out
    unquoted and a reader split the row at it (3.11 and later quote it). A row with such a cell is written with every cell quoted."""

    def __init__(self, buf: io.StringIO) -> None:
        self._plain = csv.writer(buf, lineterminator="\n")
        self._quoted = csv.writer(buf, lineterminator="\n", quoting=csv.QUOTE_ALL)

    def writerow(self, cells: Sequence[Any]) -> Any:
        cells = list(cells)
        return (self._quoted if any(isinstance(c, str) and "\r" in c for c in cells) else self._plain).writerow(cells)


def csv_text(run: Dict[str, Any], table: ResultsTable, score_table: Optional[Dict[str, Dict[str, Optional[float]]]] = None,
             terms: Optional[Sequence[Any]] = None, method: str = "minmax", names: Optional[Sequence[str]] = None,
             header_comments: bool = False, bom: bool = False) -> str:
    """The results CSV: the existing columns and order first (`ligand`, then `<engine>.score` and `<engine>.<extra>` sorted;
    with a recipe `ligand,combined_score,complete,<sources>`), then the added columns of API_CONTRACT 8.10."""
    from . import consensus
    if score_table is None:                                      # the shaped rows carry the same numbers (invalid rows stay None)
        score_table = {}
        for row in table.rows:
            cells = score_table.setdefault(row["ligand"], {})
            for engine, cell in row["engines"].items():
                if cell.get("status") == "pending" or (cell.get("status") == "missing" and not cell.get("extras")):
                    continue
                cells[f"{engine}.score"] = cell.get("score_value")
                if cell.get("status") == "done" and cell.get("score_value") is not None:
                    for key, fig in (cell.get("extras") or {}).items():
                        cells[f"{engine}.{key}"] = fig.get("value") if isinstance(fig, dict) else None
    wanted = None if names is None else set(names)
    rows_by_name = {r["ligand"]: r for r in table.rows}
    buf = io.StringIO()
    writer = _CsvWriter(buf)
    if header_comments:
        for line in csv_header_comments(run, table=table):
            buf.write(line + "\n")
    main = table.main_engine
    if terms:
        sources = [t.source for t in terms]
        writer.writerow(["ligand", "combined_score", "complete"] + sources + list(ADDED_CSV_COLUMNS))
        same_recipe = table.recipe is not None and table.recipe["signature"] == recipe_signature(terms, method)[1]
        for r in (table.ranking if same_recipe else consensus.combine(score_table, terms, method)):       # a recipe view has combined it already
            if wanted is not None and r["ligand"] not in wanted:
                continue
            row = rows_by_name.get(r["ligand"])
            writer.writerow([csv_cell(r["ligand"]), csv_cell(r["combined_score"]), csv_cell(r["complete"])] + [csv_cell(r.get(s)) for s in sources]
                            + (added_columns(row, run, main) if row else [""] * len(ADDED_CSV_COLUMNS)))
    else:
        columns = sorted({k for row in score_table.values() for k in row})
        writer.writerow(["ligand"] + columns + list(ADDED_CSV_COLUMNS))
        ordered = [r["ligand"] for r in table.sort(table.rows, None)] if names is None else list(names)
        ordered_set = set(ordered)                                       # once: a set built for every row made this quadratic
        seen = set()
        for ligand in ordered + [l for l in score_table if l not in ordered_set]:
            if ligand in seen or (wanted is not None and ligand not in wanted):
                continue
            seen.add(ligand)
            values = score_table.get(ligand, {})
            row = rows_by_name.get(ligand)
            writer.writerow([csv_cell(ligand)] + [csv_cell(values.get(c)) for c in columns]
                            + (added_columns(row, run, main) if row else [""] * len(ADDED_CSV_COLUMNS)))
    text = buf.getvalue()
    return ("\ufeff" + text) if bom else text
