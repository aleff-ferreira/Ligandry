"""Run document, paging, control, ledger, log, events v2, results paging, summary, compare, exports, report, drafts,
delete and the plan door (API_CONTRACT 8 and 11.2) with the fake engines of tests/test_api_runs.py."""

import hashlib
import io
import json
import subprocess
import time
import zipfile
from pathlib import Path

import pytest

from ligandry.api.app import app
from ligandry.api.runstate import store
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, register
from ligandry.paths import get_data
from test_api_runs import Broken, Fake, Slow, body, library, wait_done


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    for engine in (Fake(), Slow(), Broken()):
        register(engine)
    (tmp_path / "rec.pdb").write_text("ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\nEND\n")
    yield make_client(app), tmp_path
    for eid in ("apifake", "apislow", "apibroken"):
        REGISTRY.pop(eid, None)


def start(c, tmp, **kw):
    r = c.post("/api/runs", json=body(tmp, **kw))
    assert r.status_code == 201, r.text
    return r.json()


def test_boltz_reports_its_configured_quantity_and_recognises_older_structure_only_rows():
    from ligandry.results import ResultsTable, score_metadata

    for params, extras, unit, direction in [
        ({"predict_affinity": False}, {"confidence_score": 0.81}, "confidence", "higher_better"),
        ({}, {"confidence_score": 0.81}, "confidence", "higher_better"),
        ({}, {"confidence_score": 0.81, "binder_probability": 0.81}, "probability", "higher_better"),
        ({"primary_score": "affinity_value"}, {"affinity_value": -2.0}, "log10 IC50 (µM)", "lower_better"),
    ]:
        run = {"status": "done", "config": {"engines": [{"engine_id": "boltz2", "params": params}]}}
        row = {"ligand": "test", "engine": "boltz2", "status": "done", "score": 0.81,
               "direction": direction, "extras": extras}
        table = ResultsTable(run, [row])
        assert table.metrics["boltz2"]["unit"] == unit
        assert table.rows[0]["engines"]["boltz2"]["score"]["unit"] == unit
        assert score_metadata("boltz2", run, row)["direction"] == direction


# ---- the run document and the list (8.2, 8.3) ---------------------------------------------------
def test_run_document_has_the_contract_fields(client):
    c, tmp = client
    created = start(c, tmp, engines=[{"engine_id": "apifake"}, {"engine_id": "apibroken"}], controls=["aa"])
    rid = created["id"]
    assert created["record_url"] == f"/api/runs/{rid}/record" and created["events_url"] == f"/api/runs/{rid}/events?v=2"
    doc = wait_done(c, rid)
    assert doc["expected"] == {"ligands": 2, "pairs": 4, "per_engine": {"apifake": 2, "apibroken": 2}}
    lanes = {e["id"]: e for e in doc["engines"]}
    assert lanes["apifake"].items() >= {"status": "done", "expected": 2, "done": 2, "failed": 0, "skipped": 0, "pending": 0, "source": "per_ligand"}.items()
    assert lanes["apibroken"]["failed"] == 2 and lanes["apibroken"]["status"] == "done" and doc["engines_by_id"]["apifake"]["state"] == "done"
    assert doc["funnel"] == {"input": 2, "prepared": 2, "prep_failed": 0, "docked": 2, "failed": 0, "skipped": 0, "not_attempted": 0}
    assert doc["stage"] == "finished" and doc["current_engine"] is None and doc["paused"] is False and doc["stopping"] is False
    assert doc["counts"] == {"done": 2, "failed": 2, "skipped": 0} and doc["problems"] == 2
    assert doc["urls"] == {k: f"/api/runs/{rid}/{v}" for k, v in (("events", "events?v=2"), ("results", "results"), ("ledger", "ledger"),
                                                                 ("log", "log"), ("record", "record"), ("receipts", "receipts"), ("report", "report"))}
    assert doc["sentence_plain"].startswith("Docked 2 molecules into rec.pdb with F, F") and doc["sentence"][0]["text"] == doc["sentence_plain"]
    assert doc["banner"]["protein"] == "Protein held rigid" and doc["banner"]["seed"] == "No seed parameter" and doc["banner"]["stamp"] is None
    assert doc["seeds"]["apifake"] == {"value": None, "source": "engine_has_no_seed_parameter", "planned": []}
    assert len(doc["record_hash"]) == 64 and doc["record_sealed"] and doc["events_persisted"] is True and doc["last_event_seq"] > 5
    assert doc["created_at"].endswith("Z") and doc["started_at"] and doc["finished_at"] and doc["epoch"] > 0
    assert doc["summary"].startswith("Finished: 2 of 2 molecules docked by F") and doc["summary"].endswith("2 have problems.")
    assert doc["versions"]["apifake"].startswith("Python") and doc["is_example"] is False and doc["replicate_group"] is None
    assert doc["host"] is None or set(doc["host"]) == {"glibc", "arch", "gpus", "driver", "prefix", "distro_version"}
    assert "<ligandry>" in doc["config"]["receptor"] or "<home>" in doc["config"]["receptor"] or doc["config"]["receptor"].startswith("/tmp")
    assert doc["capabilities"]["export_jobs"] is True and doc["decisions_open"] == [] and doc["notices"] == []
    record = store().get_run(rid)["record"]
    assert record["record_hash"] == doc["record_hash"] and record["observed"]["status"] == "done" and record["observed"]["failures_total"] == 2
    assert record["plan_hash"] == doc["plan_hash"] and record["run_id"] == rid and record["sealed_at"]
    assert record.get("legacy") is True or (record.get("plan") or {}).get("legacy") is True        # sealed by B3's record.seal or the fallback


def test_runs_page_is_the_contract_page_with_a_bound_cursor(client):
    c, tmp = client
    ids = [start(c, tmp, name=f"run {i}")["id"] for i in range(3)]
    for rid in ids:
        wait_done(c, rid)
    bare = c.get("/api/runs").json()
    assert [r["id"] for r in bare] == ids[::-1] and {"target", "molecules", "duration_s", "flags", "record_hash", "starred", "tags"} <= set(bare[0])
    assert bare[0]["target"] == {"id": None, "name": "rec.pdb"} and bare[0]["molecules"] == 2 and bare[0]["engines"] == ["apifake"]
    page = c.get("/api/runs?limit=2").json()
    assert set(page) == {"rows", "runs", "next_cursor", "total", "total_is_estimate", "applied"} and page["total"] == 3
    assert [r["id"] for r in page["rows"]] == ids[::-1][:2] and page["applied"] == {"sort": "-created", "filter": "", "q": ""}
    rest = c.get(f"/api/runs?limit=2&cursor={page['next_cursor']}").json()
    assert [r["id"] for r in rest["rows"]] == [ids[0]] and rest["next_cursor"] is None
    wrong = c.get(f"/api/runs?limit=2&cursor={page['next_cursor']}&status=done")
    assert wrong.status_code == 422 and wrong.json()["error"]["code"] == "E_CURSOR"
    assert c.patch(f"/api/runs/{ids[1]}", json={"starred": True, "tags": ["t"]}).json()["starred"] is True
    assert [r["id"] for r in c.get("/api/runs?starred=1&limit=10").json()["rows"]] == [ids[1]]
    assert [r["name"] for r in c.get("/api/runs?sort=name&limit=10").json()["rows"]] == ["run 0", "run 1", "run 2"]
    assert c.get("/api/runs?sort=bogus&limit=1").status_code == 422


# ---- control (8.6) --------------------------------------------------------------------------------
def wait_in_flight(c, rid, engine, timeout=10):
    """Until the engine's first command was built, so a molecule is in flight and a control answer can name it. Not a fixed
    sleep: under load a run can still be preparing after any fixed time, with nothing in flight to wait for or discard."""
    t0 = time.time()
    while time.time() - t0 < timeout:
        if c.get(f"/api/runs/{rid}").json()["commands"].get(engine):
            return
        time.sleep(0.02)
    raise AssertionError(f"{engine} never started a molecule")


def test_control_answers_say_their_state(client):
    c, tmp = client
    rid = start(c, tmp, engines=[{"engine_id": "apislow"}])["id"]
    wait_in_flight(c, rid, "apislow")
    paused = c.post(f"/api/runs/{rid}/pause").json()
    assert paused["ok"] and paused["state"] == "pausing" and paused["waiting_for"] == "apislow: aa"   # engine first, then the molecule
    assert paused["message"] == "Pausing. Waiting for apislow: aa."
    assert c.get(f"/api/runs/{rid}").json()["pausing"]["waiting_for"] == "apislow: aa" and c.get(f"/api/runs/{rid}").json()["paused"] is False
    assert c.post(f"/api/runs/{rid}/resume").json()["state"] == "running"
    stopped = c.post(f"/api/runs/{rid}/stop", json={"keep_partial": False}).json()
    assert stopped["state"] == "stopping" and stopped["keep_partial"] is False
    assert stopped["discarding"] == {"engine": "apislow", "batch": None, "ligands": 1}
    assert stopped["message"] == "Stopping. The molecule in progress is discarded and will be redone if you continue."
    assert wait_done(c, rid)["status"] == "stopped"
    refused = c.post(f"/api/runs/{rid}/pause")
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "RUN_NOT_ACTIVE"
    doc = c.get(f"/api/runs/{rid}").json()
    assert doc["resumable"] is True and doc["stopped_batch"]["discarded"] == 1
    ledger = c.get(f"/api/runs/{rid}/ledger").json()
    assert {r["status"] for r in ledger["rows"]["rows"]} == {"not_attempted"}                 # the pairs the stop prevented are rows, not a count
    assert ledger["counts"]["by_engine"]["apislow"]["not_attempted"] == 2 or doc["funnel"]["not_attempted"] == 2


