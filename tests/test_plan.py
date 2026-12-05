"""The Plan, the ledger, the Decisions, Policies and the Start gate (API_CONTRACT 7, 8.1; UX_SPEC 4.6, 5.5, 5.7, 5.12).

These run without the chemistry environment: the molecules are supplied PDBQT files, which get the intake audit in pure
Python (I7), and the engine is a stand-in that reads PDBQT and reports the BRANCH count it found, like AutoDock-GPU's
DLG header. The engine's limits are a stored probe fixture under the data folder, never a literal in the plan.
"""

import hashlib
import json
import sys
import time
from pathlib import Path

import pytest
from pydantic import TypeAdapter

import real_env
from documented import documented, file_answer, operation, read_stream
from ligandry.api import jobs as jobs_module, plan as plan_module
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, Engine, EngineStatus, Result, register
from ligandry.engines.autodock_gpu import count_branches
from ligandry.paths import get_data
from ligandry.plan import gate
from ligandry.plan.models import Draft, RIGID_ACK_TEXT_VERSION
from ligandry.plan.plan import PlanContext, compute_plan

TEST_LIMIT = {"max_torsions": 40, "max_atoms": 200, "max_atom_types": 20}      # a probe fixture of the stand-in, not an engine limit


class FakePdbqt(Engine):
    """Reads the prepared PDBQT and reports the BRANCH count it moved (what the free-bond receipt checks)."""
    id, name, component = "fakepdbqt", "Fake PDBQT engine", "fakepdbqt"
    capabilities = frozenset()
    ligand_formats = ("pdbqt",)

    def detect(self, prefix):
        return EngineStatus(True, version="fake 1.0", executable=Path(sys.executable))

    def schema(self):
        return {"type": "object", "properties": {"seed": {"type": "integer", "title": "Seed"}, "nrun": {"type": "integer", "default": 5, "title": "Runs"}}}

    def build_command(self, job, executable):
        return [str(executable), "-c", f"print('SCORE -{count_branches(job.ligand.files['pdbqt'])}')"]

    def parse(self, job, stdout):
        n = count_branches(job.ligand.files["pdbqt"])
        return Result(job.ligand.name, self.id, score=float(stdout.split("SCORE")[1].split()[0]),
                      extras={"rotatable_bonds": float(n), "_details": {"seeds": [job.params.get("seed")], "engine_version": "fake 1.0"}})


class FakeSmiles(Engine):
    id, name, component, capabilities = "fakesmiles", "Fake SMILES engine", "fakesmiles", frozenset()

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        return [str(executable), "-c", "print('SCORE -1')"]

    def parse(self, job, stdout):
        return Result(job.ligand.name, self.id, score=-1.0)


def pdbqt(path: Path, branches: int, smiles=None) -> Path:
    lines = ([f"REMARK SMILES {smiles}"] if smiles else []) + ["ROOT", "ATOM      1  C   LIG A   1       0.000   0.000   0.000  1.00  0.00    +0.000 C ", "ENDROOT"]
    for i in range(2, branches + 2):
        lines += [f"BRANCH 1 {i}", f"ATOM  {i:5d}  C   LIG A   1    {i * 1.5:8.3f}   0.000   0.000  1.00  0.00    +0.000 C ", f"ENDBRANCH 1 {i}"]
    lines.append(f"TORSDOF {branches}")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n")
    return path


@pytest.fixture
def home(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("LIGANDRY_HOME", str(home))
    records = get_data() / "engines" / "fakepdbqt"                 # engine records (limits, health) live in the data folder, not the prefix
    records.mkdir(parents=True)
    (records / "limits.json").write_text(json.dumps({**TEST_LIMIT, "source": "probe", "engine_version": "fake 1.0",
                                                     "checked_at": "2026-10-25T00:00:00+00:00", "verified": True,
                                                     "max_grid_points": None, "atom_types_source": "probe", "notes": []}))
    register(FakePdbqt())
    register(FakeSmiles())
    (tmp_path / "rec.pdb").write_text("ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\n")
    yield home
    REGISTRY.pop("fakepdbqt", None)
    REGISTRY.pop("fakesmiles", None)


@pytest.fixture
def client(home):
    return make_client(app)


def draft_doc(tmp_path, ligands, engines=("fakepdbqt",), **extra):
    doc = {"name": "t", "target": {"path": str(tmp_path / "rec.pdb")}, "molecules": {"ligands": ligands},
           "engines": [{"id": e} for e in engines]}
    doc.update(extra)
    return doc


def supplied(tmp_path, counts, smiles=None):
    return [{"name": name, "path": str(pdbqt(tmp_path / "in" / f"{name}.pdbqt", n, smiles))} for name, n in counts.items()]


def plan_of(client, doc):
    r = client.post("/api/plan", json={"draft": doc, "wait": True})
    assert r.status_code == 200, r.text
    return r.json()


def wait_done(c, rid, timeout=20):
    t0 = time.time()
    while time.time() - t0 < timeout:
        run = c.get(f"/api/runs/{rid}").json()
        if run["status"] in ("done", "failed", "stopped"):
            return run
        time.sleep(0.05)
    raise AssertionError("run did not finish")


# ---- supplied files: a Decision, never silent use (UX_SPEC 5.9; HT08) ------------------------------------------------------------
def test_supplied_files_open_a_decision_that_blocks_start_until_answered(client, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 5, "b": 3}))
    plan = plan_of(client, doc)
    assert plan["valid"] and not plan["can_start"] and plan["audit"]["status"] == "complete" and plan["audit"]["audited"] == 2
    assert [d["kind"] for d in plan["decisions"]] == ["supplied_pdbqt"] and plan["decisions"][0]["affects"]["ligand_names"] == ["a", "b"]
    assert not any(o["recommended"] and o["id"] != "re_prepare" for o in plan["decisions"][0]["options"])    # the safe option only
    assert plan["start_label"] == "Start blocked: 1 decision to make" and plan["readiness"]["molecules"]["status"] == "needs_you"
    rows = client.get(f"/api/plan/{plan['plan_id']}/ligands").json()["rows"]
    assert {r["name"]: r["engines"]["fakepdbqt"]["status"] for r in rows} == {"a": "needs_you", "b": "needs_you"}
    assert all(r["flags"] == ["SUPPLIED_FILE_UNAUDITED"] and r["source"] == "supplied_pdbqt" and r["audited"] for r in rows)
    r = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "DECISIONS_OPEN"
    assert r.json()["current"]["decisions"][0]["id"] == "supplied_pdbqt"
    # answered: dock as supplied, stamped "Prepared elsewhere"; the run then confirms the free bonds from the file
    doc["decisions"] = {"supplied_pdbqt": {"option": "dock_as_is"}}
    plan = plan_of(client, doc)
    assert plan["can_start"] and plan["start_label"].startswith("Start screening 2 molecules")
    assert plan["decisions"][0]["answered_by"]["option"] == "dock_as_is" and plan["flexibility"]["supplied"] == 2
    rows = client.get(f"/api/plan/{plan['plan_id']}/ligands").json()["rows"]
    assert all(r["engines"]["fakepdbqt"]["text"] == "ok (prepared elsewhere)" and r["flex"]["label"] == "Prepared elsewhere" for r in rows)
    r = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert r.status_code == 201, r.text
    assert r.json()["plan_id"] == plan["plan_id"]
    run = wait_done(client, r.json()["id"])
    assert run["status"] == "done" and run["plan_id"] == plan["plan_id"]
    receipts = client.get(f"/api/runs/{run['id']}/receipts", params={"claim": "free_bonds"}).json()
    assert {(x["subject"]["ligand"], x["verdict"]) for x in receipts["rows"]} == {("a", "confirmed"), ("b", "confirmed")}
    assert receipts["rows"][0]["planned"]["value"] in (5, 3) and receipts["rows"][0]["observed"]["basis"].startswith("engine:")


