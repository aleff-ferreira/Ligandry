"""Targets (receptors), API_CONTRACT 5 and UX_SPEC 4.1, 4.2, 7.5: the analysis document, Decisions and notices of
NEW.TARGET, choices with `If-Match`, cleaning, preparation (202 job or 200 when current), box suggestion and checks
of NEW.POCKET with ceilings read from the engines, reference files, the pocket scan (a job, labelled Not verified),
named pockets, deletion while referenced.

Preparation runs against stand-in `pdb2pqr` and `mk_prepare_receptor.py` executables in a temporary prefix; the
opt-in tests at the end use the real tools of ~/.ligandry (read-only) on the 15,000-atom thesis protein.
"""

import gzip
import hashlib
import io
import json
import os
import stat
import time
import urllib.error
from pathlib import Path

import pytest
from fastapi.responses import JSONResponse, Response

import real_env
from documented import documented, file_answer, operation
from ligandry import targets
from ligandry.api import session
from ligandry.api.app import app
from ligandry.prep import receptor_analysis as ra
from ligandry.prep.receptor import MIN_H_FRACTION
from ligandry.prep.tools import PrepError, find_tool

DATA = Path(__file__).parent / "data"
TR = Path(__file__).resolve().parents[1] / "ligandry" / "samples" / "tr.pdb"      # thesis receptor: 2 chains, no HETATM
FRAGMENT = DATA / "receptor_fragment.pdb"                                          # 10 residues, heavy atoms only
COFACTOR = DATA / "cofactor_fixture.pdb"                                           # synthetic: FAD, NDP, GOL, SO4, ZN, HOH, MSE, altloc
THESIS_CENTRE, THESIS_SIZE = [58.99, 58.47, 49.19], [30.0, 26.25, 26.25]

PDB2PQR_STANDIN = """#!/usr/bin/env python3
import sys
args = sys.argv[1:]
out = args[args.index('--pdb-output') + 1]
src = args[-2]
lines = [l for l in open(src).read().splitlines() if l.startswith(('ATOM', 'HETATM'))]
extra = []
for l in lines:                                        # one fake hydrogen per heavy atom: the file now "has hydrogens"
    extra.append('ATOM  ' + '    0' + ' H   ' + l[17:30] + l[30:54] + '  1.00  0.00           H')
open(out, 'w').write('\\n'.join(lines + extra) + '\\nEND\\n')
open(args[-1], 'w').write('')
"""
MEEKO_STANDIN = """#!/usr/bin/env python3
import sys
args = sys.argv[1:]
pdb = args[args.index('--read_pdb') + 1]
stem = args[args.index('-o') + 1]
out = []
for l in open(pdb).read().splitlines():
    if l.startswith(('ATOM', 'HETATM')):
        el = l[76:78].strip() or l[12:16].strip()[:1]
        t = {'H': 'HD', 'O': 'OA', 'N': 'N', 'C': 'C', 'S': 'SA', 'P': 'P', 'Zn': 'Zn'}.get(el, el)
        out.append(l[:66].ljust(66) + '    0.000 ' + t)
open(stem + '.pdbqt', 'w').write('\\n'.join(out) + '\\n')
"""


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A scratch software prefix and data folder: the owner's real ones are never touched."""
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return tmp_path / "home"


@pytest.fixture
def client(home):
    return session.make_client(app)


def upload(client, path: Path, name=None, filename=None):
    data = {"name": name} if name else {}
    return client.post("/api/receptors", files={"file": (filename or path.name, path.read_bytes())}, data=data)


def standin_prefix(home: Path) -> Path:
    """A prefix whose rdkit-meeko env holds stand-in tools (and no python, so the worker is not used)."""
    bin_dir = home / "envs" / "rdkit-meeko" / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    for name, text in (("pdb2pqr", PDB2PQR_STANDIN), ("mk_prepare_receptor.py", MEEKO_STANDIN)):
        p = bin_dir / name
        p.write_text(text)
        p.chmod(p.stat().st_mode | stat.S_IEXEC)
    return home


def wait_job(client, ref, timeout=30):
    t0 = time.time()
    while time.time() - t0 < timeout:
        job = client.get(f"/api/jobs/{ref['job_id']}").json()
        if job["status"] in ("finished", "failed", "cancelled"):
            return job
        time.sleep(0.05)
    raise AssertionError("the job did not finish")


# ---- the analysis document ------------------------------------------------------------------------------------
def test_thesis_receptor_report(client):
    r = upload(client, TR)
    assert r.status_code == 201, r.text
    doc = r.json()
    a = doc["analysis"]
    # the contract's ReceptorDoc (5.2)
    assert doc["format"] == "pdb" and doc["status"] == "ready" and doc["decisions"] == [] and doc["open_decisions"] == 0
    assert doc["atoms"] == 14938 and doc["hydrogens"] == 7464 and doc["heavy_atoms"] == 7474 and doc["hydrogens_state"] == "present"
    assert doc["models"] == 1 and doc["model_chosen"] == 1 and doc["residues"] == 982 and doc["size_bytes"] == TR.stat().st_size
    assert [(c["id"], c["kind"], c["residues"], c["keep"], c["first_resnum"], c["last_resnum"]) for c in doc["chains"]] == [
        ("A", "protein", 491, True, 1, 491), ("B", "protein", 491, True, 1, 491)]
    assert doc["chains"][0]["sequence"].startswith("MPRAYDLVVLGAGSGG") and len(doc["chains"][0]["sequence"]) == 491 and doc["chains"][0]["gaps"] == []
    assert [(d["a"], d["b"]) for d in doc["disulfides"]] == [("A:CYS52", "A:CYS57"), ("B:CYS52", "B:CYS57")]
    assert doc["altlocs"] == {"atoms": 0, "policy": "highest_occupancy", "near_pocket": None, "labels": []}
    assert doc["waters"] == {"count": 0, "choice": "remove"} and doc["hetero"] == [] and doc["nonstandard_residues"] == []
    assert doc["ph"] == 7.4 and doc["ph_used"] is False and doc["ph_recommended"] == [6.0, 8.0]
    assert doc["bounding_box"]["size"] == [79.0, 82.64, 113.42] and len(doc["center_of_mass"]) == 3
    assert all(abs(c - m) < 10 for c, m in zip(doc["bounding_box"]["center"], doc["center_of_mass"]))
    assert doc["flexibility"]["treatment"] == "rigid" and doc["flexibility"]["available"] is False and doc["flexibility"]["reason"]
    assert doc["prepared"] is None and doc["prepared_state"]["state"] == "none" and doc["pockets"] == [] and doc["prepare_job"] is None
    assert doc["source"] == {"kind": "upload", "pdb_id": None, "filename": "tr.pdb", "sample_id": None} and doc["is_example"] is False
    assert doc["etag"].startswith('"') and r.headers.get("etag") is None   # the etag is in the document; GET also sends the header
    assert client.get(f"/api/receptors/{doc['id']}").headers["etag"] == doc["etag"]
    assert len(doc["histidines"]) == 20 and doc["histidines"][0] == {"id": "A:40", "near_pocket": None, "from_file": "HID", "propka": None, "choice": None}
    # the full report travels beside it
    assert a["atoms"]["total"] == 14938 and a["hydrogens"]["present"] is True and a["hetero_groups"] == [] and a["ions"] == []
    assert doc["choices"]["chains"] == ["A", "B"] and doc["choices"]["waters"] == "remove" and doc["choices"]["ph"] == 7.4
    notices = {n["code"]: n for n in doc["notices"]}
    assert all(n["id"] and n["code"] for n in doc["notices"])
    assert notices["T-HYDROGENS"]["title"].startswith("Found in your file (7,464). Kept as they are.")
    assert "pH is not used" in notices["T-HYDROGENS"]["title"]
    assert notices["X-REC-RIGID"]["title"].startswith("The protein is held still for AutoDock-GPU, Vina-GPU and GNINA")
    assert "T-WATER" not in notices and "T-ADDITIVES" not in notices
    assert doc["sha256"] == "24a01a4ccd8a841baca67e41b97e564ebe09faaa25671d2de8e85aca1ddbcd13"
    # the list is a Page of summaries (5.2): counts and hashes, never a path, no sequences
    page = client.get("/api/receptors").json()
    assert page["total"] == 1 and page["next_cursor"] is None and page["applied"]["sort"] == "-created_at"
    (row,) = page["rows"]
    assert row["id"] == doc["id"] and len(row["chains"]) == 2 and row["atoms"] == 14938 and row["used_by"] == []
    assert "sequence" not in row["chains"][0] and "notices" not in row and "analysis" not in row
    assert "/" not in json.dumps(doc).replace("kcal/mol", "").replace("/api/receptors/", "")
    small = client.get("/api/receptors?limit=1").json()
    assert len(small["rows"]) == 1 and small["next_cursor"] is None


def test_fragment_without_hydrogens_gets_the_ph_rule(client):
    doc = upload(client, FRAGMENT).json()
    a = doc["analysis"]
    assert a["hydrogens"] == {"present": False, "count": 0, "fraction": 0.0, "rule": f"at least {int(MIN_H_FRACTION * 100)} percent of the protein atoms"}
    assert doc["hydrogens_state"] == "absent" and doc["ph_used"] is True
    assert doc["chains"][0]["kind"] == "protein" and doc["chains"][0]["peptide"] is True and doc["status"] == "ready"
    notices = {n["code"]: n["title"] for n in doc["notices"]}
    assert notices["T-HYDROGENS"] == "Hydrogens will be added at pH 7.4 with PDB2PQR and PROPKA."
    r = client.patch(f"/api/receptors/{doc['id']}", json={"ph": 6.5}, headers={"If-Match": doc["etag"]})
    assert r.status_code == 200, r.text
    doc2 = r.json()
    assert {n["code"]: n["title"] for n in doc2["notices"]}["T-HYDROGENS"] == "Hydrogens will be added at pH 6.5 with PDB2PQR and PROPKA."
    assert doc2["ph"] == 6.5 and doc2["etag"] != doc["etag"]
    # a stale If-Match is refused with the current document (5.3)
    stale = client.patch(f"/api/receptors/{doc['id']}", json={"ph": 7.0}, headers={"If-Match": doc["etag"]})
    assert stale.status_code == 412 and stale.json()["code"] == "E_PRECONDITION" and stale.json()["current"]["ph"] == 6.5
    bad = client.patch(f"/api/receptors/{doc['id']}", json={"ph": 20})
    assert bad.status_code == 422 and bad.json()["code"] == "T-PH"


