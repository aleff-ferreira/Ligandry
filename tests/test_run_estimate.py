"""`POST /api/runs/estimate` (API_CONTRACT 8.18): what a screen would take, from the Plan, through the same gate as Start, starting nothing.

The estimate of a screen is built from the Plan's own per-engine times (`ligandry/estimate_run.py`); the route is the one the hosted service calls
before it holds a job for approval, so a plan that cannot start must be refused here exactly as it would be refused there.
"""

import pytest

from test_plan import FakePdbqt, client, draft_doc, home, plan_of, supplied, wait_done  # noqa: F401  (home and client are fixtures)

from ligandry import estimate_run as er


def ready_plan(client, tmp_path, counts=None):
    doc = draft_doc(tmp_path, supplied(tmp_path, counts or {"a": 5, "b": 3}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    plan = plan_of(client, doc)
    assert plan["can_start"], plan["start_label"]
    return plan


# ---- the document ------------------------------------------------------------------------------------------------------------------------
def test_a_screen_is_estimated_without_being_started(client, tmp_path):
    plan = ready_plan(client, tmp_path)
    answer = client.post("/api/runs/estimate", json={"plan_id": plan["plan_id"], "name": "two molecules"})
    assert answer.status_code == 200, answer.text
    doc = answer.json()
    assert doc["kind"] == "screen" and doc["title"] == "Screen: two molecules" and doc["summary"].startswith("2 molecules")
    assert doc["seconds"]["low"] <= doc["seconds"]["typical"] <= doc["seconds"]["high"]
    assert doc["evidence"] in ("measured", "calibrated", "estimated") and [s["id"] for s in doc["stages"]][:2] == ["prepare", "fakepdbqt"]
    assert doc["hardware"]["cpu"]["core_seconds"] > 0 and doc["cost"]["money"] is None
    assert client.get("/api/runs").json() == []                                                 # nothing was started and no row was left behind
    assert client.post("/api/runs", json={"plan_id": plan["plan_id"]}).status_code == 201               # and the same plan still starts


def test_the_estimate_is_refused_as_the_start_would_be(client, tmp_path):
    open_decision = plan_of(client, draft_doc(tmp_path, supplied(tmp_path, {"a": 5})))
    refused = client.post("/api/runs/estimate", json={"plan_id": open_decision["plan_id"]})
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "DECISIONS_OPEN"
    missing = client.post("/api/runs/estimate", json={"plan_id": "0" * 12})
    assert missing.status_code in (404, 409, 422) and missing.json()["error"]["code"]
    assert client.get("/api/runs").json() == []


def test_on_the_hosted_workstation_only_its_engines_are_estimated(client, tmp_path, monkeypatch):
    plan = ready_plan(client, tmp_path)
    monkeypatch.setenv("LIGANDRY_HOSTED", "1")
    refused = client.post("/api/runs/estimate", json={"plan_id": plan["plan_id"]})
    assert refused.status_code == 422 and refused.json()["error"]["code"] == "STATION_ENGINE"           # the fake engine is not one of the six


# ---- how the engines' times become one estimate -------------------------------------------------------------------------------------------
def test_each_engine_is_a_stage_and_what_has_no_time_says_so(monkeypatch):
    monkeypatch.setattr(er, "gpu_name", lambda: "RTX 4090")
    config = {"engines": [{"engine_id": "autodock-gpu"}, {"engine_id": "boltz2", "seconds_per_ligand": 40}, {"engine_id": "gnina"}]}
    plan = {"engines": [{"id": "autodock-gpu", "estimate": {"seconds": {"low": 100, "high": 200}, "evidence": "measured"}}]}
    doc = er.screen(config, plan, 50, "caffeine set")
    assert doc["title"] == "Screen: caffeine set" and doc["summary"] == "50 molecules, AutoDock-GPU, Boltz-2, GNINA"
    assert [(s["id"], s["resource"], s["seconds"]) for s in doc["stages"]] == [("prepare", "cpu", 23.5), ("autodock-gpu", "gpu", 150.0), ("boltz2", "gpu", 2000.0), ("gnina", "gpu", 0.0)]
    assert doc["seconds"] == {"low": 2123.5, "typical": 2173.5, "high": 2223.5}                         # the engines' own ranges add up, not a spread of the sum
    assert doc["evidence"] == "estimated"                                                                # the weakest piece: Boltz-2 has a rule of thumb, GNINA nothing
    assert doc["warnings"] == ["No time estimate exists for GNINA: it has not been timed on this kind of job."]
    gpu = doc["hardware"]["gpu"]
    assert (gpu["needed"], gpu["device"], gpu["vram_mib"]) == (True, "RTX 4090", 12288)                 # the largest of what the engines wait for, not the sum: they run one at a time
    assert doc["hardware"]["memory_mib"] == 12000 and doc["hardware"]["disk_mib"] == int(60 + (0.2 + 8.0 + 0.3) * 50)
    assert doc["hardware"]["gpu"]["gpu_seconds"] == 2150.0


def test_one_molecule_is_not_plural_and_a_plan_that_measured_every_engine_is_measured():
    config = {"engines": [{"engine_id": "autodock-gpu"}]}
    plan = {"engines": [{"id": "autodock-gpu", "estimate": {"seconds": {"low": 10, "high": 30}, "evidence": "measured"}}]}
    doc = er.screen(config, plan, 1)
    assert doc["title"] == "Screen" and doc["summary"] == "1 molecule, AutoDock-GPU" and doc["evidence"] == "measured"


@pytest.mark.parametrize("engine, minimum", sorted(er.GPU_MIB.items()))
def test_the_memory_an_engine_waits_for_is_the_memory_the_workstation_waits_for(engine, minimum):
    """The estimate promises what the supervisor of the hosted workstation checks before it starts an engine: the same table."""
    import sys
    from pathlib import Path

    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "apps" / "pilot"))
    try:
        from compute import MINIMUM
    finally:
        sys.path.pop(0)
    assert MINIMUM[engine] == minimum


