"""From a request to a Plan, and from a Plan to what the runner launches (API_CONTRACT 7.2, 8.1).

`plan_from_legacy` turns the legacy `POST /api/runs` body into a Draft so it passes the same audit and Decision gate as
the wizard (FX-7, U7, MD18); `run_config` turns an approved Plan into the configuration `ligandry.api.runs._launch`
hands the Campaign (the legacy `RunIn` shape plus the plan's flexibility, overrides, per-engine file choice, the audit
folder to adopt prepared files from, and the skips every Decision decided). Nothing here decides anything scientific:
it carries the Plan's answers.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from ..engines import REGISTRY
from .models import Ack, Draft, DecisionAnswer, EngineDraft, FlexibilityDraft, LigandDraft, MoleculesDraft, PocketDraft, REMAINDER_ANSWERS, TargetDraft
from .plan import PlanContext, compute_plan
from .presets import bucket_settings, msa_of_answer

LEGACY_OPTIONS = {"dock_as_supplied": "dock_rigid", "dock_as_is": "dock_as_is", "leave_out": "leave_out", "re_prepare": "re_prepare",
                  "dock_rigid": "dock_rigid"}


def conformer_seed_of(*candidates: Any, default: int = 42) -> int:
    """The first of `candidates` that is set, else `default`: 0 is a seed like any other (`or` read it as unset and prepared the molecules with
    another seed than the audit, the options hash and the Methods text named)."""
    return int(next((c for c in candidates if c is not None), default))


def reads_a_file(config: Dict[str, Any], engines: Optional[Dict[str, Any]] = None) -> bool:
    """True when a selected engine reads a prepared ligand file (then the audit gate applies; API_CONTRACT 1.8)."""
    registry = engines if engines is not None else REGISTRY
    for e in config.get("engines", []):
        engine = registry.get(e.get("engine_id") or e.get("id"))
        if engine is not None and tuple(getattr(engine, "ligand_formats", ()) or ()):
            return True
    return False


def plan_from_legacy(config: Dict[str, Any]) -> Draft:
    """The implicit draft of a legacy body (`RunIn` plus the additive `flexibility`, `receptor_id`/`target_id`, `seeds`)."""
    flexibility = dict(config.get("flexibility") or {})
    ack = flexibility.get("ack")
    ligands = [LigandDraft(name=l["name"], smiles=l.get("smiles"), sequence=l.get("sequence"), path=l.get("path"))
               for l in config.get("ligands") or []]
    seeds = config.get("seeds") or {}
    engines = []
    for e in config.get("engines", []):
        eid = e.get("engine_id") or e.get("id")
        params = dict(e.get("params") or {})
        engine_seeds = list(seeds.get(eid) or ([params["seed"]] if "seed" in params else []))
        engines.append(EngineDraft(id=eid, use=True, preset="custom", params=params, workers=e.get("workers"),
                                   batch_size=e.get("batch_size"), timeout_s=e.get("timeout"), seeds=engine_seeds))
    decisions: Dict[str, DecisionAnswer] = {}
    for kind, answers in (config.get("decisions") or {}).items():
        if not isinstance(answers, dict):
            continue
        if "option" in answers and all(isinstance(v, str) for v in answers.values()) and set(answers) <= {"option", "reason", "at"}:
            decisions[kind] = DecisionAnswer(option=LEGACY_OPTIONS.get(answers["option"], answers["option"]), reason=answers.get("reason"))
            continue
        for name, option in answers.items():
            if not isinstance(option, str):
                continue
            key = kind if name == "*" or kind in ("supplied_pdbqt", "over_limit_remainder", "rigid_ack") else f"{kind}:{name}"
            decisions[key] = DecisionAnswer(option=LEGACY_OPTIONS.get(option, option))
    box = config.get("box") or None
    draft = Draft(
        name=config.get("name") or "screen",
        target=TargetDraft(receptor_id=config.get("receptor_id") or config.get("target_id"), path=config.get("receptor"),
                           ph=float(config.get("ph", 7.4))),
        pocket=PocketDraft(center=list(box["center"]) if box else None, size=list(box["size"]) if box else None,
                           spacing=float(config.get("grid_spacing", 0.375))),
        molecules=MoleculesDraft(library_id=config.get("library_id") or None, ligands=ligands, controls=list(config.get("controls") or [])),
        engines=engines,
        flexibility=FlexibilityDraft(**{k: v for k, v in flexibility.items() if k != "ack"}, ack=Ack(**ack) if isinstance(ack, dict) else None),
        decisions=decisions)
    return draft


def build(draft: Draft, ctx: PlanContext) -> Tuple[Dict[str, Any], List[Dict[str, Any]], Dict[str, Any]]:
    """`compute_plan` as documents."""
    plan, ledger, private = compute_plan(draft, ctx)
    return plan.model_dump(), ledger, private


def remainder_policy_of(plan: Dict[str, Any]) -> Optional[str]:
    """What the run does with the molecules a sampled audit did not check, once it finds them over an engine's limit: the Plan's
    `flexibility.audit.remaining_policy`, when the audit was a sample and the answer is one the run carries out (`runner.EngineRun.remainder_policy`).
    A full audit leaves nothing to a policy, and an answer that is not offered any more (a Plan stored before `pause_and_ask` was taken away) is no
    answer."""
    audit = (plan.get("flexibility") or {}).get("audit") or {}
    policy = audit.get("remaining_policy")
    return policy if audit.get("method") == "stratified_sample" and policy in REMAINDER_ANSWERS else None


def params_of(plan: Dict[str, Any], engine_id: str, params: Dict[str, Any]) -> Dict[str, Any]:
    """`params` of an engine as the run is given them: the Plan's own, with what its answered Decisions stand for in them. Boltz-2's `msa` comes from the
    answer to its alignment question (`presets.msa_of_answer`): `colabfold` is the ColabFold server, `skip` is no alignment. `compute_plan` already puts it
    there; this keeps a Plan stored before that (answered, with no `msa` in its parameters) to its answer as well, so the engine's own default never decides
    whether the protein's sequence is sent to api.colabfold.com. A screen with no answer sends nothing (`engines.boltz2.NO_SERVER` is what the engine does
    without the setting)."""
    if engine_id == "boltz2" and not params.get("msa"):
        answered = next(((d.get("answered_by") or {}).get("option") for d in plan.get("decisions") or [] if d.get("id") == f"msa_server:{engine_id}"), None)
        value = msa_of_answer(answered)
        if value:
            return {**params, "msa": value}
    return params


def bands_of(engine_plan: Dict[str, Any]) -> Dict[str, Any]:
    """`bucket_bounds` and `bucket_params` for the run configuration of a Plan's engine: the values the Plan shows for each band of free bonds
    (`engines[].buckets[]`), which the run gives to the batches of that band (`runner.EngineRun.params_for`). {} unless the bands differ: an engine
    with one set of values runs with `params` alone. Both builders of a run configuration call this, so what the Plan shows is what runs."""
    return bucket_settings(engine_plan.get("id") or engine_plan.get("engine_id") or "", (engine_plan.get("preset") or {}).get("id") or "balanced",
                           engine_plan.get("buckets"))


def checked_by_plan(ledger: Sequence[Dict[str, Any]]) -> List[str]:
    """The names of the molecules the plan audited (its ledger rows say so): the rest are what the run is left to find out."""
    return sorted(row["name"] for row in ledger if row.get("audited"))


def run_config(plan: Dict[str, Any], private: Dict[str, Any], draft: Optional[Dict[str, Any]] = None,
               name: Optional[str] = None, ledger: Optional[Sequence[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """What `POST /api/runs` launches for an approved Plan: the legacy `RunIn` shape plus the Plan's facts.

    The answer to what happens to the molecules a sampled audit did not check goes to every engine (`remainder_policy`); with `skip_and_list` and the
    plan's `ledger` it comes with the names the plan did check (`audited_by_plan`), which are not that remainder."""
    draft = draft or {}
    remainder = remainder_policy_of(plan)
    engines = []
    for ep in plan.get("engines", []):
        if not ep.get("use", True):
            continue
        estimate = (ep.get("estimate") or {}).get("per_ligand_s") or {}
        engines.append({"engine_id": ep["id"], "params": params_of(plan, ep["id"], dict((private.get("engine_params") or {}).get(ep["id"]) or ep.get("params") or {})),
                        "workers": ep.get("workers") or 1, "batch_size": ep.get("batch_size"), "timeout": ep.get("timeout_s"),
                        "seconds_per_ligand": estimate.get("high"), "skip": dict((private.get("skips") or {}).get(ep["id"]) or {}),
                        "seeds": list(ep.get("seeds") or []), "remainder_policy": remainder, **bands_of(ep)})
    receptor = private.get("prepared_receptor_path") or private.get("receptor_path")
    library_id = private.get("library_id")
    ligands = [] if library_id else [{k: l.get(k) for k in ("name", "smiles", "sequence", "path")} for l in private.get("ligands") or []]
    answers = {did: {"option": a.get("option"), **({"reason": a["reason"]} if a.get("reason") else {})}
               for did, a in (draft.get("decisions") or {}).items() if isinstance(a, dict) and a.get("option")}
    conformer_seed = conformer_seed_of(private.get("seed"), (plan.get("molecules") or {}).get("shape_seed"))
    return {"name": name or plan.get("name") or draft.get("name") or "screen", "receptor": receptor, "target_id": private.get("receptor_id"),
            "ligands": ligands, "library_id": library_id, "engines": engines, "box": private.get("box"),
            "ph": private.get("ph", 7.4), "grid_spacing": private.get("spacing", 0.375), "controls": list(private.get("controls") or []),
            "controls_first": bool(private.get("controls_first", (draft.get("trust_checks") or {}).get("controls_first", False))),
            "redock": bool(private.get("redock", (draft.get("trust_checks") or {}).get("redock", False))),
            "decisions": answers, "tags": [], "notes": None,
            "flexibility": private.get("flexibility"), "overrides": private.get("overrides") or {}, "reads_file": private.get("reads_file") or {},
            "retype": {name: list(serials) for name, serials in (private.get("retype") or {}).items()},
            "retype_rule": private.get("retype_rule"),
            "ligand_dir": private.get("ligand_dir"), "plan_id": plan.get("plan_id"), "plan_hash": plan.get("plan_hash"),
            "draft_id": plan.get("draft_id"), "seeds": plan.get("seeds") or {}, "conformer_seed": conformer_seed,
            **({"audited_by_plan": checked_by_plan(ledger)} if remainder == "skip_and_list" and ledger is not None else {})}