def test_cofactor_fixture_raises_one_decision_per_group_and_names_additives(client):
    doc = upload(client, COFACTOR).json()
    a = doc["analysis"]
    assert doc["status"] == "needs_you" and doc["open_decisions"] == 4
    groups = {g["key"]: g for g in doc["hetero"]}
    assert set(groups) == {"FAD", "NDP", "GOL", "SO4", "ZN"}
    assert groups["FAD"]["category"] == "cofactor" and groups["FAD"]["role_label"] == "flavin adenine dinucleotide" and groups["FAD"]["role_source"] == "lookup"
    assert groups["FAD"]["default"] is None and groups["FAD"]["choice"] is None and groups["FAD"]["decision_id"] == "hetero_group:FAD"
    assert groups["NDP"]["role_label"] == "NADPH" and groups["GOL"]["category"] == "additive" and groups["GOL"]["count"] == 2
    assert groups["GOL"]["default"] == "remove" and groups["GOL"]["choice"] == "remove" and groups["GOL"]["decision_id"] is None
    assert groups["ZN"]["category"] == "metal" and groups["ZN"]["role_label"] == "zinc"
    assert [p["treatment"] for p in groups["FAD"]["per_engine"]] == ["part_of_receptor"] * 3 + ["removed_by_engine", "ignored_sequence_only"]
    assert doc["waters"] == {"count": 3, "choice": "remove"} and doc["altlocs"]["atoms"] == 2 and doc["altlocs"]["labels"] == ["A", "B"]
    assert doc["nonstandard_residues"] == [{"resname": "MSE", "count": 1, "mapping": "MET", "choice": None, "decision_id": "nonstandard_residue:MSE"}]
    assert a["chains"][0]["seqres_residues"] == 14 and a["chains"][0]["unmodelled"] == 4
    decisions = {d["id"]: d for d in doc["decisions"]}
    assert set(decisions) == {"hetero_group:FAD", "hetero_group:NDP", "hetero_group:ZN", "nonstandard_residue:MSE"}
    fad = decisions["hetero_group:FAD"]
    assert fad["question"] == "FAD x1 found (flavin adenine dinucleotide). Cofactors shape many pockets. Keep it as part of the protein?"
    assert [o["label"] for o in fad["options"]] == ["Keep as part of the protein", "Remove"]
    assert all(o.get("recommended") is None for o in fad["options"]) and fad["answered_by"] is None
    assert "AutoDock-GPU, GNINA, Vina-GPU: part of the receptor" in fad["options"][0]["consequence"]
    assert decisions["nonstandard_residue:MSE"]["question"] == "MSE x1 found. Treat them as methionine?"
    assert doc["choices"]["hetero"] == {"FAD": None, "NDP": None, "ZN": None} and doc["choices"]["additives"] == {"GOL": "remove", "SO4": "remove"}
    notices = {n["code"]: n["title"] for n in doc["notices"]}
    assert notices["T-ADDITIVES"] == "Removed as crystallisation additives: glycerol (GOL) x2, sulfate (SO4) x1."
    assert notices["T-WATER"].startswith("3 waters are removed.")
    assert notices["T-ALTLOC"] == "2 atoms have two possible positions. Using the more likely one (A)."
    assert a["additive_list"][0] == {"resname": "GOL", "label": "glycerol"} and len(a["additive_list"]) == 13
    # an unknown group is a guess
    text = COFACTOR.read_text().replace("GOL A 601", "XYZ A 601")
    r = client.post("/api/receptors", files={"file": ("odd.pdb", text.encode())})
    xyz = [g for g in r.json()["hetero"] if g["resname"] == "XYZ"][0]
    assert xyz["category"] == "unknown" and xyz["role_source"] == "guess" and "hetero_group:XYZ" in {d["id"] for d in r.json()["decisions"]}


def test_prepare_is_refused_until_every_decision_is_answered(client, home):
    standin_prefix(home)
    doc = upload(client, COFACTOR).json()
    tid = doc["id"]
    r = client.post(f"/api/receptors/{tid}/prepare")
    assert r.status_code == 409
    err = r.json()
    assert documented(r, "POST", "/api/receptors/{target_id}/prepare").error.code == "DECISIONS_OPEN"         # the documented refusal (ErrorBody)
    assert err["code"] == "DECISIONS_OPEN" and err["title"] == "4 decisions to make first." and err["severity"] == "decision"
    assert {"code", "severity", "title", "cause", "effect", "fixes", "raw", "subject", "request_id"} <= set(err["error"])
    assert sorted(err["current"]["decisions"]) == ["hetero_group:FAD", "hetero_group:NDP", "hetero_group:ZN", "nonstandard_residue:MSE"]
    # answer them through the Decision patches (and keep chain A only: chain B is the fixture's translated copy)
    doc = client.patch(f"/api/receptors/{tid}", json={"hetero": {"FAD": "keep", "NDP": "remove", "ZN": "keep"},
                                                      "nonstandard": {"MSE": "map"}, "chains": ["A"]}).json()
    assert doc["status"] == "ready" and all(d["answered_by"] for d in doc["decisions"]) and doc["open_decisions"] == 0
    assert {d["id"]: d["answered_by"]["option"] for d in doc["decisions"]} == {
        "hetero_group:FAD": "keep", "hetero_group:NDP": "remove", "hetero_group:ZN": "keep", "nonstandard_residue:MSE": "treat"}
    assert {g["key"]: g["choice"] for g in doc["hetero"]} == {"FAD": "keep", "NDP": "remove", "ZN": "keep", "GOL": "remove", "SO4": "remove"}
    assert doc["nonstandard_residues"][0]["choice"] == "map" and doc["nonstandard_residues"][0]["decision_id"] is None
    assert doc["chains"][1]["keep"] is False
    assert "T-HETERO-KEEP-UNVERIFIED" in {n["code"] for n in doc["notices"]}
    # the cleaned structure the viewer gets: FAD and ZN kept, NDP, additives and waters gone, MSE now MET
    r = client.get(f"/api/receptors/{tid}/structure")
    pdb = r.text
    assert r.headers["x-ligandry-view"] == "cleaned" and len(r.headers["x-ligandry-sha256"]) == 64
    assert " FAD " in pdb and "ZN" in pdb and " NDP " not in pdb and " HOH " not in pdb and " GOL " not in pdb and " SO4 " not in pdb
    assert " MSE " not in pdb and " MET A   1" in pdb and "SE  " not in pdb
    assert sum(1 for l in pdb.splitlines() if l[12:16].strip() == "CB" and l[22:26].strip() == "3") == 1    # one altloc kept
    assert client.get(f"/api/receptors/{tid}/structure?view=prepared").status_code == 409
    assert client.get(f"/api/receptors/{tid}/structure?view=prepared").json()["code"] == "NOT_PREPARED"
    # preparation is a job (5.5); the result is the receptor
    r = client.post(f"/api/receptors/{tid}/prepare")
    assert r.status_code == 202, r.text
    ref = r.json()
    assert documented(r, "POST", "/api/receptors/{target_id}/prepare").kind == "receptor.prepare"            # the route's own model: a JobRef
    assert ref["kind"] == "receptor.prepare" and ref["events_url"] == f"/api/jobs/{ref['job_id']}/events"
    assert client.get(f"/api/receptors/{tid}").json()["prepare_job"]["job_id"] == ref["job_id"]
    job = wait_job(client, ref)
    assert job["status"] == "finished", job
    assert job["result_ref"] == {"kind": "target", "id": tid} and job["result_url"] == f"/api/receptors/{tid}"
    doc = client.get(f"/api/receptors/{tid}").json()
    card = doc["prepared"]
    assert doc["prepare_job"] is None and doc["prepared_state"]["state"] == "done"
    assert card["hydrogens"] == "added" and card["ph"] == 7.4 and len(card["sha256"]) == 64 and len(card["options_hash"]) == 64
    assert card["text"] == ("What we changed: removed 3 waters and 3 additives and NDP x1 and chain B; kept FAD x1, ZN x1; treated MSE x1 as MET; "
                            "chose one position for 1 atom with alternates; added hydrogens at pH 7.4. Prepared protein sha256 " + card["sha256"][:8] + "...")
    assert card["actions"] == ["removed 3 waters and 3 additives and NDP x1 and chain B", "kept FAD x1, ZN x1", "treated MSE x1 as MET",
                               "chose one position for 1 atom with alternates", "added hydrogens at pH 7.4"]
    assert "HD" in card["atom_types"] and card["atoms"] > 0 and card["kept_hetero_verified"] is False
    assert card["files"]["pdbqt"] == f"/api/receptors/{tid}/structure?view=prepared&format=pdbqt"
    assert "T-NOH-ADDED" in {n["code"] for n in doc["notices"]}
    prepared = client.get(card["files"]["pdbqt"])
    assert prepared.status_code == 200 and prepared.text.count("\n") == card["atoms"] and prepared.headers["x-ligandry-sha256"] == card["sha256"]
    assert "attachment" in prepared.headers["content-disposition"]
    # prepared and current: no second job (200 with the document); force makes a new one
    again = client.post(f"/api/receptors/{tid}/prepare")
    assert again.status_code == 200 and again.json()["prepared"]["sha256"] == card["sha256"]
    assert documented(again, "POST", "/api/receptors/{target_id}/prepare").prepared.sha256 == card["sha256"]    # the other documented answer: a ReceptorDoc
    waited = client.post(f"/api/receptors/{tid}/prepare?wait=1", json={"force": True})
    assert waited.status_code == 200 and documented(waited, "POST", "/api/receptors/{target_id}/prepare").prepared_state.state == "done"
    forced = client.post(f"/api/receptors/{tid}/prepare", json={"force": True})
    assert forced.status_code == 202
    wait_job(client, forced.json())
    # changing a choice makes the prepared protein stale and never changes it silently
    doc = client.patch(f"/api/receptors/{tid}", json={"waters": "keep"}).json()
    assert doc["prepared"] is None and doc["prepared_state"]["state"] == "stale"
    # ... and preparing again is a job, not a 200
    assert client.post(f"/api/receptors/{tid}/prepare").status_code == 202


def test_prepare_without_the_tool_environment_is_a_503_with_the_install_fix(client):
    doc = upload(client, TR).json()
    r = client.post(f"/api/receptors/{doc['id']}/prepare")
    assert r.status_code == 503 and r.json()["code"] == "E_WORKER_UNAVAILABLE"
    assert documented(r, "POST", "/api/receptors/{target_id}/prepare").error.code == "E_WORKER_UNAVAILABLE"
    assert [f["component"] for f in r.json()["fixes"]] == ["rdkit-meeko"]


def test_keep_both_chains_default_and_chain_validation(client):
    doc = upload(client, TR).json()
    tid = doc["id"]
    r = client.patch(f"/api/receptors/{tid}", json={"chains": ["Z"]})
    assert r.status_code == 422 and r.json()["code"] == "T-CHAIN-UNKNOWN"
    r = client.patch(f"/api/receptors/{tid}", json={"chains": []})
    assert r.status_code == 422 and r.json()["code"] == "T-CHAINS-NONE"
    doc = client.patch(f"/api/receptors/{tid}", json={"chains": ["A"], "name": "TR chain A"}).json()
    assert doc["choices"]["chains"] == ["A"] and doc["name"] == "TR chain A" and [c["keep"] for c in doc["chains"]] == [True, False]
    pdb = client.get(f"/api/receptors/{tid}/structure").text
    assert not any(l[21] == "B" for l in pdb.splitlines() if l.startswith("ATOM"))
    assert client.get(f"/api/receptors/{tid}/structure?view=original").text == TR.read_text()
    assert client.get(f"/api/receptors/{tid}/structure?view=cleaned&format=pdbqt").status_code == 422


