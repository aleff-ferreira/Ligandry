"""Cluster B9, Settings: what the server honours (F139, F268), what the reader trusts (F140, F141) and what it never
returns (F143). Every test drives the real application through a TestClient; nothing here reaches a network."""

import json
import logging
import os
import re
import socket
import stat
import urllib.request
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ligandry import settings as store
from ligandry.api import machine, session
from ligandry.api.app import app

ROOT = Path(__file__).resolve().parent.parent
BASE = "http://127.0.0.1:8000"


def signed_client() -> TestClient:
    """A signed-in client that answers a server fault with a 500 instead of raising it into the test."""
    client = TestClient(app, base_url=BASE, headers={"X-Ligandry-Upload": "1"}, raise_server_exceptions=False)
    assert client.post("/api/session", json={"token": session.mint_token()}).status_code == 201
    return client


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    monkeypatch.delenv("LIGANDRY_DEV", raising=False)
    session.reset()
    machine.forget_cache()
    yield signed_client()
    session.reset()
    machine.forget_cache()


@pytest.fixture
def no_network(monkeypatch):
    """Any attempt to contact a host is recorded and fails the request."""
    calls = []

    def refuse(*args, **kwargs):
        calls.append(args[0] if args else None)
        raise AssertionError("the server contacted a host")

    monkeypatch.setattr(urllib.request, "urlopen", refuse)
    return calls


def put_file(text: str) -> Path:
    """What a person or another program leaves in settings.json, replaced the way an editor or a program would."""
    path = store.settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    scratch = path.with_name("scratch.tmp")
    scratch.write_text(text, encoding="utf-8")
    os.replace(scratch, path)
    return path


# ---- F139 (a), F268: the server enforces Work offline and the Privacy switches itself --------------------------------------------------
@pytest.mark.parametrize("change", [{"network": {"work_offline": True}}, {"privacy": {"pdb_fetch": False}}],
                         ids=["work-offline", "pdb-fetch-off"])
@pytest.mark.parametrize("identifier", ["1abc", "P28593", "AF-P28593-F1"])
def test_the_server_will_not_fetch_from_the_pdb_or_alphafold_when_offline_or_switched_off(client, no_network, change, identifier):
    """Settings said so, and only the page used to listen: a script, the CLI or another tab reached the PDB anyway."""
    assert client.put("/api/settings", json=change).status_code == 200
    r = client.post("/api/receptors", json={"pdb_id": identifier})
    assert r.status_code == 409 and r.json()["code"] == "E_OFFLINE", r.text
    assert [f["label"] for f in r.json()["fixes"]] == ["Upload the file instead"]
    assert r.json()["effect"] == "Nothing was fetched."
    assert no_network == [], "a host was contacted although the setting forbids it"
    assert client.get("/api/receptors").json()["rows"] == []                       # nothing was stored


def test_the_two_refusals_say_which_setting_stopped_the_fetch(client, no_network):
    client.put("/api/settings", json={"network": {"work_offline": True}})
    offline = client.post("/api/receptors", json={"pdb_id": "1abc"}).json()
    assert "Working offline is turned on" in offline["title"] and "Work offline" in offline["cause"]
    client.put("/api/settings", json={"network": {"work_offline": None}, "privacy": {"pdb_fetch": False}})
    switched = client.post("/api/receptors", json={"pdb_id": "1abc"}).json()
    assert "PDB fetch is turned off" in switched["title"] and "Settings, Privacy" in switched["cause"]


def test_compound_lookup_is_a_listed_privacy_feature_with_a_switch_the_server_honours(client, no_network):
    doc = client.get("/api/settings").json()
    assert doc["privacy"]["compound_lookup"] is True                                  # on by default, like PDB fetch
    sends = {s["feature"]: s["what"] for s in doc["privacy"]["sends"]}
    assert "PubChem" in sends["compound_lookup"] and "typed" in sends["compound_lookup"]
    assert "AlphaFold" in sends["pdb_fetch"]                                          # the one switch covers both structure sources
    assert client.put("/api/settings", json={"privacy": {"compound_lookup": False}}).status_code == 200
    r = client.post("/api/libraries/lookup", json={"query": "aspirin"})
    assert r.status_code == 409 and r.json()["code"] == "E_OFFLINE" and "Compound lookup is turned off" in r.json()["title"], r.text
    assert no_network == []
    client.put("/api/settings", json={"privacy": {"compound_lookup": None}, "network": {"work_offline": True}})
    r = client.post("/api/libraries/lookup", json={"query": "aspirin"})
    assert r.status_code == 409 and "Working offline is turned on" in r.json()["title"] and no_network == []


