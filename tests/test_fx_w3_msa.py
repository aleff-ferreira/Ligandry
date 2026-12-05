"""The answer to Boltz-2's alignment question is what the engine runs with, and a screen that never answered sends nothing (privacy item of the third wave).

Boltz-2 builds an evolutionary alignment of the protein on the ColabFold server by default, which sends the protein's sequence to api.colabfold.com. The Plan
asks first (`msa_server:boltz2`: use the server, my own file, skip it), but the answer was only recorded: nothing turned it into the engine's `msa` setting,
and the adapter's own default was `server`, so a person who answered "skip" still had the sequence sent. Now `colabfold` is `msa: server`, `skip` is
`msa: empty`, an answer that has no value (`own_file`, which has no room for the file) is refused, a screen with no setting and no answer runs with `empty`
(whatever door it came through), and the Plan's parameters, its planned command, the run configuration and the sealed Record all say the same thing.
Fixtures are those of tests/test_plan.py and tests/test_fx_b5_plan_rules.py.
"""

import sys
from pathlib import Path

import pytest

from ligandry import record as record_module
from ligandry.api import runs as runs_api
from ligandry.engines import EngineStatus, JobSpec, Ligand
from ligandry.engines.base import BatchSpec
from ligandry.engines.boltz2 import NO_SERVER, SERVER, Boltz2, cached_alignment, sequence_key
from ligandry.plan import planner
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan
from ligandry.plan.presets import msa_of_answer
from test_plan import draft_doc, home  # noqa: F401  (home is a fixture)

STATUS = EngineStatus(True, version="stand-in 1.0", executable=Path(sys.executable))
ANSWER = "msa_server:boltz2"
FLAG = "--use_msa_server"


def boltz():
    """The real adapter (its schema, its command line) with an executable that exists."""
    return type("InstalledBoltz2", (Boltz2,), {"detect": lambda self, prefix: STATUS})()


def boltz_plan(home, tmp_path, answer=None, params=None, **extra):
    decisions = {ANSWER: {"option": answer}} if answer else {}
    document = draft_doc(tmp_path, [{"name": "a", "smiles": "CCO"}], ("boltz2",), decisions=decisions, pocket={"center": [0.0, 0.0, 0.0], "size": [20.0, 20.0, 20.0]})
    document["engines"] = [{"id": "boltz2", **({"params": params} if params else {}), **extra}]
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"boltz2": boltz()},
                      resolve_receptor=lambda target: ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64))
    return compute_plan(Draft(**document), ctx)


def question(plan):
    return [d for d in plan.decisions if d.id == ANSWER]


def started_with(plan, private, ledger):
    """The `params` of Boltz-2 in the configuration of a run started from this plan, by both builders: they must agree."""
    document = plan.model_dump()
    one = planner.run_config(document, private)["engines"][0]["params"]
    two = runs_api._config_from_plan(document, private, ledger, runs_api.RunIn(plan_id=plan.plan_id))["engines"][0]["params"]
    assert one == two
    return one


# ---- the answers ------------------------------------------------------------------------------------------------------------------------------
def test_without_an_answer_the_question_is_open_and_nothing_is_set_or_sent(home, tmp_path):
    plan, _, private = boltz_plan(home, tmp_path)
    [decision] = question(plan)
    assert decision.required and decision.answered_by is None and not plan.can_start and plan.start_label == "Start blocked: 1 decision to make"
    assert "msa" not in plan.engines[0].params and FLAG not in plan.engines[0].command             # the engine's own default is "no alignment, no server"


def test_colabfold_is_the_server_and_only_it_sends_the_sequence(home, tmp_path):
    plan, ledger, private = boltz_plan(home, tmp_path, "colabfold")
    assert plan.can_start and question(plan)[0].answered_by.option == "colabfold"
    assert plan.engines[0].params["msa"] == SERVER and FLAG in plan.engines[0].command                 # the command the plan shows is the one that sends
    assert plan.engines[0].effective_params["msa"].value == SERVER and plan.engines[0].effective_params["msa"].provenance == "chosen"
    assert private["engine_params"]["boltz2"]["msa"] == SERVER
    assert started_with(plan, private, ledger)["msa"] == SERVER


def test_skip_is_no_alignment_and_sends_nothing(home, tmp_path):
    plan, ledger, private = boltz_plan(home, tmp_path, "skip")
    assert plan.can_start
    assert plan.engines[0].params["msa"] == NO_SERVER == "empty" and FLAG not in plan.engines[0].command
    assert plan.engines[0].effective_params["msa"].provenance == "chosen"
    assert started_with(plan, private, ledger)["msa"] == NO_SERVER


def test_an_answer_with_no_room_for_its_file_is_not_offered(home, tmp_path):
    plan, _, _ = boltz_plan(home, tmp_path)
    own = next(o for o in question(plan)[0].options if o.id == "own_file")
    assert not own.available and "MSA setting of Boltz-2" in own.why_not and ".a3m or .csv" in own.why_not
    answered, _, private = boltz_plan(home, tmp_path, "own_file")
    [decision] = question(answered)
    assert decision.answered_by is None and not answered.can_start                                    # it stays open
    assert [b.id for b in answered.blockers] == [f"E_DECISION_ANSWER:{ANSWER}"] and "msa" not in answered.engines[0].params and FLAG not in answered.engines[0].command