def test_histidine_override_rewrites_ring_hydrogens(tmp_path):
    pdb = tmp_path / "tr.pdb"
    pdb.write_text(TR.read_text())
    applied = targets.apply_histidine_states(pdb, {"A:461": "HIE", "A:40": "HIP"})
    assert applied == {"A:461": "HIE", "A:40": "HIP"}
    lines = [l for l in pdb.read_text().splitlines() if l.startswith("ATOM")]
    his461 = {l[12:16].strip(): l for l in lines if l[21] == "A" and int(l[22:26]) == 461}
    assert "HD1" not in his461 and "HE2" in his461 and his461["HE2"][17:20] == "HIS"
    import math
    n = [float(his461["NE2"][30 + 8 * i:38 + 8 * i]) for i in range(3)]
    h = [float(his461["HE2"][30 + 8 * i:38 + 8 * i]) for i in range(3)]
    assert math.dist(n, h) == pytest.approx(1.01, abs=0.01)
    his40 = {l[12:16].strip() for l in lines if l[21] == "A" and int(l[22:26]) == 40}
    assert {"HD1", "HE2"} <= his40
    assert [int(l[6:11]) for l in lines] == list(range(1, len(lines) + 1))                   # renumbered


def test_prepare_with_histidine_choice_records_it(client, home):
    standin_prefix(home)
    doc = upload(client, TR).json()
    r = client.patch(f"/api/receptors/{doc['id']}", json={"histidines": {"A:461": "HIE", "Z:1": "HID"}})
    assert r.status_code == 422 and r.json()["code"] == "T-HIS-UNKNOWN"
    doc = client.patch(f"/api/receptors/{doc['id']}", json={"histidines": {"A:461": "HIE"}}).json()
    assert [h for h in doc["histidines"] if h["id"] == "A:461"][0]["choice"] == "HIE"
    r = client.post(f"/api/receptors/{doc['id']}/prepare?wait=1")
    assert r.status_code == 200, r.text
    card = r.json()["prepared"]
    assert card["histidines_applied"] == {"A:461": "HIE"} and card["hydrogens"] == "kept" and card["ph"] is None
    assert card["text"].endswith("kept your hydrogens; set 1 histidine form as you chose. Prepared protein sha256 " + card["sha256"][:8] + "...")
    assert card["tool_versions"] == {"pdb2pqr": None, "propka": None, "meeko": None}        # stand-ins have no versions


def test_failure_codes_on_upload(client):
    """A file that cannot be a target is refused with its T-* code and nothing is stored (5.1)."""
    cases = {
        "T-EMPTY": (422, b"REMARK nothing here\n"),
        "T-NOT-PROTEIN": (422, b"".join(f"HETATM{i:5d}  C{i:<2d} LIG A 900      {i * 1.5:8.3f}{0.0:8.3f}{0.0:8.3f}  1.00  0.00           C\n".encode()
                                        for i in range(1, 15))),
        "T-CA-ONLY": (422, "".join(l + "\n" for l in FRAGMENT.read_text().splitlines() if l[12:16].strip() == "CA").encode()),
        "T-NO-PROTEIN": (422, b"".join(f"ATOM  {i:5d}  P    DA A{i:4d}      {i * 3.4:8.3f}{0.0:8.3f}{0.0:8.3f}  1.00  0.00           P\n".encode()
                                       for i in range(1, 9))),
        "T-UNREADABLE": (415, b"ATOM      1  N   MET A   1      abc\n"),
    }
    for code, (status, data) in cases.items():
        r = client.post("/api/receptors", files={"file": ("x.pdb", data)})
        assert r.status_code == status, (code, r.text)
        err = r.json()
        assert err["code"] == code and err["error"]["code"] == code and err["effect"] == "Nothing was stored.", err
    assert client.get("/api/receptors").json()["total"] == 0
    r = client.post("/api/receptors", files={"file": ("x.pdb", cases["T-NO-PROTEIN"][1])}).json()
    assert r["title"] == "No protein found in this file: it contains 1 DNA or RNA chain and 0 other groups. Ligandry docks into proteins."
    r = client.post("/api/receptors", files={"file": ("x.pdb", cases["T-NOT-PROTEIN"][1])}).json()
    assert r["title"] == "This file looks like a small molecule, not a protein. Add it in the Molecules step."
    assert [(f["kind"], f["to"]) for f in r["fixes"]] == [("navigate", "molecules")]
    r = client.post("/api/receptors", files={"file": ("bad.pdb", cases["T-UNREADABLE"][1])}).json()
    assert r["title"].startswith("That file is not a protein structure we can read: line 1:") and r["cause"].startswith("line 1:")
    too_big = client.post("/api/receptors", files={"file": ("big.pdb", b"A" * (targets.MAX_UPLOAD_BYTES + 1))})
    assert too_big.status_code == 413 and too_big.json()["code"] == "T-TOO-BIG"
    assert client.post("/api/receptors", json={"pdb_id": "zz"}).status_code == 422
    assert client.get("/api/receptors/0123456789ab").status_code == 404
    assert client.get("/api/receptors/0123456789ab").json()["code"] == "E_NOT_FOUND"
    assert client.get("/api/receptors/not-an-id").status_code == 404


def test_gzipped_pdb_and_pdbqt_uploads(client):
    r = client.post("/api/receptors", files={"file": ("frag.pdb.gz", gzip.compress(FRAGMENT.read_bytes()))})
    assert r.status_code == 201 and r.json()["gzipped"] is True and r.json()["atoms"] == 81
    r = client.post("/api/receptors", files={"file": ("frag.pdbqt", (DATA / "receptor_fragment.pdbqt").read_bytes())})
    doc = r.json()
    assert doc["format"] == "pdbqt" and doc["choices"]["as_is"] is True and doc["ph_used"] is False
    assert "T-PDBQT-AS-IS" in {n["code"] for n in doc["notices"]} and doc["hydrogens"] > 0
    assert [c["id"] for c in doc["chains"]] == ["A"] and doc["hetero"] == []                     # NA/OA types are not sodium or unknown


def test_fetch_by_pdb_id_uses_rcsb_or_says_offline(client, monkeypatch):
    calls = []

    class Resp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def fake_open(url, timeout=0):
        calls.append(url)
        return Resp(FRAGMENT.read_bytes())

    monkeypatch.setattr("ligandry.api.receptors.urllib.request.urlopen", fake_open)
    r = client.post("/api/receptors", json={"pdb_id": "1bzl"})
    assert r.status_code == 201 and calls == ["https://files.rcsb.org/download/1bzl.pdb"]
    assert r.json()["source"] == {"kind": "pdb_fetch", "filename": None, "pdb_id": "1BZL", "sample_id": None} and r.json()["name"] == "1BZL"

    calls.clear()
    r_af = client.post("/api/receptors", json={"pdb_id": "P28593"})
    assert r_af.status_code == 201 and calls == ["https://alphafold.ebi.ac.uk/files/AF-P28593-F1-model_v4.pdb"]
    assert r_af.json()["source"] == {"kind": "pdb_fetch", "filename": None, "pdb_id": "AF-P28593-F1", "sample_id": None}

    def offline(url, timeout=0):
        raise urllib.error.URLError("no network")

    monkeypatch.setattr("ligandry.api.receptors.urllib.request.urlopen", offline)
    r = client.post("/api/receptors", json={"pdb_id": "1bzl"})
    assert r.status_code == 409 and r.json()["code"] == "E_OFFLINE"
    assert r.json()["title"] == "Needs the internet. The PDB could not be reached."
    assert [f["label"] for f in r.json()["fixes"]] == ["Upload the file instead"]

    def missing(url, timeout=0):
        raise urllib.error.HTTPError(url, 404, "nf", {}, None)

    monkeypatch.setattr("ligandry.api.receptors.urllib.request.urlopen", missing)
    r = client.post("/api/receptors", json={"pdb_id": "9zzz"})
    assert r.status_code == 404 and r.json()["code"] == "E_NOT_FOUND"


# ---- boxes --------------------------------------------------------------------------------------------------
def levels(chk):
    return {c["code"]: c["level"] for c in chk["checks"]}


def test_thesis_box_check_and_cost_are_measured_on_tr(client):
    tid = upload(client, TR).json()["id"]
    r = client.post(f"/api/receptors/{tid}/box/check", json={"box": {"center": THESIS_CENTRE, "size": THESIS_SIZE},
                                                             "engines": ["autodock-gpu", "gnina", "vina-gpu", "boltz2", "dynamicbind"]})
    assert r.status_code == 200, r.text
    chk = r.json()
    box = chk["box"]
    assert box["intervals"] == [80, 70, 70] and box["points"] == [81, 71, 71] and box["size_snapped"] == [30.0, 26.25, 26.25]
    assert box["size"] == THESIS_SIZE and box["center"] == THESIS_CENTRE and box["spacing"] == 0.375 and box["source"]["way"] == "coordinates"
    assert box["volume_A3"] == pytest.approx(30.0 * 26.25 * 26.25, abs=0.1) and box["snapped_notes"] == []
    assert chk["readout"] == "80 x 70 x 70 intervals = 81 x 71 x 71 grid points" and chk["valid"] is True
    cost = chk["cost"]
    assert cost["evidence"] == "measured_here" and cost["grid_points"] == 408321 and cost["maps"] == 10 and cost["maps_mb"] == 36.0
    assert cost["maps_bytes"] == 36_000_000 and cost["autogrid_seconds"] == {"low": 9.0, "high": 9.0} and cost["receptor_atoms"] == 7474
    assert cost["cached"] is False and "Measured on this protein" in cost["basis"]
    assert chk["blocked_engines"] == [] and {k: v["status"] for k, v in chk["per_engine"].items()} == {
        "autodock-gpu": "ok", "gnina": "ok", "vina-gpu": "ok", "boltz2": "ignores_box", "dynamicbind": "ignores_box"}
    assert chk["buried_fraction"] > 0.5 and chk["residues_inside"]["count"] > 50 and chk["residues_inside"]["truncated"] is False
    assert levels(chk) == {"BOX-BURIED": "ok", "ADG-BOX-SMALL": "info"}
    assert {c["code"]: c["severity"] for c in chk["checks"]} == {"BOX-BURIED": "info", "ADG-BOX-SMALL": "info"}
    assert all(c["id"] and c["code"] and c["title"] == c["text"] for c in chk["checks"])
    assert "A:HIS461" in chk["histidines_inside"]
    adg = chk["per_engine"]["autodock-gpu"]
    assert adg["limit"]["source"] == "table" and adg["limit"]["max_points"] and adg["limit"]["max_edge_A"] == pytest.approx((adg["limit"]["max_points"] - 1) * 0.375)
    assert adg["limit"]["evidence"] in ("estimate", "unverified", "engine_docs", "measured_here") and adg["limits"]["source"] == "table"
    # the legacy flat body still works
    flat = client.post(f"/api/receptors/{tid}/box/check", json={"center": THESIS_CENTRE, "size": THESIS_SIZE}).json()
    assert flat["box"]["points"] == [81, 71, 71]


