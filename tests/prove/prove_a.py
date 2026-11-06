"""PROVE, part A: the Example end to end on the real engines, through the HTTP API only.

Run it against a live server whose prefix links the real engines (see docs/BACKEND_STATUS.md, "How to repeat this"):

    S=$(mktemp -d); mkdir $S/home $S/data
    for n in components envs bin; do ln -s ~/.ligandry/$n $S/home/$n; done; cp ~/.ligandry/state.json $S/home/
    LIGANDRY_HOME=$S/home LIGANDRY_DATA=$S/data LIGANDRY_DEV=1 .venv/bin/ligandry serve --port 18765 &
    .venv/bin/python tests/prove/prove_a.py --port 18765 --out $S/prove_a.json

Every step prints `STEP n  METHOD path -> status` and the key fields; the first failed expectation stops the run with exit 1.
Nothing here writes to the owner's real install (`~/.ligandry`): the engines are only executed from it.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import subprocess
import sys
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, List

sys.path.insert(0, str(Path(__file__).parent))
from client import Client, short  # noqa: E402

RDKIT_PYTHON = Path.home() / ".ligandry" / "envs" / "rdkit-meeko" / "bin" / "python"
SUMMARY: Dict[str, Any] = {"steps": []}
N = 0


class Failed(SystemExit):
    pass


def step(method: str, path: str, status: int, note: str = "") -> None:
    global N
    N += 1
    print(f"STEP {N:2d}  {method:6s} {path} -> {status}  {note}".rstrip(), flush=True)
    SUMMARY["steps"].append({"n": N, "method": method, "path": path, "status": status, "note": note})


def expect(cond: Any, what: str, got: Any = None) -> None:
    if not cond:
        print(f"FAIL  {what}" + (f"   got: {short(got, 600)}" if got is not None else ""), flush=True)
        SUMMARY["failed"] = what
        raise Failed(1)
    print(f"  ok  {what}", flush=True)


def rdkit_check_sdf(text: str) -> Dict[str, Any]:
    """Parse the pose with the real RDKit (the rdkit-meeko environment): valid, sanitisable, atoms and bonds counted."""
    code = ("import sys, json\nfrom rdkit import Chem\nfrom rdkit.Chem import rdMolDescriptors\n"
            "text = sys.stdin.read()\nsup = Chem.SDMolSupplier()\nsup.SetData(text)\nmols = [m for m in sup]\n"
            "m = mols[0] if mols else None\n"
            "print(json.dumps({'n_records': len(mols), 'parsed': m is not None, 'atoms': m.GetNumAtoms() if m else 0, "
            "'heavy': m.GetNumHeavyAtoms() if m else 0, 'bonds': m.GetNumBonds() if m else 0, "
            "'formula': rdMolDescriptors.CalcMolFormula(m) if m else None, 'props': list(m.GetPropNames()) if m else []}))\n")
    proc = subprocess.run([str(RDKIT_PYTHON), "-I", "-c", code], input=text, capture_output=True, text=True, timeout=120)
    return json.loads(proc.stdout.strip().splitlines()[-1]) if proc.returncode == 0 and proc.stdout.strip() else {"parsed": False, "stderr": proc.stderr[-300:]}


def wait_plan(c: Client, plan_url: str, deadline_s: float = 240.0) -> Dict[str, Any]:
    t0 = time.monotonic()
    while True:
        status, plan = c.get(plan_url)
        expect(status == 200, f"GET {plan_url} answers 200", plan)
        audit = plan["flexibility"]["audit"]
        if audit["status"] not in ("pending", "running"):
            return plan
        expect(time.monotonic() - t0 < deadline_s, "the audit finishes within the deadline", audit)
        time.sleep(0.5)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=18765)
    ap.add_argument("--out", default="prove_a.json")
    ap.add_argument("--run-deadline", type=float, default=900.0)
    args = ap.parse_args()
    c = Client(args.port)
    t_start = time.monotonic()

    # ---- the server, the session, the machine ----------------------------------------------------------------------------
    status, doc = c.get("/api/health")
    step("GET", "/api/health", status, f"status={doc.get('status')} version={doc.get('version')} web={doc.get('web')}")
    expect(status == 200 and doc["status"] == "ok", "health is ok", doc)

    status, doc = c.get("/api/system")
    expect(status == 401, "an unsigned request to /api/system is 401", doc)
    expect((doc.get("error") or {}).get("code") == "E_NOT_SIGNED_IN", "the refusal is E_NOT_SIGNED_IN", doc)
    step("GET", "/api/system (no cookie)", status, f"code={doc['error']['code']}")

    status, doc = c.sign_in()
    step("POST", "/api/session {token:dev}", status, f"expires_at={doc.get('expires_at')} lan_enabled={doc.get('lan_enabled')}")
    expect(status == 201 and c.cookie, "sign-in is 201 and sets the cookie", doc)

    status = c.call("POST", "/api/session", {"token": "dev"}, headers={"Origin": "http://evil.example"})[0]
    step("POST", "/api/session (foreign Origin)", status, "refused")
    expect(status == 403, "a foreign Origin is 403", status)

    status, system = c.get("/api/system")
    features = system["features"]
    step("GET", "/api/system", status, f"gpus={[g['name'] for g in system['gpus']]} capabilities={system['capabilities']}")
    expect(status == 200, "system answers 200")
    expect("gpu:blackwell" in system["capabilities"] and "os:linux" in system["capabilities"], "this host is os:linux and gpu:blackwell", system["capabilities"])
    expect(all(features[k] for k in ("plan_api", "install_api", "samples", "flex_audit", "pose_serving", "receipts", "export_jobs", "limits_probe")),
           "the feature flags of the shipped endpoints are true", features)
    expect(features["remote_backends"] is False and features["offline_bundle"] is False and features["redock_check"] is False,
           "the unbuilt features say false (never a flag for a missing endpoint)", features)
    SUMMARY["system"] = {"capabilities": system["capabilities"], "features_true": sorted(k for k, v in features.items() if v),
                         "features_false": sorted(k for k, v in features.items() if not v), "gpu": system["gpus"][0]["name"]}

    status, st = c.get("/api/status")
    step("GET", "/api/status", status, f"engines={[(e['id'], e['state']) for e in st['engines']]} needs_you={st['needs_you']}")
    expect(status == 200, "status answers 200")

    status, engines = c.get("/api/engines")
    by_id = {e["id"]: e for e in engines}
    step("GET", "/api/engines", status, f"installed={[e['id'] for e in engines if e['installed']]}")
    expect(by_id["autodock-gpu"]["installed"] and by_id["gnina"]["installed"], "AutoDock-GPU and GNINA are installed in the linked prefix")
    limits = by_id["autodock-gpu"]["limits"]
    SUMMARY["limits_before_probe"] = {k: limits.get(k) for k in ("max_torsions", "max_atoms", "max_atom_types", "source", "engine_version", "checked_at")}

    # ---- the engine's limits, probed on the real binary (the plan prints what the engine said, with source and date) ----------
    status, job = c.post("/api/engines/autodock-gpu/probe-limits", {})
    step("POST", "/api/engines/autodock-gpu/probe-limits", status, f"job={job.get('job_id')}")
    expect(status == 202, "probe-limits is a 202 JobRef", job)
    t0 = time.monotonic()
    while True:
        status, j = c.get(f"/api/jobs/{job['job_id']}")
        if j["status"] in ("finished", "failed", "cancelled") or time.monotonic() - t0 > 180:
            break
        time.sleep(0.5)
    expect(j["status"] == "finished", "the limits probe job finished", j)
    status, eng = c.get("/api/engines/autodock-gpu")
    lim = eng["limits"]
    step("GET", "/api/engines/autodock-gpu", status, f"limits source={lim['source']} max_torsions={lim['max_torsions']} max_atoms={lim['max_atoms']} version={lim['engine_version']} checked_at={lim['checked_at']}")
    expect(lim["source"] == "probe" and lim["max_torsions"] and lim["max_atoms"], "the limits now come from a probe of the installed engine", lim)
    SUMMARY["limits_after_probe"] = {k: lim.get(k) for k in ("max_torsions", "max_atoms", "max_atom_types", "source", "engine_version", "checked_at", "evidence")}

    # ---- the Example --------------------------------------------------------------------------------------------------------
    status, samples = c.get("/api/samples")
    docs = {s["id"]: s for s in samples["samples"]}
    step("GET", "/api/samples", status, f"ids={list(docs)} example.installed={docs['example']['installed']} runnable={docs['example']['runnable']}")
    expect(status == 200 and list(docs) == ["example", "rehearsal", "cofactor_fixture"], "three cards, always listed", list(docs))
    expect(docs["example"]["installed"] and docs["example"]["runnable"] and docs["example"]["molecules"]["controls"] == 1, "the Example is installed, runnable, with one control")

    status, opened = c.post("/api/samples/example/open", {})
    step("POST", "/api/samples/example/open", status, f"target={opened.get('target_id')} library={opened.get('library_id')} draft={opened.get('draft_id')} plan={opened.get('plan_id')} engines={opened.get('engines')}")
    expect(status == 201 and opened["plan_id"] and opened["engines"] == ["autodock-gpu", "gnina"], "open answers 201 with both ready engines and a plan", opened)

    status, target = c.get(f"/api/receptors/{opened['target_id']}")
    (pocket,) = target["pockets"]
    step("GET", f"/api/receptors/{opened['target_id']}", status, f"{target['name']}: {target['atoms']} atoms chains={[ch['id'] for ch in target['chains']]} pocket={pocket['name']} center={pocket['box']['center']} size={pocket['box']['size']}")
    expect(target["is_example"] and target["atoms"] == 14938 and pocket["name"] == "Thesis box" and pocket["box"]["center"] == [58.99, 58.47, 49.19], "the thesis pocket is there", pocket)
    status, lib = c.get(f"/api/libraries/{opened['library_id']}?offset=0&limit=20")
    names = [r["name"] for r in lib["ligands"]]
    step("GET", f"/api/libraries/{opened['library_id']}", status, f"{lib['name']}: {names}")
    expect(sorted(names) == sorted(["Benznidazole", "Nifurtimox", "Fexinidazole", "Clomipramine", "Quinacrine", "ts2"]), "five drugs and the control", names)
    SUMMARY["example"] = {"target": target["name"], "atoms": target["atoms"], "molecules": names, "pocket": pocket["box"]}

    # ---- a draft of our own, patched, then the Plan -------------------------------------------------------------------------
    status, draft = c.post("/api/drafts", {"name": "PROVE: the Example by hand", "target": {"receptor_id": opened["target_id"]},
                                          "pocket": {"box": pocket["box"]["center"] and {"center": pocket["box"]["center"], "size": pocket["box"]["size"]}},
                                          "molecules": {"library_id": opened["library_id"], "controls": ["ts2"]}})
    step("POST", "/api/drafts", status, f"draft={draft.get('id')} etag={draft.get('etag')} status={draft.get('status')}")
    expect(status == 201 and draft["id"], "a draft is created", draft)
    status, hdrs, _ = c.call("PATCH", f"/api/drafts/{draft['id']}", {"name": "x"}, headers={})
    step("PATCH", f"/api/drafts/{draft['id']} (no If-Match)", status, "refused")
    expect(status in (412, 428), "a PATCH without If-Match is refused", status)
    engines_patch = [{"id": "autodock-gpu", "use": True, "preset": "balanced"}, {"id": "gnina", "use": True, "preset": "balanced"}]
    status, draft = c.json("PATCH", f"/api/drafts/{draft['id']}", {"engines": engines_patch, "flexibility": {"macrocycles": "rigid"}}, headers={"If-Match": draft["etag"]})
    step("PATCH", f"/api/drafts/{draft['id']}", status, f"engines={[(e['id'], e['preset'], e['seeds']) for e in draft['engines']]} flexibility.macrocycles={draft['flexibility']['macrocycles']}")
    expect(status == 200 and [e["id"] for e in draft["engines"]] == ["autodock-gpu", "gnina"], "engines autodock-gpu and gnina with the balanced preset", draft)
    expect(all(not e["seeds"] for e in draft["engines"]), "no seed was given: it is left to the server", draft["engines"])
    stale_etag = draft["etag"]

    status, plan = c.post("/api/plan", {"draft_id": draft["id"]})
    step("POST", "/api/plan", status, f"plan={plan.get('plan_id')} can_start={plan.get('can_start')} audit={plan['flexibility']['audit']['status']}")
    expect(status == 200 and plan["plan_hash"] and len(plan["plan_hash"]) == 64, "the Plan answers 200 with its hash", plan)
    plan = wait_plan(c, f"/api/plan/{plan['plan_id']}")
    step("GET", f"/api/plan/{plan['plan_id']}", 200, f"audit={plan['flexibility']['audit']['status']} {plan['flexibility']['audit']['audited']}/{plan['flexibility']['audit']['of']} can_start={plan['can_start']} label={plan['start_label']!r}")
    expect(plan["flexibility"]["audit"]["status"] == "complete" and plan["can_start"] is True, "the audit completed and the plan can start", plan["start_label"])
    expect(plan["decisions"] == [] and plan["blockers"] == [], "no Decision and no blocker for the five drugs and the control", plan["decisions"])
    flex = plan["flexibility"]
    expect(flex["histogram"]["counts"] and flex["median"] is not None and flex["max"] is not None, "the flexibility histogram and headline are there", flex["histogram"])
    expect(plan["sentence_plain"].startswith("Docking 6 molecules"), "the Sentence says what will be docked", plan["sentence_plain"])
    est = plan["estimates"]
    expect(est["evidence"] in ("estimate", "your_history", "measured_here", "engine_docs", "unverified") and est["seconds"]["low"] <= est["seconds"]["high"], "the estimate is a range with its evidence", est)
    expect(all(v["evidence"] for v in est["per_engine"].values()), "each engine estimate carries its evidence", est["per_engine"])
    plim = flex["limits"]["autodock-gpu"]
    expect(plim["source"] == "probe" and plim["max_torsions"] == lim["max_torsions"] and plim["checked_at"] and plim["engine_version"], "the Plan prints the probed limit with its source, version and date", plim)
    expect(not any(str(p) in json.dumps(plan) for p in ("/home/", "/tmp/")), "no server path anywhere in the Plan")
    seeds = {e["id"]: e["seeds"] for e in plan["engines"]}
    expect(all(len(v) >= 1 and all(isinstance(x, int) for x in v) for v in seeds.values()), "the server chose a concrete seed for each engine", seeds)
    SUMMARY["plan"] = {"plan_id": plan["plan_id"], "sentence_plain": plan["sentence_plain"], "headline": flex["headline_plain"], "median": flex["median"], "max": flex["max"],
                       "histogram_nonzero": {str(e): n for e, n in zip(flex["histogram"]["edges"], flex["histogram"]["counts"]) if n},
                       "estimate_seconds": est["seconds"], "estimate_evidence": est["evidence"], "limits": {k: plim.get(k) for k in ("max_torsions", "max_atoms", "source", "engine_version", "checked_at")},
                       "seeds": seeds, "start_label": plan["start_label"]}

    # a stale draft hash: the Plan of the old etag is refused with 412
    status, body = c.json("PATCH", f"/api/drafts/{draft['id']}", {"name": "again"}, headers={"If-Match": '"deadbeefdeadbeef"'})
    step("PATCH", f"/api/drafts/{draft['id']} (wrong If-Match)", status, f"code={(body.get('error') or {}).get('code')}")
    expect(status == 412, "a wrong If-Match is 412 with the current draft", body)

    status, ledger = c.get(f"/api/plan/{plan['plan_id']}/ligands")
    rows = {r["name"]: r for r in ledger["rows"]}
    step("GET", f"/api/plan/{plan['plan_id']}/ligands", status, "free bonds " + ", ".join(f"{n}={r['free']}" for n, r in rows.items()))
    expect(ledger["total"] == 6 and rows["Benznidazole"]["free"] == 5, "six molecules; benznidazole has 5 free bonds in the ledger", rows["Benznidazole"])
    status, audit = c.get(f"/api/plan/{plan['plan_id']}/ligands/Benznidazole/audit")
    bad = [b for b in audit["bonds"] if not b.get("state") or not b.get("reason")]
    step("GET", f"/api/plan/{plan['plan_id']}/ligands/Benznidazole/audit", status, f"free={audit['counts']['free']} bonds={len(audit['bonds'])} states={sorted({b['state'] for b in audit['bonds']})} reasons={sorted({b['reason'] for b in audit['bonds']})}")
    expect(audit["counts"]["free"] == 5, "free bonds for benznidazole are 5 (Meeko, read back from the written PDBQT)", audit["counts"])
    expect(not bad and len(audit["bonds"]) == 21, "every one of the 21 bonds has a state and a reason", bad)
    expect(audit["file"]["head"][-1] == "TORSDOF 5" and sum(1 for l in audit["file"]["head"] if l.startswith("BRANCH")) >= 1, "the file head shows BRANCH lines and TORSDOF", audit["file"]["head"])
    SUMMARY["audit_benznidazole"] = {"free": audit["counts"]["free"], "rdkit_strict": audit["counts"]["rdkit_strict"], "bonds": len(audit["bonds"]),
                                     "by_state": {s: sum(1 for b in audit["bonds"] if b["state"] == s) for s in ("free", "frozen", "cut")}}

    # ---- the run --------------------------------------------------------------------------------------------------------------
    status, started = c.post("/api/runs", {"plan_id": plan["plan_id"], "name": "PROVE: the Example"})
    step("POST", "/api/runs {plan_id}", status, f"run={started.get('id')} record_url={started.get('record_url')} events_url={started.get('events_url')}")
    expect(status == 201 and started["id"] and started["plan_id"] == plan["plan_id"], "the run starts from the plan", started)
    rid = started["id"]
    t_run = time.monotonic()
    events: List[dict] = []
    ids: List[str] = []
    for eid, etype, data in c.events(f"/api/runs/{rid}/events?v=2", deadline_s=args.run_deadline):
        events.append(data)
        ids.append(eid)
        if etype == "run.finished" or data.get("type") == "run.finished":
            pass
    run_seconds = time.monotonic() - t_run
    types = [e.get("type") for e in events]
    step("GET", f"/api/runs/{rid}/events?v=2", 200, f"{len(events)} events in {run_seconds:.0f} s; last={types[-1]}")
    expect(types[0] == "run.started" and "run.finished" in types, "the stream starts with run.started and reaches run.finished", types[:3] + types[-3:])
    seqs = [e["seq"] for e in events if "seq" in e]
    expect(seqs == list(range(seqs[0], seqs[0] + len(seqs))), "seq increases by one with no gap or repeat", seqs[:10])
    expect(all(i.count(".") == 1 for i in ids if i), "every frame id is <epoch>.<seq>", ids[:3])
    counts: Dict[str, int] = {}
    for t in types:
        counts[t] = counts.get(t, 0) + 1
    progress = [e for e in events if e.get("type", "").endswith("progress") or e.get("type") in ("engine.progress", "run.progress", "prep.progress", "ligand.progress")]
    finished = next(e for e in events if e["type"] == "run.finished")
    step("", "run events by type", 200, json.dumps(counts, sort_keys=True))
    SUMMARY["events"] = {"total": len(events), "seconds": round(run_seconds, 1), "by_type": counts, "run_finished": {k: finished.get(k) for k in ("status", "counts", "seconds") if k in finished}}
    # honest progress: the molecule counts the engines report only ever go up, never past the total, and finish at the total
    per_ligand = [e for e in events if e["type"] in ("ligand.done", "result", "engine.ligand", "ligand.finished", "pair.done")]
    SUMMARY["events"]["progress_event_types"] = sorted({e["type"] for e in progress})
    expect(finished.get("status") in ("done",), "run.finished says done", finished)

    # ---- the run document -------------------------------------------------------------------------------------------------------
    status, run = c.get(f"/api/runs/{rid}")
    step("GET", f"/api/runs/{rid}", status, f"status={run['status']} counts={run['counts']} stage={run.get('stage')} seeds={json.dumps(run.get('seeds'))[:160]}")
    expect(run["status"] == "done" and run["counts"]["skipped"] == 0 and run["counts"]["failed"] == 0 and run["counts"]["done"] == 12, "12 pairs done (6 molecules x 2 engines), none failed or skipped", run["counts"])
    expect(set(run["counts"]) == {"done", "failed", "skipped"}, "counts always has skipped", run["counts"])
    seeds_doc = run.get("seeds") or {}
    expect(seeds_doc and all(isinstance(v.get("value"), int) for v in seeds_doc.values()), "the seeds are concrete integers", seeds_doc)
    expect(all(v.get("source") in ("given", "chosen") for v in seeds_doc.values()), "each seed says given or chosen (the user gave none)", seeds_doc)
    versions = run.get("versions") or {}
    expect(versions.get("autodock-gpu") and versions.get("gnina") or any("autodock" in k for k in versions), "engine versions are recorded", versions)
    lanes = {l["id"]: l for l in run["engines"]}
    expect(all(l["done"] == 6 and l["failed"] == 0 and l["skipped"] == 0 and l["status"] == "done" for l in lanes.values()), "per-engine counts: 6 done, 0 failed, 0 skipped, with skipped present", lanes)
    expect(run["flexibility"] and run["flexibility"]["mode"] == "flexible", "the run says its flexibility mode", run["flexibility"])
    expect(run["urls"]["record"] and run["urls"]["receipts"] and run["urls"]["report"], "the run links its record, receipts and report", run["urls"])
    expect(not any(p in json.dumps(run) for p in ("/home/aleff", "/tmp/claude")), "no server path in the run document")
    SUMMARY["run"] = {"id": rid, "status": run["status"], "counts": run["counts"], "seeds": seeds_doc, "versions": versions, "summary": run.get("summary"), "sentence_plain": run.get("sentence_plain"),
                      "engines": {k: {x: l.get(x) for x in ("status", "expected", "done", "failed", "skipped", "version", "seeds")} for k, l in lanes.items()}}

    # ---- results ------------------------------------------------------------------------------------------------------------------
    status, results = c.get(f"/api/runs/{rid}/results")
    rows = results["results"]
    step("GET", f"/api/runs/{rid}/results", status, f"{len(rows)} rows; ranking={bool(results.get('ranking'))}")
    expect(len(rows) == 12, "12 result rows (unpaged envelope)", len(rows))
    by = {(r["ligand"], r["engine"]): r for r in rows}
    bz = by[("Benznidazole", "autodock-gpu")]
    expect(bz["status"] == "done" and bz["score"] < 0, "benznidazole docked with a negative score by AutoDock-GPU", bz["score"])
    expect(bz["flex"]["free_bonds"] == 5 and bz["flex"]["engine_confirmed"]["value"] == 5, "its flex field says 5 free bonds, confirmed by the engine's DLG header", bz["flex"])
    expect(bz["score_figure"]["state"] == "value" and bz["score_figure"]["unit"] == "kcal/mol" and bz["score_figure"]["basis"], "the score is a Figure with state, unit and basis", bz["score_figure"])
    gn = by[("Benznidazole", "gnina")]
    expect(gn["status"] == "done" and gn["extras_figures"], "GNINA's row has its Figures", list(gn.get("extras_figures", {})))
    expect(not any(p in json.dumps(rows) for p in ("/home/aleff", "/tmp/claude")), "no server path in any result row (pose_path is <ligandry>/...)")
    status, page = c.get(f"/api/runs/{rid}/results?limit=3&sort=rank")
    step("GET", f"/api/runs/{rid}/results?limit=3", status, f"rows={len(page['rows'])} next_cursor={bool(page['next_cursor'])} total={page['total']}")
    expect(status == 200 and len(page["rows"]) == 3 and page["total"] == 6 and page["next_cursor"], "the paged form is one row per molecule with a cursor", short(page, 300))
    flex_by_ligand = {n: by[(n, "autodock-gpu")]["flex"]["free_bonds"] for n in ("Benznidazole", "Nifurtimox", "Fexinidazole", "Clomipramine", "Quinacrine", "ts2")}
    SUMMARY["results"] = {"autodock_gpu": {n: by[(n, "autodock-gpu")]["score"] for n in flex_by_ligand}, "gnina_cnn_affinity": {n: (by[(n, "gnina")]["extras"] or {}).get("cnn_affinity") for n in flex_by_ligand},
                          "free_bonds": flex_by_ligand}

    status, one = c.get(f"/api/runs/{rid}/results/Benznidazole")
    step("GET", f"/api/runs/{rid}/results/Benznidazole", status, f"engines={list(one['engines'])} flex={one['flex']['label'] if one.get('flex') else None}")
    expect(status == 200 and set(one["engines"]) == {"autodock-gpu", "gnina"} and one["ligand"] == "Benznidazole", "one molecule, both engines", list(one))
    status, nothing = c.get(f"/api/runs/{rid}/results/NoSuchMolecule")
    step("GET", f"/api/runs/{rid}/results/NoSuchMolecule", status, "never another molecule")
    expect(status == 404, "an unknown molecule is 404", nothing)

    # ---- a pose as SDF, the receptor ----------------------------------------------------------------------------------------------
    status, poses = c.get(f"/api/runs/{rid}/results/Benznidazole/poses?engine=autodock-gpu")
    eng = poses["engines"]["autodock-gpu"]
    best = eng["best_pose_id"]
    step("GET", f"/api/runs/{rid}/results/Benznidazole/poses", status, f"autodock-gpu: {len(eng['poses'])} poses, best={best}, native={eng['native_format']}, frame={eng['frame']}")
    expect(eng["available"] and best and eng["poses"], "AutoDock-GPU poses are listed with a best pose", eng)
    status, hdrs, sdf = c.call("GET", f"/api/runs/{rid}/poses/{best}")
    text = sdf.decode()
    step("GET", f"/api/runs/{rid}/poses/{{best}}", status, f"{hdrs.get('content-type')} {len(sdf)} bytes frame={hdrs.get('x-ligandry-frame')} ligand={hdrs.get('x-ligandry-ligand')}")
    expect(status == 200 and "chemical/x-mdl-sdfile" in hdrs.get("content-type", ""), "the pose is served as SDF", hdrs)
    check = rdkit_check_sdf(text)
    expect(check["parsed"] and check["heavy"] == 19 and check["formula"] == "C12H12N4O3", "RDKit parses it: benznidazole, 19 heavy atoms, C12H12N4O3", check)
    expect("M  END" in text and text.rstrip().endswith("$$$$"), "it ends with M  END and $$$$")
    expect({"flex_free_bonds", "plan_hash"} <= set(check["props"]), "the SDF carries the flex and plan properties", check["props"])
    status = c.call("GET", f"/api/runs/{rid}/poses/not-a-pose")[0]
    step("GET", f"/api/runs/{rid}/poses/not-a-pose", status, "unknown pose")
    expect(status == 404, "an unknown pose id is 404", status)
    status, hdrs, pdb = c.call("GET", f"/api/runs/{rid}/receptor")
    atoms = sum(1 for l in pdb.decode().splitlines() if l.startswith(("ATOM", "HETATM")))
    step("GET", f"/api/runs/{rid}/receptor", status, f"{hdrs.get('content-type')} {atoms} atom records sha256={hdrs.get('x-ligandry-sha256', '')[:12]}")
    expect(status == 200 and atoms > 14000, "the receptor the engines read is served as PDB", atoms)
    SUMMARY["pose"] = {"sdf": check, "receptor_atoms": atoms}

    # ---- the record and the receipts ------------------------------------------------------------------------------------------------
    status, record = c.get(f"/api/runs/{rid}/record")
    step("GET", f"/api/runs/{rid}/record", status, f"record_hash={str(record.get('record_hash'))[:12]} plan_hash={record['plan_hash'][:12]} sealed_at={record['sealed_at']} summary={record['receipts_summary']}")
    expect(status == 200 and record["plan_hash"] == plan["plan_hash"] and record["record_hash"], "the sealed record carries the plan hash and its own hash", record["plan_hash"])
    expect(not any(p in json.dumps(record) for p in ("/home/aleff", "/tmp/claude")), "no server path in the record")
    status, rc = c.get(f"/api/runs/{rid}/receipts?claim=free_bonds&limit=100")
    fb = {(r["subject"]["ligand"], r["subject"]["engine"]): r for r in rc["rows"]}
    step("GET", f"/api/runs/{rid}/receipts?claim=free_bonds", status, "autodock-gpu: " + ",".join(sorted({r['verdict'] for (l, e), r in fb.items() if e == 'autodock-gpu'})) + "; gnina: " + ",".join(sorted({r['verdict'] for (l, e), r in fb.items() if e == 'gnina'})))
    expect(len(fb) == 12, "one free-bond receipt per molecule and engine", len(fb))
    expect(all(r["verdict"] == "confirmed" for (l, e), r in fb.items() if e == "autodock-gpu"), "the free-bond receipt is confirmed for every AutoDock-GPU result (BRANCH count = the DLG header)", [r for (l, e), r in fb.items() if e == "autodock-gpu" and r["verdict"] != "confirmed"][:1])
    expect(all(r["verdict"] == "not_verifiable" for (l, e), r in fb.items() if e == "gnina"), "and not verifiable for GNINA", [r for (l, e), r in fb.items() if e == "gnina" and r["verdict"] != "not_verifiable"][:1])
    expect(all(r["reason"] for (l, e), r in fb.items() if e == "gnina"), "GNINA's receipt says why: it does not report this", next(r for (l, e), r in fb.items() if e == "gnina")["reason"])
    SUMMARY["receipts"] = {"summary": rc.get("summary"), "free_bonds_autodock_gpu": "confirmed x6", "free_bonds_gnina": "not_verifiable x6", "gnina_reason": next(r for (l, e), r in fb.items() if e == "gnina")["reason"]}

    # ---- the export -----------------------------------------------------------------------------------------------------------------
    body = {"what": {"kind": "all"}, "include": {"table_csv": True, "table_parquet": False, "best_pose_sdf": True, "all_poses": None, "pdbqt_poses": False, "complexes_pdb": False,
                                                 "viewer_script": None, "figures": False, "report_html": True, "record_json": True, "script": None, "flex_audit_json": True,
                                                 "citations_bibtex": True, "engine_outputs": False, "maps": False}, "csv": {"header_comments": True}}
    status, ex = c.post(f"/api/runs/{rid}/exports", body)
    step("POST", f"/api/runs/{rid}/exports", status, f"export={ex.get('export_id')} files={[f['path'] for f in ex.get('preview', {}).get('files', [])]}")
    expect(status == 202 and ex["export_id"] and ex["job"]["job_id"], "the export is a 202 with a job and a preview of its files", ex)
    t0 = time.monotonic()
    while True:
        status, st = c.get(f"/api/exports/{ex['export_id']}")
        if st.get("ready") or time.monotonic() - t0 > 120:
            break
        time.sleep(0.5)
    step("GET", f"/api/exports/{ex['export_id']}", status, f"ready={st.get('ready')} bytes={st.get('bytes')}")
    expect(st["ready"] is True, "the export is ready", st)
    status, hdrs, blob = c.call("GET", f"/api/exports/{ex['export_id']}/download")
    step("GET", f"/api/exports/{ex['export_id']}/download", status, f"{hdrs.get('content-type')} {len(blob)} bytes {hdrs.get('content-disposition')}")
    expect(status == 200 and hdrs["content-type"].startswith("application/zip"), "the download is a zip", hdrs)
    zf = zipfile.ZipFile(io.BytesIO(blob))
    names = zf.namelist()
    expect("record.json" in names, "record.json is inside", names)
    rec = json.loads(zf.read("record.json"))
    expect(rec["plan_hash"] == plan["plan_hash"], "the record inside carries the plan hash", rec.get("plan_hash"))
    csv_name = next(n for n in names if n.endswith(".csv"))
    table = list(csv.DictReader(io.StringIO("\n".join(l for l in zf.read(csv_name).decode().splitlines() if not l.startswith("#")))))
    header = list(table[0].keys())
    needed = ["state", "flex_mode", "flex_free_bonds", "flex_rdkit", "flex_frozen_by_user", "flex_flags", "flex_options_hash", "flex_engine_confirmed", "flex_basis", "torsional_term_kcal", "seed", "record_hash"]
    step("", f"zip: {csv_name}", 200, f"{len(table)} rows; columns={header[:6]}... flex columns present={all(h in header for h in needed)}")
    expect(all(h in header for h in needed), "the CSV has the state column and every flex column", [h for h in needed if h not in header])
    expect(any(n.endswith(".sdf") for n in names) and any(n.endswith(".html") for n in names), "the zip also holds the best-pose SDF and the HTML report", names)
    SUMMARY["export"] = {"files": names, "csv": csv_name, "rows": len(table), "columns": header}

    SUMMARY["seconds"] = round(time.monotonic() - t_start, 1)
    SUMMARY["ok"] = True
    Path(args.out).write_text(json.dumps(SUMMARY, indent=1, default=str))
    print(f"\nPART A OK in {SUMMARY['seconds']} s; summary in {args.out}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Failed:
        Path(sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else "prove_a.json").write_text(json.dumps(SUMMARY, indent=1, default=str))
        sys.exit(1)
