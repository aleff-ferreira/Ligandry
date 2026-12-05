"""A zinc that an engine would score as a plain ion, when the person supplies the AutoGrid maps (cluster B4 of the December 2026 review; F057, F058).

The guard (ligandry/plan/metals.py) used to stop at `maps_fld`: any supplied maps counted as the person's own zinc model, whether or not they
carried the TZ pseudo-atoms. Maps built without them score the catalytic zinc by charge alone, exactly like the receptor Ligandry prepares.
"""

from natz_data import BOX, STEM, ZINC, stage_maps
from ligandry.plan.models import Draft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan
from test_plan import FakePdbqt, draft_doc, home, supplied  # noqa: F401  (home is a fixture)
from test_plan_metals import FakeAutoDock, metal_decisions, native, plan_for as metals_plan_for, receptor_pdbqt, zn_ion
from test_plan_natz import plan_for as natz_plan_for


def maps_plan(home, tmp_path, maps, receptor, decisions=None, engines=("fakeadg",)):
    """The plan of a draft that docks with `FakeAutoDock` on the supplied `maps` (the box is the one they were built for), the target being `receptor`."""
    document = draft_doc(tmp_path, supplied(tmp_path, {"a": 2}), engines, decisions={"supplied_pdbqt": {"option": "dock_as_is"}, **(decisions or {})},
                         pocket=dict(BOX))
    document["engines"][engines.index("fakeadg")]["params"] = {"maps_fld": str(maps)}
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakeadg": FakeAutoDock(), "fakepdbqt": FakePdbqt()},
                      resolve_receptor=lambda target: receptor)
    return compute_plan(Draft(**document), ctx)[0]


def target(tmp_path, **kw):
    return ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64, **kw)


def receptor_of_the_maps(fld, zinc=()):
    """Replace the receptor that sits beside the maps (the one their field names) by one with a zinc at each of `zinc` and no TZ atom."""
    return receptor_pdbqt(fld.parent / f"{STEM}.pdbqt", zinc=list(zinc))


# ---- F057: maps without TZ atoms and a kept zinc in the box -----------------------------------------------------------------------
def test_maps_without_the_zinc_model_meet_the_zinc_of_the_receptor_they_were_built_from(home, tmp_path):
    plan, private, _ = natz_plan_for(home, tmp_path, tz=False)               # the receptor beside the maps has the catalytic and a structural zinc, no TZ
    [d] = metal_decisions(plan)
    assert d.id == "metal_model:fakeadg" and d.answered_by is None and d.affects.engines == ["fakeadg"]
    assert not plan.can_start and plan.start_label.startswith("Start blocked: 1 decision")
    assert "2 zinc ions lie in or within 3 Å of the box" in d.question and "plain ion" in d.question
    assert "maps you supplied" in d.question and d.question.endswith("What should happen?")           # it says whose maps lack the model
    assert [o.id for o in d.options] == ["leave_engine_out", "dock_plain_ion"] and d.options[0].patch == [{"op": "replace", "path": "/engines/0/use", "value": False}]
    assert plan.na_tz is None and "ADG-NA-TZ" not in [n.code for n in plan.notices] and not any("plain ion" in n.title for n in plan.notices)
    answered, _, _ = natz_plan_for(home, tmp_path / "again", tz=False, decisions={"metal_model:fakeadg": {"option": "dock_plain_ion"}})
    assert answered.can_start and "Fake AutoDock scored the zinc ion as a plain ion (no AutoDock4Zn pseudo-atoms or maps)." in answered.methods
    [notice] = [n for n in answered.notices if n.code == "ADG-ZINC-PLAIN-ION"]
    assert notice.severity == "heads_up" and notice.persistent and notice.subject.id == "fakeadg"
    assert "used supplied AutoGrid maps" in answered.methods                                          # the maps are still named, with their hash


def test_maps_that_carry_the_zinc_model_are_the_persons_own_and_nothing_is_asked(home, tmp_path):
    plan, _, _ = natz_plan_for(home, tmp_path)                                                         # TZ among the receptor types of the parameter file
    assert metal_decisions(plan) == [] and not any(n.code == "ADG-ZINC-PLAIN-ION" for n in plan.notices) and "plain ion" not in plan.methods
    only_the_receptor, _, _ = natz_plan_for(home, tmp_path / "r", parameter_file=False)               # no parameter file: the TZ atoms of the receptor beside them say it
    assert metal_decisions(only_the_receptor) == []