def test_big_box_blocks_autodock_gpu_before_any_map_is_built(client):
    tid = upload(client, TR).json()["id"]
    chk = client.post(f"/api/receptors/{tid}/box/check", json={"box": {"center": THESIS_CENTRE, "size": [96, 96, 96]},
                                                               "engines": ["autodock-gpu", "gnina", "vina-gpu"]}).json()
    by = {c["code"]: c for c in chk["checks"]}
    adg_max = chk["per_engine"]["autodock-gpu"]["limit"]["max_points"]
    assert by["ADG-BOX-MAX"]["level"] == "block" and by["ADG-BOX-MAX"]["severity"] == "blocker" and by["ADG-BOX-MAX"]["engine"] == "autodock-gpu"
    assert by["ADG-BOX-MAX"]["subject"] == {"kind": "engine", "id": "autodock-gpu"} and by["ADG-BOX-MAX"]["id"] == "ADG-BOX-MAX:autodock-gpu"
    assert by["ADG-BOX-MAX"]["title"] == (f"This box is 96.0 Å wide. AutoDock-GPU supports at most {adg_max} grid points per side, which is "
                                          f"{(adg_max - 1) * 0.375:.2f} Å at 0.375 Å spacing. Make the box smaller or the spacing coarser.")
    assert by["ADG-BOX-MAX"]["values"]["max_grid_points_per_axis"] == adg_max and by["ADG-BOX-MAX"]["values"]["edge"] == 96.0
    assert by["ADG-BOX-BIG"]["level"] == "warn" and by["VG-BOX"]["level"] == "block" and by["VG-BOX"]["evidence"] == "unverified"
    assert chk["blocked_engines"] == ["autodock-gpu", "vina-gpu"] and chk["per_engine"]["gnina"]["status"] == "ok"
    assert chk["per_engine"]["autodock-gpu"]["notice_ids"] == ["ADG-BOX-MAX:autodock-gpu", "ADG-BOX-BIG:autodock-gpu"]
    assert chk["cost"]["evidence"] == "estimate" and chk["box"]["points"] == [adg_max + 2] * 3
    assert chk["cost"]["autogrid_seconds"]["low"] < chk["cost"]["autogrid_seconds"]["high"]
    coarse = client.post(f"/api/receptors/{tid}/box/check", json={"box": {"center": THESIS_CENTRE, "size": [96, 96, 96]}, "spacing": 0.5,
                                                                  "engines": ["autodock-gpu"]}).json()
    assert "ADG-BOX-MAX" not in levels(coarse) and coarse["box"]["points"] == [193, 193, 193]
    spacing = client.post(f"/api/receptors/{tid}/box/check", json={"box": {"center": THESIS_CENTRE, "size": THESIS_SIZE}, "spacing": 1.5,
                                                                   "engines": ["autodock-gpu"]}).json()
    assert levels(spacing)["ADG-SPACING"] == "block" and spacing["blocked_engines"] == ["autodock-gpu"]
    warn = client.post(f"/api/receptors/{tid}/box/check", json={"box": {"center": THESIS_CENTRE, "size": [30.2, 26.25, 26.25]}, "spacing": 0.6,
                                                                "engines": ["autodock-gpu"]}).json()
    assert levels(warn)["ADG-SPACING"] == "warn"
    assert warn["box"]["snapped_notes"][0] == "Snapped from 30.2 to 30.0 Å: sizes are multiples of 2 spacings." and warn["box"]["size_snapped"][0] == 30.0
    assert len(warn["box"]["snapped_notes"]) == 3 and warn["box"]["size_snapped"] == [30.0, 26.4, 26.4]   # every snap is reported, none is silent
    far = client.post(f"/api/receptors/{tid}/box/check", json={"box": {"center": [300, 300, 300], "size": [20, 20, 20]}}).json()
    assert levels(far).items() >= {"BOX-BURIED": "warn", "BOX-CENTRE": "warn"}.items()
    small = client.post(f"/api/receptors/{tid}/box/check", json={"box": {"center": THESIS_CENTRE, "size": [20, 20, 20]}, "longest_molecule_angstrom": 18})
    assert levels(small.json())["ADG-BOX-SMALL"] == "warn"
    invalid = client.post(f"/api/receptors/{tid}/box/check", json={"box": {"center": THESIS_CENTRE, "size": [4, 20, 20]}}).json()
    assert invalid["valid"] is False and {c["code"] for c in invalid["checks"]} >= {"BOX-SIZE"}
    refused = client.post(f"/api/receptors/{tid}/box/check", json={"box": {"center": THESIS_CENTRE, "size": [-5, 0, 1e6]}})
    assert refused.status_code == 422 and refused.json()["code"] == "BOX-SIZE" and len(refused.json()["fields"]) == 2


def test_box_suggestions_for_each_way(client):
    tid = upload(client, TR).json()["id"]
    r = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "residues", "residues": ["A:461", "B:466"]})
    assert r.status_code == 200, r.text
    s = r.json()
    assert s["selection"] == ["A:HIS461", "B:GLU466"] and s["selection_atoms"] == 19 and s["box"]["padding"] == 4.0
    assert s["rationale"] == "Around 2 residues you chose, plus 4 Å." and s["check"]["picked_inside_fraction"] == 1.0
    assert s["box"]["source"] == {"way": "residues", "detail": "around 2 residues"} and s["mode"] == "residues" and s["reference"] is None
    assert levels(s["check"])["BOX-PICK-IN"] == "ok" and s["residues_inside"]["count"] >= 2
    assert client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "residues", "residues": "A:461, B:466"}).json()["selection"] == s["selection"]
    r = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "residues", "residues": ["A:4x61"]})
    assert r.status_code == 422 and r.json()["code"] == "BOX-PICK-TEXT"
    r = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "ligand", "hetero_key": "FAD"})
    assert r.status_code == 422 and r.json()["code"] == "BOX-GROUP" and "No group named FAD" in r.json()["title"]
    blind = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "blind", "engines": ["autodock-gpu", "gnina"]}).json()
    assert blind["box"]["size_snapped"] == [86.25, 90.75, 120.0] and "Do not rank them together" in blind["rationale"]
    assert blind["check"]["blocked_engines"] == ["autodock-gpu"] and blind["box"]["source"]["way"] == "blind"
    # a reference molecule file: uploaded once, used by id (5.6)
    sdf = ("ref\n  tool\n\n  2  1  0  0  0  0  0  0  0  0999 V2000\n"
           f"{58.0:10.4f}{58.0:10.4f}{49.0:10.4f} C   0  0  0  0  0  0  0  0  0  0  0  0\n"
           f"{62.0:10.4f}{60.0:10.4f}{51.0:10.4f} N   0  0  0  0  0  0  0  0  0  0  0  0\n  1  2  1  0\nM  END\n$$$$\n")
    up = client.post(f"/api/receptors/{tid}/reference", files={"file": ("ref.sdf", sdf.encode())})
    assert up.status_code == 201, up.text
    ref_doc = up.json()
    assert ref_doc["atoms"] == 2 and ref_doc["extent"] == [4.0, 2.0, 2.0] and ref_doc["centroid"] == [60.0, 59.0, 50.0] and ref_doc["format"] == "sdf"
    ref = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "reference_file", "reference_file_id": ref_doc["reference_file_id"]}).json()
    assert ref["box"]["center"] == [60.0, 59.0, 50.0] and ref["box"]["size_snapped"] == [12.0, 10.5, 10.5] and ref["check"]["reference_inside_fraction"] == 1.0
    assert ref["reference"] == {"kind": "sdf", "atoms": 2, "extent": [4.0, 2.0, 2.0], "reference_file_id": ref_doc["reference_file_id"]}
    assert [x["reference_file_id"] for x in client.get(f"/api/receptors/{tid}").json()["references"]] == [ref_doc["reference_file_id"]]
    assert client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "reference_file", "reference_file_id": "ref_nope"}).status_code == 422
    assert client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "reference_file"}).json()["code"] == "BOX-REF-EMPTY"
    assert client.post(f"/api/receptors/{tid}/reference", files={"file": ("junk.sdf", b"not a molecule")}).status_code == 415
    chk = client.post(f"/api/receptors/{tid}/box/check", json={"box": {"center": [40, 40, 40], "size": [10, 10, 10]},
                                                               "reference_file_id": ref_doc["reference_file_id"]}).json()
    assert levels(chk)["BOX-REF-IN"] == "warn"
    # around a molecule in the structure (the synthetic FAD), by hetero key
    cid = upload(client, COFACTOR).json()["id"]
    fad = client.post(f"/api/receptors/{cid}/box/suggest", json={"mode": "ligand", "hetero_key": "FAD", "padding": 2}).json()
    assert fad["rationale"] == "Around FAD: its extent plus 2 Å on every side." and fad["selection"] == ["A:FAD500"] and fad["selection_atoms"] == 15
    assert fad["check"]["picked_inside_fraction"] == 1.0 and fad["box"]["padding"] == 2.0
    assert client.post(f"/api/receptors/{cid}/box/suggest", json={"mode": "ligand", "hetero_key": "FAD:A:500"}).json()["selection"] == ["A:FAD500"]


def test_pocket_scan_is_a_job_labelled_not_verified_and_feeds_a_suggestion(client):
    tid = upload(client, TR).json()["id"]
    before = client.get(f"/api/receptors/{tid}/pockets").json()
    assert before["scanned"] is False and before["pockets"] == [] and before["at"] is None
    r = client.post(f"/api/receptors/{tid}/pockets", json={"max_pockets": 3})
    assert r.status_code == 202, r.text
    ref = r.json()
    assert documented(r, "POST", "/api/receptors/{target_id}/pockets").kind == "receptor.pockets"
    assert ref["kind"] == "receptor.pockets"
    job = wait_job(client, ref)
    assert job["status"] == "finished" and job["result_url"] == f"/api/receptors/{tid}/pockets"
    doc = client.get(f"/api/receptors/{tid}/pockets").json()
    assert doc["scanned"] is True and doc["evidence"] == "unverified" and len(doc["pockets"]) == 3 and doc["pockets"][0]["rank"] == 1
    assert all(p["verified"] is False and p["residues"] and p["id"].startswith("pocket_") and p["method"] == doc["method"] for p in doc["pockets"])
    assert all(p.get("profile") and p["profile"]["evidence"] == "unverified" and 0.0 <= p["profile"]["druggability_index"] <= 1.0 for p in doc["pockets"])
    assert doc["note"].startswith("Suggestions from a geometric scan. They are starting points") and doc["at"]
    second = doc["pockets"][1]
    s = client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "pocket", "pocket_id": second["id"]}).json()
    assert s["evidence"] == "unverified" and s["pocket"]["rank"] == 2 and s["mode"] == "pocket" and s["box"]["source"]["way"] == "pocket"
    assert client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "pocket", "pocket_id": "pocket_nope"}).status_code == 422
    assert client.post(f"/api/receptors/{tid}/box/suggest", json={"mode": "pocket", "pocket_rank": 99}).status_code == 422
    sync = client.post(f"/api/receptors/{tid}/pockets?wait=1")
    assert sync.status_code == 200 and len(sync.json()["pockets"]) == 5
    shown = documented(sync, "POST", "/api/receptors/{target_id}/pockets")                          # 200 PocketsDoc, the document GET answers too
    assert shown.scanned is True and shown.evidence == "unverified" and documented(client.get(f"/api/receptors/{tid}/pockets"), "GET", "/api/receptors/{target_id}/pockets").at == shown.at


def test_saved_pockets_and_redock_capability(client):
    tid = upload(client, TR).json()["id"]
    r = client.post(f"/api/receptors/{tid}/pockets/save", json={"name": "Thesis box", "box": {"center": THESIS_CENTRE, "size": THESIS_SIZE}})
    assert r.status_code == 201, r.text
    saved = r.json()
    assert saved["name"] == "Thesis box" and saved["box"]["size_snapped"] == THESIS_SIZE and saved["box"]["points"] == [81, 71, 71]
    assert saved["box"]["source"]["way"] == "coordinates" and saved["created_at"]
    dup = client.post(f"/api/receptors/{tid}/pockets/save", json={"name": "thesis box", "box": {"center": THESIS_CENTRE, "size": THESIS_SIZE}})
    assert dup.status_code == 422 and dup.json()["fields"][0]["loc"] == ["body", "name"]
    doc = client.get(f"/api/receptors/{tid}").json()
    assert [p["id"] for p in doc["pockets"]] == [saved["id"]]
    assert client.delete(f"/api/receptors/{tid}/pockets/{saved['id']}").json() == {"ok": True}
    assert client.delete(f"/api/receptors/{tid}/pockets/{saved['id']}").status_code == 404
    flags = client.get("/api/system").json()["features"]
    assert flags["receptor_upload"] and flags["box_suggest"] and flags["pocket_scan"] and flags["redock_check"] and not flags["receptor_flex"]


