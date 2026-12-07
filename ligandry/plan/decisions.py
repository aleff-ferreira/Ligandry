"""Decision cards with their final copy (UX_SPEC 5.7, 4.1, 4.4, 4.6) and the rules for answering them.

A Decision is never auto-applied and no risky option is ever preselected; the recommended option, when one exists, is
marked and is always the safe one. Answers come from the draft (`decisions[id] = {option, at, reason}`) or from a named
Policy; an answer that opens the rigid path needs the acknowledgement record (I4).
"""

from __future__ import annotations

from typing import Collection, Dict, List, Optional, Sequence, Tuple

from ..messages import load
from . import copy
from .metals import COORDINATION_REACH
from .models import Ack, Affects, AnsweredBy, Decision, DecisionAnswer, DecisionOption, Fix, RIGID_ACK_TEXT_VERSION, pointer_token

NON_RESOLVING = {"freeze_to_fit"}               # an answer that opens the assistant; the Decision stays open until the molecules fit
MAX_NAMES = 50


def _patch(decision_id: str, option_id: str) -> List[dict]:
    """The answer as a JSON Patch. The id of some Decisions holds a molecule's name (`rigid_body_found:<name>`), so it is escaped as one segment of the
    path (RFC 6901): a name with a `/` or a `~` was read as several segments and the browser skipped the operation."""
    return [{"op": "add", "path": f"/decisions/{pointer_token(decision_id)}", "value": {"option": option_id}}]


def _option(decision_id: str, option_id: str, label: str, consequence: str, **kw) -> DecisionOption:
    return DecisionOption(id=option_id, label=label, consequence=consequence, patch=_patch(decision_id, option_id), **kw)


def _names(names: Sequence[str]) -> List[str]:
    """The names a Decision lists for display: the first MAX_NAMES. The answer is about every molecule (`_about`), never only about these."""
    return list(names)[:MAX_NAMES]


def _about(names: Sequence[str]) -> dict:
    """The keyword arguments that tie a Decision to its molecules: the short list for display and the complete list the answer is applied to
    (`Decision.affected`). With 60 molecules over a limit and "skip them for the engine" answered, all 60 are skipped, not the 50 that are named."""
    return {"ligands": _names(names), "affected": list(names)}


def _affects(names: Sequence[str], engines: Optional[List[str]] = None) -> Affects:
    """API_CONTRACT 2.3: the names travel when 20 or fewer."""
    names = list(names)
    return Affects(ligands=len(names), engines=list(engines or []), ligand_names=names if len(names) <= 20 else None)


def rigid_body_found(name: str, candidates: int, has_structure: bool, cause: Optional[str] = None) -> Decision:
    did = f"rigid_body_found:{name}"
    question = "This molecule would be docked as one rigid piece. What should happen?"
    if cause:
        question = f"{cause} This molecule would be docked as one rigid piece. What should happen?"
    return Decision(
        id=did, kind="rigid_body_found", question=question, affects=_affects([name]), ligands=[name],
        options=[
            _option(did, "re_prepare", "Re-prepare it from the structure",
                    f"Ligandry builds the file itself; its {candidates} bonds that can twist become free.",
                    recommended=True, available=has_structure,
                    why_not=None if has_structure else "needs a structure or SMILES"),
            _option(did, "dock_rigid", "Dock it as a rigid body (your choice)",
                    "One fixed piece; the result carries the stamp \"Rigid body (your choice)\".", needs_ack=True),
            _option(did, "leave_out", "Leave it out", "Not docked by any engine; listed as left out."),
        ])


