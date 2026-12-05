"""What a screen does with the molecules a sampled audit did not check (F257 of the December 2026 review; the plan side is tests/test_fx_w2_remainder.py).

Whatever turns out to exceed an engine's free-bond limit once the run has prepared the molecules is handled as the person answered, and the Plan,
the Record and the Problems page say what happened:

- `skip_and_list`: the molecule is not sent to the engine whose limit it exceeds; its row is `skipped` (code `SKIPPED_BY_CHOICE`), says the numbers,
  and is listed among the problems; it is out of the engine's pending list and its total, and a screen that is continued does not write it again;
- `fail_visibly`, and no answer at all: the molecule goes to the engine, and the engine's own refusal fills its row; the other molecules of its batch
  are docked as usual.

The limit is what the program already knows about the engine (stored, headers, table: `plan.limits.engine_limits`, never a probe of the binary), and the
molecules the plan itself audited keep the answers the plan asked them (its own Decisions). Fixtures and fake engines are those of tests/test_plan.py and
tests/test_runner.py.
"""

import json
import sys
from pathlib import Path

import pytest

from ligandry.api import runs as runs_api
from ligandry.engines import REGISTRY, BatchEngine, EngineStatus, Result, register
from ligandry.engines.autodock_gpu import count_branches
from ligandry.engines.base import unknown_limits
from ligandry.paths import get_data
from ligandry.plan import gate, limits as plan_limits, planner
from ligandry.prep.stage import EngineInputs
from ligandry.runner import Campaign, EngineRun
from test_plan import FakePdbqt, client, draft_doc, home, plan_of, supplied, wait_done  # noqa: F401  (home and client are fixtures)
from test_runner import make, pdbqt_ligands

LIMIT = 20                                              # the free bonds the fake engines accept
REFUSAL = f"Error: Ligand includes too many rotatable bonds (more than {LIMIT})"       # what AutoDock-GPU says, nearly word for word


# ---- the run configuration carries the answer to every engine, from both builders ----------------------------------------------------------
SAMPLED_PLAN = {"plan_id": "p1", "plan_hash": "h1", "name": "t", "box": None, "molecules": {}, "target": {}, "inputs": {},
                "engines": [{"id": "fakepdbqt", "use": True, "status": "ready", "params": {}, "seeds": [1]},
                            {"id": "fakesmiles", "use": True, "status": "ready", "params": {}, "seeds": []}],
                "flexibility": {"audit": {"status": "sampled", "method": "stratified_sample", "remaining_policy": "skip_and_list"}}}
LEDGER = [{"name": "a", "audited": True}, {"name": "b", "audited": False}, {"name": "c", "audited": True}]


def with_policy(policy, **audit):
    return {**SAMPLED_PLAN, "flexibility": {"audit": {**SAMPLED_PLAN["flexibility"]["audit"], "remaining_policy": policy, **audit}}}


@pytest.mark.parametrize("policy, carried", [("skip_and_list", "skip_and_list"), ("fail_visibly", "fail_visibly"), (None, None),
                                              ("pause_and_ask", None)])
def test_both_builders_give_every_engine_the_plans_answer(home, tmp_path, policy, carried):
    plan = with_policy(policy)
    private = {"receptor_path": str(tmp_path / "rec.pdb"), "ligands": [{"name": n} for n in "abc"]}
    config = planner.run_config(plan, private, ledger=LEDGER)
    assert [e["remainder_policy"] for e in config["engines"]] == [carried, carried]
    launched = runs_api._config_from_plan(plan, private, LEDGER, runs_api.RunIn(plan_id="p1"))
    assert [e["remainder_policy"] for e in launched["engines"]] == [carried, carried]
    if carried == "skip_and_list":                                                  # what the plan checked is what the run does not ask again
        assert config["audited_by_plan"] == launched["audited_by_plan"] == ["a", "c"]
        assert "audited_by_plan" not in planner.run_config(plan, private)           # no ledger, no list: the run then goes by the audits it is handed
    else:
        assert "audited_by_plan" not in config and "audited_by_plan" not in launched