def test_a_rigid_supplied_file_with_a_structure_is_a_rigid_body_decision(client, tmp_path):
    """HT03 needs the structure's own count (RDKit, in the worker); without the environment the file is 'prepared elsewhere'."""
    doc = draft_doc(tmp_path, supplied(tmp_path, {"flat": 0}, smiles="CCOCC"))
    plan = plan_of(client, doc)
    kinds = {d["kind"] for d in plan["decisions"]}
    rows = client.get(f"/api/plan/{plan['plan_id']}/ligands").json()["rows"]
    if plan["flexibility"]["options"].get("meeko"):                                              # the real worker counted the candidates
        assert "rigid_body_found" in kinds and "RIGID_BODY" in rows[0]["flags"]
        assert rows[0]["decision_ids"] == ["rigid_body_found:flat"]
        decision = next(d for d in plan["decisions"] if d["kind"] == "rigid_body_found")
        assert [o["id"] for o in decision["options"]] == ["re_prepare", "dock_rigid", "leave_out"] and decision["options"][1]["needs_ack"]
        r = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
        assert r.status_code == 409 and r.json()["error"]["code"] == "DECISIONS_OPEN"
        doc["decisions"] = {"rigid_body_found:flat": {"option": "dock_rigid"}}
        plan = plan_of(client, doc)                                                              # no acknowledgement: still blocked (I4)
        assert not plan["can_start"] and any(b["code"] == "E_DECISION_ANSWER" for b in plan["blockers"])
        doc["acks"] = [{"ack": "user", "at": "2026-10-25T00:00:00+00:00", "molecules": 1, "text_version": RIGID_ACK_TEXT_VERSION}]
        plan = plan_of(client, doc)
        assert plan["can_start"] and plan["flexibility"]["rigid_bodies"] == 1
        rows = client.get(f"/api/plan/{plan['plan_id']}/ligands").json()["rows"]
        assert rows[0]["engines"]["fakepdbqt"]["status"] == "rigid_body" and rows[0]["flex"]["label"] == "Rigid body (your choice)"
    else:
        assert kinds == {"supplied_pdbqt"} and rows[0]["flags"] == ["SUPPLIED_FILE_UNAUDITED"]


# ---- over the limit: the four options, no preselection, a Policy answers it visibly (FX-5, FX-6, MD8) ---------------------------------
def test_over_limit_is_a_decision_with_no_preselected_option_and_the_limit_comes_from_the_probe(client, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"big": TEST_LIMIT["max_torsions"] + 5, "small": 3}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    plan = plan_of(client, doc)
    over = next(d for d in plan["decisions"] if d["kind"] == "over_limit")
    assert over["id"] == "over_limit:fakepdbqt" and over["affects"] == {"ligands": 1, "engines": ["fakepdbqt"], "ligand_names": ["big"]}
    assert [o["id"] for o in over["options"]] == ["skip_engine", "skip_all", "freeze_to_fit", "fail_visibly"] and not any(o["recommended"] for o in over["options"])
    assert str(TEST_LIMIT["max_torsions"]) in over["question"] and "probe" in over["question"] and over["link"]["label"] == "Change engines"
    assert plan["flexibility"]["limits"]["fakepdbqt"]["source"] == "probe" and plan["flexibility"]["limits"]["fakepdbqt"]["max_torsions"] == TEST_LIMIT["max_torsions"]
    assert plan["engines"][0]["status"] == "needs_decision" and plan["engines"][0]["counts"]["needs_decision"] == 1
    rows = {r["name"]: r for r in client.get(f"/api/plan/{plan['plan_id']}/ligands").json()["rows"]}
    assert "OVER_LIMIT(fakepdbqt)" in rows["big"]["flags"] and rows["big"]["engines"]["fakepdbqt"]["status"] == "needs_you"
    assert client.get(f"/api/plan/{plan['plan_id']}/ligands", params={"status": "needs_you"}).json()["total"] == 1
    doc["decisions"]["over_limit:fakepdbqt"] = {"option": "skip_engine"}
    plan = plan_of(client, doc)
    assert plan["can_start"] and plan["start_label"] == "Start screening 2 molecules (1 will be skipped for Fake PDBQT engine)"
    rows = {r["name"]: r for r in client.get(f"/api/plan/{plan['plan_id']}/ligands").json()["rows"]}
    assert rows["big"]["engines"]["fakepdbqt"]["text"] == "skipped (your choice)" and plan["engines"][0]["counts"]["skipped"] == 1
    doc["decisions"]["over_limit:fakepdbqt"] = {"option": "fail_visibly"}
    plan = plan_of(client, doc)
    rows = {r["name"]: r for r in client.get(f"/api/plan/{plan['plan_id']}/ligands").json()["rows"]}
    assert rows["big"]["engines"]["fakepdbqt"]["text"] == f"will fail: {TEST_LIMIT['max_torsions'] + 5} free bonds > {TEST_LIMIT['max_torsions']}"
    r = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert r.status_code == 201
    run = wait_done(client, r.json()["id"])
    assert run["status"] == "done"
    results = client.get(f"/api/runs/{run['id']}/results").json()
    rows = results.get("rows") or results.get("results") if isinstance(results, dict) else results
    assert {r.get("ligand") or r.get("name") for r in rows} == {"big", "small"}