OUTBOUND_CALLERS = {                       # every module that opens a connection to a host -> the Privacy features it serves
    "ligandry/api/outbound.py": {"pdb_fetch", "compound_lookup"},    # the opener of the two typed lookups of the API
    "ligandry/updater.py": {"update_checks"},
    "ligandry/system.py": {"connectivity_check"},
    "ligandry/installer/download.py": {"model_downloads", "connectivity_check"},   # the installer's one opener (`settings_opener`): the downloads and the GitHub quota probe
    "ligandry/cli.py": set(),              # the launcher talks to the server it started, on 127.0.0.1
}
LOOKUP_ROUTES = {"ligandry/api/receptors.py": "pdb_fetch", "ligandry/api/libraries.py": "compound_lookup"}


def test_every_place_that_contacts_a_host_belongs_to_a_feature_of_the_privacy_list():
    """Settings, Privacy promises the only features that send anything off this computer (UX_SPEC 7.4, L10): a new call
    site must be named here, its feature must be in the list the page shows, and a route that uses the API's opener must
    ask the server's own gate first."""
    pattern = re.compile(r"\burlopen\b|build_opener|\bhttp\.client\b|\bHTTPSConnection\b|\bimport requests\b")
    found = {p.relative_to(ROOT).as_posix() for p in (ROOT / "ligandry").rglob("*.py")
             if "_testing" not in p.parts and pattern.search(p.read_text(encoding="utf-8"))}
    assert found == set(OUTBOUND_CALLERS), f"name the new call sites (or drop the old) in OUTBOUND_CALLERS: {sorted(found ^ set(OUTBOUND_CALLERS))}"
    listed = {s["feature"] for s in store.sends()}
    assert set().union(*OUTBOUND_CALLERS.values()) <= listed
    assert listed == {"pdb_fetch", "compound_lookup", "msa_server", "update_checks", "model_downloads", "connectivity_check"}
    using = {p.relative_to(ROOT).as_posix(): p.read_text(encoding="utf-8") for p in (ROOT / "ligandry" / "api").glob("*.py")
             if "outbound.open_url(" in p.read_text(encoding="utf-8")}
    assert set(using) == set(LOOKUP_ROUTES), sorted(set(using) ^ set(LOOKUP_ROUTES))
    for path, feature in LOOKUP_ROUTES.items():
        assert f'outbound.require("{feature}"' in using[path], f"{path} opens a connection without asking for {feature}"


# ---- F139: the opener honours Settings, Network ------------------------------------------------------------------------------------------------
def test_the_opener_follows_the_proxy_the_no_proxy_list_and_the_certificate_file(client, monkeypatch, tmp_path):
    from ligandry.api import outbound

    plain, built = [], []
    monkeypatch.setattr(urllib.request, "urlopen", lambda url, timeout=None: plain.append((url, timeout)) or "plain")

    class Opener:
        def __init__(self, handlers):
            self.handlers = handlers

        def open(self, url, timeout=None):
            built.append((url, timeout, self.handlers))
            return "built"

    monkeypatch.setattr(urllib.request, "build_opener", lambda *handlers: Opener(handlers))
    assert outbound.open_url("https://files.rcsb.org/download/1abc.pdb", timeout=30) == "plain" and plain == [("https://files.rcsb.org/download/1abc.pdb", 30)]
    ca = tmp_path / "ca.pem"
    ca.write_text("not a certificate")
    client.put("/api/settings", json={"network": {"proxy_url": PROXY, "no_proxy": "internal.example, .rcsb.org"}})
    assert outbound.open_url("https://pubchem.ncbi.nlm.nih.gov/rest", timeout=15) == "built"
    proxies = [h.proxies for h in built[-1][2] if isinstance(h, urllib.request.ProxyHandler)]
    assert proxies == [{"http": PROXY, "https": PROXY}]                                  # the stored password goes to the proxy, nowhere else
    outbound.open_url("https://files.rcsb.org/download/1abc.pdb", timeout=30)
    assert [h.proxies for h in built[-1][2] if isinstance(h, urllib.request.ProxyHandler)] == [{}]     # listed in no-proxy: direct
    client.put("/api/settings", json={"network": {"proxy_url": None, "ca_file": str(ca)}})
    monkeypatch.setattr("ssl.create_default_context", lambda cafile=None: ("context", cafile))
    outbound.open_url("https://alphafold.ebi.ac.uk/files/x.pdb", timeout=30)
    assert [type(h).__name__ for h in built[-1][2]] == ["HTTPSHandler"] and built[-1][2][0]._context == ("context", str(ca))
    client.put("/api/settings", json={"network": {"ca_file": str(tmp_path / "missing.pem")}})
    assert outbound.open_url("https://x.example/", timeout=1) == "plain"               # a certificate file that is not there is ignored