def test_redock_validates_reference_and_installed_engine(client, monkeypatch):
    from ligandry.engines import REGISTRY, EngineStatus
    tid = upload(client, TR).json()["id"]
    box = {"center": THESIS_CENTRE, "size": THESIS_SIZE}
    # Target with no reference ligand or hetero group returns 422 REDOCK-NO-REF when engine is available
    orig = REGISTRY["autodock-gpu"]
    monkeypatch.setattr(orig, "detect", lambda prefix: EngineStatus(True, executable=Path("/bin/true")))
    r422 = client.post(f"/api/receptors/{tid}/redock", json={"box": box})
    assert r422.status_code == 422 and r422.json()["code"] == "REDOCK-NO-REF"
    # Missing engine returns 409 NOT_INSTALLED
    monkeypatch.setattr(orig, "detect", lambda prefix: EngineStatus(False, executable=None))
    r409 = client.post(f"/api/receptors/{tid}/redock", json={"box": box})
    assert r409.status_code == 409 and r409.json()["code"] == "NOT_INSTALLED"


def test_redock_edge_cases_unknown_ref_multichain_metals_and_altloc_b(client, monkeypatch, tmp_path):
    from ligandry.api import receptors as rec_api
    from ligandry.engines import REGISTRY, EngineStatus

    orig = REGISTRY["autodock-gpu"]
    monkeypatch.setattr(orig, "detect", lambda prefix: EngineStatus(True, executable=Path("/bin/true")))
    box = {"center": [32.0, 10.0, 10.0], "size": [18.0, 18.0, 18.0]}

    # 1. Unknown reference_file_id returns 422 BOX-REF-UNKNOWN instead of 500
    tid_ref = upload(client, FRAGMENT).json()["id"]
    r_bad_ref = client.post(f"/api/receptors/{tid_ref}/redock", json={"reference_file_id": "ref_nonexistent", "box": box})
    assert r_bad_ref.status_code == 422 and r_bad_ref.json()["code"] == "BOX-REF-UNKNOWN"

    # 2. Multi-chain PDB with LIG in Chain A (x=12) and Chain B (x=32), additive GOL, and water HOH
    multi_pdb = (
        "ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00 20.00           N\n"
        "ATOM      2  CA  ALA A   1      11.000  10.000  10.000  1.00 20.00           C\n"
        "ATOM      3  C   ALA A   1      12.000  10.000  10.000  1.00 20.00           C\n"
        "ATOM      4  N   GLY B   2      30.000  10.000  10.000  1.00 20.00           N\n"
        "ATOM      5  CA  GLY B   2      31.000  10.000  10.000  1.00 20.00           C\n"
        "ATOM      6  C   GLY B   2      32.000  10.000  10.000  1.00 20.00           C\n"
        "HETATM    7  C1  LIG A 101      12.000  10.000  10.000  1.00 20.00           C\n"
        "HETATM    8  O1  LIG A 101      13.200  10.000  10.000  1.00 20.00           O\n"
        "HETATM    9  C1  LIG B 202      32.000  10.000  10.000  1.00 20.00           C\n"
        "HETATM   10  O1  LIG B 202      33.200  10.000  10.000  1.00 20.00           O\n"
        "HETATM   11  C1  GOL B 301      35.000  12.000  10.000  1.00 20.00           C\n"
        "HETATM   12  O1  GOL B 301      36.200  12.000  10.000  1.00 20.00           O\n"
        "HETATM   13  C1  GOL A 302      15.000  12.000  10.000  1.00 20.00           C\n"
        "HETATM   14  O1  GOL A 302      16.200  12.000  10.000  1.00 20.00           O\n"
        "HETATM   15 ZN    ZN A 401      11.500  11.500  10.000  1.00 20.00          ZN\n"
        "HETATM   16  O   HOH B 501      34.000  11.000  10.000  1.00 20.00           O\n"
        "HETATM   17  O   HOH A 502      14.000  11.000  10.000  1.00 20.00           O\n"
        "END\n"
    )
    up = client.post("/api/receptors", files={"file": ("multi.pdb", multi_pdb.encode())}).json()
    tid_m = up["id"]
    etag = up["etag"]

    # Keep only Chain B, remove GOL and waters -> hetero_key=None must pick LIG:B:202 (x=32) and strip Chain A, GOL, HOH
    patch_b = client.patch(
        f"/api/receptors/{tid_m}",
        headers={"If-Match": etag},
        json={"chains": ["B"], "additives": {"GOL": "remove"}, "waters": "remove", "hetero": {"LIG": "remove"}},
    )
    assert patch_b.status_code == 200
    patched = patch_b.json()
    assert patched["choices"]["chains"] == ["B"]
    doc_b = targets.load(tid_m)
    wdir_b = tmp_path / "redock_b"
    name_b, lig_b, _, rec_b, atoms_b, key_b, _ = rec_api._resolve_redock_inputs(doc_b, None, None, wdir_b)
    assert name_b == "LIG" and key_b == "LIG:B:202"
    assert atoms_b[0]["chain"] == "B" and atoms_b[0]["x"] == 32.0
    apo_b = rec_b.read_text()
    assert "GLY B" in apo_b and "ALA A" not in apo_b and "GOL" not in apo_b and "HOH" not in apo_b and "LIG" not in apo_b

    # Keep Chain A, keep GOL and waters -> explicit hetero_key="LIG:A:101" extracts Chain A (x=12) and retains GOL & HOH on Chain A without Chain B
    patch_a = client.patch(
        f"/api/receptors/{tid_m}",
        headers={"If-Match": patched["etag"]},
        json={"chains": ["A"], "additives": {"GOL": "keep"}, "waters": "keep", "hetero": {"LIG": "keep", "ZN": "keep"}},
    )
    assert patch_a.status_code == 200 and patch_a.json()["choices"]["chains"] == ["A"]
    doc_a = targets.load(tid_m)
    wdir_a = tmp_path / "redock_a"
    _, _, _, rec_a, atoms_a, key_a, _ = rec_api._resolve_redock_inputs(doc_a, "LIG:A:101", None, wdir_a)
    assert key_a == "LIG:A:101" and atoms_a[0]["chain"] == "A" and atoms_a[0]["x"] == 12.0
    apo_a = rec_a.read_text()
    assert "ALA A" in apo_a and "GLY B" not in apo_a and "LIG" not in apo_a and "GOL A" in apo_a and "HOH A" in apo_a and " ZN A" in apo_a

    # 3. Metal/ion/additive hetero_key is rejected with 422 REDOCK-NO-REF
    r_zn = client.post(f"/api/receptors/{tid_m}/redock", json={"hetero_key": "ZN", "box": box})
    assert r_zn.status_code == 422 and r_zn.json()["code"] == "REDOCK-NO-REF"
    r_gol = client.post(f"/api/receptors/{tid_m}/redock", json={"hetero_key": "GOL", "box": box})
    assert r_gol.status_code == 422 and r_gol.json()["code"] == "REDOCK-NO-REF"

    # 4. _extract_cognate_from_pdb falls back to non-'A' altloc (e.g. 'B') when no ' '/'A' exists
    altb_pdb = (
        "ATOM      1  CA  ALA A   1      10.000  10.000  10.000  1.00 20.00           C\n"
        "HETATM    2  C1 BLIG A 101      12.000  10.000  10.000  0.50 20.00           C\n"
        "HETATM    3  O1 BLIG A 101      13.200  10.000  10.000  0.50 20.00           O\n"
        "END\n"
    )
    lig_altb, apo_altb, atoms_altb = rec_api._extract_cognate_from_pdb(altb_pdb, "LIG", "A", 101)
    assert len(atoms_altb) == 2 and "BLIG A 101" in lig_altb and "LIG" not in apo_altb


def test_redock_runs_hidden_trust_check_and_evaluates_rmsd(client, monkeypatch, tmp_path):
    import sys
    from ligandry.engines import REGISTRY, Engine, EngineStatus, Result

    ref_sdf = (
        "ref_lig\n  test\n\n  3  2  0  0  0  0  0  0  0  0999 V2000\n"
        "   10.0000   10.0000   10.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n"
        "   11.5000   10.0000   10.0000 N   0  0  0  0  0  0  0  0  0  0  0  0\n"
        "   12.2000   11.2000   10.0000 O   0  0  0  0  0  0  0  0  0  0  0  0\n"
        "  1  2  1  0\n  2  3  1  0\nM  END\n$$$$\n"
    )
    tid = upload(client, FRAGMENT).json()["id"]
    ref = client.post(f"/api/receptors/{tid}/reference", files={"file": ("ref.sdf", ref_sdf.encode())}).json()

    shift = {"dx": 0.2}

    class FakeAutoDockRedock(Engine):
        id, name, component = "autodock-gpu", "AutoDock-GPU", "autodock-gpu"
        capabilities = frozenset()
        ligand_formats = ()
        receptor_format = "pdb"

        def detect(self, prefix):
            return EngineStatus(True, executable=Path(sys.executable))

        def schema(self):
            return {}

        def build_command(self, job, executable):
            pose = job.workdir / "pose.pdb"
            pose.write_text(
                f"ATOM      1  C1  LIG A   1    {10.0 + shift['dx']:8.3f}  10.000  10.000  1.00  0.00           C\n"
                f"ATOM      2  N1  LIG A   1    {11.5 + shift['dx']:8.3f}  10.000  10.000  1.00  0.00           N\n"
                f"ATOM      3  O1  LIG A   1    {12.2 + shift['dx']:8.3f}  11.200  10.000  1.00  0.00           O\nEND\n"
            )
            return [str(executable), "-c", "print('ok')"]

        def parse(self, job, stdout):
            return Result(job.ligand.name, self.id, score=-8.1, pose_path=job.workdir / "pose.pdb")

    monkeypatch.setitem(REGISTRY, "autodock-gpu", FakeAutoDockRedock())
    box = {"center": [11.0, 10.5, 10.0], "size": [18.0, 18.0, 18.0]}

    # Pass case (RMSD 0.2 A <= 2.0 A)
    res_job = client.post(f"/api/receptors/{tid}/redock", json={"reference_file_id": ref["reference_file_id"], "box": box})
    assert res_job.status_code == 202 and res_job.json()["kind"] == "receptor.redock"
    job = wait_job(client, res_job.json())
    assert job["status"] == "finished" and job["result_url"] == f"/api/receptors/{tid}/redock"
    redock_doc = client.get(job["result_url"]).json()
    assert redock_doc["pass"] is True and redock_doc["rmsd_A"]["value"] == 0.2 and redock_doc["threshold_A"]["value"] == 2.0
    assert redock_doc["engine"] == "autodock-gpu"
    # Hidden trust check run must not appear in GET /api/runs and must not block deleting the target
    assert all(r["id"] != redock_doc["run_id"] for r in client.get("/api/runs").json())

    # Fail case (RMSD 4.5 A > 2.0 A)
    shift["dx"] = 4.5
    res_job2 = client.post(f"/api/receptors/{tid}/redock", json={"reference_file_id": ref["reference_file_id"], "box": box})
    assert wait_job(client, res_job2.json())["status"] == "finished"
    redock_fail = client.get(f"/api/receptors/{tid}/redock").json()
    assert redock_fail["pass"] is False and redock_fail["rmsd_A"]["value"] == 4.5
    assert client.delete(f"/api/receptors/{tid}").json()["ok"] is True


