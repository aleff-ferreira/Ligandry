"""Cluster B1 regression tests: how a screen is configured, launched and registered (F004, F010, F011, F018, F303, F014, F015)."""

from __future__ import annotations

import threading
import time
from collections import OrderedDict

import pytest

from ligandry.api import runs as R
from ligandry.api import runstate
from ligandry.api.app import app
from ligandry.api.errors import LigandryError
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, Result, register
from ligandry.engines.base import Ligand
from ligandry.runstore import RECONCILE_REASON
from test_api_runs import Fake, Slow, wait_done


# ---- F004: crystal waters chosen as `selected` stay in the receptor the engine docks into --------------------------------------
def test_water_kept_is_true_for_keep_and_selected_only():
    assert [R.water_kept(c) for c in ("remove", "keep", "selected", None, "")] == [False, True, True, False, False]


def _plan_and_private(tmp_path, **private):
    rec = tmp_path / "clean.pdb"
    rec.write_text("END\n")
    plan = {"plan_id": "p1", "plan_hash": "h", "name": "n", "engines": [{"id": "autodock-gpu", "use": True, "params": {}}],
            "target": {"receptor_id": "t1", "ph": 7.4}, "molecules": {"controls": []}}
    base = {"receptor_path": str(rec), "library_id": None, "ligands": [{"name": "a", "smiles": "CO"}]}
    return plan, {**base, **private}


@pytest.mark.parametrize("choice,kept", [("remove", False), ("keep", True), ("selected", True)])
def test_a_plan_started_screen_keeps_the_waters_the_plan_kept(tmp_path, monkeypatch, choice, kept):
    from ligandry import targets

    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(targets, "load", lambda tid: {"choices": {"waters": choice, "chains": [], "histidines": {}}, "analysis": {}})
    plan, private = _plan_and_private(tmp_path, keep_waters=kept)                    # plan.py writes `keep` and `selected` as True
    config = R._config_from_plan(plan, private, [], R.RunIn(plan_id="p1"))
    assert config["keep_waters"] is kept


@pytest.mark.parametrize("choice,kept", [("remove", False), ("keep", True), ("selected", True)])
def test_an_older_plan_without_the_private_answer_reads_the_targets_choice_the_same_way(tmp_path, monkeypatch, choice, kept):
    from ligandry import targets

    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(targets, "load", lambda tid: {"choices": {"waters": choice, "chains": [], "histidines": {}}, "analysis": {}})
    plan, private = _plan_and_private(tmp_path)                                      # no `keep_waters` in private.json
    assert "keep_waters" not in private
    assert R._config_from_plan(plan, private, [], R.RunIn(plan_id="p1"))["keep_waters"] is kept


# ---- F323: the roles of the controls a screen starts with are read, recorded in its sealed record, and never guessed -------------
class _FlagsStore:
    def __init__(self, rows):
        self.rows = rows

    def iter_columns(self, columns, where=None):
        assert tuple(columns) == ("name", "role") and where == "role IS NOT NULL"
        return iter(self.rows)


def _library_flags(monkeypatch, rows=None, error=None):
    from ligandry.api import libraries

    def store_of(directory):
        if error is not None:
            raise error
        return _FlagsStore(rows)

    monkeypatch.setattr(libraries, "_dir", lambda library_id: library_id)
    monkeypatch.setattr(libraries, "_store", store_of)


def test_the_roles_of_the_listed_controls_are_read_from_the_set(monkeypatch):
    _library_flags(monkeypatch, [("c1", "control_binder"), ("c2", "control_nonbinder"), ("other", "control_binder"), ("c3", "weird")])
    assert R._control_roles("lib", ["c1", "c2", "c3"]) == {"c1": "control_binder", "c2": "control_nonbinder"}
    assert R._control_roles("lib", []) == {}                                          # no controls: nothing to read


def test_a_set_whose_flags_cannot_be_read_refuses_the_start_instead_of_making_every_control_a_binder(monkeypatch):
    _library_flags(monkeypatch, error=OSError("library.json is damaged"))
    with pytest.raises(LigandryError) as refused:
        R._control_roles("lib", ["c1"], "plan-1")
    assert refused.value.status == 409 and refused.value.error.code == "PLAN_STALE"
    assert "control flags" in refused.value.error.title and refused.value.error.subject.id == "plan-1"
    assert "library.json" not in (refused.value.error.cause or "")                    # no path or exception text in a public answer