# ---- the answers are documented (UX_SPEC 11.1 rule 1) ----------------------------------------------------------
def test_the_results_family_documents_its_answers_and_the_presets_have_one_owner():
    from ligandry.api.app import api_routes
    spec = app.openapi()["paths"]

    def answer(path, method="get", status="200"):
        return spec[path][method]["responses"][status]["content"]

    ref = lambda name: {"$ref": f"#/components/schemas/{name}"}               # noqa: E731
    schema = lambda path, method="get", status="200", media="application/json": answer(path, method, status)[media]["schema"]   # noqa: E731
    assert [s["$ref"].rsplit("/", 1)[1] for s in schema("/api/runs/{run_id}/results")["anyOf"]] == [
        "ResultsEnvelope", "PageOfLigandResultRow"]                            # the unpaged envelope or the page
    for path, model in (("/api/runs/{run_id}/results/summary", "ResultsSummary"), ("/api/runs/{run_id}/results/aggregates", "Aggregates"),
                        ("/api/runs/{run_id}/results/{ligand}", "LigandDetail"), ("/api/runs/{run_id}/results/{ligand}/explain", "ExplainDoc"),
                        ("/api/runs/{run_id}/ranking", "RankingDoc"), ("/api/consensus/presets", "ConsensusPresetsDoc")):
        assert schema(path) == ref(model), path
    assert schema("/api/runs/{run_id}/ranking", "post") == ref("RankingDoc")
    assert schema("/api/runs/{run_id}/results.csv", media="text/csv") == {"type": "string"}
    assert schema("/api/runs/{run_id}/results.csv", status="404") == ref("ErrorBody")           # an error is JSON, whatever the route's media type
    assert set(answer("/api/runs/{run_id}/poses/{pose_id}")) == {"application/json", "chemical/x-mdl-sdfile", "chemical/x-pdb", "chemical/x-pdbqt"}
    assert schema("/api/runs/{run_id}/poses/{pose_id}") == ref("PoseMeta")
    assert set(answer("/api/runs/{run_id}/receptor")) == {"chemical/x-pdb", "chemical/x-pdbqt"}
    assert set(answer("/api/exports/{export_id}/download")) == {"application/zip"}
    assert schema("/api/exports/{export_id}/download", status="409") == ref("ErrorBody")
    # GET /api/consensus/presets used to be served twice (here and by the engines router); the contract names this module (8.13)
    owners = [s.route.endpoint.__module__ for s in api_routes(app) if s.path == "/api/consensus/presets"]
    assert owners == ["ligandry.api.results"]


# ---- ledger, retry, log (8.7, 8.8) ---------------------------------------------------------------
def test_ledger_groups_by_reason_with_the_engines_words_and_pages_rows(client):
    c, tmp = client
    rid = start(c, tmp, engines=[{"engine_id": "apifake"}, {"engine_id": "apibroken"}])["id"]
    wait_done(c, rid)
    led = c.get(f"/api/runs/{rid}/ledger").json()
    assert led["counts"]["input"] == 2 and led["counts"]["by_engine"]["apibroken"]["failed"] == 2 and led["counts"]["by_engine"]["apifake"]["docked"] == 2
    (group,) = led["groups"]
    assert group["code"] == "ENGINE_EXIT" and group["title"] == "The engine exited with an error" and group["engine"] == "apibroken"
    assert group["count"] == 2 and group["action"] == {"id": "retry", "label": "Retry", "kind": "retry", "to": None}
    assert group["ligands_url"] == f"/api/runs/{rid}/ledger?code=ENGINE_EXIT&engine=apibroken" and group["ligands"] == ["aa", "bbbb"]
    rows = led["rows"]
    assert rows["total"] == 2 and rows["next_cursor"] is None and rows["applied"]["filter"] == ""
    assert rows["rows"][0].items() >= {"ligand": "aa", "engine": "apibroken", "status": "failed", "scope": "ligand", "code": "ENGINE_EXIT",
                                       "retryable": True, "decision_id": None, "flag": None}.items()
    assert rows["rows"][0]["message"].startswith("exit 3")                                        # the engine's words, not a rewrite
    one = c.get(f"/api/runs/{rid}/ledger?limit=1").json()["rows"]
    assert len(one["rows"]) == 1 and one["next_cursor"]
    two = c.get(f"/api/runs/{rid}/ledger?limit=1&cursor={one['next_cursor']}").json()["rows"]
    assert [r["ligand"] for r in two["rows"]] == ["bbbb"]
    assert c.get(f"/api/runs/{rid}/ledger?engine=apifake").json()["rows"]["total"] == 0
    assert c.get(f"/api/runs/{rid}/ledger?code=ENGINE_EXIT&q=bb").json()["rows"]["total"] == 1
    retry = c.post(f"/api/runs/{rid}/retry", json={"items": {"group": "ENGINE_EXIT"}})
    assert retry.status_code == 202 and retry.json()["retrying"] == 2 and retry.json()["launched"] is True
    again = wait_done(c, rid)
    assert again["counts"] == {"done": 2, "failed": 2, "skipped": 0} and again["epoch"] > 0
    assert c.post(f"/api/runs/{rid}/retry", json={"items": [{"ligand": "aa", "engine": "apifake"}]}).json()["retrying"] == 0


def test_log_offsets_filters_and_download(client):
    c, tmp = client
    rid = start(c, tmp)["id"]
    wait_done(c, rid)
    log = c.get(f"/api/runs/{rid}/log").json()
    assert log["total"] == 2 and log["offset"] == 0 and log["next_offset"] is None
    assert log["lines"][0].items() >= {"n": 0, "engine": "apifake", "stream": "stdout", "offset": 0}.items() and log["lines"][0]["ts"].endswith("Z")
    assert {l["text"] for l in log["lines"]} == {"SCORE -2", "SCORE -4"} and all(l["line"] == l["text"] for l in log["lines"])
    tail = c.get(f"/api/runs/{rid}/log?limit=1").json()
    assert tail["offset"] == 1 and [l["n"] for l in tail["lines"]] == [1]                          # default: the last `limit` lines
    first = c.get(f"/api/runs/{rid}/log?offset=0&limit=1").json()
    assert [l["n"] for l in first["lines"]] == [0] and first["next_offset"] == 1
    assert [l["text"] for l in c.get(f"/api/runs/{rid}/log?ligand=bbbb").json()["lines"]] == ["SCORE -4"]
    assert c.get(f"/api/runs/{rid}/log?engine=nope").json()["lines"] == []
    assert c.get(f"/api/runs/{rid}/log?stream=stderr").json()["lines"] == []
    dl = c.get(f"/api/runs/{rid}/log?download=1")
    assert dl.headers["content-type"].startswith("text/plain") and "attachment" in dl.headers["content-disposition"]
    assert sorted(dl.text.splitlines()) == ["SCORE -2", "SCORE -4"]


# ---- events v2 (1.6, 8.9, 11.2) ------------------------------------------------------------------
def frames(lines):
    out, current = [], {}
    for line in lines:
        if line.startswith("id: "):
            current["id"] = line[4:]
        elif line.startswith("event: "):
            current["event"] = line[7:]
        elif line.startswith("data: "):
            current["data"] = json.loads(line[6:])
        elif line == "" and current:
            out.append(current)
            current = {}
    return out


def test_events_v2_framing_resume_reset_and_journal_replay(client):
    c, tmp = client
    rid = start(c, tmp)["id"]
    wait_done(c, rid)
    with c.stream("GET", f"/api/runs/{rid}/events?v=2") as r:
        got = frames(list(r.iter_lines()))
    kept = [f for f in got if "id" in f]
    epoch = kept[0]["data"]["epoch"]
    assert kept[0]["event"] == "run.started" and kept[0]["id"] == f"{epoch}.0" and kept[0]["data"]["v"] == 2 and kept[0]["data"]["ts"].endswith("Z")
    assert [int(f["id"].split(".")[1]) for f in kept] == list(range(len(kept)))
    assert [f["event"] for f in got[-2:]] == ["run.finished", "end"] and "id" not in got[-1]        # the terminal event, then `end`, no id on synthetic frames
    assert all(f["event"] == f["data"]["type"] for f in got) and "engine.progress" in {f["event"] for f in got}
    assert {f["event"] for f in got} >= {"run.started", "run.stage", "prep.started", "prep.ligand", "prep.finished", "engine.started", "result", "engine.finished"}
    with c.stream("GET", f"/api/runs/{rid}/events?v=2", headers={"Last-Event-ID": kept[-2]["id"]}) as r:
        resumed = frames(list(r.iter_lines()))
    assert [f["event"] for f in resumed] == ["run.finished", "end"]                                 # only what the client had not seen
    with c.stream("GET", f"/api/runs/{rid}/events?v=2", headers={"Last-Event-ID": f"{epoch - 1}.5"}) as r:
        stale = frames(list(r.iter_lines()))
    assert stale[0]["event"] == "reset" and stale[0]["data"]["as_of"] == 0 and stale[1]["event"] == "run.started"   # another epoch: refetch
    with c.stream("GET", f"/api/runs/{rid}/events?v=2&after={kept[-1]['data']['seq']}") as r:
        past = frames(list(r.iter_lines()))
    assert [f["event"] for f in past] == ["end"]                                                    # at or past the last event: ends at once (the hang fix)
    from ligandry.api import runstate
    runstate._EVENTS.pop(rid)                                                                       # as after a server restart
    with c.stream("GET", f"/api/runs/{rid}/events?v=2") as r:
        replayed = frames(list(r.iter_lines()))
    assert [f["event"] for f in replayed] == [f["event"] for f in got if f["event"] != "log.batch"]  # the journal has every non-log event
    assert replayed[0]["id"] == f"{epoch}.0" and replayed[-1]["event"] == "end"
    with c.stream("GET", f"/api/runs/{rid}/events") as r:
        v1 = frames(list(r.iter_lines()))
    assert v1[0]["event"] if False else v1[0]["data"]["type"] == "end" and "id" not in v1[0]       # v1 without a buffer: today's answer