_MULTICHAIN_MMCIF = """data_multi
_entry.id multi
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_alt_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_entity_id
_atom_site.label_seq_id
_atom_site.PDBx_PDB_ins_code
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.occupancy
_atom_site.B_iso_or_equiv
_atom_site.auth_seq_id
_atom_site.auth_comp_id
_atom_site.auth_asym_id
_atom_site.auth_atom_id
_atom_site.pdbx_PDB_model_num
ATOM   1  N N   . ALA A 1 1 ? 10.000 10.000 10.000 1.00 20.00 1   ALA A N   1
ATOM   2  C CA  . ALA A 1 1 ? 11.000 10.000 10.000 1.00 20.00 1   ALA A CA  1
ATOM   3  C C   . ALA A 1 1 ? 12.000 10.000 10.000 1.00 20.00 1   ALA A C   1
ATOM   4  N N   . GLY B 2 1 ? 30.000 10.000 10.000 1.00 20.00 2   GLY B N   1
ATOM   5  C CA  . GLY B 2 1 ? 31.000 10.000 10.000 1.00 20.00 2   GLY B CA  1
ATOM   6  C C   . GLY B 2 1 ? 32.000 10.000 10.000 1.00 20.00 2   GLY B C   1
HETATM 7  C C1  . LIG C 3 . ? 12.000 10.000 10.000 1.00 20.00 101 LIG A C1  1
HETATM 8  N N1  . LIG C 3 . ? 13.500 10.000 10.000 1.00 20.00 101 LIG A N1  1
HETATM 9  O O1  . LIG C 3 . ? 14.200 11.200 10.000 1.00 20.00 101 LIG A O1  1
HETATM 10 C C1  . LIG D 4 . ? 32.000 10.000 10.000 1.00 20.00 202 LIG B C1  1
HETATM 11 N N1  . LIG D 4 . ? 33.500 10.000 10.000 1.00 20.00 202 LIG B N1  1
HETATM 12 O O1  . LIG D 4 . ? 34.200 11.200 10.000 1.00 20.00 202 LIG B O1  1
HETATM 13 C C1  . GOL E 5 . ? 35.000 12.000 10.000 1.00 20.00 301 GOL B C1  1
HETATM 14 O O1  . GOL E 5 . ? 36.200 12.000 10.000 1.00 20.00 301 GOL B O1  1
HETATM 15 ZN ZN . ZN  F 6 . ? 11.500 11.500 10.000 1.00 20.00 401 ZN  A ZN  1
HETATM 16 O O   . HOH G 7 . ? 34.000 11.000 10.000 1.00 20.00 501 HOH B O   1
"""


def test_redock_multichain_cif_and_cif_gz_with_real_worker(home, monkeypatch):
    """Multi-chain .cif and .cif.gz redocking delegates to the rdkit-meeko worker, extracts Chain B cognate ligand even
    when choices.hetero['LIG'] == 'remove', honours choices in receptor_apo.pdb, and leaves zero redock_tmp_* dirs."""
    import sys
    from ligandry.engines import REGISTRY, Engine, EngineStatus, Result

    real_tool("meeko-python")
    real = Path.home() / ".ligandry"
    home.mkdir(parents=True, exist_ok=True)
    for name in ("components", "envs", "bin"):
        if (real / name).exists():
            (home / name).symlink_to(real / name)
    c = session.make_client(app)

    seen_receptors = []

    class FakeAutoDockCifRedock(Engine):
        id, name, component = "autodock-gpu", "AutoDock-GPU", "autodock-gpu"
        capabilities = frozenset()
        ligand_formats = ()
        receptor_format = "pdb"

        def detect(self, prefix):
            return EngineStatus(True, executable=Path(sys.executable))

        def schema(self):
            return {}

        def build_command(self, job, executable):
            seen_receptors.append(Path(job.receptor).read_text())
            pose = job.workdir / "pose.pdb"
            pose.write_text(
                "ATOM      1  C1  LIG B 202      32.200  10.000  10.000  1.00  0.00           C\n"
                "ATOM      2  N1  LIG B 202      33.700  10.000  10.000  1.00  0.00           N\n"
                "ATOM      3  O1  LIG B 202      34.400  11.200  10.000  1.00  0.00           O\nEND\n"
            )
            return [str(executable), "-c", "print('ok')"]

        def parse(self, job, stdout):
            return Result(job.ligand.name, self.id, score=-8.5, pose_path=job.workdir / "pose.pdb")

    monkeypatch.setitem(REGISTRY, "autodock-gpu", FakeAutoDockCifRedock())
    box = {"center": [33.0, 10.5, 10.0], "size": [18.0, 18.0, 18.0]}

    for fname, payload in (
        ("multi.cif", _MULTICHAIN_MMCIF.encode()),
        ("multi.cif.gz", gzip.compress(_MULTICHAIN_MMCIF.encode())),
    ):
        seen_receptors.clear()
        up = c.post("/api/receptors", files={"file": (fname, payload)})
        assert up.status_code == 201, up.text
        doc = up.json()
        tid = doc["id"]
        patched = c.patch(
            f"/api/receptors/{tid}",
            headers={"If-Match": doc["etag"]},
            json={"chains": ["B"], "hetero": {"LIG": "remove"}, "additives": {"GOL": "remove"}, "waters": "remove"},
        )
        assert patched.status_code == 200, patched.text

        res = c.post(f"/api/receptors/{tid}/redock", json={"box": box})
        assert res.status_code == 202, res.text
        job = wait_job(c, res.json())
        assert job["status"] == "finished", job
        redock_doc = c.get(f"/api/receptors/{tid}/redock").json()
        assert redock_doc["pass"] is True
        assert redock_doc["rmsd_A"]["value"] == 0.2
        assert redock_doc["hetero_key"] == "LIG:B:202"
        assert len(seen_receptors) == 1
        apo = seen_receptors[0]
        assert "GLY B" in apo and "ALA A" not in apo and "LIG" not in apo and "GOL" not in apo and "HOH" not in apo and "ZN" not in apo
        assert list((targets.root() / tid).glob("redock_tmp_*")) == []

    # When choices keep LIG, GOL, and HOH on Chain B, receptor_apo.pdb honours GOL/HOH while still stripping LIG:B:202
    seen_receptors.clear()
    fresh_etag = c.get(f"/api/receptors/{tid}").json()["etag"]
    keep_patch = c.patch(
        f"/api/receptors/{tid}",
        headers={"If-Match": fresh_etag},
        json={"chains": ["B"], "hetero": {"LIG": "keep"}, "additives": {"GOL": "keep"}, "waters": "keep"},
    )
    assert keep_patch.status_code == 200, keep_patch.text
    res_keep = c.post(f"/api/receptors/{tid}/redock", json={"box": box})
    assert res_keep.status_code == 202, res_keep.text
    assert wait_job(c, res_keep.json())["status"] == "finished"
    apo_keep = seen_receptors[0]
    assert "GLY B" in apo_keep and "GOL B" in apo_keep and "HOH B" in apo_keep and "LIG" not in apo_keep and "ALA A" not in apo_keep
    assert list((targets.root() / tid).glob("redock_tmp_*")) == []


def test_redock_cif_worker_missing_or_failed_returns_422_and_cleans_up(client, monkeypatch):
    """On .cif targets, missing rdkit-meeko worker or worker failure returns 422 REDOCK-UNREADABLE (never 500) and cleans redock_tmp_*."""
    from ligandry.engines import REGISTRY, EngineStatus

    orig = REGISTRY["autodock-gpu"]
    monkeypatch.setattr(orig, "detect", lambda prefix: EngineStatus(True, executable=Path("/bin/true")))

    fake_analysis = {
        "models": 1, "model_used": 1,
        "chains": [
            {"id": "A", "kind": "peptide", "residues": 1, "sequence": "A", "first": 1, "last": 1, "atoms": 3,
             "heavy_atoms": 3, "ca_only": False, "hetero_groups": 1, "seqres_residues": None, "unmodelled": None},
            {"id": "B", "kind": "peptide", "residues": 1, "sequence": "G", "first": 2, "last": 2, "atoms": 3,
             "heavy_atoms": 3, "ca_only": False, "hetero_groups": 1, "seqres_residues": None, "unmodelled": None},
        ],
        "atoms": {"total": 12, "heavy": 12, "hydrogens": 0, "polymer": 6, "hetero": 6, "water": 0},
        "hydrogens": {"present": False, "count": 0, "fraction": 0.0, "rule": "at least 20 percent of the protein atoms"},
        "waters": {"count": 0, "resnames": []},
        "ions": [],
        "hetero_groups": [
            {"resname": "LIG", "chain": "B", "count": 1, "atoms": 3, "heavy_atoms_each": 3,
             "centroid": [33.0, 10.4, 10.0], "instances": [{"id": "LIG:B:202", "resseq": 202, "centroid": [33.0, 10.4, 10.0]}],
             "role": {"label": "unknown group", "kind": "unknown", "guess": True}, "additive": False},
        ],
        "altlocs": {"atoms": 0, "residues": 0, "labels": []},
        "gaps": [], "nonstandard_residues": [], "disulfides": [], "histidines": [], "residues": 2,
        "bounding_box": {"min": [10.0, 10.0, 10.0], "max": [34.2, 11.2, 10.0], "center": [22.1, 10.6, 10.0], "size": [24.2, 1.2, 0.0]},
        "center_of_mass": [22.1, 10.6, 10.0], "protein_chains": ["A", "B"], "ca_only": False, "additive_list": [],
        "atom_table": {"x": [30.0], "y": [10.0], "z": [10.0], "chain": ["B"], "resseq": [2], "icode": [""],
                       "resname": ["GLY"], "name": ["N"], "element": ["N"], "hetero": [False], "water": [False]},
    }

    def fake_analyse(original, prefix):
        data = dict(fake_analysis)
        (original.parent / "atoms.json").write_text(json.dumps(data.pop("atom_table")))
        return data, "worker"

    monkeypatch.setattr(targets, "analyse", fake_analyse)
    up = client.post("/api/receptors", files={"file": ("multi.cif", _MULTICHAIN_MMCIF.encode())})
    assert up.status_code == 201, up.text
    tid = up.json()["id"]
    box = {"center": [33.0, 10.5, 10.0], "size": [18.0, 18.0, 18.0]}

    # 1. Worker missing (worker_py is None) -> ra.Unreadable caught -> 422 REDOCK-UNREADABLE
    monkeypatch.setattr(targets, "_worker_python", lambda prefix: None)
    r_missing = client.post(f"/api/receptors/{tid}/redock", json={"box": box})
    assert r_missing.status_code == 422 and r_missing.json()["code"] == "REDOCK-UNREADABLE"
    assert list((targets.root() / tid).glob("redock_tmp_*")) == []

    # 2. Worker subprocess fails -> 422 REDOCK-UNREADABLE and no path leaked
    class FailedWorker:
        returncode = 1
        stdout = ""
        stderr = f"RuntimeError: failed reading {targets.root()}/{tid}/original.cif"

    monkeypatch.setattr(targets, "_worker_python", lambda prefix: Path("/usr/bin/true"))
    monkeypatch.setattr("ligandry.api.receptors.subprocess.run", lambda *a, **k: FailedWorker())
    r_failed = client.post(f"/api/receptors/{tid}/redock", json={"box": box})
    assert r_failed.status_code == 422 and r_failed.json()["code"] == "REDOCK-UNREADABLE"
    assert "<data>/targets" in r_failed.json()["cause"]
    assert str(targets.root()) not in r_failed.text
    assert list((targets.root() / tid).glob("redock_tmp_*")) == []

    # 3. Worker returns non-dict valid JSON stdout (e.g. [], null) -> 422 REDOCK-UNREADABLE (never 500 AttributeError)
    for bad_stdout in ("[]\n", "null\n"):
        class NonDictWorker:
            returncode = 0
            stdout = bad_stdout
            stderr = ""

        monkeypatch.setattr("ligandry.api.receptors.subprocess.run", lambda *a, **k: NonDictWorker())
        r_nondict = client.post(f"/api/receptors/{tid}/redock", json={"box": box})
        assert r_nondict.status_code == 422 and r_nondict.json()["code"] == "REDOCK-UNREADABLE"
        assert list((targets.root() / tid).glob("redock_tmp_*")) == []


