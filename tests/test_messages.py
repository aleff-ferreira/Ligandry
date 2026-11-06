"""The message catalogue and `GET /api/messages` (UX_SPEC 9.4; API_CONTRACT 4.24), and the contract test HT16: every
code the server can emit has catalogue copy, and every notice code of the engines domain is emitted somewhere."""

import json
import re
from pathlib import Path

from fastapi.testclient import TestClient

from ligandry import __version__
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.messages import DOMAINS, load, notice, split_id

ROOT = Path(__file__).resolve().parent.parent
CODE = r"([A-Z][A-Z0-9]*(?:[_-][A-Z0-9]+)+)"
FAMILIES = ("ADG", "GN", "VG", "B2", "DB", "X", "T", "BOX", "LIB", "S")       # the hyphenated id families of UX_SPEC 0.6
EMISSION_PATTERNS = [
    re.compile(r'\b(?:notice|_notice|make_notice|error_object)\(\s*"' + CODE + '"'),
    re.compile(r'\b_fail\(\s*doc,\s*"' + CODE + '"'),
    re.compile(r'\b(?:LigandryError|api_error|TargetError|_refused)\(\s*\d*,?\s*"' + CODE + '"'),
    re.compile(r'\bInstallError\((?:[^()"]|"[^"]*"|\([^()]*\))*?,\s*"' + CODE + '"'),
    re.compile(r'\bBoxError\(\s*"' + CODE + '"'),
    re.compile(r'\bCheck\(\s*"' + CODE + '"'),
    re.compile(r'\bcode\s*=\s*"' + CODE + '"'),
    re.compile(r'"(?:code|id)":\s*"' + CODE + '"'),
    re.compile(r'"(E_[A-Z0-9_]+)"'),
    re.compile(r'"((?:' + "|".join(FAMILIES) + r')-[A-Z0-9]+(?:-[A-Z0-9]+)*)"'),
]
CODES_TABLE = re.compile(r"^[A-Z_]*CODES\s*=\s*[\(\{\[]([^\)\}\]]*)[\)\}\]]", re.M | re.S)


def emitted_codes():
    """Every stable code the Python package and the component manifests can emit, with where each was seen."""
    found = {}
    for path in list(ROOT.glob("ligandry/**/*.py")) + list(ROOT.glob("ligandry/**/*.toml")):
        text = path.read_text(errors="ignore")
        where = path.relative_to(ROOT).as_posix()
        for pattern in EMISSION_PATTERNS:
            for m in pattern.finditer(text):
                found.setdefault(m.group(1), set()).add(where)
        for table in CODES_TABLE.finditer(text):
            for code in re.findall(r'"' + CODE + '"', table.group(1)):
                found.setdefault(code, set()).add(where)
    return found


def catalogue_codes():
    return {code for _, code in load().codes()}


# ---- the endpoint -----------------------------------------------------------------------------------------------------
def test_messages_are_public_grouped_by_domain_and_cached():
    anonymous = TestClient(app, base_url="http://127.0.0.1:8000")
    r = anonymous.get("/api/messages")
    assert r.status_code == 200 and r.headers["cache-control"] == "public, max-age=300"
    body = r.json()
    assert body["version"] == __version__ and set(body["domains"]) == set(DOMAINS)
    assert body["domains"]["install"]["S05"]["title"] == "Supported, with limits"
    assert body["domains"]["engines"]["gn.card"]["protein"] == "The protein is held rigid (flexible side chains: none)."
    assert body["domains"]["errors"]["DECISIONS_OPEN"]["title"] == {"one": "{count} decision to make first", "other": "{count} decisions to make first"}
    assert isinstance(body["domains"]["engines"]["ADG-LS-HEUR"]["fixes"], list)
    flat = {f"{d}.{c}.{f}" for d, codes in body["domains"].items() for c, fields in codes.items() for f in fields}
    assert flat == set(load().messages)                           # nothing is lost in the grouping


def test_messages_domain_filter_since_and_unknown_domain():
    c = make_client(app)
    two = c.get("/api/messages?domain=engines,errors").json()
    assert set(two["domains"]) == {"engines", "errors"}
    assert c.get("/api/messages", params={"since": __version__}).json() == {"version": __version__, "domains": {}}
    assert set(c.get("/api/messages", params={"since": "0.0.0"}).json()["domains"]) == set(DOMAINS)
    bad = c.get("/api/messages?domain=nope")
    assert bad.status_code == 404 and bad.json()["code"] == "E_UNKNOWN_DOMAIN" and "nope" in bad.json()["title"]


# ---- the catalogue itself ---------------------------------------------------------------------------------------------
def test_catalogue_ids_and_sentences_follow_the_rules():
    cat = load()
    for message_id, value in cat.messages.items():
        domain, code, field = split_id(message_id)
        assert domain in DOMAINS and code and field, message_id
        texts = [value] if isinstance(value, str) else ([value.get("one", ""), value.get("other", "")] if isinstance(value, dict)
                                                         else [f.get("label", "") for f in value])
        if isinstance(value, dict):
            assert "other" in value, f"{message_id}: a plural needs 'other'"
        if isinstance(value, list):
            assert all(f.get("id") and f.get("label") and f.get("kind") for f in value), message_id
        for text in texts:
            assert "!" not in text and "Oops" not in text, f"{message_id}: {text!r}"
            assert "VS_UI" not in text, message_id
    for domain in DOMAINS:
        raw = json.loads((ROOT / "ligandry" / "messages" / f"{domain}.json").read_text(encoding="utf-8"))
        assert all(k.startswith(domain + ".") for k in raw), domain


def test_notice_builder_gives_both_ids_and_the_catalogue_words():
    n = notice("GN-RANK", "info", subject={"kind": "engine", "id": "gnina"}, persistent=True)
    assert n["id"] == "GN-RANK:gnina" and n["code"] == "GN-RANK" and n["persistent"] is True
    assert n["title"].startswith("The pose shown is the one with the best Vina score")
    bare = notice("X-REC-RIGID", "info")
    assert bare["id"] == bare["code"] == "X-REC-RIGID"
    filled = notice("ADG-RUNS-LOW", "heads_up", runs=50, free_bonds=10, n=3, nrun=20)
    assert filled["title"] == "Fewer than 50 runs with molecules of 10+ free bonds" and filled["fixes"][0]["label"] == "Raise runs to 50"


# ---- HT16 -------------------------------------------------------------------------------------------------------------
def test_every_code_the_server_can_emit_has_catalogue_copy():
    """HT16, first half: a code with no entry would reach the person as a bare id."""
    found, known = emitted_codes(), catalogue_codes()
    missing = {code: sorted(where) for code, where in found.items() if code not in known}
    assert not missing, "codes without catalogue copy (add them to ligandry/messages/<domain>.json): " + json.dumps(missing, indent=1)


def test_every_engine_notice_code_in_the_catalogue_is_emitted():
    """HT16, second half, for the engines domain this stream owns: dead copy is a sign of a code that was renamed."""
    found = emitted_codes()
    web = ""
    for path in ROOT.glob("apps/web/src/**/*.ts*"):
        web += path.read_text(errors="ignore")
    notice_like = re.compile(r"^(?:[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+|E_[A-Z0-9_]+|[A-Z][A-Z0-9]*_[A-Z0-9_]+)$")
    unused = sorted(code for domain, code in load().codes()
                    if domain == "engines" and notice_like.match(code) and code not in found and f'"{code}"' not in web and f"'{code}'" not in web)
    assert unused == [], f"engines copy nothing emits: {unused}"