def test_maps_that_say_nothing_either_way_are_not_guessed_about(home, tmp_path):
    fld = stage_maps(tmp_path / "maps", parameter_file=False, receptor=False)                          # a good field, but no parameter file and no receptor beside it
    plan = maps_plan(home, tmp_path, fld, target(tmp_path, ions=[zn_ion(ZINC)]))                       # (the target is a native structure: no TZ to read either)
    assert metal_decisions(plan) == [] and plan.can_start
    stub = tmp_path / "stub" / "site.maps.fld"
    stub.parent.mkdir()
    stub.write_text("# not a real field\n")
    broken = maps_plan(home, tmp_path / "x", stub, target(tmp_path, ions=[zn_ion(ZINC)]))
    assert metal_decisions(broken) == [] and [b.code for b in broken.blockers] == ["E_SUPPLIED_MAPS"]   # the field is its own blocker; the zinc is not guessed


def test_a_zinc_far_from_the_box_is_not_asked_about(home, tmp_path):
    fld = stage_maps(tmp_path / "maps", tz=False)
    assert len(metal_decisions(maps_plan(home, tmp_path, fld, target(tmp_path)))) == 1                 # the receptor beside the maps: two zincs in the grid
    receptor_of_the_maps(fld, zinc=[(60.0, 60.0, 60.0)])                                               # ... and here the only zinc is out of reach of the grid
    assert metal_decisions(maps_plan(home, tmp_path / "far", fld, target(tmp_path))) == []


def test_the_zinc_of_the_target_stands_in_when_the_maps_receptor_is_not_beside_them(home, tmp_path):
    fld = stage_maps(tmp_path / "maps", tz=False, receptor=False)                                      # the parameter file says: no TZ; its receptor is elsewhere
    [d] = metal_decisions(maps_plan(home, tmp_path, fld, target(tmp_path, ions=[zn_ion(ZINC)])))
    assert d.question.startswith("A zinc ion lies in or within 3 Å of the box")
    assert metal_decisions(maps_plan(home, tmp_path / "far", fld, target(tmp_path, ions=[zn_ion((60.0, 60.0, 60.0))]))) == []
    removed = maps_plan(home, tmp_path / "rm", fld, target(tmp_path, ions=[zn_ion(ZINC)], hetero_choices={"ZN": "remove"}))
    assert metal_decisions(removed) == []                                                              # the person took the zinc out of the target
    assert metal_decisions(maps_plan(home, tmp_path / "none", fld, target(tmp_path))) == []            # no zinc in the target either


def test_the_receptor_the_maps_were_built_from_decides_over_the_target(home, tmp_path):
    """The engine scores the maps, so the zinc that counts is the one in the receptor they came from, which may differ from the target's."""
    fld = stage_maps(tmp_path / "maps", tz=False)
    receptor_of_the_maps(fld)                                                                          # built without a zinc
    quiet = maps_plan(home, tmp_path, fld, target(tmp_path, ions=[zn_ion(ZINC)]))                      # although the target has one in the box
    assert metal_decisions(quiet) == []
    fld2 = stage_maps(tmp_path / "maps2", tz=False)                                                    # built with the catalytic zinc in the box
    loud = maps_plan(home, tmp_path / "again", fld2, target(tmp_path, ions=[zn_ion((60.0, 60.0, 60.0))]))   # although the target's zinc is far away
    assert len(metal_decisions(loud)) == 1


def test_the_decision_of_the_maps_names_the_engine_by_its_place_in_the_draft(home, tmp_path):
    fld = stage_maps(tmp_path / "maps", tz=False)
    plan = maps_plan(home, tmp_path, fld, target(tmp_path), engines=("fakepdbqt", "fakeadg"))
    [d] = metal_decisions(plan)
    assert d.options[0].patch == [{"op": "replace", "path": "/engines/1/use", "value": False}]         # the index of the engine in the draft
    assert [e.status for e in plan.engines if e.id == "fakepdbqt"] == ["ready"]