def test_the_legacy_door_keeps_the_answer_when_it_merges_the_plans_configuration_into_the_body(home, tmp_path, monkeypatch):
    monkeypatch.setattr("ligandry.plan.plan.FULL_AUDIT_MAX", 2)                     # three molecules are a set big enough to be audited on a sample
    config = {"name": "legacy", "receptor": str(tmp_path / "rec.pdb"), "ligands": supplied(tmp_path, {"a": 3, "b": 4, "c": 5}),
              "engines": [{"engine_id": "fakepdbqt"}],
              "decisions": {"supplied_pdbqt": {"option": "dock_as_is"}, "over_limit_remainder": {"option": "skip_and_list"}}}
    verdict = gate.check_startable(legacy=config)
    assert verdict.ok, verdict.title
    assert verdict.run_config["engines"][0]["remainder_policy"] == "skip_and_list"
    assert verdict.run_config["audited_by_plan"] == ["a", "b", "c"]


def test_a_full_audit_leaves_nothing_to_a_policy_and_an_old_configuration_still_launches(home, tmp_path):
    plan = with_policy("skip_and_list", status="complete", method="full")
    private = {"receptor_path": str(tmp_path / "rec.pdb"), "ligands": [{"name": "a"}]}
    assert [e["remainder_policy"] for e in planner.run_config(plan, private)["engines"]] == [None, None]
    assert [e["remainder_policy"] for e in runs_api._config_from_plan(plan, private, [], runs_api.RunIn(plan_id="p1"))["engines"]] == [None, None]
    stored = {"engines": [{"engine_id": "fakepdbqt", "params": {}, "skip": {"x": "why"}}]}                 # a configuration stored before the field
    [engine_run] = runs_api._engine_runs(stored)
    assert engine_run.remainder_policy is None and engine_run.skip == {"x": "why"}


# ---- the run: a batch engine that refuses a molecule over its limit and still exits 0, like AutoDock-GPU --------------------------------------
class Limited(BatchEngine):
    id, name, component = "limited", "Limited engine", "limited"
    capabilities = frozenset()
    ligand_formats = ("pdbqt",)
    chunks = []

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        raise NotImplementedError

    def parse(self, job, stdout):
        raise NotImplementedError

    def prepare_batch(self, batch):
        batch.workdir.mkdir(parents=True, exist_ok=True)
        Limited.chunks.append([l.name for l in batch.ligands])

    def build_batch_command(self, batch, executable):
        return [str(executable), "-c", "print('ok')"]

    def parse_batch(self, batch, stdout):
        return [Result(l.name, self.id, error=REFUSAL, extras={"_details": {"code": "ADG-REFUSED"}}) if count_branches(l.path) > LIMIT
                else Result(l.name, self.id, score=-1.0) for l in batch.ligands]


def store_limit(engine_id, free_bonds=LIMIT):
    """What the engine's install or self-test stored: the same file the Plan reads its limits from."""
    plan_limits.save_limits(get_data(), engine_id, plan_limits.Limits(free_bonds, 200, 20, "probe", "fake 1.0", "2026-12-05T00:00:00+00:00", verified=True))


@pytest.fixture
def limited():
    register(Limited())
    Limited.chunks = []
    store_limit("limited")
    yield
    REGISTRY.pop("limited", None)


def one_batch(**kw):
    return EngineRun("limited", batch_size=10, buckets=(1000,), **kw)                # one free-bond band: the molecules share their batch


def rows_of(store, rid):
    return {r["ligand"]: r for r in store.results(rid)}


