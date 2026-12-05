import io
import os
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from documented import documented, operation
from ligandry.api.app import app
from ligandry.api.jobs import JobRef
from ligandry.api.session import make_client
from ligandry.messages import load as catalogue
from ligandry.paths import get_data

DATA = Path(__file__).parent / "data" / "library"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))        # the settings file (SEC-8) is this test's own, never the owner's
    return make_client(app)


def upload(client, *names):
    return client.post("/api/libraries", files=[("files", (n, (DATA / n).read_bytes())) for n in names])


def test_upload_ingests_lists_pages_and_deletes(client, tmp_path):
    r = upload(client, "trypanocidal_drugs.sdf")
    assert r.status_code == 201
    lib = r.json()
    assert lib["total"] == 5 and lib["molecule_class"] == "small_molecule" and lib["formats"] == ["sdf"]
    assert [l["name"] for l in lib["preview"]][:2] == ["Benznidazole", "Nifurtimox"] and lib["preview"][0]["is_3d"] is True
    assert [x["id"] for x in client.get("/api/libraries").json()] == [lib["id"]]
    page = client.get(f"/api/libraries/{lib['id']}?offset=3&limit=10").json()
    assert [l["name"] for l in page["ligands"]] == ["Clomipramine", "TR_Inhibitor_Lead1"] and page["total"] == 5
    assert client.delete(f"/api/libraries/{lib['id']}").json() == {"ok": True}
    assert client.get(f"/api/libraries/{lib['id']}").status_code == 404


def test_several_files_and_peptides(client):
    r = upload(client, "trypanocidal_drugs.smi", "trypanocidal_drugs.mol2")
    assert r.json()["total"] == 10 and sorted(r.json()["formats"]) == ["mol2", "smi"]
    pep = upload(client, "b36mers.fasta").json()
    assert pep["molecule_class"] == "peptide" and pep["preview"][0]["sequence"] == "MNVFFM"


def test_library_from_server_side_paths(client):
    r = client.post("/api/libraries/paths", json={"paths": [str(DATA / "trypanocidal_drugs.smi")], "name": "drugs"})
    assert r.status_code == 201 and r.json()["name"] == "drugs" and r.json()["total"] == 5
    assert client.post("/api/libraries/paths", json={"paths": ["/no/such.smi"]}).status_code == 422


def test_hostile_archive_is_refused_and_leaves_nothing(client, tmp_path):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("../../evil.smi", "CCO x\n")
    r = client.post("/api/libraries", files=[("files", ("evil.zip", buf.getvalue()))])
    assert r.status_code == 400 and "path traversal" in r.json()["detail"]
    assert client.get("/api/libraries").json() == [] and not (tmp_path / "evil.smi").exists()


def test_empty_or_unreadable_uploads(client):
    r = client.post("/api/libraries", files=[("files", ("empty.smi", b"# nothing\n"))])
    assert r.status_code == 422 and "No ligands" in r.json()["detail"]
    assert client.get("/api/libraries").json() == []


def test_unknown_and_malformed_ids(client):
    assert client.get("/api/libraries/0123456789ab").status_code == 404
    assert client.get("/api/libraries/0123456789AB").status_code == 404           # ids are strict lowercase hex
    assert client.get("/api/libraries/0123456789zz").status_code == 404
    assert client.delete("/api/libraries/not-an-id").status_code == 404


def test_kmer_library(client):
    r = client.post("/api/libraries/kmers", json={"fasta": ">toxin\nMNVFFMFSKPGG\n", "min_len": 3, "max_len": 4})
    assert r.status_code == 201
    body = r.json()
    assert body["total"] == body["total_generated"] == 10 + 9 and body["duplicates_removed"] == 0     # 10 three-mers, 9 four-mers
    assert body["length_distribution"] == {"3": 10, "4": 9}
    assert body["preview"][0]["name"] == "toxin_1_MNV_3" and body["preview"][0]["sequence"] == "MNV"
    assert client.post("/api/libraries/kmers", json={"fasta": ">p\nAC\n", "min_len": 3}).status_code == 422
    assert client.post("/api/libraries/kmers", json={"fasta": ">p\nACDEFG\n", "min_len": 5, "max_len": 3}).status_code == 422