# ---- F139 (b): which settings does anything read? ---------------------------------------------------------------------------------------
def test_every_setting_is_read_somewhere_or_is_marked_as_not_applied():
    leaves = set(store.leaf_paths())
    assert set(store.APPLIED) | set(store.NOT_APPLIED) == leaves and not set(store.APPLIED) & set(store.NOT_APPLIED)
    for leaf, (where, needle) in store.APPLIED.items():
        if where in ("web", "fixed"):
            continue
        text = (ROOT / where).read_text(encoding="utf-8")
        assert needle in text, f"{leaf} is said to be read by {where} ({needle!r}), which does not mention it"
    for leaf, missing in store.NOT_APPLIED.items():
        assert missing, f"{leaf}: say what is missing"
        key = leaf.split(".")[-2] if leaf.count(".") >= 2 else leaf.split(".")[-1]               # network.mirrors.github is read as ["mirrors"]
        reading = re.compile(r"""(?:\[|\bget\()\s*["']""" + re.escape(key) + r"""["']""")      # ["log_level"] or .get("log_level")
        for path in (ROOT / "ligandry").rglob("*.py"):
            rel = path.relative_to(ROOT).as_posix()
            if rel in ("ligandry/settings.py", "ligandry/api/settings.py", "ligandry/api/defaults.py") or "_testing" in path.parts:
                continue
            assert not reading.search(path.read_text(encoding="utf-8")), f"{rel} reads {leaf}: move it from NOT_APPLIED to APPLIED"


def test_the_list_of_settings_that_nothing_reads_is_exactly_this_one():
    """The report to the owner (F139): these are stored and shown, and nothing in this version acts on them."""
    assert sorted(store.NOT_APPLIED) == sorted([
        "advanced.background_at_login", "computer.cpu_thread_limit", "network.mirrors.conda",
        "network.mirrors.github", "network.mirrors.pypi", "network.mirrors.python", "privacy.model_downloads",
        "privacy.msa_server"])


# ---- F140: the cache must never show an older file -------------------------------------------------------------------------------------
def test_two_writes_inside_one_timestamp_tick_are_both_seen(client):
    """The reader skipped the file when its modification time had not moved; a second write in the same tick (about 1 in 100
    back-to-back saves) was invisible, and the ETag of the next write was computed from the stale document."""
    first = store.apply({"appearance": {"theme": "dark"}})
    path = store.settings_path()
    tick = path.stat().st_mtime_ns
    os.utime(path, ns=(tick, tick))
    assert store.effective()["appearance"]["theme"] == "dark"                          # the reader has cached this state
    store.apply({"appearance": {"theme": "auto"}})                                     # the same length, the same tick
    os.utime(path, ns=(tick, tick))
    assert store.effective()["appearance"]["theme"] == "auto"
    assert client.get("/api/settings").json()["appearance"]["theme"] == "auto"
    assert first[0]["appearance"]["theme"] == "dark"


def test_a_write_by_another_program_inside_the_same_tick_is_seen_too(client):
    """The launcher, the server and the CLI share the file without sharing a process: the key must change with the file."""
    store.apply({"appearance": {"theme": "dark"}})
    path = store.settings_path()
    tick = path.stat().st_mtime_ns
    assert store.effective()["appearance"]["theme"] == "dark"
    other = json.loads(path.read_text())
    other["appearance"]["theme"] = "auto"
    put_file(json.dumps(other, indent=2, sort_keys=True))
    os.utime(path, ns=(tick, tick))
    assert path.stat().st_mtime_ns == tick
    assert store.effective()["appearance"]["theme"] == "auto"