def test_skip_and_list_skips_a_molecule_found_over_the_limit_and_never_sends_it(tmp_path, limited):
    ligands = pdbqt_ligands(tmp_path, {"a": 3, "b": 12, "big": 25, "c": 7, "huge": 31})
    store, rid, c, events = make(tmp_path, ligands, [one_batch(remainder_policy="skip_and_list")])
    assert c.run() == "done"
    rows = rows_of(store, rid)
    assert {name: row["status"] for name, row in rows.items()} == {"a": "done", "b": "done", "c": "done", "big": "skipped", "huge": "skipped"}
    assert rows["big"]["code"] == "SKIPPED_BY_CHOICE"
    assert rows["big"]["error"] == "25 free bonds; Limited engine accepts at most 20. Skipped, as you chose for molecules found over a limit."
    assert "31 free bonds" in rows["huge"]["error"]
    assert sorted(name for chunk in Limited.chunks for name in chunk) == ["a", "b", "c"]            # the engine was never given the other two
    assert store.counts_by_engine(rid)["limited"] == {"done": 3, "failed": 0, "skipped": 2}
    started = next(e for e in events if e["type"] == "engine.started")
    assert started["total"] == 3 and started["pending"] == 3                                        # out of the pending list and out of the total
    meta = store.get_run(rid)["meta"]
    assert meta["engines"]["limited"]["skipped"] == 2 and meta["engines"]["limited"]["expected"] == 3 and meta["expected"]["limited"] == 3
    assert next(e for e in events if e["type"] == "engine.finished")["counts"] == {"done": 3, "failed": 0, "skipped": 2}
    assert "2 have problems" in meta["summary"]                                                     # a skipped row is a problem, listed as one


@pytest.mark.parametrize("policy", ["fail_visibly", None])
def test_without_skipping_the_engine_refuses_the_molecule_and_the_rest_of_its_batch_is_docked(tmp_path, limited, policy):
    """The engine's own refusal fills the row of the molecule; its neighbours in the batch are scored. Without an answer the run does the same."""
    ligands = pdbqt_ligands(tmp_path, {"a": 3, "big": 25, "c": 7})
    store, rid, c, _ = make(tmp_path, ligands, [one_batch(remainder_policy=policy)])
    assert c.run() == "done"
    assert Limited.chunks == [["a", "big", "c"]]                                                    # one batch, the molecule over the limit inside it
    rows = rows_of(store, rid)
    assert (rows["a"]["status"], rows["c"]["status"]) == ("done", "done")
    assert rows["big"]["status"] == "failed" and rows["big"]["code"] == "ADG-REFUSED" and rows["big"]["error"] == REFUSAL
    assert store.counts_by_engine(rid)["limited"] == {"done": 2, "failed": 1, "skipped": 0}


def test_a_resumed_screen_does_not_record_the_skip_twice(tmp_path, limited, monkeypatch):
    ligands = pdbqt_ligands(tmp_path, {"a": 3, "big": 25, "c": 7})
    store, rid, c, _ = make(tmp_path, ligands, [one_batch(remainder_policy="skip_and_list")])
    assert c.run() == "done"
    first = {name: row["updated"] for name, row in rows_of(store, rid).items() if row["status"] == "skipped"}
    assert list(first) == ["big"]
    calls = []
    original = store.mark_skipped
    monkeypatch.setattr(store, "mark_skipped", lambda *args, **kw: calls.append(args) or original(*args, **kw))
    Limited.chunks = []
    again = Campaign(store, rid, tmp_path / "rec.pdb", ligands, [one_batch(remainder_policy="skip_and_list")], tmp_path, tmp_path / "work")
    assert again.run() == "done"
    assert calls == [] and Limited.chunks == []                                                     # settled work is not touched, nothing is sent again
    assert store.counts_by_engine(rid)["limited"] == {"done": 2, "failed": 0, "skipped": 1}
    assert {name: row["updated"] for name, row in rows_of(store, rid).items() if row["status"] == "skipped"} == first
    assert store.get_run(rid)["meta"]["engines"]["limited"]["skipped"] == 1                        # counted once, not once a session


def test_nothing_is_skipped_for_a_limit_nobody_stored_or_one_the_program_cannot_know(tmp_path, limited):
    (get_data() / "engines" / "limited" / "limits.json").unlink()                                   # no probe, no headers, no table for this engine
    ligands = pdbqt_ligands(tmp_path, {"a": 3, "big": 25})
    store, rid, c, _ = make(tmp_path, ligands, [one_batch(remainder_policy="skip_and_list")])
    assert c.run() == "done"
    assert rows_of(store, rid)["big"]["status"] == "failed" and Limited.chunks == [["a", "big"]]    # the engine said no, in its own words