def test_the_sealed_record_carries_the_controls_and_their_roles_and_so_its_hash():
    from ligandry import record as record_module

    sealed = {"schema": 1, "run_id": "r", "plan_hash": "p", "notes": {}}
    config = {"controls": ["c2", "c1", "c3"], "control_roles": {"c1": "control_binder", "c2": "control_nonbinder", "stale": "control_binder"}}
    record = R._record_controls(dict(sealed), config)
    assert record["controls"] == {"names": ["c1", "c2", "c3"], "roles": {"c1": "control_binder", "c2": "control_nonbinder"},
                                  "no_role_counted_as_binder": ["c3"], "read_from": "the molecule set when the screen started"}
    other = R._record_controls(dict(sealed), {**config, "control_roles": {"c1": "control_binder", "c2": "control_binder"}})
    assert record_module.hash_of(record) != record_module.hash_of(other)               # a different role is a different record
    assert record_module.hash_of(R._record_controls(dict(sealed), {"controls": []})) == record_module.hash_of(sealed)   # no controls, no change


# ---- shared fixtures ------------------------------------------------------------------------------------------------------------
@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    (tmp_path / "rec.pdb").write_text("END\n")
    return tmp_path


class FakeCampaign:
    """Stands in for runner.Campaign: writes its terminal status like the real run() does, then returns only when released."""
    instances: list = []

    def __init__(self, store, run_id, *args, **kwargs):
        self.store, self.run_id, self.engines, self.gate = store, run_id, [], threading.Event()
        self.first = not FakeCampaign.instances
        FakeCampaign.instances.append(self)

    def run(self):
        self.store.set_status(self.run_id, "running")
        if self.first:
            self.store.set_status(self.run_id, "done")           # the status is stored; the thread is still finishing (events, flush)
        self.gate.wait(10)
        return "done"

    def stop(self, keep_partial=True):
        self.gate.set()
        return {"discarding": None, "keep_partial": keep_partial}

    stopping = False