_MSE_EMPTY_MMCIF = """data_mse_empty
_entry.id mse_empty
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_alt_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_entity_id
_atom_site.label_seq_id
_atom_site.PDBx_PDB_ins_code
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.occupancy
_atom_site.B_iso_or_equiv
_atom_site.auth_seq_id
_atom_site.auth_comp_id
_atom_site.auth_asym_id
_atom_site.auth_atom_id
_atom_site.pdbx_PDB_model_num
ATOM   1  N N   . ALA A 1 1 ? 10.000 10.000 10.000 1.00 20.00 1   ALA A N   1
ATOM   2  C CA  . ALA A 1 1 ? 11.000 10.000 10.000 1.00 20.00 1   ALA A CA  1
ATOM   3  C C   . ALA A 1 1 ? 12.000 10.000 10.000 1.00 20.00 1   ALA A C   1
HETATM 4  N N   . MSE B 2 1 ? 30.000 10.000 10.000 1.00 20.00 2   MSE B N   1
HETATM 5  C CA  . MSE B 2 1 ? 31.000 10.000 10.000 1.00 20.00 2   MSE B CA  1
HETATM 6  C C   . MSE B 2 1 ? 32.000 10.000 10.000 1.00 20.00 2   MSE B C   1
HETATM 7  C C1  . LIG C 3 . ? 32.000 10.000 10.000 1.00 20.00 202 LIG B C1  1
HETATM 8  N N1  . LIG C 3 . ? 33.500 10.000 10.000 1.00 20.00 202 LIG B N1  1
HETATM 9  O O1  . LIG C 3 . ? 34.200 11.200 10.000 1.00 20.00 202 LIG B O1  1
"""


def test_redock_and_cleaned_cif_when_choices_remove_all_atoms_returns_422_not_500(home, monkeypatch):
    """Unmocked .cif with chains=['B'], nonstandard={'MSE': 'remove'}, hetero={'LIG': 'remove'} returns 422 (not 500 KeyError)
    on both POST /redock and GET /structure?view=cleaned, and leaves zero redock_tmp_* directories."""
    from ligandry.engines import REGISTRY, EngineStatus

    real_tool("meeko-python")
    real = Path.home() / ".ligandry"
    home.mkdir(parents=True, exist_ok=True)
    for name in ("components", "envs", "bin"):
        if (real / name).exists():
            (home / name).symlink_to(real / name)
    c = session.make_client(app)

    orig = REGISTRY["autodock-gpu"]
    monkeypatch.setattr(orig, "detect", lambda prefix: EngineStatus(True, executable=Path("/bin/true")))

    up = c.post("/api/receptors", files={"file": ("mse_empty.cif", _MSE_EMPTY_MMCIF.encode())})
    assert up.status_code == 201, up.text
    doc = up.json()
    tid = doc["id"]
    patched = c.patch(
        f"/api/receptors/{tid}",
        headers={"If-Match": doc["etag"]},
        json={"chains": ["B"], "nonstandard": {"MSE": "remove"}, "hetero": {"LIG": "remove"}},
    )
    assert patched.status_code == 200, patched.text

    box = {"center": [33.0, 10.5, 10.0], "size": [18.0, 18.0, 18.0]}
    r_redock = c.post(f"/api/receptors/{tid}/redock", json={"box": box})
    assert r_redock.status_code == 422, r_redock.text
    assert r_redock.json()["code"] == "REDOCK-NO-REF"
    assert list((targets.root() / tid).glob("redock_tmp_*")) == []

    r_cleaned = c.get(f"/api/receptors/{tid}/structure", params={"view": "cleaned"})
    assert r_cleaned.status_code == 422, r_cleaned.text
    assert r_cleaned.json()["code"] == "T-EMPTY"


def test_delete_refuses_while_a_screen_references_the_target(client, home):
    from ligandry.runstore import RunStore
    tid = upload(client, FRAGMENT).json()["id"]
    other = upload(client, FRAGMENT).json()["id"]
    store = RunStore(Path(os.environ["LIGANDRY_DATA"]) / "ligandry.db")
    rid = store.create_run("my first screen", {"target_id": tid, "receptor": "x"})
    r = client.delete(f"/api/receptors/{tid}")
    assert r.status_code == 409
    err = r.json()
    assert err["code"] == "REFERENCED" and err["title"] == "This target is used by 1 screen: my first screen."
    assert err["current"] == {"used_by": [{"run_id": rid, "name": "my first screen"}]}
    assert client.get(f"/api/receptors/{tid}").json()["used_by"] == [{"run_id": rid, "name": "my first screen", "status": "queued"}]
    freed = client.delete(f"/api/receptors/{other}").json()
    assert freed["ok"] is True and freed["freed_bytes"] > FRAGMENT.stat().st_size
    assert client.get(f"/api/receptors/{other}").status_code == 404


# ---- the worker and the real tools (opt-in: LIGANDRY_TEST_REAL=1, tests/real_env.py) -----------------------------------------------
def real_tool(tool):
    real_env.require()
    try:
        return find_tool(Path.home() / ".ligandry", tool)
    except PrepError:
        pytest.skip(f"{tool} is not installed in ~/.ligandry")


def test_worker_env_and_in_process_analysis_agree(tmp_path):
    """The gemmi reader (worker env) and the pure-Python reader produce the same document for the fixtures."""
    import subprocess
    python = real_tool("meeko-python")
    for path in (TR, FRAGMENT, COFACTOR):
        proc = subprocess.run([str(python), str(targets.WORKER), "analyse", str(path)], capture_output=True, text=True, timeout=120)
        worker = json.loads(proc.stdout)["analysis"]
        assert worker == ra.analyse_file(path), path.name
    gz = tmp_path / "frag.pdb.gz"
    gz.write_bytes(gzip.compress(FRAGMENT.read_bytes()))
    proc = subprocess.run([str(python), str(targets.WORKER), "analyse", str(gz)], capture_output=True, text=True, timeout=120)
    assert json.loads(proc.stdout)["analysis"]["atoms"]["total"] == 81


def test_real_preparation_of_the_thesis_protein(tmp_path, monkeypatch):
    """Real Meeko on the 15,000-atom dimer (hydrogens present, so PDB2PQR is skipped); the time is measured here."""
    real_tool("mk_prepare_receptor"), real_tool("meeko-python")
    home = tmp_path / "home"
    home.mkdir()
    for name in ("components", "envs", "bin"):
        if (Path.home() / ".ligandry" / name).exists():
            (home / name).symlink_to(Path.home() / ".ligandry" / name)
    monkeypatch.setenv("LIGANDRY_HOME", str(home))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    client = session.make_client(app)
    doc = upload(client, TR).json()
    assert doc["analysis_backend"] == "worker"
    r = client.post(f"/api/receptors/{doc['id']}/prepare?wait=1")
    assert r.status_code == 200, r.text
    card = r.json()["prepared"]
    assert card["hydrogens"] == "kept" and card["atoms"] == 9138                                  # the thesis PDBQT atom count [N]
    assert {"HD", "C", "N", "OA", "SA", "A"} <= set(card["atom_types"]) and card["polar_hydrogens"] > 1000
    assert card["text"].startswith("What we changed: removed nothing; kept your hydrogens. Prepared protein sha256 ")
    assert card["tool_versions"]["meeko"]
    print(f"\nreal preparation of tr.pdb took {card['seconds']} s")
    cif = client.get(f"/api/receptors/{doc['id']}/structure?format=cif&view=cleaned")
    assert cif.status_code == 200 and cif.text.startswith("data_") and cif.headers["x-ligandry-view"] == "cleaned"


# ---- the structure is a documented file answer (UX_SPEC 11.1 rule 1; API_CONTRACT 5.4) ----------------------------------------------
def test_the_structure_is_a_documented_file_with_its_headers_and_refusals(client):
    route = operation("GET", "/api/receptors/{target_id}/structure")
    assert route.response_model is None and issubclass(route.response_class, Response) and not issubclass(route.response_class, JSONResponse)
    assert set(route.responses[200]["content"]) == {"chemical/x-pdb", "chemical/x-mmcif", "chemical/x-pdbqt"} and set(route.responses[200]["headers"]) >= {
        "X-Ligandry-Sha256", "X-Ligandry-View", "Content-Disposition"} and {404, 409} <= set(route.responses)
    tid = upload(client, FRAGMENT).json()["id"]
    r = client.get(f"/api/receptors/{tid}/structure")
    file_answer(r, "GET", "/api/receptors/{target_id}/structure")
    assert r.status_code == 200 and r.headers["content-type"].startswith("chemical/x-pdb") and r.headers["x-ligandry-view"] == "cleaned"
    assert hashlib.sha256(r.content).hexdigest() == r.headers["x-ligandry-sha256"] and "content-disposition" not in r.headers
    r = client.get(f"/api/receptors/{tid}/structure", params={"view": "original", "download": 1})
    file_answer(r, "GET", "/api/receptors/{target_id}/structure")
    assert r.headers["content-disposition"] == 'attachment; filename="receptor_fragment.pdb.original.pdb"' and r.headers["x-ligandry-view"] == "original"
    assert r.content == FRAGMENT.read_bytes()
    r = client.get(f"/api/receptors/{tid}/structure", params={"which": "original"})                    # the legacy alias of `view`
    assert r.status_code == 200 and r.headers["x-ligandry-view"] == "original"
    # the refusals are the one error object, documented
    r = client.get(f"/api/receptors/{tid}/structure", params={"view": "prepared"})
    assert r.status_code == 409 and documented(r, "GET", "/api/receptors/{target_id}/structure").error.code == "NOT_PREPARED"
    assert r.json()["fixes"][0]["id"] == "prepare"
    r = client.get(f"/api/receptors/{tid}/structure", params={"format": "pdbqt"})
    assert r.status_code == 422 and documented(r, "GET", "/api/receptors/{target_id}/structure").error.code == "E_VALIDATION"
    r = client.get(f"/api/receptors/{tid}/structure", params={"format": "cif"})                        # needs the rdkit-meeko worker, absent here
    assert r.status_code == 503 and documented(r, "GET", "/api/receptors/{target_id}/structure").error.code == "E_WORKER_UNAVAILABLE"
    r = client.get("/api/receptors/000000000000/structure")
    assert r.status_code == 404 and documented(r, "GET", "/api/receptors/{target_id}/structure").error.code == "E_NOT_FOUND"
    assert client.get(f"/api/receptors/{tid}/structure", params={"view": "nope"}).status_code == 422