# ---- SEC-8: a file named by its path is refused when Settings, Advanced turn server paths off ---------------------------------------
def test_server_paths_are_refused_with_the_documented_error_when_the_setting_is_off(client, tmp_path):
    path = str(DATA / "trypanocidal_drugs.smi")
    assert client.get("/api/settings").json()["advanced"]["allow_server_paths"] is True            # the default stays on
    assert client.post("/api/libraries/paths", json={"paths": [path], "name": "first"}).status_code == 201
    r = client.put("/api/settings", json={"advanced": {"allow_server_paths": False}})
    assert r.status_code == 200 and r.json()["advanced"]["allow_server_paths"] is False
    r = client.post("/api/libraries/paths", json={"paths": [path], "name": "second"})
    assert r.status_code == 403 and r.json()["code"] == "E_SERVER_PATHS_OFF"
    err = documented(r, "POST", "/api/libraries/paths").error
    assert err.severity == "blocker" and err.title and err.cause.startswith("Settings, Advanced: allow_server_paths is off")
    assert err.effect and [f.kind for f in err.fixes] == ["navigate"] and err.fixes[0].to == "molecules"
    assert "E_SERVER_PATHS_OFF" in {code for _, code in catalogue().codes()}                          # the sentence has catalogue copy
    assert [x["name"] for x in client.get("/api/libraries").json()] == ["first"]                    # nothing was imported
    r = client.post("/api/libraries/paths", json={"paths": ["/no/such.smi"]})                         # no answer about what exists on disk either
    assert r.status_code == 403 and r.json()["code"] == "E_SERVER_PATHS_OFF"
    up = client.post("/api/libraries", files=[("files", ("up.smi", (DATA / "trypanocidal_drugs.smi").read_bytes()))])   # the other doors stay open
    assert up.status_code == 201 and up.json()["total"] == 5
    client.put("/api/settings", json={"advanced": {"allow_server_paths": True}})
    assert client.post("/api/libraries/paths", json={"paths": [path], "name": "third"}).status_code == 201


# ---- the documented answers of the list, the page and the reserved sample check (UX_SPEC 11.1 rule 1) --------------------------------
def listed_at(library_id, when):
    """Put a set at `when` in the list, which is ordered by the time its export (`library.json`) was written: two uploads one after the other
    can carry equal times, or reversed ones when the wall clock steps back between them (this WSL2 host re-syncs its own by seconds)."""
    path = get_data() / "libraries" / library_id / "library.json"
    os.utime(path, (when, when))


def test_list_and_get_document_every_shape_they_answer_with(client):
    first = upload(client, "trypanocidal_drugs.sdf").json()
    second = upload(client, "trypanocidal_drugs.smi").json()
    listed_at(first["id"], 1_000_000.0)
    listed_at(second["id"], 2_000_000.0)                                                   # the second is the newer, whatever the clock did between the uploads
    assert documented(client.get("/api/libraries"), "GET", "/api/libraries")[0].id == second["id"]                 # the bare list, newest first
    page = documented(client.get("/api/libraries?limit=1"), "GET", "/api/libraries")
    assert [x.id for x in page.rows] == [second["id"]] and page.next_cursor and page.total == 2 and page.applied.sort == "-created_at"
    nxt = documented(client.get("/api/libraries", params={"limit": 1, "cursor": page.next_cursor}), "GET", "/api/libraries")
    assert [x.id for x in nxt.rows] == [first["id"]] and nxt.next_cursor is None
    legacy = documented(client.get(f"/api/libraries/{first['id']}?offset=3&limit=10"), "GET", "/api/libraries/{library_id}")
    assert [x.name for x in legacy.ligands] == ["Clomipramine", "TR_Inhibitor_Lead1"] and legacy.offset == 3 and legacy.id == first["id"]
    paged = documented(client.get(f"/api/libraries/{first['id']}?limit=2&sort=name"), "GET", "/api/libraries/{library_id}")
    assert len(paged.rows) == 2 and paged.total == 5 and paged.next_cursor and paged.applied.sort == "name"
    missing = client.get("/api/libraries/0123456789ab")
    assert missing.status_code == 404 and documented(missing, "GET", "/api/libraries/{library_id}").error.code == "E_NOT_FOUND"
    stale = client.get(f"/api/libraries/{first['id']}", params={"limit": 2, "cursor": page.next_cursor})                  # a cursor of the list is not this view's
    assert stale.status_code == 422 and documented(stale, "GET", "/api/libraries/{library_id}").error.code == "E_CURSOR"