def test_the_etag_follows_every_write_so_a_second_tab_is_not_told_it_is_stale_for_nothing(client):
    doc = client.get("/api/settings").json()
    seen = {doc["etag"]}
    etag = doc["etag"]
    for index in range(40):
        r = client.put("/api/settings", json={"appearance": {"theme": "dark" if index % 2 else "auto"}}, headers={"If-Match": etag})
        assert r.status_code == 200, f"write {index} was refused as stale: {r.text[:200]}"
        etag = r.json()["etag"]
        seen.add(etag)
    assert len(seen) == 41


# ---- F141: a damaged file must not brick the API or open the LAN ------------------------------------------------------------------------
DAMAGED = {
    "a section of the wrong type": '{"advanced": "x"}',
    "a null section": '{"privacy": null}',
    "a nested group of the wrong type": '{"network": {"mirrors": "x"}}',
    "a port that is not a number": '{"advanced": {"port": "abc"}}',
    "a text size nobody can read": '{"appearance": {"text_size_pct": 9999}}',
    "lan access as the word false": '{"advanced": {"lan_access": "false"}}',
    "lan access as the word true": '{"advanced": {"lan_access": "true"}}',
    "lan access as a number": '{"advanced": {"lan_access": 1}}',
    "a list of GPUs that is a string": '{"computer": {"gpus_allowed": "GPU-0"}}',
    "folders that are not folders": '{"storage": {"upload_roots": [1, 2]}}',
    "a JSON list": "[]",
    "text that is not JSON": "this is not settings",
    "a truncated file": '{"appearance": {"theme": "dark"}, "_secrets": {"github_token": "tok"',
}


@pytest.mark.parametrize("label", sorted(DAMAGED))
def test_a_damaged_settings_file_leaves_the_api_working_on_the_defaults(client, label):
    defaults = client.get("/api/settings").json()
    put_file(DAMAGED[label])
    session_doc = client.get("/api/session")
    assert session_doc.status_code == 200 and session_doc.json()["lan_enabled"] is False        # fails closed, never open
    doc = client.get("/api/settings")
    assert doc.status_code == 200, doc.text[:300]
    for section in ("appearance", "computer", "storage", "network", "privacy", "advanced"):
        assert doc.json()[section] == defaults[section], (label, section)
    assert client.get("/api/system").status_code == 200 and client.get("/api/messages").status_code == 200
    assert client.get("/api/runs", headers={"Host": f"{socket.gethostname()}:8000"}).status_code == 403    # this computer's name is not on the list
    r = client.put("/api/settings", json={"appearance": {"theme": "dark"}})
    assert r.status_code == 200 and r.json()["appearance"]["theme"] == "dark"                           # and PUT repairs the file
    assert json.loads(store.settings_path().read_text())["appearance"]["theme"] == "dark"


def test_only_the_invalid_leaves_are_dropped_and_the_valid_ones_stay(client):
    put_file(json.dumps({"advanced": {"port": "abc", "expert_controls": True}, "appearance": {"theme": "dark", "density": "huge"},
                         "network": {"work_offline": True, "mirrors": {"github": "https://mirror.example/gh", "pypi": 7}}}))
    doc = client.get("/api/settings").json()
    assert doc["advanced"]["port"] == 8000 and doc["advanced"]["expert_controls"] is True
    assert doc["appearance"]["theme"] == "dark" and doc["appearance"]["density"] == "comfortable"
    assert doc["network"]["work_offline"] is True and doc["network"]["mirrors"]["github"] == "https://mirror.example/gh"
    assert doc["network"]["mirrors"]["pypi"] is None


def test_a_byte_order_mark_from_an_editor_is_not_damage(client):
    path = put_file(chr(0xFEFF) + json.dumps({"appearance": {"theme": "dark"}}))
    assert client.get("/api/settings").json()["appearance"]["theme"] == "dark"
    client.put("/api/settings", json={"appearance": {"density": "compact"}})
    assert not list(path.parent.glob("settings.json.bad-*"))                          # nothing was kept aside: nothing was lost