def test_mmcif_is_made_from_what_has_residues_and_a_failing_conversion_leaks_no_path(client, home, tmp_path, monkeypatch):
    """`view=prepared&format=cif` converts the prepared PDB (it used to hand the PDBQT to gemmi and answer 500); a PDBQT has
    no residues, so asking for mmCIF of one is a 422; a conversion that fails answers with the tool's words minus our folders."""
    pdbqt = upload(client, DATA / "receptor_fragment.pdbqt").json()
    r = client.get(f"/api/receptors/{pdbqt['id']}/structure", params={"view": "original", "format": "cif"})
    assert r.status_code == 422 and documented(r, "GET", "/api/receptors/{target_id}/structure").error.code == "E_VALIDATION"
    assert "PDBQT" in r.json()["title"] and str(tmp_path) not in r.text
    standin_prefix(home)
    tid = upload(client, FRAGMENT).json()["id"]
    assert client.post(f"/api/receptors/{tid}/prepare?wait=1").status_code == 200
    r = client.get(f"/api/receptors/{tid}/structure", params={"view": "prepared", "format": "cif"})              # no worker python here
    assert r.status_code == 503 and r.json()["code"] == "E_WORKER_UNAVAILABLE" and r.json()["fixes"][0]["component"] == "rdkit-meeko"

    class Failed:
        returncode, stdout = 1, ""
        stderr = f"Traceback ...\nRuntimeError: Unknown format of {targets.root()}/{tid}/prepared/x.pdb and {home}/envs and {Path.home()}/secret\n"

    monkeypatch.setattr(targets, "_worker_python", lambda prefix: Path("/usr/bin/true"))
    monkeypatch.setattr("ligandry.api.receptors.subprocess.run", lambda *a, **k: Failed())
    r = client.get(f"/api/receptors/{tid}/structure", params={"view": "prepared", "format": "cif"})
    assert r.status_code == 500 and r.json()["code"] == "E_INTERNAL" and r.json()["title"] == "Converting the structure failed."
    assert "<data>/targets/" in r.json()["raw"] and "<prefix>/envs" in r.json()["raw"] and "~/secret" in r.json()["raw"]
    assert str(tmp_path) not in r.text and str(Path.home()) not in r.text                                       # the tool's words, minus every folder

    # A long installation path can straddle the start of the returned tail.
    # The suffix alone no longer matches a root, so scrub before truncation.
    private_home = tmp_path.joinpath(*(["private-home-directory"] * 21))
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: private_home))
    Failed.stderr = "x" * 500 + f"\nFailed at {private_home}/secret"
    r = client.get(f"/api/receptors/{tid}/structure", params={"view": "prepared", "format": "cif"})
    assert r.status_code == 500 and len(r.json()["raw"]) <= 300
    assert "private-home-directory" not in r.text and r.json()["raw"].endswith("Failed at ~/secret")
    failure = targets._clean_failure("", None, Failed.stderr, None, "Failed")
    assert len(failure.cause) <= 400 and failure.cause.endswith("Failed at ~/secret")


def test_the_prepared_structure_converts_to_mmcif_with_the_real_worker(home):
    """The documented `chemical/x-mmcif` answer for every view, made by the real gemmi worker of ~/.ligandry (read-only; only with `LIGANDRY_TEST_REAL=1`)."""
    real_env.require()
    real = Path.home() / ".ligandry"
    try:
        for tool in ("meeko-python", "mk_prepare_receptor", "pdb2pqr"):
            find_tool(real, tool)
    except PrepError as exc:
        pytest.skip(str(exc))
    home.mkdir(parents=True, exist_ok=True)
    for name in ("components", "envs", "bin"):
        if (real / name).exists():
            (home / name).symlink_to(real / name)
    c = session.make_client(app)
    tid = upload(c, FRAGMENT).json()["id"]
    assert c.post(f"/api/receptors/{tid}/prepare?wait=1").status_code == 200
    for view in ("original", "cleaned", "prepared"):
        r = c.get(f"/api/receptors/{tid}/structure", params={"view": view, "format": "cif"})
        assert r.status_code == 200 and r.headers["content-type"].startswith("chemical/x-mmcif") and r.headers["x-ligandry-view"] == view, view
        assert r.text.startswith("data_") and "_atom_site.Cartn_x" in r.text and str(home) not in r.text
        file_answer(r, "GET", "/api/receptors/{target_id}/structure")
    assert c.get(f"/api/receptors/{tid}/structure", params={"view": "prepared", "format": "pdbqt"}).headers["content-type"].startswith("chemical/x-pdbqt")


def test_cross_chain_cleanup_strips_deselected_ions_and_histidines_and_populates_propka(client, home, tmp_path):
    bin_dir = standin_prefix(home) / "envs" / "rdkit-meeko" / "bin"
    (bin_dir / "pdb2pqr").write_text("""#!/usr/bin/env python3
import sys
args = sys.argv[1:]
assert '--drop-water' not in args
out = args[args.index('--pdb-output') + 1]
src = args[-2]
lines = [l for l in open(src).read().splitlines() if l.startswith(('ATOM', 'HETATM'))]
extra = []
for l in lines:
    if l[17:20].strip() == 'HOH':
        extra.append('HETATM    0  OW  WAT ' + l[21:27] + l[27:54] + '  1.00  0.00           O')
        extra.append('HETATM    0  HW  WAT ' + l[21:27] + l[27:54] + '  1.00  0.00           H')
        extra.append('HETATM    0  HW  WAT ' + l[21:27] + l[27:54] + '  1.00  0.00           H')
        continue
    if l[17:20].strip() == 'HIS':
        l = l[:17] + 'HID' + l[20:]
        extra.append(l)
        if l[12:16].strip() == 'ND1':
            extra.append('ATOM      0  HD1 HID ' + l[21:27] + l[27:54] + '  1.00  0.00           H')
        continue
    extra.append(l)
    extra.append('ATOM      0  H   ' + l[17:30] + l[30:54] + '  1.00  0.00           H')
open(out, 'w').write('\\n'.join(extra) + '\\nEND\\n')
open(args[-1], 'w').write('')
""")
    pdb = tmp_path / "multichain.pdb"
    pdb.write_text(
        "ATOM      1  N   HIS A  10       0.000   0.000   0.000  1.00 20.00           N\n"
        "ATOM      2  CA  HIS A  10       1.400   0.000   0.000  1.00 20.00           C\n"
        "ATOM      3  C   HIS A  10       2.000   1.200   0.000  1.00 20.00           C\n"
        "ATOM      4  O   HIS A  10       3.200   1.200   0.000  1.00 20.00           O\n"
        "ATOM      5  CG  HIS A  10       1.500  -1.400   0.000  1.00 20.00           C\n"
        "ATOM      6  ND1 HIS A  10       2.600  -2.200   0.000  1.00 20.00           N\n"
        "ATOM      7  CD2 HIS A  10       0.400  -2.200   0.000  1.00 20.00           C\n"
        "ATOM      8  CE1 HIS A  10       2.200  -3.500   0.000  1.00 20.00           C\n"
        "ATOM      9  NE2 HIS A  10       0.900  -3.500   0.000  1.00 20.00           N\n"
        "TER\n"
        "ATOM     10  N   HIS M 222      30.000   0.000   0.000  1.00 20.00           N\n"
        "ATOM     11  CA  HIS M 222      31.400   0.000   0.000  1.00 20.00           C\n"
        "ATOM     12  C   HIS M 222      32.000   1.200   0.000  1.00 20.00           C\n"
        "ATOM     13  O   HIS M 222      33.200   1.200   0.000  1.00 20.00           O\n"
        "ATOM     14  CG  HIS M 222      31.500  -1.400   0.000  1.00 20.00           C\n"
        "ATOM     15  ND1 HIS M 222      32.600  -2.200   0.000  1.00 20.00           N\n"
        "ATOM     16  CD2 HIS M 222      30.400  -2.200   0.000  1.00 20.00           C\n"
        "ATOM     17  CE1 HIS M 222      32.200  -3.500   0.000  1.00 20.00           C\n"
        "ATOM     18  NE2 HIS M 222      30.900  -3.500   0.000  1.00 20.00           N\n"
        "TER\n"
        "HETATM   19 ZN    ZN A 301       5.000   0.000   0.000  1.00 20.00          ZN\n"
        "HETATM   20 CA    CA A 302       8.000   0.000   0.000  1.00 20.00          CA\n"
        "HETATM   21 ZN    ZN M 301      30.900  -5.700   0.000  1.00 20.00          ZN\n"
        "HETATM   22 CA    CA M 302      40.000   0.000   0.000  1.00 20.00          CA\n"
        "HETATM   23  O   HOH M 501      30.900  -8.000   0.000  1.00 20.00           O\n"
        "END\n"
    )
    doc = upload(client, pdb).json()
    tid = doc["id"]
    # Both chains kept initially -> ZN and CA are deduplicated to 1 Decision each
    assert [d["id"] for d in doc["decisions"]] == ["hetero_group:ZN", "hetero_group:CA"]
    assert len(doc["histidines"]) == 2 and all(h["propka"] is None for h in doc["histidines"])

    # Keep only chain M, keep ZN/CA and keep waters
    doc = client.patch(f"/api/receptors/{tid}", json={"chains": ["M"], "hetero": {"ZN": "keep", "CA": "keep"}, "waters": "keep"},
                       headers={"If-Match": doc["etag"]}).json()
    assert [h["chain"] for h in doc["hetero"]] == ["M", "M"]
    assert [h["id"] for h in doc["histidines"]] == ["M:222"]
    assert doc["histidines"][0]["propka"] is None

    # Cleaned PDB must contain only chain M ions and water
    cleaned = client.get(f"/api/receptors/{tid}/structure").text
    assert " ZN A " not in cleaned and " CA A " not in cleaned
    assert " ZN M " in cleaned and " CA M " in cleaned and " HOH M " in cleaned

    # Prepare and verify propka is populated and cleaned.json invalidated on next patch
    prepped = client.post(f"/api/receptors/{tid}/prepare?wait=1").json()
    assert prepped["prepared"]["state"] if "state" in prepped["prepared"] else prepped["prepared_state"]["state"] == "done"
    assert prepped["histidines"] == [{"id": "M:222", "near_pocket": None, "from_file": None, "propka": "HID", "choice": None}]
    pdbqt = client.get(f"/api/receptors/{tid}/structure?view=prepared&format=pdbqt").text
    assert "HOH M 501" in pdbqt
    assert (targets.root() / tid / "cleaned.json").is_file()
    client.patch(f"/api/receptors/{tid}", json={"waters": "remove"}, headers={"If-Match": prepped["etag"]})
    assert not (targets.root() / tid / "cleaned.json").is_file()