def test_an_engine_that_states_its_own_limit_is_believed_with_nothing_stored_for_it(tmp_path):
    class SelfDescribed(Limited):
        id, name, component = "selfdescribed", "Self-described engine", "selfdescribed"

        def limits(self, prefix, data_dir=None):                                                    # the contract's `Engine.limits`
            return {**unknown_limits(), "max_torsions": LIMIT, "source": "probe"}

    register(SelfDescribed())
    try:
        store, rid, c, _ = make(tmp_path, pdbqt_ligands(tmp_path, {"a": 3, "big": 25}), [EngineRun("selfdescribed", batch_size=10, remainder_policy="skip_and_list")])
        assert c.run() == "done"
        assert {name: row["status"] for name, row in rows_of(store, rid).items()} == {"a": "done", "big": "skipped"}
        assert "Self-described engine accepts at most 20" in rows_of(store, rid)["big"]["error"]
    finally:
        REGISTRY.pop("selfdescribed", None)


def test_what_the_plan_audited_is_not_the_remainder_and_keeps_its_own_answer(tmp_path, limited):
    """The plan showed its Decisions for the molecules it checked: one the person let fail visibly goes to the engine even when the rest are skipped."""
    ligands = pdbqt_ligands(tmp_path, {"a": 3, "kept": 25, "big": 31})
    audit = {"counts": {"free": 25}, "options_hash": "h"}
    store, rid, c, _ = make(tmp_path, ligands, [one_batch(remainder_policy="skip_and_list")], audits={"kept": audit})
    assert c.run() == "done"
    rows = rows_of(store, rid)
    assert (rows["a"]["status"], rows["kept"]["status"], rows["big"]["status"]) == ("done", "failed", "skipped")
    assert rows["kept"]["error"] == REFUSAL and Limited.chunks == [["a", "kept"]]
    # a screen continued later has no audits in hand: the plan's list of what it checked is stored with the configuration
    store2, rid2, c2, _ = make(tmp_path / "two", pdbqt_ligands(tmp_path / "two", {"a": 3, "kept": 25, "big": 31}),
                               [one_batch(remainder_policy="skip_and_list")], audited_by_plan=["kept"])
    assert c2.run() == "done"
    assert {name: row["status"] for name, row in rows_of(store2, rid2).items()} == {"a": "done", "kept": "failed", "big": "skipped"}


def test_only_an_engine_that_reads_the_prepared_pdbqt_has_molecules_skipped_for_it(tmp_path, limited):
    ligands = pdbqt_ligands(tmp_path, {"a": 3, "big": 25})
    store, rid, c, _ = make(tmp_path, ligands, [one_batch(remainder_policy="skip_and_list")])
    c._prepare()
    engine = REGISTRY["limited"]
    assert list(c._found_over_the_limit(engine, c.engines[0])) == ["big"]
    c.engine_inputs["limited"] = EngineInputs(c.receptor, {}, reads_file="sdf")                    # the same engine reading another file
    assert c._found_over_the_limit(engine, c.engines[0]) == {}


# ---- end to end: a sampled plan, the stored configuration, the Problems page, a restart ------------------------------------------------------
class FakeLimited(FakePdbqt):
    """A per-molecule engine that refuses a molecule over its limit the way a process does: a message and a non-zero exit."""
    id, name, component = "fakelimit", "Fake limited engine", "fakelimit"

    def build_command(self, job, executable):
        if count_branches(job.ligand.files["pdbqt"]) > LIMIT:
            return [str(executable), "-c", f"import sys; print({REFUSAL!r}); sys.exit(3)"]
        return super().build_command(job, executable)


@pytest.fixture
def screen(home, client):
    register(FakeLimited())
    store_limit("fakelimit")
    yield client
    REGISTRY.pop("fakelimit", None)