def test_a_named_policy_answers_the_over_limit_decision_and_is_printed(client, tmp_path):
    r = client.post("/api/settings/policies", json={"name": "Triage", "class": "over_limit", "answer": "skip_and_list", "description": "skip and list"})
    assert r.status_code == 201 and r.json()["id"] == "triage" and r.json()["class"] == "over_limit"
    assert client.get("/api/settings/policies").json()["policies"][0]["name"] == "Triage"
    for klass in ("rigid_ack", "hetero_group", "msa_server", "box_conflict", "nonstandard_residue"):
        r = client.post("/api/settings/policies", json={"name": "No", "class": klass, "answer": "x"})
        assert r.status_code == 422 and r.json()["error"]["code"] == "POLICY_CLASS"
    assert client.post("/api/settings/policies", json={"name": "Bad", "class": "over_limit", "answer": "make_rigid"}).status_code == 422
    doc = draft_doc(tmp_path, supplied(tmp_path, {"big": TEST_LIMIT["max_torsions"] + 1}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}}, policies=["triage"])
    plan = plan_of(client, doc)
    assert plan["can_start"] and plan["policies_applied"] == [{"decision_id": "over_limit:fakepdbqt", "policy_id": "triage", "policy_name": "Triage", "option": "skip_engine"}]
    assert "(your policy 'Triage')" in plan["sentence_plain"]
    assert next(d for d in plan["decisions"] if d["kind"] == "over_limit")["answered_by"]["policy"] == "triage"
    r = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert r.status_code == 201
    run = wait_done(client, r.json()["id"])
    record = client.get(f"/api/runs/{run['id']}/record").json()
    assert record["policies"][0]["policy"]["name"] == "Triage"
    assert client.get("/api/settings/policies").json()["policies"][0]["used_by"][0]["run_id"] == run["id"]
    assert client.put("/api/settings/policies/triage", json={"name": "Triage 2", "class": "over_limit", "answer": "fail_visibly"}).json()["answer"] == "fail_visibly"
    assert client.delete("/api/settings/policies/triage").json() == {"ok": True}
    assert client.delete("/api/settings/policies/triage").status_code == 404
    plan = plan_of(client, doc)
    assert not plan["can_start"] and any(n["code"] == "E_POLICY_UNKNOWN" for n in plan["notices"])


# ---- the gate: stale inputs, the acknowledgement, the legacy body --------------------------------------------------------------------
def test_start_is_refused_when_the_protein_file_changed_after_the_plan(client, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 2}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    plan = plan_of(client, doc)
    assert plan["can_start"]
    (tmp_path / "rec.pdb").write_text("ATOM      1  N   GLY A   1       1.000   0.000   0.000  1.00  0.00           N\n")
    r = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "PLAN_STALE"
    assert "protein file" in r.json()["error"]["cause"] and r.json()["current"]["diff"]["changes"][0]["label"] == "protein file"


def test_rigid_mode_needs_the_acknowledgement_and_stamps_everything(client, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 4}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}}, flexibility={"mode": "rigid"})
    r = client.post("/api/plan", json={"draft": doc, "wait": True})
    assert r.status_code == 200
    plan = r.json()
    assert any(d["kind"] == "rigid_ack" for d in plan["decisions"]) and not plan["can_start"] and plan["flexibility"]["stamp"] is None
    ack = next(d for d in plan["decisions"] if d["kind"] == "rigid_ack")
    assert ack["options"][0]["id"] == "keep_free" and ack["options"][0]["recommended"] and ack["options"][1]["needs_ack"]
    doc["acks"] = [{"ack": "user", "at": "2026-10-25T00:00:00+00:00", "molecules": 1, "text_version": RIGID_ACK_TEXT_VERSION, "reason": "fragments"}]
    plan = plan_of(client, doc)
    assert plan["can_start"] and plan["flexibility"]["stamp"] == "rigid_body" and plan["flexibility"]["ack"]["reason"] == "fragments"
    assert "Rigid body (your choice)" in plan["sentence_plain"] and plan["flexibility"]["mode"] == "rigid"
    rows = client.get(f"/api/plan/{plan['plan_id']}/ligands").json()["rows"]
    assert rows[0]["engines"]["fakepdbqt"]["status"] == "rigid_body"
    r = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert r.status_code == 201
    run = wait_done(client, r.json()["id"])
    record = client.get(f"/api/runs/{run['id']}/record").json()
    assert record["acks"][0]["reason"] == "fragments" and record["flexibility"]["stamp"] == "rigid_body"


def test_the_legacy_door_is_a_no_op_without_file_engines_and_the_same_gate_with_them(home, tmp_path):
    config = {"name": "legacy", "receptor": str(tmp_path / "rec.pdb"), "ligands": [{"name": "x", "smiles": "CCO"}], "engines": [{"engine_id": "fakesmiles"}]}
    verdict = gate.check_startable(legacy=config)
    assert verdict.ok and verdict.legacy and verdict.run_config == config
    files = supplied(tmp_path, {"a": 3})
    config = {"name": "legacy", "receptor": str(tmp_path / "rec.pdb"), "ligands": files, "engines": [{"engine_id": "fakepdbqt"}]}
    verdict = gate.check_startable(legacy=config)
    assert not verdict.ok and verdict.code == "DECISIONS_OPEN" and verdict.decisions[0]["kind"] == "supplied_pdbqt"
    config["decisions"] = {"supplied_pdbqt": {"option": "dock_as_is"}}
    verdict = gate.check_startable(legacy=config)
    assert verdict.ok and verdict.run_config["plan_id"] and verdict.run_config["ligand_dir"] and verdict.audits["a"]["counts"]["free"] == 3
    assert verdict.run_config["engines"][0]["engine_id"] == "fakepdbqt"
    config = {"name": "legacy", "receptor": str(tmp_path / "rec.pdb"), "ligands": supplied(tmp_path / "r", {"b": 2}), "engines": [{"engine_id": "fakepdbqt"}],
              "flexibility": {"mode": "rigid"}, "decisions": {"supplied_pdbqt": {"option": "dock_as_is"}}}
    assert gate.check_startable(legacy=config).code == "DECISIONS_OPEN"                        # rigid without the acknowledgement


