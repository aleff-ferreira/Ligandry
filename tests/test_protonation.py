import json
import uuid

import pytest

from ligandry import record
from ligandry.api import protonation
from ligandry.api.app import app
from ligandry.api.session import make_client


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "software"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


@pytest.fixture
def example(client):
    key = "ab" * 12
    ids = ["1" * 16, "2" * 16]
    directory = protonation._root() / key
    directory.mkdir(parents=True)
    states = [
        dict(id=ids[0], smiles="CC(=O)O", charge=0, supplied=True, changes=[], populations=[None, 0.01]),
        dict(
            id=ids[1],
            smiles="CC(=O)[O-]",
            charge=-1,
            supplied=False,
            changes=[dict(atom=4, element="O")],
            populations=[1.0, 0.99],
        ),
    ]
    doc = dict(
        id=key,
        name="Acetate pair",
        ph=7.5,
        points=[7, 7.5],
        range={"lower": 7, "upper": 7.5, "step": 0.5},
        parent_smiles=states[0]["smiles"],
        states=states,
        source=None,
        site_pkas=[],
        macro=[],
        reference=None,
        method={"version": "0.6.5", "model": "MolGpKa"},
        coverage=[1, 1],
        state_cap=128,
        rejected=0,
    )
    (directory / "result.json").write_text(json.dumps(doc))
    for uid in ids:
        (directory / (uid + ".mol")).write_text("test\n  Ligandry 2D\n\nM  END\n")
    return key, ids


def test_input_and_missing_component(client):
    assert client.get("/api/protonation/status").json()["available"] is False
    for body in [
        {},
        {"structure": "CC", "ph": 19},
        {"structure": "CC", "ph": 7, "lower": 8, "upper": 9},
        {"structure": "CC", "lower": 6, "upper": 6},
    ]:
        assert client.post("/api/protonation/analyses", json=body).status_code == 422
    assert client.post("/api/protonation/analyses", json={"structure": "CCO"}).status_code == 409


def test_selection_provenance_and_retry(client, example):
    key, ids = example
    route = "/api/protonation/analyses/" + key + "/libraries"
    body = {"request_id": str(uuid.uuid4()), "name": "My selected states", "states": ids, "ph": 7}
    first = client.post(route, json=body)
    assert first.status_code == 201, first.text
    lib = first.json()["id"]
    assert client.post(route, json=body).json()["id"] == lib
    assert client.post(route, json=dict(body, states=[ids[0]])).status_code == 409
    detail = client.get("/api/libraries/" + lib).json()
    assert detail["total"] == 2
    assert detail["source"]["selected"][0]["probability"] is None
    assert detail["source"]["enumerated_population"] == 1.0
    assert detail["source"]["selected_population"] is None
    assert detail["source"]["selected_reported_population"] == 1.0
    assert detail["source"]["selected_unreported_count"] == 1
    sealed = record.seal(None, "123abc", {"library_id": lib})
    assert sealed["inputs"]["library"]["protonation"] == detail["source"]


def test_saved_fraction_is_for_selected_states_at_the_saved_ph(client, example):
    from ligandry.library import with_selection_coverage

    key, ids = example
    body = {"request_id": str(uuid.uuid4()), "name": "Parent", "states": [ids[0]], "ph": 7.5}
    saved = client.post("/api/protonation/analyses/" + key + "/libraries", json=body)
    assert saved.status_code == 201
    source = client.get("/api/libraries/" + saved.json()["id"]).json()["source"]
    assert source["selected_population"] == 0.01 and source["enumerated_population"] == 1.0
    assert source["selected_unreported_count"] == 0
    old = {k: source[k] for k in ("kind", "selected", "retained_population")}
    assert with_selection_coverage(old)["selected_population"] == 0.01
    assert "selected_population" not in old


def test_exports_use_selected_ph_and_identity(client, example):
    key, ids = example
    route = "/api/protonation/analyses/" + key
    export = client.post(route + "/sdf", json={"states": [ids[1]], "ph": 7.5})
    assert export.status_code == 200 and export.text.count("$$$$") == 1
    assert "CC(=O)[O-]" in export.text and "0.99" in export.text
    assert "CC(=O)O,0,True,7,,MolGpKa" in client.get(route + "/populations.csv").text
    for states, ph in [([ids[0], ids[0]], 7.5), (["wrong"], 7.5), (ids, 7.2)]:
        assert client.post(route + "/sdf", json={"states": states, "ph": ph}).status_code == 422


def test_recent_reads_earlier_summaries_and_prefers_latest_identical_input(client, example):
    key, _ = example
    directory = protonation._root() / key
    doc = json.loads((directory / "result.json").read_text())
    (directory / "summary.json").write_text(json.dumps({"id": key}))
    other = dict(doc, id="cd" * 12)
    sibling = directory.parent / other["id"]
    sibling.mkdir()
    (sibling / "result.json").write_text(json.dumps(other))
    (sibling / "summary.json").write_text(json.dumps(protonation._summary(other)))
    rows = client.get("/api/protonation/analyses").json()
    assert len(rows) == 1 and rows[0]["parent"] == doc["parent_smiles"] and rows[0]["charge"] == 0
    assert client.get("/api/protonation/analyses/" + key).status_code == 200