def supplied_pdbqt(names: Sequence[str], zero_free: int, without_structure: int, ranges: Optional[str]) -> Decision:
    n = len(names)
    did = "supplied_pdbqt"
    if n == 1:
        question = "This file was prepared elsewhere."
    else:
        question = f"{n:,} molecules came as PDBQT files from you."
        if zero_free:
            question += f" {zero_free} of them have 0 free bonds."
            if ranges:
                question += f" Their structures have {ranges} rotatable bonds."
            question += " They would be docked as rigid pieces."
    return Decision(
        id=did, kind="supplied_pdbqt", question=question, affects=_affects(names), **_about(names),
        options=[
            _option(did, "re_prepare", "Re-prepare from the structure", "Ligandry builds and audits each file itself.",
                    recommended=True, available=without_structure == 0,
                    why_not=None if without_structure == 0 else f"{without_structure} of these files carry no structure or SMILES"),
            _option(did, "dock_as_is", "Dock as is (marked \"prepared elsewhere\")",
                    "Used exactly as supplied; every row is stamped \"Prepared elsewhere\"."),
            _option(did, "leave_out", "Leave it out" if n == 1 else "Leave them out", "Not docked by any engine; listed as left out."),
        ])


def over_limit(engine_id: str, engine_name: str, names: Sequence[str], what: str, limit: int, worst: int,
               checked_at: str, source: str) -> Decision:
    n = len(names)
    did = f"over_limit:{engine_id}:{what}" if what != "free bonds" else f"over_limit:{engine_id}"
    unit = {"free bonds": "free bonds", "atoms": "atoms", "atom types": "atom types"}[what]
    question = (f"{n:,} molecules have more {unit} than {engine_name} can take." if n != 1
                else f"1 molecule has more {unit} than {engine_name} can take.")
    question += f" The limit here is {limit} ({source}, checked {checked_at[:10]})."
    return Decision(
        id=did, kind="over_limit", question=question, affects=_affects(names, [engine_id]), **_about(names),
        options=[
            _option(did, "skip_engine", f"Skip them only for {engine_name}", "The other engines still dock them."),
            _option(did, "skip_all", "Skip them everywhere", "No engine docks them; they stay listed as skipped."),
            _option(did, "freeze_to_fit", "Freeze bonds so they fit", "Opens the assistant; nothing is applied until you accept a proposal."),
            _option(did, "fail_visibly", "Let them fail visibly", f"Rows read \"{worst} {unit} > {limit}\" with the engine's own message."),
        ],
        link=Fix(id="change_engines", label="Change engines", kind="navigate", to="engines"))


def engine_cannot_honour_rings(engine_id: str, engine_name: str, names: Sequence[str]) -> Decision:
    n = len(names)
    did = f"engine_cannot_honour:{engine_id}"
    return Decision(
        id=did, kind="engine_cannot_honour", affects=_affects(names, [engine_id]), **_about(names),
        question=f"{engine_name} cannot bend large rings. {n:,} molecule{'s have' if n != 1 else ' has'} one.",
        options=[
            _option(did, "run_with_change", f"Run {engine_name} with these rings fixed (marked in results)",
                    "The ring keeps its starting shape in this engine; every result says so."),
            _option(did, "skip_engine", f"Skip these for {engine_name}", "The other engines still dock them."),
        ])


def engine_cannot_honour_internal(engine_id: str, engine_name: str, names: Sequence[str]) -> Decision:
    n = len(names)
    did = f"engine_cannot_honour:{engine_id}"
    return Decision(
        id=did, kind="engine_cannot_honour", affects=_affects(names, [engine_id]), **_about(names),
        question=f"{engine_name} decides how the molecule moves; a rigid body or frozen bonds cannot be requested.",
        options=[
            _option(did, "run_with_change", "Run it anyway (the engine decides)", "Your flexibility settings do not apply in this engine."),
            _option(did, "skip_engine", "Exclude", f"These molecules are not sent to {engine_name}."),
        ])


def rigid_ack(n: int) -> Decision:
    did = "rigid_ack"
    return Decision(
        id=did, kind="rigid_ack", affects=Affects(ligands=n), question=copy.RIGID_ACK["title"].format(n=f"{n:,}"),
        options=[
            DecisionOption(id="keep_free", label=copy.RIGID_ACK["safe"], recommended=True,
                           consequence="Every bond that can twist stays free.",
                           patch=[{"op": "replace", "path": "/flexibility/mode", "value": "flexible"}]),
            DecisionOption(id="dock_rigid", label=copy.RIGID_ACK["confirm"].format(n=f"{n:,}"), needs_ack=True,
                           consequence=copy.RIGID_ACK["body"], patch=[]),
        ])