def test_pooled_estimate_does_not_imply_execution_on_the_coordinator(monkeypatch):
    from ligandry import estimate_run as er

    monkeypatch.setenv("LIGANDRY_POOL_SOCKET", "/test/placement.sock")
    monkeypatch.setenv("LIGANDRY_HOSTED", "1")
    monkeypatch.setattr(er, "gpu_name", lambda: pytest.fail("A pool estimate cannot assume a GPU"))
    doc = er.screen({"engines": [{"engine_id": "gnina"}]}, None, 1, "test")
    assert doc["hardware"]["gpu"]["device"] == "Compute pool"
    assert doc["hardware"]["gpu"]["vram_mib"] == 640
    assert any("dispatch" in message for message in doc["notes"])


def test_approval_uses_the_reviewed_step_ranges_once_in_plan_order():
    plan = {
        "steps": [
            {"id": "prepare_receptor", "title": "Use prepared protein", "seconds": {"low": 0, "high": 1}},
            {"id": "prepare_ligands", "title": "Prepare", "seconds": {"low": 2, "high": 4}},
            {"id": "dock", "title": "Dock", "seconds": {"low": 1, "high": 2}},
            {"id": "rank", "title": "Rank and save", "seconds": {"low": 2, "high": 30}},
        ],
        "engines": [{"id": "autodock-gpu", "estimate": {"seconds": {"low": 1, "high": 2}, "evidence": "measured"}}],
    }
    doc = er.screen({"engines": [{"engine_id": "autodock-gpu"}]}, plan, 1)
    assert doc["seconds"] == {"low": 5, "typical": 21, "high": 37}
    assert [s["id"] for s in doc["stages"]] == ["prepare", "autodock-gpu", "rank"]
    assert doc["stages"][0]["seconds"] == 3.5
    assert doc["hardware"]["gpu"]["gpu_seconds"] == 1.5
    assert doc["evidence"] == "estimated"