def test_a_file_the_person_gave_as_the_setting_is_used_and_nothing_is_asked(home, tmp_path):
    plan, ledger, private = boltz_plan(home, tmp_path, params={"msa": "/data/protein.a3m"})
    assert question(plan) == [] and plan.can_start
    assert plan.engines[0].params["msa"] == "/data/protein.a3m" and FLAG not in plan.engines[0].command
    assert plan.engines[0].effective_params["msa"].provenance == "chosen"
    assert started_with(plan, private, ledger)["msa"] == "/data/protein.a3m"


def test_the_server_as_an_explicit_setting_is_the_persons_choice(home, tmp_path):
    for params in ({"msa": SERVER}, {"use_msa_server": True}):                                         # the second is the older spelling the plan always honoured
        plan, ledger, private = boltz_plan(home, tmp_path, params=params)
        assert question(plan) == [] and plan.engines[0].params["msa"] == SERVER and FLAG in plan.engines[0].command, params
        assert started_with(plan, private, ledger)["msa"] == SERVER


def test_the_policy_and_the_draft_cannot_make_the_answer_for_the_person(home, tmp_path):
    from ligandry.plan.policies import FORBIDDEN_CLASSES
    assert "msa_server" in FORBIDDEN_CLASSES
    assert msa_of_answer(None) is None and msa_of_answer("own_file") is None and msa_of_answer("colabfold") == SERVER and msa_of_answer("skip") == NO_SERVER


# ---- a Plan stored before the answer was applied -------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("answer, expected", [("colabfold", SERVER), ("skip", NO_SERVER), (None, None), ("own_file", None)])
def test_a_stored_plan_is_run_with_its_answer_by_both_builders(home, tmp_path, answer, expected):
    plan, ledger, private = boltz_plan(home, tmp_path, "colabfold")
    document = plan.model_dump()
    document["engines"][0]["params"].pop("msa")                                                       # what a Plan stored before this change holds: the answer, no `msa`
    private["engine_params"]["boltz2"].pop("msa")
    document["decisions"][0]["answered_by"] = {"option": answer} if answer else None
    one = planner.run_config(document, private)["engines"][0]["params"]
    two = runs_api._config_from_plan(document, private, ledger, runs_api.RunIn(plan_id=plan.plan_id))["engines"][0]["params"]
    assert one.get("msa") == two.get("msa") == expected


# ---- the Record -----------------------------------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("answer, sends", [("colabfold", True), ("skip", False)])
def test_the_sealed_record_says_what_was_used(home, tmp_path, answer, sends):
    plan, ledger, private = boltz_plan(home, tmp_path, answer)
    document = plan.model_dump()
    config = planner.run_config(document, private)
    sealed = record_module.seal(document, "msa-run-" + answer, config)
    engine = next(e for e in sealed["plan"]["engines"] if e["id"] == "boltz2")
    assert engine["params"]["msa"] == (SERVER if sends else NO_SERVER)                                 # the engine's parameters in the Record
    assert (FLAG in next(c["argv"] for c in sealed["commands"] if c["engine"] == "boltz2")) is sends   # and the command that was planned, which is the one that ran
    assert sealed["decisions"][0]["answered_by"]["option"] == answer


# ---- the engine: the server only when it is asked for ----------------------------------------------------------------------------------------
def job(tmp_path, **params):
    receptor = tmp_path / "rec.pdb"
    receptor.write_text("ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00  0.00           C\n")
    return JobSpec(receptor, Ligand("lig", smiles="CCO"), tmp_path / "w", params=params)


def test_the_adapter_contacts_the_server_only_when_msa_says_server(tmp_path):
    engine = Boltz2()
    exe = Path("/x/boltz")
    assert FLAG not in engine.build_command(job(tmp_path), exe)                                       # no setting: no server
    assert FLAG not in engine.build_command(job(tmp_path, msa=None), exe) and FLAG not in engine.build_command(job(tmp_path, msa=""), exe)
    assert FLAG not in engine.build_command(job(tmp_path, msa=NO_SERVER), exe)
    assert FLAG not in engine.build_command(job(tmp_path, msa="/data/protein.a3m"), exe)
    assert FLAG in engine.build_command(job(tmp_path, msa=SERVER), exe)
    assert "msa: empty" in engine.render_yaml(job(tmp_path)) and "msa: empty" in engine.render_yaml(job(tmp_path, msa=NO_SERVER))
    assert 'msa: "/data/protein.a3m"' in engine.render_yaml(job(tmp_path, msa="/data/protein.a3m"))


def test_a_batch_without_a_setting_sends_nothing_either(tmp_path):
    engine = Boltz2()
    receptor = job(tmp_path).receptor
    ligands = [Ligand("first", smiles="CCO"), Ligand("second", smiles="CCN")]
    assert FLAG not in engine.build_batch_command(BatchSpec(receptor, ligands, tmp_path, params={"seed": 7}), Path("/x/boltz"))
    assert FLAG in engine.build_batch_command(BatchSpec(receptor, ligands, tmp_path, params={"msa": SERVER}), Path("/x/boltz"))


def test_a_cached_alignment_still_serves_the_server_choice_without_the_server(tmp_path):
    engine = Boltz2()
    cache = tmp_path / "cache"
    cache.mkdir()
    one = job(tmp_path, msa=SERVER, msa_cache=str(cache))
    (cache / f"{sequence_key(engine._sequence(one))}.a3m").write_text(">q\nA\n")
    assert cached_alignment(cache, engine._sequence(one)) is not None
    assert FLAG not in engine.build_command(one, Path("/x/boltz"))                                    # the alignment was fetched before: nothing is sent now


def test_the_schemas_default_says_nothing_is_sent_unless_asked():
    prop = Boltz2().schema()["properties"]["msa"]
    assert prop["default"] == NO_SERVER and "sent to api.colabfold.com" in prop["title"]