def prep_failed(name: str, error: str, code: str) -> Decision:
    """UX_SPEC 5.5: a molecule the worker could not prepare shows `Could not be prepared` and its Decision; never a rigid
    fallback (FX-12). `re_prepare` runs the worker again; `leave_out` excludes the molecule from every engine."""
    did = f"prep_failed:{name}"
    return Decision(
        id=did, kind="prep_failed", affects=_affects([name]), ligands=[name], step="molecules",
        question=f"{name} could not be prepared ({code}): {error.strip().splitlines()[0][:200] if error else 'no reason given'}. What should happen?",
        options=[
            _option(did, "re_prepare", "Re-prepare", "The worker tries again with the same settings; a second failure is shown the same way."),
            _option(did, "leave_out", "Leave it out", "Not docked by any engine; listed as left out."),
        ])


def salts(names: Sequence[str]) -> Decision:
    """UX_SPEC 4.3: a salt (an entry of several separate pieces) raises a visible choice, never a silent cut. The choice is the molecule set's, not the
    draft's: it is made on the entry (`PATCH /api/libraries/{id}/ligands/{name}` with `salt_choice`), so there is no draft patch, a draft cannot answer it
    (`CARRIED_BY_THE_DRAFT`) and no Policy can; the Decision is open for as long as a selected entry has none."""
    n = len(names)
    what = f"{n:,} molecules are salts or mixtures of separate pieces and nobody chose" if n != 1 else "1 molecule is a salt or a mixture of separate pieces and nobody chose"
    return Decision(
        id="salts", kind="salts", affects=_affects(names), **_about(names), step="molecules",
        question=f"{what} what to do with {'them' if n != 1 else 'it'}. Docked as they are, each would be docked as the whole mixture. What should happen?",
        options=[DecisionOption(id="keep_largest", label="Keep the largest piece of each", consequence="Each is docked as its largest piece; the original file stays in the set.",
                                patch=[]),
                 DecisionOption(id="reject", label="Reject them", consequence="Not docked by any engine; they stay in the set, unselected.", patch=[])],
        link=Fix(id="molecules", label="Choose on the Molecules step", kind="navigate", to="molecules"))


def over_limit_remainder(engine_names: str, limit: str) -> Decision:
    """What happens to the molecules a sampled audit did not check, when they turn out to exceed an engine's limit once the run prepares them.
    Two answers, and the run does what each one says (`runner.Campaign._run_engine`): there is no third that waits for the person."""
    did = "over_limit_remainder"
    return Decision(
        id=did, kind="over_limit_remainder", affects=Affects(ligands=0), required=True, step="review",
        question=copy.REMAINDER_QUESTION.format(engines=engine_names, limit=limit),
        options=[
            _option(did, "skip_and_list", "skip them and list them",
                    "The engine whose limit they exceed does not get them; they are listed as skipped (your choice) among the problems."),
            _option(did, "fail_visibly", "fail them visibly", "They are sent to the engine, which refuses them: they get a failed row with its own message."),
        ])


def hetero_group(group: str, count: int, role: Optional[str]) -> Decision:
    did = f"hetero_group:{group}"
    what = f"{group} x{count}" + (f" ({role})" if role else "")
    return Decision(
        id=did, kind="hetero_group", affects=Affects(ligands=0), step="target",
        question=f"{what} found. Cofactors shape many pockets. Keep them as part of the protein?",
        options=[
            DecisionOption(id="keep", label="Keep as part of the protein",
                           consequence="AutoDock-GPU, GNINA, Vina-GPU: part of the receptor. DynamicBind: always removes them. "
                                       "Boltz-2: reads the sequence only, ignores them.",
                           patch=[{"op": "add", "path": f"/target/hetero/{group}", "value": "keep"}]),
            DecisionOption(id="remove", label="Remove", consequence="Taken out of the protein before docking.",
                           patch=[{"op": "add", "path": f"/target/hetero/{group}", "value": "remove"}]),
        ])