# ---- the ledger: paging bound to its view, filters, the audit document ------------------------------------------------------------
def test_ledger_paging_is_bound_to_the_view(client, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {f"m{i:02d}": i for i in range(1, 8)}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    plan = plan_of(client, doc)
    page = client.get(f"/api/plan/{plan['plan_id']}/ligands", params={"limit": 3, "sort": "-free"}).json()
    assert [r["name"] for r in page["rows"]] == ["m07", "m06", "m05"] and page["total"] == 7 and page["next_cursor"]
    page2 = client.get(f"/api/plan/{plan['plan_id']}/ligands", params={"limit": 3, "sort": "-free", "cursor": page["next_cursor"]}).json()
    assert [r["name"] for r in page2["rows"]] == ["m04", "m03", "m02"]
    r = client.get(f"/api/plan/{plan['plan_id']}/ligands", params={"limit": 3, "sort": "name", "cursor": page["next_cursor"]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "E_CURSOR"
    assert client.get(f"/api/plan/{plan['plan_id']}/ligands", params={"q": "m0", "limit": 2}).json()["total"] == 7
    assert client.get(f"/api/plan/{plan['plan_id']}/ligands", params={"status": "flags"}).json()["total"] == 7
    assert client.get(f"/api/plan/{plan['plan_id']}/ligands", params={"status": "nope"}).status_code == 422
    audit = client.get(f"/api/plan/{plan['plan_id']}/ligands/m03/audit").json()
    assert audit["ligand"] == "m03" and audit["counts"]["free"] == 3 and audit["row"]["name"] == "m03" and audit["reasons"]["amide"]["title"] == "Amide"
    assert audit["limits"]["fakepdbqt"]["max_torsions"] == TEST_LIMIT["max_torsions"] and audit["limits"]["fakepdbqt"]["ok"] is True
    assert client.get(f"/api/plan/{plan['plan_id']}/ligands/nope/audit").status_code == 404
    assert client.get("/api/plan/000000000000").status_code == 404
    assert client.get("/api/plan/not-an-id").status_code == 404


def test_ledger_filter_narrows_the_list_and_is_bound_to_its_cursor(client, tmp_path):
    """F166: the free-bond brush of the flexibility page sends `filter=free:3..4` (the string `encodeFilters` writes); the server used to
    drop it, so the page said it showed 3 to 4 free bonds over a list of every molecule."""
    doc = draft_doc(tmp_path, supplied(tmp_path, {f"m{i:02d}": i for i in range(1, 8)}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    pid = plan_of(client, doc)["plan_id"]

    def ledger(**params):
        return client.get(f"/api/plan/{pid}/ligands", params=params)

    assert ledger().json()["total"] == 7
    brushed = ledger(filter="free:3..4").json()
    assert [r["name"] for r in brushed["rows"]] == ["m03", "m04"] and brushed["total"] == 2
    assert "free:3..4" in brushed["applied"]["filter"]                    # the page can see what was applied
    for spelling in ("free=3..4", "free 3..4", "v=1;free:3..4", "free>=3;free<=4", "free in 3,4"):
        assert [r["name"] for r in ledger(filter=spelling).json()["rows"]] == ["m03", "m04"], spelling
    assert [r["name"] for r in ledger(filter="free:..2").json()["rows"]] == ["m01", "m02"]      # an open end
    assert [r["name"] for r in ledger(filter="free:6..").json()["rows"]] == ["m06", "m07"]
    assert [r["name"] for r in ledger(filter="free!=1;atoms<=3", sort="-free").json()["rows"]] == ["m02"]   # more than one count, with a sort
    assert ledger(filter="free:3..4", q="m04").json()["total"] == 1       # beside the search and the status filters
    assert ledger(filter="free:3..4", status="flags").json()["total"] == 2
    assert ledger(filter="free:8..9").json()["total"] == 0

    # a page cursor belongs to the view it was made for, the filter included (API_CONTRACT 1.4)
    first = ledger(filter="free:2..6", limit=2).json()
    assert first["next_cursor"] and first["total"] == 5
    assert [r["name"] for r in ledger(filter="free:2..6", limit=2, cursor=first["next_cursor"]).json()["rows"]] == ["m04", "m05"]
    for other in ({"filter": "free:3..4"}, {}):
        r = ledger(limit=2, cursor=first["next_cursor"], **other)
        assert r.status_code == 422 and r.json()["error"]["code"] == "E_CURSOR"

    # a clause the ledger cannot read is an answer, not a silently unfiltered list
    for bad in ("mw<=500", "free:a..b", "free ~ 3", "free"):
        r = ledger(filter=bad)
        assert r.status_code == 422 and r.json()["error"]["code"] == "E_VALIDATION", bad


def test_a_sampled_audit_blocks_start_until_the_remainder_policy_is_chosen(client, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {f"m{i:02d}": 1 for i in range(12)}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}},
                    audit={"mode": "sample", "sample_size": 10, "seed": 7})
    plan = plan_of(client, doc)
    assert plan["audit"]["status"] == "sampled" and plan["audit"]["method"] == "stratified_sample" and plan["audit"]["audited"] == 10
    remainder = next(d for d in plan["decisions"] if d["kind"] == "over_limit_remainder")
    assert [o["id"] for o in remainder["options"]] == ["skip_and_list", "fail_visibly", "pause_and_ask"] and not any(o["recommended"] for o in remainder["options"])
    assert not plan["can_start"] and any(n["code"] == "X-SAMPLED-AUDIT" for n in plan["notices"])
    rows = client.get(f"/api/plan/{plan['plan_id']}/ligands").json()["rows"]
    assert sum(1 for r in rows if r["engines"]["fakepdbqt"]["text"] == "checked when prepared") == 2
    doc["over_limit_remainder"] = "pause_and_ask"
    plan = plan_of(client, doc)
    assert plan["can_start"] and plan["audit"]["remaining_policy"] == "pause_and_ask" and "pauses and asks you" in plan["sentence_plain"]


# ---- the planner on its own, and what the page never computes ---------------------------------------------------------------------
def test_compute_plan_hashes_the_inputs_not_the_audit_and_reads_nothing_literal(home, tmp_path):
    files = supplied(tmp_path, {"a": 2})
    draft = Draft(**draft_doc(tmp_path, files, decisions={"supplied_pdbqt": {"option": "dock_as_is"}}))
    ctx = PlanContext(prefix=home, data_dir=home, wait=True)
    plan, ledger, private = compute_plan(draft, ctx)
    plan2, _, _ = compute_plan(draft, PlanContext(prefix=home, data_dir=home, wait=True))
    assert plan.plan_id == plan2.plan_id == plan.plan_hash[:12] and plan.can_start
    assert private["receptor_path"] == str(tmp_path / "rec.pdb") and "receptor_path" not in plan.model_dump_json()
    assert plan.engines[0].limits.max_torsions == TEST_LIMIT["max_torsions"] and plan.engines[0].limits.source == "probe"
    assert plan.engines[0].honours == {"free_bonds": "n/a", "opened_macrocycle": "n/a", "frozen_bonds": "n/a", "rigid_body": "n/a"}
    assert plan.flexibility.not_sampled.startswith("What these engines do not explore")
    assert plan.readiness["pocket"].status == "note" and plan.steps[-1].id == "rank"
    assert ledger[0]["audit_url"] == f"/api/plan/{plan.plan_id}/ligands/a/audit"
    changed = Draft(**draft_doc(tmp_path, files, decisions={"supplied_pdbqt": {"option": "dock_as_is"}}, flexibility={"amides": "flexible"}))
    plan3, _, _ = compute_plan(changed, ctx)
    assert plan3.plan_id != plan.plan_id and plan3.flexibility.changed_from_defaults == ["amides", "mode"]


def test_home_names_the_rule_that_fired(client, tmp_path):
    assert client.get("/api/home").json()["rule_id"] == 7
    r = client.post("/api/drafts", json={"name": "needy", "needs_you": 0})
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 1}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    plan = plan_of(client, doc)
    r = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert r.status_code == 201
    wait_done(client, r.json()["id"])
    assert client.get("/api/home").json()["rule_id"] == 8


def test_boltz_preserves_a_reviewed_state_set_by_default_and_honours_an_explicit_affinity_choice(home, tmp_path):
    from ligandry.engines.base import Ligand

    library = "0123456789ab"
    document = draft_doc(tmp_path, [], ("boltz2",), molecules={"library_id": library})
    ctx = PlanContext(prefix=home, data_dir=home, start_jobs=False,
                      load_library=lambda _: ([Ligand("phenolate", "[O-]c1ccccc1")], "sha", "State panel"))
    draft = Draft(**document)
    original, _, _ = compute_plan(draft, ctx)
    assert original.engines[0].params.get("predict_affinity", True)
    directory = home / "libraries" / library
    directory.mkdir(parents=True)
    (directory / "protonation.json").write_text(json.dumps({"kind": "protonation", "selected": [{"charge": -1}]}))
    reviewed, _, _ = compute_plan(draft, ctx)
    assert reviewed.plan_hash != original.plan_hash
    assert reviewed.engines[0].params["predict_affinity"] is False
    assert reviewed.engines[0].effective_params["predict_affinity"].provenance == "derived"
    assert any(n.code == "B2-STATE-POSE" for n in reviewed.notices)
    assert "predict_affinity" not in draft.engines[0].params
    for requested in (True, False):
        draft.engines[0].params["predict_affinity"] = requested
        explicit, _, _ = compute_plan(draft, ctx)
        assert explicit.engines[0].params["predict_affinity"] is requested
        assert explicit.engines[0].effective_params["predict_affinity"].provenance == "chosen"
        assert any(n.code == ("B2-STATE-AFFINITY" if requested else "B2-STATE-POSE") for n in explicit.notices)


def test_every_plan_route_has_a_response_model():
    from ligandry.api import drafts as drafts_module, plan as plan_module
    for module in (plan_module, drafts_module):
        for route in module.router.routes:
            if route.path.endswith("/events"):                                                  # a stream: `response_class`, not a model
                continue
            assert route.response_model is not None, route.path


# ---- SEC-8: the planner reads `target.path` and `molecules.ligands[].path`, so it asks the setting first ----------------------------
def test_a_draft_that_names_files_by_path_is_refused_when_server_paths_are_off(client, tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))               # the settings file is this test's own, never the owner's
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 1, "b": 2}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    assert client.get("/api/settings").json()["advanced"]["allow_server_paths"] is True              # the default stays on
    plan = plan_of(client, doc)                                                                         # so the legacy door works as before
    stored = client.post("/api/drafts", json=doc)
    assert stored.status_code == 201
    assert client.put("/api/settings", json={"advanced": {"allow_server_paths": False}}).status_code == 200
    for body in ({"draft": doc, "wait": True}, {"draft_id": stored.json()["id"], "wait": True}):         # inline and stored
        r = client.post("/api/plan", json=body)
        assert r.status_code == 403 and r.json()["code"] == "E_SERVER_PATHS_OFF", body
        assert "target.path" in r.json()["cause"] and "molecules.ligands[0].path" in r.json()["cause"] and "molecules.ligands[1].path" in r.json()["cause"]
        assert r.json()["fixes"][0]["kind"] == "navigate" and str(tmp_path) not in r.text                # no path is echoed back
        assert documented(r, "POST", "/api/plan").error.code == "E_SERVER_PATHS_OFF"
    assert client.get(f"/api/plan/{plan['plan_id']}").status_code == 200                                # a plan already stored is only read
    # the drafts refuse the same thing at the door, and say which fields named a path
    r = client.post("/api/drafts", json=doc)
    assert r.status_code == 403 and r.json()["code"] == "E_SERVER_PATHS_OFF" and documented(r, "POST", "/api/drafts").error.severity == "blocker"
    clean = client.post("/api/drafts", json={"name": "clean", "molecules": {"ligands": [{"name": "m", "smiles": "CCO"}]}})
    assert clean.status_code == 201                                                                     # a draft without a path is untouched
    r = client.patch(f"/api/drafts/{clean.json()['id']}", json={"target": {"path": str(tmp_path / "rec.pdb")}}, headers={"If-Match": clean.json()["etag"]})
    assert r.status_code == 403 and r.json()["cause"].endswith("Paths were given in target.path.") and r.json()["fixes"][0]["to"] == "target"
    r = client.put(f"/api/drafts/{clean.json()['id']}", json={"name": "x", "target": {"path": str(tmp_path / "rec.pdb")}}, headers={"If-Match": clean.json()["etag"]})
    assert r.status_code == 403
    old = stored.json()                                                                                 # a draft stored while paths were allowed
    r = client.patch(f"/api/drafts/{old['id']}", json={"name": "renamed"}, headers={"If-Match": old["etag"]})
    assert r.status_code == 403                                                                         # cannot be edited while it carries a path
    r = client.patch(f"/api/drafts/{old['id']}", json={"name": "renamed", "target": {"path": None}, "molecules": {"ligands": [{"name": "a", "smiles": "CCO"}]}},
                     headers={"If-Match": old["etag"]})
    assert r.status_code == 200 and r.json()["target"]["path"] is None and r.json()["name"] == "renamed"   # taking the paths out is allowed
    assert client.put("/api/settings", json={"advanced": {"allow_server_paths": True}}).status_code == 200
    assert client.post("/api/plan", json={"draft": doc, "wait": True}).status_code == 200


