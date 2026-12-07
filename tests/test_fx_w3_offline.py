"""Work offline reaches the Boltz-2 alignment server (wave 3, N013).

Boltz-2 asks the ColabFold server for the alignment of the protein and sends it the protein's sequence. Settings, Network: Work offline
says that nothing leaves the computer, but `Context.online` of the engine rules was never set, so a plan that named the server started.
These tests plan with the real Boltz-2 adapter (installed as a stand-in, like tests/test_fx_b5_plan_rules.py).
"""

import types

from ligandry import settings
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, rules
from ligandry.engines import describe
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan
from test_api_runs import wait_done
from test_fx_b5_plan_rules import codes, engines, stand_in
from test_plan import draft_doc, home, supplied   # noqa: F401  (home is a fixture)


def work_offline(on: bool = True) -> None:
    settings.apply({"network": {"work_offline": on}})


def planned(home, tmp_path, boltz, decisions=None):
    """Plan AutoDock-GPU and Boltz-2 (`boltz` is the Boltz-2 entry of the draft) for two supplied molecules."""
    document = draft_doc(tmp_path, supplied(tmp_path, {"a": 3, "b": 3}), ("fakepdbqt",), pocket={"center": [0.0, 0.0, 0.0], "size": [20.0, 20.0, 20.0]},
                         decisions={"supplied_pdbqt": {"option": "dock_as_is"}, **(decisions or {})}, flexibility={"gnina_input": "pdbqt"})
    document["engines"] = [{"id": "autodock-gpu"}, {"id": "boltz2", **boltz}]
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines=engines(),
                      resolve_receptor=lambda target: ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64))
    return compute_plan(Draft(**document), ctx)[0]


def boltz_of(plan):
    return next(e for e in plan.engines if e.id == "boltz2")


# ---- the rule ---------------------------------------------------------------------------------------------------------------
def test_the_alignment_choice_is_read_from_the_parameters_the_adapter_will_get():
    assert rules.msa_choice_of({}) == "empty" and rules.msa_choice_of({"msa": ""}) == "empty"      # the adapter's own default sends nothing (`msa or empty`)
    assert rules.msa_choice_of({"msa": "server"}) == "server"
    assert rules.msa_choice_of({"msa": "empty"}) == "empty"
    assert rules.msa_choice_of({"msa": "/data/alignments/protein.a3m"}) == "file"


def test_the_rule_needs_the_computer_offline_and_the_server_chosen():
    found = rules.check("boltz2", rules.Context(online=False, msa_choice="server"))
    [rule] = [n for n in found if n["code"] == "B2-MSA-OFFLINE"]
    assert rule["severity"] == "blocker" and rule["id"] == "B2-MSA-OFFLINE:boltz2" and "Work offline" in rule["cause"]
    assert [f["id"] for f in rule["fixes"]] == ["skip_alignment", "own_alignment"]
    assert rule["fixes"][0]["kind"] == "apply" and rule["fixes"][0]["patch"] == [{"op": "replace", "path": "/msa", "value": "empty"}]
    for silent in (rules.Context(online=True, msa_choice="server"), rules.Context(online=False, msa_choice="empty"),
                   rules.Context(online=False, msa_choice="file"), rules.Context(online=False)):
        assert "B2-MSA-OFFLINE" not in {n["code"] for n in rules.check("boltz2", silent)}
    assert "B2-MSA-OFFLINE" in {r["id"] for r in rules.rule_docs("boltz2")}      # the schema root lists it with its words and its fix


# ---- the plan ---------------------------------------------------------------------------------------------------------------
def test_a_plan_that_names_the_server_cannot_start_while_working_offline(home, tmp_path):
    online = planned(home, tmp_path, {"params": {"msa": "server"}})
    assert "B2-MSA-OFFLINE" not in codes(online.blockers) and "B2-MSA-OFFLINE" not in codes(boltz_of(online).rules)    # online: the person's choice
    work_offline()
    plan = planned(home, tmp_path, {"params": {"msa": "server"}})
    assert "B2-MSA-OFFLINE" in codes(plan.blockers) and not plan.can_start and not plan.valid
    rule = next(n for n in boltz_of(plan).rules if n.code == "B2-MSA-OFFLINE")
    assert rule.severity == "blocker" and rule.subject.id == "boltz2" and "Work offline" in rule.cause and "sequence" in rule.title
    skip, own = rule.fixes                                                        # in the draft, where the page applies them: Boltz-2 is its second engine
    assert skip.kind == "apply" and skip.patch == [{"op": "add", "path": "/engines/1/params/msa", "value": "empty"}]
    assert own.kind == "navigate" and own.to == "engines" and own.patch is None
    for chosen in ("empty", "/data/alignments/protein.a3m"):                      # nothing is sent: no blocker
        assert "B2-MSA-OFFLINE" not in codes(planned(home, tmp_path, {"params": {"msa": chosen}}).blockers)
    work_offline(False)
    assert "B2-MSA-OFFLINE" not in codes(planned(home, tmp_path, {"params": {"msa": "server"}}).blockers)


