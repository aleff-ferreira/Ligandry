"""What a running screen's document says about the molecules it still has to dock, and what it keeps to itself (N-items of the remainder fixer, third wave).

`expected` of an engine is what it is to dock: the molecules of the screen less the ones skipped for it (the planned skips and, with `skip_and_list`, the ones
found over its limit). The lane's `pending` and the Problems page's `not_attempted` subtracted the skipped rows from it a second time, so mid-run they were
short by the number of skipped molecules (and a screen with three skips and one molecule to go said nothing was left). The stored configuration of a screen
that took its molecules from a set names every one of them (`planned_ligand_names`); the document the live page polls has no use for that list.
Fixtures and the stand-in engine are those of tests/test_plan.py.
"""

import time
from pathlib import Path

import pytest

from ligandry.api import runs as runs_api
from ligandry.engines import REGISTRY, register
from ligandry.paths import get_data
from ligandry.plan import limits as plan_limits
from test_plan import TEST_LIMIT, FakePdbqt, client, draft_doc, home, plan_of, supplied, wait_done  # noqa: F401  (home and client are fixtures)

OVER = TEST_LIMIT["max_torsions"] + 5


class Gated(FakePdbqt):
    """A per-molecule engine that docks `b_wait` only when the test creates the gate file: the screen can be looked at while it is running."""
    id, name, component = "gatedfake", "Gated fake", "gatedfake"
    gate = Path(".")

    def build_command(self, job, executable):
        waits = job.ligand.name == "b_wait"
        code = f"import os, time\nwhile {waits!r} and not os.path.exists({str(Gated.gate)!r}):\n    time.sleep(0.01)\nprint('SCORE -1')"
        return [str(executable), "-c", code]


@pytest.fixture
def gated(home, tmp_path):
    register(Gated())
    Gated.gate = tmp_path / "gate"
    plan_limits.save_limits(get_data(), "gatedfake", plan_limits.Limits(TEST_LIMIT["max_torsions"], 200, 20, "probe", "fake 1.0", "2026-12-05T00:00:00+00:00", verified=True))
    yield
    Gated.gate.write_text("released")                                    # whatever the test found, no process is left waiting for it
    REGISTRY.pop("gatedfake", None)


def screen_with_three_skips(client, tmp_path):
    counts = {"a_small": 3, "b_wait": 4, **{f"big{i}": OVER for i in range(3)}}
    doc = draft_doc(tmp_path, supplied(tmp_path, counts), engines=("gatedfake",),
                    decisions={"supplied_pdbqt": {"option": "dock_as_is"}, "over_limit:gatedfake": {"option": "skip_engine"}})
    plan = plan_of(client, doc)
    assert plan["can_start"], plan["start_label"]
    started = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert started.status_code == 201, started.text
    return started.json()["id"]


def lane_of(client, rid):
    return next(l for l in client.get(f"/api/runs/{rid}").json()["engines"] if l["id"] == "gatedfake")


def wait_for_the_skips(client, rid, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        lane = lane_of(client, rid)
        if lane["skipped"] == 3 and lane["status"] == "running":
            return lane
        time.sleep(0.02)
    raise AssertionError(f"the screen never showed its three skips: {lane_of(client, rid)}")


def test_a_running_screen_counts_what_is_left_without_taking_the_skips_off_twice(gated, client, tmp_path):
    rid = screen_with_three_skips(client, tmp_path)
    lane = wait_for_the_skips(client, rid)
    assert lane["expected"] == 2 and lane["skipped"] == 3                                       # two to dock, three skipped for the engine
    assert lane["pending"] == lane["expected"] - lane["done"] - lane["failed"] and lane["pending"] >= 1       # `b_wait` is still to go
    by_engine = client.get(f"/api/runs/{rid}/ledger").json()["counts"]["by_engine"]["gatedfake"]
    assert by_engine["skipped"] == 3 and by_engine["not_attempted"] == 2 - by_engine["docked"] - by_engine["failed"] and by_engine["not_attempted"] >= 1
    Gated.gate.write_text("go")
    run = wait_done(client, rid)
    assert run["counts"] == {"done": 2, "failed": 0, "skipped": 3}
    done = lane_of(client, rid)
    assert (done["expected"], done["done"], done["pending"]) == (2, 2, 0)
    assert client.get(f"/api/runs/{rid}/ledger").json()["counts"]["by_engine"]["gatedfake"]["not_attempted"] == 0


def test_a_document_without_expected_counts_still_takes_the_skips_off_the_whole_set(client, tmp_path):
    """A screen that stored no `expected` falls back to the molecules of the set, skipped ones included: there the skips do come off."""
    lane = runs_api._lane("e", {"state": "running", "done": 1, "skipped": 3}, 5, {}, expected_has_skips=True)
    assert lane["pending"] == 1
    assert runs_api._lane("e", {"state": "running", "done": 1, "skipped": 3}, 2, {})["pending"] == 1      # expected without them: only done and failed come off
    assert runs_api._lane("e", {"state": "running", "done": 2, "failed": 1, "skipped": 3}, 2, {})["pending"] == 0     # never negative


# ---- the molecules a set run names stay in the stored configuration, not in the document the page polls ------------------------------------------------
def test_the_names_of_the_planned_molecules_are_stored_and_not_published(home, client, tmp_path):
    rid = runs_api.store().create_run("set screen", {"receptor": str(tmp_path / "rec.pdb"), "engines": [{"engine_id": "fakepdbqt"}], "library_id": "lib1",
                                                     "planned_ligand_names": ["cccccc", "aa"], "audited_by_plan": ["aa"], "ligand_dir": "/x"})
    runs_api.store().set_status(rid, "done")
    assert runs_api.store().get_run(rid)["config"]["planned_ligand_names"] == ["cccccc", "aa"]            # the run still reads them from the stored configuration
    shown = client.get(f"/api/runs/{rid}").json()["config"]
    assert "planned_ligand_names" not in shown and "audited_by_plan" not in shown and "ligand_dir" not in shown and shown["library_id"] == "lib1"
