"""The self-test's engine time is never negative (N044), and the versions of PDB2PQR and PROPKA are collected when the Plan is made (N045).

N044: AutoDock-GPU times a job with the wall clock, which a WSL2 host steps back by seconds; the DLG of a job a step lands in says `Run time -0.034 sec`. The
self-test copied that number into its document as `engine_seconds`; Ligandry's own `seconds` of the same docking is measured with a monotonic clock.

N045: the preparation card of a target names the versions of the tools that added its hydrogens (`prepared.tool_versions`), and nothing read them when a Plan
was made: the Methods said "with PDB2PQR and PROPKA" and the Plan's target block had no versions, so a Record sealed after the target was prepared again
could not say which versions the Plan had seen. (N055, the inert --heurmax, is in tests/test_fx_w3_buckets.py with the bands.)
"""

import gzip
import re
from pathlib import Path

from natz_data import DATA
from ligandry import record, targets
from ligandry.dlg import parse_dlg
from ligandry.engines.selftest import engine_seconds
from ligandry.plan.models import Draft, TargetDraft
from ligandry.plan.plan import PlanContext, ReceptorInfo, compute_plan, default_receptor_resolver
from test_plan import FakePdbqt, client, draft_doc, home, supplied  # noqa: F401  (home and client are fixtures)


# ---- N044 ---------------------------------------------------------------------------------------------------------------------------------------
def test_the_engines_own_time_is_reported_only_when_it_is_a_duration():
    assert engine_seconds(2.5) == 2.5 and engine_seconds(0.0) == 0.0 and engine_seconds(None) is None
    assert engine_seconds(-0.034) is None and engine_seconds(-1.9) is None


def test_a_dlg_whose_job_a_clock_step_landed_in_has_no_engine_time(tmp_path):
    text = gzip.open(DATA / "sc74020_orig__s173.dlg.gz", "rt").read()
    stepped = tmp_path / "stepped.dlg"
    stepped.write_text(re.sub(r"(?m)^Run time\s+[-+.\d]+\s*sec", "Run time -0.034 sec", text))
    parsed = parse_dlg(stepped)
    assert parsed.complete and parsed.run_time_s == -0.034                                  # the DLG says it: the engine's closing line is there, its number is not a time
    assert engine_seconds(parsed.run_time_s) is None


# ---- N045 ---------------------------------------------------------------------------------------------------------------------------------------
TOOLS = {"pdb2pqr": "3.6.1", "propka": "3.5.1"}


def plan_of_receptor(home, tmp_path, receptor):
    document = draft_doc(tmp_path, supplied(tmp_path, {"a": 2}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    ctx = PlanContext(prefix=home, data_dir=home, wait=True, engines={"fakepdbqt": FakePdbqt()}, resolve_receptor=lambda t: receptor)
    return compute_plan(Draft(**document), ctx)[0]


def prepared_receptor(tmp_path, **kw):
    return ReceptorInfo(tmp_path / "rec.pdb", "rec.pdb", "0" * 64, id="r1", prepared_sha="cd" * 32, ph=7.4, hydrogens="added", **kw)


def test_the_plan_names_the_versions_the_preparation_card_knows(home, tmp_path):
    plan = plan_of_receptor(home, tmp_path, prepared_receptor(tmp_path, tool_versions=TOOLS))
    assert plan.target.prepared == {"sha256": "cd" * 32, "state": "done", "tool_versions": TOOLS}
    assert "Hydrogens were added at pH 7.4 with PDB2PQR 3.6.1 and PROPKA 3.5.1." in plan.methods


def test_a_version_the_card_does_not_know_is_not_made_up(home, tmp_path):
    one = plan_of_receptor(home, tmp_path, prepared_receptor(tmp_path, tool_versions={"pdb2pqr": "3.6.1"}))
    assert "with PDB2PQR 3.6.1 and PROPKA." in one.methods and one.target.prepared["tool_versions"] == {"pdb2pqr": "3.6.1"}
    none = plan_of_receptor(home, tmp_path, prepared_receptor(tmp_path))
    assert "Hydrogens were added at pH 7.4 with PDB2PQR and PROPKA." in none.methods and "tool_versions" not in none.target.prepared


def test_a_stored_target_hands_the_versions_of_its_card_to_the_plan_and_the_record_keeps_the_plans(client):
    from fx_b2_data import FRAGMENT, upload_text
    created = upload_text(client, FRAGMENT.read_text(), "fragment.pdb")
    assert created.status_code == 201, created.text
    doc = targets.load(created.json()["id"])
    folder = targets.root() / doc["id"] / "prepared"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "receptor.pdbqt").write_text("REMARK x\n")
    card = {"state": "done", "file": "receptor.pdbqt", "sha256": "ab" * 32, "hydrogens_added": True, "ph_used": 7.4,
            "tool_versions": {**TOOLS, "meeko": "0.8.0"}}                                      # the card also names Meeko: the plan's own tool versions say that
    doc["prepared"] = card
    targets.save(doc)
    info = default_receptor_resolver(TargetDraft(receptor_id=doc["id"]))
    assert info.tool_versions == TOOLS
    stale = {**doc, "prepared": {**card, "state": "stale"}}
    targets.save(stale)
    assert default_receptor_resolver(TargetDraft(receptor_id=doc["id"])).tool_versions == {}
    # the Record names the versions the plan saw, even where the card has since been written again with other ones
    targets.save({**doc, "prepared": {**card, "tool_versions": {"pdb2pqr": "3.7.0", "propka": "3.5.1"}}})
    plan = {"target": {"receptor_id": doc["id"], "prepared": {"sha256": "ab" * 32, "tool_versions": {"pdb2pqr": "3.6.1"}}}, "inputs": {"receptor": {"id": doc["id"]}}}
    preparation = record._target_preparation(plan)
    assert preparation["tool_versions"] == {"pdb2pqr": "3.6.1", "propka": "3.5.1"} and preparation["hydrogens_added"] is True