def nonstandard_residue(residue: str, count: int, standard: Optional[str]) -> Decision:
    did = f"nonstandard_residue:{residue}"
    as_what = f"Treat them as {standard}" if standard else "Treat them as the closest standard residue"
    return Decision(
        id=did, kind="nonstandard_residue", affects=Affects(ligands=0), step="target", question=f"{residue} x{count} found. {as_what}?",
        options=[_option(did, "treat_as_standard", as_what, "The residue is renamed before preparation."),
                 _option(did, "remove", "Remove", "Taken out of the protein before docking.")])


def msa_server(engine_id: str, online: bool = True) -> Decision:
    """The Boltz-2 alignment, with no default. While Work offline is on (`online` false) the server option stays in the list with its
    reason and cannot be chosen: nothing may be sent to it (UX_SPEC 4.4, 7.4)."""
    did = f"msa_server:{engine_id}"
    return Decision(
        id=did, kind="msa_server", affects=Affects(ligands=0, engines=[engine_id]), step="engines",
        question="Boltz-2 needs an evolutionary alignment of your protein. Use the free ColabFold server (your protein's "
                 "sequence is sent to api.colabfold.com), choose your own alignment file, or skip it (less accurate).",
        options=[_option(did, "colabfold", "Use the ColabFold server", "Your protein's sequence is sent to api.colabfold.com.",
                         available=online, why_not=None if online else load().text("engines.msa_server.option.server.offline")),
                 # an answer has no room for the file: it is the engine's `msa` setting itself (a path), and with that set this question is not asked
                 _option(did, "own_file", "Use my own alignment file", "Nothing leaves this computer.", available=False,
                         why_not="Give the path of your .a3m or .csv file as the MSA setting of Boltz-2 on the Engines step; this question then goes away."),
                 _option(did, "skip", "Skip the alignment", "Less accurate predictions.")])


def box_conflict(engine_id: str, engine_name: str) -> Decision:
    did = f"box_conflict:{engine_id}"
    return Decision(
        id=did, kind="box_conflict", affects=Affects(ligands=0, engines=[engine_id]), step="pocket",
        question=f"{engine_name} was given both a box and a reference molecule. Which defines where it searches?",
        options=[_option(did, "box", "The box from the Pocket step", "The reference molecule is ignored for the box."),
                 _option(did, "reference", "The reference molecule (autobox)", "The box from the Pocket step is ignored.")])


def metal_model(engine_id: str, engine_name: str, engine_index: int, n: int, maps: bool = False) -> Decision:
    """A kept zinc that `engine_name` would score as a plain ion (plan/metals.py); `maps` when the person supplied AutoGrid maps built without
    the AutoDock4Zn model.

    Leaving the engine out is the recommended answer and the only one that changes the draft (the option's patch switches the engine off,
    so the Decision disappears with it and comes back if the engine is switched on again). Docking anyway is recorded as an answer and
    named in the Methods text and in a standing notice. No Policy can answer it.
    """
    did = f"metal_model:{engine_id}"
    what = "A zinc ion lies" if n == 1 else f"{n:,} zinc ions lie"
    zinc_model = ("The maps you supplied were built without the zinc model made for AutoDock (AutoDock4Zn: TZ pseudo-atoms on the zinc, with their own maps). "
                  "To use it, supply maps built with it on the Engines step. What should happen?") if maps else (
        "The zinc model made for AutoDock (AutoDock4Zn: TZ pseudo-atoms on the zinc, with their own maps) is not part of this preparation. "
        "To use it, supply a PDBQT that has the TZ atoms on the Target step and its maps on the Engines step. What should happen?")
    return Decision(
        id=did, kind="metal_model", affects=Affects(ligands=0, engines=[engine_id]), step="engines",
        question=(f"{what} in or within {COORDINATION_REACH:g} Å of the box, and {engine_name} would score {'it' if n == 1 else 'them'} as a plain ion. "
                  + zinc_model),
        options=[
            DecisionOption(id="leave_engine_out", label=f"Leave {engine_name} out of this screen", recommended=True,
                           consequence="Nothing is scored with a zinc model that is missing. The other engines in the plan still run.",
                           patch=[{"op": "replace", "path": f"/engines/{engine_index}/use", "value": False}]),
            _option(did, "dock_plain_ion", f"Dock with {engine_name} anyway, with the zinc as a plain ion",
                    "Poses near the zinc are scored by charge alone: no coordination geometry, and almost no cost for carbon atoms touching it. "
                    "Their scores are not comparable with AutoDock4Zn results. The Methods text and the record say so."),
        ])