# ---- F058: an answer that names no change is not an answer ------------------------------------------------------------------------
def test_leaving_the_engine_out_is_not_an_answer_a_draft_can_record(home, tmp_path):
    """`leave_engine_out` is the recommended option and its whole effect is to switch the engine off in the draft. Written under `decisions` it
    closed the Decision, kept the engine and recorded no zinc treatment anywhere: the opposite of what it says."""
    plan, _ = metals_plan_for(home, tmp_path, native(tmp_path, [zn_ion((1.0, 1.0, 1.0))]),
                              decisions={"metal_model:fakeadg": {"option": "leave_engine_out"}})
    [d] = metal_decisions(plan)
    assert d.answered_by is None                                                                       # still open: nothing was answered
    assert not plan.can_start and any(b.code == "E_DECISION_ANSWER" and "metal_model:fakeadg" in b.cause and "leave_engine_out" in b.cause
                                      for b in plan.blockers)
    assert "plain ion" not in plan.methods and not any(n.code == "ADG-ZINC-PLAIN-ION" for n in plan.notices)
    document = draft_doc(tmp_path, supplied(tmp_path, {"a": 2}), ("fakepdbqt", "fakeadg"), decisions={"supplied_pdbqt": {"option": "dock_as_is"}},
                         pocket={"center": [0.0, 0.0, 0.0], "size": [20.0, 20.0, 20.0]})
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakeadg": FakeAutoDock(), "fakepdbqt": FakePdbqt()},
                      resolve_receptor=lambda target: native(tmp_path, [zn_ion((1.0, 1.0, 1.0))]))
    open_plan = compute_plan(Draft(**document), ctx)[0]
    patch = metal_decisions(open_plan)[0].options[0].patch                                             # what the web does: the engine is switched off
    assert patch == [{"op": "replace", "path": "/engines/1/use", "value": False}]
    document["engines"][1]["use"] = False
    switched_off = compute_plan(Draft(**document), ctx)[0]
    assert metal_decisions(switched_off) == [] and [e.id for e in switched_off.engines] == ["fakepdbqt"] and switched_off.can_start
    document["decisions"]["metal_model:fakeadg"] = {"option": "leave_engine_out"}                    # the web records the answer beside the patch ...
    assert compute_plan(Draft(**document), ctx)[0].can_start                                           # ... and the engine being off is what counts
    document["engines"][1]["use"] = True                                                               # switch the engine on again: the old answer does not answer
    again = compute_plan(Draft(**document), ctx)[0]
    assert metal_decisions(again)[0].answered_by is None and not again.can_start


def test_keeping_every_bond_free_is_the_same_kind_of_answer(home, tmp_path):
    """`keep_free` of the rigid-body Decision is carried out by setting `flexibility.mode` back to flexible. Recorded under `decisions` with the
    mode still rigid it closed the Decision and the Plan said it could start (the Start gate caught it later, with another code)."""
    files = supplied(tmp_path, {"a": 4})
    document = draft_doc(tmp_path, files, ("fakepdbqt",), decisions={"supplied_pdbqt": {"option": "dock_as_is"}, "rigid_ack": {"option": "keep_free"}},
                         flexibility={"mode": "rigid"})
    plan = compute_plan(Draft(**document), PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakepdbqt": FakePdbqt()}))[0]
    [d] = [d for d in plan.decisions if d.kind == "rigid_ack"]
    assert d.answered_by is None and not plan.can_start
    assert any(b.code == "E_DECISION_ANSWER" and "rigid_ack" in b.cause and "keep_free" in b.cause for b in plan.blockers)
    flexible = dict(document, flexibility={"mode": "flexible"})                                       # what the option's patch does: the Decision is gone
    plan = compute_plan(Draft(**flexible), PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakepdbqt": FakePdbqt()}))[0]
    assert [d for d in plan.decisions if d.kind == "rigid_ack"] == [] and plan.can_start and plan.blockers == []


# ---- F072: every blocker about a wrong answer is its own notice ---------------------------------------------------------------------
def test_two_answers_that_do_not_match_give_two_notices_that_can_be_told_apart(home, tmp_path):
    """Both carried the bare code as their id, so a keyed list drew one of them and the second message was easy to lose (API_CONTRACT 2.3: `id` is
    the instance, `code` the stable id)."""
    plan, _ = metals_plan_for(home, tmp_path, native(tmp_path, [zn_ion((1.0, 1.0, 1.0))]),
                              decisions={"metal_model:fakeadg": {"option": "nope"}, "supplied_pdbqt": {"option": "nope2"}})
    wrong = [b for b in plan.blockers if b.code == "E_DECISION_ANSWER"]
    assert sorted(b.id for b in wrong) == ["E_DECISION_ANSWER:metal_model:fakeadg", "E_DECISION_ANSWER:supplied_pdbqt"]
    assert {b.id: b.cause for b in wrong}["E_DECISION_ANSWER:supplied_pdbqt"].startswith("supplied_pdbqt: 'nope2'")
    ids = [n.id for n in [*plan.blockers, *plan.notices]]
    assert len(ids) == len(set(ids)), ids                                                              # the ids of a document are unique
