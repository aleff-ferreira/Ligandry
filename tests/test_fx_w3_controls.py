"""Controls and renames between planning and Start (N023, N022, N074 of the December 2026 review).

N023: the Plan listed its controls by name only, and the run read their flags (binder or not) from the molecule set when it started, so a control flagged
the other way, or un-flagged, after the Plan was reviewed started with other roles than the Plan was made with, and the hit gate and the ROC AUC rested on
them. The Plan now keeps the roles it saw and Start answers `PLAN_STALE` with a diff when they changed.
N022: a listed control with no flag counts as a binder (results.control_kind: the list held binders alone before flags existed, and the Record names the ones
it counted that way). That is kept, because the hit gate, the ROC AUC and the results all rest on it and a molecule the person listed is not a library
molecule; what changes is that the Plan says it before Start (`X-CONTROL-NO-ROLE`).
N074: a molecule renamed in its set is renamed in the drafts that name it (the molecules they select, leave out, take as controls or retype), so the plan still
finds it. Fixtures are those of tests/test_plan.py and tests/test_plan_library_repeats.py.
"""

import pytest

from ligandry.api import libraries
from ligandry.results import control_kind
from test_plan import client, home, plan_of  # noqa: F401  (home and client are fixtures)
from test_plan_library_repeats import library

SMILES = "CCO ethanol\nCCN ethylamine\nCCC propane\nCCCC butane\n"


def a_set(client):
    lib_id = library(client, {"set.smi": SMILES})
    d = libraries._dir(lib_id)
    store = libraries._store(d)
    store.set_meta("validation", {"state": "done", "validator": "syntax", "job_id": None})
    store.update_where("", (), descriptors_state="done")
    libraries._export(d, store)
    return lib_id


def flag(client, lib_id, name, role):
    body = {"clear_role": True} if role is None else {"role": role}
    r = client.patch(f"/api/libraries/{lib_id}/ligands/{name}", json=body)
    assert r.status_code == 200, r.text


def document(tmp_path, lib_id, controls=("ethanol", "ethylamine"), **molecules):
    return {"name": "t", "target": {"path": str(tmp_path / "rec.pdb")}, "engines": [{"id": "fakesmiles"}],
            "molecules": {"library_id": lib_id, "controls": list(controls), **molecules}}


def start(client, plan):
    return client.post("/api/runs", json={"plan_id": plan["plan_id"]})


# ---- N023 ---------------------------------------------------------------------------------------------------------------------------------------
def test_a_start_with_the_roles_the_plan_saw_goes_through(client, tmp_path):
    lib_id = a_set(client)
    flag(client, lib_id, "ethanol", "control_binder")
    flag(client, lib_id, "ethylamine", "control_nonbinder")
    plan = plan_of(client, document(tmp_path, lib_id))
    assert plan["can_start"]
    started = start(client, plan)
    assert started.status_code == 201, started.text


def test_a_control_flagged_the_other_way_after_the_plan_stops_the_start_with_a_diff(client, tmp_path):
    lib_id = a_set(client)
    flag(client, lib_id, "ethanol", "control_binder")
    flag(client, lib_id, "ethylamine", "control_nonbinder")
    plan = plan_of(client, document(tmp_path, lib_id))
    flag(client, lib_id, "ethylamine", "control_binder")                                              # the set was edited after the plan was reviewed
    refused = start(client, plan)
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "PLAN_STALE", refused.text
    [change] = refused.json()["current"]["diff"]["changes"]
    assert change["label"] == "control flags" and change["before"] == {"ethylamine": "control_nonbinder"} and change["after"] == {"ethylamine": "control_binder"}
    assert "ethylamine" in change["text"] and "control flags" in refused.json()["error"]["cause"]
    assert runs_started(client) == 0                                                                  # nothing started
    flag(client, lib_id, "ethylamine", "control_nonbinder")                                           # put back: the plan is true again
    assert start(client, plan).status_code == 201


def test_a_control_whose_flag_was_taken_off_or_put_on_is_a_change_too(client, tmp_path):
    lib_id = a_set(client)
    flag(client, lib_id, "ethanol", "control_binder")
    plan = plan_of(client, document(tmp_path, lib_id, controls=("ethanol", "ethylamine")))             # ethylamine is listed with no flag yet
    flag(client, lib_id, "ethanol", None)
    flag(client, lib_id, "ethylamine", "control_nonbinder")
    refused = start(client, plan)
    [change] = refused.json()["current"]["diff"]["changes"]
    assert refused.status_code == 409 and change["before"] == {"ethanol": "control_binder"} and change["after"] == {"ethylamine": "control_nonbinder"}


def test_a_molecule_flagged_that_the_plan_does_not_list_is_no_change_to_it(client, tmp_path):
    lib_id = a_set(client)
    flag(client, lib_id, "ethanol", "control_binder")
    plan = plan_of(client, document(tmp_path, lib_id, controls=("ethanol",)))
    flag(client, lib_id, "propane", "control_nonbinder")                                               # not a control of this plan
    assert start(client, plan).status_code == 201