def test_the_alignment_decision_cannot_be_answered_with_the_server_while_working_offline(home, tmp_path):
    def decision_of(plan):
        return next(d for d in plan.decisions if d.kind == "msa_server")

    options = {o.id: o for o in decision_of(planned(home, tmp_path, {})).options}
    assert [o.available for o in options.values()] == [True, False, True]         # online: the server and skip are his to choose; an own file is the engine's msa setting (an answer has no room for it)
    work_offline()
    plan = planned(home, tmp_path, {})
    options = {o.id: o for o in decision_of(plan).options}
    assert list(options) == ["colabfold", "own_file", "skip"] and not any(o.recommended for o in options.values())
    assert options["colabfold"].available is False and "Work offline" in options["colabfold"].why_not
    assert options["skip"].available and options["own_file"].available is False and "MSA setting" in options["own_file"].why_not
    assert "B2-MSA-OFFLINE" not in codes(plan.blockers)                            # the engine's default alignment is empty: it sends nothing, so there is nothing to refuse
    assert not plan.can_start and any(d.kind == "msa_server" and d.answered_by is None for d in plan.decisions)    # the open question is what stops the start
    refused = planned(home, tmp_path, {}, decisions={"msa_server:boltz2": {"option": "colabfold"}})
    assert decision_of(refused).answered_by is None and any(b.code == "E_DECISION_ANSWER" for b in refused.blockers)
    assert "Work offline" in next(b.cause for b in refused.blockers if b.code == "E_DECISION_ANSWER")
    answered = planned(home, tmp_path, {"params": {"msa": "empty"}}, decisions={"msa_server:boltz2": {"option": "skip"}})
    assert not any(d.kind == "msa_server" for d in answered.decisions) and "B2-MSA-OFFLINE" not in codes(answered.blockers)   # the setting decides, the choice stays his


def test_the_engine_card_does_not_change_with_the_switch(home):
    """`context_for` holds host facts: an engine stays available on the card, whatever the person set in Network."""
    work_offline()
    system = types.SimpleNamespace(gpus=[], opencl_available=True, wsl=False, cpu_count=8)
    assert rules.blockers("boltz2", describe.context_for(system)) == []
    assert describe.availability(stand_in(type(REGISTRY["boltz2"])), system)["status"] == "available"


# ---- a body without a plan ----------------------------------------------------------------------------------------------------
def test_a_body_without_a_plan_meets_the_same_blocker_when_it_names_the_server(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setitem(REGISTRY, "boltz2", stand_in(type(REGISTRY["boltz2"])))
    (tmp_path / "rec.pdb").write_text("")
    client = make_client(app)
    work_offline()
    body = {"name": "t", "receptor": str(tmp_path / "rec.pdb"), "ligands": [{"name": "aa", "smiles": "CCO"}], "box": {"center": [0, 0, 0], "size": [20, 20, 20]}}
    refused = client.post("/api/runs", json={**body, "engines": [{"engine_id": "boltz2", "params": {"msa": "server"}}]})
    assert refused.status_code == 409, refused.text
    error = refused.json()["error"]
    assert error["code"] == "PLAN_INVALID" and "sequence" in error["title"] and "Work offline" in error["cause"]
    assert client.get("/api/runs").json() == []                                    # no screen was created


def test_a_body_that_names_no_alignment_sends_nothing_and_is_not_refused_for_it(tmp_path, monkeypatch):
    """The adapter's default alignment is empty (`msa or empty`), so a body with no `msa` sends no sequence anywhere: Work offline has nothing to refuse. The
    rule used to read a missing `msa` as the server, and the legacy door refused such a body offline for a transfer that would not have happened."""
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setitem(REGISTRY, "boltz2", stand_in(type(REGISTRY["boltz2"])))
    (tmp_path / "rec.pdb").write_text("")
    client = make_client(app)
    work_offline()
    accepted = client.post("/api/runs", json={"name": "t", "receptor": str(tmp_path / "rec.pdb"), "ligands": [{"name": "aa", "smiles": "CCO"}],
                                              "box": {"center": [0, 0, 0], "size": [20, 20, 20]}, "engines": [{"engine_id": "boltz2"}]})
    assert accepted.status_code == 201, accepted.text
    wait_done(client, accepted.json()["id"])
