"""What the planner and the server do with a molecule set that is not settled (N063, N066, N072 of the December 2026 review).

N063: a salt (a multi-fragment entry) nobody chose a treatment for reached the plan as the whole mixture, docked as one molecule: UX_SPEC 4.3 says it raises a
visible choice, never a silent cut. The plan now asks (`salts`), and the choice is the set's (`salt_choice` of the entry), so a draft cannot answer it.
N066: the server counted and selected with a filter on properties that were still being calculated, a missing value failing every clause.
N072: a plan on a set whose check did not finish said nothing about it.
Fixtures are those of tests/test_plan.py and tests/test_plan_library_repeats.py.
"""

import pytest

from ligandry.api import libraries
from test_plan import client, home, plan_of  # noqa: F401  (home and client are fixtures)
from test_plan_library_repeats import library, library_plan

SMILES = "CCO ethanol\nCC(=O)[O-].[Na+] sodium_acetate\nCCN ethylamine\nCC(=O)O.O water_acetic\n"


def a_set(client):
    return library(client, {"set.smi": SMILES})


def store_of(lib_id):
    d = libraries._dir(lib_id)
    return d, libraries._store(d)


def mark_salts(lib_id, **choices):
    """The entries a worker would have found to be salts, each with its largest piece (the chemistry worker is not part of these tests)."""
    d, store = store_of(lib_id)
    store.update_many([("sodium_acetate", {"fragments": 2, "largest": "CC(=O)[O-]", "flags": ["SALT"], **choices.get("sodium_acetate", {})}),
                       ("water_acetic", {"fragments": 2, "largest": "CC(=O)O", "flags": ["SALT"], **choices.get("water_acetic", {})})])
    libraries._export(d, store)


def settle(lib_id, state="done"):
    d, store = store_of(lib_id)
    store.set_meta("validation", {"state": state, "validator": "syntax" if state == "done" else "pending", "job_id": None})
    store.update_where("", (), descriptors_state="done" if state == "done" else "pending")
    libraries._export(d, store)


def salts_of(plan):
    return [d for d in plan["decisions"] if d["kind"] == "salts"]


# ---- N063 ---------------------------------------------------------------------------------------------------------------------------------------
def test_an_unresolved_salt_is_a_decision_the_plan_cannot_start_without(client, tmp_path):
    lib_id = a_set(client)
    settle(lib_id)
    mark_salts(lib_id)
    plan = library_plan(client, tmp_path, lib_id, engine="fakesmiles")
    [decision] = salts_of(plan)
    assert decision["id"] == "salts" and decision["required"] and decision["step"] == "molecules" and decision["answered_by"] is None
    assert decision["affects"] == {"ligands": 2, "engines": [], "ligand_names": ["sodium_acetate", "water_acetic"]}
    assert [o["id"] for o in decision["options"]] == ["keep_largest", "reject"] and not any(o["recommended"] for o in decision["options"])
    assert decision["question"].startswith("2 molecules are salts or mixtures of separate pieces and nobody chose") and "whole mixture" in decision["question"]
    assert decision["link"]["kind"] == "navigate" and decision["link"]["to"] == "molecules"
    assert not plan["can_start"] and plan["start_label"] == "Start blocked: 1 decision to make"


def test_the_choice_is_the_sets_and_a_draft_cannot_answer_it(client, tmp_path):
    lib_id = a_set(client)
    settle(lib_id)
    mark_salts(lib_id)
    document = {"name": "t", "target": {"path": str(tmp_path / "rec.pdb")}, "molecules": {"library_id": lib_id}, "engines": [{"id": "fakesmiles"}],
                "decisions": {"salts": {"option": "keep_largest"}}}
    plan = plan_of(client, document)
    [decision] = salts_of(plan)
    assert decision["answered_by"] is None and not plan["can_start"]
    [blocker] = [b for b in plan["blockers"] if b["id"] == "E_DECISION_ANSWER:salts"]
    assert "'keep_largest' is not recorded as an answer" in blocker["cause"] and "molecule set" in blocker["cause"]


