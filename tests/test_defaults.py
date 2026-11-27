"""`GET /api/defaults` (UX_SPEC 4.7; API_CONTRACT 4.25): the server's own defaults, derived from the models that validate a draft
and a settings patch, so a page holds no default of its own (L2) and the document cannot drift from what the server enforces."""

import pytest
from pydantic import ValidationError

from ligandry import settings as store
from ligandry.api import machine
from ligandry.api.app import app
from ligandry.api.defaults import DRAFT, build_document, _leaves
from ligandry.api.session import make_client
from ligandry.messages import load
from ligandry.plan.models import Draft, MoleculesDraft, PocketDraft, TargetDraft


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    machine.forget_cache()
    yield make_client(app)
    machine.forget_cache()


def test_the_documented_defaults_are_the_servers(client):
    doc = client.get("/api/defaults").json()
    assert doc["version"] == 1 and set(doc) == {"version", "draft", "settings"}
    d = doc["draft"]
    assert set(d) == set(DRAFT)
    assert d["pocket.spacing"]["value"] == 0.375 and d["pocket.spacing"]["unit"] == "Å"
    assert d["pocket.padding"]["value"] == 4.0 and d["pocket.padding"]["unit"] == "Å"
    assert d["molecules.shape"]["value"] == "keep_file_3d" and d["molecules.shape"]["options"] == ["keep_file_3d", "rebuild_all"]
    assert d["target.ph"]["value"] == 7.4 and d["target.ph"]["minimum"] == 0 and d["target.ph"]["maximum"] == 14
    assert d["target.waters"]["value"] == "remove" and d["target.waters"]["options"] == ["remove", "keep", "selected"]
    assert d["target.additives"]["value"] == "remove" and d["target.hydrogens"]["value"] == "auto"
    assert d["target.hydrogens"]["options"] == ["auto", "keep", "add"]
    assert d["trust_checks.redock"]["value"] is False and d["trust_checks.controls_first"]["value"] is False
    # a fresh draft really starts with these values (the document is read from the same models)
    fresh = Draft()
    assert fresh.pocket.spacing == d["pocket.spacing"]["value"] and fresh.pocket.padding == d["pocket.padding"]["value"]
    assert fresh.molecules.shape == d["molecules.shape"]["value"] and fresh.target.ph == d["target.ph"]["value"]
    assert fresh.trust_checks.redock is d["trust_checks.redock"]["value"]


def test_the_limits_are_the_ones_the_server_refuses_outside_of():
    d = build_document()["draft"]
    s, p, ph = d["pocket.spacing"], d["pocket.padding"], d["target.ph"]
    # spacing: above 0.05 and at most 2.0 (BOX-SPACING-RANGE); padding 0 to 20 (BOX-PADDING); pH 0 to 14
    assert (s["minimum"], s["exclusive_minimum"], s["maximum"]) == (0.05, True, 2.0)
    assert (p["minimum"], p["exclusive_minimum"], p["maximum"]) == (0.0, False, 20.0)
    assert (ph["minimum"], ph["maximum"]) == (0.0, 14.0)
    PocketDraft(spacing=2.0, padding=20)
    PocketDraft(spacing=0.0501, padding=0)
    for bad in ({"spacing": 0.05}, {"spacing": 2.01}, {"padding": 20.5}, {"padding": -0.5}):
        with pytest.raises(ValidationError):
            PocketDraft(**bad)
    TargetDraft(ph=0), TargetDraft(ph=14)
    with pytest.raises(ValidationError):
        TargetDraft(ph=14.1)
    assert s["recommended"] == {"min": 0.25, "max": 0.5} and s["step"] > 0
    assert set(d["molecules.shape"]["options"]) == {"keep_file_3d", "rebuild_all"} and MoleculesDraft(shape="rebuild_all")


def test_every_settings_leaf_has_its_default(client):
    doc = client.get("/api/defaults").json()
    leaves = dict(_leaves(store.DEFAULTS))
    assert set(doc["settings"]) == set(leaves) and len(leaves) >= 25
    for path, entry in doc["settings"].items():
        assert entry["id"] == path
        if path != "computer.cpu_thread_limit":                     # computed from the machine, not stored
            assert entry["value"] == leaves[path], path
    s = doc["settings"]
    assert s["appearance.text_size_pct"]["unit"] == "%" and (s["appearance.text_size_pct"]["minimum"], s["appearance.text_size_pct"]["maximum"]) == (85, 150)
    assert s["appearance.theme"]["options"] == ["auto", "dark", "light"] and s["appearance.density"]["options"] == ["comfortable", "compact"]
    assert s["advanced.port"]["minimum"] == 1024 and s["advanced.port"]["maximum"] == 65535
    assert s["computer.cpu_thread_limit"]["value"] == client.get("/api/settings").json()["computer"]["cpu_thread_limit"]
    assert s["network.mirrors.github"]["value"] is None and s["privacy.msa_server"]["value"] is False


def test_reset_to_the_default_is_a_null_patch_and_lands_on_the_documented_value(client):
    defaults = client.get("/api/defaults").json()["settings"]
    changed = {"appearance": {"theme": "dark", "density": "compact", "text_size_pct": 130, "patterns": True},
               "advanced": {"port": 8123, "expert_controls": True}, "privacy": {"pdb_fetch": False}}
    assert client.put("/api/settings", json=changed).status_code == 200
    nulls = {section: {key: None for key in values} for section, values in changed.items()}
    doc = client.put("/api/settings", json=nulls).json()
    for section, values in changed.items():
        for key in values:
            assert doc[section][key] == defaults[f"{section}.{key}"]["value"], f"{section}.{key}"


def test_the_sentences_come_from_the_catalogue_and_say_what_they_claim():
    doc = build_document()
    catalogue = load().messages
    for entry in list(doc["draft"].values()) + list(doc["settings"].values()):
        for field in ("reason", "basis"):
            if entry[field] is not None:
                assert entry[field] in catalogue.values(), (entry["id"], field)     # never typed in the route
    assert doc["draft"]["pocket.spacing"]["basis"] == "AutoDock 4 default"
    assert all(doc["draft"][k]["reason"] for k in doc["draft"])                       # every draft default says why
    assert doc["settings"]["privacy.msa_server"]["reason"].startswith("Off until you choose it")


def test_defaults_need_a_session(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    from fastapi.testclient import TestClient
    assert TestClient(app).get("/api/defaults").status_code in (401, 403)


def test_the_fake_apis_defaults_fixture_is_the_servers_document():
    """`apps/web/fake-api/data/defaults.json` is what the browser tests are told the defaults are: it must be this document.
    Regenerate it with: .venv/bin/python -c "import json; from ligandry.api.defaults import build_document as b; d = b(); d['settings']['computer.cpu_thread_limit']['value'] = 23; open('apps/web/fake-api/data/defaults.json', 'w').write(json.dumps(d, indent=2, ensure_ascii=False) + chr(10))"
    """
    import json
    from pathlib import Path

    fixture = json.loads((Path(__file__).resolve().parent.parent / "apps" / "web" / "fake-api" / "data" / "defaults.json").read_text())
    real = build_document()
    for doc in (fixture, real):
        doc["settings"]["computer.cpu_thread_limit"]["value"] = None          # the machine's own number
    assert fixture == real
