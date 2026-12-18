"""`GET /api/settings`, `PUT /api/settings` (UX_SPEC 7.4; API_CONTRACT 4.23): the document, merge patch, ETags, secrets."""

import json
import os
import stat

import pytest

from ligandry import settings as store
from ligandry.api import machine
from ligandry.api.app import app
from ligandry.api.session import make_client

SECTIONS = {"appearance", "computer", "storage", "network", "privacy", "advanced", "about", "not_applied", "updated_at", "etag"}    # not_applied: H1 (the page disables what nothing reads)


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    machine.forget_cache()
    yield make_client(app)
    machine.forget_cache()


def test_the_document_has_every_section_of_4_23_with_defaults_and_derived_facts(client, tmp_path):
    r = client.get("/api/settings")
    assert r.status_code == 200 and r.headers["ETag"].startswith('"')
    doc = r.json()
    assert set(doc) == SECTIONS and doc["etag"] == r.headers["ETag"]
    assert doc["appearance"] == {"theme": "auto", "layout": "guided", "home": "next_step", "density": "comfortable",
                                 "motion": "auto", "text_size_pct": 100, "patterns": False, "more_contrast": False,
                                 "single_key_shortcuts": True}
    assert doc["computer"]["cpu_thread_limit"] == max(1, store.usable_cpus() - 1) and doc["computer"]["gpus_allowed"] == []
    assert doc["computer"]["detected"]["threads"] >= 1 and doc["computer"]["detected"]["source"]
    assert doc["storage"]["prefix"] == str(tmp_path / "prefix") and doc["storage"]["data_dir"] == str(tmp_path / "data")
    assert doc["storage"]["cache_dir"].startswith(str(tmp_path / "prefix")) and doc["storage"]["upload_roots"] == []
    assert doc["network"] == {"proxy_url": None, "no_proxy": None, "ca_file": None,
                              "mirrors": {"github": None, "pypi": None, "conda": None, "python": None},
                              "github_token_set": False, "proxy_auth_set": False, "work_offline": False}
    assert doc["privacy"]["pdb_fetch"] is True and doc["privacy"]["msa_server"] is False     # off until chosen per screen
    assert doc["privacy"]["update_checks"] == "manual" and doc["privacy"]["compound_lookup"] is True
    assert {s["feature"] for s in doc["privacy"]["sends"]} == {"pdb_fetch", "compound_lookup", "msa_server", "update_checks",
                                                               "model_downloads", "connectivity_check"}    # PubChem and AlphaFold are listed too (F268)
    assert all(s["what"] for s in doc["privacy"]["sends"])
    assert doc["advanced"]["lan_access"] is False and doc["advanced"]["port"] == 8000 and doc["advanced"]["expert_controls"] is False
    assert doc["about"]["version"] == __import__("ligandry").__version__ and doc["about"]["licences_url"] == "/licenses.json"
    assert isinstance(doc["about"]["citations"], list) and doc["updated_at"].endswith("Z")
    assert not (tmp_path / "data" / "settings.json").exists()        # reading never writes


def test_put_is_a_merge_patch_that_persists_and_null_resets_to_the_default(client, tmp_path):
    before = client.get("/api/settings").json()["etag"]
    r = client.put("/api/settings", json={"appearance": {"theme": "dark", "text_size_pct": 120}, "advanced": {"port": 8010}})
    assert r.status_code == 200
    doc = r.json()
    assert doc["appearance"]["theme"] == "dark" and doc["appearance"]["text_size_pct"] == 120
    assert doc["appearance"]["layout"] == "guided" and doc["advanced"]["port"] == 8010       # untouched values stay
    assert doc["etag"] != before and r.headers["ETag"] == doc["etag"] and doc["lan_token"] is None
    path = tmp_path / "data" / "settings.json"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert json.loads(path.read_text())["appearance"] == {"theme": "dark", "text_size_pct": 120}   # only the changes
    assert client.get("/api/settings").json()["appearance"]["theme"] == "dark"
    r = client.put("/api/settings", json={"appearance": {"theme": None}})
    assert r.json()["appearance"]["theme"] == "auto" and r.json()["appearance"]["text_size_pct"] == 120
    assert store.port() == 8010