def test_the_leaves_that_were_dropped_are_named_once_in_the_log(client, caplog):
    caplog.set_level(logging.WARNING, logger="ligandry.settings")
    put_file('{"advanced": {"port": "abc"}, "appearance": {"text_size_pct": 9999}}')
    for _ in range(3):
        assert client.get("/api/settings").status_code == 200
    lines = [r.getMessage() for r in caplog.records if r.name == "ligandry.settings"]
    assert len(lines) == 1, lines                                                       # per change of the file, not per request
    assert "advanced.port" in lines[0] and "appearance.text_size_pct" in lines[0]


def test_lan_access_is_on_only_for_a_real_true(client):
    for value, expected in ((True, True), (False, False), ("true", False), ("false", False), (1, False), ([], False), (None, False)):
        put_file(json.dumps({"advanced": {"lan_access": value}}))
        assert store.lan_access_enabled() is expected, value
        assert client.get("/api/session").json()["lan_enabled"] is expected, value


def test_the_guard_fails_closed_when_settings_cannot_be_read(client, monkeypatch):
    def broken():
        raise RuntimeError("settings are unreadable")

    monkeypatch.setattr(store, "lan_access_enabled", broken)
    me = f"{socket.gethostname()}:8000"
    assert client.get("/api/runs", headers={"Host": me}).status_code == 403
    assert client.get("/api/runs").status_code == 200                                    # loopback keeps working: no 500


def test_a_file_that_cannot_be_parsed_is_kept_aside_before_the_next_write_replaces_it(client):
    original = '{"appearance": {"theme": "dark"}, "_secrets": {"github_token": "ghp_keepme", "lan_token": "lan0123"'
    path = put_file(original)
    assert client.get("/api/settings").status_code == 200                                # reading never writes
    assert not list(path.parent.glob("settings.json.bad-*"))
    r = client.put("/api/settings", json={"appearance": {"density": "compact"}})
    assert r.status_code == 200
    copies = list(path.parent.glob("settings.json.bad-*"))
    assert len(copies) == 1 and copies[0].read_text() == original, "the damaged file, with its tokens, must survive the repair"
    if os.name == "posix":
        assert stat.S_IMODE(copies[0].stat().st_mode) == 0o600                          # it holds secrets
    json.loads(path.read_text())                                                        # and the new file is whole
    client.put("/api/settings", json={"appearance": {"density": "comfortable"}})
    assert len(list(path.parent.glob("settings.json.bad-*"))) == 1                      # a healthy file is never copied


def test_unknown_settings_of_a_newer_version_are_kept_when_this_one_writes(client):
    put_file(json.dumps({"appearance": {"theme": "dark", "future_option": 3}, "future_section": {"x": 1}}))
    assert client.get("/api/settings").json()["appearance"]["theme"] == "dark"
    assert client.put("/api/settings", json={"advanced": {"expert_controls": True}}).status_code == 200
    on_disk = json.loads(store.settings_path().read_text())
    assert on_disk["appearance"] == {"theme": "dark", "future_option": 3} and on_disk["future_section"] == {"x": 1}


def test_the_settings_module_still_needs_nothing_but_the_standard_library(tmp_path):
    """`ligandry install`, `doctor` and `stop` read the settings before the server extra (pydantic, FastAPI) exists, so the reader
    and its rules must not import either."""
    import subprocess
    import sys

    code = ("import sys; sys.modules['pydantic'] = None; sys.modules['fastapi'] = None; "
            "import ligandry.settings as s; assert s.effective()['advanced']['lan_access'] is False; "
            "s.apply({'appearance': {'theme': 'dark'}}); assert s.stored() == {'appearance': {'theme': 'dark'}}; print('ok')")
    env = {**os.environ, "LIGANDRY_DATA": str(tmp_path / "data"), "LIGANDRY_HOME": str(tmp_path / "home"), "PYTHONPATH": str(ROOT)}
    done = subprocess.run([sys.executable, "-c", code], env=env, cwd=str(tmp_path), capture_output=True, text=True, timeout=60)
    assert done.returncode == 0 and done.stdout.strip() == "ok", done.stderr[-800:]