def _wait(predicate, what, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError(f"timed out waiting for {what}")


# ---- F011: a relaunch during the old campaign's clean-up is not unregistered by the old thread ------------------------------------
def test_a_relaunch_during_the_old_campaigns_cleanup_stays_registered_and_stoppable(data, monkeypatch):
    FakeCampaign.instances = []
    monkeypatch.setattr(R, "Campaign", FakeCampaign)
    st = runstate.store()
    cfg = {"name": "x", "receptor": str(data / "rec.pdb"), "engines": [{"engine_id": "vina"}], "ligands": [{"name": "a", "smiles": "CO"}]}
    rid = st.create_run("x", cfg)
    R._launch(rid, cfg, ligands=[Ligand("a", "CO")])
    _wait(lambda: st.get_run(rid)["status"] == "done", "the first campaign's terminal status")
    first = FakeCampaign.instances[0]
    assert rid in runstate.active()                                          # done, and the thread is still finishing
    threading.Timer(0.2, first.gate.set).start()                             # ... and finishes a moment from now
    R._launch(rid, cfg, epoch_reason="restart", ligands=[Ligand("a", "CO")])           # Continue is pressed right now
    second = FakeCampaign.instances[1]
    time.sleep(0.4)                                                          # the old thread has run its clean-up by now
    assert first.gate.is_set()
    assert runstate.active().get(rid) is second                              # ... and did not take the new campaign's place
    assert st.get_run(rid)["status"] == "running" and runstate.get_run(rid)["interrupted"] is False
    assert R.stop_run(rid).state == "stopping"                               # so it can be stopped
    _wait(lambda: rid not in runstate.active(), "the second campaign to clean up")


def test_a_relaunch_is_refused_while_the_old_thread_still_runs_for_longer_than_a_clean_up_takes(data, monkeypatch):
    FakeCampaign.instances = []
    monkeypatch.setattr(R, "Campaign", FakeCampaign)
    monkeypatch.setattr(R, "FINISHING_JOIN_S", 0.1)
    st = runstate.store()
    cfg = {"name": "x", "receptor": str(data / "rec.pdb"), "engines": [{"engine_id": "vina"}], "ligands": [{"name": "a", "smiles": "CO"}]}
    rid = st.create_run("x", cfg)
    R._launch(rid, cfg, ligands=[Ligand("a", "CO")])
    _wait(lambda: st.get_run(rid)["status"] == "done", "the terminal status")
    with pytest.raises(LigandryError) as refused:
        R._launch(rid, cfg, epoch_reason="restart", ligands=[Ligand("a", "CO")])
    assert refused.value.status == 409 and refused.value.error.code == "RUN_ACTIVE"
    assert runstate.active().get(rid) is FakeCampaign.instances[0]            # nothing was taken over
    FakeCampaign.instances[0].gate.set()
    _wait(lambda: rid not in runstate.active(), "the clean-up")


def test_release_unregisters_a_campaign_only_while_it_is_the_registered_one(data):
    one, other = object(), object()
    runstate.active()["abc123abc123"] = other
    assert runstate.release("abc123abc123", one) is False and runstate.active()["abc123abc123"] is other
    assert runstate.release("abc123abc123", other) is True and "abc123abc123" not in runstate.active()
    assert runstate.release("abc123abc123", other) is False


# ---- F010: a refused retry keeps the failures it was going to redo ------------------------------------------------------------------
def test_a_retry_the_launch_refuses_does_not_erase_the_failures(data):
    st = runstate.store()
    rid = st.create_run("x", {"name": "x", "engines": [{"engine_id": "vina"}], "receptor": str(data / "gone.pdb"),
                              "ligands": [{"name": "a", "smiles": "CO"}]})
    st.save_result(rid, Result("a", "vina", error="exit 1: Segmentation fault", extras={"_details": {"code": "ENGINE_EXIT"}}))
    st.update_meta(rid, names={"a": "a"}, total=1, funnel={"input": 1})
    st.set_status(rid, "failed")
    with pytest.raises(LigandryError) as refused:
        R.retry(rid, R.RetryIn(all_failed=True))
    assert refused.value.status == 409 and refused.value.error.code == "PLAN_STALE"          # the protein file is gone
    assert [(r["ligand"], r["status"], r["code"]) for r in st.results(rid)] == [("a", "failed", "ENGINE_EXIT")]
    row = R._ledger_rows(runstate.get_run(rid))[0]
    assert row["status"] == "failed" and row["code"] == "ENGINE_EXIT" and "Segmentation fault" in row["message"]
    assert "retry" not in st.get_run(rid)["meta"]                                           # nor was a retry recorded


def test_a_retry_that_is_accepted_forgets_the_failures_and_redoes_them(data):
    register(Fake())
    try:
        st = runstate.store()
        cfg = {"name": "x", "engines": [{"engine_id": "apifake"}], "receptor": str(data / "rec.pdb"),
               "ligands": [{"name": "aa", "smiles": "CO"}, {"name": "bbbb", "smiles": "CC"}]}
        rid = st.create_run("x", cfg)
        st.save_result(rid, Result("aa", "apifake", error="exit 1", extras={"_details": {"code": "ENGINE_EXIT"}}))
        st.save_result(rid, Result("bbbb", "apifake", score=-4.0))
        st.update_meta(rid, names={"aa": "aa", "bbbb": "bbbb"}, total=2)
        st.set_status(rid, "failed")
        answer = R.retry(rid, R.RetryIn(all_failed=True))
        assert answer.retried == 1 and answer.launched is True
        done = wait_done(make_client(app), rid)
        assert done["counts"] == {"done": 2, "failed": 0, "skipped": 0}
        assert st.get_run(rid)["meta"]["retry"]["pairs"] == 1
    finally:
        REGISTRY.pop("apifake", None)


# ---- F303: the same plan does not start two screens at once; another plan still does ---------------------------------------------
@pytest.fixture
def plan_client(data, monkeypatch):
    register(Fake())
    register(Slow())
    plans = {}

    def door(request_body):
        plan_id = request_body.plan_id
        plans[plan_id] = plans.get(plan_id, 0) + 1
        config = {"plan_id": plan_id, "plan_hash": f"hash-{plan_id}", "name": f"screen {plan_id}", "receptor": str(data / "rec.pdb"),
                  "engines": [{"engine_id": "apislow"}], "ligands": [{"name": "aa", "smiles": "CO"}, {"name": "bbbb", "smiles": "CC"}],
                  "controls": [], "tags": []}
        return {"config": config, "plan": {"plan_id": plan_id, "plan_hash": f"hash-{plan_id}", "name": f"screen {plan_id}"}, "audits": {},
                "gate": {"checked": True, "by": "test"}}

    monkeypatch.setattr(R, "_plan_door", door)
    monkeypatch.setattr(R, "_seal", lambda plan, rid, cfg: {"schema": 1, "run_id": rid, "plan_hash": (plan or {}).get("plan_hash")})
    client = make_client(app)
    yield client
    for run in client.get("/api/runs").json():
        if run["status"] in ("running", "queued"):
            client.post(f"/api/runs/{run['id']}/stop")
            wait_done(client, run["id"], timeout=15)
    REGISTRY.pop("apifake", None)
    REGISTRY.pop("apislow", None)


def test_starting_a_plan_that_is_already_running_is_refused_with_the_running_screen(plan_client):
    c = plan_client
    first = c.post("/api/runs", json={"plan_id": "p1"})
    assert first.status_code == 201, first.text
    again = c.post("/api/runs", json={"plan_id": "p1"})
    assert again.status_code == 409 and again.json()["error"]["code"] == "PLAN_STARTED"
    err = again.json()["error"]
    assert err["subject"] == {"kind": "run", "id": first.json()["id"]} and err["effect"].startswith("Nothing started")
    assert [f["to"] for f in err["fixes"]] == [f"/screens/{first.json()['id']}"]
    assert len(c.get("/api/runs").json()) == 1                                    # no second screen, no second sealed record


def test_a_different_plan_starts_its_own_screen_while_the_first_runs(plan_client):
    c = plan_client
    one = c.post("/api/runs", json={"plan_id": "p1"})
    two = c.post("/api/runs", json={"plan_id": "p2"})
    assert one.status_code == 201 and two.status_code == 201 and one.json()["id"] != two.json()["id"]


def test_the_same_plan_can_start_again_once_its_screen_has_ended(plan_client):
    c = plan_client
    first = c.post("/api/runs", json={"plan_id": "p1"}).json()["id"]
    assert c.post(f"/api/runs/{first}/stop").status_code == 200
    assert wait_done(c, first, timeout=15)["status"] == "stopped"
    second = c.post("/api/runs", json={"plan_id": "p1"})
    assert second.status_code == 201 and second.json()["id"] != first


# ---- F018: the event rings of old screens do not pile up in memory ---------------------------------------------------------------
def test_only_the_newest_rings_of_finished_screens_are_kept_and_active_ones_never_dropped(monkeypatch):
    monkeypatch.setattr(runstate, "_EVENTS", OrderedDict())
    monkeypatch.setattr(runstate, "_ACTIVE", {})
    live = "a" * 12
    runstate.active()[live] = object()
    runstate.new_events(live, 1)
    ids = [f"{i:012x}" for i in range(runstate.MAX_RETAINED_RINGS + 6)]
    for i, run_id in enumerate(ids):
        runstate.new_events(run_id, i)
    kept = list(runstate._EVENTS)
    assert live in kept                                                           # a running screen's ring is never dropped
    assert len(kept) <= runstate.MAX_RETAINED_RINGS + 1
    assert kept[-1] == ids[-1] and ids[0] not in kept                            # the newest stay, the oldest finished are gone
    assert runstate.events_for(ids[0]) is None                                    # a v2 stream then replays the journal


# ---- F015: a screen that was never launched is not "found running" ----------------------------------------------------------------
def test_a_queued_screen_with_no_process_is_interrupted_with_a_reason_that_says_it_never_started(data):
    st = runstate.store()
    rid = st.create_run("c . t1 . vina . seed 42", {"name": "c", "engines": [{"engine_id": "vina"}]}, replicate_group="cmp-x:t1__vina")
    assert st.get_run(rid)["status"] == "queued"
    doc = R.run_document(runstate.get_run(rid))
    assert doc["status"] == "interrupted" and doc["reconciled"]["from"] == "queued"
    assert "running" not in doc["reconciled"]["reason"] and "never started" in doc["reconciled"]["reason"]
    assert "found running" in RECONCILE_REASON                                    # a screen that was running keeps its wording