# Options whose whole effect is the change their `patch` names in the draft, and that write no answer of their own: (decision kind, option) -> what
# the draft has to say. Recording such an option under `decisions` would close the Decision and change nothing (the engine would stay in the
# plan and dock the zinc as a plain ion, the molecules would stay rigid), so it does not answer the Decision: the draft carries the change.
CARRIED_BY_THE_DRAFT = {("metal_model", "leave_engine_out"): "the engine is switched off in the draft (engines[].use is false)",
                        ("rigid_ack", "keep_free"): "the flexibility mode is flexible",
                        # a group of a protein that has no Decisions of its own: the option's patch is `/target/hetero/<group>`, and an answer under `decisions` would
                        # close the Decision with the group neither kept nor removed in what is prepared (N041)
                        ("hetero_group", "keep"): "the draft names the group (target.hetero)",
                        ("hetero_group", "remove"): "the draft names the group (target.hetero)",
                        # the choice of a salt is the molecule set's, made on its entry (N063)
                        ("salts", "keep_largest"): "the entries of the molecule set carry the choice (the Molecules step; `salt_choice` of each entry)",
                        ("salts", "reject"): "the entries of the molecule set carry the choice (the Molecules step; `salt_choice` of each entry)"}


def apply_answers(decisions: List[Decision], answers: Dict[str, DecisionAnswer], ack: Optional[Ack],
                  receptor_owned: Collection[str] = ()) -> List[Tuple[str, str]]:
    """Record the draft's answers on the Decisions. Returns the problems (an unknown option, a rigid answer without the
    acknowledgement, an option the draft can only carry out) as (decision id, sentence); such a Decision stays open.

    `receptor_owned`: the Decisions of the target's own document. The target keeps their answers with its choices (`PATCH /api/receptors/{id}`), so what it
    says is what the Decision says, and an answer left in the draft neither closes such a Decision nor replaces the choice (N058)."""
    problems: List[Tuple[str, str]] = []
    for decision in decisions:
        answer = answers.get(decision.id)
        if answer is None or decision.id in receptor_owned:
            continue
        option = next((o for o in decision.options if o.id == answer.option), None)
        if option is None:
            problems.append((decision.id, f"{decision.id}: '{answer.option}' is not one of its options"))
            continue
        if not option.available:                                  # listed, with its reason, and not the person's to choose now
            problems.append((decision.id, f"{decision.id}: '{answer.option}' cannot be chosen now" + (f". {option.why_not}" if option.why_not else "")))
            continue
        carried_by = CARRIED_BY_THE_DRAFT.get((decision.kind, option.id))
        if carried_by:
            problems.append((decision.id, f"{decision.id}: '{answer.option}' is not recorded as an answer; it takes effect when {carried_by}"))
            continue
        if option.needs_ack and not (ack and ack.ack == "user" and ack.text_version == RIGID_ACK_TEXT_VERSION):
            problems.append((decision.id, f"{decision.id}: '{answer.option}' needs the rigid-body acknowledgement"))
            continue
        if option.id in NON_RESOLVING:
            continue
        decision.answered_by = AnsweredBy(option=option.id, at=answer.at, reason=answer.reason)
    return problems


def open_decisions(decisions: Sequence[Decision]) -> List[Decision]:
    return [d for d in decisions if d.required and d.answered_by is None]
