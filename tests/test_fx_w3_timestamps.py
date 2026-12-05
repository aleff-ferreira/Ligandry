"""Wave 3: the timestamps these responses send are ISO-8601, UTC, milliseconds, a trailing Z (API_CONTRACT 0.3) (N109, in part).

Modules wrote their own forms: local time with a `+HHMM` offset (receptor documents, the sample cards), `+00:00` without milliseconds (molecule
sets, drafts, sessions, engine records), milliseconds without the Z (result rows). A browser reads the first as an unreadable date in some engines
and the others as an instant only by luck. `ligandry.timestamps.iso_z` is the one writer and reads every stored form (F255, HOME), so the
conversion is made where a document is sent and nothing stored is rewritten (the engine record on disk keeps its `+00:00`).
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime

import pytest

from fx_b2_data import FRAGMENT, upload_text, home  # noqa: F401  (home is a fixture)
from test_fx_b6_results import make_run
from test_fx_home_readiness import health, install_stub, records, scratch, selftest  # noqa: F401  (scratch is a fixture)
from ligandry.api import runstate
from ligandry.api.app import app
from ligandry.api.session import make_client

WIRE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")
DATA_LIBRARY = FRAGMENT.parent / "library"


def wire(value, instant=None):
    """`value` is the contract's form and, when an instant is given, that instant (to the second: the form has no finer a claim to make)."""
    assert isinstance(value, str) and WIRE.match(value), value
    if instant is not None:
        assert abs(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() - instant) < 2.0, (value, instant)


@pytest.fixture
def client(home):
    return make_client(app)


def test_the_session_sends_its_expiry_in_the_contract_form(client):
    doc = client.get("/api/session").json()
    wire(doc["expires_at"])
    assert datetime.fromisoformat(doc["expires_at"].replace("Z", "+00:00")).timestamp() > time.time()


def test_a_molecule_set_sends_when_it_was_made_in_the_contract_form(client):
    before = time.time()
    r = client.post("/api/libraries", files=[("files", ("drugs.smi", (DATA_LIBRARY / "trypanocidal_drugs.smi").read_bytes()))])
    assert r.status_code == 201, r.text
    wire(r.json()["created_at"], before)
    lib_id = r.json()["id"]
    wire(client.get(f"/api/libraries/{lib_id}").json()["created_at"], before)
    wire(client.get("/api/libraries").json()[0]["created_at"], before)


def test_result_rows_and_the_saved_ranking_send_their_times_in_the_contract_form(client):
    rid = make_run({("a", "autodock-gpu"): (-9.0, {}), ("b", "autodock-gpu"): (-8.0, {})})
    rows = client.get(f"/api/runs/{rid}/results").json()["results"]
    assert rows
    for row in rows:
        wire(row["updated_at"], time.time())
    saved = client.post(f"/api/runs/{rid}/ranking", json={"terms": [{"source": "autodock-gpu.score", "weight": 1, "direction": "lower_better"}], "method": "minmax"})
    assert saved.status_code == 200, saved.text
    wire(client.get(f"/api/runs/{rid}/ranking").json()["saved"]["saved_at"], time.time())


def test_the_last_run_of_a_sample_sends_its_finish_in_the_contract_form_for_the_instant_it_stands_for(client):
    finished = time.time() - 7200
    db = runstate.store()
    rid = db.create_run("sample screen", {"sample_id": "example"})
    db.set_status(rid, "done", when=finished)
    example = next(s for s in client.get("/api/samples").json()["samples"] if s["id"] == "example")
    wire(example["last_run"]["finished_at"], finished)
    assert example["last_run"]["run_id"] == rid


def test_a_receptor_sends_when_it_was_made_changed_and_saved_a_pocket_in_the_contract_form(client):
    before = time.time()
    r = upload_text(client, FRAGMENT.read_text())
    assert r.status_code == 201, r.text
    doc = r.json()
    wire(doc["created_at"], before)
    wire(doc["updated_at"], before)
    saved = client.post(f"/api/receptors/{doc['id']}/pockets/save", json={"name": "mine", "box": {"center": [68, 85, 110], "size": [20, 20, 20]}})
    assert saved.status_code in (200, 201), saved.text
    got = client.get(f"/api/receptors/{doc['id']}").json()
    wire(got["created_at"], before)
    wire(got["updated_at"], time.time())
    assert got["pockets"] and all(WIRE.match(p["created_at"]) for p in got["pockets"]), got["pockets"]
    listed = client.get("/api/receptors").json()["rows"]
    assert listed and all(WIRE.match(t["created_at"]) and WIRE.match(t["updated_at"]) for t in listed)


def test_a_draft_sends_when_it_was_made_and_changed_in_the_contract_form(client):
    before = time.time()
    r = client.post("/api/drafts", json={})
    assert r.status_code == 201, r.text
    wire(r.json()["created_at"], before)
    wire(r.json()["updated_at"], before)
    listed = client.get("/api/drafts").json()["rows"]
    assert listed and all(WIRE.match(d["created_at"]) and WIRE.match(d["updated_at"]) for d in listed)


def test_an_engine_sends_its_checks_in_the_contract_form_and_its_stored_record_keeps_its_own(scratch):
    """The record on disk is not rewritten (tests/test_selftest.py reads it back in the `+00:00` form): only what the API sends is converted."""
    install_stub(scratch.prefix)
    records(scratch, health(), selftest(device=None))
    for name in ("health", "selftest"):
        stored = json.loads((scratch.data / "engines" / "gnina" / f"{name}.json").read_text())
        assert not str(stored.get("checked_at") or stored.get("finished_at")).endswith("Z")          # as it was written
    doc = make_client(app).get("/api/engines/gnina").json()
    wire(doc["health"]["checked_at"])
    wire(doc["selftest"]["at"])