def test_population_basis_survives_exports_and_sealing(client, example):
    import csv
    import io

    key, ids = example
    source = {"url": "https://example.org/titration"}
    doc = protonation._result(key)
    basis = {"id": "reference37", "reference": source}
    doc["method"]["population_basis"] = basis
    (protonation._folder(key) / "result.json").write_text(json.dumps(doc))
    route = "/api/protonation/analyses/" + key
    exported = next(csv.DictReader(io.StringIO(client.get(route + "/populations.csv").text)))
    assert [exported[k] for k in ("population_basis", "measurement_source", "analysis_id")] == [
        "reference37", source["url"], key]
    selection = {"states": ids, "ph": 7.5}
    sdf = client.post(route + "/sdf", json=selection).text
    assert ">  <POPULATION_BASIS>\nreference37" in sdf and source["url"] in sdf
    saved = client.post(route + "/libraries", json={**selection, "name": "Measured", "request_id": str(uuid.uuid4())})
    sealed = record.seal(None, "123abc", {"library_id": saved.json()["id"]})
    assert sealed["inputs"]["library"]["protonation"]["model"]["population_basis"] == basis


def test_custom_profile_and_mixed_scale_guard():
    import math
    from ligandry.prep import protonation_profiles as profiles

    raw = [
        {"from_charge": 0, "to_charge": -1, "pka": 4.5},
        {"from_charge": -1, "to_charge": -2, "pka": 9.5},
    ]
    partial_macro, partial_ref = profiles.custom_profile(
        raw,
        [{"from_charge": 0, "to_charge": -1, "pka": 7.0, "sd": 0.05}],
        conditions="25 C, aqueous",
        source="https://example.org/pka",
        site_order=[4, 7],
        name="Diprotic acid",
    )
    assert partial_ref["mixed_scale"] is True
    assert [m["source"] for m in partial_macro] == ["measurement", "model"]
    assert partial_ref["site_order"] == [4, 7]

    full_macro, full_ref = profiles.custom_profile(
        raw,
        [
            {"from_charge": 0, "to_charge": -1, "pka": 7.0},
            {"from_charge": -1, "to_charge": -2, "pka": 10.0},
        ],
    )
    assert full_ref["mixed_scale"] is False
    assert [m["source"] for m in full_macro] == ["measurement", "measurement"]

    states = [
        {"id": "s0", "charge": 0, "populations": [0.0]},
        {"id": "s1a", "charge": -1, "populations": [0.0]},
        {"id": "s1b", "charge": -1, "populations": [0.0]},
        {"id": "s2", "charge": -2, "populations": [0.0]},
    ]
    weights = {"s0": 0.5, "s1a": 0.6, "s1b": 0.2, "s2": 0.1}
    cov = profiles.mass_action_populations(states, weights, full_macro, [7.0])
    assert cov == pytest.approx([1.0])
    q0 = states[0]["populations"][0]
    q1 = states[1]["populations"][0] + states[2]["populations"][0]
    q2 = states[3]["populations"][0]
    assert q0 == pytest.approx(q1, abs=1e-9)
    assert math.log10(q1 / q2) == pytest.approx(3.0, abs=1e-9)

    q_raw = [{"from_charge": -i, "to_charge": -i - 1, "pka": 5.3 + i} for i in range(5)]
    _, q_auto_ref = profiles.quercetin_profile("auto", q_raw)
    _, q_t25_ref = profiles.quercetin_profile("titration25", q_raw)
    assert q_auto_ref["mixed_scale"] is True
    assert q_t25_ref["mixed_scale"] is False

    for bad_steps in (
        [],
        [{"from_charge": 0, "to_charge": -2, "pka": 7.0}],
        [{"from_charge": 0, "to_charge": -1, "pka": 7.0}, {"from_charge": 0, "to_charge": -1, "pka": 7.2}],
        [{"from_charge": 0, "to_charge": -1, "pka": 15.0}],
    ):
        with pytest.raises(ValueError):
            profiles.custom_profile(raw, bad_steps)


def test_custom_measured_pka_validation_and_charge_totals_csv(client, example):
    import csv
    import io

    key, _ = example
    assert client.post("/api/protonation/analyses", json={"structure": "CC(=O)O", "population_basis": "custom"}).status_code == 422
    assert client.post(
        "/api/protonation/analyses",
        json={
            "structure": "CC(=O)O",
            "population_basis": "custom",
            "measured_pkas": [{"from_charge": 0, "to_charge": -2, "pka": 4.76}],
        },
    ).status_code == 422
    assert client.post(
        "/api/protonation/analyses",
        json={
            "structure": "CC(=O)O",
            "population_basis": "custom",
            "measured_pkas": [{"from_charge": 0, "to_charge": -1, "pka": 4.76}],
            "site_order": [1, 1],
        },
    ).status_code == 422

    detail = client.get(f"/api/protonation/analyses/{key}").json()
    assert [c["charge"] for c in detail["charge_totals"]] == [0, -1]
    assert detail["charge_totals"][1]["populations"] == [1.0, 0.99]

    rows = list(csv.DictReader(io.StringIO(client.get(f"/api/protonation/analyses/{key}/populations.csv?group=charge").text)))
    assert len(rows) == 4
    assert rows[0]["formal_charge"] == "0" and rows[1]["pooled_fraction"] == "0.01"
    assert rows[2]["formal_charge"] == "-1" and rows[3]["pooled_fraction"] == "0.99"