# ---- the audit stream is documented, and what it sends validates against the documented events ----------------------------------------
def frames(client, url, **headers):
    r = read_stream(client, url, **headers)                                       # a stream that never ends fails after 30 s, never stalls
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    lines = r.lines
    return [json.loads(line[6:]) for line in lines if line.startswith("data: ")], [line[7:] for line in lines if line.startswith("event: ")]


def test_the_audit_stream_is_documented_validates_and_ends_alone_once_the_job_is_forgotten(client, tmp_path):
    plan = plan_of(client, draft_doc(tmp_path, supplied(tmp_path, {"a": 1, "b": 2}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}}))
    url, job_id = f"/api/plan/{plan['plan_id']}/events", plan["audit"]["job_id"]
    entry = file_answer(client.get(url), "GET", "/api/plan/{plan_id}/events")
    assert "text/event-stream" in entry["content"] and "Last-Event-ID" in entry["description"] and 404 in operation("GET", "/api/plan/{plan_id}/events").responses
    events, names = frames(client, url)
    adapter = TypeAdapter(plan_module.PlanStreamEvent)
    parsed = [adapter.validate_python(e) for e in events]                                              # an undocumented event would fail here
    assert names == [e["type"] for e in events] and names[0] == "job.started" and names[-2:] == ["job.finished", "end"]
    assert names.count("plan.audit.started") == names.count("plan.audit.finished") == 1 and "plan.audit.ligand" not in names   # supplied files: no worker run
    finished = next(e for e in parsed if e.type == "plan.audit.finished")
    assert isinstance(finished.can_start, bool) and finished.of == 2             # supplied files are counted by the intake audit, not by this job
    assert client.get(f"/api/plan/{plan['plan_id']}").json()["audit"]["status"] == "complete"
    assert all(e["scope"] == "job" and e["v"] == 2 and e["ts"].endswith("Z") and e["job_id"] == job_id for e in events)
    # a server that restarted no longer has the job: the stream is `end` alone and says why (never a hang)
    jobs_module._jobs.pop(job_id)
    events, names = frames(client, url)
    assert names == ["end"] and events[0]["v"] == 2 and events[0]["scope"] == "job" and events[0]["ts"].endswith("Z") and events[0]["kind"] == "plan.audit"
    assert events[0]["plan_id"] == plan["plan_id"] and events[0]["reason"] and events[0]["job_id"] == job_id
    adapter.validate_python(events[0])
    r = client.get("/api/plan/000000000000/events")
    assert r.status_code == 404 and documented(r, "GET", "/api/plan/{plan_id}/events").error.code == "E_NOT_FOUND"