def test_a_choice_made_on_the_entries_closes_it(client, tmp_path):
    lib_id = a_set(client)
    settle(lib_id)
    mark_salts(lib_id)
    d, store = store_of(lib_id)
    assert client.patch(f"/api/libraries/{lib_id}/ligands/water_acetic", json={"salt_choice": "reject"}).status_code == 200       # rejected: not docked, not asked about
    plan = library_plan(client, tmp_path, lib_id, engine="fakesmiles")
    [decision] = salts_of(plan)
    assert decision["affects"]["ligand_names"] == ["sodium_acetate"]                                  # one is left to choose
    store.update_many([("sodium_acetate", {"salt_choice": "largest"})])
    libraries._export(d, store)
    plan = library_plan(client, tmp_path, lib_id, engine="fakesmiles")
    assert salts_of(plan) == [] and plan["can_start"] and plan["molecules"]["selected"] == 3


def test_a_salt_that_is_not_in_the_plan_is_not_asked_about(client, tmp_path):
    lib_id = a_set(client)
    settle(lib_id)
    mark_salts(lib_id)
    document = {"name": "t", "target": {"path": str(tmp_path / "rec.pdb")}, "molecules": {"library_id": lib_id, "exclude": ["sodium_acetate", "water_acetic"]},
                "engines": [{"id": "fakesmiles"}]}
    plan = plan_of(client, document)
    assert salts_of(plan) == [] and plan["can_start"]


def test_a_set_without_salts_asks_nothing(client, tmp_path):
    lib_id = a_set(client)
    settle(lib_id)
    plan = library_plan(client, tmp_path, lib_id, engine="fakesmiles")
    assert salts_of(plan) == [] and plan["can_start"]


# ---- N072 ---------------------------------------------------------------------------------------------------------------------------------------
def unchecked(plan):
    return [n for n in plan["notices"] + plan["blockers"] if n["code"] == "X-LIB-NOT-CHECKED"]


@pytest.mark.parametrize("state, words", [("pending", "has not run"), ("failed", "did not finish"), ("cancelled", "was stopped"), ("interrupted", "was interrupted")])
def test_a_plan_on_a_set_whose_check_did_not_finish_says_so(client, tmp_path, state, words):
    lib_id = a_set(client)
    settle(lib_id, "running" if state == "interrupted" else state)                                    # a `running` note with no job alive is what a restart leaves
    plan = library_plan(client, tmp_path, lib_id, engine="fakesmiles")
    [notice] = unchecked(plan)
    assert notice["severity"] == "heads_up" and notice["id"] == f"X-LIB-NOT-CHECKED:{lib_id}" and notice["subject"] == {"kind": "library", "id": lib_id}
    assert notice["title"] == "The check of this molecule set did not finish, so its molecules are not known to be valid."
    assert words in notice["cause"] and [(f["kind"], f["to"]) for f in notice["fixes"]] == [("navigate", "molecules")]
    assert plan["can_start"]                                                                           # what the check would find is the audit's to say; nothing is blocked


def test_a_set_that_was_checked_says_nothing(client, tmp_path):
    lib_id = a_set(client)
    settle(lib_id)
    assert unchecked(library_plan(client, tmp_path, lib_id, engine="fakesmiles")) == []


# ---- N066 ---------------------------------------------------------------------------------------------------------------------------------------
def test_a_filter_on_properties_that_are_not_there_yet_is_refused_not_computed(client):
    lib_id = a_set(client)
    settle(lib_id, "pending")
    for route, body in (("filters/preview", {"filter": "mw<=500"}), ("selection", {"kind": "query", "filter": "heavy_atoms 3..40"}),
                        ("filters/preview", {"filter": "flag has SALT"})):
        r = client.post(f"/api/libraries/{lib_id}/{route}", json=body)
        assert r.status_code == 409 and r.json()["error"]["code"] == "E_DESCRIPTORS_PENDING", (route, body, r.text)
        assert "not ready" in r.json()["error"]["title"] and "pending" in r.json()["error"]["cause"]
    assert client.get(f"/api/libraries/{lib_id}").json()["selection"]["kind"] == "all"                  # the refused selection changed nothing
    for body in ({"filter": "name=ethanol"}, {"filter": "role=none"}, {"filter": ""}):                   # a filter that needs no property is as good as ever
        assert client.post(f"/api/libraries/{lib_id}/filters/preview", json=body).status_code == 200, body


def test_the_same_filter_runs_once_the_properties_are_there(client):
    lib_id = a_set(client)
    settle(lib_id, "done")
    r = client.post(f"/api/libraries/{lib_id}/filters/preview", json={"filter": "mw<=500"})
    assert r.status_code == 200 and {"would_remove", "would_keep"} <= set(r.json())
    assert client.post(f"/api/libraries/{lib_id}/selection", json={"kind": "query", "filter": "mw<=500"}).status_code == 200
