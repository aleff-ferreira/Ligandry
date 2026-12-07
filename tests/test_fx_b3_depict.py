"""Cluster B3, the drawings and the worker client: the two enantiomers are drawn differently (F056), and a worker that stops
answering is stopped (F049). The drawing test needs the real `rdkit-meeko` environment of ~/.ligandry; skipped without it."""

import json
import sys
import time

import pytest

from fx_b3_support import real_python, run_rdkit
from ligandry.prep import depict

L_ALANINE, D_ALANINE = "C[C@H](N)C(=O)O", "C[C@@H](N)C(=O)O"          # S and R, by RDKit's CIP assignment

# a molfile from a drawing, read back by RDKit: the stereocentre must come out as drawn. The drawing's y runs down (SVG), RDKit's up.
ROUND_TRIP = """
import json, sys
from rdkit import Chem
drawing, ref = json.loads(sys.argv[1]), sys.argv[2]
lines = ["", "  drawing", "", "%3d%3d  0  0  0  0  0  0  0  0999 V2000" % (len(drawing["atoms"]), len(drawing["bonds"]))]
for a in drawing["atoms"]:
    lines.append("%10.4f%10.4f%10.4f %-3s 0  0  0  0  0  0  0  0  0  0  0  0" % (a["x"], -a["y"], 0.0, a["el"]))
for b in drawing["bonds"]:
    stereo = {"up": 1, "down": 6}.get(b.get("wedge"), 0)
    lines.append("%3d%3d%3d%3d" % (b["a"] + 1, b["b"] + 1, 4 if b["aromatic"] else b["order"], stereo))
lines.append("M  END")
mol = Chem.MolFromMolBlock("\\n".join(lines))
print(json.dumps({"drawn": Chem.FindMolChiralCenters(mol, useLegacyImplementation=False),
                  "smiles": Chem.FindMolChiralCenters(Chem.MolFromSmiles(ref), useLegacyImplementation=False)}))
"""


@pytest.fixture(scope="module")
def worker():
    w = depict.Worker(real_python())
    yield w
    w.close()


def drawing(worker, smiles):
    (d,) = worker.call("depict", [{"key": "k", "smiles": smiles}])
    assert d["ok"], d
    return d


def wedges(d):
    return sorted((b["a"], b["b"], b["wedge"]) for b in d["bonds"] if "wedge" in b)


def test_the_two_alanines_are_drawn_differently(worker):
    l, d = drawing(worker, L_ALANINE), drawing(worker, D_ALANINE)
    assert len(wedges(l)) == len(wedges(d)) == 1 and wedges(l) != wedges(d)          # one wedge or hash on the stereocentre, the other way round
    assert [(a["x"], a["y"]) for a in l["atoms"]] == [(a["x"], a["y"]) for a in d["atoms"]]      # the same flat layout: only the bond decides


@pytest.mark.parametrize("smiles,code", [(L_ALANINE, "S"), (D_ALANINE, "R")])
def test_a_drawing_read_back_gives_the_stereochemistry_of_the_smiles(worker, smiles, code):
    got = json.loads(run_rdkit(ROUND_TRIP, json.dumps(drawing(worker, smiles)), smiles))
    assert [c for _, c in got["drawn"]] == [code] == [c for _, c in got["smiles"]]


def test_a_molecule_without_stereocentres_has_no_wedges(worker):
    assert wedges(drawing(worker, "CC(C)O")) == [] and wedges(drawing(worker, "c1ccccc1O")) == []
    assert wedges(drawing(worker, "C/C=C/C")) == []                                  # a double bond's / and \ are not wedges


def test_two_stereocentres_each_get_a_wedge(worker):
    threonine = drawing(worker, "C[C@@H](O)[C@H](N)C(=O)O")                           # L-threonine
    assert len(wedges(threonine)) == 2


# ---- F049: a worker that stops answering is stopped, and the next call starts a new one -------------------------------------------------
STUB = '''
import json, os, sys, time
for line in sys.stdin:
    request = json.loads(line)
    with open(os.environ["STUB_LOG"], "a") as log:
        log.write(json.dumps(request["op"]) + "\\n")
    items = request.get("items", [])
    if any(i.get("key") == "hang" for i in items):
        time.sleep(3600)
    if any(i.get("key") == "slow" for i in items):
        time.sleep(0.4)
    print(json.dumps({"id": request["id"], "ok": True, "result": {"results": [{"key": i["key"], "ok": True} for i in items]}}), flush=True)
'''