def test_a_real_audit_streams_only_events_the_stream_documents(home, client, tmp_path):
    """The audit job runs the real Meeko worker; every event it streams is one of `PlanStreamEvent`, in contract order.
    Needs the owner's installation: only with `LIGANDRY_TEST_REAL=1` (tests/real_env.py)."""
    real_env.require()
    real = Path.home() / ".ligandry" / "envs"
    if not (real / "rdkit-meeko").is_dir():
        pytest.skip("the rdkit-meeko environment is not installed")
    (home / "envs").symlink_to(real)
    ligands = [{"name": "ethanol", "smiles": "CCO"}, {"name": "butanol", "smiles": "CCCCO"}]
    doc = {"name": "streamed", "target": {"path": str(tmp_path / "rec.pdb")}, "molecules": {"ligands": ligands}, "engines": [{"id": "fakepdbqt"}]}
    r = client.post("/api/plan", json={"draft": doc})
    assert r.status_code == 200, r.text
    plan = r.json()
    assert plan["audit"]["job_id"]
    events, names = frames(client, f"/api/plan/{plan['plan_id']}/events")
    adapter = TypeAdapter(plan_module.PlanStreamEvent)
    parsed = [adapter.validate_python(e) for e in events]                                                # an undocumented event fails here
    assert names == [e["type"] for e in events] and names[0] == "job.started" and names[-2:] == ["job.finished", "end"]
    assert names.count("plan.audit.started") == names.count("plan.audit.finished") == 1 and names.count("plan.audit.ligand") == 2
    assert names.index("plan.audit.started") < names.index("plan.audit.ligand") < names.index("plan.audit.finished") < names.index("job.finished")
    started = next(e for e in parsed if e.type == "plan.audit.started")
    assert started.of == 2 and started.method == "full" and started.plan_id == plan["plan_id"] and started.seed is None
    ligand_events = [e for e in parsed if e.type == "plan.audit.ligand"]
    assert {e.name for e in ligand_events} == {"ethanol", "butanol"} and all(e.ok and e.free_bonds is not None and e.prep_seconds is not None for e in ligand_events)
    finished = next(e for e in parsed if e.type == "plan.audit.finished")
    assert finished.audited == finished.of == 2 and isinstance(finished.can_start, bool) and finished.seconds >= 0
    # `can_start` of this event used to be read while the job still counted as running, so it said false where the Plan said true a moment
    # later (INTEGRATION_NOTES, MODELS: ligandry/plan/audit.py); an audit is `done` the moment its last molecule is, so the event and the
    # Plan agree, and the Plan stored by the callback inside the job is already complete (no second request fills it in).
    stored = plan_module.plans().load(plan["plan_id"])
    assert stored["audit"]["status"] == "complete" and stored["audit"]["audited"] == 2, stored["audit"]
    now = client.get(f"/api/plan/{plan['plan_id']}").json()
    assert now["audit"]["status"] == "complete" and finished.can_start is now["can_start"] is stored["can_start"]
    assert [e["seq"] for e in events[:-1]] == list(range(len(events) - 1)) and all(e["scope"] == "job" and e["v"] == 2 for e in events)
    resumed, _ = frames(client, f"/api/plan/{plan['plan_id']}/events", **{"Last-Event-ID": f"{events[0]['epoch']}.{len(events) - 3}"})
    assert [e["type"] for e in resumed] == ["job.finished", "end"]                                      # resume from the id before the last