def sampled(tmp_path, counts):
    """12 supplied molecules for the fake engine, a stratified sample of 10 audited: two are left to the run, whichever their files are."""
    return dict(draft_doc(tmp_path, supplied(tmp_path, counts), engines=("fakelimit",), decisions={"supplied_pdbqt": {"option": "dock_as_is"}},
                          audit={"mode": "sample", "sample_size": 10, "seed": 7}))


def unchecked_names(client, tmp_path):
    """The two molecules the sample leaves to the run, found the way a person sees them: their rows say they are checked when prepared."""
    plan = plan_of(client, sampled(tmp_path, {f"m{i:02d}": 1 for i in range(12)}))
    rows = client.get(f"/api/plan/{plan['plan_id']}/ligands", params={"limit": 100}).json()["rows"]
    return sorted(r["name"] for r in rows if r["engines"]["fakelimit"]["text"] == "checked when prepared")


def start(client, tmp_path, option, over):
    counts = {f"m{i:02d}": 1 for i in range(12)}
    counts.update({name: 25 for name in over})
    plan = plan_of(client, {**sampled(tmp_path, counts), "over_limit_remainder": option})
    assert plan["can_start"] and plan["audit"]["remaining_policy"] == option, plan["start_label"]
    started = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert started.status_code == 201, started.text
    return started.json()["id"], wait_done(client, started.json()["id"])


def test_a_screen_that_skips_what_it_finds_over_the_limit_lists_it_and_keeps_it_skipped_when_continued(screen, tmp_path):
    over = unchecked_names(screen, tmp_path)
    assert len(over) == 2
    rid, run = start(screen, tmp_path, "skip_and_list", over)
    assert run["status"] == "done" and run["counts"] == {"done": 10, "failed": 0, "skipped": 2}
    config = runs_api.store().get_run(rid)["config"]
    assert config["engines"][0]["remainder_policy"] == "skip_and_list" and len(config["audited_by_plan"]) == 10
    assert run["config"]["engines"][0]["remainder_policy"] == "skip_and_list" and "audited_by_plan" not in run["config"]       # the list is not on every snapshot
    ledger = screen.get(f"/api/runs/{rid}/ledger").json()
    assert ledger["counts"]["problems"] == 2
    [group] = ledger["groups"]
    assert group["code"] == "SKIPPED_BY_CHOICE" and group["title"] == "Skipped by your choice" and group["count"] == 2
    assert sorted(group["ligands"]) == over
    assert group["reason"] == "25 free bonds; Fake limited engine accepts at most 20. Skipped, as you chose for molecules found over a limit."
    lane = next(l for l in run["engines"] if l["id"] == "fakelimit")
    assert lane["done"] == 10 and lane["skipped"] == 2 and lane["expected"] == 10
    assert screen.post(f"/api/runs/{rid}/restart").status_code == 202                  # continued: the two are settled, nothing is sent, nothing is written twice
    with screen.stream("GET", f"/api/runs/{rid}/events") as r:
        events = [json.loads(l[6:]) for l in r.iter_lines() if l.startswith("data: ")]
    assert next(e for e in events if e["type"] == "engine_started")["pending"] == 0 and events[-1]["type"] == "run_finished"
    assert screen.get(f"/api/runs/{rid}").json()["counts"] == {"done": 10, "failed": 0, "skipped": 2}


def test_a_screen_that_lets_it_fail_shows_the_engines_refusal_and_docks_the_rest(screen, tmp_path):
    over = unchecked_names(screen, tmp_path)
    rid, run = start(screen, tmp_path, "fail_visibly", over)
    assert run["counts"] == {"done": 10, "failed": 2, "skipped": 0}
    ledger = screen.get(f"/api/runs/{rid}/ledger").json()
    assert sorted(row["ligand"] for row in ledger["rows"]["rows"]) == over
    assert all(row["status"] == "failed" and REFUSAL in row["message"] for row in ledger["rows"]["rows"])