# ---- results paging, summary, presets, ranking (8.10, 8.13) ---------------------------------------
def test_results_page_uses_the_contract_filter_dsl_and_the_summary_names_its_rule(client):
    c, tmp = client
    rid = start(c, tmp, ligands=[{"name": "aa"}, {"name": "bbbb"}, {"name": "cccccc"}])["id"]
    wait_done(c, rid)
    page = c.get(f"/api/runs/{rid}/results?limit=10&filter=apifake.score<-3").json()
    assert [r["ligand"] for r in page["rows"]] == ["cccccc", "bbbb"] and page["total"] == 2 and page["hidden"] == 1
    assert page["applied"] == {"sort": "", "filter": "apifake.score<-3", "q": ""}
    assert [r["ligand"] for r in c.get(f"/api/runs/{rid}/results?limit=10&filter=v=1;apifake.score=-2.0").json()["rows"]] == ["aa"]
    assert [r["ligand"] for r in c.get(f"/api/runs/{rid}/results?limit=10&filter=rank 1..2").json()["rows"]] == ["cccccc", "bbbb"]
    assert [r["ligand"] for r in c.get(f"/api/runs/{rid}/results?limit=10&filter=ligand in aa,bbbb&sort=ligand").json()["rows"]] == ["aa", "bbbb"]
    assert c.get(f"/api/runs/{rid}/results?limit=10&filter=apifake.score:lt:-3").json()["total"] == 2   # the legacy spelling still works
    assert c.get(f"/api/runs/{rid}/results?limit=10&filter=nonsense").status_code == 422
    row = page["rows"][0]
    assert row["engines"]["apifake"]["score"]["state"] == "value" and row["engines"]["apifake"]["best_pose_id"] is None
    summary = c.get(f"/api/runs/{rid}/results/summary").json()
    assert summary["found"]["rule"]["kind"] == "top_fraction" and summary["found"]["hits"] == 1 and "top 5%" in summary["found"]["text"]
    assert summary["per_engine"]["apifake"]["best"]["value"] == -6.0 and summary["per_engine"]["apifake"]["docked"] == 3
    assert summary["found"]["comparable"]["protein"] is True and summary["how_sure"]["replicates"] == 1
    top2 = c.get(f"/api/runs/{rid}/results/summary?hit_rule=top_n:2").json()
    assert top2["found"]["hits"] == 2 and top2["found"]["hit_names"] == ["cccccc", "bbbb"]
    assert c.get(f"/api/runs/{rid}/results/summary?hit_rule=bogus").status_code == 422
    with_control = start(c, tmp, controls=["aa"])["id"]
    wait_done(c, with_control)
    found = c.get(f"/api/runs/{with_control}/results/summary").json()["found"]
    assert found["rule"]["kind"] == "beats_control" and "no margin available" in found["rule"]["text"]   # one run of the control: no spread
    assert c.get(f"/api/runs/{rid}/results/nothere").status_code == 404 and c.get(f"/api/runs/{rid}/results/nothere").json()["error"]["code"] == "E_NOT_FOUND"
    assert c.get(f"/api/runs/{rid}/results/aa/explain?field=apifake.score").json()["figure"]["value"] == -2.0


def test_presets_are_url_safe_and_ranking_reports_fingerprints(client):
    c, tmp = client
    presets = {p["id"]: p for p in c.get("/api/consensus/presets").json()["presets"]}
    assert {"vina_cnn", "dbsa", "dbsa_legacy", "adg_gnina"} <= set(presets) and all(p["title"] for p in presets.values())
    assert presets["dbsa_legacy"]["compatibility"] is True and presets["dbsa_legacy"]["warning"] == "DB-SCORE-DIR" and presets["dbsa_legacy"]["legacy_id"] == "dbsa-legacy"
    assert presets["vina_cnn"]["compatibility"] is False and presets["vina_cnn"]["warning"] is None and "formula" in presets["vina_cnn"]
    rid = start(c, tmp)["id"]
    wait_done(c, rid)
    saved = c.post(f"/api/runs/{rid}/ranking", json={"terms": [{"source": "apifake.score", "weight": 1.0}], "method": "rank"}).json()
    assert saved["saved"]["method"] == "rank" and [r["ligand"] for r in saved["ranking"]] == ["bbbb", "aa"] and saved["fingerprints"]["groups"] == 1
    assert c.post(f"/api/runs/{rid}/ranking", json={"terms": [{"source": "apifake.score", "weight": 0.0}], "method": "rank"}).status_code == 422


# ---- compare (8.14) ---------------------------------------------------------------------------------
def test_compare_two_screens_lists_the_plan_diff_and_ranks(client):
    c, tmp = client
    three = [{"name": "aa"}, {"name": "bbbb"}, {"name": "cccccc"}]
    a = start(c, tmp, name="a", controls=["aa"], ligands=three)["id"]
    b = start(c, tmp, name="b", ligands=three, engines=[{"engine_id": "apifake", "params": {"nrun": 50}}, {"engine_id": "apibroken"}])["id"]
    wait_done(c, a)
    wait_done(c, b)
    doc = c.get(f"/api/compare?a={a}&b={b}").json()
    assert doc["a"] == {"id": a, "name": "a", "engine": "apifake"} and doc["mode"] == "screens" and doc["replicates"] is False
    texts = [ch["text"] for ch in doc["plan_diff"]["changes"]]
    assert "+apibroken" in texts and "apifake nrun: None to 50" in texts
    assert doc["comparable"]["verdict"] == "scores" and doc["comparable"]["banner"] is None and doc["comparable"]["box"] is True
    assert doc["summary"]["spearman"] == 1.0 and doc["summary"]["n"] == 3 and doc["summary"]["control"]["name"] == "aa"
    rows = doc["rows"]["rows"]
    assert rows[0]["ligand"] == "cccccc" and rows[0]["rank_a"] == 1 and rows[0]["rank_b"] == 1 and rows[0]["delta"]["state"] == "zero"
    assert doc["movers"] == [{"ligand": n, "rank_change": 0} for n in ("cccccc", "bbbb", "aa")] and doc["summary"]["top20_overlap"] == 3
    assert c.get(f"/api/compare?a={a}&b={a}").status_code == 422
    assert c.get(f"/api/compare?a={a}&b=000000000000").status_code == 404
    engines = c.get(f"/api/compare?a={b}&b={b}&mode=engines&x=apifake&y=apibroken").json()
    assert engines["comparable"]["verdict"] == "ranks_only" and "ranks only" in engines["comparable"]["banner"]
    assert engines["rows"]["rows"][0]["score_b"]["state"] == "failed"
    assert c.get(f"/api/compare?a={b}&b={b}&mode=engines&x=apifake&y=nope").status_code == 422


# ---- exports and the report (8.15) ----------------------------------------------------------------
def test_export_job_previews_then_builds_the_zip(client):
    c, tmp = client
    rid = start(c, tmp, box={"center": [1, 2, 3], "size": [20, 20, 20]}, engines=[{"engine_id": "apifake", "params": {"nrun": 7}}])["id"]
    doc = wait_done(c, rid)
    r = c.post(f"/api/runs/{rid}/exports", json={"include": {"script": {"format": "bash"}, "citations_bibtex": True}, "csv": {"header_comments": True}})
    assert r.status_code == 202
    created = r.json()
    assert created["job"]["kind"] == "export" and created["job"]["events_url"].startswith("/api/jobs/")
    paths = [f["path"] for f in created["preview"]["files"]]
    assert paths[:2] == ["ligandry_t/table.csv", "ligandry_t/record.json"] and "ligandry_t/run.sh" in paths and created["preview"]["caps"] == []
    assert created["preview"]["molecules"] == 2 and created["preview"]["total_bytes_estimate"] > 0
    eid = created["export_id"]
    for _ in range(400):
        state = c.get(f"/api/exports/{eid}").json()
        if state["status"] in ("ready", "failed"):
            break
        time.sleep(0.05)
    assert state["status"] == "ready" and state["ready"] and state["download_url"] == f"/api/exports/{eid}/download", state
    assert state["job"]["status"] == "finished" and state["job"]["result_url"] == f"/api/exports/{eid}" and state["bytes"] > 0
    dl = c.get(state["download_url"])
    assert dl.status_code == 200 and dl.headers["content-type"] == "application/zip" and dl.headers["content-disposition"].startswith("attachment; filename=\"ligandry_t_")
    z = zipfile.ZipFile(io.BytesIO(dl.content))
    names = z.namelist()
    assert {"ligandry_t/table.csv", "ligandry_t/record.json", "ligandry_t/report.html", "ligandry_t/run.sh", "ligandry_t/citations.bib",
            "ligandry_t/MANIFEST.json", "ligandry_t/inputs/library.smi"} <= set(names)
    csv_lines = z.read("ligandry_t/table.csv").decode().splitlines()
    assert csv_lines[0].startswith("# Ligandry results") and next(l for l in csv_lines if not l.startswith("#")).startswith("ligand,apifake.score,status,error,code,state,flex_mode")
    record = json.loads(z.read("ligandry_t/record.json"))
    assert record["record_hash"] == doc["record_hash"] and record["observed"]["counts"] == {"done": 2, "failed": 0, "skipped": 0}
    assert "/tmp" not in json.dumps(record) or "<" in json.dumps(record)                             # no raw server path travels
    report = z.read("ligandry_t/report.html").decode()
    assert f'<meta name="ligandry-plan-hash" content="{doc["plan_hash"]}"' in report and "@media print" in report
    script = z.read("ligandry_t/run.sh").decode()
    # `apifake` is neither AutoDock-GPU nor GNINA: its parameters are listed in the header (nrun = 7) but it drives no stage, and the
    # script is not given AutoGrid and AutoDock-GPU stages that run with its parameters (F105).
    assert script.startswith("#!/usr/bin/env bash") and "nrun = 7" in script and "NRUN=" not in script and "[4/5]" not in script
    assert "# engine apifake: every effective parameter" in script and f"# plan_hash {doc['plan_hash']}" in script and "not exported as a stage" in script
    assert "ligandry_t/inputs/rec.pdb" in names and 'RECEPTOR=inputs/rec.pdb' in script                      # the receptor travels in the zip (F104)
    proc = subprocess.run(["bash", "-n", "-"], input=script, capture_output=True, text=True)
    assert proc.returncode == 0, proc.stderr
    assert z.read("ligandry_t/inputs/library.smi").decode().startswith("# 2 molecule(s) have no SMILES recorded")   # said in the file, never silent
    manifest = json.loads(z.read("ligandry_t/MANIFEST.json"))
    assert manifest["plan_hash"] == doc["plan_hash"] and len(manifest["files"]) >= 6
    assert c.get("/api/exports/000000000000").status_code == 404
    assert c.post(f"/api/runs/{rid}/exports", json={"include": {"table_parquet": True}}).status_code == 422