def test_the_stored_rules_and_the_patch_models_accept_and_refuse_the_same_values():
    """Written values are validated by the patch models; read-back values by `settings.LEAF_RULES` (the bare package has no
    pydantic). Both must say the same about every value a program would send. (The rules are stricter than pydantic's lax
    mode on purpose: the file only ever holds what a model dumped, so the text "100" or the number 1 for a switch is a hand
    edit, not a setting.)"""
    from ligandry.api.settings import SettingsPatch

    assert set(store.LEAF_RULES) == set(store.leaf_paths())
    good = {"appearance.theme": ["dark"], "appearance.layout": ["workbench"], "appearance.home": ["bridge"], "appearance.density": ["compact"],
            "appearance.motion": ["reduce"], "appearance.text_size_pct": [85, 150], "appearance.patterns": [True],
            "appearance.more_contrast": [False], "appearance.single_key_shortcuts": [False], "computer.gpus_allowed": [["GPU-1"], []],
            "computer.cpu_thread_limit": [1, 64], "storage.upload_roots": [[{"id": "a", "path": "/data", "label": "Data"}]],
            "network.proxy_url": ["http://proxy.example:3128"], "network.no_proxy": ["localhost"], "network.ca_file": ["/etc/ca.pem"],
            "network.mirrors.github": ["https://m.example"], "network.mirrors.pypi": ["https://m.example"],
            "network.mirrors.conda": ["https://m.example"], "network.mirrors.python": ["https://m.example"],
            "network.work_offline": [True], "privacy.pdb_fetch": [False], "privacy.msa_server": [True],
            "privacy.update_checks": ["manual"], "privacy.model_downloads": [False], "privacy.compound_lookup": [False],
            "advanced.expert_controls": [True], "advanced.lan_access": [True], "advanced.port": [1024, 65535],
            "advanced.background_at_login": [True], "advanced.log_level": ["debug"], "advanced.allow_server_paths": [False]}
    bad = {"appearance.theme": ["purple", 1], "appearance.layout": ["wide"], "appearance.home": ["map"], "appearance.density": ["huge"],
           "appearance.motion": ["fast"], "appearance.text_size_pct": [84, 151, "abc"], "appearance.patterns": [[1], {"a": 1}],
           "appearance.more_contrast": [[0]], "appearance.single_key_shortcuts": [{"x": 1}], "computer.gpus_allowed": ["GPU-0", [1]],
           "computer.cpu_thread_limit": [0, "abc"], "storage.upload_roots": ["x", [1], [{"id": "a"}]],
           "network.proxy_url": ["banana", "ftp://proxy.example", "http://", "http://proxy example:3128", "http://proxy.example:99999"],
           "network.no_proxy": [[1]], "network.ca_file": [[1]], "network.mirrors.github": [[1]], "network.mirrors.pypi": [{"a": 1}],
           "network.mirrors.conda": [[1]], "network.mirrors.python": [[1]], "network.work_offline": [[1]], "privacy.pdb_fetch": [[1]],
           "privacy.msa_server": [{"a": 1}], "privacy.update_checks": ["daily"], "privacy.model_downloads": [[0]],
           "privacy.compound_lookup": [{"a": 1}], "advanced.expert_controls": [[1]], "advanced.lan_access": [[1], {"a": 1}],
           "advanced.port": [80, 70000, "abc"], "advanced.background_at_login": [[1]], "advanced.log_level": ["trace"],
           "advanced.allow_server_paths": [{"a": 1}]}

    def nested(path, value):
        out: dict = {}
        node = out
        parts = path.split(".")
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = value
        return out

    def model_accepts(path, value):
        try:
            SettingsPatch.model_validate(nested(path, value))
            return True
        except ValueError:
            return False

    def rule_accepts(path, value):
        try:
            store.LEAF_RULES[path](value)
            return True
        except ValueError:
            return False

    assert set(good) == set(bad) == set(store.leaf_paths())
    for path in store.leaf_paths():
        for value in good[path]:
            assert model_accepts(path, value) and rule_accepts(path, value), (path, value)
        for value in bad[path]:
            assert not model_accepts(path, value) and not rule_accepts(path, value), (path, value)


# ---- F143: the proxy password is write-only, like the tokens ----------------------------------------------------------------------------------
PROXY = "http://user:hunter2@proxy.example:3128"