def test_a_plan_with_no_controls_or_no_set_has_nothing_to_compare(client, tmp_path):
    lib_id = a_set(client)
    plan = plan_of(client, document(tmp_path, lib_id, controls=()))
    flag(client, lib_id, "ethanol", "control_binder")
    assert start(client, plan).status_code == 201


def runs_started(client):
    listed = client.get("/api/runs").json()
    return len(listed["rows"] if isinstance(listed, dict) else listed)


# ---- N022 ---------------------------------------------------------------------------------------------------------------------------------------
def notice_of(plan):
    return [n for n in plan["notices"] if n["code"] == "X-CONTROL-NO-ROLE"]


def test_the_plan_says_which_controls_have_no_flag_and_so_count_as_binders(client, tmp_path):
    lib_id = a_set(client)
    flag(client, lib_id, "ethanol", "control_binder")
    plan = plan_of(client, document(tmp_path, lib_id, controls=("ethanol", "ethylamine", "propane")))
    [notice] = notice_of(plan)
    assert notice["severity"] == "heads_up" and notice["count"] == 2 and notice["ligands"] == ["ethylamine", "propane"]
    assert notice["subject"] == {"kind": "library", "id": lib_id} and "2 controls have no flag" in notice["title"] and "binders" in notice["title"]
    assert [(f["kind"], f["to"]) for f in notice["fixes"]] == [("navigate", "molecules")] and plan["can_start"]
    flag(client, lib_id, "ethylamine", "control_nonbinder")
    [one] = notice_of(plan_of(client, document(tmp_path, lib_id, controls=("ethanol", "ethylamine", "propane"))))
    assert one["count"] == 1 and one["title"].startswith("1 control has no flag, so it counts as a binder")             # one control is not "1 controls have"
    flag(client, lib_id, "propane", "control_binder")
    assert notice_of(plan_of(client, document(tmp_path, lib_id, controls=("ethanol", "ethylamine", "propane")))) == []


def test_a_listed_name_with_no_flag_is_still_read_as_the_binder_the_list_meant_before_flags():
    assert control_kind(None, listed=True) == "binder" and control_kind(None) is None and control_kind("control_nonbinder", listed=True) == "nonbinder"


# ---- N074 ---------------------------------------------------------------------------------------------------------------------------------------
def make_draft(client, tmp_path, lib_id, **molecules):
    r = client.post("/api/drafts", json=document(tmp_path, lib_id, **molecules))
    assert r.status_code == 201, r.text
    return r.json()


def rename(client, lib_id, old, new):
    r = client.patch(f"/api/libraries/{lib_id}/ligands/{old}", json={"rename": new})
    assert r.status_code == 200, r.text


def test_a_renamed_molecule_is_renamed_in_the_drafts_that_name_it(client, tmp_path):
    lib_id = a_set(client)
    draft = make_draft(client, tmp_path, lib_id, controls=("ethanol", "propane"), exclude=["butane", "ethanol"],
                       selection={"kind": "names", "names": ["ethanol", "ethylamine", "propane"], "exclude": ["butane"]},
                       retype={"ethanol": [3], "propane": [5]})
    other = client.post("/api/drafts", json={**document(tmp_path, lib_id, controls=()), "name": "another set's"}).json()
    rename(client, lib_id, "ethanol", "grain_alcohol")
    molecules = client.get(f"/api/drafts/{draft['id']}").json()["molecules"]
    assert molecules["selection"]["names"] == ["grain_alcohol", "ethylamine", "propane"] and molecules["selection"]["exclude"] == ["butane"]
    assert molecules["controls"] == ["grain_alcohol", "propane"] and sorted(molecules["exclude"]) == ["butane", "grain_alcohol"]
    assert molecules["retype"] == {"grain_alcohol": [3], "propane": [5]}
    assert "ethanol" not in str(client.get(f"/api/drafts/{draft['id']}").json()["molecules"])
    assert client.get(f"/api/drafts/{other['id']}").json()["version"] == other["version"]               # a draft that does not name it is not written


def test_the_plan_of_a_draft_still_finds_a_molecule_that_was_renamed(client, tmp_path):
    lib_id = a_set(client)
    draft = make_draft(client, tmp_path, lib_id, controls=(), selection={"kind": "names", "names": ["ethanol", "ethylamine"]})
    before = plan_of(client, client.get(f"/api/drafts/{draft['id']}").json())
    assert before["molecules"]["selected"] == 2
    rename(client, lib_id, "ethanol", "grain_alcohol")
    after = plan_of(client, client.get(f"/api/drafts/{draft['id']}").json())
    assert after["molecules"]["selected"] == 2                                                         # it was dropped from the plan, silently, before


def test_a_draft_that_started_a_screen_keeps_what_it_was_sealed_with(client, tmp_path):
    from ligandry.plan.store import DraftStore, data_dir
    lib_id = a_set(client)
    draft = make_draft(client, tmp_path, lib_id, controls=("ethanol",), selection={"kind": "names", "names": ["ethanol"]})
    DraftStore(data_dir()).patch(draft["id"], {"status": "started", "run_id": "r1"}, None)
    rename(client, lib_id, "ethanol", "grain_alcohol")
    assert client.get(f"/api/drafts/{draft['id']}").json()["molecules"]["selection"]["names"] == ["ethanol"]