def test_report_is_html_with_print_css(client):
    c, tmp = client
    rid = start(c, tmp)["id"]
    wait_done(c, rid)
    r = c.get(f"/api/runs/{rid}/report?top=1")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/html")
    # The molecule's name opens its cell and is followed by a space; a bare "aa</td>" also matches the end of any hash that happens to finish in "aa" (the
    # plan hash did, once, on CI: 280a5958fbaa), so the check is on the cell, which a hash never is.
    assert "@media print" in r.text and "<svg" in r.text and "Docked 2 molecules" in r.text and "<td>bbbb " in r.text and "<td>aa " not in r.text
    assert "Protein held rigid" in r.text and "Methods" in r.text and "Provenance" in r.text
    assert c.get("/api/runs/000000000000/report").status_code == 404


# ---- duplicate, follow-up, delete (8.4, 8.5) -------------------------------------------------------
def test_duplicate_applies_changes_and_followups_prefill_drafts(client):
    c, tmp = client
    lib = library(c, tmp)
    rid = c.post("/api/runs", json={"name": "t", "receptor": str(tmp / "rec.pdb"), "library_id": lib, "engines": [{"engine_id": "apifake"}]}).json()["id"]
    wait_done(c, rid)
    dup = c.post(f"/api/runs/{rid}/duplicate", json={"changes": [{"op": "replace", "path": "/name", "value": "again"}]}).json()
    assert dup["draft"]["name"] == "again" and dup["draft"]["derived_from"]["kind"] == "duplicate" and dup["draft"]["molecules"]["library_id"] == lib
    assert dup["stored"] is True and len(dup["draft_id"]) == 12 and dup["etag"]
    edited = c.patch(f"/api/drafts/{dup['draft_id']}", json={"name": "one more"}, headers={"If-Match": dup["etag"]})
    assert edited.status_code == 200 and edited.json()["name"] == "one more", edited.json()
    bad = c.post(f"/api/runs/{rid}/duplicate", json={"changes": [{"op": "nope", "path": "/name"}]})
    assert bad.status_code == 422
    rep = c.post(f"/api/runs/{rid}/followup", json={"action": "repeat_3_seeds", "selection": {"kind": "names", "names": ["aa", "bbbb"]}}).json()
    assert rep["draft"]["engines"][0]["replicates"] == 3 and rep["draft"]["molecules"]["selection"] == {"names": ["aa", "bbbb"]}
    top = c.post(f"/api/runs/{rid}/followup", json={"action": "redock_max_accuracy", "selection": {"kind": "query", "top": 1}}).json()
    assert top["draft"]["molecules"]["selection"] == {"names": ["cccccc"]} and "Max accuracy" in top["draft"]["derived_from"]["changes"][1]
    legacy = c.post(f"/api/runs/{rid}/followup", json={"action": "rescore_gnina", "ligands": ["aa"]}).json()
    assert any(e["id"] == "gnina" and e["params"]["cnn_scoring"] == "refinement" for e in legacy["draft"]["engines"])
    saved = c.post(f"/api/runs/{rid}/followup", json={"action": "save_molecule_set", "selection": {"kind": "names", "names": ["aa"]}}).json()
    assert saved["library_id"] and c.get(f"/api/libraries/{saved['library_id']}").json()["total"] == 1
    assert c.post(f"/api/runs/{rid}/followup", json={"action": "repeat_3_seeds", "selection": {"kind": "names", "names": ["zz"]}}).status_code == 422


def test_delete_previews_then_deletes_and_refuses_an_active_run(client):
    c, tmp = client
    rid = start(c, tmp)["id"]
    wait_done(c, rid)
    preview = c.delete(f"/api/runs/{rid}?preview=1").json()
    assert preview["deleted"] is False and preview["frees_bytes"] > 0 and preview["results"] == 2 and "the map cache" in preview["keeps"]
    assert c.get(f"/api/runs/{rid}").status_code == 200
    gone = c.delete(f"/api/runs/{rid}").json()
    assert gone["ok"] and gone["deleted"] and gone["freed_bytes"] == preview["frees_bytes"]
    assert c.get(f"/api/runs/{rid}").status_code == 404
    slow = start(c, tmp, engines=[{"engine_id": "apislow"}])["id"]
    time.sleep(0.2)
    refused = c.delete(f"/api/runs/{slow}")
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "RUN_ACTIVE"
    c.post(f"/api/runs/{slow}/stop")
    wait_done(c, slow)