def test_the_proxy_password_is_never_returned_by_any_answer(client):
    r = client.put("/api/settings", json={"network": {"proxy_url": PROXY}})
    assert r.status_code == 200 and r.json()["network"]["proxy_url"] == "http://proxy.example:3128"
    assert r.json()["network"]["proxy_auth_set"] is True
    assert "hunter2" not in r.text and "hunter2" not in client.get("/api/settings").text
    stale = client.put("/api/settings", json={"appearance": {"theme": "dark"}}, headers={"If-Match": '"stale"'})
    assert stale.status_code == 412 and "hunter2" not in stale.text and stale.json()["current"]["network"]["proxy_auth_set"] is True
    on_disk = json.loads(store.settings_path().read_text())
    assert on_disk["network"]["proxy_url"] == "http://proxy.example:3128" and on_disk["_secrets"]["proxy_auth"] == "user:hunter2"
    assert store.proxy_url() == "http://proxy.example:3128" and store.proxy_url(with_credentials=True) == PROXY
    assert "hunter2" not in json.dumps(store.effective()) and "hunter2" not in json.dumps(store.stored())
    if os.name == "posix":
        assert stat.S_IMODE(store.settings_path().stat().st_mode) == 0o600


def test_writing_the_proxy_replaces_or_clears_the_password(client):
    client.put("/api/settings", json={"network": {"proxy_url": PROXY}})
    r = client.put("/api/settings", json={"network": {"proxy_url": "http://other.example:8080"}})
    assert r.json()["network"]["proxy_auth_set"] is False and store.proxy_url(with_credentials=True) == "http://other.example:8080"
    client.put("/api/settings", json={"network": {"proxy_url": PROXY}})
    r = client.put("/api/settings", json={"network": {"proxy_url": None}})
    assert r.json()["network"]["proxy_url"] is None and r.json()["network"]["proxy_auth_set"] is False
    assert "proxy_auth" not in json.loads(store.settings_path().read_text()).get("_secrets", {})
    client.put("/api/settings", json={"network": {"proxy_url": PROXY}})
    assert client.put("/api/settings", json={"network": {"proxy_url": "  "}}).json()["network"]["proxy_url"] is None   # blank clears


@pytest.mark.parametrize("bad", ["banana", "ftp://user:hunter2@proxy.example", "http://", "http://user:hunter2@", "http://proxy.example:99999",
                                 "http://user:hunter2@proxy example:3128", "http://user:hunter2@proxy.example/path?x=1"])
def test_a_proxy_that_is_not_an_http_address_is_refused_without_echoing_it(client, bad):
    r = client.put("/api/settings", json={"network": {"proxy_url": bad}})
    assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION" and "network.proxy_url" in r.json()["cause"], r.text
    assert "hunter2" not in r.text and r.json()["fields"][0]["input"] is None             # the input may hold a password: never echoed
    assert client.get("/api/settings").json()["network"]["proxy_url"] is None


def test_a_proxy_written_before_the_password_moved_is_still_used_and_never_shown(client):
    """Version 0.3.7 stored the URL as typed, user:password included."""
    put_file(json.dumps({"network": {"proxy_url": PROXY}}))
    doc = client.get("/api/settings")
    assert doc.json()["network"]["proxy_url"] == "http://proxy.example:3128" and doc.json()["network"]["proxy_auth_set"] is True
    assert "hunter2" not in doc.text and store.proxy_url(with_credentials=True) == PROXY
    client.put("/api/settings", json={"appearance": {"theme": "dark"}})                  # any write moves the password into the secrets
    on_disk = json.loads(store.settings_path().read_text())
    assert on_disk["network"]["proxy_url"] == "http://proxy.example:3128" and on_disk["_secrets"]["proxy_auth"] == "user:hunter2"
    assert store.proxy_url(with_credentials=True) == PROXY


def test_the_update_check_still_reaches_an_authenticated_proxy(client):
    from ligandry import updater

    client.put("/api/settings", json={"network": {"proxy_url": PROXY}})
    opener, _ = updater._opener()
    proxies = [h.proxies for h in opener.handlers if isinstance(h, urllib.request.ProxyHandler)]
    assert proxies and proxies[0]["https"] == PROXY and proxies[0]["http"] == PROXY