@pytest.fixture
def stub(tmp_path, monkeypatch):
    script = tmp_path / "stub_worker.py"
    script.write_text(STUB)
    monkeypatch.setenv("STUB_LOG", str(tmp_path / "requests.log"))
    return script, tmp_path / "requests.log"


def test_a_worker_that_hangs_is_stopped_after_its_time_and_not_asked_again(stub):
    script, log = stub
    w = depict.Worker(sys.executable, script, timeout=1.0)
    try:
        assert w.call("validate", [{"key": "fine"}])[0]["ok"] is True
        process = w._proc
        started = time.monotonic()
        with pytest.raises(depict.WorkerTimeout) as raised:
            w.call("validate", [{"key": "first"}, {"key": "hang"}])
        assert time.monotonic() - started < 20                                       # a bound, not a measurement
        assert "validate" in str(raised.value) and "first" in str(raised.value) and "2 items" in str(raised.value)
        assert isinstance(raised.value, depict.WorkerError) and w._proc is None and process.poll() is not None      # the process is gone
        assert log.read_text().count("\n") == 2                                       # the hung batch was not sent a second time
        assert w.call("validate", [{"key": "again"}])[0]["ok"] is True               # a new worker answers
    finally:
        w.close()


def test_a_slow_worker_that_answers_in_time_is_left_alone(stub):
    script, _ = stub
    w = depict.Worker(sys.executable, script, timeout=10.0)
    try:
        assert w.call("validate", [{"key": "slow"}])[0]["ok"] is True and w.restarts == 0
    finally:
        w.close()


def test_a_crashed_worker_is_still_restarted_once(stub):
    script, _ = stub
    w = depict.Worker(sys.executable, script, timeout=5.0)
    try:
        w.call("ping")
        w._proc.kill()
        w._proc.wait(timeout=5)
        assert w.call("validate", [{"key": "k"}])[0]["ok"] is True
    finally:
        w.close()


def test_a_validation_whose_worker_hangs_says_so(tmp_path, monkeypatch):
    from ligandry.api import libraries
    from ligandry.api.app import app
    from ligandry.api.session import make_client

    class Hung:
        def call(self, op, items=None):
            raise depict.WorkerTimeout("the worker did not answer within 1 s (describe, 1 items from 'm')")

    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(depict, "get_worker", lambda prefix: Hung())
    client = make_client(app)
    r = client.post("/api/libraries", files=[("files", ("a.smi", b"CCO m\n"))])
    assert r.status_code == 503 and r.json()["code"] == "E_WORKER_UNAVAILABLE" and "did not answer within 1 s" in r.json()["cause"]
    (summary,) = client.get("/api/libraries").json()                                  # the set is kept, and says its check failed
    assert summary["validator"] == "pending" and libraries._store(libraries._dir(summary["id"])).get_meta("validation")["state"] == "failed"


# ---- a drawing cached before the wedges existed is drawn again ------------------------------------------------------------------
def test_the_api_draws_the_enantiomers_apart_and_replaces_a_cached_flat_drawing(tmp_path, monkeypatch):
    from fx_b3_support import linked_prefix
    from ligandry.api import libraries
    from ligandry.api.app import app
    from ligandry.api.session import make_client

    monkeypatch.setenv("LIGANDRY_HOME", str(linked_prefix(tmp_path)))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    client = make_client(app)
    try:
        lib = client.post("/api/libraries", files=[("files", ("a.smi", f"{L_ALANINE} L_ala\n{D_ALANINE} D_ala\n".encode()))]).json()
        got = client.post(f"/api/libraries/{lib['id']}/depictions", json={"names": ["L_ala", "D_ala"]}).json()["depictions"]
        marks = {name: [(b["a"], b["b"], b["wedge"]) for b in got[name]["bonds"] if b["wedge"]] for name in got}
        assert len(marks["L_ala"]) == len(marks["D_ala"]) == 1 and marks["L_ala"] != marks["D_ala"]
        store = libraries._store(libraries._dir(lib["id"]))
        flat = {"atoms": [], "bonds": [], "viewBox": "0 0 1 1"}                          # what an earlier version stored: no wedge, no version
        store.set_depictions({"L_ala": flat})
        again = client.post(f"/api/libraries/{lib['id']}/depictions", json={"names": ["L_ala", "D_ala"]}).json()["depictions"]
        assert [(b["a"], b["b"], b["wedge"]) for b in again["L_ala"]["bonds"] if b["wedge"]] == marks["L_ala"]   # drawn again, not served flat
    finally:
        depict.shutdown()                                                                 # the API's worker for this test's prefix