def test_if_match_guards_against_two_tabs(client):
    doc = client.get("/api/settings").json()
    r = client.put("/api/settings", json={"appearance": {"layout": "workbench"}}, headers={"If-Match": '"stale"'})
    assert r.status_code == 412 and r.json()["code"] == "E_PRECONDITION"
    assert r.json()["current"]["appearance"]["layout"] == "guided" and r.json()["current"]["etag"] == doc["etag"]
    r = client.put("/api/settings", json={"appearance": {"layout": "workbench"}}, headers={"If-Match": doc["etag"]})
    assert r.status_code == 200 and r.json()["appearance"]["layout"] == "workbench"
    r = client.put("/api/settings", json={"appearance": {"density": "compact"}}, headers={"If-Match": "W/" + doc["etag"]})
    assert r.status_code == 412                                        # the etag moved with the previous write


def test_bad_values_and_unknown_fields_are_422_with_the_field_named(client):
    r = client.put("/api/settings", json={"appearance": {"theme": "purple"}})
    assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION" and "appearance.theme" in r.json()["cause"]
    assert r.json()["fields"][0]["loc"][-1] == "theme"
    assert client.put("/api/settings", json={"appearance": {"text_size_pct": 300}}).status_code == 422
    assert client.put("/api/settings", json={"advanced": {"port": 80}}).status_code == 422
    assert client.put("/api/settings", json={"bogus": {}}).status_code == 422
    assert client.put("/api/settings", json={"network": {"github_token_set": True}}).status_code == 422   # read-only
    assert client.put("/api/settings", json={"storage": {"prefix": "/elsewhere"}}).status_code == 422     # read-only
    assert client.get("/api/settings").json()["appearance"]["theme"] == "auto"                            # nothing changed


def test_secrets_are_write_only(client, tmp_path):
    r = client.put("/api/settings", json={"network": {"github_token": "ghp_secret"}})
    assert r.status_code == 200 and r.json()["network"]["github_token_set"] is True
    assert "ghp_secret" not in r.text and "ghp_secret" not in client.get("/api/settings").text
    assert store.secret("github_token") == "ghp_secret"
    assert "ghp_secret" in (tmp_path / "data" / "settings.json").read_text()        # stored, mode 0600
    r = client.put("/api/settings", json={"network": {"github_token": ""}})
    assert r.json()["network"]["github_token_set"] is False and store.secret("github_token") is None


def test_work_offline_is_reflected_in_the_system_document(client):
    assert client.get("/api/system").json()["network"]["work_offline"] is False
    client.put("/api/settings", json={"network": {"work_offline": True}})
    assert client.get("/api/system").json()["network"]["work_offline"] is True
    assert store.work_offline() is True


def test_settings_need_a_session_and_a_json_body(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    raw = TestClient(app, base_url="http://127.0.0.1:8000")
    assert raw.get("/api/settings").status_code == 401
    assert raw.put("/api/settings", json={}).status_code == 401
    signed = make_client(app)
    r = signed.put("/api/settings", content="theme=dark", headers={"Content-Type": "application/x-www-form-urlencoded"})
    assert r.status_code == 415 and r.json()["code"] == "E_CONTENT_TYPE"


def test_merge_patch_semantics():
    assert store.merge_patch({"a": {"b": 1, "c": 2}}, {"a": {"b": None, "d": 3}}) == {"a": {"c": 2, "d": 3}}
    assert store.merge_patch({"a": 1}, {"a": {"x": 1}}) == {"a": {"x": 1}}
    assert store.merge_patch({"a": [1, 2]}, {"a": [3]}) == {"a": [3]}
    assert store.normalise_etag('W/"abc"') == '"abc"' and store.normalise_etag("abc") == '"abc"'


def test_the_default_thread_limit_follows_the_cpus_this_process_may_use_not_the_machines(monkeypatch, tmp_path):
    """Under `taskset`, a container's cpuset or a scheduler's allocation the machine has more CPUs than the process may use; `/api/defaults` always counted the latter, and the
    effective setting used to count the former, so Reset showed one number and the program used another."""
    monkeypatch.setattr(os, "sched_getaffinity", lambda pid: {0, 1, 2, 3}, raising=False)
    monkeypatch.setattr(os, "cpu_count", lambda: 24)
    assert store.usable_cpus() == 4
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path))
    assert store.effective()["computer"]["cpu_thread_limit"] == 3


def test_the_about_page_cites_cabs_flex_and_the_tools_its_models_are_rebuilt_with(client):
    cited = [c["text"] for c in client.get("/api/settings").json()["about"]["citations"] if c.get("engine") == "cabs-flex"]
    assert len(cited) == 3
    assert any("10.1093/bioinformatics/btag876" in text and "CABS-flex standalone 3" in text for text in cited)
    assert any("10.1016/j.str.2023.10.013" in text for text in cited) and any("10.1021/acs.jpcb.3c06662" in text for text in cited)