# ---- the plan door (8.1) ---------------------------------------------------------------------------
def sha(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def write_plan(home: Path, plan_id: str, plan: dict, private: dict, ledger=()):
    d = home / "plans" / plan_id
    d.mkdir(parents=True, exist_ok=True)
    (d / "plan.json").write_text(json.dumps({"plan_id": plan_id, **plan}))
    (d / "private.json").write_text(json.dumps(private))
    (d / "ledger.json").write_text(json.dumps(list(ledger)))


def plan_doc(receptor: Path, library_doc: Path, **over):
    doc = {"plan_hash": "a" * 64, "draft_id": None, "valid": True, "can_start": True, "start_label": "Start", "name": "from plan",
           "notices": [], "decisions": [], "sentence": [{"text": "Docking 3 molecules.", "status": None, "ref": None}],
           "sentence_plain": "Docking 3 molecules.", "methods": "",
           "engines": [{"id": "apifake", "use": True, "status": "ready", "params": {"nrun": 3}, "workers": 1, "seeds": [7], "device": {}}],
           "inputs": {"receptor": {"kind": "receptor", "sha256": sha(receptor)}, "molecules": {"kind": "molecules", "sha256": sha(library_doc)}},
           "audit": {"status": "complete", "state": "complete"}, "flexibility": {"mode": "flexible", "ack": None, "options": {}, "headline_plain": "all free to bend",
                                                                                 "completeness": {"audited": 3, "of": 3, "method": "full audit"}},
           "box": {"center": [1.0, 2.0, 3.0], "size": [20.0, 20.0, 20.0], "spacing": 0.5}, "target": {"ph": 6.5}, "molecules": {"controls": ["aa"]}}
    doc.update(over)
    return doc


def test_plan_door_starts_from_a_stored_plan_and_refuses_stale_or_open_plans(client):
    c, tmp = client
    home = get_data()                                    # plans and molecule sets live in the data folder (API_CONTRACT 1.9), not the prefix
    lib = library(c, tmp)
    library_doc = home / "libraries" / lib / "library.json"
    receptor = tmp / "rec.pdb"
    private = {"receptor_path": str(receptor), "library_id": lib, "left_out": ["cccccc"], "flexibility": None, "overrides": {},
               "reads_file": {"apifake": "smiles"}, "ligand_dir": None,
               "ligands": [{"name": name} for name in ("aa", "bbbb", "cccccc")]}
    write_plan(home, "aaaaaaaaaaaa", plan_doc(receptor, library_doc), private,
               ledger=[{"name": "bbbb", "engines": {"apifake": {"status": "skipped", "text": "over the limit for F"}}}])
    r = c.post("/api/runs", json={"plan_id": "aaaaaaaaaaaa"})
    assert r.status_code == 201, r.text
    created = r.json()
    assert created["plan_id"] == "aaaaaaaaaaaa" and created["gate"]["by"] == "ligandry.plan.gate"
    doc = wait_done(c, created["id"])
    assert doc["status"] == "done" and doc["counts"] == {"done": 1, "failed": 0, "skipped": 2}                # left out + the ledger's skip
    assert doc["plan_id"] == "aaaaaaaaaaaa" and doc["plan_hash"] == "a" * 64 and doc["name"] == "from plan"
    assert doc["sentence_plain"] == "Docking 3 molecules." and doc["banner"]["plan_short"] == "aaaaaa" and doc["flexibility"]["headline_plain"] == "all free to bend"
    assert doc["config"]["grid_spacing"] == 0.5 and doc["config"]["ph"] == 6.5 and doc["config"]["box"]["center"] == [1.0, 2.0, 3.0]
    assert doc["engines"][0]["seeds"] == [7] and doc["seeds"]["apifake"]["planned"] == [7]
    rows = {r["ligand"]: r for r in c.get(f"/api/runs/{created['id']}/results").json()["results"]}
    assert rows["cccccc"]["status"] == "skipped" and rows["bbbb"]["error"] == "over the limit for F" and rows["aa"]["score"] == -2.0
    record = store().get_run(created["id"])["record"]
    assert record["plan"]["plan_id"] == "aaaaaaaaaaaa" and record["plan_hash"] == "a" * 64 and record["run_id"] == created["id"]
    assert c.get(f"/api/runs/{created['id']}/results/summary").json()["found"]["rule"]["kind"] == "beats_control"   # the plan's control
    # the same plan again: still startable (the inputs did not change)
    assert c.post("/api/runs", json={"plan_id": "aaaaaaaaaaaa", "name": "second"}).status_code == 201
    # an open Decision refuses with the decisions in `current`
    decision = {"id": "over_limit:apifake", "kind": "over_limit", "question": "q", "required": True, "options": [], "affects": {"ligands": 1, "engines": ["apifake"]}, "answered_by": None}
    write_plan(home, "bbbbbbbbbbbb", plan_doc(receptor, library_doc, decisions=[decision]), private)
    refused = c.post("/api/runs", json={"plan_id": "bbbbbbbbbbbb"})
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "DECISIONS_OPEN"
    assert refused.json()["current"]["decisions"][0]["id"] == "over_limit:apifake" and refused.json()["error"]["severity"] == "decision"
    # a changed protein file refuses with PLAN_STALE and the diff
    write_plan(home, "cccccccccccc", plan_doc(receptor, library_doc), private)
    receptor.write_text("ATOM      1  N   GLY A   1       1.000   0.000   0.000  1.00  0.00           N\nEND\n")
    stale = c.post("/api/runs", json={"plan_id": "cccccccccccc"})
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "PLAN_STALE"
    assert stale.json()["current"]["diff"]["changes"][0]["path"] == "protein file" and stale.json()["current"]["plan"]["plan_id"] == "cccccccccccc"
    # rigid mode without an acknowledgement
    write_plan(home, "dddddddddddd", plan_doc(receptor, library_doc, flexibility={"mode": "rigid", "ack": None, "options": {}, "completeness": {"audited": 3, "of": 3, "method": "full audit"}}), private)
    rigid = c.post("/api/runs", json={"plan_id": "dddddddddddd"})
    assert rigid.status_code == 409 and rigid.json()["error"]["code"] == "RIGID_ACK_REQUIRED"
    # an engine the plan found unhealthy
    unhealthy = plan_doc(receptor, library_doc, engines=[{"id": "apifake", "use": True, "status": "unhealthy", "reason": "libcudnn missing", "params": {}}])
    write_plan(home, "eeeeeeeeeeee", unhealthy, private)
    ill = c.post("/api/runs", json={"plan_id": "eeeeeeeeeeee"})
    assert ill.status_code == 409 and ill.json()["error"]["code"] == "ENGINE_UNHEALTHY" and ill.json()["error"]["fixes"][0]["kind"] == "install"
    assert c.post("/api/runs", json={"plan_id": "ffffffffffff"}).status_code == 404
    # the legacy body still passes its own gate, with the contract's additive fields
    legacy = c.post("/api/runs", json=body(tmp, receptor_id=None, seeds={"apifake": [11, 12]}, flexibility={"mode": "flexible"}))
    assert legacy.status_code == 201
    legacy_doc = wait_done(c, legacy.json()["id"])
    assert legacy_doc["engines"][0]["seeds"] == [11, 12] and legacy_doc["flexibility"]["mode"] == "flexible"
    assert c.post("/api/runs", json=body(tmp, flexibility={"mode": "rigid"})).json()["error"]["code"] == "RIGID_ACK_REQUIRED"
    script = c.post("/api/export/script", json={"plan_id": "aaaaaaaaaaaa"})
    # `apifake` is neither AutoDock-GPU nor GNINA: its parameters are listed, but its nrun is not borrowed to drive AutoGrid and AutoDock-GPU (F105).
    assert script.status_code == 200 and "nrun = 3" in script.text and "planned seeds: [7]" in script.text and "not exported as a stage" in script.text
    # the molecules are prepared with the plan's conformer seed (42 here, the default), never with an engine's seed: `SEED=7` was the engine's (N001)
    assert "CONFORMER_SEED=42" in script.text and "\nSEED=" not in script.text
    assert "NRUN=" not in script.text and "GRID_CENTER" not in script.text and "[4/5]" not in script.text
    assert c.post("/api/export/script", json={"plan_id": "ffffffffffff"}).status_code == 404
    assert c.post("/api/export/script", json={"run_id": created["id"]}).status_code == 200


def test_medicinal_chemistry_efficiencies_and_chemotype_clustering(client):
    from ligandry.chem import circular_fp, cluster_chemotypes, compute_efficiencies, parse_smiles_graph, tanimoto
    from ligandry.results import ResultsTable, explain, summary

    # Graph-isomorphism invariance of circular fingerprint across non-canonical SMILES spellings
    fp_a = circular_fp("c1ccccc1C(=O)O")
    fp_b = circular_fp("OC(=O)c1ccccc1")
    assert fp_a is not None and fp_b is not None
    assert tanimoto(fp_a, fp_b) == 1.0

    # Salt stripping picks the largest heavy-atom fragment
    salted = parse_smiles_graph("CC(=O)[O-].[Na+]")
    assert salted is not None and salted.heavy_atoms == 4

    # LE & LLE computation for kcal/mol and pKd
    le_kcal, lle_kcal = compute_efficiencies(-8.4, "kcal/mol", 20, 2.0)
    assert le_kcal is not None and abs(le_kcal[0] - 0.42) < 1e-3
    assert lle_kcal is not None and abs(lle_kcal[0] - ((8.4 / 1.36429) - 2.0)) < 1e-2

    le_pkd, lle_pkd = compute_efficiencies(7.0, "pKd", 20, 2.5)
    assert le_pkd is not None and abs(le_pkd[0] - (7.0 * 1.36429 / 20)) < 1e-3
    assert lle_pkd is not None and abs(lle_pkd[0] - 4.5) < 1e-3

    # Rank-ordered sphere exclusion chemotype clustering groups close analogs while keeping distinct scaffolds separate
    clusters = cluster_chemotypes([
        ("lead_a", "c1ccc(cc1)C(=O)NCC(=O)Nc2ccccc2"),
        ("analog_a", "c1ccc(cc1)C(=O)NCC(=O)Nc2ccc(F)cc2"),
        ("scaffold_b", "C1CCCCC1N2CCOCC2"),
    ], cutoff=0.60)
    assert clusters["lead_a"]["is_rep"] is True and clusters["lead_a"]["cluster_size"] == 2
    assert clusters["analog_a"]["is_rep"] is False and clusters["analog_a"]["representative"] == "lead_a"
    assert clusters["scaffold_b"]["is_rep"] is True and clusters["scaffold_b"]["cluster_id"] == 2

    # ResultsTable populates LE, LLE, heavy_atoms, and chemotype and supports sorting/filtering
    run_doc = {"id": "run-chem", "status": "done", "config": {"engines": ["autodock-gpu"]}}
    raw_results = [
        {"run_id": "run-chem", "ligand": "lead_a", "engine": "autodock-gpu", "status": "done", "score": -9.0, "key": "k1"},
        {"run_id": "run-chem", "ligand": "analog_a", "engine": "autodock-gpu", "status": "done", "score": -8.5, "key": "k2"},
        {"run_id": "run-chem", "ligand": "compact_b", "engine": "autodock-gpu", "status": "done", "score": -6.5, "key": "k3"},
    ]
    lig_info = {
        "lead_a": {"smiles": "c1ccc(cc1)C(=O)NCC(=O)Nc2ccccc2"},
        "analog_a": {"smiles": "c1ccc(cc1)C(=O)NCC(=O)Nc2ccc(F)cc2"},
        "compact_b": {"smiles": "C1CCCCC1O"},
    }
    table = ResultsTable(run_doc, raw_results, (), lig_info)
    by_le = table.sort(table.rows, "ligand_efficiency:best")
    assert by_le[0]["ligand"] == "compact_b"
    reps = table.filter(table.rows, ["chemotype.is_rep=true"])
    assert [r["ligand"] for r in reps] == ["lead_a", "compact_b"]
    sum_doc = summary(table)
    assert sum_doc["diversity"]["clusters"] == 2 and sum_doc["diversity"]["clustered"] == 3
    exp_le = explain("ligand_efficiency", by_le[0]["engines"]["autodock-gpu"], "autodock-gpu", by_le[0], run_doc)
    assert "Ligand Efficiency" in exp_le["what"]

    # End-to-end API route verification with SMILES ligands
    c, tmp = client
    rid = start(c, tmp, ligands=[
        {"name": "aa", "smiles": "c1ccccc1O"},
        {"name": "bbbb", "smiles": "c1ccc(cc1)C(=O)NCC(=O)Nc2ccccc2"},
    ])["id"]
    wait_done(c, rid)
    paged = c.get(f"/api/runs/{rid}/results?limit=10").json()
    row_by_name = {r["ligand"]: r for r in paged["rows"]}
    assert row_by_name["aa"]["heavy_atoms"] == 7
    assert row_by_name["aa"]["ligand_efficiency"]["value"] > 0
    assert row_by_name["aa"]["chemotype"]["is_rep"] is True
    detail = c.get(f"/api/runs/{rid}/results/aa").json()
    assert detail["heavy_atoms"] == 7 and detail["ligand_efficiency"]["unit"] == "kcal/(mol·atom)"
    exp = c.get(f"/api/runs/{rid}/results/aa/explain?field=apifake.ligand_efficiency")
    assert exp.status_code == 200 and exp.json()["figure"]["state"] == "value"


def test_medchem_profile_motifs_and_sar_neighbors(client):
    from ligandry.chem import medchem_profile, sar_neighbors

    assert medchem_profile(None) is None
    assert medchem_profile("   ") is None

    # Benznidazole: nitroheterocycle antiparasitic, Lipinski 4/4, Veber compliant, non-blocking nitro_aromatic motif
    bz = medchem_profile("O=C(Cc1ncc([N+](=O)[O-])n1)NCc2ccccc2")
    assert bz is not None
    assert bz["heavy_atoms"] == 19
    assert bz["aromatic_rings"] == 2
    assert bz["lipinski_passes"] == 4
    assert bz["veber_ok"] is True
    assert 0.3 < bz["qed_estimate"] < 0.9
    assert any(a["id"] == "nitro_aromatic" for a in bz["alerts"])

    # Biphenyl: inter-ring C-C single bond is non-ring and rotatable; zero TPSA; zero sp3 carbons
    biph = medchem_profile("c1ccccc1c2ccccc2")
    assert biph is not None
    assert biph["aromatic_rings"] == 2
    assert biph["rotatable_bonds"] == 1
    assert biph["tpsa"] == 0.0
    assert biph["fsp3"] == 0.0
    assert biph["alerts"] == []

    # N-phenylacrylamide: covalent Michael acceptor motif; secondary amide C(=O)-N excluded from rotatable count
    warhead = medchem_profile("C=CC(=O)Nc1ccccc1")
    assert warhead is not None
    assert any(a["id"] == "michael_acceptor" for a in warhead["alerts"])

    # Styrene oxide: 3-membered epoxide ring motif
    epox = medchem_profile("C1OC1c2ccccc2")
    assert epox is not None
    assert any(a["id"] == "epoxide_or_aziridine" for a in epox["alerts"])

    # Local SAR neighborhood & SALI score-cliff detection
    nbs = sar_neighbors(
        "lead",
        "c1ccc(cc1)C(=O)NCC(=O)Nc2ccccc2",
        -9.2,
        [
            {"ligand": "lead", "smiles": "c1ccc(cc1)C(=O)NCC(=O)Nc2ccccc2", "rank": 1, "score": -9.2},
            {"ligand": "fluoro_cliff", "smiles": "c1ccc(cc1)C(=O)NCC(=O)Nc2ccc(F)cc2", "rank": 3, "score": -6.1},
            {"ligand": "methyl_close", "smiles": "c1ccc(cc1)C(=O)NCC(=O)Nc2ccc(C)cc2", "rank": 2, "score": -8.9},
            {"ligand": "unrelated", "smiles": "CCCCCCCCCCO", "rank": 4, "score": -4.0},
        ],
        unit="kcal/mol",
        direction="lower_better",
    )
    names = [n["ligand"] for n in nbs]
    assert "unrelated" not in names and "lead" not in names
    by_lig = {n["ligand"]: n for n in nbs}
    assert by_lig["fluoro_cliff"]["tanimoto"] >= 0.5
    assert by_lig["fluoro_cliff"]["delta_score"] == pytest.approx(3.1)
    assert by_lig["fluoro_cliff"]["is_cliff"] is True
    assert by_lig["fluoro_cliff"]["favorable_vs_current"] is False

    # End-to-end API verification on GET /api/runs/{rid}/results/{ligand}
    c, tmp = client
    rid = start(c, tmp, ligands=[
        {"name": "lead", "smiles": "c1ccc(cc1)C(=O)NCC(=O)Nc2ccccc2"},
        {"name": "analogf", "smiles": "c1ccc(cc1)C(=O)NCC(=O)Nc2ccc(F)cc2"},
        {"name": "aliph", "smiles": "CCCCCCCCCCO"},
    ])["id"]
    wait_done(c, rid)
    detail = c.get(f"/api/runs/{rid}/results/lead").json()
    assert detail["medchem"]["qed_figure"]["state"] == "value"
    assert detail["medchem"]["lipinski_passes"] == 4
    assert len(detail["sar_neighbors"]) >= 1
    first_nb = detail["sar_neighbors"][0]
    assert first_nb["ligand"] == "analogf"
    assert first_nb["score_figure"]["state"] == "value"
    assert first_nb["delta_figure"]["state"] == "value"


def test_compare_kendall_tau_selectivity_and_per_engine_ranks(client):
    from ligandry.api.runs import _classify_selectivity
    from ligandry.results import kendall_tau

    # Identical rank order -> tau = +1.0; exact inverse -> tau = -1.0
    assert kendall_tau([-9.0, -8.0, -7.0, -6.0], [-9.0, -8.0, -7.0, -6.0]) == 1.0
    assert kendall_tau([-9.0, -8.0, -7.0, -6.0], [-6.0, -7.0, -8.0, -9.0]) == -1.0
    # Opposite score directions (kcal/mol lower_better vs pKd higher_better) align to +1.0
    assert kendall_tau([-9.0, -8.0, -7.0], [9.0, 8.0, 7.0], "lower_better", "higher_better") == 1.0

    # Selectivity classification distinguishes selective_a, selective_b, and shared_top
    assert _classify_selectivity(1, 9, 10, 10)[2] == "selective_a"
    assert _classify_selectivity(9, 1, 10, 10)[2] == "selective_b"
    assert _classify_selectivity(1, 2, 10, 10)[2] == "shared_top"

    c, tmp = client
    ligs = [{"name": "aa"}, {"name": "bbbb"}, {"name": "cccccc"}, {"name": "dddddddd"}]
    a = start(c, tmp, name="wt", ligands=ligs)["id"]
    b = start(c, tmp, name="mut", ligands=ligs, engines=[{"engine_id": "apifake"}, {"engine_id": "apibroken"}])["id"]
    wait_done(c, a)
    wait_done(c, b)

    doc = c.get(f"/api/compare?a={a}&b={b}").json()
    assert doc["summary"]["kendall_tau"] == 1.0
    assert doc["summary"]["top20_jaccard"] == 1.0
    assert doc["available_engines"] == {"a": ["apifake"], "b": ["apifake", "apibroken"]}

    # Failed engine in mode=engines must get rank_b = None rather than copying main_engine's rank
    eng_cmp = c.get(f"/api/compare?a={b}&b={b}&mode=engines&x=apifake&y=apibroken").json()
    assert eng_cmp["rows"]["rows"][0]["rank_a"] == 1
    assert eng_cmp["rows"]["rows"][0]["rank_b"] is None


def test_export_preview_endpoint_pymol_chimerax_and_slurm_script(client):
    c, tmp = client
    rid = start(c, tmp, box={"center": [1, 2, 3], "size": [20, 20, 20]}, engines=[{"engine_id": "apifake", "params": {"nrun": 5}}])["id"]
    doc = wait_done(c, rid)

    prev = c.post(
        f"/api/runs/{rid}/exports/preview",
        json={
            "what": {"kind": "all"},
            "include": {
                "table_csv": True,
                "record_json": True,
                "best_pose_sdf": True,
                "complexes_pdb": True,
                "viewer_script": "pymol",
                "script": {"format": "slurm", "flavor": "ligandry"},
                "citations_bibtex": True,
                "report_html": False,
                "flex_audit_json": True,
            },
            "csv": {"header_comments": True},
        },
    )
    assert prev.status_code == 200, prev.text
    pdoc = prev.json()
    paths = [f["path"] for f in pdoc["files"]]
    assert "ligandry_t/complexes/" in paths
    assert "ligandry_t/run.sbatch" in paths
    assert "ligandry_t/citations.bib" in paths
    assert pdoc["molecules"] == 2
    assert pdoc["total_bytes_estimate"] > 0
    # Read-only preview never creates an export directory on disk
    assert not (tmp / "runs" / rid / "exports").exists()

    slurm = c.post("/api/export/script", json={"run_id": rid, "format": "slurm", "flavor": "ligandry"})
    assert slurm.status_code == 200
    assert "#SBATCH" in slurm.text
    assert f"# plan_hash {doc['plan_hash']}" in slurm.text


# ---- control roles ----------------------------------------------------------------------------------
def test_the_api_names_each_control_by_the_role_the_person_gave_it(client):
    """The plan lists every flagged name; the results must still say binder, non-binder or neither, and the hit rule must
    measure against a binder, never against a molecule the person said does not bind."""
    c, tmp = client
    lib = library(c, tmp, "CCO aa\nCCN bbbb\nCCC cccccc\nCCCC dddddddd\n")
    for name, role in (("bbbb", "control_binder"), ("aa", "control_nonbinder")):
        assert c.patch(f"/api/libraries/{lib}/ligands/{name}", json={"role": role}).status_code == 200
    rid = start(c, tmp, library_id=lib, ligands=[], controls=["aa", "bbbb"])["id"]
    wait_done(c, rid)
    rows = {r["ligand"]: r["control"] for r in c.get(f"/api/runs/{rid}/results?limit=10").json()["rows"]}
    assert rows == {"aa": "nonbinder", "bbbb": "binder", "cccccc": None, "dddddddd": None}
    assert c.get(f"/api/runs/{rid}/results/aa").json()["control"] == "nonbinder"
    assert c.get(f"/api/runs/{rid}/results/bbbb").json()["control"] == "binder"
    doc = c.get(f"/api/runs/{rid}/results/summary").json()
    assert doc["control"]["ligand"] == "bbbb" and doc["control"]["kind"] == "binder" and doc["control"]["n_nonbinders"] == 1
    assert doc["found"]["hits"] == 2 and doc["counts"]["scored"] == 2           # the two unflagged molecules; neither control is a candidate


def test_a_run_keeps_the_roles_its_controls_had_when_it_started(client):
    from ligandry.api.runs import _control_roles

    c, tmp = client
    lib = library(c, tmp)
    for name, role in (("aa", "control_binder"), ("bbbb", "control_nonbinder")):
        assert c.patch(f"/api/libraries/{lib}/ligands/{name}", json={"role": role}).status_code == 200
    assert _control_roles(lib, ["aa", "bbbb", "cccccc"]) == {"aa": "control_binder", "bbbb": "control_nonbinder"}
    assert _control_roles(lib, []) == {}
    # F323: a set whose flags cannot be read is not "no roles" (this asserted `== {}`, which made every listed control a binder
    # in the hit gate and the ROC AUC without a word): the start is refused with the reason
    from ligandry.api.errors import LigandryError

    with pytest.raises(LigandryError) as refused:
        _control_roles("no-such-set", ["aa"])
    assert refused.value.status == 409 and refused.value.error.code == "PLAN_STALE"


def test_protomer_aware_clustering_charge_provenance_small_set_and_charged_le_cautions(client):
    from ligandry.api import libraries
    from ligandry.chem import cluster_chemotypes, parse_smiles_graph, protomer_skeleton_key
    from ligandry.results import ResultsTable, explain, summary

    q_neutral = "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12"
    q_mono_3 = "O=c1c([O-])c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12"
    q_mono_4p = "O=c1c(O)c(-c2ccc([O-])c(O)c2)oc2cc(O)cc(O)c12"
    q_dianion = "O=c1c([O-])c(-c2ccc([O-])c(O)c2)oc2cc(O)cc(O)c12"
    kaempferol = "O=c1c(O)c(-c2ccc(O)cc2)oc2cc(O)cc(O)c12"

    assert parse_smiles_graph(q_neutral).formal_charge == 0
    assert parse_smiles_graph(q_mono_3).formal_charge == -1
    assert parse_smiles_graph(q_dianion).formal_charge == -2

    skel_n = protomer_skeleton_key(q_neutral)
    assert skel_n is not None
    assert protomer_skeleton_key(q_mono_3) == skel_n
    assert protomer_skeleton_key(q_mono_4p) == skel_n
    assert protomer_skeleton_key(q_dianion) == skel_n
    assert protomer_skeleton_key(kaempferol) != skel_n

    clusters = cluster_chemotypes([
        ("quercetin_3O", q_mono_3),
        ("quercetin_neutral", q_neutral),
        ("quercetin_4pO", q_mono_4p),
        ("quercetin_di", q_dianion),
        ("kaempferol", kaempferol),
    ], cutoff=0.80)
    assert clusters["quercetin_3O"]["cluster_id"] == 1
    assert clusters["quercetin_3O"]["cluster_size"] == 4
    assert clusters["quercetin_3O"]["protomer_count"] == 4
    assert clusters["quercetin_3O"]["is_protomer_group"] is True
    assert all(clusters[k]["cluster_id"] == 1 for k in ("quercetin_neutral", "quercetin_4pO", "quercetin_di"))
    assert clusters["kaempferol"]["cluster_id"] == 2 and clusters["kaempferol"]["is_rep"] is True

    # Small-set nuance (16 scored molecules with top 5% = rank 1 of 16, 6%) + charged LE/LLE explain cautions
    run_doc = {"id": "run-prot", "status": "done", "config": {"engines": ["autodock-gpu"]}}
    raw_results = [
        {"run_id": "run-prot", "ligand": f"q_{i}", "engine": "autodock-gpu", "status": "done", "score": -9.0 + i * 0.1, "key": f"k{i}"}
        for i in range(16)
    ]
    lig_info = {
        f"q_{i}": {"smiles": q_mono_3 if i == 0 else q_neutral, "formal_charge": -1 if i == 0 else 0}
        for i in range(16)
    }
    table = ResultsTable(run_doc, raw_results, (), lig_info)
    sum_doc = summary(table, rule="top_fraction:0.05")
    assert sum_doc["rule"]["small_set"] is True
    assert sum_doc["rule"]["effective_fraction"] == pytest.approx(1 / 16, abs=1e-4)
    assert "top 5%" in sum_doc["rule"]["text"] and "small set: rank 1 of 16" in sum_doc["rule"]["text"]

    charged_row = next(r for r in table.rows if r["ligand"] == "q_0")
    neutral_row = next(r for r in table.rows if r["ligand"] == "q_1")
    assert "formal charge -1" in explain("ligand_efficiency", charged_row["engines"]["autodock-gpu"], "autodock-gpu", charged_row, run_doc)["how_sure"]
    assert "formal charge -1" in explain("lle", charged_row["engines"]["autodock-gpu"], "autodock-gpu", charged_row, run_doc)["how_sure"]
    assert "Caution:" not in explain("ligand_efficiency", neutral_row["engines"]["autodock-gpu"], "autodock-gpu", neutral_row, run_doc)["how_sure"]

    # End-to-end API route: formal_charge & protonation.json receipt surface on results & detail
    c, tmp = client
    lib = library(c, tmp, f"{q_neutral} q_neut\n{q_mono_3} q_mono\n")
    lib_dir = libraries._dir(lib)
    libraries._store(lib_dir).update("q_mono", charge=-1)
    (lib_dir / "protonation.json").write_text(json.dumps({
        "kind": "protonation",
        "parent": q_neutral,
        "parent_name": "Quercetin",
        "ph": 7.5,
        "selected": [
            {"name": "q_neut", "smiles": q_neutral, "charge": 0, "supplied": True, "changes": [], "probability": 0.25},
            {"name": "q_mono", "smiles": q_mono_3, "charge": -1, "supplied": False, "changes": [{"atom": 4, "element": "O", "site": "3-O", "before_h": 1, "after_h": 0}], "probability": 0.75},
        ],
    }))
    rid = start(c, tmp, library_id=lib, ligands=[])["id"]
    wait_done(c, rid)
    page = c.get(f"/api/runs/{rid}/results?limit=10").json()
    by_name = {r["ligand"]: r for r in page["rows"]}
    assert by_name["q_neut"]["formal_charge"] == 0 and by_name["q_neut"]["protonation"]["label"] == "supplied"
    assert by_name["q_mono"]["formal_charge"] == -1 and by_name["q_mono"]["protonation"]["label"] == "3-O (-H)"
    assert by_name["q_mono"]["chemotype"]["cluster_id"] == by_name["q_neut"]["chemotype"]["cluster_id"]
    assert by_name["q_mono"]["chemotype"]["is_protomer_group"] is True
    detail = c.get(f"/api/runs/{rid}/results/q_mono").json()
    assert detail["formal_charge"] == -1 and detail["protonation"]["parent"] == "Quercetin"


def test_protomer_skeleton_key_preserves_tetrahedral_and_ez_stereochemistry():
    from ligandry.chem import cluster_chemotypes, protomer_skeleton_key

    # (R) vs (S) ibuprofen across neutral and carboxylate forms and reversed SMILES traversals
    ibu_r_neutral = "CC(C)Cc1ccc([C@H](C)C(=O)O)cc1"
    ibu_r_rev = "O=C(O)[C@@H](C)c1ccc(CC(C)C)cc1"
    ibu_r_coo = "CC(C)Cc1ccc([C@H](C)C(=O)[O-])cc1"
    ibu_r_coo_rev = "[O-]C(=O)[C@@H](C)c1ccc(CC(C)C)cc1"
    ibu_s_neutral = "CC(C)Cc1ccc([C@@H](C)C(=O)O)cc1"
    ibu_s_rev = "O=C(O)[C@H](C)c1ccc(CC(C)C)cc1"
    ibu_s_coo = "CC(C)Cc1ccc([C@@H](C)C(=O)[O-])cc1"

    key_r = protomer_skeleton_key(ibu_r_neutral)
    key_s = protomer_skeleton_key(ibu_s_neutral)
    assert key_r is not None and key_s is not None
    assert key_r != key_s
    assert protomer_skeleton_key(ibu_r_rev) == key_r
    assert protomer_skeleton_key(ibu_r_coo) == key_r
    assert protomer_skeleton_key(ibu_r_coo_rev) == key_r
    assert protomer_skeleton_key(ibu_s_rev) == key_s
    assert protomer_skeleton_key(ibu_s_coo) == key_s

    # (E) fumaric vs (Z) maleic acid across neutral, monoanion, dianion, and reversed/branched slash directionality
    fumaric_e = "O=C(O)/C=C/C(=O)O"
    fumaric_e_alt = "O=C(O)\\C=C\\C(=O)O"
    fumaric_e_mono = "O=C([O-])/C=C/C(=O)O"
    fumaric_e_di = "O=C([O-])/C=C/C(=O)[O-]"
    maleic_z = "O=C(O)/C=C\\C(=O)O"
    maleic_z_alt = "O=C(O)\\C=C/C(=O)O"
    maleic_z_di = "O=C([O-])/C=C\\C(=O)[O-]"

    key_e = protomer_skeleton_key(fumaric_e)
    key_z = protomer_skeleton_key(maleic_z)
    assert key_e is not None and key_z is not None
    assert key_e != key_z
    assert protomer_skeleton_key(fumaric_e_alt) == key_e
    assert protomer_skeleton_key(fumaric_e_mono) == key_e
    assert protomer_skeleton_key(fumaric_e_di) == key_e
    assert protomer_skeleton_key(maleic_z_alt) == key_z
    assert protomer_skeleton_key(maleic_z_di) == key_z

    # (2R,3R) vs (2S,3S) taxifolin (ring chiral centers + phenolate protomers)
    tax_2r3r = "O=C1c2c(O)cc(O)cc2O[C@H](c2ccc(O)c(O)c2)[C@@H]1O"
    tax_2r3r_ani = "O=C1c2c(O)cc([O-])cc2O[C@H](c2ccc(O)c(O)c2)[C@@H]1O"
    tax_2s3s = "O=C1c2c(O)cc(O)cc2O[C@@H](c2ccc(O)c(O)c2)[C@H]1O"
    tax_2s3s_ani = "O=C1c2c(O)cc([O-])cc2O[C@@H](c2ccc(O)c(O)c2)[C@H]1O"
    assert protomer_skeleton_key(tax_2r3r) == protomer_skeleton_key(tax_2r3r_ani)
    assert protomer_skeleton_key(tax_2s3s) == protomer_skeleton_key(tax_2s3s_ani)
    assert protomer_skeleton_key(tax_2r3r) != protomer_skeleton_key(tax_2s3s)

    # All 16 quercetin protomers (1 neutral + 5 monoanions + 10 dianions across 3,5,7,3',4'-OH) collapse to 1 key/cluster
    from itertools import combinations
    q_sites = [1, 3, 5, 7, 9]
    quercetin_16 = [
        "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12",  # neutral
        "O=c1c([O-])c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12",
        "O=c1c(O)c(-c2ccc([O-])c(O)c2)oc2cc(O)cc(O)c12",
        "O=c1c(O)c(-c2ccc(O)c([O-])c2)oc2cc(O)cc(O)c12",
        "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc([O-])cc(O)c12",
        "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc([O-])c12",
    ]
    # Generate all 10 dianions programmatically by replacing pairs of phenolic (O) tokens
    base_parts = ["O=c1c(", ")c(-c2ccc(", ")c(", ")c2)oc2cc(", ")cc(", ")c12"]
    for i, j in combinations(range(len(q_sites)), 2):
        tokens = ["[O-]" if idx in (i, j) else "O" for idx in range(5)]
        quercetin_16.append("".join(p + t for p, t in zip(base_parts, tokens)) + base_parts[-1])
    assert len(quercetin_16) == 16
    assert len({protomer_skeleton_key(s) for s in quercetin_16}) == 1
    q_clusters = cluster_chemotypes([(f"q_{idx}", s) for idx, s in enumerate(quercetin_16)])
    assert q_clusters["q_0"]["cluster_size"] == 16
    assert q_clusters["q_0"]["protomer_count"] == 16
    assert q_clusters["q_0"]["skeleton_count"] == 1
    assert q_clusters["q_0"]["is_protomer_group"] is True

    # Stereoisomers are NOT marked as is_protomer_group=True, while protomers of (R) share protomer_count=2
    ibu_clusters = cluster_chemotypes([
        ("ibu_r", ibu_r_neutral),
        ("ibu_r_coo", ibu_r_coo),
        ("ibu_s", ibu_s_neutral),
    ])
    assert ibu_clusters["ibu_r"]["skeleton_count"] == 2
    assert ibu_clusters["ibu_r"]["protomer_count"] == 2
    assert ibu_clusters["ibu_s"]["protomer_count"] == 1
    assert ibu_clusters["ibu_r"]["is_protomer_group"] is False
    assert ibu_clusters["ibu_s"]["is_protomer_group"] is False


def test_multi_engine_score_meta_and_sse_score_figure(client, monkeypatch):
    import sys
    from ligandry.engines import REGISTRY, Engine, EngineStatus, Result

    class FakeHigher(Engine):
        id, name, component, capabilities = "dynamicbind", "DynamicBind", "dynamicbind", frozenset()
        ligand_formats = ()

        def detect(self, prefix):
            return EngineStatus(True, executable=Path(sys.executable))

        def schema(self):
            return {}

        def build_command(self, job, executable):
            return [str(executable), "-c", "print('SCORE %d')" % len(job.ligand.name)]

        def parse(self, job, stdout):
            val = float(stdout.split("SCORE")[1].split()[0])
            return Result(job.ligand.name, self.id, score=val, score_direction="higher_better")

    monkeypatch.setitem(REGISTRY, "dynamicbind", FakeHigher())
    c, tmp = client
    rid = start(
        c,
        tmp,
        ligands=[{"name": "aa"}, {"name": "bbbb"}],
        engines=[{"engine_id": "apifake"}, {"engine_id": "dynamicbind"}],
    )["id"]
    wait_done(c, rid)
    snap = c.get(f"/api/runs/{rid}").json()
    lanes = {e["id"]: e for e in snap["engines"]}
    assert lanes["dynamicbind"]["score_meta"]["direction"] == "higher_better"
    assert lanes["dynamicbind"]["score_meta"]["unit"] == "pKd"
    with c.stream("GET", f"/api/runs/{rid}/events?v=2") as r:
        events = [json.loads(l[6:]) for l in r.iter_lines() if l.startswith("data: ")]
    db_results = [e for e in events if e.get("type") == "result" and e.get("engine") == "dynamicbind"]
    assert len(db_results) == 2
    assert all(ev["score_figure"]["unit"] == "pKd" and ev["score_figure"]["direction"] == "higher_better" for ev in db_results)


def test_control_auc_and_failed_control_hit_gating_across_api_and_report(client, monkeypatch):
    import sys
    from ligandry import report
    from ligandry.api.runstate import store
    from ligandry.engines import REGISTRY, Engine, EngineStatus, Result
    from ligandry.results import ResultsTable, summary

    c, tmp = client
    # Case 1: Low control ROC-AUC (<= 0.5) gates hits across summary API, molecule detail, and HTML report
    lib = library(c, tmp, "CCO aa\nCCN bbbb\nCCC cccccc\nCCCC dddddddd\n")
    for name, role in (("aa", "control_binder"), ("bbbb", "control_nonbinder")):
        assert c.patch(f"/api/libraries/{lib}/ligands/{name}", json={"role": role}).status_code == 200
    rid = start(c, tmp, library_id=lib, ligands=[], controls=["aa", "bbbb"])["id"]
    wait_done(c, rid)
    doc = c.get(f"/api/runs/{rid}/results/summary").json()
    assert doc["hit_gated"] is True and doc["found"]["hit_gated"] is True
    assert doc["found"]["hits"] == 0 and doc["found"]["hit_names"] == []
    assert doc["found"]["hit_gate"]["reason_code"] == "HIT_GATED_LOW_AUC"
    assert doc["found"]["hit_gate"]["auc"] == 0.0 and doc["found"]["hit_gate"]["raw_hits"] == 2
    assert "0 validated hits" in doc["found"]["text"] and "molecules are hits" not in doc["found"]["text"]
    mol_doc = c.get(f"/api/runs/{rid}/results/ddddddddd" if False else f"/api/runs/{rid}/results/dddddddd").json()
    assert mol_doc["hit_gated"] is True and mol_doc["is_hit"] is False

    run = store().get_run(rid)
    table = ResultsTable(run, store().results(rid), store().notices(rid), {l: {"role": r} for l, r in (("aa", "control_binder"), ("bbbb", "control_nonbinder"))})
    html_out = report.render(run, c.get(f"/api/runs/{rid}").json(), table)
    assert 'data-hit-gated="true"' in html_out and "Hit calls withheld" in html_out

    # Case 2: Failed positive/binder control gates hits even when no nonbinder control exists
    class FailBinder(Engine):
        id, name, component, capabilities = "failctrl", "FailCtrl", "failctrl", frozenset()

        def detect(self, prefix):
            return EngineStatus(True, executable=Path(sys.executable))

        def schema(self):
            return {}

        def build_command(self, job, executable):
            code = "import sys; sys.exit(1)" if job.ligand.name == "posctrl" else "print('SCORE -%d')" % len(job.ligand.name)
            return [str(executable), "-c", code]

        def parse(self, job, stdout):
            return Result(job.ligand.name, self.id, score=float(stdout.split("SCORE")[1].split()[0]))

    monkeypatch.setitem(REGISTRY, "failctrl", FailBinder())
    rid2 = start(
        c,
        tmp,
        ligands=[{"name": "posctrl"}, {"name": "cand1"}, {"name": "cand2"}],
        controls=["posctrl"],
        engines=[{"engine_id": "failctrl"}],
    )["id"]
    wait_done(c, rid2)
    doc2 = c.get(f"/api/runs/{rid2}/results/summary?hit_rule=top_n:2").json()
    assert doc2["hit_gated"] is True
    assert doc2["found"]["hits"] == 0 and doc2["found"]["hit_names"] == []
    assert doc2["found"]["hit_gate"]["reason_code"] == "HIT_GATED_CONTROL_FAILED"
    assert doc2["found"]["hit_gate"]["failed_controls"] == ["posctrl"]
    REGISTRY.pop("failctrl", None)

    # Case 3: Passing controls (binder beats nonbinder, ROC-AUC = 1.0) do NOT gate hits
    tbl_ok = ResultsTable(
        {"id": "r-ok", "config": {"engines": [{"engine_id": "apifake"}], "controls": ["b1", "nb1"], "control_roles": {"b1": "control_binder", "nb1": "control_nonbinder"}}},
        [
            {"ligand": "b1", "engine": "apifake", "status": "done", "score": -7.5, "direction": "lower_better", "extras": {}, "flex": {"valid": True}},
            {"ligand": "nb1", "engine": "apifake", "status": "done", "score": -3.0, "direction": "lower_better", "extras": {}, "flex": {"valid": True}},
            {"ligand": "cand_good", "engine": "apifake", "status": "done", "score": -9.0, "direction": "lower_better", "extras": {}, "flex": {"valid": True}},
        ],
    )
    sum_ok = summary(tbl_ok)
    assert sum_ok["hit_gated"] is False and sum_ok["hits"] == 1 and sum_ok["hit_names"] == ["cand_good"]


def test_results_summary_and_detail_surface_cofactor_provenance_for_extension_engines(client, tmp_path):
    from ligandry.engines import Result

    c, home = client
    rec = tmp_path / "holo_zn.pdb"
    rec.write_text(
        "ATOM      1  CA  HIS A  10       0.000   0.000   0.000  1.00 20.00           C\n"
        "HETATM    2  ZN   ZN M 301       2.000   0.000   0.000  1.00 20.00          ZN\n"
        "END\n"
    )
    st = store()
    rid = st.create_run(
        "cofactor-test",
        {"receptor": str(rec), "engines": [{"engine_id": "autodock-gpu"}, {"engine_id": "boltz2"}], "ligands": [{"name": "lig1", "smiles": "CCO"}]},
    )
    st.set_status(rid, "done")
    st.save_result(rid, Result("lig1", "autodock-gpu", score=-8.2))
    st.save_result(
        rid,
        Result(
            "lig1",
            "boltz2",
            score=0.77,
            extras={"_details": {"receptor_mode": "sequence_only", "cofactors_excluded": True, "excluded_cofactors": ["ZN"], "waters_excluded": False}},
        ),
    )
    summary_doc = c.get(f"/api/runs/{rid}/results/summary").json()
    assert summary_doc["per_engine"]["autodock-gpu"]["receptor_mode"] == "holo"
    assert summary_doc["per_engine"]["autodock-gpu"]["cofactors_excluded"] is False
    assert summary_doc["per_engine"]["boltz2"]["receptor_mode"] == "sequence_only"
    assert summary_doc["per_engine"]["boltz2"]["cofactors_excluded"] is True
    assert summary_doc["per_engine"]["boltz2"]["excluded_cofactors"] == ["ZN"]
    assert len(summary_doc["cofactor_warnings"]) == 1
    assert summary_doc["cofactor_warnings"][0]["engine"] == "boltz2"

    detail_doc = c.get(f"/api/runs/{rid}/results/lig1").json()
    assert detail_doc["engines"]["boltz2"]["cofactors_excluded"] is True
    assert detail_doc["engines"]["boltz2"]["excluded_cofactors"] == ["ZN"]
    assert detail_doc["engines"]["autodock-gpu"]["receptor_mode"] == "holo"