# ---- found by the PROVE run on the real engines: the Plan of a real engine never finished, and its id moved every second -------------------
def test_a_plan_hash_does_not_depend_on_when_the_limits_were_read(home, client, tmp_path):
    """`plan_id` is the first 12 hex of `plan_hash`. The limits read from the engine's headers or table carry the moment they were read
    (`checked_at` is `now()` on every call when nothing is stored), and the hash covered it: the same draft got a new plan_id every second,
    `refresh_plan` never found the stored hash again and a Plan whose audit had finished stayed `running 0 of N` for ever."""
    limits = get_data() / "engines" / "fakepdbqt" / "limits.json"
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 5, "b": 3}), decisions={"supplied_pdbqt": {"option": "dock_as_is"}})
    first = plan_of(client, doc)
    stored = json.loads(limits.read_text())
    limits.write_text(json.dumps({**stored, "checked_at": "2026-11-06T09:41:07+00:00", "notes": ["read again, later, from somewhere else"]}))
    second = plan_of(client, doc)
    assert second["plan_hash"] == first["plan_hash"] and second["plan_id"] == first["plan_id"]
    assert second["flexibility"]["limits"]["fakepdbqt"]["checked_at"] == "2026-11-06T09:41:07+00:00"      # the date is still printed, it is just not an input
    limits.write_text(json.dumps({**stored, "max_torsions": TEST_LIMIT["max_torsions"] + 1}))               # a different limit is a different plan
    assert plan_of(client, doc)["plan_hash"] != first["plan_hash"]


def test_a_limits_note_never_names_our_folders(home, client, tmp_path):
    """The headers note said 'read from <prefix>/components/autodock-gpu/src/common/defines.h' in the public Plan."""
    limits = get_data() / "engines" / "fakepdbqt" / "limits.json"
    stored = json.loads(limits.read_text())
    limits.write_text(json.dumps({**stored, "notes": [f"read from {home}/components/fakepdbqt/src/common/defines.h", f"and {Path.home()}/x"]}))
    plan = plan_of(client, draft_doc(tmp_path, supplied(tmp_path, {"a": 5})))
    notes = plan["flexibility"]["limits"]["fakepdbqt"]["notes"] + plan["engines"][0]["limits"]["notes"]
    assert notes and all(str(home) not in n and str(Path.home()) not in n for n in notes), notes
    assert notes[0] == "read from <ligandry>/components/fakepdbqt/src/common/defines.h" and notes[1] == "and <home>/x"


def test_an_audit_is_done_when_its_last_molecule_is_not_when_the_job_thread_returns():
    from types import SimpleNamespace

    from ligandry.plan.audit import AuditJob
    running = SimpleNamespace(status="running", id="j", error=None)
    audit = AuditJob(job=running, key="k", total=2)                     # type: ignore[arg-type]
    assert audit.state == "running"
    audit.finished = time.time()
    assert audit.state == "done"                                       # the refresh of the stored Plan runs in this window and must see it
    audit.error = "the plan could not be refreshed after the audit: x"
    assert audit.state == "running"                                    # an error is never reported as done: the generic job decides
    running.status = "failed"
    assert audit.state == "failed"


def test_the_plan_of_a_stored_target_is_not_stale_because_its_structure_was_cleaned(client, tmp_path):
    """The Plan records the sha256 of the file the user gave (the stored upload); the engines read the *cleaned* structure, a different
    file. The Start gate compared the hash of the cleaned file with the upload's, so every Plan of an uploaded target said "Changed
    since you looked: protein file" and refused to start (found by the PROVE run on the real engines; the unit tests used a path, where
    the two files are one). It now compares each file with its own hash, and still catches a change to either."""
    from ligandry import targets

    fragment = Path(__file__).parent / "data" / "receptor_fragment.pdb"
    up = client.post("/api/receptors", files={"file": ("frag.pdb", fragment.read_bytes())})
    assert up.status_code == 201, up.text
    target = up.json()["id"]
    folder = targets.root() / target
    lines = fragment.read_text().splitlines()
    (folder / "cleaned.pdb").write_text("\n".join(lines[:-3]) + "\nEND\n")       # what the worker writes: fewer atoms than the upload
    (folder / "cleaned.json").write_text("{}")
    lib = client.post("/api/libraries", files={"files": ("m.smi", b"CCO ethanol\nCCN ethylamine\n")}).json()["id"]
    doc = {"name": "stored target", "target": {"receptor_id": target}, "molecules": {"library_id": lib}, "engines": [{"id": "fakesmiles"}]}

    plan = plan_of(client, doc)
    assert plan["can_start"] and plan["inputs"]["receptor"]["sha256"] == hashlib.sha256(fragment.read_bytes()).hexdigest()
    private = json.loads((plan_module.plans().root / plan["plan_id"] / "private.json").read_text())
    assert private["receptor_path"] == str(folder / "cleaned.pdb")
    assert private["receptor_path_sha256"] == hashlib.sha256((folder / "cleaned.pdb").read_bytes()).hexdigest()
    started = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert started.status_code == 201, started.text
    assert wait_done(client, started.json()["id"])["status"] == "done"

    # a change to the file the user gave is still caught ...
    original = targets.original_path(targets.load(target))
    keep = original.read_bytes()
    original.write_bytes(keep + b"REMARK changed\n")
    stale = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert stale.status_code == 409 and stale.json()["code"] == "PLAN_STALE" and "protein file" in stale.json()["cause"], stale.text
    original.write_bytes(keep)
    assert client.post("/api/runs", json={"plan_id": plan["plan_id"]}).status_code == 201
    # ... and so is a change to the structure the engines read (the choices were changed and it was cleaned again)
    (folder / "cleaned.pdb").write_text("\n".join(lines[:-6]) + "\nEND\n")
    stale = client.post("/api/runs", json={"plan_id": plan["plan_id"]})
    assert stale.status_code == 409 and stale.json()["code"] == "PLAN_STALE" and "protein file" in stale.json()["cause"], stale.text