def test_the_sample_check_is_reserved_and_says_so_in_the_one_error_object(client):
    route = operation("POST", "/api/libraries/{library_id}/flex-sample")
    assert route.status_code == 202 and route.response_model is JobRef and {404, 501} <= set(route.responses)      # the job it will be
    lib = upload(client, "trypanocidal_drugs.sdf").json()
    for body in (None, {"n": 50, "seed": 7, "engines": ["autodock-gpu"]}):
        r = client.post(f"/api/libraries/{lib['id']}/flex-sample", **({"json": body} if body else {}))
        assert r.status_code == 501 and documented(r, "POST", "/api/libraries/{library_id}/flex-sample").error.code == "E_NOT_AVAILABLE"
    assert "not built yet" in r.json()["cause"] and "checks every selected molecule" in r.json()["effect"]       # true: the Plan's audit does it
    r = client.post(f"/api/libraries/{lib['id']}/flex-sample", json={"n": 0})
    assert r.status_code == 422 and r.json()["code"] == "E_VALIDATION" and r.json()["fields"][0]["loc"] == ["body", "n"]
    r = client.post("/api/libraries/0123456789ab/flex-sample")
    assert r.status_code == 404 and documented(r, "POST", "/api/libraries/{library_id}/flex-sample").error.code == "E_NOT_FOUND"


def test_lookup_compound_by_name_cas_cid_and_error_paths(client, monkeypatch):
    import json as _json
    import urllib.error
    import urllib.request

    seen_urls = []

    class _Resp:
        def __init__(self, body):
            self._body = _json.dumps(body).encode("utf-8")

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return self._body

    quercetin_props = {
        "PropertyTable": {
            "Properties": [
                {
                    "CID": 5280343,
                    "IsomericSMILES": "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12",
                    "InChIKey": "REFJWTPEDVJJIY-UHFFFAOYSA-N",
                    "MolecularFormula": "C15H10O7",
                    "MolecularWeight": "302.23",
                    "Title": "Quercetin",
                }
            ]
        }
    }

    def fake_urlopen(url, timeout=15):
        seen_urls.append(url)
        if "/compound/cid/5280343/" in url or "/compound/name/quercetin/" in url or "/compound/name/117-39-5/" in url:
            return _Resp(quercetin_props)
        if "/compound/name/missing-xyz/" in url:
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
        raise urllib.error.URLError("offline")

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    for q, expected_part in [("quercetin", "/compound/name/quercetin/"), ("117-39-5", "/compound/name/117-39-5/"), ("5280343", "/compound/cid/5280343/")]:
        r = client.post("/api/libraries/lookup", json={"query": q})
        assert r.status_code == 200
        body = r.json()
        assert body["cid"] == 5280343
        assert body["name"] == "Quercetin"
        assert body["smiles"] == "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12"
        assert body["mw"] == pytest.approx(302.23)
        assert body["source"] == "pubchem"
        assert expected_part in seen_urls[-1]

    r_404 = client.post("/api/libraries/lookup", json={"query": "missing-xyz"})
    assert r_404.status_code == 404 and r_404.json()["error"]["code"] == "E_NOT_FOUND"

    r_net = client.post("/api/libraries/lookup", json={"query": "timeout-case"})
    assert r_net.status_code == 409 and r_net.json()["error"]["code"] == "E_OFFLINE"

    r_blank = client.post("/api/libraries/lookup", json={"query": "   "})
    assert r_blank.status_code == 422 and r_blank.json()["error"]["code"] == "E_VALIDATION"

    # Non-ASCII Unicode digits must route via quoted name lookup (never unquoted CID URL -> 500 UnicodeEncodeError)
    r_unicode_digit = client.post("/api/libraries/lookup", json={"query": "5280343²"})
    assert r_unicode_digit.status_code == 409 and r_unicode_digit.json()["error"]["code"] == "E_OFFLINE"
    assert "/compound/name/5280343%C2%B2/" in seen_urls[-1]

    # Non-dict JSON root or non-dict PropertyTable/property entries must return 409/404, never 500 AttributeError
    def fake_urlopen_weird(url, timeout=15):
        if "/compound/name/list-root/" in url:
            return _Resp([])
        if "/compound/name/list-prop/" in url:
            return _Resp({"PropertyTable": {"Properties": ["not-a-dict"]}})
        return _Resp({"PropertyTable": "not-a-dict"})

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen_weird)
    r_list_root = client.post("/api/libraries/lookup", json={"query": "list-root"})
    assert r_list_root.status_code == 409 and r_list_root.json()["error"]["code"] == "E_OFFLINE"
    r_bad_table = client.post("/api/libraries/lookup", json={"query": "bad-table"})
    assert r_bad_table.status_code == 409 and r_bad_table.json()["error"]["code"] == "E_OFFLINE"
    r_list_prop = client.post("/api/libraries/lookup", json={"query": "list-prop"})
    assert r_list_prop.status_code == 404 and r_list_prop.json()["error"]["code"] == "E_NOT_FOUND"

    seen_urls.clear()
    client.put("/api/settings", json={"network": {"work_offline": True}})
    r_off = client.post("/api/libraries/lookup", json={"query": "quercetin"})
    assert r_off.status_code == 409 and r_off.json()["error"]["code"] == "E_OFFLINE"
    assert seen_urls == []