# ---- preview: a Compare asks what a setting would cost, and changes nothing (API_CONTRACT 7.2) ---------------------------------------
def test_a_preview_computes_a_plan_but_stores_nothing_starts_no_job_and_links_no_draft(client, tmp_path):
    doc = draft_doc(tmp_path, supplied(tmp_path, {"a": 5, "b": 3}))
    created = client.post("/api/drafts", json=doc).json()
    before = client.get(f"/api/drafts/{created['id']}").json()
    jobs_before = len(client.get("/api/jobs").json()) if client.get("/api/jobs").status_code == 200 else 0
    r = client.post("/api/plan", json={"draft_id": created["id"], "preview": True})
    assert r.status_code == 200, r.text
    plan = r.json()
    assert plan["plan_id"] and plan["valid"] and plan["estimates"] is not None                  # the Plan's own shape, with its estimates
    assert client.get(f"/api/plan/{plan['plan_id']}").status_code == 404                        # nothing was stored: no id to start
    after = client.get(f"/api/drafts/{created['id']}").json()
    assert after.get("plan") == before.get("plan") and after["version"] == before["version"]    # the draft is not linked to it
    assert (len(client.get("/api/jobs").json()) if client.get("/api/jobs").status_code == 200 else 0) == jobs_before
    # the same request without `preview` still stores a Plan the way it always did
    stored = client.post("/api/plan", json={"draft_id": created["id"], "wait": True}).json()
    assert client.get(f"/api/plan/{stored['plan_id']}").status_code == 200


def test_matching_supplied_maps_have_a_review_step_and_input_fingerprint(client, tmp_path, monkeypatch):
    monkeypatch.setattr(FakePdbqt, "capabilities", frozenset({"needs_grid_maps"}))
    fld = tmp_path / "test.maps.fld"
    fld.write_text("#CENTER 1 2 3\n#NELEMENTS 64 64 64\n#SPACING 0.375\nvariable 1 file=test.C.map\n")
    affinity = tmp_path / "test.C.map"
    affinity.write_text("grid")
    draft = draft_doc(tmp_path, supplied(tmp_path, {"molecule": 4}),
                      pocket={"box": {"center": [1, 2, 3], "size": [24, 24, 24]}})
    draft["engines"][0]["params"] = {"maps_fld": str(fld)}
    good = plan_of(client, draft)
    assert any(step["id"] == "supplied_maps" and step["evidence"] == "measured_here" for step in good["steps"])
    affinity.write_text("different values")
    updated = plan_of(client, draft)
    assert updated["plan_hash"] != good["plan_hash"]
    draft["pocket"]["box"]["center"] = [4, 5, 6]
    mismatch = plan_of(client, draft)
    assert any(notice["code"] == "E_SUPPLIED_MAPS" for notice in mismatch["blockers"])
    assert not mismatch["can_start"]


def test_plan_emits_drawn_neutral_count_and_x_lig_protonation_notice(client, tmp_path):
    from ligandry.api import libraries
    from ligandry.libstore import LibStore

    smi = tmp_path / "acids.smi"
    smi.write_text("CC(=O)O acetate_neutral\nCCN ethylamine_neutral\nCCO ethanol\n")
    r = client.post("/api/libraries/paths", json={"paths": [str(smi)], "name": "Acids"})
    assert r.status_code == 201, r.text
    lib_id = r.json()["id"]
    lib_dir = libraries._dir(lib_id)
    store = libraries._store(lib_dir)
    store.update("acetate_neutral", flags=["IONISABLE_DRAWN_NEUTRAL"])
    store.update("ethylamine_neutral", flags=["IONISABLE_DRAWN_NEUTRAL"])

    doc = {
        "name": "neutral-check",
        "target": {"path": str(tmp_path / "rec.pdb")},
        "molecules": {"library_id": lib_id},
        "engines": [{"id": "fakesmiles"}],
    }
    plan = plan_of(client, doc)
    assert plan["molecules"]["drawn_neutral"] == 2
    notices = [n for n in plan["notices"] if n["code"] == "X-LIG-PROTONATION"]
    assert len(notices) == 1
    assert notices[0]["count"] == 2
    assert set(notices[0]["ligands"]) == {"acetate_neutral", "ethylamine_neutral"}
    assert "2 molecules have an acid or amine drawn neutral" in notices[0]["title"]

    # Inline ligands without a library_id safely fall back to drawn_neutral=0 without crashing
    inline_doc = draft_doc(tmp_path, [{"name": "ethanol", "smiles": "CCO"}], engines=("fakesmiles",))
    inline_plan = plan_of(client, inline_doc)
    assert inline_plan["molecules"]["drawn_neutral"] == 0
    assert not any(n["code"] == "X-LIG-PROTONATION" for n in inline_plan["notices"])


def test_controls_first_flag_propagates_from_draft_through_plan_to_run_config(client, tmp_path):
    from ligandry.api.runs import RunIn, _config_from_plan
    from ligandry.plan import planner

    doc = draft_doc(tmp_path, supplied(tmp_path, {"ctrl_pos": 4, "lig_a": 5}), engines=("fakesmiles",))
    doc["molecules"]["controls"] = ["ctrl_pos"]
    doc["trust_checks"] = {"redock": False, "controls_first": True, "pilot": None}

    p = plan_of(client, doc)
    assert p["trust_checks"]["controls_first"] is True

    priv = json.loads((plan_module.plans().root / p["plan_id"] / "private.json").read_text())
    assert priv["controls_first"] is True

    cfg = planner.run_config(p, priv, doc)
    assert cfg["controls_first"] is True
    assert cfg["controls"] == ["ctrl_pos"]

    run_cfg = _config_from_plan(p, priv, [], RunIn(plan_id=p["plan_id"]))
    assert run_cfg["controls_first"] is True
    assert run_cfg["controls"] == ["ctrl_pos"]
